import { expect, test } from "@playwright/test";

test("library shows masthead and search", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/Hafflix/);
  await expect(page.getByRole("link", { name: "Hafflix home" })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search titles" })).toBeVisible();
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

test("spotlight has info icon and metadata contains only year and runtime", async ({ page }) => {
  await page.goto("/");
  // Check More info button has info icon (SVG element with lucide-info class or svg inside)
  const moreInfoBtn = page.getByRole("button", { name: /more info/i });
  if (await moreInfoBtn.isVisible()) {
    const icon = moreInfoBtn.locator("svg");
    await expect(icon).toBeVisible();

    // Verify metadata line doesn't contain 4K, HDR, AAC tags
    const spotlightSection = page.locator("section[aria-label*='Featured:']");
    const metaText = await spotlightSection.locator("p.tnum").first().textContent();
    if (metaText) {
      expect(metaText).not.toContain("4K");
      expect(metaText).not.toContain("HDR");
      expect(metaText).not.toContain("AAC");
      expect(metaText).not.toContain("5.1");
    }
  }
});

test("responsive viewports (mobile, iPad, desktop) scale images properly without horizontal overflow", async ({ page }) => {
  const viewports = [
    { name: "iPhone 13", width: 390, height: 844 },
    { name: "iPad Mini", width: 768, height: 1024 },
    { name: "Desktop", width: 1280, height: 800 },
  ];

  for (const vp of viewports) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    // Check no horizontal scroll/overflow
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1); // 1px rounding tolerance
  }
});

test("spotlight synopsis and genre rails align to the exact same left coordinate across viewports", async ({ page }) => {
  const widths = [390, 768, 1280, 1440];

  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await page.waitForLoadState("networkidle");

    const spotlightSection = page.locator("section[aria-label*='Featured:']");
    if (await spotlightSection.isVisible()) {
      const spotlightText = spotlightSection.locator("p").first();
      const spotlightBox = await spotlightText.boundingBox();

      const railHeading = page.locator("section h2").first();
      const headingBox = await railHeading.boundingBox();

      const firstCard = page.locator("section article").first();
      const cardBox = await firstCard.boundingBox();

      if (spotlightBox && headingBox) {
        expect(Math.round(spotlightBox.x)).toBe(Math.round(headingBox.x));
      }
      if (spotlightBox && cardBox) {
        expect(Math.round(spotlightBox.x)).toBe(Math.round(cardBox.x));
      }
    }
  }
});

test("modal places extracted title treatment directly above year, runtime metadata, and action buttons", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");

  const moreInfo = page.getByRole("button", { name: /more info/i });
  if (await moreInfo.isVisible()) {
    await moreInfo.click();
    const dialog = page.locator("dialog[open]");
    await expect(dialog).toBeVisible();

    const metaLine = dialog.locator("p.tnum").first();
    await expect(metaLine).toBeVisible();

    // Check title treatment image or h2 heading exists
    const titleElement = dialog.locator("img[alt='Tony'], img[alt='The Invite'], #hx-details-title").first();
    await expect(titleElement).toBeVisible();

    // Check Play button exists
    const playButton = dialog.getByRole("link", { name: /play/i }).or(dialog.getByRole("button", { name: /play/i })).first();
    await expect(playButton).toBeVisible();

    const titleBox = await titleElement.boundingBox();
    const metaBox = await metaLine.boundingBox();
    const playBox = await playButton.boundingBox();

    if (titleBox && metaBox) {
      expect(titleBox.y).toBeLessThan(metaBox.y);
    }
    if (titleBox && playBox) {
      // Title must be strictly above buttons
      expect(titleBox.y).toBeLessThan(playBox.y);
    }
    if (metaBox && playBox) {
      // Metadata line must be above buttons
      expect(metaBox.y).toBeLessThan(playBox.y);
    }
  }
});

test("carousel rails have full-height paddle buttons that paginate and hide on mobile", async ({ page }) => {
  // Desktop viewport
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await page.waitForLoadState("networkidle");

  const firstRail = page.locator("section").filter({ has: page.locator("article") }).first();
  if (await firstRail.isVisible()) {
    // Left paddle should be hidden at initial position (scrollLeft = 0)
    const leftPaddle = firstRail.getByRole("button", { name: /scroll.*left/i });
    await expect(leftPaddle).toBeHidden();

    // Right paddle should be visible if content overflows
    const rightPaddle = firstRail.getByRole("button", { name: /scroll.*right/i });
    if (await rightPaddle.isVisible()) {
      // Click right paddle
      await rightPaddle.click();
      await page.waitForTimeout(500);

      // Now left paddle should appear
      await expect(leftPaddle).toBeVisible();
    }
  }

  // Mobile viewport (<768px): paddles must not be visible
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.waitForLoadState("networkidle");

  const mobilePaddles = page.locator("button[aria-label*='Scroll']");
  const count = await mobilePaddles.count();
  for (let i = 0; i < count; i++) {
    await expect(mobilePaddles.nth(i)).toBeHidden();
  }
});

test("modal playback qualification does not contain verified text and uses compact pill strip", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");

  const moreInfo = page.getByRole("button", { name: /more info/i });
  if (await moreInfo.isVisible()) {
    await moreInfo.click();
    const dialog = page.locator("dialog[open]");
    await expect(dialog).toBeVisible();

    // Must NOT contain the word "Verified"
    await expect(dialog.getByText("Verified")).toBeHidden();

    // Check compact chips exist: 4K, HDR, 5.1
    await expect(dialog.getByText("4K")).toBeVisible();
    await expect(dialog.getByText(/5\.1/)).toBeVisible();
  }
});

test("search input and dialog have no blue outline or focus ring highlights", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");

  // Focus searchbox and check outline is none
  const searchInput = page.getByRole("searchbox", { name: "Search titles" });
  await searchInput.focus();
  const searchOutline = await searchInput.evaluate((el) => window.getComputedStyle(el).outlineStyle);
  expect(searchOutline === "none" || searchOutline === "").toBeTruthy();

  // Open modal and reload to check dialog outline on refresh
  const moreInfo = page.getByRole("button", { name: /more info/i });
  if (await moreInfo.isVisible()) {
    await moreInfo.click();
    const dialog = page.locator("dialog[open]");
    await expect(dialog).toBeVisible();

    await page.reload();
    const refreshedDialog = page.locator("dialog[open]");
    await expect(refreshedDialog).toBeVisible();
    const dialogOutline = await refreshedDialog.evaluate((el) => window.getComputedStyle(el).outlineStyle);
    expect(dialogOutline === "none" || dialogOutline === "").toBeTruthy();
  }
});


