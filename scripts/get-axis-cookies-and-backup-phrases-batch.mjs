import process from "node:process";

// Keep the combined entry point small so it always uses the maintained phrase
// backup flow. The injected flag makes that flow collect/recover cookies first
// and then back up the phrase without closing or reopening the GPM profile.
if (!process.argv.includes("--include-cookies")) {
  process.argv.splice(2, 0, "--include-cookies");
}

import("./backup-axis-wallet-phrases-batch.mjs").catch((error) => {
  process.stderr.write(`Fatal: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
