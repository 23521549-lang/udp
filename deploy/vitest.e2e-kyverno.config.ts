import { defineConfig } from "vitest/config";

/**
 * E2E cổng M4 của chương trình cụm kind + Prometheus thật — cần cụm Kyverno mà job
 * `cluster-kyverno` của CI dựng (`kind-up-kyverno`), nên KHÔNG nằm trong `test`, `e2e` hay
 * `e2e:cluster`. Tuần tự: các cổng dùng chung một cụm và một registry của lượt.
 */
export default defineConfig({
  test: {
    include: ["e2e-kyverno/**/*.e2e.test.ts"],
    fileParallelism: false,
    testTimeout: 420_000,
    hookTimeout: 120_000,
  },
});
