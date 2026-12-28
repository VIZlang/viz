// An explorer of its own for programs with one plain port and messages out of order, for test/reorder.ts. It has the rules of docs/spec.md
// ("Semantics", "Faults") written again for that subset, and shares no code with the checker: not the parser, not the interpreter of
// handlers and, above all, not `Semantics.enabled`, which every other reference explorer takes its actions from. Whatever that function
// leaves out, they leave out too; this one leaves nothing out. A program is data here (`Prog`); `write` gives its two sources.

/** What the component does on a message, by the value of its variable: the next value, and what it sends. */
export interface Row { to: number; sends: string[] }
export type Prop = { k: "never"; e: string } | { k: "at_most"; n: number; e: string } | { k: "after_never" | "respond"; a: string; b: string };
export interface Prog {
  /** the end of the port that the component has */
  provides: boolean;
  /** the messages to the component, and those from it */
  ins: string[]; outs: string[];
  initial: string;
  /** state, message, next state */
  trans: [string, string, string][];
  queue: number;
  none: boolean; reorder: number; loss: number; dup: number;
  /** the values of the variable, and the rows of each message to the component */
  values: number; on: Record<string, Row[]>;
  prop?: Prop;
}
export interface Failure { kind: string; property?: string }
export interface Answer { result: "proved" | "violation" | "unreachable_goal" | "inconclusive"; level?: number; failures?: Failure[]; states: number }

const dirs = (p: Prog) => (p.provides ? { in: "?", out: "!" } : { in: "!", out: "?" });
export function write(p: Prog): { service: string; component: string } {
  const d = dirs(p), at = (m: string) => `c${p.ins.includes(m) ? "?" : "!"}${m}`;
  const prop = !p.prop ? "" : `  property a: ${p.prop.k === "never" ? `never ${at(p.prop.e)}` : p.prop.k === "at_most" ? `at_most ${p.prop.n} ${at(p.prop.e)}` : p.prop.k === "respond" ? `after ${at(p.prop.a)} respond ${at(p.prop.b)}` : `after ${at(p.prop.a)} never ${at(p.prop.b)}`}\n`;
  const faults = [p.reorder && !p.none ? `reorder ${p.reorder} on c` : "", p.loss ? `loss ${p.loss} on c` : "", p.dup ? `dup ${p.dup} on c` : ""].filter(Boolean).join(", ");
  const service = `contract C {\n${[...p.ins, ...p.outs].map((m) => `  message ${m}\n`).join("")}${p.none ? "  order none\n" : ""}  queue ${p.queue}\n  protocol {\n    initial ${p.initial}\n${p.trans.map(([s, m, t]) => `    ${s} ${p.ins.includes(m) ? d.in : d.out} ${m} -> ${t}\n`).join("")}  }\n}\nservice S {\n  ${p.provides ? "provides" : "requires"} c: C\n${faults ? `  faults { ${faults} }\n` : ""}${prop}  goal some: reach c?${p.ins[0]}\n}\n`;
  const body = (r: Row) => `v = ${r.to}${r.sends.map((m) => ` send c!${m}()`).join("")}`;
  const rows = (rs: Row[], x = 0): string => (x === rs.length - 1 ? body(rs[x]) : `if v == ${x} { ${body(rs[x])} } else { ${rows(rs, x + 1)} }`);
  const component = `component K for S {\n  var v: int[0..${p.values - 1}] = 0\n${p.ins.map((m) => `  on c?${m} { ${rows(p.on[m])} }\n`).join("")}}\n`;
  return { service, component };
}

/** a message in flight; `d`: a copy */
interface M { m: string; d: boolean }
interface S { v: number; mine: string; peer: string; to: M[]; from: M[]; last: string | null; reorder: number; loss: number; dup: number; mon: number }

