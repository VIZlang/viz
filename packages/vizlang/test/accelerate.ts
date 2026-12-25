// Item 7 of 0.2, milestones M1 to M3: acceleration of periodic timers (docs/design/item7-proof.md): the periods where
// nothing else can happen (Theorem B), and all the periods from one on as one zone (Theorem A). The closed form of the
// iterates against the periods one at a time (Lemma 1), the tail against the iterates, G3's poll and heartbeat, G2's gap,
// programs that each aim at one condition, G5's counterexamples of the accelerated search, small budgets (Proposition D:
// a result is never lost to the option), what the output says, and the
// mutations of section 12 that the code carries: each must fail G1 or G5 (differential/periodic.ts, on the seeds of
// generate-periodic.ts and on the programs here), or, for those that change no verdict, the cost of G3.
//
//   tsx packages/vizlang/test/accelerate.ts [--seeds N]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { check } from "../src/check/oracle.js";
import { iterate, tail, worthATail } from "../src/check/accelerate.js";
import { Zone, le } from "../src/check/dbm.js";
import { renderText } from "../src/text.js";
import { compareBudgets, comparePeriodic } from "./differential/periodic.js";
import { generatePeriodic } from "./differential/generate-periodic.js";
import { rng } from "./differential/generate-timed.js";
import { checkNames } from "./names.js";

const args = process.argv.slice(2);
const at = args.indexOf("--seeds");
const seeds = at < 0 ? 1500 : Number(args[at + 1]);
let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};
type R = ReturnType<typeof check>;
const states = (r: R) => ("states" in r ? r.states : -1);
const accel = (r: R) => ("acceleration" in r ? r.acceleration : undefined);

console.log("[Lemma 1: the closed form is the periods one at a time]");
{
  // random zones over three clocks, T's (2) just armed; the periods one at a time by up, guard, invariants and reset
  const rnd = rng(7), int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  let same = 0, empty = 0, differ = 0;
  for (let k = 0; k < 400; k++) {
    const P = int(1, 4), L = int(0, 3);
    const z = new Zone();
    for (const h of [1, 3]) { const lo = int(-4, 4); z.addClock(h, lo, lo + int(0, 4)); }
    if (rnd() < 0.5) z.constrain(1, 2, le(int(-2, 4)));
    if (z.empty()) continue;
    const R = z.addClock(2, -P, -P).restrict([1, 2, 3]);
    const inv = [1, 3].filter(() => rnd() < 0.5).map((h) => ({ h, b: int(2, 14) }));
    let step: Zone | null = R;
    for (let j = 1; j <= 8; j++) {
      if (step) {
        const y: Zone = step.copy().up();
        y.constrain(y.pos(2), 0, le(L));
        for (const x of inv) y.constrain(y.pos(x.h), 0, le(x.b));
        y.constrain(0, y.pos(2), le(0));
        step = y.empty() ? null : y.restrict([1, 3]).addClock(2, -P, -P).restrict([1, 2, 3]);
      }
      const closed = iterate(R, { h: 2, P }, L, 1e6, inv, j);
      if ((closed?.encode() ?? "") !== (step?.encode() ?? "")) differ++; else if (closed) same++; else empty++;
    }
  }
  line(differ === 0 && same > 500 && empty > 100, `${same} iterates equal, ${empty} empty in both, ${differ} different`);
}

console.log("[Theorem A: the tail is the periods from the n0-th on]");
{
  // on random zones, every point of a grid of halves (the bounds are whole numbers) is in the tail exactly when it is in
  // one of the iterates from the n0-th on; and a tail beyond M has one extrapolated zone, whatever its lower bound
  const rnd = rng(11), int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const holds = (z: Zone | null, x: number, y: number, t: number) => {
    if (!z) return false;
    const v = [0, x, t, y];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const b = z.at(i, j), d = v[i] - v[j]; if (b !== Infinity && (b % 2 !== 0 ? d > (b - 1) / 2 : d >= b / 2)) return false; }
    return true;
  };
  let inside = 0, outside = 0, wrong = 0, empty = 0, beyond = 0, differ = 0, taken = 0, left = 0, rule = 0;
  for (let k = 0; k < 150; k++) {
    const P = int(1, 4), L = int(1, 3), n0 = Math.ceil(P / L), c = { h: 2, P };
    const z = new Zone();
    for (const h of [1, 3]) { const lo = int(-4, 4); z.addClock(h, lo, lo + int(0, 3)); }
    if (rnd() < 0.5) z.constrain(1, 2, le(int(-2, 3)));
    if (z.empty()) continue;
    const R = z.addClock(2, -P, -P).restrict([1, 2, 3]);
    const inv = [1, 3].filter(() => rnd() < 0.4).map((h) => ({ h, b: int(4, 20) }));
    const T = tail(R, c, L, { shift: 1e6, M: 1e6 }, inv);
    if (!T) empty++;
    // up to 24 the periods after the 30th begin later than every point
    const its = Array.from({ length: 31 - n0 }, (_, i) => iterate(R, c, L, 1e6, inv, n0 + i));
    // the rule of cost: a tail is taken when it holds more than four periods
    const worth = worthATail(R, c, L, { shift: 1e6, M: 1e6 }, inv);
    if (worth !== its.slice(4).some((i) => i !== null)) rule++; else if (worth) taken++; else if (T) left++;
    for (let x = -4; x <= 24; x += 0.5) for (let y = Math.max(-4, x - 9); y <= Math.min(24, x + 9); y += 0.5) {
      const a = holds(T, x, y, -P), b = its.some((i) => holds(i, x, y, -P));
      if (a !== b) wrong++; else if (a) inside++; else outside++;
    }
    // the same zone, extrapolated, for the bound the code takes beyond M and for greater ones
    const shift = 4, M = 3 * shift + 20, far = (lo: number) => {
      const y = R.copy().up(); y.constrain(0, y.pos(2), le(P - lo));
      for (const i of inv) y.constrain(y.pos(i.h), 0, le(i.b));
      return y.empty() ? "empty" : y.restrict([1, 3]).addClock(2, -P, -P).restrict([1, 2, 3]).extrapolate(M, shift).encode();
    };
    const cut = tail(R, { h: 2, P }, 1e-6, { shift, M }, inv)?.extrapolate(M, shift).encode() ?? "empty";
    for (const more of [M + shift + 1, M + shift + 2, M + 1000, 1e9]) if (far(more) !== cut) differ++; else beyond++;
  }
  line(wrong === 0 && inside > 5_000 && outside > 50_000 && empty > 5, `${inside} points in the tail and in a period, ${outside} in neither, ${wrong} in one alone; ${empty} tails empty`);
  line(rule === 0 && taken > 20 && left > 5, `the rule of cost: ${taken} tails taken, ${left} that are not empty left out, ${rule} against the count of its periods`);
  line(differ === 0 && beyond > 400, `beyond M: ${beyond} zones the same as the one of M + shift + 1, ${differ} different`);
}

/** a poll every 5 s inside a deadline of n periods (test/time.ts) */
const poll = (n: number, o: { within?: number; lag?: string; extra?: string; onDeadline?: string } = {}) => [`
type Code = opaque
contract C {
  key s: Code
  message Open
  message Expired${o.extra ? "\n  message Tick" : ""}
  protocol { initial Idle  Idle ? Open -> Live  Live ! Expired -> Done${o.extra ?? ""} }
}
service S {
  provides cli: C
  time { timer lag ${o.lag ?? "0ms"} }
  property expires: after cli?Open respond cli!Expired within ${o.within ?? n * 5}s
}
`, `
component W for S per s: Code {
  timer poll
  timer deadline
  on cli?Open { start poll after 5s  start deadline after ${n * 5}s }
  on poll { start poll after 5s }
  on deadline { cancel poll  ${o.onDeadline ?? "send cli!Expired"} }${o.extra ? "\n  on cli?Tick { }" : ""}
}
`] as const;

console.log("[G3: the cost of a poll]");
{
  const runs = [10, 20, 40].map((n) => ({ n, plain: check(...poll(n)), fast: check(...poll(n), { accelerate: true }) }));
  line(runs.every((r) => r.plain.result === "proved" && r.fast.result === "proved"), "proved with and without acceleration for D / P = 10, 20, 40");
  line(runs.every((r) => states(r.plain) === r.n + 4), `without: ${runs.map((r) => states(r.plain)).join(", ")} states, one per period`);
  line(runs.every((r) => states(r.fast) === states(runs[0].fast)), `with: ${runs.map((r) => states(r.fast)).join(", ")} states, the same for every n`);
  const day = check(...poll(17_280), { accelerate: true });
  line(day.result === "proved" && states(day) === states(runs[0].fast), `5 s inside 24 h: ${day.result}, ${states(day)} states`);
  // a delay past the largest constant: j (P + L) is beyond 2^53 for a lag of 30 d and a period of 1 ms
  const huge = [poll(1, { lag: "30d", within: 5 })[0].replace("within 5s", "within 8000d"), poll(1)[1].replace("poll after 5s  start deadline after 5s", "poll after 1ms  start deadline after 6000d").replace("start poll after 5s", "start poll after 1ms")] as const;
  const h = check(...huge, { accelerate: true });
  line(h.result === "proved", `1 ms inside 6000 d with a lag of 30 d: ${h.result}, ${states(h)} states`);
}

/** G3's heartbeat: every `P` ms with a lag of `L` ms inside `D` ms, and a client that may send at any time */
const heartbeat = (P: number, L: number, D: number, tick = "Live ? Tick -> Live") => [`
contract C {
  message Open
  message Tick
  message Expired
  queue 1
  protocol { initial Idle  Idle ? Open -> Live  ${tick}  Live ! Expired -> Done }
}
service S {
  provides cli: C
  time { timer lag ${L}ms }
  property expires: after cli?Open respond cli!Expired within ${D + L}ms
}
`, `
component W for S {
  timer hb
  timer deadline
  on cli?Open { start hb after ${P}ms  start deadline after ${D}ms }
  on cli?Tick { }
  on hb { start hb after ${P}ms }
  on deadline { cancel hb  send cli!Expired }
}
`] as const;
const DAY = 86_400_000;

