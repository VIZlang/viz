// Timelines (0.1, F6b, step 12a): the language, its type rules (docs/design/f6b-proof.md, T1 to T4) and viz run. The
// checker's integer zones (12b) are in test/timeline-zones.ts; the runtime's counter adapter and the generated code
// (12c) are below, and in the conformance case test/conformance/cases/timeline.
//   tsx test/timeline.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, generate, runComponent } from "../src/check/oracle.js";
import { DslComponent } from "../src/check/impl.js";
import { Semantics } from "../src/run/step.js";
import { BadMessage, Runtime } from "../src/runtime/index.js";
import { serveHttp } from "../src/runtime/http.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { rng } from "./differential/generate-timed.js";
import { eachMutant, type Mutation } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => {
  if (ok) passes++; else failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};
type R = ReturnType<typeof check>;
const errs = (r: R | ReturnType<typeof generate>) => (r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : "");

const svc = (budget = "back 6 max 2", extra = "") => `
type Height = timeline ${budget}
type Delta = int[10..144]
contract Chan {
  message Offer(expiry: Height[40..2016], delta: Delta)
  message Beat
  message Close
  queue 2
  protocol { initial I  I ? Offer -> I  I ? Beat -> I  I ! Close -> I }
}
service S {
  provides cli: Chan
${extra}}
`;
const htlc = (body = "if expiry != none and now(Height) >= expiry - delta { send cli!Close }", vars = "") => `
component C for S {
  var expiry: Height
  var delta: Delta
${vars}  on cli?Offer(e, d) { expiry = e  delta = d }
  on cli?Beat { ${body} }
}
`;
type Run = { result: string; message?: string; steps?: { action: string; variables?: Record<string, unknown> }[] };
const run = (s: string, c: string, trace: unknown[], seed?: number) => runComponent(s, c, { trace: trace.map((act) => ({ act })), ...(seed ? { seed, steps: 40 } : {}) }) as unknown as Run;

console.log("[viz run: the HTLC of the design]");
{
  const trace = [
    { type: "env_send", port: "cli", msg: "Offer", values: [null, 20] },
    { type: "deliver", port: "cli", lines: [40] },
    { type: "move", line: "Height", delta: 19 },
    { type: "env_send", port: "cli", msg: "Beat", values: [] },
    { type: "deliver", port: "cli" },
    { type: "move", line: "Height", delta: 1 },
    { type: "env_send", port: "cli", msg: "Beat", values: [] },
    { type: "deliver", port: "cli" },
  ];
  const r = run(svc(), htlc(), trace);
  const acts = (r.steps ?? []).map((s) => s.action);
  line(r.result !== "error" && r.result !== "violation" && acts.some((a) => a.includes("Offer(expiry=40, delta=20)")), `the window value is now(Height) + 40 when the offer arrives (${r.result})`);
  // the sends of a step are in its events, not its action text: the two deliveries of Beat are steps 5 and 8
  const sent = (k: number) => JSON.stringify((r.steps ?? [])[k] ?? {}).includes("Close");
  line(acts[5]?.includes("Beat") && !sent(5) && acts[8]?.includes("Beat") && sent(8), "no Close at height 19 (19 < 40 - 20), Close at 20");
  const back = run(svc(), htlc(), [...trace, { type: "move", line: "Height", delta: -6 }, { type: "move", line: "Height", delta: -6 }, { type: "move", line: "Height", delta: -1 }]);
  line(back.result === "error" && /no move back left \(back 6 max 2\)/.test(back.message ?? ""), `the budget of moves back: ${back.message?.replace(/^.*not enabled: /, "")}`);
  const far = run(svc(), htlc(), [{ type: "move", line: "Height", delta: -7 }]);
  line(far.result === "error" && /moves back by at most 6/.test(far.message ?? ""), `a move back beyond R: ${far.message?.replace(/^.*not enabled: /, "")}`);
  const none = run(svc("", ""), htlc(), [{ type: "move", line: "Height", delta: -1 }]);
  line(none.result === "error" && /no move back left/.test(none.message ?? ""), "without 'back', no move back");
  const win = run(svc(), htlc(), [trace[0], { type: "deliver", port: "cli", lines: [39] }]);
  line(win.result === "error" && /outside its window Height\[40\.\.2016\]/.test(win.message ?? ""), `an offset outside the window: ${win.message?.replace(/^.*not enabled: /, "")}`);
  const bad = run(svc(), htlc(), [{ type: "move", line: "Other", delta: 1 }]);
  line(bad.result === "error" && /not one/.test(bad.message ?? ""), "a move of a timeline the component does not read is bad input");
  // a seeded run moves the counter and draws window offsets
  const seeded = run(svc(), htlc(), [], 7);
  line(seeded.result !== "error" && (seeded.steps ?? []).some((s) => /Height moves/.test(s.action)), `viz run --seed moves the counter (${seeded.result})`);
  // none compared at run time
  const n = run(svc(), htlc("if now(Height) >= expiry { send cli!Close }"), [{ type: "env_send", port: "cli", msg: "Beat", values: [] }, { type: "deliver", port: "cli" }]);
  line(n.result === "violation" || /none/.test(JSON.stringify(n)), "comparing none at run time is a runtime error");
}

