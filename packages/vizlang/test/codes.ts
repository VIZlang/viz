// Item 10: the registry of codes. docs/codes.md and codes.json are current; no code of codes.json was removed; every
// rule names a heading of docs/spec.md; every code is in a known area.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CODES, type CodeInfo } from "../src/codes/index.js";
import { AREAS, areaOf, codesJson, codesMarkdown } from "../src/codes/render.js";
import { codedOf, errorCode, MAX_VALUE_TEXT, type RuntimeCode } from "../src/codes/index.js";
import { renderText } from "../src/text.js";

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
// a baseline kept apart from the generated catalog (a catalog rebuilt with a code dropped would agree with itself)
const ever = fs.readFileSync(path.join(pkgDir, "test", "codes-published.txt"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
const lost = ever.filter((c) => !(c in CODES));
line(ever.length >= 278 && lost.length === 0, `every code of test/codes-published.txt is still in the registry (${lost.join(", ")})`);
const unlisted = published.filter((c) => !ever.includes(c));
line(unlisted.length === 0, `every code of codes.json is in test/codes-published.txt (${unlisted.join(", ")})`);
// a host error whose coded getter throws: no code, and no throw
{
  const e = new Error("x");
  Object.defineProperty(e, "coded", { get() { throw new Error("metadata unavailable"); } });
  let threw = false, got: unknown;
  try { got = errorCode(codedOf(e)); } catch { threw = true; }
  line(!threw && JSON.stringify(got) === "{}", "a coded getter that throws gives no code and no throw");
}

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
// errorCode: a host's RuntimeError reaches a result only with a registered code and plain JSON values
{
  const circular: Record<string, unknown> = {}; circular.self = circular;
  const ME = "runtime.missing_entry" as RuntimeCode;
  line(JSON.stringify(errorCode({ code: ME, values: { collection: "m", key: 3 } })) === '{"code":"runtime.missing_entry","values":{"collection":"m","key":3}}', "errorCode keeps a registered code and its named values");
  line(JSON.stringify(errorCode({ code: ME, values: { collection: "m", key: 3, token: "secret" } })) === '{"code":"runtime.missing_entry","values":{"collection":"m","key":3}}', "errorCode drops a value the registry does not name for the code");
  line(JSON.stringify(errorCode({ code: ME, values: { collection: { deep: "secret" }, key: [1] } })) === '{"code":"runtime.missing_entry"}', "errorCode drops a named value that is not a string, number or boolean");
  line(JSON.stringify(errorCode({ code: "runtime.division_by_zero", values: { n: 1 } })) === '{"code":"runtime.division_by_zero"}', "errorCode gives no values for a code that names none");
  line(JSON.stringify(errorCode({ code: "runtime.made_up" as RuntimeCode })) === "{}", "errorCode drops a code outside the registry");
  line(JSON.stringify(errorCode({ code: ME, values: { ...circular, key: 1 } as Record<string, unknown> })) === '{"code":"runtime.missing_entry","values":{"key":1}}', "errorCode ignores a circular value it does not name");
  line(JSON.stringify(errorCode({ code: ME, values: { collection: "m", key: 1n } as unknown as Record<string, unknown> })) === '{"code":"runtime.missing_entry","values":{"collection":"m"}}', "errorCode drops a named value that is not JSON (bigint), keeps the others");
  const throwing = { code: "runtime.division_by_zero", get values(): Record<string, unknown> { throw new Error("no"); } } as { code: RuntimeCode; values: Record<string, unknown> };
  line(JSON.stringify(errorCode(throwing)) === '{"code":"runtime.division_by_zero"}', "errorCode keeps the code when reading the values throws");
  // a getter of a named value that changes the code: the code returned is the one checked before
  const changing: { code: unknown; values: Record<string, unknown> } = { code: "runtime.missing_entry", values: {} };
  changing.values = { get collection() { changing.code = 1n; return "m"; } };
  const got = errorCode(changing as { code: RuntimeCode; values: Record<string, unknown> });
  line(got.code === "runtime.missing_entry" && changing.code === 1n && JSON.stringify(got.values) === '{"collection":"m"}', "errorCode returns the code it checked, even if a getter of a value changes it");
  // a revoked Proxy as the values: the code stays, no values, no throw
  {
    const { proxy, revoke } = Proxy.revocable({ collection: "m" }, {});
    revoke();
    let threw = false, r: unknown;
    try { r = errorCode({ code: ME, values: proxy }); } catch { threw = true; }
    line(!threw && JSON.stringify(r) === '{"code":"runtime.missing_entry"}', "errorCode keeps the code when the values are a revoked Proxy");
  }
  // a value string longer than MAX_VALUE_TEXT is dropped, one at the limit kept
  line(JSON.stringify(errorCode({ code: ME, values: { collection: "x".repeat(MAX_VALUE_TEXT), key: "y".repeat(MAX_VALUE_TEXT + 1) } })) === JSON.stringify({ code: "runtime.missing_entry", values: { collection: "x".repeat(MAX_VALUE_TEXT) } }), "errorCode keeps a string of MAX_VALUE_TEXT characters and drops a longer one");
  // only the named keys are read: a getter or toJSON elsewhere in the values is never called
  let touched = false;
  const big = { collection: "m", key: 1, get other() { touched = true; return "x"; }, toJSON() { touched = true; return {}; } };
  line(JSON.stringify(errorCode({ code: ME, values: big as unknown as Record<string, unknown> })) === '{"code":"runtime.missing_entry","values":{"collection":"m","key":1}}' && !touched, "errorCode reads only the values the registry names");
}
// the text of a run: a date clock's start and today, and the action that waits for an external result
{
  const t = renderText({ result: "stopped", reason: "external result needed", code: "stop.external_needed", steps: [{ step: 0, action: "initial state", start: "2026-01-01T00:00", today: { Day: "2026-01-01" }, variables: {} }],
    needs: { step: 1, act: { type: "env_send", port: "cli", msg: "Ping" }, call: "ok(1)" } });
  line(renderText({ result: "violation", kind: "deadlock", steps: [{ step: 0, action: "initial state", protocol: { cli: "Waiting" }, variables: {} }] }).includes("protocol cli=Waiting"), "--text shows the state of each port");
  const over = renderText({ result: "inconclusive", reason: "the read 'N' takes 27 combinations", code: "limit.read_arguments", max_states: 26, steps: [{ step: 0, action: "initial state", variables: {} }] });
  line(over.includes("  budget 26") && over.includes("initial state") && !over.includes("undefined"), "--text shows the budget and the steps of a run that ends inconclusive");
  const facts = renderText({ result: "proved", states: 1, transitions: 0, properties: [], goals: [],
    requests: [{ port: "cli", request: "Ask", replies: ["Yes", "No"], else: "Busy", within_ms: 5, property: "cli.Ask.answered" }],
    reads: [{ port: "cli", read: "N", params: [{ name: "a", type: "bool" }, { name: "b", type: "int[0..1]" }], type: "int[0..5]" }, { port: "cli", read: "M", params: [], type: "bool" }],
    senders: [{ port: "cli", type: "R", allow: [{ event: "cli?Ask", by: ["A", "B"] }, { event: "cli@N", by: "any" }] }] }).split("\n");
  line(["  request cli?Ask: Yes or No or Busy within 5 ms", "  read cli@N(a: bool, b: int[0..1]): int[0..5]", "  read cli@M: bool", "  cli?Ask by A or B", "  cli@N by any"].every((l) => facts.includes(l)),
    "--text shows the requests, the reads and the senders of a proof");
  line(t.includes("start 2026-01-01T00:00") && t.includes("today Day=") && t.includes('"port":"cli"') && t.includes("needs the result of ok(1)"), "--text shows start, today and the pending action");
}
console.log(failed ? `${failed} FAILED, ${passed} passed` : `all ${passed} checks passed (${Object.keys(CODES).length} codes)`);
process.exitCode = failed ? 1 : 0;
