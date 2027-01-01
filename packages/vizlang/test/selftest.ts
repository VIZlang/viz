// Language self-test: for each property form, a correct component that proves and a wrong one that the weaker form
// lets through and the stronger form rejects; the obligation (`respond`); the cause given for an inconclusive
// result; the hints in syntax error messages; and what the typechecker accepts. Ported from the prototype's
// self-test (language part only).
import { check, type OracleResult } from "../src/check/oracle.js";
import { eachMutant } from "./mutant.js";
import { checkNames } from "./names.js";

type R = ReturnType<typeof check>;
let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};
const show = (r: R) =>
  `${r.result}${"kind" in r && r.kind ? "/" + r.kind : ""}${"property" in r && r.property ? "/" + r.property : ""}${"states" in r ? ", " + r.states + " states" : ""}`;

const login = (props: string, goal = "goal refuse_and_enter: reach cli!Refused, cli!LoggedIn") => `
type Cred = opaque
contract Session {
  message Login(c: Cred)
  message LoggedIn
  message Refused
  protocol {
    initial Idle
    Idle     ? Login    -> Checking
    Checking ! LoggedIn -> Idle
    Checking ! Refused  -> Idle
  }
}
contract Credentials {
  message Verify(c: Cred)
  message Match
  message NoMatch
  protocol {
    initial Ready
    Ready ? Verify  -> Busy
    Busy  ! Match   -> Ready
    Busy  ! NoMatch -> Ready
  }
}
service LoginService {
  provides cli: Session
  requires cred: Credentials
  ${props}
  ${goal}
}
`;
const loginRight = `
component C for LoginService {
  on cli?Login(c)     { send cred!Verify(c) }
  on cred?Match       { send cli!LoggedIn }
  on cred?NoMatch     { send cli!Refused }
}`;
/** keeps the first credential and asks about it forever */
const loginKeepsOld = `
component C for LoginService {
  var kept: Cred = none
  on cli?Login(c) {
    if kept == none { kept = c }
    send cred!Verify(kept)
  }
  on cred?Match       { send cli!LoggedIn }
  on cred?NoMatch     { send cli!Refused }
}`;
/** refuses a repeated credential without asking */
const loginRefusesRepeated = `
component C for LoginService {
  var last: Cred = none
  var refused: Cred = none
  on cli?Login(c) {
    if c == refused { send cli!Refused } else { last = c  send cred!Verify(c) }
  }
  on cred?Match       { send cli!LoggedIn }
  on cred?NoMatch     { refused = last  send cli!Refused }
}`;
/** asks twice before refusing */
const loginInsists = `
component C for LoginService {
  var tries: int[0..1] = 0
  var last: Cred = none
  on cli?Login(c)     { tries = 0  last = c  send cred!Verify(c) }
  on cred?Match       { send cli!LoggedIn }
  on cred?NoMatch {
    if tries == 0 { tries = 1  send cred!Verify(last) } else { send cli!Refused }
  }
}`;
/** lets the user in even when the credential does not match */
const loginAlwaysEnters = `
component C for LoginService {
  on cli?Login(c)     { send cred!Verify(c) }
  on cred?Match       { send cli!LoggedIn }
  on cred?NoMatch     { send cli!LoggedIn }
}`;
/** counts every attempt in a number with a very wide range: the state space keeps growing */
const loginCounter = `
component C for LoginService {
  var n: int[0..1000000] = 0
  on cli?Login(c)     { n = n + 1  send cred!Verify(c) }
  on cred?Match       { send cli!LoggedIn }
  on cred?NoMatch     { send cli!Refused }
}`;

