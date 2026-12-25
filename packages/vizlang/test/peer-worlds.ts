// What the peer of a queue can be, by enumeration (docs/design/durable-l0.md, section 3, "Where no side is kept", and
// 6.7, rule 6). The runtime keeps a set of the places where its peer may be, and a receipt is implied only where every
// one of them passed the message. This test has a second definition of that set, written apart from the runtime: a
// component and a peer that keep a contract, and a network between them which holds each message for any time. The network
// keeps the order of what is alive. What a contract timeout discarded, at either end, may still come at any time, after
// newer messages too, or never. Every state of that world is visited, for every contract of a size. Asked at each step:
//   - the place of the peer is in the set the runtime computed (`peerStarts` where no side is kept);
//   - what the runtime takes for received was taken, or turned away, by the peer.
//   tsx test/peer-worlds.ts               (the contracts of the size that `npm test` plays)
//   tsx test/peer-worlds.ts --wide        (larger ones)
//   tsx test/peer-worlds.ts --mutations   (the runtime with each defect: each must fail)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { Runtime } from "../src/runtime/index.js";

/** a contract: `to[s][m]`, the state that message `m` leads to from `s` (-1: none); the first `mine` messages are the
 *  component's; `ends`: the state with a contract timeout at the component, `late`: with one at the peer (-1: none) */
export interface Small { states: number; mine: number; its: number; to: number[][]; ends: number; late: number }
/** the port: what the runtime reads of it. `echo`: a peer with one state
 *  for all its exchanges, that sends back the id of one of which it read a message */
export interface Port { name: string; kind: "keyed" | "inst" | "exchange"; provided: boolean; units?: boolean; fault?: "loss" | "dup" | "reorder"; dedup?: boolean; echo?: boolean }
interface Conf { e: string; p: number[]; f: string[]; u: string[] }
interface Side { log: { n: number; m: string; id?: string }[]; n: number; cfg: Conf[]; w?: number }
interface Inst { state: { cv: { k: string; o: number; mv: string; ev: string; ci: unknown[]; co: { m: string }[]; last: null }[][]; ik: string }; inflight: Map<string, string[]>; peer: Map<string, Side> }
interface Inner {
  peerStarts(i: number): Conf[]; peerSent(inst: Inst, qk: string, i: number, m: string, id: string): Side; peerClosure(i: number, log: Side["log"], from: Conf[]): Conf[];
  lazyReceipt(inst: Inst, s: Inst["state"], i: number, key: string | undefined, head: { m: string; a: unknown[] }, refused: boolean): { qk: string; cut: number[]; side: Side } | "defer" | null;
}

/** a message of the component on its way: `n`, `old` once a timeout discarded it, `x` the exchange it belongs to */
interface Out { n: number; m: number; old: boolean; x: number }
/** a place of the peer: its state, and the messages it had not passed there (`un`, their numbers) */
interface Place { e: number; un: number[] }
/** a message of the peer on its way, and the places of the peer from its send to the next one */
interface In { m: number; old: boolean; at: Place[]; x: number }
/** `m`: the component's state (-1: no conversation); `base`: the places since the last message that came; `lost`: what an
 *  older send than that left on the way; `sent`: the kinds of the component's messages by number; the budgets */
/** `x`: the last exchange with an id, which the component's first message in it makes; `own`: the open one has it */
interface World { m: number; out: Out[]; in: In[]; base: Place[]; lost: number[]; sent: number[]; d?: Data; left: [number, number, number, number, number]; x: number; own: boolean; read: number[] }

/** the steps to a world, the last first */
type Path = [Path, string] | null;
const steps = (p: Path): string[] => { const l: string[] = []; for (let q = p; q; q = q[0]) l.unshift(q[1]); return l; };

/** an instance of the runtime, as it is stored; `now`, the clock */
interface Data { inst: { peer: [string, Side][]; inflight: [string, string[]][]; due: [string, { at: number; generation: number; port: string; msg: string; key?: string }][] } | null; now: number }
/** the runtime itself, with a component that sends what its port `adm` tells it: each step of the world is made on it */
export interface Real { rt: Runtime; clock: { now: number } }

const KEY = "#a", QK = `0|"#a"`;
const S = (e: number) => `S${e}`;
/** the runtime's private functions over a contract that is not compiled: they read the port and nothing else */
export function innerOf(R: typeof Runtime, c: Small, p: Port): Inner {
  const names = (m: number) => (m < c.mine ? `X${m}` : `A${m - c.mine}`), comp = p.provided ? "!" : "?", peer = p.provided ? "?" : "!";
  const contract = {
    name: "Cli", queue: 3, initial: "S0", messages: new Map([...Array(c.mine + c.its).keys()].map((m) => [names(m), { name: names(m), fields: [] }])),
    trans: new Map(c.to.map((row, s) => [S(s), new Map(row.flatMap((t, m) => (t < 0 ? [] : [[(m < c.mine ? comp : peer) + names(m), S(t)] as const])))])),
    timeouts: new Map([...(c.ends >= 0 ? [[c.ends, peer]] as const : []), ...(c.late >= 0 ? [[c.late, comp]] as const : [])].reduce((all, [s, d]) => all.set(S(s), [...(all.get(S(s)) ?? []), { d: 1, dm: `${d}Late`, to: S(c.states - 1) }]), new Map<string, unknown[]>())),
    ...(p.kind === "exchange" ? { exchange: true } : { key: { name: "k" } }),
  };
  const rt = Object.create(R.prototype) as Record<string, unknown>;
  Object.assign(rt, {
    sem: { ports: [{ name: "cli", provided: p.provided, contract, max: 1, ...(p.dedup ? { dedup: true } : {}) }], kind: [p.kind], faults: p.fault ? [{ kind: p.fault, n: 1, ports: [0] }] : [],
      max: () => 1, cap: () => 2, convIndex: (s: Inst["state"], i: number) => (s.cv[i].length ? 0 : -1) },
    starts: [], opts: {}, noted: new Map(), ageFn: p.units ? () => null : undefined,
  });
  Object.defineProperty(rt, "service", { value: {} });
  return rt as unknown as Inner;
}
const final = (c: Small, s: number) => c.to[s].every((t) => t < 0) && s !== c.ends && s !== c.late;
const LIMITS: World["left"] = [4, 3, 2, 2, 1];

