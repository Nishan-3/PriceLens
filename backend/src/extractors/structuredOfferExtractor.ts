import { parse, type DefaultTreeAdapterTypes } from "parse5";

export interface StructuredOfferCandidate {
  title: string;
  priceRaw: string;
  currency: string | null;
  availabilityRaw: string | null;
  sku: string | null;
  gtin: string | null;
  url: string | null;
  imageUrl: string | null;
  source: "microdata" | "opengraph";
}

function getAttr(el: DefaultTreeAdapterTypes.Element, name: string): string | undefined {
  const lower = name.toLowerCase();
  const attr = el.attrs.find(a => a.name.toLowerCase() === lower);
  return attr?.value?.trim() || undefined;
}

function textContent(node: DefaultTreeAdapterTypes.Node): string {
  if ("value" in node) return node.value;
  if (!("childNodes" in node)) return "";
  return node.childNodes.map(textContent).join(" ").replace(/\s+/g, " ").trim();
}

function readItemPropValue(el: DefaultTreeAdapterTypes.Element): string | null {
  const tag = el.tagName.toLowerCase();
  if (tag === "meta") return getAttr(el, "content") ?? null;
  if (tag === "link" || tag === "a") return getAttr(el, "href") ?? (textContent(el) || null);
  if (tag === "img") return getAttr(el, "src") ?? null;
  if (tag === "data") return getAttr(el, "value") ?? (textContent(el) || null);
  return getAttr(el, "content") ?? (textContent(el) || null);
}

function isItemType(el: DefaultTreeAdapterTypes.Element, schemaType: string): boolean {
  const itemtype = getAttr(el, "itemtype");
  if (!itemtype) return false;
  return new RegExp(`https?://schema\\.org/${schemaType}\\b`, "i").test(itemtype);
}

function walkElements(
  root: DefaultTreeAdapterTypes.Node,
  visit: (el: DefaultTreeAdapterTypes.Element) => boolean | void,
): void {
  const stack: DefaultTreeAdapterTypes.Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if ("tagName" in node) {
      const stop = visit(node);
      if (stop === true) continue;
    }
    if (!("childNodes" in node)) continue;
    const children = "content" in node ? node.content.childNodes : node.childNodes;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child) stack.push(child);
    }
  }
}

