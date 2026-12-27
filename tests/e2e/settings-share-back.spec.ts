import { expect, test } from "@playwright/test";

test("returns from share management to the personal center", async ({ page }) => {
  await page.goto("/");

  await page.getByRole("button", { name: "个人中心", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);

  await page.getByRole("button", { name: "分享管理", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\?tab=sharing$/);
  await expect(page.getByRole("heading", { name: "分享管理", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "返回上一页", exact: true }).click();

  await expect(page).toHaveURL(/\/settings$/, { timeout: 2_000 });
  await expect(page.getByRole("button", { name: "分享管理", exact: true })).toBeVisible();
});
