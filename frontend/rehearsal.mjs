// Local rehearsal only. Never open a seller link or load remote images.
import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdirSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {chromium} from "@playwright/test";
import {preview} from "vite";
const db=new URL(process.env.DATABASE_URL);
assert(db.pathname==="/beta_demo" && db.username==="pricelens_api" && db.hostname==="localhost");
process.env.API_RATE_LIMIT_PER_MINUTE="500";
const {app}=await import("../backend/dist/app.js");
const {pool}=await import("../backend/dist/config/database.js");
const server=app.listen(0,"127.0.0.1");
await once(server,"listening");
const origin="http://127.0.0.1:"+server.address().port;
process.env.VITE_DEV_API_TARGET=origin;
const site=await preview({root:fileURLToPath(new URL(".",import.meta.url)),preview:{host:"127.0.0.1",port:54671}});
const browser=await chromium.launch();
async function get(path){
  const r=await fetch(origin+path);
  assert.equal(r.status,200,path);
  const payload=await r.json();
  assert(payload.success);
  return payload.data;
}
try {
  await get("/ready");
  const cards=await get("/api/cards?limit=100");
  const stock=await get("/api/cards?inStockOnly=true&limit=100");
  const stats=await get("/api/cards/stats");
  assert.equal(cards.length,stats.totalItems);
  assert.equal(stock.length,stats.inStockListings);
  let available=0,comparisons=0;
  for(const c of cards){
    const {summary:s}=await get("/api/cards/"+c.id+"/offers");
    assert.equal(s.totalActiveCandidates,1);
    assert.equal(s.lowestItemPriceCents,c.lowestInStockPriceCents);
    comparisons+=s.comparableGroupCount;
    available+=s.availableOfferCount;
  }
  assert.equal(comparisons,0);
  assert.equal(available,stock.length);
  console.log({products:cards.length,available,comparisons});
  const search="/api/cards?q=Union%20Arena";
  const id=(await get(search))[0].id;
  const detail="/api/cards/"+id;
  for (const route of [search,detail,detail+"/offers",detail+"/price-history"]){
    await get(route);
    const times=[];
    for(let i=0;i<30;i++){
      const start=performance.now();
      await get(route);
      times.push(performance.now()-start);
    }
    times.sort((a,b)=>a-b);
    console.log(route,"p50",times[14].toFixed(2),"p95",times[28].toFixed(2));
  }
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.route("**/*",r=>new URL(r.request().url()).hostname==="127.0.0.1"?r.continue():r.abort());
  const folder=fileURLToPath(new URL("../demo/",import.meta.url));
  mkdirSync(folder,{recursive:true});
  async function shot(name){
    await page.waitForLoadState("networkidle");
    await page.evaluate(()=>document.fonts.ready);
    await page.screenshot({path:folder+name+".png",animations:"disabled"});
  }
  page.setDefaultTimeout(6000);
  await page.goto("http://127.0.0.1:54671/");
  await page.getByText(/Catalog preview ·/).waitFor();
  await page.locator("article").first().waitFor();
  await shot("catalog");
  await page.getByRole("link",{name:"Union Arena",exact:true}).first().click();
  await page.getByRole("heading",{name:/5 results for/i}).waitFor();
  await page.locator("article a").first().waitFor();
  await shot("search");
  await page.locator("article a").first().click();
  await page.getByText(/1 store in stock/).first().waitFor();
  await shot("offer");
  await page.setViewportSize({width:390,height:844});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  console.log("PASS browser catalog, search, detail, offer, mobile width");
} finally {
  await browser.close();
  site.httpServer.close();
  server.close();
  await pool.end();
}