function extractMicrodataCandidates(doc: DefaultTreeAdapterTypes.Document): StructuredOfferCandidate[] {
  const candidates: StructuredOfferCandidate[] = [];

  walkElements(doc, el => {
    if (!isItemType(el, "Product")) return;

    let title: string | null = null;
    let sku: string | null = null;
    let gtin: string | null = null;
    let url: string | null = null;
    let imageUrl: string | null = null;
    const offers: Array<{
      priceRaw: string | null;
      currency: string | null;
      availabilityRaw: string | null;
      sku: string | null;
      url: string | null;
    }> = [];

    // Collect top-level Product properties and any nested Offer scopes.
    const productLevelPrice: { priceRaw: string | null; currency: string | null; availabilityRaw: string | null } = {
      priceRaw: null,
      currency: null,
      availabilityRaw: null,
    };

    const collectOffer = (offerEl: DefaultTreeAdapterTypes.Element) => {
      let priceRaw: string | null = null;
      let currency: string | null = null;
      let availabilityRaw: string | null = null;
      let offerSku: string | null = null;
      let offerUrl: string | null = null;

      walkElements(offerEl, inner => {
        if (inner !== offerEl && isItemType(inner, "Product")) return true;
        const prop = getAttr(inner, "itemprop")?.toLowerCase();
        if (!prop) return false;
        const val = readItemPropValue(inner);
        if (!val) return false;
        if (prop === "price" && !priceRaw) priceRaw = val;
        else if (prop === "pricecurrency" && !currency && /^[A-Za-z]{3}$/.test(val.trim())) currency = val.trim().toUpperCase();
        else if (prop === "availability" && !availabilityRaw) availabilityRaw = val;
        else if (prop === "sku" && !offerSku) offerSku = val;
        else if (prop === "url" && !offerUrl) offerUrl = val;
        return false;
      });

      if (priceRaw) {
        offers.push({ priceRaw, currency, availabilityRaw, sku: offerSku, url: offerUrl });
      }
    };

    walkElements(el, inner => {
      if (inner !== el && isItemType(inner, "Offer")) {
        collectOffer(inner);
        return true;
      }
      if (inner !== el && isItemType(inner, "Product")) {
        return true;
      }
      const prop = getAttr(inner, "itemprop")?.toLowerCase();
      if (!prop) return false;
      const val = readItemPropValue(inner);
      if (!val) return false;
      if (prop === "name" && !title) title = val;
      else if (prop === "sku" && !sku) sku = val;
      else if ((prop === "gtin13" || prop === "gtin" || prop === "gtin12") && !gtin) gtin = val;
      else if (prop === "url" && !url) url = val;
      else if (prop === "image" && !imageUrl) imageUrl = val;
      else if (prop === "price" && !productLevelPrice.priceRaw) productLevelPrice.priceRaw = val;
      else if (prop === "pricecurrency" && !productLevelPrice.currency && /^[A-Za-z]{3}$/.test(val.trim())) productLevelPrice.currency = val.trim().toUpperCase();
      else if (prop === "availability" && !productLevelPrice.availabilityRaw) productLevelPrice.availabilityRaw = val;
      return false;
    });

    if (!title) return true;

    if (offers.length > 0) {
      for (const o of offers) {
        if (!o.priceRaw) continue;
        candidates.push({
          title,
          priceRaw: o.priceRaw,
          currency: o.currency ?? productLevelPrice.currency,
          availabilityRaw: o.availabilityRaw ?? productLevelPrice.availabilityRaw,
          sku: o.sku ?? sku,
          gtin,
          url: o.url ?? url,
          imageUrl,
          source: "microdata",
        });
      }
    } else if (productLevelPrice.priceRaw) {
      candidates.push({
        title,
        priceRaw: productLevelPrice.priceRaw,
        currency: productLevelPrice.currency,
        availabilityRaw: productLevelPrice.availabilityRaw,
        sku,
        gtin,
        url,
        imageUrl,
        source: "microdata",
      });
    }

    return true;
  });

  return candidates;
}

function extractOpenGraphCandidates(doc: DefaultTreeAdapterTypes.Document): StructuredOfferCandidate[] {
  const meta = new Map<string, string>();
  walkElements(doc, el => {
    if (el.tagName.toLowerCase() !== "meta") return;
    const key = (getAttr(el, "property") ?? getAttr(el, "name"))?.toLowerCase();
    const content = getAttr(el, "content");
    if (key && content && !meta.has(key)) {
      meta.set(key, content);
    }
  });

  const title = meta.get("og:title") ?? null;
  const priceRaw = meta.get("product:price:amount") ?? meta.get("og:price:amount") ?? null;
  if (!title || !priceRaw) return [];

  const rawCurrency = meta.get("product:price:currency") ?? meta.get("og:price:currency") ?? null;
  const currency = rawCurrency && /^[A-Za-z]{3}$/.test(rawCurrency) ? rawCurrency.toUpperCase() : null;
  const availabilityRaw =
    meta.get("product:availability") ??
    meta.get("og:availability") ??
    null;

  return [
    {
      title,
      priceRaw,
      currency,
      availabilityRaw,
      sku: meta.get("product:retailer_item_id") ?? null,
      gtin: meta.get("product:gtin") ?? null,
      url: meta.get("og:url") ?? null,
      imageUrl: meta.get("og:image") ?? null,
      source: "opengraph",
    },
  ];
}

/**
 * Extracts structured product offer candidates from HTML when JSON-LD is absent or empty.
 * Checks schema.org Microdata first (common on BigCommerce Stencil themes), then OpenGraph product meta tags.
 * Never fabricates missing titles, prices, currencies, or availability values.
 */
export function extractStructuredOfferCandidates(html: string): StructuredOfferCandidate[] {
  const doc = parse(html);
  const microdata = extractMicrodataCandidates(doc);
  if (microdata.length > 0) return microdata;
  return extractOpenGraphCandidates(doc);
}
