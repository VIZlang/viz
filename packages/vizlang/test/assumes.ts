// What a verdict of `viz check` rests on, and what it does not say of several instances (docs/spec.md, "Brokers" and "Keys, conversations
// and instances"):
//   1. the rows of `assumes`: `kept_until_answered` for a port with a broker, `instances_apart_at_peer` for what a `per` component requires;
//   2. `warning.for_each_in_one_instance`: which forms of a property hold of all the instances together once each keeps them. Every form is tried on all the
//      pairs of short runs, in every order: no order of two that keep it breaks it, or there is one that does, and then the form has the warning;
//   3. each of them in the runtime: where the assumption is false, or with a second instance, the property that was proved fails.
// Each rule has mutations that the programs find.
//   npx tsx test/assumes.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check } from "../src/check/oracle.js";
import { eachAlone } from "../src/check/instances.js";
import { buildModel } from "../src/lang/typecheck.js";
import { parse } from "../src/lang/parser.js";
import { Runtime } from "../src/runtime/index.js";
import { renderText } from "../src/text.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { corpus } from "./broker-corpus.js";
import { eachMutant, type Mutation } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
const t0 = Date.now();
type Row = { assumption: string; ports: string[]; text: string };
type R = { result: string; kind?: string; property?: string; assumes?: Row[]; warnings?: string[]; warning_codes?: { code: string; values: Record<string, string> }[]; errors?: { message: string }[] };
const run = (chk: typeof check, svc: string, comp: string): R => {
  const r = chk(svc, comp) as R;
  if (r.result === "error") throw new Error(`a program of this test is refused: ${r.errors?.map((e) => e.message).join("; ")}\n${svc}\n${comp}`);
  return r;
};
const CODE = "warning.for_each_in_one_instance", OURS = ["kept_until_answered", "instances_apart_at_peer"];

