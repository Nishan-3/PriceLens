import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { append, checkHistoryTable, validate } from "../metrics/history.js";
import { change, ratio, reduction, percentiles } from "../metrics/math.js";
import { dashboard, type Snapshot } from "../metrics/report.js";
import { inventory, summarize } from "../metrics/evidence.js";

const data:Snapshot={code:inventory(),offline:null,db:{
  measured:"2026-12-16T00:00:00.000Z",source:"a".repeat(16),version:"180007",
  tables:[],indexes:[],coverage:[],segments:[],completed:0,partial:0,platforms:[],
  comparisons:{groups:0,cards2:0,cards3:0,cards5:0,maxStores:0,currencies:[],competingProducts:0},
  metrics:{listings:0,all_listings:0,matched:0,uncertain:0,pending:0,rejected:0,active:0,inactive:0,
    available:0,in_stock:0,out_of_stock:0,unknown_stock:0,available_matched:0,available_pending:0,
    retailers:0,stocked_retailers:0,items:0,variants:0,observations:0,missing_category:0,
    succeeded:0,failed:0,cancelled:0,jobs:0,price_drops:0,price_changes:0,stale_available:0}
}};

test("percent reductions, growth, zero baselines and sample thresholds",()=>{
  const row="| 2026-12-16 | B1 refresh ms | 706 | 53 | 653 | 92.49% | 13.32× |";
  checkHistoryTable(row);
  assert.throws(()=>checkHistoryTable(row.replace("92.49","99.00")));
  assert.equal(reduction(6006,32),99.47);
  assert.equal(ratio(706,53),13.32);
  assert.equal(change(100,125),25);
  assert.equal(change(0,2),null);
  assert.equal(reduction(0,0),null);
  assert.equal(percentiles([1,2]).p95,null);
  assert.deepEqual(percentiles(Array.from({length:100},(_,i)=>100-i)),{n:100,p50:50,p95:95,p99:99});
});

test("contradictory inventory, malformed benchmark and unsafe label rejection",()=>{
  const s=structuredClone(data);
  s.db.metrics.active=1;
  assert.throws(()=>dashboard(s));
  s.db.metrics.active=0;
  s.db.tables.push({name:"<script>",bytes:0,indexes:0});
  assert.throws(()=>dashboard(s));
  assert.throws(()=>summarize({runs:[]}));
});

test("snapshot regression covers deduplication, preservation, corruption and rollback",()=>{
  mkdirSync(".metrics",{recursive:true});
  const root=mkdtempSync(".metrics/test-"), path=root+"/docs/ENGINEERING_METRICS.md";
  try{
    mkdirSync(root+"/docs");
    const doc=()=>readFileSync(path,"utf8");
    writeFileSync(path,"<!-- dashboard -->\n<!-- /dashboard -->\n<!-- milestones -->\n<!-- archive -->\n<!-- snapshots -->");
    assert.equal(append(data,root),true);
    const first=doc();
    const next=structuredClone(data);
    next.db.measured="2026-12-16T01:00:00.000Z";
    assert.equal(append(next,root),false);
    assert.equal(doc(),first);
    next.db.measured="2026-12-15T01:00:00.000Z";
    assert.throws(()=>append(next,root));
    assert.equal(doc(),first);
    assert.equal(readdirSync(root+"/.metrics/snapshots").length,1);
    next.db.measured="2026-12-17T01:00:00.000Z";
    assert.equal(append(next,root),true);
    assert.ok(doc().includes(first.split("<!-- archive -->")[1]!.split("<!-- snapshots -->")[0]!));
    assert.equal(validate(root).length,2);
    assert.throws(()=>validate(root,doc().replace("First comparable","Tampered")));
    assert.throws(()=>validate(root,doc().replace("Stores","Changed")));
    const file=root+"/.metrics/snapshots/"+validate(root)[0]!.id+".json";
    writeFileSync(file,"{}");
    assert.throws(()=>validate(root));
  }finally{rmSync(root,{recursive:true,force:true});}
});
