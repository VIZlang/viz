// The numbers of the zones with time are exact (docs/design/at14-proof.md, 4.2). A bound of a zone is a sum of the program's
// constants, and with durations near the largest, 2^47 ms, a zone of a few clocks can have one beyond 2^53, where a double
// loses the bit that says whether a bound is strict. The search stops there, `inconclusive` (`limit.beyond_exact`): it
// said `proved` of a program with a violation.
//
//   tsx packages/vizlang/test/exact-zones.ts
//
// The zones of the code against the same operations on BigInts, and so the solver of the counters of a timeline; programs at the two
// sides of the limit, against the same program with durations of a second, whose run `viz run` replays; counterexamples whose
// instants are beyond 2^53; random programs with every duration multiplied by one factor; and mutations.
import { check, runComponent } from "../src/check/oracle.js";
import { BeyondExact, Zone, le, lt } from "../src/check/dbm.js";
import { type LineOp, type PathStep, solveLines } from "../src/check/lines.js";
import { rng } from "./differential/generate-timed.js";
import { type FoundBy, type Mutation, type MutantGate, eachMutant, foundBy } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };

// ---- the zones, on BigInts: 2c + 1 for "at most c", 2c for "less than c", null for no bound

type B = bigint | null;
const sum = (a: B, b: B): B => (a === null || b === null ? null : 2n * (a >> 1n) + 2n * (b >> 1n) + (a & b & 1n));
const less = (a: B, b: B) => a !== null && (b === null || a < b);
class Big {
  m: B[] = [1n];
  n = 1;
  close(): this {
    const { n, m } = this;
    for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const v = sum(m[i * n + k], m[k * n + j]); if (less(v, m[i * n + j])) m[i * n + j] = v; }
    return this;
  }
  empty() { return Array.from({ length: this.n }, (_, i) => this.m[i * this.n + i]).some((b) => b! < 1n); }
  up() { for (let i = 1; i < this.n; i++) this.m[i * this.n] = null; return this.close(); }
  constrain(i: number, j: number, b: bigint) { if (less(b, this.m[i * this.n + j])) this.m[i * this.n + j] = b; return this.close(); }
  addClock(lo: number, hi: number) {
    const n = this.n + 1, m = Array.from({ length: n * n }, (_, at): B => { const i = Math.floor(at / n), j = at % n; return i < n - 1 && j < n - 1 ? this.m[i * (n - 1) + j] : i === j ? 1n : i === n - 1 && j === 0 ? 2n * BigInt(hi) + 1n : i === 0 ? -2n * BigInt(lo) + 1n : null; });
    this.n = n; this.m = m;
    return this.close();
  }
  /** without the clock at `x` */
  drop(x: number) { const n = this.n; this.m = this.m.filter((_b, at) => Math.floor(at / n) !== x && at % n !== x); this.n--; return this; }
  extrapolate(M: number, shift: number) {
    const n = this.n;
    this.m = this.m.map((b, at) => {
      const i = Math.floor(at / n), j = at % n, s = 2n * BigInt(shift) * BigInt((i ? 1 : 0) - (j ? 1 : 0)), Mi = i ? BigInt(M) : 0n, Mj = j ? BigInt(M) : 0n;
      if (i === j || b === null) return b;
      const c = b + s;
      return c > 2n * Mi + 1n ? null : (c < -2n * Mj ? -2n * Mj : c) - s;
    });
    return this.close();
  }
  same(z: Zone) { return z.n === this.n && z.m.every((b, k) => (b === Infinity ? this.m[k] === null : Number.isFinite(b) && this.m[k] === BigInt(b))); }
}