/** Breadth first over every state; the first level with a failure is finished, and all its failures are given. */
export function explore(p: Prog, maxStates: number): Answer {
  const next = (s: string, m: string): string | undefined => p.trans.find((t) => t[0] === s && t[1] === m)?.[2];
  const isIn = new Set(p.ins), full = (q: M[]) => q.filter((x) => !x.d).length >= p.queue;
  /** the property on an event: the next value of its monitor, or null when it fails */
  const judge = (mon: number, e: string): number | null => {
    const q = p.prop;
    if (!q) return mon;
    if (q.k === "never") return e === q.e ? null : mon;
    if (q.k === "at_most") return e !== q.e ? mon : mon === q.n ? null : mon + 1;
    if (q.k === "after_never") return e === q.b && mon ? null : e === q.a ? 1 : mon;
    return e === q.a ? 1 : e === q.b ? 0 : mon;
  };
  const seen = new Set<string>(), key = (s: S) => JSON.stringify([s.v, s.mine, s.peer, s.to.map((x) => [x.m, x.d]), s.from.map((x) => [x.m, x.d]), s.last, s.reorder, s.loss, s.dup, s.mon]);
  const start: S = { v: 0, mine: p.initial, peer: p.initial, to: [], from: [], last: null, reorder: p.none ? 0 : p.reorder, loss: p.loss, dup: p.dup, mon: 0 };
  seen.add(key(start));
  let level: S[] = [start], goal = false;
  for (let depth = 0; level.length; depth++) {
    const failures: Failure[] = [], later: S[] = [];
    for (const s of level) {
      if (seen.size > maxStates) return { result: "inconclusive", states: seen.size };
      const out: S[] = [];
      let bad: Failure | null = null;
      const ways = (q: M[]) => q.map((_x, i) => i).filter((i) => i === 0 || p.none || s.reorder > 0);
      const spent = (i: number) => (i > 0 && !p.none ? s.reorder - 1 : s.reorder);
      const without = (q: M[], i: number) => q.filter((_x, j) => j !== i);
      // the peer sends
      if (!full(s.to)) for (const m of p.ins) { const t = next(s.peer, m); if (t !== undefined) out.push({ ...s, peer: t, to: [...s.to, { m, d: false }], last: m }); }
      // the peer takes a message; one that its protocol does not have there it ignores
      for (const i of ways(s.from)) out.push({ ...s, reorder: spent(i), from: without(s.from, i), peer: next(s.peer, s.from[i].m) ?? s.peer });
      // the component takes a message; one that its protocol does not have there is rejected
      for (const i of ways(s.to)) {
        const n: S = { ...s, reorder: spent(i), to: without(s.to, i) }, m = s.to[i].m, t = next(s.mine, m);
        if (t === undefined) { out.push(n); continue; }
        if (m === p.ins[0]) goal = true;
        n.mine = t;
        const mon = judge(n.mon, m);
        if (mon === null) { bad ??= { kind: "property", property: "a" }; continue; }
        n.mon = mon;
        const row = p.on[m][n.v];
        n.v = row.to;
        let stop: Failure | null = null;
        for (const x of row.sends) {
          const u = next(n.mine, x);
          if (u === undefined) { stop = { kind: "send_outside_protocol" }; break; }
          n.mine = u;
          if (full(n.from)) { stop = { kind: "queue_full" }; break; }
          n.from = [...n.from, { m: x, d: false }];
          const mo = judge(n.mon, x);
          if (mo === null) { stop = { kind: "property", property: "a" }; break; }
          n.mon = mo;
        }
        if (stop) { failures.push(stop); bad ??= stop; } else out.push(n);
      }
      // the faults
      if (s.loss) for (const q of ["to", "from"] as const) for (const i of s[q].keys()) out.push({ ...s, loss: s.loss - 1, [q]: without(s[q], i) });
      if (s.dup) {
        for (const q of ["to", "from"] as const) for (const x of s[q]) if (!x.d) out.push({ ...s, dup: s.dup - 1, [q]: [...s[q], { m: x.m, d: true }] });
        if (s.last !== null) out.push({ ...s, dup: s.dup - 1, to: [...s.to, { m: s.last, d: true }] });
      }
      if (bad) { failures.push(bad); continue; }
      // what is still to come: a message in flight; the peer's next one, which a client may never send
      const flying = s.to.length > 0 || s.from.length > 0, sends = !full(s.to) && p.ins.some((m) => next(s.peer, m) !== undefined);
      if (!flying && !(sends && !p.provides) && p.prop?.k === "respond" && s.mon) { failures.push({ kind: "obligation", property: "a" }); continue; }
      const mine = p.trans.filter((t) => t[0] === s.mine);
      if (!flying && !sends && p.provides && mine.length && mine.every((t) => !isIn.has(t[1]))) { failures.push({ kind: "deadlock" }); continue; }
      for (const n of out) { const k = key(n); if (!seen.has(k)) { seen.add(k); later.push(n); } }
    }
    if (failures.length) return { result: "violation", level: depth, failures, states: seen.size };
    level = later;
  }
  return { result: goal ? "proved" : "unreachable_goal", states: seen.size };
}

const rng = (seed: number) => { let a = (seed * 2654435761) >>> 0; return (n: number) => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) % n; }; };
/** A contract drawn state by state, with loops, and a component drawn row by row. */
export function anyProgram(seed: number): Prog {
  const r = rng(seed), pick = <X,>(xs: X[]) => xs[r(xs.length)], states = Array.from({ length: 3 + r(4) }, (_x, i) => `S${i}`), ins = ["M", "N"], outs = ["Q", "R"].slice(0, 1 + r(2)), trans: Prog["trans"] = [];
  for (const s of states) { const k = r(10); if (k < 8) for (const m of ins) if (r(10) < 6) trans.push([s, m, pick(states)]); if (k > 5) for (const m of outs) if (r(10) < 6) trans.push([s, m, pick(states)]); }
  for (const m of [...ins, ...outs]) if (!trans.some((t) => t[1] === m)) { const free = states.filter((s) => !trans.some((t) => t[0] === s && t[1] === m)); trans.push([free[0] ?? "S0", m, pick(states)]); }
  return finish(r, { provides: r(3) > 0, ins, outs, initial: "S0", trans, queue: 2 + r(3), values: 2 + r(3) });
}
/** Two ways through a contract: the component answers each message, and each answer leads along the first way; a peer that has not taken
 *  the first answer goes the second way, on which the same messages are in another order. Without loops, so that no longer run makes up for one that is missed. */
