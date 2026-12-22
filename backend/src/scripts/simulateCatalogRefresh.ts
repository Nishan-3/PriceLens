/**
 * Offline simulation of refresh strategies over the collection evidence extracted read-only from
 * production (extractCoverageFixture.ts). No database, no network. SIMULATION ONLY: results show how
 * the strategies use a fixed request budget on previously observed inventory; they are not live
 * performance, and observed offers are not a guarantee of future catalog completeness.
 *
 * Strategies (cumulative):
 *   A  P0: retailer order by refresh time, collections by wait x size, every collection every 24 h.
 *   A+D Deadline ordering only (attribution).
 *   B  A + coverage plan (greedy; redundant collections revalidated every 72 h).
 *   C  B + deadline-aware retailer and collection ordering with per-collection lead.
 *   D  C + verified in-stock feeds each interval, full collections reconciled every 72 h.
 *
 * Model: 5-minute ticks for 7 days from the snapshot state (listing ages, collection pass starts).
 * Each tick has a global page budget (capacity / 12); retailers are taken in strategy order, one job
 * each, at most 15 pages per job. A fetched page refreshes every offer on it at that tick. No 429s,
 * failures or membership drift are simulated (except the explicit membership-change probe).
 *
 * Usage: node --import tsx src/scripts/simulateCatalogRefresh.ts <fixture.json> <out.json> [capacities]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { planCollectionCoverage } from "../ingestion/collectionCoverage.js";
import { orderDueByDeadline, subfeedLeadMs } from "../services/refreshPriority.js";
import { evidenceOf, fromB64Int32, fromB64Uint16, fromB64Uint8, type Fixture } from "./benchmarkCollectionCoverage.js";

const TICK_MIN = 5;
const TICKS_PER_H = 60 / TICK_MIN;
const DAY = 24 * TICKS_PER_H;
const HORIZON = 7 * DAY;
const PAGES_PER_JOB = 15;
const STEADY_FROM = 3 * DAY;
const DUP_AGE = 12 * TICKS_PER_H;
const EXPIRING = 6 * TICKS_PER_H;
const REVALIDATE = 72 * TICKS_PER_H;
const FAIRNESS_EVERY = Number(process.env.SIM_FAIRNESS_EVERY ?? 2);
const RECONCILE = 72 * TICKS_PER_H;

type Strategy = "A" | "A+DEADLINE" | "B" | "C" | "D";
type Decision = "REFRESH" | "DEFER_REDUNDANT" | "RECONCILE" | "REFRESH_IN_STOCK";

interface SimCollection {
  id: string; r: number; pages: Int32Array[]; products: number; unavailable: boolean;
  anchor: number; inProgress: boolean; nextPage: number; leadTicks: number; decision: Decision;
}

function load(fixturePath: string) {
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as Fixture;
  const offsets: number[] = [];
  let K = 0;
  for (const r of fixture.retailers) { offsets.push(K); K += r.keyCount; }
  const cls = new Uint8Array(K);      // 0..3 = inStock | comparable<<1 for active listings; 4 = no active listing
  const initAge = new Float64Array(K); // hours, Infinity when never checked
  const retailerOf = new Uint16Array(K);
  fixture.retailers.forEach((r, ri) => {
    const attrs = fromB64Uint8(r.attrs);
    const ages = fromB64Uint16(r.ageHours);
    for (let i = 0; i < r.keyCount; i++) {
      const g = offsets[ri]! + i;
      const a = attrs[i]!;
      cls[g] = (a & 4) === 0 ? 4 : (a & 1) | (a & 2);
      initAge[g] = ages[i] === 65535 ? Number.POSITIVE_INFINITY : ages[i]!;
      retailerOf[g] = ri;
    }
  });
  return { fixture, offsets, K, cls, initAge, retailerOf };
}

function plans(fixture: Fixture, preferInStock: boolean): Map<string, Decision> {
  const out = new Map<string, Decision>();
  for (const r of fixture.retailers) {
    const { evidence, stockOf } = evidenceOf(r);
    const plan = planCollectionCoverage(evidence, { algorithm: "GREEDY_PER_PAGE", preferInStock, stockOf });
    for (const e of plan.entries) out.set(e.id, e.decision);
  }
  return out;
}

interface Result {
  strategy: Strategy; capacityPerHour: number;
  pagesFetched: number; pagesPerDay: number;
  freshnessSteady: { all: number; inStock: number; comparable: number; outOfStock: number };
  freshnessEnd: number;
  deadlineMissesSteady: number; peakExpiriesPerHourSteady: number; expiryCvSteady: number;
  observations: number; duplicateObservations: number; usefulRefreshesPerPage: number;
  keysNotRefreshedIn72hAtEnd: number; keysNeverRefreshed: number;
  worstRetailerFreshnessSteady: { slug: string; freshness: number };
  retailerFreshnessSteady: Record<string, number>;
  maxCollectionWaitHours: number;
  maxWaitCollection: string;
  collectionWaitP95Hours: number;
  membershipChangeDetectionHours: number | null;
  wallMs: number;
}

function simulate(data: ReturnType<typeof load>, strategy: Strategy, capacityPerHour: number,
  decisions: Map<string, Decision> | null): Result {
  const t0 = Date.now();
  const { fixture, offsets, K, cls, initAge, retailerOf } = data;
  const R = fixture.retailers.length;
  const deadlineMode = strategy === "C" || strategy === "D" || strategy === "A+DEADLINE";
  // Key state.
  const expiry = new Int32Array(K).fill(-1);     // tick at which the key goes stale (exclusive), -1 stale
  const lastSeen = new Int32Array(K).fill(-1_000_000);
  const bucket = new Int32Array((HORIZON + DAY + 2) * R * 5);
  const bIdx = (t: number, r: number, c: number) => (t * R + r) * 5 + c;
  const fresh = new Int32Array(R * 5);
  const total = new Int32Array(R * 5);
  for (let g = 0; g < K; g++) {
    const r = retailerOf[g]!; const c = cls[g]!;
    total[r * 5 + c] = total[r * 5 + c]! + 1;
    const age = initAge[g]!;
    if (age < 24) {
      const e = Math.max(1, Math.round((24 - age) * TICKS_PER_H));
      expiry[g] = e; lastSeen[g] = -Math.round(age * TICKS_PER_H);
      bucket[bIdx(e, r, c)] = bucket[bIdx(e, r, c)]! + 1; fresh[r * 5 + c] = fresh[r * 5 + c]! + 1;
    }
  }
  // Collections.
  const cols: SimCollection[] = [];
  fixture.retailers.forEach((r, ri) => r.collections.forEach(c => {
    const pages = c.pages.map(fromB64Int32).map(p => p.map(i => i + offsets[ri]!) as Int32Array);
    cols.push({
      id: c.id, r: ri, pages: pages.length > 0 ? pages : [new Int32Array(0)],
      products: Math.max(1, Math.min(25_000, c.reported ?? pages.length * 250)),
      unavailable: c.unavailable,
      anchor: c.complete && c.anchorAgeHours !== null ? -Math.round(c.anchorAgeHours * TICKS_PER_H) : Number.NEGATIVE_INFINITY,
      inProgress: !c.complete, nextPage: 0,
      leadTicks: deadlineMode ? Math.round(subfeedLeadMs(c.id, 30, 150) / 60_000 / TICK_MIN) : 0,
      decision: decisions?.get(c.id) ?? "REFRESH",
    });
  }));
  const colsByRetailer: SimCollection[][] = Array.from({ length: R }, () => []);
  for (const c of cols) if (!c.unavailable) colsByRetailer[c.r]!.push(c);
  const dueAt = (c: SimCollection): number => {
    if (c.inProgress) return Number.NEGATIVE_INFINITY;
    let d = c.anchor + DAY - c.leadTicks;
    if (c.decision === "DEFER_REDUNDANT") d = Math.max(d, c.anchor + REVALIDATE);
    if (c.decision === "RECONCILE") d = Math.max(d, c.anchor + RECONCILE);
    return d;
  };
  const dueSince = new Map<SimCollection, number>();
  let maxWait = 0;
  let maxWaitCol = "";
  const waits: number[] = [];
  // Retailer state (P0 ordering inputs).
  const nextRefresh = new Float64Array(R).fill(Number.NEGATIVE_INFINITY);
  const lastRefreshed = new Float64Array(R).fill(Number.NEGATIVE_INFINITY);
  // Membership-change probe: the largest deferred collection gets new products at hour 30.
  const probeCol = cols.filter(c => c.decision === "DEFER_REDUNDANT" && !c.unavailable)
    .sort((a, b) => b.pages.length - a.pages.length)[0]
    ?? cols.filter(c => !c.unavailable).sort((a, b) => b.pages.length - a.pages.length)[0]!;
  const PROBE_AT = 30 * TICKS_PER_H;
  let probeDetected: number | null = null;

  let pages = 0; let observations = 0; let dup = 0; let useful = 0; let missesSteady = 0;
  const hourlyExpiries: number[] = [];
  let hourAcc = 0;
  const steadyFresh = { all: 0, inStock: 0, comparable: 0, outOfStock: 0, n: 0 };
  const retailerFreshAcc = new Float64Array(R);
  const budgetPerTick = capacityPerHour / TICKS_PER_H;
  let carry = 0;

  const observePage = (page: Int32Array, t: number) => {
    pages++;
    for (let i = 0; i < page.length; i++) {
      const g = page[i]!; const r = retailerOf[g]!; const c = cls[g]!;
      observations++;
      const age = t - lastSeen[g]!;
      if (age < DUP_AGE) dup++; else useful++;
      const e = expiry[g]!;
      if (e > t) bucket[bIdx(e, r, c)] = bucket[bIdx(e, r, c)]! - 1; else fresh[r * 5 + c] = fresh[r * 5 + c]! + 1;
      const ne = t + DAY;
      expiry[g] = ne; lastSeen[g] = t; bucket[bIdx(ne, r, c)] = bucket[bIdx(ne, r, c)]! + 1;
    }
  };
  const pressure = (r: number, t: number) => {
    let stale = 0, staleIn = 0, staleCmp = 0, expiring = 0;
    for (let c = 0; c < 4; c++) {
      const s = total[r * 5 + c]! - fresh[r * 5 + c]!;
      stale += s; if (c & 1) staleIn += s; if ((c & 1) && (c & 2)) staleCmp += s;
      for (let k = t + 1; k <= Math.min(HORIZON + DAY, t + EXPIRING); k++) expiring += bucket[bIdx(k, r, c)]!;
    }
    let all = 0;
    for (let c = 0; c < 4; c++) all += total[r * 5 + c]!;
    return { retailerId: String(r), staleListings: stale, staleInStock: staleIn, expiringSoon: expiring, staleComparable: staleCmp, totalListings: all };
  };

  for (let t = 0; t < HORIZON; t++) {
    // 1. Expiries at this tick.
    let expNow = 0;
    for (let r = 0; r < R; r++) for (let c = 0; c < 5; c++) {
      const n = bucket[bIdx(t, r, c)]!;
      if (n) { fresh[r * 5 + c] = fresh[r * 5 + c]! - n; if (c < 4) expNow += n; }
    }
    if (t >= STEADY_FROM) missesSteady += expNow;
    hourAcc += expNow;
    if ((t + 1) % TICKS_PER_H === 0) { if (t >= STEADY_FROM) hourlyExpiries.push(hourAcc); hourAcc = 0; }
    // 2. Due collections per retailer.
    const dueByR: SimCollection[][] = colsByRetailer.map(list => list.filter(c => {
      const d = dueAt(c);
      if (d > t) return false;
      // A pass under way is not waiting to start; only new passes (and passes resumed from the
      // snapshot, which have waited since the start) count towards collection wait.
      const resumedFromSnapshot = c.inProgress && !Number.isFinite(c.anchor);
      if (!dueSince.has(c) && (!c.inProgress || resumedFromSnapshot)) dueSince.set(c, Math.max(d, 0));
      return true;
    }));
    const dueRetailers = dueByR.map((l, r) => (l.length > 0 && nextRefresh[r]! <= t ? r : -1)).filter(r => r >= 0);
    // 3. Retailer order.
    let order: number[];
    if (deadlineMode) {
      order = orderDueByDeadline(
        dueRetailers.map(r => ({ retailerId: String(r) })),
        id => pressure(Number(id), t),
        () => ({ consecutiveFailures: 0, rateLimitStrikes: 0 }),
        id => (Number.isFinite(nextRefresh[Number(id)]!) ? new Date(nextRefresh[Number(id)]! * TICK_MIN * 60_000) : null),
        { fairnessEvery: FAIRNESS_EVERY, rotation: t },
      ).map(e => Number(e.retailerId));
    } else {
      const staleIn = (r: number) => total[r * 5 + 1]! + total[r * 5 + 3]! - fresh[r * 5 + 1]! - fresh[r * 5 + 3]!;
      order = [...dueRetailers].sort((a, b) => {
        const oa = nextRefresh[a]! <= t - DAY ? 0 : 1; const ob = nextRefresh[b]! <= t - DAY ? 0 : 1;
        if (oa !== ob) return oa - ob;
        const ha = Math.floor(nextRefresh[a]! / TICKS_PER_H); const hb = Math.floor(nextRefresh[b]! / TICKS_PER_H);
        if (ha !== hb) return ha - hb;
        if (lastRefreshed[a] !== lastRefreshed[b]) return lastRefreshed[a]! - lastRefreshed[b]!;
        return staleIn(b) - staleIn(a);
      });
    }
    // 4. Jobs within the tick budget.
    carry += budgetPerTick;
    for (const r of order) {
      if (carry < 1) break;
      const due = dueByR[r]!;
      const ordered = due.map(c => ({ c, d: dueAt(c) })).sort((x, y) => {
        const mx = x.c.inProgress ? 0 : 1; const my = y.c.inProgress ? 0 : 1;
        if (mx !== my) return mx - my;
        if (deadlineMode) return (x.d - y.d) || (y.c.products - x.c.products);
        const wx = (Math.min(7 * DAY, t - Math.max(x.d, -7 * DAY)) + 1) * x.c.products;
        const wy = (Math.min(7 * DAY, t - Math.max(y.d, -7 * DAY)) + 1) * y.c.products;
        return wy - wx;
      });
      let jobPages = 0;
      for (const { c } of ordered) {
        while (jobPages < PAGES_PER_JOB && carry >= 1) {
          // Wait = time from becoming due to the first page actually fetched (new or resumed pass).
          if (dueSince.has(c)) {
            const waited = (t - dueSince.get(c)!) / TICKS_PER_H;
            if (t >= STEADY_FROM) waits.push(waited);
            if (waited > maxWait) { maxWait = waited; maxWaitCol = `${fixture.retailers[c.r]!.slug}/${c.id}@${(t / TICKS_PER_H).toFixed(1)}h`; }
            dueSince.delete(c);
          }
          if (!c.inProgress) { c.inProgress = true; c.nextPage = 0; c.anchor = t; }
          else if (!Number.isFinite(c.anchor)) c.anchor = t; // a pass resumed from the snapshot
          if (c === probeCol && c.nextPage === 0 && t >= PROBE_AT && probeDetected === null) probeDetected = (t - PROBE_AT) / TICKS_PER_H;
          observePage(c.pages[c.nextPage]!, t);
          jobPages++; carry -= 1; c.nextPage++;
          if (c.nextPage >= c.pages.length) { c.inProgress = false; break; }
        }
        if (jobPages >= PAGES_PER_JOB || carry < 1) break;
      }
      const stillDue = dueByR[r]!.some(c => c.inProgress || dueAt(c) <= t);
      if (stillDue) nextRefresh[r] = t + 1;
      else {
        lastRefreshed[r] = t;
        nextRefresh[r] = Math.min(...colsByRetailer[r]!.map(dueAt));
      }
    }
    if (carry > budgetPerTick) carry = budgetPerTick; // unused budget does not accumulate
    // 5. Freshness sample (hourly, steady state).
    if (t >= STEADY_FROM && t % TICKS_PER_H === 0) {
      let fa = 0, ta = 0, fi = 0, ti = 0, fc = 0, tc = 0, fo = 0, to = 0;
      for (let r = 0; r < R; r++) {
        let fr = 0, tr = 0;
        for (let c = 0; c < 4; c++) {
          const f = fresh[r * 5 + c]!; const n = total[r * 5 + c]!;
          fa += f; ta += n; fr += f; tr += n;
          if (c & 1) { fi += f; ti += n; } else { fo += f; to += n; }
          if ((c & 1) && (c & 2)) { fc += f; tc += n; }
        }
        retailerFreshAcc[r] = retailerFreshAcc[r]! + (tr > 0 ? fr / tr : 1);
      }
      steadyFresh.all += fa / ta; steadyFresh.inStock += fi / ti; steadyFresh.comparable += fc / Math.max(1, tc);
      steadyFresh.outOfStock += fo / Math.max(1, to); steadyFresh.n++;
    }
  }
  let freshEnd = 0, totalActive = 0, notIn72 = 0, never = 0;
  for (let g = 0; g < K; g++) {
    if (cls[g] === 4) continue;
    totalActive++;
    if (expiry[g]! > HORIZON) freshEnd++;
    if (HORIZON - lastSeen[g]! > 72 * TICKS_PER_H) notIn72++;
    if (lastSeen[g]! < 0) never++;
  }
  const mean = hourlyExpiries.reduce((a, b) => a + b, 0) / Math.max(1, hourlyExpiries.length);
  const sd = Math.sqrt(hourlyExpiries.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, hourlyExpiries.length));
  let worst = { slug: "", freshness: 2 };
  for (let r = 0; r < R; r++) {
    const f = retailerFreshAcc[r]! / Math.max(1, steadyFresh.n);
    if (f < worst.freshness) worst = { slug: fixture.retailers[r]!.slug, freshness: +f.toFixed(4) };
  }
  const n = Math.max(1, steadyFresh.n);
  return {
    strategy, capacityPerHour,
    pagesFetched: pages, pagesPerDay: Math.round(pages / 7),
    freshnessSteady: {
      all: +(steadyFresh.all / n).toFixed(4), inStock: +(steadyFresh.inStock / n).toFixed(4),
      comparable: +(steadyFresh.comparable / n).toFixed(4), outOfStock: +(steadyFresh.outOfStock / n).toFixed(4),
    },
    freshnessEnd: +(freshEnd / totalActive).toFixed(4),
    deadlineMissesSteady: missesSteady,
    peakExpiriesPerHourSteady: Math.max(0, ...hourlyExpiries),
    expiryCvSteady: +(mean > 0 ? sd / mean : 0).toFixed(3),
    observations, duplicateObservations: dup, usefulRefreshesPerPage: +(useful / Math.max(1, pages)).toFixed(1),
    keysNotRefreshedIn72hAtEnd: notIn72, keysNeverRefreshed: never,
    worstRetailerFreshnessSteady: worst,
    retailerFreshnessSteady: Object.fromEntries(fixture.retailers.map((rr, r) => [rr.slug, +(retailerFreshAcc[r]! / n).toFixed(4)])),
    maxCollectionWaitHours: +maxWait.toFixed(1),
    maxWaitCollection: maxWaitCol,
    collectionWaitP95Hours: +([...waits].sort((a, b) => a - b)[Math.floor(waits.length * 0.95)] ?? 0).toFixed(2),
    membershipChangeDetectionHours: probeDetected === null ? null : +probeDetected.toFixed(1),
    wallMs: Date.now() - t0,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [fixturePath, outPath, capArg] = process.argv.slice(2);
  if (!fixturePath || !outPath) throw new Error("usage: simulateCatalogRefresh.ts <fixture.json> <out.json> [cap1,cap2]");
  const capacities = (capArg ?? "200,300,450").split(",").map(Number);
  const data = load(fixturePath);
  const coverage = plans(data.fixture, false);
  const coverageInStock = plans(data.fixture, true);
  const results: Result[] = [];
  for (const cap of capacities) {
    for (const s of ["A", "A+DEADLINE", "B", "C", "D"] as Strategy[]) {
      const decisions = s === "A" || s === "A+DEADLINE" ? null : s === "D" ? coverageInStock : coverage;
      const res = simulate(data, s, cap, decisions);
      results.push(res);
      process.stderr.write(`${s} @${cap}/h: pages/day ${res.pagesPerDay}, fresh ${res.freshnessSteady.all}, misses ${res.deadlineMissesSteady}, ${res.wallMs} ms\n`);
    }
  }
  writeFileSync(outPath, JSON.stringify({
    kind: "SIMULATION (offline; not live performance)",
    snapshotAt: data.fixture.snapshotAt, keys: data.K, tickMinutes: TICK_MIN, horizonDays: 7, steadyFromDay: 3,
    pagesPerJob: PAGES_PER_JOB, revalidateHours: 72, reconcileHours: 72, results,
  }, null, 1));
}
