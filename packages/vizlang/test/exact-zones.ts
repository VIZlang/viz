// The numbers of the zones with time are exact (docs/design/at14-proof.md, 4.2). A bound of a zone is a sum of the program's
// constants, and with durations near the largest, 2^47 ms, a zone of some ten clocks has bounds beyond 2^53, where a double
// loses the bit that says whether a bound is strict. The search stops there, `inconclusive` (`limit.beyond_exact`): it
// said `proved` of a program with a violation.
//
//   tsx packages/vizlang/test/exact-zones.ts
//
// The zones of the code against the same operations on BigInts; programs at the two sides of the limit, against the same program with
// durations of a second, whose run `viz run` replays; counterexamples whose instants are beyond 2^53; and mutations.
import { check, runComponent } from "../src/check/oracle.js";
import { BeyondExact, Zone, le, lt } from "../src/check/dbm.js";
import { rng } from "./differential/generate-timed.js";
import { type Mutation, eachMutant } from "./mutant.js";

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
      if (got === "stop" || b.empty()) break;
      if (got !== "ok") return { bad: got, same, stopped };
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
    const c = at[i] - at[j] + (rnd() < 0.3 ? int(-2, 2) : int(0, 2 ** 50)), v = int(-(2 ** 47), 2 ** 47), hi = v + int(0, 2 ** 47), open = int(0, 1), M = int(0, 2 ** 51), s = int(0, 2 ** 47), op = int(0, 3);
    let z: Zone;
    const what = `zone ${k}, ${["the closure", "a guard", "a new clock", "the extrapolation"][op]}`;
    try {
      z = new Z(raw, ids).close();
      if (op === 1) { b.constrain(i, j, 2n * BigInt(c) + BigInt(open)); z.constrain(i, j, open ? le(c) : lt(c)); }
      if (op === 2) { b.addClock(v, hi); z.addClock(n, v, hi); }
      if (op === 3) { b.extrapolate(M, s); z.extrapolate(M, s); }
    } catch (e) { if (e instanceof stop) { stopped++; continue; } return { bad: `${what}: ${(e as Error).message}`, same, stopped }; }
    if (z.empty() !== b.empty()) return { bad: `${what}: the zone is ${z.empty() ? "" : "not "}empty, and in exact numbers ${b.empty() ? "" : "not "}`, same, stopped };
    if (!b.empty() && !b.same(z)) return { bad: `${what}: a bound is not the exact one`, same, stopped };
    same++;
  }
  return { bad: "", same, stopped };
}

console.log("[the zones against the same operations on BigInts]");
{
  const near = zones(Zone, BeyondExact, 5, 400, 2 ** 48, 10), far = zones(Zone, BeyondExact, 6, 400, 2 ** 44, 10);
  line(near.bad === "" && near.stopped > 40, near.bad || `constants up to 2^50, up to 10 clocks: ${near.same} zones are the exact ones; ${near.stopped} of 400 runs stopped before a sum lost a bit`);
  const one = single(Zone, BeyondExact, 7, 60_000);
  line(one.bad === "" && one.same > 10_000 && one.stopped > 1000, one.bad || `one operation on a zone with bounds as large as an exact number: ${one.same} results are the exact ones, and ${one.stopped} times the code stopped`);
  // the limit of Lemma H' is (3 N + 5)(M + S) < 2^52, here with N = 11 clocks, M = 2^46 and S = 2^44
  line(far.bad === "" && far.stopped === 0, far.bad || `constants up to 2^46: ${far.same} zones are the exact ones, and no run stopped (${far.stopped})`);
}

// ---- programs

