import { expect, test } from "@playwright/test";
import { SEED_IDS } from "./fixtures";

/**
 * Luồng 3 của sổ nợ `portal-e2e`: rollback một rollout bằng giao diện.
 * T1 dựng khung: chưa đăng nhập thì trang rollout về trang đăng nhập; luồng đầy đủ
 * ở T4.
 */
test("chưa đăng nhập vào trang rollout thì về trang đăng nhập", async ({
  page,
}) => {
  await page.goto(`/app/projects/${SEED_IDS.project}/rollouts`);
  await expect(page).toHaveURL(/\/login/);
});
