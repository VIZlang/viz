// The version of vizlang, read once from the package's own package.json (src/ and dist/ are both one level below it).
// `viz --version` prints it, `viz gen` writes it into the module it generates, and the runtime refuses a module that
// another version generated (PO17, decision Q6).
import fs from "node:fs";

export const VERSION: string = (JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
