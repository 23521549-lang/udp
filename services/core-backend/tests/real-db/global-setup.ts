import { createPrismaClient } from "@udp/db";
import { env } from "@udp/config";
import { SYSTEM_NAMESPACE } from "../../src/modules/cluster/bootstrap.js";
import { rawCall, realTarget } from "../real/target.js";

/**
 * [I24-cluster] Chốt fail-closed của bộ `test:real-db`, chạy trước mọi test:
 *
 * 1. Đích Kubernetes thật đủ năm biến `UDP_REAL_KUBE_*`/`UDP_REAL_AUDIT` (`realTarget()` ném khi thiếu).
 * 2. `udp-system` không kẹt `Terminating` từ lượt trước (envtest không có controller namespace) —
 *    cùng chốt với `tests/real/global-setup.ts`, nhưng KHÔNG bootstrap ở đây: bootstrap là việc của
 *    luồng PROVISION thật trong test, đúng thứ I24 cần đo.
 * 3. Database hiện tại là database scratch (`udp_scratch_*`/`udp_verify_*`): bộ này ghi audit, tạo
 *    project và quét TOÀN BỘ cột text/json của schema `public` — chạy nhầm trên database dev là
 *    quét dữ liệu thật của người khác. Tên không khớp mẫu thì ném, không chạy.
 */
export default async function setup(): Promise<void> {
  const target = realTarget();

  const existing = await rawCall(
    target,
    target.adminToken,
    "GET",
    `/api/v1/namespaces/${SYSTEM_NAMESPACE}`,
  );
  const phase = (existing.body["status"] as { phase?: string } | undefined)
    ?.phase;
  if (existing.status === 200 && phase === "Terminating") {
    throw new Error(
      `${SYSTEM_NAMESPACE} đang Terminating từ lượt trước - khởi động lại API server của envtest (deploy/envtest/up.sh)`,
    );
  }

  const admin = createPrismaClient({
    connectionString: env.DATABASE_URL,
    max: 1,
    tlsMode: env.UDP_DB_TLS_MODE,
    cacheKey: "__udp_prisma_real_db_global_setup",
  });
  try {
    const rows = await admin.$queryRaw<{ db: string }[]>`
      SELECT current_database() AS db`;
    const db = rows[0]?.db ?? "";
    if (!/^udp_(?:scratch|verify)_[a-z0-9_]{1,50}$/.test(db)) {
      throw new Error(
        `test:real-db chỉ chạy trên database scratch (udp_scratch_*/udp_verify_*) - database hiện tại là "${db}". ` +
          `Chạy qua pnpm test:real-db (packages/db/scripts/test-real-db.ts dựng database dùng-một-lần).`,
      );
    }
  } finally {
    await admin.$disconnect();
  }
}
