import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { env, METRICS_PROVIDER } from "@udp/config";
import { createPrismaClient } from "@udp/db";
import {
  SEED_DEV_PASSWORD,
  SEED_DEV_SERVER_KEY,
  SEED_IDS,
  SEED_OWNER_EMAIL,
} from "@udp/db/seed-constants";
import { decisionSchema, type Decision } from "@udp/shared-types";
import { startService, type RunningService } from "@udp/test-support";
import {
  armVerdict,
  classifyRun,
  clockOffsetMs,
  createResultWriter,
  E6_PARAMS,
  E6_PREREGISTRATION,
  e6PreregistrationStatus,
  measureGeometry,
  type E6RunClass,
  type E6Tick,
} from "../src/index.js";
import {
  createE6Session,
  loginCore,
  sendRolloutAction,
  type CoreAuth,
} from "./e6-setup.js";

/**
 * **E6** (§14) — gai lỗi thoáng qua 10 s không gây rollback ở
 * `maxConsecutiveBreaches` = 2, theo ĐÚNG `docs/measurements/E6-preregistration.md`.
 * Một lượt chạy một TAY (`--arm 1|2`): dựng Prometheus (compose) + S1/S2/S3 +
 * hai sample-app + tải 50 rps trên máy này, lặp session mới → settle → tick
 * nền → gai → quan sát 300 s → dọn bằng intent MANUAL, tới khi đủ 20 lần hợp
 * lệ hoặc chạm trần 30 lần thử. Raw ghi từng lần thử.
 *
 *   pnpm --filter @udp/experiments e6 --arm 2 [--smoke]
 *
 * TỪ CHỐI chạy nếu file đăng ký trước chưa commit hoặc bẩn. `--smoke` chạy
 * đúng một lần thử để chứng minh spawn/health/teardown trên runner thật —
 * không tính vào verdict. Tiền đề: database đã migrate + seed + rehash
 * (wrapper `scratch-measure --e6` lo phần đó ở CI).
 */

const { values } = parseArgs({
  options: {
    arm: { type: "string" },
    smoke: { type: "boolean", default: false },
    runs: { type: "string" },
    note: { type: "string" },
    core: { type: "string", default: "http://127.0.0.1:3001" },
    apps: {
      type: "string",
      default: "http://127.0.0.1:3010,http://127.0.0.1:3011",
    },
    email: { type: "string", default: SEED_OWNER_EMAIL },
    password: { type: "string", default: SEED_DEV_PASSWORD },
  },
});
if (values.arm !== "1" && values.arm !== "2") {
  console.error("thiếu --arm <1|2> (maxConsecutiveBreaches của tay đo)");
  process.exit(1);
}
const arm = Number(values.arm) as 1 | 2;
const smoke = values.smoke;
const runsTarget = smoke
  ? 1
  : Number(values.runs ?? E6_PARAMS.valid_runs_per_arm);
const maxAttempts = smoke ? 1 : E6_PARAMS.max_attempts_per_arm;
const apps = values.apps.split(",").map((a) => a.trim());
const prometheusUrl = env.PROMETHEUS_URL;
const roundTripMs = Number(process.env["UDP_MEASURE_RTT_MS"] ?? "NaN");

