// Item 10: every code of the registry is raised by the behavior that prints it. For each code, a small program (or a
// run, a runtime step, a command line) that raises it; the keys of its `values` are the registry's; every certain
// fix (`fix.edit`) applied to the source removes that error; and the codes raised are the whole registry.
//   tsx test/codes-coverage.ts
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CODES, type CodeInfo } from "../src/codes/index.js";
import { check, generate, runComponent } from "../src/check/oracle.js";
import { describe } from "../src/openapi/index.js";
import type { CheckOptions } from "../src/check/explore.js";
import type { RunOptions } from "../src/run/run.js";
import { Runtime, RuntimeError, type RuntimeOptions } from "../src/runtime/index.js";
import { serveHttp } from "../src/runtime/http.js";
import { Engine, RealFS } from "../src/runtime/store/engine/index.js";
import { openComponents } from "../src/runtime/store/folder.js";
import { serviceToData } from "../src/gen/model.js";
import { tzRelease } from "../src/lang/zones.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { MUTATIONS, writeMutantSources } from "./po17-mutants.js";
import * as binding from "../src/runtime/log/bind.js";
import { Host } from "../src/runtime/log/host.js";
import { Folder, REFUSALS, shop } from "./log-services.js";

const t0 = Date.now();
let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => {
  if (ok) passes++; else { failures++; console.log(`  FAIL ${what}`); }
};

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-codes-coverage-"));
const REGISTRY = CODES as Record<string, CodeInfo>;

/** The guards no program reaches have no code, so the registry has none of them (item 10): the registry is exactly
 *  what programs raise. They were, with the reason no program reaches them:
 *  - the date range beyond an exact integer: a date type spans at most the years 0001 to 9999 in units of at least
 *    1 ms (a 0 ms unit fails type.date_range_not_whole_units first), about 3.2e14 units, below 2^53;
 *  - 'at_most … within' with a scope: the parser reads 'within' only after an unscoped 'at_most';
 *  - a map or set that is not a component variable: parameters, keys, loop and aggregate variables cannot hide a
 *    variable (type.name_hidden), and their types are never map or set;
 *  - the initial state: the initial values are constants the typechecker checked, so Semantics.initial never fails;
 *  - checkValue's kind checks (bool, integer, enum, ordered, instant, timeline, duration, date): the interpreter and
 *    the generated code only make values of the declared kind; the host's unchecked values are opaque only
 *    (runtime.not_opaque), and a bad value received is refused before a handler runs (a BadMessage) or, in a trace,
 *    as trace.invalid.
 *  A new code goes in the registry only with a case here that raises it. */
const UNREACHABLE: Record<string, string> = {
  "gen.named_zones": "retired: viz gen takes a program with named zones (item 4, M4)",
  "runtime.named_zones": "retired: the runtime takes a program with named zones (item 4, M4)",
};

const raised = new Set<string>();
let cases = 0;
const keysOf = (v: unknown) => (v && typeof v === "object" ? Object.keys(v).sort() : undefined);
/** One case: `got` must carry `code`, and its `values` the registry's keys. */
function expect(code: string, what: string, got: { code?: unknown; values?: unknown } | undefined, detail = "") {
  cases++;
  if (!(code in REGISTRY)) { line(false, `${code}: not a code of the registry (${what})`); return; }
  const ok = got?.code === code;
  line(ok, `${code}: ${what} gives ${String(got?.code)}${detail ? ` (${detail})` : ""}`);
  if (!ok) return;
  raised.add(code);
  const have = keysOf(got!.values);
  const want = REGISTRY[code].values?.slice().sort();
  line(JSON.stringify(have) === JSON.stringify(want), `${code}: values ${JSON.stringify(have)}, the registry ${JSON.stringify(want)}`);
}

// ---------------------------------------------------------------------------------------------------------------
// programs
const echo = (o: { ping?: string; pong?: string; extra?: string; proto?: string; name?: string } = {}) => `
contract ${o.name ?? "Echo"} {
${o.extra ?? ""}
  message Ping(${o.ping ?? "n: int[0..3]"})
  message Pong(${o.pong ?? "n: int[0..3]"})
  protocol {
    initial I
${o.proto ?? "    I ? Ping -> W\n    W ! Pong -> I"}
  }
}
`;
/** a service with port cli: Echo; `items` inside the service, `decls` before the contracts */
const svc = (items = "", decls = "", contracts = echo(), ports = "  provides cli: Echo") => `${decls}
${contracts}
service S {
${ports}
${items}
}
`;
const HANDLER = "on cli?Ping(n) { send cli!Pong(n) }";
const comp = (body = HANDLER, vars = "", head = "component C for S") => `${head} {
${vars}
  ${body}
}
`;
/** the handler of Ping, with statements before its send */
const h = (stmts: string) => `on cli?Ping(n) {
    ${stmts}
    send cli!Pong(n)
  }`;
const CONV = `
type K = opaque
contract Conv {
  key k: K
  message Open(n: int[0..3])
  message Done
  protocol {
    initial I
    I ? Open -> W
    W ! Done -> E
  }
}
`;
/** a service with a keyed port cli: Conv */
const ksvc = (items = "", ports = "  provides cli: Conv max 2", decls = "") => `${decls}${CONV}
service S {
${ports}
${items}
}
`;
/** the keyed service with a read N */
function KSVC_READ(items: string) { return ksvc(items).replace("  message Done", "  message Done\n  read N: bool"); }
const KHANDLER = "on cli[k]?Open(n) { send cli[k]!Done }";
const TIME = "  time { timer lag 10ms }";
const DAY = "type Day = date 1d in @2026-01-01 .. @2026-12-31 zone +00:00";
/** a day of a named zone, and the release it needs (item 4) */
const PARIS = "type Day = date 1d in @2026-01-01 .. @2026-12-31 zone Europe/Paris";
const TZ = `  tz ${tzRelease()}`;
const HLINE = "type H = timeline";
const STD = fs.readFileSync(path.join(pkgDir, "std", "broker.viz"), "utf8");
const broker = (items: string, ports = "  provides jobs: Deliver max 1") => `${STD}
service S {
${ports}
${items}
}
`;
const BCOMP = "component C for S {\n  on jobs[m]?Job(b) { send jobs[m]!Ack }\n}\n";

// ---------------------------------------------------------------------------------------------------------------
// syntax and type errors: [code, service, component]
type ErrJSON = { phase: string; message: string; line: number; column: number; file?: string; code?: string; values?: Record<string, unknown>; fix?: { text: string; edit?: { line: number; column: number; length: number; text: string } } };
const E: [string, string, string][] = [];
const err = (code: string, s: string, c: string = comp()) => { E.push([code, s, c]); };

// ---- item 9: requests, reads and senders (test/frontend.ts has the rules' variants)
{
  const rr = (clauses: string, proto = "    I ? Ping -> W\n    W ! Pong -> I\n    W ! Busy -> I", port = "provides cli: Echo") =>
    svc(TIME, "", echo({ extra: "  message Busy", proto }).replace(/\n}\s*$/, `\n${clauses}\n}\n`), `  ${port}`);
  const REQ = "  request Ping -> Pong within 1s else Busy";
  const rd = (decl: string, def: string) => [svc("", "type Id = opaque", echo({ extra: decl })), comp(`${def}\n  ${HANDLER}`)] as const;
  const sd = (port: string, allow: string) => svc(`  allow { ${allow} }`, "type R = enum { A, B }\ntype Id = opaque", echo(), `  provides cli: Echo ${port}`);
  err("syntax.request_clause_form", rr("  request Ping -> Pong else Busy"));
  err("syntax.allow_form", sd("from R", "cli?Ping A"));
  err("type.rr_request_clause", rr("  request Pong -> Busy within 1s else Busy"));
  err("type.rr_state_mixed", rr(REQ, "    I ? Ping -> W\n    W ! Pong -> I\n    W ! Busy -> I\n    W ? Ping -> W"));
  err("type.rr_alternation", rr(REQ, "    I ? Ping -> W\n    W ! Pong -> W\n    W ! Busy -> I"));
  err("type.rr_timeout_or_idempotent", rr(`${REQ}\n  idempotent Ping`));
  err("type.rr_port_side", svc("", "", echo(), "  provides cli: Echo serve within 1s"));
  err("type.key_fresh", svc("", "type Id = opaque", echo({ extra: "  key fresh k: Id" }), "  provides cli: Echo max 1"));
  err("type.read_impure", svc(TIME, "", echo({ extra: "  read N: bool" })), comp(`read N = t < now\n  ${HANDLER}`, "  var t: time"));
  err("type.read_type", ...rd("  read N: bool", "read N = 1"));
  err("type.read_definition", ...rd("  read N: bool", ""));
  err("type.read_key", KSVC_READ("  property p: for each k: never cli[k]@N"), comp(`read N = true\n  ${KHANDLER}`));
  err("type.sender_type", sd("from int[0..1]", "cli?Ping by any"));
  err("type.sender_unlisted", sd("from R", ""));
  err("type.sender_value", sd("from Id", "cli?Ping by A"));
  // the component is the client of the contract: viz check takes it and viz gen refuses it, until the runtime runs it
  const g = generate(svc("", "", echo({ extra: "  read N: bool" }), "  requires cli: Echo"), comp("on cli?Pong(n) { }"));
  const o = describe(svc("", "", echo({ extra: "  read N: bool" }), "  requires cli: Echo"), comp("on cli?Pong(n) { }"));
  expect("gen.openapi_not_served", "viz openapi of a component that requires a contract with a read", o.result === "error" ? o.errors[0] : { code: o.result });
  expect("gen.frontend_forms", "viz gen of a component that requires a contract with a read", g.result === "error" ? g.errors[0] : { code: g.result });
}

