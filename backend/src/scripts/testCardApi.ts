import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

const schema = "pricelens_card_api_test_" + randomUUID().replaceAll("-", "");
const dbUrl = new URL(process.env.DATABASE_URL!);
dbUrl.searchParams.set("options", "-c search_path=" + schema);
process.env.DATABASE_URL = dbUrl.href;

const { pool, shutdownPool } = await import("../config/database.js");
const { setListingActiveStatus } = await import("../repositories/listingRepository.js");
const { applyPlaceholderRemediation, rollbackPlaceholderRemediation } = await import("./remediatePlaceholderListings.js");
process.env.API_ALLOWED_ORIGINS = "https://frontend.example";
process.env.API_RATE_LIMIT_PER_MINUTE = "100000";
const { app } = await import("../app.js");
const { createRateLimiter, rateLimitPerMinuteFromEnv } = await import("../middleware/rateLimit.js");

// Rate limiter unit checks (fake clock, fake request/response).
{
  let clock = 1_000_000;
  const limiter = createRateLimiter({ limit: 2, windowMs: 60_000, maxTrackedClients: 2, now: () => clock });
  const call = (ip: string) => {
    const headers: Record<string, string> = {};
    const out = { status: 200, nextCalled: false, headers };
    const res = {
      set(k: string, v: string) { headers[k] = v; return res; },
      status(code: number) { out.status = code; return res; },
      json() { return res; },
    };
    limiter({ ip, socket: {} } as never, res as never, () => { out.nextCalled = true; });
    return out;
  };
  assert.equal(call("10.0.0.1").nextCalled, true);
  assert.equal(call("10.0.0.1").nextCalled, true);
  const limited = call("10.0.0.1");
  assert.equal(limited.status, 429);
  assert.equal(limited.nextCalled, false);
  assert.equal(limited.headers["Retry-After"], "60");
  assert.equal(call("10.0.0.2").nextCalled, true, "other clients are unaffected");
  assert.equal(call("10.0.0.3").status, 429, "tracking table is bounded");
  clock += 60_000;
  assert.equal(call("10.0.0.1").nextCalled, true, "window resets");
  const off = createRateLimiter({ limit: 0, windowMs: 60_000 });
  let passed = 0;
  for (let i = 0; i < 1000; i++) off({ ip: "x", socket: {} } as never, {} as never, () => { passed++; });
  assert.equal(passed, 1000);
  assert.equal(rateLimitPerMinuteFromEnv(undefined), 600);
  assert.equal(rateLimitPerMinuteFromEnv("0"), 0);
  assert.equal(rateLimitPerMinuteFromEnv("-5"), 600);
  assert.equal(rateLimitPerMinuteFromEnv("abc"), 600);
  console.log("PASS API rate limiter: per-client cap, 429 + Retry-After, bounded table, window reset, disable switch");
}

interface ApiEnvelope<T = unknown> {
  success: boolean;
  message?: string;
  data?: T;
  cardId?: string;
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

async function requestJson<T = unknown>(
  baseUrl: string,
  path: string,
): Promise<{ status: number; body: ApiEnvelope<T> }> {
  const res = await fetch(`${baseUrl}${path}`);
  const body = (await res.json()) as ApiEnvelope<T>;
  return { status: res.status, body };
}

async function setupIsolatedSchema(): Promise<void> {
  await pool.query(`CREATE SCHEMA ${schema}`);
  await pool.query(`
    CREATE TABLE ${schema}.products (
      LIKE public.products INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT uq_products_id_type UNIQUE (id, product_type)
    );
    CREATE TABLE ${schema}.tcg_items (
      LIKE public.tcg_items INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (product_id),
      CONSTRAINT fk_tcg_items_product FOREIGN KEY (product_id, product_type)
        REFERENCES ${schema}.products(id, product_type) ON DELETE RESTRICT
    );
    CREATE UNIQUE INDEX uq_tcg_items_single_identity
      ON ${schema}.tcg_items (game, COALESCE(normalized_set_code, normalized_set_name), normalized_collector_number, normalized_name)
      WHERE product_category = 'SINGLE';
    CREATE UNIQUE INDEX uq_tcg_items_sealed_identity
      ON ${schema}.tcg_items (game, normalized_name)
      WHERE product_category = 'SEALED';
    CREATE INDEX idx_tcg_items_normalized_name_prefix
      ON ${schema}.tcg_items (normalized_name text_pattern_ops);
    CREATE INDEX idx_tcg_items_normalized_name_trgm
      ON ${schema}.tcg_items USING gin (normalized_name public.gin_trgm_ops);

    CREATE TABLE ${schema}.product_variants (
      LIKE public.product_variants INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT fk_pv_product_type FOREIGN KEY (product_id, product_type)
        REFERENCES ${schema}.products(id, product_type) ON DELETE RESTRICT,
      CONSTRAINT uq_pv_id_type UNIQUE (id, product_type),
      CONSTRAINT uq_pv_id_product_type UNIQUE (id, product_id, product_type)
    );
    CREATE TABLE ${schema}.tcg_item_variants (
      LIKE public.tcg_item_variants INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (variant_id),
      CONSTRAINT fk_tcg_variants_pv FOREIGN KEY (variant_id, product_id, product_type)
        REFERENCES ${schema}.product_variants(id, product_id, product_type) ON DELETE RESTRICT,
      CONSTRAINT uq_tcg_item_variants_identity UNIQUE (product_id, normalized_language, normalized_finish)
    );
    CREATE TABLE ${schema}.retailers (
      LIKE public.retailers INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT uq_retailers_slug UNIQUE (slug)
    );
    CREATE TABLE ${schema}.retailer_price_placeholders (
      LIKE public.retailer_price_placeholders INCLUDING ALL,
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE RESTRICT
    );
    CREATE TABLE ${schema}.price_placeholder_remediations (
      LIKE public.price_placeholder_remediations INCLUDING ALL
    );
    CREATE TABLE ${schema}.listings (
      LIKE public.listings INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT uq_listings_retailer_offer UNIQUE (retailer_id, offer_key),
      CONSTRAINT uq_listings_id_retailer UNIQUE (id, retailer_id),
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE RESTRICT,
      FOREIGN KEY (variant_id, listing_domain) REFERENCES ${schema}.product_variants(id, product_type) ON DELETE RESTRICT
    );
    CREATE TABLE ${schema}.scrape_jobs (
      LIKE public.scrape_jobs INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT uq_scrape_jobs_schedule UNIQUE (retailer_id, target_url, scheduled_at),
      CONSTRAINT uq_scrape_jobs_id_retailer UNIQUE (id, retailer_id),
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE RESTRICT
    );
    CREATE TABLE ${schema}.price_history (
      LIKE public.price_history INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT fk_ph_listing_retailer FOREIGN KEY (listing_id, retailer_id)
        REFERENCES ${schema}.listings(id, retailer_id) ON DELETE RESTRICT,
      CONSTRAINT fk_ph_job_retailer FOREIGN KEY (scrape_job_id, retailer_id)
        REFERENCES ${schema}.scrape_jobs(id, retailer_id) ON DELETE RESTRICT,
      CONSTRAINT uq_price_history_listing_job UNIQUE (listing_id, scrape_job_id)
    );
    CREATE TABLE ${schema}.retailer_shipping_policies (
      LIKE public.retailer_shipping_policies INCLUDING ALL EXCLUDING INDEXES,
      PRIMARY KEY (id),
      CONSTRAINT uq_retailer_shipping_policy UNIQUE (retailer_id, country_code, currency),
      FOREIGN KEY (retailer_id) REFERENCES ${schema}.retailers(id) ON DELETE CASCADE
    );
  `);

  const iso = await pool.query<{ ok: boolean }>(
    `SELECT current_setting('search_path') = $1
       AND to_regclass('tcg_items') = to_regclass($2)
       AND to_regclass('listings') = to_regclass($3) AS ok`,
    [schema, `${schema}.tcg_items`, `${schema}.listings`],
  );
  assert.equal(iso.rows[0]?.ok, true);
}

function norm(value: string): string {
  return value.trim().toLowerCase().replace(/[\u2010\u2011]/g, "-").replace(/\s+/g, " ");
}

async function seedCard(input: {
  explicitProductId?: string;
  explicitVariantId?: string;
  domain: "TCG" | "SPORTS" | "NON_SPORTS";
  game: string;
  category: "SINGLE" | "SEALED";
  name: string;
  setCode?: string | null;
  setName?: string | null;
  collectorNumber?: string | null;
  rarity?: string | null;
  series?: string | null;
  edition?: string | null;
  language?: string | null;
  finish?: string | null;
  imageUrl?: string | null;
}): Promise<{ productId: string; variantId: string }> {
  let productId: string;
  if (input.explicitProductId) {
    const pRes = await pool.query<{ id: string }>(
      `INSERT INTO products (id, product_type, name) OVERRIDING SYSTEM VALUE VALUES ($1::bigint, 'TCG', $2) RETURNING id::text AS id`,
      [input.explicitProductId, input.name],
    );
    productId = pRes.rows[0]!.id;
  } else {
    const pRes = await pool.query<{ id: string }>(
      `INSERT INTO products (product_type, name) VALUES ('TCG', $1) RETURNING id::text AS id`,
      [input.name],
    );
    productId = pRes.rows[0]!.id;
  }

  await pool.query(
    `INSERT INTO tcg_items (
       product_id, collectible_domain, game, product_category, name, normalized_name,
       set_code, normalized_set_code, set_name, normalized_set_name,
       collector_number, normalized_collector_number, rarity, series, edition
     ) VALUES ($1::bigint, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [
      productId,
      input.domain,
      input.game,
      input.category,
      input.name,
      norm(input.name),
      input.setCode ?? null,
      input.setCode ? norm(input.setCode) : null,
      input.setName ?? null,
      input.setName ? norm(input.setName) : null,
      input.collectorNumber ?? null,
      input.collectorNumber ? norm(input.collectorNumber).replace(/^#/, "").replace(/^0+(?=\d)/, "") : null,
      input.rarity ?? null,
      input.series ?? null,
      input.edition ?? null,
    ],
  );

  let variantId: string;
  if (input.explicitVariantId) {
    const pvRes = await pool.query<{ id: string }>(
      `INSERT INTO product_variants (id, product_id, product_type, image_url) OVERRIDING SYSTEM VALUE
       VALUES ($1::bigint, $2::bigint, 'TCG', $3) RETURNING id::text AS id`,
      [input.explicitVariantId, productId, input.imageUrl ?? null],
    );
    variantId = pvRes.rows[0]!.id;
  } else {
    const pvRes = await pool.query<{ id: string }>(
      `INSERT INTO product_variants (product_id, product_type, image_url)
       VALUES ($1::bigint, 'TCG', $2) RETURNING id::text AS id`,
      [productId, input.imageUrl ?? null],
    );
    variantId = pvRes.rows[0]!.id;
  }

  await pool.query(
    `INSERT INTO tcg_item_variants (
       variant_id, product_id, language, normalized_language, finish, normalized_finish
     ) VALUES ($1::bigint, $2::bigint, $3, $4, $5, $6)`,
    [
      variantId,
      productId,
      input.language ?? "English",
      norm(input.language ?? "English"),
      input.finish ?? "Normal",
      norm(input.finish ?? "Normal"),
    ],
  );

  return { productId, variantId };
}

async function addVariant(productId: string, language: string, finish: string): Promise<string> {
  const pvRes = await pool.query<{ id: string }>(
    `INSERT INTO product_variants (product_id, product_type) VALUES ($1::bigint, 'TCG') RETURNING id::text AS id`,
    [productId],
  );
  const variantId = pvRes.rows[0]!.id;
  await pool.query(
    `INSERT INTO tcg_item_variants (variant_id, product_id, language, normalized_language, finish, normalized_finish)
     VALUES ($1::bigint, $2::bigint, $3, $4, $5, $6)`,
    [variantId, productId, language, norm(language), finish, norm(finish)],
  );
  return variantId;
}

async function seedRetailer(
  name: string,
  slug: string,
  isActive = true,
  countryCode = "US",
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO retailers (name, slug, base_url, is_active, country_code)
     VALUES ($1, $2, $3, $4, $5) RETURNING id::text AS id`,
    [name, slug, `https://${slug}.invalid`, isActive, countryCode],
  );
  return rows[0]!.id;
}

async function seedJob(retailerId: string, url: string, scheduledAt: Date): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO scrape_jobs (retailer_id, target_url, status, scheduled_at, next_attempt_at, started_at, finished_at)
     VALUES ($1::bigint, $2, 'SUCCEEDED', $3, $3, $3, $3) RETURNING id::text AS id`,
    [retailerId, url, scheduledAt.toISOString()],
  );
  return rows[0]!.id;
}

async function seedListing(input: {
  retailerId: string;
  variantId: string;
  offerKey: string;
  domain: "TCG" | "SPORTS" | "NON_SPORTS";
  game: string;
  category: "SINGLE" | "SEALED";
  title: string;
  cardName?: string | null;
  setCode?: string | null;
  setName?: string | null;
  collectorNumber?: string | null;
  language?: string | null;
  finish?: string | null;
  rarity?: string | null;
  edition?: string | null;
  isGraded?: boolean;
  cardCondition?: string | null;
  gradingCompany?: string | null;
  grade?: string | null;
  priceCents: number;
  shippingCents: number | null;
  currency: string;
  inStock: boolean | null;
  availableQuantity?: number | null;
  isActive?: boolean;
  lastCheckedAt: Date | null;
  lastSeenAt: Date;
  url: string;
}): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO listings (
       retailer_id, variant_id, listing_domain, collectible_domain, game, product_category,
       offer_key, title, card_name, set_code, set_name, collector_number, language, finish,
       rarity, edition, is_graded, card_condition, grading_company, grade,
       condition, url, match_status, is_active, first_seen_at, last_seen_at, last_checked_at,
       latest_price_cents, latest_shipping_cents, latest_currency, latest_in_stock, available_quantity
     ) VALUES (
       $1::bigint, $2::bigint, 'TCG', $3, $4, $5,
       $6, $7, $8, $9, $10, $11, $12, $13,
       $14, $15, $16, $17, $18, $19,
       'UNKNOWN', $20, 'MATCH', $21, $22, $22, $23,
       $24, $25, $26, $27, $28
     ) RETURNING id::text AS id`,
    [
      input.retailerId,
      input.variantId,
      input.domain,
      input.game,
      input.category,
      input.offerKey,
      input.title,
      input.cardName ?? null,
      input.setCode ?? null,
      input.setName ?? null,
      input.collectorNumber ?? null,
      input.language ?? "English",
      input.finish ?? "Normal",
      input.rarity ?? null,
      input.edition ?? null,
      input.isGraded ?? false,
      input.isGraded ? null : (input.cardCondition ?? (input.category === "SEALED" ? "SEALED" : "NM")),
      input.isGraded ? (input.gradingCompany ?? null) : null,
      input.isGraded ? (input.grade ?? null) : null,
      input.url,
      input.isActive ?? true,
      input.lastSeenAt.toISOString(),
      input.lastCheckedAt ? input.lastCheckedAt.toISOString() : null,
      input.priceCents,
      input.shippingCents,
      input.currency,
      input.inStock,
      input.availableQuantity ?? null,
    ],
  );
  return rows[0]!.id;
}

