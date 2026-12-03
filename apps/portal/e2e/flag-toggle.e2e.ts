import { expect, test } from "@playwright/test";
import {
  devEnvId,
  flagEnvState,
  loginApi,
  loginUi,
  SEED_IDS,
  setFlagEnabled,
} from "./fixtures";

/**
 * Luồng 2 của sổ nợ `portal-e2e`: bật flag ở dev bằng giao diện.
 *
 * Flag canary của seed (`checkout-v2`) vốn bật ở dev, nên fixture tắt nó qua API
 * trước — thao tác được kiểm chứng là cú bật bằng giao diện. Khẳng định hai lớp:
 * công tắc đổi trạng thái trên giao diện, và cấu hình flag ở máy chủ đổi thật
 * (`isEnabled` qua API), kèm toast xác nhận của chính giao diện.
 */
test("bật flag checkout-v2 ở dev bằng giao diện", async ({ page }, info) => {
  const started = Date.now();
  const session = await loginApi();
  const envId = await devEnvId(session);
  await setFlagEnabled(session, SEED_IDS.flagCheckoutV2, envId, false);
  expect(
    (await flagEnvState(session, SEED_IDS.flagCheckoutV2, envId)).isEnabled,
    "tiền đề: flag đang tắt ở dev",
  ).toBe(false);

  await loginUi(page);
  await page.goto(
    `/app/projects/${SEED_IDS.project}/flags?flag=${SEED_IDS.flagCheckoutV2}`,
  );

  const toggle = page.getByRole("switch", { name: "Bật flag ở dev" });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-checked", "false");

  await toggle.click();

  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("Đã lưu ở dev")).toBeVisible();

  await expect
    .poll(
      async () =>
        (await flagEnvState(session, SEED_IDS.flagCheckoutV2, envId)).isEnabled,
      { message: "máy chủ ghi nhận flag đã bật ở dev", timeout: 30_000 },
    )
    .toBe(true);

  info.annotations.push({
    type: "flow-duration-ms",
    description: String(Date.now() - started),
  });
});