// ---- syntax
err("syntax.expected_token", svc(), "component C S { }");
err("syntax.expected_name", svc(), "component for S { }");
err("syntax.expected_duration", svc("  time { timer lag 5 }"));
err("syntax.expected_date", svc("", "type D = date 1d in 5 .. @2026-01-01 zone +00:00"));
err("syntax.expected_integer", svc("", "type N = int[a..3]"));
err("syntax.integer_too_large", svc("", "type N = int[0..99999999999999999]"));
err("syntax.duration_too_large", svc("  time { timer lag 999999999999d }"));
err("syntax.date_form", svc("", "type D = date 1d in @2026-1-01 .. @2026-12-31 zone +00:00"));
err("syntax.invalid_date", svc("", "type D = date 1d in @2026-02-30 .. @2026-12-31 zone +00:00"));
err("syntax.unexpected_character", svc(), comp(h("$")));
err("syntax.unexpected_character", svc(), comp(h("if true && true { }"))); // with a certain fix: 'and'
err("syntax.unexpected_character", svc(), comp(h("if true || false { }"))); // with a certain fix: 'or'
// the same fixes where the operator touches its operands: the word must keep the tokens apart
err("syntax.unexpected_character", svc(), comp(h("if true&&true { }")));
err("syntax.unexpected_character", svc(), comp(h("if (true||false) { }")));
err("syntax.bare_enum", svc("", "enum { A }"));
err("syntax.expected_declaration", svc("", "foo"));
err("syntax.map_needs_max", svc(), comp(HANDLER, "  var m: map int[0..3] -> { a: bool }"));
err("syntax.set_needs_max", svc(), comp(HANDLER, "  var s: set int[0..3]"));
err("syntax.max_below_one", svc(), comp(HANDLER, "  var s: set int[0..3] max 0"));
err("syntax.queue_below_one", svc("", "", echo({ extra: "  queue 0" })));
err("syntax.int_needs_range", svc("", "type N = int"));
err("syntax.empty_range", svc("", "type N = int[3..1]"));
err("syntax.timeline_budget_form", svc("", "type H = timeline back 1 2"));
err("syntax.timeline_budget_zero", svc("", "type H = timeline back 0 max 1"));
err("syntax.date_type_form", svc("", "type D = date 1d from @2026-01-01"));
err("syntax.date_needs_zone", svc("", "type D = date 1d in @2026-01-01 .. @2026-12-31"));
err("syntax.offset_form", svc("", "type D = date 1d in @2026-01-01 .. @2026-12-31 zone 00:00"));
err("syntax.zone_name_form", svc(TZ, PARIS.replace("/Paris", "/")));
err("syntax.tz_form", svc("  tz 2026", PARIS));
err("syntax.offset_out_of_range", svc("", "type D = date 1d in @2026-01-01 .. @2026-12-31 zone +15:00"));
err("syntax.empty_window", svc(TIME, "", echo({ ping: "t: time[5s..1s]" })));
err("syntax.duplicate_clause", svc("", "type K = opaque", echo({ extra: "  key k: K\n  key j: K" })));
err("syntax.expected_direction", svc("", "", echo({ proto: "    I Ping -> W\n    W ! Pong -> I" })));
err("syntax.expected_contract_item", svc("", "", echo({ extra: "  foo" })));
err("syntax.missing_initial", svc("", "", "contract Echo {\n  message Ping\n  protocol { I ? Ping -> I }\n}\n"));
err("syntax.expected_outcome", svc("  external ok(): bool\n  property p: never ok() maybe"));
err("syntax.expected_scope_body", svc("  property p: per cli?Ping: respond cli!Pong"));
err("syntax.expected_comparison", svc("  property p: always count(cli?Ping) bound 3 foo"));
err("syntax.always_term", svc("  property p: always foo < 3"));
err("syntax.always_product", svc("  property p: always count(cli?Ping) bound 3 * 2 < 5"));
err("syntax.expected_after_body", svc("  property p: after cli?Ping foo cli!Pong"));
err("syntax.first_needs_each", svc("  property p: first cli?Ping precedes cli!Pong"));
err("syntax.expected_time_lag", svc("  time { lag 5ms }"));
err("syntax.broker_needs_ports", svc("  faults { dead_letter 2 }"));
err("syntax.expected_fault", svc("  faults { foo 1 }"));
err("syntax.expected_service_item", svc("  foo"));
err("syntax.no_functions", svc(), comp("fun f() { }"));
err("syntax.expected_component_item", svc(), comp("foo"));
err("syntax.expected_timer_start", svc(), comp(h("start m[n].t soon")));
err("syntax.expected_in", svc(), comp(h("for x of s { }")));
err("syntax.remove_form", svc(), comp(h("remove n")));
err("syntax.add_form", svc(), comp(h("add n into s")));
err("syntax.bang_not", svc(), comp(h("if !true { }"))); // with a certain fix: 'not '
err("syntax.bang_not", svc(), comp(h("if(!true) { }")));
err("type.timeline_with_time", svc(TIME, HLINE), comp(`${h("if a == none { }")}\n  on T { }`, "  timer T\n  var a: H"));

// ---- types: expressions
const MAPV = "  var m: map int[0..3] -> { a: bool } max 2";
const SETV = "  var s: set int[0..3] max 2";
err("type.needs_bool", svc(), comp(h("if n and true { }")));
err("type.not_needs_bool", svc(), comp(h("if not n { }")));
err("type.condition_not_bool", svc(), comp(h("if n { }")));
err("type.needs_integers", svc(), comp(h("if true < 1 { }")));
err("type.negate_needs_integer", svc(), comp(h("if -true == 1 { }")));
err("type.cannot_compare", svc(), comp(h("if n == true { }")));
err("type.cannot_assign", svc(), comp(h("b = n"), "  var b: bool"));
err("type.cannot_assign_field", svc(), comp(h("m[n].a = n"), MAPV));
err("type.date_literal_needs_date", svc(), comp(h("if @2026-01-01 == @2026-01-02 { }")));
err("type.date_comes_first", svc("", DAY), comp(h("if 1 + d == d { }"), "  var d: Day"));
err("type.date_types_differ", svc("", `${DAY}\ntype Day2 = date 1d in @2026-01-01 .. @2026-12-31 zone +01:00`), comp(h("if d - e == 1 { }"), "  var d: Day\n  var e: Day2"));
err("type.duration_not_whole_units", svc("", DAY), comp(h("if d + 5s == d { }"), "  var d: Day"));
err("type.date_offset_type", svc("", DAY), comp(h("if d + true == d { }"), "  var d: Day"));
err("type.date_none_equality_only", svc("", DAY), comp(h("if d < none { }"), "  var d: Day"));
err("type.date_operator", svc("", DAY), comp(h("if d * 2 == 1 { }"), "  var d: Day"));
err("type.date_not_on_boundary", svc("", DAY), comp(h("if d == @2026-01-01T05:00 { }"), "  var d: Day"));
err("type.date_out_of_range", svc("", DAY), comp(h("d = @2030-01-01"), "  var d: Day"));
err("type.time_arithmetic", svc(TIME), comp(h("if 5s * 2 == 5s { }")));
err("type.timeline_offset", svc("", HLINE), comp(h("if 1 + a == a { }"), "  var a: H"));
err("type.timeline_one_offset", svc("", HLINE), comp(h("if a + 1 + 1 == a { }"), "  var a: H"));
err("type.timeline_offset_form", svc("", HLINE), comp(h("if a + (1 + 1) == a { }"), "  var a: H"));
err("type.timeline_offset_form", svc("", HLINE), comp(h("if a + -1 == a { }"), "  var a: H"));
err("type.timeline_offset_form", svc("", HLINE), comp(h("a = now(H) - -n"), "  var a: H"));
err("type.instant_offset", svc(TIME), comp(h("if t + 1 == t { }"), "  var t: time"));
err("type.instant_one_offset", svc(TIME), comp(h("if t + 5s + 5s == t { }"), "  var t: time"));
err("type.duration_needs_instant", svc(TIME), comp(h("if 5s + 1 == 1 { }")));
err("type.none_stored_only", svc(TIME), comp(h("if now == none { }")));
err("type.duration_equality_only", svc(TIME), comp(h("if 5s < 5s { }")));
err("type.new_compared", svc("", "type Id = opaque"), comp(h("if new == o { }"), "  var o: Id"));
err("type.external_not_called", svc("  external ok(): bool"), comp(h("if ok { }")));
err("type.unknown_name", svc(), comp(h("if zz { }")));
err("type.unknown_external", svc(), comp(h("if nope() { }")));
err("type.external_argument_count", svc("  external ok(x: int[0..3]): bool"), comp(h("if ok() { }")));
err("type.external_argument_type", svc("  external ok(x: int[0..3]): bool"), comp(h("if ok(true) { }")));
err("type.sum_needs_integers", svc(), comp(h("if (sum x in s: true) == 1 { }"), SETV));
err("type.now_argument", svc(), comp(h("if now(Foo) == now(Foo) { }")));
err("type.calendar_argument_count", svc("", DAY), comp(h("d = add_months(d)"), "  var d: Day"));
err("type.calendar_needs_date", svc(), comp(h("if weekday(1) == 1 { }")));
err("type.calendar_unit", svc("", "type W = date 2d in @2026-01-01 .. @2026-01-31 zone +00:00"), comp(h("if weekday(w) == 1 { }"), "  var w: W"));
err("type.add_months_needs_integer", svc("", DAY), comp(h("d = add_months(d, true)"), "  var d: Day"));
err("type.arith_argument_count", svc(), comp(h("x = min(1)"), "  var x: int[0..3]"));
err("type.round_div_mode", svc(), comp(h("x = round_div(1, 2, foo)"), "  var x: int[0..3]"));
err("type.arith_needs_integers", svc(), comp(h("x = abs(true)"), "  var x: int[0..3]"));

// ---- types: declarations of types
err("type.duplicate_enum_value", svc("", "type Col = enum { A, A }"));
err("type.enum_value_not_unique", svc("", "type C1 = enum { A, B }\ntype C2 = enum { B, C }"));
err("type.collection_not_variable", svc("", "type M = set int[0..3] max 2"));
err("type.window_not_field", svc("", `${HLINE}\ntype W = H[0..5]`));
err("type.window_needs_date_or_timeline", svc("", "type N = int[0..3]\ntype W = N[1..2]"));
err("type.unknown_type", svc(), comp(HANDLER, "  var x: Foo"));
err("type.zone_needs_tz", svc("", PARIS));
err("type.tz_release", svc("  tz 1999a", PARIS));
err("type.unknown_zone", svc(TZ, PARIS.replace("Paris", "Lutetia")));
err("type.date_range_empty", svc(TZ, "type D = date 1h in @2027-03-28T02:00 .. @2027-03-28T02:00 zone Europe/Paris"));
err("type.empty_date_range", svc("", "type D = date 1d in @2026-02-01 .. @2026-01-01 zone +00:00"));
err("type.date_range_not_whole_units", svc("", "type D = date 2d in @2026-01-01 .. @2026-01-02 zone +00:00"));
err("type.date_first_not_on_boundary", svc("", "type D = date 1h in @2026-01-01T00:30 .. @2026-01-01T05:30 zone +00:00"));
err("type.date_first_not_midnight", svc("", "type D = date 2d in @2026-01-01T05:00 .. @2026-01-05T05:00 zone +00:00"));
err("type.duplicate_duration", svc("", "type T = duration { 1s, 1s }"));
err("type.component_file_declaration", svc(), `contract X {\n  message A\n  protocol { initial I  I ? A -> I }\n}\n${comp()}`);
err("type.duplicate_type", svc("", "type Id = opaque"), `type Id = bool\n${comp()}`);
err("type.type_alias", svc("", "type A = opaque\ntype B = A"));
err("type.reserved_type_name", svc("", "type ordered = opaque"));