console.log("[G3: the cost of a heartbeat, with a client that may send at any time]");
{
  const short = check(...heartbeat(1000, 50, 60_000)), fast = [60_000, DAY, 30 * DAY].map((D) => check(...heartbeat(1000, 50, D), { accelerate: true }));
  line(short.result === "proved" && states(short) > 60 && fast.every((r) => r.result === "proved" && states(r) === states(fast[0])),
    `1 s with a lag of 50 ms inside 1 min: ${states(short)} states without; with: ${fast.map(states).join(", ")} inside 1 min, 24 h and 30 d`);
  // the zones at the cycle's state: a set that counts the successors offered there. The client's one message leaves that
  // state for good, so its zones come from one arming, and each gives two: its own successor and a tail
  let offered = 0;
  class Counting extends Set<string> { add(k: string) { const s = JSON.parse(k) as { mv: string[]; ci: unknown[]; tm: (number | null)[] }; if (s.tm[0] !== null && !JSON.stringify(s.ci).includes("Tick")) offered++; return super.add(k); } }
  for (const [P, L] of [[1000, 50], [1000, 300], [70, 20]]) {
    offered = 0;
    const r = check(...heartbeat(P, L, DAY, "Live ? Tick -> Done").map((x) => x.replace("on cli?Tick { }", "on cli?Tick { cancel hb  cancel deadline }").replace(/\n  property expires.*/, "")) as [string, string], { accelerate: true, discrete: new Counting() });
    const zones = (offered - 1) / 2, n0 = Math.ceil(P / L);
    line(r.result === "proved" && zones === n0 + 2, `${P} ms with a lag of ${L} ms inside 24 h: ${zones} zones at the cycle's state: the first, and ceil(P / L) + 1 = ${n0 + 1} after it`);
  }
  const far = check(...heartbeat(30 * DAY, 100_000, 8000 * DAY), { accelerate: true });
  line(far.result === "proved", `30 d with a lag of 100 s inside 8,000 d: ${far.result}, ${states(far)} states`);
}

/** Two periodic timers, every `P` ms and every `Q` ms, with a lag of `L` ms, a client that may send at any time, and the end after `D` ms */
const twoTimers = (P: number, Q: number, L: number, D: number) => heartbeat(P, L, D).map((x) => x.replace("  timer deadline\n", "  timer poll\n  timer deadline\n")
  .replace("  start deadline after", `  start poll after ${Q}ms  start deadline after`).replace("  on deadline { cancel hb", `  on poll { start poll after ${Q}ms }\n  on deadline { cancel hb  cancel poll`)) as [string, string];

console.log("[G3: the cost with two periodic timers]");
{
  // each cuts the other's wait: no tail fits, the cost is the one without acceleration, and it grows with the deadline
  // (item7-proof.md, O6). Every tail that is not empty, taken, stores more than twice as many states
  const budget = twoTimers(3, 2, 1, 20), plain = check(...budget), fast = check(...budget, { accelerate: true, maxStates: states(plain) });
  // (`acceleration` in the result: it is the accelerated search's own, not the one that runs when it stops)
  line(plain.result === "proved" && fast.result === "proved" && !!accel(fast) && states(plain) === states(fast), `3 ms and 2 ms inside 20 ms: ${states(plain)} states without, ${states(fast)} with, inside the same budget`);
  const grow = [10_000, 20_000].map((D) => [check(...twoTimers(1000, 1000, 300, D)), check(...twoTimers(1000, 1000, 300, D), { accelerate: true })]);
  line(grow.every(([a, b]) => a.result === "proved" && b.result === "proved" && states(a) === states(b)) && states(grow[1][1]) > 1.5 * states(grow[0][1]),
    `two of 1 s with a lag of 300 ms inside 10 s and 20 s: ${grow.map(([a, b]) => `${states(a)} without, ${states(b)} with`).join("; ")}`);
  // when one is much slower than the other, the tails of the faster one fit
  const slow = twoTimers(1000, 30_000, 300, 60_000), a = check(...slow), b = check(...slow, { accelerate: true });
  line(a.result === "proved" && b.result === "proved" && states(b) * 3 < states(a) && (accel(b)?.tails ?? 0) > 0, `1 s and 30 s inside 1 min: ${states(a)} states without, ${states(b)} with`);
}

console.log("[what the output says]");
{
  const off = check(...poll(20)), given = check(...poll(20), { accelerate: false });
  line(accel(off) === undefined && JSON.stringify(off) === JSON.stringify(given), "without the option: no key, the same bytes with accelerate: false");
  const on = check(...poll(20), { accelerate: true }), a = accel(on);
  line(a?.jumps === 1 && a.stepped === 1 && /not accelerated yet/.test(a.note ?? ""), `with it: ${a?.jumps} chain skipped, ${a?.stepped} firing one at a time, and a note that says why`);
  line(/acceleration: 1 chains of periods skipped/.test(renderText(on as unknown as Record<string, unknown>)), "the same in the text output");
  // a client that may send at any time, with no lag: no period is accelerated, and the output says so
  const busy = poll(20, { extra: "  Live ? Tick -> Live" });
  const b = check(...busy), c = check(...busy, { accelerate: true });
  line(b.result === "proved" && c.result === "proved" && states(b) === states(c) && accel(c)?.jumps === 0 && (accel(c)?.stepped ?? 0) >= 20 && !!accel(c)?.note,
    `a client that may send at any time: ${states(b)} and ${states(c)} states, ${accel(c)?.stepped} firings one at a time, said in the note`);
  // with a lag, the later periods are one zone, and there is no note
  const lagged = check(...heartbeat(1000, 300, 60_000), { accelerate: true }), l = accel(lagged);
  line(l?.jumps === 0 && l.tails > 0 && l.stepped === 0 && l.note === undefined && / firings with their later periods as one zone, 0 firings explored one at a time$/m.test(renderText(lagged as unknown as Record<string, unknown>)),
    `the same with a lag: ${l?.tails} firings with a tail, ${l?.stepped} one at a time, no note`);
  // no tail fits: none is counted, and the text does not say that later periods were taken together
  const cut2 = check(...twoTimers(3, 2, 1, 20), { accelerate: true }), t2 = accel(cut2);
  line(t2?.jumps === 0 && t2.tails === 0 && t2.stepped > 0 && /another deadline comes before enough later periods/.test(t2.note ?? "") && / 0 firings with their later periods as one zone, [1-9]/.test(renderText(cut2 as unknown as Record<string, unknown>)),
    `two periodic timers: ${t2?.tails} firings with a tail, ${t2?.stepped} one at a time, and a note that says why`);
  const lateBeat = heartbeat(1000, 300, 20_000).map((x) => x.replace("within 20300ms", "within 20299ms")) as [string, string];
  const lv = check(...lateBeat), lw = check(...lateBeat, { accelerate: true });
  line(lv.result === "violation" && JSON.stringify(lv) === JSON.stringify(lw), `a violation in a tail: the same bytes (${lv.result === "violation" ? lv.steps.length : 0} steps)`);
  // a violation after a skip is the one of the search without acceleration, byte for byte
  const late = poll(40, { within: 199 });
  const v = check(...late), w = check(...late, { accelerate: true });
  line(v.result === "violation" && JSON.stringify(v) === JSON.stringify(w), `a violation after 40 periods: the same bytes (${v.result === "violation" ? v.steps.length : 0} steps)`);
  // and when that search runs out of the budget, the counterexample is the accelerated search's own, and says so
  const cut = check(...late, { accelerate: true, maxStates: 20 });
  line(cut.result === "violation" && v.result === "violation" && cut.property === v.property && cut.detail === v.detail && JSON.stringify(cut.steps) === JSON.stringify(v.steps) && accel(cut)?.counterexample === "accelerated" &&
    /the search without acceleration, which gives the shortest, stopped first: state budget of 20 states/.test(accel(cut)?.note ?? "") && /; the counterexample is the one of the accelerated search/.test(renderText(cut as unknown as Record<string, unknown>)),
    `the same with 20 states: ${cut.result}, marked, here with the same steps: ${accel(cut)?.note?.slice(0, 80)}`);
  const goal = (n: number) => check(...poll(n).map((x) => x.replace("  message Expired", "  message Expired\n  message Never").replace("Live ! Expired -> Done", "Live ! Expired -> Done  Live ! Never -> Live")
    .replace("  property expires", "  goal seen: reach cli!Never\n  property expires")) as [string, string], { accelerate: true });
  const g20 = goal(20), g40 = goal(40);
  line(g20.result === "violation" && g20.kind === "unreachable_goal" && states(g20) === states(g40) && !!accel(g20)?.jumps, `an unreachable goal: found by the accelerated search (${states(g20)} and ${states(g40)} states for D / P = 20 and 40)`);
}

/** Programs for G1 that aim at one condition each, beside the random ones. */
const directed: Record<string, readonly [string, string]> = {
  "two instants exchanged each period": [`
contract C {
  message Req
  message Late
  message Resp
  queue 1
  protocol { initial I  I ? Req -> W  W ! Late -> D  W ! Resp -> D }
}
service S {
  provides cli: C
  time { timer lag 0ms }
  property ok: never cli!Late
}
`, `
component W for S {
  var u: time
  var w: time
  var x: time
  timer hb
  timer tm
  on cli?Req { u = now - 1ms  w = now  start hb after 2ms  start tm after 7ms }
  on hb { x = u  u = w  w = x  x = none  start hb after 2ms }
  on tm { cancel hb  if u < w { send cli!Resp } else { send cli!Late } }
}
`],
  "another timer's run is cut (more than 12 external results)": [`
contract C {
  message Req
  message Resp
  queue 1
  protocol { initial I  I ? Req -> W  W ! Resp -> D }
}
service S {
  provides cli: C
  time { timer lag 0ms }
  external p(x: int[0..20]): bool
}
`, `
component W for S {
  var hits: int[0..1]
  timer hb
  timer tm
  on cli?Req { start hb after 1ms  start tm after 6ms }
  on hb { start hb after 1ms }
  on tm { ${Array.from({ length: 13 }, (_, i) => `if p(${i + 1}) { hits = 1 }`).join("  ")} }
}
`],
  "a timer of an entry, with another entry's": [`
contract C {
  message Req
  message Resp
  queue 1
  protocol { initial I  I ? Req -> W  W ! Resp -> D }
}
service S {
  provides cli: C
  time { timer lag 1ms }
  property ok: after cli?Req respond cli!Resp within 14ms
}
`, `
component W for S {
  var m: map int[0..1] -> { n: int[0..1], t: timer } max 2
  on cli?Req { m[0] = { n: 0 }  m[1] = { n: 1 }  start m[0].t after 2ms  start m[1].t after 13ms }
  on m[k].t { if k == 0 { start m[0].t after 2ms } else { cancel m[0].t  send cli!Resp } }
}
`],
};

