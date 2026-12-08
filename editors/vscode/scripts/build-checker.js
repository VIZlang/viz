// Compiles the VIZ checker from packages/vizlang/src into ./checker (CommonJS) and records which
// sources it was built from in checker/snapshot.json. Fails when the compiler fails.
"use strict";
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const here = path.resolve(__dirname, "..");
const repo = path.resolve(here, "..", "..");
const src = path.join(repo, "packages", "vizlang", "src");
const out = path.join(here, "checker");

let tsc;
try {
  tsc = require.resolve("typescript/bin/tsc", { paths: [repo] });
} catch {
  console.error("build-checker: TypeScript not found. Run 'npm install' at the repository root first.");
  process.exit(1);
}

fs.rmSync(out, { recursive: true, force: true });
const r = spawnSync(process.execPath, [tsc, "-p", path.join(here, "tsconfig.checker.json")], { stdio: "inherit" });
if (r.status !== 0) {
  console.error("build-checker: the checker did not compile; the extension was not built.");
  process.exit(r.status || 1);
}

// The sources this snapshot was built from, so the extension can say which checker it carries.
const files = [];
for (const dir of ["lang", "check"]) {
  for (const f of fs.readdirSync(path.join(src, dir)).sort()) if (f.endsWith(".ts")) files.push(`${dir}/${f}`);
}
const hash = crypto.createHash("sha256");
for (const f of files) hash.update(f).update("\0").update(fs.readFileSync(path.join(src, f))).update("\0");
const pkg = JSON.parse(fs.readFileSync(path.join(repo, "packages", "vizlang", "package.json"), "utf8"));
const snapshot = { vizlang: pkg.version, sources: hash.digest("hex").slice(0, 12), files: files.length, built: new Date().toISOString() };
fs.writeFileSync(path.join(out, "snapshot.json"), JSON.stringify(snapshot, null, 2) + "\n");
console.log(`build-checker: checker ${snapshot.vizlang}, sources ${snapshot.sources} (${files.length} files) -> checker/`);