/** Visits every state of the world of `c` on port `p`; what is wrong, or null. `left`: how many messages the component and
 *  the peer send, the timeouts of each, and the faults */
export function explore(R: typeof Runtime, c: Small, p: Port, left = LIMITS, count = { worlds: 0, checks: 0 }, real?: Real): string | null {
  const rt = innerOf(R, c, p), dead = c.to.map((_x, s) => final(c, s)), ordered = p.fault !== "reorder";
  const name = (m: number) => (m < c.mine ? `X${m}` : `A${m - c.mine}`);
  const next = (s: number, m: number) => { const t = c.to[s][m]; return t < 0 ? undefined : t && dead[t] ? 0 : t; };
  const start: World = { m: -1, out: [], in: [], base: [{ e: 0, un: [] }], lost: [], sent: [], left, x: 0, own: false, read: [] };
  const seen = new Set<string>(), todo: { w: World; how: Path }[] = [{ w: start, how: null }];
  const sideOf = (d: Data) => d.inst?.peer.find(([k]) => k.startsWith("0|"))?.[1], flight = (d: Data) => d.inst?.inflight.find(([k]) => k.startsWith("0|"))?.[1] ?? [];
  const stored = (w: World, num: (n: number) => string) => {
    const s = sideOf(w.d!), from = s ? w.sent.length - s.n : 0;
    return JSON.stringify([flight(w.d!).map((x) => num(Number(x))), s && [s.log.map((x) => [num(from + x.n - 1), x.id === undefined]), s.w !== undefined, [s.cfg, (s as { fol?: Conf[] }).fol].map((l) => l?.map((q) => [q.e, q.p.length, q.f, q.u]))]]);
  };
  /** the same worlds with other numbers are one */
  const text = (w: World) => {
    const at = new Map<number, number>(), num = (n: number) => { if (!at.has(n)) at.set(n, at.size); return `${at.get(n)}:${w.sent[n]}`; };
    const places = (ps: Place[]) => ps.map((q) => `${q.e}(${q.un.map(num)})`).join();
    return `${w.d ? stored(w, num) : ""}${w.m}|${w.out.map((o) => `${num(o.n)}${o.old ? "-" : ""}${p.echo ? w.x - o.x : ""}`)}|${places(w.base)}|${w.in.map((i) => `${i.m}${i.old ? "-" : ""}${p.echo ? (i.x ? w.x - i.x : "none") : ""}[${places(i.at)}]`)}|${w.lost}|${w.left}|${p.echo ? `${w.m !== -1 && w.own}${w.read.map((x) => w.x - x)}` : ""}`;
  };
  /** the places from which the next message that comes is explained: after each send that a timeout discarded and that has
   *  not come, the peer went on */
  const places = (w: World): { at: Place; u: number[] }[] => {
    const got = w.base.map((at) => ({ at, u: w.lost })), u = [...w.lost];
    for (const i of w.in) { if (!i.old) break; u.push(i.m); got.push(...i.at.map((at) => ({ at, u: [...u] }))); }
    return got;
  };
  /** whether a place of the peer in `w` is one of `side`, whose log has the messages from number `from` on */
  const held = (w: World, { log, all }: Reach, from: number): boolean => {
    count.checks++;
    return places(w).some(({ at, u }) => all.some((q) => q.e === S(at.e) && log.every((x) => q.p.includes(x.n) === !at.un.includes(from + x.n - 1))
      && at.un.every((n) => n >= from || q.f.includes(name(w.sent[n]))) && u.every((m) => q.u[0] === "\u0002" || q.u.includes(name(m)))));
  };
  type Reach = { log: Side["log"]; all: Conf[] };
  const reach = (side: Side): Reach => ({ log: side.log, all: rt.peerClosure(0, side.log, side.cfg) });
  const inst = (): Inst => ({ state: { cv: [[]], ik: KEY }, inflight: new Map(), peer: new Map() });
  // (a first message, of either end, makes the same side each time)
  const opens = new Map<number, Reach | null>();
  const opening = (m: number): Reach | null => {
    if (!opens.has(m)) {
      if (m < c.mine) opens.set(m, reach(rt.peerSent(inst(), QK, 0, name(m), "n0")));
      else {
        const s = inst().state;
        s.cv[0].push({ k: KEY, o: 0, mv: "S0", ev: "S0", ci: [], co: [], last: null });
        const got = rt.lazyReceipt(inst(), s, 0, p.kind === "keyed" ? KEY : undefined, { m: name(m), a: [] }, false);
        opens.set(m, got && got !== "defer" ? reach(got.side) : null);
      }
    }
    return opens.get(m)!;
  };
  const says = (w: World, how: string[], what: string) => `${p.name}, ${shape(c)}: ${how.join(", ")}: ${what}; the peer is at ${places(w).map(({ at }) => `S${at.e}${at.un.length ? ` without ${at.un.map((n) => name(w.sent[n]))}` : ""}`).join(" or ")}, and the start is ${rt.peerStarts(0).map((q) => `${q.e}{${q.f}}{${q.u}}`).join(" ")}`;
  /** the step `act` on the runtime from the instance of `w`: what it answers, and the instance after it */
  const on = (w: World, act: (rt: Runtime) => { outcome: string; reason?: string; violation?: { kind: string } }, at = w.d!.now): { d: Data; got: string } => {
    const { rt: r, clock } = real!, all = r as unknown as { instances: Map<string, unknown>; importInstance(e: string, d: unknown): void; exportInstance(e: string): Data["inst"] };
    all.instances.clear();
    clock.now = at;
    if (w.d!.inst) all.importInstance("e", structuredClone(w.d!.inst));
    const a = act(r);
    return { d: { inst: structuredClone(all.exportInstance("e")), now: at }, got: a.violation ? `violation ${a.violation.kind}` : `${a.outcome}${a.reason ? `/${a.reason}` : ""}` };
  };
  /** what is wrong with the runtime's instance in `w` */
  const wrong = (w: World): string | null => {
    const side = sideOf(w.d!), ids = new Set(flight(w.d!)), last = w.in.length ? w.in[w.in.length - 1].at : w.base, un = last[last.length - 1].un;
    const lost = w.out.find((o) => !o.old && un.includes(o.n) && !ids.has(`${o.n}`));
    if (lost) return `${name(w.sent[lost.n])} is settled, and the peer has not passed it`;
    if (!side) return null;
    return held(w, { log: side.log.filter((x) => side.w === undefined || x.n > side.w), all: rt.peerClosure(0, side.log.filter((x) => side.w === undefined || x.n > side.w), side.cfg) }, w.sent.length - side.n) ? null : `no configuration of the side is there: ${JSON.stringify(side)}`;
  };
  const fired = (w: World): Partial<World> => {
    const t = w.d!.inst!.due.map(([, x]) => x).find((x) => x.msg === "Late")!, { d, got } = on(w, (r) => r.timeout("e", t.port, t.msg, t.generation, t.key), t.at);
    if (got !== "received") throw new Error(`the timeout is ${got}`);
    return { d };
  };
  if (real) start.d = { inst: null, now: 1000 };
  while (todo.length) {
    const { w, how } = todo.pop()!, k = text(w);
    if (seen.has(k)) continue;
    seen.add(k);
    count.worlds++;
    if (w.d) { const x = wrong(w); if (x) return says(w, steps(how), x); }
    const go = (what: string, x: Partial<World>) => { todo.push({ w: { ...w, ...x }, how: [how, what] }); };
    const at = Math.max(w.m, 0), spend = (i: number): World["left"] => { const l = [...w.left] as World["left"]; l[i]--; return l; };
    const last = w.in.length ? w.in[w.in.length - 1].at : w.base, now = last[last.length - 1];
    // no side is kept: no conversation, and what was sent in the last one settled (all of it was passed)
    const none = w.m === -1 && !w.out.some((o) => !o.old);
    const moved = (q: Place): Partial<World> => {
      if (last.some((o) => o.e === q.e && o.un.join() === q.un.join())) return {};
      return w.in.length ? { in: w.in.map((i, j) => (j === w.in.length - 1 ? { ...i, at: [...i.at, q] } : i)) } : { base: [...w.base, q] };
    };
    // the component sends
    if (w.left[0]) for (let m = 0; m < c.mine; m++) {
      const t = c.to[at][m];
      if (t < 0) continue;
      const n = w.sent.length, more = (ps: Place[]) => ps.map((q) => ({ ...q, un: [...q.un, n] })), x = w.m === -1 || !w.own ? w.x + 1 : w.x;
      const to: World = { ...w, m: dead[t] ? -1 : t, sent: [...w.sent, m], out: [...w.out, { n, m, old: false, x }], base: more(w.base), in: w.in.map((i) => ({ ...i, at: more(i.at) })), left: spend(0), x, own: true };
      if (w.d) {
        let id = "";
        const { d, got } = on(w, (r) => { const a = r.receive("e", "adm", `T${name(m)}`, p.kind === "keyed" ? [KEY] : [], { id: `t${n}` }); id = a.sent[0]?.id ?? ""; return a; });
        if (got !== "received") return says(w, [...steps(how), `the component sends ${name(m)}`], `it is ${got}`);
        // (its number in the world is its id from now on)
        to.d = { ...d, inst: JSON.parse(JSON.stringify(d.inst).replaceAll(JSON.stringify(id), `"${n}"`)) };
      } else if (none) {
        if (!held(to, opening(m)!, n)) return says(to, [...steps(how), `the component opens with ${name(m)}`], "no configuration of the side is there");
      }
      todo.push({ w: to, how: [how, `!${name(m)}`] });
    }
    // its timeout: what it has in flight is discarded, and the peer is not told
    if (w.left[2] && w.m >= 0 && w.m === c.ends) go("the component's timeout", { ...(w.d ? fired(w) : {}), m: -1, out: w.out.map((o) => ({ ...o, old: true })), left: spend(2) });
    // the transport tells that one was taken
    if (w.d) for (const id of flight(w.d)) if (!now.un.includes(Number(id))) go(`${name(w.sent[Number(id)])} settles`, { d: on(w, (r) => { r.settle("e", "cli", id); return { outcome: "" }; }).d });
    // the peer passes a message: the oldest that is alive (or any, out of order), or any that was discarded
    for (const [j, o] of w.out.entries()) {
      if (!o.old && ordered && w.out.findIndex((y) => !y.old) !== j) continue;
      const out = w.out.filter((y) => y !== o), un = now.un.filter((n) => n !== o.n), e = next(now.e, o.m) ?? now.e;
      go(`the peer takes ${name(o.m)}`, { out, ...moved({ e, un }), ...(p.echo && !w.read.includes(o.x) ? { read: [...w.read, o.x].sort((a, b) => a - b) } : {}) });
      if (e !== now.e && (p.units || !now.e)) go(`the peer turns ${name(o.m)} away`, { out, ...moved({ e: now.e, un }) });
      if (w.left[4] && p.fault === "loss") go(`${name(o.m)} is lost`, { out, ...moved({ e: now.e, un }), left: spend(4) });
      if (w.left[4] && p.fault === "dup") go(`the peer takes ${name(o.m)}, which will come again`, { ...moved({ e, un: now.un }), left: spend(4) });
    }
    // the peer sends
    if (w.left[1]) for (let m = c.mine; m < c.mine + c.its; m++) {
      const e = next(now.e, m);
      if (e !== undefined) for (const x of p.echo && w.read.length ? w.read : [0]) go(`the peer sends ${name(m)}${p.echo ? ` for exchange ${x}` : ""}`, { in: [...w.in, { m, old: false, at: [{ e, un: now.un }], x }], left: spend(1) });
    }
    // its timeout: what it has on its way is discarded too, and the component is not told
    if (w.left[3] && now.e === c.late) {
      const x: World = { ...w, in: w.in.map((i) => ({ ...i, old: true })), left: spend(3) };
      const l = x.in.length ? x.in[x.in.length - 1].at : x.base, q = { e: 0, un: now.un };
      todo.push({ w: x.in.length ? { ...x, in: x.in.map((i, j) => (j === x.in.length - 1 ? { ...i, at: [...l, q] } : i)) } : { ...x, base: [...l, q] }, how: [how, "the peer's timeout"] });
    }
    // a message of the peer comes: the oldest that is alive (or any), or any that was discarded
    const comes = (m: number, x: Partial<World>, stale: boolean) => {
      const t = c.to[at][m], to: World = { ...w, ...x };
      if (w.left[4] && p.fault === "loss") todo.push({ w: { ...to, left: spend(4) }, how: [how, `${name(m)} is lost on its way`] });
      if (w.d) {
        const { d, got } = on(w, (r) => r.receive("e", "cli", name(m), [], { id: `p${w.left[1]}.${w.sent.length}.${count.worlds}`, ...(p.kind === "keyed" ? { key: KEY } : p.kind === "exchange" ? { key: stale ? "x-old" : undefined } : {}) } as never));
        const want = stale ? "discarded" : t < 0 ? "rejected/protocol" : "received";
        if (got !== want) return says(w, [...steps(how), `${name(m)} comes`], `it is ${got}, and not ${want}`);
        todo.push({ w: { ...to, d, ...(got === "received" ? { m: dead[t] ? -1 : t, ...(w.m === -1 ? { own: false } : {}) } : {}) }, how: [how, `${name(m)} comes, ${got}`] });
        return null;
      }
      // (not taken: outside the component's state, in a unit turned away, past `max`, or of another exchange)
      if (t < 0 || p.units || w.m === -1 || stale) todo.push({ w: to, how: [how, `${name(m)} comes, and is not taken`] });
      if (t < 0 || stale) return null;
      const open = w.m === -1 ? { own: false } : {};
      if (none) {
        const got = opening(m);
        if (!got) return says(to, [...steps(how), `${name(m)} opens`], "it makes no side");
        if (!held(to, got, w.sent.length)) return says(to, [...steps(how), `${name(m)} opens`], "no configuration of the side is there");
      }
      todo.push({ w: { ...to, ...open, m: dead[t] ? -1 : t }, how: [how, `?${name(m)}`] });
      return null;
    };
    for (const [j, i] of w.in.entries()) {
      if (!i.old && ordered && w.in.findIndex((y) => !y.old) !== j) continue;
      // what was sent before it and has not come was discarded, or is out of order
      const d = comes(i.m, { base: i.at, in: w.in.slice(j + 1), lost: [...w.lost, ...w.in.slice(0, j).map((y) => y.m)].sort() }, !!p.echo && w.m !== -1 && w.own && !!i.x && i.x !== w.x);
      if (d) return d;
    }
    for (const m of new Set(w.lost)) { const q = w.lost.indexOf(m), d = comes(m, { lost: w.lost.filter((_y, z) => z !== q) }, false); if (d) return d; }
  }
  return null;
}
export const shape = (c: Small) => c.to.flatMap((row, s) => row.flatMap((t, m) => (t < 0 ? [] : [`S${s} ${m < c.mine ? `!X${m}` : `?A${m - c.mine}`} S${t}`]))).join(", ") + (c.ends >= 0 ? `, a timeout of the component in S${c.ends}` : "") + (c.late >= 0 ? `, one of the peer in S${c.late}` : "");

