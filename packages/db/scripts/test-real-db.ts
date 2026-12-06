import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import {
  assertScratchIdentity,
  maskForGitHub,
  runFailureDetail,
  scratchEnv,
  scratchNameFromEnv,
  step,
  testEnv,
  withScratchDatabase,
} from "./helpers/scratch-database.js";

/**
 * Bộ `test:real-db` của Service 1 trên một database dùng-một-lần + API server envtest.
 *
 *   bash deploy/envtest/up.sh && set -a; . "$HOME/.udp-envtest/real.env"; set +a
 *   pnpm test:real-db
 *
 * Cùng vòng đời database với `test-scratch.ts` (dựng từ chuỗi migration, seed — seed đồng bộ
 * luôn catalog miền — rồi xoá dù kết quả ra sao), chỉ khác lệnh chạy trên nó: bộ
 * `tests/real-db` của core-backend thay vì toàn bộ workspace. Role là cấp cluster nên chuỗi
 * role sẵn có nối thẳng vào database scratch được; không chạy `service-login` ở đây vì nó
 * XOAY mật khẩu role — trên CI mật khẩu nằm trong secret cố định, xoay là phá secret.
 *
 * Fail-closed: thiếu biến database của ba role hay biến `UDP_REAL_KUBE_*` thì liệt kê đúng tên
 * biến thiếu và dừng trước khi tạo database — bộ test không bao giờ tự bỏ qua vì thiếu cấu hình.
 */

const here = dirname(fileURLToPath(import.meta.url));
const DB_PKG = resolve(here, "..");
const ROOT = resolve(here, "../../..");
loadDotenv({ path: resolve(ROOT, ".env") });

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
  "UDP_REAL_KUBE_API",
  "UDP_REAL_KUBE_CA",
  "UDP_REAL_KUBE_TOKEN",
  "UDP_REAL_KUBE_HAS_NODES",
  "UDP_REAL_AUDIT",
];
const missing = required.filter((name) => !process.env[name]);
if (missing.length > 0) {
  console.error(
    `Thiếu biến môi trường: ${missing.join(", ")}.\n` +
      `Bộ real-db cần chuỗi thật của ba role (pnpm db:service-login …) và đích Kubernetes thật ` +
      `(bash deploy/envtest/up.sh rồi nạp real.env của nó).`,
  );
  process.exit(1);
}

const adminUrl = process.env["DATABASE_URL_DIRECT"] ?? "";
const scratch = scratchNameFromEnv("udp_scratch");
const childEnv = scratchEnv(process.env, scratch);

const maskedLines = maskForGitHub(childEnv);
if (maskedLines > 0)
  console.log(`Đã che ${String(maskedLines)} giá trị trong log.`);

try {
  await withScratchDatabase(adminUrl, scratch, async () => {
    await assertScratchIdentity(childEnv, scratch);
    console.log("Mọi chuỗi kết nối đã trỏ đúng database scratch và đúng role.");

    step(
      "1/3 áp toàn bộ migration lên database TRỐNG",
      "prisma",
      ["migrate", "deploy"],
      DB_PKG,
      childEnv,
    );
    step("2/3 seed", "tsx", ["prisma/seed.ts"], DB_PKG, childEnv);
    step(
      "3/3 bộ real-db của Service 1 (API server thật + database scratch)",
      "pnpm",
      ["--filter", "@udp/core-backend", "test:real-db"],
      ROOT,
      testEnv(childEnv),
    );
  });
} catch (err: unknown) {
  console.error("\nBộ real-db KHÔNG xanh trên database scratch.");
  const detail = runFailureDetail(err);
  if (detail !== undefined) console.error(detail);
  process.exit(1);
}

console.log("\nBộ real-db xanh trên database scratch.");
