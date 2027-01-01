// `new` is a value never seen before (docs/design/item5-proof.md, Lemma 11): it differs from every value that the handler holds, also from
// one that left the state when the step began. The message that a handler takes is not in its queue any more, and the conversation whose
// timeout it handles is closed.
//   - each program compares a `new` with one value that a handler may hold, in two forms: in the first "they are equal" breaks the property,
//     which is proved; in the second "they are not", which breaks it. By the rule before this one `viz check` had the one or the other wrong;
//   - each form of the search gives that verdict: the default one, with every order of the loops, `--brokers` native and reference,
//     `--accelerate`, two workers; the engine of `--engine bdd` takes no `new`. The reference whose `new` never repeats gives it too;
//   - `viz run` replays each counterexample, and the runtime with the generated code and random values breaks the property with it, and does
//     what the model does on a trace to every branch of the program (differential/play-new.ts);
//   - a value that left the component comes back from the client when another `new` has its name, in the model and in the runtime (Lemma 12);
//   - mutations: each part of the rule left out, and the program that finds it.
//   tsx test/new-values.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compare, inProcess, load, loadGenerated, semantics, traces } from "../../../test/conformance/harness.js";
import type { CheckOptions } from "../src/check/explore.js";
import { check, disposeWorkers, runComponent } from "../src/check/oracle.js";
import { Semantics, opaqueIn, type Action } from "../src/run/step.js";
import { playNew } from "./differential/play-new.js";
import { referenceKeyed } from "./differential/reference.js";
import { eachMutant, type Mutation } from "./mutant.js";

let failures = 0;
const line = (ok: boolean, what: string): void => { if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };

/** `component`: with the message that the client gets when the two values are equal, and the one when they are not. `broker`, `timed`: what the
 *  reference, or the player with random values, does not take */
