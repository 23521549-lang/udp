import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  armVerdict,
  classifyRun,
  E6_PARAMS,
  E6_PREREGISTRATION,
  e6PreregistrationStatus,
  e6RolloutParams,
  parsePreregistrationParams,
  predictedSecondBreach,
  wilson95,
  type E6RunClass,
  type E6RunInput,
  type E6Tick,
} from "../src/e6.js";

const repoRoot = resolve(__dirname, "../../..");

describe("đăng ký trước E6", () => {
  it("bảng tham số của file đăng ký khớp hằng số của harness", () => {
    const md = readFileSync(join(repoRoot, E6_PREREGISTRATION), "utf8");
    const table = parsePreregistrationParams(md);
    for (const [name, value] of Object.entries(E6_PARAMS)) {
      expect(table.get(name), `tham số ${name}`).toBe(value);
    }
    expect(table.size).toBe(Object.keys(E6_PARAMS).length);
  });

  it("tham số rollout của hai tay chỉ khác maxConsecutiveBreaches", () => {
    const arm1 = e6RolloutParams(1);
    const arm2 = e6RolloutParams(2);
    expect(arm1.thresholds.maxConsecutiveBreaches).toBe(1);
    expect(arm2.thresholds.maxConsecutiveBreaches).toBe(2);
    expect({ ...arm1.thresholds, maxConsecutiveBreaches: 2 }).toEqual(
      arm2.thresholds,
    );
    expect(arm2.thresholds.errorRate).toBe(E6_PARAMS.error_rate);
    expect(arm2.metricWindowSeconds).toBe(E6_PARAMS.metric_window_seconds);
    expect(arm2.warmUpRequests).toBe(E6_PARAMS.warm_up_requests);
  });

  it("file chưa commit ⇒ commit undefined; commit rồi sửa ⇒ dirty", () => {
    const root = mkdtempSync(join(tmpdir(), "udp-e6-prereg-"));
    const git = (args: string[]): void => {
      execFileSync("git", args, { cwd: root, encoding: "utf8" });
    };
    git(["init", "-q"]);
    git(["config", "user.email", "e6@test.local"]);
    git(["config", "user.name", "E6 Test"]);
    writeFileSync(join(root, "prereg.md"), "v1\n");
    expect(e6PreregistrationStatus(root, "prereg.md").commit).toBeUndefined();
    git(["add", "prereg.md"]);
    git(["commit", "-q", "-m", "docs: preregister"]);
    const committed = e6PreregistrationStatus(root, "prereg.md");
    expect(committed.commit).toBeDefined();
    expect(committed.dirty).toBe(false);
    writeFileSync(join(root, "prereg.md"), "v2\n");
    expect(e6PreregistrationStatus(root, "prereg.md").dirty).toBe(true);
  });
});

const tick = (over: Partial<E6Tick>): E6Tick => ({
  at: 0,
  decision: "HOLD",
  breach: false,
  breachStreak: 0,
  detailCode: "WITHIN_THRESHOLDS",
  canaryRequests: 420,
  ...over,
});

const run = (over: Partial<E6RunInput>): E6RunInput => ({
  arm: 2,
  t0: 1_000_000,
  faultOffAt: [1_010_000, 1_010_200],
  baselineCanaryRequests: 420,
  ticks: [
    tick({
      at: 1_045_000,
      breach: true,
      breachStreak: 1,
      detailCode: "BREACH",
    }),
  ],
  clockDriftMs: 40,
  loadAlive: true,
  observedUntil: 1_300_000,
  ...over,
});

