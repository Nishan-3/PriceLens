import { z } from "zod";

const nonEmpty = z.string().trim().min(1);
const httpUrl = z.url({ protocol: /^https?$/ });
const cents = z.int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const collectibleDomainSchema = z.enum(["TCG", "SPORTS", "NON_SPORTS"]);

export const tcgGameSchema = z.enum([
  // Trading Card Games
  "POKEMON",
  "MTG",
  "LORCANA",
  "ONE_PIECE",
  "YUGIOH",
  "DIGIMON",
  "DRAGON_BALL_SUPER",
  "DRAGON_BALL_FUSION_WORLD",
  "FLESH_AND_BLOOD",
  "STAR_WARS_UNLIMITED",
  "CARDFIGHT_VANGUARD",
  "WEISS_SCHWARZ",
  "FINAL_FANTASY_TCG",
  "UNION_ARENA",
  "GRAND_ARCHIVE",
  "SHADOWVERSE_EVOLVE",
  "BATTLE_SPIRITS_SAGA",
  "SORCERY",
  "ALTERED",
  "GUNDAM",
  "CYBERPUNK",
  "STAR_TREK",
  "RIFTBOUND",
  "HOLOLIVE_OCG",
  "NEOPETS_BATTLEDOME",
  "MY_LITTLE_PONY_TCG",
  "HAIKYU_VOBACA_BREAK",
  "OTHER",
  // Sports Cards
  "BASKETBALL",
  "BASEBALL",
  "FOOTBALL",
  "SOCCER",
  "HOCKEY",
  "FORMULA_1",
  "UFC",
  "WRESTLING",
  "SPORTS_OTHER",
  // Non-Sports Collectibles
  "ANIME_CARDS",
  "COMIC_CARDS",
  "MOVIE_CARDS",
  "ENTERTAINMENT_CARDS",
  "CELEBRITY_CARDS",
  "NON_SPORTS_OTHER",
  // Unresolved
  "UNKNOWN",
]);

export const productCategorySchema = z.enum([
  "SINGLE",
  "SEALED",
  "ACCESSORY",
  "UNKNOWN",
]);

export const tcgConditionSchema = z.enum([
  "NM",
  "LP",
  "MP",
  "HP",
  "DMG",
  "SEALED",
  "UNKNOWN",
]);

export const gradingCompanySchema = z.enum([
  "PSA",
  "BGS",
  "CGC",
  "SGC",
  "TAG",
  "ACE",
  "OTHER",
]);

export const tcgOfferSchema = z.object({
  retailerSlug: nonEmpty,
  retailerName: nonEmpty,
  offerKey: nonEmpty,
  externalProductId: nonEmpty.nullable(),
  externalVariantId: nonEmpty.nullable(),
  sku: nonEmpty.nullable(),
  title: nonEmpty,
  collectibleDomain: collectibleDomainSchema.optional(),
  category: productCategorySchema,
  game: tcgGameSchema,
  cardName: nonEmpty.nullable(),
  setName: nonEmpty.nullable(),
  setCode: nonEmpty.nullable(),
  collectorNumber: nonEmpty.nullable(),
  language: nonEmpty.nullable(),
  finish: nonEmpty.nullable(),
  isGraded: z.boolean(),
  condition: tcgConditionSchema.nullable(),
  gradingCompany: gradingCompanySchema.nullable(),
  grade: nonEmpty.nullable(),
  certNumber: nonEmpty.nullable().optional(),
  series: nonEmpty.nullable().optional(),
  edition: nonEmpty.nullable().optional(),
  rarity: nonEmpty.nullable().optional(),
  artworkVariant: nonEmpty.nullable().optional(),
  isPromo: z.boolean().optional(),
  barcode: nonEmpty.nullable().optional(),
  availableQuantity: z.int().nonnegative().nullable().optional(),
  sport: nonEmpty.nullable().optional(),
  league: nonEmpty.nullable().optional(),
  playerName: nonEmpty.nullable().optional(),
  team: nonEmpty.nullable().optional(),
  releaseYear: z.int().min(1850).max(2100).nullable().optional(),
  parallelName: nonEmpty.nullable().optional(),
  serialNumbered: nonEmpty.nullable().optional(),
  isRookie: z.boolean().optional(),
  isAutograph: z.boolean().optional(),
  isMemorabilia: z.boolean().optional(),
  packCount: z.int().positive().nullable().optional(),
  cardsPerPack: z.int().positive().nullable().optional(),
  priceCents: cents,
  currency: z.string().regex(/^([A-Z]{3}|UNKNOWN)$/),
  shippingCents: cents.nullable(),
  inStock: z.boolean().nullable(),
  productUrl: httpUrl,
  variantUrl: httpUrl.nullable(),
  imageUrl: httpUrl.nullable(),
  extractedAt: z.iso.datetime({ offset: true }),
}).superRefine((offer, ctx) => {
  if (offer.isGraded) {
    if (offer.condition !== null) {
      ctx.addIssue({
        code: "custom",
        message: "Graded offer must not carry raw condition",
        path: ["condition"],
      });
    }
    if (!offer.gradingCompany || !offer.grade) {
      ctx.addIssue({
        code: "custom",
        message: "Graded offer requires gradingCompany and grade",
        path: ["gradingCompany"],
      });
    }
  } else if (offer.gradingCompany !== null || offer.grade !== null) {
    ctx.addIssue({
      code: "custom",
      message: "Ungraded offer must not carry gradingCompany or grade",
      path: ["gradingCompany"],
    });
  }
});
