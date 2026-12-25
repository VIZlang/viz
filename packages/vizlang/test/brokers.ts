// Brokers (0.1, F9) and the durable profile (F10): std/broker.viz, `redeliver on p`, `dead_letter N on p` and the
// event `p~DeadLetter`, in viz check (against the reference explorer), viz run, and the warning of `durable`.
// AT10: `dead_letter 3` makes `never jobs~DeadLetter` fail only when the handler can Nack three times.
//   tsx test/brokers.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check, runComponent } from "../src/check/oracle.js";
import { referenceKeyed } from "./differential/reference.js";
import { Runtime } from "../src/runtime/index.js";
import { parse } from "../src/lang/parser.js";
import { buildModel, type Value } from "../src/lang/typecheck.js";
import { DslComponent } from "../src/check/impl.js";
import { Semantics, State } from "../src/run/step.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => {
  if (ok) passes++; else failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};
type R = ReturnType<typeof check>;
const errs = (r: R) => (r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : "");
const show = (r: R) => r.result === "violation" ? `violation ${r.kind}${r.property ? ` of ${r.property}` : ""} in ${r.steps.length} steps` : r.result === "error" ? `error: ${errs(r)}` : r.result;

const STD = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "std", "broker.viz"), "utf8");
const svc = (faults: string, props: string, extra = "") => `${STD}
service Worker {
  provides jobs: Deliver max 1
${extra}  external ok(b: Body): bool
  faults { ${faults} }
${props}}
`;
const comp = (job: string, vars = "") => `
component W for Worker {
${vars}  on jobs[m]?Job(b) { ${job} }
}
`;

/** the checker's verdict, the reference's at the same level, and the counterexample replayed by viz run */
function agree(name: string, s: string, c: string, want: "proved" | "violation") {
  const r = check(s, c);
  const ref = referenceKeyed(s, c, { maxStates: 1_000_000 });
  let ok = r.result === want, why = show(r);
  if (r.result === "proved") ok &&= ref.result === "proved";
  else if (r.result === "violation") {
    ok &&= ref.result === "violation" && ref.level === r.steps.length - 2 && ref.failures.some((f) => f.kind === r.kind && f.property === r.property);
    const run = runComponent(s, c, { trace: r.steps });
    const same = run.result === "violation" && JSON.stringify(run.steps) === JSON.stringify(r.steps);
    ok &&= same;
    why += same ? ", replayed by viz run" : `, viz run gives ${run.result}`;
  }
  why += `; reference ${ref.result}${ref.result === "violation" ? ` at level ${ref.level}` : ""}`;
  line(ok, `${name}: ${why}`);
  return r;
}

console.log("[the language]");
{
  const bad = (faults: string, props: string, re: RegExp, what: string, extra = "") => {
    const r = check(svc(faults, props, extra), comp("send jobs[m]!Ack"));
    line(r.result === "error" && re.test(errs(r)), `${what}: ${errs(r) || r.result}`);
  };
  bad("redeliver on nope", "", /there is no port 'nope'/, "an unknown port");
  bad("redeliver on out", "", /the port is one it provides/, "a requires port", "  requires out: Publish max 1\n");
  bad("dead_letter 0 on jobs", "", /N is at least 1/, "dead_letter 0");
  bad("redeliver on jobs, redeliver on jobs", "", /'redeliver' on port 'jobs' twice/, "redeliver twice");
  bad("redeliver on jobs", "  property p: never jobs~DeadLetter\n", /needs 'dead_letter N on jobs'/, "~DeadLetter without dead_letter");
  bad("dead_letter 2 on jobs", "  property p: never jobs~Lost\n", /the '~' events are/, "an unknown ~ event");
  const plain = check(`${STD}
contract Bare {
  message Job(b: Body)
  message Ack
  queue 1
  protocol { initial R  R ? Job -> W  W ! Ack -> R }
}
service S {
  provides jobs: Bare
  faults { redeliver on jobs }
}
`, `component C for S { on jobs?Job(b) { send jobs!Ack } }`);
  line(plain.result === "error" && /needs 'key k: K'/.test(errs(plain)), `a port without key: ${errs(plain)}`);
  const noNack = check(`${STD}
contract OnlyAck {
  key m: MsgKey
  message Job(b: Body)
  message Ack
  queue 1
  protocol { initial R  R ? Job -> W  W ! Ack -> D }
}
service S {
  provides jobs: OnlyAck max 2
  faults { dead_letter 2 on jobs }
}
`, `component C for S { on jobs[m]?Job(b) { send jobs[m]!Ack } }`);
  line(noNack.result === "error" && /needs the message 'Nack', sent by the component/.test(errs(noNack)), `dead_letter without Nack: ${errs(noNack)}`);
  const std = check(svc("redeliver on jobs, dead_letter 3 on jobs, loss 1 on jobs", "  property handled: never jobs~DeadLetter\n", "  requires out: Publish max 1\n"), comp("send jobs[m]!Ack"));
  line(std.result !== "error", `std/broker.viz with the design's Worker: ${show(std)}`);
}

