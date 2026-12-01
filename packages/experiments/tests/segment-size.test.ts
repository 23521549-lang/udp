import { CONDITION_LIMITS } from "@udp/config/constants";
import { describe, expect, it } from "vitest";
import {
  buildSegmentUserIds,
  expectedPath,
  jsonbTextBytes,
  observedPath,
} from "../src/segment-size.js";

/** E4-segment — phần thuần: dựng segment đúng byte theo thước jsonb::text, phân loại đường đi */

const TARGETS = [1024, 1_048_576, 4_194_304];

describe("jsonbTextBytes — công thức thước jsonb::text", () => {
  it("khớp phép dựng đã đo của segment-cap-perf (5 432 id 768 B + 2 id 384 B = 4 MiB)", () => {
    // Id phân biệt nhau bằng ba ký tự BMP đầu (mỗi id đúng 256 đơn vị UTF-16)
    const cp = (k: number): string => String.fromCodePoint(0x4e00 + (k % 64));
    const mk = (i: number, units: number): string =>
      cp(i) +
      cp(Math.floor(i / 64)) +
      cp(Math.floor(i / 4096)) +
      "中".repeat(units - 3);
    const ids = [
      ...Array.from({ length: 5432 }, (_, i) => mk(i, 256)),
      mk(5432, 128),
      mk(5433, 128),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(jsonbTextBytes(ids)).toBe(4_194_304);
  });

  it("rỗng và một id: vỏ 24 byte + 4 mỗi id", () => {
    expect(jsonbTextBytes([])).toBe(24);
    expect(jsonbTextBytes(["abc"])).toBe(24 + 3 + 4);
  });
});

describe("buildSegmentUserIds — đúng byte ở cả ba cỡ đo", () => {
  for (const target of TARGETS) {
    for (const variant of ["a", "b", "c"]) {
      it(`${String(target)} B, biến thể ${variant}: đúng thước, trong trần, không trùng`, () => {
        const ids = buildSegmentUserIds(target, variant);
        expect(jsonbTextBytes(ids)).toBe(target);
        expect(ids.length).toBeLessThanOrEqual(CONDITION_LIMITS.userIdsMax);
        expect(new Set(ids).size).toBe(ids.length);
        for (const id of ids) {
          expect(id.length).toBeGreaterThan(0);
          expect(id.length).toBeLessThanOrEqual(
            CONDITION_LIMITS.userIdMaxLength,
          );
        }
      });
    }
  }

  it("hai biến thể chỉ khác id probe đầu tiên, cùng số byte từng id", () => {
    const a = buildSegmentUserIds(1_048_576, "a");
    const b = buildSegmentUserIds(1_048_576, "b");
    expect(a.length).toBe(b.length);
    expect(a[0]).not.toBe(b[0]);
    expect(Buffer.byteLength(a[0] ?? "", "utf8")).toBe(
      Buffer.byteLength(b[0] ?? "", "utf8"),
    );
    expect(a.slice(1)).toEqual(b.slice(1));
  });

  it("target không dựng nổi thì ném, không trả số sai lặng", () => {
    expect(() => buildSegmentUserIds(30, "a")).toThrow();
    expect(() => buildSegmentUserIds(100_000_000, "a")).toThrow();
    expect(() => buildSegmentUserIds(1024, "ab")).toThrow();
  });
});

describe("expectedPath / observedPath — luật ngân sách V22", () => {
  const MAX = 8 * 1024 * 1024;

  it("mode snapshot luôn snapshot, bất kể byte của lô", () => {
    expect(expectedPath("snapshot", 100, MAX)).toBe("snapshot");
    expect(expectedPath("snapshot", MAX + 1, MAX)).toBe("snapshot");
  });

  it("mode delta: delta khi lô trong ngân sách, snapshot khi vượt (biên đúng bằng trần vẫn delta)", () => {
    expect(expectedPath("delta", 4_194_364, MAX)).toBe("delta");
    expect(expectedPath("delta", MAX, MAX)).toBe("delta");
    expect(expectedPath("delta", MAX + 1, MAX)).toBe("snapshot");
    // Hai dòng ở trần: 2 × 4 194 364 = 8 388 728 > 8 388 608
    expect(expectedPath("delta", 2 * 4_194_364, MAX)).toBe("snapshot");
  });

  it("observedPath đọc từ delta của hai bộ đếm SSE", () => {
    expect(observedPath(0, 500)).toBe("delta");
    expect(observedPath(4_000_000, 0)).toBe("snapshot");
    expect(observedPath(10, 500)).toBe("snapshot");
    expect(observedPath(0, 0)).toBe("none");
  });
});