/** Every contract with `states` states, `mine` messages of the component, `its` of the peer and at most `most` moves: each
 *  state reached from S0, one of the names of states and messages that say the same, a timeout at each state or none. */
export function* contracts(states: number, mine: number, its: number, most: number, timeouts: "each" | "component" | "none" = "each"): Generator<Small> {
  const kinds = mine + its, cells = states * kinds, to = Array.from({ length: states }, () => Array<number>(kinds).fill(-1));
  const perms = (n: number): number[][] => (n === 0 ? [[]] : perms(n - 1).flatMap((q) => [...Array(n).keys()].map((k) => [...q.slice(0, k), n - 1, ...q.slice(k)])));
  const cols = perms(mine).flatMap((a) => perms(its).map((b) => [...a, ...b.map((x) => x + mine)]));
  const same = [...Array(kinds).keys()];
  // the names of the states: in the order that S0 leads to them
  const order = (col: number[]): string | null => {
    const at = [0], num = new Map([[0, 0]]);
    let s = "";
    for (let k = 0; k < at.length; k++) for (const m of col) { const t = to[at[k]][m]; if (t >= 0 && !num.has(t)) { num.set(t, at.length); at.push(t); } s += t < 0 ? "." : num.get(t); }
    return at.length === states ? s : null;
  };
  const text = () => to.map((r) => r.map((t) => (t < 0 ? "." : t)).join("")).join("");
  function* fill(k: number, used: number): Generator<Small> {
    if (k === cells) {
      const own = text(), all = cols.map(order);
      if (!all.includes(own) || order(same) !== own || all.some((x) => x! < own)) return;
      for (let m = 0; m < kinds; m++) if (to.every((r) => r[m] < 0)) return;
      const c = { states, mine, its, to: to.map((r) => [...r]) }, live = to.flatMap((r, s) => (s && r.some((t) => t >= 0) ? [s] : []));
      const ends = timeouts === "none" ? [-1] : [-1, ...live], late = timeouts === "each" ? [-1, ...live] : [-1];
      for (const e of ends) for (const l of late) yield { ...c, ends: e, late: l };
      return;
    }
    yield* fill(k + 1, used);
    if (used < most) for (let t = 0; t < states; t++) { to[Math.floor(k / kinds)][k % kinds] = t; yield* fill(k + 1, used + 1); }
    to[Math.floor(k / kinds)][k % kinds] = -1;
  }
  yield* fill(0, 0);
}