/** Runs of steps on the zones, with constants up to M = 4 `large`: each zone of the code is that of the BigInts, or the code stops. */
function zones(Z: typeof Zone, stop: typeof BeyondExact, seed: number, runs: number, large: number, clocks: number): { bad: string; same: number; stopped: number } {
  const rnd = rng(seed), int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1)), near = () => large - (rnd() < 0.5 ? 0 : int(0, 3));
  let same = 0, stopped = 0;
  for (let r = 0; r < runs; r++) {
    let z = new Z(), id = 1;
    const b = new Big(), done: string[] = [];
    const step = (what: string, f: () => void, g: () => void): "ok" | "stop" | string => {
      done.push(what);
      g();
      try { f(); } catch (e) { if (e instanceof stop) { stopped++; return "stop"; } return `run ${r}: ${what}: ${(e as Error).message}`; }
      if (z.empty() !== b.empty()) return `run ${r}, after ${done.length} operations, ${what}: the zone is ${z.empty() ? "" : "not "}empty, and in exact numbers ${b.empty() ? "" : "not "}`;
      if (!b.empty() && !b.same(z)) return `run ${r}, after ${done.length} operations, ${what}: a bound is not the exact one`;
      same++;
      return "ok";
    };
    for (let k = 0; k < 4 * clocks; k++) {
      let got: string;
      const n = z.n, i = int(1, Math.max(1, n - 1)), v = rnd() < 0.7 ? 0 : (rnd() < 0.5 ? -1 : 1) * near(), hi = rnd() < 0.8 ? v : v + near();
      if (n === 1 || (rnd() < 0.5 && n <= clocks)) got = step("a new clock", () => { z.addClock(id++, v, hi); }, () => b.addClock(v, hi));
      else if (rnd() < 0.85) {
        // time passes, up to and most often to an instant that a clock names, most often the last one
        const c = int(2, 4) * near(), strict = rnd() < 0.3, exactly = rnd() < 0.9, at = rnd() < 0.96 ? n - 1 : i;
        got = step("a delay", () => { z.up(); }, () => b.up());
        if (got === "ok") got = step("an upper bound", () => { z.constrain(at, 0, strict ? lt(c) : le(c)); }, () => b.constrain(at, 0, 2n * BigInt(c) + (strict ? 0n : 1n)));
        if (got === "ok" && exactly && !b.empty()) got = step("a lower bound", () => { z.constrain(0, at, le(-(c - 1))); }, () => b.constrain(0, at, -2n * BigInt(c - 1) + 1n));
      } else if (rnd() < 0.3) got = step("a clock less", () => { z = z.restrict(z.ids.filter((_h, x) => x !== 0 && x !== i)); }, () => b.drop(i));
      else got = step("the extrapolation", () => { z.extrapolate(4 * large, large); }, () => b.extrapolate(4 * large, large));
      // what is wrong first: a zone that the code does not see to be empty is empty here
      if (got !== "ok" && got !== "stop") return { bad: got, same, stopped };
      if (got === "stop" || b.empty()) break;
    }
  }
  return { bad: "", same, stopped };
}

/** One operation on a zone whose bounds are exact, and may be as large as an exact bound is. */
function single(Z: typeof Zone, stop: typeof BeyondExact, seed: number, count: number): { bad: string; same: number; stopped: number } {
  const rnd = rng(seed), int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1)), LIMIT = 2n ** 53n;
  let same = 0, stopped = 0;
  for (let k = 0; k < count; k++) {
    const n = int(3, 5), at = Array.from({ length: n }, (_, i) => (i ? int(0, 2 ** 52 - 1) : 0)), b = new Big();
    // around a point: no bound, or one with some room, or none
    b.n = n;
    b.m = Array.from({ length: n * n }, (_, x): B => { const i = Math.floor(x / n), j = x % n; return i === j ? 1n : rnd() < 0.4 ? null : 2n * (BigInt(at[i]) - BigInt(at[j]) + BigInt(rnd() < 0.5 ? int(1, 3) : int(1, 2 ** 50))) + BigInt(int(0, 1)); });
    const raw = b.m.map((x) => (x === null ? Infinity : Number(x))), ids = at.map((_x, i) => i), i = int(0, n - 1), j = (i + int(1, n - 1)) % n, exactly = () => b.m.every((x) => x === null || (x < LIMIT && x > -LIMIT));
    if (!exactly()) continue;
    b.close();
    const c = at[i] - at[j] + (rnd() < 0.3 ? int(-2, 2) : int(rnd() < 0.3 ? -(2 ** 50) : 0, 2 ** 50)), v = int(-(2 ** 47), 2 ** 47), hi = v + int(0, 2 ** 47), open = int(0, 1), M = int(0, 2 ** 51), s = int(0, 2 ** 47), op = int(0, 3);
    let z: Zone;
    const what = `zone ${k}, ${["the closure", "a guard", "a new clock", "the extrapolation"][op]}`;
    try {
      z = new Z(raw, ids).close();
      // whether a guard can hold is known without a stop, as large as the sums may be
      if (op === 1) {
        const g = open ? le(c) : lt(c);
        let can: boolean | string;
        try { can = z.meets([[i, j, g]]); } catch (e) { can = (e as Error).message; }
        b.constrain(i, j, 2n * BigInt(c) + BigInt(open));
        if (can !== !b.empty()) return { bad: `${what}: whether it can hold is ${!b.empty()}, not ${can}`, same, stopped };
        z.constrain(i, j, g);
      }
      if (op === 2) { b.addClock(v, hi); z.addClock(n, v, hi); }
      if (op === 3) { b.extrapolate(M, s); z.extrapolate(M, s); }
    } catch (e) { if (e instanceof stop) { stopped++; continue; } return { bad: `${what}: ${(e as Error).message}`, same, stopped }; }
    if (z.empty() !== b.empty()) return { bad: `${what}: the zone is ${z.empty() ? "" : "not "}empty, and in exact numbers ${b.empty() ? "" : "not "}`, same, stopped };
    if (!b.empty() && !b.same(z)) return { bad: `${what}: a bound is not the exact one`, same, stopped };
    same++;
  }
  return { bad: "", same, stopped };
}

/** The counters of a path of steps on one timeline, against the greatest solution on BigInts: the same moves and window values, or a
 *  stop, and that only where in every run a counter or a value is beyond the exact integers, or a move is. */
