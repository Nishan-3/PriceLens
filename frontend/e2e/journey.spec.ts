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

  const panel = page.getByRole("region", { name: /Lowest item price · Near Mint/ });
  await expect(panel).toContainText("$48.00");
  await expect(panel).not.toContainText(/cheapest|guarantee/i);
  const buy = panel.getByRole("link", { name: /^Visit .* \(opens in a new tab\)/ });
  await expect(buy).toHaveAttribute("href", /^https?:\/\//);
  await expect(buy).toHaveAttribute("target", "_blank");
  await expect(buy).toHaveAttribute("rel", /noopener/);

  // Stale offers are listed separately and never as current or lowest.
  const stale = page.getByRole("table", { name: "Stale offers" });
  await expect(stale).toContainText("$19.99");
  await expect(page.getByRole("table", { name: /Current offers/ })).not.toContainText("$19.99");
});

test("filters stay in the URL and survive reload and back navigation", async ({ page, isMobile }) => {
  await page.goto("/search?domain=TCG");
  // In stock is the default and shown as a removable filter.
  await expect(page.getByRole("button", { name: "Remove filter In stock" })).toBeVisible();
  if (isMobile) await page.getByRole("button", { name: /^Filters/ }).click();
  const scope = isMobile ? page.getByRole("dialog", { name: "Filters" }) : page.getByRole("complementary", { name: "Filters" });
  await scope.getByRole("checkbox", { name: /In stock/ }).click();
  await expect(page).toHaveURL(/\/search\?domain=TCG&inStockOnly=false$/);
  await page.reload();
  await expect(page.getByRole("button", { name: "Remove filter In stock" })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/search\?domain=TCG$/);
  await expect(page.getByRole("button", { name: "Remove filter In stock" })).toBeVisible();
});

test("homepage spotlight opens the featured comparison group", async ({ page }) => {
  await page.goto("/");
  const spot = page.getByRole("article", { name: "Lapras" });
  await spot.getByRole("link", { name: /Compare 3 stores/ }).click();
  await expect(page).toHaveURL(/\/cards\/152168\?group=/);
  await expect(page.getByRole("region", { name: /Lowest item price · Near Mint/ })).toContainText("$48.00");
});

test("autocomplete shows in-stock matches that open the card", async ({ page }) => {
  await page.goto("/search?q=x");
  const box = page.getByRole("combobox", { name: "Search trading cards" });
  await box.fill("lapras");
  const group = page.getByRole("group", { name: "In stock now" });
  await expect(group).toBeVisible();
  await group.getByRole("option", { name: /Lapras/ }).click();
  await expect(page).toHaveURL(/\/cards\/152168$/);
});

test("price history chart is keyboard navigable", async ({ page }) => {
  await page.goto("/cards/152168");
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