// ---- types: contracts
err("type.duplicate_contract", svc("", "", echo() + echo()));
err("type.duplicate_message", svc("", "", echo({ extra: "  message Ping" })));
err("type.duplicate_field", svc("", "", echo({ ping: "n: int[0..3], n: int[0..3]" })));
err("type.instant_field_needs_window", svc(TIME, "", echo({ ping: "t: time" })));
err("type.timeline_field_needs_window", svc("", HLINE, echo({ ping: "a: H" })));
err("type.undeclared_message", svc("", "", echo({ proto: "    I ? Ping -> W\n    W ! Pong -> I\n    I ? Nope -> I" })));
err("type.message_direction_conflict", svc("", "", echo({ proto: "    I ? Ping -> W\n    W ! Ping -> I\n    W ! Pong -> I" })));
err("type.timeout_needs_key", svc(TIME, "", echo({ proto: "    I ? Ping -> W\n    W after 5s ! Pong -> E" })));
err("type.timeout_message_fields", svc(TIME, "type K = opaque", echo({ extra: "  key k: K", proto: "    I ? Ping -> W\n    W after 5s ! Pong -> E" }), "  provides cli: Echo max 2"));
err("type.duplicate_timeout", ksvc(TIME, "  provides cli: Conv max 2", "").replace("W ! Done -> E", "W after 5s ! Done -> E\n    W after 6s ! Done -> E"));
err("type.duplicate_transition", svc("", "", echo({ proto: "    I ? Ping -> W\n    I ? Ping -> I\n    W ! Pong -> I" })));
err("type.message_unused", svc("", "", echo({ extra: "  message Extra" })));
err("type.duplicate_idempotent", svc("", "", echo({ extra: "  idempotent Ping, Ping" })));
err("type.idempotent_on_sent", svc("", "", echo({ extra: "  idempotent Pong" })));
err("type.timeout_not_final", ksvc(TIME).replace("W ! Done -> E", "W after 5s ! Done -> I"));
err("type.key_window", svc("", DAY, echo({ extra: "  key k: Day[0..3]" })));
err("type.key_not_opaque", svc("", "", echo({ extra: "  key k: int[0..3]" })));
err("type.key_named_as_message", svc("", "type K = opaque", echo({ extra: "  key Ping: K" })));

// ---- types: the service
err("type.service_count", echo(), comp());
err("type.unknown_contract", svc("", "", echo(), "  provides cli: Nope"));
err("type.duplicate_port", svc("", "", echo(), "  provides cli: Echo\n  provides cli: Echo"));
err("type.idempotent_on_provides", svc("", "", echo({ extra: "  idempotent Ping" })));
err("type.max_needs_key", svc("", "", echo(), "  provides cli: Echo max 2"));
err("type.dedup_on_requires", svc("", "", echo(), "  provides cli: Echo\n  requires out: Echo dedup"));
err("type.window_on_sent_field", svc("", DAY, echo({ pong: "d: Day[0..3]" })));
err("type.timeline_on_sent_field", svc("", HLINE, echo({ pong: "a: H[0..3]" })));
err("type.duplicate_external", svc("  external ok(): bool\n  external ok(): bool"));
err("type.external_instant_param", svc(`${TIME}\n  external ok(t: time): bool`));
err("type.external_timeline_param", svc("  external ok(a: H): bool", HLINE));
err("type.outcome_bind_count", svc("  external ok(x: int[0..3]): bool\n  property p: never ok() is true"));
err("type.unknown_port", svc("  property p: never foo?Ping"));
err("type.dead_letter_event_needs_fault", svc("  property p: never cli~DeadLetter"));
err("type.unknown_runtime_event", svc("  property p: never cli~Lost"));
err("type.refused_needs_max", svc("  property p: never cli~Refused"));
err("type.refused_has_no_fields", ksvc("  property p: never cli~Refused(x)"));
err("type.message_not_in_contract", svc("  property p: never cli?Nope"));
err("type.event_direction", svc("  property p: never cli!Ping"));
err("type.event_bind_count", svc("  property p: cli?Ping(a, b) precedes each cli!Pong(a)"));
err("type.outcome_bind_type", svc("  external ok(d: Day): bool\n  property p: never ok(x) is true", DAY));
err("type.bind_instant", svc(`${TIME}\n  property p: cli?Ping(t) precedes each cli!Pong`, "", echo({ ping: "t: time[0ms..5s]" })));
err("type.bind_timeline", svc("  property p: cli?Ping(a) precedes each cli!Pong", HLINE, echo({ ping: "a: H[0..3]" })));
err("type.duplicate_bind", svc("  external ok(x: int[0..3], y: int[0..3]): bool\n  property p: ok(a, a) is true precedes each cli!Pong"));
err("type.binding_not_allowed", svc("  property p: never cli?Ping(x)"));
err("type.alternatives_bind_differ", svc("  property p: cli?Ping(x) or cli?Ping(_) precedes each cli!Pong"));
err("type.duplicate_param", svc("  external ok(x: int[0..3], x: int[0..3]): bool"));
err("type.bind_types_differ", svc("  property p: cli?Ping(x) precedes each cli!Pong(x)", "type Col = enum { Red, Green }", echo({ pong: "c: Col" })));
err("type.name_not_bound", svc("  property p: cli?Ping(x) precedes each cli!Pong(y)"));
err("type.duplicate_property", svc("  property p: never cli?Ping\n  property p: never cli?Ping"));
err("type.within_needs_each", svc(`${TIME}\n  property p: cli?Ping precedes cli!Pong within 5s`));
err("type.first_within", svc(`${TIME}\n  property p: first cli?Ping precedes each cli!Pong within 5s`));
err("type.at_most_zero_within", svc(`${TIME}\n  property p: at_most 0 cli!Pong within 5s`));
err("type.count_takes_no_value", svc("  property p: always count(cli?Ping(x): x) bound 3 <= 2"));
err("type.amount_needs_value", svc("  property p: always sum(cli?Ping(x)) bound 3 <= 2"));
err("type.amount_value_not_bound", svc("  property p: always sum(cli?Ping(x): y) bound 3 <= 2"));
err("type.amount_needs_integer", svc("  property p: always sum(cli!Pong(c): c) bound 3 <= 2", "type Col = enum { Red, Green }", echo({ pong: "c: Col" })));
err("type.amount_needs_bound", svc("  property p: always count(cli?Ping) <= 2"));
err("type.negative_bound", svc("  property p: always count(cli?Ping) bound -1 <= 2"));
err("type.for_each_key_name", ksvc("  property p: for each k: never cli[j]?Open"));
err("type.key_needs_for_each", ksvc("  property p: never cli[k]?Open"));
err("type.key_hidden", ksvc("  property p: for each k: never bank[k]!Ping", "  provides cli: Conv max 2\n  requires bank: Bank", echo({ name: "Bank", extra: "  key exchange" })));
err("type.contract_has_no_key", svc("  property p: for each k: never cli[k]?Ping"));
err("type.for_each_key_types", ksvc("  property p: for each k: never cli[k]?Open or two[k]?Open", "  provides cli: Conv max 2\n  provides two: Conv2 max 2",
  CONV.replace("type K = opaque", "type K2 = opaque").replace("contract Conv", "contract Conv2").replace("key k: K", "key k: K2")));
err("type.for_each_unused", ksvc("  property p: for each k: never cli?Open"));
err("type.goal_outcome", svc("  external ok(): bool\n  goal g: reach ok() is true"));
err("type.goal_key", ksvc("  goal g: reach cli[k]!Done"));
err("type.negative_fault_budget", svc("  faults { loss -1 on cli }"));
err("type.dead_letter_below_one", broker("  faults { dead_letter 0 on jobs }"));
err("type.dead_letter_needs_redeliver", broker("  faults { dead_letter 1 on jobs }"));
err("type.broker_port_not_provided", broker("  faults { redeliver on out }", "  provides jobs: Deliver max 1\n  requires out: Publish max 1"));
err("type.broker_port_needs_key", svc("  faults { redeliver on cli }"));
err("type.broker_port_needs_message", ksvc("  faults { redeliver on cli }"));
err("type.broker_second_message", broker("  faults { dead_letter 2 on jobs }").replace(/Ready +\? Job +-> Working/, "$&\n    Working ? Job -> Working"));
err("type.duplicate_broker_fault", broker("  faults { redeliver on jobs, redeliver on jobs }"));
err("type.log_excludes", broker("  faults { log on jobs, dead_letter 2 on jobs }"));
err("type.log_truncated", broker("  faults { log on jobs }").replace("  message Job(b: Body)", "$&\n  message Truncated(n: int[0..1])").replace(/Ready +\? Job +-> Working/, "$&\n    Ready ? Truncated -> Working"));
err("type.log_window", broker("  time { timer lag 1s }\n  faults { log on jobs }").replace("  message Job(b: Body)", "  message Job(b: Body, by: time[0s..1h])"));
err("type.log_append_contract", broker("  faults { log on out }", "  provides jobs: Deliver max 1\n  requires out: Publish max 1"));
err("type.duplicate_fault_port", svc("  faults { loss 1 on cli, cli }"));
err("type.reorder_on_order_none", svc("  faults { reorder 1 on cli }", "", echo({ extra: "  order none" })));
err("type.duplicate_fault_budget", svc("  faults { loss 1 on cli, loss 1 on cli }"));
err("type.needs_lag", svc("  property p: cli?Ping precedes each cli!Pong within 5s"));

