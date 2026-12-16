import { spawnSync } from "node:child_process";

// Reuse the isolated Worker fixture now that public card redemption is closed.
const run = spawnSync(
  process.execPath,
  [
    "--test",
    "test/user-http.test.mjs",
    "test/invitation-http.test.mjs",
    "test/admin-http.test.mjs",
  ],
  { cwd: new URL("../", import.meta.url), stdio: "inherit" }
);
if (run.error) {
  throw run.error;
}
process.exitCode = run.status ?? 1;
