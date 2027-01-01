// Run with `npm test` in editors/vscode, after `npm run build` (the checker must be compiled first).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const a = require("../src/analysis.js");
const { check } = require("../src/checker.js");

const examples = path.join(__dirname, "..", "..", "..", "examples");
const read = (...p) => fs.readFileSync(path.join(examples, ...p), "utf8");
const textOf = (text, r) => text.split("\n")[r.line].slice(r.col, r.endCol);

test("outline reads the role of a file, also with a syntax error", () => {
  assert.deepEqual(
    (({ role, name, service }) => ({ role, name, service }))(a.outline(read("payment", "component.viz"))),
    { role: "component", name: "PaymentImpl", service: "Payments" },
  );
  assert.equal(a.outline(read("payment", "service.viz")).role, "service");
  const broken = a.outline("component C for S {\n  on p?M { send }\n}\n");
  assert.equal(broken.program, null);
  assert.equal(broken.role, "component");
  assert.equal(broken.service, "S");
  const illegal = a.outline("// é\ncomponent C for S { on p?M { x = 1 && 2 } }\n");
  assert.equal(illegal.role, "component");
  assert.equal(a.outline("type T = int[0..1]\n").role, "none");
});

test("the grammar marks the words of faults where the parser takes them, and not a port of the same name", () => {
  const g = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "syntaxes", "viz.tmLanguage.json"), "utf8"));
  const words = new RegExp(g.repository.faults.patterns[1].patterns.find((p) => p.name === "keyword.other.fault.viz").match, "g");
  const marked = (text) => text.match(words) ?? [];
  assert.deepEqual(marked("loss 1 on a, dup any, reorder 2 on b, redeliver on jobs, dead_letter 3 on jobs, log on entries, log on out"), ["loss", "dup", "reorder", "redeliver", "dead_letter", "log", "log"]);
  assert.deepEqual(marked("loss 1 on log, log on redeliver, dead_letter, logs on reorder"), ["loss", "log"]);
});

test("an error of a log is the service's, on the port that it names", () => {
  const svc = 'type K = opaque\ncontract J { key k: K  message Job  message Ack  queue 1  protocol { initial R  R ? Job -> W  W ! Ack -> D } }\nservice S {\n  provides jobs: J\n  faults { log on jobs, redeliver on jobs }\n}\n';
  const r = a.componentProblems("component C for S {\n  on jobs[k]?Job { send jobs[k]!Ack }\n}\n", svc);
  assert.deepEqual(r.own, []);
  assert.equal(r.service.range.line, 4);
  assert.match(r.service.message, /^'redeliver on jobs' beside 'log on jobs'/);
  assert.equal(a.componentProblems("component C for S {\n  on jobs[k]?Job { send jobs[k]!Ack }\n}\n", svc.replace(", redeliver on jobs", "")).service, null);
});

test("declaresService matches the declared name only", () => {
  assert.equal(a.declaresService(read("payment", "service.viz"), "Payments"), true);
  assert.equal(a.declaresService(read("payment", "service.viz"), "Rooms"), false);
  assert.equal(a.declaresService(read("payment", "component.viz"), "Payments"), false);
});

test("a syntax error in a component is placed on its token", () => {
  const comp = "component PaymentImpl for Payments {\n  on cli?Authorize(amount) { send acq!Request(amount) && }\n}\n";
  const r = a.componentProblems(comp, read("payment", "service.viz"));
  assert.equal(r.own.length, 1);
  assert.equal(r.own[0].phase, "syntax");
  assert.equal(r.own[0].range.line, 1);
  assert.equal(textOf(comp, r.own[0].range), "&");
});

test("a type error in a component is the component's", () => {
  const comp = "component PaymentImpl for Payments {\n  var n: Missing\n  on cli?Authorize(amount) { send acq!Request(amount) }\n}\n";
  const r = a.componentProblems(comp, read("payment", "service.viz"));
  assert.equal(r.service, null);
  assert.equal(r.own.length, 1);
  assert.equal(r.own[0].phase, "type");
  assert.equal(textOf(comp, r.own[0].range), "Missing");
});

