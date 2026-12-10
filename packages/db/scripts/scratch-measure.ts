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

import { readdirSync, renameSync, statSync } from "node:fs";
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

// [E3] `--e3` chạy RIÊNG bộ E3: E3-quiet (có remote arm trên database
// scratch) rồi hai nhánh E3-stats liên tiếp trong cùng một bước — sổ nợ đòi
// hai nhánh stats cùng một phiên, nên chúng không tách thành hai bước CI.
const e3Only = process.argv.includes("--e3");

// [segment-cap-perf] `--segment-cap` chạy RIÊNG phép đo đường ghi segment ở
// trần 4 MiB (script dựng lại trong flag-service): hai lượt độc lập ×
// (5 PUT + 5 snapshotOf + 5 POST flag), trần bước CI 15 phút. Bước riêng
// như segment/E3 vì kết quả của nó vào sổ nợ ở thời điểm riêng.
const segmentCapOnly = process.argv.includes("--segment-cap");

// [E6] `--e6 --arm=<1|2>` chạy RIÊNG một tay đo E6 (gai lỗi thoáng qua):
// harness tự dựng Prometheus + S1/S2/S3 + sample-app + tải trên runner, cần
// thêm bước rehash sau seed như runbook E5. `--smoke` chạy đúng một lần thử
// để chứng minh điều phối trên runner trước hai lượt verdict.
const e6Only = process.argv.includes("--e6");
const smokeFlag = process.argv.includes("--smoke");
const e6ArmArg = process.argv.find((a) => a.startsWith("--arm="));
const e6Arm = e6ArmArg?.slice("--arm=".length);
if (e6Only && e6Arm !== "1" && e6Arm !== "2") {
  console.error("--e6 cần --arm=1 hoặc --arm=2 (maxConsecutiveBreaches).");
  process.exit(1);
}

