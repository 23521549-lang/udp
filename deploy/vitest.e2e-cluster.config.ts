import { defineConfig } from "vitest/config";

/**
 * E2E của chương trình cụm kind + Prometheus thật — cần cụm Calico mà job `cluster-metrics` của CI dựng
 * (`kind-up-calico`), nên KHÔNG nằm trong `test` hay `e2e` của job `kind`. Tuần tự: các mảnh đo dùng
 * chung một cụm và một env seed.
 */
export default defineConfig({
  test: {
    include: ["e2e-cluster/**/*.e2e.test.ts"],
    fileParallelism: false,
    testTimeout: 300_000,
    hookTimeout: 120_000,
  },
});