const payment = (props: string) => `
type Amount = int[1..2]
contract Payment {
  message Pay(v: Amount)
  message Paid
  message Declined
  message Cancel
  message Cancelled
  protocol {
    initial Idle
    Idle       ? Pay       -> Paying
    Paying     ! Paid      -> Done
    Paying     ! Declined  -> Done
    Paying     ? Cancel    -> Cancelling
    Cancelling ! Cancelled -> Done
  }
}
contract Acquirer {
  message Authorize
  message Approved
  message Rejected
  protocol {
    initial A
    A ? Authorize -> B
    B ! Approved  -> C
    B ! Rejected  -> C
  }
}
service PaymentService {
  provides cli: Payment
  requires acq: Acquirer
  ${props}
  goal pays: reach cli!Paid
  goal declines: reach cli!Declined
}
`;
const paymentRight = `
component C for PaymentService {
  var phase: enum { Start, Waiting, Finished } = Start
  on cli?Pay(v)     { phase = Waiting  send acq!Authorize }
  on acq?Approved   { if phase == Waiting { phase = Finished  send cli!Paid } }
  on acq?Rejected   { if phase == Waiting { phase = Finished  send cli!Declined } }
  on cli?Cancel     { if phase == Waiting { phase = Finished  send cli!Cancelled } }
}`;
/** on a rejection of the larger amount it stays silent and only answers if the client cancels:
 *  silent only sometimes, so the goals alone do not catch it */
const paymentSilent = `
component C for PaymentService {
  var phase: enum { Start, Waiting, RejectedSilently, Finished } = Start
  var amount: Amount = 1
  on cli?Pay(v)     { amount = v  phase = Waiting  send acq!Authorize }
  on acq?Approved   { if phase == Waiting { phase = Finished  send cli!Paid } }
  on acq?Rejected {
    if phase == Waiting {
      if amount == 1 { phase = Finished  send cli!Declined } else { phase = RejectedSilently }
    }
  }
  on cli?Cancel     { if phase == Waiting or phase == RejectedSilently { phase = Finished  send cli!Cancelled } }
}`;

const pair = (title: string, weak: string, strong: string, right: string, wrong: string, name: string, service = login) => {
  console.log(`[${title}]`);
  const a = check(service(weak), wrong);
  line(a.result === "proved", `with the weaker form, the wrong component proves (${show(a)})`);
  const b = check(service(strong), wrong);
  line(b.result === "violation" && b.property === name, `with the stronger form, it is rejected (${show(b)})`);
  const c = check(service(strong), right);
  line(c.result === "proved", `the right component proves (${show(c)})`);
};

pair("bound value: cli?Login(c) precedes each cred!Verify(c)",
  "property verify: cli?Login precedes cred!Verify",
  "property verify: cli?Login(c) precedes each cred!Verify(c)",
  loginRight, loginKeepsOld, "verify");
pair("per occurrence: cred?NoMatch precedes each cli!Refused",
  "property refusal: cred?NoMatch precedes cli!Refused",
  "property refusal: cred?NoMatch precedes each cli!Refused",
  loginRight, loginRefusesRepeated, "refusal");
pair("cap per request: per cli?Login: at_most 1 cred!Verify",
  "",
  "property once: per cli?Login: at_most 1 cred!Verify",
  loginRight, loginInsists, "once");
{
  console.log("[scope: after cred?NoMatch until cli?Login: never cli!LoggedIn]");
  const unscoped = check(login("property p: after cred?NoMatch never cli!LoggedIn"), loginRight);
  line(unscoped.result === "violation", `'after … never' rejects even the right component, which lets the user in after a refusal (${show(unscoped)})`);
  const wrong = check(login("property p: after cred?NoMatch until cli?Login: never cli!LoggedIn"), loginAlwaysEnters);
  line(wrong.result === "violation" && wrong.property === "p", `with the scope, the component that lets the user in after a refusal is rejected (${show(wrong)})`);
  const right = check(login("property p: after cred?NoMatch until cli?Login: never cli!LoggedIn"), loginRight);
  line(right.result === "proved", `and the right one proves (${show(right)})`);
}
pair("alternatives: cred?Match or cred?NoMatch precedes each cli!LoggedIn or cli!Refused",
  "property r: cred?Match precedes cli!LoggedIn",
  "property r: cred?Match or cred?NoMatch precedes each cli!LoggedIn or cli!Refused",
  loginRight, loginRefusesRepeated, "r");
