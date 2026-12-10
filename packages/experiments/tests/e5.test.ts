import { describe, expect, it } from "vitest";
import {
  blastEstimate,
  classifyE5Run,
  clockOffsetMs,
  cohortClearedAt,
  decompose,
  e5FaultTargets,
  errorRateBetween,
  firstScrapeAfter,
  sumBlast,
  sumCounterSample,
} from "../src/e5.js";

describe("phân rã MTTD của E5", () => {
  it("các thành phần cộng lại đúng bằng MTTD", () => {
    const b = decompose({
      t0: 1_000,
      tScrape: 13_000,
      tBreach1: 70_000,
      tDecision: 131_000,
      t3: 131_800,
    });
    expect(b).toEqual({
      scrapeLagMs: 12_000,
      detectMs: 57_000,
      streakConfirmMs: 61_000,
      mttdMs: 130_000,
      mttrMs: 800,
    });
    expect(
      (b.scrapeLagMs ?? 0) + (b.detectMs ?? 0) + (b.streakConfirmMs ?? 0),
    ).toBe(b.mttdMs);
  });

  it("mốc thiếu ⇒ thành phần undefined, không đoán", () => {
    expect(decompose({ t0: 0, tDecision: 5 })).toMatchObject({
      scrapeLagMs: undefined,
      mttdMs: 5,
      mttrMs: undefined,
    });
  });

  it("mốc trước T0 ⇒ ném (sai miền đồng hồ)", () => {
    expect(() => decompose({ t0: 100, tScrape: 50 })).toThrow(RangeError);
  });

  it("blast radius ước lượng = (MTTD + MTTR) × RPS × checkout × canary — cả khoảng [T0, T3]", () => {
    expect(
      blastEstimate({ mttdMs: 100_000, mttrMs: 1_000 }, 50, 0.7, 0.2),
    ).toBeCloseTo(707);
    expect(
      blastEstimate({ mttdMs: undefined, mttrMs: 1_000 }, 50, 0.7, 0.2),
    ).toBeUndefined();
  });

  it("tỉ lệ lỗi theo cửa sổ từ bộ đếm tích luỹ (đối chứng âm)", () => {
    const series = [
      { at: 0, servedAll: 0, failedAll: 0 },
      { at: 60_000, servedAll: 1_000, failedAll: 300 },
      { at: 120_000, servedAll: 2_000, failedAll: 600 },
    ];
    expect(errorRateBetween(series, 0, 60_000)).toBeCloseTo(0.3);
    expect(errorRateBetween(series, 60_000, 120_000)).toBeCloseTo(0.3);
    expect(errorRateBetween(series, 130_000, 140_000)).toBeUndefined();
  });

  it("độ lệch đồng hồ Prometheus so với máy đo", () => {
    expect(clockOffsetMs(1_000.25, 1_000_000, 1_000_100)).toBe(200);
  });
});

describe("lưới lỗi hai instance của E5 (§4)", () => {
  it("5xx/latency/đối chứng âm bơm cả hai instance; partial chỉ 3011", () => {
    expect(e5FaultTargets("5xx", 2)).toEqual([0, 1]);
    expect(e5FaultTargets("latency", 2)).toEqual([0, 1]);
    expect(e5FaultTargets("negative-control", 2)).toEqual([0, 1]);
    expect(e5FaultTargets("partial", 2)).toEqual([1]);
  });

  it("blast radius toàn hệ là tổng các instance", () => {
    expect(
      sumBlast([
        { servedOn: 10, failedOn: 3, failedAll: 4, servedAll: 100 },
        { servedOn: 12, failedOn: 4, failedAll: 4, servedAll: 110 },
      ]),
    ).toEqual({ servedOn: 22, failedOn: 7, failedAll: 8, servedAll: 210 });
    expect(
      sumCounterSample(5, [
        { servedAll: 1, failedAll: 0 },
        { servedAll: 2, failedAll: 1 },
      ]),
    ).toEqual({
      at: 5,
      servedAll: 3,
      failedAll: 1,
    });
  });

  it("T3 là mốc cohort-cleared muộn nhất; thiếu một instance là chưa có T3", () => {
    expect(cohortClearedAt([100, 140])).toBe(140);
    expect(cohortClearedAt([100, undefined])).toBeUndefined();
    expect(cohortClearedAt([])).toBeUndefined();
  });

  it("T_scrape là scrape đầu tiên sau T0 sau hiệu chỉnh đồng hồ", () => {
    expect(firstScrapeAfter([900, 1_200, 1_500], 1_000, 100)).toBe(1_100);
    expect(firstScrapeAfter([900, 1_050], 1_000, 100)).toBeUndefined();
  });
});

describe("phân loại lần chạy E5 (luật loại của sổ nợ)", () => {
  it("đủ mốc + đồng hồ ổn định + rollback ⇒ hợp lệ", () => {
    expect(
      classifyE5Run({
        clockStable: true,
        t3: 10,
        tDecision: 9,
        harnessError: undefined,
      }),
    ).toEqual({ valid: true, reasons: [], rolledBack: true });
  });

  it("từng điều kiện loại đều có tên lý do", () => {
    expect(
      classifyE5Run({
        clockStable: false,
        t3: undefined,
        tDecision: undefined,
        harnessError: undefined,
      }).reasons,
    ).toEqual(["clock-unstable", "missing-t3", "no-rollback-20m"]);
    expect(
      classifyE5Run({
        clockStable: true,
        t3: 10,
        tDecision: 9,
        harnessError: "boom",
      }).valid,
    ).toBe(false);
  });
});
