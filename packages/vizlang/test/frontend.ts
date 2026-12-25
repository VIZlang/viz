// Item 9, gate G9-1 (docs/design/item9-proof.md): the frontend contract in the language and the checker. The type rules
// RR1 to RR5, RD1 to RD3 and SN1 to SN3; the property each request clause generates, with components that do not
// answer, answer twice, answer late, or answer from a timer past the bound; the reads evaluated in every state;
// read events; senders in rule 1; RR-S and RR-R over every state that a bounded number of actions reaches (the peer's
// state is the component's but for a request in flight or lost, Lemma ET; past the bound, run-timed.ts --frontend checks
// the same relation on random programs). Then the mutations: the same cases on a copy of the sources with one rule
// broken, where the case that the mutation names must fail; and the rules of run-timed.ts --frontend (frontend-rules.ts) on a copy of the
// step function with a rule, or the sender of one form of property, broken.
//   tsx test/frontend.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generatePeriodic } from "./differential/generate-periodic.js";
import { SENDER_FORMS, rulesOf } from "./differential/frontend-rules.js";
import { recorded } from "./differential/regions.js";
import { type Program, generateForgotten, generateFrontend, madeFor } from "./differential/generate-frontend.js";
import { comparePeriodic } from "./differential/periodic.js";
import { check, generate, runComponent } from "../src/check/oracle.js";
import { DslComponent } from "../src/check/impl.js";
import { canonical } from "../src/check/keyed.js";
import { buildModel } from "../src/lang/typecheck.js";
import { disposePools, parStats, parallelHooks } from "../src/check/par.js";
import { entryTimersOf } from "../src/run/step.js";
import { parse } from "../src/lang/parser.js";
import { Semantics, type Action, type State } from "../src/run/step.js";
import type { RComponent, RService, RType, Value } from "../src/lang/typecheck.js";
import { checkNames } from "./names.js";

const t0 = Date.now();
const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** what a case uses: the checker's modules, of the sources or of a mutant */
interface Api { check: typeof check; run: typeof runComponent; generate: typeof generate; parse: typeof parse; buildModel: typeof buildModel; Dsl: typeof DslComponent; Sem: typeof Semantics }
type Case = [name: string, holds: (api: Api) => boolean];
const cases: Case[] = [];

// ---------------------------------------------------------------- programs
const contract = (o: { protocol?: string; clauses?: string; messages?: string; reads?: string; key?: string } = {}) => `
contract Shop {
${o.key ?? ""}
  message Ask
  message Yes
  message No
  message Busy
${o.messages ?? ""}
  protocol {
    initial I
${o.protocol ?? "    I ? Ask -> W\n    W ! Yes -> I\n    W ! No -> I\n    W ! Busy -> I"}
  }
${o.clauses ?? "  request Ask -> Yes, No within 5ms else Busy"}
${o.reads ?? ""}
}
`;
const KEY = "  key k: K";
const service = (o: { decls?: string; contract?: string; port?: string; time?: string; items?: string } = {}) => `${o.decls ?? ""}
${o.contract ?? contract()}
service S {
  ${o.port ?? "provides cli: Shop"}
  ${o.time ?? "time { timer lag 1ms }"}
${o.items ?? ""}
}
`;
const comp = (body: string, head = "component C for S") => `${head} {\n${body}\n}\n`;
const ANSWER = comp("  on cli?Ask { send cli!Yes }");
const KD = "type K = opaque";
const DAY = "type Day = date 1d in @2026-01-01 .. @2026-01-04 zone +00:00";

const code = (r: ReturnType<typeof check>) => (r.result === "error" ? r.errors[0].code : r.result);
const refuses = (name: string, want: string, s: string, c = ANSWER) => cases.push([`${want}: ${name}`, (a) => {
  const r = a.check(s, c);
  if (code(r) !== want && process.argv.includes("--verbose")) console.log(`    ${name}: ${r.result === "error" ? `${r.errors[0].code}: ${r.errors[0].message}` : r.result}`);
  return code(r) === want;
}]);
/** the verdict of a program: "proved", or the kind of its violation and the property */
const verdict = (r: ReturnType<typeof check>) => (r.result === "violation" ? `${r.kind}${r.property ? ` ${r.property}` : ""}` : r.result === "error" ? `error ${r.errors[0].code}: ${r.errors[0].message}` : r.result);
const gives = (name: string, want: string, s: string, c: string) => cases.push([`${name}: ${want}`, (a) => {
  const got = verdict(a.check(s, c));
  if (got !== want && process.argv.includes("--verbose")) console.log(`    ${name}: ${got}`);
  return got === want;
}]);
/** the same with a state budget: "proved", or the code of the limit */
const gives2 = (name: string, want: string, s: string, c: string, maxStates: number) => cases.push([`${name}: ${want}`, (a) => {
  const r = a.check(s, c, { maxStates });
  const got = r.result === "inconclusive" ? r.code : verdict(r);
  if (got !== want && process.argv.includes("--verbose")) console.log(`    ${name}: ${got}`);
  return got === want;
}]);
/** how many times the initial state evaluates the component's reads */
const evaluated = (a: Api, s: string, c: string): number => {
  const m = a.buildModel(a.parse(s, "service"), a.parse(c, "component"));
  const impl = new a.Dsl(m.component!, m.service);
  const read = impl.read.bind(impl);
  let n = 0;
  impl.read = (...x: Parameters<typeof read>) => { n++; return read(...x); };
  const sem = new a.Sem(m.service, impl), start = sem.initial();
  if (start.k !== "ok") return -1;
  sem.checkState(start.state);
  return n;
};

// ---------------------------------------------------------------- the type rules
refuses("a clause for a message the provider sends (RR1)", "type.rr_request_clause", service({ contract: contract({ clauses: "  request Yes -> No within 5ms else Busy" }) }));
refuses("two clauses for one request (RR1)", "type.rr_request_clause", service({ contract: contract({ clauses: "  request Ask -> Yes, No within 5ms else Busy\n  request Ask -> Yes within 5ms else Busy" }) }));
refuses("a reply the provider does not send (RR1)", "type.rr_request_clause", service({ contract: contract({ clauses: "  request Ask -> Yes, No, Ask within 5ms else Busy" }) }));
refuses("a reply written twice (RR1)", "type.rr_request_clause", service({ contract: contract({ clauses: "  request Ask -> Yes, No, Yes within 5ms else Busy" }) }));
refuses("the timeout reply among the others (RR1)", "type.rr_request_clause", service({ contract: contract({ clauses: "  request Ask -> Yes, No, Busy within 5ms else Busy" }) }));
refuses("a request without a clause (RR1)", "type.rr_request_clause", service({ contract: contract({ messages: "  message Get", protocol: "    I ? Ask -> W\n    I ? Get -> G\n    G ! Yes -> I\n    W ! Yes -> I\n    W ! No -> I\n    W ! Busy -> I" }) }));
refuses("a sent message no clause names (RR1)", "type.rr_request_clause", service({ contract: contract({ clauses: "  request Ask -> Yes within 5ms else Busy" }) }));
refuses("a state that receives and sends (RR2)", "type.rr_state_mixed", service({ contract: contract({ protocol: "    I ? Ask -> W\n    W ! Yes -> I\n    W ! No -> I\n    W ! Busy -> I\n    W ? Ask -> W" }) }));
refuses("an initial state that sends (RR2)", "type.rr_state_mixed", service({ contract: contract({ protocol: "    I ! Yes -> J\n    J ? Ask -> W\n    W ! Yes -> J\n    W ! No -> J\n    W ! Busy -> J" }) }));
refuses("a request that leads to an idle state (RR3)", "type.rr_alternation", service({ contract: contract({ protocol: "    I ? Ask -> J\n    J ? Ask -> W\n    W ! Yes -> I\n    W ! No -> I\n    W ! Busy -> I" }) }));
refuses("a reply that leads to a pending state (RR3)", "type.rr_alternation", service({ contract: contract({ protocol: "    I ? Ask -> W\n    W ! Yes -> V\n    W ! No -> I\n    W ! Busy -> I\n    V ! Yes -> I" }) }));
refuses("a reply that leads back to the state that owes it (RR3)", "type.rr_alternation", service({ contract: contract({ protocol: "    I ? Ask -> W\n    W ! Yes -> W\n    W ! No -> I\n    W ! Busy -> I" }) }));
refuses("a pending state without the timeout reply (RR3)", "type.rr_alternation", service({ contract: contract({ protocol: "    I ? Ask -> W\n    W ! Yes -> J\n    W ! No -> I\n    W ! Busy -> I\n    J ? Ask -> V\n    V ! Yes -> I" }) }));
const TWO = "  request Ask -> Yes, No within 5ms else Busy\n  request Get -> Got within 5ms else Busy";
refuses("a pending state reached by two requests (RR3)", "type.rr_alternation", service({ contract: contract({ messages: "  message Get\n  message Got", clauses: TWO, protocol: "    I ? Ask -> W\n    I ? Get -> W\n    W ! Yes -> I\n    W ! No -> I\n    W ! Got -> I\n    W ! Busy -> I" }) }));
refuses("a pending state reached by two requests with the same replies (RR3)", "type.rr_alternation", service({ contract: contract({ messages: "  message Get", clauses: "  request Ask -> Yes, No within 5ms else Busy\n  request Get -> Yes, No within 5ms else Busy", protocol: "    I ? Ask -> W\n    I ? Get -> W\n    W ! Yes -> I\n    W ! No -> I\n    W ! Busy -> I" }) }));
refuses("a reply of another request (RR3)", "type.rr_alternation", service({ contract: contract({ messages: "  message Get\n  message Got", clauses: TWO, protocol: "    I ? Ask -> W\n    I ? Get -> G\n    G ! Got -> I\n    G ! Yes -> I\n    G ! Busy -> I\n    W ! Yes -> I\n    W ! No -> I\n    W ! Busy -> I" }) }));
refuses("a timeout (RR4)", "type.rr_timeout_or_idempotent", service({ decls: KD, port: "provides cli: Shop max 1", contract: contract({ key: KEY, protocol: "    I ? Ask -> W\n    W ! Yes -> I\n    W ! No -> I\n    W after 5ms ! Busy -> E" }) }));
refuses("'idempotent' (RR4)", "type.rr_timeout_or_idempotent", service({ contract: contract({ clauses: "  request Ask -> Yes, No within 5ms else Busy\n  idempotent Ask" }) }));
refuses("'serve within' on a port without clauses (RR5)", "type.rr_port_side", service({ contract: contract({ clauses: "" }), port: "provides cli: Shop serve within 1ms" }));
refuses("'serve within' on a 'requires' port (RR5)", "type.rr_port_side", service({ port: "requires cli: Shop serve within 1ms" }), comp("  on cli?Yes { }\n  on cli?No { }\n  on cli?Busy { }"));
refuses("no 'time' in the service", "type.needs_lag", service({ time: "" }));
refuses("a clause without its bound", "syntax.request_clause_form", service({ contract: contract({ clauses: "  request Ask -> Yes, No else Busy" }) }));
refuses("a clause without 'else'", "syntax.request_clause_form", service({ contract: contract({ clauses: "  request Ask -> Yes, No within 5ms" }) }));

const READ = (r: string) => service({ contract: contract({ reads: r }) });
const reads = (def: string, vars = "") => comp(`${vars}\n  ${def}\n  on cli?Ask { send cli!Yes }`);
refuses("the component does not define the read (RD3)", "type.read_definition", READ("  read N: int[0..3]"));
refuses("defined twice (RD3)", "type.read_definition", READ("  read N: int[0..3]"), reads("read N = 1  read N = 1"));
refuses("no contract declares it (RD3)", "type.read_definition", service(), reads("read N = 1"));
refuses("the name of a message (RD3)", "type.read_definition", READ("  read Ask: int[0..3]"), reads("read Ask = 1"));
refuses("the parameters of the declaration (RD3)", "type.read_definition", READ("  read N(a: bool): int[0..3]"), reads("read N = 1"));
const EXT = (r: string) => service({ contract: contract({ reads: r }), items: "  external ok(n: int[0..3]): bool" });
refuses("an external in a read (RD1)", "type.read_impure", EXT("  read N: bool"), reads("read N = ok(1)"));
refuses("an external in an operand of a read (RD1)", "type.read_impure", EXT("  read N: bool"), reads("read N = b or not ok(1)", "  var b: bool"));
refuses("now in a read (RD1)", "type.read_impure", READ("  read N: bool"), reads("read N = t != none and t < now", "  var t: time"));
refuses("two instants compared in a read (RD1)", "type.read_impure", READ("  read N: bool"), reads("read N = t == u", "  var t: time  var u: time"));
refuses("new in a read (RD1)", "type.read_impure", service({ decls: KD, contract: contract({ reads: "  read N: K" }) }), reads("read N = new"));
// every form that holds another expression looks into it
for (const [form, type, vars, e] of [
  ["now(D)", "bool", "", "now(Day) == @2026-01-01"],
  ["the argument of a function", "int[0..9]", "", "min(1, now(Day) - @2026-01-01)"],
  ["the element of 'in'", "bool", "var s: set int[0..1] max 1", "(now(Day) - @2026-01-01) in s"],
  ["the key of a map", "bool", "var m: map int[0..1] -> { q: int[0..1] } max 1", "1 in m and m[now(Day) - @2026-01-01].q == 0"],
  ["the body of an aggregate", "bool", "var s: set int[0..1] max 1", "exists x in s: ok(1)"],
  ["the 'where' of an aggregate", "int[0..9]", "var s: set int[0..1] max 1", "sum x in s: 1 where ok(1)"],
  ["now(H)", "bool", "var a: H", "now(H) == a"],
  ["a comparison of two timeline values", "bool", "var a: H  var b: H", "a == b"],
]) refuses(`${form}, in a read (RD1)`, "type.read_impure", service({ decls: `${DAY}\ntype H = timeline back 1 max 1`, contract: contract({ reads: `  read N: ${type}`, clauses: "" }), items: "  external ok(n: int[0..3]): bool", time: "" }), reads(`read N = ${e}`, `  ${vars}`));
refuses("a read that returns a collection (RD2)", "type.read_type", service({ decls: KD, contract: contract({ reads: "  read N: set K max 2" }) }), reads("read N = s", "  var s: set K max 2"));
refuses("a window as the type of a parameter (RD2)", "type.read_type", service({ decls: DAY, contract: contract({ reads: "  read N(a: Day[0..1]): bool" }) }), reads("read N(a) = true"));
refuses("a timeline type as the type of a parameter (RD2)", "type.read_type", service({ decls: "type H = timeline back 1 max 1", contract: contract({ reads: "  read N(a: H): bool", clauses: "" }), time: "" }), reads("read N(a) = true"));
gives("a timeline value compared with none in a read (RD1)", "proved", service({ decls: "type H = timeline back 1 max 1", contract: contract({ reads: "  read N: bool", clauses: "" }).replace("message Ask", "message Ask(h: H[0..0])"), time: "" }), comp("  var a: H\n  read N = a == none\n  on cli?Ask(h) { a = h  send cli!Yes }"));
refuses("a read declared twice (RD3)", "type.read_definition", READ("  read N: bool\n  read N: bool"), reads("read N = true"));
refuses("a parameter declared twice (RD3)", "type.duplicate_field", READ("  read N(a: bool, a: bool): bool"), reads("read N(a, b) = true"));
refuses("a parameter that hides a variable (RD3)", "type.name_hidden", READ("  read N(a: bool): bool"), reads("read N(v) = v", "  var v: bool"));
refuses("a parameter that hides a value of an enum (RD3)", "type.name_hidden", service({ decls: "type R = enum { A, B }", contract: contract({ reads: "  read N(a: bool): bool" }) }), reads("read N(A) = true"));
{ // two ports whose contracts declare one read: the component defines it once
  const two = (type: string) => `contract P { message Ask  message Yes  protocol { initial I  I ? Ask -> W  W ! Yes -> I }  read N: bool }
contract Q { message Get  message Got  protocol { initial I  I ? Get -> W  W ! Got -> I }  read N: ${type} }
service S { provides cli: P  provides b: Q }`;
  const both = comp("  read N = true\n  on cli?Ask { send cli!Yes }\n  on b?Get { send b!Got }");
  gives("two ports that declare one read", "proved", two("bool"), both);
  refuses("two ports that declare one read with other types (RD3)", "type.read_definition", two("int[0..1]"), both);
}
refuses("a read of another type (RD2)", "type.read_type", READ("  read N: bool"), reads("read N = 1"));
refuses("an instant as the result (RD2)", "type.read_type", READ("  read N: time[0ms..5ms]"), reads("read N = t", "  var t: time"));