function counts(solve: typeof solveLines, stop: typeof BeyondExact, seed: number, runs: number): { bad: string; same: number; stopped: number } {
  const rnd = rng(seed), int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1)), R = 2 ** 47, LIMIT = 2n ** 53n;
  let same = 0, stopped = 0;
  for (let r = 0; r < runs; r++) {
    // a run, on BigInts, whose steps and guards the path takes; `edges`: the value of u is at most that of v, plus c
    const n = int(1, 40), far = int(48, 52), value: bigint[] = Array.from({ length: n + 1 }, () => 0n), edges: [v: number, u: number, c: bigint][] = [], path: PathStep[] = [];
    const wins: number[][] = [];
    let live: { h: number; x: number }[] = [];
    for (let j = 0; j < n; j++) {
      const ops: LineOp[] = [], kind = rnd(), T = j, T1 = j + 1;
      wins.push([]);
      if (kind < 0.4) { ops.push({ k: "forward" }); value[T1] = value[T] + BigInt(int(0, 2 ** far)) + (rnd() < 0.05 ? LIMIT : 0n); edges.push([T1, T, 0n]); }
      else if (kind < 0.5) { ops.push({ k: "back", R }); value[T1] = value[T] - BigInt(int(1, R)); edges.push([T, T1, -1n], [T1, T, BigInt(R)]); }
      else {
        value[T1] = value[T];
        edges.push([T, T1, 0n], [T1, T, 0n]);
        // most often a guard on now first, and a value made last, so that a move is told by the values around it
        for (let of3 = int(2, 4), k = 0, h = 50; k < of3; k++) {
          const roll = k === 0 && live.length ? 1 : k === of3 - 1 ? 0 : rnd();
          if (roll < 0.5 || !live.length) {
            const lo = int(-1, 1) * int(R - 3, R), hi = rnd() < 0.3 ? lo + int(0, R) : lo, x = value.length;
            value.push(value[T] + BigInt(int(lo, hi)));
            if (lo === hi && rnd() < 0.7) ops.push({ k: "make", h, off: lo });
            else { ops.push({ k: "window", h, lo, hi, at: wins[j].length }); wins[j].push(x); }
            edges.push([T, x, BigInt(hi)], [x, T, -BigInt(lo)]);
            live.push({ h: h++, x });
          } else {
            const of = () => (rnd() < 0.4 ? { h: 0, x: T } : live[int(0, live.length - 1)]), a = roll === 1 ? { h: 0, x: T } : of(), b = of(), c = value[b.x] - value[a.x] + BigInt(rnd() < 0.7 ? 0 : int(0, R));
            if (c >= LIMIT || c <= -LIMIT) continue;
            ops.push({ k: "bound", a: a.h, b: b.h, c: Number(c) });
            edges.push([a.x, b.x, c]);
          }
        }
      }
      live = live.filter(() => rnd() < 0.8).slice(-4);
      path.push({ ops: [ops], ren: [new Map(live.map((x, i) => [x.h, i + 1]))], atoms: [[]] });
      live = live.map((x, i) => ({ h: i + 1, x: x.x }));
    }
    const d = value.map(() => 0n);
    for (let more = true; more;) { more = false; for (const [v, u, c] of edges) if (d[v] + c < d[u]) { d[u] = d[v] + c; more = true; } }
    const want = path.map((p, j) => ({ delta: [/^(forward|back)$/.test(p.ops[0][0]?.k ?? "") ? d[j + 1] - d[j] : null], lines: wins[j].map((x) => d[x] - d[j]) }));
    const no = d.some((x) => x <= 1n - 2n * LIMIT) || want.some((x) => x.delta[0] !== null && (x.delta[0] >= LIMIT || x.delta[0] <= -LIMIT));
    let got: string;
    try { got = String(solve(path, 1)?.map((x) => `${x.delta} ${x.lines}`)); } catch (e) { if (!(e instanceof stop)) return { bad: `path ${r}: ${(e as Error).message}`, same, stopped }; got = "stop"; }
    if (got !== (no ? "stop" : String(want.map((x) => `${x.delta} ${x.lines}`)))) return { bad: `path ${r}, of ${n} steps: ${got === "stop" ? "it stops, and has a run whose numbers are exact" : no ? "a number of its run is not exact" : "another run"}`, same, stopped };
    if (no) stopped++; else same++;
  }
  return { bad: "", same, stopped };
}

console.log("[the zones against the same operations on BigInts]");
{
  const near = zones(Zone, BeyondExact, 5, 400, 2 ** 48, 10), far = zones(Zone, BeyondExact, 6, 400, 2 ** 44, 10);
  line(near.bad === "" && near.stopped > 40, near.bad || `constants up to 2^50, up to 10 clocks: ${near.same} zones are the exact ones; ${near.stopped} of 400 runs stopped before a sum lost a bit`);
  const one = single(Zone, BeyondExact, 7, 60_000);
  line(one.bad === "" && one.same > 10_000 && one.stopped > 1000, one.bad || `one operation on a zone with bounds as large as an exact number: ${one.same} results are the exact ones, and ${one.stopped} times the code stopped`);
  const c = counts(solveLines, BeyondExact, 11, 4000);
  line(c.bad === "" && c.same > 2000 && c.stopped > 50, c.bad || `the counters of a path on a timeline: ${c.same} runs are the exact ones, and ${c.stopped} paths stop, that have no run with exact numbers`);
  // the limit of Lemma H' is (3 N + 5)(M + S) < 2^52, here with N = 11 clocks, M = 2^46 and S = 2^44
  line(far.bad === "" && far.stopped === 0, far.bad || `constants up to 2^46: ${far.same} zones are the exact ones, and no run stopped (${far.stopped})`);
}