// ---- types: the component
err("type.component_count", svc(), "type X = opaque\n");
err("type.wrong_service", svc(), comp(HANDLER, "", "component C for T"));
err("type.per_key_not_opaque", ksvc(), comp("on cli?Open(n) { send cli!Done }", "", "component C for S per k: int[0..3]"));
err("type.name_is_external", svc("  external ok(): bool"), comp(HANDLER, "  var ok: bool"));
err("type.per_port_key", svc("", "type Id = opaque"), comp(HANDLER, "", "component C for S per k: Id"));
err("type.keyed_port_needs_max", ksvc("", "  provides cli: Conv"), comp(KHANDLER));
err("type.for_each_per_instance", ksvc("  property p: for each j: never cli[j]?Open", "  provides cli: Conv"), comp("on cli?Open(n) { send cli!Done }", "", "component C for S per k: K"));
err("type.collection_key_type", svc(), comp(HANDLER, "  var s: set bool max 2"));
err("type.reserved_field_name", svc(), comp(HANDLER, "  var m: map int[0..3] -> { __proto__: bool } max 2"));
err("type.reserved_name", svc(), comp(HANDLER, "  var __proto__: bool"));
err("type.reserved_name", svc("", "type E = enum { a, __proto__ }"), comp());
err("type.reserved_name", broker("", "  provides loc: Deliver max 1"), BCOMP.replaceAll("jobs", "loc"));
err("type.reserved_name", broker("", "  provides portByName: Deliver max 1"), BCOMP.replaceAll("jobs", "portByName"));
err("type.reserved_name", svc("", "", echo(), "  provides __proto__: Echo"), comp("on __proto__?Ping(n) { send __proto__!Pong(n) }"));
err("type.map_field_timeline", svc("", HLINE), comp(HANDLER, "  var m: map int[0..3] -> { a: H } max 2"));
err("type.time_window_not_field", svc(TIME), comp(HANDLER, "  var t: time[0ms..5s]"));
err("type.duplicate_name", svc(TIME), comp(`${HANDLER}\n  on T { }`, "  timer T\n  timer T"));
err("type.timer_is_port", svc(TIME), comp(HANDLER, "  timer cli"));
err("type.name_is_instance_key", ksvc("", "  provides cli: Conv"), comp("on cli?Open(n) { send cli!Done }", "  var k: bool", "component C for S per k: K"));
err("type.duplicate_variable", svc(), comp(HANDLER, "  var x: bool\n  var x: bool"));
err("type.collection_initial_value", svc(), comp(HANDLER, "  var s: set int[0..3] max 2 = 1"));
err("type.initial_out_of_range", svc(), comp(HANDLER, "  var x: int[0..3] = 5"));
err("type.initial_not_constant", svc(), comp(HANDLER, "  var x: int[0..3] = true"));
err("type.timer_handler_not_map", svc(TIME), comp(`${HANDLER}\n  on x[k].t { }`, "  var x: bool"));
err("type.no_entry_timer", svc(TIME), comp(`${HANDLER}\n  on m[k].t { }`, MAPV));
err("type.duplicate_handler", svc(), comp(`${HANDLER}\n  ${HANDLER}`));
err("type.name_hidden", svc(), comp(HANDLER, "  var n: bool"));
err("type.timer_handler_on_port", svc(TIME), comp(`${HANDLER}\n  on cli { }`));
err("type.unknown_timer", svc(TIME), comp(`${HANDLER}\n  on T { }`));
err("type.handler_on_sent_message", svc(), comp(`${HANDLER}\n  on cli?Pong(n) { }`));
err("type.handler_param_count", svc(), comp("on cli?Ping { }"));
err("type.instance_keyed_port", ksvc("", "  provides cli: Conv"), comp("on cli[j]?Open(n) { send cli!Done }", "", "component C for S per k: K"));
err("type.timer_without_handler", svc(TIME), comp(HANDLER, "  timer T"));
err("type.entry_timer_without_handler", svc(TIME), comp(HANDLER, "  var m: map int[0..3] -> { t: timer } max 2"));
err("type.date_ranges_disjoint", svc("", `${DAY}\ntype Later = date 1d in @2028-01-01 .. @2028-12-31 zone +00:00`), comp(h("a = now(Day)  b = now(Later)"), "  var a: Day\n  var b: Later"));
err("type.assign_parameter", svc(), comp(h("n = 1")));
err("type.assign_fixed", ksvc(), comp("on cli[k]?Open(n) { k = k  send cli[k]!Done }"));
err("type.unknown_variable", svc(), comp(h("zz = 1")));
err("type.assign_collection", svc(), comp(h("s = 1"), SETV));
err("type.instant_form", svc(TIME), comp(h("u = t + 5s"), "  var t: time\n  var u: time"));
err("type.timeline_value_form", svc("", HLINE), comp(h("b = a + 1"), "  var a: H\n  var b: H"));
err("type.send_received_message", svc(), comp("on cli?Ping(n) { send cli!Ping(n) }"));
err("type.send_arg_count", svc(), comp("on cli?Ping(n) { send cli!Pong }"));
err("type.key_type", ksvc(), comp("on cli[k]?Open(n) { send cli[n]!Done }"));
err("type.send_needs_key", ksvc(), comp("on cli[k]?Open(n) { send cli!Done }"));
err("type.send_instant", svc(TIME, "", echo({ pong: "t: time[0ms..5s]" })), comp("on cli?Ping(n) { send cli!Pong(now) }"));
err("type.field_type", svc(), comp("on cli?Ping(n) { send cli!Pong(true) }"));
err("type.timer_after_duration", svc(TIME), comp(`${h("start T after 5")}\n  on T { }`, "  timer T"));
err("type.entry_timer_at_date", svc(TIME, DAY), comp(`${h("start m[n].t at d")}\n  on m[k].t { }`, "  var m: map int[0..3] -> { t: timer } max 2\n  var d: Day"));
err("type.timer_at_type", svc(TIME), comp(`${h("start T at 5")}\n  on T { }`, "  timer T"));
err("type.timer_at_form", svc(TIME), comp(`${h("start T at t + 5s")}\n  on T { }`, "  timer T\n  var t: time"));
err("type.timer_at_date_literal", svc(TIME), comp(`${h("start T at @2026-01-01")}\n  on T { }`, "  timer T"));
err("type.field_given_twice", svc(), comp(h("m[n] = { a: true, a: false }"), MAPV));
err("type.entry_field_type", svc(), comp(h("m[n] = { a: 1 }"), MAPV));
err("type.entry_missing_fields", svc(), comp(h("m[n] = { a: true }"), "  var m: map int[0..3] -> { a: bool, b: bool } max 2"));
err("type.add_to_map", svc(), comp(h("add n to m"), MAPV));
err("type.not_a_collection", svc(), comp(h("add n to x"), "  var x: bool"));
err("type.set_not_map", svc(), comp(h("s[n].a = true"), SETV));
err("type.entry_timer_as_value", svc(TIME), comp(`${h("m[n].t = true")}\n  on m[k].t { }`, "  var m: map int[0..3] -> { t: timer } max 2"));
err("type.no_entry_field", svc(), comp(h("m[n].zz = true"), MAPV));
err("type.new_as_key", svc("", "type Id = opaque"), comp(h("add new to s"), "  var s: set Id max 2"));
err("type.collection_key_mismatch", svc(), comp(h("add true to s"), SETV));
err("type.collection_as_value", svc(), comp(h("if s == 1 { }"), SETV));

const fixesApplied: string[] = [];
const applyEdit = (src: string, e: { line: number; column: number; length: number; text: string }) => {
  const ls = src.split("\n");
  const l = ls[e.line - 1];
  ls[e.line - 1] = l.slice(0, e.column - 1) + e.text + l.slice(e.column - 1 + e.length);
  return ls.join("\n");
};
console.log(`[syntax and type errors: ${E.length} programs]`);
for (const [code, s, c] of E) {
  const r = check(s, c);
  const e = (r.result === "error" ? r.errors[0] : undefined) as ErrJSON | undefined;
  expect(code, "check", e, e ? `${e.file}:${e.line}:${e.column} ${e.message}` : r.result);
  if (code.startsWith("syntax.") || code.startsWith("type.")) line(!e || e.phase === code.split(".")[0], `${code}: phase ${e?.phase}`);
  const edit = e?.fix?.edit;
  if (e && edit) {
    // the certain fix (design 2.2): applied to its file, the error is gone from that place
    const s2 = e.file === "service" ? applyEdit(s, edit) : s, c2 = e.file === "service" ? c : applyEdit(c, edit);
    const r2 = check(s2, c2);
    // the fixtures are valid but for the one operator: after the edit the program checks, with no error at all
    line(r2.result !== "error", `${code}: the fix ${JSON.stringify(edit.text)} applied, the program checks (${r2.result === "error" ? (r2.errors[0] as ErrJSON).message : r2.result})`);
    fixesApplied.push(`${code} (${JSON.stringify(edit.text)})`);
  }
}
// '!' as the operand of a comparison: 'not' would need parentheses there, so the fix is the text alone, no edit
{
  const r = check(svc(), comp(h("if true == !false { }")));
  const e = (r.result === "error" ? r.errors[0] : undefined) as ErrJSON | undefined;
  line(e?.code === "syntax.bang_not" && !!e.fix && e.fix.edit === undefined, `'== !x': syntax.bang_not with a fix text and no edit (${JSON.stringify(e?.fix)})`);
}
// '&&' between the events of a property: 'and' is no event set, so the fix is the text alone; '||' there takes the edit
{
  const r = check(svc("  property p: never cli?Ping && cli?Ping"), comp());
  const e = (r.result === "error" ? r.errors[0] : undefined) as ErrJSON | undefined;
  line(e?.code === "syntax.unexpected_character" && !!e.fix && e.fix.edit === undefined, `'never a && b': a fix text and no edit (${JSON.stringify(e?.fix)})`);
  const r2 = check(svc("  property p: never cli?Ping || cli?Ping"), comp());
  const e2 = (r2.result === "error" ? r2.errors[0] : undefined) as ErrJSON | undefined;
  line(e2?.fix?.edit?.text === "or", `'never a || b': the edit 'or' (${JSON.stringify(e2?.fix)})`);
  // many '&&': each edit is checked with one parse of the edited program, not a chain of them (no deep recursion)
  const many = Array.from({ length: 5000 }, () => "true").join(" && ");
  const t0 = Date.now();
  const r3 = check(svc(), comp(h(`if ${many} { }`)));
  const e3 = (r3.result === "error" ? r3.errors[0] : undefined) as ErrJSON | undefined;
  line(e3?.fix?.edit?.text === "and" && Date.now() - t0 < 10_000, `5,000 '&&': the first keeps its edit 'and', in ~${Date.now() - t0} ms`);
}
// a program outside engine E4, with --engine bdd (test/e4.ts)
{
  const r = check(svc("", "type Rank = ordered", echo({ ping: "i: Rank" })), comp("on cli?Ping(i) { send cli!Pong(1) }"), { engine: "bdd" });
  expect("type.outside_e4", "check --engine bdd", (r.result === "error" ? r.errors[0] : { code: r.result }) as ErrJSON);
}
// the same errors from generate as from check
{
  const { generate } = await import("../src/check/oracle.js");
  const [code, s, c] = E.find(([k]) => k === "type.cannot_assign")!;
  const g = generate(s, c);
  line(g.result === "error" && (g.errors[0] as ErrJSON).code === code, `generate gives the code of check: ${g.result === "error" ? (g.errors[0] as ErrJSON).code : g.result}`);
}

// ---------------------------------------------------------------------------------------------------------------
console.log("[runtime errors in check: a runtime_error violation]");
type V = { result: string; kind?: string; code?: unknown; values?: unknown; detail?: string; message?: string; reason?: string };
const viol = (code: string, s: string, c: string, opts: CheckOptions = {}) => {
  const r = check(s, c, opts) as V;
  expect(code, "check", r.result === "violation" && r.kind === "runtime_error" ? r : { code: `${r.result}${r.kind ? "/" + r.kind : ""}` }, r.detail ?? (r.result === "error" ? JSON.stringify((r as unknown as { errors: ErrJSON[] }).errors[0].message) : ""));
};
viol("runtime.out_of_range", svc(), comp(h("x = n"), "  var x: int[0..1]"));
viol("runtime.none_sent", svc("", "type Id = opaque", echo({ pong: "i: Id" })), comp("on cli?Ping(n) { send cli!Pong(o) }", "  var o: Id"));
viol("runtime.key_none", svc("", "type Id = opaque"), comp(h("add o to s"), "  var o: Id\n  var s: set Id max 2"));
viol("runtime.missing_entry", svc(), comp(h("if m[n].a { }"), MAPV));
viol("runtime.capacity_exceeded", svc(), comp(h("add n to s"), "  var s: set int[0..3] max 1"));
viol("runtime.ordered_none", svc("", "type T = ordered", echo({ ping: "t: T" })), comp("on cli?Ping(t) { if last < t { } send cli!Pong(1) }", "  var last: T"));
viol("runtime.division_by_zero", svc(), comp(h("x = 3 / n"), "  var x: int[0..3]"));
viol("runtime.beyond_exact", svc("  external ok(x: int[0..3]): bool"), comp(h("if ok(big * big) { }"), "  var big: int[0..9007199254740991] = 9007199254740991"));
viol("runtime.date_none", svc("", DAY), comp(h("if d < d { }"), "  var d: Day"));
viol("runtime.months_out_of_range", svc("", "type Y = date 1d in @9999-01-01 .. @9999-12-31 zone +00:00"), comp(h("d = @9999-12-01  d = add_months(d, 1)"), "  var d: Y"));
viol("runtime.calendar_out_of_range", svc("", DAY), comp(h("d = @2026-01-01  if month_start(d + 100000000) > d { }"), "  var d: Day"));
viol("runtime.instant_none", svc(TIME), comp(`${h("start T at t")}\n  on T { }`, "  timer T\n  var t: time"));
viol("runtime.date_out_of_range", svc("", DAY), comp(h("d = @2026-12-01  d = d + 60"), "  var d: Day"));
viol("runtime.timeline_none", svc("", HLINE), comp(h("if a < now(H) { }"), "  var a: H"));