pair("obligation: after cli?Pay respond cli!Paid or cli!Declined or cli!Cancelled",
  "",
  "property responds: after cli?Pay respond cli!Paid or cli!Declined or cli!Cancelled",
  paymentRight, paymentSilent, "responds", payment);
{
  const r = check(payment("property responds: after cli?Pay respond cli!Paid or cli!Declined or cli!Cancelled"), paymentSilent);
  line(r.result === "violation" && r.kind === "obligation" && /all clients quiet/.test(r.detail),
    `the violation has kind 'obligation' and says that all clients were quiet`);
}

console.log("[an exhausted state budget is reported as such, and names the cause]");
{
  const inc = check(login(""), loginCounter, { maxStates: 3000 });
  line(inc.result === "inconclusive" && /\bn \(\d+\)/.test(inc.reason) && /grows at every level/i.test(inc.reason),
    `the counter that only grows is named (${inc.result === "inconclusive" ? inc.reason.slice(0, 140) : inc.result})`);
  line(inc.result === "inconclusive" && inc.max_states === 3000 && inc.states > 3000 &&
    /state budget of 3000 states exhausted/.test(inc.reason) && /--max-states/.test(inc.reason) && /maxStates/.test(inc.reason),
    `the result gives the budget (max_states) and says how to raise it (${inc.result === "inconclusive" ? inc.reason.split(";")[0] : inc.result})`);
  const more = check(login(""), loginCounter, { maxStates: 6000 });
  line(more.result === "inconclusive" && more.max_states === 6000 && more.states > 6000, `a larger budget goes further (${show(more)})`);
}

console.log("[error messages, and what the typechecker accepts]");
const error = (comp: string, fragment: string, what: string) => {
  const r = check(login(""), comp);
  const msg = r.result === "error" ? r.errors[0].message : "";
  line(r.result === "error" && msg.includes(fragment), `${what} (${r.result === "error" ? msg.slice(0, 90) : r.result})`);
};
const body = (v: string, cond: string) =>
  `component C for LoginService {\n  ${v}\n  on cli?Login(c) { if ${cond} { send cred!Verify(c) } else { send cred!Verify(c) } }\n  on cred?Match { send cli!LoggedIn }\n  on cred?NoMatch { send cli!Refused }\n}`;
error(body("var a: bool = false", "a && true"), "write 'and' instead of '&&'", "'&&' gets the hint");
error(body("var a: bool = false", "a || true"), "write 'or' instead of '||'", "'||' gets the hint");
error(body("var a: bool = false", "!a"), "write 'not'", "'!' in an expression gets the hint");
error(body("var n: int = 0", "true"), "int needs a range", "int without a range gets the hint");
error(`enum Phase { A, B }\n${loginRight}`, "type Name = enum", "a bare enum gets the hint");
error(loginRight.replace("component C for LoginService {", "component C for LoginService {\n  fun ok(): bool { true }"), "there are no functions", "'fun' gets the hint");
const redeclared = check(login(""), `type Cred = opaque\n${loginRight}`);
line(redeclared.result === "proved", `redeclaring in the component a type identical to the service's is accepted (${show(redeclared)})`);
const anon = check(login(""), body("var a: enum { Yes, No } = Yes\n  var b: enum { Yes, No } = No", "a == b"));
line(anon.result === "proved", `two variables with the same anonymous enum are accepted (${show(anon)})`);

