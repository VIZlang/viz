// Writes docs/codes.md and packages/vizlang/codes.json from the registry (packages/vizlang/src/codes). It refuses to
// drop a code the published codes.json has: codes are only added (docs/design/item10-output.md).
//   npx tsx scripts/codes.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CODES } from "../packages/vizlang/src/codes/index.js";
import { codesJson, codesMarkdown } from "../packages/vizlang/src/codes/render.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jsonFile = path.join(root, "packages/vizlang/codes.json");
const version = (JSON.parse(fs.readFileSync(path.join(root, "packages/vizlang/package.json"), "utf8")) as { version: string }).version;
if (fs.existsSync(jsonFile)) {
  const old = JSON.parse(fs.readFileSync(jsonFile, "utf8")) as { codes: { code: string }[] };
  const gone = old.codes.map((c) => c.code).filter((c) => !(c in CODES));
  if (gone.length) {
    console.error(`codes: the registry lost ${gone.join(", ")}; a code is never removed or renamed`);
    process.exitCode = 1;
  }
}
if (!process.exitCode) {
  fs.writeFileSync(jsonFile, codesJson(version));
  fs.writeFileSync(path.join(root, "docs/codes.md"), codesMarkdown());
  console.log(`codes: ${Object.keys(CODES).length} codes written to docs/codes.md and packages/vizlang/codes.json`);
}
