// Engine E4 (0.1, step 15): wide integer ranges, which the default engine lists value by value. The differential test
// against the default engine on small ranges is test/differential/run-e4.ts; here, ranges up to 10^9, the refusals
// and the command line.
//   tsx test/e4.ts
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check as checkAny, runComponent } from "../src/check/oracle.js";
import { digestOf, golden, record } from "./differential/e4-golden.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => {
  if (ok) passes++; else failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};
type R = ReturnType<typeof checkAny> & { engine?: string };
/** every program given to E4 here, with a digest of its result: gate G4 compares them at the end */
const digests: Record<string, string> = {};
const check = (s: string, c: string, opts: Parameters<typeof checkAny>[2] = {}) => {
  const r = checkAny(s, c, opts);
  if (opts.engine === "bdd") digests[digestOf([s, c, opts])] = digestOf(r);
  return r;
};
const errs = (r: R) => (r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : "");
const show = (r: R) => r.result === "violation" ? `violation ${r.kind}${r.property ? ` of ${r.property}` : ""} in ${r.steps.length} steps` : r.result === "error" ? `error: ${errs(r)}` : r.result;
const actions = (r: R) => (r.result === "violation" ? r.steps.map((s) => (s as { action: string }).action) : []);
const bdd = (s: string, c: string) => check(s, c, { engine: "bdd" }) as R;
/** the counterexample is a trace that viz run replays step for step */
const replays = (s: string, c: string, r: R) => {
  if (r.result !== "violation") return false;
  const run = runComponent(s, c, { trace: r.steps });
  return run.result === "violation" && JSON.stringify(run.steps) === JSON.stringify(r.steps);
};

const BIG = 1_000_000_000;
const svc = (hi: number, prop = "never cli!Err") => `
type Big = int[0..${hi}]
contract Front {
  message Set(n: Big)
  message Ok
  message Err
  queue 1
  protocol { initial I  I ? Set -> W  W ! Ok -> I  W ! Err -> I }
}
service S {
  provides cli: Front
  property safe: ${prop}
}
`;
const comp = (body: string, vars = "  var x: Big = 0\n") => `
component C for S {
${vars}  on cli?Set(n) { ${body} }
}
`;

console.log("[wide ranges]");
{
  // one value in the middle of a range of 10^9
  const s = svc(BIG), c = comp("if n == 500000001 { send cli!Err } else { send cli!Ok }");
  const r = bdd(s, c);
  line(r.result === "violation" && r.engine === "bdd" && actions(r).some((a) => /Set\(n=500000001\)/.test(a)) && replays(s, c, r),
    `a trap at n = 500000001 in 0..10^9: ${show(r)}, ${actions(r)[1]}, replayed by viz run`);
  // two messages: the second must complete the first to a sum
  const sum = comp("if x + n == 1234567890 and x != n { send cli!Err } else { x = n  send cli!Ok }");
  const two = bdd(svc(BIG), sum);
  const sets = actions(two).filter((a) => /sends Set/.test(a)).map((a) => Number(/n=(\d+)/.exec(a)![1]));
  line(two.result === "violation" && sets.length === 2 && sets[0] + sets[1] === 1234567890 && replays(svc(BIG), sum, two),
    `a sum of two messages equal to 1234567890: ${show(two)}, values ${sets.join(" + ")}`);
  // proved over the whole range: the running maximum is never below the last value
  const max = comp("if n > x { x = n }  if x < n { send cli!Err } else { send cli!Ok }");
  const p = bdd(svc(BIG), max);
  line(p.result === "proved" && p.engine === "bdd", `the running maximum over 0..10^9: ${show(p)} (${p.result === "proved" ? p.states : 0} skeletons)`);
  // a range error at the top of the range: the witness picks values that overflow it
  const acc = comp("x = x + n  send cli!Ok");
  const e = bdd(svc(BIG, "never cli!Err"), acc);
  const vals = actions(e).filter((a) => /sends Set/.test(a)).map((a) => Number(/n=(\d+)/.exec(a)![1]));
  line(e.result === "violation" && e.kind === "runtime_error" && vals.reduce((a, b) => a + b, 0) > BIG && /outside int\[0\.\.1000000000\]/.test(e.detail) && replays(svc(BIG), acc, e),
    `an accumulator over 0..10^9 leaves its range: ${show(e)}: ${e.result === "violation" ? e.detail : ""}`);
  // a guard that keeps it in range: proved
  const guarded = comp("if x <= 1000000000 - n { x = x + n }  send cli!Ok");
  const g = bdd(svc(BIG), guarded);
  line(g.result === "proved", `the same accumulator, guarded: ${show(g)}`);
}

