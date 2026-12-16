import { change, percent } from "./math.js";
import type { benchmark, inventory } from "./evidence.js";

export type Snapshot = {
  db: Awaited<ReturnType<typeof import("./database.js").collectDatabase>>;
  code: ReturnType<typeof inventory>;
  offline: ReturnType<typeof benchmark>;
};

export function validateCounts(m:Record<string,number>) {
  if (!Object.values(m).every(n=>Number.isSafeInteger(n)&&n>=0) ||
    m.active!+m.inactive! !==m.listings || m.matched!+m.pending!+m.uncertain!+m.rejected! !==m.listings ||
    m.in_stock!+m.out_of_stock!+m.unknown_stock! !==m.listings || m.available!>Math.min(m.active!,m.in_stock!) ||
    m.available_matched!+m.available_pending!>m.available! || m.stocked_retailers!>m.retailers! ||
    m.succeeded!+m.failed!+m.cancelled!>m.jobs! || m.price_drops!>m.price_changes! ||
    m.listings!>m.all_listings! || m.stale_available!>m.available!) throw Error("Contradictory counts");
}

export function validateData({db,code}:Snapshot) {
  const m=db.metrics;
  validateCounts(m);
  if (!/^[a-f0-9]{40}$/.test(code.commit) || !/^[a-f0-9]{16}$/.test(db.source) ||
    !/^\d+$/.test(db.version) || new Date(db.measured).toISOString()!==db.measured) throw Error("Invalid provenance");
  for(const k of ["listings","items","variants","matched","available","pending","comparisons"] as const) {
    if(db.coverage.reduce((a,b)=>a+b[k],0)!==(k==="comparisons"?db.comparisons.groups:m[k]))
      throw Error("Category totals disagree");
  }
  for(const r of [...db.coverage,...db.segments]) {
    if(r.available>r.listings || r.matched+r.pending>r.listings || r.retailers>r.listings)
      throw Error("Invalid category");
  }
  if(db.platforms.reduce((a,b)=>a+b.registered,0)!==m.retailers ||
    db.platforms.reduce((a,b)=>a+b.inventory,0)!==m.stocked_retailers ||
    db.completed+db.partial>m.retailers!) throw Error("Invalid store totals");
  const c=db.comparisons;
  if(c.cards5>c.cards3 || c.cards3>c.cards2 || c.cards2>c.competingProducts || c.competingProducts>c.groups ||
    c.currencies.reduce((n,r)=>n+r.item.groups,0)!==c.groups) throw Error("Invalid comparisons");
}