const status = e6PreregistrationStatus();
if (status.commit === undefined || status.dirty) {
  console.error(
    `${E6_PREREGISTRATION} ${status.commit === undefined ? "chưa từng được commit" : "có sửa đổi chưa commit"} — E6 không chạy khi giả thuyết chưa được đóng băng`,
  );
  process.exit(1);
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

const admin = createPrismaClient({
  connectionString: env.DATABASE_URL_DIRECT,
  max: 2,
  cacheKey: `__udp_prisma_e6_${randomUUID()}`,
});

// ------------------------------------------------------------ tiến trình con

interface Managed {
  name: string;
  child: ChildProcess;
  output(): string;
  alive(): boolean;
  stop(): Promise<void>;
}

function spawnManaged(
  name: string,
  command: string,
  args: string[],
  cwd: string,
  childEnv: NodeJS.ProcessEnv,
): Managed {
  const child = spawn(command, args, {
    cwd,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  const record = (chunk: Buffer): void => {
    out += chunk.toString();
    if (out.length > 400_000) out = out.slice(-400_000);
  };
  child.stdout.on("data", record);
  child.stderr.on("data", record);
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  const hasExited = (): boolean => exited;
  return {
    name,
    child,
    output: () => out,
    alive: () => !hasExited(),
    async stop() {
      if (hasExited()) return;
      child.kill("SIGTERM");
      await Promise.race([
        new Promise<void>((done) => child.once("exit", () => done())),
        sleep(5_000),
      ]);
      if (!hasExited()) child.kill("SIGKILL");
    },
  };
}

async function waitHealth(
  url: string,
  label: string,
  managed: Managed,
): Promise<void> {
  const deadline = Date.now() + 120_000;
  for (;;) {
    if (!managed.alive()) {
      throw new Error(`${label} thoát sớm:\n${managed.output()}`);
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (res.ok) return;
    } catch {
      // chưa lên
    }
    if (Date.now() > deadline) {
      throw new Error(`${label} không lên trong 120s:\n${managed.output()}`);
    }
    await sleep(500);
  }
}

function runSync(
  command: string,
  args: string[],
  cwd: string,
): Promise<{ code: number; out: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (c: Buffer) => (out += c.toString()));
    child.stderr.on("data", (c: Buffer) => (out += c.toString()));
    child.once("error", reject);
    child.once("exit", (code) => resolvePromise({ code: code ?? 1, out }));
  });
}

// ------------------------------------------------------------------ dữ kiện

interface TimelineEvent {
  type: string;
  at: number;
  fault?: string;
}
interface Timeline {
  events: TimelineEvent[];
  blastRadius: { servedAll: number; failedAll: number; servedOn: number };
}

async function appJson(
  base: string,
  path: string,
  method = "GET",
): Promise<unknown> {
  const res = await fetch(`${base}${path}`, { method });
  if (!res.ok)
    throw new Error(`${method} ${base}${path} → ${String(res.status)}`);
  return res.json();
}

async function prometheus(path: string): Promise<unknown> {
  const res = await fetch(`${prometheusUrl}${path}`);
  if (!res.ok) throw new Error(`Prometheus ${path} → ${String(res.status)}`);
  return res.json();
}

async function clockOffset(): Promise<number> {
  const samples: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const before = Date.now();
    const body = (await prometheus("/api/v1/query?query=time()")) as {
      data: { result: [number, string] };
    };
    const after = Date.now();
    samples.push(clockOffsetMs(Number(body.data.result[1]), before, after));
  }
  samples.sort((a, b) => a - b);
  return samples[2] ?? 0;
}

interface SessionRow {
  status: string;
  lastStepAt: Date | null;
  failReason: string | null;
  decision: Decision | undefined;
}

async function readSession(sessionId: string): Promise<SessionRow> {
  const row = await admin.rolloutSession.findUniqueOrThrow({
    where: { id: sessionId },
    select: {
      status: true,
      lastStepAt: true,
      failReason: true,
      lastDecision: true,
    },
  });
  const parsed = decisionSchema.safeParse(row.lastDecision);
  return { ...row, decision: parsed.success ? parsed.data : undefined };
}

const toTick = (d: Decision): E6Tick => ({
  at: d.at,
  decision: d.decision,
  breach: d.breach,
  breachStreak: d.breachStreak,
  detailCode: d.detail?.code ?? null,
  canaryRequests: d.metricSnapshot?.canary.requestCount,
});

async function ruleBaselineRestored(): Promise<boolean> {
  const rule = await admin.flagTargetingRule.findUniqueOrThrow({
    where: { id: SEED_IDS.ruleCheckoutV2 },
    select: { serve: true },
  });
  const serve = rule.serve as {
    kind?: string;
    weights?: { variantId: string; weight: number }[];
  };
  if (serve.kind !== "distribution" || serve.weights === undefined)
    return false;
  const on = serve.weights.find(
    (w) => w.variantId === SEED_IDS.variantCheckoutV2On,
  );
  return on !== undefined && on.weight === 0;
}