/** `c` on port `p` as a program, whose component sends what `adm` tells it */
export function sources(c: Small, p: Port): [string, string] {
  const names = (m: number) => (m < c.mine ? `X${m}` : `A${m - c.mine}`), comp = p.provided ? "!" : "?", peer = p.provided ? "?" : "!", keyed = p.kind === "keyed", at = keyed ? "cli[k]" : "cli";
  const all = [...Array(c.mine + c.its).keys()], end = c.to.findIndex((_r, s) => final(c, s));
  const late = [...(c.ends >= 0 ? [`S${c.ends} after 1ms ${peer} Late -> ${end < 0 ? "E" : S(end)}`] : []), ...(c.late >= 0 ? [`S${c.late} after 1ms ${comp} Ate -> ${end < 0 ? "E" : S(end)}`] : [])];
  return [`type K = opaque
contract Cli { ${p.kind === "exchange" ? "key exchange" : "key k: K"}
  ${all.map((m) => `message ${names(m)}`).join("  ")}${c.ends >= 0 ? "  message Late" : ""}${c.late >= 0 ? "  message Ate" : ""}  queue 9
  protocol { initial S0  ${c.to.flatMap((r, s) => r.flatMap((t, m) => (t < 0 ? [] : [`S${s} ${m < c.mine ? comp : peer} ${names(m)} -> S${t}`]))).join("  ")}  ${late.join("  ")} } }
contract Adm { ${p.kind === "inst" ? "key k: K  " : ""}${all.slice(0, c.mine).map((m) => `message T${names(m)}${keyed ? "(k: K)" : ""}`).join("  ")}  queue 9  protocol { initial I ${all.slice(0, c.mine).map((m) => ` I ? T${names(m)} -> I`).join("")} } }
service V { ${p.provided ? "provides" : "requires"} cli: Cli${keyed ? " max 3" : ""}${p.dedup ? " dedup" : ""}  provides adm: Adm${p.fault ? `  faults { ${p.fault} 1 on cli }` : ""}${late.length ? "  time { timer lag 1ms }" : ""} }`,
  `component C for V${p.kind === "inst" ? " per one: K" : ""} {
${all.slice(0, c.mine).map((m) => `  on adm?T${names(m)}${keyed ? "(k)" : ""} { send ${at}!${names(m)} }`).join("\n")}
${all.slice(c.mine).map((m) => `  on ${at}?${names(m)} { }`).join("\n")}
${c.ends >= 0 ? `  on ${at}?Late { }` : ""}
}`];
}