/** V instants stored one after another, each three periods P after the one before; the last one is followed by Bad. */
const chain = (P: number, V: number): [string, string] => [`
contract C {
  message Go
  message Bad
  protocol { initial S0  S0 ? Go -> S1  S1 ! Bad -> F }
}
service S {
  provides cli: C
  time { timer lag 0ms }
  property p: never cli!Bad
}
`, `
component W for S {
  timer a
${Array.from({ length: V }, (_, i) => `  var t${i}: time`).join("\n")}
  var n: int[0..2]
  var k: int[0..${V}]
  on cli?Go { t0 = now  k = 1  start a after ${P}ms }
  on a {
    if n < 2 { n = n + 1  start a after ${P}ms }
    else {
      n = 0
      ${Array.from({ length: V - 1 }, (_, i) => `if k == ${i + 1} { t${i + 1} = now }`).join("\n      else ")}
      if k < ${V} { k = k + 1  start a after ${P}ms }
      else { send cli!Bad }
    }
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
type R = { result: string; code?: string; property?: string; states: number; reason?: string; steps: { act?: { type: string; ms: number }; now: string }[] };
type Check = typeof check;
const text = (r: R) => `${r.result}${r.code ? ` ${r.code}` : ""}`;
/** the result of `make(P)`, and the same steps as those of `make(1000)`, their waits scaled, in `viz run` */
function both(check: Check, make: (P: number) => [string, string], P: number): { big: string; small: string; run: string; reason: string } {
  const safe = (p: [string, string]): R => { try { return check(...p) as unknown as R; } catch (e) { return { result: (e as Error).message, states: 0, steps: [] }; } };
  const big = safe(make(P)), small = safe(make(1000));
  const trace = small.steps.filter((x) => x.act).map((x) => ({ act: x.act!.type === "advance" ? { ...x.act!, ms: (x.act!.ms / 1000) * P } : x.act }));
  let run: string;
  try { run = text(runComponent(...make(P), { trace } as never) as unknown as R); } catch (e) { run = (e as Error).message; }
  return { big: text(big), small: text(small), run, reason: big.reason ?? "" };
}
const cases: { name: string; make: (P: number) => [string, string]; P: number; want: string; run: string }[] = [
  { name: "10 instants, 2^47 ms", make: (P) => chain(P, 10), P: 2 ** 47, want: "violation", run: "violation" },
  { name: "11 instants, 2^47 ms", make: (P) => chain(P, 11), P: 2 ** 47, want: "inconclusive limit.beyond_exact", run: "violation" },
  { name: "21 instants, 2^46 ms", make: (P) => chain(P, 21), P: 2 ** 46, want: "violation", run: "violation" },
  { name: "22 instants, 2^46 ms", make: (P) => chain(P, 22), P: 2 ** 46, want: "inconclusive limit.beyond_exact", run: "violation" },
  { name: "63 periods of 2^47 ms", make: (P) => count(P, 63), P: 2 ** 47, want: "violation", run: "violation" },
  { name: "64 periods of 2^47 ms", make: (P) => count(P, 64), P: 2 ** 47, want: "inconclusive limit.beyond_exact", run: "error" },
  // from 2^52 hundredths on, a decimal of ms may stand for the hundredth beside it
  { name: "79 instants within a ms, 2^46 + 1000 ms", make: (P) => between(P, 79), P: 2 ** 46 + 1000, want: "violation", run: "" },
  { name: "99 instants within a ms, 2^46 + 1000 ms", make: (P) => between(P, 99), P: 2 ** 46 + 1000, want: "inconclusive limit.beyond_exact", run: "" },
  { name: "60 values of a timeline, 2^47 apart", make: (P) => counters(P, 60), P: 2 ** 47, want: "violation", run: "" },
  { name: "70 values of a timeline, 2^47 apart", make: (P) => counters(P, 70), P: 2 ** 47, want: "inconclusive limit.beyond_exact", run: "" },
];
console.log("[programs at the two sides of the limit]");
for (const c of cases) {
  const r = both(check, c.make, c.P);
  line(r.big === c.want && r.small === "violation" && r.run.startsWith(c.run), `${c.name}: ${r.big}; with 1000 in its place ${r.small}${c.run ? `, whose steps viz run takes, at the program's size, to: ${r.run}` : ""}`);
}
{
  const r = both(check, cases[1].make, cases[1].P).reason, v = both(check, cases[5].make, cases[5].P).reason;
  line(/^after a step from state \d+ of the search, a bound between two instants is a number beyond 2\^53/.test(r) && /this is a limit of the numbers, not a verdict/.test(r) && /divided by a common factor give the same result/.test(r) && /^the search found a violation \(property of p\), and an instant of its counterexample, .* is beyond the numbers that are exact/.test(v), `the reason says what was found and what to do: ${r}`);
}

console.log("[mutations]");
const DBM = "check/dbm.ts", TIMED = "check/timed.ts", KEYED = "check/keyed.ts";
const mutations: (Mutation & { by: ("zones" | "programs")[] })[] = [
  { name: "the closure keeps a sum that lost a bit", file: DBM, from: "if (v < this.at(i, j)) this.set(i, j, exact(v));", to: "if (v < this.at(i, j)) this.set(i, j, v);", by: ["zones"] },
  { name: "a guard keeps one", file: DBM, from: "if (v < this.at(k, l)) this.set(k, l, exact(v));", to: "if (v < this.at(k, l)) this.set(k, l, v);", by: ["zones"] },
  { name: "a guard adds to one", file: DBM, from: "const kj = exact(add(ki, b));", to: "const kj = add(ki, b);", by: ["zones"] },
  { name: "a new clock has one", file: DBM, from: "m[j * n2 + n] = exact(add(this.at(j, 0), le(-lo)));", to: "m[j * n2 + n] = add(this.at(j, 0), le(-lo));", by: ["zones"] },
  { name: "no sum is looked at", file: DBM, from: "  if ((v < EXACT && v > -EXACT) || v === INF) return v;", to: "  if (v === v) return v;", by: ["zones", "programs"] },
  { name: "negative sums are not looked at", file: DBM, from: "(v < EXACT && v > -EXACT)", to: "v < EXACT", by: ["zones"] },
  { name: "the limit is 2^54", file: DBM, from: "export const EXACT = 2 ** 53;", to: "export const EXACT = 2 ** 54;", by: ["zones"] },
  { name: "the instants of a counterexample are not looked at", file: TIMED, from: "      value[w] = exact(v);", to: "      value[w] = v;", by: ["programs"] },
  { name: "the search does not say that it stopped", file: KEYED, from: "if (e instanceof StepRuns || e instanceof BeyondExact) return e; throw e;", to: "if (e instanceof StepRuns) return e; if (e instanceof BeyondExact) return null; throw e;", by: ["programs"] },
  { name: "an instant that its decimals do not give is not told", file: KEYED, from: "{ beside });", to: "{});", by: ["programs"] },
  { name: "a counter of a timeline that is too far is not told", file: KEYED, from: "{ beside: far });", to: "{});", by: ["programs"] },
  { name: "a violation without a counterexample is an error", file: KEYED, from: "      if (!(e instanceof BeyondExact || (e instanceof NotReproduced && e.beside))) throw e;\n      return beyond(", to: "      throw e;\n      return beyond(", by: ["programs"] },
];
await eachMutant(mutations, async (m, mutated, load) => {
  const d = (await load("check/dbm.ts")) as { Zone: typeof Zone; BeyondExact: typeof BeyondExact };
  const found = {
    zones: () => { const near = zones(d.Zone, d.BeyondExact, 5, 400, 2 ** 48, 10); return near.bad || single(d.Zone, d.BeyondExact, 7, 60_000).bad; },
    programs: () => cases.map((c) => { const r = both(mutated as Check, c.make, c.P); return r.big === c.want ? "" : `${c.name}: ${r.big}`; }).find((x) => x) ?? "",
  };
  const by = (m as (typeof mutations)[number]).by, got = by.map((g) => `${g} (${found[g]() || "NOT FOUND"})`);
  line(!got.some((x) => x.includes("NOT FOUND")), `mutation "${m.name}" fails ${got.join(", ")}`);
});

console.log(`${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