// ---------------------------------------------------------------- the rows
const WORK = (name: string, dead = true) => `contract ${name} { key m: Job  message Do(b: int[0..1])  message Ack  ${dead ? "message Nack  " : ""}queue 1  protocol { initial I  I ? Do -> W  W ! Ack -> I  ${dead ? "W ! Nack -> I " : ""}} }`;
const LOG = "contract Log { message Done(b: int[0..1])  queue 1  protocol { initial I  I ? Done -> I } }";
const worker = (faults: string, o: { ports?: string; items?: string } = {}) => `type Job = opaque\n${WORK("Work")}\n${WORK("Late")}\n${LOG}\nservice S { provides jobs: Work${o.ports ?? ""}  faults { ${faults} }${o.items ?? ""} }`;
const ONE = "component X for S per m: Job { on jobs?Do(b) { send jobs!Ack } }", TWO = ONE.replace(" }\n", "").replace(/ }$/, "  on late?Do(b) { send late!Ack } }");
const PLAIN = "component X for S { on jobs[m]?Do(b) { send jobs[m]!Ack } }";
const PEER = "type Order = opaque\ntype Card = opaque\ncontract Cli { key o: Order  message Go  protocol { initial I  I ? Go -> I } }\ncontract Bare { message Ask  queue 1  protocol { initial I  I ? Ask -> I } }\ncontract Keyed { key c: Card  message Ask  queue 1  protocol { initial I  I ? Ask -> I } }\ncontract Hidden { key exchange  message Ask  queue 1  protocol { initial I  I ? Ask -> E } }\n";
const peers = (ports: string) => `${PEER}service S { provides cli: Cli  ${ports} }`, IDLE = "component X for S per o: Order { on cli?Go { } }";
const KEPT = "keeps each message that it has delivered until it takes the Ack", NOT = ": it does not remove one before, for its age, for want of space, by a purge", UNLESS = ", unless no other message of its key follows", COUNT = " or after a number of deliveries that the program does not declare";
const APART = " keeps the conversations of two instances of the component apart, also where both use the same key or the port has no key: each instance has its own run of the contract there";
const ROWS: [what: string, svc: string, comp: string, want: [string, string[], string][]][] = [
  ["a port with redeliver alone", worker("redeliver on jobs"), ONE, [["kept_until_answered", ["jobs"], `the broker behind jobs ${KEPT}${NOT}${COUNT}${UNLESS}`]]],
  ["a port with dead_letter", worker("redeliver on jobs, dead_letter 2 on jobs"), ONE, [["kept_until_answered", ["jobs"], `the broker behind jobs ${KEPT} or has made its last delivery${NOT}${UNLESS}`]]],
  ["two ports, one with dead_letter", worker("redeliver on jobs, redeliver on late, dead_letter 2 on late", { ports: "  provides late: Late" }), TWO, [["kept_until_answered", ["jobs", "late"], `the broker behind jobs, late ${KEPT}, or on late has made its last delivery${NOT}${COUNT}${UNLESS}`]]],
  ["a port with a broker and one with none", worker("redeliver on late, loss 1 on jobs", { ports: "  provides late: Late" }), TWO, [["kept_until_answered", ["late"], `the broker behind late ${KEPT}${NOT}${COUNT}${UNLESS}`]]],
  ["a component without per", worker("redeliver on jobs").replace("jobs: Work", "jobs: Work max 1"), PLAIN, [["kept_until_answered", ["jobs"], `the broker behind jobs ${KEPT}${NOT}${COUNT}${UNLESS}`]]],
  ["no broker, and nothing required", worker("loss 1 on jobs"), ONE, []],
  ["a broker, and a port that it requires", worker("redeliver on jobs", { items: "  requires log: Log" }), ONE, [["kept_until_answered", ["jobs"], `the broker behind jobs ${KEPT}${NOT}${COUNT}${UNLESS}`], ["instances_apart_at_peer", ["log"], `the peer of log${APART}`]]],
  ["a port with no key", peers("requires up: Bare"), IDLE, [["instances_apart_at_peer", ["up"], `the peer of up${APART}`]]],
  ["a port with a key", peers("requires up: Keyed max 1"), IDLE, [["instances_apart_at_peer", ["up"], `the peer of up${APART}`]]],
  ["a port with a hidden key", peers("requires up: Hidden"), IDLE, [["instances_apart_at_peer", ["up"], `the peer of up${APART}`]]],
  ["three ports", peers("requires a: Bare  requires b: Keyed max 1  requires c: Hidden"), IDLE, [["instances_apart_at_peer", ["a", "b", "c"], `the peer of a, b, c${APART}`]]],
  // (a log gives nothing back to who appends to it)
  ["a log that it appends to, and a port that it requires", peers("requires out: Keyed max 1  requires up: Bare  faults { log on out }"), IDLE, [["instances_apart_at_peer", ["up"], `the peer of up${APART}`]]],
  ["the same component without per", peers("requires up: Bare").replace("cli: Cli", "cli: Cli max 1"), "component X for S { on cli[o]?Go { } }", []],
  ["per, and nothing required", peers(""), IDLE, []],
];
const rowsWrong = (chk: typeof check): string | null => {
  for (const [what, svc, comp, want] of ROWS) {
    const r = run(chk, svc, comp), got = (r.assumes ?? []).filter((a) => OURS.includes(a.assumption)).map((a) => [a.assumption, a.ports, a.text]);
    if (r.result !== "proved") throw new Error(`${what}: ${JSON.stringify(r).slice(0, 300)}`);
    if (JSON.stringify(got) !== JSON.stringify(want)) return `${what}: ${JSON.stringify(got)}`;
    if (!r.assumes && "assumes" in r) return `${what}: an empty 'assumes'`;
  }
  // a result that is not a proof rests on nothing
  const bad = run(chk, worker("redeliver on jobs", { items: "  requires log: Log  property no: never jobs!Ack" }), ONE);
  return bad.result !== "violation" ? "no violation" : bad.assumes ? "a violation has 'assumes'" : null;
};
console.log("[the rows of assumes]");
{
  const bad = rowsWrong(check);
  line(bad === null, `${ROWS.length} programs: each row with its ports and its text, with a proof only${bad ? `: ${bad}` : ""}`);
  const text = renderText(check(ROWS[6][1], ROWS[6][2]) as never).split("\n");
  line(ROWS[6][3].every(([, , t]) => text.includes(`  assuming: ${t}`)), "the text output has them");
}

