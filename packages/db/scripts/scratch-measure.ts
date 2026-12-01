// Wrapper đo kiểm chứng trên database dùng-một-lần, mẫu theo
// `packages/db/scripts/test-scratch.ts` (cùng helper, cùng thứ tự):
// dựng database scratch → migrate → seed → chạy các phép đo với chuỗi đã trỏ
// sang scratch → xoá database trong mọi đường (kể cả khi đo đỏ).
//
// Vì sao cần seed, không chỉ migrate: `createScratchProject` (mà e4 dùng) gọi
// `stableOwner` = `admin.user.findFirstOrThrow` — database mới chỉ migrate thì
// có 0 user nên ném. Seed tạo user (seed.ts upsert).
//
// Vì sao không chạy thẳng từng lệnh đo trong job CI: chuỗi secret trỏ vào
// project, KHÔNG trỏ vào database scratch — phải có một chỗ đổi pathname của
// mọi chuỗi sang tên scratch (`scratchEnv`) rồi mới chạy. Chỗ đó là đây.
//
//   pnpm --filter @udp/db scratch-measure
//   pnpm --filter @udp/db scratch-measure --segment   (chỉ E4-segment, 36 ô)
//   (CI: pnpm db:generate trước — Prisma client bị gitignore.)

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import {
  assertScratchIdentity,
  maskForGitHub,
  measureRoundTripMs,
  runFailureDetail,
  scratchEnv,
  scratchNameFromEnv,
  step,
  testEnv,
  withScratchDatabase,
} from "./helpers/scratch-database.js";

const here = dirname(fileURLToPath(import.meta.url));
const DB_PKG = resolve(here, "..");
const ROOT = resolve(here, "../../..");
loadDotenv({ path: resolve(ROOT, ".env") });

// Bắt buộc TRƯỚC khi tạo database — sao y `test-scratch.ts`, không fallback về
// owner: fallback làm `boot-identity` của ba service đỏ với thông báo sai
// nguyên nhân ("role postgres nhưng phải là udp_s2").
const notifyEnabled = process.env["CHANGEFEED_NOTIFY_ENABLED"] !== "false";
const intentListenEnabled =
  process.env["ROLLOUT_INTENT_LISTEN_ENABLED"] !== "false";
const required = [
  "DATABASE_URL",
  "DATABASE_URL_DIRECT",
  "DATABASE_URL_S1",
  "DATABASE_URL_S2",
  "DATABASE_URL_S3",
  ...(notifyEnabled ? ["DATABASE_URL_S2_DIRECT"] : []),
  ...(intentListenEnabled ? ["DATABASE_URL_S3_DIRECT"] : []),
];
const missing = required.filter((name) => !process.env[name]);
if (missing.length > 0) {
  console.error(
    `Thiếu biến môi trường: ${missing.join(", ")}.\n` +
      `Phép đo cần chuỗi thật của ba role (xem test-scratch.ts).`,
  );
  process.exit(1);
}

const adminUrl = process.env["DATABASE_URL_DIRECT"] ?? "";
const scratch = scratchNameFromEnv("udp_scratch");
const childEnv = scratchEnv(process.env, scratch);
const measureEnv = testEnv(childEnv);

// Phải in TRƯỚC mọi bước con: từ đây trở đi bất cứ thứ gì in chuỗi dẫn xuất ra
// stdout/stderr đều được GitHub che (lý do như test-scratch.ts).
const maskedLines = maskForGitHub(childEnv);
if (maskedLines > 0)
  console.log(`Đã che ${String(maskedLines)} giá trị trong log.`);

const rtt = await measureRoundTripMs(adminUrl);
console.log(`Round trip tới database: ${rtt.toFixed(1)}ms (trung vị 5 mẫu)`);

const runId = process.env["GITHUB_RUN_ID"] ?? "local";
// pnpm nối tham số script qua shell và làm mất dấu ngoặc: giá trị có khoảng
// trắng ("CI run 123") bị tách thành positional và parseArgs của script đo
// ném ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL (đã vấp thật ở dispatch đầu tiên,
// run 46707619961). Dùng dạng `--note=CI-run-<id>` không khoảng trắng.
const note = `--note=CI-run-${runId}`;
// `--stale-only`: chỉ đo stale-perf (đo lại sau một sửa chữa hẹp của route
// stale, sổ nợ stale-perf) — bỏ E4 ~50 phút và portal-pagination.
const staleOnly = process.argv.includes("--stale-only");