// the third firing of `hb` comes in [30, 33], the fourth in [40, 44], and `tm` fires in [42, 43]: after it, `hb` fires more
// than 1 ms and less than 5 ms later only when the third came after 32 and the fourth has not come
directed["the phase of the timer when another one fires"] = [`
contract C {
  message Req
  message Late
  message Resp
  queue 1
  protocol { initial I  I ? Req -> W  W ! Late -> D  W ! Resp -> D }
}
service S {
  provides cli: C
  time { timer lag 1ms }
  property ok: never cli!Late
}
`, `
component W for S {
  var y: time
  timer hb
  timer tm
  on cli?Req { start hb after 10ms  start tm after 42ms }
  on hb { if y == none { start hb after 10ms } else { if now > y + 1ms and now < y + 5ms { send cli!Late } else { send cli!Resp } } }
  on tm { y = now }
}
`];

// what a delivery and an external result do at one instant only, long after the first period: nothing else ends the wait
const answers = (contract: string, service: string, handlers: string) => [`
contract C {
  message Req
  message Ping
  message Pong
  message Late
  queue 1
  protocol { initial I  I ? Req -> W  ${contract} }
}
service S {
  provides cli: C
  time { timer lag 0ms }
${service}  goal seen: reach cli!Late
}
`, `
component W for S {
  var y: time
  timer hb
  on cli?Req { y = now  start hb after 2ms }
  ${handlers}
}
`] as const;
directed["a message whose answer depends on the instant"] = answers("W ? Ping -> P  P ! Pong -> W  P ! Late -> D", "",
  "on hb { start hb after 2ms }\n  on cli?Ping { if now == y + 9ms { cancel hb  send cli!Late } }");
directed["an external result whose effect depends on the instant"] = answers("W ? Ping -> P  P ! Pong -> W  W ! Late -> D", "  external p(x: int[0..1]): bool\n",
  "on hb { if p(1) { if now == y + 8ms { send cli!Late } else { start hb after 2ms } } else { start hb after 2ms } }\n  on cli?Ping { send cli!Pong }")
  .map((x) => x.replace("W ? Ping -> P  P ! Pong -> W  ", "").replace("  message Ping\n  message Pong\n", "").replace("\n  on cli?Ping { send cli!Pong }", "")) as unknown as readonly [string, string];

// ---- for Theorem A

/** G2, the gap example of section 5, with a period of `p` ms, a lag of `l` ms, Y due after `y` ms and Z `z` ms after it: T's
 *  third firing always precedes Y, and Z always comes before T's next one, so `Late` is never sent; with a tail from the
 *  first period on, T could fire in the gap between its second and third firings, and `Late` would be sent. A client that
 *  may send at any time keeps the state from being pass-through: alone, Y ends the wait by Theorem B, with no tail */
const PING = `contract B {
  message Ping
  queue 1
  protocol { initial X  X ? Ping -> X }
}
`;
const gap = (p: number, l: number, y: number, z: number, ping = true) => [`
contract C {
  message Req
  message Late
  message Resp
  queue 1
  protocol { initial I  I ? Req -> W  W ! Late -> D  W ! Resp -> D }
}
${ping ? PING : ""}service S {
  provides cli: C${ping ? "\n  provides b: B" : ""}
  time { timer lag ${l}ms }
  property ok: never cli!Late
}
`, `
component W for S {
  var phase: int[0..2]
  timer hb
  timer y
  timer z
  on cli?Req { start hb after ${p}ms  start y after ${y}ms }
${ping ? "  on b?Ping { }\n" : ""}  on y { phase = 1  start z after ${z}ms }
  on z { phase = 2 }
  on hb { if phase == 0 { start hb after ${p}ms } else { if phase == 1 { send cli!Late } else { send cli!Resp } } }
}
`] as const;
directed["G2: the gap of section 5"] = gap(10, 1, 34, 3);
directed["G2: the gap of section 5, in its own numbers"] = gap(10_000, 50, 30_160, 7_000);
// P / L = 3 / 2: the first and the second period leave a gap, [3, 5] and [6, 10]; from the second on they meet
directed["the same with nothing else possible: a jump"] = gap(10, 1, 34, 3, false);
/** programs that observe, at the first firing after an event, when that event came and when the firings around it did */
const observed = (l: number, vars: string, req: string, rest: string) => [`
contract C {
  message Req
  message Late
  message Resp
  queue 1
  protocol { initial I  I ? Req -> W  W ! Late -> D  W ! Resp -> D }
}
${PING}service S {
  provides cli: C
  provides b: B
  time { timer lag ${l}ms }
  property ok: never cli!Late
}
`, `
component W for S {
  var phase: int[0..2]
  var r: time
  var y: time
  timer hb
${vars}  on cli?Req { ${req} }
  ${rest}
}
`] as const;
// P / L = 3 / 2. `x` fires before `hb` only at 5 ms, and then `hb` too fires at 5: from there its firings are in [8, 10], then
// from 11 on. `w` in (10, 11) with the next firing after 15 needs one in (10, 11)
directed["a gap after a firing at one instant"] = observed(2, "  timer x\n  timer w\n", "r = now  start hb after 3ms  start x after 5ms  start w after 9ms", `on b?Ping { }
  on x { if phase == 0 { phase = 1 } }
  on w { if phase == 1 { phase = 2  y = now } }
  on hb { if phase == 1 { start hb after 3ms } else { cancel x  cancel w  if phase == 2 and now > r + 15ms and y < r + 11ms { send cli!Late } else { send cli!Resp } } }`);
// the second firing, before n0 = 10: a message within 15 ms, and the next firing after them
directed["a period before the tail's first"] = observed(1, "", "r = now  start hb after 10ms", `on b?Ping { if phase == 0 { phase = 1  y = now } }
  on hb { if phase == 0 { start hb after 10ms } else { if now > r + 15ms and y < r + 15ms { send cli!Late } else { send cli!Resp } } }`);
// n0 P = 100 ms, and the largest offset is 10 (r is 10 ms ahead): `hb` fires in [20, 22] and [30, 33], so a message in
// (24, 30) comes less than 10 ms before the next firing
directed["a gap above the largest offset"] = observed(1, "", "r = now + 10ms  start hb after 10ms", `on b?Ping { if phase == 0 { phase = 1  y = now } }
  on hb { if phase == 0 { start hb after 10ms } else { if y - 7ms > r + 7ms and y - 10ms < r + 10ms and now >= y + 10ms { send cli!Late } else { send cli!Resp } } }`);

/** a heartbeat with a client that may send at any time, and what happens long after its first period */
const beat = (o: { lag?: number; contract?: string; service?: string; vars?: string; req?: string; p?: string; hb?: string; rest: string; types?: string; msg?: string }) => [`
${o.types ?? ""}contract C {
  message Req${o.msg ?? ""}
  message Resp
  message Late
  queue 1
${o.contract ?? "  protocol { initial I  I ? Req -> W  W ! Resp -> D  W ! Late -> D }"}
}
${PING}service S {
  provides cli: C
  provides b: B
  time { timer lag ${o.lag ?? 1}ms }
${o.service ?? ""}}
`, `
component W for S {
${o.vars ?? ""}  timer hb
  timer tm
  on cli?Req${o.msg ? "(p)" : ""} { ${o.req ?? ""} start hb after ${o.p ?? "2ms"}  start tm after 19ms }
  on b?Ping { }
  on hb { ${o.hb ?? `start hb after ${o.p ?? "2ms"}`} }
  ${o.rest}
}
`] as const;
const reply = "on tm { cancel hb  send cli!Resp }";
directed["another timer that ends the wait, observed"] = beat({ service: "  property ok: never cli!Late\n", vars: "  var since: time\n", req: "since = now",
  rest: "on tm { cancel hb  if now > since + 20ms { send cli!Late } else { send cli!Resp } }" });
directed["a deadline only a late period can pass"] = beat({ service: "  property ok: after cli?Req respond cli!Resp within 40ms\n", rest: "on tm { }" });
directed["a request clause kept"] = beat({ contract: "  request Req -> Resp within 20ms else Late\n  protocol { initial I  I ? Req -> W  W ! Resp -> I  W ! Late -> I }", rest: reply });
directed["a request clause missed by 1 ms"] = beat({ contract: "  request Req -> Resp within 19ms else Late\n  protocol { initial I  I ? Req -> W  W ! Resp -> I  W ! Late -> I }", rest: reply });
directed["a period in the entry of a map"] = beat({ types: "type Period = duration { 2ms, 3ms }\n", msg: "(p: Period)", vars: "  var m: map int[0..0] -> { per: Period } max 1\n", req: "m[0] = { per: p }", p: "m[0].per",
  service: "  property ok: after cli?Req respond cli!Resp within 20ms\n", rest: reply });
directed["dates as values, with no clock of dates"] = beat({ types: "type Day = date 1d in @2027-01-01 .. @2027-01-02 zone +00:00\n", msg: "(p: Day)", vars: "  var d: Day\n", req: "d = p", rest: reply });
// ---- for G5, the counterexample of the accelerated search: each is a violation after periods skipped
/** a token in each period, given to the client at the end, which sends it back: the name in the trace must be the one that
 *  `viz run` gives */