// ---------------------------------------------------------------------------------------------------------------
console.log("[runtime errors in the runtime: the code viz gen writes, with the host's adapters]");
{
  const dir = path.join(tmp, "gen");
  let k = 0;
  const step = async (code: string, s: string, c: string, opts: RuntimeOptions) => {
    const g = await loadGenerated(load(s, c), dir, `case${++k}`);
    const seen: unknown[] = [];
    const rt = new Runtime(g, { ...opts, onViolation: (_e, v) => { seen.push(v); } });
    const d = rt.receive("e", "cli", "Ping", [1]);
    const v = d.violation;
    expect(code, "Runtime.receive", d.outcome === "violation" && v?.kind === "runtime_error" ? v : { code: `${d.outcome}/${v?.kind}` }, v?.message);
    line(seen.length === 1 && (seen[0] as { code?: string }).code === code, `${code}: onViolation gets the same code`);
  };
  // an error the generated code itself throws (a well-typed program): the same code as in the checker
  await step("runtime.out_of_range", svc(), comp(h("x = n"), "  var x: int[0..0]"), {});
  const ext = svc("  external ok(x: int[0..3]): bool");
  const calls = comp(h("if ok(n) { }"));
  await step("runtime.no_adapter", ext, calls, {});
  await step("runtime.adapter_not_boolean", ext, calls, { externals: { ok: () => 1 as unknown as boolean } });
  let flip = false;
  await step("runtime.impure_answer", svc("  external pure ok(x: int[0..3]): bool"), calls, { checkPure: true, externals: { ok: () => (flip = !flip) } });
  // a value of `new` from the host that is not an opaque value
  // a none compared, in the generated code: a timeline value and an instant keep their own codes (one helper, x.ref)
  await step("runtime.timeline_none", svc("", HLINE), comp(h("if a < now(H) { }"), "  var a: H"), { counters: { H: () => 5 } });
  await step("runtime.instant_none", svc(TIME), comp(`${h("start T at t")}\n  on T { }`, "  timer T\n  var t: time"), { clock: () => 0 });
  await step("runtime.not_opaque", svc("", "type Id = opaque", echo({ pong: "i: Id" })), comp("on cli?Ping(n) { send cli!Pong(new) }"), { fresh: () => "plain" });
  await step("runtime.new_not_fresh", svc("", "type Id = opaque", echo({ pong: "i: Id, j: Id" })), comp("on cli?Ping(n) { send cli!Pong(new, new) }"), { fresh: () => "#same" });
  // PO17, Q6: a module of another version, or one that records none, is refused when the runtime is made
  {
    const g = await loadGenerated(load(svc(), comp(h("x = n"), "  var x: int[0..3]")), dir, `case${++k}`);
    const made = (m: unknown) => { try { new Runtime(m as typeof g); return undefined; } catch (e) { return e instanceof RuntimeError ? { code: e.code, values: e.coded?.values } : { code: String(e) }; } };
    line(made(g) === undefined, "runtime.module_version: a module of this version is taken");
    expect("runtime.module_version", "new Runtime of a module of another version", made({ ...g, version: "0.0.1" }));
    expect("runtime.module_version", "new Runtime of a module without a version", made({ service: g.service, component: g.component }));
  }
  // item 9: a component that is the client of a contract with these forms is refused when the runtime is made, until M3
  // (viz gen refuses it too, so its service is put in another module's place)
  {
    const g = await loadGenerated(load(svc(), comp()), dir, `case${++k}`);
    const service = serviceToData(load(svc("", "", echo({ extra: "  read N: bool" }), "  requires cli: Echo"), comp("on cli?Pong(n) { }")).service);
    let got: unknown;
    try { new Runtime({ ...g, service } as typeof g); } catch (e) { got = e; }
    expect("runtime.frontend_forms", "new Runtime of a component that requires a contract with a read", got instanceof RuntimeError ? { code: got.code, values: got.coded?.values } : { code: String(got) });
  }
  // item 9: a sender that allow does not list, and an id that is another request's
  {
    const clause = echo({ extra: "  message Busy\n  request Ping -> Pong within 1s else Busy", proto: "    I ? Ping -> W\n    W ! Pong -> I\n    W ! Busy -> I" });
    const g = await loadGenerated(load(svc("  time { timer lag 0ms }\n  allow { cli?Ping by A }", "type R = enum { A, B }", clause, "  provides cli: Echo from R"), comp()), dir, `case${++k}`);
    const rt = new Runtime(g, { onBreach: () => {} });
    let got: unknown;
    try { rt.receive("e", "cli", "Ping", [1], { id: "r", sender: "B" }); } catch (e) { got = e; }
    expect("runtime.sender_refused", "a request by a sender that allow does not list", got instanceof RuntimeError ? { code: got.code, values: got.coded?.values } : { code: String(got) });
    rt.receive("e", "cli", "Ping", [1], { id: "r", sender: "A" });
    const one = await loadGenerated(load("type Id = opaque\ncontract K { key c: Id  message Hi  protocol { initial I  I ? Hi -> I } }\nservice S { provides cli: K }", "component X for S per id: Id { on cli?Hi { } }"), dir, `case${++k}`), two = new Runtime(one, {});
    two.receive("a", "cli", "Hi", []);
    try { got = two.receive("#a", "cli", "Hi", []); } catch (e) { got = e; }
    expect("runtime.instance_key_taken", "a second name of an instance's key", got instanceof RuntimeError ? { code: got.code, values: got.coded?.values } : { code: String(got) });
    expect("runtime.id_reuse", "a request with the id of another", { code: String(rt.receive("e", "cli", "Ping", [2], { id: "r", sender: "A" }).code) });
  }
  // and serveHttp: a program with request clauses at the start, and its answers before the instance
  {
    const clause = echo({ extra: "  message Busy\n  request Ping -> Pong within 1s else Busy", proto: "    I ? Ping -> W\n    W ! Pong -> I\n    W ! Busy -> I" });
    const rr = await loadGenerated(load(svc("  time { timer lag 0ms }", "", clause), comp()), dir, `case${++k}`);
    let got: unknown;
    try { await (await serveHttp(rr, {}, { peers: {} })).close(); } catch (e) { got = e; }
    expect("runtime.rr_needs_durable", "serveHttp of a program with request clauses", got instanceof RuntimeError ? { code: got.code, values: got.coded?.values } : { code: String(got) });
    const appends = await loadGenerated(load("type K = opaque\ncontract In { key k: K  message Do  queue 1  protocol { initial I  I ? Do -> I } }\ncontract Out { key k: K  message Put  queue 1  protocol { initial I  I ? Put -> I } }\nservice S {\n  provides in: In max 1\n  requires out: Out\n  faults { log on out }\n}\n", "component C for S {\n  on in[k]?Do { send out[k]!Put }\n}\n"), dir, `case${++k}`);
    got = undefined;
    try { await (await serveHttp(appends, {}, { peers: {} })).close(); } catch (e) { got = e; }
    expect("runtime.log_unsupported", "serveHttp of a program that appends to a log", got instanceof RuntimeError ? { code: got.code, values: got.coded?.values } : { code: String(got) });
    const queued = await loadGenerated(load("type K = opaque\ncontract In { key k: K  message Do  queue 1  protocol { initial I  I ? Do -> I } }\ncontract Out { key k: K  message Put  queue 1  protocol { initial I  I ? Put -> I } }\nservice S {\n  provides in: In max 1\n  requires out: Out max 1\n}\n", "component C for S {\n  on in[k]?Do { send out[k]!Put }\n}\n"), dir, `case${++k}`);
    got = undefined;
    const before = new Runtime(queued, { output: () => {} });
    before.receive("e", "in", "Do", [], { id: "1", key: "#a" });
    try { new Runtime(appends, { output: () => {} }).importInstance("e", before.exportInstance("e")!); } catch (e) { got = e; }
    expect("runtime.log_unsettled", "importInstance of an instance of a program without the word, with a message on its way", got instanceof RuntimeError ? { code: got.code, values: got.coded?.values } : { code: String(got) });
    const g = await loadGenerated(load(svc("  allow { cli?Ping by A }", "type R = enum { A, B }", echo(), "  provides cli: Echo from R"), comp()), dir, `case${++k}`);
    const s = await serveHttp(g, {}, { peers: {}, authenticate: () => null });
    try {
      for (const [code, headers] of [["runtime.origin_refused", { origin: "https://a.example" }], ["runtime.contract_mismatch", { "viz-contract": "0" }], ["runtime.unauthenticated", {}]] as const) {
        const res = await fetch(`${s.url}/v0/e/cli/Ping`, { method: "POST", headers, body: JSON.stringify({ n: 1 }) });
        expect(code, `an answer ${res.status} of serveHttp`, { code: String((await res.json() as { code?: string }).code) });
      }
    } finally { await s.close(); }
  }
  // and serveDurable: an id on record from before the host gave `authenticate`
  {
    const { serveDurable } = await import("../src/runtime/http-store.js");
    const { MemoryStore } = await import("../src/runtime/store/index.js");
    const g = await loadGenerated(load(svc(), comp(h("x = n"), "  var x: int[0..3]")), dir, `case${++k}`), store = new MemoryStore();
    for (const generation of [1, 2]) {
      const s = await serveDurable(g, { store, generation, peers: {}, onBreach: () => {}, onNotice: () => {}, ...(generation === 2 ? { authenticate: () => "a" } : {}) });
      try {
        const r = await fetch(`${s.url}/v0/e/cli/Ping`, { method: "POST", body: JSON.stringify({ n: 1 }), headers: { "message-id": "m" } });
        const b = await r.json() as { code?: unknown };
        if (generation === 2) expect("runtime.received_before", `a retry of a request from before the host gave authenticate (${r.status})`, { code: String(b.code) });
        // (one that is taken: its id is the first on record by its caller)
        if (generation === 2 && (await fetch(`${s.url}/v0/e/cli/Ping`, { method: "POST", body: JSON.stringify({ n: 1 }), headers: { "message-id": "m2" } })).status !== 200) throw new Error("a request under its caller is refused");
      } finally { await s.close({ stop: false } as never); }
    }
    // the ids are now by caller: a start without `authenticate` is refused
    let got: unknown;
    try { await (await serveDurable(g, { store, generation: 4, peers: {}, onBreach: () => {}, onNotice: () => {} })).close(); } catch (e) { got = e; }
    expect("runtime.callers_unnamed", "a start that does not name its callers", got instanceof RuntimeError ? { code: got.code, values: got.coded?.values } : { code: String(got) });
    // a payload that a later version wrote, with a member that this one does not know
    const S = structuredClone(store.read("e").state!);
    store.write("e", { ...S, payload: { ...(S.payload as object), needs: ["limits"] } });
    try { await (await serveDurable(g, { store, generation: 5, peers: {}, onBreach: () => {}, onNotice: () => {}, authenticate: () => "a" })).close(); got = null; } catch (e) { got = e; }
    expect("runtime.stored_needs", "a start on what a later version wrote", got instanceof RuntimeError ? { code: got.code, values: got.coded?.values } : { code: String(got) });
    // and with a folder: one that a live process serves, one of another program, one that is damaged, and a file
    const folder = path.join(dir, "store"), refused = async (code: Parameters<typeof expect>[0], what: string, at: string, of = g, create = false) => {
      try { await (await serveDurable(of, { folder: at, create, peers: {}, onNotice: () => {} })).close(); got = null; } catch (e) { got = e; }
      expect(code, what, got instanceof RuntimeError ? { code: got.code, values: got.coded?.values } : { code: String(got) });
    };
    await refused("runtime.store_missing", "a first start that does not say so", folder);
    const s = await serveDurable(g, { folder, create: true, peers: {}, onNotice: () => {} });
    s.runtime.receive("e", "cli", "Ping", [1], { id: "a" });
    try { await refused("runtime.store_in_use", "a second start on a folder", folder); } finally { await s.close(); }
    await refused("runtime.store_other_program", "a start of another program on it", folder, { ...g, component: { ...g.component, name: "Other" } });
    for (const n of fs.readdirSync(folder)) if (n.startsWith("log-")) fs.rmSync(path.join(folder, n));
    await refused("runtime.store_damaged", "a start on a store without its log", folder);
    fs.writeFileSync(path.join(folder, "log-000009.viz"), "VIZ2, and what a later version writes");
    await refused("runtime.store_format", "a start on a store that a later version wrote", folder);
    // a folder of several components: one that it does not have, and a service of one alone on it
    const shared = path.join(dir, "shared"), second = { ...g, component: { ...g.component, name: "Other" } }, opened = await openComponents(shared, { first: g }, { create: true });
    opened.view("first").fence(opened.generation); opened.close();
    try { (await openComponents(shared, { first: g, second })).close(); got = null; } catch (e) { got = e; }
    expect("runtime.component_missing", "a start with a component that the folder does not have", got instanceof RuntimeError ? { code: got.code, values: got.coded?.values } : { code: String(got) });
    await refused("runtime.store_shared", "a service of one component on the folder of several", shared);
    fs.writeFileSync(path.join(dir, "file"), "");
    // (a folder whose identity changes as the start goes on: another one, put in its place)
    const real = fs.statSync, its = fs as unknown as { statSync: unknown };
    let turn = 0n;
    its.statSync = (f: string, o?: { bigint?: boolean }) => { const s = real(f, o as never) as unknown as fs.BigIntStats; return o?.bigint ? Object.assign(s, { ino: s.ino + (turn += 1n) }) : s; };
    try { await refused("runtime.store_moved", "a start whose folder is replaced", path.join(dir, "moved"), g, true); } finally { its.statSync = real; }
    await refused("runtime.store_unusable", "a start on a file", path.join(dir, "file"));
    // how a service on a folder ended, by a later run or by a disk that does not say
    for (const code of ["runtime.store_taken", "runtime.store_taken_ended", "runtime.store_taken_unknown"]) {
      const at = path.join(dir, code), s = await serveDurable(g, { folder: at, create: true, peers: {}, onNotice: () => {} }), o = new Engine(new RealFS(at), { nonce: "e".repeat(32) }), list = fs.readdirSync;
      s.runtime.receive("e", "cli", "Ping", [1], { id: "a" });
      o.fence(2);
      if (code.endsWith("_ended")) { o.stop(2, { reason: "a clean stop" }); o.close(); }
      if (code.endsWith("_unknown")) (fs as unknown as { readdirSync: unknown }).readdirSync = () => { throw Object.assign(new Error("EIO: i/o error, scandir"), { code: "EIO", syscall: "scandir" }); };
      try {
        try { s.runtime.receive("e", "cli", "Ping", [1], { id: "b" }); } catch { /* told by `ended` */ }
        const { error } = await s.ended;
        expect(code, "the end of a service on a folder", error instanceof RuntimeError ? { code: error.code, values: error.coded?.values } : { code: String(error) });
      } finally { fs.readdirSync = list; }
      if (!code.endsWith("_ended")) o.close();
    }
  }
  // the binding of components to the logs of a folder (test/log-bind.ts has each of these hosts beside one that is bound)
  for (const { what, code, before, bad } of REFUSALS) {
    const f = new Folder(binding);
    before?.(f);
    let got: unknown;
    try { f.start(bad); } catch (e) { got = e; }
    expect(code, what, got instanceof RuntimeError ? { code: got.code, values: got.coded?.values } : { code: String(got) });
  }
  // and what a program outside the components asks of a log (test/log-host.ts)
  {
    const f = new Folder(binding), host = new Host({ folder: "data", store: f.store, generation: f.gen, had: [], onNotice: () => {}, asks: { create: true, components: { shop: { service: shop, logs: { out: "orders" } } } } });
    const of = async (code: string, what: string, ask: Promise<unknown>) => { const e: unknown = await ask.then(() => "no error", (x: unknown) => x); expect(code, what, e instanceof RuntimeError ? { code: e.code, values: e.coded?.values } : { code: String(e) }); };
    await of("runtime.log_record", "a message that the log does not have", host.logs.orders!.append("Put", "#k", {}));
    await of("runtime.log_place", "a place that is none", host.logs.orders!.read("0"));
    host.close();
  }
  // and, under 'key fresh', an opening with a used key
  {
    const clause = echo({ extra: "  key fresh k: Id\n  message Busy\n  request Ping -> Pong within 1s else Busy", proto: "    I ? Ping -> W\n    W ! Pong -> E\n    W ! Busy -> E" });
    const g = await loadGenerated(load(svc("  time { timer lag 0ms }", "type Id = opaque", clause, "  provides cli: Echo max 1"), comp(HANDLER.replaceAll("cli", "cli[c]"))), dir, `case${++k}`);
    const rt = new Runtime(g, { onBreach: () => {} });
    rt.receive("e", "cli", "Ping", [1], { id: "r", key: "#a" });
    expect("runtime.key_reuse", "an opening with a used key", { code: String(rt.receive("e", "cli", "Ping", [1], { id: "s", key: "#a" }).code) });
  }
  // item 4: a module generated under other rules of a zone is refused when the runtime is made
  {
    const g = await loadGenerated(load(svc(TZ, PARIS), comp(h("d = now(Day)"), "  var d: Day")), dir, `case${++k}`);
    const clocks = g.component.clocks!.map((c) => ({ ...c, zone: { ...c.zone!, sha256: "0" } }));
    let got: unknown;
    try { new Runtime({ ...g, component: { ...g.component, clocks } }); } catch (e) { got = e; }
    expect("runtime.tz_mismatch", "new Runtime of a module with another hash of a zone's rules", got instanceof RuntimeError ? { code: got.code, values: got.coded?.values } : { code: String(got) });
  }
  // and an instance stored under other rules, when it is given to the runtime
  {
    const g = await loadGenerated(load(svc(TZ, PARIS), comp(h("d = now(Day)"), "  var d: Day")), dir, `case${++k}`);
    const a = new Runtime(g);
    a.tick("e");
    const d = a.exportInstance("e")!;
    let got: unknown;
    try { new Runtime(g).importInstance("e", { ...d, rules: d.rules!.map((r) => ({ ...r, sha256: "0" })) }); } catch (e) { got = e; }
    expect("runtime.tz_stored_mismatch", "importInstance of an instance stored under other rules", got instanceof RuntimeError ? { code: got.code, values: got.coded?.values } : { code: String(got) });
  }
  // one message at a time per instance: an adapter that delivers to the entity whose step runs is refused; an
  // adapter that lets the error out refuses its own step with the same code
  {
    const g = await loadGenerated(load(ext, calls), dir, `case${++k}`);
    let inner: unknown;
    const rt: Runtime = new Runtime(g, { externals: { ok: () => {
      try { rt.receive("e", "cli", "Ping", [1]); } catch (e) { inner = e; throw e; }
      return true;
    } } });
    const d = rt.receive("e", "cli", "Ping", [1]);
    expect("runtime.reentrant_delivery", "Runtime.receive from an adapter, to the entity whose step runs", inner instanceof RuntimeError ? { code: inner.code, values: inner.coded?.values } : { code: String(inner) });
    expect("runtime.reentrant_delivery", "Runtime.receive whose adapter lets it out", d.outcome === "violation" && d.violation?.kind === "runtime_error" ? d.violation : { code: d.outcome });
  }
  // a host error whose `coded` getter throws, from an adapter and from the fresh-value provider: still a violation,
  // with no code, and onViolation is told
  const hostile = () => { const e = new RuntimeError("metadata unavailable"); Object.defineProperty(e, "coded", { get() { throw new Error("no"); } }); return e; };
  for (const [what, s, c, opts] of [
    ["an adapter", ext, calls, { externals: { ok: () => { throw hostile(); } } }],
    ["the fresh-value provider", svc("", "type Id = opaque", echo({ pong: "i: Id" })), comp("on cli?Ping(n) { send cli!Pong(new) }"), { fresh: () => { throw hostile(); } }],
  ] as [string, string, string, RuntimeOptions][]) {
    const g = await loadGenerated(load(s, c), dir, `case${++k}`);
    const seen: unknown[] = [];
    const rt = new Runtime(g, { ...opts, onViolation: (_e, v) => { seen.push(v); } });
    let d: ReturnType<Runtime["receive"]> | undefined, threw = "";
    try { d = rt.receive("e", "cli", "Ping", [1]); } catch (e) { threw = (e as Error).message; }
    line(!threw && d?.outcome === "violation" && d.violation?.kind === "runtime_error" && d.violation.code === undefined && seen.length === 1,
      `a throwing 'coded' getter from ${what}: a violation with no code, onViolation told (${threw || `${d?.outcome}/${d?.violation?.kind}`})`);
  }

  // the durable HTTP adapter (docs/design/durable-op6.md 11.2): a request with fencing headers to an adapter with no
  // peerAuth keys, and one whose signature does not verify, are refused with 403 and the code
  {
    const g = await loadGenerated(load(svc(), comp(h("x = n"), "  var x: int[0..3]")), dir, `case${++k}`);
    const { serveDurable } = await import("../src/runtime/http-store.js");
    const { MemoryStore } = await import("../src/runtime/store/index.js");
    const { generateKeyPairSync } = await import("node:crypto");
    const peer = generateKeyPairSync("ed25519"), own = generateKeyPairSync("ed25519");
    for (const [what, peerAuth] of [["no peerAuth", undefined], ["peerAuth keys, a bad signature", { key: own.privateKey, peers: { SQ: peer.publicKey } }]] as const) {
      const s = await serveDurable(g, { store: new MemoryStore(), generation: 1, peers: {}, onBreach: () => {}, onNotice: () => {}, ...(peerAuth ? { peerAuth } : {}) });
      try {
        const r = await fetch(`${s.url}/v0/e/cli/Ping`, { method: "POST", body: JSON.stringify({ n: 1 }),
          headers: { "content-type": "application/json", "message-id": "m1", "viz-store": "SQ", "viz-generation": "1", "viz-signature": `${"A".repeat(86)}==` } });
        const b = await r.json() as { code?: unknown; values?: unknown };
        expect("runtime.peer_unauthenticated", `serveDurable with ${what}, a request with fencing headers (${r.status})`, r.status === 403 ? b : { code: `HTTP ${r.status}` });
      } finally { await s.close(); }
    }
  }
  // an export of the trace from the trace's own file, which the export around it is writing
  {
    const g = await loadGenerated(load(svc(), comp(h("x = n"), "  var x: int[0..3]")), dir, `case${++k}`);
    const { DurableRuntime } = await import("../src/runtime/durable/index.js");
    const { MemoryStore } = await import("../src/runtime/store/index.js");
    let inner: unknown = null;
    const rt: { start(): void; exportTrace(): { entries: number; more: boolean } } = new DurableRuntime(g, { store: new MemoryStore(), generation: 1, transport: () => {}, onUnknown: () => {}, trace: () => ({ write: () => { try { rt.exportTrace(); } catch (e) { inner = e; } }, sync: () => {} }) });
    rt.start();
    rt.exportTrace();
    expect("runtime.reentrant_export", "DurableRuntime.exportTrace from the trace's own file", inner instanceof RuntimeError ? { code: inner.code, values: inner.coded?.values } : { code: String(inner) });
  }
  // the durable HTTP adapter with a response horizon of one commit (docs/design/durable-proof.md 3.7, Q10): a retry of a
  // request whose commit left it is not run, and refused with 500 and the code
  {
    const g = await loadGenerated(load(svc(), comp(h("x = n"), "  var x: int[0..3]")), dir, `case${++k}`);
    const { serveDurable } = await import("../src/runtime/http-store.js");
    const { MemoryStore } = await import("../src/runtime/store/index.js");
    const s = await serveDurable(g, { store: new MemoryStore(), generation: 1, peers: {}, horizon: 1, onBreach: () => {}, onNotice: () => {} });
    try {
      const ping = (id: string) => fetch(`${s.url}/v0/e/cli/Ping`, { method: "POST", body: JSON.stringify({ n: 1 }), headers: { "content-type": "application/json", "message-id": id } });
      const first = [(await ping("m1")).status, (await ping("m2")).status];
      const r = await ping("m1");
      const b = await r.json() as { code?: unknown; values?: unknown };
      expect("runtime.recorded_not_run", `serveDurable, a retry whose commit left the response horizon (${first.join(", ")}, ${r.status})`, r.status === 500 ? b : { code: `HTTP ${r.status}` });
    } finally { await s.close(); }
  }
  // the durable HTTP adapter with retention by age on a port (docs/design/durable-proof.md 3.7; the option is internal,
  // given through `internalOf`): a unit of two messages, none recorded, on a port of capacity 1 is refused with 422
  {
    const g = await loadGenerated(load(svc(), comp(h("x = n"), "  var x: int[0..3]")), dir, `case${++k}`);
    const { serveDurable } = await import("../src/runtime/http-store.js");
    const { internalOf } = await import("../src/runtime/durable/index.js");
    const { MemoryStore } = await import("../src/runtime/store/index.js");
    const opts = { store: new MemoryStore(), generation: 1, peers: {}, peerAuth: "none" as const, onBreach: () => {}, onNotice: () => {} };
    internalOf.set(opts, { aged: { cli: { expiry: 60_000, skew: 5_000, capacity: 1 } } });
    const s = await serveDurable(g, opts);
    try {
      const r = await fetch(`${s.url}/v0/e/cli`, { method: "POST", body: JSON.stringify({ messages: [{ message: "Ping", id: "u1", fields: { n: 1 } }, { message: "Ping", id: "u2", fields: { n: 1 } }] }),
        headers: { "content-type": "application/json", "viz-store": "SQ", "viz-generation": "1" } });
      const b = await r.json() as { code?: unknown; values?: unknown };
      expect("runtime.unit_over_capacity", `serveDurable, a unit of 2 on an aged port of capacity 1 (${r.status})`, r.status === 422 ? b : { code: `HTTP ${r.status}` });
    } finally { await s.close(); }
  }
}

