import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * E6 (§14) — phần THUẦN của harness: tham số đóng băng, phân loại lần chạy
 * hợp lệ, luật verdict và kiểm file đăng ký giả thuyết trước. Định nghĩa khớp
 * đúng `docs/measurements/E6-preregistration.md` — đổi ở đây là đổi phép đo,
 * phải đi kèm một amendment có ngày trong file đó. Test đối chiếu bảng tham số
 * của file đăng ký với `E6_PARAMS` để hai bên không trôi khỏi nhau.
 */

export const E6_PREREGISTRATION = "docs/measurements/E6-preregistration.md";

/** Tham số đóng băng của file đăng ký E6 §2 — tên khóa khớp hàng của bảng */
export const E6_PARAMS = {
  scrape_interval_seconds: 15,
  metric_window_seconds: 60,
  analysis_interval_seconds: 30,
  error_rate: 0.05,
  relative_error_rate: 1.5,
  latency_p99_ms: 500,
  min_errors: 5,
  warm_up_requests: 100,
  step_percent: 20,
  step_interval_seconds: 3_600,
  spike_seconds: 10,
  spike_tolerance_seconds: 2,
  observe_seconds: 300,
  breach_observe_window_seconds: 180,
  max_clock_drift_ms: 250,
  valid_runs_per_arm: 20,
  max_attempts_per_arm: 30,
  control_min_rollbacks: 19,
  load_rps: 50,
} as const;

export type E6ParamName = keyof typeof E6_PARAMS;

/**
 * Tham số tạo rollout của một tay đo — đúng hình dạng body `POST /rollouts`
 * của Service 1 (mẫu `e5-setup`), mọi giá trị lấy từ `E6_PARAMS` để bảng của
 * file đăng ký và mã không trôi khỏi nhau.
 */
export function e6RolloutParams(arm: 1 | 2) {
  return {
    thresholds: {
      errorRate: E6_PARAMS.error_rate,
      relativeErrorRate: E6_PARAMS.relative_error_rate,
      latencyP99Ms: E6_PARAMS.latency_p99_ms,
      minErrors: E6_PARAMS.min_errors,
      maxConsecutiveBreaches: arm,
    },
    stepPercent: E6_PARAMS.step_percent,
    stepIntervalSeconds: E6_PARAMS.step_interval_seconds,
    analysisIntervalSeconds: E6_PARAMS.analysis_interval_seconds,
    metricWindowSeconds: E6_PARAMS.metric_window_seconds,
    warmUpRequests: E6_PARAMS.warm_up_requests,
  } as const;
}

/** Đọc bảng tham số của file đăng ký: hàng `| \`tên\` | giá trị |` */
export function parsePreregistrationParams(
  markdown: string,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of markdown.split("\n")) {
    const match =
      /^\|\s*`([a-z0-9_]+)`\s*\|\s*([0-9]+(?:[.,][0-9]+)?)\s*\|/.exec(line);
    if (match === null) continue;
    const [, name, raw] = match;
    if (name === undefined || raw === undefined) continue;
    out.set(name, Number(raw.replace(",", ".")));
  }
  return out;
}

