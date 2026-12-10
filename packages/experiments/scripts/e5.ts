import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { env, METRICS_PROVIDER } from "@udp/config";
import { createPrismaClient } from "@udp/db";
import { decisionSchema, type Decision } from "@udp/shared-types";
import {
  blastEstimate,
  classifyE5Run,
  clockOffsetMs,
  cohortClearedAt,
  decompose,
  E5_CELLS,
  E5_FAULTS,
  e5FaultTargets,
  errorRateBetween,
  firstScrapeAfter,
  measureGeometry,
  PREREGISTRATION,
  preregistrationStatus,
  sumBlast,
  sumCounterSample,
  writeResult,
  type CounterSample,
  type E5Blast,
  type E5Cell,
  type E5Marks,
} from "../src/index.js";

/**
 * **E5** (§14) [v4.8] — MỘT lần đo MTTD/MTTR của auto-rollback nhánh flag-level,
 * theo ĐÚNG `docs/measurements/E5-preregistration.md`. Chạy lại ≥ 10 lần mỗi ô;
 * dựng hạ tầng + rollout: `pnpm --filter @udp/experiments e5-setup` (máy dev)
 * hoặc `e5-ci` (runner CI), runbook ở `docs/measurements/kiem-chung-con-no.md`
 * (mục E5).
 *
 *   pnpm --filter @udp/experiments e5 --session <rolloutSessionId> --cell 5xx
 *
 * TỪ CHỐI chạy nếu file đăng ký trước chưa từng commit hoặc có sửa đổi chưa
 * commit — phép đo gắn với MỘT phiên bản giả thuyết cố định (hash ghi vào kết quả).
 *
 * Hai instance sample-app (3010/3011), tải chia đều ở mọi ô (§2): ô
 * 5xx/latency/đối chứng âm bơm lỗi ở CẢ hai instance, ô partial chỉ 3011
 * (§4). Mốc: T0 = `fault-on` sớm nhất của các instance bị bơm; T_scrape =
 * `lastScrape` đầu tiên sau T0 của đúng các instance bị bơm, hiệu chỉnh theo
 * độ lệch đồng hồ Prometheus đo ở đầu và cuối lần chạy; T_breach1 /
 * T_decision từ `rollout_sessions.last_decision.at` (đồng hồ S3) — đọc
 * session TRƯỚC mọi truy vấn Prometheus trong mỗi vòng poll 1 s; T3 = mốc
 * `cohort-cleared` muộn nhất của các instance bị bơm (nhóm dò rời `on` xong
 * ở mọi instance mới là hết bị ảnh hưởng); blast radius = tổng `servedOn`
 * chốt tại T3 của các instance. Số từng instance ghi riêng trong raw để đọc
 * lại được mọi cách gộp khác. Sau T_decision tiếp tục bơm lỗi
 * `--post-seconds` và lưu chuỗi bộ đếm gộp để tính tỉ lệ lỗi người dùng
 * trước/sau (đối chứng âm).
 *
 * Mọi lần chạy đều ghi raw — kể cả lần hỏng hạ tầng (§7 của file đăng ký):
 * lỗi giữa chừng vẫn ghi file kèm `harnessError` và phân loại lý do loại.
 */

const { values } = parseArgs({
  options: {
    session: { type: "string" },
    apps: {
      type: "string",
      default: "http://127.0.0.1:3010,http://127.0.0.1:3011",
    },
    fault: { type: "string" },
    arm: { type: "string", default: "flag-level" },
    cell: { type: "string", default: "5xx" },
    "post-seconds": { type: "string", default: "60" },
    rps: { type: "string", default: "50" },
    "timeout-minutes": { type: "string", default: "20" },
    note: { type: "string" },
  },
});

/** Hằng của file đăng ký trước (§2): tỉ trọng checkout của tải, tỉ lệ canary */
const CHECKOUT_SHARE = 0.7;
const CANARY_SHARE = 0.2;
/** Lệch đồng hồ giữa đầu và cuối lần chạy lớn hơn chừng này ⇒ lần chạy không hợp lệ */
const MAX_CLOCK_DRIFT_MS = 250;

const status = preregistrationStatus();
if (status.commit === undefined || status.dirty) {
  console.error(
    `${PREREGISTRATION} ${status.commit === undefined ? "chưa từng được commit" : "có sửa đổi chưa commit"} — E5 không chạy khi giả thuyết chưa được đóng băng`,
  );
  process.exit(1);
}
const sessionId: string = values.session ?? "";
if (sessionId === "") {
  console.error("thiếu --session <rolloutSessionId>");
  process.exit(1);
}
if (!(E5_CELLS as readonly string[]).includes(values.cell)) {
  console.error(`--cell phải thuộc {${E5_CELLS.join(", ")}}`);
  process.exit(1);
}
const cell = values.cell as E5Cell;
const fault = values.fault ?? E5_FAULTS[cell];
const apps = values.apps.split(",").map((a) => a.trim());
const faultTargets = e5FaultTargets(cell, apps.length);
const scrapeInstances = apps.map(
  (a) => `host.docker.internal:${new URL(a).port}`,
);

