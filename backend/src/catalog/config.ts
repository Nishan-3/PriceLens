/** Connection settings for the catalog API. Error messages never include a URL. */
export function masterDatabaseUrl(): string {
  const value = process.env.DATABASE_URL?.trim();
  if (!value) throw new Error("DATABASE_URL is required");
  return value;
}

/** The hosted site: serves only the published compact catalog, whose address is DATABASE_URL. */
export function publicCatalog(): boolean {
  return process.env.PRICELENS_PUBLIC_CATALOG === "1";
}

/** Locally this defaults to `pricelens_catalog_index` on the same server as the master database. */
export function indexDatabaseUrl(): string {
  const master = new URL(masterDatabaseUrl());
  if (publicCatalog()) {
    // Session settings, including read-only, leak or get lost behind a transaction pooler.
    if (/^pooled\.|-pooler\./.test(master.hostname)) throw new Error("Use the direct database address, not the pooled one");
    return master.href;
  }
  const explicit = process.env.CATALOG_INDEX_DATABASE_URL?.trim();
  const url = explicit ? new URL(explicit) : new URL(master);
  if (!explicit) url.pathname = "/pricelens_catalog_index";
  if (url.pathname === master.pathname && url.host === master.host) {
    throw new Error("The catalog index must not use the master database");
  }
  return url.href;
}

/** The local catalog includes privately collected history, so it is off unless asked for. */
export function localCatalogEnabled(): boolean {
  if (process.env.PRICELENS_LOCAL_CATALOG !== "1") return false;
  if (publicCatalog()) throw new Error("PRICELENS_LOCAL_CATALOG and PRICELENS_PUBLIC_CATALOG cannot be combined");
  return true;
}

/** Serve a compact, self-contained catalog: offers come from the catalog database, never the master. */
export function snapshotMode(): boolean {
  return process.env.CATALOG_SNAPSHOT === "1" || publicCatalog();
}
