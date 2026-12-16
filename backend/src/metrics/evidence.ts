import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { z } from "zod";
import { percent, percentiles, ratio, reduction } from "./math.js";

const count = z.number().int().nonnegative();
const times = z.array(z.number().finite().nonnegative());
const schema = z.object({
  date:z.string().datetime(), commit:z.string().regex(/^[a-f0-9]{40}$/), dirty:z.boolean(),
  node:z.string().regex(/^v[0-9.]+$/),platform:z.string().regex(/^[a-z0-9]+$/),peakKiB:count,
  runs:z.array(z.object({
    label:z.enum(["LEGACY_INITIAL","LEGACY_REFRESH","OPTIMIZED_INITIAL","OPTIMIZED_REFRESH"]),
    products:count,extracted:count,unique:count,refreshed:count,estimated:count,listings:count,
    history:count,calls:count,elapsedMs:count,deadlocks:count,maxBusy:count,
    http:z.object({requestsSent:count,responses2xx:count,responses304:count,bytesDownloaded:count,retriesCount:count}),
    samples:z.object({query:times,transaction:times,listingWrite:times})
  })).length(4)
});

export function summarize(input: unknown) {
  const {runs,...meta}=schema.parse(input);
  const stages=runs.map((r,i)=>{
    const h=r.http, n=h.requestsSent, ok=h.responses2xx+h.responses304;
    const handled=r.unique+r.refreshed;
    const writes=r.history-(i%2 ? runs[i-1]!.history : 0);
    if (r.label!==schema.shape.runs.element.shape.label.options[i] || r.unique>r.extracted ||
      handled!==r.listings || r.calls!==r.samples.query.length || ok>n || writes<0 ||
      writes>handled || r.listings!==runs[0]!.listings) throw Error("Inconsistent benchmark");
    const batchMs=r.samples.listingWrite.reduce((a,b)=>a+b,0);
    return {phase:r.label,ms:r.elapsedMs,products:r.products,extracted:r.extracted,unique:r.unique,
      revalidated:r.refreshed,handled,writes,requests:n,http304:h.responses304,bytes:h.bytesDownloaded,
      avgBytes:ratio(h.bytesDownloaded,n),successPct:percent(ok,n),failurePct:percent(n-ok,n),
      retryPct:percent(h.retriesCount,n),conditionalHitPct:percent(h.responses304,n),
      productsSec:ratio(1000*r.products,r.elapsedMs),offersSec:ratio(1000*r.extracted,r.elapsedMs),
      perRequest:ratio(r.extracted,n),uniquePer100:percent(r.unique,n),duplicates:r.extracted-r.unique,
      reusedPct:percent(r.refreshed,handled),estimatedSQL:r.estimated,calls:r.calls,
      callsPer1000:ratio(r.calls*1000,handled),estimatedPer1000:ratio(r.estimated*1000,handled),
      deadlocks:r.deadlocks,maxBusy:r.maxBusy,initialListingsPerWriteSecond:i%2?null:ratio(handled*1000,batchMs),
      query:percentiles(r.samples.query),transaction:percentiles(r.samples.transaction),
      listingWrite:percentiles(r.samples.listingWrite)};
  });
  const improvements = [0,1].flatMap(i=>{
    const a=stages[i]!, b=stages[i+2]!;
    return (["ms","requests","calls","estimatedSQL","writes","bytes"] as const).map(unit=>({
      phase:i?"Refresh":"Initial",unit,old:a[unit],current:b[unit],saved:a[unit]-b[unit],
      reductionPct:reduction(a[unit],b[unit]),speedup:unit==="ms"?ratio(a.ms,b.ms):null
    }));
  });
  return {...meta,stages,improvements};
}

export function benchmark() {
  const folder=".metrics/benchmarks";
  const last=existsSync(folder)?readdirSync(folder).filter(f=>f.endsWith(".json")).sort().at(-1):null;
  return last?summarize(JSON.parse(readFileSync(folder+"/"+last,"utf8"))):null;
}

export function inventory() {
  const files=(dir:string,pattern:RegExp)=>readdirSync(dir).filter(f=>pattern.test(f));
  const read=(path:string)=>readFileSync(path,"utf8");
  const git=(...args:string[])=>execFileSync("git",args,{encoding:"utf8"}).trim();
  const scripts=files("src/scripts",/^test.*\.ts$/);
  const sql=files("tests/database",/\.sql$/);
  const integration=scripts.filter(s=>/Repository|Database|Persistence|Integration|Api/.test(s));
  const lines=(names:string[])=>names.map(s=>read("src/scripts/"+s)).join("\n");
  const labels=(source:string)=>source.split("\n").filter(s=>/^\s*(?:test\(|(?:await )?(?:pass|check|runTest)\(["'`]|RAISE NOTICE 'PASS|console.log\(["'`]PASS)/i.test(s));
  const dbLabels=labels(lines(integration)+"\n"+sql.map(s=>read("tests/database/"+s)).join("\n"));
  const cases=[...dbLabels,...labels(lines(scripts.filter(s=>!integration.includes(s))))];
  const routes=files("src/routes",/\.ts$/).map(f=>read("src/routes/"+f)).join("\n");
  return {commit:git("rev-parse","HEAD"),dirty:!!git("status","--porcelain"),
    repositories:files("src/repositories",/Repository\.ts$/).length,
    services:files("src/services",/\.ts$/).length,adapters:files("src/ingestion",/Adapter\.ts$/).length,
    routes:(routes.match(/\.\s*(get|post|put|patch|delete)\(/g)??[]).length,
    health:read("src/app.ts").includes('app.get("/health"')?1:0,
    migrations:files("migrations",/\.sql$/).length,workflows:files("../.github/workflows",/\.ya?ml$/).length,
    scripts:scripts.length,sqlSuites:sql.length,integrationSuites:integration.length+sql.length,
    namedCases:cases.length,integrationCases:dbLabels.length,
    concurrency:cases.filter(s=>/concurr|parallel|claim|race\b/i.test(s)).length,
    transaction:cases.filter(s=>/rollback|transaction|savepoint/i.test(s)).length,
    integrity:cases.filter(s=>/duplicate|foreign key|constraint|integrity/i.test(s)).length,
    regression:cases.filter(s=>/regression/i.test(s)).length};
}
