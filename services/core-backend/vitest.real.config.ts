import { defineConfig } from "vitest/config";

/**
 * [Plan #68] Bộ test trên API server Kubernetes THẬT (`tests/real`): kind ở job `kind` của CI, envtest ở máy dev
 * (`deploy/envtest/up.sh`). Không database, không env của Service 1 - chỉ ba biến `UDP_REAL_KUBE_*` mà
 * `tests/real/target.ts` đòi đủ.
 *
 * Bootstrap tenant MỘT lần trong `globalSetup`: `udp-system` và ClusterRole `udp-tooling-crd` mang tên cố định, nên ba
 * tệp tự bootstrap riêng sẽ giẫm nhau, và trên envtest namespace đã xoá kẹt `Terminating`.
 */
export default defineConfig({
  test: {
    include: ["tests/real/**/*.real.test.ts"],
    globalSetup: ["tests/real/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
});
