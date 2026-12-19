import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";
import { tcgOfferSchema } from "../schemas/tcgListingSchema.js";
import type {
  CollectibleDomain,
  ProductCategory,
  TcgGame,
  TcgOffer,
} from "../types/tcgListing.js";

export interface ShopifyImageInput {
  id?: number | string;
  src?: string | null;
}

export interface ShopifyOptionInput {
  name?: string | null;
  position?: number;
  values?: string[];
}

export interface ShopifyVariantInput {
  id: number | string;
  title?: string | null;
  option1?: string | null;
  option2?: string | null;
  option3?: string | null;
  price?: string | number | null;
  sku?: string | null;
  barcode?: string | null;
  available?: boolean | null;
  inventory_quantity?: number | null;
  image_id?: number | string | null;
  featured_image?: { src?: string | null } | null;
}

export interface ShopifyProductInput {
  id: number | string;
  title: string;
  handle: string;
  body_html?: string | null;
  vendor?: string | null;
  product_type?: string | null;
  tags?: string[] | string | null;
  options?: ShopifyOptionInput[];
  variants?: ShopifyVariantInput[];
  images?: ShopifyImageInput[];
  image?: ShopifyImageInput | null;
}

export interface NormalizeShopifyContext {
  retailerSlug: string;
  retailerName: string;
  baseUrl: string;
  currency: string | null;
  collectionHint?: string | null;
  offerKeyPrefix?: string;
  extractedAt: string;
}

export interface GenericCatalogVariantInput {
  externalVariantId: string;
  title?: string | null;
  optionText?: string | null;
  sku?: string | null;
  barcode?: string | null;
  priceCents: number;
  currency?: string | null;
  inStock: boolean | null;
  availableQuantity?: number | null;
  variantUrl?: string | null;
  imageUrl?: string | null;
}

export interface GenericCatalogProductInput {
  retailerSlug: string;
  retailerName: string;
  offerKeyPrefix: string;
  externalProductId: string;
  title: string;
  productUrl: string;
  bodyHtml?: string | null;
  vendor?: string | null;
  productType?: string | null;
  tags?: string[];
  collectionHint?: string | null;
  fallbackCurrency: string | null;
  extractedAt: string;
  variants: GenericCatalogVariantInput[];
}

interface ParsedBodyMetadata {
  table: Map<string, string>;
  cardTypeAttr: string | null;
  tcgIdAttr: string | null;
}

export interface FranchiseDetectionResult {
  collectibleDomain: CollectibleDomain;
  game: TcgGame;
  sport: string | null;
  league: string | null;
}

function attr(node: Tree.Element, name: string): string | null {
  return node.attrs.find(a => a.name === name)?.value.trim() || null;
}

function hasClass(node: Tree.Element, target: string): boolean {
  return attr(node, "class")?.split(/\s+/).includes(target) ?? false;
}

function textContent(node: Tree.Node): string {
  const stack: Tree.Node[] = [node];
  let out = "";
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    if ("value" in current) out += current.value;
    if ("childNodes" in current) {
      for (let i = current.childNodes.length - 1; i >= 0; i--) {
        const child = current.childNodes[i];
        if (child) stack.push(child);
      }
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

export function parseBinderPosBodyHtml(bodyHtml: string | null | undefined): ParsedBodyMetadata {
  const table = new Map<string, string>();
  let cardTypeAttr: string | null = null;
  let tcgIdAttr: string | null = null;
  if (!bodyHtml) return { table, cardTypeAttr, tcgIdAttr };

  const stack: Tree.Node[] = [parse(bodyHtml)];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;

    if ("tagName" in node) {
      if (node.tagName === "div" && hasClass(node, "catalogMetaData")) {
        cardTypeAttr ??= attr(node, "data-cardtype");
        tcgIdAttr ??= attr(node, "data-tcgid");
      }
      if (node.tagName === "tr") {
        const cells = node.childNodes.filter(
          (c): c is Tree.Element => "tagName" in c && (c.tagName === "td" || c.tagName === "th"),
        );
        if (cells.length >= 2 && cells[0] && cells[1]) {
          const key = textContent(cells[0]).replace(/:$/, "").trim().toLowerCase();
          const val = textContent(cells[1]);
          if (key && val) table.set(key, val);
        }
      }
    }

    if ("childNodes" in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        const child = node.childNodes[i];
        if (child) stack.push(child);
      }
    }
  }

  return { table, cardTypeAttr, tcgIdAttr };
}