describe("phân loại lần chạy E6", () => {
  it("lần sạch: hợp lệ, không rollback, pha đúng", () => {
    const c = classifyRun(run({}));
    expect(c.valid).toBe(true);
    expect(c.analysisRollback).toBe(false);
    expect(c.phaseMs).toBe(45_000);
  });

  it("rollback do phân tích trong cửa sổ được nhận diện", () => {
    const c = classifyRun(
      run({
        ticks: [
          tick({
            at: 1_005_000,
            breach: true,
            breachStreak: 1,
            detailCode: "BREACH",
          }),
          tick({
            at: 1_065_000,
            decision: "ROLLBACK",
            breach: true,
            breachStreak: 2,
            detailCode: "BREACH",
          }),
        ],
        observedUntil: 1_065_000,
      }),
    );
    expect(c.valid).toBe(true);
    expect(c.analysisRollback).toBe(true);
    expect(c.rollbackAt).toBe(1_065_000);
  });

  it("rollback sau cửa sổ quan sát không tính vào verdict", () => {
    const c = classifyRun(
      run({
        ticks: [
          tick({
            at: 1_045_000,
            breach: true,
            breachStreak: 1,
            detailCode: "BREACH",
          }),
          tick({
            at: 1_310_000,
            decision: "ROLLBACK",
            breach: true,
            breachStreak: 2,
            detailCode: "BREACH",
          }),
        ],
      }),
    );
    expect(c.analysisRollback).toBe(false);
  });

  it("gai không chạm ngưỡng ⇒ không hợp lệ (lần chạy rỗng)", () => {
    const c = classifyRun(run({ ticks: [tick({ at: 1_045_000 })] }));
    expect(c.valid).toBe(false);
    expect(c.reasons).toContain("no-breach-observed");
  });

  it("breach ngoài cửa sổ 180 s không cứu được tính hợp lệ", () => {
    const c = classifyRun(
      run({
        ticks: [
          tick({
            at: 1_200_000,
            breach: true,
            breachStreak: 1,
            detailCode: "BREACH",
          }),
        ],
      }),
    );
    expect(c.valid).toBe(false);
    expect(c.reasons).toContain("no-breach-observed");
  });

  it("gai tắt lệch quá ±2 s, đồng hồ trôi, tải chết, warmup thiếu đều không hợp lệ", () => {
    expect(
      classifyRun(run({ faultOffAt: [1_013_000, 1_010_000] })).reasons,
    ).toContain("spike-duration-out-of-tolerance");
    expect(classifyRun(run({ clockDriftMs: 251 })).reasons).toContain(
      "clock-drift",
    );
    expect(classifyRun(run({ loadAlive: false })).reasons).toContain(
      "load-died",
    );
    expect(classifyRun(run({ baselineCanaryRequests: 99 })).reasons).toContain(
      "warmup-below-threshold",
    );
    expect(
      classifyRun(run({ baselineCanaryRequests: undefined })).reasons,
    ).toContain("warmup-below-threshold");
  });

  it("quan sát ngắn mà không rollback ⇒ không hợp lệ", () => {
    const c = classifyRun(run({ observedUntil: 1_200_000 }));
    expect(c.valid).toBe(false);
    expect(c.reasons).toContain("observation-short");
  });
});

describe("mô hình pha của đuôi cửa sổ", () => {
  it("T_breach1 trong gai ⇒ dự đoán lần đếm thứ hai còn thấy đuôi gai", () => {
    expect(
      predictedSecondBreach({ tBreach1: 1_005_000, faultOffAt: 1_010_000 }),
    ).toBe(true);
  });

  it("T_breach1 sau khi gai tắt ⇒ không dự đoán rollback", () => {
    expect(
      predictedSecondBreach({ tBreach1: 1_045_000, faultOffAt: 1_010_000 }),
    ).toBe(false);
  });
});

const cls = (over: Partial<E6RunClass>): E6RunClass => ({
  valid: true,
  reasons: [],
  analysisRollback: false,
  rollbackAt: undefined,
  tBreach1: 1_045_000,
  phaseMs: 45_000,
  ...over,
});

const armRuns = (rollbacks: number, valid = 20): E6RunClass[] =>
  Array.from({ length: valid }, (_, i) =>
    cls({ analysisRollback: i < rollbacks }),
  );

describe("luật verdict E6", () => {
  it("tay 2: 0/20 rollback ⇒ PASS; 1/20 ⇒ FAIL kèm Wilson", () => {
    expect(armVerdict(2, armRuns(0), 20).verdict).toBe("PASS");
    const fail = armVerdict(2, armRuns(1), 20);
    expect(fail.verdict).toBe("FAIL");
    expect(fail.rollbacks).toBe(1);
    expect(fail.wilson95?.low).toBeGreaterThan(0);
    expect(fail.wilson95?.high).toBeLessThan(0.3);
  });

  it("tay 1: ≥19/20 rollback ⇒ đối chứng đạt; dưới ⇒ phép đo không hợp lệ", () => {
    expect(armVerdict(1, armRuns(19), 20).verdict).toBe("CONTROL_PASS");
    expect(armVerdict(1, armRuns(18), 20).verdict).toBe("INVALID_MEASUREMENT");
  });

  it("chưa đủ 20 lần hợp lệ ⇒ BLOCKED, lần không hợp lệ không tính vào mẫu số", () => {
    const runs = [...armRuns(0, 19), cls({ valid: false, reasons: ["x"] })];
    const v = armVerdict(2, runs, 30);
    expect(v.verdict).toBe("BLOCKED");
    expect(v.validRuns).toBe(19);
  });

  it("Wilson 95% của 0/20 có cận trên hữu hạn", () => {
    const w = wilson95(0, 20);
    expect(w?.low).toBe(0);
    expect(w?.high).toBeGreaterThan(0.1);
    expect(w?.high).toBeLessThan(0.2);
    expect(wilson95(0, 0)).toBeUndefined();
  });
});
