// Item 7 of 0.2, milestone M1: acceleration of periodic timers where nothing else can happen (Theorem B of
// docs/design/item7-proof.md). The closed form of the iterates against the periods one at a time (Lemma 1), G3's poll,
// programs that each break one condition, what the output says, and the mutations of section 12 that M1's code
// carries: each must fail G1 (differential/periodic.ts, on the seeds of generate-periodic.ts and on the programs here).
//
//   tsx packages/vizlang/test/accelerate.ts [--seeds N]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { check } from "../src/check/oracle.js";
import { iterate } from "../src/check/accelerate.js";
import { Zone, le } from "../src/check/dbm.js";
import { renderText } from "../src/text.js";
import { comparePeriodic } from "./differential/periodic.js";
import { generatePeriodic } from "./differential/generate-periodic.js";
import { rng } from "./differential/generate-timed.js";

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

console.log("[what the output says]");
{
  const off = check(...poll(20)), given = check(...poll(20), { accelerate: false });
  line(accel(off) === undefined && JSON.stringify(off) === JSON.stringify(given), "without the option: no key, the same bytes with accelerate: false");
  const on = check(...poll(20), { accelerate: true }), a = accel(on);
  line(a?.jumps === 1 && a.stepped === 1 && /not accelerated yet/.test(a.note ?? ""), `with it: ${a?.jumps} chain skipped, ${a?.stepped} firing one at a time, and a note that says why`);
  line(/acceleration: 1 chains of periods skipped/.test(renderText(on as unknown as Record<string, unknown>)), "the same in the text output");
  // a client that may send at any time: nothing is skipped until M2, and the output says so
  const busy = poll(20, { extra: "  Live ? Tick -> Live" });
  const b = check(...busy), c = check(...busy, { accelerate: true });
  line(b.result === "proved" && c.result === "proved" && states(b) === states(c) && accel(c)?.jumps === 0 && (accel(c)?.stepped ?? 0) >= 20 && !!accel(c)?.note,
    `a client that may send at any time: ${states(b)} and ${states(c)} states, ${accel(c)?.stepped} firings one at a time, said in the note`);
  // a violation after a skip is the one of the search without acceleration, byte for byte
  const late = poll(40, { within: 199 });
  const v = check(...late), w = check(...late, { accelerate: true });
  line(v.result === "violation" && JSON.stringify(v) === JSON.stringify(w), `a violation after 40 periods: the same bytes (${v.result === "violation" ? v.steps.length : 0} steps)`);
  // and when that search runs out of the budget, the result says that a violation was found
  const cut = check(...late, { accelerate: true, maxStates: 20 });
  line(cut.result === "inconclusive" && cut.code === "limit.accelerated_trace" && /found a violation \(property of expires\)/.test(cut.reason), `the same with 20 states: ${cut.result === "inconclusive" ? `${cut.code}: ${cut.reason.slice(0, 110)}` : cut.result}`);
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

/** G1 on the directed programs, then on the seeds, up to the first failure. */
const gate = (chk: typeof check, n: number): { why: string | null; where: string; jumps: number; ran: number } => {
  let jumps = 0;
  for (const [name, [s, c]] of Object.entries(directed)) {
    const r = comparePeriodic(chk, s, c, 20_000);
    if (r.why) return { why: r.why, where: name, jumps, ran: 0 };
    if (r.jumps) jumps++;
  }
  for (let seed = 1; seed <= n; seed++) {
    const g = generatePeriodic(seed);
    const r = comparePeriodic(chk, g.service, g.component, 20_000);
    if (r.why) return { why: r.why, where: `seed ${seed}`, jumps, ran: seed };
    if (r.jumps) jumps++;
  }
  return { why: null, where: "", jumps, ran: n };
};

console.log("[G1 on the directed programs]");
for (const [name, [s, c]] of Object.entries(directed)) {
  const r = comparePeriodic(check, s, c, 20_000);
  line(!r.why && r.verdict !== "error", `${name}: ${r.verdict}, ${r.jumps} skipped, ${r.stepped} one at a time${r.why ? `: ${r.why}` : ""}`);
}

// ---------------------------------------------------------------- the mutations

/** A mutation: what it breaks, and the texts it replaces (each occurs once in its file of src/check). */
interface Mutation { name: string; what: string; edits: [file: string, from: string, to: string][] }
const A = "accelerate.ts", K = "keyed.ts";
const HANDLES = "if (!handlesOf(r.n, slots).every((x, i) => x === (i + 1 === h ? arm.h : i + 1))) return null;";
const MUTATIONS: Mutation[] = [
  { name: "stores-now", what: "a cycle that also stores `now` in a variable is accelerated", edits: [
    [A, "r.ops.length !== 2) return null;\n  const [due, arm] = r.ops;", "r.ops.length < 2) return null;\n  const due = r.ops[0], arm = r.ops[r.ops.length - 1];"],
    [A, HANDLES, HANDLES.replace("x === (i", "r.ops.some((o) => o.k === \"make\" && o.h === x) || x === (i")]] },
  { name: "clocks-move", what: "the other clocks are not compared, only the log is read", edits: [[A, HANDLES, "if (handlesOf(r.n, slots)[h - 1] !== arm.h) return null;"]] },
  { name: "discrete-changes", what: "a run that changes the discrete state is a cycle", edits: [[K, "if (!c || states[id] !== `${k.discrete}|${zones[id]!.encode()}`) return k;", "if (!c) return k;"]] },
  // (a send alone would not show: it commutes with the cycle, and the state after it has the delivery enabled)
  { name: "environment", what: "a message of the environment enabled at the state, sent or delivered, is ignored", edits: [[K, "if (!sameRun(y.a, y.ext, x.a, x.ext))", "if (y.a.type !== \"env_send\" && y.a.type !== \"deliver\" && !sameRun(y.a, y.ext, x.a, x.ext))"]] },
  { name: "externals", what: "the same firing with other external results is taken as the cycle", edits: [[A, " && ea.length === eb.length && ea.every((x, i) => x === eb[i]);", ";"]] },
  { name: "period-0", what: "a timer re-armed after 0 ms is accelerated", edits: [[A, "if (!(arm.lo > 0)) return null;", ""]] },
  { name: "alarms", what: "the alarms of timed properties are not in the pass-through test", edits: [[K, "return !f && cutHere === null;", "return (!f || !!f.alarm) && cutHere === null;"]] },
  { name: "cut-run", what: "a run that the search cuts is not another run", edits: [[K, "return !f && cutHere === null;", "return !f;"]] },
  { name: "empty-iterate", what: "the search for m runs over every j, an empty iterate read as pass-through", edits: [[A, "const last = at(N) ? N : least(1, N, (j) => !at(j)) - 1;", "const last = N;"]] },
  { name: "invariants", what: "the invariants of the other clocks are not applied to an iterate", edits: [[A, "for (const x of inv) z.constrain(z.pos(x.h), 0, le(x.b));", ""]] },
  { name: "lag-once", what: "the lag is counted once, not once per period", edits: [[A, "hi = j * (c.P + L);", "hi = j * c.P + L;"]] },
  { name: "one-too-far", what: "the jump lands one period after m", edits: [[A, "return { m, zone: at(m)! };", "return { m, zone: at(m + 1) ?? at(m)! };"]] },
];

console.log(`[the mutations; each must fail G1 on the directed programs or on ${seeds} seeds]`);
{
  const t0 = Date.now();
  const base = gate(check, seeds);
  line(!base.why && base.jumps > seeds / 20, `the code as it is: ${base.why ? `${base.where}: ${base.why}` : `every program agrees, periods skipped in ${base.jumps}`} (~${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-accelerate-"));
  try {
    for (const mu of MUTATIONS) {
      const root = path.join(tmp, mu.name);
      fs.cpSync(src, root, { recursive: true });
      for (const [file, from, to] of mu.edits) {
        const f = path.join(root, "check", file);
        const text = fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
        const n = text.split(from).length - 1;
        if (n !== 1) throw new Error(`mutation ${mu.name}: the text to replace occurs ${n} times in ${file}`);
        fs.writeFileSync(f, text.replace(from, () => to));
      }
      const mod = await import(pathToFileURL(path.join(root, "check", "oracle.ts")).href) as { check: typeof check };
      const r = gate(mod.check, seeds);
      line(!!r.why, `${mu.name}: ${mu.what}: ${r.why ? `fails at ${r.where} (${r.why.slice(0, 130)})` : "SURVIVES"}`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