// ---------------------------------------------------------------------------------------------------------------
console.log("[limits: inconclusive]");
const limit = (code: string, s: string, c: string, opts: CheckOptions = {}) => {
  const r = check(s, c, opts) as V;
  expect(code, "check", r.result === "inconclusive" ? r : { code: r.result }, r.reason?.slice(0, 100) ?? (r.result === "error" ? (r as unknown as { errors: ErrJSON[] }).errors[0].message : ""));
};
limit("limit.state_budget", svc(), comp(h("x = n"), "  var x: int[0..3]"), { maxStates: 1 });
limit("limit.broker_client_side", "type K = opaque\ncontract D { key k: K  message Job  message Ack  message Fin  queue 2  protocol { initial R  R ? Job -> W  W ! Ack -> V  V ! Fin -> E } }\nservice S { provides jobs: D max 1  faults { redeliver on jobs } }", "component C for S { on jobs[k]?Job { send jobs[k]!Ack  send jobs[k]!Fin } }");
limit("limit.step_runs", svc(), comp(h("for k in m { remove m[k] }  m[n] = { f: true }"), "  var m: map int[0..3] -> { f: bool } max 4\n  var x: int[0..3]"), { stepRuns: 0 });
// durations of 2^47 ms, one after another: the violation comes after 2^53 ms (test/exact-zones.ts)
limit("limit.beyond_exact", "contract C { message Go  message Bad  protocol { initial I  I ? Go -> J  J ! Bad -> F } }\nservice S { provides cli: C  time { timer lag 0ms }  property p: never cli!Bad }", `component W for S { timer a  var n: int[0..64]  on cli?Go { start a after ${2 ** 47}ms }  on a { n = n + 1  if n < 64 { start a after ${2 ** 47}ms } else { send cli!Bad } } }`);
{
  // D6 (test/d6.ts): more than 12 external results in one run
  const d6svc = `
contract C {
  message Go
  queue 2
  protocol { initial I  I ? Go -> I }
}
service S {
  provides cli: C
  external p(x: int[0..20]): bool
}
`;
  const calls = (n: number) => Array.from({ length: n }, (_, i) => `if p(${i + 1}) { hits = 1 }`).join("  ");
  limit("limit.external_calls", d6svc, `component K for S {\n  var hits: int[0..1]\n  on cli?Go { ${calls(13)} }\n}\n`);
  // the replay of a violation past a cut needs more runs than the budget (test/d6.ts)
  limit("limit.trace_rebuild", `
contract C {
  message Hi(v: int[2..5])
  message Lo(v: int[2..5])
  message Go
  message Out
  queue 2
  protocol { initial I  I ? Hi -> J  J ? Lo -> K  K ? Go -> K  K ! Out -> K }
}
service S {
  provides cli: C
  external p(x: int[0..20]): bool
  property no_out: never cli!Out
}
`, `
component K for S {
  var s: set int[2..5] max 2
  var seen: bool
  var first: int[0..5]
  var hits: int[0..1]
  on cli?Hi(v) { if v == 5 { add v to s } }
  on cli?Lo(v) { if v == 2 { add v to s } }
  on cli?Go {
    seen = false
    for x in s { if not seen { first = x  seen = true } }
    if size(s) == 2 { if first == 5 { ${calls(13)} }  send cli!Out }
  }
}
`, { maxStates: 100 });
}
// item 7: the accelerated search finds a violation after 200,000 periods, more than its counterexample may have; the
// search without acceleration has 20 states
limit("limit.accelerated_trace", `
contract C {
  message Open
  message Done
  queue 1
  protocol { initial I  I ? Open -> W  W ! Done -> F }
}
service S {
  provides cli: C
  time { timer lag 0ms }
  property soon: after cli?Open respond cli!Done within 199s
}
`, `
component K for S {
  timer poll
  timer end
  on cli?Open { start poll after 1ms  start end after 200s }
  on poll { start poll after 1ms }
  on end { cancel poll  send cli!Done }
}
`, { accelerate: true, maxStates: 20 });
{
  // engine E4: more integer places than it takes (test/e4.ts)
  const big = `
type Big = int[0..1000000000]
contract Front {
  message Set(n: Big)
  message Ok
  message Err
  queue 1
  protocol { initial I  I ? Set -> W  W ! Ok -> I  W ! Err -> I }
}
service S {
  provides cli: Front
  property safe: never cli!Err
}
`;
  const vars = Array.from({ length: 65 }, (_, i) => `  var v${i}: Big = 0\n`).join("");
  limit("limit.e4_resources", big, `component C for S {\n${vars}  on cli?Set(n) { send cli!Ok }\n}\n`, { engine: "bdd" });
  // and a calendar table of a billion months (test/e4-dates.ts)
  limit("limit.e4_calendar_calls", big.replace("contract Front", "type Day = date 1d in @2027-01-01 .. @2027-01-05 zone +00:00\ncontract Front").replace("(n: Big)", "(n: Big, d: Day)"),
    "component C for S {\n  on cli?Set(n, d) { if add_months(d, n) == d { send cli!Err } else { send cli!Ok } }\n}\n", { engine: "bdd" });
}
{
  // six ordered fields: more orders than the budget (test/ordered.ts)
  const fields = ["at", "b", "c", "d", "e", "f"];
  limit("limit.ordered_combinations", `
type Stamp = ordered
contract C {
  message Report(${fields.map((f) => `${f}: Stamp`).join(", ")})
  message Accepted
  message Stale
  queue 1
  protocol { initial I  I ? Report -> W  W ! Accepted -> I  W ! Stale -> I }
}
service S {
  provides cli: C
}
`, `
component X for S {
  var last: Stamp
  on cli?Report(${fields.join(", ")}) { if last == none or last < at { last = at  send cli!Accepted } else { send cli!Stale } }
}
`, { maxStates: 1000 });
}
{
  const tick = (field: boolean) => `
type Tick = date 1ms in @2027-01-01T00:00:00.000 .. @2027-12-31T23:59:59.999 zone +00:00
contract C {
  message Go${field ? "(d: Tick)" : ""}
  message Ok
  queue 1
  protocol { initial I  I ? Go -> W  W ! Ok -> I }
}
service S {
  provides cli: C
}
`;
  // a year of 1 ms units read by now(Tick): more stretches than the budget (test/date-clock.ts)
  limit("limit.date_stretches", tick(false), "component X for S {\n  var at: Tick\n  on cli?Go { at = now(Tick)  send cli!Ok }\n}\n");
  // a date field of a year of 1 ms units: more units than the budget (test/dates.ts)
  // item 9: a read is evaluated for every argument in every state
  limit("limit.read_arguments", svc("", "", echo({ extra: "  read N(a: int[0..999], b: int[0..999]): bool" })), comp("read N(a, b) = a == b\n  on cli?Ping(n) { send cli!Pong(n) }"), { maxStates: 1000 });
  limit("limit.date_units", tick(true), "component X for S {\n  on cli?Go(d) { send cli!Ok }\n}\n");
}
// offsets at 2^53 in a comparison of two timeline values (test/timeline-zones.ts)
limit("limit.timeline_zones", `
type H = timeline
type X = int[4503599627370496..4503599627370496]
contract Chan {
  message Go(l: H[0..1], r: H[0..1])
  message Bad
  queue 1
  protocol { initial I  I ? Go -> I  I ! Bad -> I }
}
service S {
  provides cli: Chan
  property no_bad: never cli!Bad
}
`, `
component C for S {
  var a: X
  var b: X
  on cli?Go(l, r) { if l - a == r + b { send cli!Bad } }
}
`);