async function seedHistory(input: {
  retailerId: string;
  listingId: string;
  jobId: string;
  priceCents: number;
  shippingCents: number | null;
  currency: string;
  inStock: boolean | null;
  observedAt: Date;
}): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO price_history (
       retailer_id, listing_id, scrape_job_id, price_cents, shipping_cents, currency, in_stock, observed_at
     ) VALUES ($1::bigint, $2::bigint, $3::bigint, $4, $5, $6, $7, $8)
     RETURNING id::text AS id`,
    [
      input.retailerId,
      input.listingId,
      input.jobId,
      input.priceCents,
      input.shippingCents,
      input.currency,
      input.inStock,
      input.observedAt.toISOString(),
    ],
  );
  return rows[0]!.id;
}

async function runTests(): Promise<void> {
  await setupIsolatedSchema();
  // Same guard as migration 016 (LIKE copies no triggers); the function resolves tables through
  // this schema's search_path.
  await pool.query(`
    CREATE TRIGGER trg_listings_placeholder_guard_ins BEFORE INSERT ON ${schema}.listings
      FOR EACH ROW WHEN (NEW.is_active) EXECUTE FUNCTION public.enforce_listing_price_not_placeholder();
    CREATE TRIGGER trg_listings_placeholder_guard_upd BEFORE UPDATE ON ${schema}.listings
      FOR EACH ROW WHEN (NEW.is_active AND (OLD.is_active IS DISTINCT FROM NEW.is_active
        OR OLD.latest_price_cents IS DISTINCT FROM NEW.latest_price_cents
        OR OLD.latest_currency IS DISTINCT FROM NEW.latest_currency OR OLD.retailer_id IS DISTINCT FROM NEW.retailer_id))
      EXECUTE FUNCTION public.enforce_listing_price_not_placeholder();
  `);

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const ready = await fetch(baseUrl + "/ready");
    assert.equal(ready.status, 200);
    assert.equal(ready.headers.get("x-powered-by"), null);
    const allowed = await fetch(baseUrl + "/api/cards", { method: "OPTIONS", headers: { Origin: "https://frontend.example" } });
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://frontend.example");
    const denied = await fetch(baseUrl + "/health", { headers: { Origin: "https://other.example" } });
    assert.equal(denied.headers.get("access-control-allow-origin"), null);
    const oversized = await fetch(baseUrl + "/api/cards", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify("x".repeat(103_000)),
    });
    assert.equal(oversized.status, 413);
    const now = new Date();
    const freshTime = new Date(now.getTime() - 2 * 3600_000); // 2h ago
    const staleTime = new Date(now.getTime() - 30 * 3600_000); // 30h ago (>24h)

    // Seed retailers (active + inactive)
    const storeAlpha = await seedRetailer("Alpha Cards", "alpha-cards", true);
    const storeBeta = await seedRetailer("Beta TCG", "beta-tcg", true);
    const storeGamma = await seedRetailer("Gamma Games", "gamma-games", true);
    const storeInactive = await seedRetailer("Closed Shop", "closed-shop", false);

    // Seed cards across ALL 3 collectible domains + BIGINT > MAX_SAFE_INTEGER
    const charizard = await seedCard({
      explicitProductId: "9007199254740993",
      explicitVariantId: "9007199254740995",
      domain: "TCG",
      game: "POKEMON",
      category: "SINGLE",
      name: "Charizard ex",
      setCode: "sv3pt5",
      setName: "Scarlet & Violet 151",
      collectorNumber: "199/165",
      rarity: "Special Illustration Rare",
      series: "Scarlet & Violet",
      edition: "Unlimited",
      language: "English",
      finish: "Holofoil",
      imageUrl: "https://img.invalid/charizard.png",
    });
    const charizardJpVariant = await addVariant(charizard.productId, "Japanese", "Holofoil");

    const boosterBox = await seedCard({
      domain: "TCG",
      game: "POKEMON",
      category: "SEALED",
      name: "151 Booster Box",
      setCode: "sv3pt5",
      setName: "Scarlet & Violet 151",
      rarity: null,
      series: "Scarlet & Violet",
      language: "English",
      finish: "Sealed",
    });

    const sportsCard = await seedCard({
      domain: "SPORTS",
      game: "SOCCER",
      category: "SINGLE",
      name: "Lionel Messi Prizm 100% Real_Deal",
      setCode: "PRIZM22",
      setName: "Panini Prizm World Cup",
      collectorNumber: "45",
      rarity: "Silver Prizm",
      series: "Prizm",
      language: "English",
      finish: "Silver",
    });

    const nonSportsCard = await seedCard({
      domain: "NON_SPORTS",
      game: "ANIME_CARDS",
      category: "SEALED",
      name: "Weiss Anime Booster Pack",
      series: "Anime Collection",
      language: "Japanese",
      finish: "Sealed",
    });

    // Seed offers for Charizard:
    // 1. Alpha: English Holo NM, USD, $180.00, shipping KNOWN $5.00 -> delivered $185.00
    const alphaCharListing = await seedListing({
      retailerId: storeAlpha,
      variantId: charizard.variantId,
      offerKey: "alpha-char-nm",
      domain: "TCG",
      game: "POKEMON",
      category: "SINGLE",
      title: "Charizard ex 199/165 NM",
      cardName: "Charizard ex",
      setCode: "sv3pt5",
      setName: "Scarlet & Violet 151",
      collectorNumber: "199/165",
      language: "English",
      finish: "Holofoil",
      rarity: "Special Illustration Rare",
      edition: "Unlimited",
      cardCondition: "NM",
      priceCents: 18000,
      shippingCents: 500,
      currency: "USD",
      inStock: true,
      lastCheckedAt: freshTime,
      lastSeenAt: freshTime,
      url: "https://alpha-cards.invalid/charizard-nm",
    });

    // 2. Beta: English Holo NM, USD, $175.00, shipping UNKNOWN (null) -> MUST NOT be treated as $175 delivered!
    await seedListing({
      retailerId: storeBeta,
      variantId: charizard.variantId,
      offerKey: "beta-char-nm-unknown-ship",
      domain: "TCG",
      game: "POKEMON",
      category: "SINGLE",
      title: "Charizard ex 199/165 NM",
      cardName: "Charizard ex",
      setCode: "sv3pt5",
      setName: "Scarlet & Violet 151",
      collectorNumber: "199/165",
      language: "English",
      finish: "Holofoil",
      rarity: "Special Illustration Rare",
      edition: "Unlimited",
      cardCondition: "NM",
      priceCents: 17500,
      shippingCents: null,
      currency: "USD",
      inStock: true,
      lastCheckedAt: freshTime,
      lastSeenAt: freshTime,
      url: "https://beta-tcg.invalid/charizard-nm",
    });

    // 3. Gamma: English Holo NM, USD, $160.00, STALE (30h old) -> MUST be excluded from recommendations!
    await seedListing({
      retailerId: storeGamma,
      variantId: charizard.variantId,
      offerKey: "gamma-char-nm-stale",
      domain: "TCG",
      game: "POKEMON",
      category: "SINGLE",
      title: "Charizard ex 199/165 NM",
      cardName: "Charizard ex",
      setCode: "sv3pt5",
      setName: "Scarlet & Violet 151",
      collectorNumber: "199/165",
      language: "English",
      finish: "Holofoil",
      rarity: "Special Illustration Rare",
      edition: "Unlimited",
      cardCondition: "NM",
      priceCents: 16000,
      shippingCents: 0,
      currency: "USD",
      inStock: true,
      lastCheckedAt: staleTime,
      lastSeenAt: staleTime,
      url: "https://gamma-games.invalid/charizard-stale",
    });

    // 4. Alpha: English Holo NM, USD, $0 (missing price) -> MUST be excluded with MISSING_PRICE!
    await seedListing({
      retailerId: storeAlpha,
      variantId: charizard.variantId,
      offerKey: "alpha-char-nm-zero",
      domain: "TCG",
      game: "POKEMON",
      category: "SINGLE",
      title: "Charizard ex 199/165 NM Zero",
      cardName: "Charizard ex",
      setCode: "sv3pt5",
      setName: "Scarlet & Violet 151",
      collectorNumber: "199/165",
      language: "English",
      finish: "Holofoil",
      rarity: "Special Illustration Rare",
      edition: "Unlimited",
      cardCondition: "NM",
      priceCents: 0,
      shippingCents: 400,
      currency: "USD",
      inStock: true,
      lastCheckedAt: freshTime,
      lastSeenAt: freshTime,
      url: "https://alpha-cards.invalid/charizard-zero",
    });

    // 5. Beta: English Holo LP, USD, $140.00 -> separate compatible group (LP != NM)
    await seedListing({
      retailerId: storeBeta,
      variantId: charizard.variantId,
      offerKey: "beta-char-lp",
      domain: "TCG",
      game: "POKEMON",
      category: "SINGLE",
      title: "Charizard ex 199/165 LP",
      cardName: "Charizard ex",
      setCode: "sv3pt5",
      setName: "Scarlet & Violet 151",
      collectorNumber: "199/165",
      language: "English",
      finish: "Holofoil",
      rarity: "Special Illustration Rare",
      edition: "Unlimited",
      cardCondition: "LP",
      priceCents: 14000,
      shippingCents: 300,
      currency: "USD",
      inStock: true,
      lastCheckedAt: freshTime,
      lastSeenAt: freshTime,
      url: "https://beta-tcg.invalid/charizard-lp",
    });

    // 6. Gamma: Graded PSA 10, USD, $550.00 -> separate compatible group (PSA 10)
    await seedListing({
      retailerId: storeGamma,
      variantId: charizard.variantId,
      offerKey: "gamma-char-psa10",
      domain: "TCG",
      game: "POKEMON",
      category: "SINGLE",
      title: "Charizard ex 199/165 PSA 10",
      cardName: "Charizard ex",
      setCode: "sv3pt5",
      setName: "Scarlet & Violet 151",
      collectorNumber: "199/165",
      language: "English",
      finish: "Holofoil",
      rarity: "Special Illustration Rare",
      edition: "Unlimited",
      isGraded: true,
      gradingCompany: "PSA",
      grade: "10",
      priceCents: 55000,
      shippingCents: 1000,
      currency: "USD",
      inStock: true,
      lastCheckedAt: freshTime,
      lastSeenAt: freshTime,
      url: "https://gamma-games.invalid/charizard-psa10",
    });

    // 7. Inactive retailer + out-of-stock offer
    await seedListing({
      retailerId: storeInactive,
      variantId: charizard.variantId,
      offerKey: "inactive-char-nm",
      domain: "TCG",
      game: "POKEMON",
      category: "SINGLE",
      title: "Charizard ex 199/165 NM Closed",
      cardName: "Charizard ex",
      setCode: "sv3pt5",
      setName: "Scarlet & Violet 151",
      collectorNumber: "199/165",
      language: "English",
      finish: "Holofoil",
      rarity: "Special Illustration Rare",
      edition: "Unlimited",
      cardCondition: "NM",
      priceCents: 9900,
      shippingCents: 0,
      currency: "USD",
      inStock: true,
      lastCheckedAt: freshTime,
      lastSeenAt: freshTime,
      url: "https://closed-shop.invalid/charizard",
    });
    await seedListing({
      retailerId: storeAlpha,
      variantId: charizardJpVariant,
      offerKey: "alpha-char-jp-oos",
      domain: "TCG",
      game: "POKEMON",
      category: "SINGLE",
      title: "Charizard ex JP",
      cardName: "Charizard ex",
      setCode: "sv3pt5",
      setName: "Scarlet & Violet 151",
      collectorNumber: "199/165",
      language: "Japanese",
      finish: "Holofoil",
      cardCondition: "NM",
      priceCents: 12000,
      shippingCents: 500,
      currency: "USD",
      inStock: false,
      lastCheckedAt: freshTime,
      lastSeenAt: freshTime,
      url: "https://alpha-cards.invalid/charizard-jp",
    });

    // Seed offers for sealed, sports, and non-sports cards
    await seedListing({
      retailerId: storeAlpha,
      variantId: boosterBox.variantId,
      offerKey: "alpha-151-box",
      domain: "TCG",
      game: "POKEMON",
      category: "SEALED",
      title: "151 Booster Box",
      setCode: "sv3pt5",
      setName: "Scarlet & Violet 151",
      language: "English",
      finish: "Sealed",
      cardCondition: "SEALED",
      priceCents: 12000,
      shippingCents: 800,
      currency: "USD",
      inStock: true,
      lastCheckedAt: freshTime,
      lastSeenAt: freshTime,
      url: "https://alpha-cards.invalid/151-box",
    });
    await seedListing({
      retailerId: storeBeta,
      variantId: sportsCard.variantId,
      offerKey: "beta-messi",
      domain: "SPORTS",
      game: "SOCCER",
      category: "SINGLE",
      title: "Lionel Messi Prizm 100% Real_Deal",
      cardName: "Lionel Messi Prizm 100% Real_Deal",
      setCode: "PRIZM22",
      setName: "Panini Prizm World Cup",
      collectorNumber: "45",
      language: "English",
      finish: "Silver",
      rarity: "Silver Prizm",
      cardCondition: "NM",
      priceCents: 4500,
      shippingCents: 400,
      currency: "USD",
      inStock: true,
      lastCheckedAt: freshTime,
      lastSeenAt: freshTime,
      url: "https://beta-tcg.invalid/messi",
    });
    await seedListing({
      retailerId: storeGamma,
      variantId: nonSportsCard.variantId,
      offerKey: "gamma-anime",
      domain: "NON_SPORTS",
      game: "ANIME_CARDS",
      category: "SEALED",
      title: "Weiss Anime Booster Pack",
      language: "Japanese",
      finish: "Sealed",
      cardCondition: "SEALED",
      priceCents: 700,
      shippingCents: null,
      currency: "USD",
      inStock: true,
      lastCheckedAt: freshTime,
      lastSeenAt: freshTime,
      url: "https://gamma-games.invalid/anime-pack",
    });

    await pool.query(
      `INSERT INTO retailer_shipping_policies (
         retailer_id, country_code, currency, policy_status,
         flat_rate_cents, free_shipping_threshold_cents, source_url, verified_at
       ) VALUES ($1::bigint, 'US', 'USD', 'CONDITIONAL_FREE', 500, 5000, 'https://gamma-games.invalid/policies/shipping-policy', $2)`,
      [storeGamma, freshTime],
    );

    // Seed historical observations for Charizard (Alpha listing)
    const t1 = new Date("2026-12-01T10:00:00.000Z");
    const t2 = new Date("2026-12-05T10:00:00.000Z");
    const t3 = new Date("2026-12-10T10:00:00.000Z");
    const j1 = await seedJob(storeAlpha, "https://alpha-cards.invalid/job1", t1);
    const j2 = await seedJob(storeAlpha, "https://alpha-cards.invalid/job2", t2);
    const j3 = await seedJob(storeAlpha, "https://alpha-cards.invalid/job3", t3);
    await seedHistory({
      retailerId: storeAlpha,
      listingId: alphaCharListing,
      jobId: j1,
      priceCents: 20000,
      shippingCents: 500,
      currency: "USD",
      inStock: true,
      observedAt: t1,
    });
    await seedHistory({
      retailerId: storeAlpha,
      listingId: alphaCharListing,
      jobId: j2,
      priceCents: 19000,
      shippingCents: 500,
      currency: "USD",
      inStock: true,
      observedAt: t2,
    });
    await seedHistory({
      retailerId: storeAlpha,
      listingId: alphaCharListing,
      jobId: j3,
      priceCents: 18000,
      shippingCents: 500,
      currency: "USD",
      inStock: true,
      observedAt: t3,
    });

    // 1. Test universal search across TCG, SPORTS, NON_SPORTS + filters + sorting + pagination
    const allRes = await requestJson<Array<{ id: string; collectibleDomain: string }>>(
      baseUrl,
      "/api/cards?sort=name_asc&limit=10",
    );
    assert.equal(allRes.status, 200);
    assert.equal(allRes.body.pagination?.total, 4);

    const sportsRes = await requestJson<Array<{ id: string; collectibleDomain: string }>>(
      baseUrl,
      "/api/cards?domain=SPORTS&game=SOCCER",
    );
    assert.equal(sportsRes.status, 200);
    assert.equal(sportsRes.body.data?.length, 1);
    assert.equal(sportsRes.body.data?.[0]?.id, sportsCard.productId);

    const nonSportsRes = await requestJson<Array<{ id: string; collectibleDomain: string }>>(
      baseUrl,
      "/api/cards?domain=NON_SPORTS&category=SEALED&language=japanese",
    );
    assert.equal(nonSportsRes.status, 200);
    assert.equal(nonSportsRes.body.data?.length, 1);
    assert.equal(nonSportsRes.body.data?.[0]?.id, nonSportsCard.productId);

    const gradedSearch = await requestJson<Array<{ id: string }>>(
      baseUrl,
      "/api/cards?isGraded=true&gradingCompany=psa&grade=10&retailer=gamma-games",
    );
    assert.equal(gradedSearch.status, 200);
    assert.equal(gradedSearch.body.data?.length, 1);
    assert.equal(gradedSearch.body.data?.[0]?.id, charizard.productId);

    const priceRangeSearch = await requestJson<Array<{ id: string }>>(
      baseUrl,
      "/api/cards?minPriceCents=4000&maxPriceCents=5000&currency=USD&inStockOnly=true",
    );
    assert.equal(priceRangeSearch.status, 200);
    assert.equal(priceRangeSearch.body.data?.length, 1);
    assert.equal(priceRangeSearch.body.data?.[0]?.id, sportsCard.productId);

    const priceSort = await requestJson<Array<{ id: string; lowestInStockPriceCents: number | null }>>(
      baseUrl,
      "/api/cards?inStockOnly=true&currency=USD&sort=price_asc&limit=10",
    );
    assert.equal(priceSort.status, 200);
    assert.deepEqual(
      priceSort.body.data?.map(c => c.id),
      [nonSportsCard.productId, sportsCard.productId, boosterBox.productId, charizard.productId],
    );

    // Pagination page 1, 2, past end
    const p1 = await requestJson<Array<{ id: string }>>(baseUrl, "/api/cards?sort=id_asc&page=1&limit=2");
    const p2 = await requestJson<Array<{ id: string }>>(baseUrl, "/api/cards?sort=id_asc&page=2&limit=2");
    const p3 = await requestJson<Array<{ id: string }>>(baseUrl, "/api/cards?sort=id_asc&page=3&limit=2");
    assert.equal(p1.body.data?.length, 2);
    assert.equal(p2.body.data?.length, 2);
    assert.equal(p3.body.data?.length, 0);
    assert.equal(p3.body.pagination?.total, 4);
    console.log("PASS GET /api/cards multi-domain search, filters, sorting, and pagination");

    // price_asc cheapest-first path must equal the full aggregate for every page and scan size,
    // including scans too small to prove the page (which must fall back, not truncate).
    {
      const { searchCards } = await import("../repositories/cardRepository.js");
      const { cardSearchQuerySchema } = await import("../schemas/cardQuerySchema.js");
      let compared = 0;
      for (const shape of ["inStockOnly=true&currency=USD&sort=price_asc", "sort=price_asc", "domain=TCG&sort=price_asc"]) {
        for (const [page, limit] of [[1, 1], [1, 2], [2, 2], [1, 10], [3, 1]] as const) {
          const q = cardSearchQuerySchema.parse({ ...Object.fromEntries(new URLSearchParams(shape)), page: String(page), limit: String(limit) });
          const full = await searchCards(q, pool, { cheapestFirst: false });
          for (const scan of [1, 2, 3, 1000]) {
            assert.deepEqual(await searchCards(q, pool, { cheapestFirstScanListings: scan }), full, `${shape} p${page} l${limit} k${scan}`);
            compared++;
          }
        }
      }
      console.log(`PASS price_asc cheapest-first ranking equals the full aggregate (${compared} comparisons incl. forced fallbacks)`);
    }

    // 2. Test SQL injection & literal wildcard safety
    const literalWildcard = await requestJson<Array<{ id: string }>>(
      baseUrl,
      `/api/cards?q=${encodeURIComponent("100% Real_Deal")}`,
    );
    assert.equal(literalWildcard.status, 200);
    assert.equal(literalWildcard.body.data?.length, 1);
    assert.equal(literalWildcard.body.data?.[0]?.id, sportsCard.productId);

    const sqli = await requestJson<Array<{ id: string }>>(
      baseUrl,
      `/api/cards?q=${encodeURIComponent("' OR 1=1; DROP TABLE tcg_items; --")}`,
    );
    assert.equal(sqli.status, 200);
    assert.equal(sqli.body.data?.length, 0);
    console.log("PASS SQL injection protection and literal wildcard search");

    // 3. Test BIGINT precision on detail & variants
    const detail = await requestJson<{ id: string; variants: Array<{ variantId: string }> }>(
      baseUrl,
      `/api/cards/${charizard.productId}`,
    );
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data?.id, charizard.productId);
    assert.deepEqual(
      detail.body.data?.variants.map(v => v.variantId),
      [charizardJpVariant, charizard.variantId],
    );

    const variantsRes = await requestJson<Array<{ variantId: string; language: string }>>(
      baseUrl,
      `/api/cards/${charizard.productId}/variants?sort=language_asc`,
    );
    assert.equal(variantsRes.status, 200);
    assert.equal(variantsRes.body.data?.length, 2);
    assert.equal(variantsRes.body.data?.[0]?.variantId, charizard.variantId);
    console.log("PASS GET /api/cards/:id and /variants with BIGINT precision");

    // 4. Test Price Comparison API (compatible grouping, unknown shipping, stale, zero price, inactive exclusion)
    interface OffersData {
      summary: {
        totalActiveCandidates: number;
        availableOfferCount: number;
        deliveredComparableCount: number;
        excludedOfferCount: number;
        lowestItemPriceCents: number | null;
        lowestDeliveredPriceCents: number | null;
      };
      groups: Array<{
        comparisonBasis: string;
        compatibility: {
          condition: string | null;
          isGraded: boolean;
          gradingCompany: string | null;
          grade: string | null;
          language: string | null;
        };
        summary: {
          lowestItemPriceCents: number | null;
          lowestDeliveredPriceCents: number | null;
        };
        offers: Array<{
          retailer: { slug: string };
          itemPriceCents: number | null;
          shippingCents: number | null;
          shippingStatus: string;
          deliveredPriceCents: number | null;
          eligibility: {
            eligibleForItemComparison: boolean;
            eligibleForDeliveredComparison: boolean;
            exclusionReasons: string[];
          };
        }>;
        deliveredOffers: Array<{
          retailer: { slug: string };
          deliveredPriceCents: number | null;
        }>;
        excludedOffers: Array<{
          retailer: { slug: string };
          offerKey: string;
          eligibility: { exclusionReasons: string[] };
        }>;
      }>;
    }

    const offersRes = await requestJson<OffersData>(baseUrl, `/api/cards/${charizard.productId}/offers`);
    assert.equal(offersRes.status, 200);
    const offersData = offersRes.body.data!;
    // Closed shop (inactive) must NOT be in totalActiveCandidates!
    const allRetailerSlugs = offersData.groups.flatMap(g => [
      ...g.offers.map(o => o.retailer.slug),
      ...g.excludedOffers.map(o => o.retailer.slug),
    ]);
    assert.equal(allRetailerSlugs.includes("closed-shop"), false);

    // Find English Holo NM group
    const nmGroup = offersData.groups.find(
      g => !g.compatibility.isGraded && g.compatibility.condition === "NM" && g.compatibility.language === "English",
    );
    assert.ok(nmGroup);
    assert.equal(nmGroup.comparisonBasis, "ITEM"); // Because Beta has unknown shipping!
    assert.equal(nmGroup.summary.lowestItemPriceCents, 17500);
    assert.equal(nmGroup.summary.lowestDeliveredPriceCents, 18500); // Only Alpha has known shipping ($180+$5)!
    assert.equal(nmGroup.deliveredOffers.length, 1);
    assert.equal(nmGroup.deliveredOffers[0]?.retailer.slug, "alpha-cards");
    assert.equal(nmGroup.deliveredOffers[0]?.deliveredPriceCents, 18500);

    const betaOffer = nmGroup.offers.find(o => o.retailer.slug === "beta-tcg");
    assert.ok(betaOffer);
    assert.equal(betaOffer.shippingCents, null);
    assert.equal(betaOffer.shippingStatus, "UNKNOWN");
    assert.equal(betaOffer.deliveredPriceCents, null); // NEVER treated as free shipping!
    assert.equal(betaOffer.eligibility.eligibleForDeliveredComparison, false);
    assert.ok(betaOffer.eligibility.exclusionReasons.includes("UNKNOWN_SHIPPING"));

    // Stale + zero-price excluded
    const staleExcl = nmGroup.excludedOffers.find(o => o.offerKey === "gamma-char-nm-stale");
    assert.ok(staleExcl?.eligibility.exclusionReasons.includes("STALE_OBSERVATION"));
    const zeroExcl = nmGroup.excludedOffers.find(o => o.offerKey === "alpha-char-nm-zero");
    assert.ok(zeroExcl?.eligibility.exclusionReasons.includes("MISSING_PRICE"));

    // LP and PSA 10 must be in separate groups, never mixed with NM
    const lpGroup = offersData.groups.find(g => g.compatibility.condition === "LP");
    assert.ok(lpGroup);
    assert.equal(lpGroup.comparisonBasis, "DELIVERED");
    assert.equal(lpGroup.summary.lowestDeliveredPriceCents, 14300);

    const psa10Group = offersData.groups.find(g => g.compatibility.isGraded && g.compatibility.grade === "10");
    assert.ok(psa10Group);
    assert.equal(psa10Group.summary.lowestDeliveredPriceCents, 56000);

    // Verify policy-estimated shipping remains cleanly separated from exact delivered shipping.
    const policyOffersRes = await requestJson<{
      groups: Array<{
        offers: Array<{
          shippingStatus: string;
          shippingBasis: string;
          deliveredPriceCents: number | null;
          estimatedShippingCents: number | null;
          estimatedDeliveredPriceCents: number | null;
        }>;
      }>;
    }>(baseUrl, `/api/cards/${nonSportsCard.productId}/offers?market=ALL`);
    assert.equal(policyOffersRes.status, 200);
    const gammaPolicyOffer = policyOffersRes.body.data?.groups[0]?.offers[0];
    assert.ok(gammaPolicyOffer);
    assert.equal(gammaPolicyOffer.shippingStatus, "UNKNOWN");
    assert.equal(gammaPolicyOffer.shippingBasis, "ESTIMATED");
    assert.equal(gammaPolicyOffer.deliveredPriceCents, null);
    assert.equal(gammaPolicyOffer.estimatedShippingCents, 500);
    assert.equal(gammaPolicyOffer.estimatedDeliveredPriceCents, 1200);
    console.log("PASS GET /api/cards/:id/offers compatible grouping, shipping, stale, zero-price, and inactive exclusion");

    // 5. Test Historical Price API
    interface HistoryData {
      summary: {
        totalObservations: number;
        historicalMinPriceCents: number | null;
        historicalMaxPriceCents: number | null;
        historicalMinDeliveredPriceCents: number | null;
        latestObservedPriceCents: number | null;
        observedPriceChanges: number;
      };
      observations: Array<{
        priceCents: number;
        previousPriceCents: number | null;
        priceDeltaCents: number | null;
        isPriceChange: boolean;
      }>;
    }

    const histRes = await requestJson<HistoryData>(
      baseUrl,
      `/api/cards/${charizard.productId}/price-history?retailer=alpha-cards&currency=USD`,
    );
    assert.equal(histRes.status, 200);
    const histData = histRes.body.data!;
    assert.equal(histData.summary.totalObservations, 3);
    assert.equal(histData.summary.historicalMinPriceCents, 18000);
    assert.equal(histData.summary.historicalMaxPriceCents, 20000);
    assert.equal(histData.summary.historicalMinDeliveredPriceCents, 18500);
    assert.equal(histData.summary.latestObservedPriceCents, 18000);
    assert.equal(histData.summary.observedPriceChanges, 2);
    assert.equal(histData.observations[0]?.priceCents, 18000);
    assert.equal(histData.observations[0]?.previousPriceCents, 19000);
    assert.equal(histData.observations[0]?.priceDeltaCents, -1000);
    assert.equal(histData.observations[0]?.isPriceChange, true);

    const histWindow = await requestJson<HistoryData>(
      baseUrl,
      `/api/cards/${charizard.productId}/price-history?from=${encodeURIComponent("2026-12-04T00:00:00.000Z")}&to=${encodeURIComponent("2026-12-06T00:00:00.000Z")}`,
    );
    assert.equal(histWindow.status, 200);
    assert.equal(histWindow.body.data?.observations.length, 1);
    assert.equal(histWindow.body.data?.observations[0]?.priceCents, 19000);
    console.log("PASS GET /api/cards/:id/price-history aggregation, deltas, and date filtering");

    // Confirmed retailer placeholders and zero prices stay in price_history as raw evidence but are
    // never public: not in history, deltas, min/max, latest price or offers.
    await pool.query(
      `INSERT INTO retailer_price_placeholders (retailer_id, currency, price_cents, reason, evidence)
       VALUES ($1::bigint, 'USD', 999999900, 'test placeholder', 'test')`, [storeAlpha],
    );
    const tPlaceholder = new Date(t3.getTime() + 3_600_000);
    const tZero = new Date(t3.getTime() + 7_200_000);
    const jPlaceholder = await seedJob(storeAlpha, "https://alpha-cards.invalid/job-placeholder", tPlaceholder);
    const jZero = await seedJob(storeAlpha, "https://alpha-cards.invalid/job-zero", tZero);
    const placeholderRow = await seedHistory({
      retailerId: storeAlpha, listingId: alphaCharListing, jobId: jPlaceholder, priceCents: 999_999_900,
      shippingCents: 500, currency: "USD", inStock: true, observedAt: tPlaceholder,
    });
    const zeroRow = await seedHistory({
      retailerId: storeAlpha, listingId: alphaCharListing, jobId: jZero, priceCents: 0,
      shippingCents: 500, currency: "USD", inStock: true, observedAt: tZero,
    });
    const cleanHist = await requestJson<HistoryData>(
      baseUrl, `/api/cards/${charizard.productId}/price-history?retailer=alpha-cards&currency=USD`,
    );
    assert.equal(cleanHist.status, 200);
    assert.equal(cleanHist.body.data!.summary.totalObservations, 3);
    assert.equal(cleanHist.body.data!.summary.historicalMaxPriceCents, 20000);
    assert.equal(cleanHist.body.data!.summary.latestObservedPriceCents, 18000);
    assert.equal(cleanHist.body.data!.summary.observedPriceChanges, 2);
    assert.ok(cleanHist.body.data!.observations.every(o => o.priceCents > 0 && o.priceCents !== 999_999_900));
    const listingBefore = (await pool.query(
      `SELECT latest_price_cents FROM listings WHERE id=$1::bigint`, [alphaCharListing],
    )).rows[0].latest_price_cents;
    await pool.query(`UPDATE listings SET latest_price_cents=999999900 WHERE id=$1::bigint`, [alphaCharListing]);
    const placeholderOffers = await requestJson<OffersData>(baseUrl, `/api/cards/${charizard.productId}/offers`);
    assert.equal(placeholderOffers.status, 200);
    const shownPrices = placeholderOffers.body.data!.groups.flatMap(g => g.offers.map(o => o.itemPriceCents));
    assert.ok(!shownPrices.includes(999_999_900), "a placeholder-priced listing stored before 016 is never offered");
    await pool.query(`UPDATE listings SET latest_price_cents=$2 WHERE id=$1::bigint`, [alphaCharListing, listingBefore]);
    // Evidence is preserved in the raw table.
    const raw = await pool.query(`SELECT count(*)::int AS n FROM price_history WHERE id = ANY($1::bigint[])`, [[placeholderRow, zeroRow]]);
    assert.equal(raw.rows[0].n, 2);
    await pool.query(`DELETE FROM price_history WHERE id = ANY($1::bigint[])`, [[placeholderRow, zeroRow]]);
    console.log("PASS placeholder and zero prices are kept as raw evidence but never shown in history or offers");

    // 6. Test 400 invalid input & 404 not found
    for (const badPath of [
      "/api/cards/0",
      "/api/cards/abc",
      "/api/cards/9223372036854775808",
      "/api/cards?unknownParam=1",
      "/api/cards?minPriceCents=500&maxPriceCents=100",
      "/api/cards?isGraded=false&gradingCompany=PSA",
      "/api/cards?q=a%00b",
      "/api/cards?limit=101",
      `/api/cards/${charizard.productId}/offers?condition=INVALID`,
      `/api/cards/${charizard.productId}/price-history?from=2026-12-10T00:00:00Z&to=2026-12-01T00:00:00Z`,
    ]) {
      const bad = await requestJson(baseUrl, badPath);
      assert.equal(bad.status, 400, `Expected 400 for ${badPath}`);
      assert.equal(bad.body.success, false);
    }

    const notFound = await requestJson(baseUrl, "/api/cards/9223372036854775807");
    assert.equal(notFound.status, 404);
    console.log("PASS 400 validation and 404 handling");

    // 7. Test Catalog Stats API consistency
    interface StatsData {
      totalItems: number;
      totalVariants: number;
      registeredRetailers: number;
      stockedRetailers: number;
      activeListings: number;
      inStockListings: number;
      domains: Array<{ domain: string; itemCount: number }>;
      games: Array<{ domain: string; game: string; itemCount: number }>;
      retailers: Array<{ id: string; name: string; slug: string }>;
    }

    const statsRes = await requestJson<StatsData>(baseUrl, "/api/cards/stats");
    assert.equal(statsRes.status, 200);
    const stats = statsRes.body.data!;
    assert.ok(stats.totalItems > 0);
    assert.ok(stats.totalVariants >= stats.totalItems);
    assert.equal(stats.stockedRetailers, stats.retailers.length);
    assert.ok(stats.stockedRetailers <= stats.registeredRetailers);
    assert.ok(stats.inStockListings <= stats.activeListings);
    assert.equal(
      stats.domains.reduce((sum, d) => sum + d.itemCount, 0),
      stats.totalItems,
    );
    assert.equal(
      stats.games.reduce((sum, g) => sum + g.itemCount, 0),
      stats.totalItems,
    );
    // Inactive retailer ("inactive-shop") must not appear in stocked retailers list
    assert.equal(
      stats.retailers.some(r => r.slug === "inactive-shop"),
      false,
    );
    console.log("PASS GET /api/cards/stats consistency and inactive retailer exclusion");

    // 8. Test Case-insensitive search, whitespace normalization, and GET /api/cards/suggestions
    const [capTitle, capLower, capUpper, capSpaces] = await Promise.all([
      requestJson<unknown[]>(baseUrl, "/api/cards?q=Charizard"),
      requestJson<unknown[]>(baseUrl, "/api/cards?q=charizard"),
      requestJson<unknown[]>(baseUrl, "/api/cards?q=CHARIZARD"),
      requestJson<unknown[]>(baseUrl, "/api/cards?q=%20%20Charizard%20%20"),
    ]);
    assert.equal(capTitle.status, 200);
    assert.equal(capLower.status, 200);
    assert.equal(capUpper.status, 200);
    assert.equal(capSpaces.status, 200);
    assert.equal(capLower.body.pagination?.total, capTitle.body.pagination?.total);
    assert.equal(capUpper.body.pagination?.total, capTitle.body.pagination?.total);
    assert.equal(capSpaces.body.pagination?.total, capTitle.body.pagination?.total);

    const wsOnlyRes = await requestJson<unknown[]>(baseUrl, "/api/cards?q=%20%20%20");
    assert.equal(wsOnlyRes.status, 200);

    const shortSug = await requestJson(baseUrl, "/api/cards/suggestions?q=c");
    assert.equal(shortSug.status, 400);

    interface SuggestionsPayload {
      query: string;
      normalizedQuery: string;
      didYouMean: string | null;
      suggestions: Array<{
        text: string;
        normalizedText: string;
        matchType: "EXACT" | "PREFIX" | "CONTAINS" | "FUZZY";
        similarity: number;
      }>;
    }

    const exactSug = await requestJson<SuggestionsPayload>(
      baseUrl,
      "/api/cards/suggestions?q=%20%20CHARIZARD%20EX%20%20",
    );
    assert.equal(exactSug.status, 200);
    assert.equal(exactSug.body.data?.normalizedQuery, "charizard ex");
    assert.equal(exactSug.body.data?.didYouMean, null);
    assert.equal(exactSug.body.data?.suggestions[0]?.text, "Charizard ex");
    assert.equal(exactSug.body.data?.suggestions[0]?.matchType, "EXACT");
    assert.ok((exactSug.body.data?.suggestions.length ?? 0) <= 8);

    const typoSug = await requestJson<SuggestionsPayload>(
      baseUrl,
      "/api/cards/suggestions?q=charizad",
    );
    assert.equal(typoSug.status, 200);
    assert.equal(typoSug.body.data?.didYouMean, "Charizard ex");
    assert.equal(typoSug.body.data?.suggestions[0]?.text, "Charizard ex");
    assert.equal(typoSug.body.data?.suggestions[0]?.matchType, "FUZZY");

    const unknownSug = await requestJson<SuggestionsPayload>(
      baseUrl,
      "/api/cards/suggestions?q=zzznonexistent999",
    );
    assert.equal(unknownSug.status, 200);
    assert.equal(unknownSug.body.data?.didYouMean, null);
    assert.equal(unknownSug.body.data?.suggestions.length, 0);
    console.log("PASS case-insensitive search, whitespace normalization, and GET /api/cards/suggestions");

    // 9. Test Availability-First default browsing, secondary availability in relevance, explicit sort override, and stale exclusion
    const availBrowseRes = await requestJson<Array<{ id: string; name: string; inStockOfferCount: number }>>(
      baseUrl,
      "/api/cards?limit=10",
    );
    assert.equal(availBrowseRes.status, 200);
    const browseItems = availBrowseRes.body.data ?? [];
    assert.ok(browseItems.length >= 2);
    // All fresh in-stock items must appear before any out-of-stock / stale items
    const firstUnavailableIdx = browseItems.findIndex(item => item.inStockOfferCount === 0);
    if (firstUnavailableIdx !== -1) {
      for (let i = firstUnavailableIdx; i < browseItems.length; i++) {
        assert.equal(
          browseItems[i]?.inStockOfferCount,
          0,
          `Expected unavailable items after index ${firstUnavailableIdx}`,
        );
      }
    }
    assert.ok(
      browseItems[0]!.inStockOfferCount > 0,
      "Expected first item in default browse to be in stock",
    );

    // Explicit name_asc sort must override availability-first
    const explicitNameAsc = await requestJson<Array<{ id: string; name: string; inStockOfferCount: number }>>(
      baseUrl,
      "/api/cards?sort=name_asc&limit=10",
    );
    assert.equal(explicitNameAsc.status, 200);
    const explicitNames = (explicitNameAsc.body.data ?? []).map(c => c.name.toLowerCase());
    const sortedNames = [...explicitNames].sort();
    assert.deepEqual(explicitNames, sortedNames);

    // Specific query preserves unavailable matching products while keeping relevance primary
    const charizardSearchRes = await requestJson<Array<{ id: string; name: string; inStockOfferCount: number }>>(
      baseUrl,
      "/api/cards?q=Charizard",
    );
    assert.equal(charizardSearchRes.status, 200);
    assert.ok((charizardSearchRes.body.data?.length ?? 0) >= 1);
    console.log("PASS availability-first default browsing, explicit sort override, and relevance preservation");

    // 10. Test US-Market Eligibility & Cross-Market Isolation
    const caRetailerId = await seedRetailer("Maple Cards CA", "maple-cards-ca", true, "CA");
    const auRetailerId = await seedRetailer("Sydney Cards AU", "sydney-cards-au", true, "AU");
    const unkRetailerId = await seedRetailer("Mystery Shop", "mystery-shop", true, "UNKNOWN");

    // International-only product (only CA + AU + UNKNOWN-country offers, including a CA retailer with USD!)
    const intlOnly = await seedCard({
      domain: "TCG",
      game: "POKEMON",
      category: "SINGLE",
      name: "IntlOnly Dragon",
      setCode: "INTL",
      collectorNumber: "001",
    });
    await seedListing({
      retailerId: caRetailerId,
      variantId: intlOnly.variantId,
      offerKey: "ca-usd-intl-only",
      domain: "TCG",
      game: "POKEMON",
      category: "SINGLE",
      title: "IntlOnly Dragon CA USD",
      cardName: "IntlOnly Dragon",
      setCode: "INTL",
      collectorNumber: "001",
      url: "https://maple-cards-ca.invalid/intl-only",
      priceCents: 500,
      shippingCents: 0,
      currency: "USD",
      inStock: true,
      lastSeenAt: now,
      lastCheckedAt: now,
    });
    await seedListing({
      retailerId: auRetailerId,
      variantId: intlOnly.variantId,
      offerKey: "au-aud-intl-only",
      domain: "TCG",
      game: "POKEMON",
      category: "SINGLE",
      title: "IntlOnly Dragon AU AUD",
      cardName: "IntlOnly Dragon",
      setCode: "INTL",
      collectorNumber: "001",
      url: "https://sydney-cards-au.invalid/intl-only",
      priceCents: 400,
      shippingCents: 0,
      currency: "AUD",
      inStock: true,
      lastSeenAt: now,
      lastCheckedAt: now,
    });
    await seedListing({
      retailerId: unkRetailerId,
      variantId: intlOnly.variantId,
      offerKey: "unk-usd-intl-only",
      domain: "TCG",
      game: "POKEMON",
      category: "SINGLE",
      title: "IntlOnly Dragon Unknown USD",
      cardName: "IntlOnly Dragon",
      setCode: "INTL",
      collectorNumber: "001",
      url: "https://mystery-shop.invalid/intl-only",
      priceCents: 300,
      shippingCents: 0,
      currency: "USD",
      inStock: true,
      lastSeenAt: now,
      lastCheckedAt: now,
    });

    // Excluded from default US search, suggestions, stats, and direct detail/offers/history endpoints
    const intlSearch = await requestJson<Array<{ id: string }>>(baseUrl, "/api/cards?q=IntlOnly");
    assert.equal(intlSearch.status, 200);
    assert.equal(intlSearch.body.data?.length, 0);

    const intlSug = await requestJson<{ suggestions: Array<{ text: string }> }>(
      baseUrl,
      "/api/cards/suggestions?q=IntlOnly",
    );
    assert.equal(intlSug.status, 200);
    assert.equal(intlSug.body.data?.suggestions.length, 0);

    for (const p of [
      `/api/cards/${intlOnly.productId}`,
      `/api/cards/${intlOnly.productId}/variants`,
      `/api/cards/${intlOnly.productId}/offers`,
      `/api/cards/${intlOnly.productId}/price-history`,
    ]) {
      const r = await requestJson(baseUrl, p);
      assert.equal(r.status, 404, `Expected 404 for international-only card at ${p}`);
    }

    // Cross-market isolation on a US-eligible card:
    // US retailer with USD = 1500c; CA retailer with USD = 200c; US retailer with CAD = 100c; UNKNOWN retailer with USD = 50c.
    // Default US market must ONLY surface the 1500c US USD offer and exclude CA/non-USD/UNKNOWN!
    const usCard = await seedCard({
      domain: "TCG",
      game: "MTG",
      category: "SINGLE",
      name: "US Market Lotus",
      setCode: "USM",
      collectorNumber: "001",
    });
    const overseasVariantId = await addVariant(usCard.productId, "French", "Normal");
    const usUsdJob = await seedJob(storeAlpha, "https://alpha-cards.invalid/lotus", now);
    const caUsdJob = await seedJob(caRetailerId, "https://maple-cards-ca.invalid/lotus", now);
    const usUsdListing = await seedListing({
      retailerId: storeAlpha,
      variantId: usCard.variantId,
      offerKey: "us-usd-lotus",
      domain: "TCG",
      game: "MTG",
      category: "SINGLE",
      title: "US Market Lotus (US USD)",
      cardName: "US Market Lotus",
      setCode: "USM",
      collectorNumber: "001",
      url: "https://alpha-cards.invalid/lotus",
      priceCents: 1500,
      shippingCents: 0,
      currency: "USD",
      inStock: true,
      lastSeenAt: now,
      lastCheckedAt: now,
    });
    const caUsdListing = await seedListing({
      retailerId: caRetailerId,
      variantId: usCard.variantId,
      offerKey: "ca-usd-lotus",
      domain: "TCG",
      game: "MTG",
      category: "SINGLE",
      title: "US Market Lotus (CA USD)",
      cardName: "US Market Lotus",
      setCode: "USM",
      collectorNumber: "001",
      url: "https://maple-cards-ca.invalid/lotus",
      priceCents: 200,
      shippingCents: 0,
      currency: "USD",
      inStock: true,
      lastSeenAt: now,
      lastCheckedAt: now,
    });
    await seedListing({
      retailerId: storeBeta,
      variantId: usCard.variantId,
      offerKey: "us-cad-lotus",
      domain: "TCG",
      game: "MTG",
      category: "SINGLE",
      title: "US Market Lotus (US CAD)",
      cardName: "US Market Lotus",
      setCode: "USM",
      collectorNumber: "001",
      url: "https://beta-tcg.invalid/lotus-cad",
      priceCents: 100,
      shippingCents: 0,
      currency: "CAD",
      inStock: true,
      lastSeenAt: now,
      lastCheckedAt: now,
    });
    await seedListing({
      retailerId: unkRetailerId,
      variantId: usCard.variantId,
      offerKey: "unk-usd-lotus",
      domain: "TCG",
      game: "MTG",
      category: "SINGLE",
      title: "US Market Lotus (Unknown USD)",
      cardName: "US Market Lotus",
      setCode: "USM",
      collectorNumber: "001",
      url: "https://mystery-shop.invalid/lotus",
      priceCents: 50,
      shippingCents: 0,
      currency: "USD",
      inStock: true,
      lastSeenAt: now,
      lastCheckedAt: now,
    });
    await seedListing({
      retailerId: caRetailerId,
      variantId: overseasVariantId,
      offerKey: "ca-usd-lotus-french",
      domain: "TCG",
      game: "MTG",
      category: "SINGLE",
      title: "US Market Lotus (French)",
      cardName: "US Market Lotus",
      setCode: "USM",
      collectorNumber: "001",
      url: "https://maple-cards-ca.invalid/lotus-french",
      priceCents: 250,
      shippingCents: 0,
      currency: "USD",
      inStock: true,
      lastSeenAt: now,
      lastCheckedAt: now,
    });
    await seedHistory({
      listingId: usUsdListing,
      jobId: usUsdJob,
      retailerId: storeAlpha,
      priceCents: 1500,
      shippingCents: 0,
      currency: "USD",
      inStock: true,
      observedAt: now,
    });
    await seedHistory({
      listingId: caUsdListing,
      jobId: caUsdJob,
      retailerId: caRetailerId,
      priceCents: 200,
      shippingCents: 0,
      currency: "USD",
      inStock: true,
      observedAt: now,
    });

    const usSearch = await requestJson<Array<{ id: string; lowestInStockPriceCents: number; inStockOfferCount: number; variantCount: number }>>(
      baseUrl,
      "/api/cards?q=US%20Market%20Lotus",
    );
    assert.equal(usSearch.status, 200);
    assert.equal(usSearch.body.data?.[0]?.lowestInStockPriceCents, 1500);
    assert.equal(usSearch.body.data?.[0]?.inStockOfferCount, 1);
    assert.equal(usSearch.body.data?.[0]?.variantCount, 1);

    const usCardPath = `/api/cards/${usCard.productId}`;
    type VariantDetail = { variantCount: number; variants: Array<{ variantId: string }> };
    const usDetail = await requestJson<VariantDetail>(baseUrl, usCardPath);
    assert.equal(usDetail.status, 200);
    assert.equal(usDetail.body.data?.variantCount, 1);
    assert.deepEqual(usDetail.body.data?.variants.map(variant => variant.variantId), [usCard.variantId]);

    const allDetail = await requestJson<VariantDetail>(baseUrl, `${usCardPath}?market=ALL`);
    assert.equal(allDetail.status, 200);
    assert.equal(allDetail.body.data?.variantCount, 2);
    assert.deepEqual(allDetail.body.data?.variants.map(variant => variant.variantId), [usCard.variantId, overseasVariantId]);

    const frenchSearch = await requestJson<unknown[]>(baseUrl, "/api/cards?q=US%20Market%20Lotus&language=French");
    assert.equal(frenchSearch.status, 200);
    assert.deepEqual(frenchSearch.body.data, []);

    const usOffers = await requestJson<{ summary: { lowestItemPriceCents: number; totalActiveCandidates: number } }>(
      baseUrl,
      `/api/cards/${usCard.productId}/offers`,
    );
    assert.equal(usOffers.status, 200);
    assert.equal(usOffers.body.data?.summary.lowestItemPriceCents, 1500);
    assert.equal(usOffers.body.data?.summary.totalActiveCandidates, 1);

    const usHist = await requestJson<{ summary: { totalObservations: number; historicalMinPriceCents: number } }>(
      baseUrl,
      `/api/cards/${usCard.productId}/price-history`,
    );
    assert.equal(usHist.status, 200);
    assert.equal(usHist.body.data?.summary.totalObservations, 1);
    assert.equal(usHist.body.data?.summary.historicalMinPriceCents, 1500);

    // Market-scoped stats must exclude CA/AU/UNKNOWN retailers
    const usStats = await requestJson<StatsData>(baseUrl, "/api/cards/stats");
    assert.equal(usStats.status, 200);
    assert.equal(usStats.body.data?.retailers.some(r => r.slug === "maple-cards-ca"), false);
    assert.equal(usStats.body.data?.retailers.some(r => r.slug === "sydney-cards-au"), false);
    assert.equal(usStats.body.data?.retailers.some(r => r.slug === "mystery-shop"), false);
    console.log("PASS US-market eligibility, cross-market isolation, and market-scoped stats/suggestions/history");

    // ---- Registered placeholder prices never reach any public card endpoint ----
    const PLACEHOLDER = 999_999_900;
    const phShop = await seedRetailer("Placeholder Probe Shop", "placeholder-probe-shop");
    const realShop = await seedRetailer("Real Probe Shop", "real-probe-shop");
    await pool.query(
      `INSERT INTO retailer_price_placeholders (retailer_id, currency, price_cents, reason, evidence)
       VALUES ($1::bigint, 'USD', $2, 'probe placeholder', 'test')`, [phShop, PLACEHOLDER],
    );
    const probe = await seedCard({
      domain: "TCG", game: "POKEMON", category: "SINGLE", name: "Zzprobe Placeholder Dragon",
      setCode: "zzp", setName: "Probe Set", collectorNumber: "001/001", language: "English", finish: "Normal",
    });
    const probeListing = (shopId: string, key: string, priceCents: number) => seedListing({
      retailerId: shopId, variantId: probe.variantId, offerKey: key, domain: "TCG", game: "POKEMON", category: "SINGLE",
      title: "Zzprobe Placeholder Dragon 001/001", cardName: "Zzprobe Placeholder Dragon", setCode: "zzp", setName: "Probe Set",
      collectorNumber: "001/001", language: "English", finish: "Normal", cardCondition: "NM",
      priceCents, shippingCents: 0, currency: "USD", inStock: true, availableQuantity: 3, isActive: true,
      lastCheckedAt: new Date(), lastSeenAt: new Date(), url: `https://${key}.invalid/p`,
    });
    // Any writer: a direct INSERT and the repository setter cannot activate a placeholder price.
    const phListing = await probeListing(phShop, "probe-ph", PLACEHOLDER);
    await probeListing(realShop, "probe-real", 1500);
    const isActiveOf = async (id: string) => (await pool.query(`SELECT is_active FROM listings WHERE id=$1::bigint`, [id])).rows[0].is_active;
    assert.equal(await isActiveOf(phListing), false, "INSERT at a placeholder is stored inactive");
    await setListingActiveStatus(phListing, true, pool);
    assert.equal(await isActiveOf(phListing), false, "repository activation is refused by the guard");
    const phJob = await seedJob(phShop, "https://probe-ph.invalid/job", new Date());
    await seedHistory({ retailerId: phShop, listingId: phListing, jobId: phJob, priceCents: PLACEHOLDER, shippingCents: 0,
      currency: "USD", inStock: true, observedAt: new Date() });

    const publicEndpoints = [
      `/api/cards?q=${encodeURIComponent("Zzprobe")}`,
      `/api/cards?q=${encodeURIComponent("Zzprobe")}&sort=price_desc`,
      `/api/cards?q=${encodeURIComponent("Zzprobe")}&market=ALL`,
      `/api/cards?q=${encodeURIComponent("Zzprobe")}&minPriceCents=${PLACEHOLDER}`,
      `/api/cards?sort=price_desc&limit=100`,
      `/api/cards/stats`,
      `/api/cards/stats?market=ALL`,
      `/api/cards/suggestions?q=${encodeURIComponent("Zzprobe")}`,
      `/api/cards/${probe.productId}`,
      `/api/cards/${probe.productId}/variants`,
      `/api/cards/${probe.productId}/variants?sort=price_asc`,
      `/api/cards?q=${encodeURIComponent("Zzprobe")}&sort=price_asc`,
      `/api/cards?q=${encodeURIComponent("Zzprobe")}&inStockOnly=true`,
      `/api/cards/${probe.productId}/offers`,
      `/api/cards/${probe.productId}/offers?market=ALL`,
      `/api/cards/${probe.productId}/price-history`,
      `/api/cards/${probe.productId}/price-history?market=ALL`,
    ];
    const leaks = async () => {
      const found: string[] = [];
      for (const endpoint of publicEndpoints) {
        const res = await fetch(baseUrl + endpoint);
        const text = await res.text();
        if (endpoint === "/api/cards/stats?market=ALL") {
          assert.equal(res.status, 503);
          assert.equal(res.headers.get("cache-control"), "no-store");
        } else {
          assert.ok(res.status === 200 || res.status === 400, `${endpoint} -> ${res.status}`);
        }
        if (text.includes(String(PLACEHOLDER)) || text.includes("9999999")) found.push(endpoint);
      }
      return found;
    };
    assert.deepEqual(await leaks(), [], "no public endpoint exposes a registered placeholder");
    const realOffers = await requestJson<OffersData>(baseUrl, `/api/cards/${probe.productId}/offers`);
    assert.ok(realOffers.body.data!.groups.flatMap(g => g.offers).some(o => o.itemPriceCents === 1500), "the real offer is still shown");

    // A legacy row that was already active before 016 (simulated with the explicit bypass).
    const legacyTx = await pool.connect();
    try {
      await legacyTx.query("BEGIN");
      await legacyTx.query("SET LOCAL pricelens.allow_placeholder_activation = 'on'");
      await legacyTx.query(`UPDATE listings SET is_active = TRUE WHERE id = $1::bigint`, [phListing]);
      await legacyTx.query("COMMIT");
    } finally {
      legacyTx.release();
    }
    const beforeRemediation = await leaks();
    // Card summaries embedded in every response aggregate active listings, so a legacy active row is
    // visible until remediation: the rollout must remediate before the new API serves traffic.
    assert.ok(beforeRemediation.length > 0, "the legacy-state probe is effective");
    const run = await applyPlaceholderRemediation(pool, 1);
    assert.deepEqual(await leaks(), [], "after remediation no public endpoint exposes the placeholder");
    assert.equal(await isActiveOf(phListing), false);
    // Rollback restores the exact prior state through the transaction-local bypass.
    assert.deepEqual(await rollbackPlaceholderRemediation(pool, run.runId), { restored: 1, leftUnchanged: 0 });
    assert.equal(await isActiveOf(phListing), true);
    await applyPlaceholderRemediation(pool, 1);
    console.log(`PASS registered placeholders reach none of ${publicEndpoints.length} public card endpoints `
      + `after remediation (a legacy active row was visible on ${beforeRemediation.length} before it)`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(err => (err ? reject(err) : resolve()));
    });
  }
}

try {
  await runTests();
} finally {
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  const check = await pool.query<{ leftover: string | null }>(
    "SELECT to_regnamespace($1) AS leftover",
    [schema],
  );
  assert.equal(check.rows[0]?.leftover, null);
  assert.equal(pool.waitingCount, 0);
  assert.equal(pool.idleCount, pool.totalCount);
  await shutdownPool();
  assert.equal(pool.totalCount, 0);
  console.log("PASS disposable schema cleanup and pool shutdown");
}
console.log("Universal card API integration tests passed.");
