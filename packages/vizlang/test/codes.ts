// Item 10: the registry of codes. docs/codes.md and codes.json are current; no code of codes.json was removed; every
// rule names a heading of docs/spec.md; every code is in a known area.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CODES, type CodeInfo } from "../src/codes/index.js";
import { AREAS, areaOf, codesJson, codesMarkdown } from "../src/codes/render.js";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(pkgDir, "../..");
let failed = 0, passed = 0;
const line = (ok: boolean, what: string) => { if (ok) passed++; else { failed++; console.log(`  FAIL ${what}`); } };

const version = (JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")) as { version: string }).version;
const jsonText = fs.readFileSync(path.join(pkgDir, "codes.json"), "utf8");
line(jsonText === codesJson(version), "codes.json is current (npx tsx scripts/codes.ts)");
line(fs.readFileSync(path.join(root, "docs/codes.md"), "utf8") === codesMarkdown(), "docs/codes.md is current (npx tsx scripts/codes.ts)");
const published = (JSON.parse(jsonText) as { codes: { code: string }[] }).codes.map((c) => c.code);
const gone = published.filter((c) => !(c in CODES));
line(gone.length === 0, `no code of codes.json was removed (${gone.join(", ")})`);

// the anchors of docs/spec.md, as GitHub makes them: lower case, punctuation dropped, spaces as '-', '-N' on repeats
const anchors = new Set<string>();
const seen = new Map<string, number>();
for (const h of fs.readFileSync(path.join(root, "docs/spec.md"), "utf8").split("\n")) {
  const m = /^#{1,6}\s+(.*)$/.exec(h);
  if (!m) continue;
  const base = m[1].trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  anchors.add(n ? `${base}-${n}` : base);
}
const areas = new Set(AREAS.map((a) => a.area));
for (const [code, info] of Object.entries(CODES as Record<string, CodeInfo>)) {
  line(/^[a-z]+\.[a-z0-9_]+$/.test(code) && areas.has(areaOf(code)), `${code}: a dotted name in a known area`);
  const m = /^spec\.md(?:#(.+))?$/.exec(info.rule);
  line(!!m && (m[1] === undefined || anchors.has(m[1])), `${code}: its rule '${info.rule}' names a heading of docs/spec.md`);
  line(info.summary.length > 0 && /[.]$/.test(info.summary), `${code}: a summary, one sentence`);
  line(!info.values || new Set(info.values).size === info.values.length, `${code}: its value keys are distinct`);
}
console.log(failed ? `${failed} FAILED, ${passed} passed` : `all ${passed} checks passed (${Object.keys(CODES).length} codes)`);
process.exitCode = failed ? 1 : 0;
