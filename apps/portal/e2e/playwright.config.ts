import { defineConfig } from "@playwright/test";

/**
 * [portal-e2e] E2E trên trình duyệt THẬT của §13: Playwright lái Chromium vào Portal
 * phục vụ qua nginx của cụm kind (`pnpm deploy:up`), đi ba luồng của sổ nợ
 * `portal-e2e` — đăng nhập, bật flag ở dev, rollback một rollout.
 *
 * Khác cổng chụp màn demo (`demo/playwright.config.ts`): ở đây không có lớp giả lập,
 * `baseURL` trỏ vào cụm thật (mặc định cổng Portal của kind, `HOST_PORTS.portal` ở
 * `deploy/src/cluster.ts`), và mỗi luồng khẳng định hai lớp — giao diện và trạng
 * thái máy chủ qua API — để xanh giả không lọt.
 *
 * Ở CI: Chromium do `playwright install` tải trong runner. Ở máy dev: Edge sẵn có
 * (`msedge`), không tải thêm trình duyệt nào — cùng mẫu với cổng demo.
 *
 *   pnpm deploy:up && pnpm --filter @udp/portal e2e
 */
const BASE_URL = process.env["UDP_E2E_BASE_URL"] ?? "http://127.0.0.1:8080";

export default defineConfig({
  testDir: ".",
  testMatch: /\.e2e\.ts$/,
  outputDir: "test-results",
  fullyParallel: false,
  workers: 1,
  // Flake phải lộ ra để sửa, không giấu bằng retry (cùng quyết với cổng demo).
  retries: 0,
  timeout: 120_000,
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    ...(process.env.CI === undefined ? { channel: "msedge" } : {}),
    locale: "vi-VN",
    timezoneId: "Asia/Ho_Chi_Minh",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