// ---- programs

/** V instants stored one after another, each `gap` periods P after the one before; the last one is followed by Bad, or by `last`. */
const chain = (P: number, V: number, gap = 3, lag = 0, last = ""): [string, string] => [`
contract C {
  message Go
  message Bad${last ? "\n  message Ok" : ""}
  protocol { initial S0  S0 ? Go -> S1  S1 ! Bad -> F${last ? "  S1 ! Ok -> F" : ""} }
}
service S {
  provides cli: C
  time { timer lag ${lag}ms }
  property p: never cli!Bad
}
`, `
component W for S {
  timer a
${Array.from({ length: V }, (_, i) => `  var t${i}: time`).join("\n")}
  var n: int[0..${gap - 1}]
  var k: int[0..${V}]
  on cli?Go { t0 = now  k = 1  start a after ${P}ms }
  on a {
    if n < ${gap - 1} { n = n + 1  start a after ${P}ms }
    else {
      n = 0
      ${Array.from({ length: V - 1 }, (_, i) => `if k == ${i + 1} { t${i + 1} = now }`).join("\n      else ")}
      if k < ${V} { k = k + 1  start a after ${P}ms }
      else { ${last || "send cli!Bad"} }
    }
  }
}
`];
/** a guard on the first instant that fails by the whole length of the run, or on the first two, that fails by more than their gap */
const late = "if now <= t0 + 1ms { send cli!Bad } else { send cli!Ok }", apart = (P: number) => `if t0 + ${P}ms > t1 { send cli!Ok } else { send cli!Bad }`;
/** V instants, each behind a guard in the handler: P or more after the one before */
const steps = (P: number, V: number): [string, string] => [between(P, 1)[0], `
component W for S {
${Array.from({ length: V }, (_, i) => `  var t${i}: time`).join("\n")}
  var k: int[0..${V}]
  on cli?Go {
    if k == 0 { t0 = now  k = 1 }
    ${Array.from({ length: V - 1 }, (_, i) => `else if k == ${i + 1} { if now >= t${i} + ${P}ms { t${i + 1} = now  k = ${i + 2} } }`).join("\n    ")}
    else { send cli!Bad }
  }
}
`];
/** one timer, armed again N times: no zone has more than a clock, and Bad comes after N periods */
const count = (P: number, N: number): [string, string] => [chain(P, 1)[0], `
component W for S {
  timer a
  var n: int[0..${N}]
  on cli?Go { start a after ${P}ms }
  on a { n = n + 1  if n < ${N} { start a after ${P}ms } else { send cli!Bad } }
}
`];
/** K instants one after another, all of them more than P - 1 ms and less than P ms after the first: they need hundredths of a ms */
const between = (P: number, K: number): [string, string] => [chain(P, 1)[0].replace("S0 ? Go -> S1  S1 !", "S0 ? Go -> S1  S1 ? Go -> S1  S1 !").replace("  protocol", "  queue 1\n  protocol"), `
component W for S {
  var t: time
  var u: time
  var n: int[0..${K + 1}]
  on cli?Go {
    if n == 0 { t = now  u = now  n = 1 }
    else if n <= ${K} { if now > u and now > t + ${P - 1}ms and now < t + ${P}ms { u = now  n = n + 1 } }
    else { send cli!Bad }
  }
}
`];
/** the same for a timeline: N values, each P after the one before */
const counters = (P: number, N: number): [string, string] => [`
type H = timeline back 1 max 1
${chain(P, 1)[0].replace("S0 ? Go -> S1  S1 !", "S0 ? Go -> S0  S0 !").replace("  protocol", "  queue 1\n  protocol").replace("  time { timer lag 0ms }\n", "")}`, `
component W for S {
  var t: H
  var n: int[0..${N}]
  on cli?Go {
    if n == 0 { t = now(H)  n = 1 }
    else if n < ${N} { if now(H) >= t + ${P} { t = now(H)  n = n + 1 } }
    else { send cli!Bad }
  }
}
`];
/** a timeline that goes back by P + 1, and then forward N times by nearly 2 P; the last value is nearly 2 P ahead. The counter stays more
 *  than 2 P below N times that, and the values span more */
