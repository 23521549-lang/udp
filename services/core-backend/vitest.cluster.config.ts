import { defineConfig } from "vitest/config";

/**
 * Bộ đo trên cụm Calico của chương trình cụm kind + Prometheus thật (`tests/cluster`): cần cụm
 * mà job `cluster-metrics` dựng (`kind-up-calico`), database trong cụm qua port-forward, và ba
 * biến `UDP_REAL_KUBE_*` của `test:real` — nên tách khỏi bộ thường như `tests/real` (Plan
 * #68), chạy bằng `test:cluster` qua `deploy/kind/test-cluster.sh`. Tuần tự: các mảnh đo dùng
 * chung một cụm, một project seed và một Prometheus. Thời gian chờ dài vì phép đo có pha tải
 * và pha nghỉ thật (Mảnh 1: 180 + 180 + 300 giây; Mảnh 2: beforeAll gồm scale pd-controller,
 * khởi động Service 3 thật và chờ Prometheus thấy lưu lượng; Mảnh 3: hai pha ngắt 300 giây —
 * chạy bước CI riêng sau mảnh 1+2, script chọn file tường minh).
 */
export default defineConfig({
  test: {
    include: ["tests/cluster/**/*.cluster.test.ts"],
    fileParallelism: false,
    testTimeout: 1_200_000,
    hookTimeout: 900_000,
  },
});
