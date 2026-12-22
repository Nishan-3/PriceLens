const { execFileSync, spawn } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");

async function startOnAcPower() {
  let waiting = false;
  for (;;) {
    const power = execFileSync("/usr/bin/pmset", ["-g", "batt"], {
      cwd: "/private/tmp",
      encoding: "utf8",
      timeout: 5000,
    });
    if (power.includes("Now drawing from 'AC Power'")) break;
    if (!waiting) {
      console.error(new Date().toISOString(), "waiting for AC power before starting the freshness sampler");
      waiting = true;
    }
    await wait(30_000);
  }

  const sampler = spawn("/usr/bin/caffeinate", ["-is", ...process.argv.slice(2)], {stdio: "inherit"});
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => sampler.kill(signal));
  }
  sampler.once("error", error => {
    console.error(error.message);
    process.exitCode = 1;
  });
  sampler.once("exit", (code, signal) => {
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}

startOnAcPower().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
