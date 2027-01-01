// Differential test of the 0.1 faults (F8: `loss … on`, `loss any`, `reorder`, `order none`), on the random
// programs of generate.ts, in two parts:
//   - the same faults written two ways. `loss N` and `dup N` written with `on` and the ports they cover by default
//     (loss: the `provides` ports; dup: every port) mean the same, but send the program to the search over the step
//     function (src/check/keyed.ts) instead of the 0.x checker: both must give the same verdict, kind, property and
//     counterexample length;
//   - the new forms. Each program gets faults the 0.x language cannot write (loss on the `requires` port, `loss
//     any`, `reorder N`, `order none` on a contract), and the checker must agree with the concrete reference
//     (reference.ts, referenceKeyed), as in run.ts: same verdict, and a violation at the same breadth-first level
//     with a kind and property the reference finds there. Each counterexample is replayed with `viz run`;
//   - the same comparison on "writer" programs (writer below), where several messages are in flight at once.
// And every program that reorders (`reorder`, `order none`) is compared with the same program in order, whose runs are runs of it: a
// failure in order is one with reordering, at the same level or before; and where the program in order has none, reordering adds a failure
// only of the kinds `queue_full`, `obligation` and `deadlock`, of a peer that is elsewhere than the component (docs/spec.md "Faults";
// docs/design/reorder-takes.md, Lemma R4). Until 0.1.2 this test asked for the same verdict: it would have called a right one a failure.
//
//   tsx packages/vizlang/test/differential/run-faults.ts [--count N] [--from SEED] [--verbose]
import { check, runComponent } from "../../src/check/oracle.js";
import { generate } from "./generate.js";
import { referenceKeyed } from "./reference.js";
import { endOfSeeds, shardOf } from "./shard.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 200);
// (no program compares nothing, and must not pass)
if (!(count >= 1)) { console.log(`faults differential test FAILED: --count is ${opt("--count")}, and a run takes at least one program`); process.exit(1); }
const from = Number(opt("--from") ?? 1);
const sh = shardOf(args, from, count);
const verbose = args.includes("--verbose");
const BUDGET = 150_000;

const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
let disagreements = 0;
const t0 = Date.now();

/** mulberry32, for the choice of faults (independent of the program's own seed stream) */
const pick = (seed: number) => {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const FAULTS = /^  faults \{ loss (\d+), dup (\d+) \}$/m;
type Res = ReturnType<typeof check>;
const desc = (r: Res) => r.result === "violation" ? `${r.kind}${r.property ? "/" + r.property : ""} after ${r.steps.length} steps` : r.result;

/** A writer: the client sends First(v), Second(v) and Get, all three possibly in flight at once, and expects the
 *  value of Second back; the component may tell a backend of each value. The protocol gate rejects a message that
 *  arrives before its turn, so reordering shows. */
function writer(seed: number): { service: string; component: string } {
  const rnd = pick(seed + 7919);
  const choose = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const backend = rnd() < 0.4;
  const faults: string[] = [];
  const none = rnd() < 0.3;
  if (!none) faults.push(`reorder ${choose([1, 2])}${backend && rnd() < 0.4 ? choose([" on cli", " on be"]) : ""}`);
  if (rnd() < 0.25) faults.push("dup 1");
  if (rnd() < 0.25) faults.push(`loss ${choose(["1", "any"])} on ${backend ? choose(["cli", "be"]) : "cli"}`);
  const props = [
    "after cli?First respond cli!Val",
    "cli?Second(x) precedes each cli!Val(x)",
    "cli?First precedes cli!Val",
    ...(backend ? ["be!Note precedes cli!Val"] : []),
  ].filter(() => rnd() < 0.45);
  if (!props.length) props.push("cli?Second(x) precedes each cli!Val(x)");
  const service = [
    "type T = opaque",
    "contract C {",
    "  message First(v: T)",
    "  message Second(v: T)",
    "  message Get",
    "  message Val(v: T)",
    ...(none ? ["  order none"] : []),
    `  queue ${choose([2, 3])}`,
    "  protocol { initial S0  S0 ? First -> S1  S1 ? Second -> S2  S2 ? Get -> W  W ! Val -> S0 }",
    "}",
    ...(backend ? [
      "contract B {",
      "  message Note(v: T)",
      "  message Noted",
      "  queue 2",
      "  protocol { initial R  R ? Note -> A  A ! Noted -> R }",
      "}",
    ] : []),
    "service S {",
    "  provides cli: C",
    ...(backend ? ["  requires be: B"] : []),
    ...props.map((x, k) => `  property p${k}: ${x}`),
    ...(faults.length ? [`  faults { ${faults.join(", ")} }`] : []),
    "}",
    "",
  ].join("\n");
  const second = choose(["cur = v", "if cur == none { cur = v }"]);
  const component = [
    "component W for S {",
    "  var cur: T",
    ...(backend ? ["  var busy: bool"] : []),
    "  on cli?First(v) { cur = v }",
    `  on cli?Second(v) { ${second}${backend ? "  if not busy { busy = true  send be!Note(v) }" : ""} }`,
    "  on cli?Get { send cli!Val(cur)  cur = none }",
    ...(backend ? ["  on be?Noted { busy = false }"] : []),
    "}",
    "",
  ].join("\n");
  return { service, component };
}

/** The program without reordering: no `order none`, no `reorder` budget. */
const unordered = (svc: string) => svc
  .replace(/\n  order none/g, "")
  .replace(/reorder \d+( on \w+)?(, )?/g, "")
  .replace(/, (?=})/, " ")
  .replace(/  faults { +}\n/, "");

