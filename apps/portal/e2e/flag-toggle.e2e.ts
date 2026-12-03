import { expect, test } from "@playwright/test";
import { SEED_IDS } from "./fixtures";

/**
 * Luồng 2 của sổ nợ `portal-e2e`: bật flag ở dev bằng giao diện.
 * T1 dựng khung: chưa đăng nhập thì đường sâu của trang flag về trang đăng nhập;
 * luồng đầy đủ ở T3.
 */
test("chưa đăng nhập vào trang flag thì về trang đăng nhập", async ({
  page,
}) => {
  await page.goto(
    `/app/projects/${SEED_IDS.project}/flags?flag=${SEED_IDS.flagCheckoutV2}`,
  );
  await expect(page).toHaveURL(/\/login/);
});
