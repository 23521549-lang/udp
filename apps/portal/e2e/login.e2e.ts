import { expect, test } from "@playwright/test";

/**
 * Luồng 1 của sổ nợ `portal-e2e`: đăng nhập đầu-cuối trên trình duyệt thật.
 * T1 dựng khung: trang đăng nhập hiện đúng trên cụm thật; luồng đầy đủ ở T2.
 */
test("trang đăng nhập hiện trên cụm thật", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Đăng nhập" })).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByLabel("Mật khẩu")).toBeVisible();
});
