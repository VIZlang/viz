// Self-test of instants and timers in map entries (F3 with F5, docs/design/0.1-language.md, step 8): a field of type
// `time` in an entry, a `timer` of each entry (`start m[k].t …`, `cancel m[k].t`, `on m[k].t { … }`), removing an
// entry cancels its timers, a new or replaced entry starts with them disarmed, and the booking case of AT14 with a
// map, scaled by 1, 1,000 and 86,400. The differential test (differential/run-collections.ts) compares the checker
// with the reference explorers on generated programs.
import { check, runComponent } from "../src/check/oracle.js";
import type { Step } from "../src/check/explore.js";
import { scheduledName } from "../src/runtime/http.js";

type R = ReturnType<typeof check>;
let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};
const show = (r: R) =>
  `${r.result}${"kind" in r && r.kind ? "/" + r.kind : ""}${"property" in r && r.property ? "/" + r.property : ""}${"states" in r ? ", " + r.states + " states" : ""}${"detail" in r ? ": " + r.detail : ""}`;
/** viz run reproduces the counterexample, step for step (AT12) */
const replays = (svc: string, comp: string, r: R) => {
  if (r.result !== "violation" || !r.steps.length) return false;
  const x = runComponent(svc, comp, { trace: r.steps } as never) as { result: string; steps?: Step[] };
  return x.result === "violation" && JSON.stringify(x.steps) === JSON.stringify(r.steps);
};
/** viz run on a list of actions: its steps, or the error */
const run = (svc: string, comp: string, acts: object[]) =>
  runComponent(svc, comp, { trace: [{ step: 0 }, ...acts.map((act, i) => ({ step: i + 1, act }))] } as never) as
    { result: string; steps?: (Step & { timers?: Record<string, string> })[]; errors?: { message: string }[]; detail?: string; kind?: string };

// ---- holds that expire: an instant and a timer in each entry
const svc = (props: string) => `
type K = opaque
contract Holds {
  key id: K
  message Hold
  message Held
  message Refused
  message Release
  message Released
  queue 1
  protocol {
    initial Idle
    Idle     ? Hold    -> Deciding
    Deciding ! Held    -> Holding
    Deciding ! Refused -> Idle
    Holding  ? Release -> Leaving
    Leaving  ! Released -> Idle
  }
}
contract Log {
  message Expired
  queue 2
  protocol { initial L  L ? Expired -> L }
}
service Hotel {
  provides cli: Holds max 2
  requires log: Log
  time { timer lag 1s }
${props}
}
`;
const comp = (vars: string, onHold: string, onRelease: string, onTtl: string) => `
component HotelImpl for Hotel {
${vars}
  on cli[id]?Hold { ${onHold} }
  on cli[id]?Release { ${onRelease} }
  on holds[h].ttl { ${onTtl} }
}
`;
const VARS = "  var holds: map K -> { since: time, ttl: timer } max 2";
const HOLD = "holds[id] = { since: now }  start holds[id].ttl after 1h  send cli[id]!Held";

