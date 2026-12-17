import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DatabaseExecutor } from "../repositories/productRepository.js";
import type { Retailer } from "../repositories/retailerRepository.js";

export interface RetailerDirectoryEntry {
  sourceRowNumber: number | null;
  sourceFile: string;
  name: string;
  slug: string;
  normalizedDomain: string;
  homepageUrl: string;
  catalogUrl: string | null;
  exactProductUrl: string | null;
  feedUrl: string | null;
  feedNote: string | null;
}

export interface RetailerDirectoryParseResult {
  claimedTotal: number | null;
  rawRowCount: number;
  deduplicatedCount: number;
  duplicateCount: number;
  unknownCounts: {
    catalogUrl: number;
    exactProductUrl: number;
    feedUrl: number;
  };
  entries: RetailerDirectoryEntry[];
}

export interface RetailerImportReport extends RetailerDirectoryParseResult {
  persistedCount: number;
  retailers: Retailer[];
}

function cleanCell(cell: string): string {
  return cell.trim().replace(/^\*\*(.+)\*\*$/, "$1").trim();
}

function isUnknown(value: string): boolean {
  return !value || /^unknown$/i.test(value);
}

function parseHttpUrl(value: string): string | null {
  if (isUnknown(value)) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function extractFeedUrl(feedNote: string, homepageUrl: string): string | null {
  if (isUnknown(feedNote)) return null;

  const fullUrlMatch = feedNote.match(/https?:\/\/[^\s)`]+/i);
  if (fullUrlMatch) {
    return parseHttpUrl(fullUrlMatch[0]);
  }

  const relMatch = feedNote.match(/`(\/[^`\s]+)`/) ?? feedNote.match(/\((\/[^)\s]+)\)/);
  if (relMatch?.[1]) {
    try {
      return new URL(relMatch[1], homepageUrl).href;
    } catch {
      return null;
    }
  }
  return null;
}

export function normalizeDomain(urlString: string): string {
  const url = new URL(urlString);
  return url.hostname.trim().toLowerCase().replace(/^www\./, "");
}

export function toRetailerSlug(name: string, fallbackDomain?: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  if (base && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(base)) return base;
  if (fallbackDomain) {
    const domSlug = fallbackDomain.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (domSlug) return domSlug;
  }
  throw new Error(`Cannot derive valid slug for retailer "${name}"`);
}

function mergeEntry(
  existing: RetailerDirectoryEntry,
  incoming: RetailerDirectoryEntry,
): RetailerDirectoryEntry {
  return {
    ...existing,
    catalogUrl: existing.catalogUrl ?? incoming.catalogUrl,
    exactProductUrl: existing.exactProductUrl ?? incoming.exactProductUrl,
    feedUrl: existing.feedUrl ?? incoming.feedUrl,
    feedNote: existing.feedNote ?? incoming.feedNote,
  };
}

function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return null;
  const cells = trimmed.slice(1, -1).split("|").map(cell => cell.trim());
  return cells;
}

export function parseRetailerDirectoryMarkdown(
  markdown: string,
  sourceFile = "retailer_source.md",
): { claimedTotal: number | null; rows: RetailerDirectoryEntry[] } {
  const claimedMatch = markdown.match(/Total Unique Independent TCG Retailers:\*?\*?\s*(\d+)/i);
  const claimedTotal = claimedMatch?.[1] ? Number(claimedMatch[1]) : null;

  const rows: RetailerDirectoryEntry[] = [];
  const lines = markdown.split(/\r?\n/);

  for (const line of lines) {
    const cells = splitTableRow(line);
    if (!cells || cells.length < 6) continue;

    const firstCell = cleanCell(cells[0] ?? "");
    if (!/^\d+$/.test(firstCell)) continue;

    const name = cleanCell(cells[1] ?? "");
    const homepageUrl = parseHttpUrl(cleanCell(cells[2] ?? ""));
    if (!name || !homepageUrl) continue;

    const catalogUrl = parseHttpUrl(cleanCell(cells[3] ?? ""));
    const exactProductUrl = parseHttpUrl(cleanCell(cells[4] ?? ""));
    const rawFeedCell = cleanCell(cells[5] ?? "");
    const feedNote = isUnknown(rawFeedCell) ? null : rawFeedCell;
    const feedUrl = feedNote ? extractFeedUrl(feedNote, homepageUrl) : null;
    const normalizedDomain = normalizeDomain(homepageUrl);
    const slug = toRetailerSlug(name, normalizedDomain);

    rows.push({
      sourceRowNumber: Number(firstCell),
      sourceFile,
      name,
      slug,
      normalizedDomain,
      homepageUrl,
      catalogUrl,
      exactProductUrl,
      feedUrl,
      feedNote,
    });
  }

  return { claimedTotal, rows };
}

export function discoverRetailerBatchFiles(docsDir: string): string[] {
  if (!existsSync(docsDir)) return [];
  return readdirSync(docsDir)
    .filter(file => /^retailer.*\.md$/i.test(file))
    .sort()
    .map(file => path.join(docsDir, file));
}

export function loadRetailerDirectory(filePaths: readonly string[]): RetailerDirectoryParseResult {
  let claimedTotal: number | null = null;
  let rawRowCount = 0;
  const byDomain = new Map<string, RetailerDirectoryEntry>();
  const usedSlugs = new Set<string>();

  for (const filePath of filePaths) {
    const content = readFileSync(filePath, "utf8");
    const parsed = parseRetailerDirectoryMarkdown(content, path.basename(filePath));
    if (claimedTotal === null && parsed.claimedTotal !== null) {
      claimedTotal = parsed.claimedTotal;
    }

    for (const entry of parsed.rows) {
      rawRowCount++;
      const existing = byDomain.get(entry.normalizedDomain);
      if (existing) {
        byDomain.set(entry.normalizedDomain, mergeEntry(existing, entry));
        continue;
      }

      let uniqueSlug = entry.slug;
      if (usedSlugs.has(uniqueSlug)) {
        uniqueSlug = toRetailerSlug(entry.normalizedDomain);
      }
      usedSlugs.add(uniqueSlug);
      byDomain.set(entry.normalizedDomain, { ...entry, slug: uniqueSlug });
    }
  }

  const entries = [...byDomain.values()];
  return {
    claimedTotal,
    rawRowCount,
    deduplicatedCount: entries.length,
    duplicateCount: rawRowCount - entries.length,
    unknownCounts: {
      catalogUrl: entries.filter(e => e.catalogUrl === null).length,
      exactProductUrl: entries.filter(e => e.exactProductUrl === null).length,
      feedUrl: entries.filter(e => e.feedUrl === null).length,
    },
    entries,
  };
}

export function writeRetailerRegistrySnapshot(
  outputPath: string,
  parsed: RetailerDirectoryParseResult,
): void {
  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, JSON.stringify(parsed, null, 2) + "\n", "utf8");
}

export async function importRetailerDirectoryToDb(
  filePaths: readonly string[],
  client?: DatabaseExecutor,
): Promise<RetailerImportReport> {
  const { getOrCreateRetailer } = await import("../repositories/retailerRepository.js");
  const parsed = loadRetailerDirectory(filePaths);
  const retailers: Retailer[] = [];
  for (const entry of parsed.entries) {
    const saved = await getOrCreateRetailer(
      {
        name: entry.name,
        slug: entry.slug,
        baseUrl: new URL(entry.homepageUrl).origin,
        isActive: true,
      },
      client,
    );
    retailers.push(saved);
  }
  return {
    ...parsed,
    persistedCount: retailers.length,
    retailers,
  };
}
