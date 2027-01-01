// Differential test of `new` (docs/design/item5-proof.md, Lemmas 11 and 12), on random programs that compare it with what a handler holds
// (generate-new.ts):
//   - the checker against the reference (reference.ts, referenceKeyed) with `everNew`: its `new` gives a name that the run never had, as
//     the runtime does, and not one by the rule of the step function, which the other references share with the checker. As in run-keyed.ts, a violation must
//     be found at the same breadth-first level, with a kind and property that the reference finds there. (Not with time, which the reference has not.)
//   - the runtime with the generated code and random names (play-new.ts): a counterexample must break the same property there, and on a trace to
//     each branch of the program the runtime must do what the model does, two values being equal in the one exactly when they are in the other. Each is
//     played twice: the peers bring new values, or ones that they remember and that left the component;
//   - each counterexample replayed by `viz run`, which must print the same steps.
// What the reference shares with the checker, and so cannot find wrong: the step function, all but the rule of `new`, and the idea that a
// state is the same when its values are renamed by their first appearance (in code of its own). What tests these: of the renaming, the runtime,
// which renames nothing and is given the values that left the state again (`playNew` with `remembered`); of the step function, which the runtime
// has too, the programs of ../new-values.ts, whose right results are written by hand.
//
//   tsx packages/vizlang/test/differential/run-new.ts [--count N] [--from SEED] [--verbose]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load, loadGenerated, traces } from "../../../../test/conformance/harness.js";
import { check, runComponent } from "../../src/check/oracle.js";
import { generateNew } from "./generate-new.js";
import { playNew } from "./play-new.js";
import { referenceKeyed } from "./reference.js";
import { endOfSeeds, shardOf } from "./shard.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 200);
// (no program compares nothing, and must not pass)
if (!(count >= 1)) { console.log(`new differential test FAILED: --count is ${opt("--count")}, and a run takes at least one program`); process.exit(1); }
const from = Number(opt("--from") ?? 1);
const sh = shardOf(args, from, count);
const verbose = args.includes("--verbose");
const MAIN_BUDGET = 50_000, REF_BUDGET = 50_000, TRACE_STATES = 200;

const tally = new Map<string, number>();
const bump = (k: string, n = 1) => tally.set(k, (tally.get(k) ?? 0) + n);
let disagreements = 0;
const t0 = Date.now(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-run-new-"));

for (const seed of sh.seeds) {
  const g = generateNew(seed), wrong: string[] = [];
  let main: ReturnType<typeof check>;
  try { main = check(g.service, g.component, { maxStates: MAIN_BUDGET }); } catch (e) { main = { result: "error", errors: [{ message: (e as Error).message } as never] }; }
  if (main.result === "error") wrong.push(`the check fails: ${main.errors[0]!.message}`);
  else if (main.result === "inconclusive") bump("skipped: checker budget exhausted");
  else {
    const verdict = main.result === "proved" ? "proved" : `${main.kind}${main.property ? "/" + main.property : ""}`;
    bump(`checker: ${main.result === "proved" ? "proved" : `violation/${main.kind}`}`);
    bump(`shape: ${g.shape}${g.timed ? ", with a timeout" : ""}`);
    if (!g.timed) {
      const ref = referenceKeyed(g.service, g.component, { everNew: true, maxStates: REF_BUDGET });
      if (ref.result === "inconclusive") bump("skipped: reference budget exhausted");
      else {
        let ok = ref.result === main.result;
        if (main.result === "violation") {
          const level = main.steps.length - 1 - (main.kind === "deadlock" || main.kind === "obligation" ? 0 : 1);
          ok = ref.result === "violation" && ref.level === level && ref.failures.some((f) => f.kind === main.kind && f.property === main.property);
        }
        if (ok) bump("agree with the reference");
        else wrong.push(`checker ${verdict}${main.result === "violation" ? ` after ${main.steps.length} steps` : ""}; reference ${JSON.stringify(ref)}`);
      }
    }
    const pair = load(g.service, g.component), generated = await loadGenerated(pair, tmp, `s${seed}`);
    const remembered = { sent: 0, renamed: 0 };
    const play = (steps: Parameters<typeof playNew>[2], ends?: string): string | null => playNew(pair, generated, steps, { ends }) ?? playNew(pair, generated, steps, { ends, remembered });
    if (main.result === "violation" && main.steps.length) {
      const r = runComponent(g.service, g.component, { trace: main.steps });
      if (r.result !== "violation" || JSON.stringify(r.steps) !== JSON.stringify(main.steps)) wrong.push(`viz run does not reproduce the counterexample (${r.result})`);
      else bump("counterexample replayed by viz run");
      const steps = main.steps.flatMap((s) => (s.act ? [{ act: s.act, externals: (s.externals ?? []).map((x) => x.result) }] : []));
      // (the runtime has no monitor of a `for each`, and the checks on a state are the search's)
      const own = main.kind !== "deadlock" && main.kind !== "obligation" && !/for each/.test(g.service.split(`property ${main.property}:`)[1]?.split("\n")[0] ?? "");
      const diff = own ? play(steps, `${main.kind} ${main.property ?? ""}`.trim()) : null;
      if (diff) wrong.push(`the counterexample in the runtime: ${diff}`); else if (own) bump("counterexample made by the runtime");
    }
    for (const t of traces(pair, TRACE_STATES).traces) {
      const diff = play(t.steps);
      if (diff) { wrong.push(`the trace to "${t.target}" in the runtime: ${diff}`); break; }
      bump("traces on the runtime");
    }
    if (remembered.sent) bump("values that left and that a peer sent again", remembered.sent);
    if (remembered.renamed) bump("values that left and that a peer sent again, their name being another's by then", remembered.renamed);
  }
  if (!wrong.length) continue;
  disagreements++;
  console.log(`DISAGREE seed ${seed} (${g.shape}): ${wrong.join("; ")}`);
  if (verbose) console.log(`--- service\n${g.service}--- component\n${g.component}`);
}
fs.rmSync(tmp, { recursive: true, force: true });
({ disagreements } = endOfSeeds(sh, { disagreements, tally }));
console.log(`new differential test: ${count} random programs (seeds ${from}..${from + count - 1}) in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const [k, v] of [...tally].sort()) console.log(`  ${k}: ${v}`);
const skipped = [...tally].filter(([k]) => k.startsWith("skipped")).reduce((a, [, v]) => a + v, 0);
if (disagreements) { console.log(`new differential test FAILED: ${disagreements} disagreement(s)`); process.exit(1); }
if (skipped > count / 5) { console.log(`new differential test FAILED: too many skipped (${skipped})`); process.exit(1); }
console.log("new differential test PASSED: the checker agrees with a reference whose `new` never repeats, and with the runtime with random names");
