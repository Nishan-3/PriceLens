import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

/**
 * Read-only checks against the real local catalog. Set E2E_SHOTS to a folder to save screenshots.
 * E2E_LIVE_BASE_URL=http://localhost:5180 npx playwright test --project=live
 * E2E_LIVE_API_URL is needed only when the API has another address than the website.
 */
test.skip(!process.env.E2E_LIVE_BASE_URL, "E2E_LIVE_BASE_URL not set");

const total = async (page: import("@playwright/test").Page, query: string) => {
  const found = await page.request.get(`${process.env.E2E_LIVE_API_URL ?? ""}/api/catalog/search?${query}&limit=1`);
  return ((await found.json()) as { pagination: { total: number } }).pagination.total;
};

const PAGES = {
  home: "/",
  search: "/search?q=charizard",
  "in-stock": "/search?inStock=true",
  sports: "/search?domain=SPORTS",
  sealed: "/search?category=SEALED",
};
const VIEWS = { desktop: { width: 1440, height: 1000 }, mobile: { width: 390, height: 844 } };

for (const [view, viewport] of Object.entries(VIEWS)) {
  test.describe(view, () => {
    test.use({ viewport });

    const check = async (page: import("@playwright/test").Page, name: string) => {
      await page.waitForLoadState("networkidle").catch(() => {});
      await expect(page.getByText("Mock data mode")).toHaveCount(0);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, name).toBeLessThanOrEqual(0);
      if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${view}-${name}.png` });
      const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
      expect(axe.violations.map(v => v.id), name).toEqual([]);
    };

    for (const [name, path] of Object.entries(PAGES)) {
      test(`${name} shows real data`, async ({ page }) => {
        await page.goto(path);
        const first = page.getByRole("article").first();
        await expect(first).toContainText(/\d/);
        if (name === "in-stock") await expect(first).toContainText("In stock");
        await check(page, name);
      });
    }

    test("card page compares stores, current or dated", async ({ page }) => {
      // Whether any widely sold card was checked today depends on the data, so the API says which case to expect.
      const wide = (await total(page, "game=POKEMON&minStores=4")) > 0 ? "game=POKEMON&minStores=4" : "minStores=2";
      const current = (await total(page, `${wide}&inStock=true`)) > 0;
      await page.goto(`/search?${wide}${current ? "&inStock=true" : ""}`);
      await page.getByRole("article").first().getByRole("link").click();
      await expect(page).toHaveURL(/\/cards\/\d+/);
      const table = page.getByRole("table", { name: /Store prices/ });
      if (current) await expect(table.getByRole("rowgroup", { name: "Current offers" })).toContainText("In stock");
      else {
        await expect(table.getByRole("rowgroup").last()).toContainText("$");
        await expect(table).not.toContainText("In stock");
      }
      await check(page, "card");
    });

    test("a store item opens and shows one store", async ({ page }) => {
      await page.goto("/search?domain=SPORTS");
      await page.locator('article a[href^="/cards/s"]').first().click();
      await expect(page.getByRole("heading", { name: /^1 store/ })).toBeVisible();
      await check(page, "store-item");
    });
  });
}

test("paging reaches the end of the full catalog", async ({ page }) => {
  const pages = Math.floor((await total(page, "page=1")) / 24);
  expect(pages).toBeGreaterThan(1000);
  await page.goto(`/search?view=all&page=${pages}`);
  await expect(page.getByRole("article").first()).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(24);
});
