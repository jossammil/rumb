// The browser tests as CI runs them (npm run e2e:ci; ported from denr). GitHub's
// Linux runners now and then fail one check that passes on the next run, so a
// failed run gets one more full run, and only a failure on both fails the job.
// Checks share a page in order, so the whole run repeats, not one check. The
// first run's failures go in a warning and the job summary: a check that keeps
// needing the second run is a bug to look into, not noise.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";

const browser = process.env.BROWSER || "chromium";

/** One run of tests/e2e/e2e.mjs, its output passed through: { code, failures }. */
function run(env = {}) {
  return new Promise((resolve) => {
    const failures = [];
    let rest = "";
    const child = spawn(process.execPath, ["tests/e2e/e2e.mjs"], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "inherit"] });
    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      for (const line of lines) if (line.startsWith("FAIL")) failures.push(line);
    });
    child.on("close", (code) => resolve({ code: code ?? 1, failures }));
  });
}

const summary = (text) => process.env.GITHUB_STEP_SUMMARY && appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
const block = (lines) => ["```", ...(lines.length ? lines : ["(the run stopped before it reported a check)"]), "```"].join("\n");

const first = await run();
if (first.code === 0) process.exit(0);

const count = first.failures.length;
console.log(`::warning::${browser} failed ${count || "a"} check${count === 1 ? "" : "s"} on the first run; running every check once more.`);
summary(`### ${browser}: a second run\n\nThe first run failed, so every check ran again. Only a failure on both runs fails the job.\n\n${block(first.failures)}`);

const shots = process.env.SHOTS && path.join(process.env.SHOTS, "second-run");
const second = await run(shots ? { SHOTS: shots } : {});
summary(second.code === 0 ? "The second run passed." : `The second run failed too:\n\n${block(second.failures)}`);
process.exit(second.code);