console.log("[opaque values can only be moved, stored and compared with == and != within their type]");
{
  const svc = (props = "") => `
type T = opaque
type U = opaque
type N = int[0..3]
contract C {
  message Req(t: T, u: U, n: N)
  message Ok(t: T)
  protocol {
    initial Idle
    Idle ? Req -> Busy
    Busy ! Ok -> Idle
  }
}
service S {
  provides cli: C
  external chk(x: T): bool
  ${props}
}`;
  const comp = (body: string) => `component I for S {
  var a: T = none
  var b: T = none
  var w: U = none
  var f: bool = false
  var e: enum { E1, E2 } = E1
  on cli?Req(t, u, n) { ${body} send cli!Ok(t) }
}`;
  const rejected: [string, string, string][] = [
    ["order <", "if a < b { }", "'<' needs integers on both sides"],
    ["order <=", "if t <= a { }", "'<=' needs integers on both sides"],
    ["order >", "if a > t { }", "'>' needs integers on both sides"],
    ["order >=", "if a >= b { }", "'>=' needs integers on both sides"],
    ["arithmetic +", "if a + b == a { }", "'+' needs integers on both sides"],
    ["arithmetic -", "a = a - b", "'-' needs integers on both sides"],
    ["negation", "a = -a", "'-' needs an integer, got T"],
    ["not", "if not a { }", "'not' needs bool, got T"],
    ["an opaque value as a condition", "if a { }", "the 'if' condition must be bool, it is T"],
    ["comparison with an int", "if a == n { }", "cannot compare T with int"],
    ["comparison with an integer constant", "if a == 1 { }", "cannot compare T with int"],
    ["comparison with a bool", "if a == f { }", "cannot compare T with bool"],
    ["comparison with an enum", "if a == E1 { }", "cannot compare T with enum {E1, E2}"],
    ["comparison with another opaque type (==)", "if a == w { }", "cannot compare T with U"],
    ["comparison with another opaque type (!=)", "if t != u { }", "cannot compare T with U"],
    ["assignment from another opaque type", "a = u", "cannot assign U to 'a' (T)"],
    ["assignment from an int", "a = n", "cannot assign int to 'a' (T)"],
    ["sending another opaque type", "send cli!Ok(u)", "field 't' of 'Ok' is T, got U"],
    ["an external called with another opaque type", "if chk(u) { }", "argument 1 of 'chk' should be T, it is U"],
  ];
  for (const [what, body, msg] of rejected) {
    const r = check(svc(), comp(body));
    line(r.result === "error" && r.errors[0].phase === "type" && r.errors[0].message === msg, `rejected: ${what} (${r.result === "error" ? r.errors[0].message : r.result})`);
  }
  for (const [what, props, msg] of [
    ["a bound value joining two opaque types", "property p: cli?Req(_, x) precedes each cli!Ok(x)", "'x' binds fields of different types (U and T)"],
    ["a bound value joining an opaque type and an int", "property p: cli?Req(_, _, x) precedes each cli!Ok(x)", "'x' binds fields of different types (int[0..3] and T)"],
  ]) {
    const r = check(svc(props), comp(""));
    line(r.result === "error" && r.errors[0].message === msg, `rejected: ${what} (${r.result === "error" ? r.errors[0].message : r.result})`);
  }
  for (const [what, body] of [["== within the type", "if a == t { a = t }"], ["!= none", "if a != none { b = a }"], ["none ==", "if none == b { b = t }"]]) {
    const r = check(svc(), comp(body));
    line(r.result !== "error", `accepted: ${what} (${r.result})`);
  }
}

