import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  clusterRawEnvironment,
  createResultWriter,
  rawStamp,
} from "../src/results.js";

/**
 * Ghi kết quả từng phần: lượt đo dài bị giết giữa chừng vẫn còn raw các ô đã
 * xong (`complete: false`) thay vì mất trắng — run 46874274143 bị trần 150
 * phút giết ở ô 35/36 và không còn raw nào.
 */

interface ResultBody {
  experiment: string;
  at: string;
  complete: boolean;
  environment: { commit: string };
  data: { cells: { n: number }[] };
}

const read = (file: string): ResultBody =>
  JSON.parse(readFileSync(file, "utf8")) as ResultBody;

describe("createResultWriter", () => {
  it("dừng sau ô thứ 2: tệp còn đúng 2 ô với complete:false; ghi cuối đặt complete:true trên cùng tệp", () => {
    const dir = mkdtempSync(join(tmpdir(), "udp-results-"));
    const writer = createResultWriter("E4", "test", undefined, dir);
    const cells: { n: number }[] = [];

    writer.writePartial({ cells });
    cells.push({ n: 1 });
    writer.writePartial({ cells });
    cells.push({ n: 2 });
    const partialFile = writer.writePartial({ cells });

    // Tiến trình bị giết tại đây: tệp trên đĩa phải giữ đúng trạng thái đã ghi
    const partial = read(partialFile);
    expect(partial.experiment).toBe("E4");
    expect(partial.complete).toBe(false);
    expect(partial.data.cells).toEqual([{ n: 1 }, { n: 2 }]);
    expect(partial.environment.commit.length).toBeGreaterThanOrEqual(7);

    // Ô tiếp theo vào bộ nhớ nhưng chưa ghi thì tệp vẫn là bản 2 ô
    cells.push({ n: 3 });
    expect(read(partialFile).data.cells).toHaveLength(2);

    const finalFile = writer.writeFinal({ cells });
    expect(finalFile).toBe(partialFile);
    const final = read(finalFile);
    expect(final.complete).toBe(true);
    expect(final.data.cells).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(final.at).toBe(partial.at);
  });
});

describe("raw họ cổng cụm CI", () => {
  it("mốc tên tệp là HHmm theo UTC, khớp trường at của chính tệp", () => {
    expect(rawStamp(new Date("2026-12-03T03:08:18.972Z"))).toBe(
      "20261203-0308",
    );
    expect(rawStamp(new Date("2026-12-03T06:25:34.981Z"))).toBe(
      "20261203-0625",
    );
  });

  it("vỏ cụm đủ trường truy nguồn của họ thí nghiệm, cộng context của cụm đo", () => {
    const env = clusterRawEnvironment("kind-calico", "kind-udp-calico");
    expect(env.commit.length).toBeGreaterThanOrEqual(7);
    expect(env.sourceDirty).toBeTypeOf("boolean");
    expect(env.sourceDiffSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(env.node).toBeTruthy();
    expect(env.cpuCount).toBeGreaterThan(0);
    expect(env.geometry).toBe("kind-calico");
    expect(env.context).toBe("kind-udp-calico");
  });
});
