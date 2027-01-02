// The solver of the concrete instants of a counterexample with time (check/timed.ts, solveTrace) against a direct one:
// the bounds of the trace closed by shortest paths, and the earliest value of each instant taken in order, each one a new
// bound for the ones after it, on integers of any size. The two give the same instants, or no instants, on random traces;
// near 2^53, where a double loses a bit, the solver gives the same or stops; and its cost grows with the steps of the trace
// and not with their cube.
//
//   tsx packages/vizlang/test/solve-trace.ts [--count N]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ClockOp, TraceStep, solveTrace } from "../src/check/timed.js";
import { INF, bc, bns, le, lt } from "../src/check/dbm.js";
import { rng } from "./differential/generate-timed.js";

type Last = Parameters<typeof solveTrace>[1];
const args = process.argv.slice(2);
const count = args.includes("--count") ? Number(args[args.indexOf("--count") + 1]) : 6000;
let failures = 0;
const line = (ok: boolean, msg: string) => { if (!ok) failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };

/** The direct solver. */
type Solved<N> = { digits: number; at: N[]; clock: Map<number, N> } | null;
function direct(steps: TraceStep[], last: Last): Solved<bigint> {
  for (let digits = 0; digits <= 6; digits++) {
    const r = directAt(steps, last, 10n ** BigInt(digits));
    if (r) return { digits, ...r };
  }
  return null;
}
function directAt(steps: TraceStep[], last: Last, scale: bigint): { at: bigint[]; clock: Map<number, bigint> } | null {
  // variables: 0 = T_0, then T_j and the clocks in the order they appear
  const vars: string[] = ["T0"];
  const idx = new Map<string, number>([["T0", 0]]);
  const v = (name: string) => { if (!idx.has(name)) { idx.set(name, vars.length); vars.push(name); } return idx.get(name)!; };
  const cons: [number, number, bigint | null][] = [];
  // every value is a whole tick: a strict bound "< c" is "<= c - 1 tick", so the closed system has whole bounds
  // and the earliest value of each instant leaves room for the ones after it
  const S = (b: number) => (b === INF ? null : BigInt(bc(b)) * scale - (bns(b) ? 0n : 1n));
  /** u - w <= bound, with the constant in ms */
  const add = (u: number, w: number, bound: number) => cons.push([u, w, S(bound)]);
  const order: number[] = [];
  const stepAt = (j: number, inv: { h: number; b: number }[], ops: ClockOp[]) => {
    const T = v(`T${j}`);
    order.push(T);
    if (j > 0) add(v(`T${j - 1}`), T, le(0));
    for (const x of inv) add(T, v(`c${x.h}`), le(x.b));
    for (const o of ops) {
      if (o.k === "make") {
        const c = v(`c${o.h}`);
        add(c, T, le(o.hi));
        add(T, c, le(-o.lo));
        if (o.lo !== o.hi) order.push(c);
      } else {
        // x_h = T - t_h; x_0 = 0
        const X = (h: number) => (h === 0 ? null : v(`c${h}`));
        const a = X(o.a), b = X(o.b);
        if (a !== null && b !== null) add(b, a, o.bound); // (T - ta) - (T - tb) = tb - ta
        else if (a !== null) add(T, a, o.bound); // T - ta
        else if (b !== null) add(b, T, o.bound); // tb - T
      }
    }
  };
  steps.forEach((st, j) => stepAt(j + 1, st.inv, st.ops));
  if (last) {
    const j = steps.length + 1;
    const T = v(`T${j}`);
    order.push(T);
    add(v(`T${j - 1}`), T, le(0));
    for (const x of last.inv) add(T, v(`c${x.h}`), le(x.b));
    add(v(`c${last.h}`), T, lt(-last.b));
  }
  // u - w <= m[u][w], or null for no bound
  const n = vars.length, m = vars.map((_x, i) => vars.map((_y, j): bigint | null => (i === j ? 0n : null)));
  /** a bound, through which every path may go; false when there is a cycle below 0 */
  const bind = (u: number, w: number, b: bigint | null): boolean => {
    if (b === null || (m[u][w] !== null && m[u][w]! <= b)) return true;
    if (m[w][u] !== null && m[w][u]! + b < 0n) return false;
    const row = [...m[w]];
    for (let i = 0; i < n; i++) if (m[i][u] !== null) for (let j = 0; j < n; j++) if (row[j] !== null) { const v = m[i][u]! + b + row[j]!; if (m[i][j] === null || v < m[i][j]!) m[i][j] = v; }
    return true;
  };
  for (const c of cons) if (!bind(...c)) return null;
  const value = new Map<number, bigint>([[0, 0n]]);
  for (const x of order) {
    if (value.has(x)) continue;
    // the earliest value: T0 - x <= -lo, and none before T0
    const down = m[0][x], g = down === null || down > 0n ? 0n : -down;
    if (!bind(x, 0, g) || !bind(0, x, -g)) return null;
    value.set(x, g);
  }
  // the clocks made at an exact offset follow from their step's instant
  for (let i = 0; i < n; i++) {
    if (value.has(i)) continue;
    const up = m[i][0], down = m[0][i];
    if (up === null || down === null || up !== -down) return null;
    value.set(i, up);
  }
  const at = order.filter((x) => vars[x].startsWith("T")).map((x) => value.get(x)!);
  const clock = new Map<number, bigint>();
  vars.forEach((name, i) => { if (name.startsWith("c")) clock.set(Number(name.slice(1)), value.get(i)!); });
  return { at, clock };
}