// [E4-segment] `--segment` chạy RIÊNG phép đo segment (36 ô, ~105 phút) thay
// vì bộ ba Phase 1: hai bộ đo có ngân sách thời gian khác nhau và kết quả của
// chúng được commit vào sổ nợ ở hai thời điểm khác nhau, nên chúng là hai
// bước CI riêng trên cùng một database scratch dùng-một-lần mỗi lượt.
const segmentOnly = process.argv.includes("--segment");

// Mỗi phép đo chạy trong try/catch riêng: một phép đỏ không được làm mất số
// của hai phép còn lại. Cuối cùng ném chung một lỗi liệt kê phép nào hỏng để
// job CI đỏ (không xanh-giả vì thiếu số).
const failures: string[] = [];
const measure = (label: string, fn: () => void): void => {
  try {
    fn();
  } catch (err: unknown) {
    failures.push(label);
    console.error(`\nPhép đo ${label} HỎNG (đi tiếp phép sau):`, err);
  }
};

try {
  await withScratchDatabase(adminUrl, scratch, async () => {
    await assertScratchIdentity(childEnv, scratch);
    console.log("Mọi chuỗi kết nối đã trỏ đúng database scratch và đúng role.");

    const total = segmentOnly || staleOnly ? 3 : 5;
    step(
      `1/${String(total)} áp toàn bộ migration lên database TRỐNG`,
      "prisma",
      ["migrate", "deploy"],
      DB_PKG,
      childEnv,
    );
    step(
      `2/${String(total)} seed`,
      "tsx",
      ["prisma/seed.ts"],
      DB_PKG,
      childEnv,
    );

    if (segmentOnly) {
      measure("E4-segment", () =>
        step(
          "3/3 E4-segment — lan truyền segment 36 ô + burst V22 (sổ nợ E4-segment)",
          "pnpm",
          [
            "--filter",
            "@udp/experiments",
            "e4",
            "--write=segment",
            "--runs",
            "50",
            "--baseline",
            "120",
            "--segment-bytes=1024,1048576,4194304",
            "--envs=1,5,10",
            note,
          ],
          ROOT,
          measureEnv,
        ),
      );
    } else if (staleOnly) {
      measure("stale-perf", () =>
        step(
          "3/3 stale-perf — p95 /flags/stale và /flags?include=stats ở 864 000 hàng",
          "pnpm",
          ["--filter", "@udp/core-backend", "measure:stale", note],
          ROOT,
          measureEnv,
        ),
      );
    } else {
      measure("E4", () =>
        step(
          "3/5 E4 — lan truyền cấu hình ở hình học CI (sổ nợ E4-ci)",
          "pnpm",
          [
            "--filter",
            "@udp/experiments",
            "e4",
            "--runs",
            "100",
            "--baseline",
            "120",
            note,
          ],
          ROOT,
          measureEnv,
        ),
      );
      measure("portal-pagination", () =>
        step(
          "4/5 portal-pagination — p95 trang Flag 200 flag × 3 env",
          "pnpm",
          ["--filter", "@udp/core-backend", "measure:flag-list", note],
          ROOT,
          measureEnv,
        ),
      );
      measure("stale-perf", () =>
        step(
          "5/5 stale-perf — p95 /flags/stale và /flags?include=stats ở 864 000 hàng",
          "pnpm",
          ["--filter", "@udp/core-backend", "measure:stale", note],
          ROOT,
          measureEnv,
        ),
      );
    }

    if (failures.length > 0) {
      throw new Error(
        `Phép đo hỏng: ${failures.join(", ")} — xem log từng phép ở trên.`,
      );
    }
  });
} catch (err: unknown) {
  console.error("\nĐo kiểm chứng KHÔNG xong trên database scratch.");
  const detail = runFailureDetail(err);
  if (detail !== undefined) console.error(detail);
  process.exit(1);
}

console.log("\nĐo kiểm chứng xong trên database scratch.");