/** every kind of port whose conversations end */
export const PORTS: Port[] = [
  { name: "keyed, required", kind: "keyed", provided: false }, { name: "keyed, provided", kind: "keyed", provided: true },
  { name: "an instance per key", kind: "inst", provided: true }, { name: "exchange, provided", kind: "exchange", provided: true },
  { name: "exchange, required", kind: "exchange", provided: false }, { name: "exchange, required, its id sent back", kind: "exchange", provided: false, echo: true },
  { name: "units, required", kind: "keyed", provided: false, units: true }, { name: "units, provided", kind: "keyed", provided: true, units: true },
  { name: "dedup", kind: "keyed", provided: true, dedup: true }, { name: "loss", kind: "keyed", provided: true, fault: "loss" },
  { name: "loss, units", kind: "keyed", provided: false, fault: "loss", units: true }, { name: "dup", kind: "keyed", provided: true, fault: "dup" },
  { name: "reorder", kind: "keyed", provided: true, fault: "reorder" },
];
/** those the runtime itself is played on: units need the durable runtime, and the faults a peer that has them */
export const PLAYED = PORTS.filter((p) => !p.units && !p.fault && !p.dedup);
/** Contracts in which one thing decides, by the name of what it shows, each with the steps it needs (`left`). Every one is
 *  played on every port, and a mutation of the runtime on the one it names */