const token = (lag: number, ext: string, hb: string) => [`
type Tok = opaque
contract C {
  message Open
  message Back(t: Tok)
  message Done(t: Tok)
  message Bad
  queue 1
  protocol { initial I  I ? Open -> W  W ! Done -> G  G ? Back -> H  H ! Bad -> F  H ! Done -> F }
}
${PING}service S {
  provides cli: C${lag ? "\n  provides b: B" : ""}
${ext}  time { timer lag ${lag}ms }
  property no: never cli!Bad
}
`.replace(lag ? "" : PING, ""), `
component K for S {
  var tok: Tok
  timer hb
  timer end
  on cli?Open { start hb after 5ms  start end after 98ms }
${lag ? "  on b?Ping { }\n" : ""}  on hb { ${hb}  start hb after 5ms }
  on end { cancel hb  if tok != none { send cli!Done(tok) } }
  on cli?Back(t) { if tok == t { send cli!Bad } else { send cli!Done(t) } }
}
`] as const;
directed["a value made in each period"] = token(0, "", "tok = new");
directed["a value made in each period, in a tail"] = token(2, "", "tok = new");
directed["a value made in each period and asked about"] = token(2, "  external pure ok(t: Tok): bool\n", "tok = new  if ok(tok) { }");
// the tail passes both bounds: `slow` is the first that the search looks at, and `fast` the first that passes
directed["two bounds that pass in a tail"] = beat({ service: "  property slow: after cli?Req respond cli!Resp within 60ms\n  property fast: after cli?Req respond cli!Resp within 40ms\n", rest: "on tm { }" });
directed["a first arming longer than the period"] = beat({ service: "  property ok: after cli?Req respond cli!Resp within 118ms\n", rest: reply }).map((x) => x.replace("start hb after 2ms  start tm after 19ms", "start hb after 30ms  start tm after 118ms")) as unknown as readonly [string, string];
// the entry goes to the end of the map in each period: the order of the entries is another one after each firing
directed["an entry put back in each period"] = beat({ vars: "  var m: map int[0..1] -> { n: int[0..1] } max 2\n", req: "m[0] = { n: 0 }  m[1] = { n: 1 }", hb: "remove m[0]  m[0] = { n: 0 }  start hb after 2ms",
  service: "  property ok: never cli!Late\n", rest: "on tm { cancel hb  for x in m { if x == 1 { send cli!Late } } }" });
// ---- "The same firing" (section 8): what one period does is written in the next one with other names, or another order
// the client's message cancels the timer, and leads to a state with the discrete part of the one after a skip
directed["a skip beside a step that cancels its timer"] = beat({ contract: "  message Stop\n  protocol { initial I  I ? Req -> W  W ? Stop -> P  P ! Resp -> D }", service: "  property ok: cli?Req precedes each cli!Resp within 40ms\n",
  vars: "  var m: map int[0..0] -> { n: int[0..1] } max 1\n", rest: "on tm { }\n  on cli?Stop { cancel hb  send cli!Resp }" }).map((x) => x.replace("  message Late\n", "")) as unknown as readonly [string, string];
/** two entries that a `for` visits in an order that the search chooses; `change`: what the period does to them after it */
const visited = (change: string, late = 1) => beat({ service: "  property ok: never cli!Late\n", vars: "  var m: map int[0..1] -> { n: int[0..1] } max 2\n  var last: int[0..1]\n", req: "m[0] = { n: 0 }  m[1] = { n: 1 }  last = 0 ",
  hb: `last = 0  for x in m { last = x }  ${change}  start hb after 2ms`, rest: `on tm { cancel hb  if last == ${late} { send cli!Late } else { send cli!Resp } }` });
directed["an order of `for` in each period"] = visited("");
directed["an order of `for` that each period changes"] = visited("if last == 0 { remove m[0]  m[0] = { n: 0 } } else { remove m[1]  m[1] = { n: 1 } }", 0);
directed["the entry of the timer renewed in each period"] = beat({ types: "type Tok = opaque\n", service: "  property ok: never cli!Late\n", vars: "  var m: map Tok -> { hb: timer } max 1\n  var k: Tok\n", req: "k = new  m[k] = { }",
  rest: "on tm { remove m[k]  send cli!Late }" }).map((x) => x.replace("  timer hb\n", "").replace("start hb after 2ms  start tm", "start m[k].hb after 2ms  start tm")
  .replace("on hb { start hb after 2ms }", "on m[x].hb { remove m[x]  k = new  m[k] = { }  start m[k].hb after 2ms }")) as unknown as readonly [string, string];
directed["a value made in each period that a `for each` may watch"] = beat({ types: "type Tok = opaque\n", vars: "  var k: Tok\n", hb: "k = new  start hb after 2ms", rest: "on g[k]?Go { send g[k]!Ok }\n  on tm { cancel hb  send cli!Late }",
  service: "  provides g: G max 1\n  property once: for each k: first g[k]?Go precedes each g[k]!Ok\n  property ok: never cli!Late\n" })
  .map((x) => x.replace("service S {", "contract G {\n  key k: Tok\n  message Go\n  message Ok\n  queue 1\n  protocol { initial I  I ? Go -> W  W ! Ok -> end }\n}\nservice S {").replace("  var k: Tok", "  var t: Tok").replace("k = new", "t = new")) as unknown as readonly [string, string];
directed["a period that is one only with the result true"] = beat({ service: "  external ok(): bool\n  property ok: after cli?Req respond cli!Resp within 40ms\n", hb: "if ok() { start hb after 2ms } else { cancel tm  send cli!Resp }", rest: "on tm { }" });
// the violation needs an instant that is no whole ms, so the solver's instants are in tenths, the delay of the tail too
directed["a violation at a fraction of a ms, after a tail"] = beat({ vars: "  var r: time\n", req: "r = now", service: "  property ok: never cli!Late\n", contract: "  message Stop\n  protocol { initial I  I ? Req -> W  W ? Stop -> P  P ! Resp -> D  P ! Late -> D }",
  rest: "on tm { }\n  on cli?Stop { cancel hb  if now > r + 40ms and now < r + 41ms { send cli!Late } else { send cli!Resp } }" });
/** two entries with a timer each, put in out of the order of their keys, so the run has their clocks in another order than
 *  the stored state (item3-proof.md, 9.1, Lemma R): `per`, whose timer is periodic, and `oth` */
const outOfOrder = (per: number, oth: number, hb: string) => beat({ service: "  property ok: never cli!Late\n", vars: "  var m: map int[0..2] -> { t: timer } max 3\n", req: `m[2] = { }  m[1] = { }  m[0] = { }  start m[${oth}].t after 90ms `,
  rest: `on tm { cancel m[${per}].t  cancel m[${oth}].t  send cli!Late }` }).map((x) => x.replace("  timer hb\n", "").replace("start hb after 2ms  start tm", `start m[${per}].t after 2ms  start tm`)
  .replace("on hb { start hb after 2ms }", `on m[x].t { if x == ${per} { ${hb}  start m[x].t after 2ms } }`)) as unknown as readonly [string, string];
directed["two timers of entries put in out of order"] = outOfOrder(2, 0, "");
directed["the same, and the entry put back in each period"] = outOfOrder(1, 0, "remove m[x]  m[x] = { }");
/** Two timers whose periods are skipped one after the other: `one` moves the entries round, and `two`, from 61 ms on, puts the
 *  two of equal text back. After the first skip the run has those two in another order than the stored state, and the
 *  second skip starts there: only the build by the pairs of Lemma R gives this counterexample */
const TURN = "a skip right after another, with two equal entries in another order";
directed[TURN] = [`
type Tok = opaque
contract C {
  message Req
  message Late
  queue 1
  protocol { initial I  I ? Req -> W  W ! Late -> D }
}
service S {
  provides cli: C
  time { timer lag 0ms }
  property ok: never cli!Late
}
`, `
component K for S {
  var m: map Tok -> { n: int[0..2] } max 4
  var k0: Tok
  var k1: Tok
  var t1: Tok
  var t2: Tok
  var a: Tok
  var b: Tok
  timer one
  timer two
  timer tm
  on cli?Req { t1 = new  t2 = new  k1 = new  k0 = new  m[k0] = { n: 0 }  m[k1] = { n: 1 }  m[t1] = { n: 2 }  m[t2] = { n: 2 }  start one after 10ms  start two after 61ms  start tm after 69ms }
  on one { a = k0  b = k1  k0 = t2  k1 = t1  t1 = a  t2 = b  m[k0].n = 0  m[k1].n = 1  m[t1].n = 2  m[t2].n = 2  a = none  b = none  start one after 10ms }
  on two { remove m[t1]  m[t1] = { n: 2 }  remove m[t2]  m[t2] = { n: 2 }  start two after 2ms }
  on tm { send cli!Late }
}
`];
// the corpus's program with a periodic timer: its tail while the client may send, its jump once it may not
const CASE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "test", "conformance", "cases", "heartbeat");
directed["the heartbeat of the conformance cases"] = [fs.readFileSync(path.join(CASE, "service.viz"), "utf8"), fs.readFileSync(path.join(CASE, "component.viz"), "utf8")];
/** a program with a clock of dates, which reads now(D) if nothing else is given: its hours are long, so are the periods */
const dated = (zone: string, o: { service?: string; msg?: string; vars?: string; req?: string; rest?: string } = {}) =>
  beat({ types: `type Hour = date 1h in @2027-03-28T00:00 .. @2027-03-28T04:00 zone ${zone}\n`, vars: "  var h: Hour\n", req: "h = now(Hour)", rest: reply, ...o })
  .map((x) => x.replace("lag 1ms", "lag 10min").replaceAll("after 2ms", "after 20min").replace("after 19ms", "after 50min")) as unknown as readonly [string, string];
const DATED: Record<string, readonly [string, string]> = { "the clock of dates": dated("+00:00"), "a clock of dates in a named zone": dated("Europe/Paris", { service: "  tz 2026f\n" }),
  "a timer at a date, now(D) not read": dated("+00:00", { msg: "(p: Hour)", vars: "  timer al\n", req: "start al at p", rest: `${reply}\n  on al { }` }),
  "a window of a date field, now(D) not read": dated("+00:00", { msg: "(p: Hour[0..1])", req: "h = p" }) };

/** What each directed program is for: its verdict, and what the accelerated search must do in it: skip a chain ("jump"), take
 *  a tail that is not empty ("tail"), try Theorem A or B and leave the firing as it is ("stepped"), or find no cycle */
