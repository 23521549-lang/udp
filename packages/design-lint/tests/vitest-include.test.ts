import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * [v4.10] D-7 — đường rò thứ chín: contract test trong thư mục adapter KHÔNG BAO GIỜ chạy.
 *
 * `services/core-backend/vitest.config.ts` từng khai `include: ["tests/**"]`, nên một
 * contract test đặt cạnh adapter không được vitest nhặt, **và vitest không báo lỗi gì**.
 * Hậu quả không phải một test đỏ mà là một câu tuyên bố thành sai: bất biến I28 nói mọi
 * adapter đều qua bộ test hợp đồng, và với cấu hình cũ thì câu đó đúng chỉ khi ai đó nhớ
 * đặt test vào đúng `tests/`.
 *
 * Phép kiểm này đọc chính tệp cấu hình. Nó không thay được một phép "glob khớp ≥ 1 tệp
 * thật" — phép đó cần có adapter thật nên nó thuộc P19 — nhưng nó chặn được đường lùi:
 * một lần "dọn dẹp" cấu hình bỏ bớt mẫu sẽ làm phép này đỏ, kèm lý do ngay tại chỗ.
 */

const CONFIG = resolve(
  import.meta.dirname,
  "../../../services/core-backend/vitest.config.ts",
);

/** Hai mẫu phải CÒN trong `include` của Service 1 */
const REQUIRED_PATTERNS = ["tests/**/*.test.ts", "src/modules/**/*.test.ts"];

describe("vitest include của Service 1 phủ cả thư mục adapter (D-7)", () => {
  it("tệp cấu hình đọc được", () => {
    expect(readFileSync(CONFIG, "utf8").length).toBeGreaterThan(0);
  });

  it("cả hai mẫu còn nguyên trong include", () => {
    const source = readFileSync(CONFIG, "utf8");
    const missing = REQUIRED_PATTERNS.filter((p) => !source.includes(p));
    expect(
      missing,
      "mẫu bị bỏ khỏi include ⇒ test trong thư mục đó không bao giờ chạy",
    ).toEqual([]);
  });

  /**
   * Và `include` KHÔNG được thu về một mẫu duy nhất.
   *
   * Một phép chỉ kiểm "có chứa chuỗi X" vẫn xanh nếu ai đó để lại mẫu cũ trong một chú
   * thích rồi thay `include` bằng một mẫu khác. Nên kiểm cả hình: dòng `include:` phải
   * chứa **hai** mẫu.
   */
  it("dòng include khai đúng hai mẫu, không phải một", () => {
    const source = readFileSync(CONFIG, "utf8");
    const line = /include:\s*\[([^\]]*)\]/.exec(source);
    expect(line, "không tìm thấy khai báo include").not.toBeNull();
    const patterns = (line?.[1] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    expect(patterns).toHaveLength(2);
  });
});

/**
 * [Plan #68] Bộ test trên API server Kubernetes thật (`tests/real`) có cấu hình riêng. Ba cách nó hỏng mà không ai thấy:
 * bộ thường gom nó (ném vì thiếu `UDP_REAL_KUBE_*` - đỏ mọi lượt `test`); `exclude` thiếu `configDefaults.exclude` (vitest
 * thay mặc định, `node_modules` bị quét); cấu hình real thôi trỏ vào `tests/real` (CI xanh vì không chạy test nào).
 */
describe("bộ test real của Service 1 tách khỏi bộ thường (Plan #68)", () => {
  const REAL_CONFIG = resolve(
    import.meta.dirname,
    "../../../services/core-backend/vitest.real.config.ts",
  );
  const PACKAGE = resolve(
    import.meta.dirname,
    "../../../services/core-backend/package.json",
  );

  it("bộ thường loại tests/real và giữ exclude mặc định", () => {
    const source = readFileSync(CONFIG, "utf8");
    const line = /exclude:\s*\[([^\]]*)\]/.exec(source);
    expect(line, "không tìm thấy exclude").not.toBeNull();
    expect(line?.[1]).toContain("...configDefaults.exclude");
    expect(line?.[1]).toContain('"tests/real/**"');
  });

  it("cấu hình real chỉ gom tests/real, và test:real trỏ đúng nó", () => {
    const source = readFileSync(REAL_CONFIG, "utf8");
    const line = /include:\s*\[([^\]]*)\]/.exec(source);
    expect(line?.[1]?.trim()).toBe('"tests/real/**/*.real.test.ts"');
    const scripts = (
      JSON.parse(readFileSync(PACKAGE, "utf8")) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    expect(scripts["test:real"]).toBe(
      "vitest run --config vitest.real.config.ts",
    );
  });
});