// -------------------------------------------------------------------- lượt đo

interface AttemptRecord {
  attempt: number;
  sessionId: string;
  t0: number | undefined;
  faultOffAt: number[];
  baselineCanaryRequests: number | undefined;
  clock: { offsetStartMs: number; offsetEndMs: number; driftMs: number };
  ticks: E6Tick[];
  timelines: Timeline[];
  loadAlive: boolean;
  observedUntil: number;
  cleanup: {
    sessionStatus: string;
    failReason: string | null;
    baselineRestored: boolean;
  };
  classification: E6RunClass;
}

const writer = createResultWriter(
  `E6-arm${String(arm)}`,
  measureGeometry(),
  values.note,
);
const attempts: AttemptRecord[] = [];
let harnessError: string | undefined;

const snapshot = (complete: boolean): unknown => ({
  arm,
  smoke,
  runsTarget,
  preregistrationCommit: status.commit,
  roundTripMs: Number.isNaN(roundTripMs) ? undefined : roundTripMs,
  attempts,
  verdict: armVerdict(
    arm,
    attempts.map((a) => a.classification),
    attempts.length,
  ),
  ...(harnessError === undefined ? {} : { harnessError }),
  ...(complete ? {} : { note: "raw từng phần — lượt đo chưa xong" }),
});

async function waitBaselineTick(
  sessionId: string,
): Promise<{ tick: E6Tick; sawNoDataOnly: boolean }> {
  const deadline = Date.now() + 240_000;
  let sawDecision = false;
  let sawNonNoData = false;
  for (;;) {
    const s = await readSession(sessionId);
    if (s.status !== "IN_PROGRESS" && s.status !== "PENDING") {
      throw new Error(`session đóng trước gai (status ${s.status})`);
    }
    const d = s.decision;
    if (d !== undefined) {
      sawDecision = true;
      if (d.detail?.code !== "NO_DATA") sawNonNoData = true;
      const tick = toTick(d);
      if (
        s.lastStepAt !== null &&
        d.at >=
          s.lastStepAt.getTime() +
            (E6_PARAMS.metric_window_seconds +
              METRICS_PROVIDER.defaultScrapeLagSeconds) *
              1_000 &&
        !d.breach &&
        d.detail?.code === "WITHIN_THRESHOLDS" &&
        (tick.canaryRequests ?? 0) >= E6_PARAMS.warm_up_requests
      ) {
        return { tick, sawNoDataOnly: false };
      }
    }
    if (Date.now() > deadline) {
      return {
        tick: {
          at: 0,
          decision: "HOLD",
          breach: false,
          breachStreak: 0,
          detailCode: null,
          canaryRequests: undefined,
        },
        sawNoDataOnly: sawDecision && !sawNonNoData,
      };
    }
    await sleep(1_000);
  }
}

async function cleanupSession(
  auth: CoreAuth,
  sessionId: string,
): Promise<AttemptRecord["cleanup"]> {
  let s = await readSession(sessionId);
  if (
    s.status === "IN_PROGRESS" ||
    s.status === "PAUSED" ||
    s.status === "PENDING"
  ) {
    await sendRolloutAction(values.core, auth, sessionId, "ROLLBACK");
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      s = await readSession(sessionId);
      if (s.status === "DONE" || s.status === "FAILED") break;
      await sleep(1_000);
    }
  }
  return {
    sessionStatus: s.status,
    failReason: s.failReason,
    baselineRestored: await ruleBaselineRestored(),
  };
}