export interface PreregistrationStatus {
  /** Commit gần nhất chạm file; `undefined` = chưa từng commit */
  commit: string | undefined;
  /** File có sửa đổi chưa commit */
  dirty: boolean;
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export function e6PreregistrationStatus(
  root: string = repoRoot,
  file: string = E6_PREREGISTRATION,
): PreregistrationStatus {
  const git = (args: string[]): string =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  // Repo chưa có commit nào thì `git log` ném — đó cũng là "chưa từng commit"
  let commit = "";
  try {
    commit = git(["log", "-1", "--format=%H", "--", file]);
  } catch {
    commit = "";
  }
  const dirty = git(["status", "--porcelain", "--", file]).length > 0;
  return { commit: commit.length > 0 ? commit : undefined, dirty };
}

/** Một tick quyết định của Service 3, rút gọn từ `last_decision` */
export interface E6Tick {
  at: number;
  decision: string;
  breach: boolean;
  breachStreak: number;
  /** `detail.code` của tick; `null` khi hàng cũ không có detail */
  detailCode: string | null;
  /** `metricSnapshot.canary.requestCount` của tick, nếu có snapshot */
  canaryRequests: number | undefined;
}

/** Dữ kiện của một lần thử, harness thu tại chỗ — phân loại là hàm thuần trên đây */
export interface E6RunInput {
  arm: 1 | 2;
  /** `fault-on` sớm nhất của hai instance (epoch ms) */
  t0: number;
  /** `fault-off` của từng instance bị bơm (epoch ms) */
  faultOffAt: readonly number[];
  /** Request canary trong cửa sổ ở tick nền ngay trước gai */
  baselineCanaryRequests: number | undefined;
  ticks: readonly E6Tick[];
  /** |lệch đồng hồ cuối − đầu| của Prometheus (ms) */
  clockDriftMs: number;
  loadAlive: boolean;
  /** Mốc cuối quan sát thật (epoch ms) — harness poll tới đây */
  observedUntil: number;
}

export interface E6RunClass {
  valid: boolean;
  /** Mã lý do không hợp lệ; rỗng khi hợp lệ */
  reasons: string[];
  /** Rollback do phân tích trong cửa sổ quan sát (quyết định ROLLBACK, detail BREACH) */
  analysisRollback: boolean;
  rollbackAt: number | undefined;
  tBreach1: number | undefined;
  /** Pha của lần breach đầu: T_breach1 − T0 (ms) */
  phaseMs: number | undefined;
}

const analysisRollbackTick = (input: E6RunInput): E6Tick | undefined =>
  input.ticks.find(
    (t) =>
      t.decision === "ROLLBACK" &&
      t.detailCode === "BREACH" &&
      t.at >= input.t0 &&
      t.at <= input.t0 + E6_PARAMS.observe_seconds * 1_000,
  );

export function classifyRun(input: E6RunInput): E6RunClass {
  const reasons: string[] = [];
  const rollback = analysisRollbackTick(input);
  const breachWindowEnd =
    input.t0 + E6_PARAMS.breach_observe_window_seconds * 1_000;
  const firstBreach = input.ticks.find(
    (t) => t.breach && t.at >= input.t0 && t.at <= breachWindowEnd,
  );

  if (
    input.baselineCanaryRequests === undefined ||
    input.baselineCanaryRequests < E6_PARAMS.warm_up_requests
  ) {
    reasons.push("warmup-below-threshold");
  }
  if (firstBreach === undefined) reasons.push("no-breach-observed");

  const spikeMin =
    (E6_PARAMS.spike_seconds - E6_PARAMS.spike_tolerance_seconds) * 1_000;
  const spikeMax =
    (E6_PARAMS.spike_seconds + E6_PARAMS.spike_tolerance_seconds) * 1_000;
  if (
    input.faultOffAt.length === 0 ||
    input.faultOffAt.some(
      (at) => at - input.t0 < spikeMin || at - input.t0 > spikeMax,
    )
  ) {
    reasons.push("spike-duration-out-of-tolerance");
  }
  if (input.clockDriftMs > E6_PARAMS.max_clock_drift_ms) {
    reasons.push("clock-drift");
  }
  if (!input.loadAlive) reasons.push("load-died");
  const observedEnough =
    rollback !== undefined ||
    input.observedUntil >= input.t0 + E6_PARAMS.observe_seconds * 1_000;
  if (!observedEnough) reasons.push("observation-short");

  return {
    valid: reasons.length === 0,
    reasons,
    analysisRollback: rollback !== undefined,
    rollbackAt: rollback?.at,
    tBreach1: firstBreach?.at,
    phaseMs: firstBreach === undefined ? undefined : firstBreach.at - input.t0,
  };
}

/**
 * Mô hình đuôi cửa sổ của file đăng ký §1: lần breach được đếm thứ hai cần một
 * tick ở ≥ T_breach1 + cửa sổ mà cửa sổ trượt của nó còn chứa lỗi gai — tức
 * T_breach1 nằm trước lúc gai tắt. Chỉ để phân tích pha, không đổi verdict.
 */
export function predictedSecondBreach(args: {
  tBreach1: number;
  faultOffAt: number;
}): boolean {
  return args.tBreach1 < args.faultOffAt;
}

/** Khoảng tin cậy Wilson 95% cho tỉ lệ k/n */
export function wilson95(
  k: number,
  n: number,
): { low: number; high: number } | undefined {
  if (n <= 0) return undefined;
  const z = 1.959_964;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half =
    (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return {
    low: Math.max(0, center - half),
    high: Math.min(1, center + half),
  };
}

export type E6Verdict =
  "PASS" | "FAIL" | "CONTROL_PASS" | "INVALID_MEASUREMENT" | "BLOCKED";

export interface E6ArmVerdict {
  arm: 1 | 2;
  verdict: E6Verdict;
  attempts: number;
  validRuns: number;
  /** Số lần rollback do phân tích trong các lần HỢP LỆ */
  rollbacks: number;
  wilson95: { low: number; high: number } | undefined;
}

/**
 * Luật verdict đóng băng (file đăng ký §4): tay 1 đạt đối chứng khi rollback
 * ≥ `control_min_rollbacks`; tay 2 ĐẠT khi 0 rollback. Chưa đủ lần hợp lệ
 * khi chạm trần thử là BLOCKED — không kết luận thay bằng số lần ít hơn.
 */
export function armVerdict(
  arm: 1 | 2,
  runs: readonly E6RunClass[],
  attempts: number,
): E6ArmVerdict {
  const valid = runs.filter((r) => r.valid);
  const rollbacks = valid.filter((r) => r.analysisRollback).length;
  const base = {
    arm,
    attempts,
    validRuns: valid.length,
    rollbacks,
    wilson95: wilson95(rollbacks, valid.length),
  };
  if (valid.length < E6_PARAMS.valid_runs_per_arm) {
    return { ...base, verdict: "BLOCKED" };
  }
  if (arm === 1) {
    return {
      ...base,
      verdict:
        rollbacks >= E6_PARAMS.control_min_rollbacks
          ? "CONTROL_PASS"
          : "INVALID_MEASUREMENT",
    };
  }
  return { ...base, verdict: rollbacks === 0 ? "PASS" : "FAIL" };
}