test("an error in the service is the service's, with its position there", () => {
  const svc = read("payment", "service.viz").replace("provides cli: Payment", "provides cli: Paymnt");
  const r = a.componentProblems(read("payment", "component.viz"), svc);
  assert.deepEqual(r.own, []);
  assert.ok(r.service);
  // the checker places this error on the port declaration
  const line = svc.split("\n").findIndex((l) => l.includes("Paymnt"));
  assert.equal(r.service.range.line, line);
  assert.equal(textOf(svc, r.service.range), "provides");
  assert.deepEqual(a.ownProblems(svc).map((p) => p.range), [r.service.range]);
  assert.deepEqual(a.ownProblems(read("payment", "service.viz")), []);
});

test("without a service, only the component's syntax is read", () => {
  assert.deepEqual(a.componentProblems(read("payment", "component.viz"), null), { own: [], service: null, pair: null });
});

test("a violation by a send marks that send, inside the handler that ran", () => {
  const svc = read("room-booking", "service.viz");
  const comp = read("room-booking", "component.viz");
  const res = check(svc, comp, { maxStates: 1000000 });
  assert.equal(res.result, "violation");
  const loc = a.locateViolation(res, comp, svc);
  assert.equal(textOf(comp, loc.range), "send cli!Full");
  // the send in `on cli?Request`, not the one in `on cal?NoRoom`
  const handlerLine = comp.split("\n").findIndex((l) => l.includes("on cli?Request"));
  const noRoomLine = comp.split("\n").findIndex((l) => l.includes("on cal?NoRoom"));
  assert.ok(loc.range.line > handlerLine && loc.range.line < noRoomLine);
  const prop = loc.related.find((r) => r.file === "service");
  assert.equal(textOf(svc, prop.range), "property no_room_first");
  assert.equal(loc.related.filter((r) => r.message.startsWith("step ")).length, res.steps.length);
});

test("payment: the early Authorized is the marked send", () => {
  const svc = read("payment", "service.viz");
  const comp = read("payment", "component-small-amounts.viz");
  const res = check(svc, comp, { maxStates: 1000000 });
  assert.equal(res.kind, "property");
  const loc = a.locateViolation(res, comp, svc);
  assert.equal(textOf(comp, loc.range), "send cli!Authorized");
  assert.ok(comp.split("\n")[loc.range.line].includes("amount <= 2"));
});

test("several sends of the culprit: the handler is marked and the sends are listed", () => {
  const svc = read("room-booking", "service.viz");
  const comp = read("room-booking", "component.viz").replace(
    "      send cli!Full              // violates",
    "      if p <= 6 { send cli!Full } else { send cli!Full }              // violates",
  );
  const res = check(svc, comp, { maxStates: 1000000 });
  assert.equal(res.kind, "property");
  const loc = a.locateViolation(res, comp, svc);
  assert.equal(textOf(comp, loc.range), "on cli?Request(p)");
  assert.equal(loc.related.filter((r) => r.message.startsWith("one of the statements")).length, 2);
});

test("a proved component has nothing to place", () => {
  const res = check(read("room-booking", "service.viz"), read("room-booking", "component-fixed.viz"), { maxStates: 1000000 });
  assert.equal(res.result, "proved");
});

test("runtime error: the line from the detail, else the handler", () => {
  const svc = read("payment", "service.viz");
  const comp = "component PaymentImpl for Payments {\n  var n: int[0..1] = 0\n  on cli?Authorize(amount) {\n    n = n + 2\n    send acq!Request(amount)\n  }\n  on acq?Approved { send cli!Authorized }\n  on acq?Rejected { send cli!Declined }\n}\n";
  const res = check(svc, comp, { maxStates: 1000000 });
  assert.equal(res.kind, "runtime_error");
  const loc = a.locateViolation(res, comp, svc);
  assert.equal(textOf(comp, loc.range), "n = n + 2");
  const noLine = { ...res, detail: res.detail.replace(/\(line \d+\)/, "") };
  assert.equal(textOf(comp, a.locateViolation(noLine, comp, svc).range), "on cli?Authorize(amount)");
});