async function runAttempt(
  attempt: number,
  auth: CoreAuth,
  load: Managed,
): Promise<AttemptRecord> {
  const sessionId = await createE6Session(values.core, auth, admin, arm);
  console.log(`lần thử ${String(attempt)}: session ${sessionId}`);
  try {
    return await runAttemptBody(attempt, auth, load, sessionId);
  } catch (err: unknown) {
    // Session đã tạo mà thân lần chạy hỏng: dọn nó trước khi ghi lần thử hỏng,
    // không để session sống chặn lần sau (một rollout active mỗi target)
    const cleanup = await cleanupSession(auth, sessionId).catch(() => ({
      sessionStatus: "UNKNOWN",
      failReason: null,
      baselineRestored: false,
    }));
    const message = err instanceof Error ? err.message : String(err);
    if (attempt === 1 && message.includes("cổng sức khỏe")) throw err;
    return {
      attempt,
      sessionId,
      t0: undefined,
      faultOffAt: [],
      baselineCanaryRequests: undefined,
      clock: { offsetStartMs: 0, offsetEndMs: 0, driftMs: 0 },
      ticks: [],
      timelines: [],
      loadAlive: load.alive(),
      observedUntil: Date.now(),
      cleanup,
      classification: {
        valid: false,
        reasons: [`harness-error: ${message}`],
        analysisRollback: false,
        rollbackAt: undefined,
        tBreach1: undefined,
        phaseMs: undefined,
      },
    };
  }
}

async function runAttemptBody(
  attempt: number,
  auth: CoreAuth,
  load: Managed,
  sessionId: string,
): Promise<AttemptRecord> {
  const baseline = await waitBaselineTick(sessionId);
  if (baseline.tick.at === 0) {
    if (attempt === 1 && baseline.sawNoDataOnly) {
      throw new Error(
        "cổng sức khỏe: tick quyết định chỉ có NO_DATA sau 240s — Prometheus không thấy workload, dừng fail-fast",
      );
    }
    throw new Error("không có tick nền WITHIN_THRESHOLDS trong 240s");
  }

  const offsetStart = await clockOffset();
  for (const base of apps) await appJson(base, "/chaos/session", "POST");
  for (const base of apps) {
    await appJson(base, "/chaos/error-rate?p=1&scope=flag-on", "POST");
  }
  const firstTimelines = (await Promise.all(
    apps.map((base) => appJson(base, "/chaos/timeline")),
  )) as Timeline[];
  const faultOns = firstTimelines.flatMap((t) =>
    t.events.filter((e) => e.type === "fault-on").map((e) => e.at),
  );
  const t0 = Math.min(...faultOns);

  const ticks: E6Tick[] = [];
  let lastSeenAt = 0;
  let resetDone = false;
  let observedUntil = t0;
  const observeEnd = t0 + E6_PARAMS.observe_seconds * 1_000;
  for (;;) {
    const now = Date.now();
    if (!resetDone && now >= t0 + E6_PARAMS.spike_seconds * 1_000) {
      for (const base of apps) await appJson(base, "/chaos/reset", "POST");
      resetDone = true;
    }
    const s = await readSession(sessionId);
    const d = s.decision;
    if (d !== undefined && d.at > lastSeenAt) {
      lastSeenAt = d.at;
      if (d.at >= t0) ticks.push(toTick(d));
    }
    observedUntil = now;
    const rolledBack = ticks.some(
      (t) => t.decision === "ROLLBACK" && t.detailCode === "BREACH",
    );
    if (rolledBack) break;
    if (now >= observeEnd) break;
    if (
      s.status !== "IN_PROGRESS" &&
      s.status !== "PAUSED" &&
      s.status !== "PENDING"
    )
      break;
    await sleep(1_000);
  }
  if (!resetDone) {
    for (const base of apps) await appJson(base, "/chaos/reset", "POST");
  }

  const timelines = (await Promise.all(
    apps.map((base) => appJson(base, "/chaos/timeline")),
  )) as Timeline[];
  const faultOffAt = timelines.flatMap((t) =>
    t.events.filter((e) => e.type === "fault-off").map((e) => e.at),
  );
  const offsetEnd = await clockOffset();
  const driftMs = Math.abs(offsetEnd - offsetStart);
  const servedDelta = timelines.reduce(
    (sum, t, i) =>
      sum +
      (t.blastRadius.servedAll -
        (firstTimelines[i]?.blastRadius.servedAll ?? 0)),
    0,
  );
  const loadAlive = load.alive() && servedDelta > 0;

  // Dọn session sau cửa sổ quan sát: intent MANUAL, không tính vào verdict
  const cleanup = await cleanupSession(auth, sessionId);
  const closed =
    cleanup.sessionStatus === "DONE" || cleanup.sessionStatus === "FAILED";

  const classification = classifyRun({
    arm,
    t0,
    faultOffAt,
    baselineCanaryRequests: baseline.tick.canaryRequests,
    ticks,
    clockDriftMs: driftMs,
    loadAlive,
    observedUntil,
  });
  if (!closed || !cleanup.baselineRestored) {
    classification.valid = false;
    classification.reasons.push("cleanup-failed");
  }

  return {
    attempt,
    sessionId,
    t0,
    faultOffAt,
    baselineCanaryRequests: baseline.tick.canaryRequests,
    clock: { offsetStartMs: offsetStart, offsetEndMs: offsetEnd, driftMs },
    ticks,
    timelines,
    loadAlive,
    observedUntil,
    cleanup,
    classification,
  };
}