function cell(value:unknown) {
  if(value==null) return "—";
  if(typeof value==="number" && Number.isFinite(value) && value>=0) return String(value);
  if(typeof value==="string" && /^[a-zA-Z0-9_ .+/-]{1,80}$/.test(value)) return value;
  throw Error("Unsafe table value");
}
function table(header:string,rows:unknown[][]) {
  return ["| "+header+" |","|"+header.split("|").map(()=>"---|").join(""),
    ...rows.map(row=>"| "+row.map(cell).join(" | ")+" |")].join("\n");
}
const vertical=(obj:object)=>table("Metric | Value",Object.entries(obj));
const details=(name:string,body:string)=>"<details><summary>"+name+"</summary>\n\n"+body+"\n\n</details>";
export function dashboard(s:Snapshot) {
  validateData(s);
  const {db:d,code,offline:b}=s, m=d.metrics,c=d.comparisons;
  const categories=(rows:typeof d.segments)=>table("Domain | Game | Category | Items | Variants | Listings | Stores | Available | Match | Pending | Groups",
    rows.map(r=>[r.domain,r.game,r.category,r.items,r.variants,r.listings,r.retailers,r.available,r.matched,r.pending,r.comparisons]));
  const {commit,dirty,...counts}=code;
  const blocks=[
    d.measured+" · PostgreSQL "+d.version+" · "+commit+(dirty?" + uncommitted changes":""),
    table("Stores | With inventory | Items | Variants | Listings | History | Comparisons",
      [[m.retailers,m.stocked_retailers,m.items,m.variants,m.listings,m.observations,c.groups]]),
    vertical({completed:d.completed,partial:d.partial,completionPct:percent(d.completed,m.retailers!),
      jobSuccessPct:percent(m.succeeded!,m.succeeded!+m.failed!),matchCoveragePct:percent(m.matched!,m.listings!),
      classificationPct:percent(m.listings!-m.missing_category!,m.listings!),
      competingProducts:c.competingProducts,cards2:c.cards2,cards3:c.cards3,cards5:c.cards5,maxStores:c.maxStores,
      canonicalGames:new Set(d.coverage.filter(r=>r.items).map(r=>r.game)).size,
      canonicalCombinations:d.coverage.filter(r=>r.items).length,observedCombinations:d.coverage.filter(r=>r.listings).length}),
    details("Scale, inventory, quality and history",vertical(m)),
    details("Storefronts",table("Platform | Registered | Stocked | Complete | Partial",
      d.platforms.map(r=>[r.platform??"UNKNOWN",r.registered,r.inventory,r.completed,r.partial]))),
    details("All catalog and listing combinations",categories(d.coverage)),
    details("Overlapping graded and promotional segments",categories(d.segments)),
    details("Schema, storage and scans",table("Table | Bytes | Index bytes",d.tables.map(t=>[t.name,t.bytes,t.indexes]))+
      "\n\n"+table("Index | Bytes | Scans",d.indexes.map(i=>[i.name,i.bytes,i.scans]))),
    details("Engineering inventory",vertical({...counts,tables:d.tables.length,indexes:d.indexes.length}))];
  for(const a of c.currencies){
    if(!/^[A-Z]{3}$/.test(a.currency)) throw Error("Unsafe currency");
    blocks.push(details(a.currency+" potential spreads and anonymous store scores",
      table("Basis | Groups | Mean cents | Median cents | Max cents | Mean potential % | Products at 10%+",
        [a.item,a.delivered].map((r,i)=>[i?"Delivered":"Item",r.groups,r.meanCents,r.medianCents,r.maxCents,r.meanPotentialPct,r.significantProducts]))+
      "\n\n"+table("Groups | Lowest including ties | Lowest %",a.competitiveness.map(r=>[r.comparisons,r.cheapest,r.lowestPct]))));
  }
  if(b){
    const {stages,improvements,...meta}=b;
    blocks.push(details("Offline benchmark · "+meta.date+" · "+meta.commit+(meta.dirty?" + edits":""),
      meta.platform+" / Node "+meta.node+" / peak process RSS "+meta.peakKiB+" KiB\n\n"+
      table("Phase | Unit | Before | After | Saved | Reduction % | Speedup",
        improvements.map(r=>[r.phase,r.unit,r.old,r.current,String(r.saved),r.reductionPct?.toString(),r.speedup]))+
      "\n\n"+table("Metric | Legacy initial | Legacy refresh | Optimized initial | Optimized refresh",
        Object.keys(stages[0]!).filter(k=>!["phase","query","transaction","listingWrite"].includes(k))
          .map(k=>[k,...stages.map(r=>r[k as keyof typeof r])]))+
      "\n\n"+table("Phase | Sample ms | n | p50 | p95 | p99",stages.flatMap(r=>
        (["query","transaction","listingWrite"] as const).map(k=>[r.phase,k,r[k].n,r[k].p50,r[k].p95,r[k].p99])))));
  }
  return blocks.join("\n\n");
}

export function growth(m:Record<string,number>,prior?:Record<string,number>){
  return prior?table("Metric | Previous | Current | Growth %",
    ["retailers","stocked_retailers","items","variants","listings","observations","matched","available","succeeded"]
      .map(k=>[k,prior[k],m[k],change(prior[k]!,m[k]!)?.toString()])):"First comparable capture.";
}
