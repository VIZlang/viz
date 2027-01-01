// Self-test of the 0.1 forms of F1 and F2 (docs/design/0.1-language.md): keys, `per`, `new`, `max`, `key exchange`,
// `dedup`, `~Refused`, `for each` and `first`. The acceptance tests of step 4 (AT1 parts 1 and 2, AT6; AT4 is the
// differential test, differential/run-keyed.ts), the runtime outcomes the step function adds (refused, replayed, a
// stale copy discarded), and what the typechecker rejects.
import { check, runComponent as runAny } from "../src/check/oracle.js";
import type { Step } from "../src/check/explore.js";
import { eachMutant } from "./mutant.js";

/** `viz run` on a trace: the steps it printed, and the result (an error has a message) */
type Run = { result: string; message?: string; steps: Step[] };
const runComponent = (service: string, component: string, opts: { trace: unknown }) => {
  const r = runAny(service, component, opts as never) as { result: string; message?: string; errors?: { message: string }[]; steps?: Step[] };
  return { result: r.result, message: r.message ?? r.errors?.map((e) => e.message).join("; "), steps: r.steps ?? [] } as Run;
};

type R = ReturnType<typeof check>;
let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};
const show = (r: R) =>
  `${r.result}${"kind" in r && r.kind ? "/" + r.kind : ""}${"property" in r && r.property ? "/" + r.property : ""}${"states" in r ? ", " + r.states + " states" : ""}`;
const actions = (r: R) => (r.result === "violation" ? r.steps.map((s) => s.action) : []);

// ---- a `per` component: one instance per order; each order takes a lease from a lender under a fresh key
const orders = (props: string, cycle = true) => `
type Order = opaque
type V = opaque
contract Shop {
  key order: Order
  message Open(v: V)
  message Done
  message Err
  protocol { initial Idle  Idle ? Open -> Busy  Busy ! Done -> ${cycle ? "Idle" : "End"}  Busy ! Err -> End }
}
contract Lend {
  key lease: Order
  message Ask(w: V)
  message Ans
  protocol { initial Idle  Idle ? Ask -> Wait  Wait ! Ans -> Fin }
}
service Orders {
  provides cli: Shop
  requires up: Lend max 1
${props}
}
`;
const orderImpl = (onOpen: string, vars = "") => `
component OrderImpl for Orders per order: Order {
  var lease: Order
  var first: V
  var n: int[0..2]
${vars}
  on cli?Open(v) {
${onOpen}
  }
  on up[x]?Ans { if x == lease { send cli!Done } else { send cli!Err } }
}
`;
const fresh = "    lease = new\n    send up[lease]!Ask(v)";

console.log("[AT1, part 1: fresh keys forever]");
{
  // every order opens a lease with a key never seen before, again and again: the values are renamed, so the
  // checker's states stay few, and the verdict does not depend on a bound on keys
  const r = check(orders("  property answered: after cli?Open respond cli!Done or cli!Err\n  property ok: never cli!Err"), orderImpl(fresh));
  line(r.result === "proved" && r.states < 200, `a component that takes a fresh lease for every order, forever, proves (${show(r)})`);
  const r2 = check(orders("  property ok: never cli!Err", false), orderImpl(fresh));
  line(r2.result === "proved" && r.result === "proved" && r2.states <= r.states, `the one-order variant proves too, with no more states (${show(r2)})`);
}