console.log("[the same verdict as the default engine, on a small range]");
{
  for (const [what, body] of [
    ["the trap", "if n == 5 { send cli!Err } else { send cli!Ok }"],
    ["the sum", "if x + n == 13 and x != n { send cli!Err } else { x = n  send cli!Ok }"],
    ["the maximum", "if n > x { x = n }  if x < n { send cli!Err } else { send cli!Ok }"],
    ["the accumulator", "x = x + n  send cli!Ok"],
  ] as const) {
    const e2 = check(svc(9), comp(body)) as R, e4 = bdd(svc(9), comp(body));
    const same = e2.result === e4.result && (e2.result !== "violation" || (e4.result === "violation" && e2.kind === e4.kind && e2.steps.length === e4.steps.length));
    line(same, `${what} over 0..9: E2 ${show(e2)}, E4 ${show(e4)}`);
  }
}

console.log("[the subset]");
{
  // taken since item 5 of 0.2 (milestone M1); test/e4-opaque.ts has its gates
  const opaque = checkAny(`
type T = opaque
contract Front {
  message Put(t: T)
  queue 1
  protocol { initial I  I ? Put -> I }
}
service S { provides cli: Front }
`, `component C for S { on cli?Put(t) { } }`, { engine: "bdd" }) as R;
  line(opaque.result === "proved" && opaque.engine === "bdd", `opaque values: ${show(opaque)}`);
  const keyed = check(`
type K = opaque
contract Front {
  key k: K
  message Put
  queue 1
  protocol { initial I  I ? Put -> I }
}
service S { provides cli: Front max 1 }
`, `component C for S { on cli[k]?Put { } }`, { engine: "bdd" }) as R;
  line(keyed.result === "error" && /it uses forms of 0\.1/.test(errs(keyed)), `a keyed port: ${errs(keyed)}`);
  const bound = bdd(svc(9, "cli?Set(v) precedes each cli?Set(v)"), comp("send cli!Ok"));
  line(bound.result === "error" && /binds an integer field/.test(errs(bound)), `a property that binds an integer: ${errs(bound)}`);
}

console.log("[limits: inconclusive, with the engine named]");
{
  const wide = comp("if x + n == 1234567890 and x != n { send cli!Err } else { x = n  send cli!Ok }");
  const nodes = check(svc(BIG), wide, { engine: "bdd", e4MaxNodes: 2000 }) as R & { max_states?: number; reason?: string };
  line(nodes.result === "inconclusive" && nodes.engine === "bdd" && nodes.max_states === 10_000_000 && /BDD nodes/.test(nodes.reason ?? ""),
    `a budget of 2000 nodes: ${nodes.result}, engine ${nodes.engine}, max_states ${nodes.max_states} (the shared default): ${nodes.reason}`);
  const states = check(svc(BIG), wide, { engine: "bdd", maxStates: 1 }) as R & { reason?: string };
  line(states.result === "inconclusive" && states.engine === "bdd", `a budget of 1 skeleton: ${states.result}, engine ${states.engine}`);
  const vars = (n: number) => Array.from({ length: n }, (_, i) => `  var v${i}: Big = 0\n`).join("");
  const places = check(svc(BIG), comp("send cli!Ok", vars(65)), { engine: "bdd" }) as R & { reason?: string };
  line(places.result === "inconclusive" && places.engine === "bdd" && /64 integer places/.test(places.reason ?? ""), `65 integer variables: ${places.result}: ${places.reason}`);
  const fits = check(svc(BIG), comp("v61 = n  send cli!Ok", vars(62)), { engine: "bdd" }) as R;
  line(fits.result === "proved" && fits.engine === "bdd", `62 integer variables, a message field and the client's last message (64 places): ${show(fits)}`);
}

console.log("[the command line]");
{
  const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const tsx = path.resolve(pkgDir, "..", "..", "node_modules", "tsx", "dist", "cli.mjs");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-e4-"));
  const sf = path.join(tmp, "s.viz"), cf = path.join(tmp, "c.viz");
  fs.writeFileSync(sf, svc(BIG));
  fs.writeFileSync(cf, comp("if n > x { x = n }  if x < n { send cli!Err } else { send cli!Ok }"));
  const out = spawnSync(process.execPath, [tsx, path.join(pkgDir, "src", "cli.ts"), "check", "--engine", "bdd", sf, cf], { encoding: "utf8" });
  const j = JSON.parse(out.stdout || "{}");
  line(out.status === 0 && j.result === "proved" && j.engine === "bdd", `viz check --engine bdd: exit ${out.status}, ${j.result}, engine ${j.engine}`);
  const bad = spawnSync(process.execPath, [tsx, path.join(pkgDir, "src", "cli.ts"), "check", "--engine", "sat", sf, cf], { encoding: "utf8" });
  line(bad.status === 2 && /--engine takes 'bdd'/.test(bad.stderr), `an unknown engine: exit ${bad.status}`);
}

console.log("[G4: the programs E4 accepted before item 5]");
if (process.argv.includes("--record")) record({ programs: digests });
{
  const old = Object.entries(golden().programs);
  const bad = old.filter(([k, v]) => digests[k] !== v);
  line(old.length === 15 && bad.length === 0, `${old.length} outputs of the programs above, byte for byte as before item 5${bad.length ? `: ${bad.length} differ or were not run` : ""}`);
}

console.log("");
if (failures) { console.log(`${failures} of ${failures + passes} checks FAILED`); process.exit(1); }
console.log(`all ${passes} checks passed`);