export function parsePriceCents(amount: unknown): number | undefined {
  if (typeof amount !== "string" && typeof amount !== "number") return undefined;
  const decimal = String(amount).trim().replace(/[$,]/g, "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(decimal)) return undefined;
  const [whole, fraction = ""] = decimal.split(".");
  const cents = Number(whole + fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : undefined;
}

function normalizeTags(tags: string[] | string | null | undefined): string[] {
  if (!tags) return [];
  const raw = Array.isArray(tags) ? tags : tags.split(",");
  return raw.map(t => t.trim()).filter(Boolean);
}

function parseGradedInfo(text: string): {
  isGraded: boolean;
  gradingCompany: TcgOffer["gradingCompany"];
  grade: string | null;
} {
  const match = text.match(
    /\b(PSA|BGS|CGC|SGC|TAG|ACE)\s*(?:GEM\s*MT\s*|PRISTINE\s*|BLACK\s*LABEL\s*|AUTH\s*)?(10(?:\.0)?|[1-9](?:\.[05])?)\b/i,
  );
  if (!match?.[1] || !match[2]) {
    return { isGraded: false, gradingCompany: null, grade: null };
  }
  const company = match[1].toUpperCase() as NonNullable<TcgOffer["gradingCompany"]>;
  const blackLabel = /black\s*label/i.test(match[0]) ? "Black Label " : "";
  return {
    isGraded: true,
    gradingCompany: company,
    grade: `${blackLabel}${match[2]}`,
  };
}

function stripCalendarDates(text: string): string {
  return text.replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, " ");
}

export function classifyCategory(
  product: Pick<ShopifyProductInput, "title" | "product_type" | "tags">,
  variantText: string,
  meta: ParsedBodyMetadata,
): ProductCategory {
  const tags = normalizeTags(product.tags);
  const titleWithoutDates = stripCalendarDates(product.title);
  const combined = [product.title, product.product_type ?? "", tags.join(" "), variantText].join(" ");

  const graded = parseGradedInfo(`${product.title} ${variantText}`);
  if (graded.isGraded || /\b(graded\s+card|graded\s+slab|slabbed)\b/i.test(combined)) {
    return "SINGLE";
  }

  if (
    tags.some(t => /^event:/i.test(t)) ||
    /\b(release\s+event|prerelease\s+event|draft\s+series|mahjong\s+experience|tournament\s+entry|league\s+cup|league\s+challenge|event\s+ticket)\b/i.test(
      combined,
    ) ||
    /\b(funko\s*pop|youtooz|chronograph\s*watch|diver-style\s*watch|stainless\s*steel.*watch|vinyl\s*figure|gift\s*certificate|dungeon\s*crawl\s*classics|box\s*break|group\s*break|break\s*spot|headgear\s*classics|apple\s*ii|colecovision)\b/i.test(
      combined,
    )
  ) {
    return "UNKNOWN";
  }

  if (
    /\b(sleeves?|katana|dragon\s*shield|playmat|deck\s*box(?:es)?|deckbox|binder|portfolio|toploaders?|penny\s*sleeves?|dice|damage\s*counters?|card\s*storage|supplies|accessor(?:y|ies))\b/i.test(
      combined,
    )
  ) {
    return "ACCESSORY";
  }

  const hasStrongSingleEvidence =
    meta.cardTypeAttr !== null ||
    meta.table.size > 0 ||
    /\bsingles?\b/i.test(product.product_type ?? "") ||
    tags.some(t => /^singles?$/i.test(t) || /single$/i.test(t)) ||
    /\b\d{1,4}\/\d{1,4}\b/.test(titleWithoutDates) ||
    /\s\/\/\s/.test(titleWithoutDates) ||
    /\[(?:[A-Z0-9]{2,6}-[A-Z]{0,3}\d{3,4}|[A-Z]{2,5}\d{3,4}|[A-Z]{2,5}\d{1,3}\s*-\s*[A-Z]{2,5}\d{1,3}-\d{1,4})\]/i.test(titleWithoutDates) ||
    /\((?:[A-Z]{2,5}\d{2,4}|[A-Z0-9]{2,5}-[A-Z0-9]{2,5})\)/i.test(titleWithoutDates) ||
    /\[(?:starter|blitz|armory|theme)\s*deck\b|\((?:[^)]*\b(?:starter|blitz|armory|theme)\s*deck\b|intro\s*pack|theme\s*deck\s+exclusive|(?:staff\s+)?prerelease(?:\s+(?:staff|promo))?)\)|\[(?:\d{4}\s+)?(?:gift|collection)\s+box\]/i.test(titleWithoutDates) ||
    /\b(near\s*mint|lightly\s*played|moderately\s*played|heavily\s*played|damaged|rookie\s*card|\brc\b|common|uncommon|super\s+rare|ultra\s+rare|secret\s+rare|rainbow\s+foil|cold\s+foil|full\s+art|alternate\s+art|alt\s+art)\b/i.test(
      `${variantText} ${product.title}`,
    );

  if (
    !hasStrongSingleEvidence &&
    /\b(booster\s*box|booster\s*pack|booster\s*bundle|elite\s*trainer\s*box|\betb\b|scene\s*box|(?:league\s*)?battle\s*deck|starter\s*deck|structure\s*deck|theme\s*deck|commander\s*deck|challenger\s*deck|blitz\s*deck|armory\s*deck|event\s*deck|intro\s*pack|collector\s*booster|play\s*booster|draft\s*booster|prerelease\s+(?:kit|pack|box)|build\s*(?:&|and)\s*battle|collection\s*box|gift\s*box|blister|hobby\s*box|blaster\s*box|mega\s*box|value\s*box|fat\s*pack|sealed|display\s*box|(?:booster|sealed|display)\s+case\b|(?:collector|pok[eé]mon|tcg|mini|pok[eé]\s*ball)\s+tin\b)\b/i.test(
      combined,
    )
  ) {
    return "SEALED";
  }

  if (
    hasStrongSingleEvidence ||
    /\b([A-Z]{2,5}\d{0,3}-\d{1,4}|[A-Z]{2,5}\d{3,4})\b/i.test(titleWithoutDates) ||
    /(?:^|\s)#[A-Z0-9]{1,6}\b/i.test(titleWithoutDates)
  ) {
    return "SINGLE";
  }

  return "UNKNOWN";
}

export function detectCollectibleFranchise(
  product: Pick<ShopifyProductInput, "title" | "product_type" | "vendor" | "tags">,
  meta: ParsedBodyMetadata,
  collectionHint?: string | null,
): FranchiseDetectionResult {
  const cardType = meta.cardTypeAttr?.toLowerCase();
  if (cardType) {
    if (cardType === "pokemon" || cardType === "pkmn") return { collectibleDomain: "TCG", game: "POKEMON", sport: null, league: null };
    if (cardType === "mtg" || cardType === "magic") return { collectibleDomain: "TCG", game: "MTG", sport: null, league: null };
    if (cardType === "lor" || cardType === "lorcana") return { collectibleDomain: "TCG", game: "LORCANA", sport: null, league: null };
    if (cardType === "op" || cardType === "onepiece" || cardType === "one_piece") return { collectibleDomain: "TCG", game: "ONE_PIECE", sport: null, league: null };
    if (cardType === "ygo" || cardType === "yugioh") return { collectibleDomain: "TCG", game: "YUGIOH", sport: null, league: null };
    if (cardType === "swu") return { collectibleDomain: "TCG", game: "STAR_WARS_UNLIMITED", sport: null, league: null };
    if (cardType === "fab") return { collectibleDomain: "TCG", game: "FLESH_AND_BLOOD", sport: null, league: null };
    if (cardType === "digimon") return { collectibleDomain: "TCG", game: "DIGIMON", sport: null, league: null };
    if (cardType === "dbs" || cardType === "dragonball") return { collectibleDomain: "TCG", game: "DRAGON_BALL_SUPER", sport: null, league: null };
    if (cardType === "fw" || cardType === "fusionworld") return { collectibleDomain: "TCG", game: "DRAGON_BALL_FUSION_WORLD", sport: null, league: null };
    if (cardType === "ws" || cardType === "weissschwarz") return { collectibleDomain: "TCG", game: "WEISS_SCHWARZ", sport: null, league: null };
    if (cardType === "cfv" || cardType === "vanguard") return { collectibleDomain: "TCG", game: "CARDFIGHT_VANGUARD", sport: null, league: null };
  }

  const haystack = [
    product.title,
    product.product_type ?? "",
    product.vendor ?? "",
    normalizeTags(product.tags).join(" "),
    collectionHint ?? "",
  ].join(" ");

  if (/\b(pok[eé]mon|sv\d{2}|scarlet\s*&\s*violet|obsidian\s*flames)\b/i.test(haystack)) {
    return { collectibleDomain: "TCG", game: "POKEMON", sport: null, league: null };
  }
  if (/\b(magic:\s*the\s*gathering|\bmtg\b|commander\s+masters|modern\s+horizons|wizards\s+play\s+network)\b/i.test(haystack)) {
    return { collectibleDomain: "TCG", game: "MTG", sport: null, league: null };
  }
  if (/\b(disney\s*lorcana|lorcana|into\s+the\s+inklands|whispers\s+in\s+the\s+well)\b/i.test(haystack)) {
    return { collectibleDomain: "TCG", game: "LORCANA", sport: null, league: null };
  }
  if (/\b(one\s*piece(?:\s*card\s*game|\s*tcg)?|\bop-?\d{2}\b)\b/i.test(haystack)) {
    return { collectibleDomain: "TCG", game: "ONE_PIECE", sport: null, league: null };
  }
  if (/\b(yu-?gi-?oh!?|\bygo\b)\b/i.test(haystack)) {
    return { collectibleDomain: "TCG", game: "YUGIOH", sport: null, league: null };
  }
  if (/\b(star\s*wars:\s*unlimited|\bswu\b)\b/i.test(haystack)) {
    return { collectibleDomain: "TCG", game: "STAR_WARS_UNLIMITED", sport: null, league: null };
  }
  if (/\b(flesh\s*(?:&|and)\s*blood|\bfab\b)\b/i.test(haystack)) {
    return { collectibleDomain: "TCG", game: "FLESH_AND_BLOOD", sport: null, league: null };
  }
  if (/\bdigimon\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "DIGIMON", sport: null, league: null };
  if (/\bfusion\s*world\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "DRAGON_BALL_FUSION_WORLD", sport: null, league: null };
  if (/\bdragon\s*ball\s*super\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "DRAGON_BALL_SUPER", sport: null, league: null };
  if (/\b(cardfight|vanguard)\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "CARDFIGHT_VANGUARD", sport: null, league: null };
  if (/\bweiss\s*schwarz\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "WEISS_SCHWARZ", sport: null, league: null };
  if (/\bfinal\s*fantasy\s*(?:tcg|trading\s*card)\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "FINAL_FANTASY_TCG", sport: null, league: null };
  if (/\bunion\s*arena\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "UNION_ARENA", sport: null, league: null };
  if (/\bgrand\s*archive\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "GRAND_ARCHIVE", sport: null, league: null };
  if (/\bshadowverse\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "SHADOWVERSE_EVOLVE", sport: null, league: null };
  if (/\bbattle\s*spirits(?:\s*saga)?\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "BATTLE_SPIRITS_SAGA", sport: null, league: null };
  if (/\bsorcery:\s*contested\s*realm\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "SORCERY", sport: null, league: null };
  if (/\baltered\s*(?:tcg|beyond\s+the\s+gates)?\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "ALTERED", sport: null, league: null };
  if (/\bgundam(?:\s*card\s*game|\s*tcg)?\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "GUNDAM", sport: null, league: null };
  if (/\bcyberpunk\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "CYBERPUNK", sport: null, league: null };
  if (/\bstar\s*trek\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "STAR_TREK", sport: null, league: null };
  if (/\briftbound\b/i.test(haystack)) return { collectibleDomain: "TCG", game: "RIFTBOUND", sport: null, league: null };

  // Sports cards
  if (/\b(nba|basketball|wnba|panini\s+prizm\s+basketball|hoops\s+basketball)\b/i.test(haystack)) {
    return { collectibleDomain: "SPORTS", game: "BASKETBALL", sport: "Basketball", league: /\bwnba\b/i.test(haystack) ? "WNBA" : "NBA" };
  }
  if (/\b(mlb|baseball|bowman\s+baseball|topps\s+baseball)\b/i.test(haystack)) {
    return { collectibleDomain: "SPORTS", game: "BASEBALL", sport: "Baseball", league: "MLB" };
  }
  if (/\b(nfl|football|ncaa\s+football)\b/i.test(haystack)) {
    return { collectibleDomain: "SPORTS", game: "FOOTBALL", sport: "Football", league: /\bncaa\b/i.test(haystack) ? "NCAA" : "NFL" };
  }
  if (/\b(soccer|fifa|uefa|premier\s*league|\bmls\b)\b/i.test(haystack)) {
    return { collectibleDomain: "SPORTS", game: "SOCCER", sport: "Soccer", league: /\bmls\b/i.test(haystack) ? "MLS" : "FIFA" };
  }
  if (/\b(nhl|hockey|upper\s*deck\s+hockey)\b/i.test(haystack)) {
    return { collectibleDomain: "SPORTS", game: "HOCKEY", sport: "Hockey", league: "NHL" };
  }
  if (/\b(formula\s*1|\bf1\b\s+(?:chrome|paddock|topps))\b/i.test(haystack)) {
    return { collectibleDomain: "SPORTS", game: "FORMULA_1", sport: "Formula 1", league: "F1" };
  }
  if (/\b(\bufc\b|\bmma\b)\b/i.test(haystack)) {
    return { collectibleDomain: "SPORTS", game: "UFC", sport: "MMA", league: "UFC" };
  }
  if (/\b(\bwwe\b|\baew\b|wrestling)\b/i.test(haystack)) {
    return { collectibleDomain: "SPORTS", game: "WRESTLING", sport: "Wrestling", league: /\baew\b/i.test(haystack) ? "AEW" : "WWE" };
  }

  // Non-sports collectible cards
  if (/\b(kayou|naruto|demon\s*slayer|bleach\s+trading\s+card)\b/i.test(haystack)) {
    return { collectibleDomain: "NON_SPORTS", game: "ANIME_CARDS", sport: null, league: null };
  }
  if (/\b(marvel\s+(?:metal|masterpieces|trading\s+cards|allure|annual)|dc\s+comics\s+cards)\b/i.test(haystack)) {
    return { collectibleDomain: "NON_SPORTS", game: "COMIC_CARDS", sport: null, league: null };
  }
  if (/\b(garbage\s*pail\s*kids|topps\s+star\s+wars|non-?sports)\b/i.test(haystack)) {
    return { collectibleDomain: "NON_SPORTS", game: "ENTERTAINMENT_CARDS", sport: null, league: null };
  }

  return { collectibleDomain: "TCG", game: "UNKNOWN", sport: null, league: null };
}

export function detectTcgGame(
  product: Pick<ShopifyProductInput, "title" | "product_type" | "vendor" | "tags">,
  meta: ParsedBodyMetadata,
  collectionHint?: string | null,
): TcgGame {
  return detectCollectibleFranchise(product, meta, collectionHint).game;
}

function parseCondition(text: string): TcgOffer["condition"] {
  if (/\b(heavily\s*played|heavy\s*play|\bhp\b)\b/i.test(text)) return "HP";
  if (/\b(moderately\s*played|moderate\s*play|\bmp\b)\b/i.test(text)) return "MP";
  if (/\b(lightly\s*played|light\s*play|\blp\b|\bexcellent\b)\b/i.test(text)) return "LP";
  if (/\b(near\s*mint|nm\/m|\bnm\b|\bmint\b)\b/i.test(text)) return "NM";
  if (/\b(damaged|\bdmg\b|\bpoor\b)\b/i.test(text)) return "DMG";
  if (/\bplayed\b/i.test(text)) return "MP";
  return "UNKNOWN";
}

const SKU_FINISH_MAP: Record<string, string> = {
  NF: "Non-Foil",
  N: "Normal",
  REG: "Normal",
  FO: "Foil",
  HF: "Holofoil",
  CF: "Cold Foil",
  RF: "Rainbow Foil",
  SF: "Surge Foil",
  EF: "Etched Foil",
  "1E": "1st Edition",
  UL: "Unlimited",
};

const SKU_LANGUAGE_MAP: Record<string, string> = {
  EN: "English",
  JP: "Japanese",
  FR: "French",
  DE: "German",
  IT: "Italian",
  ES: "Spanish",
  PT: "Portuguese",
  KO: "Korean",
  ZH: "Chinese",
};

interface ParsedSkuMetadata {
  gameHint: TcgGame | null;
  setCode: string | null;
  collectorNumber: string | null;
  language: string | null;
  finish: string | null;
  condition: TcgOffer["condition"] | null;
}

export function parseBinderPosSku(sku: string | null): ParsedSkuMetadata {
  const empty: ParsedSkuMetadata = {
    gameHint: null,
    setCode: null,
    collectorNumber: null,
    language: null,
    finish: null,
    condition: null,
  };
  if (!sku) return empty;
  const trimmed = sku.trim().toUpperCase();

  // Star City Games structured SKU: SGL-<GAME>-<SET>-<NUM>-<LANG><N|F><COND> (e.g. SGL-MTG-SPG-017-ENN1)
  const scgMatch = trimmed.match(
    /^SGL-([A-Z]{2,4})-([A-Z0-9]{2,6})-([A-Z0-9/]+?)-(EN|JP|FR|DE|IT|ES|PT|KO|ZH)([NF])([1-5])$/,
  );
  if (scgMatch?.[1] && scgMatch[2] && scgMatch[3] && scgMatch[4] && scgMatch[5] && scgMatch[6]) {
    const gameMap: Record<string, TcgGame> = {
      MTG: "MTG",
      PKM: "POKEMON",
      YGO: "YUGIOH",
      LOR: "LORCANA",
      FAB: "FLESH_AND_BLOOD",
      SWU: "STAR_WARS_UNLIMITED",
      OPC: "ONE_PIECE",
    };
    const condMap: Record<string, TcgOffer["condition"]> = {
      "1": "NM",
      "2": "LP",
      "3": "MP",
      "4": "HP",
      "5": "DMG",
    };
    return {
      gameHint: gameMap[scgMatch[1]] ?? null,
      setCode: scgMatch[2],
      collectorNumber: scgMatch[3],
      language: SKU_LANGUAGE_MAP[scgMatch[4]] ?? null,
      finish: scgMatch[5] === "F" ? "Foil" : "Normal",
      condition: condMap[scgMatch[6]] ?? null,
    };
  }

  // Common BinderPOS forms:
  //   NPH-35-EN-NF-1
  //   TFC-66/204-EN-N-1
  //   10-239/204-ENC-EN-HF-1
  //   PSPL-2-DBS-EN-NF-1 / PF26-1-CF26-EN-NF-1
  //   MEE-8-EN-NH-1
  //   LIST-MH2-214/303-EN-NF-1
  //   BPRO-EN001-EN-1E-1
  const listMatch = trimmed.match(
    /^(LIST)-([A-Z0-9]{2,6})-([A-Z0-9/]+?)-(EN|JP|FR|DE|IT|ES|PT|KO|ZH)-(NF|N|REG|FO|HF|CF|RF|SF|EF|1E|UL|NH)-(\d+)$/,
  );
  if (listMatch?.[1] && listMatch[2] && listMatch[3] && listMatch[4] && listMatch[5]) {
    return {
      gameHint: null,
      setCode: listMatch[2],
      collectorNumber: listMatch[3],
      language: SKU_LANGUAGE_MAP[listMatch[4]] ?? null,
      finish: SKU_FINISH_MAP[listMatch[5]] ?? null,
      condition: null,
    };
  }

  const suffixMatch = trimmed.match(
    /^([A-Z0-9]{2,8})-([A-Z0-9/]+?)(?:-[A-Z0-9]{2,6})?-(EN|JP|FR|DE|IT|ES|PT|KO|ZH)-(NF|N|REG|FO|HF|CF|RF|SF|EF|1E|UL|NH)-(\d+)$/,
  );
  if (suffixMatch?.[1] && suffixMatch[2] && suffixMatch[3] && suffixMatch[4]) {
    return {
      gameHint: null,
      setCode: suffixMatch[1],
      collectorNumber: suffixMatch[2],
      language: SKU_LANGUAGE_MAP[suffixMatch[3]] ?? null,
      finish: SKU_FINISH_MAP[suffixMatch[4]] ?? null,
      condition: null,
    };
  }

  const tailMatch = trimmed.match(/-(EN|JP|FR|DE|IT|ES|PT|KO|ZH)-(NF|N|REG|FO|HF|CF|RF|SF|EF|1E|UL)-\d+$/);
  if (tailMatch?.[1] && tailMatch[2]) {
    return {
      gameHint: null,
      setCode: null,
      collectorNumber: null,
      language: SKU_LANGUAGE_MAP[tailMatch[1]] ?? null,
      finish: SKU_FINISH_MAP[tailMatch[2]] ?? null,
      condition: null,
    };
  }

  return empty;
}

function parseFinishText(text: string): string | null {
  if (/\b1st\s*edition\b/i.test(text)) return "1st Edition";
  if (/\breverse\s*holo(?:foil)?\b/i.test(text)) return "Reverse Holofoil";
  if (/\bcold\s*foil\b/i.test(text)) return "Cold Foil";
  if (/\brainbow\s*foil\b/i.test(text)) return "Rainbow Foil";
  if (/\bsurge\s*foil\b/i.test(text)) return "Surge Foil";
  if (/\betched\s*foil\b/i.test(text)) return "Etched Foil";
  if (/\bholofoil\b/i.test(text)) return "Holofoil";
  if (/\bholo\b/i.test(text)) return "Holofoil";
  if (/\bnon[-\s]*foil\b/i.test(text)) return "Non-Foil";
  if (/\bfoil\b/i.test(text)) return "Foil";
  if (/\bnormal\b/i.test(text)) return "Normal";
  if (/\bunlimited\b/i.test(text)) return "Unlimited";
  return null;
}

function parseFinish(optionText: string, productLevelText: string, skuMeta: ParsedSkuMetadata): string | null {
  return parseFinishText(optionText) ?? skuMeta.finish ?? parseFinishText(productLevelText);
}

function parseLanguageText(text: string): string | null {
  if (/\bjapanese\b|\bjpn\b/i.test(text) || /(?:^|\s)JP(?:N)?-(?=[A-Z])/i.test(text)) return "Japanese";
  if (/\benglish\b/i.test(text) || /(?:^|\s)EN-(?=[A-Z])/i.test(text)) return "English";
  if (/\bfrench\b/i.test(text)) return "French";
  if (/\bgerman\b/i.test(text)) return "German";
  if (/\bkorean\b/i.test(text)) return "Korean";
  if (/\bchinese\b/i.test(text)) return "Chinese";
  if (/\bitalian\b/i.test(text)) return "Italian";
  if (/\bspanish\b/i.test(text)) return "Spanish";
  if (/\bportuguese\b/i.test(text)) return "Portuguese";
  return null;
}

function parseLanguage(
  optionText: string,
  productLevelText: string,
  skuMeta: ParsedSkuMetadata,
  rawSku: string | null,
): string | null {
  const fromOption = parseLanguageText(optionText);
  if (fromOption) return fromOption;
  if (skuMeta.language) return skuMeta.language;
  if (/(?:^|[-_])JP(?:[-_]|$)/i.test(rawSku ?? "")) return "Japanese";
  if (/(?:^|[-_])EN(?:[-_]|$)/i.test(rawSku ?? "")) return "English";
  return parseLanguageText(productLevelText);
}

function isBracketCollectorCode(value: string): boolean {
  return /^(?:[A-Z0-9]{2,6}-[A-Z]{0,3}\d{1,4}|[A-Z]{2,5}\d{3,4})$/.test(value.trim().toUpperCase());
}

function parseSetAndNumber(
  product: Pick<ShopifyProductInput, "title">,
  meta: ParsedBodyMetadata,
  skuMeta: ParsedSkuMetadata,
): {
  cardName: string | null;
  setName: string | null;
  setCode: string | null;
  collectorNumber: string | null;
} {
  const tableSet = meta.table.get("set") ?? meta.table.get("set name") ?? null;
  const tableNum = meta.table.get("card number") ?? meta.table.get("number") ?? null;

  let setCode: string | null = null;
  let setName: string | null = tableSet;

  if (tableSet) {
    const codeMatch = tableSet.match(/^([A-Z0-9]{2,8}(?:\.\d+)?)\s*:\s*(.+)$/i);
    if (codeMatch?.[1] && codeMatch[2]) {
      setCode = codeMatch[1].toUpperCase();
      setName = codeMatch[2].trim();
    }
  }

  let collectorNumber = tableNum;
  const bracketMatches = [...product.title.matchAll(/\[([^\]]+)\]/g)].map(m => m[1]?.trim() ?? "").filter(Boolean);
  for (const bracket of bracketMatches) {
    const dualMatch = bracket.match(/^([A-Z]{2,5}\d{1,3})\s*-\s*([A-Z]{2,5}\d{1,3}-\d{1,4})$/i);
    if (dualMatch?.[1] && dualMatch[2]) {
      if (!setCode) setCode = dualMatch[1].toUpperCase();
      collectorNumber ??= dualMatch[2].toUpperCase();
    } else if (isBracketCollectorCode(bracket)) {
      collectorNumber ??= bracket.toUpperCase();
      const prefix = bracket.match(/^(?=[A-Z0-9]*[A-Z])([A-Z0-9]{2,6})(?:-|(?=\d))/)?.[1];
      if (!setCode && prefix) setCode = prefix.toUpperCase();
    } else if (!setName) {
      setName = bracket;
    }
  }

  if (!setName) {
    const parens = [...product.title.matchAll(/\(([^)]+)\)/g)].map(m => m[1]?.trim() ?? "").filter(Boolean);
    for (const p of parens) {
      if (
        !/^\d{1,4}(?:\/\d{1,4})?$/.test(p) &&
        !/^[A-Z0-9]{2,6}$/.test(p) &&
        !/^(Red|Yellow|Blue|Enchanted|Alternate Art|Alt Art|Showcase|Borderless|Extended Art|Full Art|Foil|Galaxy Foil|Prerelease|Staff Prerelease|Prerelease Staff|Intro Pack|Theme Deck Exclusive|SP|TR|Manga|Parallel|AA|Reprint|Misprint|Unlimited Misprint|1st Edition|Unlimited|Promo|Promotional)$/i.test(p)
      ) {
        setName = p;
        break;
      }
    }
  }

  if (!setName) {
    const dashPromo = product.title.match(/\s-\s(WoTC Promo|Black Star Promo)\b/i);
    if (dashPromo?.[1]) setName = dashPromo[1];
  }

  if (!setCode) {
    const parenCode = product.title.match(/\(([A-Z0-9]{2,6})\)\s*$/);
    if (parenCode?.[1] && !/^\d+$/.test(parenCode[1])) {
      setCode = parenCode[1].toUpperCase();
    }
  }

  const slabHeader = product.title.match(
    /^\d{4}\s+POK[EÉ]MON\s+([A-Z0-9]{2,6})\s+(?:EN|JP|JPN)-([^#]+?)\s+#([A-Z0-9]+)\b/i,
  );
  if (slabHeader?.[1] && slabHeader[2] && slabHeader[3]) {
    setCode ??= slabHeader[1].toUpperCase();
    setName ??= slabHeader[2].trim();
    collectorNumber ??= slabHeader[3].toUpperCase();
  }

  if (!collectorNumber) {
    const titleWithoutDates = stripCalendarDates(product.title);
    const slashNum = titleWithoutDates.match(/\b([A-Z]{0,4}\d{1,4}\/[A-Z]{0,4}\d{1,4})\b/i);
    if (slashNum?.[1]) {
      collectorNumber = slashNum[1].toUpperCase();
    } else {
      const codeNum = titleWithoutDates.match(/\b([A-Z]{2,5}\d{1,3}-\d{1,4})\b/i);
      if (codeNum?.[1]) {
        collectorNumber = codeNum[1].toUpperCase();
      } else {
        const hashNum = titleWithoutDates.match(/(?:^|\s)#([A-Z]{0,5}\d{1,4})\b/i);
        if (hashNum?.[1]) {
          collectorNumber = hashNum[1].toUpperCase();
        } else {
          const dashBracketNum = titleWithoutDates.match(/\s-\s(\d{1,4})\s*\[/);
          if (dashBracketNum?.[1]) {
            collectorNumber = dashBracketNum[1];
          } else {
            const parenNum = titleWithoutDates.match(/\((\d{1,4})\)/);
            if (parenNum?.[1]) collectorNumber = parenNum[1];
          }
        }
      }
    }
  }

  if (!setCode && collectorNumber) {
    const prefix = collectorNumber.match(/^([A-Z]{2,5}\d{1,3})-\d+$/)?.[1];
    if (prefix) setCode = prefix;
  }

  if (!collectorNumber && skuMeta.collectorNumber) {
    if (setCode && /^(?:EN|JP|FR|DE|IT|ES|PT|KO)\d{2,4}$/.test(skuMeta.collectorNumber)) {
      collectorNumber = `${setCode}-${skuMeta.collectorNumber}`;
    } else {
      collectorNumber = skuMeta.collectorNumber;
    }
  }
  if (!setCode && skuMeta.setCode) {
    setCode = skuMeta.setCode;
  }

  // Disambiguate shared reprint/era codes so DB canonical identity keys never collapse distinct sets.
  if (setName && /^the\s+list$/i.test(setName)) {
    setCode = "PLST";
  } else if (setCode && /^(?:LIST|PLIST)$/i.test(setCode) && !setName) {
    setCode = "PLST";
    setName = "The List";
  } else if (setName && /^mystery\s+booster$/i.test(setName)) {
    setCode = "MB1";
  } else if (setName && /^mystery\s+booster\s+2$/i.test(setName)) {
    setCode = "MB2";
  } else if (setName && /^xy\s+trainer\s+kit\b.*\blatias\b/i.test(setName)) {
    setCode = "XY-TK-LATIAS";
  } else if (setName && /^xy\s+trainer\s+kit\b.*\blatios\b/i.test(setName)) {
    setCode = "XY-TK-LATIOS";
  }

  const cleanedName = product.title
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\(\s*\d{1,4}(?:\/\d{1,4})?\s*\)/g, " ")
    .replace(/\(\s*(?:Enchanted|Alternate Art|Alt Art|Showcase|Borderless|Extended Art|Full Art|Galaxy Foil)\s*\)/gi, " ")
    .replace(/\(\s*[A-Z]{2,6}\d{0,3}\s*\)\s*$/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return {
    cardName: cleanedName || null,
    setName: setName || null,
    setCode: setCode || null,
    collectorNumber: collectorNumber || null,
  };
}

function parseUniversalAttributes(
  title: string,
  meta: ParsedBodyMetadata,
  franchise: FranchiseDetectionResult,
  category: ProductCategory,
) {
  const yearMatch = title.match(/\b(19\d{2}|20[0-4]\d)(?:-\d{2})?\b/);
  const releaseYear = yearMatch?.[1] ? Number(yearMatch[1]) : null;
  const serialMatch = title.match(/(?:^|\s)(\d{1,4}\/\d{1,4})\b/) ?? title.match(/\/(\d{1,4})\b/);
  const serialNumbered =
    franchise.collectibleDomain === "SPORTS" && serialMatch?.[0] ? serialMatch[0].trim() : null;

  const parallelMatch = title.match(
    /\b(Silver\s+Prizm|Gold\s+Prizm|Green\s+Prizm|Red\s+Wave|Pink\s+Ice|Cracked\s+Ice|Mojo\s+Refractor|X-?Fractor|Superfractor|Refractor)\b/i,
  );
  const parallelName = parallelMatch?.[1] ?? null;

  const artMatch = title.match(
    /\b(Alternate\s+Art|Alt\s+Art|Full\s+Art|Borderless|Extended\s+Art|Showcase|Enchanted|Illustration\s+Rare|Special\s+Illustration\s+Rare)\b/i,
  ) ?? title.match(/\(\s*(SP|TR|Manga|Parallel|AA)\s*\)/i);
  const artworkVariant = artMatch?.[1] ?? null;
  const editionMatch = title.match(/\b(1st\s+Edition|Unlimited|Limited\s+Edition)\b/i);
  const edition = editionMatch?.[1] ?? null;
  const certMatch = title.match(/\bCert(?:#|\s*Number)?:?\s*(\d{6,10})\b/i);
  const certNumber = certMatch?.[1] ?? null;

  const isPromo = /\b(promo|promotional|wizards\s+play\s+network)\b/i.test(title);
  const isRookie = franchise.collectibleDomain === "SPORTS" && /\b(?:RC|Rookie\s+Card|1st\s+Bowman)\b/i.test(title);
  const isAutograph = /\b(?:Auto|Autograph|Signed)\b/i.test(title);
  const isMemorabilia = franchise.collectibleDomain === "SPORTS" && /\b(?:Patch|Jersey|Relic|Memorabilia|RPA)\b/i.test(title);

  let packCount: number | null = null;
  let cardsPerPack: number | null = null;
  if (category === "SEALED") {
    const packM = title.match(/\b(\d{1,3})\s*(?:Booster\s+)?Packs?\b/i);
    if (packM?.[1]) packCount = Number(packM[1]);
    const cppM = title.match(/\b(\d{1,3})\s*Cards?\s*(?:per|\/)\s*Pack\b/i);
    if (cppM?.[1]) cardsPerPack = Number(cppM[1]);
  }

  return {
    series: meta.table.get("series") ?? null,
    edition,
    rarity: meta.table.get("rarity") ?? null,
    artworkVariant,
    isPromo,
    certNumber,
    releaseYear,
    parallelName,
    serialNumbered,
    isRookie,
    isAutograph,
    isMemorabilia,
    packCount,
    cardsPerPack,
  };
}

function resolveProductImage(
  product: ShopifyProductInput,
  variant: ShopifyVariantInput,
): string | null {
  const candidates = [
    variant.featured_image?.src,
    product.images?.find(img => img.id != null && String(img.id) === String(variant.image_id))?.src,
    product.image?.src,
    product.images?.[0]?.src,
  ];
  for (const src of candidates) {
    if (typeof src === "string" && /^https?:\/\//i.test(src.trim())) {
      return src.trim();
    }
  }
  return null;
}

/**
 * Shared normalization entry point across all platform adapters (Shopify, WooCommerce, JSON-LD).
 */
export function normalizeGenericCatalogProduct(input: GenericCatalogProductInput): TcgOffer[] {
  const meta = parseBinderPosBodyHtml(input.bodyHtml);
  const tags = normalizeTags(input.tags);
  const pseudoProduct = {
    title: input.title,
    product_type: input.productType ?? null,
    vendor: input.vendor ?? null,
    tags,
  };
  let franchise = detectCollectibleFranchise(pseudoProduct, meta, input.collectionHint);
  const productLevelText = `${input.title} ${input.productType ?? ""} ${tags.join(" ")}`;
  const offers: TcgOffer[] = [];

  for (const variant of input.variants) {
    const sku = variant.sku?.trim() || null;
    const skuMeta = parseBinderPosSku(sku);
    if (franchise.game === "UNKNOWN" && skuMeta.gameHint) {
      franchise = { ...franchise, game: skuMeta.gameHint };
    }

    const optionText = [variant.title ?? "", variant.optionText ?? ""]
      .filter(v => v && v !== "Default Title")
      .join(" ");
    let category = classifyCategory(pseudoProduct, optionText, meta);
    if (category === "UNKNOWN" && (skuMeta.collectorNumber !== null || skuMeta.condition !== null)) {
      category = "SINGLE";
    }
    const graded = parseGradedInfo(`${input.title} ${optionText}`);
    const isSingle = category === "SINGLE";
    const effectiveGraded = isSingle && graded.isGraded;
    const effectiveGradingCompany = isSingle ? graded.gradingCompany : null;
    const effectiveGrade = isSingle ? graded.grade : null;

    const parsedCard = isSingle
      ? parseSetAndNumber(pseudoProduct, meta, skuMeta)
      : { cardName: null, setName: null, setCode: null, collectorNumber: null };

    const extra = parseUniversalAttributes(input.title, meta, franchise, category);
    const finish = isSingle
      ? parseFinish(optionText, productLevelText, skuMeta) ?? extra.parallelName
      : null;
    const language = (isSingle || category === "SEALED")
      ? parseLanguage(optionText, productLevelText, skuMeta, sku)
      : null;

    let condition: TcgOffer["condition"] = null;
    if (category === "SEALED") {
      condition = "SEALED";
    } else if (category === "SINGLE" && !effectiveGraded) {
      const parsedCond = parseCondition(`${optionText} ${input.title}`);
      condition = parsedCond === "UNKNOWN" && skuMeta.condition ? skuMeta.condition : parsedCond;
    } else if (category === "UNKNOWN" && !effectiveGraded) {
      condition = "UNKNOWN";
    }

    const currencyRaw = variant.currency ?? input.fallbackCurrency;
    const currency = currencyRaw && /^[A-Z]{3}$/.test(currencyRaw) ? currencyRaw : "UNKNOWN";
    const offerKey = `${input.offerKeyPrefix}:${input.externalProductId}:${variant.externalVariantId}`;

    const result = tcgOfferSchema.safeParse({
      retailerSlug: input.retailerSlug,
      retailerName: input.retailerName,
      offerKey,
      externalProductId: input.externalProductId,
      externalVariantId: variant.externalVariantId,
      sku,
      barcode: variant.barcode ?? null,
      title: input.title.trim(),
      collectibleDomain: franchise.collectibleDomain,
      category,
      game: franchise.game,
      cardName: parsedCard.cardName,
      setName: parsedCard.setName,
      setCode: parsedCard.setCode,
      collectorNumber: parsedCard.collectorNumber,
      language,
      finish,
      isGraded: effectiveGraded,
      condition,
      gradingCompany: effectiveGradingCompany,
      grade: effectiveGrade,
      certNumber: extra.certNumber,
      series: extra.series,
      edition: extra.edition,
      rarity: extra.rarity,
      artworkVariant: extra.artworkVariant,
      isPromo: extra.isPromo,
      availableQuantity: variant.availableQuantity ?? null,
      sport: franchise.sport,
      league: franchise.league,
      playerName: franchise.collectibleDomain === "SPORTS" ? parsedCard.cardName : null,
      team: null,
      releaseYear: extra.releaseYear,
      parallelName: extra.parallelName,
      serialNumbered: extra.serialNumbered,
      isRookie: extra.isRookie,
      isAutograph: extra.isAutograph,
      isMemorabilia: extra.isMemorabilia,
      packCount: extra.packCount,
      cardsPerPack: extra.cardsPerPack,
      priceCents: variant.priceCents,
      currency,
      shippingCents: null,
      inStock: variant.inStock,
      productUrl: input.productUrl,
      variantUrl: variant.variantUrl ?? null,
      imageUrl: variant.imageUrl ?? null,
      extractedAt: input.extractedAt,
    });

    if (result.success) {
      offers.push(result.data);
    }
  }

  return offers;
}

export function normalizeShopifyProduct(
  product: ShopifyProductInput,
  context: NormalizeShopifyContext,
): TcgOffer[] {
  const baseOrigin = new URL(context.baseUrl).origin;
  const productUrl = `${baseOrigin}/products/${product.handle}`;
  const externalProductId = String(product.id);
  const rawVariants = product.variants && product.variants.length > 0 ? product.variants : [];

  const variants: GenericCatalogVariantInput[] = [];
  for (const variant of rawVariants) {
    const priceCents = parsePriceCents(variant.price);
    if (priceCents === undefined) continue;
    const externalVariantId = String(variant.id);
    variants.push({
      externalVariantId,
      title: variant.title ?? null,
      optionText: [variant.option1 ?? "", variant.option2 ?? "", variant.option3 ?? ""].filter(Boolean).join(" "),
      sku: variant.sku ?? null,
      barcode: variant.barcode ?? null,
      priceCents,
      currency: context.currency,
      inStock: typeof variant.available === "boolean" ? variant.available : null,
      availableQuantity: typeof variant.inventory_quantity === "number" ? Math.max(0, variant.inventory_quantity) : null,
      variantUrl: `${productUrl}?variant=${encodeURIComponent(externalVariantId)}`,
      imageUrl: resolveProductImage(product, variant),
    });
  }

  return normalizeGenericCatalogProduct({
    retailerSlug: context.retailerSlug,
    retailerName: context.retailerName,
    offerKeyPrefix: context.offerKeyPrefix ?? "shopify",
    externalProductId,
    title: product.title,
    productUrl,
    bodyHtml: product.body_html ?? null,
    vendor: product.vendor ?? null,
    productType: product.product_type ?? null,
    tags: normalizeTags(product.tags),
    collectionHint: context.collectionHint ?? null,
    fallbackCurrency: context.currency,
    extractedAt: context.extractedAt,
    variants,
  });
}

/**
 * Re-normalizes an existing stored PENDING DB listing row from persisted evidence
 * without performing any HTTP requests or assuming missing attributes.
 */
export function recoverPendingListingAttributes(row: {
  title: string;
  url: string;
  game: string | null;
  productCategory: ProductCategory;
  setCode: string | null;
  setName: string | null;
  collectorNumber: string | null;
  language: string | null;
  finish: string | null;
  isGraded: boolean;
  cardCondition: TcgOffer["condition"];
  gradingCompany: TcgOffer["gradingCompany"];
  grade: string | null;
}): {
  collectibleDomain: CollectibleDomain;
  game: TcgGame;
  category: ProductCategory;
  cardName: string | null;
  setCode: string | null;
  setName: string | null;
  collectorNumber: string | null;
  language: string | null;
  finish: string | null;
  isGraded: boolean;
  condition: TcgOffer["condition"];
  gradingCompany: TcgOffer["gradingCompany"];
  grade: string | null;
} {
  const pseudo = { title: row.title, product_type: null, vendor: null, tags: [] as string[] };
  const emptyMeta: ParsedBodyMetadata = { table: new Map(), cardTypeAttr: null, tcgIdAttr: null };
  const emptySku = parseBinderPosSku(null);
  const franchise = detectCollectibleFranchise(pseudo, emptyMeta, row.url);
  const game = (row.game && row.game !== "UNKNOWN" ? row.game : franchise.game) as TcgGame;

  const detectedCategory = classifyCategory(pseudo, "", emptyMeta);
  const category: ProductCategory =
    row.productCategory === "UNKNOWN" || detectedCategory === "SEALED" || detectedCategory === "ACCESSORY"
      ? detectedCategory
      : row.productCategory;

  const parsedCard = category === "SINGLE"
    ? parseSetAndNumber(pseudo, emptyMeta, emptySku)
    : { cardName: null, setName: null, setCode: null, collectorNumber: null };

  const graded = parseGradedInfo(row.title);
  const effectiveGraded = category === "SINGLE" && (row.isGraded || graded.isGraded);
  const finish = row.finish ?? (category === "SINGLE" ? parseFinishText(row.title) : null);
  const language = row.language ?? (category === "SINGLE" || category === "SEALED" ? parseLanguageText(row.title) : null);
  const condition =
    category === "SEALED"
      ? "SEALED"
      : category === "SINGLE" && !effectiveGraded
        ? (row.cardCondition && row.cardCondition !== "UNKNOWN" ? row.cardCondition : parseCondition(row.title))
        : null;

  const effectiveSetName = row.setName ?? parsedCard.setName;
  const disambiguatedSetCode =
    effectiveSetName && /^the\s+list$/i.test(effectiveSetName)
      ? "PLST"
      : effectiveSetName && /^mystery\s+booster$/i.test(effectiveSetName)
        ? "MB1"
        : effectiveSetName && /^mystery\s+booster\s+2$/i.test(effectiveSetName)
          ? "MB2"
          : parsedCard.setCode && /^(?:PLST|MB1|MB2|XY-TK-LATIAS|XY-TK-LATIOS)$/.test(parsedCard.setCode)
            ? parsedCard.setCode
            : null;

  return {
    collectibleDomain: franchise.collectibleDomain,
    game,
    category,
    cardName: parsedCard.cardName ?? row.title,
    setCode: disambiguatedSetCode ?? row.setCode ?? parsedCard.setCode,
    setName: effectiveSetName,
    collectorNumber: row.collectorNumber ?? parsedCard.collectorNumber,
    language,
    finish,
    isGraded: effectiveGraded,
    condition: effectiveGraded ? null : condition,
    gradingCompany: effectiveGraded ? (row.gradingCompany ?? graded.gradingCompany) : null,
    grade: effectiveGraded ? (row.grade ?? graded.grade) : null,
  };
}