const ROLE = "type R = enum { A, B }\ntype Z = enum { C }\ntype U = opaque";
const from = (allow: string, port = "provides cli: Shop from R", items = "") => service({ decls: ROLE, port, items: `  allow { ${allow} }\n${items}`, contract: contract({ reads: "  read N: bool" }) });
const FROM = reads("read N = true");
refuses("a message 'allow' does not list (SN2)", "type.sender_unlisted", from("cli@N by any"), FROM);
refuses("a read 'allow' does not list (SN2)", "type.sender_unlisted", from("cli?Ask by any"), FROM);
refuses("a message listed twice (SN2)", "type.sender_unlisted", from("cli?Ask by A  cli?Ask by B  cli@N by any"), FROM);
refuses("a sender of another type (SN1)", "type.sender_value", from("cli?Ask by C  cli@N by any"), FROM);
refuses("a named sender of an opaque type (SN2)", "type.sender_value", from("cli?Ask by A  cli@N by any", "provides cli: Shop from U"), FROM);
refuses("a sender type that is an integer (SN1)", "type.sender_type", from("cli?Ask by any  cli@N by any", "provides cli: Shop from int[0..1]"), FROM);
refuses("the sender of a reply (SN3)", "type.sender_value", from("cli?Ask by any  cli@N by any", undefined, "  property p: never cli!Yes from A"), FROM);
refuses("a sender that is no value of the type, where no name is bound (SN3)", "type.sender_value", from("cli?Ask by any  cli@N by any", undefined, "  property p: never cli?Ask from Alice"), FROM);
refuses("'allow' on a port without senders (SN2)", "type.sender_value", service({ items: "  allow { cli?Ask by any }" }));
refuses("a message the component sends, in 'allow' (SN2)", "type.sender_value", from("cli?Ask by any  cli@N by any  cli!Yes by any"), FROM);
refuses("a value of another enum as the sender of an event (SN3)", "type.sender_value", from("cli?Ask by any  cli@N by any", undefined, "  property p: cli?Ask from C precedes each cli?Ask from C"), FROM);
refuses("a value of an enum as the name of a handler's sender (SN3)", "type.name_hidden", from("cli?Ask by any  cli@N by any"), comp("  read N = true\n  on cli?Ask from A { send cli!Yes }"));
refuses("'from' twice on a port", "syntax.duplicate_clause", from("cli?Ask by any  cli@N by any", "provides cli: Shop from R from R"), FROM);
refuses("'serve within' twice on a port", "syntax.duplicate_clause", service({ port: "provides cli: Shop serve within 1ms serve within 2ms" }));
refuses("'from' in a handler of a port without senders (SN3)", "type.sender_value", service(), comp("  on cli?Ask from w { send cli!Yes }"));
refuses("the sender of a refusal, on a port without senders (SN3)", "type.sender_value", service({ decls: KD, contract: contract({ key: KEY }), port: "provides cli: Shop max 1", items: "  property p: never cli~Refused from Alice" }), comp("  on cli[k]?Ask { send cli[k]!Yes }"));
refuses("the sender of a refusal, on a port with senders (SN3)", "type.sender_value", service({ decls: `${ROLE}\n${KD}`, contract: contract({ key: KEY }), port: "provides cli: Shop max 1 from R", items: "  allow { cli?Ask by any }\n  property p: never cli~Refused from A" }), comp("  on cli[k]?Ask { send cli[k]!Yes }"));
refuses("the sender of a dead letter (SN3)", "type.sender_value", `${KD}
contract Q { key k: K  message Job  message Ack  message Nack  protocol { initial I  I ? Job -> W  W ! Ack -> I  W ! Nack -> I } }
service S { provides cli: Q max 1  faults { dead_letter 1 on cli }  property p: never cli~DeadLetter from A }`, comp("  on cli[k]?Job { send cli[k]!Ack }"));
refuses("an outcome in 'allow' (SN2)", "type.sender_value", from("cli?Ask by any  cli@N by any  ok() is true by any", undefined, "  external ok(): bool"), FROM);
// a name that is no sender would be bound, and with nothing to compare it with it would match every sender
const ANY = "cli?Ask by any  cli@N by any";
for (const [form, prop] of [
  ["a goal", "goal g: reach cli?Ask from Bee"],
  ["an amount", "property p: always count(cli?Ask from Bee) bound 9 <= 0"],
  ["'precedes each'", "property p: cli?Ask from Bee precedes each cli!Yes"],
  ["'respond'", "property p: after cli?Ask from Bee respond cli!Yes"],
  ["the first event of 'only if'", "property p: cli?Ask from Bee only if cli!Yes"],
  ["the second event of 'only if'", "property p: cli!Yes only if cli?Ask from Bee"],
]) refuses(`a misspelt sender in ${form} (SN3)`, "type.sender_value", from(ANY, undefined, `  ${prop}`), FROM);
// the sender's name is one more name of the event: given to a field too, it appears twice (in a goal, in a rule that
// compares names, and in a handler)
{
  const sent = (prop: string) => `type T = opaque\ncontract C { message A(x: T)  message Ok  queue 1  protocol { initial I  I ? A -> W  W ! Ok -> I } }\nservice S { provides p: C from T  allow { p?A by any }  ${prop} }`;
  const by = (who: string) => `component X for S { on p?A(x) from ${who} { send p!Ok } }`;
  refuses("the sender named as a field, in a goal (SN3)", "type.duplicate_bind", sent("goal g: reach p?A(x) from x"), by("w"));
  refuses("the sender named as a field, in 'precedes each' (SN3)", "type.duplicate_bind", sent("property q: p?A(x) from x precedes each p?A(x)"), by("w"));
  refuses("the sender named as a field, in a handler (SN3)", "type.name_hidden", sent(""), by("x"));
}
refuses("an enum of senders with a value 'any' (SN1)", "type.sender_type", service({ decls: "type R = enum { any, B }", port: "provides cli: Shop from R", items: "  allow { cli?Ask by any }" }));
refuses("a message field named 'from' on a port with senders (SN3)", "type.name_hidden", service({ decls: ROLE, port: "provides cli: Shop from R", items: "  allow { cli?Ask by any }", contract: contract().replace("message Ask", "message Ask(from: bool)") }), comp("  on cli?Ask(x) { send cli!Yes }"));
refuses("a read parameter named 'from' on a port with senders (SN3)", "type.name_hidden", service({ decls: ROLE, port: "provides cli: Shop from R", items: "  allow { cli?Ask by any  cli@N by any }", contract: contract({ reads: "  read N(from: bool): bool" }) }), reads("read N(x) = x"));
refuses("a state that replies and that no request leads to (RR3)", "type.rr_alternation", service({ contract: contract({ protocol: "    I ? Ask -> W\n    W ! Yes -> I\n    W ! No -> I\n    W ! Busy -> I\n    V ! Yes -> I" }) }));
refuses("the sender bound by its position in a dead letter (SN3)", "type.event_bind_count", `${ROLE}
${KD}
contract Q { key k: K  message Job(b: bool)  message Ack  message Nack  protocol { initial I  I ? Job -> W  W ! Ack -> I  W ! Nack -> I } }
service S { provides cli: Q max 1 from R  allow { cli?Job by A }  faults { dead_letter 1 on cli }  property p: cli?Job(b) from w precedes each cli~DeadLetter(b, w) }`, comp("  on cli[k]?Job(b) { send cli[k]!Ack }"));
refuses("senders on a 'requires' port (SN1)", "type.sender_type", service({ decls: ROLE, port: "requires cli: Shop from R", items: "  allow { cli?Yes by any }" }), comp("  on cli?Yes { }\n  on cli?No { }\n  on cli?Busy { }"));
for (const b of ["redeliver", "dead_letter 1"]) refuses(`'${b}' on a port with request clauses (RR5)`, "type.rr_port_side", service({ decls: KD, contract: contract({ key: KEY, protocol: "    I ? Ask -> W\n    W ! Ack -> I\n    W ! Nack -> I", clauses: "  request Ask -> Ack within 5ms else Nack" }).replace("message Yes", "message Ack").replace("message No\n", "message Nack\n").replace("  message Busy\n", ""), port: "provides cli: Shop max 1", items: `  faults { ${b} on cli }` }), comp("  on cli[k]?Ask { send cli[k]!Ack }"));
const ARG = service({ decls: ROLE, port: "provides cli: Shop from R", items: "  allow { cli?Ask by any }", contract: contract().replace("message Ask", "message Ask(i: int[0..1])") });
gives("a handler with its fields and its sender", "proved", ARG, comp("  on cli?Ask(i) from who { send cli!Yes }"));
refuses("the sender's name also among the fields (SN3)", "type.handler_param_count", ARG, comp("  on cli?Ask(i, who) from who { send cli!Yes }"));
refuses("the sender's name hides a field (SN3)", "type.name_hidden", ARG, comp("  on cli?Ask(who) from who { send cli!Yes }"));
cases.push(["a component checked twice keeps its handler's fields and sender", (a) => {
  const s = a.parse(ARG, "service"), c = a.parse(comp("  on cli?Ask(i) from who { send cli!Yes }"), "component");
  const params = () => JSON.stringify(a.buildModel(s, c).component!.handlers.get("cli?Ask")!.params);
  return params() === '["i","who"]' && params() === '["i","who"]';
}]);

// ---------------------------------------------------------------- fresh keys (RR6, RR-K and Lemma K)
const FRESH = "  key fresh k: K", ENDS = "    I ? Ask -> W\n    W ! Yes -> E\n    W ! No -> E\n    W ! Busy -> E";
/** a port whose conversation ends with its reply; `key`: its key clause */
const once = (key: string, o: { port?: string; items?: string; messages?: string; decls?: string } = {}) =>
  service({ decls: `${KD}${o.decls ?? ""}`, contract: contract({ key, protocol: ENDS }).replace("  message Ask", o.messages ?? "  message Ask"), port: `provides cli: Shop${o.port ?? " max 1"}`, items: o.items, time: "time { timer lag 0ms }" });
const YESK = comp("  on cli[k]?Ask { send cli[k]!Yes }");
refuses("'key fresh' in a contract without request clauses (RR6)", "type.key_fresh", service({ decls: KD, contract: contract({ key: FRESH, clauses: "" }), port: "provides cli: Shop max 1" }), YESK);
refuses("'key fresh' on a 'requires' port (RR6)", "type.rr_port_side", `${once(FRESH, { port: " max 1\n  requires be: Shop max 1" })}`, YESK);
refuses("'key fresh' beside 'key'", "syntax.duplicate_clause", once(`${FRESH}\n${KEY}`), YESK);
cases.push(["'key fresh' is kept with the contract, and a key may be named fresh", (a) => {
  const key = (k: string) => a.buildModel(a.parse(once(k), "service"), null).service.ports[0].contract.key as { name: string; fresh?: true };
  return JSON.stringify(key(FRESH)) === '{"name":"k","type":{"k":"opaque","name":"K"},"fresh":true}' && JSON.stringify(key("  key fresh: K")) === '{"name":"fresh","type":{"k":"opaque","name":"K"}}';
}]);
{
  // each verdict beside that of the program without 'fresh'
  const both = (what: string, want: [string, string], o: Parameters<typeof once>[1], c: string) => { gives(`${what}, with any key`, want[0], once(KEY, o), c); gives(`${what}, with fresh keys`, want[1], once(FRESH, o), c); };
  both("a key asks once", ["property p", "proved"], { items: "  property p: for each j: at_most 1 cli[j]?Ask" }, YESK);
  both("the key that the component keeps does not come back", ["property p", "proved"], { items: "  property p: never cli!Busy" }, comp("  var was: K\n  on cli[k]?Ask { if was == k { send cli[k]!Busy } else { was = k  send cli[k]!Yes } }"));
  both("an instance has one conversation", ["property p", "proved"], { port: "", items: "  property p: at_most 1 cli!Yes" }, comp("  on cli?Ask { send cli!Yes }", "component C for S per id: K"));
  // nothing else can happen once the instance's conversation is over; before, its client may ask
  const two = "\n  provides two: Two", D = "\ncontract Two {\n  key k: K\n  message Go\n  message Ok\n  message Late\n  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Late -> I }\n  request Go -> Ok within 1ms else Late\n}";
  both("an answer owed once an instance's conversation is over", ["property two.Go.answered", "deadlock"], { port: two, decls: D }, comp("  var done: bool = false\n  on cli?Ask { done = true  send cli!Yes }\n  on two?Go { if not done { send two!Ok } }", "component C for S per id: K"));
  // a conversation that opens once others closed, whose keys nothing holds: the counterexample names none of them again
  both("the third answer", ["property p", "property p"], { items: "  property p: at_most 2 cli!Yes" }, YESK);
  // an ordered value that a pure external answered and nothing holds: the next one, in its gap, has another name
  gives("a second ordered value with another answer, once the first was forgotten", "property p", once(FRESH, { messages: "  message Ask(o: O)", decls: "\ntype O = ordered", items: "  external pure ok(o: O): bool\n  property p: never cli!Busy" }),
    comp("  var tok: K\n  timer t\n  on cli[k]?Ask(o) { if ok(o) { start t after 1ms  send cli[k]!Yes } else { if k == tok { send cli[k]!Busy } else { send cli[k]!Yes } } }\n  on t { if tok == none { tok = new } }"));
  // a used key and the memo of a pure external are no places of each other's values, so both are forgotten
  gives2("a used key asked of a pure external is forgotten", "proved", once(FRESH, { items: "  external pure ok(k: K): bool" }), comp("  on cli[k]?Ask { if ok(k) { send cli[k]!Yes } else { send cli[k]!No } }"), 60);
}
cases.push(["with fresh keys and none kept, the states are those with any key, and two keys kept are used in one order", (a) => {
  const n = (key: string, c: string, o = {}) => { const r = a.check(once(key, o), c); return r.result === "proved" ? r.states : 0; };
  // two keys kept, which closed in either order: one state for the two, not one for each order
  const two = n(FRESH, comp("  var x: K\n  var y: K\n  on cli[k]?Ask(i) { if i { x = k } else { y = k }  send cli[k]!Yes }"), { messages: "  message Ask(i: bool)" });
  if (process.argv.includes("--verbose")) console.log(`    ${n(FRESH, YESK)} states, ${n(KEY, YESK)} with any key; two keys kept: ${two}`);
  return n(FRESH, YESK) === n(KEY, YESK) && n(KEY, YESK) > 0 && two === 117;
}]);
{
  const ask = (key: string) => ({ type: "env_send", port: "cli", key, msg: "Ask", values: [] }), take = (key: string) => ({ type: "deliver", port: "cli", key });
  cases.push(["viz run refuses an opening with a used key, whenever its conversation closed", (a) => {
    const r = acted(a, once(FRESH), YESK, [ask("#1"), take("#1"), ask("#2"), take("#2"), ask("#1")]);
    return r.result === "error" && /^step 5: .*"key":"#1".* is not enabled$/.test(r.actions[0]) && acted(a, once(KEY), YESK, [ask("#1"), take("#1"), ask("#2"), take("#2"), ask("#1")]).result === "stopped";
  }]);
  cases.push(["an opening that was lost, or refused, does not use its key", (a) => {
    const s = once(FRESH, { items: "  faults { loss 1 on cli }" }), wait = comp("  timer t  var w: K\n  on cli[k]?Ask { w = k  start t after 1ms }\n  on t { if w != none { send cli[w]!Busy } }");
    const lost = acted(a, s, YESK, [ask("#1"), { type: "lose", port: "cli", key: "#1", queue: "to_component", index: 0 }, ask("#1"), take("#1")]);
    const refused = acted(a, s, wait, [ask("#1"), take("#1"), ask("#2"), take("#2"), { type: "advance", ms: 1 }, { type: "timer", timer: "t" }, ask("#2"), take("#2")]);
    return lost.result === "stopped" && refused.result === "stopped" && refused.events[4].join() === "cli[#2]~Refused" && refused.events[8].join() === "cli[#2]?Ask";
  }]);
  cases.push(["a seeded run opens with keys that no conversation used", (a) => {
    for (let seed = 1; seed <= 20; seed++) {
      const r = a.run(once(FRESH), YESK, { seed, steps: 60 });
      if (r.result !== "stopped" || r.steps.filter((x) => x.act?.type === "env_send").length < 5) return false;
    }
    return true;
  }]);
  cases.push(["a key used on one port opens on another", (a) => {
    const s = once(FRESH, { port: " max 1\n  provides web: Shop max 1" }), c = comp("  on cli[k]?Ask { send cli[k]!Yes }\n  on web[k]?Ask { send web[k]!Yes }");
    const web = (type: string) => (type === "deliver" ? { type, port: "web", key: "#1" } : { type, port: "web", key: "#1", msg: "Ask", values: [] });
    const r = acted(a, s, c, [ask("#1"), take("#1"), web("env_send"), web("deliver"), web("env_send")]);
    return r.result === "error" && /^step 5: .*"port":"web".* is not enabled$/.test(r.actions[0]);
  }]);
}
/** Lemma K: the search that keeps every used key and the one that forgets those the state does not hold, level by level.
 *  Each state of the second is one of the first, the used keys cut to those the state holds; each of the first has the
 *  same state in the second, with those used keys or fewer; and both meet the same violations and outcomes of the checks (`said`). How many
 *  states of the first the second has with fewer: a used key that left the state and came back */