interface Case { name: string; service: string; component(equal: string, not: string): string; broker?: true; timed?: true; orders?: true }
const GO = "contract Ask { message Go  message Ok  message Bad  protocol { initial I  I ? Go -> B  B ! Ok -> I  B ! Bad -> I } }";
const OUT = "contract Out { message Ok  message Bad  queue 2  protocol { initial I  I ? Ok -> I  I ? Bad -> I } }";
const TWO = "message B  message Ok  message Bad  queue 2  protocol { initial I  I ? A -> J  J ? B -> K  K ! Ok -> I  K ! Bad -> I }";
const JOBS = `type T = opaque  type K = opaque
contract Deliver { key m: K  message Job(b: T)  message Ack  message Nack  queue 1  protocol { initial Ready  Ready ? Job -> Working  Working ! Ack -> Done  Working ! Nack -> Ready } }
${OUT}`;
const asked = (up: string, rest = "", port = ""): string => `type T = opaque
${GO}
contract Up { ${up} }
service S { provides cli: Ask  requires up: Up${port}  ${rest}  property p: never cli!Bad }`;
const CASES: Case[] = [
  { name: "a field, on a port that the component requires",
    service: asked("message Q  message A(v: T)  protocol { initial I  I ? Q -> W  W ! A -> I }"),
    component: (x, y) => `component C for S { var mine: T  on cli?Go { send up!Q }  on up?A(v) { mine = new  if mine == v { send cli!${x} } else { send cli!${y} } } }` },
  { name: "a field, in a `key exchange`",
    service: asked("key exchange  message Q  message A(v: T)  protocol { initial I  I ? Q -> W  W ! A -> D }"),
    component: (x, y) => `component C for S { var mine: T  on cli?Go { send up!Q }  on up?A(v) { mine = new  if mine == v { send cli!${x} } else { send cli!${y} } } }` },
  { name: "a field, on a keyed port",
    service: asked("key k: T  message Q  message A(v: T)  protocol { initial I  I ? Q -> W  W ! A -> D }", "", " max 1"),
    component: (x, y) => `component C for S { var mine: T  on cli?Go { mine = new  send up[mine]!Q }
  on up[k]?A(v) { mine = new  if v == k { send cli!Ok } else { if mine == v { send cli!${x} } else { send cli!${y} } } } }` },
  { name: "the key of a conversation that this message ends",
    service: asked("key k: T  message Q  message A  protocol { initial I  I ? Q -> W  W ! A -> D }", "", " max 1"),
    component: (x, y) => `component C for S { var mine: T  on cli?Go { mine = new  send up[mine]!Q  mine = none }  on up[k]?A { mine = new  if mine == k { send cli!${x} } else { send cli!${y} } } }` },
  { name: "the key of a conversation closed by its timeout", timed: true,
    service: asked("key k: T  message Q  message A  message Late  protocol { initial I  I ? Q -> W  W ! A -> D  W after 5s ! Late -> D }", "time { timer lag 0ms }", " max 1"),
    component: (x, y) => `component C for S { var mine: T  on cli?Go { mine = new  send up[mine]!Q  mine = none }  on up[k]?A { send cli!Ok }
  on up[k]?Late { mine = new  if mine == k { send cli!${x} } else { send cli!${y} } } }` },
  { name: "a field, on a port that the component provides, with the client's next message on its way",
    service: `type T = opaque\ncontract Give { message A(v: T)  ${TWO} }\nservice S { provides cli: Give  property p: never cli!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var same: bool  on cli?A(v) { mine = new  same = mine == v }  on cli?B { if same { send cli!${x} } else { send cli!${y} } } }` },
  { name: "the sender of a message, with the client's next one on its way",
    service: `type T = opaque\ncontract Give { message A  ${TWO} }\nservice S { provides cli: Give from T  allow { cli?A by any  cli?B by any }  property p: never cli!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var same: bool  on cli?A from who { mine = new  same = mine == who }  on cli?B { if same { send cli!${x} } else { send cli!${y} } } }` },
  { name: "a field, on a port with `dedup` and a copy left",
    service: `type T = opaque\ncontract Give { message A(v: T)  ${TWO} }\nservice S { provides cli: Give dedup  property p: never cli!Bad  faults { dup 1 } }`,
    component: (x, y) => `component C for S { var mine: T  var same: bool  on cli?A(v) { mine = new  same = mine == v }  on cli?B { if same { send cli!${x} } else { send cli!${y} } } }` },
  { name: "a field of an answer that comes twice or late",
    service: asked("message Q  message A(v: T)  queue 2  protocol { initial I  I ? Q -> W  W ! A -> I }", "faults { dup 1 on up, reorder 1 on up }"),
    component: (x, y) => `component C for S { var mine: T  on cli?Go { send up!Q }  on up?A(v) { mine = new  if mine == v { send cli!${x} } else { send cli!${y} } } }` },
  // (by the rule before, the counterexample of the search was none when it was played again, and `viz check` ended with an internal error)
  { name: "a field of a job that the broker may send again", broker: true,
    service: `${JOBS}\nservice S { provides jobs: Deliver max 1  requires out: Out  faults { redeliver on jobs, dead_letter 2 on jobs, dup 1 on jobs }  property p: never out!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var once: bool  on jobs[m]?Job(b) { send jobs[m]!Ack  if not once { once = true  mine = new  if mine == b { send out!${x} } else { send out!${y} } } } }` },
  { name: "a field of a job on a port with `redeliver` and `dedup`", broker: true,
    service: `${JOBS}\nservice S { provides jobs: Deliver max 1 dedup  requires out: Out  faults { redeliver on jobs }  property p: never out!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var once: bool  on jobs[m]?Job(b) { send jobs[m]!Ack  if not once { once = true  mine = new  if mine == b { send out!${x} } else { send out!${y} } } } }` },
  { name: "the argument of a `pure` external, and its answer",
    service: asked("message Q  message A(v: T)  protocol { initial I  I ? Q -> W  W ! A -> I }", "external pure f(x: T): bool"),
    component: (x, y) => x === "Bad" ? `component C for S { var mine: T  var a: bool  on cli?Go { send up!Q }  on up?A(v) { a = f(v)  mine = new  if mine == v { send cli!Bad } else { send cli!Ok } } }`
      : `component C for S { var mine: T  var a: bool  var b: bool  on cli?Go { send up!Q }  on up?A(v) { a = f(v)  mine = new  b = f(mine)  if a == b { send cli!${x} } else { send cli!${y} } } }` },
  { name: "an element that the handler takes out of a set first", orders: true,
    service: `type T = opaque\ncontract Give { message A(v: T)  message Ok  message Bad  protocol { initial I  I ? A -> B  B ! Ok -> I  B ! Bad -> I } }
contract Up { message Q  message A  protocol { initial I  I ? Q -> W  W ! A -> I } }\nservice S { provides cli: Give  requires up: Up  property p: never cli!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var s: set T max 1  var same: bool  on cli?A(v) { if size(s) == 0 { add v to s }  send up!Q }
  on up?A { same = false  for x in s { remove x from s  mine = new  if mine == x { same = true } }  if same { send cli!${x} } else { send cli!${y} } } }` },
  { name: "the key and a field of an entry that the handler removes first", orders: true,
    service: `type T = opaque\ncontract Give { message A(v: T, w: T)  message Ok  message Bad  protocol { initial I  I ? A -> B  B ! Ok -> I  B ! Bad -> I } }
contract Up { message Q  message A  protocol { initial I  I ? Q -> W  W ! A -> I } }\nservice S { provides cli: Give  requires up: Up  property p: never cli!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var old: T  var m: map T -> { f: T } max 1  var same: bool  on cli?A(v, w) { if size(m) == 0 { m[v] = { f: w } }  send up!Q }
  on up?A { same = false  for x in m { old = m[x].f  remove m[x]  mine = new  if mine == x or mine == old { same = true }  old = none }  if same { send cli!${x} } else { send cli!${y} } } }` },
  { name: "the key of an entry whose timer fires, removed first", timed: true,
    service: `type T = opaque\ncontract Give { message A(v: T)  message Ok  message Bad  protocol { initial I  I ? A -> B  B ! Ok -> I  B ! Bad -> I } }\nservice S { provides cli: Give  time { timer lag 0ms }  property p: never cli!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var m: map T -> { t: timer } max 1  on cli?A(v) { if size(m) == 0 { m[v] = { }  start m[v].t after 5s } else { send cli!Ok } }
  on m[j].t { remove m[j]  mine = new  if mine == j { send cli!${x} } else { send cli!${y} } } }` },
  { name: "the key of the instance, in a `per` component",
    service: `type T = opaque\ncontract Give { key k: T  message A  message Ok  message Bad  protocol { initial I  I ? A -> B  B ! Ok -> I  B ! Bad -> I } }\nservice S { provides cli: Give  property p: never cli!Bad }`,
    component: (x, y) => `component C for S per k: T { var mine: T  on cli?A { mine = new  if mine == k { send cli!${x} } else { send cli!${y} } } }` },
  { name: "a value that `new` made in the same step, kept by a loop alone", orders: true,
    service: `type T = opaque\n${GO}\nservice S { provides cli: Ask  property p: never cli!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var s: set T max 1  var same: bool  on cli?Go { mine = new  add mine to s  mine = none  same = false
    for x in s { remove x from s  mine = new  if mine == x { same = true } }  mine = none  if same { send cli!${x} } else { send cli!${y} } } }` },
  { name: "the value of an event of the same step, in `only if`",
    service: `type T = opaque\ncontract Ask { message Go  message R(v: T)  protocol { initial I  I ? Go -> B  B ! R -> I } }
contract Up { message Q  message A(v: T)  protocol { initial I  I ? Q -> W  W ! A -> I } }\nservice S { provides cli: Ask  requires up: Up  property p: cli!R(x) only if up?A(x) }`,
    component: (x) => `component C for S { var mine: T  on cli?Go { send up!Q }  on up?A(v) { mine = new  ${x === "Bad" ? "send cli!R(v)" : "send cli!R(mine)"}  mine = none } }` },
];
const FORMS: [name: string, opts: CheckOptions][] = [["default", {}], ["every order", { everyOrder: true }], ["--brokers native", { brokers: "native" }], ["--brokers reference", { brokers: "reference" }],
  ["--accelerate", { accelerate: true }], ["--workers 2", { workers: 2 }]];
