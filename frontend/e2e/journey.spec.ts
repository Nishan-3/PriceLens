import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("mock mode is explicit and visibly labelled", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("status").filter({ hasText: "Mock data mode" })).toBeVisible();
});

test("complete search-to-retailer journey", async ({ page }) => {
  await page.goto("/");
  const box = page.getByRole("combobox", { name: "Search trading cards" });
  await box.fill("lap");
  await box.pressSequentially("ras");
  const option = page.getByRole("option", { name: /Lapras.*Pokémon/ });
  await expect(option).toBeVisible();
  await box.press("ArrowDown");
  await box.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=Lapras&game=POKEMON$/);

  const result = page.getByRole("article").filter({ hasText: "Lapras" }).first();
  await result.getByRole("link").first().click();
  await expect(page).toHaveURL(/\/cards\/152168/);

  const offers = page.getByRole("list", { name: /Store offers, Near Mint/ });
  const best = offers.getByRole("listitem").first();
  await expect(best).toContainText("$48.00");
  await expect(best).toContainText("Lowest price");
  await expect(offers).not.toContainText(/cheapest|guarantee/i);
  const buy = best.getByRole("link", { name: /^Visit store at .* \(opens in a new tab\)/ });
  await expect(buy).toHaveAttribute("href", /^https?:\/\//);
  await expect(buy).toHaveAttribute("target", "_blank");
  await expect(buy).toHaveAttribute("rel", /noopener/);

  // Stale offers are collapsed and never shown as current or lowest.
  await expect(offers).not.toContainText("$19.99");
  await page.getByRole("button", { name: "2 unavailable offers" }).click();
  await expect(page.getByText("Not checked in the last 24 hours", { exact: false })).toBeVisible();
});

test("filters stay in the URL and survive reload and back navigation", async ({ page, isMobile }) => {
  await page.goto("/search?domain=TCG");
  // In stock is the default; including out-of-stock cards is an explicit, removable choice.
  const chip = page.getByRole("button", { name: "Remove filter Including out-of-stock" });
  await expect(chip).toHaveCount(0);
  if (isMobile) await page.getByRole("button", { name: /^Filters/ }).click();
  const scope = isMobile ? page.getByRole("dialog", { name: "Filters" }) : page.getByRole("complementary", { name: "Filters" });
  await scope.getByRole("switch", { name: /Include out-of-stock/ }).click();
  await expect(page).toHaveURL(/\/search\?domain=TCG&inStockOnly=false$/);
  if (isMobile) await page.getByRole("button", { name: "Close filters" }).click();
  await page.reload();
  await expect(chip).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/search\?domain=TCG$/);
  await expect(chip).toHaveCount(0);
});

test("homepage game tiles and the under-$30 row open real searches and cards", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: /^Pokémon/ }).first().click();
  await expect(page).toHaveURL(/\/search\?domain=TCG&game=POKEMON$/);
  await page.goBack();
  const row = page.getByRole("region", { name: "Pokémon singles under $30" });
  await row.getByRole("article").filter({ hasText: "Lapras" }).getByRole("link").click();
  await expect(page).toHaveURL(/\/cards\/152168/);
  await expect(page.getByRole("list", { name: /Store offers, Near Mint/ }).getByRole("listitem").first()).toContainText("$48.00");
});

test("autocomplete shows in-stock matches that open the card", async ({ page }) => {
  await page.goto("/search?q=x");
  const box = page.getByRole("combobox", { name: "Search trading cards" });
  await box.fill("lapras");
  const group = page.getByRole("group", { name: "Cards in stock" });
  await expect(group).toBeVisible();
  await group.getByRole("option", { name: /Lapras/ }).click();
  await expect(page).toHaveURL(/\/cards\/152168$/);
});

test("price history chart is keyboard navigable", async ({ page }) => {
  await page.goto("/cards/152168");
  await page.getByRole("button", { name: /Price history/ }).click();
  const chart = page.getByRole("application", { name: /Price history/ });
  await chart.focus();
  await page.keyboard.press("End");
  await expect(page.locator("#history-readout")).toContainText(/Observation 4 of 4/);
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#history-readout")).toContainText(/Observation 3 of 4/);
});

for (const path of ["/", "/search?q=lapras", "/cards/152168", "/nope"]) {
  test(`no WCAG A/AA violations on ${path}`, async ({ page }) => {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(results.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
}
