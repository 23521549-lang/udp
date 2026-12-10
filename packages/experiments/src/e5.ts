import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * E5 (§14) [v4.8] — phần THUẦN của harness: phân rã MTTD từ các mốc QUAN SÁT được,
 * và kiểm file đăng ký giả thuyết trước. Định nghĩa khớp đúng
 * `docs/measurements/E5-preregistration.md` — đổi ở đây là đổi phép đo, phải đi
 * kèm một amendment có ngày trong file đó.
 *
 * Mốc (một miền đồng hồ — mọi thành phần trên cùng máy):
 *   T0        — bơm lỗi (`fault-on` trong timeline của sample-app)
 *   T_scrape  — lần scrape ĐẦU TIÊN của Prometheus sau T0 (`/api/v1/targets`)
 *   T_breach1 — tick phân tích đầu tiên có `breach = true` (`last_decision.at`)
 *   T_decision— tick ra ROLLBACK (`last_decision.at` / `metric_snapshot.at`)
 *   T3        — user cuối của nhóm dò rời `on` (`cohort-cleared`)
 */

export interface E5Marks {
  t0: number;
  tScrape?: number | undefined;
  tBreach1?: number | undefined;
  tDecision?: number | undefined;
  t3?: number | undefined;
}

export interface E5Breakdown {
  /** T_scrape − T0 */
  scrapeLagMs: number | undefined;
  /** T_breach1 − T_scrape: lấp cửa sổ + chờ tick phân tích (không tách được từ ngoài) */
  detectMs: number | undefined;
  /** T_decision − T_breach1: xác nhận chuỗi vượt ngưỡng liên tiếp */
  streakConfirmMs: number | undefined;
  /** T_decision − T0 */
  mttdMs: number | undefined;
  /** T3 − T_decision */
  mttrMs: number | undefined;
}

const gap = (
  later: number | undefined,
  earlier: number | undefined,
): number | undefined =>
  later === undefined || earlier === undefined ? undefined : later - earlier;

export function decompose(marks: E5Marks): E5Breakdown {
  for (const [name, value] of [
    ["tScrape", marks.tScrape],
    ["tBreach1", marks.tBreach1],
    ["tDecision", marks.tDecision],
    ["t3", marks.t3],
  ] as const) {
    if (value !== undefined && value < marks.t0) {
      throw new RangeError(
        `${name} trước T0 — sai miền đồng hồ hoặc sai phiên`,
      );
    }
  }
  return {
    scrapeLagMs: gap(marks.tScrape, marks.t0),
    detectMs: gap(marks.tBreach1, marks.tScrape),
    streakConfirmMs: gap(marks.tDecision, marks.tBreach1),
    mttdMs: gap(marks.tDecision, marks.t0),
    mttrMs: gap(marks.t3, marks.tDecision),
  };
}

/**
 * Blast radius theo ĐÚNG thiết kế: request được PHỤC VỤ nhánh lỗi trong [T0, T3]
 * — sample-app đếm `servedOn` từ lúc bơm và chốt nó tại T3. Ước lượng đối chiếu:
 * (MTTD + MTTR) × RPS × tỉ trọng checkout × tỉ lệ canary — khoảng [T0, T3] gồm CẢ
 * thời gian phát hiện, nên với MTTD như nhau giữa các nhánh, tỉ số blast radius là
 * tỉ số (MTTD + MTTR), KHÔNG phải tỉ số MTTR.
 */
export function blastEstimate(
  breakdown: Pick<E5Breakdown, "mttdMs" | "mttrMs">,
  rps: number,
  checkoutShare: number,
  canaryShare: number,
): number | undefined {
  if (breakdown.mttdMs === undefined || breakdown.mttrMs === undefined) {
    return undefined;
  }
  return (
    ((breakdown.mttdMs + breakdown.mttrMs) / 1000) *
    rps *
    checkoutShare *
    canaryShare
  );
}

/** Một lần đọc bộ đếm tích luỹ của sample-app (`/chaos/timeline`) */
export interface CounterSample {
  at: number;
  servedAll: number;
  failedAll: number;
}

/**
 * Tỉ lệ lỗi người dùng trong [from, to] từ chuỗi bộ đếm TÍCH LUỸ — đối chứng âm
 * của E5 so cửa sổ 60 s trước và sau T_decision. Dùng mẫu gần nhất ở mỗi đầu
 * (mẫu đầu tiên ≥ from, mẫu cuối cùng ≤ to); thiếu mẫu ⇒ `undefined`.
 */
export function errorRateBetween(
  series: readonly CounterSample[],
  from: number,
  to: number,
): number | undefined {
  const start = series.find((s) => s.at >= from);
  const end = [...series].reverse().find((s) => s.at <= to);
  if (start === undefined || end === undefined || end.at <= start.at) {
    return undefined;
  }
  const served = end.servedAll - start.servedAll;
  return served <= 0 ? undefined : (end.failedAll - start.failedAll) / served;
}

/**
 * Độ lệch đồng hồ Prometheus so với máy đo (ms): Prometheus chạy trong VM của
 * Docker Desktop — đồng hồ riêng. Từ một lần hỏi `time()` bọc giữa hai mốc
 * `Date.now()`: offset = t_prom − (trước + sau) / 2.
 */