const WRITTEN: Record<string, { c: Small; left: World["left"] }> = {
  "the component's message is discarded, and comes never, or after the next one": { left: [3, 2, 1, 1, 0],
    c: { states: 3, mine: 1, its: 1, to: [[1, -1], [-1, 2], [0, -1]], ends: 1, late: -1 } },
  "the component's messages are discarded, and one comes in a later exchange": { left: [3, 2, 2, 0, 0],
    c: { states: 3, mine: 2, its: 1, to: [[-1, 0, 1], [0, 2, -1], [2, -1, -1]], ends: 2, late: -1 } },
  "the peer's message is discarded, and one after it opens": { left: [3, 2, 1, 1, 0],
    c: { states: 3, mine: 1, its: 1, to: [[-1, 1], [0, 2], [-1, -1]], ends: 1, late: 1 } },
  "the peer's message is discarded, and is the one that opens": { left: [3, 2, 1, 1, 0],
    c: { states: 3, mine: 1, its: 2, to: [[-1, 1, 2], [-1, -1, 0], [0, -1, -1]], ends: 2, late: 1 } },
  "a reply names a closed exchange, and the peer has moved by it": { left: [3, 3, 2, 0, 0],
    c: { states: 5, mine: 1, its: 2, to: [[1, -1, -1], [-1, 2, 4], [-1, -1, 1], [1, -1, -1], [-1, -1, -1]], ends: -1, late: -1 } },
  "the peer's message is discarded in a conversation that goes on": { left: [2, 3, 0, 1, 0],
    c: { states: 7, mine: 2, its: 4, to: [[1, -1, -1, -1, 5, -1], [-1, -1, 2, -1, -1, 6], [-1, 3, -1, -1, -1, -1], [-1, -1, -1, 4, -1, -1], [-1, -1, -1, -1, -1, -1], [-1, -1, -1, -1, -1, 6], [-1, -1, -1, -1, -1, -1]], ends: -1, late: 4 } },
  "the peer comes to one state with a message discarded, and without": { left: [2, 3, 0, 1, 0],
    c: { states: 5, mine: 1, its: 2, to: [[1, -1, 3], [-1, 2, 3], [2, -1, -1], [-1, 4, -1], [4, -1, -1]], ends: -1, late: 2 } },
  "the peer comes to one place in the log with a message discarded, and without": { left: [2, 3, 0, 1, 0],
    c: { states: 8, mine: 2, its: 2, to: [[1, 7, -1, -1], [-1, 5, 2, 3], [-1, 2, -1, -1], [-1, 4, -1, -1], [-1, -1, 6, -1], [-1, -1, 2, 4], [6, -1, -1, -1], [-1, -1, -1, 4]], ends: -1, late: 2 } },
};
const [NEVER, LATER, OPENED, OPENS, NAMED, GOES_ON, ONE_STATE, ONE_PLACE] = Object.keys(WRITTEN);