console.log("[now(H) alone, and exact integers]");
{
  // a timeline read only through now(H): no variable or field of its type
  const bare = `
type Height = timeline
contract Chan {
  message Beat
  message Close
  queue 2
  protocol { initial I  I ? Beat -> I  I ! Close -> I }
}
service S {
  provides cli: Chan
}
`;
  const comp = `
component C for S {
  on cli?Beat { if now(Height) + 1 < now(Height) + 2 { send cli!Close } }
}
`;
  const beat = [{ type: "env_send", port: "cli", msg: "Beat", values: [] }, { type: "deliver", port: "cli" }];
  const r = run(bare, comp, beat);
  line(r.result !== "error" && JSON.stringify(r.steps?.[2] ?? {}).includes("Close"), `viz run gives now(H) its counter with no variable of the type (${r.result}${r.message ? `: ${r.message}` : ""})`);
  const c = check(bare, comp), g = generate(bare, comp);
  // the guard always holds, so every Beat sends Close, and the client's queue of 2 fills
  line(c.result === "violation" && c.kind === "queue_full" && g.result === "generated", `viz check (${c.result === "violation" ? c.kind : c.result}) and viz gen take a timeline read only through now(H)`);
  // at 2^53 - 1, now(H) + 1 < now(H) + 2 still holds: the comparison is exact
  const top = run(bare, comp, [{ type: "move", line: "Height", delta: Number.MAX_SAFE_INTEGER }, ...beat]);
  line(top.result !== "error" && JSON.stringify(top.steps?.[3] ?? {}).includes("Close"), `exact at 2^53 - 1: now(H) + 1 < now(H) + 2 (${top.result}${top.message ? `: ${top.message}` : ""})`);
  // a window value beyond the exact integers is refused, not rounded
  const offer = [{ type: "env_send", port: "cli", msg: "Offer", values: [null, 20] }];
  const far = run(svc(), htlc(), [{ type: "move", line: "Height", delta: Number.MAX_SAFE_INTEGER - 41 }, ...offer, { type: "deliver", port: "cli", lines: [42] }]);
  line(far.result === "error" && /beyond the exact integers/.test(far.message ?? ""), `a window value beyond 2^53 - 1: ${far.message?.replace(/^.*not enabled: /, "")}`);
}

console.log("[the type rules]");
{
  for (const [what, s, c, want] of [
    ["T1: a literal", svc(), htlc("if expiry >= 5 { send cli!Close }"), "cannot compare"],
    ["T1: two values added", svc(), htlc("if expiry + expiry >= now(Height) { send cli!Close }"), "integer offset on the right"],
    ["T2: e = f + n", svc(), htlc("if expiry != none { other = expiry + 1 }", "  var other: Height\n"), "T2"],
    ["T2: two offsets", svc(), htlc("if expiry + 1 + 1 >= now(Height) { send cli!Close }"), "one offset"],
    ["an offset that is an expression", svc(), htlc("if expiry >= now(Height) + delta * 2 { send cli!Close }"), "integer literal or an int variable"],
    ["T3: a key", svc(), htlc("", "  var seen: set Height max 2\n"), "key of a set"],
    ["T4: back 0", svc("back 0 max 1"), htlc(), "R >= 1 and N >= 1"],
    ["T4: max 0", svc("back 3 max 0"), htlc(), "R >= 1 and N >= 1"],
    ["mixed with time", svc().replace("service S {", "service S {\n  time { timer lag 1ms }"), htlc("if expiry >= now { send cli!Close }"), "cannot compare"],
    ["two timelines", svc().replace("type Delta", "type Other = timeline\ntype Delta"), htlc("if expiry >= now(Other) { send cli!Close }"), "cannot compare"],
    ["a field without a window", svc().replace("Height[40..2016]", "Height"), htlc(), "give its window"],
    ["a window on a variable", svc(), htlc("", "  var w: Height[0..5]\n"), "message field"],
    ["the component sends one", svc().replace("message Close", "message Close(at: Height[0..1])"), htlc("send cli!Close(now(Height))"), "cannot send a timeline value"],
    ["a property binds one", svc("back 6 max 2", "  property p: cli?Beat precedes each cli?Offer(x, _)\n"), htlc(), "cannot bind it"],
    ["a map field", svc(), htlc("", "  var m: map Delta -> { at: Height } max 2\n"), "map entry is a timeline value"],
    ["a type named timeline", svc().replace("type Delta", "type timeline = int[0..1]\ntype Delta"), htlc(), "type of its own"],
  ] as const) {
    const r = check(s, c);
    line(r.result === "error" && errs(r).includes(want), `${what}: ${errs(r)}`);
  }
  // none: only a stored value; now(H) + n is never none
  const nn = check(svc(), htlc("if now(Height) + 1 == none { send cli!Close }"));
  line(nn.result === "error" && /only a stored timeline value can be none/.test(errs(nn)), `now(H) + n compared with none: ${errs(nn)}`);
}

console.log("[time and a timeline]");
{
  const c = check(svc().replace("service S {", "service S {\n  time { timer lag 1ms }"), htlc());
  line(c.result === "error" && /a timeline and time or a date clock in one program/.test(errs(c)), `viz check refuses a timeline with time: ${errs(c)}`);
}