function forgets(a: Api, s: string, c: string, depth: number): { why: string; back: number; states: number; said: string } {
  const m = a.buildModel(a.parse(s, "service"), a.parse(c, "component"));
  const texts = (x: unknown, out = new Set<string>()): Set<string> => { if (typeof x === "string") out.add(x); else if (x && typeof x === "object") for (const y of Object.values(x)) texts(y, out); return out; };
  /** the state without its used keys, and those it holds */
  const cut = (st: State): { key: string; rest: string; used: string[] } => {
    const has = texts({ ...st, uk: null }), key = canonical({ ...st, uk: st.uk!.map((ks) => ks.filter((k) => has.has(k as string))) }).key, o = JSON.parse(key) as State, used = o.uk!.flatMap((ks, i) => ks.map((k) => `${i}${k}`));
    delete o.uk;
    return { key, rest: JSON.stringify(o), used };
  };
  const search = (keepUsed: boolean) => {
    const sem = new a.Sem(m.service, new a.Dsl(m.component!, m.service), { keepUsed }), first = sem.initial();
    if (first.k !== "ok") throw new Error("no first state");
    let level = [first.state];
    const seen = new Set<string>(), levels: { states: Map<string, ReturnType<typeof cut>>; found: Set<string> }[] = [];
    for (let d = 0; d <= depth; d++) {
      const states = new Map<string, ReturnType<typeof cut>>(), found = new Set<string>(), next: State[] = [];
      for (const st of level) {
        // the search that keeps them all tells apart two states that differ in keys no longer held
        const x = cut(st), id = keepUsed ? `${x.key}${st.uk!.map((ks) => ks.length)}` : canonical(st).key;
        if (seen.has(id)) continue;
        seen.add(id);
        if (!keepUsed && id !== x.key) throw new Error(`a used key that the state holds no more is kept: ${id}`);
        states.set(x.key, x);
        const said = sem.checkState(st);
        if (said) found.add(JSON.stringify(said));
        // the client's values: those in the state, two new (a key and a field), and for the search that keeps them, the used ones too
        const have = [...texts(st)].filter((v) => /^#\d+$/.test(v)), top = Math.max(0, ...have.map((v) => +v.slice(1))), values = (t: RType): Value[] => (t.k === "opaque" ? [...have, `#${top + 1}`, `#${top + 2}`] : dom(t));
        for (const act of sem.enabled(st, values)) {
          const stack: boolean[][] = [[]];
          while (stack.length) {
            const watch = stack.pop()!, r = sem.step(st, { ...act, watch } as Action, [], { fork: true });
            if (r.k === "need_watch") { stack.push([...watch, true], [...watch, false]); continue; }
            if (r.k === "violation") found.add(`${r.kind} ${r.property ?? ""}`);
            if (r.k === "ok") next.push(r.state);
          }
        }
      }
      levels.push({ states, found });
      level = next;
    }
    return levels;
  };
  const all = search(true), few = search(false);
  // a state may be met a level later by one of them: what is compared is all that was met up to each level
  const upTo = (ls: typeof all, d: number) => ls.slice(0, d + 1);
  let back = 0;
  for (let d = 0; d <= depth; d++) {
    const F = new Map(upTo(all, d).flatMap((l) => [...l.states])), A = new Map(upTo(few, d).flatMap((l) => [...l.states])), of = (ls: typeof all) => JSON.stringify([...new Set(upTo(ls, d).flatMap((l) => [...l.found]))].sort());
    if (of(all) !== of(few)) return { why: `up to level ${d}, ${of(all)} against ${of(few)}`, back, states: 0, said: "" };
    for (const k of A.keys()) if (!F.has(k)) return { why: `level ${d}: ${k} is met only when used keys are forgotten`, back, states: 0, said: "" };
    const byRest = new Map<string, string[][]>();
    for (const x of A.values()) byRest.set(x.rest, [...(byRest.get(x.rest) ?? []), x.used]);
    for (const x of F.values()) {
      if (!byRest.get(x.rest)?.some((u) => u.every((k) => x.used.includes(k)))) return { why: `level ${d}: ${x.key} is met only when used keys are kept`, back, states: 0, said: "" };
      if (d === depth && !A.has(x.key)) back++;
    }
  }
  return { why: "", back, states: few.reduce((n, l) => n + l.states.size, 0), said: [...new Set(few.flatMap((l) => [...l.found]))].sort().join(", ") };
}
for (const [what, o, c, depth, back, said = ""] of [
  ["in a variable", {}, "  var was: K\n  on cli[k]?Ask { if was != k { was = k }  send cli[k]!Yes }", 8, false],
  ["in a monitor", { items: "  property p: for each j: at_most 1 cli[j]?Ask" }, "  on cli[k]?Ask { send cli[k]!Yes }", 8, false],
  ["of two ports", { port: " max 1\n  provides web: Shop max 1" }, "  on cli[k]?Ask { send cli[k]!Yes }\n  on web[k]?Ask { send web[k]!Yes }", 6, false],
  ["in a request", { messages: "  message Ask(o: K)", items: "  faults { dup 1 on cli }" }, "  on cli[k]?Ask(o) { send cli[k]!Yes }", 5, true],
  ["in a variable that a request gives, with an answer that tells", { messages: "  message Ask(o: K)", items: "  property p: at_most 1 cli!Busy" }, "  var was: K\n  on cli[k]?Ask(o) { if was == k { send cli[k]!Busy } else { was = o  send cli[k]!Yes } }", 5, true],
  // the two that a used key breaks, once it was forgotten and came back by the other field: a property, and a read
  ["given back, with a property that it breaks", { messages: "  message Ask(o: K)", items: "  property p: never cli!Busy" }, "  var was: K\n  on cli[k]?Ask(o) { if was == k { send cli[k]!Busy } else { was = o  send cli[k]!Yes } }", 5, true, "property p"],
  ["given back, with a read that has then no value", { messages: "  message Ask(o: K)\n  read N: int[0..1]" }, "  var was: K\n  var n: int[1..2]\n  read N = n\n  on cli[k]?Ask(o) { if was == k { n = 2 } else { was = o }  send cli[k]!Yes }", 5, true, "runtime_error"],
] as [string, Parameters<typeof once>[1], string, number, boolean, string?][]) {
  cases.push([`Lemma K, a used key ${what}: the search that forgets it meets what the one that keeps it does`, (a) => {
    const r = forgets(a, once(FRESH, o), comp(c), depth);
    if (process.argv.includes("--verbose")) console.log(`    ${what}: ${r.why || "equal"}, ${r.states} states, ${r.back} with a key that came back, met: ${r.said || "nothing"}`);
    return r.why === "" && r.states > 15 && (r.back > 0) === back && (said ? r.said.includes(said) : r.said === "");
  }]);
}
/** The counterexamples: random programs whose violation needs a new value once another was forgotten (generateForgotten).
 *  Each must be found and replayed by viz run, step for step, and must need what is written beside its seed: without the
 *  notes of those values the same counterexample has a name that viz run does not give. Each is a case of its own, which
 *  a mutation names; `--forgotten N` takes the seeds 1 to N in one case, whose larger programs may pass the budget, and
 *  says how many did */
const randomK = (what: string) => `Lemma K, a random program that breaks a property once a value was forgotten (${what}): viz run replays its counterexample`;
const seedsTo = Number(process.argv[process.argv.indexOf("--forgotten") + 1] || 0);
const ALL = "a value", CLI = "a key of the first port", WEB = "a key of the second port", ANSWER_OF = "an answer";
const FORGOTTEN: [seed: number, needs: string, what: string][] = process.argv.includes("--forgotten") ? Array.from({ length: seedsTo }, (_, k) => [k + 1, ALL, ""]) : [
  [3, ANSWER_OF, "per, a timer, a key, dropped"], [11, ANSWER_OF, "per, a timer, a lease, dropped"], [22, ANSWER_OF, "per, a handler, a key, asked"],
  [27, ANSWER_OF, "per, a handler, a lease, asked"], [139, ANSWER_OF, "per, a timer, a key, asked"], [24, ANSWER_OF, "per, a timer, a lease, asked"],
  [44, ANSWER_OF, "one port, a handler, a key, asked"], [13, ANSWER_OF, "one port, a handler, a lease, asked"], [105, ANSWER_OF, "one port, a timer, a key, asked"],
  [80, ANSWER_OF, "one port, a timer, a lease, asked"], [14, ANSWER_OF, "one port, a timer, a key, dropped"], [26, ANSWER_OF, "one port, a timer, a lease, dropped"],
  [7, ANSWER_OF, "one port, a timer, its key, dropped"], [63, CLI, "one port, a timer, a key, no external"], [10, CLI, "one port, a handler, a lease, no external"], [4, CLI, "one port, a timer, a lease, no external"],
  [6, CLI, "one port, a handler, its key, no external"], [16, CLI, "one port, a timer, its key, no external"], [8, CLI, "one port, a handler, a key, no external"],
  [57, WEB, "two ports, a timer, a lease, no external, two key types"],
];
cases.push(["Lemma K, the random programs: one of each kind with one port, and with an instance per key, is replayed", () => {
  const kinds = new Set(Array.from({ length: 600 }, (_, k) => generateForgotten(k + 1).what)), listed = new Set(FORGOTTEN.map((x) => x[2]));
  const left = [...kinds].filter((k) => !k.startsWith("two ports") && !listed.has(k));
  if (left.length && !process.argv.includes("--forgotten")) throw new Error(`no seed is listed for: ${left.join("; ")}`);
  // (those with two ports search longer: one is listed, and `--forgotten` takes the others)
  return ["a handler, a key, asked", "a timer, a key, asked", "a timer, a lease, dropped"].every((k) => kinds.has(`two ports, ${k}`));
}]);
for (const programs of process.argv.includes("--forgotten") ? [FORGOTTEN] : FORGOTTEN.map((x) => [x])) cases.push([randomK(programs[0][2] || `${seedsTo} seeds`), (a) => {
  let past = 0;
  for (const [seed, needs, what] of programs) {
    const g = generateForgotten(seed), found = () => a.check(g.service, g.component, { maxStates: 30_000 }), r = found();
    if (what && g.what !== what) throw new Error(`seed ${seed} is ${g.what}, not ${what}`);
    if (r.result === "inconclusive" && !what) { past++; continue; }
    if (r.result !== "violation" || r.property !== "p") throw new Error(`seed ${seed} (${g.what}): ${JSON.stringify(r).slice(0, 200)}`);
    const v = a.run(g.service, g.component, { trace: r.steps });
    if (v.result !== "violation" || JSON.stringify(v.steps) !== JSON.stringify(r.steps)) throw new Error(`seed ${seed} (${g.what}): viz run gives ${v.result}`);
    if (a !== real) continue;
    // the same without the notes of what it needs
    const proto = a.Sem.prototype as unknown as { note(s: State, vs: Value[]): void }, note = proto.note;
    const left = (s: State, x: Value): boolean => { const used = [0, 1].map((p) => !!s.uk?.[p]?.includes(x)); return needs === CLI ? !used[0] : needs === WEB ? !used[1] : needs === ANSWER_OF ? used[0] || used[1] : false; };
    let without = "";
    proto.note = function (s, vs) { note.call(this, s, vs.filter((x) => left(s, x))); };
    try { without = found().result; } catch (e) { if (!/viz run (does not reproduce|gives) the counterexample/.test((e as Error).message)) throw e; } finally { proto.note = note; }
    if (without) throw new Error(`seed ${seed} (${g.what}) does not need the name of ${needs} that was forgotten: ${without} without its note`);
  }
  if (past) console.log(`    ${programs.length} programs, ${past} past the budget`);
  return programs.length > past;
}]);

// ---------------------------------------------------------------- the generated property
const G = "cli.Ask.answered";
gives("a component that answers at once", "proved", service(), ANSWER);
gives("a component that answers from a timer within the bound", "proved", service(), comp("  timer t\n  on cli?Ask { start t after 4ms }\n  on t { send cli!Busy }"));
gives("a component whose timer and lag pass the bound", `property ${G}`, service(), comp("  timer t\n  on cli?Ask { start t after 5ms }\n  on t { send cli!Busy }"));
gives("a component whose timer passes the bound", `property ${G}`, service(), comp("  timer t\n  on cli?Ask { start t after 9ms }\n  on t { send cli!Busy }"));
gives("a component that does not answer", "deadlock", service(), comp("  on cli?Ask { }"));
gives("a component that does not answer and re-arms its timer", `property ${G}`, service(), comp("  timer t\n  on cli?Ask { start t after 3ms }\n  on t { start t after 3ms }"));
gives("a component that answers twice", "send_outside_protocol", service(), comp("  on cli?Ask { send cli!Yes  send cli!No }"));
gives("a component that answers again from a timer", "send_outside_protocol", service(), comp("  timer t\n  on cli?Ask { start t after 1ms  send cli!Yes }\n  on t { send cli!Busy }"));
const keyed = (max: number, items = "") => service({ decls: KD, contract: contract({ key: KEY }), port: `provides cli: Shop max ${max}`, items });
// two conversations, one timer: a second request starts the timer of the first again, whose reply is then late, while
// the second is answered at once, which the property without `for each` takes for the reply to both
const LATE = comp("  var a: K\n  timer t\n  on cli[k]?Ask { if a == none { a = k  start t after 3ms } else { start t after 9ms  send cli[k]!Yes } }\n  on t { send cli[a]!Busy  a = none }");
gives("a keyed port: each conversation answered", "proved", keyed(2), comp("  on cli[k]?Ask { send cli[k]!Yes }"));
gives("a keyed port: one conversation late while another is answered", `property ${G}`, keyed(2), LATE);
cases.push(["a keyed port: the property is for each key", (a) => { const r = a.check(keyed(2), comp("  on cli[k]?Ask { send cli[k]!Yes }")); return r.result === "proved" && r.properties.some((p) => p.startsWith(`${G}: for each `)); }]);
// a 'requires' port keeps the ordinary rules: nothing is generated for the component's own requests, and a reply is
// taken from the queue
{
  const relay = (key: string, protocol?: string) => `contract G { message Go  message Ok  protocol { initial I  I ? Go -> W  W ! Ok -> I } }
${contract({ key, protocol })}
service S { provides go: G  requires cli: Shop  time { timer lag 1ms }  faults { dup 1 on cli } }`;
  const RELAY = comp("  on go?Go { send cli!Ask }\n  on cli?Yes { send go!Ok }\n  on cli?No { send go!Ok }\n  on cli?Busy { send go!Ok }");
  for (const [name, s] of [["a", relay("")], ["an exchange of a", relay("  key exchange", "    I ? Ask -> W\n    W ! Yes -> E\n    W ! No -> E\n    W ! Busy -> E")]]) cases.push([`${name} 'requires' port with request clauses keeps the ordinary rules, with no generated property`, (a) => {
    const r = a.check(s, RELAY);
    return r.result === "proved" && r.properties.length === 0 && r.requests === undefined;
  }]);
}
const PER = (items = "") => service({ decls: KD, contract: contract({ key: KEY }), port: "provides cli: Shop", items });
gives("a per component", "proved", PER(), comp("  on cli?Ask { send cli!Yes }", "component C for S per k: K"));
gives("a per component that is late", `property ${G}`, PER(), comp("  timer t\n  on cli?Ask { start t after 5ms }\n  on t { send cli!Busy }", "component C for S per k: K"));
cases.push(["the clauses, the reads and the senders in a proof, as data", (a) => {
  const r = a.check(from("cli?Ask by A  cli@N by any", "provides cli: Shop serve within 2ms from R"), reads("read N = true"));
  return r.result === "proved" && JSON.stringify([r.requests, r.reads, r.senders]) === JSON.stringify([
    [{ port: "cli", request: "Ask", replies: ["Yes", "No"], else: "Busy", within_ms: 5, property: G, serve_within_ms: 2 }],
    [{ port: "cli", read: "N", params: [], type: "bool" }],
    [{ port: "cli", type: "R", allow: [{ event: "cli?Ask", by: ["A"] }, { event: "cli@N", by: "any" }] }],
  ]);
}]);
cases.push(["the parameters of a read in a proof, as data", (a) => {
  const r = a.check(RS("  read N(a: bool, b: int[0..1]): int[0..5]"), reads("read N(a, b) = 5"));
  return r.result === "proved" && JSON.stringify(r.reads) === JSON.stringify([{ port: "cli", read: "N", params: [{ name: "a", type: "bool" }, { name: "b", type: "int[0..1]" }], type: "int[0..5]" }]);
}]);
cases.push(["a program without the new forms has none of the keys", (a) => {
  const r = a.check(service({ contract: contract({ clauses: "" }) }), ANSWER);
  return r.result === "proved" && !("requests" in r) && !("reads" in r) && !("senders" in r);
}]);
cases.push(["viz gen takes a port that has senders and nothing else of item 9", (a) => {
  const s = service({ decls: ROLE, contract: contract({ clauses: "" }), port: "provides cli: Shop from R", items: "  allow { cli?Ask by any }", time: "" });
  const r = a.generate(s, ANSWER);
  return a.check(s, ANSWER).result === "proved" && r.result === "generated";
}]);
cases.push(["viz gen takes the program, and refuses the component that is the client of its contract", (a) => {
  const client = `${contract()}\ncontract Go { message Hi  protocol { initial I  I ? Hi -> I } }\nservice S { provides go: Go  requires cli: Shop  time { timer lag 0ms } }`;
  const r = a.generate(client, "component C for S { on go?Hi { } on cli?Yes { } on cli?No { } on cli?Busy { } }");
  return a.generate(service(), ANSWER).result === "generated" && r.result === "error" && r.errors[0].code === "gen.frontend_forms";
}]);

// ---------------------------------------------------------------- reads in every state
const RS = (decl: string, items = "", clauses = "") => service({ decls: KD, contract: contract({ reads: decl, clauses, messages: "" }), items, time: "" });
gives("a read whose value is always in its type", "proved", RS("  read N: int[0..3]"), reads("read N = 3"));
gives("a read out of its type at the initial state", "runtime_error", RS("  read N: int[1..3]"), reads("read N = n", "  var n: int[0..3]"));
gives("a read out of its type in a later state", "runtime_error", RS("  read N: int[0..1]"), comp("  var n: int[0..3]\n  read N = n\n  on cli?Ask { if n < 2 { n = n + 1 } send cli!Yes }"));
gives("a read that divides by zero for one argument", "runtime_error", RS("  read N(a: int[0..3]): int[0..9]"), reads("read N(a) = 9 / (3 - a)"));
const ZERO = "  var zero: int[0..1]";
for (const [type, last] of [["R", "B"], ["bool", "true"], ["Day", "@2026-01-04"]])
  gives(`a read that fails only on the last value of ${type === "Day" ? "a date" : type === "R" ? "an enum" : "a bool"}`, "runtime_error", `type R = enum { A, B }\n${DAY}\n${RS(`  read N(a: ${type}): bool`)}`, reads(`read N(a) = a != ${last} or 1 / zero == 0`, ZERO));
gives("a read that fails only on the key of its instance", "runtime_error", service({ decls: KD, contract: contract({ key: KEY, reads: "  read N(a: K): bool", clauses: "" }), time: "" }), comp(`${ZERO}\n  read N(a) = a != id or 1 / zero == 0\n  on cli?Ask { send cli!Yes }`, "component C for S per id: K"));
gives("a read that is none", "runtime_error", RS("  read N: K"), reads("read N = k", "  var k: K"));
gives("a read that fails only on two distinct opaque arguments", "runtime_error", RS("  read Eq(a: K, b: K): bool"), reads("read Eq(a, b) = (a == b) or (1 / zero == 0)", "  var zero: int[0..1]"));
gives("a read that fails only on two equal opaque arguments", "runtime_error", RS("  read Eq(a: K, b: K): bool"), reads("read Eq(a, b) = (a != b) or (1 / zero == 0)", "  var zero: int[0..1]"));
gives("a read that fails only on an argument above another", "runtime_error", service({ decls: "type O = ordered", contract: contract({ reads: "  read Gt(a: O, b: O): bool", clauses: "" }), time: "" }), reads("read Gt(a, b) = (a <= b) or (1 / zero == 0)", "  var zero: int[0..1]"));
gives("a read of an instant that is none", "proved", READ("  read Set: bool"), comp("  var t: time\n  read Set = t != none\n  on cli?Ask { t = now  send cli!Yes }"));
cases.push(["the error of a read has its name, its code and its arguments", (a) => {
  const r = a.check(RS("  read Eq(a: K, b: K): bool"), reads("read Eq(a, b) = (a == b) or (1 / zero == 0)", "  var zero: int[0..1]"));
  return r.result === "violation" && r.code === "runtime.division_by_zero" && r.detail.includes("the read Eq(#1, #2)");
}]);
for (const [type, decl, what] of [["K", KD, "an opaque"], ["O", "type O = ordered", "an ordered value"], ["Day", DAY, "a date"]]) cases.push([`a read that is none (${what}) is not said to be sent`, (a) => {
  const r = a.check(service({ decls: decl, contract: contract({ reads: `  read N: ${type}`, clauses: "" }), time: "" }), reads("read N = k", `  var k: ${type}`));
  return r.result === "violation" && r.code === "runtime.none_sent" && r.detail.includes(`the read 'N' is none (${what} without a value) and cannot be returned`);
}]);
// each of the three forms alone
for (const [what, s, c] of [
  ["reads", RS("  read N: bool"), reads("read N = true")],
  ["request clauses", service(), ANSWER],
  ["senders", service({ decls: ROLE, contract: contract({ clauses: "" }), port: "provides cli: Shop from R", items: "  allow { cli?Ask by any }", time: "" }), ANSWER],
]) cases.push([`engine E4 names the forms it refuses the program for: ${what}`, (a) => {
  const r = a.check(s, c, { engine: "bdd" });
  return r.result === "error" && r.errors[0].code === "type.outside_e4" && r.errors[0].message.includes("it uses request clauses, reads or senders");
}]);
cases.push(["viz run stops at a state whose read fails", (a) => {
  const r = a.run(RS("  read N: int[0..1]"), comp("  var n: int[0..3]\n  read N = n\n  on cli?Ask { n = 2 send cli!Yes }"), { trace: [{ act: { type: "env_send", port: "cli", msg: "Ask", values: [] } }, { act: { type: "deliver", port: "cli" } }] });
  return r.result === "violation" && r.kind === "runtime_error" && r.steps.length === 3;
}]);
/** a read of n parameters of one type, whose value does not fail */
const MANY = (n: number, type: string, vars = "", on = "send cli!Yes") => {
  const ps = Array.from({ length: n }, (_x, j) => `a${j}`);
  return [service({ decls: `${KD}\ntype O = ordered`, contract: contract({ reads: `  read N(${ps.map((p) => `${p}: ${type}`).join(", ")}): bool`, clauses: "" }), time: "" }),
    comp(`${vars}\n  read N(${ps.join(", ")}) = a0 == a1\n  on cli?Ask { ${on} }`)] as const;
};
// the combinations of n arguments with no value present: the Bell numbers for opaque ones (52, 203), the numbers of
// weak orders for ordered ones (75, 541); the read is evaluated exactly that many times in a state
for (const [n, type, count] of [[5, "K", 52], [6, "K", 203], [4, "O", 75], [5, "O", 541]] as [number, string, number][]) {
  const [s, c] = MANY(n, type);
  gives2(`a read of ${n} ${type === "K" ? "opaque" : "ordered"} arguments with a budget of its ${count} combinations`, "proved", s, c, count);
  gives2(`a read of ${n} ${type === "K" ? "opaque" : "ordered"} arguments with a budget of one less`, "limit.read_arguments", s, c, count - 1);
  cases.push([`the ${count} combinations of ${n} ${type === "K" ? "opaque" : "ordered"} arguments are those evaluated`, (a) => evaluated(a, s, c) === count]);
}
{ // the values of the state count: with one value present, three opaque arguments take 15 combinations, not 5
  const [s, c] = MANY(3, "K", "  var k: K", "k = new  send cli!Yes");
  gives2("a read past the budget in a later state", "limit.read_arguments", s, c, 14);
  gives2("a read within the budget in every state", "proved", s, c, 15);
}

cases.push(["a named read with more orders than the budget is reported as the read", (a) => {
  const s = service({ decls: "type O = ordered", contract: contract({ reads: "  read N(a: O, b: O, c: O): bool", clauses: "" }), time: "", items: "  goal g: reach cli@N" });
  const r = a.check(s, reads("read N(a, b, c) = a < b or b < c"), { maxStates: 26 });
  return r.result === "inconclusive" && r.code === "limit.read_arguments" && r.reason.startsWith("the read 'N' takes 27 combinations");
}]);
{
  // two reads of 10 arguments each, both named: 20 choices for the client in each state
  const s = service({ contract: contract({ reads: "  read M(a: int[0..9]): bool\n  read N(a: int[0..9]): bool", clauses: "" }), time: "", items: "  goal g: reach cli@M\n  goal h: reach cli@N" });
  const c = comp("  read M(a) = a > 3\n  read N(a) = a > 5\n  on cli?Ask { send cli!Yes }");
  gives2("the choices of two named reads together, within the budget", "proved", s, c, 20);
  gives2("the choices of two named reads together, one past the budget", "limit.read_arguments", s, c, 19);
  // viz run makes no list of them: it shows each read once with the types of its parameters, or draws one value of each
  cases.push(["viz run does not count the choices of two named reads together", (a) => [undefined, 1].every((seed) => {
    const r = a.run(s, c, { trace: [], maxStates: 19, ...(seed ? { seed, steps: 3 } : {}) });
    return r.result === "stopped" && r.enabled!.filter((x) => x.type === "read").length === 2;
  })]);
}
/** a read of two arguments of domains far past any budget, which fails on the first: one that is evaluated ends at once */
const WIDE = [MANY(2, "int[0..4294967295]")[0], MANY(2, "bool")[1].replace("a0 == a1", "1 / a0 > a1")] as const;
cases.push(["viz run has the checker's budget for the reads of a state", (a) => {
  const got = (p: readonly [string, string], maxStates?: number, trace: unknown[] = []) => { const r = a.run(p[0], p[1], { trace, ...(maxStates ? { maxStates } : {}) }) as { result: string; code?: string; steps?: unknown[] }; return `${r.result} ${r.code ?? ""} ${r.steps?.length ?? 0}`; };
  const over = "inconclusive limit.read_arguments 1", ends = "stopped stop.end_of_trace 1";
  return got(WIDE) === over && got(MANY(2, "int[0..9]"), 99) === over && got(MANY(2, "int[0..9]"), 100) === ends
    && got(MANY(5, "K"), 51) === over && got(MANY(5, "K"), 52) === ends;
}]);
{ // a budget above the longest list: the values are taken one at a time, and a read the client makes is refused first
  const huge = 5_000_000_000, wide = "  read N(a: int[0..4294967295]): bool", first = comp("  read N(a) = 1 / a > 0\n  on cli?Ask { send cli!Yes }");
  gives2("a read that fails on the first value of a domain longer than any list", "runtime_error", RS(wide), first, huge);
  cases.push(["viz run takes the values of such a domain one at a time", (a) => (a.run(RS(wide), first, { trace: [], maxStates: huge }) as { kind?: string }).kind === "runtime_error"]);
  cases.push(["viz run has no limit on a list of a named read's choices, which it does not make", (a) => (a.run(RS(wide, "  goal g: reach cli@N"), first, { trace: [], maxStates: huge }) as { kind?: string }).kind === "runtime_error"]);
  cases.push(["the choices of a client over such a domain are refused before they are listed, and a larger budget is not advised", (a) => {
    const r = a.check(RS(wide, "  goal g: reach cli@N"), first, { maxStates: huge });
    return r.result === "inconclusive" && r.code === "limit.read_arguments" && r.reason.includes("whatever its budget") && !r.reason.includes("--max-states");
  }]);
}
gives2("a read of a domain too wide to list", "limit.read_arguments", ...WIDE, 1_000_000);
{ // a client that makes a read chooses among every present and new value: five arguments of five new values each, 3125
  // choices, though the read is evaluated 52 times
  const [s, c] = MANY(5, "K"), named = s.replace(/\n\}\s*$/, "\n  goal g: reach cli@N\n}\n");
  gives2("a read no goal names, within the budget", "proved", s, c, 3124);
  gives2("the choices of the client of a read a goal names, within the budget", "proved", named, c, 3125);
  gives2("the choices of the client of a read a goal names, one past the budget", "limit.read_arguments", named, c, 3124);
}

