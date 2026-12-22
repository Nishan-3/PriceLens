/**
 * Bounded verification of candidate retailer domains (read-only; writes only a local JSONL report).
 *
 *   node --import tsx src/scripts/verifyRetailerCandidates.ts <candidates.csv> [--out file.jsonl]
 *        [--execute --confirm-no-active-rollout] [--limit N]
 *
 * CSV columns: domain,name,source[,platform_hint]. platform_hint SHOPIFY uses meta.json + products.json;
 * anything else detects the platform from the home page and probes one existing-adapter endpoint. Without --execute it only prints the plan (no network).
 * --execute also requires --confirm-no-active-rollout: this host shares its egress IP with production
 * refresh, so probes must not run during a rollout observation window. One candidate at a time,
 * at most 3 requests each (robots.txt, /meta.json, /products.json?limit=1), no retries, robots.txt
 * respected, and the run halts on the first rate-limit or anti-bot response. Never contacts merchants.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { PoliteHttpClient } from "../ingestion/tcgHttpClient.js";
import { normalizeCandidateDomain, verifyCandidates, type CandidateInput } from "../ingestion/retailerCandidateVerifier.js";

const args = process.argv.slice(2);
const VALUE_FLAGS = new Set(["--out", "--limit"]);
const file = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.has(args[i - 1] ?? ""));
const flag = (n: string) => args.includes(n);
const value = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
if (!file) {
  console.error("usage: verifyRetailerCandidates.ts <candidates.csv> [--out f.jsonl] [--execute --confirm-no-active-rollout] [--limit N]");
  process.exit(1);
}

function parseCsvLine(line: string): string[] {
  const out: string[] = []; let cur = ""; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c;
  }
  out.push(cur);
  return out;
}

const lines = readFileSync(file, "utf8").split(/\r?\n/).filter(l => l.trim() !== "");
const header = parseCsvLine(lines[0]!).map(h => h.trim().toLowerCase());
const di = header.indexOf("domain"), ni = header.indexOf("name"), si = header.indexOf("source"), pi = header.indexOf("platform_hint");
if (di < 0) { console.error("CSV needs a 'domain' column"); process.exit(1); }
const seen = new Set<string>();
let inputs: CandidateInput[] = [];
for (const l of lines.slice(1)) {
  const cols = parseCsvLine(l);
  const domain = normalizeCandidateDomain(cols[di] ?? "") ?? (cols[di] ?? "").trim();
  if (!domain || seen.has(domain)) continue;
  seen.add(domain);
  inputs.push({
    domain,
    name: (ni >= 0 ? cols[ni] : "")?.trim() || domain,
    source: (si >= 0 ? cols[si] : "")?.trim() || "",
    platformHint: (pi >= 0 ? cols[pi] : "")?.trim() || "",
  });
}
const limit = Number(value("--limit") ?? "0");
if (limit > 0) inputs = inputs.slice(0, limit);

if (!flag("--execute")) {
  console.log(JSON.stringify({ mode: "plan", candidates: inputs.length, maxRequests: inputs.length * 3, sample: inputs.slice(0, 5) }, null, 2));
  process.exit(0);
}
if (!flag("--confirm-no-active-rollout")) {
  console.error("Refusing network probes without --confirm-no-active-rollout (shared egress IP with production refresh).");
  process.exit(2);
}

const http = new PoliteHttpClient({ minHostDelayMs: 2_000, maxRetries: 0 });
const { results, halted } = await verifyCandidates(http, inputs);
const out = value("--out") ?? `retailer-candidates-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`;
writeFileSync(out, results.map(r => JSON.stringify(r)).join("\n") + "\n", { mode: 0o600 });
const counts: Record<string, number> = {};
for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
console.log(JSON.stringify({ mode: "execute", verified: results.length, of: inputs.length, halted, counts, out }, null, 2));
if (halted) process.exitCode = 3;
