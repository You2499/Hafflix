import { expect, test } from "@playwright/test";

test("library shows masthead, search, sort and catalog", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/Hafflix/);
  await expect(page.getByRole("link", { name: "Hafflix home" })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search titles" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Sort titles/ })).toBeVisible();
});

test("search filters titles and announces counts", async ({ page }) => {
  await page.goto("/");
  const search = page.getByRole("searchbox", { name: "Search titles" });
  await search.fill("zzz-no-such-title");
  await expect(page.getByText("No matches for")).toBeVisible();
  await expect(page.getByRole("button", { name: "Clear search" })).toBeVisible();
});

test("catalog has zero layout shift from artwork", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as unknown as { hxShifts: number[] }).hxShifts = [];
    new PerformanceObserver((list) => {
      const store = (window as unknown as { hxShifts: number[] }).hxShifts;
      for (const entry of list.getEntries() as unknown as Array<{ value: number; hadRecentInput: boolean }>) {
        if (!entry.hadRecentInput) store.push(entry.value);
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  await page.waitForTimeout(3000);
  const total: number = await page.evaluate(() =>
    ((window as unknown as { hxShifts?: number[] }).hxShifts ?? []).reduce((a, b) => a + b, 0),
  );
  expect(total).toBe(0);
});
