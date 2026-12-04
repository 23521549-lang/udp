import { defineConfig } from "vitest/config";

/**
 * [I24-cluster] Bộ test trên API server Kubernetes THẬT + database scratch THẬT (`tests/real-db`):
 * envtest ở máy dev và ở job `test` của CI (`deploy/envtest/up.sh`), database dùng-một-lần do
 * `packages/db/scripts/test-real-db.ts` dựng. Khác bộ `test:real` (Plan #68) ở chỗ bộ này CÓ
 * database và env của Service 1 — đúng hai thứ phần còn lại của I24 cần (token vắng mặt trong
 * `audit_logs`/`cloud_credentials`/log Service 1; `expiresAt` của route cấp token trên đường thật).
 *
 * Fail-closed: thiếu biến `UDP_REAL_KUBE_*` hay database không phải scratch thì `globalSetup` ném,
 * không bỏ qua lặng — một bộ test tự bỏ qua khi thiếu cấu hình là một bộ test xanh mãi ở CI.
 */
export default defineConfig({
  test: {
    include: ["tests/real-db/**/*.real-db.test.ts"],
    globalSetup: ["tests/real-db/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