// ---------------------------------------------------------------- read events
const COUNT = comp("  var n: int[0..2]\n  read N = n\n  on cli?Ask { if n < 2 { n = n + 1 } send cli!Yes }");
gives("a read's value in a property", "property p", RS("  read N: int[0..2]", "  property p: always last(cli@N(v): v) <= 1"), COUNT);
gives("a read's value within its bound", "proved", RS("  read N: int[0..2]", "  property p: always last(cli@N(v): v) <= 2"), COUNT);
gives("a read before a message", "property p", RS("  read N: int[0..2]", "  property p: cli?Ask precedes cli@N"), COUNT);
gives("a goal that reads", "proved", RS("  read N: int[0..2]", "  goal g: reach cli!Yes, cli@N"), COUNT);
gives("a read does not answer: the client is not waited for", "obligation p", RS("  read N: int[0..2]", "  property p: after cli!Yes respond cli@N"), COUNT);
gives("a read's opaque argument", "property p", RS("  read Has(a: K): bool", "  property p: cli@Has(a, v) precedes each cli@Has(a, v)"), reads("read Has(a) = a == k", "  var k: K"));
refuses("an event of a read no contract declares", "type.message_not_in_contract", RS("  read N: int[0..2]", "  property p: never cli@Zed"), COUNT);
refuses("a read event of a 'requires' port", "type.event_direction", service({ contract: contract({ reads: "  read N: bool", clauses: "" }), port: "requires cli: Shop", items: "  property p: never cli@N", time: "" }), comp("  on cli?Yes { }\n  on cli?No { }\n  on cli?Busy { }"));
// the arguments of a read are values of the trace, written by code of its own with and without time
for (const [name, time] of [["without time", ""], ["with time", undefined]] as const) cases.push([`a counterexample shows a read's arguments and its value, ${name}`, (a) => {
  const s = service({ decls: `${DAY}\ntype O = ordered`, contract: contract({ reads: "  read N(d: Day, b: bool, o: O): int[0..5]", clauses: "" }), items: "  property p: at_most 0 cli@N", ...(time === undefined ? {} : { time }) });
  const c = reads("read N(d, b, o) = 5"), r = a.check(s, c);
  if (r.result !== "violation") return false;
  const last = r.steps[r.steps.length - 1], q = a.run(s, c, { trace: r.steps });
  if (process.argv.includes("--verbose")) console.log(`    ${last.action}`);
  return last.action === 'client of \'cli\' reads N(d="@2026-01-01", b=false, o=0): 5' && q.result === "violation" && JSON.stringify(q.steps) === JSON.stringify(r.steps);
}]);
cases.push(["reads no property names add no state and no transition", (a) => {
  const f = (items: string) => a.check(RS("  read N: int[0..2]", items), COUNT);
  const none = f(""), goal = a.check(service({ contract: contract({ clauses: "" }), time: "" }), comp("  var n: int[0..2]\n  on cli?Ask { if n < 2 { n = n + 1 } send cli!Yes }"));
  return none.result === "proved" && goal.result === "proved" && none.states === goal.states && none.transitions === goal.transitions;
}]);
cases.push(["a counterexample with a read replays in viz run", (a) => {
  const s = RS("  read N: int[0..2]", "  property p: always last(cli@N(v): v) <= 1");
  const r = a.check(s, COUNT);
  if (r.result !== "violation") return false;
  const q = a.run(s, COUNT, { trace: r.steps });
  return q.result === "violation" && q.property === "p" && JSON.stringify(q.steps) === JSON.stringify(r.steps) && r.steps[r.steps.length - 1].events?.[0] === "cli@N";
}]);

// ---------------------------------------------------------------- senders
const WHO = comp("  read N = true\n  on cli?Ask from w { if w == A { send cli!Yes } else { send cli!No } }");
gives("a sender 'allow' does not list never sends", "proved", from("cli?Ask by A  cli@N by any", undefined, "  property p: never cli?Ask from B\n  property q: never cli!No"), WHO);
gives("a sender 'allow' lists sends", "property p", from("cli?Ask by A or B  cli@N by any", undefined, "  property p: never cli?Ask from B"), WHO);
gives("'any' is every sender", "property p", from("cli?Ask by any  cli@N by any", undefined, "  property p: never cli!No"), WHO);
gives("a reader 'allow' does not list never reads", "proved", from("cli?Ask by A  cli@N by A", undefined, "  property p: never cli@N from B"), WHO);
gives("a reader 'allow' lists reads", "property p", from("cli?Ask by A  cli@N by any", undefined, "  property p: never cli@N from B"), WHO);
gives("a sender in the second event of 'only if'", "property p", from(ANY, undefined, "  property p: cli!Yes only if cli?Ask from A"), FROM);
gives("a sender in the second event of 'only if', the one 'allow' lists", "proved", from("cli?Ask by A  cli@N by any", undefined, "  property p: cli!Yes only if cli?Ask from A"), FROM);
{
  const s = (by: string) => service({ decls: `${ROLE}\n${KD}`, contract: contract({ key: KEY, clauses: "" }), port: "provides cli: Shop max 1 from R", items: `  allow { cli?Ask by ${by} }\n  property p: for each k: never cli[k]?Ask from B`, time: "" });
  gives("a sender under 'for each'", "property p", s("any"), comp("  on cli[k]?Ask { send cli[k]!Yes }"));
  gives("a sender under 'for each' that 'allow' does not list", "proved", s("A"), comp("  on cli[k]?Ask { send cli[k]!Yes }"));
}
const OWN = (body: string) => comp(`  var o: U\n  read N = true\n  on cli?Ask from w { ${body} }`);
const FIRST = from("cli?Ask by any  cli@N by any", "provides cli: Shop from U", "  property p: only cli?Ask from w precedes each cli?Ask from w".replace("only", "first"));
gives("an opaque sender: another may send", "property p", FIRST, OWN("send cli!Yes"));
const ACK = service({ decls: ROLE, port: "provides cli: Shop from U", contract: contract({ messages: "", reads: "" }), items: "  allow { cli?Ask by any }\n  property p: at_most 1 cli!No\n  goal g: reach cli!Yes, cli!No" });
gives("an opaque sender compared with the first one", "property p", ACK, comp("  var o: U\n  on cli?Ask from w { if o == none { o = w } if o == w { send cli!Yes } else { send cli!No } }"));
cases.push(["the detail of an unreachable goal names the sender", (a) => {
  const r = a.check(from("cli?Ask by A  cli@N by any", undefined, "  goal g: reach cli?Ask from B"), WHO);
  return r.result === "violation" && r.kind === "unreachable_goal" && r.detail!.includes("(reach cli?Ask from B)");
}]);
cases.push(["viz run does not say that a request still pending has a reply", (a) => {
  const s = service({ items: "  faults { dup 1 on cli }" });
  const act = [{ type: "env_send", port: "cli", msg: "Ask", values: [] }, { type: "dup", port: "cli", queue: "to_component", index: 0 }, { type: "deliver", port: "cli" }, { type: "deliver", port: "cli" }].map((x) => ({ act: x }));
  const r = a.run(s, comp("  timer t\n  on cli?Ask { start t after 1ms }\n  on t { send cli!Busy }"), { trace: act });
  const last = r.result === "stopped" ? r.steps[r.steps.length - 1].action : "";
  if (process.argv.includes("--verbose") && !last.includes("once there is one")) console.log(`    pending copy: ${JSON.stringify(r).slice(0, 300)}`);
  return last.includes("from its record") && last.includes("once there is one");
}]);
cases.push(["viz run writes the ms of a clock whose tick is 10 ms", (a) => {
  const r = a.run(service({ contract: contract({ clauses: "  request Ask -> Yes, No within 10ms else Busy" }), time: "time { timer lag 0ms }" }), ANSWER, { scale: 0.1, trace: [{ act: { type: "advance", ms: 120 } }] }) as { steps?: { action: string; now?: string }[] };
  return r.steps?.at(-1)?.action === "time passes: 120 ms" && r.steps.at(-1)!.now === "@120ms";
}]);
cases.push(["viz run lists the senders of an action", (a) => {
  const r = a.run(from("cli?Ask by A  cli@N by any"), WHO, { trace: [] });
  return r.result === "stopped" && JSON.stringify(r.enabled!.map((x) => [x.type, "fields" in x ? x.fields : null])) === JSON.stringify([["env_send", [{ name: "from", type: "R", allow: ["A"] }]], ["read", [{ name: "from", type: "R" }]]]);
}]);
cases.push(["viz run lists a read no property names", (a) => {
  const s = from(ANY);
  const r = a.run(s, WHO, { trace: [] });
  return r.result === "stopped" && r.enabled!.some((x) => x.type === "read" && x.read === "N");
}]);
cases.push(["a seeded run that ends with no action lists the reads no property names, and does not draw them", (a) => {
  const s = service({ contract: contract({ reads: "  read N: bool", clauses: "", protocol: "    I ? Ask -> W\n    W ! Yes -> E\n    W ! No -> E\n    W ! Busy -> E" }), time: "" });
  const c = comp("  read N = true\n  on cli?Ask { send cli!Yes }");
  const seeded = a.run(s, c, { seed: 1, steps: 9 });
  if (seeded.result !== "stopped" || seeded.code !== "stop.no_action" || seeded.steps.length !== 4) return false;
  const again = a.run(s, c, { trace: seeded.steps });
  return again.result === "stopped" && again.enabled!.length === 1 && JSON.stringify(seeded.enabled) === JSON.stringify(again.enabled);
}]);
cases.push(["a provider with request clauses is not asked for 'idempotent'", (a) => {
  const s = (clauses: string) => service({ contract: contract({ clauses }), port: "requires cli: Shop" }).replace("service S", "service S durable");
  const warned = (clauses: string) => {
    const r = a.check(s(clauses), comp("  on cli?Yes { }\n  on cli?No { }\n  on cli?Busy { }")) as ReturnType<typeof check> & { warning_codes?: { code: string }[] };
    if (r.result === "error" && process.argv.includes("--verbose")) console.log(`    idempotent: ${r.errors[0].message}`);
    if (r.result !== "proved") throw new Error(`the program is not proved: ${r.result}`);
    return (r.warning_codes ?? []).some((w) => w.code === "warning.durable_no_idempotent");
  };
  return !warned("  request Ask -> Yes, No within 5ms else Busy") && warned("");
}]);
cases.push(["viz run refuses a sender 'allow' does not list", (a) => {
  const s = from("cli?Ask by A  cli@N by A");
  const go = (act: unknown) => { const r = a.run(s, WHO, { trace: [{ act }] }); return r.result === "error" ? "error" : r.result; };
  return go({ type: "env_send", port: "cli", msg: "Ask", values: ["A"] }) === "stopped" && go({ type: "env_send", port: "cli", msg: "Ask", values: ["B"] }) === "error"
    && go({ type: "read", port: "cli", read: "N", values: ["A"] }) === "stopped" && go({ type: "read", port: "cli", read: "N", values: ["B"] }) === "error";
}]);
cases.push(["a seeded run sends only what 'allow' lists", (a) => {
  const s = from("cli?Ask by A  cli@N by A", undefined, "  property p: never cli?Ask from B\n  property q: never cli@N from B");
  return [1, 2, 3, 4].every((seed) => { const r = a.run(s, WHO, { seed, steps: 60 }); return r.result === "stopped" && r.steps.length > 40; });
}]);

// ---------------------------------------------------------------- RR-S and RR-R, state by state (Lemma ET)
/** The states reached in `depth` actions (time passing by 1 ms one of them), and each step between them held to the rules
 *  of the design (frontend-rules.ts): no reply is in flight, and the peer's state is the component's, but while a request
 *  it sent is in flight or lost, when it is the state that request leads to. The outcomes met are returned, so that a case can say that it met the refusals. */
function lemma(a: Api, s: string, c: string, depth: number, values: (t: RType) => Value[]): { ok: boolean; outcomes: Set<string>; states: number } {
  const m = a.buildModel(a.parse(s, "service"), a.parse(c, "component"));
  const comp1 = m.component!;
  const impl = new (recorded(a.Dsl))(comp1, m.service);
  const sem = new a.Sem(m.service, impl, { ...(comp1.per ? { per: comp1.per.type } : {}), timers: comp1.timers ?? [], entryTimers: entryTimersOf(comp1.vars) });
  const init = sem.initial();
  if (init.k !== "ok") return { ok: false, outcomes: new Set(), states: 0 };
  const outcomes = new Set<string>();
  let ok = true;
  const rules = rulesOf(s, m.service, init.state, values, comp1, impl);
  const seen = new Set([JSON.stringify(init.state)]);
  let level = [init.state];
  for (let d = 0; d < depth && level.length && ok; d++) {
    const next: State[] = [];
    for (const st of level) {
      const acts: Action[] = sem.enabled(st, values);
      if (rules.checked(st, sem.checkState(st)) || rules.bounds(st, sem.invariants(st), sem.alarms(st)) || rules.listed(st, acts)) ok = false;
      for (const x of [...acts, { type: "advance", ms: 1 } as Action]) {
        let r;
        impl.ran = [];
        try { r = sem.step(st, x); } catch (e) { if (x.type === "advance") continue; throw e; }
        if (x.type !== "advance" || r.k !== "disabled") if (rules.stepped(st, x, r, { within: (h, ms, strict) => (strict ? st.now! - h < ms : st.now! - h <= ms), fresh: (h, after = 0) => h === st.now! + after, ran: impl.ran })) ok = false;
        if (r.k !== "ok") { if (r.k === "disabled") continue; ok = false; continue; }
        if (r.outcome) outcomes.add(r.outcome);
        if (x.type === "lose") outcomes.add("lost");
        const k = JSON.stringify(r.state);
        if (!seen.has(k)) { seen.add(k); next.push(r.state); }
      }
    }
    level = next;
  }
  return { ok, outcomes, states: seen.size };
}
const dom = (t: RType): Value[] => (t.k === "opaque" ? ["#1", "#2", "#3"] : t.k === "enum" ? t.values : t.k === "bool" ? [false, true] : t.k === "int" ? [t.lo, t.hi] : [null]);
const TIMER = comp("  timer t\n  on cli?Ask { start t after 1ms }\n  on t { send cli!Busy }");
cases.push(["Lemma ET, a plain port with copies: no reply in flight, one state on both sides", (a) => {
  const r = lemma(a, service({ items: "  faults { dup 2 on cli }" }), TIMER, 9, dom);
  return r.ok && r.outcomes.has("replayed") && r.outcomes.has("received");
}]);
const REFUSED = service({ decls: KD, contract: contract({ key: KEY, protocol: "    I ? Ask -> W\n    W ! Yes -> J\n    W ! No -> I\n    W ! Busy -> I\n    J ? Ask -> W" }), port: "provides cli: Shop max 1", items: "  faults { dup 1 on cli }" });
cases.push(["Lemma ET, with fresh keys: a used key opens nothing, and a copy of its request is answered", (a) => {
  const r = lemma(a, once(FRESH, { items: "  faults { dup 1 on cli }" }), comp("  var was: K\n  on cli[k]?Ask { was = k  send cli[k]!Yes }"), 7, dom);
  return r.ok && r.outcomes.has("replayed") && r.outcomes.has("received");
}]);
cases.push(["Lemma ET, a refused opening returns the peer to its state (RR-R)", (a) => {
  const r = lemma(a, REFUSED, comp("  on cli[k]?Ask { send cli[k]!Yes }"), 7, dom);
  return r.ok && r.outcomes.has("refused") && r.outcomes.has("replayed");
}]);
cases.push(["Lemma ET, a lost request: the peer is ahead only once one was lost", (a) => {
  const r = lemma(a, service({ items: "  faults { loss 1 on cli  dup 1 on cli }" }), TIMER, 8, dom);
  return r.ok && r.outcomes.has("lost") && r.outcomes.has("replayed") && r.outcomes.has("received");
}]);
/** a run of the actions given: its result, with every action in words */
const acted = (a: Api, s: string, c: string, acts: Record<string, unknown>[]) => {
  const r = a.run(s, c, { trace: acts.map((act) => ({ act })) });
  const steps = "steps" in r ? r.steps ?? [] : [];
  return { result: r.result, actions: r.result === "error" ? ["message" in r ? r.message : ""] : steps.map((x) => x.action), events: r.result === "error" ? [] : steps.map((x) => x.events ?? []) };
};
cases.push(["a copy of a refused opening is answered from its record, once a conversation closed (RR-R)", (a) => {
  // the second conversation is refused; the first one closes, so that nothing but the record refuses the copy
  const s = service({ decls: KD, contract: contract({ key: KEY, protocol: "    I ? Ask -> W\n    W ! Yes -> J\n    W ! No -> E\n    W ! Busy -> J\n    J ? Ask -> W" }), port: "provides cli: Shop max 1", items: "  faults { dup 1 on cli }" });
  const ask = (key: string) => ({ type: "env_send", port: "cli", key, msg: "Ask", values: [] }), take = (key: string) => ({ type: "deliver", port: "cli", key });
  const r = acted(a, s, comp("  var one: K\n  on cli[k]?Ask { if one == none { one = k  send cli[k]!Yes } else { send cli[k]!No } }"),
    [ask("#1"), take("#1"), ask("#2"), { type: "dup", port: "cli", key: "#2", queue: "to_component", index: 0 }, take("#2"), ask("#1"), take("#1"), take("#2")]);
  return r.result === "stopped" && r.events[5].join() === "cli[#2]~Refused" && r.events[7].join() === "cli[#1]?Ask,cli[#1]!No" && r.actions[8].includes("answers the copy of cli[#2]?Ask from its record");
}]);
const WINDOW = service({ contract: contract().replace("message Ask", "message Ask(at: time[0ms..2ms])"), items: "  faults { dup 1 on cli }" });
cases.push(["Lemma ET, a request outside its window returns the peer to its state, and its copy is not taken (RR-R)", (a) => {
  const r = lemma(a, WINDOW, comp("  on cli?Ask(at) { send cli!Yes }"), 7, dom);
  return r.ok && r.outcomes.has("rejected") && r.outcomes.has("replayed");
}]);
/** the client asks with the first value, which is outside its window, and again with the second: only that one is answered */
const againAfter = (a: Api, s: string, field: string, late: Record<string, unknown>, values: [Value, Value]) => {
  const ask = (v: Value) => ({ type: "env_send", port: "cli", msg: "Ask", values: [v] });
  const r = acted(a, s, comp(`  on cli?Ask(${field}) { send cli!Yes }`), [ask(values[0]), { type: "deliver", port: "cli", ...late }, ask(values[1]), { type: "deliver", port: "cli" }, ask(values[1])]);
  return r.result === "stopped" && r.actions[2].startsWith("runtime rejects cli?Ask") && r.events[2].length === 0 && r.events[4].length === 2 && r.events[4][1] === "cli!Yes";
};
cases.push(["after a request outside the window of an instant the client may ask again, and is answered", (a) => againAfter(a, WINDOW, "at", { late: true }, [null, null])]);
cases.push(["after a request outside the window of a date the client may ask again, and is answered (RR-R)", (a) =>
  againAfter(a, service({ decls: DAY, contract: contract().replace("message Ask", "message Ask(d: Day[0..0])") }), "d", {}, ["@2026-01-03", "@2026-01-01"])]);