console.log("[a name repeated in one list]");
{
  const svc = (extra: string, props = "") => `contract C {
  message Req(a: int[0..1], b: int[0..1])
  message Ok(a: int[0..1], b: int[0..1])
  queue 1
  protocol { initial Idle  Idle ? Req -> Busy  Busy ! Ok -> Idle }
}
service S { provides cli: C  ${extra}  ${props} }`;
  const comp = (params: string, body = "send cli!Ok(0, 0)") => `component I for S { on cli?Req(${params}) { ${body} } }`;
  const cases: [string, string, string, string][] = [
    ["two parameters of a handler", svc(""), comp("x, x", "send cli!Ok(x, x)"), "type.duplicate_param"],
    ["two parameters '_' of a handler, where '_' is a name like another", svc(""), comp("_, _"), "type.duplicate_param"],
    ["two parameters of an external", svc("external e(v: int[0..1], v: int[0..1]): bool"), comp("x, y"), "type.duplicate_param"],
    ["two parameters of a pure external", svc("external pure e(v: int[0..1], w: bool, v: int[0..1]): bool"), comp("x, y"), "type.duplicate_param"],
    ["the event of a 'count'", svc("", "property p: always count(cli?Req(x, x)) bound 9 >= 0"), comp("x, y"), "type.duplicate_bind"],
    ["an event of a goal", svc("", "goal g: reach cli?Req(x, x)"), comp("x, y"), "type.duplicate_bind"],
    // covered before
    ["the event of a 'sum'", svc("", "property p: always sum(cli?Req(x, x): x) bound 9 >= 0"), comp("x, y"), "type.duplicate_bind"],
    ["an event of 'precedes each'", svc("", "property p: cli?Req(x, x) precedes each cli!Ok(x)"), comp("x, y"), "type.duplicate_bind"],
    ["an event of 'only if'", svc("", "property p: cli!Ok(x, x) only if cli?Req(x)"), comp("x, y"), "type.duplicate_bind"],
    ["the outcome of an external", svc("external e(v: int[0..1], w: int[0..1]): bool", "property p: never e(x, x) is true"), comp("x, y"), "type.duplicate_bind"],
    ["a loop inside a loop", svc(""), `component I for S { var s: set int[0..1] max 2  on cli?Req(x, y) { for k in s { for k in s { } }  send cli!Ok(0, 0) } }`, "type.name_hidden"],
    ["a loop named as a parameter", svc(""), `component I for S { var s: set int[0..1] max 2  on cli?Req(x, y) { for x in s { }  send cli!Ok(0, 0) } }`, "type.name_hidden"],
    ["two fields of a map", svc(""), `component I for S { var m: map int[0..1] -> { f: bool, f: bool } max 1  on cli?Req(x, y) { send cli!Ok(0, 0) } }`, "type.duplicate_field"],
    ["two fields of an entry", svc(""), `component I for S { var m: map int[0..1] -> { f: bool } max 1  on cli?Req(x, y) { m[x] = { f: true, f: false }  send cli!Ok(0, 0) } }`, "type.field_given_twice"],
    ["two fields of a message", svc("").replace("b: int[0..1])\n  message Ok", "a: int[0..1])\n  message Ok"), comp("x, y"), "type.duplicate_field"],
  ];
  const codeOf = (c: typeof check, s: string, k: string) => { const r = c(s, k); return r.result === "error" ? r.errors[0].code : show(r); };
  for (const [what, s, k, code] of cases) line(codeOf(check, s, k) === code, `rejected: ${what} (${codeOf(check, s, k)})`);
  const again = check(svc("external e(v: int[0..1], w: int[0..1]): bool  external f(v: int[0..1]): bool", "property p: always count(cli?Req(_, _)) bound 9 >= 0  goal g: reach cli?Req(_, _), cli!Ok(_, _)"), comp("v, w"));
  line(again.result !== "error", `accepted: one name in two lists, and '_' twice in an event (${show(again)})`);
  await eachMutant([
    { name: "a handler's parameters not checked", file: "lang/typecheck.ts", from: "if (h.params.indexOf(pn) < i)", to: "if (false)" },
    { name: "only neighbours checked in an external", file: "lang/typecheck.ts", from: "e.params.findIndex((g) => g.name === f.name) < i", to: "e.params[i - 1]?.name === f.name" },
    { name: "a goal's events not checked", file: "lang/typecheck.ts", from: "      checkEvent(e);\n      noRepeat(e);", to: "      checkEvent(e);" },
    { name: "the events of 'count' not checked", file: "lang/typecheck.ts", from: "a.e.forEach(noRepeat);", to: "" },
  ], (m, mutated) => {
    const caught = cases.filter(([, s, k, code]) => codeOf(mutated, s, k) !== code).map(([what]) => what);
    line(caught.length > 0, `mutation "${m.name}": fails ${caught.join("; ") || "nothing"}`);
  });
}

