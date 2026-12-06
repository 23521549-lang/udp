import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  isChartedMeasurement,
  MEASUREMENT_DATA_SCHEMAS,
  measurementEnvelopeSchema,
  measurementFileName,
} from "../src/measurements.js";

/**
 * [Plan #56] MỌI tệp thô của `docs/measurements/raw/` qua schema mà trang "Bằng chứng" dùng để đọc chúng. Harness
 * đổi hình kết quả mà quên schema thì đỏ ở đây — không phải một thẻ lỗi trên trang lúc bảo vệ.
 */

const RAW_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "docs",
  "measurements",
  "raw",
);

const files = readdirSync(RAW_DIR).filter((f) => f.endsWith(".json"));

describe("tệp kết quả đo (§14)", () => {
  it("thư mục có tệp — một phép kiểm duyệt 0 tệp thì xanh vĩnh viễn", () => {
    expect(files.length).toBeGreaterThanOrEqual(8);
  });

  it.each(files)("%s: tên đúng quy ước, vỏ và `data` parse được", (file) => {
    const name = measurementFileName(file);
    expect(name, "tên phải là <EXP>-<YYYYMMDD-HHmm>.json").not.toBeNull();
    const body: unknown = JSON.parse(readFileSync(join(RAW_DIR, file), "utf8"));
    const envelope = measurementEnvelopeSchema.parse(body);
    // Vỏ ghi mã phép đo, hoặc mã kèm nhãn nhánh (`E6-arm2`) — cả hai cùng
    // chỉ một phép đo; nhãn nhánh trong vỏ phải khớp nhánh trong tên tệp.
    expect(
      name?.variant === undefined
        ? [name?.experiment]
        : [name.experiment, `${name.experiment}-${name.variant}`],
    ).toContain(envelope.experiment);

    // Đầy đủ truy nguồn theo họ harness: họ thí nghiệm ghi đủ trường máy và cây nguồn,
    // họ cổng cụm CI (`cluster-*`) ghi context của cụm đo thay cho các trường đó.
    const env = envelope.environment;
    if (envelope.experiment.startsWith("cluster-")) {
      expect(env.context, "raw cụm phải khai context kubectl").toBeTruthy();
    } else {
      expect(env.sourceDirty).toBeTypeOf("boolean");
      expect(env.sourceDiffSha256).toBeTruthy();
      expect(env.node).toBeTruthy();
      expect(env.os).toBeTruthy();
      expect(env.cpu).toBeTruthy();
      expect(env.cpuCount).toBeGreaterThan(0);
      expect(env.memoryGiB).toBeGreaterThanOrEqual(0);
      expect(env.freeMemoryGiB).toBeGreaterThanOrEqual(0);
    }

    // Phép đo chưa có biểu đồ riêng (E5, E9 khi CI commit kết quả) chỉ cần vỏ đúng
    if (!isChartedMeasurement(envelope.experiment)) return;
    const parsed = MEASUREMENT_DATA_SCHEMAS[envelope.experiment].safeParse(
      envelope.data,
    );
    expect(
      parsed.success
        ? []
        : parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
    ).toEqual([]);
  });

  it("mọi phép đo có schema đều có ít nhất một tệp thô", () => {
    const measured = new Set(
      files.map((f) => measurementFileName(f)?.experiment),
    );
    expect(
      Object.keys(MEASUREMENT_DATA_SCHEMAS).filter((e) => !measured.has(e)),
    ).toEqual([]);
  });
});

describe("measurementFileName", () => {
  it("tách mã và mốc; tên sai quy ước ⇒ null", () => {
    expect(measurementFileName("E3-20260922-1906.json")).toEqual({
      experiment: "E3",
      stamp: "20260922-1906",
    });
    expect(measurementFileName("portal-pagination-20260926-2345.json")).toEqual(
      { experiment: "portal-pagination", stamp: "20260926-2345" },
    );
    // Ba nhánh E3 trên CI: hậu tố nhánh là `variant`, phép đo vẫn là E3
    expect(measurementFileName("E3-quiet-20261202-2047.json")).toEqual({
      experiment: "E3",
      stamp: "20261202-2047",
      variant: "quiet",
    });
    expect(measurementFileName("E3-stats-off-20261202-2047.json")).toEqual({
      experiment: "E3",
      stamp: "20261202-2047",
      variant: "stats-off",
    });
    expect(measurementFileName("E3-stats-on-20261202-2048.json")).toEqual({
      experiment: "E3",
      stamp: "20261202-2048",
      variant: "stats-on",
    });
    // Hai tay E6: hậu tố tay là `variant`, phép đo vẫn là E6
    expect(measurementFileName("E6-arm1-20261204-0621.json")).toEqual({
      experiment: "E6",
      stamp: "20261204-0621",
      variant: "arm1",
    });
    expect(measurementFileName("E6-arm2-20261204-0825.json")).toEqual({
      experiment: "E6",
      stamp: "20261204-0825",
      variant: "arm2",
    });
    // E4-segment là một phép đo riêng, không phải nhánh của E4
    expect(measurementFileName("E4-segment-20261202-2128.json")).toEqual({
      experiment: "E4-segment",
      stamp: "20261202-2128",
    });
    // Họ cổng cụm CI: mã phép đo giữ nguyên tiền tố cluster-, mốc vẫn HHmm
    expect(measurementFileName("cluster-m0-20261203-0308.json")).toEqual({
      experiment: "cluster-m0",
      stamp: "20261203-0308",
    });
    expect(measurementFileName("E3.json")).toBeNull();
    expect(measurementFileName("E3-2026-09-22.json")).toBeNull();
    // Mốc có giây (HHmmss) là sai quy ước, kể cả với họ cụm
    expect(measurementFileName("cluster-m0-20261203-030818.json")).toBeNull();
  });
});
