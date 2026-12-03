/**
 * Toạ độ cụm kind tại chỗ (Plan #49) — dữ liệu thuần, đọc được mà không khởi động nửa hệ thống,
 * cùng lối với `helm-charts.ts` và `build-toolchain.ts`.
 *
 * **Vì sao ở `@udp/config` chứ không ở `@udp/deploy`.** Hai bên cần đúng ba hằng này: `@udp/deploy`
 * dựng cụm, còn phép đo E9 của `@udp/experiments` đo trên cụm đó. Khi E9 import từ
 * `@udp/deploy/cluster`, đồ thị package có cạnh `experiments → deploy`; cổng cụm của chính
 * `@udp/deploy` lại import bộ ghi raw của `@udp/experiments` (cạnh `deploy → experiments`), và
 * hai cạnh khép thành vòng — cổng `package-boundaries` đỏ ở CI của PR #25 (run 47066999794).
 * `@udp/config` là tầng thấp nhất (không phụ thuộc package `@udp/*` nào), nên hằng ở đây cho
 * cả hai bên đọc mà không cạnh nào phải đi ngược.
 *
 * Đổi ở đây mà quên manifest thì `deploy/tests/manifests.test.ts` đỏ.
 */

export const KIND_CLUSTER = "udp";
/**
 * Context kubeconfig mà `kind create cluster` tạo. MỌI lệnh kubectl của UDP ghim nó: context HIỆN TẠI của máy có
 * thể là một cụm cloud thật, và áp manifest demo (seed, mật khẩu sinh tại chỗ) vào đó là lỗi không lấy lại được.
 */
export const KUBE_CONTEXT = `kind-${KIND_CLUSTER}`;

/** Cổng trên máy của hai NodePort (`extraPortMappings` của kind) — banner của `up`, E2E và E9 đọc cùng chỗ */
export const HOST_PORTS = { portal: 8080, flagService: 3002 } as const;