/** the solver with a text of timed.ts replaced */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-solve-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
let copies = 0;
async function changed(...edits: [from: string, to: string][]): Promise<typeof solveTrace> {
  const dir = path.join(tmp, String(copies++)), file = path.join(dir, "check", "timed.ts");
  fs.cpSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src"), dir, { recursive: true });
  let text = fs.readFileSync(file, "utf8");
  for (const [from, to] of edits) {
    if (text.split(from).length !== 2) throw new Error(`the text to replace occurs ${text.split(from).length - 1} times in timed.ts: ${from}`);
    text = text.replace(from, () => to);
  }
  fs.writeFileSync(file, text);
  return (await import(pathToFileURL(file).href) as { solveTrace: typeof solveTrace }).solveTrace;
}
// `raised` alone, whatever it costs, and `eliminated` alone, which short traces do not reach otherwise
const WORK = "const WORK = 16;", ALONE: [string, string] = [WORK, "const WORK = -1;"];
const raisedAlone = await changed([WORK, "const WORK = Infinity;"]), eliminatedAlone = await changed(ALONE);

const show = (r: Solved<number | bigint>) => (r ? `${r.digits} digits: ${r.at.join()}; ${[...r.clock].sort((a, b) => a[0] - b[0]).map(([h, v]) => `${h} at ${v}`).join()}` : "none");
const STOP = "stops";
/** what a solver says, or that it stops because a number is beyond the exact integers (a changed copy has a class of its own) */
const said = (solve: typeof solveTrace, steps: TraceStep[], last: Last): string => { try { return show(solve(steps, last)); } catch (e) { return (e as Error).constructor.name === "BeyondExact" ? STOP : (e as Error).message; } };

/** A random trace, by the draws of `rnd`. Half of the traces have constants of 1 ms at most and many strict bounds (`near`): their
 *  instants need fractions. `size` gives each constant its size. */
function trace(rnd: () => number, near: boolean, size: (c: number) => number = (c) => c): [TraceStep[], Last] {
  const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1)), steps: TraceStep[] = [];
  let live: { h: number; b: number | null }[] = [], next = 0;
  const invariants = () => live.filter((x) => x.b !== null).map((x) => ({ h: x.h, b: x.b! }));
  for (let j = int(1, 7); j > 0; j--) {
    const inv = invariants(), ops: ClockOp[] = [];
    for (let k = int(0, 3); k > 0; k--) {
      const roll = rnd();
      if (roll < 0.45 || !live.length) {
        const from = near ? int(-1, 1) : int(-6, 6), more = rnd() < 0.3 ? int(1, 5) : 0, lo = size(from), hi = lo + (more ? size(more) : 0);
        ops.push({ k: "make", h: ++next, lo, hi, ...(hi > lo ? { w: true as const } : {}) });
        live.push({ h: next, b: rnd() < 0.5 ? size(int(0, 3)) : null });
      } else {
        const x = live[int(0, live.length - 1)].h, y = live[int(0, live.length - 1)].h, b = size(near ? int(0, 1) : int(-7, 7)), bound = rnd() < (near ? 0.9 : 0.4) ? lt(b) : le(b);
        ops.push(roll < 0.65 ? { k: "bound", a: 0, b: x, bound } : roll < 0.8 ? { k: "bound", a: x, b: 0, bound } : { k: "bound", a: x, b: y, bound });
      }
    }
    steps.push({ inv, ops });
    if (live.length > 3) live = live.slice(int(0, 2));
  }
  return [steps, live.length && rnd() < 0.3 ? { h: live[0].h, b: size(int(0, 9)), inv: invariants().filter((x) => x.h !== live[0].h) } : null];
}