/** Compares the checker with the reference on one program; returns false on a disagreement (already reported). */
function compareWithReference(part: string, svc: string, comp: string, fail: (part: string, why: string, svc: string) => void): void {
  const main = check(svc, comp, { maxStates: BUDGET });
  if (main.result === "error") { fail(part, `does not typecheck: ${JSON.stringify(main.errors)}`, svc); return; }
  if (main.result === "inconclusive") { bump(`${part}: skipped, checker budget exhausted`); return; }
  const ref = referenceKeyed(svc, comp, { instances: 1, maxStates: BUDGET });
  if (ref.result === "inconclusive") { bump(`${part}: skipped, reference budget exhausted`); return; }
  if (ref.result === "error") { fail(part, `the reference fails: ${ref.message}`, svc); return; }
  let ok: boolean;
  if (main.result === "proved") ok = ref.result === "proved";
  else if (main.kind === "unreachable_goal") ok = ref.result === "unreachable_goal";
  else {
    const level = main.steps.length - 1 - (main.kind === "deadlock" || main.kind === "obligation" ? 0 : 1);
    ok = ref.result === "violation" && ref.level === level && ref.failures.some((f) => f.kind === main.kind && f.property === main.property);
  }
  if (!ok) { fail(part, `checker ${desc(main)}; reference ${JSON.stringify(ref).slice(0, 300)}`, svc); return; }
  bump(`${part}: agree, ${main.result === "violation" ? `violation/${main.kind}` : main.result}`);
  if (/order none|reorder/.test(svc)) {
    const fifo = check(unordered(svc), comp, { maxStates: BUDGET });
    if (fifo.result === "inconclusive") bump(`${part}: reordering against in order: skipped, budget exhausted`);
    else {
      const of = (r: Res) => (r.result !== "violation" || r.kind === "unreachable_goal" ? null : { kind: r.kind, level: r.steps.length - (r.kind === "deadlock" || r.kind === "obligation" ? 0 : 1) });
      const a = of(fifo), b = of(main), said = `with reordering ${desc(main)}, in order ${desc(fifo)}`;
      if (a && !b) fail(part, `${said}: a run in order is one with reordering`, svc);
      else if (a && b && b.level > a.level) fail(part, `${said}: the failure in order comes first`, svc);
      else if (!a && b && !["queue_full", "obligation", "deadlock"].includes(b.kind)) fail(part, `${said}: reordering added a failure of another kind`, svc);
      else bump(`${part}: compared with the program in order: ${desc(fifo) === desc(main) ? "the same" : `${b?.kind ?? main.result} for ${a?.kind ?? fifo.result}`}`);
    }
  }
  for (const f of ["loss 1 on be", "loss any", "reorder", "order none"]) if (svc.includes(f)) bump(`${part}: programs with '${f}'`);
  if (main.result === "violation" && main.steps.length) {
    const r = runComponent(svc, comp, { trace: main.steps });
    if (r.result !== "violation" || JSON.stringify(r.steps) !== JSON.stringify(main.steps)) fail(part, `viz run does not reproduce the counterexample (${r.result})`, svc);
    else {
      bump(`${part}: counterexample replayed by viz run`);
    }
  }
}