// ---------------------------------------------------------------- the warning: which forms
/** A form of a property, over the letters of its runs: a send of the component each, or "." for 1 ms. A step of `groups` is one handler run */
interface Form { text: string; letters: string[]; together: boolean; most: number }
const SEND: Record<string, string> = { a: "A(0)", b: "A(1)", x: "B(0)", y: "B(1)", s: "S", t: "T" };
const FORMS: Form[] = [
  { text: "never u[c]!A", letters: ["a", "s"], together: true, most: 3 },
  { text: "at_most 0 u[c]!A", letters: ["a", "s"], together: true, most: 3 },
  { text: "per u[c]!S: at_most 0 u[c]!A", letters: ["a", "s"], together: true, most: 3 },
  { text: "at_most 1 u[c]!A", letters: ["a", "s"], together: false, most: 3 },
  { text: "at_most 2 u[c]!A", letters: ["a"], together: false, most: 4 },
  { text: "per u[c]!S: at_most 1 u[c]!A", letters: ["a", "s"], together: false, most: 4 },
  { text: "after u[c]!S until u[c]!T: never u[c]!A", letters: ["a", "s", "t"], together: false, most: 3 },
  { text: "after u[c]!S until u[c]!T: at_most 1 u[c]!A", letters: ["a", "s", "t"], together: false, most: 4 },
  { text: "u[c]!A precedes u[c]!B", letters: ["a", "x", "s"], together: true, most: 4 },
  { text: "u[c]!A precedes each u[c]!B", letters: ["a", "x"], together: false, most: 4 },
  { text: "u[c]!A(v) precedes each u[c]!B(v)", letters: ["a", "b", "x", "y"], together: false, most: 4 },
  { text: "first u[c]!A precedes each u[c]!B", letters: ["a", "x", "s"], together: true, most: 4 },
  { text: "first u[c]!A(v) precedes each u[c]!B(v)", letters: ["a", "b", "x", "y"], together: false, most: 4 },
  { text: "first u[c]!A(v) precedes each u[c]!B(_)", letters: ["a", "b", "x", "y"], together: true, most: 4 },
  { text: "after u[c]!A never u[c]!B", letters: ["a", "x"], together: false, most: 3 },
  { text: "after u[c]!A respond u[c]!B", letters: ["a", "x", "s"], together: true, most: 4 },
  { text: "after u[c]!A(v) respond u[c]!B(v)", letters: ["a", "b", "x", "y"], together: false, most: 4 },
  { text: "after u[c]!A respond u[c]!B within 1ms", letters: ["a", "x", "."], together: true, most: 5 },
  { text: "after u[c]!A(v) respond u[c]!B(v) within 1ms", letters: ["a", "b", "x", "y", "."], together: false, most: 4 },
  { text: "u[c]!A precedes each u[c]!B within 1ms", letters: ["a", "x", "."], together: false, most: 4 },
  { text: "at_most 1 u[c]!A within 1ms", letters: ["a", "."], together: false, most: 4 },
  { text: "after u[c]!S for 1ms: never u[c]!A", letters: ["a", "s", "."], together: false, most: 4 },
  { text: "after u[c]!S for 1ms: at_most 1 u[c]!A", letters: ["a", "s", "."], together: false, most: 4 },
  { text: "u[c]!B only if u[c]!A", letters: ["ax", "a", "x"], together: true, most: 4 },
  { text: "always last(u[c]!A(v): v) <= 0", letters: ["a", "b"], together: true, most: 4 },
  { text: "always first(u[c]!A(v): v) == 0", letters: ["a", "b"], together: true, most: 4 },
  { text: "always last(u[c]!A(v): v) >= last(u[c]!B(v): v)", letters: ["a", "b", "x", "y"], together: false, most: 4 },
  { text: "always last(u[c]!A(v): v) <= first(u[c]!A(v): v)", letters: ["a", "b"], together: false, most: 4 },
  { text: "always 2 * last(u[c]!A(v): v) - last(u[c]!A(w): w) <= 0", letters: ["a", "b"], together: true, most: 4 },
  { text: "always count(u[c]!A) bound 1 >= 0", letters: ["a", "s"], together: false, most: 3 },
  { text: "always sum(u[c]!B(v): v) bound 2 <= sum(u[c]!A(v): v) bound 2", letters: ["b", "y"], together: false, most: 4 },
];
/** Every run of at most `most` letters, and whether the checker's monitor keeps the property on it: the component sends the letters one after the other */
function runsOf(f: Form): Map<string, boolean> {
  const kept = new Map<string, boolean>(), timed = f.letters.includes("."), steps = f.letters.some((l) => l.length > 1);
  const svc = `type Card = opaque\ncontract C { message Go  queue 1  protocol { initial I  I ? Go -> I } }\ncontract U { key c: Card  message A(v: int[0..1])  message B(v: int[0..1])  message S  message T  queue 9  protocol { initial I  I ? A -> I  I ? B -> I  I ? S -> I  I ? T -> I } }\nservice S { provides cli: C  requires u: U max 1  ${timed ? "time { timer lag 0ms }  " : ""}property p: for each c: ${f.text} }`;
  const words = (n: number): string[][] => (n ? words(n - 1).flatMap((w) => f.letters.map((l) => [...w, l])) : [[]]);
  for (let n = 0; n <= f.most; n++) for (const w of words(n)) {
    // one handler run for all the letters, or one for each letter, or one for what comes between two ms
    const parts = timed ? w.join("").split(".") : steps ? w : [w.join("")], sends = (x: string) => [...x].map((l) => `send u[k]!${SEND[l]}  `).join("");
    const turns = (of: string, from: number) => parts.map((x, i) => (i < from ? "" : `if ${of} == ${i} { ${sends(x)}}  `)).join("");
    const comp = `component X for S { var k: Card  var n: int[0..9] = 0${timed ? "  timer t" : ""}
  on cli?Go { if n == 0 { k = new }  ${timed ? `if n == 0 { ${sends(parts[0])}n = 1  start t after 1ms }` : `${turns("n", 0)}if n < 9 { n = n + 1 }`} }
  ${timed ? `on t { ${turns("n", 1)}if n < ${parts.length} { n = n + 1  start t after 1ms } }` : ""} }`;
    const r = run(check, svc, comp);
    if (r.result !== "proved" && (r.result !== "violation" || r.property !== "p")) throw new Error(`${f.text}, ${w.join("")}: ${JSON.stringify(r).slice(0, 400)}`);
    kept.set(w.join(" "), r.result === "proved");
  }
  return kept;
}
/** The property of a form, as the typechecker has it */
const propertyOf = (f: Form) => buildModel(parse(`type Card = opaque\ncontract U { key c: Card  message A(v: int[0..1])  message B(v: int[0..1])  message S  message T  protocol { initial I  I ? A -> I  I ? B -> I  I ? S -> I  I ? T -> I } }\nservice S { requires u: U max 1  ${/ms/.test(f.text) ? "time { timer lag 0ms }  " : ""}property p: for each c: ${f.text} }`, "service"), null).service.properties[0].p;
/** The orders in which the letters of two runs come; the ms are those of one clock */
function orders(a: string[], b: string[]): string[][] {
  if (!a.length && !b.length) return [[]];
  const out: string[][] = [];
  if (a[0] === "." && b[0] === ".") out.push(...orders(a.slice(1), b.slice(1)).map((x) => [".", ...x]));
  if (a.length && a[0] !== ".") out.push(...orders(a.slice(1), b).map((x) => [a[0], ...x]));
  if (b.length && b[0] !== ".") out.push(...orders(a, b.slice(1)).map((x) => [b[0], ...x]));
  return out;
}
console.log("[which properties hold of all the instances once each keeps them]");
let tried = 0;
for (const f of FORMS) {
  const kept = runsOf(f), good = [...kept].filter(([, k]) => k).map(([w]) => (w ? w.split(" ") : []));
  let broken: string | null = null;
  for (const a of good) for (const b of good) {
    const ms = (w: string[]) => w.filter((l) => l === ".").length;
    if (broken || ms(a) !== ms(b) || a.length + b.length - ms(a) > f.most) continue;
    for (const o of orders(a, b)) { tried++; if (kept.get(o.join(" ")) === false) { broken ??= `${a.join("")} and ${b.join("")} keep it, ${o.join("")} does not`; break; } }
  }
  const said = eachAlone(propertyOf(f));
  line((broken === null) === f.together && said === f.together && good.length > 1 && good.length < kept.size, `${f.text}: ${broken ?? "no order of two runs that keep it breaks it"} (${good.length} of ${kept.size} runs keep it)`);
}
console.log(`  (${tried} orders)`);

