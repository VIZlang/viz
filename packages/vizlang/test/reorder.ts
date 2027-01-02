// Messages out of order (`reorder N`, `order none`): which takes the search may leave out (docs/design/reorder-takes.md), and what
// reordering does to a verdict.
//   1. directed programs, with their exact answers: two that were `proved` until 0.1.2 and are not true, and one that needs no skip to go wrong;
//   2. the gate: the checker against an explorer with rules, handlers and queues of its own (reorder-model.ts) that leaves no take out, on
//      random contracts with loops, and on two families whose contracts have two ways, where the peer goes one and the component the other;
//   3. mutations: the old rule, a rule one message too wide, and others; each must fail the gate or a directed program.
//
//   tsx packages/vizlang/test/reorder.ts [--count N] [--from SEED] [--find]   (--find: the seeds that find each mutation)
import { check, runComponent } from "../src/check/oracle.js";
import { referenceKeyed } from "./differential/reference.js";
import { eachMutant, type Mutation } from "./mutant.js";
import { anyProgram, burst, crossed, explore, write, type Prog } from "./reorder-model.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 1500), from = Number(opt("--from") ?? 1), find = args.includes("--find");
type Check = typeof check;
type R = ReturnType<Check>;
let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
const show = (r: R) => `${r.result}${"kind" in r && r.kind ? `/${r.kind}` : ""}${"states" in r ? `, ${r.states} states` : ""}${"transitions" in r ? `, ${r.transitions} transitions` : ""}${"steps" in r && r.steps ? `, ${r.steps.length} steps` : ""}`;

// ---- 1. directed programs
/** The client that has taken the first Q sends N, M, N, M; one that has not sends M, N, M, N. The component answers each message with Q.
 *  In order the fifth Q always finds room. With one reordering: M N M N in flight, the second N comes first, then M, N and M. Taking the
 *  first N instead leaves M M N, whose second M is rejected: another run. */
const TWO_WAYS = (faults: string, order = "", body = "") => `${body ? "type Body = opaque\n" : ""}contract C {
  message K
  message M${body}
  message N${body}
  message Q
  queue 4${order}
  protocol {
    initial P0
    P0 ? K -> P1
    P1 ! Q -> C1
    P1 ? M -> P2  P2 ? N -> P3  P3 ? M -> P4  P4 ? N -> P5
    C1 ? N -> D1  D1 ! Q -> C2  C2 ? M -> D2  D2 ! Q -> C3  C3 ? N -> D3  D3 ! Q -> C4  C4 ? M -> D4  D4 ! Q -> C5
  }
}
service S {
  provides c: C
  ${faults}
  goal start: reach c?K
}
`;
const ANSWERS = (b = "") => `component W for S {
  on c?K { send c!Q() }
  on c?M${b} { send c!Q() }
  on c?N${b} { send c!Q() }
}
`;
/** A store answers with two messages. When the second comes first the gate rejects it, and it never comes again. */
const PARTS = (faults: string, order = "") => `contract Api { message Ask  message Answer  protocol { initial Idle  Idle ? Ask -> Busy  Busy ! Answer -> Idle } }
contract Store { message Get  message Part  message End  queue 2${order}  protocol { initial Idle  Idle ? Get -> First  First ! Part -> Second  Second ! End -> Idle } }
service S { provides api: Api  requires store: Store  property answered: after api?Ask respond api!Answer  ${faults} }
`;
const ASKED = "property answered: after api?Ask respond api!Answer";
const RELAY = "component W for S { on api?Ask { send store!Get() } on store?Part { } on store?End { send api!Answer() } }\n";
/** The client takes a copy of the first Q and goes on. On a `provides` port nothing tells it from the original, which keeps its place in
 *  the queue: the next Q finds none (docs/spec.md, "Out of order"). */