console.log("[every place that writes an anonymous type is its own type, across the two files]");
{
  const svcOf = (field: string) => `contract C {
  message Req(z: ${field})
  message Ok
  queue 1
  protocol { initial Idle  Idle ? Req -> Busy  Busy ! Ok -> Idle }
}
service S { provides cli: C }`;
  const compOf = (t: string, init: string, body: string) => `component K for S {
  var x: ${t} = ${init}
  on cli?Req(z) { ${body} send cli!Ok }
}`;
  for (const [what, field, t, init, body, msg] of [
    ["== between an anonymous opaque of the service and one of the component", "opaque", "opaque", "none", "if x == z { } x = z", "cannot compare opaque#component.1 with opaque#1"],
    ["assignment between them", "opaque", "opaque", "none", "x = z", "cannot assign opaque#1 to 'x' (opaque#component.1)"],
    ["== between two anonymous enums of the two files", "enum { Red, Blue }", "enum { Small, Large }", "Small", "if x == z { }", "cannot compare enum {Small, Large} with enum {Red, Blue}"],
    ["assignment between them", "enum { Red, Blue }", "enum { Small, Large }", "Small", "x = z", "cannot assign enum {Red, Blue} to 'x' (enum {Small, Large})"],
  ]) {
    const r = check(svcOf(field), compOf(t, init, body));
    line(r.result === "error" && r.errors[0].phase === "type" && r.errors[0].message === msg, `rejected: ${what} (${r.result === "error" ? r.errors[0].message : r.result})`);
  }
  // the same values written again are the same enum (its values can only have one type)
  const same = check(svcOf("enum { Red, Blue }"), compOf("enum { Red, Blue }", "Red", "if x == z { } x = z"));
  line(same.result === "proved", `accepted: an anonymous enum with the very values of one in the service is that enum (${same.result})`);
}

console.log("[exact values: a value in the middle of a range, a third opaque value]");
{
  const svcOf = (field: string, prop: string) => `type T = opaque
contract C {
  message Req(v: ${field})
  message Ok
  message Err
  queue 1
  protocol { initial Idle  Idle ? Req -> Busy  Busy ! Ok -> Idle  Busy ! Err -> Idle }
}
service S { provides cli: C  property p: ${prop} }`;
  const mid = check(svcOf("int[0..1000]", "never cli!Err"), "component K for S {\n  on cli?Req(v) { if v == 437 { send cli!Err } else { send cli!Ok } }\n}");
  line(mid.result === "violation" && mid.property === "p" && mid.steps.some((st) => /v=437/.test(st.action)),
    `the environment sends a value in the middle of a range, here 437 (${mid.result})`);
  const third = check(svcOf("T", "never cli!Err"), `component K for S {
  var a: T = none
  var b: T = none
  on cli?Req(v) {
    if a != none and b != none and a != b and v != a and v != b { send cli!Err } else { send cli!Ok }
    if a == none { a = v } else { if b == none { b = v } }
  }
}`);
  const sent = third.result === "violation" ? third.steps.filter((st) => /sends Req/.test(st.action)).map((st) => st.action.slice(st.action.indexOf("("))) : [];
  line(third.result === "violation" && JSON.stringify(sent) === JSON.stringify(['(v="#1")', '(v="#2")', '(v="#3")']),
    `a third opaque value exists, and a counterexample gives each new value a new name (${sent.join(" ")})`);
  const ordered = check(svcOf("int[1..500]", "never cli!Err"), "component K for S {\n  var n: int[0..2] = 0\n  on cli?Req(v) { if v > 400 { n = n + 1 } send cli!Ok }\n}", { maxStates: 50 });
  line(ordered.result === "inconclusive" && /every value of these int fields/.test(ordered.reason) && /cli\?Req\(v: int\[1\.\.500\], 500 values\)/.test(ordered.reason),
    `an exhausted budget names the int fields sent with every value (${ordered.result === "inconclusive" ? ordered.reason.slice(ordered.reason.lastIndexOf(". ") + 2) : ordered.result})`);
  // 20000 x 20000 argument lists for one message: the search must stop inside that one expansion
  const wide = check(svcOf("int[1..20000], w: int[1..20000]", "never cli!Err"), "component K for S {\n  var n: int[0..1] = 0\n  on cli?Req(v, w) { if v < w { n = 1 } send cli!Ok }\n}", { maxStates: 1000 });
  const statesOf = (r: OracleResult) => (r.result === "error" ? undefined : r.states);
  line(wide.result === "inconclusive" && statesOf(wide) === 1001 && statesOf(ordered) === 51,
    `the budget stops the search in the middle of the successors of one state (${wide.result}, ${statesOf(wide)} states; ${statesOf(ordered)} states)`);
  // The initial state has 100 successors (one per value of v). The state holding Req(1) has 100 more, then the
  // delivery of Req(1) violates p. With a budget of 150 the store passes it inside that state's successors: the
  // violation is still reported, as it is with no budget at all. With 100 the budget runs out in the initial state.
  const edgeSvc = `contract C {
  message Req(v: int[1..100])
  message Err
  queue 2
  protocol { initial Idle  Idle ? Req -> Idle  Idle ! Err -> Idle }
}
service S { provides cli: C  property p: never cli!Err }`;
  const edgeComp = "component K for S {\n  on cli?Req(v) { if v > 0 { send cli!Err } }\n}";
  const free = check(edgeSvc, edgeComp);
  const edge = check(edgeSvc, edgeComp, { maxStates: 150 });
  const early = check(edgeSvc, edgeComp, { maxStates: 100 });
  line(free.result === "violation" && JSON.stringify(edge) === JSON.stringify(free) && JSON.stringify(check(edgeSvc, edgeComp, { maxStates: 150 })) === JSON.stringify(edge) &&
    early.result === "inconclusive" && statesOf(early) === 101,
    `a violation shown by the state whose successors pass the budget is reported, the same as with no budget (${edge.result}, ${statesOf(edge)} states; budget 100: ${early.result})`);
}