// ---------------------------------------------------------------- the warning: which programs
const CLI = "contract Cli { key o: Order  message Pay(c: Card)  protocol { initial I  I ? Pay -> I } }", PAY = "contract Pay { key c: Card  message Charge  protocol { initial I  I ? Charge -> I } }";
const ORDERS = (rule: string, o: { cli?: string; pay?: string; more?: string } = {}) => `type Order = opaque\ntype Card = opaque\n${o.cli ?? CLI}\n${o.pay ?? PAY}\nservice S { provides cli: Cli  requires pay: Pay max 1${o.more ?? ""}\n  property once: ${rule} }`;
const X = "component X for S per o: Order { var done: bool  on cli?Pay(c) { if not done { done = true  send pay[c]!Charge } } }";
// the component makes the card itself
const OWN = CLI.replace("Pay(c: Card)", "Pay"), XOWN = "component X for S per o: Order { var k: Card  on cli?Pay { if k == none { k = new  send pay[k]!Charge } } }";
const AT_MOST = "for each c: at_most 1 pay[c]!Charge", REPLIES = PAY.replace("message Charge", "message Charge  message Other(d: Card)").replace("I ? Charge -> I", "I ? Charge -> I  I ! Other -> I");
const WARNED: [what: string, svc: string, comp: string, warns: boolean][] = [
  ["a card of a message", ORDERS(AT_MOST), X, true],
  ["a rule that each instance keeps for all", ORDERS("for each c: never pay[c]~Refused"), X, false],
  ["a property of the instance", ORDERS("at_most 1 pay!Charge"), X, false],
  ["a card that the component makes", ORDERS(AT_MOST, { cli: OWN }), XOWN, false],
  ["a card that the component makes, and a message with a number", ORDERS(AT_MOST, { cli: OWN.replace("message Pay", "message Pay(n: int[0..1])") }), XOWN.replace("cli?Pay", "cli?Pay(n)"), false],
  ["a card that the component makes, and its peer names one", ORDERS(AT_MOST, { cli: OWN, pay: REPLIES }), XOWN.replace(/ }$/, "  on pay[x]?Other(d) { } }"), true],
  ["a card that the component makes, in a message that it sends", ORDERS(AT_MOST, { cli: OWN, pay: PAY.replace("message Charge", "message Charge  message Move(d: Card)").replace("I ? Charge -> I", "I ? Charge -> I  I ? Move -> I") }), XOWN, false],
  ["a card that its peer makes, and opens the conversation with", ORDERS(AT_MOST, { cli: OWN, pay: "contract Pay { key c: Card  message Offer  message Charge  protocol { initial I  I ! Offer -> W  W ? Charge -> I } }" }), "component X for S per o: Order { var done: bool  on cli?Pay { }  on pay[c]?Offer { if not done { done = true  send pay[c]!Charge } } }", true],
  ["the sender of a message is the card", ORDERS(AT_MOST, { cli: OWN }).replace("provides cli: Cli", "provides cli: Cli from Card  allow { cli?Pay by any }"), X.replace("cli?Pay(c)", "cli?Pay from c"), true],
  ["another port's message has a card", ORDERS(AT_MOST, { cli: OWN, more: "  requires up: Up" }).replace("service S", "contract Up { message Ask  message Is(d: Card)  queue 1  protocol { initial I  I ? Ask -> W  W ! Is -> I } }\nservice S"), XOWN.replace(/ }$/, "  on up?Is(d) { } }"), true],
  ["a component without per", ORDERS(AT_MOST).replace("cli: Cli", "cli: Cli max 1"), "component X for S { var done: bool  on cli[o]?Pay(c) { if not done { done = true  send pay[c]!Charge } } }", false],
];
const warnsWrong = (chk: typeof check): string | null => {
  for (const [what, svc, comp, warns] of WARNED) {
    const r = run(chk, svc, comp), codes = r.warning_codes ?? [], texts = r.warnings ?? [];
    if (codes.length !== (warns ? 1 : 0) || texts.length !== codes.length) return `${what}: ${JSON.stringify(codes)}`;
    if (!warns) continue;
    if (JSON.stringify(codes[0]) !== JSON.stringify({ code: CODE, values: { property: "once", variable: "c", type: "Card", component: "X", instance: "Order" } })) return `${what}: ${JSON.stringify(codes[0])}`;
    if (texts[0] !== "property 'once' is checked for each c: Card in one instance of 'X' at a time, and there is an instance for each Order: two that each keep it can break it together, with the same c. For a rule on all of them, make c the instance key, or use a map in one component") return `${what}: ${texts[0]}`;
  }
  return null;
};
console.log("[which programs have the warning]");
{
  const bad = warnsWrong(check);
  line(bad === null, `${WARNED.length} programs: warned where two instances can have the same card${bad ? `: ${bad}` : ""}`);
  line(renderText(check(WARNED[0][1], WARNED[0][2]) as never).split("\n").some((l) => l.startsWith(`warning [${CODE}]: property 'once'`)), "the text output has it");
  const all = corpus(), had = all.filter((p) => (run(check, p.svc, p.comp).warning_codes ?? []).some((w) => w.code === CODE));
  line(all.length > 60 && !had.length, `none of the ${all.length} programs of the examples and of the conformance and exactness cases has it (${all.filter((p) => p.component.per).length} have 'per')${had.length ? `: ${had.map((p) => p.name).join(", ")}` : ""}`);
}