const admin = createPrismaClient({
  connectionString: env.DATABASE_URL_DIRECT,
  max: 2,
  cacheKey: `__udp_prisma_e5_${randomUUID()}`,
});

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

async function session() {
  const row = await admin.rolloutSession.findUniqueOrThrow({
    where: { id: sessionId },
    select: {
      status: true,
      lastStepAt: true,
      lastDecision: true,
      metricWindowSeconds: true,
    },
  });
  const parsed = decisionSchema.safeParse(row.lastDecision);
  return { ...row, decision: parsed.success ? parsed.data : undefined };
}

async function prometheus(path: string): Promise<unknown> {
  const res = await fetch(`${env.PROMETHEUS_URL}${path}`);
  if (!res.ok) throw new Error(`Prometheus ${path} → ${String(res.status)}`);
  return res.json();
}

/** Độ lệch đồng hồ Prometheus − máy đo, median của 5 lần hỏi `time()` */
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

/** `lastScrape` thô của từng instance sample-app theo nhãn instance */
async function lastScrapes(): Promise<Map<string, number>> {
  const body = (await prometheus("/api/v1/targets")) as {
    data: {
      activeTargets: { labels: Record<string, string>; lastScrape: string }[];
    };
  };
  const out = new Map<string, number>();
  for (const target of body.data.activeTargets) {
    if (target.labels["job"] !== "sample-app") continue;
    const instance = target.labels["instance"];
    if (instance !== undefined)
      out.set(instance, Date.parse(target.lastScrape));
  }
  return out;
}