console.log("[result shape]");
{
  const e = check(login(""), "component C for LoginService {\n  on cli?Login(c) { send cred!Verify(c) &&");
  line(e.result === "error" && JSON.stringify(Object.keys(e.errors[0])) === JSON.stringify(["phase", "message", "line", "column", "file", "code", "rule", "values", "fix"]) &&
    e.errors[0].phase === "syntax" && e.errors[0].file === "component" && e.errors[0].line === 2,
    `errors carry phase, message, line, column, file, and (item 10) code, rule, values and fix (${JSON.stringify(e.result === "error" ? e.errors[0] : e)})`);
  const t = check(login(""), loginRight.replace("send cli!Refused", "send cli!Nope"));
  line(t.result === "error" && t.errors[0].phase === "type" && t.errors[0].message === "message 'Nope' does not exist in contract 'Session'",
    `type errors have phase 'type' (${t.result === "error" ? t.errors[0].message : t.result})`);
  const p = check(login(""), loginRight);
  line(p.result === "proved" && JSON.stringify(Object.keys(p)) === JSON.stringify(["result", "states", "transitions", "properties", "goals"]),
    `a proof carries result, states, transitions, properties and goals`);
  const pt = check(login(""), loginRight, { timing: true });
  line(pt.result === "proved" && JSON.stringify(Object.keys(pt)) === JSON.stringify(["result", "states", "transitions", "ms", "properties", "goals"]) &&
    typeof pt.ms === "number", `with the timing option, a proof also carries ms`);
  const v = check(login("property p: cli?Login(c) precedes each cred!Verify(c)"), loginKeepsOld);
  const step = v.result === "violation" ? v.steps[v.steps.length - 1] : null;
  line(v.result === "violation" && JSON.stringify(Object.keys(v)) === JSON.stringify(["result", "kind", "detail", "property", "steps", "states"]) &&
    !!step && "step" in step && "action" in step && "variables" in step && "protocol" in step && v.steps[0].action === "initial state",
    `a violation carries kind, detail, property and steps (step, action, events, externals, variables, protocol, in_flight)`);
  const inc = check(login(""), loginCounter, { maxStates: 3000 });
  line(inc.result === "inconclusive" && JSON.stringify(Object.keys(inc)) === JSON.stringify(["result", "reason", "states", "max_states", "code"]) && inc.code === "limit.state_budget",
    `an inconclusive result carries reason, states, max_states and (item 10) its code`);
  const again = [check(login(""), loginRight), check(login("property p: cli?Login(c) precedes each cred!Verify(c)"), loginKeepsOld), check(login(""), loginCounter, { maxStates: 3000 })];
  line(JSON.stringify(again) === JSON.stringify([p, v, inc]), `without the timing option, the same check gives the same result, byte for byte`);
}