// ---------------------------------------------------------------- in the runtime
console.log("[what each of them says, in the runtime]");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-assumes-"));
try {
  type G = ConstructorParameters<typeof Runtime>[0];
  {
    // two orders with one card: each keeps the rule that was proved, and the card is charged twice
    const [, svc, comp] = WARNED[0], r = run(check, svc, comp), out: string[] = [], told: string[] = [];
    const rt = new Runtime((await loadGenerated(load(svc, comp), tmp, "orders")) as G, { output: (o: { entity: string; port: string; msg: string; key?: unknown }) => { out.push(`${o.entity} ${o.port}[${String(o.key)}]!${o.msg}`); }, onViolation: (v: unknown) => { told.push(JSON.stringify(v)); } } as never);
    for (const o of ["o1", "o2", "o1"]) rt.receive(o, "cli", "Pay", ["#card"], { key: `#${o}` });
    line(r.result === "proved" && out.join() === "o1 pay[#card]!Charge,o2 pay[#card]!Charge" && !told.length, `'at_most 1' for each card is proved, and two orders charge one card: ${out.join(", ")}`);
  }
  {
    // the Ack has the body of the job that was refused first, which is the one that comes again; unless that one is removed, and the next of its key comes
    const svc = `type Job = opaque\n${WORK("Work").replace("message Ack", "message Ack(b: int[0..1])")}\nservice S { provides jobs: Work  faults { redeliver on jobs }\n  property same: jobs?Do(b) precedes each jobs!Ack(b) }`;
    const comp = "component X for S per m: Job { var again: bool  var was: int[0..1] = 0  on jobs?Do(b) { if again { again = false  send jobs!Ack(was) } else { again = true  was = b  send jobs!Nack } } }";
    const r = run(check, svc, comp), g = (await loadGenerated(load(svc, comp), tmp, "kept")) as G;
    const play = (purged: false | "told" | "not told", follows: boolean): string => {
      const out: string[] = [], sent: { port: string; id: string }[] = [];
      const rt = new Runtime(g, { output: (o: { port: string; id: string }) => { sent.push(o); }, onBreach: (_e: string, what: string[]) => { out.push(...what.map((w) => w.slice(0, w.indexOf(":")))); }, onViolation: (_e: string, v: { property: string }) => { out.push(`breaks '${v.property}'`); } } as never);
      const send = (id: string, b: number, delivery: number) => {
        try { out.push(rt.receive("e", "jobs", "Do", [b], { key: "#j", id, delivery } as never).outcome); } catch (e) { out.push((e as Error).message); }
        for (const o of sent.splice(0)) rt.settle("e", o.port, o.id);
      };
      send("j1", 0, 1);
      if (purged === "told") out.push(rt.deadLetter("e", "jobs", "Do", [0], { key: "#j", id: "j1", reason: "purged" } as never).outcome);
      if (!purged) send("j1", 0, 2);
      if (follows) send("j2", 1, 1);
      return out.join(", ");
    };
    const want: [string, string, string][] = [["it comes again, and then the next one", play(false, true), "received, received, received"],
      ["it is purged, and no other follows", play("told", false), "received, message_dropped, ended"],
      ["it is purged, and the next one follows", play("told", true), "received, message_dropped, ended, breaks 'same', violation"],
      ["the same, and nobody reports the purge", play("not told", true), "received, breaks 'same', message_replaced, violation"]];
    for (const [what, got, w] of want) line(r.result === "proved" && got === w, `a proved property, and a job that was refused: ${what}: ${got}`);
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }

// ---------------------------------------------------------------- mutations
{
  const E = "check/explore.ts" as const, I = "check/instances.ts" as const;
  const formsWrong = (each: typeof eachAlone): string | null => FORMS.map((f) => [f, each(propertyOf(f))] as const).filter(([f, said]) => said !== f.together).map(([f]) => f.text)[0] ?? null;
  const MUTATIONS: Mutation[] = [
    { name: "no row for a broker that removes a message", file: E, from: "assumption: \"kept_until_answered\" as const, ports,", to: "assumption: \"enqueue_identity\" as const, ports," },
    { name: "the last delivery is told of a port with no dead_letter", file: E, from: ": dead.length ? `, or on", to: ": true ? `, or on" },
    { name: "a count of deliveries is no removal", file: E, from: "dead.length < ports.length ? \" or after", to: "false ? \" or after" },
    { name: "a row for the peer of a component without per", file: E, from: "impl.declaration().per ? service.ports.filter", to: "true ? service.ports.filter" },
    { name: "a row for the clients too", file: E, from: "service.ports.filter((p) => !p.provided && !p.append)", to: "service.ports.filter(() => true)" },
    { name: "only a port with a key", file: E, from: "service.ports.filter((p) => !p.provided && !p.append)", to: "service.ports.filter((p) => !p.provided && p.contract.key)" },
    { name: "a log that the component appends to is a peer", file: E, from: "!p.provided && !p.append).map(", to: "!p.provided).map(" },
    { name: "not a port with a hidden key", file: E, from: "service.ports.filter((p) => !p.provided && !p.append)", to: "service.ports.filter((p) => !p.provided && !p.contract.exchange)" },
    { name: "the peers only beside a broker", file: E, from: "...(required.length ? [", to: "...(required.length && ports.length ? [" },
    { name: "the rows with each result", file: E, from: "r.result === \"proved\" ? { ...r, ...(budgets", to: "r.result !== \"inconclusive\" ? { ...r, ...(budgets" },
    { name: "a scope that opens and closes is always open", file: I, from: "case \"never\": return !p.scope || p.scope.k === \"per\";", to: "case \"never\": return true;" },
    { name: "never with any scope", file: I, from: "case \"never\": return !p.scope || p.scope.k === \"per\";", to: "case \"never\": return !p.scope || p.scope.k !== \"for\";" },
    { name: "each at_most is a never", file: I, from: "return p.n === 0 && (", to: "return (" },
    { name: "no at_most is", file: I, from: "return p.n === 0 && (", to: "return false && (" },
    { name: "at_most 0, and not with per", file: I, from: "p.n === 0 && (!p.scope || p.scope.k === \"per\")", to: "p.n === 0 && !p.scope" },
    { name: "each precedes", file: I, from: "return !p.each || (", to: "return true || (" },
    { name: "first, and the values are not looked at", file: I, from: "(!!p.first && !compares(p.b))", to: "!!p.first" },
    { name: "without first", file: I, from: "(!!p.first && !compares(p.b))", to: "!compares(p.b)" },
    { name: "a value that A binds and B does not is compared", file: I, from: "!!p.first && !compares(p.b)", to: "!!p.first && !compares(p.a)" },
    { name: "after A never B", file: I, from: "case \"after_never\": return false;", to: "case \"after_never\": return true;" },
    { name: "respond, and the values are not looked at", file: I, from: "case \"respond\": return !compares(p.b);", to: "case \"respond\": return true;" },
    { name: "no respond", file: I, from: "case \"respond\": return !compares(p.b);", to: "case \"respond\": return false;" },
    { name: "no only if", file: I, from: "case \"only_if\": return true;", to: "case \"only_if\": return false;" },
    { name: "a count is a last", file: I, from: "(a.op === \"first\" || a.op === \"last\") && ", to: "" },
    { name: "the amounts of other events", file: I, from: " && of(a) === of(all[0])", to: "" },
    { name: "a first beside a last", file: I, from: "JSON.stringify([a.op, a.e", to: "JSON.stringify([a.e" },
    { name: "a card that the component makes", file: I, from: " || !comesFromOutside(service, each.type)", to: "" },
    { name: "what the component sends comes from outside", file: I, from: ".filter((dm) => dm[0] === inward).map(", to: ".map(" },
    { name: "a conversation that the peer opens does not count", file: I, from: "|| (!!ct.key && ", to: "|| (false && !!ct.key && " },
    { name: "one that the component opens counts", file: I, from: ".some((dm) => dm[0] === inward))", to: ".some(() => true))" },
    { name: "only the first port is looked at", file: I, from: "return service.ports.some(", to: "return service.ports.slice(0, 1).some(" },
    { name: "a field of any type", file: I, from: "fields.some((f) => typeName(f.type) === typeName(t))", to: "fields.some(() => true)" },
    { name: "without per", file: I, from: "if (!per) return [];", to: "" , also: [["typeName(per.type)", "typeName(per?.type ?? each.type)"]] },
  ];
  await eachMutant(MUTATIONS, async (m, mutated, loaded) => {
    let why: string | null;
    try { why = (m.file === I ? formsWrong(((await loaded("check/instances.ts")) as { eachAlone: typeof eachAlone }).eachAlone) ?? warnsWrong(mutated) : rowsWrong(mutated)); } catch (e) { why = (e as Error).message.slice(0, 200); }
    line(why !== null, `mutation '${m.name}': ${why?.slice(0, 200) ?? "NOT NOTICED"}`);
  });
  // what was added changes no other key of a result
  const all = [...corpus().map((p) => [p.svc, p.comp]), ...[...ROWS, ...WARNED].map(([, s, c]) => [s, c])];
  await eachMutant([{ name: "none of them", file: E, from: "...instanceWarnings(service, impl.declaration()), ", to: "", also: [["...(required.length ? [", "...(false ? ["], ["    { assumption: \"kept_until_answered\" as const, ports, text:", "    ...[{ assumption: \"kept_until_answered\" as const, ports, text:"], ["unless no other message of its key follows` }] : []),", "unless no other message of its key follows` }].slice(1)] : []),"]] }], (_m, plain) => {
    let added = 0;
    const rest = (r: R): string => {
      const { assumes: a = [], warnings: w = [], warning_codes: c = [], ...x } = r, rows = a.filter((y) => !OURS.includes(y.assumption)), kept = w.filter((_y, i) => c[i].code !== CODE);
      added += a.length - rows.length + w.length - kept.length;
      return JSON.stringify([x, rows, kept, c.filter((y) => y.code !== CODE)]);
    };
    const differs = all.filter(([s, c]) => rest(run(check, s, c)) !== rest(run(plain, s, c)));
    line(!differs.length && added > 20, `the rest of each of ${all.length} results is the same with them and without (${added} rows and warnings)`);
  }, true);
}

console.log(`\n${passes} passed, ${failures} failed (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
process.exit(failures ? 1 : 0);