const say = (r: ReturnType<typeof check>): string => (r.result === "violation" ? `violation ${r.kind} ${r.property ?? ""}` : r.result === "error" ? `error ${r.errors[0]!.code}` : r.result);
/** what a check says, an internal error too: by the rule before, one program ended with "the replay does not reproduce the violation" */
const said = (by: typeof check, ...x: Parameters<typeof check>): string => { try { return say(by(...x)); } catch (e) { return `throws "${(e as Error).message}"`; } };
const WANT = ["proved", "violation property p"] as const;
const text = (c: Case, form: 0 | 1): string => (form === 0 ? c.component("Bad", "Ok") : c.component("Ok", "Bad"));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-new-"));
try {
  let n = 0;
  for (const c of CASES) for (const form of [0, 1] as const) {
    const component = text(c, form), bad: string[] = [];
    for (const [name, opts] of FORMS) { const got = said(check, c.service, component, opts); if (got !== WANT[form]) bad.push(`${name}: ${got}`); }
    const name = `${c.name}, ${form === 0 ? "equal is bad: proved" : "not equal is bad: violated"}`;
    if (bad.some((x) => x.includes("throws"))) { line(false, `${name}: ${bad.join("; ")}`); continue; }
    const e4 = say(check(c.service, component, { engine: "bdd" }));
    if (e4 !== "error type.outside_e4") bad.push(`--engine bdd: ${e4}`);
    const r = check(c.service, component), pair = load(c.service, component), generated = await loadGenerated(pair, tmp, `m${n++}`);
    if (!c.timed && !c.broker) {
      const ref = referenceKeyed(c.service, component, { everNew: true, maxStates: 50_000 });
      const ok = form === 0 ? ref.result === "proved" : ref.result === "violation" && r.result === "violation" && ref.level === r.steps.length - 2 && ref.failures.some((f) => f.kind === "property" && f.property === "p");
      if (!ok) bad.push(`the reference: ${JSON.stringify(ref)}`);
    }
    let played = 0;
    const play = (on: Parameters<typeof playNew>[2], ends?: string): string | null =>
      playNew(pair, generated, on, { ends }) ?? (c.service.includes("external pure") ? null : playNew(pair, generated, on, { ends, remembered: { sent: 0, renamed: 0 } }));
    const plays = async (steps: { act: unknown; externals?: readonly { result: boolean }[] }[] | null, all: ReturnType<typeof traces>["traces"]): Promise<void> => {
      for (const t of [...(steps ? [{ target: "counterexample", steps: steps.map((s) => ({ act: s.act as never, externals: (s.externals ?? []).map((x) => x.result) })) }] : []), ...all]) {
        const diff = c.broker ? await compare(pair, t, inProcess(generated, pair.service, `e${++played}`)) : (played++, play(t.steps, steps && t.target === "counterexample" ? "property p" : undefined));
        if (diff) { bad.push(`the runtime, on the trace to "${t.target}": ${diff}`); break; }
      }
    };
    let cx: { act: unknown; externals?: readonly { result: boolean }[] }[] | null = null;
    if (r.result === "violation") {
      const again = runComponent(c.service, component, { trace: r.steps });
      if (again.result !== "violation" || JSON.stringify(again.steps) !== JSON.stringify(r.steps)) bad.push(`viz run does not replay the counterexample (${again.result})`);
      cx = r.steps.filter((s) => s.act) as never;
    }
    await plays(cx, traces(pair, 300).traces);
    line(bad.length === 0, `${name} (${played} traces on the runtime)${bad.length ? `: ${bad.slice(0, 3).join("; ")}` : ""}`);
  }

  // ---- a value that left the component and comes back: the client gets three tokens, the component keeps the last one, and the client sends the
  // first one. In the model the third `new` has the name that the first one had, and the value that comes back is a new one: two values, as in the runtime
  const service = `type T = opaque\ncontract Give { message Go  message Token(v: T)  message Back(v: T)  message Ok  message Bad
  protocol { initial I  I ? Go -> B  B ! Token -> I  I ? Back -> C  C ! Ok -> I  C ! Bad -> I } }\nservice S { provides cli: Give  property p: never cli!Bad }`;
  const component = `component C for S { var mine: T  on cli?Go { mine = new  send cli!Token(mine) }  on cli?Back(v) { if mine == v { send cli!Ok } else { send cli!Bad } } }`;
  const pair = load(service, component), generated = await loadGenerated(pair, tmp, "back"), sem = semantics(pair, undefined, true), steps: { act: Action }[] = [], names: unknown[] = [];
  const first = sem.initial();
  let s = first.k === "ok" ? first.state : null;
  const go = (act: Action): void => { const r = sem.step(s!, act); steps.push({ act }); if (r.k === "ok") s = r.state; };
  for (let k = 0; k < 3; k++) { go({ type: "env_send", port: "cli", msg: "Go", values: [] }); go({ type: "deliver", port: "cli" }); go({ type: "env_receive", port: "cli" }); names.push(s!.v.mine); }
  const back = sem.enabled(s!, () => [...opaqueIn(s), sem.freshValue(s!)]).filter((a): a is Action & { type: "env_send" } => a.type === "env_send" && a.msg === "Back" && a.values[0] !== s!.v.mine);
  for (const act of back) { go(act); go({ type: "deliver", port: "cli" }); }
  const count = { sent: 0, renamed: 0 }, diff = playNew(pair, generated, steps, { ends: "property p", remembered: count });
  line(diff === null && back.length === 1 && names[0] === names[2] && names[0] !== names[1] && count.renamed === 1,
    `a value that left comes back when another has its name (the tokens are ${names.join(", ")}, the value that comes back is ${back.map((a) => a.values[0]).join(" or ")}): two values in the model and in the runtime${diff ? `: ${diff}` : ""}`);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); disposeWorkers(); }