const EXPECTED: Record<string, readonly [verdict: string, reach: "jump" | "tail" | "stepped" | "no cycle"]> = {
  "two instants exchanged each period": ["property", "no cycle"],
  "another timer's run is cut (more than 12 external results)": ["inconclusive", "jump"],
  "a timer of an entry, with another entry's": ["proved", "jump"],
  "the phase of the timer when another one fires": ["property", "jump"],
  "a message whose answer depends on the instant": ["proved", "jump"],
  "an external result whose effect depends on the instant": ["proved", "stepped"],
  "G2: the gap of section 5": ["proved", "stepped"],
  "G2: the gap of section 5, in its own numbers": ["proved", "stepped"],
  "the same with nothing else possible: a jump": ["proved", "jump"],
  "a gap after a firing at one instant": ["proved", "stepped"],
  "a period before the tail's first": ["property", "stepped"],
  "a gap above the largest offset": ["proved", "stepped"],
  "another timer that ends the wait, observed": ["proved", "tail"],
  "a deadline only a late period can pass": ["property", "tail"],
  "a request clause kept": ["proved", "tail"],
  "a request clause missed by 1 ms": ["property", "tail"],
  "a period in the entry of a map": ["proved", "tail"],
  "dates as values, with no clock of dates": ["proved", "tail"],
  "a value made in each period": ["property", "jump"],
  "a value made in each period, in a tail": ["property", "tail"],
  "a value made in each period and asked about": ["property", "tail"],
  "two bounds that pass in a tail": ["property", "tail"],
  "a first arming longer than the period": ["property", "tail"],
  "an entry put back in each period": ["property", "tail"],
  "a skip beside a step that cancels its timer": ["property", "tail"],
  "an order of `for` in each period": ["property", "tail"],
  "an order of `for` that each period changes": ["property", "tail"],
  "the entry of the timer renewed in each period": ["property", "tail"],
  "a value made in each period that a `for each` may watch": ["property", "tail"],
  "a period that is one only with the result true": ["property", "tail"],
  "a violation at a fraction of a ms, after a tail": ["property", "tail"],
  "two timers of entries put in out of order": ["property", "tail"],
  "the same, and the entry put back in each period": ["property", "tail"],
  "the heartbeat of the conformance cases": ["proved", "jump"],
  [TURN]: ["property", "jump"],
};
/** the seeds for the gate of small budgets */
const SMALL = 130;
/** the one whose tail holds too few periods to be taken, and is taken with the rule of cost off: the mutations need it */
const SHORT = "a gap after a firing at one instant";

/** the directed programs whose own counterexample the first build does not give, but the one by the pairs of Lemma R */
const PAIRS = ["two timers of entries put in out of order", "the same, and the entry put back in each period", TURN];
const byPairs = (name: string, pairs: boolean): string | null => (pairs === PAIRS.includes(name) ? null : `its own counterexample is built by the pairs: ${pairs}`);
/** G1 on the directed programs, then on the seeds, up to the first failure. */
const gate = (chk: typeof check, n: number): { why: string | null; where: string; jumps: number; tails: number; ran: number } => {
  let jumps = 0, tails = 0;
  for (const [name, [s, c]] of Object.entries(directed)) {
    const r = comparePeriodic(chk, s, c, 20_000);
    // (a checker that skips nothing, as `no-tail`, needs none)
    const why = r.why ?? (r.pairs ? byPairs(name, true) : null);
    if (why) return { why, where: name, jumps, tails, ran: 0 };
    if (r.jumps) jumps++;
    if (r.tails) tails++;
  }
  for (let seed = 1; seed <= n; seed++) {
    const g = generatePeriodic(seed, true);
    const r = comparePeriodic(chk, g.service, g.component, 20_000);
    if (r.why) return { why: r.why, where: `seed ${seed}`, jumps, tails, ran: seed };
    if (r.jumps) jumps++;
    if (r.tails) tails++;
  }
  return { why: null, where: "", jumps, tails, ran: n };
};
/** whether the programs of a run of the gate skip periods, and take tails that are not empty, often enough */
const reached = (g: { jumps: number; tails: number }): boolean => g.jumps > seeds / 20 && g.tails > seeds / 20;
/** the one whose tail would start beyond the constants of the program: it would save nothing */
const BEYOND = "a gap above the largest offset";
/** G3's heartbeat: how its cost grows with the deadline; or a tail beyond the constants, taken; or null */
const cost = (chk: typeof check): string | null => {
  const [a, b] = [40, 80].map((n) => states(chk(...heartbeat(1000, 300, n * 1000), { accelerate: true })));
  if (a !== b) return `${a} states inside 40 periods, ${b} inside 80`;
  const [c, d] = [false, true].map((accelerate) => states(chk(...directed[BEYOND], { accelerate })));
  return c === d ? null : `${BEYOND}: ${c} states without, ${d} with`;
};

/** A wait of 60 periods in which nothing else can happen, and then a message with many values or, `ordered`, with more
 *  orders than a budget; beside them, a violation in 9 steps. The search without acceleration meets the violation first; a
 *  jump puts the message one level away. */
const beside = (ordered: boolean) => [`
${ordered ? "type T = ordered\n" : ""}contract C {
  message Slow
  message Go
  message Late
  message Many(${ordered ? "a: T, b: T, c: T, d: T, e: T" : "n: int[0..40]"})
  message B
  message Bad
  queue 1
  protocol { initial I  I ? Slow -> W  W ! Late -> X  X ? Many -> Y  I ? Go -> G1  G1 ? B -> G2  G2 ? B -> G3  G3 ? B -> G4  G4 ? B -> G5  G5 ! Bad -> D }
}
service S {
  provides cli: C
  time { timer lag 0ms }
  property no: never cli!Bad
}
`, `
component K for S {
  timer hb
  timer tm
  var n: int[0..5] = 0
  on cli?Slow { start hb after 1ms  start tm after 60ms }
  on hb { start hb after 1ms }
  on tm { cancel hb  send cli!Late }
  on cli?Go { }
  on cli?Many(${ordered ? "a, b, c, d, e" : "m"}) { }
  on cli?B { n = n + 1  if n >= 4 { send cli!Bad } }
}
`] as const;
/** Proposition D on the programs above, the directed ones and `n` seeds, up to the first failure */
const budgets = (chk: typeof check, n: number): { why: string | null; saved: number; both: number; gained: number; ran: number } => {
  const sum = { why: null as string | null, saved: 0, both: 0, gained: 0, ran: 0 };
  const one = (where: string, x: readonly [string, string], only?: number[]) => {
    const r = compareBudgets(chk, x[0], x[1], only);
    if (r.why) sum.why = `${where}: ${r.why}`;
    for (const k of ["saved", "both", "gained", "ran"] as const) sum[k] += r[k];
    return !r.why;
  };
  if (!one("a jump, and a message with many values", beside(false), [40, 80]) || !one("a jump, and a message with too many orders", beside(true), [20_000])) return sum;
  for (const [name, x] of Object.entries(directed)) if (!one(name, x)) return sum;
  for (let seed = 1; seed <= n; seed++) { const g = generatePeriodic(seed, true); if (!one(`seed ${seed}`, [g.service, g.component])) return sum; }
  return sum;
};

console.log("[G1 on the directed programs]");
for (const [name, [s, c]] of Object.entries(directed)) {
  const r = comparePeriodic(check, s, c, 20_000);
  const [verdict, reach] = EXPECTED[name] ?? [];
  const does = r.jumps ? "jump" : r.tails ? "tail" : r.stepped ? "stepped" : "no cycle";
  const why = r.why ?? byPairs(name, r.pairs);
  line(!why && r.verdict === verdict && does === reach, `${name}: ${r.verdict}, ${r.jumps} skipped, ${r.tails} with a tail, ${r.stepped} one at a time${r.periods ? `, ${r.periods} periods in its own counterexample` : ""}${why ? `: ${why}` : ""}`);
}
{
  const [s, c] = directed["the heartbeat of the conformance cases"], a = check(s, c), b = check(s, c, { accelerate: true }), k = accel(b);
  line((k?.jumps ?? 0) > 0 && (k?.tails ?? 0) > 0 && states(b) < states(a), `the heartbeat of the conformance cases: ${states(a)} states without, ${states(b)} with; ${k?.jumps} chains skipped, ${k?.tails} tails`);
}
// section 5.1: a program with a clock of dates has no cycle, by C2 (the guard on the end of the unit is in the log)
for (const [name, [s, c]] of Object.entries(DATED)) {
  const plain = check(s, c), fast = check(s, c, { accelerate: true });
  line(plain.result === "proved" && JSON.stringify(plain) === JSON.stringify(fast), `${name}: left out, the same bytes (${plain.result}, ${states(plain)} states${plain.result === "error" ? `, ${JSON.stringify(plain.errors)}` : ""})`);
}

/** `n` periods, each with a new value that a pure external is asked about */
const asking = (n: number) => token(2, "  external pure ok(t: Tok): bool\n", "tok = new  if ok(tok) { }").map((x) => x.replace("after 98ms", `after ${5 * n + 3}ms`)) as unknown as readonly [string, string];
/** G4: a program in which the search meets no periodic cycle gives the same bytes; in another, the key says what was done */
const corpus = (chk: typeof check, maxStates?: number): { same: number; timed: number; stopped: number; met: string[]; wrong: string } => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const sum = { same: 0, timed: 0, stopped: 0, met: [] as string[], wrong: "" }, budget = maxStates === undefined ? {} : { maxStates };
  for (const d of ["examples", "test/conformance/cases", "test/exactness"].flatMap((x) => fs.readdirSync(path.join(root, x)).sort().map((y) => `${x}/${y}`))) {
    if (!fs.existsSync(path.join(root, d, "service.viz"))) continue;
    const svc = fs.readFileSync(path.join(root, d, "service.viz"), "utf8");
    for (const f of fs.readdirSync(path.join(root, d)).filter((x) => /^component.*\.viz$/.test(x)).sort()) {
      const comp = fs.readFileSync(path.join(root, d, f), "utf8"), stats: { jumps?: number; tails?: number; stepped?: number } = {};
      const plain = chk(svc, comp, budget), fast = chk(svc, comp, { ...budget, accelerate: true, stats });
      if (plain.result === "inconclusive") sum.stopped++;
      if (stats.jumps || stats.tails || stats.stepped) { sum.met.push(`${d}/${f}`); if (!accel(fast) && fast.result !== "violation") sum.wrong ||= `${d}/${f}: no key`; continue; }
      if (JSON.stringify(plain) !== JSON.stringify(fast)) { sum.wrong ||= `${d}/${f}: other bytes`; continue; }
      sum.same++;
      if (stats.jumps !== undefined && / time \{/.test(svc)) sum.timed++;
    }
  }
  return sum;
};
/** What no verdict shows: the two bounds of section 8, and the time and the tables of a check with two searches. Null, or
 *  what a checker does instead */