console.log("[the instants of a trace: the solver against the direct one]");
{
  // the mutations of `eliminated`, each with the first trace that shows it
  const broken = [
    ["a value eliminated leaves no bound between those beside it", "if (!bind(u, w, c + d)) return null;", ";"],
    ["a value above itself is not seen", "if (u === w) return d <= 0;", "if (u === w) return true;"],
    ["the smaller of two bounds is kept", "was === undefined || was < d) into", "was === undefined || was > d) into"],
    ["the values are read back in the order they were eliminated", "gone.reverse()", "gone"],
  ] as const;
  const mutants = await Promise.all(broken.map(async ([what, from, to]) => ({ what, solve: await changed(ALONE, [from, to]), shown: 0 })));
  const rnd = rng(23);
  let differ = 0, none = 0, whole = 0, fine = 0, first = "";
  for (let i = 0; i < count; i++) {
    const [steps, last] = trace(rnd, i % 2 === 1);
    const a = solveTrace(steps, last), b = direct(steps, last);
    if (show(eliminatedAlone(steps, last)) !== show(b)) { differ++; first ||= `eliminated: ${JSON.stringify(steps)} ${JSON.stringify(last)}`; }
    for (const m of mutants) if (!m.shown && show(m.solve(steps, last)) !== show(b)) m.shown = i + 1;
    if (show(a) !== show(b)) { differ++; first ||= `${JSON.stringify(steps)} ${JSON.stringify(last)}: ${show(a)} and ${show(b)}`; }
    if (!b) none++; else if (b.digits) fine++; else whole++;
  }
  line(differ === 0 && none > count / 20 && whole > count / 20 && fine > count / 200, `${count} random traces: ${whole} with whole instants, ${fine} with fractions of 1 ms, ${none} with none; ${differ} different${first ? `: ${first}` : ""}`);
  for (const m of mutants) line(m.shown > 0, `mutation '${m.what}': ${m.shown ? `other instants at trace ${m.shown}` : "no trace shows it"}`);
}

console.log("[the same with instants and bounds near 2^53]");
{
  // each kept number of the solver, taken though it may have lost a bit: the traces show an instant that is not the right one
  const taken = [
    ["a bound of the trace, in ticks", [], "less.push(exact(k));", "less.push(k);"],
    ["an instant that rises", [], "value[w] = exact(v);", "value[w] = v;"],
    ["a bound between two values, when one is eliminated", [ALONE], "    exact(d);\n", ""],
    ["an instant that is read back", [ALONE], "value[x] = exact(value[u] + d)", "value[x] = value[u] + d"],
  ] as const;
  const mutants = await Promise.all(taken.map(async ([what, alone, from, to]) => ({ what, solve: await changed(...alone, [from, to]), shown: 0 })));
  // an instant 2^47 ms before the first step, and steps that are each 2^51 ms or more after the one before: the last one is below
  // 2^53, and more than 2^53 after that instant, which is still named when those between them are eliminated
  const D = 2 ** 47, apart = [2 ** 51, 2 ** 51, 2 ** 51, 2 ** 51 + D / 2 + 1];
  const early: TraceStep[] = [{ inv: [], ops: [{ k: "make", h: 1, lo: -D, hi: -D }] },
    ...apart.map((c, i): TraceStep => ({ inv: [], ops: [{ k: "bound", a: 0, b: i + 1, bound: le(-c) }, { k: "make", h: i + 2, lo: 0, hi: 0 }] })), { inv: [], ops: [{ k: "bound", a: 0, b: 1, bound: le(0) }] }];
  const rnd = rng(29), int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1)), n = Math.ceil(count / 2);
  let first = "", same = 0, stopped = 0, large = 0;
  for (let i = 0; i <= n; i++) {
    // constants of -7 to 7 times 2^44 to 2^49 ms, and a few ms beside that
    const L = 2 ** int(44, 49), [steps, last]: [TraceStep[], Last] = i === n ? [early, null] : trace(rnd, i % 2 === 1, (c) => c * L + (rnd() < 0.5 ? 0 : c < 0 ? -int(0, 3) : int(0, 3)));
    const r = direct(steps, last), want = show(r);
    for (const [who, solve] of [["", solveTrace], ["raised: ", raisedAlone], ["eliminated: ", eliminatedAlone]] as const) {
      const got = said(solve, steps, last);
      if (got === STOP) stopped++; else if (got === want) same++; else first ||= `${who}${JSON.stringify(steps)} ${JSON.stringify(last)}: ${got}, and it is ${want}`;
      if (got === want && r?.at.some((x) => x > 2n ** 50n)) large++;
    }
    for (const m of mutants) if (!m.shown) { const got = said(m.solve, steps, last); if (got !== STOP && got !== want) m.shown = i + 1; }
  }
  line(!first && same > n && stopped > n / 4 && large > n / 20, first || `${n} random traces and one more, by the solver and by each of its two ways alone: ${same} times the right instants, ${large} of them with one above 2^50 ticks, or rightly none; ${stopped} times it stopped`);
  for (const m of mutants) line(m.shown > 0, `mutation 'what lost a bit is taken: ${m.what}': ${m.shown ? `other instants at trace ${m.shown}` : "no trace shows it"}`);
}