const around = (P: number, N: number): [string, string] => [counters(P, 1)[0].replace("back 1 max 1", `back ${P + 1} max 1`), `
component W for S {
  var t: H
  var n: int[0..${N + 2}]
  on cli?Go {
    if n == 0 { t = now(H)  n = 1 }
    else if n == 1 { if now(H) == t - ${P + 1} { t = now(H)  n = 2 } }
    else if n < ${N + 2} { if now(H) == t + ${2 * P - Math.floor((3 * P) / 128) - 1} { t = now(H)  n = n + 1 } }
    else { t = now(H) + ${2 * P - 3}  send cli!Bad }
  }
}
`];
type R = { result: string; code?: string; property?: string; states: number; reason?: string; steps: { act?: { type: string; ms: number; msg?: string }; now: string; events?: string[] }[] };
type Check = typeof check;
const text = (r: R) => `${r.result}${r.code ? ` ${r.code}` : ""}`;
/** the result of `make(P)`, and the same steps as those of `make(1000)`, their waits scaled, in `viz run` */
function both(check: Check, make: (P: number) => [string, string], P: number): { big: string; small: string; run: string; reason: string } {
  const safe = (p: [string, string]): R => { try { return check(...p) as unknown as R; } catch (e) { return { result: (e as Error).message, states: 0, steps: [] }; } };
  const big = safe(make(P)), small = safe(make(1000));
  const trace = (small.steps ?? []).filter((x) => x.act).map((x) => ({ act: x.act!.type === "advance" ? { ...x.act!, ms: (x.act!.ms / 1000) * P } : x.act }));
  let run: string;
  try { run = text(runComponent(...make(P), { trace } as never) as unknown as R); } catch (e) { run = (e as Error).message; }
  return { big: text(big), small: text(small), run, reason: big.reason ?? "" };
}
const cases: { name: string; make: (P: number) => [string, string]; P: number; want: string; run: string; small?: string }[] = [
  { name: "10 instants, 2^47 ms", make: (P) => chain(P, 10), P: 2 ** 47, want: "violation", run: "violation" },
  { name: "11 instants, 2^47 ms", make: (P) => chain(P, 11), P: 2 ** 47, want: "inconclusive limit.beyond_exact", run: "violation" },
  { name: "21 instants, 2^46 ms", make: (P) => chain(P, 21), P: 2 ** 46, want: "violation", run: "violation" },
  { name: "22 instants, 2^46 ms", make: (P) => chain(P, 22), P: 2 ** 46, want: "inconclusive limit.beyond_exact", run: "violation" },
  { name: "6 instants, 2^47 ms, five periods apart, with that lag, two of them compared", make: (P) => chain(P, 6, 5, P, apart(P)), P: 2 ** 47, want: "violation", run: "violation" },
  { name: "7 instants, 2^47 ms, five periods apart, with that lag, two of them compared", make: (P) => chain(P, 7, 5, P, apart(P)), P: 2 ** 47, want: "inconclusive limit.beyond_exact", run: "violation" },
  { name: "4 instants, 2^47 ms, and a guard that fails by all of them", make: (P) => chain(P, 4, 3, 0, late), P: 2 ** 47, want: "proved", run: "", small: "proved" },
  { name: "33 instants behind guards of the handler, 2^47 ms", make: (P) => steps(P, 33), P: 2 ** 47, want: "violation", run: "violation" },
  { name: "34 instants behind guards of the handler, 2^47 ms", make: (P) => steps(P, 34), P: 2 ** 47, want: "inconclusive limit.beyond_exact", run: "violation" },
  { name: "63 periods of 2^47 ms", make: (P) => count(P, 63), P: 2 ** 47, want: "violation", run: "violation" },
  { name: "64 periods of 2^47 ms", make: (P) => count(P, 64), P: 2 ** 47, want: "inconclusive limit.beyond_exact", run: "error" },
  // from 2^52 hundredths on, a decimal of ms may stand for the hundredth beside it
  { name: "79 instants within a ms, 2^46 + 1000 ms", make: (P) => between(P, 79), P: 2 ** 46 + 1000, want: "violation", run: "" },
  { name: "99 instants within a ms, 2^46 + 1000 ms", make: (P) => between(P, 99), P: 2 ** 46 + 1000, want: "inconclusive limit.beyond_exact", run: "" },
  { name: "60 values of a timeline, 2^47 apart", make: (P) => counters(P, 60), P: 2 ** 47, want: "violation", run: "" },
  { name: "70 values of a timeline, 2^47 apart", make: (P) => counters(P, 70), P: 2 ** 47, want: "inconclusive limit.beyond_exact", run: "" },
  { name: "a timeline whose values span more than 2^53, with a counter below it", make: (P) => around(P, 64), P: 2 ** 46, want: "violation", run: "" },
  { name: "140 values of a timeline, 2^47 apart, more than 2^54 in all", make: (P) => counters(P, 140), P: 2 ** 47, want: "inconclusive limit.beyond_exact", run: "" },
];
console.log("[programs at the two sides of the limit]");
for (const c of cases) {
  const r = both(check, c.make, c.P);
  line(r.big === c.want && r.small === (c.small ?? "violation") && r.run.startsWith(c.run), `${c.name}: ${r.big}; with 1000 in its place ${r.small}${c.run ? `, whose steps viz run takes, at the program's size, to: ${r.run}` : ""}`);
}
{
  const reason = (name: string) => { const c = cases.find((x) => x.name === name)!; return both(check, c.make, c.P).reason; }, r = reason("11 instants, 2^47 ms"), v = reason("64 periods of 2^47 ms");
  line(/^after a step from state \d+ of the search, a bound between two instants is a number at or beyond 2\^53, /.test(r) && /this is a limit of the numbers, not a verdict/.test(r) && /divided by a common factor give the same result/.test(r) && /^the search found a violation \(property of p\), and an instant of its counterexample, .* is beyond the numbers that are exact/.test(v), `the reason says what was found and what to do: ${r}`);
}

// Whether all durations divided by a common factor give the same result (Lemma S): not where the program has dates that they meet. Each
// with a program whose result changes, if it is one of those, and a program that stops, whose reason says what to do.
const range = (type: string, [s, c]: [string, string], ...edits: [from: string, to: string][]): [string, string] => [`type Day = date ${type} zone +00:00\n${s}`, edits.reduce((t, [from, to]) => t.replace(from, () => to), c)];
const hours = (h: number, body: string): [string, string] => [chain(1, 1, 1, 0, "send cli!Ok")[0], `
component W for S {
  timer a
  var d: Day
  on cli?Go { ${body}  start a after ${h}h }
  on a { if d == @2027-01-05 { send cli!Bad } else { send cli!Ok } }
}
`];
const advice: { name: string; divide: boolean; make: (h: number) => [string, string]; want: [whole: string, half: string]; stops: [string, string] }[] = [
  { name: "no dates", divide: true, make: (h) => chain(h * 3_600_000, 2), want: ["violation", "violation"], stops: chain(2 ** 47, 11) },
  { name: "a date that no duration meets", divide: true, make: (h) => range("1d in @2027-01-01 .. @2027-01-09", hours(h, "d = @2027-01-01  d = d + 4")), want: ["violation", "violation"],
    stops: range("1d in @2027-01-01 .. @2027-01-09", chain(2 ** 47, 11), ["  timer a\n", "  timer a\n  var d: Day\n"], ["k = 1 ", "k = 1  d = @2027-01-01  d = d + 1 "]) },
  { name: "a duration added to a date", divide: false, make: (h) => range("1d in @2027-01-01 .. @2027-01-09", hours(h, `d = @2027-01-01  d = d + ${h}h`)), want: ["violation", "proved"],
    stops: range("1d in @2027-01-01 .. @2027-01-09", chain(2 ** 47, 11), ["  timer a\n", "  timer a\n  var d: Day\n"], ["k = 1 ", "k = 1  d = @2027-01-01  d = d + 24h "]) },
  // the run ends with the range, before the timer of the larger program
  { name: "a clock of dates", divide: false, make: (h) => range("1d in @2027-01-01 .. @2027-01-03", hours(h, "d = now(Day)"), ["if d == @2027-01-05 { send cli!Bad } else { send cli!Ok }", "send cli!Bad"]), want: ["proved", "violation"],
    stops: range("365000d in @2000-01-01 .. @4998-01-03", between(Math.floor(1.6 * 2 ** 46), 99), ["  var n: ", "  var d: Day\n  var n: "], ["n = 1 }", "n = 1  d = now(Day) }"]) },
];
const DIVIDE = /: make the durations of the program smaller \(all of them, the timer lag included, divided by a common factor give the same result\), or hold fewer instants and timers at once$/;
const FEWER = /: hold fewer instants and timers at once \(the dates of the program stay as they are, so with its durations divided by a common factor the result can be another\)$/;
/** what the reason of a program that stops says, if it is not what it should, or null */
const advised = (check: Check, x: string): string | null => {
  const a = advice.find((y) => y.name === x)!;
  let r: R;
  try { r = check(...a.stops) as unknown as R; } catch (e) { return (e as Error).message; }
  return text(r) === "inconclusive limit.beyond_exact" && (a.divide ? DIVIDE : FEWER).test(r.reason!) ? null : `${text(r)}: ${r.reason}`;
};
console.log("[whether the durations may be divided by a common factor]");
for (const a of advice) {
  const result = (h: number) => { try { return text(check(...a.make(h)) as unknown as R); } catch (e) { return (e as Error).message; } }, got = [result(96), result(48)], why = advised(check, a.name);
  line(String(got) === String(a.want) && why === null, `${a.name}: ${got[0]}, and with half of each duration ${got[1]}; ${why ?? `the reason of a program that stops ${a.divide ? "says to divide them" : "says to hold fewer instants, and not to divide them"}`}`);
}

/** A random program that holds up to 12 instants at once, with constants of 1 to 3 ms: each round of a timer stores one, now or near
 *  it or a copy of another, sometimes behind a guard on those before; at the end it says Bad, sometimes behind another guard. */
function many(seed: number): [string, string] {
  const r = rng(seed), int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1)), of = <T>(x: T[]): T => x[int(0, x.length - 1)];
  const V = int(4, 12), diag = r() < 0.4, lag = r() < 0.5 ? 0 : int(1, 3), c = () => int(1, 3), sign = () => of(["+", "-"]);
  const guard = (k: number) => {
    const i = int(0, k - 1), j = int(0, k - 1), a = diag && r() < 0.5 && i !== j ? `t${i}` : "now", op = of(["<", "<=", ">", ">=", "==", "!="]);
    return `${a} ${op} t${a === "now" ? i : j} ${sign()} ${c()}ms`;
  };
  const rounds = Array.from({ length: V - 1 }, (_, i) => {
    const k = i + 1, next = `k = ${k + 1}  w = ${of([1, 2, 3, 4, 5, 6, 6, 6])}  start a after ${c()}ms`;
    const set = r() < 0.75 ? "now" : r() < 0.5 ? `now ${sign()} ${c()}ms` : `t${int(0, k - 1)}`;
    return `if k == ${k} { t${k} = ${set}  ${r() < 0.4 ? `if ${guard(k)} { ${next} } else { ${r() < 0.5 ? "send cli!Ok" : next} }` : next} }`;
  });
  return [chain(1, 1, 1, lag, "send cli!Ok")[0], `
component W for S {
  timer a
${Array.from({ length: V }, (_, i) => `  var t${i}: time`).join("\n")}
  var w: int[0..6]
  var k: int[0..${V}]
  on cli?Go { t0 = now  k = 1  w = ${int(1, 6)}  start a after ${c()}ms }
  on a {
    if w > 1 { w = w - 1  start a after 3ms }
    else {
      w = 0
      ${rounds.join("\n      else ")}
      else ${r() < 0.5 ? `if ${guard(V)} { send cli!Bad } else { send cli!Ok }` : "{ send cli!Bad }"}
    }
  }
}
`];
}
/** Each program with every duration multiplied by one factor, so that the largest is near 2^47 ms: the result, the counts and the steps
 *  of the program itself, or a stop. */