// ---------------------------------------------------------------------------------------------------------------
console.log("[warnings of a durable service: warning_codes, parallel to warnings]");
{
  const dsvc = (idem: boolean) => `${STD}
contract Store {
  key w: MsgKey
  message Save(b: Body)
  message Saved
${idem ? "  idempotent Save\n" : ""}  queue 1
  protocol { initial I  I ? Save -> X  X ! Saved -> E }
}
service Worker durable {
  provides jobs: Deliver max 1
  requires db: Store max 1
  faults { loss 1 }
}
`;
  const dcomp = `
component W for Worker {
  on jobs[m]?Job(b) { send db[m]!Save(b) }
  on db[w]?Saved { send jobs[w]!Ack }
}
`;
  const r = check(dsvc(false), dcomp) as V & { warnings?: string[]; warning_codes?: { code: string; values: Record<string, unknown> }[] };
  const wc = r.warning_codes ?? [];
  line(wc.length === (r.warnings ?? []).length && wc.length > 0, `warning_codes parallel to warnings (${wc.length} and ${(r.warnings ?? []).length})`);
  for (const code of ["warning.durable_no_dup", "warning.durable_no_dedup", "warning.durable_no_idempotent"]) {
    expect(code, "a durable service without its profile", wc.find((w) => w.code === code) ?? { code: wc.map((w) => w.code).join(",") });
  }
  // each code belongs to the text at its own index: the text names its port, and says what the code says
  const says: Record<string, string> = { "warning.durable_no_dup": "has no 'dup' budget", "warning.durable_no_dedup": "has no 'dedup'", "warning.durable_no_idempotent": "declares no 'idempotent'" };
  wc.forEach((w, i) => {
    const text = (r.warnings ?? [])[i] ?? "";
    line(text.includes(says[w.code] ?? "\u0000") && text.includes(`port '${String(w.values.port)}'`), `warning ${i}: ${w.code} (${String(w.values.port)}) is the code of its text: ${text.slice(0, 70)}`);
  });
  const two = check(`type K = opaque
contract Cli { key k: K  message H  message P  message R  message Late  queue 2
  protocol { initial I  I ! H -> T  T after 5ms ? Late -> E  I ! P -> U1  U1 ! P -> U2  U2 ? R -> U0  U0 ! P -> U1  T ! P -> V0  V0 ? R -> V1  V1 ? R -> V2  V2 ! P -> V0 } }
service S { provides cli: Cli max 1  time { timer lag 1ms } }`, "component C for S per k: K { on cli?R { }  on cli?Late { } }") as typeof r;
  expect("warning.two_loops", "a contract with two loops that a timeout parts", (two.warning_codes ?? [])[0]);
  const again = check(`type K = opaque
contract Jobs { key k: K  message Job(by: time[0s..1h])  message Ack  message Nack  queue 1  protocol { initial R  R ? Job -> W  W ! Ack -> D  W ! Nack -> R } }
service S { provides jobs: Jobs max 1  time { timer lag 1s }  faults { redeliver on jobs } }`, "component C for S per k: K { on jobs?Job(by) { send jobs!Ack } }") as typeof r;
  expect("warning.window_redelivered", "a message with an instant that comes again without end", (again.warning_codes ?? [])[0]);
  const late = check(`type K = opaque
contract Jobs { key k: K  message Job(by: time[0s..1h])  message Truncated  message Ack  queue 1  protocol { initial R  R ? Job -> W  R ? Truncated -> W  W ! Ack -> D } }
service S { provides jobs: Jobs  time { timer lag 1s }  faults { log on jobs } }`, "component C for S per k: K { timer t  on jobs?Job(_) { start t after 1s }  on jobs?Truncated { send jobs!Ack }  on t { send jobs!Ack } }") as typeof r;
  expect("warning.window_ack_later", "a message with an instant whose Ack a timer sends, at a log", (late.warning_codes ?? [])[0]);
  const orders = check(`type Order = opaque
type Card = opaque
contract Cli { key o: Order  message Pay(c: Card)  protocol { initial I  I ? Pay -> I } }
contract Pay { key c: Card  message Charge  protocol { initial I  I ? Charge -> I } }
service S { provides cli: Cli  requires pay: Pay max 1  property once: for each c: at_most 1 pay[c]!Charge }`, "component X for S per o: Order { var done: bool  on cli?Pay(c) { if not done { done = true  send pay[c]!Charge } } }") as typeof r;
  const still = check("contract C { message Go  message Ok  queue 1  protocol { initial I  I ? Go -> I  I ! Ok -> I } }\nservice S { provides cli: C  time { timer lag 0ms }  property p: never cli!Ok }",
    "component X for S { timer t  timer u  on cli?Go { start t at now  start u after 5ms }  on t { start t at now }  on u { send cli!Ok } }") as typeof r;
  expect("warning.time_stands_still", "a timer that starts itself at once, with a lag of 0", (still.warning_codes ?? [])[0]);
  expect("warning.for_each_in_one_instance", "a rule on a card, in a component with an instance for each order", (orders.warning_codes ?? [])[0]);
  line(two.warnings?.length === 1 && two.warnings[0].includes("port 'cli': two VIZ services on contract 'Cli'"), `its text is the only one, of a service that is not durable: ${(two.warnings ?? []).join(" | ").slice(0, 90)}`);
}