console.log("[the cost of a long trace]");
{
  // a heartbeat of 5 ms, with a second clock that bounds the whole trace, and one instant that has to be late
  const beat = (n: number): TraceStep[] => [{ inv: [], ops: [{ k: "make", h: 1, lo: 5, hi: 5 }, { k: "make", h: 2, lo: 5 * n + 3, hi: 5 * n + 3 }] },
    ...Array.from({ length: n }, (_, i): TraceStep => ({ inv: [{ h: i ? i + 2 : 1, b: 1 }, { h: 2, b: 1 }], ops: [{ k: "bound", a: 0, b: i ? i + 2 : 1, bound: le(0) }, { k: "make", h: i + 3, lo: 5, hi: 5 }] })),
    { inv: [{ h: n + 2, b: 1 }, { h: 2, b: 1 }], ops: [{ k: "bound", a: 0, b: 2, bound: le(0) }] }];
  const t0 = Date.now(), r = solveTrace(beat(20_000), null), took = Date.now() - t0;
  // (the direct one takes about 10 s for 400 steps and 80 s for 800)
  line(!!r && r.at.length === 20_002 && r.at[20_001] === 100_003 && took < 20_000, `20,000 periods: solved (~${(took / 1000).toFixed(1)} s), the last instant at ${r?.at[20_001]} ms`);
  line(show(solveTrace(beat(12), null)) === show(direct(beat(12), null)), "12 periods: the instants of the direct one");
  // the last instant needs the whole lag of each period: every value rises from the end of the trace to its start, one bound
  // after the other, so passes in one direction alone would take as many as there are periods
  const late = (n: number): TraceStep[] => [{ inv: [], ops: [{ k: "make", h: 1, lo: 5, hi: 5 }, { k: "make", h: 2, lo: 6 * n, hi: 6 * n }] },
    ...Array.from({ length: n }, (_, i): TraceStep => ({ inv: [{ h: i ? i + 2 : 1, b: 1 }], ops: [{ k: "bound", a: 0, b: i ? i + 2 : 1, bound: le(0) }, { k: "make", h: i + 3, lo: 5, hi: 5 }] })),
    { inv: [], ops: [{ k: "bound", a: 0, b: 2, bound: le(0) }, { k: "bound", a: n + 2, b: 0, bound: le(-5) }] }];
  const t1 = Date.now(), l = solveTrace(late(20_000), null), last = Date.now() - t1;
  line(!!l && l.at[20_001] === 120_000 && last < 20_000, `20,000 periods, each as late as it can be: solved (~${(last / 1000).toFixed(1)} s), the last instant at ${l?.at[20_001]} ms`);
  line(show(solveTrace(late(12), null)) === show(direct(late(12), null)), "12 of them: the instants of the direct one");
  // two timers of 10 ms that overlap, and a clock that ends each of the pauses: the longest path goes 10 ms on and 3 ms back
  // for every other step, so passes over all the bounds would take as many as there are turns
  const turns = (n: number): TraceStep[] => Array.from({ length: 2 * n + 2 }, (_, k): TraceStep => (k % 2 ? {
    inv: k >= 3 ? [{ h: 2 * k - 1, b: 0 }] : [], ops: k >= 3 ? [{ k: "bound", a: 0, b: 2 * k - 6, bound: le(0) }] : [],
  } : { inv: [], ops: [{ k: "make", h: 2 * k, lo: 10, hi: 10 }, { k: "make", h: 2 * k + 1, lo: 3, hi: 3 }] }));
  const cost = (solve: typeof solveTrace, n: number): [number, number] => { const t = Date.now(), r = solve(turns(n), null); return [Date.now() - t, r?.at[r.at.length - 1] ?? -1]; };
  const [ms, end] = cost(solveTrace, 12_000);
  line(end === 83_996 && ms < 4_000, `24,002 steps whose longest path turns back 12,000 times: solved (~${(ms / 1000).toFixed(1)} s), the last instant at ${end} ms`);
  line(show(solveTrace(turns(12), null)) === show(direct(turns(12), null)), "12 of its turns: the instants of the direct one");
  {
    const once = await changed([WORK, "const WORK = Infinity;"], ["for (; e < ends[step]; e++) {", "for (; e < edges; e++) {"]);
    const [quick, there] = cost(solveTrace, 5_000), [slow, same] = cost(once, 5_000);
    line(same === there && slow > 5 * Math.max(quick, 20), `mutation 'the bounds of every step are taken at once': 5,000 turns take ${slow} ms, and ${quick} ms without it, to the same instants`);
  }
  // two timers that fire in turn, of P + 1 and P ms, the start of the second free: each round it has to be 1 ms later, and with
  // it every instant so far, so `raised` would go through the whole trace again at each step
  const drift = (n: number, slack = 0): TraceStep[] => {
    const per = [n + 11, n + 10], due = [1, 2];
    const out: TraceStep[] = [{ inv: [], ops: [{ k: "make", h: 1, lo: per[0], hi: per[0] }] }, { inv: [{ h: 1, b: slack }], ops: [{ k: "make", h: 2, lo: per[1], hi: per[1] }] }];
    for (let i = 0; i < 2 * n; i++) {
      out.push({ inv: due.map((h) => ({ h, b: slack })), ops: [{ k: "bound", a: 0, b: due[i % 2], bound: le(0) }, { k: "make", h: i + 3, lo: per[i % 2], hi: per[i % 2] }] });
      due[i % 2] = i + 3;
    }
    return out;
  };
  const timed = (solve: typeof solveTrace, steps: TraceStep[]): [number, ReturnType<typeof solveTrace>] => { const t = Date.now(), r = solve(steps, null); return [Date.now() - t, r]; };
  const [d1, r1] = timed(solveTrace, drift(10_000));
  line(r1?.at[1] === 10_000 && d1 < 5_000, `20,002 steps of two timers whose phases drift: solved (~${(d1 / 1000).toFixed(1)} s), the second starts at ${r1?.at[1]} ms`);
  line(show(solveTrace(drift(12), null)) === show(direct(drift(12), null)), "12 of its rounds: the instants of the direct one");
  const [fast, x] = timed(solveTrace, drift(4_000)), [slow, y] = timed(raisedAlone, drift(4_000));
  line(show(x) === show(y) && slow > 4 * Math.max(fast, 20), `mutation 'the values are only raised': 8,002 of those steps take ${slow} ms, and ${fast} ms without it, to the same instants`);
  // 100 timers alive at once, which `raised` settles at once and `eliminated` in the square of them
  const many = (n: number): TraceStep[] => {
    const live = Array.from({ length: 100 }, (_, i) => ({ h: i + 1, per: 100 + 7 * i, due: 100 + 7 * i }));
    return [{ inv: [], ops: live.map((z) => ({ k: "make", h: z.h, lo: z.per, hi: z.per })) }, ...Array.from({ length: n }, (_, k): TraceStep => {
      const z = live.reduce((p, q) => (q.due < p.due ? q : p)), inv = live.map((q) => ({ h: q.h, b: 0 })), was = z.h;
      z.h = 101 + k;
      z.due += z.per;
      return { inv, ops: [{ k: "bound", a: 0, b: was, bound: le(0) }, { k: "make", h: z.h, lo: z.per, hi: z.per }] };
    })];
  };
  const [m1, r2] = timed(solveTrace, many(1_500)), [m2, r3] = timed(eliminatedAlone, many(1_500));
  line(!!r2 && show(r2) === show(r3) && m2 > 4 * Math.max(m1, 20), `mutation 'the values are only eliminated': 1,500 steps with 100 timers take ${m2} ms, and ${m1} ms without it, to the same instants`);
  // `n` strict steps inside 1 ms: 12 need hundredths, 105 thousandths
  const strict = (n: number): TraceStep[] => [{ inv: [], ops: [{ k: "make", h: 1, lo: 0, hi: 0 }] }, ...Array.from({ length: n }, (_, i): TraceStep => (
    { inv: [], ops: [{ k: "bound", a: 0, b: i + 1, bound: lt(0) }, { k: "make", h: i + 2, lo: 0, hi: 0 }, ...(i === n - 1 ? [{ k: "bound", a: 1, b: 0, bound: lt(1) } as const] : [])] }))];
  for (const [n, digits] of [[5, 1], [12, 2], [105, 3]]) {
    const r = solveTrace(strict(n), null);
    line(r?.digits === digits && r.at[n] === n && (n > 12 || show(r) === show(direct(strict(n), null))), `${n} strict steps inside 1 ms: instants with ${r?.digits} decimals`);
  }
}
console.log(failures ? `\n${failures} FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
