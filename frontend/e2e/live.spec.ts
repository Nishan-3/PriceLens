import { expect, test } from "@playwright/test";

/**
 * Read-only smoke test against a real PriceLens API (bounded: a handful of GET requests).
 * Run with E2E_LIVE_BASE_URL=http://localhost:5174 npx playwright test --project=live
 */
test.skip(!process.env.E2E_LIVE_BASE_URL, "E2E_LIVE_BASE_URL not set");

test("live home, search and detail render real data without mock banner", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Mock data mode")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Pokémon/ }).first()).toBeVisible();

  await page.goto("/search?q=charizard&game=POKEMON&inStockOnly=true&sort=price_asc");
  const first = page.getByRole("article").first();
  await expect(first).toContainText(/From \$\d/);
  await first.getByRole("link").first().click();
  await expect(page).toHaveURL(/\/cards\/\d+/);
  await expect(page.getByRole("region", { name: /Lowest (item|delivered) price|No current offer/ })).toBeVisible();
});