const COPY_FIRST = (faults: string) => `contract C { message K  message N  message Q  queue 1  protocol { initial A  A ? K -> B  B ! Q -> D  D ? N -> E  E ! Q -> F } }
service S { provides c: C  ${faults}  goal start: reach c?K }
`;
const EACH_Q = "component W for S { on c?K { send c!Q() } on c?N { send c!Q() } }\n";
interface Directed { name: string; service: string; component: string; want: string; index?: number }
const directed: Directed[] = [
  { name: "two ways, in order", service: TWO_WAYS(""), component: ANSWERS(), want: "proved, 57 states, 92 transitions" },
  { name: "two ways, reorder 1", service: TWO_WAYS("faults { reorder 1 on c }"), component: ANSWERS(), want: "violation/queue_full, 134 states, 11 steps", index: 3 },
  { name: "two ways, order none", service: TWO_WAYS("", "\n  order none"), component: ANSWERS(), want: "violation/queue_full, 116 states, 11 steps" },
  { name: "two ways, reorder 1, with a body that nobody reads", service: TWO_WAYS("faults { reorder 1 on c }", "", "(b: Body)"), component: ANSWERS("(b)"), want: "violation/queue_full, 334 states, 11 steps", index: 3 },
  { name: "two answers of a store, in order", service: PARTS(""), component: RELAY, want: "proved, 10 states, 11 transitions" },
  { name: "two answers of a store, reorder 1", service: PARTS("faults { reorder 1 on store }"), component: RELAY, want: "violation/obligation, 12 states, 8 steps", index: 1 },
  { name: "two answers of a store, order none", service: PARTS("", "  order none"), component: RELAY, want: "violation/obligation, 12 states, 8 steps", index: 1 },
  { name: "two answers of a store, in order, with no property", service: PARTS("").replace(ASKED, ""), component: RELAY, want: "proved, 10 states, 11 transitions" },
  { name: "two answers of a store, reorder 1, with no property", service: PARTS("faults { reorder 1 on store }").replace(ASKED, ""), component: RELAY, want: "violation/deadlock, 12 states, 8 steps", index: 1 },
  { name: "a copy taken before its original, in order", service: COPY_FIRST("faults { dup 1 on c }"), component: EACH_Q, want: "proved, 27 states, 40 transitions" },
  { name: "a copy taken before its original, reorder 1", service: COPY_FIRST("faults { dup 1 on c, reorder 1 on c }"), component: EACH_Q, want: "violation/queue_full, 30 states, 7 steps", index: 1 },
  // the same for the answers of the component: the store takes the second Q or R first (seed 127 of `burst`)
  { name: "a burst of answers that the peer takes out of order", ...write(burst(127)), want: "violation/obligation, 40 states, 8 steps" },
];
const wrong = (d: Directed, c: Check): string | null => {
  const r = c(d.service, d.component);
  if (show(r) !== d.want) return `${show(r)}, not ${d.want}`;
  if (r.result !== "violation") return null;
  const took = r.steps.flatMap((s) => { const a = (s as { act?: { index?: number } }).act; return a?.index ? [a.index] : []; });
  if (d.index !== undefined && JSON.stringify(took) !== JSON.stringify([d.index])) return `the counterexample takes the indexes ${took.join()}, not ${d.index}`;
  return null;
};
console.log("[directed programs]");
for (const d of directed) {
  const w = wrong(d, check);
  line(w === null, `${d.name}: ${w ?? d.want}`);
  const r = check(d.service, d.component);
  if (r.result === "violation") { const x = runComponent(d.service, d.component, { trace: r.steps }); line(x.result === "violation" && JSON.stringify(x.steps) === JSON.stringify(r.steps), `${d.name}: viz run gives the same steps`); }
}
// the reference explorer lists the takes itself (differential/takes.ts): it had left out the ones the checker did
for (const d of directed.filter((x) => x.name.startsWith("two ways, "))) {
  const e = referenceKeyed(d.service, d.component, { instances: 1, maxStates: 50_000 }), said = JSON.stringify(e).slice(0, 160);
  line(d.want.startsWith("proved") ? e.result === "proved" : e.result === "violation" && JSON.stringify(e).includes('"queue_full"'), `${d.name}: the reference explorer says the same (${said})`);
}

