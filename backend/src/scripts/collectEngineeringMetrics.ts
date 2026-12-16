import { benchmark, inventory } from "../metrics/evidence.js";
import { append, validate } from "../metrics/history.js";
import { dashboard } from "../metrics/report.js";

async function run() {
  const mode=process.argv[2]??"display";
  if(mode==="validate"){
    benchmark();
    console.log("Validated historical records",validate().length);
    return;
  }
  if(mode!=="display" && mode!=="snapshot") throw Error("Unknown mode");
  const {shutdownPool}=await import("../config/database.js");
  try{
    const {collectDatabase}=await import("../metrics/database.js");
    const data={code:inventory(),offline:benchmark(),db:await collectDatabase()};
    if(mode==="snapshot") console.log(append(data)?"Appended snapshot":"Equivalent snapshot already recorded");
    else console.log(dashboard(data).replace(/<\/?(?:details|summary)>/g,"\n"));
  }finally{
    await shutdownPool();
  }
}

run().catch(error=>{
  const code=String(error?.code??"");
  console.error("Metrics unavailable. Check database access, measurements and archive integrity.",
    /^[A-Z0-9_]{3,16}$/.test(code)?code:"");
  process.exitCode=1;
});