console.log("[AT10: dead_letter 3 and never jobs~DeadLetter]");
const HANDLED = "  property handled: never jobs~DeadLetter\n";
agree("a handler that always Nacks", svc("dead_letter 3 on jobs", HANDLED), comp("send jobs[m]!Nack"), "violation");
agree("a handler that Nacks when the job fails", svc("dead_letter 3 on jobs", HANDLED), comp("if ok(b) { send jobs[m]!Ack } else { send jobs[m]!Nack }"), "violation");
const twice = comp("if nacks < 2 and not ok(b) { nacks = nacks + 1  send jobs[m]!Nack } else { send jobs[m]!Ack }", "  var nacks: int[0..2] = 0\n");
agree("a handler that Nacks at most twice", svc("dead_letter 3 on jobs", HANDLED), twice, "proved");
agree("the same handler with dead_letter 2", svc("dead_letter 2 on jobs", HANDLED), twice, "violation");
agree("a handler that always Acks", svc("redeliver on jobs, dead_letter 1 on jobs", HANDLED), comp("send jobs[m]!Ack"), "proved");
{
  // the event carries the fields of the message the broker gave up on, and ends its conversation
  const s = svc("dead_letter 1 on jobs", "  property kept: jobs?Job(b) precedes each jobs~DeadLetter(b)\n");
  agree("~DeadLetter(b) binds the message's field", s, comp("send jobs[m]!Nack"), "proved");
  const r = check(svc("dead_letter 1 on jobs", HANDLED), comp("send jobs[m]!Nack"));
  const last = r.result === "violation" ? r.steps[r.steps.length - 1] as { events?: string[] } : {};
  line(r.result === "violation" && (last.events ?? []).some((e) => /~DeadLetter/.test(e)), `the trace shows the event: ${JSON.stringify(last.events)}`);
}

