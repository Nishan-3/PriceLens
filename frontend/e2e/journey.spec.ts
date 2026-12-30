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

  const table = page.getByRole("table", { name: /Store prices, Near Mint/ });
  const best = table.getByRole("rowgroup", { name: "Current offers" }).getByRole("row").first();
  await expect(best).toContainText("$48.00");
  await expect(best).toContainText("Lowest price");
  const visit = best.getByRole("link", { name: /^Visit store Dapper Games \(opens in a new tab\)$/ });
  await expect(visit).toHaveAttribute("href", /^https?:\/\//);
  await expect(visit).toHaveAttribute("target", "_blank");
  await expect(visit).toHaveAttribute("rel", /noopener/);

  // The cheaper but older price is listed as past, never as current or lowest.
  const past = table.getByRole("rowgroup", { name: "Past prices" });
  await expect(past).toContainText("$19.99");
  await expect(past).not.toContainText(/Lowest|In stock/);
});

test("filters stay in the URL and survive reload and back navigation", async ({ page, isMobile }) => {
  await page.goto("/search?domain=TCG");
  const chip = page.getByRole("button", { name: "Remove filter In stock" });
  await expect(chip).toHaveCount(0);
  if (isMobile) await page.getByRole("button", { name: /^Filters/ }).click();
  const scope = isMobile ? page.getByRole("dialog", { name: "Filters" }) : page.getByRole("complementary", { name: "Filters" });
  await scope.getByRole("switch", { name: "In stock today" }).click();
  await expect(page).toHaveURL(/\/search\?domain=TCG&inStock=true$/);
  if (isMobile) await page.getByRole("button", { name: "Close filters" }).click();
  await page.reload();
  await expect(chip).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/search\?domain=TCG$/);
  await expect(chip).toHaveCount(0);
});

test("homepage tiles and shelves open real searches and cards", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Pokémon 30,000", exact: true }).first().click();
  await expect(page).toHaveURL(/\/search\?game=POKEMON$/);
  await page.goBack();
  await page.getByRole("region", { name: "Widely stocked" }).getByRole("article").filter({ hasText: "Lapras" }).getByRole("link").click();
  await expect(page).toHaveURL(/\/cards\/152168/);
});

test("every homepage suggestion can be seen, and the keyboard keeps the chosen one in view", async ({ page }) => {
  await page.goto("/");
  const box = page.getByRole("combobox", { name: "Search trading cards" });
  await box.fill("char");
  const options = page.getByRole("option");
  await expect(options.first()).toBeVisible();
  // Nothing but the list itself may scroll or cut it off.
  const uncovered = () => page.evaluate(() => {
    const active = document.querySelector('[role="option"][aria-selected="true"]')!;
    const r = active.getBoundingClientRect();
    return active.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  for (let i = 0; i < (await options.count()); i++) {
    await box.press("ArrowDown");
    expect(await uncovered(), `suggestion ${i + 1}`).toBe(true);
  }
  expect(await page.locator("section").first().evaluate(e => e.scrollTop)).toBe(0);
});

test("autocomplete shows matching cards that open the card", async ({ page }) => {
  await page.goto("/search?q=x");
  await page.getByRole("combobox", { name: "Search trading cards" }).fill("lapras");
  const group = page.getByRole("group", { name: "Products" });
  await group.getByRole("option", { name: /Lapras/ }).click();
  await expect(page).toHaveURL(/\/cards\/152168$/);
});

for (const path of ["/", "/search?q=lapras", "/cards/152168", "/nope"]) {
  test(`no WCAG A/AA violations on ${path}`, async ({ page }) => {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(results.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
}
