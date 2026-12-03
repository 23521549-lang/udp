import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { env } from "@udp/config";
import { createPrismaClient } from "@udp/db";
import {
  SEED_CHECKOUT_FLAG_KEY,
  SEED_DEV_PASSWORD,
  SEED_IDS,
  SEED_OWNER_EMAIL,
} from "@udp/db/seed-constants";
import { e6RolloutParams } from "../src/e6.js";

/**
 * Dựng MỘT rollout FLAG_LEVEL cho E6 đúng tham số của
 * `docs/measurements/E6-preregistration.md` §2 — qua API THẬT của Service 1
 * (đăng nhập, cookie + CSRF), không ghi thẳng database. Hai tay đo chỉ khác
 * `maxConsecutiveBreaches` (`--arm`).
 *
 *   pnpm --filter @udp/experiments e6-setup --arm 2
 *
 * Tiền đề: seed dev + `rehash`; S1, S2, S3, Prometheus, hai sample-app và tải
 * đang chạy. Mật khẩu mặc định là hằng seed dev (`SEED_DEV_PASSWORD`) — chỉ
 * tồn tại trong dữ liệu seed của database dùng-một-lần; `--password` ghi đè.
 * In ra id session. Harness `e6` dùng lại `loginCore`/`createE6Session` ở đây
 * thay vì sao chép đường đăng nhập/tạo rollout.
 */

export interface CoreAuth {
  cookies: string;
  csrfToken: string;
}

export async function loginCore(
  core: string,
  email: string,
  password: string,
): Promise<CoreAuth> {
  const login = await fetch(`${core}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!login.ok) throw new Error(`đăng nhập S1 → ${String(login.status)}`);
  const { csrfToken } = (await login.json()) as { csrfToken: string };
  const cookies = login.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return { cookies, csrfToken };
}

type AdminClient = ReturnType<typeof createPrismaClient>;

export async function createE6Session(
  core: string,
  auth: CoreAuth,
  admin: AdminClient,
  arm: 1 | 2,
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
        ...e6RolloutParams(arm),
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

/** Intent thủ công (dọn session sau cửa sổ quan sát) — ghi `fail_reason = MANUAL` */
export async function sendRolloutAction(
  core: string,
  auth: CoreAuth,
  sessionId: string,
  action: "ROLLBACK",
): Promise<void> {
  const res = await fetch(
    `${core}/api/v1/projects/${SEED_IDS.project}/rollouts/${sessionId}/actions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: auth.cookies,
        "X-CSRF-Token": auth.csrfToken,
      },
      body: JSON.stringify({ action }),
    },
  );
  if (!res.ok) {
    throw new Error(
      `intent ${action} cho session ${sessionId} → ${String(res.status)}: ${await res.text()}`,
    );
  }
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const { values } = parseArgs({
    options: {
      arm: { type: "string" },
      email: { type: "string", default: SEED_OWNER_EMAIL },
      password: { type: "string", default: SEED_DEV_PASSWORD },
      core: { type: "string", default: env.CORE_BACKEND_URL },
      workload: { type: "string", default: "sample-app" },
    },
  });
  if (values.arm !== "1" && values.arm !== "2") {
    console.error("thiếu --arm <1|2> (maxConsecutiveBreaches của tay đo)");
    process.exit(1);
  }
  const arm = Number(values.arm) as 1 | 2;
  const admin = createPrismaClient({
    connectionString: env.DATABASE_URL_DIRECT,
    max: 1,
    cacheKey: `__udp_prisma_e6setup_${randomUUID()}`,
  });
  try {
    const auth = await loginCore(values.core, values.email, values.password);
    const id = await createE6Session(
      values.core,
      auth,
      admin,
      arm,
      values.workload,
    );
    console.log(id);
  } finally {
    await admin.$disconnect();
  }
}
