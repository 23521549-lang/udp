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
 * [I31] Lưới khôi phục tầng 2 trên emulator AWS (Moto), trên database scratch.
 *
 *   pnpm --filter @udp/db grid-moto
 *
 * Cùng cơ chế scratch với `test:scratch` (dựng từ chuỗi migration, seed, xoá
 * khi xong) nhưng chỉ chạy hai tệp của lưới moto: hợp đồng control trên
 * emulator (`moto-control.test.ts`) và lưới tầng 2 với
 * `UDP_CLOUD_DRIVER=moto` (`grid-tier2.test.ts`). Moto phải đang chạy sẵn ở
 * `UDP_EMULATOR_AWS_ENDPOINT` — job CI `grid-moto` dựng nó; máy dev tự chạy
 * `moto_server` (xem `services/core-backend/tests/helpers/emulator-requirements.txt`).
 */

const here = dirname(fileURLToPath(import.meta.url));
const DB_PKG = resolve(here, "..");
const ROOT = resolve(here, "../../..");
loadDotenv({ path: resolve(ROOT, ".env") });

const required = [
  "DATABASE_URL",
  "DATABASE_URL_DIRECT",
  "DATABASE_URL_S1",
  "UDP_EMULATOR_AWS_ENDPOINT",
  "UDP_EMULATOR_AWS_ACCESS_KEY_ID",
  "UDP_EMULATOR_AWS_SECRET_ACCESS_KEY",
];
const missing = required.filter((name) => !process.env[name]);
if (missing.length > 0) {
  console.error(`Thiếu biến môi trường: ${missing.join(", ")}.`);
  process.exit(1);
}

const adminUrl = process.env["DATABASE_URL_DIRECT"] ?? "";
const scratch = scratchNameFromEnv("udp_scratch");
const childEnv = {
  ...scratchEnv(process.env, scratch),
  UDP_CLOUD_DRIVER: "moto",
};

const maskedLines = maskForGitHub(childEnv);
if (maskedLines > 0)
  console.log(`Đã che ${String(maskedLines)} giá trị trong log.`);

try {
  await withScratchDatabase(adminUrl, scratch, async () => {
    await assertScratchIdentity(childEnv, scratch);
    step(
      "1/4 áp toàn bộ migration lên database TRỐNG",
      "prisma",
      ["migrate", "deploy"],
      DB_PKG,
      childEnv,
    );
    step("2/4 seed", "tsx", ["prisma/seed.ts"], DB_PKG, childEnv);
    step(
      "3/4 hợp đồng control trên emulator (moto-control)",
      "pnpm",
      [
        "--filter",
        "@udp/cloud-adapters",
        "exec",
        "vitest",
        "run",
        "tests/testing/moto-control.test.ts",
        "tests/testing/moto-faults.test.ts",
      ],
      ROOT,
      testEnv(childEnv),
    );
    step(
      "4/4 lưới tầng 2 driver moto (grid-tier2)",
      "pnpm",
      [
        "--filter",
        "@udp/core-backend",
        "exec",
        "vitest",
        "run",
        "tests/grid-tier2.test.ts",
        "--reporter=default",
        "--reporter=json",
        "--outputFile=grid-moto-results.json",
      ],
      ROOT,
      testEnv(childEnv),
    );
  });
} catch (err: unknown) {
  console.error("\nLưới moto KHÔNG xanh trên database scratch.");
  const detail = runFailureDetail(err);
  if (detail !== undefined) console.error(detail);
  process.exit(1);
}

console.log("\nLưới moto xanh trên database scratch.");