const BOUNDS: Record<string, (chk: typeof check) => string | null> = {
  // two polls, one after the other, of 60,000 periods each
  "the bound is on the periods of all the skips together": (chk) => {
    const r = chk(`
contract C {
  message Open
  message Mid
  message Done
  protocol { initial I  I ? Open -> L  L ! Mid -> M  M ! Done -> D }
}
service S {
  provides cli: C
  time { timer lag 0ms }
  property no: never cli!Done
}
`, `
component K for S {
  timer hb
  timer hc
  timer e1
  timer e2
  on cli?Open { start hb after 1ms  start e1 after 60s }
  on hb { start hb after 1ms }
  on hc { start hc after 1ms }
  on e1 { cancel hb  send cli!Mid  start hc after 1ms  start e2 after 60s }
  on e2 { cancel hc  send cli!Done }
}
`, { accelerate: true, maxStates: 100 });
    return r.result === "inconclusive" && r.code === "limit.accelerated_trace" && /its own has more than 100000 periods/.test(r.reason) ? null : `${r.result} (${r.result === "inconclusive" ? r.reason : ""})`;
  },
  "the time is that of both searches": (chk) => {
    const real = Date.now;
    let t = 0;
    try {
      Date.now = () => (t += 1000); // each reading is a second after the one before
      const stats: { again?: boolean } = {}, r = chk(...heartbeat(1000, 50, 60_000), { maxStates: 100, accelerate: true, timing: true, stats }), last = t;
      // the first search reads the clock first, and nothing reads it after the last search
      return stats.again && "ms" in r && r.ms === last - 1000 ? null : `${"ms" in r ? r.ms : "no"} ms of ${last - 1000}`;
    } finally { Date.now = real; }
  },
  // (after a skip, the violation is the one of the search without acceleration, which runs then)
  "the time is that of both searches, where the first finds a violation": (chk) => {
    const real = Date.now;
    let t = 0;
    try {
      Date.now = () => (t += 1000);
      const stats: { jumps?: number } = {}, r = chk(...poll(50, { within: 249 }), { accelerate: true, timing: true, stats }), last = t;
      return r.result === "violation" && stats.jumps && r.ms === last - 1000 ? null : `${r.result}, ${"ms" in r ? r.ms : "no"} ms of ${last - 1000}`;
    } finally { Date.now = real; }
  },
  // (where many of its programs stop at the limit)
  "the corpus gives the same bytes with 300 states too": (chk) => {
    const c = corpus(chk, 300);
    return c.wrong || (c.stopped > 10 ? null : `${c.stopped} programs stop at the limit`);
  },
  "the tables of the search that stopped are released before the other one runs": (chk) => {
    const stats: { again?: boolean; kept?: number } = {};
    chk(...heartbeat(1000, 50, 60_000), { maxStates: 100, accelerate: true, stats });
    return stats.again && stats.kept === 0 ? null : `${stats.kept} entries and bytes kept`;
  },
  // 9,000 periods of a state with 100 entries: some 177 million characters
  "the bound is on the size of the steps too": (chk) => {
    const r = chk(...(beat({ vars: "  var m: map int[0..99] -> { n: int[0..1] } max 100\n", req: Array.from({ length: 100 }, (_, i) => `m[${i}] = { n: 1 } `).join(" "), rest: "on tm { cancel hb  send cli!Late }", service: "  property ok: never cli!Late\n", lag: 0 })
      .map((x) => x.replace(PING, "").replace("  provides b: B\n", "").replace("  on b?Ping { }\n", "").replace("after 19ms", "after 18001ms")) as unknown as readonly [string, string]), { accelerate: true, maxStates: 20 });
    return r.result === "inconclusive" && r.code === "limit.accelerated_trace" && /the steps of its own take about \d{9} characters, and the most is 100000000/.test(r.reason) ? null : `${r.result} (${r.result === "inconclusive" ? r.reason : ""})`;
  },
};

console.log("[G4: the corpus, with the option and without]");
{
  const { same, timed, met, wrong } = corpus(check);
  line(!wrong && same > 50 && timed > 3 && met.join() === "test/conformance/cases/heartbeat/component.viz", `${same} programs give the same bytes, ${timed} of them with time; a periodic timer in ${met.join(", ")}${wrong ? `; ${wrong}` : ""}`);
}

console.log("[G5: the counterexamples of the accelerated search]");
{
  // (the comparison above replays it; here, that the shape is still the one that needs the pairs)
  const turn: { pairs?: boolean } = {}, r = check(...(directed[TURN] as [string, string]), { accelerate: true, maxStates: 8, stats: turn });
  line(r.result === "violation" && r.steps.length === 25 && turn.pairs === true, `${TURN}: ${r.result === "violation" ? r.steps.length : 0} steps, built by the pairs`);
  // each is replayed by viz run inside the check: one that it does not give is an internal error
  const [svc, comp] = directed["two bounds that pass in a tail"];
  const two = check(svc, comp, { accelerate: true, ownTrace: true });
  line(two.result === "violation" && two.property === "fast" && /'fast'/.test(two.detail) && two.steps[two.steps.length - 1].act?.type === "advance",
    `of two bounds, the first that passes: ${two.result === "violation" ? two.detail : two.result}`);
  // thousands of periods, that the search without acceleration has no states for: a jump, and a tail
  const lost = (x: readonly [string, string]) => check(...(x as [string, string]), { accelerate: true, maxStates: 1000 });
  const firings = (r: R) => (r.result === "violation" ? r.steps.filter((x) => x.act?.type === "timer").length : -1);
  const far = lost(poll(5000, { within: 24_999 })), wide = lost(heartbeat(1000, 50, 5_000_000).map((x) => x.replace("within 5000050ms", "within 5000049ms")) as [string, string]);
  line(far.result === "violation" && firings(far) >= 4999 && accel(far)?.counterexample === "accelerated", `a jump of 5,000 periods: ${far.result}, ${firings(far)} firings`);
  line(wide.result === "violation" && firings(wide) > 4500 && accel(wide)?.counterexample === "accelerated", `a tail of about 5,000 periods: ${wide.result}, ${firings(wide)} firings`);
  const over = lost(poll(100_010, { within: 500_049 }));
  line(over.result === "inconclusive" && over.code === "limit.accelerated_trace" && /found a violation \(property of expires\) and gives no counterexample of it: its own has more than 100000 periods/.test(over.reason),
    `past 100,000 periods: ${over.result === "inconclusive" ? `${over.code}: ${over.reason.slice(0, 150)}` : over.result}`);
  for (const [what, bound] of Object.entries(BOUNDS)) { const why = bound(check); line(!why, `${what}${why ? `: ${why}` : ""}`); }
  // the replay does not read again what the periods before did: 8,000 periods took more than two minutes
  const t0 = Date.now(), asks = check(...asking(8000), { accelerate: true, maxStates: 200 }), took = Date.now() - t0;
  line(asks.result === "violation" && asks.steps.length > 10_000 && took < 60_000, `8,000 periods that each ask about a new value: ${asks.result}, ${asks.result === "violation" ? asks.steps.length : 0} steps (~${(took / 1000).toFixed(1)} s)`);
}

console.log("[small budgets: what the search without acceleration concludes is never lost to the option (Proposition D)]");
{
  for (const [ordered, maxStates, code] of [[false, 80, "state budget of 80 states"], [true, 20_000, "ordered fields"]] as const) {
    const x = beside(ordered), stats: { jumps?: number; tails?: number; again?: boolean } = {};
    const plain = check(...x, { maxStates }), fast = check(...x, { maxStates, accelerate: true, stats });
    line(plain.result === "violation" && stats.again === true && stats.jumps === 1 && stats.tails === 0 && JSON.stringify(plain) === JSON.stringify(fast),
      `a jump puts ${code} before a violation: the other search runs, and gives it byte for byte (${states(plain)} states)`);
  }
  // both stop: the other search's result, and what the accelerated one did
  const x = heartbeat(1000, 50, 60_000), y = check(...x, { maxStates: 100 }), z = check(...x, { maxStates: 100, accelerate: true }), note = accel(z)?.note ?? "";
  line(y.result === "inconclusive" && z.result === "inconclusive" && accel(y) === undefined && (accel(z)?.tails ?? 0) > 0 && JSON.stringify({ ...z, acceleration: undefined }) === JSON.stringify(y) &&
    /^the accelerated search stopped first, and this is the result of the search without acceleration, which ran then: state budget of 100 states/.test(note),
    `both stop at 100 states: the result of the search without acceleration, and the note: ${note.slice(0, 60)}`);
  // nothing skipped: the search is the one without acceleration, and does not run twice
  const stats: { again?: boolean } = {}, w = check(...twoTimers(3, 2, 1, 20), { maxStates: 50, accelerate: true, stats });
  line(w.result === "inconclusive" && !stats.again && accel(w)?.jumps === 0 && accel(w)?.tails === 0, "with nothing skipped before the limit, no second search");
  const b = budgets(check, SMALL);
  line(!b.why && b.saved >= 5 && b.both > 20 && b.gained > 20, b.why ?? `${b.ran} budgets: ${b.saved} where only the accelerated search stops, ${b.both} where both do, ${b.gained} where only the other does`);
}

// ---------------------------------------------------------------- the mutations

/** A mutation: what it breaks (`cost`: no verdict, only the cost that G3 pins; `budget`: the results at a limit, which `budgets` compares; `every`: nothing, the control of `EVERY`; `bound`: only that of BOUNDS; else `by`: the directed program, or the seed, of G1 that must fail, whatever others do), and the texts it replaces (each occurs once in its file of src/check). */
interface Mutation { name: string; what: string; by?: string | number; cost?: true; every?: true; budget?: true; bound?: string; edits: [file: string, from: string, to: string][] }
const A = "accelerate.ts", K = "keyed.ts";
/** the rule of cost off: every tail that is not empty is taken. The mutations of Theorem A carry it, so that they show on
 *  programs of short deadlines too; the code with it alone must agree with the plain search as the code does */