console.log("[a value outside its window (f6b-proof.md, 'A rejected message')]");
{
  const TYPES = "type H = timeline\ntype K = opaque\n", CLI = "contract Cli { message Go  message Done  protocol { initial I  I ? Go -> W  W ! Done -> I } }\n";
  const asks = (more = "", proto = "W ! Resp -> I", prop = "property p: after cli?Go respond cli!Done") => `${TYPES}${CLI}contract Peer { message Req  message Resp(h: H[0..5])  ${more}  protocol { initial I  I ? Req -> W  ${proto} } }\nservice S { provides cli: Cli  requires q: Peer  ${prop} }`;
  const ASKS = "component C for S { on cli?Go { send q!Req } on q?Resp(h) { send cli!Done } }", ENDS = "component C for S { on cli?Go { send q!Req } on q?Resp(h) { } on q?End { send cli!Done } }";
  const END = asks("message End", "W ! Resp -> V  V ! End -> I  W ! End -> I");
  const JOBS = (rule: string) => `${TYPES}contract Deliver { key id: K  message Job(h: H[0..5])  message Ack  message Nack  protocol { initial I  I ? Job -> W  W ! Ack -> E  W ! Nack -> E } }\nservice S { provides jobs: Deliver max 1  faults { redeliver on jobs, dead_letter 2 on jobs }  ${rule} }`;
  const ACKS = "component C for S { on jobs[m]?Job(h) { send jobs[m]!Ack } }";
  const DEDUP = `${TYPES}contract Cli { message Go(h: H[0..5])  message Done  protocol { initial I  I ? Go -> W  W ! Done -> I } }\nservice S { provides cli: Cli dedup  faults { dup 1 on cli } }`;
  // the client may go on after M while E is on its way to it: when M is rejected, its next X makes the component send a second E
  const GOES_ON = (n: number, next: string) => `${TYPES}contract C { message M(h: H[0..2])  message X  message E  queue ${n}  protocol { initial I  I ? X -> Q  Q ! E -> I  Q ? M -> ${next}  I ? M -> P } }\nservice S { provides cli: C }`, ANSWERS = "component C for S { on cli?M(h) { }  on cli?X { send cli!E } }";
  // each: the program, and the result, with the last step of a counterexample
  const programs: Record<string, [string, string, string]> = {
    "a reply outside its window is the last of its peer": [asks(), ASKS, "obligation late"],
    "the same, and nothing is owed": [asks("", undefined, ""), ASKS, "deadlock late"],
    "the peer says End after the reply": [END, ENDS, "proved"],
    "a job outside its window at each delivery is given up": [JOBS("property p: never jobs~DeadLetter"), ACKS, "property"],
    "a client that goes on after a rejected message, with an answer on its way": [GOES_ON(1, "I"), ANSWERS, "queue_full"],
    "the same with a larger queue, when the client may go on once": [GOES_ON(2, "R  R ? X -> T  T ! E -> P  R ! E -> P"), ANSWERS, "proved"],
    "the same with a larger queue, when it may go on again and again": [GOES_ON(4, "I"), ANSWERS, "queue_full"],
    "a worker that always says Ack never says Nack": [JOBS("property p: never jobs!Nack"), ACKS, "proved"],
  };
  const verdict = (f: typeof check, name: string): string => {
    const [s, c] = programs[name]!, r = f(s, c, { maxStates: 5000 });
    return r.result === "violation" ? `${r.kind}${/outside its window/.test(r.steps.at(-1)!.action) ? " late" : ""}` : r.result === "error" ? errs(r) : r.result;
  };
  const go = { type: "env_send", port: "cli", msg: "Go", values: [] }, late = (port: string) => ({ type: "deliver", port, late: true });
  const runs: Record<string, (f: typeof runComponent) => string | null> = {
    "a window value of 2^53 - 1 at most, either way, is taken, and one beyond it is not": (go) => {
      // (the counter starts at 0, and a move back takes it below)
      const w = svc("back 1 max 1").replace("Height[40..2016]", `Height[${Number.MIN_SAFE_INTEGER}..${Number.MAX_SAFE_INTEGER}]`), offer = { type: "env_send", port: "cli", msg: "Offer", values: [null, 20] };
      for (const top of [Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]) for (const delta of [0, 1, -1]) {
        const r = go(w, htlc(""), { trace: [...(delta ? [{ type: "move", line: "Height", delta }] : []), offer, { type: "deliver", port: "cli", lines: [top] }].map((act) => ({ act })) as never }) as unknown as Run;
        const got = r.result === "error" ? (/beyond the exact integers/.test(r.message ?? "") ? "refused" : r.message) : "taken", want = delta && delta > 0 === top > 0 ? "refused" : "taken";
        if (got !== want) return `now(Height) = ${delta}, offset ${top}: ${got}`;
      }
      return null;
    },
    "viz run rejects a reply whose value is outside its window, and says so": (f) => {
      const r = f(asks("", undefined, ""), ASKS, { trace: [go, { type: "deliver", port: "cli" }, { type: "env_receive", port: "q" }, { type: "env_send", port: "q", msg: "Resp", values: [null] }, late("q")].map((act) => ({ act })) } as never) as unknown as Run;
      const last = r.steps?.at(-1)?.action ?? "";
      return /^runtime rejects q\?Resp\(.*\): a timeline value is outside its window at arrival/.test(last) ? null : `${r.result} ${r.message ?? ""} ${last}`;
    },
    "a copy outside its window is rejected before its record is looked up": (f) => {
      const r = f(DEDUP, "component C for S { on cli?Go(h) { send cli!Done } }", { trace: [{ ...go, values: [null] }, { type: "dup", port: "cli", queue: "to_component", index: 0 }, { type: "deliver", port: "cli" }, late("cli")].map((act) => ({ act })) } as never) as unknown as Run & { steps?: { state?: unknown }[] };
      const last = JSON.stringify(r.steps?.at(-1) ?? {});
      return /runtime rejects/.test(last) && (last.match(/Done/g) ?? []).length <= 1 ? null : `${r.result} ${r.message ?? ""} ${last.slice(0, 300)}`;
    },
    "a message without an instant or a timeline value is not late": (f) => {
      const r = f(asks(), ASKS, { trace: [go, late("cli")].map((act) => ({ act })) } as never) as unknown as Run;
      return r.result === "error" ? null : r.result;
    },
  };
  // the runtime holds no more than the queue of the contract, also after a rejected message
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-window-")), held = "the runtime holds no message past the queue after a rejected one";
  const goesOn = await loadGenerated(load(GOES_ON(1, "I"), ANSWERS), dir, "goes-on");
  const inRuntime = (R: typeof Runtime): string | null => {
    let h = 0;
    const rt = new R(goesOn, { counters: { H: () => h }, output: () => {} }), one = rt.receive("e", "cli", "X", [], { id: "1" }).outcome;
    h = 9;
    const two = rt.receive("e", "cli", "M", [0], { id: "2" }), three = rt.receive("e", "cli", "X", [], { id: "3" }), n = rt.snapshot("e").in_flight.cli?.length;
    const got = `${one}; ${two.outcome} ${two.reason}; ${three.outcome} ${three.violation?.kind}; ${n} in flight`;
    return got === "received; rejected window; violation queue_full; 1 in flight" ? null : got;
  };
  { const bad = inRuntime(Runtime); line(bad === null, `${held}${bad ? `: ${bad}` : ""}`); }
  // the id of a message rejected so is kept on a `requires` port: its network copy is discarded (rule 3), in the model and in the runtime,
  // also when another message came between and the counter is back
  const NODE = (type: string, field: string) => `${type}
contract Client { message Go  message Seen  message Fin  protocol { initial I  I ? Go -> W  W ! Seen -> D  W ! Fin -> D } }
contract Node { message Ask  message Tip(h: ${field})  message End  message More  message Rep
  protocol { initial B0  B0 ? Ask -> B1  B1 ! Tip -> B2  B2 ! End -> B3  B1 ! End -> B4  B4 ! Tip -> B5  B5 ? More -> B6  B6 ! Rep -> B7 } }
service S { provides cli: Client  requires node: Node  property more: after node!More respond node?Rep  ${field.startsWith("time") ? "time { timer lag 1ms }" : ""}  goal go: reach node!Ask  faults { dup 1 on node } }`;
  const TIP = "component C for S { var ended: bool = false  on cli?Go { send node!Ask }  on node?Tip(h) { if ended { send node!More } }  on node?End { ended = true  send cli!Seen }  on node?Rep { } }";
  const DAY = 86_400_000, FIRST = Date.UTC(2027, 0, 1);
  // each: the program, the value sent, and the reading (of the counter or the clock, in ms) at Go, at Tip, and from End on; the reason; and whether viz run has `late`, or shows the rejection by its text
  const kept: Record<string, { svc: string; value: unknown; at: [number, number, number]; reason: string; act: object; late: object }> = {
    "a timeline value": { svc: NODE("type Height = timeline back 2 max 1", "Height[0..1]"), value: 10, at: [10, 11, 10], reason: "window", act: { values: [null] }, late: { late: true } },
    "an instant": { svc: NODE("", "time[0ms..5ms]"), value: 20, at: [10, 10, 20], reason: "late", act: { values: [null] }, late: { late: true } },
    "a date": { svc: NODE("type Day = date 1d in @2027-01-01 .. @2027-01-10 zone +00:00", "Day[1..1]"), value: "2027-01-03", at: [FIRST, FIRST, FIRST + DAY], reason: "window", act: { values: ["2027-01-03"] }, late: {} },
  };
  const keeps = async (R: typeof Runtime, name: string): Promise<string | null> => {
    const k = kept[name]!;
    let h = k.at[0];
    const rt = new R(await loadGenerated(load(k.svc, TIP), dir, `kept-${Object.keys(kept).indexOf(name)}`), { counters: { Height: () => h }, clock: () => h, schedule: () => {}, output: () => {} });
    const says = (d: ReturnType<Runtime["receive"]>) => `${d.outcome}${d.reason ? ` ${d.reason}` : ""} [${d.events.map((e) => e.msg).join()}] sends ${d.sent.map((o) => o.msg).join()}`;
    const got = [says(rt.receive("e", "cli", "Go", [], { id: "g" }))];
    h = k.at[1]; got.push(says(rt.receive("e", "node", "Tip", [k.value], { id: "t" })));
    h = k.at[2]; got.push(says(rt.receive("e", "node", "End", [], { id: "x" })), says(rt.receive("e", "node", "Tip", [k.value], { id: "t" })));
    const want = ["received [Go,Ask] sends Ask", `rejected ${k.reason} [] sends `, "received [End,Seen] sends Seen", "discarded [] sends "];
    return got.join("; ") === want.join("; ") ? null : got.join("; ");
  };
  for (const [name, k] of Object.entries(kept)) {
    const r = check(k.svc, TIP), pre = [{ type: "env_send", port: "cli", msg: "Go", values: [] }, { type: "deliver", port: "cli" }, { type: "env_receive", port: "node" }];
    line(r.result === "proved", `the copy of a rejected message, ${name}: the checker says ${r.result === "error" ? errs(r) : `${r.result}, ${r.states} states`}`);
    const x = runComponent(k.svc, TIP, { trace: [...pre, { type: "env_send", port: "node", msg: "Tip", ...k.act }, { type: "dup", port: "node", queue: "to_component", index: 0 },
      { type: "deliver", port: "node", ...k.late }, { type: "deliver", port: "node" }].map((act) => ({ act })) } as never) as unknown as Run;
    const last = (x.steps ?? []).slice(-2).map((s) => s.action).join(" | ");
    line(/runtime rejects node\?Tip.* \| .*discard/.test(last), `the same, viz run: ${last || x.message}`);
    const bad = await keeps(Runtime, name);
    line(bad === null, `the same, the runtime rejects it, takes End, and discards the copy${bad ? `: ${bad}` : ""}`);
  }
  {
    // the retry, within its window: over `receive` and over HTTP; with a new id it is taken
    let h = 9;
    const g = await loadGenerated(load(asks(), ASKS), dir, "asks"), rt = new Runtime(g, { counters: { H: () => h }, output: () => {} });
    rt.receive("e", "cli", "Go", [], { id: "1" });
    const one = rt.receive("e", "q", "Resp", [0], { id: "r" });
    h = 0;
    const two = rt.receive("e", "q", "Resp", [0], { id: "r" }), three = rt.receive("e", "q", "Resp", [0], { id: "s" }), got = `${one.outcome} ${one.reason}; ${two.outcome}, sends ${two.sent.length}; ${three.outcome}, sends ${three.sent.map((o) => o.msg).join()}`;
    line(got === "rejected window; discarded, sends 0; received, sends Done", `a reply rejected for its window is discarded when it comes again with the same id, and taken with a new one: ${got}`);
    h = 9;
    const srv = await serveHttp(g, { counters: { H: () => h } }, { peers: {}, attempts: 1 });
    const post = async (at: string, id: string, body: object) => { const r = await fetch(`${srv.url}/v0/e/${at}`, { method: "POST", headers: { "message-id": id }, body: JSON.stringify(body) }), b = await r.json() as { outcome: string }; return `${r.status} ${b.outcome}`; };
    const over = [await post("cli/Go", "1", {}), await post("q/Resp", "r", { h: 0 })];
    h = 0; over.push(await post("q/Resp", "r", { h: 0 }), await post("q/Resp", "s", { h: 0 }));
    await srv.close();
    line(over.join("; ") === "200 received; 409 rejected; 200 discarded; 200 received", `the same over HTTP: ${over.join("; ")}`);
  }
  for (const [name, [, , want]] of Object.entries(programs)) { const got = verdict(check, name); line(got === want, `${name}: ${got}`); }
  for (const [name, f] of Object.entries(runs)) { const bad = f(runComponent); line(bad === null, `${name}${bad ? `: ${bad}` : ""}`); }
  const S = "run/step.ts" as const;
  const M: (Mutation & { by: string })[] = [
    { name: "a window value above the exact integers", file: S, from: "BigInt(h) + BigInt(o) > BigInt(Number.MAX_SAFE_INTEGER)", to: "BigInt(h) - BigInt(o) > BigInt(Number.MAX_SAFE_INTEGER)", by: "a window value of 2^53 - 1 at most, either way, is taken, and one beyond it is not" },
    { name: "a window value below the exact integers", file: S, from: "BigInt(h) + BigInt(o) < BigInt(Number.MIN_SAFE_INTEGER)", to: "BigInt(h) - BigInt(o) < BigInt(Number.MIN_SAFE_INTEGER)", by: "a window value of 2^53 - 1 at most, either way, is taken, and one beyond it is not" },
    { name: "a timeline value is never outside its window", file: S, from: ' || f.type.k === "timeline")) out.push({ ...a, late: true }', to: ")) out.push({ ...a, late: true }", by: "a reply outside its window is the last of its peer" },
    { name: "a copy outside its window is answered from its record", file: S, from: "if (a.late && lineFields && !isRR(p)) return", to: "if (false) return", by: "a copy outside its window is rejected before its record is looked up" },
    { name: "no message is rejected for its window: the queue", file: S, from: ' || f.type.k === "timeline")) out.push({ ...a, late: true }', to: ")) out.push({ ...a, late: true }", by: "a client that goes on after a rejected message, with an answer on its way" },
    { name: "the runtime rejects before the step", file: "runtime/index.ts", from: "          outside = true;\n          break;\n", to: "          this.turnAway(inst, i, key, [{ msg, copy: false }]);\n          return { outcome: \"rejected\", reason: \"window\", events: [], sent: [] };\n", by: held },
    { name: "the id of a message outside its window is not kept", file: "runtime/index.ts", from: "    if (!att.committed) alone(", to: "    if (outside) forget();\n    if (!att.committed) alone(", by: "a timeline value" },
    { name: "the text of an instant for a timeline value", file: "run/render.ts", from: '"a timeline value is outside its window at arrival"', to: '"an instant is outside its window after arrival"', by: "viz run rejects a reply whose value is outside its window, and says so" },
  ];
  await eachMutant(M, async (m, mutated, loadFile) => {
    const by = (m as (typeof M)[number]).by, r = (await loadFile("check/oracle.ts")) as { runComponent: typeof runComponent };
    const bad = kept[by] ? await keeps(((await loadFile("runtime/index.ts")) as { Runtime: typeof Runtime }).Runtime, by) : by === held ? inRuntime(((await loadFile("runtime/index.ts")) as { Runtime: typeof Runtime }).Runtime) : programs[by] ? (verdict(mutated, by) === programs[by][2] ? null : verdict(mutated, by)) : runs[by]!(r.runComponent);
    line(bad !== null, `mutation, ${m.name}: ${bad === null ? "NOT FOUND" : `fails '${by}'`}`);
  }, true);
  fs.rmSync(dir, { recursive: true, force: true });
}