// on an ordinary port the copy of a request sends its reply again, which fills a queue of one before the reply to the
// next request; with RR-S no reply is ever in a queue
{
  const one = (clauses: string | undefined, port: string) => service({ contract: contract({ clauses }).replace("  protocol {", "  queue 1\n  protocol {"), port, items: "  faults { dup 1 on cli }" });
  gives("a copy's reply fills the queue of an ordinary port", "queue_full", one("", "provides cli: Shop dedup"), ANSWER);
  gives("with request clauses no reply is in the queue", "proved", one(undefined, "provides cli: Shop"), ANSWER);
}
cases.push(["serve within is kept with the port", (a) => { const m = a.buildModel(a.parse(service({ port: "provides cli: Shop serve within 3ms" }), "service"), null); return m.service.ports[0].serve === 3 && m.service.ports[0].dedup === true; }]);

// a counterexample is replayed with the budget of its search, above the default: with time and on a timeline (the last
// cases: they are the slowest)
{
  const past = (line: string, field: string) => `${line}contract C { message A${field}  message B  protocol { initial I  I ? A -> P  P ! B -> I }  read R(x: int[0..10000000]): bool }
service S { provides cli: C  ${line ? "" : "time { timer lag 1ms }  "}property p: never cli!B }`;
  gives2("a violation beside a read past the default budget, with time", "property p", past("", ""), "component K for S { read R(x) = true  on cli?A { send cli!B } }", 20_000_000);
  gives2("a violation beside a read past the default budget, on a timeline", "property p", past("type H = timeline back 1 max 1\n", "(h: H[0..2])"),
    "component K for S { read R(x) = true  on cli?A(h) { send cli!B } }", 20_000_000);
}

// ---------------------------------------------------------------- the run, then the mutations
const real: Api = { check, run: runComponent, generate, parse, buildModel, Dsl: DslComponent, Sem: Semantics };
/** the cases that fail on the sources */
const bad = new Set<string>();
let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) { passes++; console.log(`  ok   ${what}`); } else { failures++; console.log(`  FAIL ${what}`); } };
for (const [name, holds] of cases) {
  let ok = false;
  try { ok = holds(real); } catch (e) { console.log(`    ${name}: ${(e as Error).message}`); }
  if (!ok) bad.add(name);
}
for (const [name] of cases) line(!bad.has(name), name);

// the parallel search gives the same bytes: a proof with senders and reads, a read that fails in some state, and one
// past the budget in a later state. Without time (the search with time is serial), in chunks of any size, and each
// time the workers expand states
Object.assign(parallelHooks, { serialBelow: 0, minChunk: 1, maxChunk: 3 });
for (const [what, s, c, maxStates] of [
  ["a proof with reads and senders", service({ decls: ROLE, port: "provides cli: Shop from R", items: "  allow { cli?Ask by A or B  cli@N by any }\n  property p: never cli!Busy", contract: contract({ reads: "  read N: bool", clauses: "" }), time: "" }), WHO],
  ["a read that fails", RS("  read N: int[0..1]"), comp("  var n: int[0..3]\n  read N = n\n  on cli?Ask { if n < 2 { n = n + 1 } send cli!Yes }")],
  ["a read past the budget in a later state", ...MANY(3, "K", "  var k: K", "k = new  send cli!Yes"), 14],
] as [string, string, string, number?][]) {
  const text = (r: ReturnType<typeof check>) => JSON.stringify(r, (k, v) => (k === "ms" ? undefined : v));
  const opts = maxStates === undefined ? {} : { maxStates };
  const x = text(check(s, c, opts)), sent = parStats.statesSent, again = parStats.redone + parStats.fallbacks, y = text(check(s, c, { ...opts, workers: 2 }));
  line(x === y && !x.includes('"error"'), `${what}: the parallel search gives the same result`);
  line(parStats.statesSent > sent && parStats.redone + parStats.fallbacks === again, `${what}: the workers expanded ${parStats.statesSent - sent} states, none again on the main thread`);
}
disposePools();

/** each breaks one rule in a copy of the sources: the file, the text (which occurs once) and what replaces it */
/** `by`: the case that must fail; another one that fails does not count */
const MUTATIONS: { name: string; by: string; file: string; from: string; to: string; also?: [from: string, to: string] }[] = [
  { name: "RR2: the initial state may send", by: "type.rr_state_mixed: an initial state that sends (RR2)", file: "lang/typecheck.ts", from: "if (pending(d.initial)) err", to: "if (false) err" },
  { name: "RR2: a state may receive and send", by: "type.rr_state_mixed: a state that receives and sends (RR2)", file: "lang/typecheck.ts", from: "if (new Set(outs(st).map((k) => k[0])).size > 1) err", to: "if (false) err" },
  { name: "RR3: a pending state may send another request's reply", by: "type.rr_alternation: a reply of another request (RR3)", file: "lang/typecheck.ts", from: "if (k.slice(1) !== q.else && !q.replies.includes(k.slice(1))) alt(", to: "if (false) alt(" },
  { name: "RR3: a reply may lead to a pending state", by: "type.rr_alternation: a reply that leads back to the state that owes it (RR3)", file: "lang/typecheck.ts", from: "} else if (pending(t.to)) alt(", to: "} else if (false) alt(" },
  { name: "RR3: a pending state may lack the timeout reply", by: "type.rr_alternation: a pending state without the timeout reply (RR3)", file: "lang/typecheck.ts", from: "if (!trans.get(st)!.has(`!${q.else}`)) alt(", to: "if (false) alt(" },
  { name: "RR3: two requests may lead to one state", by: "type.rr_alternation: a pending state reached by two requests with the same replies (RR3)", file: "lang/typecheck.ts", from: "if (was !== undefined && was !== t.msg) alt(", to: "if (false) alt(" },
  { name: "the generated property is not generated", by: "an answer owed once an instance's conversation is over, with any key: property two.Go.answered", file: "lang/typecheck.ts", from: "return ports.filter((p) => p.provided).flatMap((p) => (p.contract.requests ?? [])", to: "return ports.filter(() => false).flatMap((p) => (p.contract.requests ?? [])" },
  { name: "the generated property of a keyed port is without 'for each'", by: "a keyed port: the property is for each key", file: "lang/typecheck.ts", from: "const each = !!p.contract.key && !per;", to: "const each = false;" },
  { name: "a read may call an external", by: "type.read_impure: an external in a read (RD1)", file: "lang/typecheck.ts", from: "case \"call\": return bad(`the external ${e.name}`, \"keep the external's answer in a variable\");", to: "case \"call\": return;" },
  { name: "opaque arguments share one new value", by: "a read that fails only on two distinct opaque arguments: runtime_error", file: "run/step.ts", from: "const present = [...new Set([...opaques, ...before(\"opaque\")])];\n          let m = 1;", to: "const present = [...new Set([...opaques])];\n          let m = 1;" },
  { name: "ordered arguments share the new values", by: "a read that fails only on an argument above another: runtime_error", file: "run/step.ts", from: "const present = [...new Set([...ordereds, ...before(\"ordered\")])].sort(compare);", to: "const present = [\"~0\"];\n          if (k) { args.push(args[0]); const f = go(k + 1); args.pop(); return f; }" },
  { name: "opaque and ordered arguments are not counted", by: "a read of 5 opaque arguments with a budget of one less: limit.read_arguments", file: "run/step.ts", from: "if (count > max) return { read: r.read, count };", to: "" },
  { name: "a wide domain is listed to be counted", by: "viz run has the checker's budget for the reads of a state", file: "run/step.ts", from: "case \"int\": return t.hi - t.lo + 1;", to: "case \"int\": return Array.from({ length: t.hi - t.lo + 1 }).length;" },
  { name: "the replay of a counterexample has the default budget", by: "a violation beside a read past the default budget, with time: property p", file: "check/keyed.ts", from: "{ trace: acts, maxStates, ...how,", to: "{ trace: acts, ...how," },
  { name: "the replay of a counterexample on a timeline has the default budget", by: "a violation beside a read past the default budget, on a timeline: property p", file: "check/keyed.ts", from: "{ trace: acts, maxStates, ends: atRest(f) });", to: "{ trace: acts, ends: atRest(f) });" },
  { name: "the choices of a client over a long domain are listed", by: "the choices of a client over such a domain are refused before they are listed, and a larger budget is not advised", file: "run/step.ts", from: "named.has(r.name) ? Math.min(max, LISTED_CHOICES) : max", to: "max" },
  { name: "the choices of a client that reads are not counted", by: "the choices of two named reads together, one past the budget: limit.read_arguments", file: "run/step.ts", from: "if (total > Math.min(max, LISTED_CHOICES)) return", to: "if (false as boolean) return" },
  { name: "the choices of the reads a client makes are counted one read at a time", by: "the choices of two named reads together, one past the budget: limit.read_arguments", file: "run/step.ts", from: "      total += this.offered(", to: "      total = this.offered(" },
  { name: "a named read past the orders is reported as a message", by: "a named read with more orders than the budget is reported as the read", file: "check/keyed.ts", from: "if (read) return { code", to: "if (false as boolean) return { code" },
  { name: "viz run evaluates a read of any domain", by: "viz run has the checker's budget for the reads of a state", file: "run/run.ts", from: "const over = wide ?? sem.readsOver(s, maxStates);", to: "const over = sem.readsOver(s, maxStates);" },
  { name: "viz run counts no opaque and ordered argument", by: "viz run has the checker's budget for the reads of a state", file: "run/run.ts", from: "const over = wide ?? sem.readsOver(s, maxStates);", to: "const over = wide;" },
  { name: "viz run ignores its budget", by: "viz run has the checker's budget for the reads of a state", file: "run/run.ts", from: "opts.maxStates ?? DEFAULT_MAX_STATES", to: "DEFAULT_MAX_STATES" },
  { name: "viz run counts the choices of the named reads, which it does not list", by: "viz run does not count the choices of two named reads together", file: "run/run.ts", from: "const over = wide ?? sem.readsOver(s, maxStates);", to: "const over = wide ?? sem.readsOver(s, maxStates) ?? sem.readChoicesOver((t) => (t.k === \"int\" ? Array.from({ length: Math.min(t.hi - t.lo + 1, 99) }, (_x, k) => t.lo + k) : [null]), maxStates);" },
  { name: "viz run has the limit of a list it does not make", by: "viz run has no limit on a list of a named read's choices, which it does not make", file: "run/run.ts", from: "sem.readsFixedOver(maxStates, false)", to: "sem.readsFixedOver(maxStates)" },
  { name: "a seeded run that ends with no action hides the reads", by: "a seeded run that ends with no action lists the reads no property names, and does not draw them", file: "run/run.ts", from: "if (!choices.length) return { result: \"stopped\", reason: \"no action enabled\", steps, enabled: listEnabled(s)", to: "if (!choices.length) return { result: \"stopped\", reason: \"no action enabled\", steps, enabled: []" },
  { name: "a seeded run draws a read no property names", by: "a seeded run that ends with no action lists the reads no property names, and does not draw them", file: "run/run.ts", from: "...openings(s)];", to: "...openings(s), ...unnamed];" },
  { name: "engine E4 names other forms for a program with reads", by: "engine E4 names the forms it refuses the program for: reads", file: "check/e4.ts", from: "p.from || p.contract.requests || p.contract.reads", to: "p.from || p.contract.requests" },
  { name: "engine E4 names other forms for a program with senders alone", by: "engine E4 names the forms it refuses the program for: senders", file: "check/e4.ts", from: "p.from || p.contract.requests || p.contract.reads", to: "p.contract.requests || p.contract.reads" },
  { name: "engine E4 names other forms for a program with clauses alone", by: "engine E4 names the forms it refuses the program for: request clauses", file: "check/e4.ts", from: "p.from || p.contract.requests || p.contract.reads", to: "p.from || p.contract.reads" },
  { name: "a read that is an ordered none is said to be sent", by: "a read that is none (an ordered value) is not said to be sent", file: "check/impl.ts", from: "(an ordered value without a value) and cannot be ${use}", to: "(an ordered value without a value) and cannot be sent" },
  { name: "a read that is a date without a value is said to be sent", by: "a read that is none (a date) is not said to be sent", file: "check/impl.ts", from: "(a date without a value) and cannot be ${use}", to: "(a date without a value) and cannot be sent" },
  { name: "RD1: a timeline value may not be compared with none", by: "a timeline value compared with none in a read (RD1): proved", file: "lang/typecheck.ts", from: "if (e.l.k !== \"none\" && e.r.k !== \"none\" && [\"==\"", to: "if ((e.l.k !== \"none\" && e.r.k !== \"none\" || [exprType(e.l, cx).k, exprType(e.r, cx).k].includes(\"line\")) && [\"==\"" },
  { name: "RD2: a timeline type may be the type of a parameter", by: "type.read_type: a timeline type as the type of a parameter (RD2)", file: "lang/typecheck.ts", from: "if (x.k === \"time\" || x.k === \"timeline\") return no(", to: "if (x.k === \"time\") return no(" },
  { name: "a read that is none is said to be sent", by: "a read that is none (an opaque) is not said to be sent", file: "check/impl.ts", from: "\"returned\"", to: "\"sent\"" },
  { name: "the values of the state are not counted", by: "a read past the budget in a later state: limit.read_arguments", file: "run/step.ts", from: "const present = { opaque: opaqueIn(own).size, ordered: orderedIn(own).length };", to: "const present = { opaque: 0, ordered: 0 };" },
  { name: "an ordered argument is counted without its gaps", by: "a read of 4 ordered arguments with a budget of one less: limit.read_arguments", file: "run/step.ts", from: "n * (kind === \"opaque\" ? 1 : d + 1)", to: "n" },
  { name: "SN3: a runtime event may name a sender", by: "type.sender_value: the sender of a refusal, on a port without senders (SN3)", file: "lang/typecheck.ts", from: "if (e.dir === \"~\" && e.from) err(", to: "if (false as boolean && e.from) err(" },
  { name: "SN2: an outcome in 'allow' is passed over", by: "type.sender_value: an outcome in 'allow' (SN2)", file: "lang/typecheck.ts", from: "if (a.event.dir === \"is\") err(", to: "if (a.event.dir === \"is\") continue;\n    if (false as boolean) err(" },
  { name: "SN3: the sender is taken out of a handler's fields by its name", by: "type.handler_param_count: the sender's name also among the fields (SN3)", file: "lang/typecheck.ts", from: "if (h.fromAdded) {", to: "if (h.from !== undefined && h.params[declared] === h.from) {" },
  { name: "SN3: a handler checked again keeps the sender twice", by: "a component checked twice keeps its handler's fields and sender", file: "lang/typecheck.ts", from: "if (h.fromAdded) {", to: "if (false as boolean) {" },
  { name: "SN3: a goal's misspelt sender matches every sender", by: "type.sender_value: a misspelt sender in a goal (SN3)", file: "lang/typecheck.ts", from: "senderCompared([e], []);", to: "" },
  { name: "SN3: an amount's misspelt sender matches every sender", by: "type.sender_value: a misspelt sender in an amount (SN3)", file: "lang/typecheck.ts", from: "senderCompared(a.e, []);", to: "" },
  { name: "SN3: a misspelt sender of A matches every sender", by: "type.sender_value: a misspelt sender in 'precedes each' (SN3)", file: "lang/typecheck.ts", from: "senderCompared(p.a, p.b);", to: "" },
  { name: "SN3: a misspelt sender of 'only if' matches every sender (first event)", by: "type.sender_value: a misspelt sender in the first event of 'only if' (SN3)", file: "lang/typecheck.ts", from: "senderCompared(p.b, p.c);", to: "" },
  { name: "SN3: a misspelt sender of 'only if' matches every sender (second event)", by: "type.sender_value: a misspelt sender in the second event of 'only if' (SN3)", file: "lang/typecheck.ts", from: "senderCompared(p.c, p.b);", to: "" },
  { name: "SN3: a dead letter binds its sender by position", by: "type.event_bind_count: the sender bound by its position in a dead letter (SN3)", file: "lang/typecheck.ts", from: "if (port.from && e.binds) {", to: "if (false as boolean && e.binds) {" },
  { name: "SN1: a 'requires' port may have senders", by: "type.sender_type: senders on a 'requires' port (SN1)", file: "lang/typecheck.ts", from: "if (!p.provided || (type.k !== \"enum\"", to: "if ((type.k !== \"enum\"" },
  { name: "RR5: a broker may hold a port with request clauses", by: "type.rr_port_side: 'redeliver' on a port with request clauses (RR5)", file: "lang/typecheck.ts", from: "if (bk) err(", to: "if (false as boolean && bk) err(" },
  { name: "SN1: a sender may be named 'any'", by: "type.sender_type: an enum of senders with a value 'any' (SN1)", file: "lang/typecheck.ts", from: "if (type.k === \"enum\" && type.values.includes(\"any\")) err(", to: "if (false as boolean) err(" },
  { name: "SN3: a field may be named 'from'", by: "type.name_hidden: a message field named 'from' on a port with senders (SN3)", file: "lang/typecheck.ts", from: "if (m.fields.some((f) => f.name === SENDER)) err(", to: "if (false as boolean) err(" },
  { name: "RR3: a state no request leads to may reply", by: "type.rr_alternation: a state that replies and that no request leads to (RR3)", file: "lang/typecheck.ts", from: "if (pending(st) && !into.has(st)) err(", to: "if (false as boolean) err(" },
  { name: "the unreachable goal is named without its sender", by: "the detail of an unreachable goal names the sender", file: "check/keyed.ts", from: "${e.from ? ` from ${e.from.name}` : \"\"}`).join", to: "`).join" },
  { name: "viz run says a pending request had a reply", by: "viz run does not say that a request still pending has a reply", file: "run/render.ts", from: "the reply, once there is one, or", to: "the reply it had, or" },
  { name: "viz run writes the ticks of a clock whose tick is 10 ms", by: "viz run writes the ms of a clock whose tick is 10 ms", file: "run/render.ts", from: "\"0\".repeat(-digits)", to: "\"0\".repeat(0)" },
  { name: "viz run lists only the reads a property names", by: "viz run lists a read no property names", file: "run/run.ts", from: "...openings(s), ...unnamed]", to: "...openings(s)]" },
  { name: "a provider with request clauses is asked for 'idempotent'", by: "a provider with request clauses is not asked for 'idempotent'", file: "check/explore.ts", from: "!p.provided && !p.contract.requests && ", to: "!p.provided && " },
  { name: "the reads are not evaluated in each state", by: "a read out of its type at the initial state: runtime_error", file: "run/step.ts", from: "if (!this.reads.size) return null;", to: "return null;" },
  { name: "RR-S: the reply joins the queue (plain port)", by: "after a request outside the window of an instant the client may ask again, and is answered", file: "run/step.ts", from: "if (isRR(pj) && pj.provided) { done.ev[j]", to: "if (false) { done.ev[j]" },
  { name: "RR-S: the reply joins the queue (keyed port)", by: "an answer owed once an instance's conversation is over, with fresh keys: deadlock", file: "run/step.ts", from: "if (isRR(pj) && pj.provided) { c.ev", to: "if (false) { c.ev" },
  { name: "RR-R: a refusal leaves the peer ahead", by: "after a request outside the window of an instant the client may ask again, and is answered", file: "run/step.ts", from: "if (conv) conv.ev = conv.mv; else n.ev[i] = n.mv[i];", to: "" },
  { name: "RR-R: a refusal is not recorded", by: "a copy of a refused opening is answered from its record, once a conversation closed (RR-R)", file: "run/step.ts", from: "n.dd!.push({ p: i, k: conv ? conv.k : null, id: head.id!, r: [] });", to: "" },
  { name: "a copy of a request puts a reply in flight", by: "with request clauses no reply is in the queue: proved", file: "run/step.ts", from: "if (isRR(p)) return { k: \"ok\", state: n, events: [], outcome: \"replayed\" };", to: "if (isRR(p)) { (conv ? conv.co : n.co[i]).push({ m: \"Busy\", a: [] }); return { k: \"ok\", state: n, events: [], outcome: \"replayed\" }; }" },
  { name: "SN2: the environment sends from any sender", by: "a sender 'allow' does not list never sends: proved", file: "run/step.ts", from: "values(f.type).filter((v) => v === null || by.includes(v as string))", to: "values(f.type)" },
  { name: "SN2: a step takes any sender", by: "viz run refuses a sender 'allow' does not list", file: "run/step.ts", from: "return !!by && (by === \"any\" || by.includes(values[values.length - 1] as string));", to: "return true;" },
  { name: "SN2: an unlisted event is allowed", by: "type.sender_unlisted: a message 'allow' does not list (SN2)", file: "lang/typecheck.ts", from: "if (!allow.some((x) => x.ev === ev)) err(\"type.sender_unlisted\"", to: "if (false) err(\"type.sender_unlisted\"" },
  { name: "SN3: an event's sender is not compared", by: "a sender 'allow' does not list never sends: proved", file: "run/step.ts", from: "(e.sender === undefined || values[values.length - 1] === e.sender)", to: "true" },
  { name: "read actions are not explored", by: "the choices of two named reads together, within the budget: proved", file: "run/step.ts", from: "for (const read of this.readNames[i]) {", to: "for (const read of [] as string[]) {" },
  { name: "viz gen takes the client of a contract with request clauses", by: "viz gen takes the program, and refuses the component that is the client of its contract", file: "lang/typecheck.ts", from: "p.contract.requests || p.contract.reads || p.from) ?? null", to: "p.contract.reads || p.from) ?? null" },
  { name: "RR-R: a request outside its date window leaves the peer ahead", by: "after a request outside the window of a date the client may ask again, and is answered (RR-R)", file: "run/step.ts", from: "if (this.outOfWindow(n, i, m)) { refused(); return", to: "if (this.outOfWindow(n, i, m)) { return" },
  { name: "RR-R: a refused opening leaves the peer ahead and is not recorded", by: "a copy of a refused opening is answered from its record, once a conversation closed (RR-R)", file: "run/step.ts", from: "      refused();\n      return { k: \"ok\", state: n, events, outcome: \"refused\" };", to: "      return { k: \"ok\", state: n, events, outcome: \"refused\" };" },
  { name: "RR-R: the refusal of a conversation is not recorded", by: "a copy of a refused opening is answered from its record, once a conversation closed (RR-R)", file: "run/step.ts", from: "n.dd!.push({ p: i, k: conv ? conv.k : null, id: head.id!, r: [] });", to: "if (!conv) n.dd!.push({ p: i, k: null, id: head.id!, r: [] });" },
  { name: "RR6: 'key fresh' without request clauses", by: "type.key_fresh: 'key fresh' in a contract without request clauses (RR6)", file: "lang/typecheck.ts", from: "if (d.key.fresh && !requests) err(", to: "if (false as boolean) err(" },
  { name: "RR6: 'key fresh' on a 'requires' port", by: "type.rr_port_side: 'key fresh' on a 'requires' port (RR6)", file: "lang/typecheck.ts", from: "if (c.key?.fresh && !p.provided) err(", to: "if (false as boolean) err(" },
  { name: "a key named fresh is a fresh key without a name", by: "'key fresh' is kept with the contract, and a key may be named fresh", file: "lang/parser.ts", from: "const fresh = this.is(\"fresh\") && this.ahead(1).kind === \"id\";", to: "const fresh = this.is(\"fresh\");" },
  { name: "'fresh' is read and forgotten", by: "type.rr_port_side: 'key fresh' on a 'requires' port (RR6)", file: "lang/typecheck.ts", from: "...(d.key.fresh ? { fresh: true } : {})", to: "" },
  { name: "every key is fresh", by: "'key fresh' is kept with the contract, and a key may be named fresh", file: "lang/parser.ts", from: "...(fresh ? { fresh: true } : {})", to: "fresh: true" },
  { name: "RR-K: a trace opens with a used key", by: "viz run refuses an opening with a used key, whenever its conversation closed", file: "run/step.ts", from: "if (a.type === \"env_send\" && this.usedKey(n, i, key)) throw", to: "if (false as boolean) throw" },
  { name: "RR-K: viz run forgets a used key", by: "viz run refuses an opening with a used key, whenever its conversation closed", file: "run/run.ts", from: "keepMemo: true, keepUsed: true }", to: "keepMemo: true }" },
  { name: "RR-K: a key used on one port is used on every port", by: "a key used on one port opens on another", file: "run/step.ts", from: "return !!s.uk && s.uk[i].includes(k!);", to: "return !!s.uk && s.uk.some((ks) => ks.includes(k!));" },
  { name: "RR-K: a seeded run opens no conversation of a port with fresh keys", by: "a seeded run opens with keys that no conversation used", file: "run/run.ts", from: "fits(s, a)), ...openings(s)];", to: "fits(s, a)), ...openings(s).filter((a) => !ports[portOf((a as { port: string }).port)[1]].contract.key!.fresh)];" },
  { name: "Lemma K: a counterexample names a new key as one of the state's would be", by: "the third answer, with any key: property p", file: "check/keyed.ts", from: "run.follow(zone, chain[j], run.choices(top), ids)", to: "run.follow(zone, chain[j], run.choices(canonical(from, colls, owidth).values.length), ids)" },
  { name: "Lemma K: 'new' takes the name of a used key that was forgotten", by: randomK("one port, a handler, a lease, no external"), file: "run/step.ts", from: "if (this.opts.noteForgotten) this.note(s, s.uk.flat()", to: "if (false as boolean) this.note(s, s.uk.flat()" },
  { name: "Lemma K: 'new' takes the name of a used key of the second port that was forgotten", by: randomK("two ports, a timer, a lease, no external, two key types"), file: "run/step.ts", from: "this.note(s, s.uk.flat().filter(", to: "this.note(s, s.uk[0].filter(" },
  { name: "Lemma K: 'new' takes the name of a forgotten value in a program without timers", by: randomK("one port, a handler, a key, asked"), file: "run/step.ts", from: "    if (own.length) s.fg =", to: "    if (own.length && this.opts.timers?.length) s.fg =" },
  { name: "Lemma K: 'new' takes the name of a forgotten value in a program with timers", by: randomK("one port, a timer, a key, asked"), file: "run/step.ts", from: "    if (own.length) s.fg =", to: "    if (own.length && !this.opts.timers?.length) s.fg =" },
  { name: "Lemma K: the values forgotten at a step take the place of those before", by: randomK("one port, a timer, a key, dropped"), file: "run/step.ts", from: "[...new Set([...(s.fg ?? []), ...own])]", to: "[...new Set(own)]" },
  { name: "Lemma K: a key used on two ports is never forgotten", by: "Lemma K, a used key of two ports: the search that forgets it meets what the one that keeps it does", file: "run/step.ts", from: "      if (this.opts.noteForgotten) this.note(s, s.uk.flat()", to: "      s.uk.forEach((ks, i) => ks.forEach((k) => { if (s.uk!.some((o, j) => j !== i && o.includes(k))) present.add(k as string); }));\n      if (this.opts.noteForgotten) this.note(s, s.uk.flat()" },
  { name: "Lemma K: 'new' takes the name of a value whose answer viz run keeps", by: randomK("per, a timer, a key, dropped"), file: "run/step.ts", from: "if (this.opts.noteForgotten) this.note(s, px.filter(", to: "if (false as boolean) this.note(s, px.filter(" },
  { name: "Lemma K: the environment brings a value whose answer viz run keeps", by: randomK("one port, a handler, a key, asked"), file: "check/keyed.ts", from: "(s.fg ?? []).slice(k).filter((x) => x[0] === \"#\");", to: "[];" },
  { name: "Lemma K: a new ordered value takes the name of one whose answer viz run keeps", by: "a second ordered value with another answer, once the first was forgotten: property p", file: "check/keyed.ts", from: "owidth, s.fg?.filter((v) => v[0] !== \"#\"));", to: "owidth);" },
  { name: "RR-K: a seeded run draws a used key", by: "a seeded run opens with keys that no conversation used", file: "run/run.ts", from: "c.k === k) || sem.usedKey(s, i, k)) k =", to: "c.k === k)) k =" },
  { name: "RR-K: an opening that was refused uses its key", by: "an opening that was lost, or refused, does not use its key", file: "run/step.ts", from: "    const refused = () => {\n", to: "    const refused = () => {\n      if (n.uk && conv) n.uk[i].push(conv.k);\n" },
  { name: "Lemma K: the used keys are places of the values of the memo", by: "a used key asked of a pure external is forgotten: proved", file: "run/step.ts", from: "    // (a used key is no place of its value: it is forgotten itself when no other holds it)\n    const present = textsIn({ ...s, uk: null, fg: null });", to: "    const present = textsIn({ ...s, fg: null });" },
  // (the form of a state is written twice: by `canonical`, and in the search by its encoder)
  { name: "Lemma K: the order in which the used keys closed tells states apart", by: "with fresh keys and none kept, the states are those with any key, and two keys kept are used in one order", file: "check/keyed.ts", from: "if (s.uk) out.uk = s.uk.map((ks) => (ks.map(rv) as Value[]).sort());", to: "if (s.uk) out.uk = s.uk.map((ks) => ks.map(rv) as Value[]);", also: ["w.json(s.uk.map((ks) => (ks.map(rv) as Value[]).sort()))", "w.json(s.uk.map((ks) => ks.map(rv) as Value[]))"] },
  { name: "Lemma K: the used keys are not part of the state", by: "a key asks once, with fresh keys: proved", file: "check/keyed.ts", from: "if (s.uk) out.uk = s.uk.map((ks) => (ks.map(rv) as Value[]).sort());", to: "if (s.uk) out.uk = s.uk.map(() => []);", also: ["w.json(s.uk.map((ks) => (ks.map(rv) as Value[]).sort()))", "w.json(s.uk.map(() => []))"] },
  { name: "a 'requires' port takes a reply when it is sent", by: "a 'requires' port with request clauses keeps the ordinary rules, with no generated property", file: "run/step.ts", from: "if (isRR(pj) && pj.provided) { done.ev[j]", to: "if (isRR(pj)) { done.ev[j]" },
  { name: "a 'requires' port of exchanges takes a reply when it is sent", by: "an exchange of a 'requires' port with request clauses keeps the ordinary rules, with no generated property", file: "run/step.ts", from: "if (isRR(pj) && pj.provided) { c.ev", to: "if (isRR(pj)) { c.ev" },
  { name: "a 'requires' port gets the generated property", by: "a 'requires' port with request clauses keeps the ordinary rules, with no generated property", file: "lang/typecheck.ts", from: "return ports.filter((p) => p.provided).flatMap((p) => (p.contract.requests", to: "return ports.flatMap((p) => (p.contract.requests" },
  { name: "SN3: the events of 'only if' match every sender", by: "a sender in the second event of 'only if': property p", file: "run/step.ts", from: "const hitAll = (set: EventSet) => set.filter((r) => matches(r, port, dir, msg, e.values)", to: "const hitAll = (set: EventSet) => set.filter((r) => matches({ ...r, sender: undefined } as EventRef, port, dir, msg, e.values)" },
  { name: "SN3: an event under 'for each' matches every sender", by: "a sender under 'for each' that 'allow' does not list: proved", file: "run/step.ts", from: "const hitK = (set: EventSet) => set.find((r) => matches(r, port, dir, msg, e.values)", to: "const hitK = (set: EventSet) => set.find((r) => matches({ ...r, sender: undefined } as EventRef, port, dir, msg, e.values)" },
  { name: "a read's arguments are not written in a counterexample with time", by: "a counterexample shows a read's arguments and its value, with time", file: "check/keyed.ts", from: "} else if (x.act.type === \"read\") x = { ...x, act: { ...x.act, values: datesOf(sem.readSent(service.portByName.get(x.act.port)!, x.act.read), x.act.values, \"out\") as Value[] } };", to: "}" },
  { name: "viz gen takes the program", by: "viz gen takes the program, and refuses the component that is the client of its contract", file: "check/oracle.ts", from: "if (fp) {", to: "if (false as boolean && fp) {" },
];
/** Each group is applied to one copy: its mutations touch different rules, and each must fail the case it names, a
 *  program that breaks that rule alone */