const EVERY: [file: string, from: string, to: string] = [K, "worthATail(k.zone, c, sem.lag, K, inv) ? tail(", "true ? tail("];
const HANDLES = "if (!handlesOf(r.n, slots).every((x, i) => x === (i + 1 === h ? arm.h : i + 1))) return null;";
const MUTATIONS: Mutation[] = [
  { name: "stores-now", by: 69, what: "a cycle that also stores `now` in a variable is accelerated", edits: [
    [A, "r.ops.length !== 2) return null;\n  const [due, arm] = r.ops;", "r.ops.length < 2) return null;\n  const due = r.ops[0], arm = r.ops[r.ops.length - 1];"],
    [A, HANDLES, HANDLES.replace("x === (i", "r.ops.some((o) => o.k === \"make\" && o.h === x) || x === (i")]] },
  { name: "clocks-move", by: "two instants exchanged each period", what: "the other clocks are not compared, only the log is read", edits: [[A, HANDLES, "if (handlesOf(r.n, slots)[h - 1] !== arm.h) return null;"]] },
  { name: "discrete-changes", by: "the same with nothing else possible: a jump", what: "a run that changes the discrete state is a cycle", edits: [[K, "if (!c || disc[id] !== k.d) return [k];", "if (!c) return [k];"]] },
  // (a send alone would not show: it commutes with the cycle, and the state after it has the delivery enabled)
  { name: "environment", by: "a message whose answer depends on the instant", what: "a message of the environment enabled at the state, sent or delivered, is ignored", edits: [[K, "if (!sameRun(y.a, y.ext, x.a, x.ext))", "if (y.a.type !== \"env_send\" && y.a.type !== \"deliver\" && !sameRun(y.a, y.ext, x.a, x.ext))"]] },
  { name: "externals", by: 709, what: "the same firing with other external results is taken as the cycle", edits: [[A, " && ea.length === eb.length && ea.every((x, i) => x === eb[i]);", ";"]] },
  { name: "period-0", by: 29, what: "a timer re-armed after 0 ms is accelerated", edits: [[A, "if (!(arm.lo > 0)) return null;", ""]] },
  { name: "alarms", by: 7, what: "the alarms of timed properties are not in the pass-through test", edits: [[K, "return !f && cutHere === null;", "return (!f || !!f.alarm) && cutHere === null;"]] },
  { name: "cut-run", by: "another timer's run is cut (more than 12 external results)", what: "a run that the search cuts is not another run", edits: [[K, "return !f && cutHere === null;", "return !f;"]] },
  { name: "empty-iterate", by: "another timer's run is cut (more than 12 external results)", what: "the search for m runs over every j, an empty iterate read as pass-through", edits: [[A, "const last = at(N) ? N : least(1, N, (j) => !at(j)) - 1;", "const last = N;"]] },
  { name: "invariants", by: "another timer's run is cut (more than 12 external results)", what: "the invariants of the other clocks are not applied to an iterate", edits: [[A, "for (const x of inv) z.constrain(z.pos(x.h), 0, le(x.b));", ""]] },
  { name: "lag-once", by: "the phase of the timer when another one fires", what: "the lag is counted once, not once per period", edits: [[A, "hi = j * (c.P + L);", "hi = j * c.P + L;"]] },
  { name: "one-too-far", by: "the phase of the timer when another one fires", what: "the jump lands one period after m", edits: [[A, "return { m, zone: at(m)! };", "return { m, zone: at(m + 1) ?? at(m)! };"]] },
  // Theorem A
  { name: "every-tail", what: "the rule of cost off: no mutation, the control of the ones below", every: true, edits: [EVERY] },
  { name: "tail-floor", by: "a gap after a firing at one instant", what: "n0 is P / L rounded down", edits: [EVERY, [A, "Math.ceil(c.P / L)", "Math.floor(c.P / L)"]] },
  { name: "tail-from-1", by: "G2: the gap of section 5", what: "the tail starts at the first period", edits: [EVERY, [A, "const n0 = firstInTail(c, L);", "const n0 = 1;"]] },
  { name: "tail-early", by: "a gap after a firing at one instant", what: "the tail is counted from the firing before R1", edits: [EVERY, [A, "Math.min(n0 * c.P,", "Math.min((n0 - 1) * c.P,"]] },
  { name: "tail-lag-0", by: 597, what: "a tail is taken with a lag of 0, as if it were 1 ms", edits: [EVERY, [K, "if (!(sem.lag > 0)) { stepped++; return [k]; }", ""], [A, "Math.ceil(c.P / L)", "Math.ceil(c.P / Math.max(L, 1))"]] },
  { name: "tail-invariants", by: 64, what: "the invariants of the other clocks are not applied to the tail", edits: [EVERY, [K, "tail(k.zone, c, sem.lag, K, inv)", "tail(k.zone, c, sem.lag, K, [])"]] },
  { name: "tail-alarms", by: 355, what: "the alarms of timed properties are not checked on a tail", edits: [
    EVERY,
    [K, "const next = t ? [k, as(t)] : [k];", "const next = t ? [k, as(t)] : [k];\n      if (t) noAlarm.add(as(t).zone.encode());"],
    [K, "let jumps = 0, tails = 0, stepped = 0;", "let jumps = 0, tails = 0, stepped = 0;\n  const noAlarm = new Set<string>();"],
    [K, "for (const x of sem.alarms(s)) {\n        if (alarmAllowed", "for (const x of sem.alarms(s)) {\n        if (!noAlarm.has(z!.encode()) && alarmAllowed"]] },
  { name: "tail-alone", by: "a period before the tail's first", what: "the tail replaces R1, and the periods before n0 are lost", edits: [EVERY, [K, "const next = t ? [k, as(t)] : [k];", "const next = t ? [as(t), as(t)] : [k];"]] },
  { name: "not-re-armed", by: "the same with nothing else possible: a jump", what: "the timer's clock is not at its reset in the tail or the iterate", edits: [EVERY, [A, ".addClock(c.h, -c.P, -c.P)", ".addClock(c.h, -c.P, 0)"]] },
  { name: "beyond-m", by: "a gap above the largest offset", what: "the bound that stands for a delay beyond M is only the largest offset", edits: [EVERY, [A, "Math.min(n0 * c.P, k.M + k.shift + 1)", "Math.min(n0 * c.P, k.shift + 1)"]] },
  { name: "tail-trace", by: "a deadline only a late period can pass", what: "a violation found after a tail is reported by the accelerated search", edits: [[K, "if (f) return jumps || tails ? plain", "if (f) return jumps ? plain"]] },
  // G5
  { name: "too-few-periods", by: "a deadline only a late period can pass", what: "a counterexample has one period less than its delay needs", edits: [[A, "Math.max(firstInTail(k.c, L), Math.ceil(d / ((k.c.P + L) * scale)))", "Math.max(firstInTail(k.c, L), Math.ceil(d / ((k.c.P + L) * scale))) - 1"]] },
  { name: "tail-delay", by: "a deadline only a late period can pass", what: "the delay of a tail is solved with no lower bound", edits: [[A, "{ lo: firstInTail(k.c, L) * k.c.P, hi: null }", "{ lo: 0, hi: null }"], [A, "Math.max(firstInTail(k.c, L), Math.ceil(", "Math.max(0, Math.ceil("]] },
  { name: "first-firing", by: "the phase of the timer when another one fires", what: "the firing that leads to a skip is one of its periods", edits: [[K, "for (let n = periods[at.length]; n > 0; n--)", "for (let n = periods[at.length] - 1; n > 0; n--)"]] },
  { name: "first-delay", by: "a deadline only a late period can pass", what: "the firing that leads to a skip comes a period after the step before it", edits: [[K, "      compact.push({ inv, ops: got.ops! });", "      if (skip && j > 1) {\n        const p = tsteps[j - 2];\n        tsteps[j - 2] = { inv: p.inv, ops: [...p.ops, { k: \"make\", h: -j, lo: 0, hi: 0 }] };\n        tsteps[j - 1] = { inv: [...inv, { h: -j, b: skip.c.P + sem.lag }], ops: [{ k: \"bound\", a: 0, b: -j, bound: le(-skip.c.P) }, ...got.ops!] };\n      }\n      compact.push({ inv, ops: got.ops! });"]] },
  { name: "names-once", by: "a value made in each period", what: "the periods do not step the handler: the names are those of the first firing", edits: [[K, "        cur = x.state;\n", "        cur = { ...x.state, v: { ...x.state.v, ...(\"tok\" in cur.v ? { tok: cur.v.tok } : {}) } };\n"]] },
  // the same firing: each part of it as it was written for the first
  { name: "landing-of-any", by: "a skip beside a step that cancels its timer", what: "the landing is computed for every successor, with the timer or without", edits: [[K, "if (x.a.type !== \"timer\" || arm?.k !== \"make\" || arm.lo !== k.c.P || arm.hi !== k.c.P || !sameAs(own.state, disc[id])) return false;", ""],
    [K, "if (!handlesOf(x.n, slots).every((h, i) => h === (i + 1 === k.c.h ? arm.h : was[i]))) return false;", ""]] },
  { name: "key-once", by: "the entry of the timer renewed in each period", what: "each period fires the timer of the first one's entry", edits: [[K, "{ key: to(bare.key, []) }", "{ key: bare.key }"]] },
  { name: "order-index", by: "an order of `for` that each period changes", what: "each period visits the entries at the first one's places", edits: [[K, "const i = left.indexOf(to(visited[order.length], made));", "const i = own[order.length] ?? 0;"]] },
  { name: "no-answers", by: "a value made in each period that a `for each` may watch", what: "the choices that a step was not given stop the replay", edits: [[K, "{ ...plainStep, fork: false, clock", "{ ...plainStep, clock"]] },
  { name: "externals-once", by: "a period that is one only with the result true", what: "the periods do not have the first one's external results", edits: [[K, "stepper.step(s, a, got.ext, { ...plainStep, fork", "stepper.step(s, a, got.ext.map((x) => x && s === x0), { ...plainStep, fork"]] },
  { name: "other-start", by: "a skip right after another, with two equal entries in another order", what: "a skip that starts from another order of the entries ends the check", edits: [[K, "if (base.form !== form) throw new ReplayMiss(", "if (base.form !== form) throw new Error("]] },
  { name: "key-always", by: 1, what: "the key `acceleration` is given where no periodic cycle was met", edits: [[K, "=> (jumps || tails || stepped ? {\n", "=> (timed ? {\n"]] },
  { name: "second-time", what: "the time is that of the second search alone", bound: "the time is that of both searches", edits: [[K, "const plain = opts.timing ? { ...r, ...ms() } : r;", "const plain = r;"]] },
  { name: "tables-kept", what: "the tables of the first search stay beside those of the second", bound: "the tables of the search that stopped are released before the other one runs", edits: [[K, "for (const x of lists) x.length = 0;", ""]] },
  { name: "store-kept", what: "the store of the first search stays beside that of the second", bound: "the tables of the search that stopped are released before the other one runs", edits: [[K, "store.release();", ""]] },
  { name: "zone-table-kept", what: "the table of zones of the first search stays beside the second", bound: "the tables of the search that stopped are released before the other one runs", edits: [[K, "exact.release();", ""]] },
  { name: "store-count", what: "the store of the first search says that it has no state, and lets go of nothing", bound: "the tables of the search that stopped are released before the other one runs", edits: [["encode.ts", "  release(): void {\n", "  release(): void {\n    this.size = 0;\n    if (!this.size) return;\n"]] },
  { name: "store-chunks", what: "the store of the first search keeps the chunks that its last state read names", bound: "the tables of the search that stopped are released before the other one runs", edits: [["encode.ts", "    this.hintChunk.fill(new Uint8Array(0));\n    this.rb = new Uint8Array(0);\n    this.tablesByShape", "    this.tablesByShape"]] },
  { name: "tenths", by: "a violation at a fraction of a ms, after a tail", what: "the delay of a tail is read as whole ms where the solver gives tenths", edits: [[A, "Math.ceil(d / ((k.c.P + L) * scale))", "Math.ceil(d / (k.c.P + L))"]] },
  { name: "longest-skip", what: "the bound is on the periods of the longest skip", bound: "the bound is on the periods of all the skips together", edits: [[K, "if (periods.reduce((a, b) => a + b, 0) > MAX_PERIODS)", "if (Math.max(0, ...periods) > MAX_PERIODS)"]] },
  { name: "any-size", what: "the size of the steps has no bound", bound: "the bound is on the size of the steps too", edits: [[K, "if (text > MAX_TEXT) ", "if (text < 0) "]] },
  { name: "other-bound", by: "two bounds that pass in a tail", what: "a bound that passes first must be the one of the violation found", edits: [[K, "if (at.length && r.result", "if (at.length < 0 && r.result"]] },
  { name: "one-build", by: "a deadline only a late period can pass", what: "a tail always has its first number of periods", edits: [[K, "if (need.some((x, i) => x !== periods[i])) return need;", ""]] },
  { name: "tail-ends", what: "the tail has only its first period", cost: true, edits: [[A, "Math.min(n0 * c.P, k.M + k.shift + 1), null);", "Math.min(n0 * c.P, k.M + k.shift + 1), n0 * (c.P + L));"]] },
  { name: "beyond-constants", what: "a tail is taken also where it starts beyond the constants", cost: true, edits: [[A, "  if (firstInTail(c, L) * c.P > k.M + k.shift) return false;\n", ""]] },
  // Proposition D
  { name: "no-second-search", what: "nothing runs after the state budget stops the accelerated search", budget: true, edits: [[K, "if (over) return stopped(budgetResult());", "if (over) return budgetResult();"]] },
  { name: "other-limit", what: "nothing runs after another limit stops the accelerated search", budget: true, edits: [[K, "if (lim) return stopped(limitResult(lim));", "if (lim) return limitResult(lim);"]] },
  { name: "after-a-tail-only", what: "the other search runs only if a tail was taken", budget: true, edits: [[K, "if (!jumps && !tails) return own;", "if (!tails) return own;"]] },
  { name: "both-silent", what: "both searches stop, and the result does not say so", budget: true, edits: [[K, "if (plain.result !== \"inconclusive\") return plain;", "if (plain) return plain;"]] },
  // the key of a marked result, the build of a counterexample, and what a limit gives
  { name: "own-key-zero", by: "the phase of the timer when another one fires", what: "the key of the marked counterexample says that nothing was skipped", edits: [[K, "acceleration: { ...a, counterexample: \"accelerated\", note:", "acceleration: { ...a, jumps: 0, tails: 0, stepped: 0, counterexample: \"accelerated\", note:"]] },
  { name: "both-key-more", what: "the key says more than was done when both searches stop", budget: true, edits: [[K, "return { ...plain, acceleration: { ...a, note:", "return { ...plain, acceleration: { ...a, jumps: a.jumps + 7, stepped: a.stepped + 7, note:"]] },
  { name: "always-pairs", by: "an entry put back in each period", what: "the first build of a counterexample with a map or a set always fails", edits: [[K, "if (base.form !== form) throw new ReplayMiss(", "if (base.form !== form || (!paired && colls.size)) throw new ReplayMiss("]] },
  { name: "violation-time", what: "the time of a violation after a skip is that of the last search alone", bound: "the time is that of both searches, where the first finds a violation", edits: [[K, "r.kind !== \"unreachable_goal\") return opts.timing ? { ...r, ...ms() } : r;", "r.kind !== \"unreachable_goal\") return r;"]] },
  { name: "limit-key", what: "a search without time that stops at a limit gives the key", bound: "the corpus gives the same bytes with 300 states too", edits: [[K, "if (!jumps && !tails) return own;", "if (!jumps && !tails) return opts.accelerate && !timed ? { ...own, acceleration: { jumps, tails, stepped } } as Inconclusive : own;"]] },
  { name: "no-tail", what: "no tail is stored", cost: true, edits: [[K, "const next = t ? [k, as(t)] : [k];", "const next = [k];"]] },
];

