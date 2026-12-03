import { expect, test } from "@playwright/test";
import { SEED_DEV_PASSWORD, SEED_OWNER_EMAIL } from "./fixtures";

/**
 * Luồng 1 của sổ nợ `portal-e2e`: đăng nhập đầu-cuối trên trình duyệt thật — cookie
 * phiên và CSRF đi qua proxy `/api` của nginx cụm kind như người dùng thật.
 *
 * Khẳng định hai lớp: giao diện vào được `/app/home`, và phiên trình duyệt đang giữ
 * đọc được `/auth/me` đúng tài khoản seed. Kèm khẳng định focus THẤY ĐƯỢC khi Tab
 * tới nút đăng nhập — một trong ba thứ jsdom không đo được mà sổ nợ nêu (layout,
 * focus thấy được, kéo-thả bằng con trỏ).
 */
test("đăng nhập bằng tài khoản seed vào được trang chủ", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => consoleErrors.push(err.message));

  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Đăng nhập" })).toBeVisible();

  // Focus thấy được: Tab bằng bàn phím tới nút gửi, viền focus phải hiện thật
  // (CSS `:focus-visible` — jsdom không có layout nên không kiểm được điều này).
  const submit = page.getByRole("button", { name: "Đăng nhập" });
  let focused = false;
  for (let i = 0; i < 12 && !focused; i += 1) {
    await page.keyboard.press("Tab");
    focused = await submit.evaluate((el) => document.activeElement === el);
  }
  expect(focused, "Tab tới được nút đăng nhập").toBe(true);
  const outline = await submit.evaluate((el) => {
    const style = getComputedStyle(el);
    return { style: style.outlineStyle, width: style.outlineWidth };
  });
  expect(outline.style, "viền focus hiện khi Tab").not.toBe("none");
  expect(
    Number.parseFloat(outline.width),
    "viền focus đủ dày để thấy",
  ).toBeGreaterThanOrEqual(2);

  await page.getByLabel("Email", { exact: true }).fill(SEED_OWNER_EMAIL);
  await page.getByLabel("Mật khẩu", { exact: true }).fill(SEED_DEV_PASSWORD);
  await submit.click();

  await expect(page).toHaveURL(/\/app\/home$/);
  await expect(page.getByRole("heading", { name: /Chào/ })).toBeVisible();

  // Lớp máy chủ: phiên cookie của trình duyệt đọc được danh tính của chính nó.
  // Fetch chạy TRONG trang (stack mạng của Chromium): cookie của cụm là Secure,
  // stack Node của page.request không gửi cookie Secure qua http nên nhận 401 giả.
  const me = await page.evaluate(async () => {
    const res = await fetch("/api/v1/auth/me");
    return {
      status: res.status,
      body: (await res.json()) as { user: { email: string } },
    };
  });
  expect(me.status).toBe(200);
  expect(me.body.user.email).toBe(SEED_OWNER_EMAIL);

  expect(consoleErrors, "không lỗi console").toEqual([]);
});
