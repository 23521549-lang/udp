import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { env, METRICS_PROVIDER } from "@udp/config";
import { createPrismaClient } from "@udp/db";
import {
  SEED_DEV_PASSWORD,
  SEED_DEV_SERVER_KEY,
  SEED_IDS,
  SEED_OWNER_EMAIL,
} from "@udp/db/seed-constants";
import { decisionSchema } from "@udp/shared-types";
import { startService, type RunningService } from "@udp/test-support";
import {
  classifyE5Run,
  createResultWriter,
  E5_CELLS,
  measureGeometry,
  PREREGISTRATION,
  preregistrationStatus,
  RAW_DIR,
  writeResult,
  type E5Cell,
  type E5RunClass,
} from "../src/index.js";
import { createE5Session, E5_PREREGISTERED } from "./e5-setup.js";
import { loginCore, sendRolloutAction, type CoreAuth } from "./e6-setup.js";
import {
  promScalar,
  ROOT,
  sleep,
  spawnManaged,
  startPrometheus,
  stopPrometheus,
  waitHealth,
  type Managed,
} from "./measure-infra.js";

/**
 * **E5-CI** — điều phối một Ô của E5 nhánh flag-level trên runner CI, hình
 * học của E6: dựng Prometheus (compose) + S1/S2/S3 + hai sample-app + tải
 * 50 rps, lặp session mới → tick nền → một lần đo `e5` → dọn session, tới
 * khi đủ số lần hợp lệ của ô. Mỗi lần chạy ghi raw riêng `E5-<stamp>.json`
 * (bằng chứng verdict theo sổ nợ); file này ghi thêm raw tóm tắt ô
 * `E5-cell-<cell>-<stamp>.json` với phân loại từng lần thử.
 *
 *   pnpm --filter @udp/experiments e5-ci --cell 5xx [--smoke]
 *
 * Luật dừng đăng ký trước: đủ `--runs` lần hợp lệ (mặc định 10) thì xong ô;
 * chạm `--max-attempts` (mặc định 15) mà chưa đủ thì ô chưa xong; tỉ lệ lần
 * bị loại > 30% (sau ≥ 4 lần thử) thì dừng ô và chẩn đoán thay vì chạy tiếp
 * (đề xuất đợt đo 08/12/2026). `--smoke` chạy đúng một lần thử để chứng
 * minh điều phối trên runner — lần smoke hợp lệ vẫn là một kết quả E5 thật
 * (cùng hình học, cùng commit đăng ký trước).
 *
 * Tiền đề: database đã migrate + seed + rehash (wrapper
 * `scratch-measure --e5` lo phần đó ở CI).
 */