/** The readings of a counter against the model's moves. For each budget, random readings, one at each step, some of them after
 *  the instance went to another runtime (`exportInstance`). Beside it every state that the model's own `move` reaches, as its counter
 *  and the moves back left: those at the reading go on. The runtime has to tell a breach at a fall if and only if none is left,
 *  and to have the most moves back that one of them has. */
async function readings(R: { Runtime: typeof Runtime }, dir: string, count: number): Promise<{ why: string | null; runs: number; long: number; told: number }> {
  const t = { why: null as string | null, runs: 0, long: 0, told: 0 }, rnd = rng(7), LO = -9, HI = 9;
  for (const [r, n] of [[0, 0], [1, 1], [1, 3], [2, 2], [3, 1], [3, 2], [3, 4], [6, 2]]) {
    const pair = load(`type H = timeline${n ? ` back ${r} max ${n}` : ""}\ncontract C { message Go  protocol { initial I  I ? Go -> I } }\nservice S { provides cli: C }\n`, "component X for S { var h: H  on cli?Go { h = now(H) } }\n");
    const gen = await loadGenerated(pair, dir, `readings_${r}_${n}`), sem = new Semantics(pair.service, new DslComponent(pair.component!, pair.service)), start = sem.initial();
    if (start.k !== "ok") throw new Error("the program has no first state");
    /** every state after some moves, from the states `from` */
    const moved = (from: { h: number; r: number }[]) => {
      const seen = new Map(from.map((x) => [`${x.h} ${x.r}`, x]));
      for (const x of seen.values()) for (let delta = LO - HI; delta <= HI - LO; delta++) {
        const s = sem.step({ ...start.state, tl: { h: [x.h], r: [x.r] } }, { type: "move", line: "H", delta });
        if (s.k !== "ok") continue;
        const y = { h: s.state.tl!.h[0], r: s.state.tl!.r[0] };
        if (y.h >= LO && y.h <= HI) seen.set(`${y.h} ${y.r}`, y);
      }
      return [...seen.values()];
    };
    const steps = new Map<string, { h: number; r: number }[]>();
    for (let k = 0; k < count; k++) {
      let at = 0, breach: string[] | undefined, model = [{ h: 0, r: n }];
      const first = 100 + Math.floor(rnd() * 9), host = () => new R.Runtime(gen, { counters: { H: () => first + at }, onBreach: (_e, b) => { breach = b; } }), said = [first];
      let rt = host();
      rt.receive("e", "cli", "Go", []);
      t.runs++;
      for (let i = 0; i < 7; i++) {
        const was = at;
        at = rnd() < 0.35 ? Math.min(HI - r, at + Math.floor(rnd() * 6)) : Math.max(LO, at - Math.floor(rnd() * (2 * r + 2)));
        said.push(first + at);
        if (rnd() < 0.3) { const d = rt.exportInstance("e"); rt = host(); rt.importInstance("e", JSON.parse(JSON.stringify(d))); }
        breach = undefined;
        rt.receive("e", "cli", "Go", []);
        const key = JSON.stringify(model);
        if (!steps.has(key)) steps.set(key, moved(model));
        model = steps.get(key)!.filter((x) => x.h === at);
        const none = !model.length, left = rt.exportInstance("e")!.state.tl!.r[0], most = Math.max(0, ...model.map((x) => x.r));
        if (breach) t.told++; else if (was - at > r) t.long++;
        if (!!breach !== (none && at < was)) return { ...t, why: `'back ${r} max ${n}', read ${said.join(", ")}: ${breach ? `told "${(breach as string[]).join()}", and a run of the model has these readings` : "no breach told, and no run of the model has these readings"}` };
        if (left !== most) return { ...t, why: `'back ${r} max ${n}', read ${said.join(", ")}: ${left} moves back left, and the model has ${most}` };
      }
    }
  }
  return t;
}
const READING_MUTATIONS: Mutation[] = [
  { name: "a fall of more than R is a breach, whatever is left", file: "runtime/index.ts", from: "else if (need > left) ", to: "else if (back > R || left === 0n) " },
  { name: "a fall takes one move back from what is left, whatever it needs", file: "runtime/index.ts", from: "need < left ? Number(left - need) : 0", to: "left > 0n ? Number(left - 1n) : 0" },
  { name: "a fall takes no move back from what is left", file: "runtime/index.ts", from: "need < left ? Number(left - need) : 0", to: "Number(left)" },
];