interface TimelineEvent {
  type: string;
  at: number;
  blast?: E5Blast;
}
interface Timeline {
  events: TimelineEvent[];
  blastRadius: E5Blast;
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

const timelinesOf = async (): Promise<Timeline[]> =>
  (await Promise.all(
    apps.map((base) => appJson(base, "/chaos/timeline")),
  )) as Timeline[];

// Trạng thái tích lũy để raw vẫn ghi được khi hỏng giữa chừng (§7)
const marks: E5Marks = { t0: 0 };
const ticks: Decision[] = [];
const counters: CounterSample[] = [];
const scrapeObservations: number[][] = apps.map(() => []);
let finalStatus = "";
let offsetStart = 0;
let offsetEnd = 0;
let finalTimelines: Timeline[] = [];
let harnessError: string | undefined;

try {
  // Chờ canary ổn định: sau bậc cuối + window + độ trễ scrape + 30 s (đăng ký trước)
  const start = await session();
  if (start.status !== "IN_PROGRESS" || start.lastStepAt === null) {
    throw new Error(
      `session không ở IN_PROGRESS có bậc (status ${start.status})`,
    );
  }
  const settleAt =
    start.lastStepAt.getTime() +
    (start.metricWindowSeconds +
      METRICS_PROVIDER.defaultScrapeLagSeconds +
      30) *
      1000;
  if (Date.now() < settleAt) await sleep(settleAt - Date.now());

  offsetStart = await clockOffset();
  for (const base of apps) await appJson(base, "/chaos/session", "POST");
  for (const i of faultTargets) {
    const base = apps[i];
    if (base !== undefined) await appJson(base, `/chaos/${fault}`, "POST");
  }
  const first = await timelinesOf();
  const faultOns = faultTargets.flatMap((i) =>
    (first[i]?.events ?? [])
      .filter((e) => e.type === "fault-on")
      .map((e) => e.at),
  );
  marks.t0 = faultOns.length > 0 ? Math.min(...faultOns) : Date.now();

  const deadline = Date.now() + Number(values["timeout-minutes"]) * 60_000;
  const postMs = Number(values["post-seconds"]) * 1000;
  let lastSeenAt = 0;
  const seenScrapes = apps.map(() => new Set<number>());
  while (Date.now() < deadline) {
    await sleep(1_000);
    // Session TRƯỚC: T_decision không bị trễ thêm bởi các truy vấn Prometheus
    const s = await session();
    const d = s.decision;
    if (d !== undefined && d.at > lastSeenAt && d.at >= marks.t0) {
      lastSeenAt = d.at;
      ticks.push(d);
      if (d.breach) marks.tBreach1 ??= d.at;
      if (d.decision === "ROLLBACK") marks.tDecision = d.at;
    }
    finalStatus = s.status;
    const timelines = await timelinesOf();
    counters.push(
      sumCounterSample(
        Date.now(),
        timelines.map((x) => x.blastRadius),
      ),
    );
    marks.t3 ??= cohortClearedAt(
      faultTargets.map(
        (i) =>
          timelines[i]?.events.find((e) => e.type === "cohort-cleared")?.at,
      ),
    );
    const scrapes = await lastScrapes();
    for (const [i, instance] of scrapeInstances.entries()) {
      const raw = scrapes.get(instance);
      const seen = seenScrapes[i];
      if (raw !== undefined && seen !== undefined && !seen.has(raw)) {
        seen.add(raw);
        scrapeObservations[i]?.push(raw);
      }
    }
    const closed = s.status !== "IN_PROGRESS" && s.status !== "PAUSED";
    // Đóng rồi: chờ đủ cửa sổ sau T_decision VÀ đã có T3 (hoặc hết cửa sổ)
    if (closed && Date.now() >= (marks.tDecision ?? Date.now()) + postMs) break;
  }
  finalTimelines = await timelinesOf();
  for (const base of apps) await appJson(base, "/chaos/reset", "POST");
  offsetEnd = await clockOffset();
} catch (err: unknown) {
  harnessError = err instanceof Error ? err.message : String(err);
  console.error("E5 hỏng giữa chừng, vẫn ghi raw:", err);
  // Dọn lỗi chaos kể cả khi hỏng — instance còn bơm lỗi sẽ làm bẩn lần sau
  for (const base of apps) {
    await appJson(base, "/chaos/reset", "POST").catch(() => undefined);
  }
  if (offsetEnd === 0 && offsetStart !== 0) {
    offsetEnd = await clockOffset().catch(() => offsetStart);
  }
} finally {
  await admin.$disconnect();
}

const offset = (offsetStart + offsetEnd) / 2;
const perInstanceScrape = faultTargets.map((i) =>
  firstScrapeAfter(scrapeObservations[i] ?? [], marks.t0, offset),
);
const tScrapeCandidates = perInstanceScrape.filter(
  (x): x is number => x !== undefined,
);
if (tScrapeCandidates.length > 0)
  marks.tScrape = Math.min(...tScrapeCandidates);

let breakdown: ReturnType<typeof decompose> | undefined;
try {
  breakdown = decompose(marks);
} catch (err: unknown) {
  harnessError ??= err instanceof Error ? err.message : String(err);
}
const postMs = Number(values["post-seconds"]) * 1000;
const decisionAt = marks.tDecision;
const negativeControl =
  decisionAt === undefined
    ? undefined
    : {
        errorRateBefore: errorRateBetween(
          counters,
          decisionAt - postMs,
          decisionAt,
        ),
        errorRateAfter: errorRateBetween(
          counters,
          decisionAt,
          decisionAt + postMs,
        ),
      };
const perInstance = apps.map((base, i) => {
  const timeline = finalTimelines[i];
  const cleared = timeline?.events.find((e) => e.type === "cohort-cleared");
  return {
    app: base,
    scrapeInstance: scrapeInstances[i],
    faulted: faultTargets.includes(i),
    faultOnAt: timeline?.events.find((e) => e.type === "fault-on")?.at,
    tScrape: faultTargets.includes(i)
      ? perInstanceScrape[faultTargets.indexOf(i)]
      : undefined,
    cohortClearedAt: cleared?.at,
    blastAtT3: cleared?.blast,
    blastRadiusFinal: timeline?.blastRadius,
    timeline: timeline?.events ?? [],
  };
});
const blastAtT3Parts = perInstance
  .map((p) => p.blastAtT3)
  .filter((b): b is E5Blast => b !== undefined);
const clock = {
  offsetStartMs: offsetStart,
  offsetEndMs: offsetEnd,
  stable: Math.abs(offsetEnd - offsetStart) <= MAX_CLOCK_DRIFT_MS,
};
const classification = classifyE5Run({
  clockStable: clock.stable,
  t3: marks.t3,
  tDecision: marks.tDecision,
  harnessError,
});
const result = {
  preregistrationCommit: status.commit,
  arm: values.arm,
  cell,
  fault,
  faultTargets: faultTargets.map((i) => apps[i]),
  sessionId,
  apps,
  finalStatus,
  clock,
  marks,
  breakdown,
  blastRadiusAtT3:
    blastAtT3Parts.length > 0 ? sumBlast(blastAtT3Parts) : undefined,
  blastEstimate:
    breakdown === undefined
      ? undefined
      : blastEstimate(
          breakdown,
          Number(values.rps),
          CHECKOUT_SHARE,
          CANARY_SHARE,
        ),
  negativeControl,
  classification,
  ...(harnessError === undefined ? {} : { harnessError }),
  ticks,
  counters,
  perInstance,
};
console.log(
  JSON.stringify({ marks, breakdown, negativeControl, clock, classification }),
);
const file = writeResult("E5", measureGeometry(), result, values.note);
console.log(`Đã ghi ${file}`);