for (const seed of sh.seeds) {
  const g = generate(seed);
  const backend = /requires be: B/.test(g.service);
  const ports = backend ? "cli, be" : "cli";
  const fail = (part: string, why: string, svc: string) => {
    disagreements++;
    console.log(`DISAGREE seed ${seed} (${part}): ${why}`);
    if (verbose) console.log(`--- service\n${svc}--- component\n${g.component}`);
  };

  // ---- part 1: the 0.x faults written with `on`
  {
    const m = FAULTS.exec(g.service);
    const [loss, dup] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
    const named = `  faults { loss ${loss} on cli, dup ${dup} on ${ports} }`;
    const svc = m ? g.service.replace(FAULTS, named) : g.service.replace(/\n}\n$/, `\n${named}\n}\n`);
    const a = check(g.service, g.component, { maxStates: BUDGET });
    const b = check(svc, g.component, { maxStates: BUDGET });
    if (a.result === "inconclusive" || b.result === "inconclusive") bump("same faults: skipped, a budget exhausted");
    else if (a.result === "error" || b.result === "error") { if (a.result !== b.result) fail("same faults", `${a.result} against ${b.result}`, svc); else bump("same faults: both errors"); }
    else {
      const same = a.result === b.result && (a.result !== "violation" || (b.result === "violation" && a.kind === b.kind && a.property === b.property && a.steps.length === b.steps.length));
      if (!same) fail("same faults", `0.x checker ${desc(a)}, step-function checker ${desc(b)}`, svc);
      else bump(`same faults: agree, ${a.result === "violation" ? `violation/${a.kind}` : a.result}`);
    }
  }

  // ---- part 2: faults the 0.x language cannot write
  {
    const rnd = pick(seed);
    const choose = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
    const faults: string[] = [];
    let svc = g.service.replace(FAULTS, "").replace(/\n\n+}/g, "\n}");
    if (backend && rnd() < 0.5) faults.push(`loss ${choose(["1", "any"])} on be`);
    if (rnd() < 0.4) faults.push(`loss ${choose(["1", "any"])} on cli`);
    if (rnd() < 0.3) faults.push(`dup 1 on ${choose(backend ? ["cli", "be"] : ["cli"])}`);
    // reordering matters on a queue of 2: `order none` on the client contract, or a reorder budget
    const two = /contract C \{[^}]*queue 2/.test(svc);
    if (two && rnd() < 0.4) svc = svc.replace(/(contract C \{[^]*?)(  queue 2)/, "$1  order none\n$2");
    else if (rnd() < 0.5) faults.push(`reorder ${choose([1, 2])}${backend && rnd() < 0.3 ? " on cli" : ""}`);
    if (!faults.length && !/order none/.test(svc)) faults.push("loss any on cli");
    if (faults.length) svc = svc.replace(/\n}\n$/, `\n  faults { ${faults.join(", ")} }\n}\n`);
    compareWithReference("new faults", svc, g.component, fail);
  }

  // ---- part 3: writers
  {
    const w = writer(seed);
    compareWithReference("writers", w.service, w.component, (part, why, svc) => {
      disagreements++;
      console.log(`DISAGREE seed ${seed} (${part}): ${why}`);
      if (verbose) console.log(`--- service\n${svc}--- component\n${w.component}`);
    });
  }
}
({ disagreements } = endOfSeeds(sh, { disagreements, tally }));
console.log(`faults differential test: ${count} random programs (seeds ${from}..${from + count - 1}) in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const [k, v] of [...tally].sort()) console.log(`  ${k}: ${v}`);
const skipped = [...tally].filter(([k]) => k.includes("skipped")).reduce((a, [, v]) => a + v, 0);
if (disagreements) { console.log(`faults differential test FAILED: ${disagreements} disagreement(s)`); process.exit(1); }
if (skipped > count / 5) { console.log(`faults differential test FAILED: too many skipped (${skipped})`); process.exit(1); }
if (![...tally.keys()].some((k) => k.startsWith("writers: compared with the program in order"))) { console.log("faults differential test FAILED: no reordering program was compared with its in-order form"); process.exit(1); }
console.log("faults differential test PASSED: both ways of writing a fault agree, and the checker agrees with the reference");