console.log("[0.1 words used as names]");
{
  // VIZ 0.1 adds contextual words (docs/design/0.1-language.md, "Keywords and backward compatibility"). The corpus
  // scan found these used as names; each shape found there must keep its meaning, so these programs must keep
  // checking as they do in 0.x.
  const cart = (goal: string) => `
type Qtd = int[0..3]
contract Cart {
  message Add
  message Cancel
  message Close
  message Ok(n: Qtd)
  message Closed(n: Qtd)
  message Cancelled
  protocol {
    initial Open
    Open ? Add    -> Adding
    Adding ! Ok   -> Open
    Open ? Cancel -> Cancelling
    Cancelling ! Cancelled -> Open
    Open ? Close  -> Closing
    Closing ! Closed -> Open
  }
}
service S {
  provides cli: Cart
  ${goal}
}`;
  // `cancel` as a bool variable at statement start and in conditions; `count` as an int variable in an assignment,
  // a comparison and a send argument; `remove` as a goal name.
  const comp = `
component C for S {
  var cancel: bool = false
  var count: Qtd = 0
  on cli?Add {
    if count == 3 { send cli!Ok(count) } else { count = count + 1  send cli!Ok(count) }
  }
  on cli?Cancel {
    cancel = true
    if cancel and not (count == 0) { count = 0 }
    send cli!Cancelled
  }
  on cli?Close { send cli!Closed(count) }
}`;
  const r = check(cart("goal remove: reach cli!Cancelled, cli!Closed"), comp);
  line(r.result === "proved", `'cancel' and 'count' as variables and 'remove' as a goal name check as in 0.x (${show(r)})`);
  // `key` as a component variable, assigned, compared and sent (examples/room-booking).
  const keyComp = `
component C for LoginService {
  var key: Cred = none
  on cli?Login(c) { key = c  send cred!Verify(key) }
  on cred?Match   { if key != none { send cli!LoggedIn } else { send cli!Refused } }
  on cred?NoMatch { key = none  send cli!Refused }
}`;
  const k = check(login(""), keyComp);
  line(k.result === "proved", `'key' as a component variable checks as in 0.x (${show(k)})`);
}

console.log("[line endings]");
{
  // The checker gives the same result for a file with CRLF line endings (Windows) as for the same file with LF.
  const crlf = (t: string) => t.replace(/\r?\n/g, "\r\n");
  const pairs: [string, string, string][] = [
    ["a proof", login(""), loginRight],
    ["a violation", login("property p: cli?Login(c) precedes each cred!Verify(c)"), loginKeepsOld],
    ["a syntax error", login(""), "component C for LoginService {\n  on cli?Login(c) { send cred!Verify(c) &&"],
    ["a type error", login(""), loginRight.replace("send cli!Refused", "send cli!Nope")],
  ];
  for (const [what, svc, comp] of pairs)
    line(JSON.stringify(check(crlf(svc), crlf(comp))) === JSON.stringify(check(svc, comp)),
      `CRLF and LF give the same result, byte for byte: ${what}`);
}

// a mutation that names what its file does not have is refused: its gate would fail by a ReferenceError
{
  const was = "import { a } from \"./a.js\";\nexport function f(b: number): { c: number } { const c = a(b); return { c }; }\n";
  const refused = (from: string, to: string): string => { try { checkNames("m", "f.ts", was, was.replace(from, () => to)); return ""; } catch (e) { return (e as Error).message; } };
  const took = [["a(b)", "Math.max(b, a(1))"], ["a(b)", "[b].map((d) => d + 1)[0]!"], ["return { c }", "return { c: c as unknown as number }"]].map(([x, y]) => refused(x, y)).filter((x) => x);
  line(!took.length && [["a(b)", "a(gone)"], ["return { c }", "return { c, gone }"], ["import { a }", "import { gone as x }"], ["const c = a(b); return { c }", "{ const gone = 1; } return { c: gone }"]].every(([x, y]) => refused(x, y).includes(x === "import { a }" ? "'a'" : "'gone'")),
    `a mutation with a name that is not there is refused, and no other${took.length ? `: ${took[0]}` : ""}`);
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