// ------------------------------------------------------------------ điều phối

const services: RunningService[] = [];
const managed: Managed[] = [];
let exitCode = 0;

try {
  const compose = await runSync(
    "docker",
    ["compose", "-f", "docker-compose.dev.yml", "up", "-d", "prometheus"],
    ROOT,
  );
  if (compose.code !== 0) {
    throw new Error(`docker compose up prometheus hỏng:\n${compose.out}`);
  }
  const promDeadline = Date.now() + 120_000;
  for (;;) {
    try {
      const res = await fetch(`${prometheusUrl}/-/ready`);
      if (res.ok) break;
    } catch {
      // chưa lên
    }
    if (Date.now() > promDeadline)
      throw new Error("Prometheus không ready trong 120s");
    await sleep(1_000);
  }
  console.log("Prometheus sẵn sàng");

  const serviceEnv: Record<string, string> = {
    CORE_BACKEND_URL: "http://127.0.0.1:3001",
    FLAG_SERVICE_URL: "http://127.0.0.1:3002",
    PD_CONTROLLER_URL: "http://127.0.0.1:3003",
    PROMETHEUS_URL: prometheusUrl,
    CORS_ORIGIN: "http://127.0.0.1:5173",
  };
  services.push(
    await startService(
      { dir: "flag-service", portEnv: "FLAG_SERVICE_PORT" },
      { port: 3002, env: serviceEnv },
    ),
  );
  services.push(
    await startService(
      { dir: "core-backend", portEnv: "CORE_BACKEND_PORT" },
      { port: 3001, env: serviceEnv },
    ),
  );
  services.push(
    await startService(
      { dir: "pd-controller", portEnv: "PD_CONTROLLER_PORT" },
      { port: 3003, env: serviceEnv },
    ),
  );
  console.log("S1/S2/S3 sẵn sàng");

  for (const [i, base] of apps.entries()) {
    const port = new URL(base).port;
    const app = spawnManaged(
      `sample-app-${String(i)}`,
      process.execPath,
      ["--import", "tsx", "src/index.ts"],
      resolve(ROOT, "apps/sample-app"),
      {
        ...process.env,
        UDP_FLAG_HOST: "http://127.0.0.1:3002",
        UDP_SDK_KEY: SEED_DEV_SERVER_KEY,
        PORT: port,
        OTEL_SERVICE_NAME: "sample-app",
        OTEL_RESOURCE_ATTRIBUTES: "service.version=0.1.0",
        CHAOS_ENABLED: "true",
        CHECKOUT_FLAG_KEY: "checkout-v2",
        PROBE_USERS: "200",
      },
    );
    managed.push(app);
    await waitHealth(`${base}/healthz`, `sample-app ${base}`, app);
  }
  console.log("hai sample-app sẵn sàng");

  const load = spawnManaged(
    "load",
    "pnpm",
    [
      "--filter",
      "@udp/sample-app",
      "load",
      "--base",
      apps.join(","),
      "--rps",
      String(E6_PARAMS.load_rps),
      "--duration",
      // Dài hơn trần bước CI (210 phút) để tải không bao giờ là thứ kết thúc
      // trước; harness tự giết tải ở teardown
      "18000",
      "--users",
      "1000",
    ],
    ROOT,
    process.env,
  );
  managed.push(load);

  // Cổng sức khỏe: Prometheus thấy series của sample-app đang tăng
  const seriesDeadline = Date.now() + 240_000;
  for (;;) {
    const body = (await prometheus(
      "/api/v1/query?query=" +
        encodeURIComponent(
          'sum(rate(http_server_request_duration_seconds_count{job="sample-app"}[1m]))',
        ),
    )) as { data: { result: { value: [number, string] }[] } };
    const value = Number(body.data.result[0]?.value[1] ?? "0");
    if (value > 0) break;
    if (!load.alive())
      throw new Error(`tải chết trước cổng sức khỏe:\n${load.output()}`);
    if (Date.now() > seriesDeadline) {
      throw new Error("Prometheus không thấy series sample-app trong 240s");
    }
    await sleep(5_000);
  }
  console.log("cổng sức khỏe đạt: Prometheus thấy lưu lượng sample-app");

  let validCount = 0;
  for (
    let attempt = 1;
    attempt <= maxAttempts && validCount < runsTarget;
    attempt += 1
  ) {
    try {
      // Đăng nhập lại mỗi lần thử: một tay đo kéo ~2,5 giờ, token truy cập
      // không sống lâu đến vậy
      const auth = await loginCore(values.core, values.email, values.password);
      const record = await runAttempt(attempt, auth, load);
      attempts.push(record);
      if (record.classification.valid) validCount += 1;
      console.log(
        `lần thử ${String(attempt)}: hợp lệ=${String(record.classification.valid)} rollback=${String(record.classification.analysisRollback)} lý do=[${record.classification.reasons.join(",")}] (${String(validCount)}/${String(runsTarget)})`,
      );
    } catch (err: unknown) {
      if (attempt === 1 && attempts.length === 0) throw err;
      console.error(`lần thử ${String(attempt)} hỏng hạ tầng:`, err);
      attempts.push({
        attempt,
        sessionId: "",
        t0: undefined,
        faultOffAt: [],
        baselineCanaryRequests: undefined,
        clock: { offsetStartMs: 0, offsetEndMs: 0, driftMs: 0 },
        ticks: [],
        timelines: [],
        loadAlive: load.alive(),
        observedUntil: Date.now(),
        cleanup: {
          sessionStatus: "UNKNOWN",
          failReason: null,
          baselineRestored: false,
        },
        classification: {
          valid: false,
          reasons: [
            `harness-error: ${err instanceof Error ? err.message : String(err)}`,
          ],
          analysisRollback: false,
          rollbackAt: undefined,
          tBreach1: undefined,
          phaseMs: undefined,
        },
      });
    }
    writer.writePartial(snapshot(false));
  }

  const verdict = armVerdict(
    arm,
    attempts.map((a) => a.classification),
    attempts.length,
  );
  console.log(`verdict tay ${String(arm)}: ${JSON.stringify(verdict)}`);
  if (
    !smoke &&
    (verdict.verdict === "BLOCKED" || verdict.verdict === "INVALID_MEASUREMENT")
  ) {
    exitCode = 1;
  }
  if (smoke && attempts.length === 0) exitCode = 1;
} catch (err: unknown) {
  harnessError = err instanceof Error ? err.message : String(err);
  console.error("E6 hỏng:", err);
  exitCode = 1;
} finally {
  writer.writeFinal(snapshot(true));
  console.log(`Đã ghi ${writer.file}`);
  for (const m of [...managed].reverse()) await m.stop();
  for (const s of [...services].reverse()) await s.stop();
  await runSync(
    "docker",
    ["compose", "-f", "docker-compose.dev.yml", "down"],
    ROOT,
  ).catch(() => undefined);
  await admin.$disconnect();
}
process.exit(exitCode);
