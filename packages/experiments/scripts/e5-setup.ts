import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { env } from "@udp/config";
import { createPrismaClient } from "@udp/db";
import {
  SEED_CHECKOUT_FLAG_KEY,
  SEED_IDS,
  SEED_OWNER_EMAIL,
} from "@udp/db/seed-constants";
import { loginCore, type CoreAuth } from "./e6-setup.js";

/**
 * Dựng MỘT rollout FLAG_LEVEL cho E5 đúng tham số của
 * `docs/measurements/E5-preregistration.md` §2 [v4.8] — qua API THẬT của
 * Service 1 (đăng nhập, cookie + CSRF), không ghi thẳng database.
 *
 *   pnpm --filter @udp/experiments e5-setup --password <mật khẩu dev của seed>
 *
 * Tiền đề: seed dev + `rehash`; S1, S2, S3, Prometheus, hai sample-app và tải
 * đang chạy (≥ 5 phút lưu lượng để probe pha 1 thấy workload). Rule được ramp là
 * rule phân phối cố định của seed (`SEED_IDS.ruleCheckoutV2`, baseline on 0%).
 * In ra id session để truyền cho `e5 --session`. Harness `e5-ci` dùng lại
 * `createE5Session` ở đây thay vì sao chép tham số đăng ký trước.
 */

/** Tham số cố định của file đăng ký trước — đổi ở đây là một amendment */
export const E5_PREREGISTERED = {
  thresholds: {
    errorRate: 0.05,
    relativeErrorRate: 1.5,
    latencyP99Ms: 500,
    minErrors: 5,
    maxConsecutiveBreaches: 2,
  },
  stepPercent: 20,
  stepIntervalSeconds: 3_600,
  analysisIntervalSeconds: 30,
  metricWindowSeconds: 60,
  warmUpRequests: 100,
} as const;

type AdminClient = ReturnType<typeof createPrismaClient>;

export async function createE5Session(
  core: string,
  auth: CoreAuth,
  admin: AdminClient,
  workload = "sample-app",
): Promise<string> {
  const devEnv = await admin.environment.findFirstOrThrow({
    where: { projectId: SEED_IDS.project, name: "dev" },
    select: { id: true },
  });
  const config = await admin.flagEnvConfig.findFirstOrThrow({
    where: {
      environmentId: devEnv.id,
      flag: { key: SEED_CHECKOUT_FLAG_KEY, projectId: SEED_IDS.project },
    },
    select: { id: true },
  });

  const created = await fetch(
    `${core}/api/v1/projects/${SEED_IDS.project}/rollouts`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: auth.cookies,
        "X-CSRF-Token": auth.csrfToken,
      },
      body: JSON.stringify({
        scope: "FLAG_LEVEL",
        strategy: "CANARY",
        envId: devEnv.id,
        flagEnvConfigId: config.id,
        targetingRuleId: SEED_IDS.ruleCheckoutV2,
        targetVariantId: SEED_IDS.variantCheckoutV2On,
        workloadName: workload,
        ...E5_PREREGISTERED,
      }),
    },
  );
  const body = (await created.json()) as { rollout?: { id: string } };
  if (!created.ok || body.rollout === undefined) {
    throw new Error(
      `tạo rollout → ${String(created.status)}: ${JSON.stringify(body)}`,
    );
  }
  return body.rollout.id;
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const { values } = parseArgs({
    options: {
      email: { type: "string", default: SEED_OWNER_EMAIL },
      password: { type: "string" },
      core: { type: "string", default: env.CORE_BACKEND_URL },
      workload: { type: "string", default: "sample-app" },
    },
  });
  if (values.password === undefined) {
    console.error("thiếu --password (mật khẩu dev mà seed in ra)");
    process.exit(1);
  }

  const admin = createPrismaClient({
    connectionString: env.DATABASE_URL_DIRECT,
    max: 1,
    cacheKey: `__udp_prisma_e5setup_${randomUUID()}`,
  });
  try {
    const auth = await loginCore(values.core, values.email, values.password);
    const id = await createE5Session(values.core, auth, admin, values.workload);
    console.log(id);
  } finally {
    await admin.$disconnect();
  }
}