type Edit = { from: string; to: string };
const START: Edit = { from: "const PEER_START_WORK = 120_000;", to: "const PEER_START_WORK = 1;" };
/** `real`: found with the runtime itself, not by the start alone */
export const MUTATIONS: { name: string; on: string; edits: Edit[]; real?: true }[] = [
  { name: "what a timeout discarded comes before the next message", on: NEVER, edits: [{ from: "add({ ...n, m: CLOSED, y: [], f: [], g: joined(g, joined([...new Set(y)].sort(), f)) });", to: "add({ ...n, m: CLOSED });" }] },
  { name: "what a timeout discarded never comes", on: LATER, edits: [{ from: "      for (const z of g) add({ ...n, e: this.peerTakes(i, e, z) });\n", to: "" }] },
  { name: "what a timeout discarded is not to come any more once a side is made", on: NEVER, edits: [{ from: "f: joined(was.f, joined(n.g, joined([...new Set(n.y)].sort(), n.f)))", to: "f: joined(was.f, joined([...new Set(n.y)].sort(), n.f))" }] },
  { name: "the peer tells one exchange from another", on: NEVER, edits: [{ from: "if (kind === \"plain\" || isRR(p)) return", to: "if (kind === \"plain\" || (kind === \"exchange\" && !p.provided) || isRR(p)) return" }] },
  { name: "a reply of a closed exchange is one that the component's state does not take", on: NAMED, edits: [{ from: "other || !mine.has(dm)", to: "!mine.has(dm)" }] },
  { name: "the peer's timeout discards nothing before a side is made", on: OPENED, edits: [{ from: "        if (drops.has(to)) add({ ...n, e: to, h: true, u: joined(u, [msg]) });\n", to: "" }] },
  { name: "what the peer's timeout discarded opens nothing", on: OPENS, edits: [{ from: "|| copies || again || drops.size > 0 ||", to: "|| copies || again ||" }] },
  { name: "the widest start has nothing that the peer's timeout discarded", on: OPENED, edits: [START, { from: "u: this.inOrder(i) && !this.peerDrops(i).size ? [] : [U_ANY]", to: "u: this.inOrder(i) ? [] : [U_ANY]" }] },
  { name: "a reply of a closed exchange moves nothing", on: NAMED, real: true, edits: [{ from: "      this.turnAway(inst, i, key, [{ msg, copy: false }]);\n      return { outcome: \"discarded\"", to: "      return { outcome: \"discarded\"" }] },
  { name: "the peer's timeout discards nothing once a side is made", on: GOES_ON, real: true, edits: [{ from: "const drops = run ? new Set<string>() : this.peerDrops(i),", to: "const drops = new Set<string>()," }] },
  { name: "what the peer's timeout discarded is forgotten where two configurations meet", on: ONE_STATE, real: true, edits: [{ from: "f: joined(was.f, c.f), u: joined(was.u, c.u) } : c);", to: "f: joined(was.f, c.f), u: was.u } : c);" }] },
  { name: "a configuration goes though it alone has what the peer's timeout discarded", on: ONE_PLACE, real: true, edits: [{ from: " || !c.u.every((m) => mayHaveSent(to, m)); });", to: "; });" }] },
];

interface Row { ports: Port[]; size: [number, number, number, number]; timeouts?: "each" | "component" | "none"; step: number; left: World["left"]; real?: true; written?: true }
/** what `npm test` plays: every contract of two states with one message each way (with a budget, units or `dedup`, one in `step`), and one in `step` of the larger ones */
const ROWS: Row[] = [
  { ports: PLAYED, size: [2, 1, 1, 4], step: 1, left: [2, 2, 1, 1, 0], written: true },
  { ports: PORTS.filter((p) => !PLAYED.includes(p)), size: [2, 1, 1, 4], step: 5, left: [2, 2, 1, 1, 1], written: true },
  { ports: PORTS, size: [3, 1, 1, 6], step: 1_009, left: [3, 2, 1, 1, 1] },
  { ports: PORTS, size: [4, 1, 1, 5], step: 9_001, left: [3, 2, 1, 1, 1] },
  { ports: PLAYED, size: [2, 1, 1, 4], step: 147, left: [2, 1, 1, 1, 0], real: true, written: true },
];
/** the enumeration behind section 3: hours on one core */
const WIDE: Row[] = [
  { ports: PORTS, size: [3, 1, 1, 6], step: 1, left: [3, 2, 1, 1, 1] },
  { ports: PORTS, size: [4, 1, 1, 4], step: 1, left: [3, 2, 1, 1, 1] },
  { ports: PORTS, size: [4, 2, 1, 4], step: 1, left: [3, 2, 1, 1, 1] },
  { ports: PORTS, size: [4, 1, 2, 4], step: 1, left: [3, 2, 1, 1, 1] },
  { ports: PORTS, size: [3, 2, 1, 4], step: 1, left: [3, 2, 1, 1, 1] },
  { ports: PORTS, size: [3, 1, 2, 4], step: 1, left: [3, 2, 1, 1, 1] },
  { ports: PLAYED, size: [2, 1, 1, 4], step: 1, left: [3, 2, 1, 1, 0], real: true },
  { ports: PLAYED, size: [3, 1, 1, 6], step: 41, left: [3, 2, 1, 1, 0], real: true },
  { ports: PORTS, size: [3, 1, 1, 6], timeouts: "component", step: 1, left: [3, 2, 2, 0, 0] },
  { ports: PORTS, size: [2, 2, 1, 6], step: 1, left: [3, 2, 2, 1, 1] },
  { ports: PORTS, size: [2, 1, 2, 6], step: 1, left: [2, 3, 1, 2, 1] },
  { ports: PORTS, size: [4, 1, 1, 5], step: 1, left: [3, 2, 1, 1, 1] },
];