export function crossed(seed: number): Prog {
  const r = rng(seed + 77777), pick = <X,>(xs: X[]) => xs[r(xs.length)], n = 3 + r(3), word = Array.from({ length: n }, () => pick(["M", "N"])), other = [...word];
  for (let k = 1 + r(3); k > 0; k--) { const i = r(n), [m] = other.splice(i, 1); other.splice(r(n), 0, m); }
  const trans: Prog["trans"] = [["P0", "K", "P1"], ["P1", "Q", "C0"]], ins = ["K", "M", "N"], outs = ["Q"];
  other.forEach((m, i) => trans.push([i ? `W${i}` : "P1", m, `W${i + 1}`]));
  word.forEach((m, i) => trans.push([`C${i}`, m, `D${i}`], [`D${i}`, "Q", `C${i + 1}`]));
  for (const m of ["M", "N"]) if (!trans.some((t) => t[1] === m)) trans.push([`C${n}`, m, `C${n}`]);
  const on = Object.fromEntries(ins.map((m) => [m, [{ to: 0, sends: ["Q"] }]]));
  return { provides: r(2) > 0, ins, outs, initial: "P0", trans, queue: Math.max(2, n - r(2)), none: r(6) === 0, reorder: 1 + r(2), loss: r(5) ? 0 : 1, dup: 0, values: 1, on };
}
/** As `crossed`, for the answers: the component sends its messages in a burst, and the peer that takes them in another order goes another
 *  way, on which it may have nothing more to send. */
export function burst(seed: number): Prog {
  const r = rng(seed + 424242), pick = <X,>(xs: X[]) => xs[r(xs.length)], n = 3 + r(3), word = Array.from({ length: n }, () => pick(["Q", "R"])), outs = ["Q", "R"], ins = ["K", "M"], trans: Prog["trans"] = [["P0", "K", "A0"]];
  word.forEach((m, i) => trans.push([`A${i}`, m, `A${i + 1}`]));
  trans.push([`A${n}`, "M", "E"]);
  // the other ways: each state of the first may take the other message, to a side way, of which some states may still send M
  let x = 0;
  const side = (from: string, i: number, m: string) => {
    let at = from;
    for (let j = i; j < n && r(5); j++) { const to = `B${x++}`; trans.push([at, j === i ? m : pick(outs), to]); at = to; if (r(3)) trans.push([to, "M", "E"]); }
  };
  word.forEach((m, i) => { if (r(3)) side(`A${i}`, i, m === "Q" ? "R" : "Q"); });
  for (const m of outs) if (!trans.some((t) => t[1] === m)) trans.push(["E", m, "E"]);
  return { provides: r(4) === 0, ins, outs, initial: "P0", trans, queue: n, none: r(6) === 0, reorder: 1 + r(2), loss: 0, dup: 0, values: 2,
    on: { K: [{ to: 1, sends: word }, { to: 1, sends: [] }], M: [{ to: 0, sends: [] }, { to: 0, sends: [] }] }, prop: { k: "respond", a: "K", b: "M" } };
}
function finish(r: (n: number) => number, p: Omit<Prog, "none" | "reorder" | "loss" | "dup" | "on" | "prop">): Prog {
  const pick = <X,>(xs: X[]) => xs[r(xs.length)], all = [...p.ins, ...p.outs];
  const row = (): Row => ({ to: r(p.values), sends: r(5) < 2 ? [] : Array.from({ length: 1 + (r(4) ? 0 : 1) }, () => pick(p.outs)) });
  const a = pick(all), b = pick(all.filter((x) => x !== a));
  const prop = pick<Prop | undefined>([{ k: "never", e: pick(all) }, { k: "at_most", n: 1 + r(3), e: pick(all) }, { k: "after_never", a, b }, { k: "respond", a: pick(p.ins), b: pick(p.outs) }, undefined]);
  return { ...p, none: r(5) === 0, reorder: 1 + r(2), loss: r(4) ? 0 : 1, dup: p.provides && r(4) === 0 ? 1 : 0, on: Object.fromEntries(p.ins.map((m) => [m, Array.from({ length: p.values }, row)])), ...(prop ? { prop } : {}) };
}