function scaled(check: Check, from: number, to: number): { bad: string; same: Record<string, number>; stopped: number } {
  const same: Record<string, number> = {}, factors = [2 ** 45, 2 ** 45 - 1, Math.floor(2 ** 47 / 3), 2 ** 44 + 1];
  let stopped = 0;
  for (let seed = from; seed < to; seed++) for (const accelerate of [false, true]) {
    const p = many(seed), f = factors[(seed + (accelerate ? 1 : 0)) % factors.length], larger = (s: string) => s.replace(/(\d+)ms/g, (_x, n) => `${Number(n) * f}ms`);
    const run = (s: string, c: string): string => {
      try {
        const r = check(s, c, { maxStates: 1500, accelerate }) as unknown as R & { kind?: string; transitions?: number };
        return r.code === "limit.beyond_exact" ? r.code : [r.result, r.kind, r.property, r.states, r.transitions, r.steps?.map((x) => `${x.act?.type} ${x.act?.msg} ${x.events}`)].join();
      } catch (e) { return (e as Error).message; }
    };
    const small = run(...p), big = run(larger(p[0]), larger(p[1])), result = small.split(",")[0];
    if (big === "limit.beyond_exact") stopped++;
    else if (big !== small || !/^(proved|violation)$/.test(result)) return { bad: `random program ${seed}, times ${f}: ${big.slice(0, 160)}; itself: ${small.slice(0, 160)}`, same, stopped };
    else same[result] = (same[result] ?? 0) + 1;
  }
  return { bad: "", same, stopped };
}
console.log("[random programs, and the same with every duration multiplied by one factor]");
{
  const r = scaled(check, 5000, 5250);
  line(r.bad === "" && r.same.proved > 100 && r.same.violation > 100 && r.stopped > 0, r.bad || `500 searches with the largest duration near 2^47 ms: ${r.same.proved} proved and ${r.same.violation} violations, as with durations of 1 to 3 ms, with the same counts and steps; ${r.stopped} stopped`);
}