// ---------------------------------------------------------------------------------------------------------------
console.log("[viz run: stops and trace errors]");
{
  type Run = { result: string; code?: unknown; values?: unknown; message?: string; reason?: string };
  const run = (code: string, s: string, c: string, opts: RunOptions, result: string) => {
    const r = runComponent(s, c, opts) as Run;
    expect(code, `run (${result})`, r.result === result ? r : { code: `${r.result}/${String(r.code)}` }, r.message ?? r.reason ?? "");
  };
  run("stop.end_of_trace", svc(), comp(), { trace: [] }, "stopped");
  run("stop.step_limit", svc(), comp(), { seed: 1, steps: 1 }, "stopped");
  run("stop.no_action", svc("", "", echo(), "  requires out: Echo"), comp("on out?Pong(n) { }"), { seed: 1, steps: 5 }, "stopped");
  run("stop.external_needed", svc("  external ok(): bool"), comp(h("if ok() { }")), {
    trace: [{ act: { type: "env_send", port: "cli", msg: "Ping", values: [1] } }, { act: { type: "deliver", port: "cli" } }],
  }, "stopped");
  run("trace.invalid", svc(), comp(), { trace: [{ act: { type: "deliver", port: "cli" } }] }, "error");
  const clocked = svc("", DAY);
  const reads = comp(h("d = now(Day)"), "  var d: Day");
  run("trace.start", clocked, reads, { start: "not a start", trace: [] }, "error");
  run("trace.decimals", clocked, reads, { start: 1e-101, trace: [] }, "error");
}

// ---------------------------------------------------------------------------------------------------------------
console.log("[the command line: usage, file and gen]");
{
  // tsx through node, not node_modules/.bin/tsx: on Windows that is a .cmd shim, which spawnSync cannot run
  const tsx = path.resolve(pkgDir, "..", "..", "node_modules", "tsx", "dist", "cli.mjs");
  const cli = (args: string[]) => {
    const r = spawnSync(process.execPath, [tsx, path.join(pkgDir, "src", "cli.ts"), ...args], { encoding: "utf8" });
    try { return JSON.parse(r.stdout) as { result?: string; code?: unknown; values?: unknown; message?: string }; } catch { return { result: `not JSON: ${r.stdout.slice(0, 80)}` }; }
  };
  const file = (name: string, text: string) => { const p = path.join(tmp, name); fs.writeFileSync(p, text); return p; };
  const s = file("service.viz", svc()), c = file("component.viz", comp());
  const viaCli = (code: string, result: string, args: string[]) => {
    const r = cli(args);
    expect(code, `viz ${args[0]} (${result})`, r.result === result ? r : { code: `${r.result}/${String(r.code)}` }, r.message ?? "");
  };
  viaCli("usage.unknown_option", "usage_error", ["check", "--nope", s, c]);
  viaCli("usage.bad_value", "usage_error", ["check", "--max-states", "0", s, c]);
  viaCli("usage.arguments", "usage_error", ["check", s]);
  viaCli("usage.unknown_command", "usage_error", ["frobnicate"]);
  viaCli("file.unreadable", "file_error", ["check", path.join(tmp, "missing.viz"), c]);
  viaCli("file.unwritable", "file_error", ["gen", s, c, "--json", "--out", path.join(tmp, "no-such-dir", "out.ts")]);
  viaCli("gen.generated", "generated", ["gen", s, c, "--json"]);
  viaCli("gen.described", "described", ["openapi", s, c, "--json"]);
  // PO17 (G5): viz gen refuses a module its validator rejects; a bug of viz gen, so the case loads a mutated generator
  // in its place (a copy of the sources with it, test/po17-mutants.ts), as test/po17-validate.ts does
  {
    const cliTs = writeMutantSources(tmp, MUTATIONS.find((m) => m.name === "where-off-by-one")!);
    const r = spawnSync(process.execPath, [tsx, cliTs, "gen", s, file("assign.viz", comp(h("x = 1"), "  var x: int[0..3] = 0"))],
      { encoding: "utf8" });
    let j: { result?: string; code?: unknown; values?: unknown; message?: string } = {};
    try { j = JSON.parse(r.stdout); } catch { j = { result: `not JSON: ${r.stdout.slice(0, 80)}` }; }
    expect("gen.validation_failed", "viz gen with a mutated generator (refused)", j.result === "refused" && r.status === 4 ? j : { code: `${j.result}/${String(j.code)}/exit ${r.status}` }, j.message ?? "");
  }
}

// ---------------------------------------------------------------------------------------------------------------
console.log("[coverage]");
const all = Object.keys(REGISTRY);
const unknownUnreachable = Object.keys(UNREACHABLE).filter((c) => !(c in REGISTRY));
line(unknownUnreachable.length === 0, `every UNREACHABLE entry is a code of the registry (${unknownUnreachable.join(", ")})`);
const raisedUnreachable = [...raised].filter((c) => c in UNREACHABLE);
line(raisedUnreachable.length === 0, `no code listed UNREACHABLE is raised (${raisedUnreachable.join(", ")})`);
const missing = all.filter((c) => !raised.has(c) && !(c in UNREACHABLE));
if (missing.length) console.log(`  missing (${missing.length}): ${missing.join(", ")}`);
line(missing.length === 0, `every code of the registry is raised or listed UNREACHABLE: ${raised.size} raised, ${Object.keys(UNREACHABLE).length} unreachable, ${all.length} codes`);
console.log(`  unreachable (${Object.keys(UNREACHABLE).length}):`);
for (const [c, why] of Object.entries(UNREACHABLE)) console.log(`    ${c}: ${why}`);
console.log(`  fixes applied: ${fixesApplied.join(", ") || "none"}`);
console.log(`  ${cases} cases in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
process.exitCode = failures ? 1 : 0;
