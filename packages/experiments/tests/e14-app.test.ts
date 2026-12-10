import { describe, expect, it } from "vitest";
import {
  buildE14Flags,
  countE14Series,
  e14DeviationPercent,
  e14Predicted,
} from "../src/e14-app.js";

describe("e14Predicted", () => {
  it("khớp công thức R·S·M·(B+3)·(1+T·V) của raw phía app 22/09/2026", () => {
    expect(e14Predicted(0, 2)).toEqual({ total: 260, bucket: 220 });
    expect(e14Predicted(1, 2)).toEqual({ total: 780, bucket: 660 });
    expect(e14Predicted(3, 2)).toEqual({ total: 1820, bucket: 1540 });
    expect(e14Predicted(3, 4)).toEqual({ total: 3380, bucket: 2860 });
    expect(e14Predicted(50, 4)).toEqual({ total: 52260, bucket: 44220 });
  });
});

describe("e14DeviationPercent", () => {
  it("0 khi khớp, dương khi thừa series, âm khi thiếu", () => {
    expect(e14DeviationPercent(3380, 3380)).toBe(0);
    expect(e14DeviationPercent(3414, 3380)).toBeCloseTo(1.0059, 3);
    expect(e14DeviationPercent(3346, 3380)).toBeCloseTo(-1.0059, 3);
  });
});

describe("countE14Series", () => {
  it("đếm đúng ba hậu tố của họ metric và bỏ qua metric khác", () => {
    const exposition = [
      "# HELP http_server_request_duration_seconds x",
      "# TYPE http_server_request_duration_seconds histogram",
      'http_server_request_duration_seconds_bucket{le="0.005"} 1',
      'http_server_request_duration_seconds_bucket{le="+Inf"} 2',
      "http_server_request_duration_seconds_sum{} 0.1",
      "http_server_request_duration_seconds_count{} 2",
      'up{job="sample-app"} 1',
      'scrape_duration_seconds{job="sample-app"} 0.01',
    ].join("\n");
    expect(countE14Series(exposition)).toEqual({
      bucket: 2,
      sum: 1,
      count: 1,
      total: 4,
    });
  });
});

describe("buildE14Flags", () => {
  it("T flag tracked, mỗi flag V variant chia đều 100000", () => {
    const flags = buildE14Flags(3, 4);
    expect(flags).toHaveLength(3);
    for (const flag of flags) {
      expect(Object.keys(flag.variants)).toEqual(["v0", "v1", "v2", "v3"]);
      const rule = flag.rules[0];
      if (rule?.serve.kind !== "distribution")
        throw new Error("rule phải là distribution");
      expect(rule.serve.weights.map((w) => w.weight)).toEqual([
        25000, 25000, 25000, 25000,
      ]);
    }
    expect(buildE14Flags(0, 2)).toEqual([]);
  });
});