console.log("[AT1, part 2: a per-instance bug, found with one key]");
{
  // the bug shows only in an instance's second order: the checker finds it in one instance, whose key is #1
  const buggy = orderImpl("    if n == 1 { send cli!Err } else {\n      lease = new\n      send up[lease]!Ask(v)\n    }\n    if n < 2 { n = n + 1 }");
  const r = check(orders("  property ok: never cli!Err"), buggy);
  line(r.result === "violation" && r.property === "ok", `the bug of the second order in an instance is found (${show(r)})`);
  const keys = new Set(actions(r).join(" ").match(/#\d+/g) ?? []);
  line(r.result === "violation" && r.steps.every((s) => !/cli\[/.test(JSON.stringify(s))), "the counterexample runs in one instance: the instance's port shows as 'cli', never 'cli[key]'");
  line(r.result === "violation" && JSON.stringify(runComponent(orders("  property ok: never cli!Err"), buggy, { trace: r.steps }).steps) === JSON.stringify(r.steps),
    `viz run replays it step for step (values seen: ${[...keys].join(", ")})`);
}

console.log("[AT6: first]");
{
  const prop = "  property same: first cli?Open(v) precedes each up!Ask(v)";
  const keepFirst = "    if n == 0 { first = v }\n    if n < 2 { n = n + 1 }\n    lease = new\n    send up[lease]!Ask(first)";
  const r = check(orders(prop), orderImpl(keepFirst));
  line(r.result === "proved", `a component that asks with the first order's value, kept, proves 'first … precedes each' (${show(r)})`);
  const r2 = check(orders(prop), orderImpl(fresh));
  line(r2.result === "violation" && r2.property === "same", `one that asks with a later order's different value is caught (${show(r2)})`);
  const opens = actions(r2).filter((a) => /sends Open/.test(a));
  line(opens.length >= 2 && new Set(opens).size >= 2, `the counterexample has two orders with different values (${opens.join(" / ")})`);
  const r3 = check(orders("  property same: cli?Open(v) precedes each up!Ask(v)"), orderImpl(keepFirst));
  line(r3.result === "violation" && r3.property === "same", `without 'first', each Open re-arms the monitor, and the kept first value is caught (${show(r3)})`);
}

// ---- a component without `per`: clients choose the keys, at most `max` conversations at once
const gateway = (props: string, beMax = 2, cliMax = 2) => `
type K = opaque
contract Req {
  key id: K
  message Open(n: int[0..1])
  message Done
  protocol { initial Idle  Idle ? Open -> Busy  Busy ! Done -> End }
}
contract Back {
  key r: K
  message Ask(n: int[0..1])
  message Ans
  protocol { initial Idle  Idle ? Ask -> Wait  Wait ! Ans -> Fin }
}
service Gateway {
  provides cli: Req max ${cliMax}
  requires be: Back max ${beMax}
${props}
}
`;
const gatewayImpl = (ask = "send be[c]!Ask(n)") => `
component GatewayImpl for Gateway {
  on cli[c]?Open(n) { ${ask} }
  on be[x]?Ans { send cli[x]!Done }
}
`;

console.log("[for each]");
{
  const r = check(gateway("  property answered: for each k: after cli[k]?Open respond cli[k]!Done"), gatewayImpl());
  line(r.result === "proved", `'for each k: after cli[k]?Open respond cli[k]!Done': every conversation is answered, over keys chosen forever (${show(r)})`);
  const r2 = check(gateway("  property same: for each k: cli[k]?Open(n) precedes each be[k]!Ask(n)"), gatewayImpl());
  line(r2.result === "proved", `'for each' with a bound value: each conversation's value goes to its own backend conversation (${show(r2)})`);
  const r3 = check(gateway("  property same: for each k: cli[k]?Open(n) precedes each be[k]!Ask(n)"), gatewayImpl("send be[c]!Ask(1)"));
  line(r3.result === "violation" && r3.property === "same", `a backend Ask with another value is caught in its conversation (${show(r3)})`);
  const r4 = check(gateway("  property one: for each k: at_most 1 cli[k]!Done"), gatewayImpl());
  const reopen = actions(r4);
  line(r4.result === "violation" && reopen.filter((a) => /sends Open/.test(a)).length >= 2 && new Set(reopen.filter((a) => /sends Open/.test(a)).map((a) => a.match(/cli\[#\d+\]/)![0])).size === 1,
    `a key may open a new conversation once its last one closed: 'for each k: at_most 1' counts both (${show(r4)})`);
  const r5 = check(gateway("  property same: for each k: first cli[k]?Open(n) precedes each be[k]!Ask(n)"), gatewayImpl());
  line(r5.result === "violation" && r5.property === "same", `and 'first' keeps the first conversation's value of that key (${show(r5)})`);
}

console.log("[max: refusal and too many conversations]");
{
  const r = check(gateway("  property calm: never cli~Refused"), gatewayImpl());
  line(r.result === "violation" && r.property === "calm" && actions(r).some((a) => /^runtime refuses cli\[#\d+\]\?Open/.test(a)),
    `an opening beyond the client port's max is refused by the runtime, and 'cli~Refused' sees it (${show(r)})`);
  const r2 = check(gateway("", 1), gatewayImpl());
  line(r2.result === "violation" && r2.kind === "too_many_conversations", `a component that opens more backend conversations than their max is caught (${show(r2)})`);
  // a conversation counts until the end of the step in which it ends (docs/spec.md, "max N")
  const next = (n: number): string => `type K = opaque
contract D { key m: K message Job message Ack queue 1 protocol { initial R  R ? Job -> W  W ! Ack -> Done } }
contract Go { message Go(a: K, b: K) queue 1 protocol { initial I  I ? Go -> J  J ? Go -> J } }
service S { requires out: D max ${n}  provides go: Go }`;
  const NEXT = `component X for S { var nxt: K  var busy: bool = false  var two: bool = false
  on go?Go(a, b) { if not busy and a != b { busy = true  nxt = b  send out[a]!Job } }
  on out[x]?Ack { if not two and nxt != x { two = true  send out[nxt]!Job } } }`;
  const e1 = check(next(1), NEXT), e2 = check(next(2), NEXT);
  line(e1.result === "violation" && e1.kind === "too_many_conversations" && e2.result === "proved", `a conversation opened in the step that ends another: beyond max 1, within max 2 (${show(e1)}; ${show(e2)})`);
  const r3 = check(gateway("", 2), gatewayImpl());
  line(r3.result === "proved", `with the backend's max equal to the client's, it proves (${show(r3)})`);
}

console.log("[dedup and stale copies]");
{
  const svc = (dedup: string, prop = "property once: at_most 1 risk!Ask") => `
type A = opaque
contract Pay {
  key a: A
  message Charge
  message Ok
  protocol { initial Idle  Idle ? Charge -> Busy  Busy ! Ok -> End }
}
contract Check {
  key exchange
  message Ask
  message Yes
  protocol { initial Idle  Idle ? Ask -> Wait  Wait ! Yes -> Done }
}
service Payments {
  provides cli: Pay ${dedup}
  requires risk: Check
  ${prop}
  faults { loss 0, dup 1 }
}
`;
  const comp = `
component PayImpl for Payments per a: A {
  on cli?Charge { send risk!Ask }
  on risk?Yes { send cli!Ok }
}
`;
  // one Charge per order (its protocol ends), and a copy of it on the network
  const r = check(svc(""), comp);
  const faulty = (x: R) => actions(x).some((a) => /^FAULT/.test(a));
  line(r.result === "violation" && r.property === "once" && faulty(r),
    `without 'dedup', a copy of Charge reaches the component and it asks again (${show(r)}: ${actions(r).filter((a) => /^FAULT/.test(a)).join("")})`);
  const r2 = check(svc("dedup"), comp);
  line(r2.result === "violation" && r2.property === "once" && !faulty(r2) && actions(r2).filter((a) => /sends Charge/.test(a)).length === 2,
    `with 'dedup', no copy does: the shortest way to ask twice is a second Charge, once the first order ended (${show(r2)})`);
  const steps = [
    { type: "env_send", port: "cli", msg: "Charge", values: [] },
    { type: "dup", port: "cli", queue: "to_component", index: 0 },
    { type: "deliver", port: "cli" },
    { type: "env_receive", port: "risk" },
    { type: "env_send", port: "risk", msg: "Yes", values: [] },
    { type: "dup", port: "risk", queue: "to_component", index: 0 },
    { type: "deliver", port: "risk" },
    { type: "deliver", port: "risk" },
    { type: "deliver", port: "cli" },
  ].map((act) => ({ act }));
  const run = runComponent(svc("dedup").replace("dup 1", "dup 2"), comp, { trace: steps as never });
  const said = run.result === "error" ? [run.message] : run.steps.map((st) => st.action);
  line(said[8] === "runtime discards the copy of risk?Yes", `a copy of the exchange's reply is discarded, not taken as an answer (${said[8]})`);
  // the record holds the replies of the copy's own handler: here none (Ok came from the handler of risk?Yes)
  line(/^runtime answers the copy of cli\?Charge with the replies it recorded/.test(said[9] ?? "") && run.result !== "error" && JSON.stringify(run.steps[9].in_flight) === JSON.stringify({ "from the component on 'cli'": ["Ok"] }),
    `the copy of Charge runs no handler, and its handler sent no reply on 'cli': nothing more is sent (${said[9]})`);
  const direct = comp.replace("on cli?Charge { send risk!Ask }", "on cli?Charge { send cli!Ok }").replace("on risk?Yes { send cli!Ok }", "on risk?Yes { }");
  const run2 = runComponent(svc("dedup"), direct, { trace: steps.slice(0, 3).concat([{ act: { type: "deliver", port: "cli" } }]) as never });
  line(run2.result !== "error" && /^runtime answers the copy/.test(run2.steps[4]?.action ?? "") && JSON.stringify(run2.steps[4].in_flight) === JSON.stringify({ "from the component on 'cli'": ["Ok", "Ok"] }),
    `a handler that replies at once: the copy is answered with a copy of that reply (${run2.result === "error" ? run2.message : JSON.stringify(run2.steps[4]?.in_flight)})`);
}

console.log("[what the typechecker rejects]");
{
  const base = (contractKey: string, port: string, extra = "") => `
type K = opaque
contract C {
${contractKey}
  message M
  message R
  protocol { initial S  S ? M -> T  T ! R -> S }
}
service Svc {
${port}
${extra}
}
`;
  const comp = (head: string, body: string) => `
component Impl for Svc${head} {
${body}
}
`;
  const cases: [string, string, string, string][] = [
    ["a key of a non-opaque type", base("  key id: int[0..2]", "  provides p: C max 1"), comp("", ""), "must be an opaque type"],
    ["a keyed port without max", base("  key id: K", "  provides p: C"), comp("", "  on p[k]?M { send p[k]!R }"), "write after the contract 'max N'"],
    ["max on an unkeyed port", base("", "  provides p: C max 1"), comp("", ""), "max"],
    ["dedup on a requires port", base("  key id: K", "  requires p: C max 1 dedup"), comp("", ""), "'dedup' applies to a 'provides' port"],
    ["an event '~' other than Refused", base("  key id: K", "  provides p: C max 1", "  property x: never p~Gone"), comp("", ""), "the '~' events are 'p~Refused'"],
    ["'~Refused' on a port without max", base("  key exchange", "  provides p: C", "  property x: never p~Refused"), comp("", ""), "needs 'max'"],
    ["a key in a property without 'for each'", base("  key id: K", "  provides p: C max 1", "  property x: at_most 1 p[k]!R"), comp("", ""), "needs 'for each k:'"],
    ["a keyed send without its key", base("  key id: K", "  provides p: C max 1"), comp("", "  on p[k]?M { send p!R }"), "write 'send p[key]!R'"],
    ["a key on an exchange port", base("  key exchange", "  provides p: C"), comp("", "  on p[k]?M { send p!R }"), "is hidden ('key exchange')"],
    ["comparing with new", base("  key id: K", "  provides p: C max 1"), comp("", "  var v: K\n  on p[k]?M { if v == new { } send p[k]!R }"), "assign it to a variable first"],
    ["a per type that is not opaque", base("  key id: K", "  provides p: C"), comp(" per id: int[0..1]", ""), "must be an opaque type"],
  ];
  for (const [what, s, c, frag] of cases) {
    const r = check(s, c);
    const msg = r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : r.result;
    line(r.result === "error" && msg.includes(frag), `rejected: ${what} (${msg.slice(0, 110)})`);
  }
}

console.log("[the runtime: openings at max + 1 entries (L0-F3), and the records the model keeps (L0-F4)]");
{
  const { Runtime } = await import("../src/runtime/index.js");
  const { load, loadGenerated } = await import("../../../test/conformance/harness.js");
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-keyed-rt-"));
  const ev = (d: { events: { key?: unknown; dir: string; msg: string }[] }) => d.events.map((e) => `${e.key}${e.dir}${e.msg}`).join(" ");
  {
    // max 1: #k1 closes with its Resp in flight (an entry still), #k2 is open. A third client's opening finds max + 1
    // entries, where the model's peer has taken the Resp and #k1 is forgotten (L0-F13): it is the model's refusal at once
    const g = await loadGenerated(load(`
type K = opaque
contract C {
  key k: K
  message Req(now: bool)
  message Resp
  queue 1
  protocol { initial I  I ? Req -> W  W ! Resp -> D }
}
service S { provides p: C max 1  dedup }
`, "component X for S { on p[k]?Req(now) { if now { send p[k]!Resp } } }"), dir, "cap");
    const out: { port: string; id: string }[] = [];
    const rt = new Runtime(g, { output: (o) => { out.push(o); } });
    rt.receive("e", "p", "Req", [true], { key: "#k1", id: "a" });
    rt.receive("e", "p", "Req", [false], { key: "#k2", id: "b" });
    const c = rt.receive("e", "p", "Req", [true], { key: "#k3", id: "c" });
    line(c.outcome === "refused" && ev(c) === "#k3~Refused" && out.length === 1, `an opening at max + 1 entries, one closed with its reply in flight, is the model's refusal (${c.outcome} [${ev(c)}])`);
    const again = rt.receive("e", "p", "Req", [true], { key: "#k3", id: "c" });
    line(again.outcome === "refused" && ev(again) === "#k3~Refused", `the same opening with the same id is refused again, not a copy (${again.outcome} [${ev(again)}])`);
    const reopen = rt.receive("e", "p", "Req", [true], { key: "#k1", id: "d" });
    line(reopen.outcome === "refused", `a new opening of the closed #k1 counts against max as any (${reopen.outcome})`);
  }
  {
    // what a client that takes no reply can make the port hold is bounded: max + 1 entries and 64 more. Then an opening
    // waits, with a notice that names no key, and is taken once a reply settles
    const g = await loadGenerated(load(`
type K = opaque
contract C {
  key k: K
  message Req
  message Resp
  queue 1
  protocol { initial I  I ? Req -> W  W ! Resp -> D }
}
service S { provides p: C max 1  dedup }
`, "component X for S { on p[k]?Req { send p[k]!Resp } }"), dir, "ahead");
    const out: string[] = [], told: string[] = [];
    const rt = new Runtime(g, { output: (o) => { out.push(o.id); }, onNotice: (x) => { told.push(x); } });
    const open = (n: number) => rt.receive("e", "p", "Req", [], { key: `#c${n}`, id: `c${n}` }).outcome;
    const got = Array.from({ length: 66 }, (_x, n) => open(n));
    const before = JSON.stringify(rt.snapshot("e")), held = [open(66), open(66), open(66)];
    const same = JSON.stringify(rt.snapshot("e")) === before;
    rt.settle("e", "p", out[0]);
    const then = open(66);
    line(got.every((x) => x === "received") && held.every((x) => x === "deferred") && same && then === "received", `with 66 conversations whose reply is in flight, one more opening is ${held.join(", ")}${same ? "" : ", CHANGED"}; once a reply settled, ${then}`);
    line(told.length === 2 && told.every((x) => x.includes("port 'p'") && !x.includes("#c")), `a notice at the 1st and the 2nd, none at the 3rd, naming the port and no key: ${told.join(" | ")}`);
  }
  {
    // 70 conversations alive on a dedup port: the record of each client's last message stays (the model keeps it)
    const g = await loadGenerated(load(`
type K = opaque
contract C {
  key k: K
  message Req
  message Ok
  queue 1
  protocol { initial I  I ? Req -> W  W ! Ok -> I }
}
service S { provides p: C max 70 dedup  faults { dup 1 on p } }
`, "component X for S { var n: int[0..100] = 0  on p[k]?Req { if n < 100 { n = n + 1 }  send p[k]!Ok } }"), dir, "records");
    const out: { port: string; id: string }[] = [];
    const rt = new Runtime(g, { output: (o) => { out.push(o); } });
    for (let k = 1; k <= 70; k++) {
      rt.receive("e", "p", "Req", [], { key: `#k${k}`, id: `r${k}` });
      for (const o of out.splice(0)) rt.settle("e", o.port, o.id);
    }
    const copies = [1, 2, 35, 70].map((k) => rt.receive("e", "p", "Req", [], { key: `#k${k}`, id: `r${k}` }).outcome);
    line(copies.every((o) => o === "replayed") && rt.snapshot("e").variables.n === 70, `copies of the first, middle and last of 70 conversations' last requests are replayed (${copies.join()}, n = ${rt.snapshot("e").variables.n})`);
    // a second request on #k1 replaces its last message: the first one's record is the model's no longer, and goes
    // once 64 newer records are kept besides those the model keeps
    rt.receive("e", "p", "Req", [], { key: "#k1", id: "s1" });
    for (const o of out.splice(0)) rt.settle("e", o.port, o.id);
    const dd = (rt as unknown as { instances: Map<string, { state: { dd: unknown[] } }> }).instances.get("e")!.state.dd.length;
    line(dd === 71, `the records: one per conversation's last request, and the one it replaced (${dd})`);
  }
  {
    // two keys: one Req on #a, then 64 on #b, each Ok settled at once; #a's Req is its client's last message, whose
    // record the model keeps however many newer records #b makes
    const g = await loadGenerated(load(`
type K = opaque
contract C {
  key k: K
  message Req
  message Ok
  queue 1
  protocol { initial I  I ? Req -> W  W ! Ok -> I }
}
service S { provides p: C max 2 dedup  faults { dup 1 on p } }
`, "component X for S { var n: int[0..100] = 0  on p[k]?Req { if n < 100 { n = n + 1 }  send p[k]!Ok } }"), dir, "records2");
    const out: { port: string; id: string }[] = [];
    const rt = new Runtime(g, { output: (o) => { out.push(o); } });
    const req = (k: string, id: string) => { const d = rt.receive("e", "p", "Req", [], { key: k, id }); for (const o of out.splice(0)) rt.settle("e", o.port, o.id); return d; };
    req("#a", "a1");
    for (let x = 1; x <= 64; x++) req("#b", `b${x}`);
    const copy = req("#a", "a1");
    line(copy.outcome === "replayed" && rt.snapshot("e").variables.n === 65, `after 64 requests on #b, a copy of #a's request is replayed (${copy.outcome}, n = ${rt.snapshot("e").variables.n})`);
  }
}

// ---- a counterexample with a pure external: viz run keeps each answer, so `new` and the environment may give other names
console.log("[the names of a counterexample with a pure external]");
{
  // the value that `new` makes third is the token; the two before it were asked about and dropped
  const TOKEN = [`type L = opaque
contract C {
  message Go
  message Tok(l: L)
  message No(l: L)
  message Use(l: L)
  message Hit
  protocol { initial I  I ? Go -> W  W ! Tok -> U  W ! No -> I  U ? Use -> V  V ! Hit -> I  V ! No -> I }
}
service S {
  provides cli: C
  external pure good(l: L): bool
  property p: never cli!Hit
}
`, `component X for S {
  var tok: L
  var x: L
  var n: int[0..2] = 0
  on cli?Go { x = new  if good(x) { if n == 2 { tok = x  send cli!Tok(x) } else { send cli!No(x)  x = none } } else { if n < 2 { n = n + 1 }  send cli!No(x)  x = none } }
  on cli?Use(l) { if l == tok { send cli!Hit } else { send cli!No(l) } }
}
`];
  // the same with a timeline, where the first build is no run of viz run
  const LINE = [`type H = timeline back 1 max 1\n${TOKEN[0].replace("message Go\n", "message Go(h: H[0..2])\n")}`, TOKEN[1].replace("  var x: L\n", "  var x: L\n  var hh: H\n").replace("cli?Go { x", "cli?Go(h) { hh = h  x")];
  // it breaks the property with either names, and only the steps say which are viz run's
  const OWED = [TOKEN[0].replace("never cli!Hit", "after cli!Tok respond cli!Hit"), TOKEN[1].replace("if l == tok { send cli!Hit } else { send cli!No(l) }", "send cli!No(l)")];
  // the environment brings a value that must not be the one dropped, whose answer was another
  const OTHER = [`type L = opaque
contract C {
  message Go
  message Did
  message Use(l: L)
  message Yes
  message Hit
  protocol { initial I  I ? Go -> W  W ! Did -> U  U ? Use -> V  V ! Hit -> I  V ! Yes -> I }
}
service S {
  provides cli: C
  external pure good(l: L): bool
  property p: never cli!Hit
}
`, `component X for S {
  var x: L
  var seen: bool = false
  on cli?Go { x = new  if good(x) { seen = true }  x = none  send cli!Did }
  on cli?Use(l) { if not seen or good(l) { send cli!Yes } else { send cli!Hit } }
}
`];
  // the text of the violation names a key, with time or a timeline too: the third value made, after one was dropped
  const opens = (time: string, line = false) => [`type L = opaque
${line ? "type H = timeline back 1 max 1\n" : ""}contract C {
  message Go${line ? "(h: H[0..2])" : ""}
  message Did
  protocol { initial I  I ? Go -> W  W ! Did -> J  J ? Go -> V  V ! Did -> I }
}
contract U {
  key k: L
  message Open
  message Done
  protocol { initial I  I ? Open -> W  W ! Done -> E }
}
service S {
  provides cli: C
  requires up: U max 1
  external pure good(l: L): bool
${time}}
`, `component X for S {
  var x: L
  var y: L
${line ? "  var hh: H\n" : ""}  var n: bool = false
  on cli?Go${line ? "(h)" : ""} { ${line ? "hh = h  " : ""}x = new  if not n { n = true  if good(x) { }  x = none } else { y = new  send up[x]!Open  send up[y]!Open }  send cli!Did }
  on up[k]?Done { }
}
`];
  // the runs past a cut (D6) that the first build lists, 4,097 of them, are not counted against the second
  const CUT = [`type L = opaque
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
  external q(x: int[0..20]): bool
  external pure good(l: L): bool
  property p: never cli!Out
}
`, `component X for S {
  var s: set int[2..5] max 2
  var seen: bool
  var first: int[0..5]
  var hits: int[0..1]
  var t: L
  on cli?Hi(v) { if v == 5 { add v to s }  t = new  if good(t) { }  t = none }
  on cli?Lo(v) { if v == 2 { add v to s }  t = new }
  on cli?Go {
    seen = false
    for x in s { if not seen { first = x  seen = true } }
    if size(s) == 2 { if first == 5 { ${Array.from({ length: 13 }, (_, i) => `if q(${i + 1}) { hits = 1 }`).join("  ")} }  send cli!Out }
  }
}
`];
  // an ordered value in the gap where a dropped one was, with time
  const GAP = [`type K = opaque
type O = ordered
contract C {
  key k: K
  message Ask(o: O)
  message Yes
  message Busy
  protocol { initial I  I ? Ask -> W  W ! Yes -> E  W ! Busy -> E }
  request Ask -> Yes within 1ms else Busy
}
service S {
  provides cli: C max 1
  external pure ok(o: O): bool
  property p: never cli!Busy
  time { timer lag 0ms }
}
`, `component X for S {
  var tok: K
  timer t
  on t { if tok == none { tok = new } }
  on cli[k]?Ask(o) { if ok(o) { start t after 1ms  send cli[k]!Yes } else { if k == tok { send cli[k]!Busy } else { send cli[k]!Yes } } }
}
`];
  // the environment brings a value after another was made, asked about and dropped in one step
  const dropped = (time: string) => [`type L = opaque
contract C {
  message Go
  message Did
  message Use(l: L)
  message Hit
  protocol { initial I  I ? Go -> W  W ! Did -> U  U ? Use -> V  V ! Hit -> I }
}
service S {
  provides cli: C
  external pure good(l: L): bool
  property p: never cli!Hit
${time}}
`, `component X for S {
  var x: L
  on cli?Go { x = new  if good(x) { x = none }  x = none  send cli!Did }
  on cli?Use(l) { send cli!Hit }
}
`];
  // the keys are in the steps' protocols and events only: the variables hold them no more
  const gone = opens("  time { timer lag 0ms }\n").map((x) => x.replace("send up[x]!Open  send up[y]!Open", "send up[x]!Open  x = none  send up[y]!Open  y = none"));
  const wrong = (c: typeof check): string => {
    for (const [what, [s, x], used] of [["a value made after two were dropped", TOKEN, ""], ["the same, with a timeline", LINE, ""], ["the same, with an answer owed", OWED, ""],
      ["a value brought with another answer", OTHER, ""], ["an ordered value, with time", GAP, ""], ["a value brought after one was dropped", dropped(""), "#1"], ["a value brought after one was dropped, with time", dropped("  time { timer lag 0ms }\n"), "#1"]] as [string, string[], string][]) {
      let r: R;
      try { r = c(s, x); } catch (e) { return `${what}: ${(e as Error).message.slice(0, 100)}`; }
      if (r.result !== "violation" || r.property !== "p") return `${what}: ${show(r)}`;
      const v = runComponent(s, x, { trace: r.steps });
      if (v.result !== "violation" || JSON.stringify(v.steps) !== JSON.stringify(r.steps)) return `${what}: viz run gives ${v.result}, or other names`;
      const use = r.steps.map((y) => y.act as { msg?: string; values?: unknown[] } | undefined).find((y) => y?.msg === "Use");
      if (used && use?.values?.[0] !== used) return `${what}: it is named ${String(use?.values?.[0])}`;
    }
    for (const [what, [s, x]] of [["", opens("")], [", with time", opens("  time { timer lag 0ms }\n")], [", with a timeline", opens("", true)], [", in the protocols only", gone]] as [string, string[]][]) {
      let r: R;
      try { r = c(s, x); } catch (e) { return `a key too many${what}: ${(e as Error).message.slice(0, 100)}`; }
      if (r.result !== "violation" || r.kind !== "too_many_conversations") return `a key too many${what}: ${show(r)}`;
      const key = /up\[(#\d+)\]!Open$/.exec(r.steps.at(-1)!.events!.at(-1)!)?.[1];
      if (!r.detail!.includes(`with key "${key}" while 1 were open`)) return `a key too many${what}: the steps open ${key}, and the text says: ${r.detail}`;
    }
    const cut = c(CUT[0], CUT[1], { maxStates: 6_000 });
    if (cut.result !== "violation") return `a trace built twice past a cut: ${cut.result} ${"reason" in cut ? cut.reason : ""}`;
    return "";
  };
  const bad = wrong(check);
  line(!bad, bad || "viz run gives each counterexample, name by name, and the text of the violation has the same names");
  await eachMutant([
    { name: "the counterexample keeps the names of the search", file: "check/keyed.ts", from: "{ ...sem.opts, noteForgotten: true });\n    return checked();", to: "{ ...sem.opts });\n    return checked();" },
    { name: "the runs past a cut of the first build are counted in the second", file: "check/keyed.ts", from: "not the second one's\n      cutRuns = 0;", to: "not the second one's" },
    { name: "the names of a build with time or a timeline are not compared", file: "check/keyed.ts", from: "    if (!forgets) return;\n", to: "    return;\n" },
    { name: "only the names of the variables are compared", file: "check/keyed.ts", from: "JSON.stringify([x.variables, x.protocol, x.timers, x.events, x.externals, x.in_flight])", to: "JSON.stringify([x.variables])" },
    { name: "only what is broken is compared, not the steps", file: "check/keyed.ts", from: " && r.steps.every((x, i) => JSON.stringify(x) === JSON.stringify(ran.steps[i])) && (ran.steps.length", to: " && (ran.steps.length" },
    { name: "the environment brings the name of a value that was dropped", file: "check/keyed.ts", from: "(s.fg ?? []).slice(k).filter((x) => x[0] === \"#\");", to: "[];" },
    { name: "the values forgotten at a step take the place of those before", file: "run/step.ts", from: "[...new Set([...(s.fg ?? []), ...own])]", to: "[...new Set(own)]" },
    { name: "a build with a timeline that viz run does not give ends the check", file: "check/keyed.ts", from: "throw Object.assign(new NotReproduced(`internal error: viz run does not reproduce the counterexample on the timelines", to: "throw Object.assign(new Error(`internal error: viz run does not reproduce the counterexample on the timelines" },
    { name: "every counterexample is built again", file: "check/keyed.ts", from: "try { return checked(); }", to: "try { if (forgets) throw new NotReproduced(); return checked(); }" },
  ], (m, mutated) => { const why = wrong(mutated); line(!!why, `the mutation '${m.name}' fails: ${why || "nothing fails"}`); });
  // a second build that has wrong names (here one that notes nothing) is an internal error, never a counterexample
  const unnoted = { name: "the second build notes nothing", file: "check/keyed.ts" as const, from: "{ ...sem.opts, noteForgotten: true });\n    return checked();", to: "{ ...sem.opts });\n    return checked();" };
  await eachMutant([unnoted, { ...unnoted, name: "and is given as it is", also: [["    return checked();\n  };", "    return build(id, f, count);\n  };"]] }], (m, mutated) => {
    let said: string;
    try { const r = mutated(TOKEN[0], TOKEN[1]); said = r.result === "violation" ? `a counterexample, for which viz run gives ${runComponent(TOKEN[0], TOKEN[1], { trace: r.steps }).result}` : show(r); } catch (e) { said = (e as Error).message; }
    line(m.also ? said === "a counterexample, for which viz run gives stopped" : /^internal error: viz run does not reproduce the counterexample step for step/.test(said), `${m.name}: ${said.slice(0, 120)}`);
  });
}

// Two values of a set with no name left in the variables have the same place in the stored form, which keeps them in the order
// they have: the replay's, the order they came in, is not the search's (item3-proof.md, 9.1)
console.log("[a counterexample with two entries that only a message tells apart]");
{
  const service = (items = "", types = "", go = "") => `type L = opaque
${types}contract C {
  message Go${go}
  message Use(l: L)
  message Yes
  protocol { initial I  I ? Go -> W  I ? Use -> W  W ! Yes -> I }
}
service S {
  provides cli: C
${items}}
`;
  const component = (o: { vars?: string; add?: string; arg?: string; go?: string; use?: string } = {}) => `component X for S {
  var x: L
${o.vars ?? "  var s: set L max 2\n"}  on cli?Go${o.arg ?? ""} { ${o.go ?? ""}if x != none { ${o.add ?? "add x to s"} }  send cli!Yes }
  on cli?Use(l) { ${o.use ?? ""}x = new  send cli!Yes }
}
`;
  const time = "  time { timer lag 0ms }\n", calls = Array.from({ length: 13 }, (_, i) => `if q(${i + 1}) { hit = true }`).join("  ");
  const programs: [string, string, string][] = [
    ["a set", service(), component()],
    ["a map", service(), component({ vars: "  var s: map L -> { n: int[0..1] } max 2\n", add: "s[x] = { n: 0 }" })],
    ["a set, with a pure external", service("  external pure good(l: L): bool\n"), component()],
    ["a set, with time", service(time), component()],
    ["a map of instants", service(time), component({ vars: "  var s: map L -> { t: time } max 2\n", add: "s[x] = { t: now }" })],
    ["a set, with a timeline", service("", "type H = timeline back 1 max 1\n", "(h: H[0..2])"), component({ vars: "  var s: set L max 2\n  var hh: H\n", arg: "(h)", go: "hh = h  " })],
    ["a set that a 'for' reads", service(), component({ vars: "  var s: set L max 2\n  var y: L\n", use: "for e in s { y = e }  " })],
    ["a set, past a cut", service("  external q(x: int[0..20]): bool\n"), component({ vars: "  var s: set L max 2\n  var y: L\n  var hit: bool = false\n", use: `y = none  for e in s { if y == none { y = e } }  if size(s) == 2 { if y == l { ${calls} } }  y = none  ` })],
  ];
  // tied entries whose place needs more: the names an earlier set gives (two), the ranks of ordered values (ranked), the
  // second build, with the notes of forgotten values (noted), and the budget of the runs past a cut (late)
  const hit = (msgs = "", trans = "", items = "") => `type L = opaque
type O = ordered
contract C {
  message Go
  message Use(l: L)
${msgs}  message Yes
  message Hit
  protocol { initial I  I ? Go -> W  I ? Use -> W  ${trans}W ! Yes -> I  W ! Hit -> I }
}
service S {
  provides cli: C
  property p: never cli!Hit
${items}}
`;
  const named = (o: { top?: number; vars?: string; end?: string } = {}) => `component X for S {
  var n: int[0..${o.top ?? 2}] = 0
${o.vars ?? ""}  var x: L
  var y: L
  var s: set L max 1
  var m: map L -> { k: int[0..1] } max 2
  on cli?Go { if n == 0 { x = new  y = new  m[y] = { k: 0 }  m[x] = { k: 0 }  add x to s  x = none  y = none  n = 1 }
    ${o.end ?? "if n == 2 { send cli!Hit } else { send cli!Yes }"} }
  on cli?Use(l) { if n == 1 and l in s { remove l from s  n = 2 }  send cli!Yes }
}
`;
  const ranked = `component X for S {
  var n: int[0..3] = 0
  var w: O
  var m: map L -> { o: O } max 2
  on cli?Go { if n == 3 { send cli!Hit } else { send cli!Yes } }
  on cli?Put(l, o) { if n == 0 { m[l] = { o: o }  w = o  n = 1 } else { if n == 1 and o < w and not (l in m) { m[l] = { o: o }  w = none  n = 2 } }  send cli!Yes }
  on cli?Use(l) { if n == 2 and l in m { if (all e in m: m[e].o >= m[l].o) { for e in m { m[e].o = none }  n = 3 } }  send cli!Yes }
}
`;
  const noted = "if n == 4 { send cli!Hit } else { if n == 2 { x = new  if good(x) { } else { n = 3 }  x = none } else { if n == 3 { x = new  if good(x) { y = x  n = 4 }  x = none } }  send cli!Yes }";
  programs.push(
    ["entries named by an earlier set", hit(), named()],
    ["entries of ordered values", hit("  message Put(l: L, o: O)\n", "I ? Put -> W  "), ranked],
    ["entries, and a pure external asked about values forgotten", hit("", "", "  external pure good(l: L): bool\n"), named({ top: 4, end: noted })],
  );
  const LATE = [hit("", "", "  external q(x: int[0..20]): bool\n"), named({ top: 3, vars: "  var hit: bool = false\n", end: `if n == 3 { send cli!Hit } else { if n == 2 { n = 3  if q(0) { ${calls} } }  send cli!Yes }` })] as const;
  const wrong = (c: typeof check): string => {
    const late = c(LATE[0], LATE[1], { maxStates: 2000 });
    if (late.result !== "inconclusive" || late.code !== "limit.trace_rebuild") return `more runs past a cut than the budget: ${show(late)}`;
    for (const [what, s, x] of programs) {
      let r: R;
      try { r = c(s, x); } catch (e) { return `${what}: ${(e as Error).message.slice(0, 100)}`; }
      if (r.result !== "violation" || !(s.includes("property p") ? r.kind === "property" : r.kind === "runtime_error" && r.detail?.includes("'s' is full (max 2)"))) return `${what}: ${show(r)}`;
      const v = runComponent(s, x, { trace: r.steps });
      if (v.result !== "violation" || JSON.stringify(v.steps) !== JSON.stringify(r.steps)) return `${what}: viz run gives ${v.result}, or other steps`;
    }
    return "";
  };
  const bad = wrong(check);
  line(!bad, bad || `${programs.length} programs: viz run gives each counterexample`);
  await eachMutant([
    { name: "the replay goes by the stored forms alone", file: "check/keyed.ts", from: "      paired = !cut;\n", to: "      paired = false;\n      if (!cut) throw new ReplayMiss(\"internal error: the counterexample cannot be replayed\");\n" },
    { name: "a replay past a cut that misses ends the check", file: "check/keyed.ts", from: "if (cut && e2 instanceof ReplayMiss && !(e2 instanceof ReplayBudget))", to: "if (cut && !e2)" },
    { name: "the mate keeps the order of the step, not the stored one", file: "check/keyed.ts", from: "if (paired) mate = asStored(beside, formed(beside, x), true);", to: "if (paired) mate = beside;" },
    { name: "the ranks of ordered values are left out of the stored order", file: "check/keyed.ts", from: "vmap, (y) => omap.get(y), false, order", to: "vmap, (y) => (order ? undefined : omap.get(y)), false, order" },
    { name: "a map or a set names no value for the ones after it", file: "check/keyed.ts", from: "sortEntries(x as unknown[], vmap, (y) => omap", to: "sortEntries(x as unknown[], order ? new Map([...vmap].filter(([y]) => ![...colls].some((c) => JSON.stringify(s.v[c]).includes(JSON.stringify(y))))) : vmap, (y) => omap" },
    { name: "the replay by pairs has no bound", file: "check/keyed.ts", from: "else if (++cutRuns > maxStates)", to: "else if (!paired && ++cutRuns > maxStates)" },
    { name: "the replay by pairs ends in an error at its bound", file: "check/keyed.ts", from: "if (!(e2 instanceof ReplayBudget)) throw e2;", to: "if (!(e2 instanceof ReplayBudget) || paired) throw e2;" },
    { name: "the replay by pairs is not built again with the notes", file: "check/keyed.ts", from: "if (!(e instanceof NotReproduced)) throw e; }", to: "if (!(e instanceof NotReproduced) || paired) throw e; }" },
    { name: "the mate has the order of the run", file: "check/keyed.ts", from: "{ const y = orderedAs(x.n, to.n); if", to: "{ const y = orderedAs(x.n, x.n) && x.n; if" },
  ], (m, mutated) => { let why: string; try { why = wrong(mutated); } catch (e) { why = (e as Error).message.slice(0, 100); } line(!!why, `the mutation '${m.name}' fails: ${why || "nothing fails"}`); });
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