// [E5] `--e5 --cell=<5xx|partial|latency|negative-control>` chạy RIÊNG một ô
// E5 nhánh flag-level: harness `e5-ci` tự dựng Prometheus + S1/S2/S3 + hai
// sample-app + tải trên runner (hình học E6), lặp tới đủ 10 lần hợp lệ.
// `--smoke` chạy đúng một lần thử.
const e5Only = process.argv.includes("--e5");
const e5CellArg = process.argv.find((a) => a.startsWith("--cell="));
const e5Cell = e5CellArg?.slice("--cell=".length);
const E5_CELLS = ["5xx", "partial", "latency", "negative-control"];
if (e5Only && (e5Cell === undefined || !E5_CELLS.includes(e5Cell))) {
  console.error(`--e5 cần --cell=<${E5_CELLS.join("|")}>.`);
  process.exit(1);
}
if (
  [segmentOnly, staleOnly, e3Only, segmentCapOnly, e6Only, e5Only].filter(
    Boolean,
  ).length > 1
) {
  console.error(
    "--segment, --stale-only, --e3, --segment-cap, --e6 và --e5 loại trừ nhau: mỗi lượt chỉ một bộ đo.",
  );
  process.exit(1);
}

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

    const total =
      segmentOnly || staleOnly || segmentCapOnly ? 3 : e6Only || e5Only ? 4 : 5;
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

    if (e6Only || e5Only) {
      // S2 nạp snapshot theo hash cấu hình: seed xong phải rehash như runbook
      // E5, không thì sample-app đánh giá trên snapshot cũ
      step(
        `3/${String(total)} rehash cấu hình cho Service 2`,
        "pnpm",
        ["--filter", "@udp/flag-service", "rehash"],
        ROOT,
        measureEnv,
      );
      if (e6Only) {
        measure("E6", () =>
          step(
            `4/${String(total)} E6 tay ${e6Arm ?? "?"} — gai lỗi 10s, 20 lần hợp lệ (sổ nợ E6)`,
            "pnpm",
            [
              "--filter",
              "@udp/experiments",
              "e6",
              `--arm=${e6Arm ?? ""}`,
              ...(smokeFlag ? ["--smoke"] : []),
              note,
            ],
            ROOT,
            { ...measureEnv, UDP_MEASURE_RTT_MS: String(rtt) },
          ),
        );
      } else {
        measure("E5", () =>
          step(
            `4/${String(total)} E5 ô ${e5Cell ?? "?"} — auto-rollback flag-level, 10 lần hợp lệ (sổ nợ E5)`,
            "pnpm",
            [
              "--filter",
              "@udp/experiments",
              "e5-ci",
              `--cell=${e5Cell ?? ""}`,
              ...(smokeFlag ? ["--smoke"] : []),
              note,
            ],
            ROOT,
            { ...measureEnv, UDP_MEASURE_RTT_MS: String(rtt) },
          ),
        );
      }
    } else if (e3Only) {
      // Ba lượt e3 ghi cùng một tiền tố `E3-<stamp phút>.json`: đổi tên ngay
      // sau mỗi lượt để hai lượt kết thúc trong cùng một phút không ghi đè
      // nhau và để tên file tự nói nó là nhánh nào.
      //
      // Nhận diện tệp của lượt vừa chạy bằng mốc sửa đổi so với ảnh chụp
      // trước lượt, và chỉ đổi tên tệp dạng trần `E3-<stamp>.json` mà
      // harness vừa ghi. Bản trước theo dõi theo TÊN đã thấy: tệp đã đổi tên
      // không nằm trong tập đã thấy nên bị đổi tên chồng hậu tố ở lượt sau,
      // còn tệp mới trùng tên gốc của lượt trước thì bị bỏ qua (run
      // 46966618469: quiet thành `E3-stats-on-stats-off-quiet-…`, nhánh tắt
      // giữ nguyên tên trần).
      const rawDir = resolve(ROOT, "docs/measurements/raw");
      const snapshotMtimes = (): Map<string, number> =>
        new Map(
          readdirSync(rawDir).map((name) => [
            name,
            statSync(resolve(rawDir, name)).mtimeMs,
          ]),
        );
      const renameNewest = (
        suffix: string,
        before: Map<string, number>,
      ): void => {
        const candidates = readdirSync(rawDir)
          .filter((name) => /^E3-\d{8}-\d{4}\.json$/.test(name))
          .map((name) => ({
            name,
            mtimeMs: statSync(resolve(rawDir, name)).mtimeMs,
          }))
          .filter((f) => before.get(f.name) !== f.mtimeMs)
          .sort((a, b) => b.mtimeMs - a.mtimeMs);
        const newest = candidates[0];
        if (newest === undefined) return;
        const renamed = newest.name.replace(/^E3-/, `E3-${suffix}-`);
        renameSync(resolve(rawDir, newest.name), resolve(rawDir, renamed));
        console.log(`Đã đổi tên kết quả: ${newest.name} → ${renamed}`);
      };
      const e3Run = (label: string, suffix: string, args: string[]): void => {
        const before = snapshotMtimes();
        measure(label, () =>
          step(
            label,
            "pnpm",
            ["--filter", "@udp/experiments", "e3", ...args, note],
            ROOT,
            measureEnv,
          ),
        );
        renameNewest(suffix, before);
      };
      e3Run("3/5 E3-quiet — p99 SDK ở máy yên (sổ nợ E3-quiet)", "quiet", [
        "--rounds",
        "5",
      ]);
      e3Run("4/5 E3-stats nhánh tắt (sổ nợ E3-stats)", "stats-off", [
        "--report-stats=off",
        "--rounds",
        "5",
        "--skip-remote",
      ]);
      e3Run("5/5 E3-stats nhánh bật (sổ nợ E3-stats)", "stats-on", [
        "--report-stats=on",
        "--rounds",
        "5",
        "--skip-remote",
      ]);
    } else if (segmentOnly) {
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
    } else if (segmentCapOnly) {
      measure("segment-cap-perf", () =>
        step(
          "3/3 segment-cap-perf — đường ghi segment ở trần 4 MiB, 10 environment (sổ nợ segment-cap-perf)",
          "pnpm",
          ["--filter", "@udp/flag-service", "measure:segment-cap", note],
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