// ---- 2. the gate
const BUDGET = 20_000;
const families: Record<string, (seed: number) => Prog> = { any: anyProgram, crossed, burst };
/** what is wrong with the checker's answer, "" when nothing is, or null when a program is not compared (the typechecker refuses it, or a budget ends) */
function differs(p: Prog, c: Check): string | null {
  const w = write(p), r = c(w.service, w.component, { maxStates: BUDGET });
  if (r.result === "error" || r.result === "inconclusive") return null;
  const e = explore(p, BUDGET);
  if (e.result === "inconclusive") return null;
  const got = r.result === "violation" && r.kind !== "unreachable_goal" ? { kind: r.kind, property: r.property, level: r.steps.length - 1 - (r.kind === "deadlock" || r.kind === "obligation" ? 0 : 1) } : null;
  const says = r.result === "violation" ? r.kind : r.result;
  if (!got) return says === e.result ? "" : `${says} for ${e.result} ${e.failures?.[0]?.kind ?? ""}`;
  if (e.result !== "violation") return `${says} for ${e.result}`;
  if (e.level !== got.level) return `${says} at level ${got.level} for ${e.level}`;
  return e.failures!.some((f) => f.kind === got.kind && f.property === got.property) ? "" : `${says} for ${e.failures!.map((f) => f.kind).join()}`;
}
console.log("[the checker against an explorer of its own that leaves no take out]");
for (const [name, of] of Object.entries(families)) {
  const tally = new Map<string, number>(), bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
  let bad = 0, compared = 0, first = "";
  for (let s = from; s < from + count; s++) {
    const p = of(s), d = differs(p, check);
    if (d === null) { bump("not compared"); continue; }
    compared++;
    if (d) { bad++; first ||= `seed ${s}: ${d}\n${write(p).service}${write(p).component}`; }
    const e = explore(p, BUDGET);
    bump(e.result === "violation" ? e.failures![0].kind : e.result);
  }
  line(bad === 0 && compared > 0.9 * count, `${name}: ${compared} of ${count} programs compared, ${bad} differ (${[...tally].sort().map(([k, n]) => `${k} ${n}`).join(", ")})${first ? `\n${first}` : ""}`);
}

// ---- 3. mutations
const FILE = "run/step.ts" as const, SKIP = "text !== (was ?? JSON.stringify(qu[j - 1]))", PICK = "const takes = this.ports[i].contract.orderNone ? newTexts :";
// (To leave out every message with the text of the FIRST one is no mutation here: no program is known where it changes a verdict, and docs/design/reorder-takes.md
// does not claim that there is none. Lemma R2 is of index 1 alone.)
const mutations: (Mutation & { by: Record<string, number[]> })[] = [
  { name: "the rule until 0.1.2: a message with the text of any one before it", file: FILE, from: PICK, to: "const takes = true ? newTexts :", by: { crossed: [29, 449, 463], burst: [127, 406, 1193] } },
  { name: "one message too wide: the text of one of the two before it", file: FILE, from: SKIP, to: `${SKIP} && !(j > 1 && text === JSON.stringify(qu[j - 2]))`, by: { crossed: [29, 449, 463], burst: [406, 1193, 1212] } },
  { name: "only the queue to the component has the rule", file: FILE, from: "takes(fromComp,", to: "newTexts(fromComp,", by: { burst: [127, 406, 1193] } },
  { name: "only the queue to the peer has the rule", file: FILE, from: "takes(toComp,", to: "newTexts(toComp,", by: { crossed: [29, 449, 463] } },
  { name: "the last message is never taken out of order", file: FILE, from: "for (let j = 1; j < qu.length; j++) {\n    const text", to: "for (let j = 1; j < qu.length - 1; j++) {\n    const text", by: { any: [47, 335, 902], crossed: [1, 4, 8], burst: [8, 12, 17] } },
];
console.log("[mutations]");
await eachMutant(mutations, (m, mutated) => {
  const { by } = m as (typeof mutations)[number];
  if (find) {
    for (const f of Object.keys(families)) { const got: number[] = []; for (let s = from; s < from + count && got.length < 3; s++) if (differs(families[f](s), mutated)) got.push(s); console.log(`${m.name}: ${f} [${got.join(", ")}]`); }
    return;
  }
  const exact = directed.filter((d) => wrong(d, mutated)).map((d) => d.name);
  const seeds = Object.entries(by).flatMap(([f, ss]) => ss.map((s) => [f, s] as const)), lost = seeds.filter(([f, s]) => !differs(families[f](s), mutated)), noise = seeds.filter(([f, s]) => differs(families[f](s), check) !== "");
  line(seeds.length > 0 && !lost.length && !noise.length, `"${m.name}": found by ${seeds.map(([f, s]) => `${f} ${s}`).join(", ")}${exact.length ? `, and by ${exact.join("; ")}` : ""}${lost.length ? `; NOT by ${lost.map((x) => x.join(" ")).join(", ")}` : ""}`);
});

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