console.log("[redeliver]");
{
  // a component that answers later: a redelivery while it works is rejected, after a Nack it is processed again
  const later = (prop: string) => svc("redeliver on jobs", `  property ${prop}\n`, `  requires up: Work max 1
`).replace("service Worker {", `contract Work {
  key w: MsgKey
  message Do(b: Body)
  message Done
  message Fail
  queue 1
  protocol { initial I  I ? Do -> X  X ! Done -> E  X ! Fail -> E }
}
service Worker {`) ;
  const c = (onFail: string) => `
component W for Worker {
  on jobs[m]?Job(b) { send up[m]!Do(b) }
  on up[w]?Done { send jobs[w]!Ack }
  on up[w]?Fail { ${onFail} }
}
`;
  const ONCE = "once: after jobs?Job until jobs!Ack or jobs!Nack: at_most 1 jobs?Job";
  // at least once: a redelivery already on its way when the component sends Ack reaches a closed conversation, opens
  // it again and is processed a second time (here the second Ack finds the queue full)
  const twiceDone = agree("a redelivery in flight past the Ack is processed again", later(ONCE), c("send jobs[w]!Ack"), "violation");
  const acts = twiceDone.result === "violation" ? twiceDone.steps.map((st) => (st as { action: string }).action) : [];
  const again = acts.findIndex((x) => /delivers again Job/.test(x)), ack = acts.findIndex((x, k) => k > again && /up\[#1\]\?Done/.test(x));
  line(again > 0 && ack > again && acts.slice(ack + 1).some((x) => /delivers jobs\[#1\]\?Job/.test(x)), `the counterexample: the redelivery, the Ack, then the copy delivered again (steps ${again}, ${ack})`);
  agree("after a Nack the message comes again", later("again: after jobs!Nack never jobs?Job"), c("send jobs[w]!Nack"), "violation");
  // viz run: a redelivered copy delivered while the component works is rejected
  const trace = [
    { act: { type: "env_send", port: "jobs", key: "#1", msg: "Job", values: ["#2"] } },
    { act: { type: "deliver", port: "jobs", key: "#1" } },
    { act: { type: "redeliver", port: "jobs", key: "#1" } },
    { act: { type: "deliver", port: "jobs", key: "#1" } },
  ];
  const run = runComponent(later(ONCE), c("send jobs[w]!Ack"), { trace }) as unknown as { result: string; steps: { action: string }[] };
  const ran = run.steps.map((st) => st.action);
  line(ran.some((a) => /delivers again Job\(b="#2"\), not acknowledged \(redeliver\)/.test(a)) && /rejects/.test(ran[ran.length - 1] ?? ""),
    `viz run: ${ran.slice(3).join(" / ")}`);
}

console.log("[review cases]");
{
  // the words are not reserved: a port named redeliver stays a port in a list of `on`
  const named = check(`${STD}
contract Bare {
  message Job(b: Body)
  queue 1
  protocol { initial R  R ? Job -> R }
}
service S {
  provides jobs: Bare
  provides redeliver: Bare
  faults { loss 1 on jobs, redeliver }
}
`, `component C for S { on jobs?Job(b) { }  on redeliver?Job(b) { } }`);
  line(named.result === "proved", `a port named redeliver in 'loss 1 on jobs, redeliver': ${show(named)}`);
  const reorderPort = check(`${STD}
contract Bare {
  message Job(b: Body)
  queue 1
  protocol { initial R  R ? Job -> R }
}
service S {
  provides jobs: Deliver max 1
  provides reorder: Deliver max 1
  faults { redeliver on jobs, reorder, reorder 1 on jobs }
}
`, `component C for S { on jobs[m]?Job(b) { send jobs[m]!Ack }  on reorder[m]?Job(b) { send reorder[m]!Ack } }`);
  line(reorderPort.result !== "error", `a port named reorder in 'redeliver on jobs, reorder, reorder 1 on jobs': ${show(reorderPort)}`);
  // a port named constructor gets its own settings (one named __proto__ is refused), and neither leaves a trace for the
  // next program
  for (const nm of ["__proto__", "constructor"]) {
    const odd = check(svc(`redeliver on ${nm}`, "", `  provides ${nm}: Deliver max 1\n`), `
component W for Worker {
  on jobs[m]?Job(b) { send jobs[m]!Ack }
  on ${nm}[m]?Job(b) { send ${nm}[m]!Ack }
}
`);
    const after = check(svc("redeliver on jobs", ""), comp("send jobs[m]!Ack"));
    // `__proto__` is a reserved port name since PO17's F4 (docs/design/po17-o7.md): refused, with type.reserved_name
    const want = nm === "__proto__" ? odd.result === "error" && (odd.errors[0] as { code?: string }).code === "type.reserved_name" : odd.result === "proved";
    line(want && after.result === "proved", `a port named ${nm}: ${show(odd)}; then an ordinary program: ${show(after)}`);
  }
  // a `per` component: the events of the instance's port carry no key, and its Ack and Nack still count
  const perSvc = `${STD}
service Worker {
  provides jobs: Deliver
  faults { redeliver on jobs, dead_letter 2 on jobs }
}
`;
  const perComp = (reply: string) => `
component W for Worker per m: MsgKey {
  on jobs?Job(b) { send jobs!${reply} }
}
`;
  type Run = { result: string; reason?: string; message?: string; steps: { events?: string[] }[] };
  const nack = runComponent(perSvc, perComp("Nack"), { trace: [
    { act: { type: "env_send", port: "jobs", msg: "Job", values: ["#2"] } },
    { act: { type: "deliver", port: "jobs" } },
    { act: { type: "env_receive", port: "jobs" } },
    { act: { type: "redeliver", port: "jobs" } },
    { act: { type: "deliver", port: "jobs" } },
  ] }) as unknown as Run;
  const ev = nack.steps.flatMap((st) => st.events ?? []);
  line(ev.includes("jobs~DeadLetter"), `a per component: the second Nack, after a redelivery, is a dead letter (${ev.join(", ")})`);
  const ack = runComponent(perSvc, perComp("Ack"), { trace: [
    { act: { type: "env_send", port: "jobs", msg: "Job", values: ["#2"] } },
    { act: { type: "deliver", port: "jobs" } },
    { act: { type: "redeliver", port: "jobs" } },
  ] }) as unknown as Run;
  line(ack.result !== "ok" && /not enabled/.test(JSON.stringify(ack)), `a per component: after Ack there is no redelivery (${ack.result}: ${(ack.message ?? ack.reason ?? "").slice(0, 120)})`);
}

console.log("[dedup with redeliver]");
{
  // a record stays while the broker may still redeliver its message, even once the client's last message is another
  const loop = `${STD}
contract Loop {
  key m: MsgKey
  message Job(b: Body)
  message Ack
  queue 2
  protocol { initial R  R ? Job -> W  W ? Job -> W  W ! Ack -> R }
}
service S {
  provides jobs: Loop max 1 dedup
  faults { redeliver on jobs }
}
`;
  const handler = `component C for S { on jobs[m]?Job(b) { } }`;
  // the step function itself: the first Job handled (its record, and `rd`), then a second one sent before any Ack
  const model = buildModel(parse(loop, "service"), parse(handler, "component"));
  const sem = new Semantics(model.service, new DslComponent(model.component!, model.service), {});
  const go = (st: State, a: object) => { const r = sem.step(st, a as never); if (r.k !== "ok") throw new Error(`${JSON.stringify(a)}: ${r.k}`); return r.state; };
  let st = (sem.initial() as { state: State }).state;
  st = go(st, { type: "env_send", port: "jobs", key: "#1", msg: "Job", values: ["#2"] });
  st = go(st, { type: "deliver", port: "jobs", key: "#1" });
  const firstId = st.dd![0]?.id;
  st = go(st, { type: "env_send", port: "jobs", key: "#1", msg: "Job", values: ["#3"] });
  line(firstId !== undefined && st.dd!.some((r) => r.id === firstId), `the first Job's record stays while the broker may redeliver it, though the client's last message is the second (${JSON.stringify(st.dd)})`);
  // a redelivery needs an empty queue and the replies taken: not while the second Job waits
  const values = (t: { k: string; values?: string[] }) => (t.k === "opaque" ? ["#2", "#3", "#4"] : t.k === "bool" ? [false, true] : []) as never[];
  line(!sem.enabled(st, values as never).some((a) => a.type === "redeliver"), "no redelivery while the second Job waits in the queue");
  // after it, the redelivered copy of the message the component has not acknowledged is answered from its record
  const run = runComponent(loop, handler, { trace: [
    { act: { type: "env_send", port: "jobs", key: "#1", msg: "Job", values: ["#2"] } },
    { act: { type: "deliver", port: "jobs", key: "#1" } },
    { act: { type: "redeliver", port: "jobs", key: "#1" } },
    { act: { type: "deliver", port: "jobs", key: "#1" } },
  ] }) as unknown as { result: string; message?: string; steps: { action: string }[] };
  const last = run.steps[run.steps.length - 1]?.action ?? run.message ?? run.result;
  line(/replies it recorded for that message \(dedup\)/.test(last), `a redelivered copy during processing is replayed: ${last}`);
}

console.log("[redeliver: once the broker took the replies, and once]");
{
  const model = buildModel(parse(svc("redeliver on jobs", ""), "service"), parse(comp("send jobs[m]!Nack"), "component"));
  const sem = new Semantics(model.service, new DslComponent(model.component!, model.service), {});
  const go = (st: State, a: object) => { const r = sem.step(st, a as never); if (r.k !== "ok") throw new Error(`${JSON.stringify(a)}: ${r.k}`); return r.state; };
  const values = (t: { k: string }) => (t.k === "opaque" ? ["#2"] : []) as never[];
  const can = (st: State, type: string) => sem.enabled(st, values as never).some((a) => a.type === type && (a as { port: string }).port === "jobs");
  let st = (sem.initial() as { state: State }).state;
  st = go(st, { type: "env_send", port: "jobs", key: "#1", msg: "Job", values: ["#2"] });
  st = go(st, { type: "deliver", port: "jobs", key: "#1" });
  const whileNack = can(st, "redeliver");
  st = go(st, { type: "env_receive", port: "jobs", key: "#1" });
  const afterNack = can(st, "redeliver");
  st = go(st, { type: "redeliver", port: "jobs", key: "#1" });
  const sendAlso = sem.enabled(st, values as never).some((a) => a.type === "env_send" && (a as { msg: string; key?: string }).msg === "Job" && (a as { key?: string }).key === "#1");
  line(!whileNack && afterNack && !sendAlso, `no redelivery while the Nack is in flight (${whileNack}); one once the broker took it (${afterNack}); and then no new send of the same job besides (${sendAlso})`);
}

console.log("[the runtime's outgoing ids after a restart]");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-ids-"));
  const s = svc("redeliver on jobs", ""), c = comp("send jobs[m]!Ack");
  const g = await loadGenerated(load(s, c), dir, "ids");
  const firstId = () => {
    const out: string[] = [];
    const rt = new Runtime(g, { output: (o) => { out.push(o.id); } });
    rt.receive("e", "jobs", "Job", ["#b"], { key: "#k" });
    return out[0];
  };
  const before = firstId(), after = firstId();
  line(!!before && !!after && before !== after, `the first outgoing id of a runtime and of the same runtime restarted differ: ${before}, ${after}`);
}

console.log("[the runtime: a redelivery before the Nack settles (L0-F1, L0-F10)]");
{
  // the broker redelivers before the transport has settled the Nack. In the model it took the Nack first, so the queue
  // of 1 has room for the next one; a real one may deliver again after a time of its own, so the redelivery does not say
  // that the Nack reached it, and it stays in flight
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-lazy-"));
  const g = await loadGenerated(load(svc("redeliver on jobs", ""), comp("send jobs[m]!Nack")), dir, "lazy");
  const out: { port: string; id: string }[] = [];
  const rt = new Runtime(g, { externals: { ok: () => true }, output: (o) => { out.push(o); } });
  const d1 = rt.receive("e", "jobs", "Job", ["#b"], { key: "#k", id: "j1" });
  const d2 = rt.receive("e", "jobs", "Job", ["#b"], { key: "#k", id: "j1" });
  const ev = (d: { events: { msg: string }[] }) => d.events.map((e) => e.msg).join();
  const flight = () => rt.snapshot("e").in_flight["jobs[#k]"] ?? [];
  line(d1.outcome === "received" && d2.outcome === "received" && ev(d2) === "Job,Nack" && out.length === 2 && flight().join() === `${out[0].id},${out[1].id}`,
    `the redelivery is received (${d2.outcome} ${ev(d2)} ${d2.violation?.kind ?? ""}), and both Nacks are in flight`);
  rt.settle("e", "jobs", out[0].id);
  line(flight().join() === out[1]?.id, "the settlement of the first Nack leaves the second one in flight");
  // a message that does not imply the receipt settles nothing: a new job on another key
  const d3 = rt.receive("e", "jobs", "Job", ["#c"], { key: "#q", id: "j2" });
  line(d3.outcome === "refused" && flight().join() === out[1]?.id, `an opening on another key implies nothing of #k (${d3.outcome})`);
  // a lost message is not taken: the broker's state does not move, and a redelivery then implies nothing
  rt.settle("e", "jobs", out[1].id, "lost");
  const d4 = rt.receive("e", "jobs", "Job", ["#b"], { key: "#k", id: "j1" });
  line(d4.outcome === "received" && ev(d4) === "Job,Nack", `after the Nack was lost, a redelivery is received as the model's (${d4.outcome} ${ev(d4)})`);
}
{
  // a requires port: the backend's reply comes before its acknowledgement of the request, and the handler sends the
  // next request on the same queue of 1
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-lazy-req-"));
  const s = `
contract Cli { message Go  protocol { initial I  I ? Go -> I } }
contract Back { message Req  message Resp  queue 1  protocol { initial I  I ? Req -> W  W ! Resp -> I } }
service S { provides cli: Cli  requires be: Back }
`;
  const c = "component C for S { var n: int[0..2] = 0  on cli?Go { send be!Req }  on be?Resp { if n < 2 { n = n + 1  send be!Req } } }";
  const g = await loadGenerated(load(s, c), dir, "lazyreq");
  const out: { port: string; id: string }[] = [];
  const rt = new Runtime(g, { output: (o) => { out.push(o); } });
  rt.receive("e", "cli", "Go", [], { id: "g" });
  const r1 = rt.receive("e", "be", "Resp", [], { id: "r1" });
  const r2 = rt.receive("e", "be", "Resp", [], { id: "r2" });
  const r3 = rt.receive("e", "be", "Resp", [], { id: "r3" });
  const left = rt.snapshot("e").in_flight.be.length;
  const r4 = rt.receive("e", "be", "Resp", [], { id: "r4" });
  line([r1, r2, r3].every((r) => r.outcome === "received") && rt.snapshot("e").variables.n === 2 && left === 0 && r4.outcome === "rejected",
    `each Resp settles the Req it answers: ${[r1, r2, r3].map((r) => r.outcome).join(", ")}, n = ${rt.snapshot("e").variables.n}, ${left} in flight; a Resp with no Req behind it is outside the protocol (${r4.outcome})`);
}
{
  // a settlement that came before the reply it enabled: the peer took A1 before it sent M1, so after M1 it is back in
  // I and must take A2 before it can send M2. A1 is not taken again after M1 (the peer's side keeps the order of what
  // settled): M2 implies A2, and its handler's A3 fits the queue of 1
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-lazy-order-"));
  const s = `
contract Cli { message Go  protocol { initial I  I ? Go -> I } }
contract Back { message A  message M  queue 1  protocol { initial I  I ? A -> J  J ! M -> I } }
service S { provides cli: Cli  requires be: Back }
`;
  const c = "component C for S { var n: int[0..3] = 0  on cli?Go { send be!A }  on be?M { if n < 3 { n = n + 1  send be!A } } }";
  const g = await loadGenerated(load(s, c), dir, "lazyorder");
  const out: { port: string; id: string }[] = [];
  const rt = new Runtime(g, { output: (o) => { out.push(o); } });
  rt.receive("e", "cli", "Go", [], { id: "g" });
  rt.settle("e", "be", out[0].id);
  const m1 = rt.receive("e", "be", "M", [], { id: "m1" });
  const m2 = rt.receive("e", "be", "M", [], { id: "m2" });
  const flight = rt.snapshot("e").in_flight.be;
  line(m1.outcome === "received" && m2.outcome === "received" && rt.snapshot("e").variables.n === 2 && flight.length === 1 && flight[0] === out[2]?.id,
    `M1 after A1's settlement, then M2 before A2's: ${m1.outcome}, ${m2.outcome} ${m2.violation?.kind ?? ""}; n = ${rt.snapshot("e").variables.n}; only A3 in flight`);
}
{
  // a settlement that came before messages the peer sent earlier: the peer sent M, then N, then took A (state L), and
  // A's settlement reaches the runtime before M does. The runtime's own side went I !A IA ?M JA ?N L2 and sent B. P,
  // which L sends without taking anything and L2 only after taking B, is received, and B stays in flight: the peer
  // need not have taken it
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-lazy-race-"));
  const s = `
contract Cli { message Go  protocol { initial I  I ? Go -> I } }
contract Back {
  message A  message B  message M  message N  message P
  queue 2
  protocol {
    initial I
    I ! M -> J  J ! N -> K  K ? A -> L  L ! P -> Z
    I ? A -> IA  IA ! M -> JA  JA ! N -> L2  L2 ? B -> L2B  L2B ! P -> Z
  }
}
service S { provides cli: Cli  requires be: Back }
`;
  const c = "component C for S { on cli?Go { send be!A }  on be?M { }  on be?N { send be!B }  on be?P { } }";
  const g = await loadGenerated(load(s, c), dir, "lazyrace");
  const out: { port: string; id: string }[] = [];
  const rt = new Runtime(g, { output: (o) => { out.push(o); } });
  rt.receive("e", "cli", "Go", [], { id: "g" });
  rt.settle("e", "be", out[0].id);
  const got = ["M", "N", "P"].map((m) => rt.receive("e", "be", m, [], { id: m.toLowerCase() }));
  const flight = rt.snapshot("e").in_flight.be;
  line(got.every((d) => d.outcome === "received") && flight.length === 1 && flight[0] === out[1]?.id,
    `M, N, P after A's settlement: ${got.map((d) => `${d.outcome}${d.violation ? " " + d.violation.kind : ""}`).join(", ")}; in flight ${flight.length === 1 && flight[0] === out[1]?.id ? "B, not settled by P" : JSON.stringify(flight)}`);
  // the runtime knows only when B settles: then it is not in flight any more
  rt.settle("e", "be", out[1].id);
  line(rt.snapshot("e").in_flight.be.length === 0, "B's settlement takes it off the queue");
}
{
  // C4r (durable-l0.md 5.2, CX1): the same race with a C sent at P, on `queue 1` and `queue 2`. With `queue 1` the
  // peer that took A after sending M and N had two messages in flight; the explanation that took A first needs B taken
  // before P. The runtime cannot tell, and keeps B in flight; it takes P at once, and gives C the room of the run that
  // took B (L0-F9). With `queue 2` the early sends fit too, so a run has not taken B. Where the component sends C twice,
  // the two cases differ: that run has no room for the second C, and the refusal is the model's
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-c4r-"));
  const svc = (n: number, valued = false) => `
${valued ? "type V = opaque" : ""}
contract Cli { message Go  protocol { initial I  I ? Go -> I } }
contract Back {
  message A  message B  message C  message M${valued ? "(v: V)" : ""}  message N  message P
  queue ${n}
  protocol {
    initial I
    I ! M -> J  J ! N -> K  K ? A -> L  L ! P -> Q
    I ? A -> IA  IA ! M -> JA  JA ! N -> L2  L2 ? B -> L2B  L2B ! P -> Q
    Q ? C -> Z  Z ? C -> Y
  }
}
service S { provides cli: Cli  requires be: Back }
`;
  const comp = (valued = false, twice = false) => `component C for S { on cli?Go { send be!A }  on be?M${valued ? "(v)" : ""} { }
    on be?N { send be!B }  on be?P { send be!C${twice ? "  send be!C" : ""} } }`;
  const play = async (n: number, valued = false, twice = false) => {
    const g = await loadGenerated(load(svc(n, valued), comp(valued, twice)), dir, `c4r${n}${valued ? "v" : ""}${twice ? "t" : ""}`);
    const out: { port: string; id: string; msg: string }[] = [];
    const rt = new Runtime(g, { output: (o) => { out.push(o); } });
    rt.receive("e", "cli", "Go", [], { id: "g" });
    rt.settle("e", "be", out[0].id);
    const mn = [rt.receive("e", "be", "M", valued ? ["#v"] : [], { id: "m" }),
      rt.receive("e", "be", "N", [], { id: "n" })];
    return { rt, out, ok: mn.every((d) => d.outcome === "received") };
  };
  const flight = (rt: Runtime) => rt.snapshot("e").in_flight.be.length;
  {
    const { rt, out, ok } = await play(1);
    const p1 = rt.receive("e", "be", "P", [], { id: "p" }), held = rt.snapshot("e").in_flight.be;
    const p1b = rt.receive("e", "be", "P", [], { id: "p" });
    rt.settle("e", "be", out[1].id);
    const evs = p1.events.map((e) => e.msg);
    line(ok && p1.outcome === "received" && evs.join() === "P,C" && held.join() === [out[1].id, out[2]?.id].join() && p1b.outcome === "discarded" && flight(rt) === 1,
      `queue 1 (CX1): P before B settles ${p1.outcome}${p1.violation ? ` (${p1.violation.kind})` : ""} [${evs.join(" ")}], ${held.length} in flight, `
      + `again ${p1b.outcome}; after B's settlement ${flight(rt)}`);
  }
  {
    const { rt, ok } = await play(2);
    const p = rt.receive("e", "be", "P", [], { id: "p" });
    line(ok && p.outcome === "received" && flight(rt) === 2,
      `queue 2: P ${p.outcome} at once (the early sends fit); in flight ${flight(rt)} (B, C)`);
  }
  {
    // an early send with an opaque value is not one the proof's run makes (lemma F): only the run that took B sends P,
    // and it has room for two C more; where M has no value, the run that has not taken B has room for one
    for (const [valued, wants] of [[true, "received"], [false, "violation queue_full"]] as const) {
      const { rt, ok } = await play(2, valued, true);
      const p = rt.receive("e", "be", "P", [], { id: "p" }), got = `${p.outcome} ${p.violation?.kind ?? ""}`.trim();
      line(ok && got === wants, `queue 2, M with ${valued ? "an opaque" : "no"} value: P before B settles, answered with C twice: ${got}`);
    }
  }
  // the other clauses of lemma F's early sends, each by the same race: a value of an ordered type, a port with
  // `dedup` (the client's last message would move early), a network the runtime does not see whole (a `loss` or a
  // `dup` budget: no run is followed, and a message has the room it shows), and a message settled long before the race
  const race = async (name: string, s: string, c: string, o: { m?: Value[]; go?: number; port?: string } = {}) => {
    const g = await loadGenerated(load(s, c), dir, `c4r-${name}`);
    const out: { port: string; id: string; msg: string }[] = [];
    const rt = new Runtime(g, { output: (x) => { out.push(x); } });
    const port = o.port ?? "be";
    for (let k = 0; k < (o.go ?? 1); k++) { rt.receive("e", "cli", "Go", [], { id: `g${k}` }); rt.settle("e", port, out[k].id); }
    const got = [rt.receive("e", port, "M", o.m ?? [], { id: "m" }), rt.receive("e", port, "N", [], { id: "n" }), rt.receive("e", port, "P", [], { id: "p" })];
    rt.settle("e", port, out[out.length - 1].id);
    const p2 = got[2].outcome === "received" ? got[2] : rt.receive("e", port, "P", [], { id: "p" });
    return { mn: got.slice(0, 2).every((d) => d.outcome === "received"), p1: `${got[2].outcome} ${got[2].reason ?? got[2].violation?.kind ?? ""}`.trim(), p2: p2.outcome, sent: out.map((x) => x.msg) };
  };
  {
    const r = await race("ordered", svc(2, true).replace("type V = opaque", "type V = ordered"), comp(true, true), { m: [7] });
    line(r.mn && r.p1 === "received", `queue 2, M with a value of an ordered type: P before B settles, answered with C twice: ${r.p1}`);
    const plain = `
contract Cli { message Go  protocol { initial I  I ? Go -> I } }
contract Front {
  message A  message B  message C  message M  message N  message P
  queue 2
  protocol {
    initial I
    I ? M -> J  J ? N -> K  K ! A -> L  L ? P -> Q
    I ! A -> IA  IA ? M -> JA  JA ? N -> L2  L2 ! B -> L2B  L2B ? P -> Q
    Q ! C -> Z  Z ! C -> Y
  }
}
service S { provides cli: Cli  provides fr: Front }
`, cf = "component C for S { on cli?Go { send fr!A }  on fr?M { }  on fr?N { send fr!B }  on fr?P { send fr!C  send fr!C } }";
    const without = await race("provided", plain, cf, { port: "fr" });
    const withDedup = await race("dedup", plain.replace("fr: Front", "fr: Front dedup"), cf, { port: "fr" });
    line(without.mn && without.p1 === "violation queue_full" && withDedup.mn && withDedup.p1 === "received",
      `queue 2, the peer a client: P before B settles, answered with C twice: ${without.p1}; on a port with dedup ${withDedup.p1}`);
    const lossy = await Promise.all(["loss", "dup"].map((k) => race(k, svc(1).replace("requires be: Back }", `requires be: Back  faults { ${k} 1 on be } }`), comp())));
    line(lossy.every((x, k) => x.mn && x.p1 === (k ? "violation queue_full" : "received") && x.p2 === "received"),
      `queue 1, a budget on the port, P before B settles and after: with loss ${lossy[0].p1}, ${lossy[0].p2}; with dup, whose copies the runtime does not see, ${lossy[1].p1}, ${lossy[1].p2}`);
  }
  {
    // X, then 65 T, then the race: X is settled longest, beyond the 64 settled messages a side keeps, and the
    // followed configuration takes it there, so it is still where the peer is, and P is taken with the room of its run
    const s = svc(1).replace("message A  ", "message X  message T  message A  ").replace("initial I\n    I ! M -> J  ", "initial S0\n    S0 ? X -> S1  S1 ? T -> S1  S1 ! M -> J  ").replace("I ? A -> IA  ", "S1 ? A -> IA  ");
    const c = "component C for S { var n: int[0..70] = 0  on cli?Go { if n < 67 { n = n + 1 }  if n == 1 { send be!X } else { if n < 67 { send be!T } else { send be!A } } }"
      + "  on be?M { }  on be?N { send be!B }  on be?P { send be!C } }";
    const r = await race("long", s, c, { go: 67 });
    line(r.mn && r.p1 === "received" && r.sent.length >= 69,
      `queue 1, after 66 messages settled before the race: P before B settles ${r.p1}`);
  }
}
{
  // L0-G (durable-l0.md 5.2, CX2): at M the runtime keeps A in flight (an explanation sent M before taking A); N is
  // sent only after taking A: A is taken off at N, and both are received
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-l0g-"));
  const s = `
contract Cli { message Go  protocol { initial I  I ? Go -> I } }
contract Back {
  message A  message M  message N
  queue 2
  protocol { initial I  I ! M -> J1  J1 ? A -> K1  I ? A -> I2  I2 ! M -> J2  J2 ! N -> Z }
}
service S { provides cli: Cli  requires be: Back }
`;
  const c = "component C for S { on cli?Go { send be!A }  on be?M { }  on be?N { } }";
  const g = await loadGenerated(load(s, c), dir, "l0g");
  const rt = new Runtime(g, { output: () => {} });
  rt.receive("e", "cli", "Go", [], { id: "g" });
  const m = rt.receive("e", "be", "M", [], { id: "m" });
  const atM = rt.snapshot("e").in_flight.be.length;
  const n = rt.receive("e", "be", "N", [], { id: "n" });
  const off = rt.snapshot("e").in_flight.be.length === 0;
  line(m.outcome === "received" && atM === 1 && n.outcome === "received" && off,
    `CX2: M ${m.outcome} (A in flight: ${atM}), N ${n.outcome} (A taken off: ${off})`);
}
{
  // a queue to the component that may be reordered, and a peer that may send any of 20 messages from its one state:
  // the messages it may have sent that have not arrived are 2^20 sets; past a bound the peer's side widens them to
  // "any" (an over-approximation: more explanations, fewer receipts), so a receive does not enumerate them
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-lazy-wide-"));
  const ms = Array.from({ length: 20 }, (_, k) => `M${k}`);
  const s = `
contract Cli {
  ${ms.map((m) => `message ${m}`).join("  ")}
  queue 1
  order none
  protocol { initial I  ${ms.map((m) => `I ? ${m} -> I`).join("  ")} }
}
service S { provides cli: Cli }
`;
  const g = await loadGenerated(load(s, `component C for S { ${ms.map((m) => `on cli?${m} { }`).join("  ")} }`), dir, "lazywide");
  const rt = new Runtime(g, { output: () => {} });
  const t0 = performance.now();
  const got = ["M0", "M7", "M19", "M7"].map((m, k) => rt.receive("e", "cli", m, [], { id: `x${k}` }));
  const ms0 = performance.now() - t0;
  line(got.every((d) => d.outcome === "received") && ms0 < 2000,
    `20 messages the peer may send in any order: 4 receives ${got.map((d) => d.outcome).join(", ")} in ~${Math.round(ms0)} ms (bound 2000; the subsets of what it sent are not enumerated)`);
}

{
  // a queue kept in order: the peer took A before B, so the settlement of B, reported first, settles A too
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-order-"));
  const s = `
contract Api {
  message Go
  message A
  message B
  queue 2
  protocol { initial I  I ? Go -> W1  W1 ! A -> W2  W2 ! B -> I }
}
service S { provides api: Api }
`;
  const g = await loadGenerated(load(s, "component X for S { on api?Go { send api!A  send api!B } }"), dir, "order");
  const out: { port: string; id: string }[] = [];
  const rt = new Runtime(g, { output: (o) => { out.push(o); } });
  rt.receive("e", "api", "Go", [], { id: "g1" });
  rt.settle("e", "api", out[1].id);
  const left = rt.snapshot("e").in_flight.api.length;
  rt.settle("e", "api", out[0].id);
  const d = rt.receive("e", "api", "Go", [], { id: "g2" });
  line(left === 0 && d.outcome === "received" && d.events.map((e) => `${e.dir}${e.msg}`).join(" ") === "?Go !A !B",
    `B settled before A: ${left} left in flight, A's late settlement changes nothing, and the next Go is ${d.outcome} [${d.events.map((e) => `${e.dir}${e.msg}`).join(" ")}] ${d.violation?.kind ?? ""}`);
}

console.log("[-0 in a message the runtime receives: 0 in every event, the dead letter's too]");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-zero-"));
  const s = `type MsgKey = opaque
contract Deliver {
  key m: MsgKey
  message Job(b: int[-1..1])
  message Ack
  message Nack
  queue 1
  protocol { initial Ready  Ready ? Job -> Working  Working ! Ack -> Done  Working ! Nack -> Ready }
}
service Worker {
  provides jobs: Deliver max 1
  faults { dead_letter 1 on jobs }
}
`;
  const g = await loadGenerated(load(s, `component W for Worker { on jobs[m]?Job(b) { send jobs[m]!Nack } }`), dir, "zero");
  const rt = new Runtime(g, {});
  const d = rt.receive("e", "jobs", "Job", [-0], { key: "#k" });
  const vals = d.events.flatMap((e) => (e.msg === "Job" || e.msg === "DeadLetter" ? [`${e.msg}:${Object.is(e.values[0], -0) ? "-0" : String(e.values[0])}`] : []));
  line(vals.includes("DeadLetter:0") && vals.every((x) => !x.endsWith(":-0")), `-0 in a received Job: its events and the dead letter have 0 (${vals.join(" ")})`);
}

console.log("[durable (F10): the profile, as warnings]");
{
  const dsvc = (extra: string, faults: string) => `${STD}
contract Store {
  key w: MsgKey
  message Save(b: Body)
  message Saved
  idempotent Save
  queue 1
  protocol { initial I  I ? Save -> X  X ! Saved -> E }
}
service Worker durable {
  provides jobs: Deliver max 1${extra}
  requires db: Store max 1
  faults { ${faults} }
}
`;
  const dcomp = `
component W for Worker {
  on jobs[m]?Job(b) { send db[m]!Save(b) }
  on db[w]?Saved { send jobs[w]!Ack }
}
`;
  const full = check(dsvc(" dedup", "dup 1"), dcomp) as R & { warnings?: string[] };
  line(full.result !== "error" && !full.warnings, `the full profile: no warning (${show(full)})`);
  const lacking = check(dsvc("", "loss 1"), dcomp) as R & { warnings?: string[] };
  const w = lacking.warnings ?? [];
  line(w.length === 3 && w.some((x) => /port 'jobs' has no 'dup'/.test(x)) && w.some((x) => /'provides' port 'jobs' has no 'dedup'/.test(x)) && w.some((x) => /port 'db' has no 'dup'/.test(x)),
    `a profile without dup and dedup: ${w.length} warnings: ${w.join(" | ")}`);
  const plain = check(dsvc("", "loss 1").replace("service Worker durable {", "service Worker {"), dcomp) as R & { warnings?: string[] };
  line(!plain.warnings && plain.result === lacking.result, `without 'durable': no warning, and the same verdict (${show(plain)})`);
}

console.log("");
if (failures) { console.log(`${failures} of ${failures + passes} checks FAILED`); process.exit(1); }
console.log(`all ${passes} checks passed`);