export function clockOffsetMs(
  promSeconds: number,
  before: number,
  after: number,
): number {
  return promSeconds * 1000 - (before + after) / 2;
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const PREREGISTRATION = "docs/measurements/E5-preregistration.md";

export interface PreregistrationStatus {
  /** Commit gần nhất chạm file; `undefined` = chưa từng commit */
  commit: string | undefined;
  /** File có sửa đổi chưa commit */
  dirty: boolean;
}

export function preregistrationStatus(
  root: string = repoRoot,
): PreregistrationStatus {
  const git = (args: string[]): string =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const commit = git(["log", "-1", "--format=%H", "--", PREREGISTRATION]);
  const dirty =
    git(["status", "--porcelain", "--", PREREGISTRATION]).length > 0;
  return { commit: commit.length > 0 ? commit : undefined, dirty };
}

// ------------------------------------------------- lưới lỗi hai instance (§4)

export const E5_CELLS = [
  "5xx",
  "partial",
  "latency",
  "negative-control",
] as const;
export type E5Cell = (typeof E5_CELLS)[number];

/** Lệnh chaos của từng ô — đúng bảng §4 của file đăng ký trước */
export const E5_FAULTS: Record<E5Cell, string> = {
  "5xx": "error-rate?p=0.3&scope=flag-on",
  partial: "error-rate?p=0.3&scope=flag-on",
  latency: "latency?ms=800&rampSeconds=60&scope=flag-on",
  "negative-control": "error-rate?p=0.3&scope=shared",
};

/**
 * Instance bị bơm lỗi theo ô (§4): 5xx/latency/đối chứng âm bơm CẢ hai
 * instance; partial chỉ instance thứ hai (3011 — "lỗi chỉ ở một phần pod").
 * Trả chỉ số vào danh sách app của harness.
 */
export function e5FaultTargets(cell: E5Cell, appCount: number): number[] {
  if (cell === "partial") return appCount > 1 ? [1] : [0];
  return Array.from({ length: appCount }, (_, i) => i);
}

/** Bộ đếm blast của một instance tại mốc chốt (hình dạng của sample-app) */
export interface E5Blast {
  servedOn: number;
  failedOn: number;
  failedAll: number;
  servedAll: number;
}

/** Blast radius toàn hệ = tổng các instance bị bơm (instance không bơm đếm 0) */
export function sumBlast(parts: readonly E5Blast[]): E5Blast {
  return parts.reduce<E5Blast>(
    (acc, p) => ({
      servedOn: acc.servedOn + p.servedOn,
      failedOn: acc.failedOn + p.failedOn,
      failedAll: acc.failedAll + p.failedAll,
      servedAll: acc.servedAll + p.servedAll,
    }),
    { servedOn: 0, failedOn: 0, failedAll: 0, servedAll: 0 },
  );
}

/** Một mẫu bộ đếm gộp từ mọi instance tại cùng một vòng poll */
export function sumCounterSample(
  at: number,
  parts: readonly { servedAll: number; failedAll: number }[],
): CounterSample {
  return {
    at,
    servedAll: parts.reduce((s, p) => s + p.servedAll, 0),
    failedAll: parts.reduce((s, p) => s + p.failedAll, 0),
  };
}

/**
 * T3 hai instance: nhóm dò rời `on` xong khi MỌI instance bị bơm đã
 * `cohort-cleared` — T3 là mốc muộn nhất trong số đó; thiếu một instance
 * là chưa có T3 (lần chạy bị loại theo sổ nợ).
 */
export function cohortClearedAt(
  clearedAts: readonly (number | undefined)[],
): number | undefined {
  if (clearedAts.length === 0 || clearedAts.some((x) => x === undefined))
    return undefined;
  return Math.max(...(clearedAts as number[]));
}

/**
 * T_scrape hai instance: lần scrape đầu tiên sau T0 của ĐÚNG các instance bị
 * bơm (§5) — tín hiệu vào Prometheus ở lần scrape sớm nhất trong số đó.
 * `observations` là các `lastScrape` thô đã quan sát của một instance;
 * hiệu chỉnh bằng độ lệch đồng hồ trung bình đầu/cuối.
 */
export function firstScrapeAfter(
  observations: readonly number[],
  t0: number,
  offsetMs: number,
): number | undefined {
  const after = observations
    .map((raw) => raw - offsetMs)
    .filter((corrected) => corrected > t0)
    .sort((a, b) => a - b);
  return after[0];
}

// ------------------------------------------------------------ phân loại lần chạy

export interface E5RunClass {
  valid: boolean;
  reasons: string[];
  rolledBack: boolean;
}

export interface E5RunClassInput {
  clockStable: boolean;
  t3: number | undefined;
  tDecision: number | undefined;
  harnessError: string | undefined;
}

/**
 * Luật loại của sổ nợ E5: `clock.stable = false`, thiếu `marks.t3`, hoặc
 * session không ROLLBACK trong 20 phút ⇒ lần chạy không hợp lệ (vẫn giữ
 * file, ghi lý do). Hỏng hạ tầng cũng là một lý do loại có tên.
 */
export function classifyE5Run(input: E5RunClassInput): E5RunClass {
  const reasons: string[] = [];
  if (input.harnessError !== undefined)
    reasons.push(`harness-error: ${input.harnessError}`);
  if (!input.clockStable) reasons.push("clock-unstable");
  if (input.t3 === undefined) reasons.push("missing-t3");
  if (input.tDecision === undefined) reasons.push("no-rollback-20m");
  return {
    valid: reasons.length === 0,
    reasons,
    rolledBack: input.tDecision !== undefined,
  };
}