/**
 * Bộ đo cụm Calico (`tests/cluster`, chương trình cụm kind + Prometheus thật) có cùng ba cách
 * hỏng im lặng như bộ real: bộ thường gom nó (ném vì thiếu cụm và biến `UDP_REAL_KUBE_*`), cấu
 * hình cluster thôi trỏ vào `tests/cluster` (CI xanh vì không chạy phép đo nào), script
 * `test:cluster` lệch khỏi cấu hình của nó.
 */
describe("bộ đo cụm của Service 1 tách khỏi bộ thường", () => {
  const CLUSTER_CONFIG = resolve(
    import.meta.dirname,
    "../../../services/core-backend/vitest.cluster.config.ts",
  );
  const PACKAGE = resolve(
    import.meta.dirname,
    "../../../services/core-backend/package.json",
  );

  it("bộ thường loại tests/cluster", () => {
    const source = readFileSync(CONFIG, "utf8");
    const line = /exclude:\s*\[([^\]]*)\]/.exec(source);
    expect(line?.[1]).toContain('"tests/cluster/**"');
  });

  it("cấu hình cluster chỉ gom tests/cluster, và test:cluster trỏ đúng nó", () => {
    const source = readFileSync(CLUSTER_CONFIG, "utf8");
    const line = /include:\s*\[([^\]]*)\]/.exec(source);
    expect(line?.[1]?.trim()).toBe('"tests/cluster/**/*.cluster.test.ts"');
    const scripts = (
      JSON.parse(readFileSync(PACKAGE, "utf8")) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    expect(scripts["test:cluster"]).toBe(
      "vitest run --config vitest.cluster.config.ts",
    );
  });
});

/**
 * [I24-cluster] Bộ `tests/real-db` (API server thật + database scratch) cùng ba cách hỏng lặng như
 * bộ real: bộ thường gom nó (ném vì thiếu `UDP_REAL_KUBE_*` hay database không phải scratch);
 * cấu hình real-db thôi trỏ vào `tests/real-db` (CI xanh vì không chạy test nào); script
 * `test:real-db` trỏ sai cấu hình.
 */
describe("bộ test real-db của Service 1 tách khỏi bộ thường (I24-cluster)", () => {
  const REAL_DB_CONFIG = resolve(
    import.meta.dirname,
    "../../../services/core-backend/vitest.real-db.config.ts",
  );
  const PACKAGE = resolve(
    import.meta.dirname,
    "../../../services/core-backend/package.json",
  );

  it("bộ thường loại tests/real-db", () => {
    const source = readFileSync(CONFIG, "utf8");
    const line = /exclude:\s*\[([^\]]*)\]/.exec(source);
    expect(line, "không tìm thấy exclude").not.toBeNull();
    expect(line?.[1]).toContain('"tests/real-db/**"');
  });

  it("cấu hình real-db chỉ gom tests/real-db, và test:real-db trỏ đúng nó", () => {
    const source = readFileSync(REAL_DB_CONFIG, "utf8");
    const line = /include:\s*\[([^\]]*)\]/.exec(source);
    expect(line?.[1]?.trim()).toBe('"tests/real-db/**/*.real-db.test.ts"');
    const scripts = (
      JSON.parse(readFileSync(PACKAGE, "utf8")) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    expect(scripts["test:real-db"]).toBe(
      "vitest run --config vitest.real-db.config.ts",
    );
  });
});
