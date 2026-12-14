// Item 11, structural sharing (src/run/step.ts, `share`): a step copies only the containers the semantics writes in
// place, and shares the rest with its input (the messages, the records of `dedup`, and with the interpreter's own
// component the variables). That rests on one invariant: nothing writes into a shared part. Here every program of the
// corpus (examples/, test/conformance/cases/, test/exactness/, every component file) runs through `check` with the
// default budget, with a budget of 500 states and with every order:
// - once as it is, and once with `shareHooks.freeze` on (the shared parts of each step's input are frozen first, so
//   a write into one throws): the two results are the same, byte for byte;
// - in the frozen run, every call of `Semantics.step` is checked: its input is the same after the step as before,
//   strictly (-0, undefined properties and holes included), and the messages of the input are frozen.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { check } from "../src/check/oracle.js";
import { Semantics, State, shareHooks } from "../src/run/step.js";

let failed = 0, passed = 0;
const line = (ok: boolean, what: string) => { if (ok) passed++; else { failed++; console.log(`  FAIL ${what}`); } };
const root = fileURLToPath(new URL("../../../", import.meta.url));
const dirs = ["examples", "test/conformance/cases", "test/exactness"].flatMap((d) => fs.readdirSync(path.join(root, d)).sort().map((x) => path.join(root, d, x)));

// every step of the frozen runs: its input before and after, and whether its messages were frozen
let steps = 0, changed = 0, unfrozen = 0, firstChange = "";
const step = Semantics.prototype.step;
Semantics.prototype.step = function (this: Semantics, s: State, ...rest: unknown[]) {
  if (!shareHooks.freeze) return step.call(this, s, ...(rest as [never]));
  const before = structuredClone(s);
  const r = step.call(this, s, ...(rest as [never]));
  steps++;
  if (!isDeepStrictEqual(before, s)) { changed++; firstChange ||= JSON.stringify(before).slice(0, 300); }
  const msgs = [...s.ci.flat(), ...s.co.flat(), ...(s.cv ?? []).flat().flatMap((c) => [...c.ci, ...c.co])];
  if (msgs.some((m) => !Object.isFrozen(m) || !Object.isFrozen(m.a))) unfrozen++;
  return r;
} as typeof step;

const strip = (r: unknown) => JSON.stringify(r, (k, v) => (k === "ms" ? undefined : v));
let runs = 0;
for (const d of dirs) {
  const sf = path.join(d, "service.viz");
  if (!fs.existsSync(sf)) continue;
  const svc = fs.readFileSync(sf, "utf8");
  for (const f of fs.readdirSync(d).filter((x) => /^component.*\.viz$/.test(x)).sort()) {
    const comp = fs.readFileSync(path.join(d, f), "utf8");
    const what = `${path.relative(root, d).split(path.sep).join("/")}/${f}`;
    for (const opts of [{}, { maxStates: 500 }, { everyOrder: true }]) {
      runs++;
      let plain: string, frozen: string;
      try {
        shareHooks.freeze = false;
        plain = strip(check(svc, comp, opts));
        shareHooks.freeze = true;
        frozen = strip(check(svc, comp, opts));
      } catch (e) {
        line(false, `${what} ${JSON.stringify(opts)}: ${(e as Error).message}`);
        continue;
      } finally {
        shareHooks.freeze = false;
      }
      line(plain === frozen, `${what} ${JSON.stringify(opts)}: the same result with the shared parts frozen`);
    }
  }
}
line(runs > 100, `the corpus: ${runs} runs`);
line(steps > 10_000, `the frozen runs went through Semantics.step (${steps} steps)`);
line(changed === 0, `no step changed its input (${changed} of ${steps}${firstChange ? `; the first: ${firstChange}` : ""})`);
line(unfrozen === 0, `the messages of every step's input were frozen (${unfrozen} of ${steps} were not)`);

console.log(failed ? `${failed} FAILED, ${passed} passed` : `all ${passed} checks passed`);
process.exitCode = failed ? 1 : 0;