console.log("[the mutations; each must fail G1 on the program that it names]");
{
  const t0 = Date.now();
  const base = gate(check, seeds);
  line(!base.why && reached(base) && cost(check) === null, `the code as it is: ${base.why ? `${base.where}: ${base.why}` : `every program agrees, periods skipped in ${base.jumps}, a tail in ${base.tails}`} (~${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-accelerate-"));
  // (the program that a mutation names may be past the seeds asked for: the sources must agree on it too)
  const named = (by: Mutation["by"]) => { const g = typeof by === "number" ? generatePeriodic(by, true) : null; return g ? [g.service, g.component] as const : directed[by ?? ""]; };
  const sound = new Map([...new Set(MUTATIONS.flatMap((m) => (m.cost || m.budget || m.every || m.bound ? [] : [m.by])))].map((by) => { const p = named(by), r = p && comparePeriodic(check, p[0], p[1], 20_000); return [by, r ? r.why ?? (r.pairs && typeof by === "string" ? byPairs(by, true) : null) : null] as const; }));
  line([...sound.values()].every((w) => !w), `the code as it is agrees on every program that a mutation names${[...sound].filter(([, w]) => w).map(([by, w]) => `; not on ${by}: ${w!.slice(0, 130)}`).join("")}`);
  try {
    fs.cpSync(path.join(src, "..", "tz"), path.join(tmp, "tz"), { recursive: true }); // beside `src`, where its release is read
    for (const mu of MUTATIONS) {
      const root = path.join(tmp, mu.name);
      fs.cpSync(src, root, { recursive: true });
      const were = new Map<string, string>();
      for (const [file, from, to] of mu.edits) {
        const f = path.join(root, "check", file);
        const text = fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
        const n = text.split(from).length - 1;
        if (n !== 1) throw new Error(`mutation ${mu.name}: the text to replace occurs ${n} times in ${file}`);
        if (!were.has(file)) were.set(file, text);
        fs.writeFileSync(f, text.replace(from, () => to));
      }
      for (const [file, was] of were) checkNames(mu.name, file, was, fs.readFileSync(path.join(root, "check", file), "utf8"));
      const mod = await import(pathToFileURL(path.join(root, "check", "oracle.ts")).href) as { check: typeof check };
      if (mu.budget) {
        const r = budgets(mod.check, SMALL);
        line(!!r.why, `${mu.name}: ${mu.what}: ${r.why ? `fails at ${r.why.slice(0, 170)}` : "SURVIVES"}`);
        continue;
      }
      if (mu.every) {
        const g = gate(mod.check, seeds), r = comparePeriodic(mod.check, ...directed[SHORT], 20_000);
        // every tail costs more than the plain search here: a proof within its budget is kept
        const two = twoTimers(3, 2, 1, 20), plain = check(...two), stats: { again?: boolean } = {}, kept = mod.check(...two, { maxStates: states(plain), accelerate: true, stats });
        line(plain.result === "proved" && stats.again === true && JSON.stringify(kept) === JSON.stringify(plain), `${mu.name}: a proof of ${states(plain)} states, within that budget: kept, byte for byte`);
        line(!g.why && g.tails > base.tails && r.tails > 0, `${mu.name}: ${mu.what}: ${g.why ? `${g.where}: ${g.why}` : `every program agrees, a tail in ${g.tails}`}`);
        continue;
      }
      if (mu.cost) {
        const r = cost(mod.check);
        line(r !== null, `${mu.name}: ${mu.what}: ${r ?? "SURVIVES"}`);
        // the gate itself must notice a checker that takes no tail: it changes no verdict
        if (mu.name === "no-tail") {
          const g = gate(mod.check, seeds);
          line(!g.why && !reached(g), `${mu.name}: too few tails for the gate: ${g.why ?? `${g.tails} programs with a tail`}`);
        }
        continue;
      }
      if (mu.bound) {
        const why = BOUNDS[mu.bound](mod.check);
        line(!!why, `${mu.name}: ${mu.what}: ${why ?? "SURVIVES"}`);
        continue;
      }
      const p = named(mu.by);
      if (!p) throw new Error(`mutation ${mu.name}: no directed program is named '${mu.by}'`);
      const r = comparePeriodic(mod.check, p[0], p[1], 20_000), why = r.why ?? (r.pairs && typeof mu.by === "string" ? byPairs(mu.by, true) : null), where = typeof mu.by === "number" ? `seed ${mu.by}` : mu.by;
      line(!!why && !sound.get(mu.by), `${mu.name}: ${mu.what}: ${why ? `fails at ${where}${sound.get(mu.by) ? ", as the sources do" : ""} (${why.slice(0, 130)})` : `SURVIVES ${where}`}`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