export async function codeOf(tmp: string, n: string, edits: Edit[]): Promise<typeof Runtime> {
  const dir = path.join(tmp, n), file = path.join(dir, "runtime", "index.ts");
  fs.cpSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src"), dir, { recursive: true });
  let text = fs.readFileSync(file, "utf8");
  for (const e of edits) {
    if (text.split(e.from).length !== 2) throw new Error(`the text to replace, '${e.from}', occurs ${text.split(e.from).length - 1} times`);
    text = text.replace(e.from, () => e.to);
  }
  fs.writeFileSync(file, text);
  return ((await import(pathToFileURL(file).href)) as { Runtime: typeof Runtime }).Runtime;
}
let made = 0;
const programs = new Map<string, unknown>();
/** `c` on `p` with the runtime `R` itself; null too where the checker refuses the contract, which `count` has */
export async function playReal(tmp: string, R: typeof Runtime, c: Small, p: Port, left: World["left"], count: { worlds: number; checks: number; left?: number }): Promise<string | null> {
  const [svc, comp] = sources(c, p), k = `${svc}\n${comp}`;
  if (!programs.has(k)) {
    let gen: unknown = null;
    try { gen = await loadGenerated(load(svc, comp), tmp, `worlds-${++made}`); } catch { count.left = (count.left ?? 0) + 1; }
    programs.set(k, gen);
  }
  const gen = programs.get(k), clock = { now: 0 };
  if (!gen) return null;
  return explore(R, c, p, left, count, { rt: new R(gen as never, { output: () => {}, clock: () => clock.now, schedule: () => {}, instanceKey: () => KEY } as never), clock });
}

async function main(argv: string[]): Promise<number> {
  const mode = argv[0] ?? "", part = argv[1]?.split("/").map(Number);
  if (!["", "--wide", "--mutations"].includes(mode) || argv.length > (mode === "--wide" ? 2 : mode ? 1 : 0) || (part && !(part.length === 2 && part[0] >= 1 && part[0] <= part[1]))) { console.error("usage: tsx test/peer-worlds.ts [--wide [PART/PARTS] | --mutations]"); return 2; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-worlds-"));
  let bad = 0;
  try {
    if (mode === "--mutations") {
      for (const [n, mu] of MUTATIONS.entries()) {
        const t0 = performance.now(), R = await codeOf(tmp, `mutant-${n}`, mu.edits), count = { worlds: 0, checks: 0 };
        let why: string | null = null;
        const { c, left } = WRITTEN[mu.on];
        for (const p of mu.real ? PLAYED : PORTS) why ??= mu.real ? await playReal(tmp, R, c, p, left, count) : explore(R, c, p, left, count);
        if (!why) bad++;
        console.log(`  ${why ? "ok  " : "FAIL"} mutation '${mu.name}': ${why?.slice(0, 400) ?? "every world passes"} (~${Math.round((performance.now() - t0) / 1000)} s)`);
      }
      console.log(bad ? `\n${bad} FAILED` : "\nevery mutation fails a world");
      return bad ? 1 : 0;
    }
    // (with a bound at its smallest the sets are wider: nothing is taken for received that was not, there either)
    const codes: [string, typeof Runtime][] = [["", Runtime], ["the widest start", await codeOf(tmp, "widest", [START])],
      ["each side bounded at once", await codeOf(tmp, "bounded", [{ from: "const PEER_PLACES_MAX = 8_192;", to: "const PEER_PLACES_MAX = 1;" }])],
      ["no settled message kept", await codeOf(tmp, "kept", [{ from: "const PEER_KEEP = 64;", to: "const PEER_KEEP = 0;" }])]];
    const total = { worlds: 0, checks: 0, contracts: 0 };
    let turn = 0;
    for (const row of mode ? WIDE : ROWS) for (const p of row.ports) {
      const t0 = performance.now(), count = { worlds: 0, checks: 0, left: 0 };
      let k = 0, n = 0, first: string | null = null;
      for (const { c, left } of row.written ? Object.values(WRITTEN) : []) for (const [name, R] of row.real ? [codes[0], ...codes.slice(1).filter((_x, k) => k === row.ports.indexOf(p))] : codes.slice(0, 2)) { n++; const d = row.real ? await playReal(tmp, R, c, p, left, count) : explore(R, c, p, left, count); if (d) { bad++; first ??= `${name && `${name}: `}${d}`; } }
      for (const c of contracts(...row.size, row.timeouts)) {
        if (k++ % row.step || (part && turn++ % part[1] !== part[0] - 1)) continue;
        n++;
        const d = row.real ? await playReal(tmp, Runtime, c, p, row.left, count) : explore(Runtime, c, p, row.left, count);
        if (d) { bad++; first ??= d; }
      }
      total.worlds += count.worlds; total.checks += count.checks; total.contracts += n;
      if (first || mode) console.log(`  ${first ? "FAIL" : "ok  "} ${p.name}, ${row.size.slice(0, 3).join(" ")}${row.real ? ", the runtime itself" : ""}: ${n} contracts, ${count.left} left out, ${count.worlds} worlds, ${count.checks} sides compared (~${Math.round((performance.now() - t0) / 1000)} s)${first ? `\n       ${first}` : ""}`);
      if (count.left > n / 2) { bad++; console.log(`  FAIL ${p.name}: ${count.left} of ${n} contracts make no program`); }
    }
    console.log(`${bad ? `\n${bad} FAILED` : "\nevery peer is where the runtime holds that it may be"}: ${total.contracts} contracts, ${total.worlds} worlds, ${total.checks} sides compared`);
    return bad ? 1 : 0;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
