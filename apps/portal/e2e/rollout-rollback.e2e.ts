import { expect, test, type Page } from "@playwright/test";
import {
  createRolloutInProgress,
  devEnvId,
  flagEnvState,
  loginApi,
  loginUi,
  rolloutState,
  ruleWeights,
  SEED_IDS,
  setFlagEnabled,
  type Session,
  startSampleTraffic,
  waitRolloutStatus,
} from "./fixtures";

/**
 * Luồng 3 của sổ nợ `portal-e2e`: rollback một rollout bằng giao diện.
 *
 * Fixture API tạo rollout FLAG_LEVEL CANARY bậc 20% trên flag canary của seed và
 * chờ IN_PROGRESS (trần 180 s — Mảnh 2 chương trình cụm đo 54,5 s trên cụm thật);
 * thao tác rollback đi bằng giao diện (nút Rollback → hộp xác nhận). Khẳng định hai
 * lớp: giao diện hiện trạng thái "Đã rollback", và máy chủ đưa trọng số rule về
 * 0/100000 với phiên rollout kết thúc FAILED, flag hết tracked.
 */
test("rollback rollout đang chạy bằng giao diện", async ({ page }) => {
  test.setTimeout(600_000);

  const session = await loginApi();
  const envId = await devEnvId(session);
  // Probe pha 2 của tạo rollout đòi flag đang bật (hook không gắn nhãn khi tắt).
  await setFlagEnabled(session, SEED_IDS.flagCheckoutV2, envId, true);
  const { configId } = await flagEnvState(
    session,
    SEED_IDS.flagCheckoutV2,
    envId,
  );

  const stopTraffic = await startSampleTraffic();
  try {
    await rollbackFlow(page, session, envId, configId);
  } finally {
    stopTraffic();
  }
});

async function rollbackFlow(
  page: Page,
  session: Session,
  envId: string,
  configId: string,
): Promise<void> {
  const rollout = await createRolloutInProgress(session, envId, configId);
  expect(rollout.currentTrafficPercentage).toBe(20);

  await expect
    .poll(
      async () =>
        (
          await ruleWeights(
            session,
            SEED_IDS.flagCheckoutV2,
            envId,
            SEED_IDS.ruleCheckoutV2,
          )
        ).get(SEED_IDS.variantCheckoutV2On),
      {
        message: "bậc đầu áp trọng số 20000 cho variant đích",
        timeout: 60_000,
      },
    )
    .toBe(20_000);

  await loginUi(page);
  await page.goto(`/app/projects/${SEED_IDS.project}/rollouts/${rollout.id}`);
  await expect(page.getByText("Đang chạy", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Rollback" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Rollback rollout này?" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Rollback" }).click();

  // Lớp máy chủ: phiên kết thúc FAILED, trọng số về 0/100000, flag hết tracked.
  await waitRolloutStatus(session, rollout.id, "FAILED");
  const weights = await ruleWeights(
    session,
    SEED_IDS.flagCheckoutV2,
    envId,
    SEED_IDS.ruleCheckoutV2,
  );
  expect(weights.get(SEED_IDS.variantCheckoutV2On)).toBe(0);
  expect(weights.get(SEED_IDS.variantCheckoutV2Off)).toBe(100_000);
  expect(
    (await flagEnvState(session, SEED_IDS.flagCheckoutV2, envId)).isTracked,
  ).toBe(false);
  expect((await rolloutState(session, rollout.id)).status).toBe("FAILED");

  // Lớp giao diện: trang chi tiết hiện trạng thái đã rollback.
  await expect(page.getByText("Đã rollback", { exact: true })).toBeVisible();
}