const TOGETHER: { what: string; group: { name: string; by: string; file: string; from: string; to: string }[] }[] = [
  // only in the search that forgets used keys, so that nothing but the comparison of the two searches is asked
  { what: "verdicts", group: [
    { name: "Lemma K: the search that forgets breaks no property", by: "Lemma K, a used key given back, with a property that it breaks: the search that forgets it meets what the one that keeps it does", file: "run/step.ts", from: "if (r.k === \"ok\") this.tidy(r.state);", to: "if (r.k === \"ok\") this.tidy(r.state);\n      if (r.k === \"violation\" && n.uk && !this.opts.keepUsed) return { k: \"disabled\" };" },
    { name: "Lemma K: the search that forgets checks no state", by: "Lemma K, a used key given back, with a read that has then no value: the search that forgets it meets what the one that keeps it does", file: "run/step.ts", from: "    const rd = this.checkReads(s);\n    if (rd) return rd;\n", to: "    if (s.uk && !this.opts.keepUsed) return null;\n    const rd = this.checkReads(s);\n    if (rd) return rd;\n" },
  ] },
  { what: "refusals", group: [
    { name: "RR5: a 'requires' port may have 'serve within'", by: "type.rr_port_side: 'serve within' on a 'requires' port (RR5)", file: "lang/typecheck.ts", from: "if (p.serve !== undefined && !(rr && p.provided))", to: "if (p.serve !== undefined && !rr)" },
    { name: "RD3: two ports may declare one read with other types", by: "type.read_definition: two ports that declare one read with other types (RD3)", file: "lang/typecheck.ts", from: "if (was && shape(was.r) !== shape(r)) err(", to: "if (false as boolean && was) err(" },
    { name: "RD3: a contract may declare a read twice", by: "type.read_definition: a read declared twice (RD3)", file: "lang/typecheck.ts", from: "if (reads.some((x) => x.name === r.name)) err(", to: "if (false as boolean) err(" },
    { name: "RD3: a read may declare a parameter twice", by: "type.duplicate_field: a parameter declared twice (RD3)", file: "lang/typecheck.ts", from: "if (names.has(p.name)) err(\"type.duplicate_field\", `parameter", to: "if (false as boolean) err(\"type.duplicate_field\", `parameter" },
    { name: "RD3: a parameter may hide another name", by: "type.name_hidden: a parameter that hides a value of an enum (RD3)", file: "lang/typecheck.ts", from: "if (scope.has(n) || base.enumLits.has(n)) err(\"type.name_hidden\", `the parameter", to: "if (false as boolean) err(\"type.name_hidden\", `the parameter" },
    { name: "RD2: a parameter may have a window", by: "type.read_type: a window as the type of a parameter (RD2)", file: "lang/typecheck.ts", from: "if (t.k === \"window\") return no(", to: "if (false as boolean && t.k === \"window\") return no(" },
    { name: "RD1: the arguments of a function are not looked at", by: "type.read_impure: the argument of a function, in a read (RD1)", file: "lang/typecheck.ts", from: "case \"fn\": for (const a of e.args) pure(a, read, cx); return;", to: "case \"fn\": return;" },
    { name: "RD1: the element of 'in' is not looked at", by: "type.read_impure: the element of 'in', in a read (RD1)", file: "lang/typecheck.ts", from: "case \"in\": pure(e.e, read, cx); return;", to: "case \"in\": return;" },
    { name: "RD1: the key of a map is not looked at", by: "type.read_impure: the key of a map, in a read (RD1)", file: "lang/typecheck.ts", from: "case \"field\": pure(e.key, read, cx); return;", to: "case \"field\": return;" },
    { name: "RD1: the body of an aggregate is not looked at", by: "type.read_impure: the body of an aggregate, in a read (RD1)", file: "lang/typecheck.ts", from: "      pure(e.e, read, inner);\n", to: "\n" },
    { name: "RD1: the 'where' of an aggregate is not looked at", by: "type.read_impure: the 'where' of an aggregate, in a read (RD1)", file: "lang/typecheck.ts", from: "      if (e.where) pure(e.where, read, inner);\n", to: "\n" },
    { name: "RD1: two timeline values may be compared", by: "type.read_impure: a comparison of two timeline values, in a read (RD1)", file: "lang/typecheck.ts", from: "if (t === \"time\" || t === \"line\") return bad(", to: "if (t === \"time\") return bad(" },
    { name: "an event may be a read of a 'requires' port", by: "type.event_direction: a read event of a 'requires' port", file: "lang/typecheck.ts", from: "if (!port.provided) err(\"type.event_direction\"", to: "if (false as boolean) err(\"type.event_direction\"" },
    { name: "an event may be a read no contract declares", by: "type.message_not_in_contract: an event of a read no contract declares", file: "lang/typecheck.ts", from: "if (!r) err(\"type.message_not_in_contract\", `contract '${port.contract.name}' declares no read", to: "if (!r) return;\n      if (false as boolean) err(\"type.message_not_in_contract\", `contract '${port.contract.name}' declares no read" },
    { name: "SN2: 'allow' may name a port without senders", by: "type.sender_value: 'allow' on a port without senders (SN2)", file: "lang/typecheck.ts", from: "if (!port.from) err(\"type.sender_value\", `port '${port.name}' declares no senders: write", to: "if (false as boolean) err(\"type.sender_value\", `port '${port.name}' declares no senders: write" },
    { name: "SN2: 'allow' may name a message the component sends", by: "type.sender_value: a message the component sends, in 'allow' (SN2)", file: "lang/typecheck.ts", from: "if (a.event.binds || a.event.key !== undefined || a.event.from || (a.event.dir !== \"?\" && a.event.dir !== \"@\")) err(", to: "if (false as boolean) err(" },
    { name: "SN3: an event may name a value of another enum", by: "type.sender_value: a value of another enum as the sender of an event (SN3)", file: "lang/typecheck.ts", from: "if (enumLits.has(e.from.name)) err(\"type.sender_value\"", to: "if (false as boolean) err(\"type.sender_value\"" },
    { name: "SN3: a handler's sender may hide a value of an enum", by: "type.name_hidden: a value of an enum as the name of a handler's sender (SN3)", file: "lang/typecheck.ts", from: "if (scope.has(h.from) || enumLits.has(h.from))", to: "if (scope.has(h.from))" },
    { name: "a port may have 'from' twice", by: "syntax.duplicate_clause: 'from' twice on a port", file: "lang/parser.ts", from: "if (port.from) this.err(", to: "if (false as boolean) this.err(" },
    { name: "a port may have 'serve within' twice", by: "syntax.duplicate_clause: 'serve within' twice on a port", file: "lang/parser.ts", from: "if (port.serve !== undefined) this.err(", to: "if (false as boolean) this.err(" },
  ] },
  { what: "values", group: [
    { name: "a read is evaluated for the first value of an enum alone", by: "a read that fails only on the last value of an enum: runtime_error", file: "run/step.ts", from: "case \"enum\": case \"duration\": yield* t.values; return;", to: "case \"enum\": case \"duration\": yield t.values[0]; return;" },
    { name: "a read is evaluated for false alone", by: "a read that fails only on the last value of a bool: runtime_error", file: "run/step.ts", from: "case \"bool\": yield false; yield true; return;", to: "case \"bool\": yield false; return;" },
    { name: "a read is not evaluated for the last date", by: "a read that fails only on the last value of a date: runtime_error", file: "run/step.ts", from: "case \"date\": for (let k = 0; k < t.n; k++) yield k; return;", to: "case \"date\": for (let k = 0; k < t.n - 1; k++) yield k; return;" },
    { name: "a read has no key of its instance", by: "a read that fails only on the key of its instance: runtime_error", file: "check/impl.ts", from: "if (this.c.per) env.set(this.c.per.name, inst ?? null);\n    r.params", to: "r.params" },
    { name: "a proof lists a read without its parameters", by: "the parameters of a read in a proof, as data", file: "check/explore.ts", from: "params: r.params.map((x) => ({ name: x.name, type: typeName(x.type) }))", to: "params: []" },
    { name: "viz run does not list the senders 'allow' gives", by: "viz run lists the senders of an action", file: "run/run.ts", from: "...(Array.isArray(by) && k === fields.length - 1 ? { allow: by } : {})", to: "...{}" },
    { name: "the value of a read is shown as its first argument", by: "a counterexample shows a read's arguments and its value, without time", file: "run/render.ts", from: "JSON.stringify(shown(n.type, e.values[n.params.length]))", to: "JSON.stringify(shown(n.type, e.values[0]))" },
  ] },
];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-frontend-"));
/** a mutation, alone or in a group, must fail the case that it names, and one that the sources do not fail */
const caught = (a: Api, mu: { name: string; by: string }, beside = ""): void => {
  const holds = cases.find(([name]) => name === mu.by)?.[1];
  let ok = false, crash = "";
  // (a copy that cannot run is not one that the case finds: a TypeError of the sources is no verdict)
  try { ok = !!holds?.(a); } catch (e) { if (e instanceof TypeError || e instanceof ReferenceError) crash = String(e); /* or else the case fails */ }
  line(!!holds && !bad.has(mu.by) && !ok && !crash, `mutation "${mu.name}"${beside} ${crash ? `cannot run (${crash.slice(0, 120)})` : ok ? "is not caught" : "is caught"} by: ${mu.by}${holds ? bad.has(mu.by) ? ", which fails on the sources" : "" : ", which is no case"}`);
};
/** the modules of a copy of the sources with some mutations, or null when the text of one is not there once */
const mutated = async (dir: string, mus: { name: string; file: string; from: string; to: string; also?: [from: string, to: string] }[]): Promise<Api | null> => {
  const root = path.join(tmp, dir, "src");
  fs.cpSync(path.join(pkgDir, "src"), root, { recursive: true });
  fs.copyFileSync(path.join(pkgDir, "package.json"), path.join(tmp, dir, "package.json"));
  for (const mu of mus.flatMap((m) => [m, ...(m.also ? [{ ...m, from: m.also[0], to: m.also[1] }] : [])])) {
    const src = fs.readFileSync(path.join(root, mu.file), "utf8").replace(/\r\n/g, "\n"), n = src.split(mu.from).length - 1;
    if (n !== 1) { line(false, `mutation "${mu.name}": its text occurs ${n} times in src/${mu.file}`); return null; }
    const now = src.replace(mu.from, () => mu.to);
    checkNames(mu.name, mu.file, src, now);
    fs.writeFileSync(path.join(root, mu.file), now);
  }
  const at = (f: string) => import(pathToFileURL(path.join(root, f)).href);
  const [o, i, t, p, s] = await Promise.all([at("check/oracle.ts"), at("check/impl.ts"), at("lang/typecheck.ts"), at("lang/parser.ts"), at("run/step.ts")]);
  return { check: o.check, run: o.runComponent, generate: o.generate, parse: p.parse, buildModel: t.buildModel, Dsl: i.DslComponent, Sem: s.Semantics };
};
try {
  fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ type: "module" }));
  for (const [k, mu] of MUTATIONS.entries()) {
    const a = await mutated(`m${k}`, [mu]);
    if (!a) continue;
    caught(a, mu);
  }
  for (const { what, group } of TOGETHER) {
    const a = await mutated(what, group);
    if (!a) continue;
    for (const mu of group) caught(a, mu, ` (with the other ${what})`);
  }
  // run-timed.ts --frontend compares two searches that share the step function: it is its rules (frontend-rules.ts), not
  // the comparison, that see a wrong step. Random programs until one breaks a rule; on the sources, none does
  type Judge = (seeds: (number | string | Program)[]) => string;
  const judge = async (a: string | null): Promise<Judge> => {
    const dir = a === null ? path.join(pkgDir, "test", "differential") : path.join(tmp, a, "test", "differential");
    if (a !== null) fs.cpSync(path.join(pkgDir, "test", "differential"), dir, { recursive: true });
    const at = (f: string) => import(pathToFileURL(path.join(dir, f)).href);
    const [{ PROGRAMS, generateFrontend }, { referenceTimed }, rules] = await Promise.all([at("generate-frontend.ts"), at("regions.ts"), at("frontend-rules.ts")]);
    return (seeds) => {
      for (const seed of seeds) {
        const g = typeof seed === "number" ? generateFrontend(seed) : typeof seed === "string" ? PROGRAMS.find((p: Program) => p.what === seed) : seed;
        try { referenceTimed(g.service, g.component, { maxStates: 1_000, inspect: (service: RService, first: State, domain: (t: RType) => Value[], component: RComponent, impl: DslComponent) => rules.rulesOf(g.service, service, first, domain, component, impl) }); } catch (e) { return `${typeof seed === "number" ? `seed ${seed}` : `'${typeof seed === "string" ? seed : seed.what}'`}: ${(e as Error).message}`; }
      }
      return "";
    };
  };
  const breaks = (name: string, why: string, needs = "") => line(why.includes("a rule of the design is broken") && why.includes(needs), `mutation "${name}" breaks a rule of run-timed.ts --frontend: ${why || "none"}`);
  const FIRST = Array.from({ length: 5 * SENDER_FORMS.length }, (_, k) => k + 1);
  const none = (await judge(null))(FIRST);
  line(none === "", `the rules of run-timed.ts --frontend hold on random programs${none && `: ${none}`}`);
  // a variable of the component named as the field of an identity is no identity
  const small = (what: string, items: string): Program => ({
    what, verdict: "proved", service: "contract C {\n  message Ask\n  message Yes\n  message Busy\n  protocol { initial I  I ? Ask -> W  W ! Yes -> I  W ! Busy -> I }\n  request Ask -> Yes within 1ms else Busy\n  read N: int[0..2]\n}\nservice S {\n  provides cli: C\n  time { timer lag 0ms }\n  property p: always last(cli@N(x): x) <= 2\n}\n",
    component: `component W for S {\n  ${items}\n  on cli?Ask { send cli!Yes }\n}\n`,
  });
  const divides = small("a read that divides", "var n: int[0..2] = 0\n  read N = 1 / (1 - n) * 0 + n");
  const calm = small("a handler that divides by zero", "var n: int[0..2] = 0\n  read N = n");
  const byZero: Program = { ...calm, verdict: "runtime_error", component: calm.component.replace("{ send cli!Yes }", "{ n = 1 / n  send cli!Yes }") };
  const named = (await judge(null))([small("a variable named id", "var id: int[0..2] = 1\n  read N = id"), divides]);
  line(named === "", `the rules hold on a program with a variable named id${named && `: ${named}`}`);
  // a property or a goal that does not begin its line is not skipped
  for (const [what, text] of [["a property", "\n  property "], ["a goal", "\n  goal "]]) {
    const g = generateFrontend(madeFor(what === "a goal" ? "goal" : "never")[0]), moved = g.service.replace(text, text.slice(2)), m = buildModel(parse(moved, "service"), parse(g.component, "component"));
    let why = "";
    try { rulesOf(moved, m.service, {} as State, () => [], m.component!, new DslComponent(m.component!, m.service)); } catch (e) { why = (e as Error).message; }
    line(moved !== g.service && /is not at the start of a line, and is not read/.test(why), `the rules refuse a program with ${what} that does not begin its line: ${why || "it is skipped"}`);
  }
  const refuse = "if (!isRR(p) || !p.provided) return;", offer = "for (const c of open) if (!c.rd && !this.held(s, i, c) && !(this.brokerOf(port) && busy(p, c)) && used(c.ci) < p.contract.queue && !this.usedKey(s, i, c.k)) sends(c.ev, this.keyProp(i, c.k));";
  for (const [k, mu] of ([
    { name: "a refusal does nothing (RR-R)", file: "run/step.ts", from: refuse, to: "return;" },
    { name: "a reply joins the queue (RR-S)", file: "run/step.ts", from: "if (isRR(pj) && pj.provided) { done.ev[j]", to: "if (false) { done.ev[j]" },
    { name: "an event's sender is not compared (SN3)", file: "run/step.ts", from: "(e.sender === undefined || values[values.length - 1] === e.sender)", to: "true" },
    { name: "the first sender of 'allow' alone is offered (SN2)", file: "run/step.ts", from: "values(f.type).filter((v) => v === null || by.includes(v as string))", to: "[by[0]] as Value[]" },
    // by the kind of port, and by what else the program has
    { name: "a reply joins the queue of a plain port beside a keyed one (RR-S)", file: "run/step.ts", from: "if (isRR(pj) && pj.provided) { done.ev[j]", to: "if (isRR(pj) && pj.provided && !done.cv) { done.ev[j]" },
    { name: "a refusal does nothing on a plain port beside a keyed one (RR-R)", file: "run/step.ts", from: refuse, to: "if (!isRR(p) || !p.provided || (n.cv && !conv)) return;" },
    { name: "a refusal does nothing once a loss is spent (RR-R)", file: "run/step.ts", from: refuse, to: "if (!isRR(p) || !p.provided || this.faults.some((f, x) => f.kind === \"loss\" && n.fb[x] === 0)) return;" },
    { name: "a conversation has one request (rule 1)", file: "run/step.ts", from: offer, to: offer.replace("p.contract.queue &&", "p.contract.queue && !isRR(p) &&") },
    // fresh keys (RR-K)
    { name: "a used key opens a conversation (RR-K)", seed: "each key asks once, with fresh keys", file: "run/step.ts", from: "for (const k of keys) if (!this.usedKey(s, i, k) && !cs.some(", to: "for (const k of keys) if (!cs.some(", needs: "the client may not send it" },
    { name: "a used key opens a conversation while a copy of its request is in flight (RR-K)", seed: "a copy of the request of a used key", file: "run/step.ts", from: "p.contract.queue && !this.usedKey(s, i, c.k)) sends(c.ev", to: "p.contract.queue) sends(c.ev", needs: "the client may not send it" },
    { name: "a conversation that closes does not use its key (RR-K)", seed: "each key asks once, with fresh keys", file: "run/step.ts", from: "if (c.key?.fresh) s.uk![i].push(x.k);", to: "", needs: "the used keys after" },
    { name: "a used key is never forgotten (Lemma K)", seed: "the last key never asks again", file: "run/step.ts", from: "if (s.uk && !this.opts.keepUsed) {", to: "if (s.uk && this.opts.keepUsed) {", needs: "the used keys after" },
    { name: "a used key that the state holds is forgotten (Lemma K)", seed: "the last key never asks again", file: "run/step.ts", from: "ks.filter((k) => present.has(k as string))", to: "ks.filter(() => false)", needs: "the used keys after" },
    { name: "an instance whose key is used is said to be able to ask (RR-K)", seed: "an instance whose conversation is over, and an answer owed on another port", file: "run/step.ts", from: " && !(this.kind[i] === \"inst\" && this.usedKey(s, i, s.ik))) ||", to: ") ||", needs: "deadlock" },
    { name: "two senders are not compared (SN3)", seed: 26, file: "run/step.ts", from: "if (v !== m[1 + names.indexOf(nm)]) bad = true;", to: "if (false as boolean && v !== m[1 + names.indexOf(nm)]) bad = true;" },
    { name: "'only if' does not read a sender (SN3)", seed: 68, file: "run/step.ts", from: "set.filter((r) => matches(r, port, dir, msg, e.values)", to: "set.filter((r) => matches({ ...r, sender: undefined }, port, dir, msg, e.values)" },
    // the events against the action, the choices offered, the windows, the refusals and each move of a conversation
    { name: "once a fault is spent, the event of a request names A whoever sent it (SN3)", seed: 27, file: "run/step.ts", from: "msg: m.m, values: args, ...key };\n    events.push(recv);", to: "msg: m.m, values: n.fb.some((x) => x === 0) && p.from?.type.k === \"enum\" ? [...args.slice(0, -1), \"A\"] : args, ...key };\n    events.push(recv);" },
    { name: "the event of a read on a keyed port names A whoever sent it (SN3)", file: "run/step.ts", from: "...a.values.slice(r.params.length)] };", to: "...a.values.slice(r.params.length).map((x) => (p.max !== undefined && p.from?.type.k === \"enum\" ? \"A\" : x))] };" },
    { name: "an opaque client asks again only as its last sender (SN2)", seed: 37, file: "run/step.ts", from: "for (const vs of product(this.offered(p, dm, fields, values))) out.push({ type: \"env_send\", port, msg, values: vs });", to: "for (const vs of product(this.offered(p, dm, fields, values).map((l, k, all) => (p.from?.type.k === \"opaque\" && k === all.length - 1 && s.last[i]?.m === msg ? l.filter((v) => v === s.last[i]!.a[k]) : l)))) out.push({ type: \"env_send\", port, msg, values: vs });" },
    { name: "an opaque client reads as one identity alone (SN2)", seed: 26, file: "run/step.ts", from: "by.includes(v as string)) : values(f.type)));", to: "by.includes(v as string)) : p.from?.type.k === \"opaque\" && ev[0] === \"@\" && k === fields.length - 1 ? values(f.type).slice(0, 1) : values(f.type)));" },
    { name: "the key of a request of B is not offered to be watched", file: "run/step.ts", from: "        if (mon[0] === 1) return;\n        if (watch.next(pr.name, v)) {", to: "        if (mon[0] === 1 || a.values.includes(\"B\")) return;\n        if (watch.next(pr.name, v)) {" },
    { name: "an answer within a bound is never overdue", seed: 25, file: "run/step.ts", from: "if (h !== null && h !== undefined) out.push({ h, b: pr.p.within, property: pr.name });", to: "if (false as boolean) out.push({ h: h!, b: pr.p.within, property: pr.name });" },
    { name: "a reply Busy on a plain port does not end the request (RR-S)", file: "run/step.ts", from: "done.mv[j] = tj; return { k: \"ok\", ev }; }", to: "if (snd.msg === \"Busy\") done.ev[j] = done.mv[j]; else done.mv[j] = tj; return { k: \"ok\", ev }; }" },
    { name: "once a fault is spent, a request in its window is refused (RR-R)", file: "run/step.ts", from: "if (a.late) {\n", to: "if (a.late || (timeFields && n.fb.some((x) => x === 0))) {\n" },
    { name: "a request beyond 'max' is taken (RR-R)", seed: 95, file: "run/step.ts", from: ">= this.max(i)) {\n      const ev: Event = { port: p.name, dir: \"~\"", to: ">= this.max(i) + 1) {\n      const ev: Event = { port: p.name, dir: \"~\"" },
    { name: "an instant is chosen in part of its window", seed: 31, file: "run/step.ts", from: "this.clock.window(f.type.lo!, f.type.hi!,", to: "this.clock.window(f.type.lo!, Math.min(f.type.hi!, 1)," },
    { name: "a request is sent with another sender", file: "run/step.ts", from: "const m: Msg = { m: a.msg, a: zeroed(a.values) };\n        if (p.dedup) m.id = this.freshId(n);\n        n.ci[i].push(m);", to: "const m: Msg = { m: a.msg, a: zeroed(p.from?.type.k === \"enum\" && s.last[i] ? [...a.values.slice(0, -1), \"A\"] : a.values) };\n        if (p.dedup) m.id = this.freshId(n);\n        n.ci[i].push(m);" },
    // what is possible, the sends, the instants, and the rest of the state
    { name: "a request is not possible once the component counted two", file: "run/step.ts", from: "    if (p.dedup && head.id !== undefined) {\n", to: "    if (isRR(p) && n.v.n === 2) return { k: \"disabled\", why: \"\" };\n    if (p.dedup && head.id !== undefined) {\n" },
    { name: "a timer that is due is not possible once a fault is spent", seed: 71, file: "run/step.ts", from: "    if (!this.clock.require(NOW, \">=\", { base: n.tm![k]!, off: 0 }))", to: "    if (n.fb.some((x) => x === 0) || !this.clock.require(NOW, \">=\", { base: n.tm![k]!, off: 0 }))" },
    { name: "a reply No is outside the protocol once a fault is spent", file: "run/step.ts", from: "    if (!tj) return { k: \"send_outside_protocol\", ev };\n    if (isRR(pj) && pj.provided) { done.ev[j]", to: "    if (!tj || (isRR(pj) && snd.msg === \"No\" && done.fb.some((x) => x === 0))) return { k: \"send_outside_protocol\", ev };\n    if (isRR(pj) && pj.provided) { done.ev[j]" },
    { name: "a request has no handler once a fault is spent", file: "run/step.ts", from: "if (!this.impl.hasHandler(p.name, m.m)) return", to: "if (!this.impl.hasHandler(p.name, m.m) || n.fb.some((x) => x === 0)) return" },
    { name: "'after ... for' starts to measure 1 ms early", seed: 77, file: "run/step.ts", from: "if (hitF(sc.s)) { m[0] = 1; m[1] = 0; tc[0] = this.clock.make(0); }", to: "if (hitF(sc.s)) { m[0] = 1; m[1] = 0; tc[0] = this.clock.make(-1); }" },
    { name: "a read disarms the timers", file: "run/step.ts", from: "    this.introduce(s, n, i, a, watch);\n    const ev: Event = { port: p.name, dir: \"@\"", to: "    if (n.tm) n.tm = n.tm.map(() => null);\n    this.introduce(s, n, i, a, watch);\n    const ev: Event = { port: p.name, dir: \"@\"" },
    { name: "a read writes a field of the state that no rule lists", file: "run/step.ts", from: "    this.introduce(s, n, i, a, watch);\n    const ev: Event = { port: p.name, dir: \"@\"", to: "    (n as unknown as { seen: number }).seen = 1;\n    this.introduce(s, n, i, a, watch);\n    const ev: Event = { port: p.name, dir: \"@\"" },
    { name: "a refusal disarms the timers", seed: 95, file: "run/step.ts", from: "    const refused = () => {\n", to: "    const refused = () => {\n      if (n.tm) n.tm = n.tm.map(() => null);\n" },
    { name: "a copy answered from its record disarms the timers", seed: 71, file: "run/step.ts", from: "        if (isRR(p)) return { k: \"ok\", state: n, events: [], outcome: \"replayed\" };", to: "        if (n.tm) n.tm = n.tm.map(() => null);\n        if (isRR(p)) return { k: \"ok\", state: n, events: [], outcome: \"replayed\" };" },
    { name: "a goal that was reached is forgotten", seed: 91, file: "run/step.ts", from: "      if (s.goal[i] < g.seq.length && matches(", to: "      if (s.goal[i] >= g.seq.length) s.goal[i] = 0;\n      else if (matches(" },
    { name: "a fault left is not offered once the component counted one", file: "run/step.ts", from: "      if (this.budget(s, \"loss\", i) >= 0) {\n        s.ci[i]", to: "      if (this.budget(s, \"loss\", i) >= 0 && s.v.n !== 1) {\n        s.ci[i]" },
    { name: "the backend's answer is lost when the client asks", seed: 35, file: "run/step.ts", from: "        n.ev[i] = to;\n        if (p.provided) n.last[i]", to: "        if (isRR(p) && n.cv) n.cv.forEach((cs) => { for (const c of cs) c.ci = []; });\n        n.ev[i] = to;\n        if (p.provided) n.last[i]" },
    { name: "a lost request is free", seed: 20, file: "run/step.ts", from: "  private spend(n: State, x: number) { if (n.fb[x] > 0) n.fb[x]--; }", to: "  private spend(n: State, x: number) { if (n.fb[x] > 0 && n.last[0]) n.fb[x]--; }" },
    { name: "a goal does not read a sender (SN3)", seed: 91, file: "run/step.ts", from: "matches(g.seq[s.goal[i]], port", to: "matches({ ...g.seq[s.goal[i]], sender: undefined }, port" },
    // what the handler is given and gives, the checks on a state, the bounds of time, and the places a state does not use:
    // one for each check of the rules that no mutation above needs (`needs`: what that check says)
    { name: "a request's handler does not run", file: "run/step.ts", from: "      out = this.impl.run(n.v, timer", to: "      out = !timer ? { vars: n.v, sends: [] } : this.impl.run(n.v, timer", needs: "handler" },
    { name: "a timer's handler does not run", seed: "an answer with no bound that a timer gives", file: "run/step.ts", from: "    return this.handle(n, [], { timer }, null, externals, watch);", to: "    return { k: \"ok\", state: n, events: [], outcome: \"received\" };", needs: "handler" },
    { name: "a message without a handler is taken", seed: "a request has no handler", file: "run/step.ts", from: "if (!this.impl.hasHandler(p.name, m.m)) return { k: \"violation\", kind: \"missing_handler\", state: n, events };", to: "if (!this.impl.hasHandler(p.name, m.m)) return { k: \"ok\", state: n, events, outcome: \"received\" };", needs: "missing_handler" },
    { name: "a full queue takes a message more", seed: "a second send finds the queue of a plain backend full", file: "run/step.ts", from: "if (used(done.co[j]) - (this.passed?.(j, null) ?? 0) >= pj.contract.queue) return { k: \"queue_full\", ev };", to: "", needs: "the design says cli?Ask(), be!Call()" },
    { name: "a full queue of an exchange takes a message more", seed: "a second send finds the queue of an exchange full", file: "run/step.ts", from: "if (used(c.co) - (this.passed?.(j, key) ?? 0) >= pj.contract.queue && !(this.brokerOf(", to: "if ((false as boolean) && !(this.brokerOf(", needs: "the design says cli?Ask(), be!Call()" },
    { name: "an answer owed for ever is no violation", seed: "an answer with no bound is owed, and never comes", file: "run/step.ts", from: "      if (open >= 0) return { kind: \"obligation\"", to: "      if (open >= 9) return { kind: \"obligation\"", needs: "obligation" },
    { name: "a reply owed for ever is no deadlock", seed: "a request that is never answered", file: "run/step.ts", from: "        return { kind: \"deadlock\" };", to: "        return null;", needs: "deadlock" },
    { name: "a timer may fire 1 ms late", file: "run/step.ts", from: "out.push({ h, b: this.lag, what: `timer '${this.timers[k]}'`", to: "out.push({ h, b: this.lag + 1, what: `timer '${this.timers[k]}'`", needs: "time is bounded by" },
    { name: "a timer fires before its deadline", file: "run/step.ts", from: "    if (!this.clock.require(NOW, \">=\", { base: n.tm![k]!, off: 0 })) return { k: \"disabled\", why: `timer ${timer} is not due` };\n", to: "", needs: "is not due" },
    { name: "a timer that fired is still armed", file: "run/step.ts", from: "    n.tm![k] = null;\n    return this.handle(n, [], { timer }", to: "    return this.handle(n, [], { timer }", needs: "the timers" },
    { name: "a record outlives the copies of its message", file: "run/step.ts", from: "      s.dd = s.dd.filter((r) => {\n", to: "      s.dd = s.dd.filter((r) => {\n        if (r.id > 0) return true;\n", needs: "the records after" },
    { name: "a request of a key moves the unused place of its port", file: "run/step.ts", from: "        if (p.provided) c.last = { ...m, a: [...m.a] };", to: "        if (p.provided) c.last = { ...m, a: [...m.a] };\n        n.ev[i] = to;", needs: "keeps its conversations apart" },
    { name: "a request of a plain port opens a conversation too", file: "run/step.ts", from: "        if (p.provided) n.last[i] = { ...m, a: [...m.a] };", to: "        if (p.provided) n.last[i] = { ...m, a: [...m.a] };\n        if (n.cv) n.cv[i] = [{ k: null, o: 1, mv: to, ev: to, ci: [], co: [], last: null }];", needs: "which has one only" },
    // the state after a step that is a violation
    { name: "a step that a send breaks forgets the variables", file: "run/step.ts", from: "if (vp) return { k: \"violation\", kind: \"property\", property: vp, state: done, events, calls };", to: "if (vp) return { k: \"violation\", kind: \"property\", property: vp, state: { ...done, v: {} }, events, calls };", needs: "the variables after" },
    { name: "a step that a request breaks forgets the records", seed: "a request too many, of another key", file: "run/step.ts", from: "if (vprop) return { k: \"violation\", kind: \"property\", property: vprop, state: n, events };\n    if (!this.impl.hasHandler", to: "if (vprop) { n.dd = []; return { k: \"violation\", kind: \"property\", property: vprop, state: n, events }; }\n    if (!this.impl.hasHandler", needs: "the records after" },
    { name: "a refusal that breaks a property leaves the opening in its queue", seed: "an opening refused that a property forbids", file: "run/step.ts", from: "if (vprop) return { k: \"violation\", kind: \"property\", property: vprop, state: n, events };\n      refused();", to: "if (vprop) { conv.ci.push(m); return { k: \"violation\", kind: \"property\", property: vprop, state: n, events }; }\n      refused();", needs: "the conversations of" },
    { name: "a full queue does not move the component", seed: "a second send finds the queue of a plain backend full", file: "run/step.ts", from: "    done.mv[j] = tj;\n    if (used(done.co[j]) - (this.passed?.(j, null) ?? 0) >= pj.contract.queue) return { k: \"queue_full\", ev };", to: "    if (used(done.co[j]) - (this.passed?.(j, null) ?? 0) >= pj.contract.queue) return { k: \"queue_full\", ev };\n    done.mv[j] = tj;", needs: "the conversations of" },
    // what is read, run, sent and kept
    { name: "a read is evaluated twice", file: "run/step.ts", from: "v = this.impl.read!(n.v, a.read, args, n.ik); }", to: "v = this.impl.read!(n.v, a.read, args, n.ik); this.impl.read!(n.v, a.read, args, n.ik); }", needs: "is not evaluated once" },
    { name: "a handler is given another value", file: "run/step.ts", from: "timer ? [] : what.args, (name", to: "timer ? [] : [null, ...what.args], (name", needs: "does not run once" },
    { name: "a timer's handler does not change the variables", file: "run/step.ts", from: "    done.v = out.vars;", to: "    if (!timer) done.v = out.vars;", needs: "the variables after" },
    { name: "the send that fails is not the one named", seed: "a send the exchange does not have", file: "run/step.ts", from: "events, calls, attempted: r.ev };", to: "events, calls, attempted: { ...r.ev, msg: \"\" } };", needs: "the send that fails" },
    { name: "every request has the same identity", file: "run/step.ts", from: "        if (p.dedup) m.id = this.freshId(n);\n        n.ci[i].push(m);", to: "        if (p.dedup) m.id = 1;\n        n.ci[i].push(m);", needs: "no identity of its own" },
    { name: "a timer is armed at the start", file: "run/step.ts", from: "state.tm = this.timers.map(() => null);", to: "state.tm = this.timers.map(() => state.now!);", needs: "the first state is" },
    { name: "the types of the keys watched are not counted", file: "run/step.ts", from: "const own = pr.forEach ? [pr.forEach.type] : [];", to: "const own: RType[] = [];", needs: "keep values of the types" },
    { name: "an instance is offered the keys of others", seed: "an instance asked about another key", file: "run/step.ts", from: "kind === \"inst\" ? [s.ik!] : values(p.contract.key!.type)", to: "values(p.contract.key!.type)", needs: "is offered twice" },
    // a fault on the port of a backend
    { name: "the provider takes a copy of an idempotent call", seed: "a plain backend: an idempotent call copied", file: "run/step.ts", from: "        if (m.d && !p.provided && p.contract.idempotent.has(m.m)) return { k: \"ok\", state: n, events: [], outcome: \"discarded\" };\n        const to = p.contract.trans.get(n.ev[i])!", to: "        const to = p.contract.trans.get(n.ev[i])!", needs: "the design says discarded" },
    { name: "the provider of an exchange takes a copy of an idempotent call", seed: "an exchange: an idempotent call copied", file: "run/step.ts", from: "        if (m.d && !p.provided && p.contract.idempotent.has(m.m)) return { k: \"ok\", state: n, events: [], outcome: \"discarded\" };\n        const to = p.contract.trans.get(c.ev)!", to: "        const to = p.contract.trans.get(c.ev)!", needs: "the design says discarded" },
    { name: "a copy of a backend's answer is delivered", seed: "a plain backend: one message lost, and one copied", file: "run/step.ts", from: "    if (head.d && !p.provided) { // rule 3", to: "    if (head.d && !p.provided && !head.a) { // rule 3", needs: "the design says discarded" },
    { name: "a message of a backend is copied without an identity", seed: "a plain backend: one message lost, and one copied", file: "run/step.ts", from: "        if (!p.provided && m.id === undefined) qu[a.index] = { ...m, id: this.freshId(n) };\n        qu.push(copyOf(qu[a.index]));\n        this.spend(n, b);\n        return { k: \"ok\", state: n, events: [] };\n      }\n      case \"resend\": { // rule 8\n        const lm = n.last[i];", to: "        qu.push(copyOf(qu[a.index]));\n        this.spend(n, b);\n        return { k: \"ok\", state: n, events: [] };\n      }\n      case \"resend\": { // rule 8\n        const lm = n.last[i];", needs: "no identity of its own" },
    { name: "a call copied has the identity of a request that was lost", seed: "a call copied after a request was lost", file: "run/step.ts", from: "    s.last.forEach(add);\n", to: "", needs: "no identity of its own" },
    // and what the interpreter gave is kept as it was, not as the step function left it
    { name: "a step writes in the variables that its handler gave", seed: "a second send finds the queue of an exchange full", file: "run/step.ts", from: "    done.v = out.vars;", to: "    done.v = out.vars;\n    if (done.v.n === 1) done.v.n = 0;", needs: "the variables after" },
    // what the operators of the sweep do not make, or a field that the result should not have
    { name: "a request takes the identity of a copied call in flight", seed: "a call copied after a request was lost", file: "run/step.ts", from: "        if (p.dedup) m.id = this.freshId(n);\n        n.ci[i].push(m);", to: "        if (p.dedup) { m.id = this.freshId({ ...n, co: [] }); }\n        n.ci[i].push(m);", needs: "no identity of its own" },
    { name: "a handler runs after the property its message breaks", seed: "three requests in the time of two", file: "run/step.ts", from: "    if (vprop) return { k: \"violation\", kind: \"property\", property: vprop, state: n, events };\n    if (!this.impl.hasHandler", to: "    if (vprop) {\n      if (this.impl.hasHandler(p.name, m.m)) { try { const o = this.impl.run(n.v, p.name, m.m, args, () => true, { ...(conv && this.kind[i] !== \"exchange\" ? { key: conv.k } : {}), ...(n.ik !== undefined ? { inst: n.ik } : {}), ...(this.ck ? { clock: this.ck } : {}) }); n.v = o.vars; } catch (e) { if (!(e instanceof RuntimeErr)) throw e; } }\n      return { k: \"violation\", kind: \"property\", property: vprop, state: n, events };\n    }\n    if (!this.impl.hasHandler", needs: "and that event breaks" },
    { name: "a property broken by a send names a send that failed", seed: "a reply with the value of its request", file: "run/step.ts", from: "if (vp) return { k: \"violation\", kind: \"property\", property: vp, state: done, events, calls };", to: "if (vp) { return { k: \"violation\", kind: \"property\", property: vp, state: done, events, calls, attempted: r.ev }; }", needs: "has the field attempted" },
    { name: "a handler that fails names a property", seed: "a handler that fails after a send", file: "run/step.ts", from: "return { k: \"violation\", kind: \"runtime_error\", state: n, events, calls,", to: "return { k: \"violation\", kind: \"runtime_error\", property: this.service.properties[0]?.name, state: n, events, calls,", needs: "has the field property" },
    { name: "a read is evaluated on other variables than the state's", seed: divides, file: "run/step.ts", from: "try { v = this.impl.read!(n.v, a.read, args, n.ik); }", to: "try { v = this.impl.read!({ ...n.v, n: 1 }, a.read, args, n.ik); }", needs: "has no value in its step" },
    // an error is what the interpreter's says, and an event has five fields
    { name: "a handler that fails has another code", seed: "a handler that fails after a send", file: "run/step.ts", from: "{ where: e.where } : {}), ...errorCode(codedOf(e)) };\n    }", to: "{ where: e.where } : {}), ...errorCode(codedOf(e)), code: \"stop.no_action\" as never };\n    }", needs: "has the code" },
    { name: "a handler that fails does not say where", seed: byZero, file: "run/step.ts", from: "...(e instanceof RuntimeErr && e.where ? { where: e.where } : {}), ...errorCode(codedOf(e)) };\n    }", to: "...errorCode(codedOf(e)) };\n    }", needs: "has the where" },
    { name: "a read that fails has another code", seed: "a read that fails on a sender not met", file: "run/step.ts", from: "return { kind: \"runtime_error\", ...readError(r, args, e) };", to: "return { kind: \"runtime_error\", ...readError(r, args, e), code: \"stop.no_action\" as never };", needs: "has the code" },
    { name: "the event of a delivery has a field more", seed: "a copy of the request of a used key", file: "run/step.ts", from: "const recv: Event = { port: p.name, dir: \"?\", msg: m.m, values: args, ...key };", to: "const recv: Event = { port: p.name, dir: \"?\", msg: m.m, values: args, ...key, late: 1 } as Event;", needs: "has the field late" },
    { name: "a copy of a backend's answer arrives outside its window", seed: "a backend's answer with an instant, copied", file: "run/step.ts", from: "if (this.timed && !(m.d && !this.ports[i].provided) && this", to: "if (this.timed && this", needs: "is offered" },
    { name: "a deadlock names a property", seed: "a request that is never answered", file: "run/step.ts", from: "return { kind: \"deadlock\" };", to: "return { kind: \"deadlock\", property: \"p\" };", needs: "has the field property" },
  ] as { name: string; seed?: number | string | Program; file: string; from: string; to: string; needs?: string }[]).entries()) {
    // `seed`: the program that breaks a rule today, random or written by hand, tried first
    if (await mutated(`r${k}`, [mu])) breaks(mu.name, (await judge(`r${k}`))([...(mu.seed ? [mu.seed] : []), ...FIRST]), mu.needs);
  }
  // and each form of property alone, its sender not read or read as one that no event has: one copy, whose step function
  // gives the events of a property to `change` first, and the programs made for the form
  type Events = { sender?: Value }[];
  type P = { k: string; within?: number; first?: boolean; each?: boolean; scope?: { k: string } };
  const mine = globalThis as unknown as { vizEvents?: (p: P, set: Events) => Events };
  const scoped = (p: P) => p.scope?.k ?? "always";
  const which = {
    "never": (p) => p.k === "never" && scoped(p) === "always", "at_most": (p) => p.k === "at_most" && scoped(p) === "always" && p.within === undefined,
    "at_most within": (p) => p.k === "at_most" && p.within !== undefined, "precedes": (p) => p.k === "precedes" && !p.each && !p.first,
    "precedes each": (p) => p.k === "precedes" && !!p.each && !p.first && p.within === undefined, "precedes each within": (p) => p.k === "precedes" && p.within !== undefined,
    "first precedes each": (p) => p.k === "precedes" && !!p.first, "after never": (p) => p.k === "after_never", "respond": (p) => p.k === "respond" && p.within === undefined,
    "respond within": (p) => p.k === "respond" && p.within !== undefined, "per at_most": (p) => scoped(p) === "per", "after until": (p) => scoped(p) === "after_until",
    "after for": (p) => scoped(p) === "for", "always": (p) => p.k === "always",
  } satisfies Partial<Record<(typeof SENDER_FORMS)[number], (p: P) => boolean>>;
  const change = (set: string) => `((globalThis as unknown as { vizEvents: (p: Property, set: EventSet) => EventSet }).vizEvents(pr.p, ${set}))`;
  if (await mutated("forms", [
    { name: "the events of a property", file: "run/step.ts", from: "const hitF = (set: EventSet) => hit(set,", to: `const hitF = (set: EventSet) => hit(${change("set")},` },
    { name: "the events of a property for each key", file: "run/step.ts", from: "set.find((r) => matches(r, port", to: `${change("set")}.find((r) => matches(r, port` },
  ])) {
    const of = await judge("forms");
    for (const [form, is] of Object.entries(which) as [keyof typeof which, (p: P) => boolean][]) for (const [what, to] of [
      ["does not read a sender", (set) => set.map((x) => ({ ...x, sender: undefined }))],
      ["takes no event of a sender", (set) => set.filter((x) => x.sender === undefined)],
    ] as [string, (set: Events) => Events][]) {
      mine.vizEvents = (p, set) => (is(p) ? to(set) : set);
      breaks(`'${form}' ${what} (SN3)`, of(madeFor(form)));
    }
    delete mine.vizEvents;
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }

console.log(`  ${cases.length} cases, ${MUTATIONS.length + TOGETHER.reduce((n, x) => n + x.group.length, 0)} mutations in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
// ------------------------------------------------------------------ with acceleration (item 7)
// A read is a function of the variables and the key, and a clause is a property with a bound: skipping a period of a
// timer changes the result of neither. A read that a property observes can happen in every period: none is skipped. The programs of generate-periodic.ts, with reads and a clause added.
console.log("[--accelerate: programs with reads and clauses, with and without it]");
{
  const added: [string, (i: number) => string, string, string][] = [
    ["a read that never fails", () => "read Live: bool", "read Live = live", ""],
    ["a read that fails once a timer fired", () => "read Live: bool", "var z: int[0..1] = 1\n  read Live = live or 1 / z == 1", ""],
    ["a read that a property observes", () => "read Live: bool", "read Live = live", "cli@Live precedes cli!Late"],
    ["a clause", (i) => `request Req -> Resp within ${[2, 5, 9, 14][i % 4]}ms else Late\n  read Live: bool`, "read Live = live", ""],
  ];
  for (const [name, contract, component, property] of added) {
    let jumps = 0, compared = 0, differ = "";
    const verdicts = new Set<string>();
    for (let seed = 1; seed <= 400; seed++) {
      const g = generatePeriodic(seed);
      // a contract with clauses has one for every request
      if (name === "a clause" && g.service.includes("message Ping")) continue;
      const s = g.service.replace(/\n\}\n/, `\n  ${contract(seed)}\n}\n`).replace(/\n\}\n$/, property ? `\n  property seen: ${property}\n}\n` : "\n}\n");
      let c = g.component.replace("\n  on ", `\n  ${component}\n  on `);
      if (component.startsWith("var z")) c = c.replace("\n  on tm {", "\n  on tm { z = 0 ");
      const r = comparePeriodic(check, s, c, 6_000);
      if (r.why) differ ||= `seed ${seed}: ${r.why}`;
      if (r.verdict) { compared++; verdicts.add(r.verdict); }
      jumps += r.jumps;
    }
    const met = (property ? jumps === 0 : jumps > 0) && verdicts.has("proved") && verdicts.has("property") && (!component.startsWith("var z") || verdicts.has("runtime_error"));
    line(!differ && met, `${name}: ${compared} programs agree, ${jumps} chains skipped (${[...verdicts].sort().join(", ")})${differ && `; ${differ}`}`);
  }
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
