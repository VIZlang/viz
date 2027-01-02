// Item 11, second part (docs/design/item11-encoding.md, section 5): the search keeps its states as byte
// codes (src/check/encode.ts; with time, their discrete parts, docs/design/item11-timed.md). Here every program of the corpus that the 0.1 search checks (examples/,
// test/conformance/cases/, test/exactness/) runs with the self-check on (VIZ_SELFCHECK_ENCODING=1: the search also
// keeps the canonical keys and stops at the first decision where the two differ: membership, id, decoded text,
// count of values, the expanded record of each new state against the code of its key (docs/design/item11-sharing.md),
// replay), with the default budget and with a budget of 500 states; then again with the hash of every table forced
// to a constant, so that every look-up compares bytes with every stored record. The three runs of each program give
// the same result, byte for byte.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "../src/lang/parser.js";
import { buildModel, newForms } from "../src/lang/typecheck.js";
import { DslComponent } from "../src/check/impl.js";
import { exploreKeyed } from "../src/check/keyed.js";
import { encodingHooks } from "../src/check/encode.js";

let failed = 0, passed = 0;
const line = (ok: boolean, what: string) => { if (ok) passed++; else { failed++; console.log(`  FAIL ${what}`); } };

const root = fileURLToPath(new URL("../../../", import.meta.url));
const dirs = ["examples", "test/conformance/cases", "test/exactness"].flatMap((d) => fs.readdirSync(path.join(root, d)).sort().map((x) => path.join(root, d, x)));
let programs = 0;
for (const d of dirs) {
  const sf = path.join(d, "service.viz"), cf = path.join(d, "component.viz");
  if (!fs.existsSync(sf) || !fs.existsSync(cf)) continue;
  const model = buildModel(parse(fs.readFileSync(sf, "utf8"), "service"), parse(fs.readFileSync(cf, "utf8"), "component"));
  if (!model.component || !newForms(model.service, model.component)) continue;
  programs++;
  for (const opts of [{}, { maxStates: 500 }]) {
    const run = (selfCheck: boolean, constantHash: boolean): string => {
      const env = process.env.VIZ_SELFCHECK_ENCODING;
      if (selfCheck) process.env.VIZ_SELFCHECK_ENCODING = "1"; else delete process.env.VIZ_SELFCHECK_ENCODING;
      encodingHooks.constantHash = constantHash;
      try {
        return JSON.stringify(exploreKeyed(model.service, new DslComponent(model.component!, model.service), opts));
      } catch (e) {
        return `threw: ${(e as Error).message}`;
      } finally {
        encodingHooks.constantHash = false;
        if (env === undefined) delete process.env.VIZ_SELFCHECK_ENCODING; else process.env.VIZ_SELFCHECK_ENCODING = env;
      }
    };
    const what = `${path.relative(root, d).replace(/\\/g, "/")} ${JSON.stringify(opts)}`;
    const plain = run(false, false);
    const checked = run(true, false);
    const colliding = run(true, true);
    const ok = !plain.startsWith("threw") && checked === plain && colliding === plain;
    line(!plain.startsWith("threw"), `${what}: ${plain.slice(0, 300)}`);
    line(checked === plain, `${what}, self-check: ${checked.slice(0, 300)}`);
    line(colliding === plain, `${what}, self-check, constant hash: ${colliding.slice(0, 300)}`);
    if (ok) { const r = JSON.parse(plain) as { result: string; states: number }; console.log(`  ok   ${what}: ${r.result}, ${r.states} states`); }
  }
}
line(programs >= 20, `the corpus has ${programs} programs of the 0.1 search`);
console.log(failed ? `${failed} FAILED, ${passed} passed` : `all ${passed} checks passed`);
process.exitCode = failed ? 1 : 0;
