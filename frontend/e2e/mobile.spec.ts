import { expect, test } from "@playwright/test";

test.describe("mobile layout", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile only");

  test("navigation is visible and reachable without a menu", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Browse" });
    for (const name of ["TCG", "Sports", "Non-Sports", "Sealed"]) await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
    await nav.getByRole("link", { name: "Sealed", exact: true }).click();
    await expect(page).toHaveURL(/\/search\?category=SEALED$/);
    await expect(nav.getByRole("link", { name: "Sealed" })).toHaveAttribute("aria-current", "page");
    // Compact search appears on non-home pages.
    await expect(page.getByRole("banner").getByRole("combobox", { name: "Search trading cards" })).toBeVisible();
  });

  test("filter drawer opens and closes with Escape", async ({ page }) => {
    await page.goto("/search?q=lapras");
    await page.getByRole("button", { name: /^Filters/ }).click();
    const dialog = page.getByRole("dialog", { name: "Filters" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("filter drawer applies with Show results", async ({ page }) => {
    await page.goto("/search?q=lapras");
    await page.getByRole("button", { name: /^Filters/ }).click();
    const dialog = page.getByRole("dialog", { name: "Filters" });
    await dialog.getByRole("button", { name: /^Show \d/ }).click();
    await expect(dialog).toBeHidden();
  });

  test("no horizontal overflow on key pages", async ({ page }) => {
    for (const path of ["/", "/search?q=lapras", "/cards/152168"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });

  test("offers fit the screen with a full-width visit button", async ({ page }) => {
    await page.goto("/cards/152168");
    const row = page.getByRole("list", { name: /Store offers/ }).getByRole("listitem").first();
    await expect(row).toBeVisible();
    const box = await row.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    const visit = await row.getByRole("link", { name: /^Visit store/ }).boundingBox();
    expect(visit!.height).toBeGreaterThanOrEqual(44);
    expect(visit!.width).toBeGreaterThan(box!.width * 0.8);
  });
});