test("unreachable goal: the component is marked and the goal is related; unknown goal falls back", () => {
  const svc = read("payment", "service.viz");
  const comp = "component PaymentImpl for Payments {\n  on cli?Authorize(amount) { send acq!Request(amount) }\n  on acq?Approved { send cli!Declined }\n  on acq?Rejected { send cli!Declined }\n}\n";
  const res = check(svc, comp, { maxStates: 1000000 });
  assert.equal(res.kind, "unreachable_goal");
  const loc = a.locateViolation(res, comp, svc);
  assert.equal(textOf(comp, loc.range), "component PaymentImpl for Payments");
  assert.equal(textOf(svc, loc.related.find((r) => r.file === "service").range), "goal authorize");
  const unknown = a.locateViolation({ ...res, detail: "no trace reaches it" }, comp, svc);
  assert.equal(unknown.related.filter((r) => r.file === "service").length, 0);
});

test("missing handler and deadlock mark the component declaration", () => {
  const svc = read("payment", "service.viz");
  const comp = "component PaymentImpl for Payments {\n  on cli?Authorize(amount) { send acq!Request(amount) }\n  on acq?Approved { send cli!Authorized }\n}\n";
  const res = check(svc, comp, { maxStates: 1000000 });
  assert.equal(res.kind, "missing_handler");
  assert.equal(textOf(comp, a.locateViolation(res, comp, svc).range), "component PaymentImpl for Payments");
});

test("the runner process returns what check() returns", () => {
  const svc = read("room-booking", "service.viz");
  const comp = read("room-booking", "component.viz");
  const out = cp.execFileSync(process.execPath, [path.join(__dirname, "..", "src", "check-runner.js")], {
    input: JSON.stringify({ service: svc, component: comp, maxStates: 1000000 }),
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(out), JSON.parse(JSON.stringify(check(svc, comp, { maxStates: 1000000 }))));
});

test("what a proof rests on, and the warnings, with the property that one names", () => {
  const svc = "type Order = opaque\ntype Card = opaque\ncontract Cli { key o: Order  message Pay(c: Card)  protocol { initial I  I ? Pay -> I } }\ncontract Pay { key c: Card  message Charge  protocol { initial I  I ? Charge -> I } }\nservice S {\n  provides cli: Cli  requires pay: Pay max 1\n  property once: for each c: at_most 1 pay[c]!Charge\n}\n";
  const comp = "component X for S per o: Order {\n  var done: bool\n  on cli?Pay(c) { if not done { done = true  send pay[c]!Charge } }\n}\n";
  const res = check(svc, comp, { maxStates: 1000000 });
  assert.equal(res.result, "proved");
  const rests = a.assumed(res), warned = a.warningsOf(res, svc);
  assert.equal(rests.length, 1);
  assert.match(rests[0], /^the peer of pay keeps the conversations of two instances/);
  assert.deepEqual(warned.map((w) => w.code), ["warning.for_each_in_one_instance"]);
  assert.match(warned[0].message, /^property 'once' is checked for each c: Card in one instance of 'X' at a time/);
  assert.deepEqual(warned[0].related.map((r) => [r.file, r.message, textOf(svc, r.range)]), [["service", "property once", "property once"]]);
  const text = a.formatResult(res).split("\n");
  assert.ok(text.includes(`assuming: ${rests[0]}`) && text.includes(`warning [${warned[0].code}]: ${warned[0].message}`));
  // none of them: no line, and nothing to place
  const plain = check(read("room-booking", "service.viz"), read("room-booking", "component-fixed.viz"), { maxStates: 1000000 });
  assert.deepEqual([a.assumed(plain), a.warningsOf(plain, svc)], [[], []]);
  assert.ok(!/assuming|warning/.test(a.formatResult(plain)));
  // a warning that names no property is of the component alone
  assert.deepEqual(a.warningsOf({ warnings: ["w"], warning_codes: [{ code: "warning.x", values: { port: "p" } }] }, svc), [{ message: "w", code: "warning.x", related: [] }]);
});

test("the budget stops a search without a verdict", () => {
  const res = check(read("room-booking", "service.viz"), read("room-booking", "component-fixed.viz"), { maxStates: 5 });
  assert.equal(res.result, "inconclusive");
  assert.match(a.formatResult(res), /^result: inconclusive/);
});