console.log("[the runtime: the counter adapter and the generated code (12c)]");
{
  const g = generate(svc(), htlc());
  line(g.result === "generated" && /x\.lineTest\("Height"/.test(g.code), "viz gen compares timeline values as whole numbers through the step's reading (x.lineTest)");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-timeline-"));
  const gen = await loadGenerated(load(svc(), htlc()), dir, "htlc");
  let h = 1000, reads = 0;
  const rt = new Runtime(gen, { counters: { Height: () => { reads++; return h; } } });
  const offer = rt.receive("e", "cli", "Offer", [h + 40, 20]);
  line(offer.outcome === "received" && rt.snapshot("e").variables.expiry === 1040, `an Offer with expiry = now(Height) + 40 is taken, as the integer 1040 (${offer.outcome})`);
  line(reads === 1, `the counter is read once for the step (${reads} reading(s))`);
  const early = rt.receive("f", "cli", "Offer", [h + 39, 20]);
  line(early.outcome === "rejected" && early.reason === "window", `an expiry 39 heights ahead is outside Height[40..2016]: ${early.outcome}, ${early.reason}`);
  // L0-F6: no event, as every rejection: the message was not taken
  line(early.events.length === 0 && early.sent.length === 0, `the rejection outside the window reports no event (${JSON.stringify(early.events)})`);
  let thrown: unknown = null;
  try { rt.receive("g", "cli", "Offer", ["1040", 20]); } catch (e) { thrown = e; }
  line(thrown instanceof BadMessage && /whole number of its counter/.test(thrown.message), `a timeline value on the wire is a whole number, a BadMessage (HTTP 400): ${thrown instanceof Error ? `${thrown.constructor.name}: ${thrown.message}` : String(thrown)}`);
  h = 1019;
  const before = rt.receive("e", "cli", "Beat", []);
  h = 1020;
  const at = rt.receive("e", "cli", "Beat", []);
  line(before.sent.length === 0 && at.sent.map((o) => o.msg).join() === "Close", `no Close at 1019, Close at 1020 = expiry - delta (${before.sent.length}, ${at.sent.map((o) => o.msg).join()})`);
  // moves back: within 'back 6 max 2', by more than one move that is left, and more than N times
  const b = new Runtime(gen, { counters: { Height: () => h } });
  h = 100; b.receive("x", "cli", "Beat", []);
  h = 95; const ok = b.receive("x", "cli", "Beat", []);
  h = 88; const far = b.receive("x", "cli", "Beat", []);
  h = 87; const third = b.receive("x", "cli", "Beat", []);
  line(!ok.breach, "a move back by 5 is within 'back 6 max 2': no breach");
  line(far.outcome === "received" && /moved back by 7, from 95 to 88: at least 2 moves back, and 'back 6 max 2' has 1 left/.test(far.breach?.join() ?? ""), `then by 7: ${far.breach?.join() ?? "no breach"} (the step still runs: ${far.outcome})`);
  line(/moved back from 88 to 87, more than the 2 time\(s\)/.test(third.breach?.join() ?? ""), `a third move back: ${third.breach?.join() ?? "no breach"}`);
  // what the runtime tells of the readings is what the model says of them (f6b-proof.md, Lemma 5)
  const t0 = Date.now(), sound = await readings({ Runtime }, dir, 60);
  line(!sound.why, `a fall between two steps is a breach if and only if no run of the model has it, and the moves back left are the most that one has left: ${sound.why ?? `${sound.runs} runs of readings, ${sound.long} falls of more than R with no breach, ${sound.told} breaches`} (${Date.now() - t0} ms)`);
  line(sound.long >= 50 && sound.told >= 50, `enough of both (${sound.long}, ${sound.told})`);
  await eachMutant(READING_MUTATIONS, async (m, _check, load_) => {
    const r = await readings((await load_("runtime/index.ts")) as { Runtime: typeof Runtime }, dir, 60);
    line(!!r.why, `mutation ${m.name}: ${r.why ?? "NOT FOUND"}`);
  }, false, false);
  // a refused step keeps the counter's reading: with 'back 2 max 1', a move back during a step the runtime refuses
  // (the client's queue of 2 is full), then a second one after the queue drains, exhausts the budget
  const gb = await loadGenerated(load(svc("back 2 max 1"), htlc()), dir, "once");
  const w = new Runtime(gb, { counters: { Height: () => h } });
  h = 100;
  w.receive("w", "cli", "Offer", [140, 144]); // expiry - delta = -4: every Beat sends Close
  const sent = [w.receive("w", "cli", "Beat", []), w.receive("w", "cli", "Beat", [])].flatMap((d) => d.sent);
  h = 99;
  const full = w.receive("w", "cli", "Beat", []);
  for (const o of sent) w.settle("w", "cli", o.id);
  h = 100; w.receive("w", "cli", "Beat", []);
  h = 99; const second = w.receive("w", "cli", "Beat", []);
  line(full.outcome === "violation" && !full.breach && /more than the 1 time\(s\)/.test(second.breach?.join() ?? ""),
    `a move back in a refused step (${full.outcome} ${full.violation?.kind}) counts: the next one is ${second.breach?.join() ?? "no breach"}`);
  // tick and snapshot do not read the counters: the first step's reading is the instance's start
  const g1 = await loadGenerated(load(svc(""), htlc()), dir, "first");
  let n1 = 0;
  const t1 = new Runtime(g1, { counters: { Height: () => { n1++; return h; } } });
  h = 100; t1.tick("t"); t1.snapshot("t");
  const readsBefore = n1;
  h = 99; const firstStep = t1.receive("t", "cli", "Beat", []);
  line(readsBefore === 0 && !firstStep.breach, `tick and snapshot read no counter (${readsBefore} reading(s)); the first step at 99 is no move back (${firstStep.breach?.join() ?? "no breach"})`);
  // a breach found by the reading is reported on a delivery that ends before the step: a stale exchange reply
  const exSvc = `
type H = timeline back 2 max 1
contract Front {
  message Go
  queue 1
  protocol { initial I  I ? Go -> I }
}
contract Oracle {
  key exchange
  message Ask
  message Yes
  protocol { initial Idle  Idle ? Ask -> Wait  Wait ! Yes -> Idle }
}
service S {
  provides cli: Front
  requires orc: Oracle
}
`;
  const exComp = `
component C for S {
  var s: H
  on cli?Go { if s == none { s = now(H)  send orc!Ask } }
  on orc?Yes { }
}
`;
  const ge = await loadGenerated(load(exSvc, exComp), dir, "stale");
  const seenBreach: string[] = [];
  const te = new Runtime(ge, { counters: { H: () => h }, onBreach: (_e, b) => { seenBreach.push(...b); } });
  h = 100; te.receive("x", "cli", "Go", []);
  h = 97; const stale = te.receive("x", "orc", "Yes", [], { key: "not-the-exchange" });
  line(stale.outcome === "discarded" && /moved back by 3/.test(stale.breach?.join() ?? "") && seenBreach.length === 1,
    `a stale reply at 97 after 100: ${stale.outcome}, ${stale.breach?.join() ?? "no breach"} (onBreach: ${seenBreach.length})`);
  // the hook is given the delivery as the caller gets it, with the reason of a rejection
  const byHook: string[] = [];
  const tr = new Runtime(await loadGenerated(load(`type H = timeline back 2 max 1
contract Cl { message Put(h: H[0..2])  message Ok  protocol { initial I  I ? Put -> W  W ! Ok -> I } }
service S { provides cli: Cl  goal g: reach cli?Put }`, "component C for S { on cli?Put(h) { send cli!Ok } }"), dir, "hook"), { counters: { H: () => h }, onBreach: (_e, _b, d) => { byHook.push(JSON.stringify(d)); } });
  h = 100; tr.receive("x", "cli", "Put", [100]);
  h = 90; const back = tr.receive("x", "cli", "Put", [100]);
  line(back.outcome === "rejected" && back.reason === "window" && byHook.length === 1 && JSON.stringify(JSON.parse(byHook[0]), Object.keys(back).sort()) === JSON.stringify(back, Object.keys(back).sort()),
    `onBreach is given a rejection with its reason: ${byHook.join()}`);
  // a stale timer is no step: it is discarded without reading the counters (here, a counter that throws)
  const tmSvc = `
type H = timeline
contract Front {
  message Go
  message Late
  queue 2
  protocol { initial I  I ? Go -> I  I ! Late -> I }
}
service S {
  provides cli: Front
  time { timer lag 1ms }
}
`;
  const tmComp = `
component C for S {
  var s: H
  timer t
  on cli?Go { s = now(H)  start t after 5ms }
  on t { send cli!Late }
}
`;
  const gt = await loadGenerated(load(tmSvc, tmComp), dir, "stale-timer");
  let broken = false, nt = 0;
  const tt = new Runtime(gt, { clock: () => 0, counters: { H: () => { nt++; if (broken) throw new Error("the counter is down"); return 5; } } });
  tt.receive("s", "cli", "Go", []);
  broken = true;
  const readsAt = nt;
  let staleOut = "";
  try { staleOut = tt.fire("s", "t", 999).outcome; } catch (e) { staleOut = `threw: ${(e as Error).message}`; }
  line(staleOut === "discarded" && nt === readsAt, `a stale timer with a counter that is down: ${staleOut}, ${nt - readsAt} reading(s)`);
  // without 'back', every move back is a breach
  const g0 = await loadGenerated(load(svc(""), htlc()), dir, "plain");
  const p = new Runtime(g0, { counters: { Height: () => h } });
  h = 10; p.receive("y", "cli", "Beat", []);
  h = 9; const one = p.receive("y", "cli", "Beat", []);
  line(/has no moves back/.test(one.breach?.join() ?? ""), `a plain timeline: ${one.breach?.join() ?? "no breach"}`);
  let none = "";
  try { new Runtime(gen).receive("z", "cli", "Beat", []); } catch (e) { none = (e as Error).message; }
  line(/no counter for timeline Height/.test(none), `a runtime without the counter: ${none}`);
  // L0-F7 (docs/design/durable-l0.md): the instance holds the counter and each timeline value less its first reading,
  // as the model starts each counter at 0, so the range checks are the model's. Readings -(2^53 - 1), then 2^53 - 1:
  // both exact, their difference not; the model cannot move its counter that far, and the runtime refuses the step
  // (thrown, nothing changed, no breach). Values cross the boundary absolute: the wire, the events, the snapshot
  const MAX = Number.MAX_SAFE_INTEGER;
  const breaches: string[] = [];
  const f7 = new Runtime(gen, { counters: { Height: () => h }, onBreach: (_e, b) => { breaches.push(...b); } });
  const inner = () => (f7 as unknown as { instances: Map<string, { state: { v: Record<string, unknown>; tl: { h: number[] } } }> }).instances.get("q")!.state;
  h = -MAX;
  const o7 = f7.receive("q", "cli", "Offer", [h + 40, 20]);
  const kept = JSON.stringify(inner());
  line(o7.outcome === "received" && o7.events[0].values[0] === -MAX + 40 && f7.snapshot("q").variables.expiry === -MAX + 40 && inner().v.expiry === 40 && inner().tl.h[0] === 0,
    `L0-F7: the first reading -(2^53 - 1) is the origin: expiry ${o7.events[0].values[0]} on the wire and in the snapshot, ${inner().v.expiry} in the state, counter ${inner().tl.h[0]}`);
  h = MAX;
  let far7 = "";
  try { f7.receive("q", "cli", "Beat", []); } catch (e) { far7 = (e as Error).message; }
  line(/more than 2\^53 - 1 away from the instance's first reading/.test(far7) && JSON.stringify(inner()) === kept && !breaches.length,
    `L0-F7: a reading 2^54 - 2 past it is refused, the state unchanged, no breach: ${far7}`);
  h = -MAX + 20;
  const close7 = f7.receive("q", "cli", "Beat", []);
  line(close7.sent.map((x) => x.msg).join() === "Close" && inner().tl.h[0] === 20, `L0-F7: then a reading 20 past it closes (expiry - delta), as in the model: ${close7.sent.map((x) => x.msg).join()}, counter ${inner().tl.h[0]}`);
  // the converse: a value exact relative to the origin and not as an absolute number, refused as before
  const gs = await loadGenerated(load(svc(), htlc("seen = now(Height) + 1", "  var seen: Height\n")), dir, "seen");
  const s7 = new Runtime(gs, { counters: { Height: () => h } });
  h = MAX;
  let top7 = "";
  try { s7.receive("r", "cli", "Beat", []); } catch (e) { top7 = (e as Error).message; }
  line(/beyond the exact integers/.test(top7) && s7.snapshot("r").variables.seen === null, `L0-F7: now(Height) + 1 at the first reading 2^53 - 1 is refused, nothing kept: ${top7}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