console.log("[timers of map entries]");
{
  // the timer of an entry fires an hour later and removes it
  const s = svc("  property p: never log!Expired");
  const c = comp(VARS, HOLD, "remove holds[id]  send cli[id]!Released", "remove holds[h]  send log!Expired");
  const r = check(s, c);
  line(r.result === "violation" && "property" in r && r.property === "p" && replays(s, c, r), `an entry's timer fires and its handler runs: a counterexample that viz run replays (${show(r)})`);
  const fire = r.result === "violation" ? r.steps.find((x) => x.act && (x.act as { type: string }).type === "timer") : undefined;
  line(!!fire && /^timer 'holds\[#\d\]\.ttl' fires$/.test(fire.action) && (fire.act as { timer: string; key?: string }).timer === "holds.ttl" && typeof (fire.act as { key?: string }).key === "string",
    `the trace names the entry: '${fire?.action}', ${JSON.stringify(fire?.act)}`);
  const before = r.result === "violation" ? r.steps[r.steps.indexOf(fire!) - 1] as Step & { timers?: Record<string, string> } : undefined;
  line(!!before?.timers && Object.keys(before.timers).some((k) => /^holds\[#\d\]\.ttl$/.test(k)) && JSON.stringify(before.variables).includes('"since":"@'),
    `the state shows the entry's instant and its armed timer (${JSON.stringify(before?.variables)} ${JSON.stringify(before?.timers)})`);
}
{
  // removing an entry cancels its timer: released before the hour, nothing expires
  const s = svc("  property p: never log!Expired");
  const c = comp(VARS, HOLD, "remove holds[id]  send cli[id]!Released", "send log!Expired");
  const acts = [
    { type: "env_send", port: "cli", key: "#1", msg: "Hold", values: [] },
    { type: "deliver", port: "cli", key: "#1" },
    { type: "env_receive", port: "cli", key: "#1" },
    { type: "env_send", port: "cli", key: "#1", msg: "Release", values: [] },
    { type: "deliver", port: "cli", key: "#1" },
  ];
  const x = run(s, c, acts);
  const last = x.steps?.[x.steps.length - 1];
  line(x.result !== "error" && !!last && !last.timers && JSON.stringify(last.variables) === '{"holds":[]}', `removing the entry disarms its timer (${x.result}${x.errors ? " " + x.errors.map((e) => e.message).join(" | ") : ""}${x.detail ? " " + x.detail : ""}: ${JSON.stringify(last?.variables)} ${JSON.stringify(last?.timers)})`);
  const y = run(s, c, [...acts, { type: "advance", ms: 3_600_000 }, { type: "timer", timer: "holds.ttl", key: "#1" }]);
  const why = JSON.stringify(y);
  line(y.result === "error" && /holds\[\\"#1\\"\]\.ttl is not armed/.test(why), `viz run refuses to fire it (${y.result}: ${(y as { message?: string }).message})`);
  const r = check(s, c.replace("on cli[id]?Hold { ", "on cli[id]?Hold { if size(holds) == 1 { send cli[id]!Refused } else { ").replace("send cli[id]!Held }", "send cli[id]!Held } }"));
  line(r.result === "violation", `while it is held, the hour can still pass (${show(r)})`);
}
{
  // a replaced entry starts with its timers disarmed; cancelling the timer of an absent entry does nothing
  const s = svc("  property p: never log!Expired");
  const c = comp(VARS, "holds[id] = { since: now }  start holds[id].ttl after 1h  holds[id] = { since: now }  send cli[id]!Held",
    "send cli[id]!Released", "send log!Expired");
  const r = check(s, c);
  line(r.result === "proved", `a replaced entry's timer is disarmed (${show(r)})`);
  const c1 = comp(VARS, "holds[id] = { since: now }  start holds[id].ttl after 1h  remove holds[id]  cancel holds[id].ttl  send cli[id]!Held",
    "send cli[id]!Released", "send log!Expired");
  const r1 = check(s, c1);
  line(r1.result === "proved", `cancelling the timer of an absent entry does nothing (${show(r1)})`);
  const c2 = comp(VARS, "holds[id] = { since: now }  start holds[id].ttl after 1h  holds[id].since = now  send cli[id]!Held",
    "send cli[id]!Released", "send log!Expired");
  const r2 = check(s, c2);
  line(r2.result === "violation" && replays(s, c2, r2), `changing a field keeps the timer armed (${show(r2)})`);
}
{
  // starting the timer of an absent entry is a runtime error
  const s = svc("");
  const c = comp(VARS, "start holds[id].ttl after 1h  send cli[id]!Held", "send cli[id]!Released", "remove holds[h]");
  const r = check(s, c);
  line(r.result === "violation" && "kind" in r && r.kind === "runtime_error" && /has no entry for key/.test(r.detail ?? ""), `'start' on an absent entry: ${show(r)}`);
}
{
  // a stored instant in an entry against now: the hold is refused within a minute of the last one
  const s = svc("  property p: never cli!Refused");
  const c = comp(VARS, "if exists k in holds: now < holds[k].since + 1min { send cli[id]!Refused } else { if size(holds) == 2 { send cli[id]!Refused } else { " + HOLD + " } }",
    "if id in holds { remove holds[id] }  send cli[id]!Released", "remove holds[h]");
  const r = check(s, c);
  line(r.result === "violation" && replays(s, c, r), `an entry's instant compared with now (${show(r)})`);
  // with a lag of 0 and holds spaced by the timer: never two holds within a minute of each other
  // released, a hold stays until its timer: so a new one waits the minute
  const c2 = c.replace("if id in holds { remove holds[id] }  send cli[id]!Released", "send cli[id]!Released");
  const r2 = check(s.replace("property p: never cli!Refused", "property q: at_most 1 cli!Held within 59s"), c2);
  line(r2.result === "proved", `holds are at least a minute apart (${show(r2)})`);
}

{
  // a timer started after a duration kept in the entry: 1 h, larger than every other constant of the program, still
  // bounds the extrapolation; fired an hour after the hold, the timer never finds it a millisecond old
  const s = svc("  property p: never log!Expired");
  const c = `
type Ttl = duration { 1h }
component HotelImpl for Hotel {
  var holds: map K -> { since: time, d: Ttl, ttl: timer } max 1
  on cli[id]?Hold { if size(holds) == 1 { send cli[id]!Refused } else { holds[id] = { since: now, d: 1h }  start holds[id].ttl after holds[id].d  send cli[id]!Held } }
  on cli[id]?Release { send cli[id]!Released }
  on holds[h].ttl { if now < holds[h].since + 1ms { send log!Expired }  remove holds[h] }
}
`;
  const r = check(s, c);
  line(r.result === "proved", `a duration from an entry's field bounds the extrapolation (${show(r)})`);
}

{
  // the HTTP adapter's scheduler keeps one handle per entry's timer: two entries do not replace each other's
  const a = scheduledName({ entity: "e", timer: "holds.ttl", key: "#1", generation: 1, at: 5 });
  const b = scheduledName({ entity: "e", timer: "holds.ttl", key: "#2", generation: 1, at: 7 });
  line(a !== b, `the scheduler names the timers of two entries apart (${a}, ${b})`);
}

console.log("[the booking case of AT14, with a map]");
{
  // a slot of length LEN must start at least LEAD after now and must not overlap a stored one; each stored slot is
  // forgotten when its timer fires, HOLD after it was booked
  const booking = (k: number, lead: number, len: number, props: string) => [`
type Slot = int[0..1]
contract C {
  message Book(start: time[0ms..${(lead + len) * 2 * k}ms])
  message Ok
  message No
  queue 1
  protocol { initial I  I ? Book -> W  W ! Ok -> I  W ! No -> I }
}
service S {
  provides cli: C
  time { timer lag 0ms }
${props}
}
`, `
component B for S {
  var slots: map Slot -> { at: time, done: timer } max 2
  var next: Slot = 0
  on cli?Book(start) {
    if start < now + ${lead * k}ms { send cli!No }
    else if exists s in slots: start < slots[s].at + ${len * k}ms and slots[s].at < start + ${len * k}ms { send cli!No }
    else if next in slots { send cli!No }
    else {
      slots[next] = { at: start }
      start slots[next].done after ${(lead + len) * k}ms
      if next == 0 { next = 1 } else { next = 0 }
      send cli!Ok
    }
  }
  on slots[s].done { remove slots[s] }
}
`] as const;
  const sig = (r: R) => `${r.result}${"property" in r && r.property ? "/" + r.property : ""} ${"states" in r ? r.states : ""} ${"transitions" in r ? r.transitions : ""}`;
  for (const [lead, len, what] of [[5000, 86_400_000, "5 s lead, 24 h slots"], [86_400_000, 5000, "24 h lead, 5 s slots"]] as const) {
    for (const [props, want] of [
      ["  property answered: after cli?Book respond cli!Ok or cli!No within 0ms", "proved"],
      [`  property spaced: at_most 1 cli!Ok within ${"LEN"}ms`, "violation"],
    ] as const) {
      const rs = [1, 1000, 86_400].map((k) => check(...booking(k, lead, len, props.replace("LEN", String(len * k)))));
      line(rs.every((r) => sig(r) === sig(rs[0])) && rs[0].result === want,
        `${what}, ${want === "proved" ? "every booking answered" : "two slots booked within one slot's length"}, scaled by 1, 1,000 and 86,400: the same verdict and counts (${sig(rs[0])})`);
      if (want === "violation") {
        const [s, c] = booking(1, lead, len, props.replace("LEN", String(len)));
        line(replays(s, c, rs[0]), `${what}: viz run replays the counterexample`);
      }
    }
  }
}

console.log("[what the typechecker rejects]");
{
  const s = svc("");
  const cases: [string, string, string, string, string][] = [
    ["a timer with no handler", VARS, HOLD, "send cli[id]!Released", "no handler"],
    ["a handler of no timer", "  var holds: map K -> { since: time } max 2", "holds[id] = { since: now }  send cli[id]!Held", "send cli[id]!Released", "have no timer 'ttl'"],
    ["reading a timer as a value", VARS, "if holds[id].ttl == none { } " + HOLD, "send cli[id]!Released", "is a timer of the entries"],
    ["starting a field", VARS, "holds[id] = { since: now }  start holds[id].since after 1s  send cli[id]!Held", "send cli[id]!Released", "('since' is a field)"],
    ["an instant plus a duration in a field", VARS, "holds[id] = { since: now }  holds[id].since = holds[id].since + 1s  send cli[id]!Held", "send cli[id]!Released", "is not allowed"],
    ["a timer given a value", VARS, "holds[id] = { since: now, ttl: now }  send cli[id]!Held", "send cli[id]!Released", "ttl"],
    ["a field named __proto__", "  var holds: map K -> { __proto__: time, ttl: timer } max 2", HOLD, "send cli[id]!Released", "'__proto__' cannot name a field"],
    ["a message-field window in a map", "  var holds: map K -> { since: time[0ms..1s], ttl: timer } max 2", HOLD, "send cli[id]!Released", "'time[…]' is the type of a message field"],
  ];
  for (const [what, vars, hold, release, frag] of cases) {
    const ttl = what === "a timer with no handler" || what === "a handler of no timer" ? "" : "remove holds[h]";
    let c = comp(vars, hold, release, ttl);
    if (what === "a timer with no handler") c = c.replace(/\n  on holds\[h\]\.ttl \{[^}]*\}/, "");
    const r = check(s, c);
    const msg = r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : r.result;
    line(r.result === "error" && msg.includes(frag), `${what}: ${msg}`);
  }
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