console.log("[mutations]");
const DBM = "check/dbm.ts", TIMED = "check/timed.ts", KEYED = "check/keyed.ts", LINES = "check/lines.ts", STEP = "run/step.ts";
const SIGN = "    for (const [i, j, b] of piece) if (!this.allows(i, j, b)) return false;\n", MADE = "    const z = this.copy();\n    for (const [i, j, b] of piece) { z.constrain(i, j, b); if (z.empty()) return false; }\n", PASSES = "e instanceof ClockStop || ";
type Gate = "zones" | "counts" | "programs" | "scaled" | "advice";
const mutations: (Mutation & { by: FoundBy<Gate> })[] = [
  { name: "the closure keeps a sum that lost a bit", file: DBM, from: "if (v < this.at(i, j)) this.set(i, j, exact(v));", to: "if (v < this.at(i, j)) this.set(i, j, v);", by: { zones: [] } },
  { name: "a guard keeps one", file: DBM, from: "if (v < this.at(k, l)) this.set(k, l, exact(v));", to: "if (v < this.at(k, l)) this.set(k, l, v);", by: { zones: [] } },
  { name: "a guard adds to one", file: DBM, from: "const kj = exact(add(ki, b));", to: "const kj = add(ki, b);", by: { zones: [] } },
  // the zones of `single` have five indices at most
  { name: "a guard that cannot hold is left out of a zone of more than five indices", file: DBM, from: "    if (b >= this.at(i, j)) return this;\n    this.set(i, j, b);", to: "    if (b >= this.at(i, j) || (this.n > 5 && !this.allows(i, j, b))) return this;\n    this.set(i, j, b);", by: { zones: [] } },
  { name: "a new clock has one", file: DBM, from: "m[j * n2 + n] = exact(add(this.at(j, 0), le(-lo)));", to: "m[j * n2 + n] = add(this.at(j, 0), le(-lo));", by: { zones: [] } },
  { name: "no sum is looked at", file: DBM, from: "  if ((v < EXACT && v > -EXACT) || v === INF) return v;", to: "  if (v === v) return v;", by: { zones: [], programs: ["11 instants, 2^47 ms"] } },
  { name: "negative sums are not looked at", file: DBM, from: "(v < EXACT && v > -EXACT)", to: "v < EXACT", by: { zones: [] } },
  { name: "the limit is 2^54", file: DBM, from: "export const EXACT = 2 ** 53;", to: "export const EXACT = 2 ** 54;", by: { zones: [] } },
  { name: "the instants of a counterexample are not looked at", file: TIMED, from: "      value[w] = exact(v);", to: "      value[w] = v;", by: { programs: ["64 periods of 2^47 ms"] } },
  { name: "the search does not say that it stopped", file: KEYED, from: "if (e instanceof StepRuns || e instanceof BeyondExact) return e; throw e;", to: "if (e instanceof StepRuns) return e; if (e instanceof BeyondExact) return null; throw e;", by: { programs: ["11 instants, 2^47 ms"] } },
  { name: "an instant that its decimals do not give is not told", file: KEYED, from: "{ beside });", to: "{});", by: { programs: ["99 instants within a ms, 2^46 + 1000 ms"] } },
  { name: "a counter of a timeline that is too far is not told", file: KEYED, from: "{ beside: far });", to: "{});", by: { programs: ["70 values of a timeline, 2^47 apart"] } },
  { name: "a violation without a counterexample is an error", file: KEYED, from: "      if (!(e instanceof BeyondExact || (e instanceof NotReproduced && e.beside))) throw e;\n      return beyond(", to: "      throw e;\n      return beyond(", by: { programs: ["64 periods of 2^47 ms"] } },
  { name: "a stop inside a handler is an error of the program", file: STEP, from: PASSES, to: "", by: { programs: ["34 instants behind guards of the handler, 2^47 ms"] } },
  { name: "a piece is made to see whether it has a point", file: DBM, from: SIGN, to: MADE, by: { zones: [], programs: ["4 instants, 2^47 ms, and a guard that fails by all of them"] } },
  { name: "both: a guard that fails by far is an error of the program", file: DBM, from: SIGN, to: MADE, also: [[PASSES, "", STEP]], by: { scaled: [] } },
  { name: "with a clock of dates, the reason says to divide the durations", file: TIMED, from: "let all = !component.clocks?.length;", to: "let all = true;", by: { advice: ["a clock of dates"] } },
  { name: "with a duration added to a date, it does", file: TIMED, from: "if (o.unit !== undefined) all = false;", to: "", by: { advice: ["a duration added to a date"] } },
  { name: "the distances of a timeline start at 0", file: LINES, from: "fill(EXACT - 1)", to: "fill(0)", by: { counts: [], programs: ["a timeline whose values span more than 2^53, with a counter below it"] } },
  { name: "a distance of a timeline that lost a bit is taken", file: LINES, from: "d[u] = exact(d[v] + c);", to: "d[u] = d[v] + c;", by: { counts: [] } },
  { name: "a move that lost a bit is taken", file: LINES, from: "exact(d[j + 1] - d[j])", to: "d[j + 1] - d[j]", by: { counts: [] } },
];
await eachMutant(mutations, async (m, mutated, load) => {
  const d = (await load("check/dbm.ts")) as { Zone: typeof Zone; BeyondExact: typeof BeyondExact };
  const l = (await load("check/lines.ts")) as { solveLines: typeof solveLines };
  const gates: Record<Gate, MutantGate> = {
    counts: { bad: () => counts(l.solveLines, d.BeyondExact, 11, 1000).bad || null },
    scaled: { bad: () => scaled(mutated as Check, 5000, 5010).bad || null },
    zones: { bad: () => zones(d.Zone, d.BeyondExact, 5, 400, 2 ** 48, 10).bad || single(d.Zone, d.BeyondExact, 7, 60_000).bad || null },
    advice: { programs: () => advice.map((a) => a.name), bad: (x) => advised(mutated as Check, x as string) },
    programs: { programs: () => cases.map((c) => c.name), bad: (x) => { const c = cases.find((y) => y.name === x)!, r = both(mutated as Check, c.make, c.P); return r.big === c.want ? null : r.big; } },
  };
  const r = foundBy(m.name, (m as (typeof mutations)[number]).by, gates);
  line(r.ok, r.text);
});

console.log(`${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
