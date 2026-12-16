import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ratio, reduction } from "./math.js";
import { dashboard, growth, validateCounts, type Snapshot } from "./report.js";

const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const read=(p:string)=>readFileSync(p,"utf8");
const start="<!-- dashboard -->", end="<!-- /dashboard -->", tail="<!-- snapshots -->";
const milestone="<!-- milestones -->";
const archive="<!-- archive -->";
const block=(body:string)=>"<!-- record "+hash(body)+" -->\n"+body+"\n<!-- /record -->\n";
const doc=(root:string)=>join(root,"docs/ENGINEERING_METRICS.md");
const folder=(root:string)=>join(root,".metrics/snapshots");

function metadata(s:Snapshot){
  const {db,code,offline}=s;
  const {database_bytes,...stable}=db.metrics;
  const source="v1-"+db.source;
  const date=db.measured;
  const id=hash(JSON.stringify([source,date.slice(0,10),stable,code,db.platforms,db.coverage,
    db.segments,db.comparisons,db.tables.length,db.indexes.length,offline]));
  return {id,source,date,metrics:db.metrics,raw:hash(JSON.stringify(s))};
}
type RecordMeta=ReturnType<typeof metadata>;
const summary=(r:RecordMeta)=>"- "+r.date+" ["+r.id.slice(0,12)+"] · "+r.metrics.listings+
  " listings · "+r.metrics.observations+" observations · "+r.metrics.matched+" matched";
function check(value:unknown): asserts value {
  if(!value) throw Error("History integrity check failed");
}
export function checkHistoryTable(text:string){
  const rows=text.split("\n").filter(line=>/^\| \d{4}-\d{2}-\d{2} \| [HB]\d+ /.test(line));
  for(const row of rows){
    const [,date,feature,a,b,delta,pct,time]=row.split("|").map(v=>v.trim());
    const before=Number(a),after=Number(b),saved=reduction(before,after);
    check(Number.isFinite(Date.parse(date!)) && Number.isSafeInteger(before) && before>=0 &&
      Number.isSafeInteger(after) && after>=0 && before-after===Number(delta) &&
      pct===(saved===null?"—":saved.toFixed(2)+"%"));
    const speed=feature!.endsWith(" ms")?ratio(before,after):null;
    check(time===(speed===null?"—":speed.toFixed(2)+"×"));
  }
  if(text.startsWith("# PriceLens Engineering Metrics")) check(rows.length>=14);
}

// This rolling summary is derived from immutable records, including on a clean checkout.
export function achievements(records:RecordMeta[]){
  const last=records.at(-1);
  if(!last) return "";
  const comparable=records.filter(r=>r.source===last.source);
  const peaks=["listings","items","variants","observations","stocked_retailers"].map(key=>{
    const best=comparable.reduce((a,b)=>a.metrics[key]!>=b.metrics[key]!?a:b);
    return key+" "+best.metrics[key]+" ["+best.id.slice(0,12)+"]";
  });
  const m=last.metrics;
  const bullets=[];
  if(m.listings && m.stocked_retailers) bullets.push("Consolidated "+m.listings+
    " PostgreSQL listings from "+m.stocked_retailers+" retailers for inventory comparison.");
  if(m.observations && m.duplicate_observations===0) bullets.push("Preserved "+m.observations+
    " price observations with zero duplicate listing/job keys in the database audit.");
  return ["**Verified peaks for this source** · "+peaks.join(" · "),...bullets.map(b=>"- "+b+
    " ["+last.id.slice(0,12)+"]")].join("\n\n");
}

export function validate(root=".",text=read(doc(root))){
  checkHistoryTable(text);
  let previous=-1;
  for(const tag of [start,end,milestone,archive,tail]){
    check(text.split(tag).length===2 && text.indexOf(tag)>previous);
    previous=text.indexOf(tag);
  }
  check(!/postgres(?:ql)?:\/\/|DATABASE_URL\s*=|-----BEGIN .*PRIVATE KEY|[\w.+-]+@[\w.-]+\.[a-z]+/i.test(text));
  const section=text.split(archive+"\n")[1]!.split(tail)[0]!;
  const records:RecordMeta[]=[];
  let consumed="",last="";
  for(const found of section.matchAll(/<!-- record [a-f0-9]{64} -->\n([\s\S]*?)\n<!-- \/record -->\n/g)){
    const body=found[1]!;
    check(block(body)===found[0]);
    consumed+=found[0];
    const r=JSON.parse(body.split("\n")[0]!.slice(5,-4)) as RecordMeta;
    validateCounts(r.metrics);
    check(/^[a-f0-9]{64}$/.test(r.id) && !records.some(x=>x.id===r.id) &&
      new Date(r.date).toISOString()===r.date && text.includes(summary(r)));
    const prior=records.filter(x=>x.source===r.source).at(-1);
    check(!prior || prior.date<r.date);
    check(body.includes(growth(r.metrics,prior?.metrics)));
    const file=join(folder(root),r.id+".json");
    last=body.split("<!-- view -->\n")[1]!.split("\n<!-- /view -->")[0]!;
    if(existsSync(file)){
      const raw=JSON.parse(read(file)) as Snapshot;
      check(JSON.stringify(metadata(raw))===JSON.stringify(r) && dashboard(raw)===last);
    }
    records.push(r);
  }
  check(section===consumed && text.split("<!-- /record -->").length===records.length+1);
  check(text.split(start+"\n")[1]!.split(end)[0]===last+(last?"\n":""));
  if(existsSync(folder(root))) for(const f of readdirSync(folder(root))){
    if(f.endsWith(".json")) check(records.some(r=>f===r.id+".json"));
  }
  if(text.includes('<!-- peaks -->')) check(text.includes('<!-- peaks -->\n'+achievements(records)+'\n<!-- /peaks -->'));
  return records;
}

export function append(s:Snapshot,root="."){
  const view=dashboard(s), r=metadata(s), dir=folder(root), path=doc(root);
  mkdirSync(dir,{recursive:true,mode:0o700});
  const lock=join(dir,"write.lock"), file=join(dir,r.id+".json"), tmp=path+"."+randomUUID();
  mkdirSync(lock);
  let created=false;
  try{
    const original=read(path), records=validate(root,original);
    if(records.some(x=>x.id===r.id)) return false;
    const prior=records.filter(x=>x.source===r.source).at(-1);
    const body=["<!-- "+JSON.stringify(r)+" -->","<details><summary>"+r.date+" · "+r.id.slice(0,12)+"</summary>",
      "",growth(r.metrics,prior?.metrics),"","<!-- view -->",view,"<!-- /view -->","","</details>"].join("\n");
    const next=original.slice(0,original.indexOf(start)+start.length)+"\n"+view+"\n"+
      original.slice(original.indexOf(end)).replace(milestone,summary(r)+"\n"+milestone).replace(tail,block(body)+tail)
      .replace(/<!-- peaks -->[\s\S]*?<!-- \/peaks -->/,"<!-- peaks -->\n"+achievements([...records,r])+"\n<!-- /peaks -->");
    writeFileSync(file,JSON.stringify(s,null,2)+"\n",{flag:"wx",mode:0o600});
    created=true;
    validate(root,next);
    writeFileSync(tmp,next,{flag:"wx"});
    check(read(path)===original);
    renameSync(tmp,path);
    return true;
  }catch(error){
    if(created) rmSync(file,{force:true});
    throw error;
  }finally{
    rmSync(tmp,{force:true});
    rmSync(lock,{recursive:true});
  }
}