/** a step inside a step, as a host's answer that delivers to another entity makes it: the `new` after it avoids the values of the outer step's
 *  state. Null, or what is wrong */
function nested(make: typeof Semantics): string | null {
  const { service, impl, opts } = semantics(load("type T = opaque\ncontract Give { message A(v: T)  message Ok  protocol { initial I  I ? A -> B  B ! Ok -> I } }\nservice S { provides cli: Give  external f(x: T): bool }",
    "component C for S { var mine: T  var a: bool  on cli?A(v) { a = f(v)  mine = new  send cli!Ok } }")), sem = new make(service, impl, opts);
  const first = sem.initial();
  if (first.k !== "ok") return first.k;
  const given = sem.step(first.state, { type: "env_send", port: "cli", msg: "A", values: ["#1"] });
  if (given.k !== "ok") return given.k;
  const r = sem.step(given.state, { type: "deliver", port: "cli" }, () => { sem.step(first.state, { type: "env_send", port: "cli", msg: "A", values: ["#7"] }); return true; });
  return r.k === "ok" && r.state.v.mine === "#2" ? null : `the value is ${r.k === "ok" ? r.state.v.mine : r.k}, and the handler holds #1`;
}
{ const bad = nested(Semantics); line(bad === null, `a step inside a step: \`new\` is no value of the outer one${bad ? `: ${bad}` : ""}`); }