const { values } = parseArgs({
  options: {
    cell: { type: "string" },
    smoke: { type: "boolean", default: false },
    runs: { type: "string", default: "10" },
    "max-attempts": { type: "string", default: "15" },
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
if (!(E5_CELLS as readonly string[]).includes(values.cell ?? "")) {
  console.error(`thiếu --cell <${E5_CELLS.join("|")}>`);
  process.exit(1);
}
const cell = values.cell as E5Cell;
const smoke = values.smoke;
const runsTarget = smoke ? 1 : Number(values.runs);
const maxAttempts = smoke ? 1 : Number(values["max-attempts"]);
const apps = values.apps.split(",").map((a) => a.trim());
const prometheusUrl = env.PROMETHEUS_URL;
const roundTripMs = Number(process.env["UDP_MEASURE_RTT_MS"] ?? "NaN");

const status = preregistrationStatus();
if (status.commit === undefined || status.dirty) {
  console.error(
    `${PREREGISTRATION} ${status.commit === undefined ? "chưa từng được commit" : "có sửa đổi chưa commit"} — E5 không chạy khi giả thuyết chưa được đóng băng`,
  );
  process.exit(1);
}

const admin = createPrismaClient({
  connectionString: env.DATABASE_URL_DIRECT,
  max: 2,
  cacheKey: `__udp_prisma_e5ci_${randomUUID()}`,
});

interface AttemptRecord {
  attempt: number;
  sessionId: string;
  rawFile: string | undefined;
  childExitCode: number | null | undefined;
  durationSeconds: number;
  classification: E5RunClass;
  cleanup: { sessionStatus: string; baselineRestored: boolean };
}

const writer = createResultWriter(
  `E5-cell-${cell}`,
  measureGeometry(),
  values.note,
);
const attempts: AttemptRecord[] = [];
let harnessError: string | undefined;
let stoppedEarly = false;

const validCount = (): number =>
  attempts.filter((a) => a.classification.valid).length;
const invalidRatio = (): number =>
  attempts.length === 0 ? 0 : 1 - validCount() / attempts.length;

const snapshot = (complete: boolean): unknown => ({
  cell,
  smoke,
  runsTarget,
  maxAttempts,
  preregistrationCommit: status.commit,
  roundTripMs: Number.isNaN(roundTripMs) ? undefined : roundTripMs,
  attempts,
  cellVerdict: {
    validCount: validCount(),
    attempts: attempts.length,
    invalidRatio: invalidRatio(),
    complete: validCount() >= runsTarget,
    stoppedEarly,
  },
  ...(harnessError === undefined ? {} : { harnessError }),
  ...(complete ? {} : { note: "raw từng phần — lượt đo chưa xong" }),
});

async function readSession(sessionId: string) {
  const row = await admin.rolloutSession.findUniqueOrThrow({
    where: { id: sessionId },
    select: { status: true, lastStepAt: true, lastDecision: true },
  });
  const parsed = decisionSchema.safeParse(row.lastDecision);
  return { ...row, decision: parsed.success ? parsed.data : undefined };
}

/**
 * Tick nền WITHIN_THRESHOLDS với canary đã đủ warm-up — cổng sức khỏe của
 * lần thử (mẫu E6): chứng minh S3 thấy workload trước khi bơm lỗi. Trả
 * `sawNoDataOnly` để lần thử đầu fail-fast khi Prometheus không thấy app.
 */
async function waitBaselineTick(
  sessionId: string,
): Promise<{ ok: boolean; sawNoDataOnly: boolean }> {
  const deadline = Date.now() + 240_000;
  let sawDecision = false;
  let sawNonNoData = false;
  for (;;) {
    const s = await readSession(sessionId);
    if (s.status !== "IN_PROGRESS" && s.status !== "PENDING") {
      throw new Error(`session đóng trước khi đo (status ${s.status})`);
    }
    const d = s.decision;
    if (d !== undefined) {
      sawDecision = true;
      if (d.detail?.code !== "NO_DATA") sawNonNoData = true;
      if (
        s.lastStepAt !== null &&
        d.at >=
          s.lastStepAt.getTime() +
            (E5_PREREGISTERED.metricWindowSeconds +
              METRICS_PROVIDER.defaultScrapeLagSeconds) *
              1_000 &&
        !d.breach &&
        d.detail?.code === "WITHIN_THRESHOLDS" &&
        (d.metricSnapshot?.canary.requestCount ?? 0) >=
          E5_PREREGISTERED.warmUpRequests
      ) {
        return { ok: true, sawNoDataOnly: false };
      }
    }
    if (Date.now() > deadline)
      return { ok: false, sawNoDataOnly: sawDecision && !sawNonNoData };
    await sleep(1_000);
  }
}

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
  for (const base of apps) {
    await fetch(`${base}/chaos/reset`, { method: "POST" }).catch(
      () => undefined,
    );
  }
  return {
    sessionStatus: s.status,
    baselineRestored: await ruleBaselineRestored(),
  };
}

const rawSnapshot = (): Map<string, number> =>
  new Map(
    readdirSync(RAW_DIR)
      .filter((name) => /^E5-\d{8}-\d{4}\.json$/.test(name))
      .map((name) => [name, statSync(resolve(RAW_DIR, name)).mtimeMs]),
  );

function newestRaw(before: Map<string, number>): string | undefined {
  const candidates = readdirSync(RAW_DIR)
    .filter((name) => /^E5-\d{8}-\d{4}\.json$/.test(name))
    .map((name) => ({
      name,
      mtimeMs: statSync(resolve(RAW_DIR, name)).mtimeMs,
    }))
    .filter((f) => before.get(f.name) !== f.mtimeMs)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0]?.name;
}

async function runAttempt(
  attempt: number,
  auth: CoreAuth,
  load: Managed,
): Promise<AttemptRecord> {
  const startedAt = Date.now();
  let sessionId = "";
  const done = (
    rawFile: string | undefined,
    childExitCode: number | null | undefined,
    classification: E5RunClass,
    cleanup: AttemptRecord["cleanup"],
  ): AttemptRecord => ({
    attempt,
    sessionId,
    rawFile,
    childExitCode,
    durationSeconds: Math.round((Date.now() - startedAt) / 100) / 10,
    classification,
    cleanup,
  });
  try {
    sessionId = await createE5Session(values.core, auth, admin);
    console.log(`lần thử ${String(attempt)}: session ${sessionId}`);
    const baseline = await waitBaselineTick(sessionId);
    if (!baseline.ok) {
      if (attempt === 1 && baseline.sawNoDataOnly) {
        throw new Error(
          "cổng sức khỏe: tick quyết định chỉ có NO_DATA sau 240s — Prometheus không thấy workload, dừng fail-fast",
        );
      }
      throw new Error("không có tick nền WITHIN_THRESHOLDS trong 240s");
    }
    if (!load.alive())
      throw new Error(`tải chết trước lần đo:\n${load.output()}`);

    const before = rawSnapshot();
    const child = spawnManaged(
      "e5",
      "pnpm",
      [
        "--filter",
        "@udp/experiments",
        "e5",
        `--session=${sessionId}`,
        `--cell=${cell}`,
        `--apps=${apps.join(",")}`,
        ...(values.note === undefined ? [] : [`--note=${values.note}`]),
      ],
      ROOT,
      process.env,
    );
    // e5 tự có trần 20 phút cho vòng poll cộng cửa sổ sau quyết định; trần
    // ngoài 30 phút chỉ để giết tiến trình treo, không cắt lần đo hợp lệ
    const exitCode = await Promise.race([
      child.exited(),
      sleep(30 * 60_000).then(async () => {
        await child.stop();
        return null;
      }),
    ]);
    const rawName = newestRaw(before);
    const cleanup = await cleanupSession(auth, sessionId).catch(() => ({
      sessionStatus: "UNKNOWN",
      baselineRestored: false,
    }));
    const closed =
      cleanup.sessionStatus === "DONE" || cleanup.sessionStatus === "FAILED";
    if (rawName === undefined) {
      // e5 không ghi được raw (chết trước khi ghi) — điều phối ghi thay để
      // mọi lần chạy đều có file (§7), đánh dấu rõ người ghi
      const classification = classifyE5Run({
        clockStable: false,
        t3: undefined,
        tDecision: undefined,
        harnessError: `e5 không ghi raw (exit ${String(exitCode)}): ${child.output().slice(-2000)}`,
      });
      const file = writeResult("E5", measureGeometry(), {
        preregistrationCommit: status.commit,
        arm: "flag-level",
        cell,
        sessionId,
        orchestratorWritten: true,
        classification,
      });
      return done(file.split("/").pop(), exitCode, classification, cleanup);
    }
    const raw = JSON.parse(readFileSync(resolve(RAW_DIR, rawName), "utf8")) as {
      data?: { classification?: E5RunClass };
    };
    const classification = raw.data?.classification ?? {
      valid: false,
      reasons: ["raw-thieu-phan-loai"],
      rolledBack: false,
    };
    if (!closed || !cleanup.baselineRestored) {
      classification.valid = false;
      classification.reasons.push("cleanup-failed");
    }
    return done(rawName, exitCode, classification, cleanup);
  } catch (err: unknown) {
    const cleanup =
      sessionId === ""
        ? {
            sessionStatus: "NONE",
            baselineRestored: await ruleBaselineRestored().catch(() => false),
          }
        : await cleanupSession(auth, sessionId).catch(() => ({
            sessionStatus: "UNKNOWN",
            baselineRestored: false,
          }));
    const message = err instanceof Error ? err.message : String(err);
    if (attempt === 1 && message.includes("cổng sức khỏe")) throw err;
    return done(
      undefined,
      undefined,
      {
        valid: false,
        reasons: [`harness-error: ${message}`],
        rolledBack: false,
      },
      cleanup,
    );
  }
}

// ------------------------------------------------------------------ điều phối

const services: RunningService[] = [];
const managed: Managed[] = [];
let exitCode = 0;

try {
  await startPrometheus(prometheusUrl);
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
      "50",
      "--duration",
      // Dài hơn trần bước CI để tải không bao giờ là thứ kết thúc trước;
      // harness tự giết tải ở teardown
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
    const rate = await promScalar(
      prometheusUrl,
      'sum(rate(http_server_request_duration_seconds_count{job="sample-app"}[1m]))',
    );
    if (rate !== undefined && rate > 0) break;
    if (!load.alive())
      throw new Error(`tải chết trước cổng sức khỏe:\n${load.output()}`);
    if (Date.now() > seriesDeadline)
      throw new Error("Prometheus không thấy series sample-app trong 240s");
    await sleep(5_000);
  }
  console.log("cổng sức khỏe đạt: Prometheus thấy lưu lượng sample-app");

  for (
    let attempt = 1;
    attempt <= maxAttempts && validCount() < runsTarget;
    attempt += 1
  ) {
    // Đăng nhập lại mỗi lần thử: một ô kéo hàng giờ, token không sống lâu đến vậy
    const auth = await loginCore(values.core, values.email, values.password);
    const record = await runAttempt(attempt, auth, load);
    attempts.push(record);
    console.log(
      `lần thử ${String(attempt)}: hợp lệ=${String(record.classification.valid)} rollback=${String(record.classification.rolledBack)} lý do=[${record.classification.reasons.join(",")}] (${String(validCount())}/${String(runsTarget)})`,
    );
    writer.writePartial(snapshot(false));
    if (attempts.length >= 4 && invalidRatio() > 0.3) {
      stoppedEarly = true;
      console.log(
        `dừng ô: tỉ lệ bị loại ${String(Math.round(invalidRatio() * 100))}% > 30% — chẩn đoán trước khi chạy tiếp`,
      );
      break;
    }
  }

  const complete = validCount() >= runsTarget;
  console.log(
    `ô ${cell}: hợp lệ ${String(validCount())}/${String(runsTarget)} sau ${String(attempts.length)} lần thử`,
  );
  if (!complete) exitCode = 1;
  if (smoke && attempts.length === 0) exitCode = 1;
} catch (err: unknown) {
  harnessError = err instanceof Error ? err.message : String(err);
  console.error("E5-CI hỏng:", err);
  exitCode = 1;
} finally {
  writer.writeFinal(snapshot(true));
  console.log(`Đã ghi ${writer.file}`);
  for (const m of [...managed].reverse()) await m.stop();
  for (const s of [...services].reverse()) await s.stop();
  await stopPrometheus();
  await admin.$disconnect();
}
process.exit(exitCode);