// ---- the mutations: each gives another verdict on the program named, in one of its two forms or in both
const S = "run/step.ts" as const, RULE = "this.freshValue(before, made)";
const MUTATIONS: (Mutation & { finds: string[] | "nested" })[] = [
  { name: "`new` avoids the state without the message and the conversation that the step takes out of it", file: S, from: RULE, to: "this.freshValue(n, made)",
    finds: ["a field, on a port that the component requires", "a field, in a `key exchange`", "a field, on a keyed port", "the key of a conversation closed by its timeout", "the value of an event of the same step, in `only if`",
      "a field, on a port that the component provides, with the client's next message on its way", "the sender of a message, with the client's next one on its way", "a field of a job that the broker may send again"] },
  { name: "the fields of the message alone are avoided", file: S, from: RULE, to: 'this.freshValue({ ...n, last: [...n.last, { m: "", a: "args" in what ? what.args : [] }] }, made)', finds: ["the key of a conversation closed by its timeout"] },
  { name: "the key of the conversation alone is avoided", file: S, from: RULE, to: "this.freshValue({ ...n, uk: [[what.key ?? null]] }, made)", finds: ["a field, on a port that the component requires"] },
  { name: "a value made before in the step is not avoided", file: S, from: RULE, to: "this.freshValue(before)", finds: ["a value that `new` made in the same step, kept by a loop alone"] },
  { name: "the state is the one of a step that the handler's external made", file: S, from: RULE, to: "this.freshValue(this.before!, made)", finds: "nested" },
];
await eachMutant(MUTATIONS, async (m, mutated, from) => {
  const finds = (m as (typeof MUTATIONS)[number]).finds;
  const missed = finds === "nested" ? (nested(((await from("run/step.ts")) as { Semantics: typeof Semantics }).Semantics) ? [] : ["the step inside a step"]) : finds.filter((name) => {
    const c = CASES.find((x) => x.name === name);
    if (!c) throw new Error(`no program "${name}"`);
    return ([0, 1] as const).every((form) => said(mutated, c.service, text(c, form)) === WANT[form]);
  });
  line(missed.length === 0, `mutation: ${m.name}${missed.length ? `: not seen by ${missed.join("; ")}` : ""}`);
});
console.log(failures ? `new values FAILED: ${failures}` : "new values PASSED: `new` is none of the values that a handler holds, in every form of the search, in viz run and in the runtime");
process.exit(failures ? 1 : 0);
