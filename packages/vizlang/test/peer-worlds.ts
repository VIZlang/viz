// What the peer of a queue can be, by enumeration (docs/design/durable-l0.md, section 3, "Where no side is kept", and
// 6.7, rule 6). The runtime keeps a set of the places where its peer may be, and a receipt is implied only where every
// one of them passed the message. This test has a second definition of that set, written apart from the runtime: a
// component and a peer that keep a contract, and a network between them which holds each message for any time. The network
// keeps the order of what is alive. What a contract timeout discarded, at either end, and what a sender gave up within a
// `loss` budget, may still come at any time, after newer messages too, or never. With a `dup` budget a message may come
// twice, with `reorder` in any order. A broker delivers its last message again at any time, or the one the component took
// last (one that reads a log again: any), until it takes an `Ack` of it or, with `dead_letter N`, has sent it N times. While it has a message it sends no other. A redelivery is a message on the network as any other, and moves the broker where its state
// sends it. Every state of that world is visited, for every contract of a size, over the rules of the runtime alone or
// over the runtime itself, with a component made for the contract. Asked at each step:
//   - the place of the peer is in the set the runtime computed (`peerStarts` where no side is kept);
//   - what the runtime takes for received was taken, or turned away, by the peer;
//   - the runtime takes what its contract has it take: nothing waits, and nothing is a violation;
//   - a message that comes in a unit does what it does alone.
//   tsx test/peer-worlds.ts               (the contracts of the size that `npm test` plays)
//   tsx test/peer-worlds.ts --wide        (larger ones; `--wide 1/5` a fifth of them, `--wide 1/5 18` from the 18th row on: the rows out of order)
//   tsx test/peer-worlds.ts --seed N [PORT]   (the contract by chance of the seed N, with the runtime itself, on the port of that name, else on each)
//   tsx test/peer-worlds.ts --mutations   (the runtime with each defect: each must fail)
import type { LedgerData } from "../src/runtime/broker.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { LangError } from "../src/lang/ast.js";
import { Runtime } from "../src/runtime/index.js";

/** a contract: `to[s][m]`, the state that message `m` leads to from `s` (-1: none); the first `mine` messages are the
 *  component's; `ends`: the state with a contract timeout at the component, `late`: with one at the peer (-1: none); `opens`: the
 *  handler of the first sends the component's first message in its step; `queue`: the messages in flight it allows */
export interface Small { states: number; mine: number; its: number; to: number[][]; ends: number; late: number; opens?: true; queue?: number }
/** the port: what the runtime reads of it. `echo`: a peer with one state
 *  for all its exchanges, that sends back the id of one of which it read a message. `broker`: the peer is one, whose
 *  component's first message is `Ack` and the second `Nack`, and which delivers again the message it
 *  sent last or the one the component took last (`any`: any), until it has the `Ack` of it; `bare`: its messages come without ids.
 *  `none`: its contract keeps no order.
 *  `dated`: every message has a date, which may be outside its window where it comes */
export interface Port { name: string; kind: "keyed" | "inst" | "exchange" | "plain"; provided: boolean; faults?: ("loss" | "dup" | "reorder")[]; dedup?: boolean; echo?: boolean; broker?: { redeliver: true; deadLetter?: number; any?: true }; bare?: true; dated?: true; none?: true }
interface Conf { e: string; p: number[]; f: string[]; u: string[] }
interface Side { log: { n: number; m: string; id?: string }[]; n: number; cfg: Conf[]; w?: number; rd?: { m: string; id?: string } }
interface Inst { state: { cv: { k: string; o: number; mv: string; ev: string; ci: unknown[]; co: { m: string }[]; last: null }[][]; ik: string }; inflight: Map<string, string[]>; peer: Map<string, Side> }
interface Inner {
  peerStarts(i: number): Conf[]; peerSent(inst: Inst, qk: string, i: number, m: string, id: string): Side; peerClosure(i: number, log: Side["log"], from: Conf[]): Conf[];
  lazyReceipt(inst: Inst, s: Inst["state"], i: number, key: string | undefined, head: { m: string; a: unknown[] }, refused: boolean, id?: string): { qk: string; cut: number[]; side: Side } | "defer" | null;
}

/** a message of the component on its way: `n`, `old` once a timeout discarded it or its transport gave it up, `x` the
 *  exchange it belongs to, `of` the message that an `Ack` or a `Nack` is for, and `nth` its delivery; `ref`: the record of `dedup` gave the message `n` again (f9-redelivery-proof.md, rule 12), and this is the
 *  runtime's name of that one, `n~k` */
interface Out { n: number; m: number; old: boolean; x: number; of?: string; nth?: number; ref?: string }
/** a place of the peer: its state, and the messages it had not passed there (`un`, their numbers) */
interface Place { e: number; un: number[] }
/** a message of the peer on its way, and the places of the peer from its send to the next one. `re`: a broker delivered it
 *  again; `still`: and its state did not send it, so nothing moved */
interface In { m: number; old: boolean; at: Place[]; x: number; id: string; re?: true; still?: true; /** a broker's count of its sends of it */ nth?: number }
/** one of its messages that may still come: discarded, given up, or the network's copy of one that came */
type Stray = Pick<In, "m" | "id" | "re" | "x" | "nth"> & { old?: boolean };
type Due = Stray & { last: boolean };
/** `m`: the component's state (-1: no conversation); `base`: the places since the last message that came; `lost`: what an
 *  older send than that left on the way; `sent`: the kinds of the component's messages by number; the budgets */
/** `x`: the last exchange with an id, which the component's first message in it makes; `own`: the open one has it;
 *  `copies`: what the network may bring a second time; `up`: the messages that the component's transport gave up, and has
 *  not told yet, `gone` all of them; `took`: the message the component took last in its conversation; `due`: those that a broker may deliver
 *  again, `last` the one it sent last: each until it takes its `Ack` */
interface World { m: number; out: Out[]; in: In[]; base: Place[]; lost: Stray[]; copies: Stray[]; sent: number[]; d?: Data; left: [number, number, number, number, number]; x: number; own: boolean; read: number[]; up: number[]; gone: number[]; took?: string; /** the count of that delivery */ tookN?: number; due: Due[]; }

/** the steps to a world, the last first */
type Path = [Path, string] | null;
const steps = (p: Path): string[] => { const l: string[] = []; for (let q = p; q; q = q[0]) l.unshift(q[1]); return l; };

/** an instance of the runtime, as it is stored; `now`, the clock */
interface Data { inst: { state: { mv: string[]; cv: { k?: unknown; o: number; mv: string; co: { m: string }[] }[][] }; seen: [string, number][][]; peer: [string, Side][]; inflight: [string, string[]][]; due: [string, { at: number; generation: number; port: string; msg: string; key?: string }][]; exch: (string | null)[]; broker?: LedgerData } | null; now: number }
/** the runtime itself, with a component that sends what its port `adm` tells it: each step of the world is made on it */
export interface Real { rt: Runtime; clock: { now: number } }

/** the number of the message that the runtime calls `id` */
const nof = (id: string) => Number(id.split("~")[0]);
const KEY = "#a", QK = `0|"#a"`;
const S = (e: number) => `S${e}`;
const named = (c: Small, p: Port, m: number) => (m >= c.mine ? `A${m - c.mine}` : p.broker && m === 0 ? "Ack" : p.broker && m === 1 ? "Nack" : `X${m}`);
/** whether `m`, which leads to `t`, is the last answer to a broker: it asks for no room (`Semantics.sendConv`) */
const closes = (c: Small, p: Port, m: number, t: number) => !!p.broker && m < Math.min(2, c.mine) && c.to[t].slice(0, c.mine).every((x) => x < 0);
/** whether the list `all` of a configuration has the messages `ms`: a name is any number of them, and one after \u0005 one, or as many as the number before it says */
export const holds = (all: string[], ms: string[]) => all[0] === "\u0002" || ms.every((m) => all.includes(m) || Number(/^\u0005(?:(\d+)\u0005)?(.*)$/.exec(all.find((x) => x[0] === "\u0005" && x.endsWith(`\u0005${m}`)) ?? "")?.slice(1).map((x, k) => (k ? 0 : x ?? 1))[0] ?? 0) >= ms.filter((x) => x === m).length);
/** the runtime's private functions over a contract that is not compiled: they read the port and nothing else */
export function innerOf(R: typeof Runtime, c: Small, p: Port): Inner {
  const names = (m: number) => named(c, p, m), comp = p.provided ? "!" : "?", peer = p.provided ? "?" : "!";
  const contract = {
    name: "Cli", queue: 3, initial: "S0", ...(p.none ? { orderNone: true } : {}), messages: new Map([...Array(c.mine + c.its).keys()].map((m) => [names(m), { name: names(m), fields: p.dated ? [{ name: "d", type: { k: "date" } }] : [] }])),
    trans: new Map(c.to.map((row, s) => [S(s), new Map(row.flatMap((t, m) => (t < 0 ? [] : [[(m < c.mine ? comp : peer) + names(m), S(t)] as const])))])),
    timeouts: new Map([...(c.ends >= 0 ? [[c.ends, peer]] as const : []), ...(c.late >= 0 ? [[c.late, comp]] as const : [])].reduce((all, [s, d]) => all.set(S(s), [...(all.get(S(s)) ?? []), { d: 1, dm: `${d}Late`, to: S(c.states - 1) }]), new Map<string, unknown[]>())),
    ...(p.kind === "exchange" ? { exchange: true } : p.kind === "plain" ? {} : { key: { name: "k" } }),
  };
  const rt = Object.create(R.prototype) as Record<string, unknown>;
  Object.assign(rt, {
    sem: { ports: [{ name: "cli", provided: p.provided, contract, max: 1, ...(p.dedup ? { dedup: true } : {}) }], kind: [p.kind], faults: (p.faults ?? []).map((kind) => ({ kind, n: 1, ports: [0] })),
      max: () => 1, cap: () => 2, convIndex: (s: Inst["state"], i: number) => (s.cv[i].length ? 0 : -1) },
    starts: [], pumps: new Map(), opts: {}, noted: new Map(), ageFn: () => null,
  });
  Object.defineProperty(rt, "service", { value: p.broker ? { broker: { cli: p.broker } } : {} });
  return rt as unknown as Inner;
}
const final = (c: Small, s: number) => c.to[s].every((t) => t < 0) && s !== c.ends && s !== c.late;
const LIMITS: World["left"] = [4, 3, 2, 2, 1];

/** Visits every state of the world of `c` on port `p`; what is wrong, or null. `left`: how many messages the component and
 *  the peer send, the timeouts of each, and the faults */
export interface Count { worlds: number; checks: number; left?: number; full?: number; tight?: number; fits?: number; early?: number; how?: string }
/** `walks`: not every world, but those of so many walks from the start, each step one of the possible ones by chance */
export function explore(R: typeof Runtime, c: Small, p: Port, left = LIMITS, count: Count = { worlds: 0, checks: 0 }, real?: Real, walks?: { n: number; next: (n: number) => number }): string | null {
  // (the runtime follows runs there, whose room is that of a run of the model: durable-l0.md, 6.7, rule 2)
  const follows = !p.none && !p.faults?.some((f) => f !== "loss");
  const rt = innerOf(R, c, p), dead = c.to.map((_x, s) => final(c, s)), can = (f: "loss" | "dup" | "reorder") => !!p.faults?.includes(f) || (f === "reorder" && !!p.none), ordered = !can("reorder");
  const name = (m: number) => named(c, p, m);
  const next = (s: number, m: number) => { const t = c.to[s][m]; return t < 0 ? undefined : t && dead[t] && p.kind !== "plain" ? 0 : t; };
  // (a port without conversations has one state for good)
  const plain = p.kind === "plain", ended = (t: number) => (dead[t] && !plain ? -1 : t);
  const start: World = { m: plain ? 0 : -1, out: [], in: [], base: [{ e: 0, un: [] }], lost: [], copies: [], sent: [], left, x: 0, own: false, read: [], up: [], gone: [], due: [] };
  const seen = new Set<string>(), todo: { w: World; how: Path }[] = [{ w: start, how: null }];
  const sideOf = (d: Data) => d.inst?.peer.find(([k]) => k.startsWith("0|"))?.[1], flight = (d: Data) => d.inst?.inflight.find(([k]) => k.startsWith("0|"))?.[1] ?? [];
  const stored = (w: World, num: (n: number) => string, same: (id: string) => number) => {
    const s = sideOf(w.d!), from = s ? w.sent.length - s.n : 0;
    // (what the ledger of a broker's port says of its messages; not the numbers of the steps, nor the breaches told)
    const b = w.d!.inst?.broker, id = (x: { id?: string }) => (x.id === undefined ? "" : same(x.id)), over = (l: [string, { how: string; d: number }][]) => l.map(([k, x]) => [same((JSON.parse(k.slice(k.indexOf("|") + 1)) as [string])[0]), x.how, x.d]);
    const brokers = b && [b.kept.map(([, k]) => [id(k), k.d, k.s, k.first?.outcome]), b.ans.map(([, a]) => [id(a), a.d, a.ack, a.off !== undefined, b.kept.some(([, k]) => k.e === a.e)]), over(b.done), over(b.dead), b.kept.map(([, k]) => (k as { upto?: string[] }).upto?.map((x) => num(nof(x)))), (b as { past?: [string, string[]][] }).past?.map(([, l]) => l.map((x) => num(nof(x)))), b.work.map(([, a]) => [id(a), a.d, b.kept.some(([, k]) => k.e === a.e)]),
      [...w.d!.inst!.state.cv[0], ...b.rest.map(([, c]) => c)].map((c) => { const { nk, gu, rd, co } = c as { nk?: number; gu?: 1; rd?: { m: string }; co?: { g?: 1 }[] }; return [nk, gu, rd?.m, co?.map((m) => m.g)]; })];
    return JSON.stringify([brokers, flight(w.d!).map((x) => `${num(nof(x))}${x.includes("~") ? "c" : ""}`), s && [s.log.map((x) => [num(from + x.n - 1), x.id === undefined, (x as { skip?: boolean }).skip]), s.w !== undefined, s.rd && [s.rd.m, s.rd.id !== undefined && same(s.rd.id)], [s.cfg, (s as { fol?: Conf[] }).fol].map((l) => l?.map((q) => [q.e, q.p.length, q.f, q.u]))]]);
  };
  /** the same worlds with other numbers are one */
  const text = (w: World) => {
    const ids = new Map<string, number>(), same = (id: string) => { if (!p.broker && !p.dedup) return 0; if (!ids.has(id)) ids.set(id, ids.size); return ids.get(id)!; };
    const strays = (l: Stray[]) => l.map((i) => `${i.m}${i.re ? "r" : ""}${i.old === false ? "a" : ""}${same(i.id)}${i.nth && p.broker?.deadLetter !== undefined ? `#${i.nth}` : ""}`).sort();
    const at = new Map<number, number>(), num = (n: number) => { if (!at.has(n)) at.set(n, at.size); return `${at.get(n)}:${w.sent[n]}`; };
    const places = (ps: Place[]) => ps.map((q) => `${q.e}(${q.un.map(num)})`).join();
    return `${w.d ? stored(w, num, same) : ""}${w.m}|${w.took === undefined || !p.broker ? "" : `${same(w.took)}${w.tookN! >= (p.broker.deadLetter ?? Infinity) ? "!" : ""}`}|${w.due.map((i) => `${strays([i])}${i.last ? "l" : ""}`)}|${w.d && p.dedup ? w.d.inst?.seen[0].map(([id]) => same(id)) : ""}|${w.up.map(num)}|${w.gone.filter((n) => w.base.some((q) => q.un.includes(n)) || w.in.some((i) => i.at.some((q) => q.un.includes(n)))).map(num)}|${strays(w.copies)}|${w.out.map((o) => `${num(o.n)}${o.ref ? (flight(w.d!).includes(o.ref) ? "c" : "C") : ""}${o.old ? "-" : ""}${p.echo ? w.x - o.x : ""}${o.of === undefined ? "" : `a${same(o.of)}`}`)}|${places(w.base)}|${w.in.map((i) => `${i.m}${i.nth && p.broker?.deadLetter !== undefined ? `#${i.nth}` : ""}${i.old ? "-" : ""}${i.re ? "r" : ""}${i.still ? "s" : ""}${same(i.id)}${p.echo ? (i.x ? w.x - i.x : "none") : ""}[${places(i.at)}]`)}|${strays(w.lost)}|${w.left}|${p.echo ? `${w.m !== -1 && w.own}${w.read.map((x) => w.x - x)}` : ""}`;
  };
  /** the places from which the next message that comes is explained: after each send that a timeout discarded and that has
   *  not come, the peer went on. So it did after a redelivery that moved nothing: it asks for no place, and the runtime
   *  keeps every one when it comes, so the next send that moves the broker is the one to explain */
  const places = (w: World): { at: Place; u: number[] }[] => {
    // (a message that a broker delivered again needs no place of its own: the first is one)
    const kinds = (l: Stray[]) => l.flatMap((i) => (i.re ? [] : [i.m])), u = kinds(w.lost), got = w.base.map((at) => ({ at, u: [...u] }));
    for (const i of w.in) { if (!i.old && !i.still) break; u.push(...kinds([i])); got.push(...i.at.map((at) => ({ at, u: [...u] }))); }
    return got;
  };
  /** whether a place of the peer in `w` is one of `side`, whose log has the messages from number `from` on */
  const held = (w: World, { log, all }: Reach, from: number): boolean => {
    count.checks++;
    // (one that was given up is in the log as passed, and may still come)
    const old = new Set(w.gone);
    return places(w).some(({ at, u }) => all.some((q) => {
      const passed = (n: number) => { const x = log.find((y) => from + y.n - 1 === n); return !x || (old.has(n) && q.p.includes(x.n)); };
      return q.e === S(at.e) && log.every((x) => { const n = from + x.n - 1; return q.p.includes(x.n) ? !at.un.includes(n) || old.has(n) : at.un.includes(n); })
        && holds(q.f, at.un.filter(passed).map((n) => name(w.sent[n]))) && holds(q.u, u.map(name));
    }));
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
        const got = rt.lazyReceipt(inst(), s, 0, p.kind === "keyed" ? KEY : undefined, { m: name(m), a: [] }, false, "s");
        opens.set(m, got && got !== "defer" ? reach(got.side) : null);
      }
    }
    return opens.get(m)!;
  };
  const says = (w: World, how: string[], what: string) => `${p.name}, ${shape(c)}: ${how.join(", ")}: ${what}; the peer is at ${places(w).map(({ at }) => `S${at.e}${at.un.length ? ` without ${at.un.map((n) => name(w.sent[n]))}` : ""}`).join(" or ")}, and the start is ${rt.peerStarts(0).map((q) => `${q.e}{${q.f}}{${q.u}}`).join(" ")}`;
  /** the step `act` on the runtime from the instance of `w`: what it answers, and the instance after it */
  /** the runtime reads what it sends by its place in the state's queue, so the queue and the ids in flight are the same messages in the same order */
  const unlike = (inst: NonNullable<Data["inst"]>, sent: number[]): string | null => {
    const ids = new Map(inst.inflight), i = 0;
    for (const x of inst.state.cv?.[i] ?? []) {
      const at = [...ids.keys()].find((q) => q.startsWith(`${i}|`) && (p.kind !== "keyed" || q === `${i}|${JSON.stringify(x.k)}`)), held = at === undefined ? [] : ids.get(at)!;
      if (held.length !== x.co.length || held.some((id, k) => name(sent[nof(id)]) !== x.co[k].m)) return `a state whose queue is ${x.co.map((m) => m.m).join() || "empty"}, with ${held.join() || "nothing"} in flight`;
    }
    return null;
  };
  const on = (w: World, act: (rt: Runtime) => { outcome: string; reason?: string; replayed?: true; violation?: { kind: string }; sent?: { id: string; ref?: string }[] }, at = w.d!.now): { d: Data; got: string; sent: { id: string; ref?: string }[] } => {
    const { rt: r, clock } = real!, all = r as unknown as { instances: Map<string, unknown>; importInstance(e: string, d: unknown): void; exportInstance(e: string): Data["inst"] };
    all.instances.clear();
    clock.now = at;
    if (w.d!.inst) all.importInstance("e", structuredClone(w.d!.inst));
    const a = act(r);
    return { d: { inst: structuredClone(all.exportInstance("e")), now: at }, got: a.violation ? `violation ${a.violation.kind}` : `${a.outcome}${a.reason ? `/${a.reason}` : ""}${a.replayed ? ", as before" : ""}`, sent: a.sent ?? [] };
  };
  /** what is wrong with the runtime's instance in `w` */
  const wrong = (w: World): string | null => {
    const apart = w.d!.inst && unlike(w.d!.inst, w.sent);
    if (apart) return apart;
    const side = sideOf(w.d!), ids = new Set(flight(w.d!)), last = w.in.length ? w.in[w.in.length - 1].at : w.base, un = last[last.length - 1].un;
    const lost = w.out.find((o) => !o.old && !o.ref && un.includes(o.n) && !ids.has(`${o.n}`));
    if (lost) return `${name(w.sent[lost.n])} is settled, and the peer has not passed it`;
    if (!side) return null;
    return held(w, { log: side.log.filter((x) => side.w === undefined || x.n > side.w), all: rt.peerClosure(0, side.log.filter((x) => side.w === undefined || x.n > side.w), side.cfg) }, w.sent.length - side.n) ? null : `no configuration of the side is there: ${JSON.stringify(side)}`;
  };
  /** the component's state that the runtime has */
  const state = (d: Data): number => { if (plain) return Number(d.inst?.state.mv[0].slice(1) ?? 0); const v = d.inst?.state.cv[0][0]; return v && v.o === 1 ? Number(v.mv.slice(1)) : -1; };
  /** the data `d`, in which the message `id` has its number in the world, `n`, for its id, and a new exchange its own, `x` */
  const numbered = (d: Data, id: string, n: number | string, x: number): Data => {
    const inst = JSON.parse(JSON.stringify(d.inst).replaceAll(JSON.stringify(id), `"${n}"`)) as NonNullable<Data["inst"]>, it = inst.exch[0];
    if (it !== null && !/^x\d+$/.test(it)) inst.exch[0] = `x${x}`;
    return { ...d, inst };
  };
  const fired = (w: World): Partial<World> => {
    const t = w.d!.inst!.due.map(([, x]) => x).find((x) => x.msg === "Late")!;
    let id = "";
    const { d, got } = on(w, (r) => { const a = r.timeout("e", t.port, t.msg, t.generation, t.key); id = a.sent[0]?.id ?? ""; return a; }, t.at);
    if (got !== "received") throw new Error(`the timeout is ${got}`);
    return { d: c.opens ? numbered(d, id, w.sent.length, w.x + 1) : d };
  };
  const day = p.dated ? ["2027-01-03"] : [];
  if (real) start.d = { inst: null, now: p.dated ? Date.UTC(2027, 0, 3) : 1000 };
  for (let n = walks?.n ?? 0; todo.length;) {
    const { w, how } = walks ? todo[walks.next(todo.length)] : todo.pop()!;
    if (walks) {
      todo.length = 0;
      // (the next walk starts where this one can go no further)
      if (how === null && n-- === 0) break;
    } else {
      const k = text(w);
      if (seen.has(k)) continue;
      seen.add(k);
    }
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
    // `w` after the component's message `m`, the runtime aside
    const sends = (w: World, m: number): World => {
      const n = w.sent.length, more = (ps: Place[]) => ps.map((q) => ({ ...q, un: [...q.un, n] })), x = w.m === -1 || !w.own ? w.x + 1 : w.x, m1 = ended(c.to[Math.max(w.m, 0)][m]), left = [...w.left] as World["left"];
      left[0]--;
      return { ...w, m: m1, sent: [...w.sent, m], out: [...w.out, { n, m, old: false, x, ...(p.broker && (m < 2 || w.took !== undefined) ? { of: w.took, nth: w.tookN } : {}) }], base: more(w.base), in: w.in.map((i) => ({ ...i, at: more(i.at) })), left, x, own: true, ...(m1 < 0 ? { took: undefined } : {}) };
    };
    // the component sends
    if (w.left[0]) for (let m = 0; m < c.mine; m++) {
      const t = c.to[at][m];
      if (t < 0) continue;
      const n = w.sent.length, to = sends(w, m);
      if (w.d) {
        let id = "";
        const { d, got } = on(w, (r) => { const a = r.receive("e", "adm", `T${name(m)}`, [...(p.kind === "keyed" ? [KEY] : []), ...day], { id: `t${n}` }); id = a.sent[0]?.id ?? ""; return a; });
        // the messages that the peer has not passed: with `queue` of them there is no room, whatever has settled
        const held = w.out.filter((o) => !o.old && !o.ref && now.un.includes(o.n)).length, room = c.queue === undefined || held < c.queue || closes(c, p, m, t);
        if (c.queue !== undefined && !room && got === "received") { count.early = (count.early ?? 0) + 1; if (!follows) return says(w, [...steps(how), `the component sends ${name(m)}`], `it is taken with ${held} messages that the peer has not taken, and the queue is ${c.queue}`); }
        // (F9': of a broker the step waits for the settlement of what is on its way: f9-redelivery-proof.md, 9.4, "The room". It is refused only
        // where nothing is on its way, and then one message always has room)
        const waits = !!p.broker;
        if (waits && (got === "violation queue_full" || (got === "deferred/receipt" && !flight(w.d).length))) return says(w, [...steps(how), `the component sends ${name(m)}`], `it is ${got}, with ${flight(w.d).length} messages on their way`);
        if (c.queue !== undefined && got === (waits ? "deferred/receipt" : "violation queue_full")) { if (room) { count.tight = (count.tight ?? 0) + 1; count.how ??= `${shape(c)}: ${[...steps(how), `!${name(m)}`].join(", ")}`; } else count.full = (count.full ?? 0) + 1; continue; }
        if (c.queue !== undefined && room) count.fits = (count.fits ?? 0) + 1;
        if (got !== "received") return says(w, [...steps(how), `the component sends ${name(m)}`], `it is ${got}`);
        // (its number in the world is its id from now on)
        to.d = numbered(d, id, n, to.x);
        to.m = state(to.d);
        if (to.m === -1) to.took = undefined;
      } else if (none) {
        if (!held(to, opening(m)!, n)) return says(to, [...steps(how), `the component opens with ${name(m)}`], "no configuration of the side is there");
      }
      todo.push({ w: to, how: [how, `!${name(m)}`] });
      // (the last `Nack` of a message ends the conversation wherever it leads)
      if (!w.d && p.broker?.deadLetter !== undefined && m === 1) todo.push({ w: { ...to, m: -1, took: undefined }, how: [how, `!${name(m)}, the last`] });
    }
    // its timeout: what it has in flight is discarded, and the peer is not told
    if (w.left[2] && w.m >= 0 && w.m === c.ends && (!c.opens || w.left[0])) {
      const x: World = { ...w, ...(w.d ? fired(w) : {}), m: -1, took: undefined, up: [], out: w.out.map((o) => ({ ...o, old: true })), left: spend(2) };
      todo.push({ w: c.opens ? sends(x, 0) : x, how: [how, c.opens ? `the component's timeout, whose handler opens with ${name(0)}` : "the component's timeout"] });
    }
    // the model's peer starts again once the conversation is over and nothing is in its queues, a message that a newer one overtook
    // included; what was discarded is in none
    if (w.m === -1 && now.e && !w.out.some((o) => !o.old) && ![...w.in, ...w.lost].some((i) => i.old === false)) go("the peer starts again", moved({ e: 0, un: now.un }));
    // the transport tells that one was taken
    const settled = (id: string, how: "taken" | "lost"): Data => on(w, (r) => { r.settle("e", "cli", id, how); return { outcome: "" }; }).d;
    if (w.d) for (const id of flight(w.d)) {
      const n = nof(id), what = name(w.sent[n]);
      // (one that the record gave again is on its way by itself)
      if (id.includes("~")) { if (!w.out.some((o) => o.ref === id)) go(`the ${what} that was given again settles`, { d: settled(id, "taken") }); continue; }
      if (w.up.includes(n)) { go(`${what} settles as lost`, { d: settled(id, "lost"), up: w.up.filter((x) => x !== n) }); continue; }
      if (!now.un.includes(n)) go(`${what} settles`, { d: settled(id, "taken") });
      // its transport gives it up, though the peer may have taken it (no answer came)
      if (w.left[4] && can("loss") && !now.un.includes(n)) go(`the transport gives ${what} up, which the peer took`, { up: [...w.up, n], left: spend(4) });
    }
    // the peer passes a message: the oldest that is alive (or any, out of order), or any that was discarded or given up
    for (const [j, o] of w.out.entries()) {
      if (!o.old && ordered && w.out.findIndex((y) => !y.old) !== j) continue;
      // (one that the record gave again is the same answer: where it comes first, the other is the copy)
      const out = w.out.filter((y) => y !== o).map((y) => (o.ref && y.n === o.n ? { ...y, old: true } : y)), un = now.un.filter((n) => n !== o.n);
      // what ends a message at the broker: its `Ack`, in any state, and the `Nack` of its last delivery. After an `Ack` that its state does not have,
      // and after the last `Nack`, the broker is where it starts. An answer to a message that is over there says nothing
      const about = o.of !== undefined && p.broker, over = about && !w.due.some((i) => i.id === o.of), last = about && !over && o.m === 1 && o.nth! >= (p.broker!.deadLetter ?? Infinity);
      const acked = about && !over && (o.m === 0 || last) ? { due: w.due.filter((i) => i.id !== o.of) } : {}, e = over ? now.e : last ? 0 : next(now.e, o.m) ?? (about && o.m === 0 ? 0 : now.e);
      go(`the peer takes ${name(o.m)}`, { out, ...acked, ...moved({ e, un }), ...(p.echo && !w.read.includes(o.x) ? { read: [...w.read, o.x].sort((a, b) => a - b) } : {}) });
      // (a broker turns no answer to a message away: its `Ack` ends the message in any state, and it does not send again what it says that it took)
      if (!about && e !== now.e && (p.dated || (!now.e && !plain))) go(`the peer turns ${name(o.m)} away`, { out, ...moved({ e: now.e, un }) });
      if (w.left[4] && can("loss") && !o.old) go(`the transport gives ${name(o.m)} up`, { gone: [...w.gone, o.n], out: w.out.map((y) => (y === o ? { ...o, old: true } : y)), ...(w.d && flight(w.d).includes(`${o.n}`) ? { up: [...w.up, o.n] } : {}), left: spend(4) });
      if (w.left[4] && can("dup")) go(`the peer takes ${name(o.m)}, which will come again`, { out: w.out.map((y) => (y === o ? { ...o, old: true } : y)), ...acked, ...moved({ e, un }), left: spend(4) });
    }
    // the peer sends
    if (w.left[1]) for (let m = c.mine; m < c.mine + c.its; m++) {
      const e = next(now.e, m);
      // (while it has a message it sends no other of the key; one that reads a log does)
      if (e !== undefined && !(p.broker && !p.broker.any && w.due.length)) for (const x of p.echo && w.read.length ? w.read : [0]) go(`the peer sends ${name(m)}${p.echo ? ` for exchange ${x}` : ""}`, { in: [...w.in, { m, old: false, at: [{ e, un: now.un }], x, id: `s${w.sent.length}.${w.left}`, ...(p.broker ? { nth: 1 } : {}) }], ...(p.broker ? { due: [...w.due.filter((i) => p.broker!.any || i.id === w.took).map((i) => ({ ...i, last: false })), { m, id: `s${w.sent.length}.${w.left}`, x: 0, last: true, nth: 1 }] } : {}), left: spend(1) });
    }
    // a broker delivers one of these again, while it has not taken the `Ack` of it. That is a send, where its state has it. (Not while an `Ack` that the record gave again is on its way to it: that one comes in time, by A11 of f9-redelivery-proof.md)
    if (w.left[1]) for (const { last: _l, ...sent } of w.due) if (sent.nth! < (p.broker?.deadLetter ?? Infinity) && !w.out.some((o) => o.ref && !o.old && o.of === sent.id)) { const i = { ...sent, nth: sent.nth! + 1 }, e = next(now.e, i.m); go(`the broker delivers ${name(i.m)} again`, { in: [...w.in, { ...i, old: false, at: [{ e: e ?? now.e, un: now.un }], re: true, ...(e === undefined ? { still: true } : {}) }], due: w.due.map((y) => (y.id === i.id ? { ...y, nth: i.nth } : y)), left: spend(1) }); }
    if (w.left[4] && can("loss")) for (const i of w.in) if (!i.old) go(`the peer's transport gives ${name(i.m)} up`, { in: w.in.map((y) => (y === i ? { ...i, old: true } : y)), left: spend(4) });
    // its timeout: what it has on its way is discarded too, and the component is not told
    if (w.left[3] && now.e === c.late) {
      const x: World = { ...w, in: w.in.map((i) => ({ ...i, old: true })), left: spend(3) };
      const l = x.in.length ? x.in[x.in.length - 1].at : x.base, q = { e: 0, un: now.un };
      todo.push({ w: x.in.length ? { ...x, in: x.in.map((i, j) => (j === x.in.length - 1 ? { ...i, at: [...l, q] } : i)) } : { ...x, base: [...l, q] }, how: [how, "the peer's timeout"] });
    }
    const kept = (took: string | undefined, tookN?: number) => ({ took, tookN, due: w.due.filter((i) => p.broker?.any || i.last || i.id === took) });
    // whether it names an exchange that is closed
    const stale = (i: Stray) => !!p.echo && w.m !== -1 && w.own && !!i.x && i.x !== w.x;
    // a message of the peer comes: the oldest that is alive (or any), or any that was discarded
    const comes = (i: Stray, x: Partial<World>, closed: boolean) => {
      const { m } = i, t = c.to[at][m], to: World = { ...w, ...x };
      if (w.left[4] && can("dup") && !w.copies.includes(i)) todo.push({ w: { ...w, copies: [...w.copies, i], left: spend(4) }, how: [how, `the network copies ${name(m)}`] });
      if (w.d) {
        const opts = { ...(p.bare ? {} : { id: i.id }), ...(p.broker && !p.bare && !p.broker.any ? { delivery: i.nth } : {}), ...(p.kind === "keyed" ? { key: KEY } : p.kind === "exchange" ? { key: p.echo && i.x ? `x${i.x}` : undefined } : {}) };
        // (what the record gives again has a name of the runtime's own: here it is that of its message, with a count)
        const given: Out[] = [], says1 = (x: ReturnType<typeof on>) => {
          given.length = 0;
          for (const { id, ref } of x.sent) if (ref) {
            const n = nof(id), used = new Set([...flight(w.d!), ...w.out.map((o) => o.ref)]);
            let k = 1;
            while (used.has(`${n}~${k}`)) k++;
            x.d = numbered(x.d, ref, `${n}~${k}`, w.x);
            given.push({ n, m: w.sent[n], old: false, x: w.x, of: i.id, nth: i.nth, ref: `${n}~${k}` });
          }
          return x;
        };
        const { d, got } = says1(on(w, (r) => r.receive("e", "cli", name(m), day, opts as never)));
        // (a message of a unit is taken, or not, as one that comes alone, and leaves the same instance)
        const u = says1(on(w, (r) => r.receive("e", "cli", name(m), day, { ...opts, unit: true } as never)));
        if (u.got !== got || JSON.stringify(u.d) !== JSON.stringify(d)) return says(w, [...steps(how), `${name(m)} comes in a unit`], `it is ${u.got}, and not what it is alone, ${got}`);
        // F9': of a broker, a message whose `Ack` it took (its settlement says so, or the next message of the key) comes no more, but with a copy of the network; and the next one waits for the
        // settlement of an `Ack` that says how the last one ended (also of one that a timeout of the component took off)
        if (p.broker && got === "ignored/acknowledged" && !can("dup") && [...w.d.inst!.broker!.done, ...w.d.inst!.broker!.dead.filter(([, x]) => x.how === "presumed")].some(([k]) => k.includes(JSON.stringify(i.id)))) { todo.push({ w: { ...to, d }, how: [how, `${name(m)} comes, and the broker took its Ack`] }); return null; }
        // (nor does a send with a count that is not greater than the last make a step)
        if (p.broker && !p.bare && got.endsWith(", as before") && !can("dup")) { todo.push({ w: { ...to, d }, how: [how, `${name(m)} comes, sent before the last one`] }); return null; }
        if (p.broker && got === "deferred/acknowledgement" && w.sent.some((x, n) => x === 0 && (flight(w.d!).some((y) => nof(y) === n) || w.d!.inst!.broker!.ans.some(([k, a]) => nof(k) === n && a.off !== undefined)))) return null;
        const want = closed || (!p.provided && w.copies.length > to.copies.length) ? "discarded" : t < 0 ? "rejected/protocol" : "received";
        if (got !== want && !(p.dedup && got === "replayed")) return says(w, [...steps(how), `${name(m)} comes`], `it is ${got}, and not ${want}`);
        todo.push({ w: { ...to, d, m: state(d), out: [...w.out, ...given], ...(got === "received" ? { ...kept(state(d) === -1 ? undefined : i.id, i.nth), ...(w.m === -1 ? { own: false } : {}) } : {}) }, how: [how, `${name(m)} comes, ${got}`] });
        // (on a port with `dedup` the peer sends it again until it is answered: this one is answered from the record)
        if (w.left[4] && p.dedup && !can("dup") && got === "received") { const l = todo[todo.length - 1]; todo.push({ w: { ...l.w, copies: [...w.copies, i], left: spend(4) }, how: [l.how, `the peer sends ${name(m)} again`] }); }
        // its date is outside its window
        if (p.dated) {
          const { d, got } = on(w, (r) => r.receive("e", "cli", name(m), ["2027-02-01"], { id: i.id, key: KEY }));
          if (!got.startsWith("rejected")) return says(w, [...steps(how), `${name(m)} comes with a date outside its window`], `it is ${got}`);
          todo.push({ w: { ...to, d }, how: [how, `${name(m)} comes with a date outside its window`] });
        }
        return null;
      }
      // (not taken: outside the component's state, past `max`, of another exchange, or with a date outside its window)
      if (t < 0 || p.dated || w.m === -1 || closed) todo.push({ w: to, how: [how, `${name(m)} comes, and is not taken`] });
      if (t < 0 || closed) return null;
      const open = w.m === -1 ? { own: false } : {};
      if (none) {
        const got = opening(m);
        if (!got) return says(to, [...steps(how), `${name(m)} opens`], "it makes no side");
        if (!held(to, got, w.sent.length)) return says(to, [...steps(how), `${name(m)} opens`], "no configuration of the side is there");
      }
      todo.push({ w: { ...to, ...open, m: ended(t), ...kept(ended(t) < 0 ? undefined : i.id, i.nth) }, how: [how, `?${name(m)}`] });
      return null;
    };
    for (const [j, i] of w.in.entries()) {
      if (!i.old && ordered && w.in.findIndex((y) => !y.old) !== j) continue;
      // what was sent before it and has not come was discarded, given up, or is out of order
      const d = comes(i, { base: i.at, in: w.in.slice(j + 1), lost: [...w.lost, ...w.in.slice(0, j)] }, stale(i));
      if (d) return d;
    }
    for (const [j, i] of w.lost.entries()) { const d = comes(i, { lost: w.lost.filter((_y, z) => z !== j) }, stale(i)); if (d) return d; }
    for (const [j, i] of w.copies.entries()) {
      // (of two copies that are alike the one that comes first is the message)
      if (w.in.some((y) => y.id === i.id) || w.lost.some((y) => y.id === i.id)) continue;
      const d = comes(i, { copies: w.copies.filter((_y, z) => z !== j) }, stale(i)); if (d) return d; }
    if (walks && !todo.length) todo.push({ w: start, how: null });
  }
  return null;
}
export const shape = (c: Small) => c.to.flatMap((row, s) => row.flatMap((t, m) => (t < 0 ? [] : [`S${s} ${m < c.mine ? `!X${m}` : `?A${m - c.mine}`} S${t}`]))).join(", ") + (c.ends >= 0 ? `, a timeout of the component in S${c.ends}` : "") + (c.opens ? ", whose handler opens again" : "") + (c.late >= 0 ? `, one of the peer in S${c.late}` : "");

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

/** a number below `n`, by chance: the same ones for the same `seed` */
export function chance(seed: number): (n: number) => number {
  let a = Math.imul(seed, 0x9e3779b1) >>> 0;
  return (n) => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) % n; };
}
/** a contract larger than those of `contracts`, by chance: up to five states, up to three messages of each end, a queue of up to
 *  three; with `timeouts` most have one, at the component, at the peer or at both */
export function random(next: (n: number) => number, timeouts = false): Small {
  const states = 2 + next(4), mine = 1 + next(3), its = 1 + next(3), dense = 2 + next(3);
  const to = Array.from({ length: states }, () => Array.from({ length: mine + its }, () => (next(dense) ? -1 : next(states))));
  // (each state leads on: to the next one, or back to the first; but of half of them the last one ends the conversation)
  for (const [e, row] of to.entries()) if (row.every((t) => t < 0)) row[next(row.length)] = (e + 1) % states;
  if (next(2)) to[states - 1].fill(-1);
  const live = to.flatMap((row, e) => (e && row.some((t) => t >= 0) ? [e] : [])), at = () => (timeouts && live.length && next(2) ? live[next(live.length)] : -1);
  return { states, mine, its, to, ends: at(), late: at(), queue: 1 + next(3) };
}

/** `c` on port `p` as a program, whose component sends what `adm` tells it */
export function sources(c: Small, p: Port): [string, string] {
  const names = (m: number) => named(c, p, m), comp = p.provided ? "!" : "?", peer = p.provided ? "?" : "!", keyed = p.kind === "keyed", at = keyed ? "cli[k]" : "cli";
  const all = [...Array(c.mine + c.its).keys()], end = c.to.findIndex((_r, s) => final(c, s));
  const late = [...(c.ends >= 0 ? [`S${c.ends} after 1ms ${peer} Late -> ${end < 0 ? "E" : S(end)}`] : []), ...(c.late >= 0 ? [`S${c.late} after 1ms ${comp} Ate -> ${end < 0 ? "E" : S(end)}`] : [])];
  // (a component has no date of its own to send: `adm` gives it one)
  const given = [...(keyed ? ["k: K"] : []), ...(p.dated ? ["d: Day"] : [])], got = [...(keyed ? ["k"] : []), ...(p.dated ? ["d"] : [])], d = p.dated ? "(d)" : "";
  return [`type K = opaque${p.dated ? "\ntype Day = date 1d in @2027-01-01 .. @2028-01-01 zone +00:00" : ""}
contract Cli { ${p.kind === "exchange" ? "key exchange" : p.kind === "plain" ? "" : "key k: K"}
  ${all.map((m) => `message ${names(m)}${p.dated ? m < c.mine ? "(d: Day)" : "(d: Day[0..1])" : ""}`).join("  ")}${c.ends >= 0 ? "  message Late" : ""}${c.late >= 0 ? "  message Ate" : ""}  queue ${c.queue ?? 9}${p.none ? "  order none" : ""}
  protocol { initial S0  ${c.to.flatMap((r, s) => r.flatMap((t, m) => (t < 0 ? [] : [`S${s} ${m < c.mine ? comp : peer} ${names(m)} -> S${t}`]))).join("  ")}  ${late.join("  ")} } }
contract Adm { ${p.kind === "inst" ? "key k: K  " : ""}${all.slice(0, c.mine).map((m) => `message T${names(m)}${given.length ? `(${given.join()})` : ""}`).join("  ")}  queue 9  protocol { initial I ${all.slice(0, c.mine).map((m) => ` I ? T${names(m)} -> I`).join("")} } }
service V { ${p.provided ? "provides" : "requires"} cli: Cli${keyed ? " max 3" : ""}${p.dedup ? " dedup" : ""}  provides adm: Adm${p.faults || p.broker ? `  faults { ${[...(p.faults ?? []).map((f) => `${f} 1 on cli`), ...(p.broker ? ["redeliver on cli"] : []), ...(p.broker?.deadLetter !== undefined ? [`dead_letter ${p.broker.deadLetter} on cli`] : [])].join(", ")} }` : ""}${late.length ? "  time { timer lag 1ms }" : ""} }`,
  `component C for V${p.kind === "inst" ? " per one: K" : ""} {
${all.slice(0, c.mine).map((m) => `  on adm?T${names(m)}${got.length ? `(${got.join()})` : ""} { send ${at}!${names(m)}${d} }`).join("\n")}
${all.slice(c.mine).map((m) => `  on ${at}?${names(m)}${d} { }`).join("\n")}
${c.ends >= 0 ? `  on ${at}?Late { ${c.opens ? `send ${at}!${names(0)}` : ""} }` : ""}
}`];
}

/** every kind of port whose conversations end */
export const PORTS: Port[] = [
  { name: "keyed, required", kind: "keyed", provided: false }, { name: "keyed, provided", kind: "keyed", provided: true },
  { name: "an instance per key", kind: "inst", provided: true }, { name: "exchange, provided", kind: "exchange", provided: true },
  { name: "exchange, required", kind: "exchange", provided: false }, { name: "exchange, required, its id sent back", kind: "exchange", provided: false, echo: true },
  { name: "dedup", kind: "keyed", provided: true, dedup: true }, { name: "loss", kind: "keyed", provided: true, faults: ["loss"] },
  { name: "loss, required", kind: "keyed", provided: false, faults: ["loss"] }, { name: "dup", kind: "keyed", provided: true, faults: ["dup"] },
  { name: "reorder", kind: "keyed", provided: true, faults: ["reorder"] },
  { name: "dates", kind: "keyed", provided: true, dated: true }, { name: "dates, required", kind: "keyed", provided: false, dated: true },
  { name: "loss, dedup", kind: "keyed", provided: true, faults: ["loss"], dedup: true }, { name: "dup, dedup", kind: "keyed", provided: true, faults: ["dup"], dedup: true },
  { name: "loss, dup", kind: "keyed", provided: true, faults: ["loss", "dup"] }, { name: "loss, reorder", kind: "keyed", provided: true, faults: ["loss", "reorder"] },
  { name: "loss, dup, reorder, dedup", kind: "keyed", provided: true, faults: ["loss", "dup", "reorder"], dedup: true },
  { name: "loss, an instance per key", kind: "inst", provided: true, faults: ["loss"] }, { name: "loss, reorder, an instance per key", kind: "inst", provided: true, faults: ["loss", "reorder"] },
  { name: "loss, exchange, required", kind: "exchange", provided: false, faults: ["loss"] }, { name: "loss, dup, exchange, provided", kind: "exchange", provided: true, faults: ["loss", "dup"] },
  { name: "broker", kind: "keyed", provided: true, broker: { redeliver: true } }, { name: "broker, no ids", kind: "keyed", provided: true, broker: { redeliver: true }, bare: true },
  { name: "broker, dead letter", kind: "keyed", provided: true, broker: { redeliver: true, deadLetter: 2 } }, { name: "broker, dedup", kind: "keyed", provided: true, broker: { redeliver: true }, dedup: true }, { name: "a log read again, dedup", kind: "keyed", provided: true, broker: { redeliver: true, any: true }, dedup: true },
  { name: "broker, an instance per key", kind: "inst", provided: true, broker: { redeliver: true } },
  { name: "broker, loss", kind: "keyed", provided: true, broker: { redeliver: true }, faults: ["loss"] }, { name: "broker, dup", kind: "keyed", provided: true, broker: { redeliver: true }, faults: ["dup"] },
  { name: "broker, reorder", kind: "keyed", provided: true, broker: { redeliver: true }, faults: ["reorder"] },
  { name: "broker, loss, dead letter", kind: "keyed", provided: true, broker: { redeliver: true, deadLetter: 2 }, faults: ["loss"] },
  { name: "broker, dup, dead letter, an instance per key", kind: "inst", provided: true, broker: { redeliver: true, deadLetter: 2 }, faults: ["dup"] },
  { name: "broker, order none", kind: "keyed", provided: true, broker: { redeliver: true }, none: true },
];
/** the plain ones; on the others (budgets, records, a broker) the runtime itself has many more worlds. */
export const PLAYED = PORTS.filter((p) => !p.dated && !p.faults && !p.dedup && !p.broker);
const OTHERS = PORTS.filter((p) => !PLAYED.includes(p)), REAL = OTHERS.filter((p) => p.broker?.deadLetter === undefined), BROKERS = PORTS.filter((p) => p.broker), LETTERS = PORTS.filter((p) => p.broker?.deadLetter !== undefined);
/** those with two of these things at once */
const BOTH = REAL.filter((p) => p.none || (p.faults && (p.faults.length > 1 || p.dedup || p.broker || p.kind !== "keyed")));
/** ports whose one conversation never ends: nothing came before a side there */
const PLAIN: Port[] = [{ name: "plain", kind: "plain", provided: true }, { name: "plain, loss", kind: "plain", provided: true, faults: ["loss"] }, { name: "plain, required", kind: "plain", provided: false }];
/** the ports whose queues are out of order, or have copies, where the room is what every configuration shows (L0-F23): each kind,
 *  with a `queue` that is soon full, and the runtime takes a step of the component only where the peer passed enough */
const ROOM: Port[] = [
  { name: "plain, reorder", kind: "plain", provided: true, faults: ["reorder"] }, { name: "plain, reorder, required", kind: "plain", provided: false, faults: ["reorder"] },
  { name: "plain, reorder, dedup", kind: "plain", provided: true, faults: ["reorder"], dedup: true }, { name: "plain, loss, reorder", kind: "plain", provided: true, faults: ["loss", "reorder"] },
  { name: "reorder, required", kind: "keyed", provided: false, faults: ["reorder"] }, { name: "reorder, dedup", kind: "keyed", provided: true, faults: ["reorder"], dedup: true },
  { name: "plain, dup", kind: "plain", provided: true, faults: ["dup"] }, { name: "plain, dup, required", kind: "plain", provided: false, faults: ["dup"] },
  ...PORTS.filter((p) => ["reorder", "dup", "loss, reorder", "broker, reorder", "broker, dup", "broker, order none"].includes(p.name)),
];
export const EVERY = [...new Set([...PORTS, ...PLAIN, ...ROOM])];
/** Contracts in which one thing decides, by the name of what it shows, each with the steps it needs (`left`). One is
 *  played on the port it names (`on`), or on every one, and a mutation of the runtime on the contract it names */
const WRITTEN: Record<string, { c: Small; left: World["left"]; on?: string }> = {
  "the component's message is discarded, and comes never, or after the next one": { left: [3, 2, 1, 1, 0],
    c: { states: 3, mine: 1, its: 1, to: [[1, -1], [-1, 2], [0, -1]], ends: 1, late: -1 } },
  "the component's messages are discarded, and one comes in a later exchange": { left: [2, 4, 1, 0, 0],
    c: { states: 8, mine: 2, its: 3, to: [[-1, -1, 1, -1, 3], [2, -1, -1, -1, -1], [-1, -1, -1, -1, -1], [4, 7, -1, -1, -1], [-1, -1, -1, 5, -1], [-1, -1, 6, -1, -1], [-1, 7, -1, -1, -1], [-1, -1, -1, -1, -1]], ends: 2, late: -1 } },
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
  "the handler of a timeout opens the conversation again": { left: [4, 2, 1, 0, 0],
    c: { states: 3, mine: 1, its: 1, to: [[1, -1], [-1, 2], [0, -1]], ends: 1, late: -1, opens: true, queue: 2 } },
  "the peer starts again with a discarded message on its way": { left: [2, 3, 1, 0, 0],
    c: { states: 3, mine: 1, its: 2, to: [[-1, 1, -1], [2, -1, -1], [-1, -1, 1]], ends: 2, late: -1 } },
  "the peer sends without what the component sent": { left: [1, 2, 0, 0, 0],
    c: { states: 2, mine: 1, its: 1, to: [[0, 1], [1, 1]], ends: -1, late: -1 } },
  "a message is outside its window, and the component goes on without it": { left: [2, 4, 0, 0, 0], on: "dates",
    c: { states: 6, mine: 1, its: 2, to: [[1, 5, -1], [-1, 2, 3], [-1, -1, 4], [-1, -1, -1], [-1, 3, -1], [3, -1, -1]], ends: -1, late: -1 } },
  "a broker delivers again after a timeout of the component": { left: [2, 3, 1, 0, 0], on: "broker",
    c: { states: 2, mine: 1, its: 1, to: [[-1, 1], [1, -1]], ends: 1, late: -1 } },
  "a redelivery crosses the answer": { left: [1, 3, 0, 0, 0], on: "broker",
    c: { states: 3, mine: 2, its: 1, to: [[-1, -1, 1], [2, 2, -1], [-1, -1, 1]], ends: -1, late: -1 } },
  "a redelivery that the broker's timeout discarded comes after a later message": { left: [2, 3, 0, 1, 0], on: "broker",
    c: { states: 3, mine: 2, its: 1, to: [[-1, -1, 1], [2, 2, -1], [-1, -1, 1]], ends: -1, late: 2 } },
  "a log is read again from before the message that the component took last": { left: [1, 4, 0, 0, 0], on: "a log read again, dedup",
    c: { states: 3, mine: 1, its: 2, to: [[-1, -1, 1], [0, 2, -1], [0, -1, 0]], ends: -1, late: -1 } },
  "a log sends the next message before it has the Ack of the last one": { left: [1, 2, 0, 1, 0], on: "a log read again, dedup",
    c: { states: 3, mine: 1, its: 1, to: [[-1, 1], [2, -1], [-1, -1]], ends: -1, late: 1 } },
  "a log goes on by another message, and sends the next one before it has the Ack of the last": { left: [2, 2, 0, 0, 0], on: "a log read again, dedup",
    c: { states: 3, mine: 2, its: 1, to: [[-1, 1, 2], [-1, -1, 2], [1, 1, -1]], ends: -1, late: -1 } },
  "a log sends a message again whose Ack a timeout of the component took off": { left: [2, 3, 1, 0, 0], on: "a log read again, dedup",
    c: { states: 3, mine: 1, its: 1, to: [[-1, 1], [2, -1], [-1, 1]], ends: 2, late: 2 } },
  "a log takes an Ack of an older message, and then one that its state does not have": { left: [2, 3, 1, 0, 0], on: "a log read again, dedup",
    c: { states: 3, mine: 1, its: 2, to: [[-1, 1, 1], [2, -1, -1], [-1, -1, 1]], ends: 2, late: -1 } },
  "a log sends a message again that was turned away before": { left: [2, 4, 0, 0, 0], on: "a log read again, dedup",
    c: { states: 3, mine: 1, its: 2, to: [[0, 1, 2], [-1, -1, -1], [1, -1, -1]], ends: -1, late: -1, queue: 1 } },
  "the broker takes the last Nack, which leads to another state than the start, and may send that message no more": { left: [2, 3, 0, 0, 0], on: "broker, dead letter",
    c: { states: 3, mine: 2, its: 1, to: [[-1, -1, 1], [-1, 2, -1], [1, -1, -1]], ends: -1, late: -1 } },
  // (no conversation ends here, so the broker is never at the start again, whose places would hold what this shows)
  "an answer that is stale does not move the broker, and one of a later message does": { left: [4, 3, 0, 0, 0], on: "broker",
    c: { states: 13, mine: 4, its: 3, to: [[-1, -1, -1, -1, 1, -1, -1], [2, -1, -1, -1, -1, -1, -1], [-1, -1, 3, -1, -1, 4, -1], [-1, -1, -1, -1, -1, 5, -1], [6, -1, 7, -1, -1, -1, -1], [9, -1, -1, -1, -1, -1, -1], [-1, -1, -1, -1, -1, -1, 11], [8, -1, -1, -1, -1, -1, -1], [-1, -1, -1, 8, -1, -1, -1], [-1, -1, -1, 10, -1, -1, -1], [-1, -1, -1, -1, -1, -1, 11], [12, -1, -1, 11, -1, -1, -1], [-1, 12, -1, 12, -1, -1, -1]], ends: -1, late: -1 } },
  "the handler of a timeout opens the conversation with a broker again": { left: [4, 2, 1, 0, 0], on: "broker",
    c: { states: 3, mine: 1, its: 1, to: [[1, -1], [-1, 2], [0, -1]], ends: 1, late: -1, opens: true, queue: 2 } },
  "an answer behind an `Ack` settles with it, and the broker did not move by it": { left: [3, 2, 0, 0, 0], on: "broker",
    c: { states: 9, mine: 3, its: 2, to: [[-1, -1, -1, 1, -1], [2, -1, -1, -1, -1], [3, -1, -1, 1, 8], [-1, -1, 4, -1, -1], [-1, -1, -1, 5, -1], [6, -1, -1, -1, -1], [-1, -1, 7, -1, -1], [-1, -1, -1, -1, 8], [8, 8, -1, -1, -1]], ends: -1, late: -1 } },
  "the component's timeout takes off what has not settled": { left: [1, 1, 1, 0, 0], on: "broker",
    c: { states: 2, mine: 1, its: 1, to: [[1, -1], [-1, 0]], ends: 1, late: -1 } },
  "a copy comes whose record is gone": { left: [1, 2, 0, 0, 2], on: "dedup",
    c: { states: 4, mine: 1, its: 1, to: [[-1, 1], [-1, 2], [3, -1], [-1, 1]], ends: -1, late: -1 } },
  "the component's message is given up, and comes after the next one": { left: [2, 2, 0, 0, 1], on: "loss",
    c: { states: 2, mine: 1, its: 1, to: [[0, 1], [0, -1]], ends: -1, late: -1 } },
  "a message settles as lost, which the peer took": { left: [1, 2, 0, 0, 1], on: "loss",
    c: { states: 2, mine: 1, its: 1, to: [[-1, 1], [0, 1]], ends: -1, late: -1 } },
  "the peer's message is given up, and opens a conversation later": { left: [1, 2, 0, 0, 1], on: "loss",
    c: { states: 2, mine: 1, its: 1, to: [[-1, 1], [0, -1]], ends: -1, late: -1 } },
  "the peer's message is given up, and the conversation ends before it comes": { left: [2, 4, 0, 0, 1], on: "loss",
    c: { states: 5, mine: 1, its: 2, to: [[-1, 1, 3], [-1, -1, 2], [4, -1, -1], [4, -1, -1], [-1, -1, -1]], ends: -1, late: -1 } },
};
const [NEVER, LATER, OPENED, OPENS, NAMED, GOES_ON, ONE_STATE, ONE_PLACE, REOPENED, ANEW, AHEAD, DATED, AFTER, CROSSES, AGAIN, _READ_AGAIN, LOG_ENDS, LOG_GOES_ON, LOG_AGAIN, LOG_ACKS, LOG_AWAY, LAST_NACK, STALE, _REOPENED_THERE, BEHIND, TAKEN_OFF, NO_RECORD, GIVEN_UP, SETTLED_LOST, OPENS_LATE, ITS_OWN] = Object.keys(WRITTEN);
const writtenOn = (p: Port) => Object.values(WRITTEN).filter((x) => x.on === undefined || x.on === p.name);

type Edit = { from: string; to: string; file?: "broker" };
/** the ledger of a broker's port keeps no message that is over: a send of one, which makes no step while it is kept, comes as a new one. (By its count it is no first
 *  send, so L3 of f9-redelivery-proof.md, 9.4, does not take it for a sign that the broker took the `Ack` of the message that is held) */
const NONE_OVER: Edit[] = [{ from: "export const OVER_KEEP = 256;", to: "export const OVER_KEEP = 0;", file: "broker" }];
const ONCE_MORE: Edit = { from: "      if (n.m === CLOSED && !n.h && !y.length && !f.length) add({ ...n, e: ct.initial, ...(queued ? { u: [] } : {}) });\n", to: "" };
const START: Edit = { from: "const PEER_START_WORK = 120_000;", to: "const PEER_START_WORK = 1;" };
/** `real`: found with the runtime itself, not by the start alone */
/** a receipt of all that is in flight, whatever the places of the peer, on the ports `where` says */
const settles = (what: string, port: string, where: string, on = AHEAD) => ({ name: `every message in flight is taken for received, ${what}`, on, port, real: true as const,
  edits: [{ from: "x.id !== undefined && cs.every((c) => hasPassed(c, x.n)))", to: `x.id !== undefined && (${where} || cs.every((c) => hasPassed(c, x.n))))` },
    { from: "!cs.some((c) => has(c.f, co[x].m))", to: `(${where} || !cs.some((c) => has(c.f, co[x].m)))` }] });
/** `given`: a bound of the runtime at its smallest, with which the world alone passes; `walk`: found by the walks through the contract that `random` makes of this seed, on `port` */
export const MUTATIONS: { name: string; on: string; port?: string; given?: Edit[]; edits: Edit[]; real?: true; walk?: number }[] = [
  ...([
    ["out of order there is the room of the explanation that passed the most", 10, "plain, reorder", { from: "passed = Math.min(...(cs.length ? cs : [null]).map((c) => [...held]", to: "passed = Math.max(...(cs.length ? cs : [null]).map((c) => [...held]" }],
    ["what a broker sends out of order shows that it took the first `Ack` on its way", 1637, "broker, reorder", { from: "    if (!this.inOrder(i)) return [];\n    const L", to: "    const L" }],
    ["what a broker sends out of order shows what it passed", 10001, "broker, reorder", { from: "    if (!this.inOrder(i)) return [];\n    const L", to: "    const L" }, { from: "ids?.length && this.showsRoom(i)) kept.upto", to: "ids?.length) kept.upto" }],
    ["a count stops at the bound", 2, "plain, reorder", { from: "n < most ? n + 1 : Infinity", to: "Math.min(n + 1, most)" }],
    ["the take of one is the take of all of its kind", 10, "plain, reorder", { from: "setTo(l, m, n - 1)", to: "setTo(l, m, 0)" }],
    ["a list holds another of a larger count", 4, "plain, reorder", { from: " >= countIn(x)); };", to: " > 0); };" }],
    ["a configuration stands for one with more on its way to the component", 10, "plain, reorder", { from: "if (j !== k && covers(o.f, f) && covers(o.u, u)) return;", to: "if (j !== k && covers(o.f, f)) return;" }],
    ["a configuration stands for one with more to take", 27, "plain, reorder", { from: "if (j !== k && covers(o.f, f) && covers(o.u, u)) return;", to: "if (j !== k && covers(o.u, u)) return;" }],
    ["a new configuration puts out one with more on its way to the component", 4015, "plain, reorder", { from: "if (j !== k && covers(f, o.f) && covers(u, o.u))", to: "if (j !== k && covers(f, o.f))" }],
    ["a new configuration puts out one with more to take", 4, "plain, reorder", { from: "if (j !== k && covers(f, o.f) && covers(u, o.u))", to: "if (j !== k && covers(u, o.u))" }],
    ["a peer that starts again has nothing on its way, within a `loss` budget", 13, "loss, reorder", { from: "const queued = !loss && ", to: "const queued = " }],
    ["what was sent is counted once", 2, "plain, reorder", { from: ": free ? { ...c, f: this.peerMore(i)(c.f, x.m) } : c));", to: ": free ? { ...c, f: joined(c.f, [once(x.m)]) } : c));" }],
    ["what was sent is not to come", 2, "plain, reorder", { from: ": free ? { ...c, f: this.peerMore(i)(c.f, x.m) } : c));", to: ": c));" }],
    ["one configuration is enough for a receipt out of order", 10, "plain, reorder", { from: "!cs.some((c) => has(c.f, co[x].m))", to: "!cs.every((c) => has(c.f, co[x].m))" }],
    ["any number of a kind is taken for none", 10, "plain, reorder", { from: "c ? all - times(c.f, m) : 0", to: "c ? c.f.includes(m) ? all : all - times(c.f, m) : 0" }],
    ["what settled as lost within a `loss` budget is not to come", 2, "plain, loss, reorder", { from: "was.cfg.map(without(some)), fol", to: "was.cfg.map((c) => (how === \"lost\" ? { ...c, f: less(c.f, q[k].m) } : c)), fol" }],
    // (a bound that is soon passed, so that the widening is reached)
    ["widened, what is on its way to the peer is forgotten", 2, "plain, reorder", { from: "const PEER_CONF_MAX = 256;", to: "const PEER_CONF_MAX = 1;" }, { from: "wide > 1 ? all : joined([], c.f.map(nameOf))", to: "[]" }],
    ["widened to each kind, what is on its way to the component is forgotten", 133, "plain, reorder", { from: "const PEER_CONF_MAX = 256;", to: "const PEER_CONF_MAX = 3;" }, { from: "wide > 1 ? [U_ANY] : joined([], c.u.map(nameOf))", to: "wide > 1 ? [U_ANY] : []" }],
    ["widened to every kind, what is on its way to the component is forgotten", 2, "plain, reorder", { from: "const PEER_CONF_MAX = 256;", to: "const PEER_CONF_MAX = 2;" }, { from: "wide > 1 ? [U_ANY] : joined([], c.u.map(nameOf))", to: "wide > 1 ? [] : joined([], c.u.map(nameOf))" }],
  ] as [string, number, string, ...Edit[]][]).map(([name, walk, port, ...edits]) => ({ name: `${name} (L0-F23)`, on: "", walk, port, edits, real: true as const })),
  { name: "what a timeout discarded comes before the next message", on: NEVER, edits: [{ from: "add({ ...n, m: CLOSED, y: [], f: [], g: joined(y.reduce(more, g), f) });", to: "add({ ...n, m: CLOSED });" }] },
  { name: "what a timeout discarded never comes", on: LATER, edits: [{ from: "      for (const z of g) add({ ...n, e: this.peerTakes(i, e, nameOf(z)), g: less(g, nameOf(z)) });\n", to: "" }] },
  { name: "what a timeout discarded is not to come any more once a side is made", on: NEVER, edits: [{ from: "joined(n.y.reduce(more, n.g), n.f)", to: "joined(n.y.reduce(more, [] as string[]), n.f)" }] },
  { name: "the peer tells one exchange from another", on: NEVER, edits: [{ from: "if (kind === \"plain\" || isRR(p)) return", to: "if (kind === \"plain\" || (kind === \"exchange\" && !p.provided) || isRR(p)) return" }] },
  { name: "a reply of a closed exchange is one that the component's state does not take", on: NAMED, edits: [{ from: "other || !mine.has(dm)", to: "!mine.has(dm)" }] },
  { name: "the peer's timeout discards nothing before a side is made", on: OPENED, edits: [{ from: "        if (drops.has(to)) add({ ...n, e: to, h: true, u: gone(u, msg) });\n", to: "" }] },
  { name: "what the peer's timeout discarded opens nothing", on: OPENS, edits: [{ from: "|| loss || drops.size > 0 ||", to: "|| loss ||" }] },
  { name: "the widest start has nothing that the peer's timeout discarded", on: OPENED, edits: [START, { from: "&& !this.peerDrops(i).size && !this.hasFault", to: "&& !this.hasFault" }] },
  { name: "a reply of a closed exchange moves nothing", on: NAMED, real: true, edits: [{ from: "      this.turnAway(inst, i, key, [{ msg, copy: false }]);\n      return { outcome: \"discarded\"", to: "      return { outcome: \"discarded\"" }] },
  { name: "a reply of a closed exchange that comes in a unit moves nothing", on: NAMED, port: "exchange, required, its id sent back", real: true, edits: [{ from: "      this.turnAway(inst, i, key, [{ msg, copy: false }]);\n      return { outcome: \"discarded\"", to: "      if (!opts.unit) this.turnAway(inst, i, key, [{ msg, copy: false }]);\n      return { outcome: \"discarded\"" }] },
  { name: "the peer's timeout discards nothing once a side is made", on: GOES_ON, real: true, edits: [{ from: "drops = run ? new Set<string>() : this.peerDrops(i),", to: "drops = new Set<string>()," }] },
  { name: "what the peer's timeout discarded is forgotten where two configurations meet", on: ONE_STATE, real: true, edits: [{ from: "f: joined(was.f, c.f), u: joined(was.u, c.u) } : c);", to: "f: joined(was.f, c.f), u: was.u } : c);" }] },
  { name: "a configuration goes though it alone has what the peer's timeout discarded", on: ONE_PLACE, real: true, edits: [{ from: " || joined(to.u, c.u) !== to.u; });", to: "; });" }] },
  { name: "the peer's timeout discards nothing once a side is made, on a port with `dedup`", on: GOES_ON, port: "dedup", real: true, edits: [{ from: "drops = run ? new Set<string>() : this.peerDrops(i),", to: "drops = run || port.dedup ? new Set<string>() : this.peerDrops(i)," }] },
  { name: "the side of a conversation that a timeout closed goes on", on: REOPENED, real: true, edits: [{ from: "      inst.peer.delete(qk);\n      if (this", to: "      if (this" }] },
  { name: "the exchange that a timeout's handler opens has the id of the one that closed", on: REOPENED, port: "exchange, required, its id sent back", real: true, edits: [{ from: "      if (this.sem.kind[i] === \"exchange\") inst.exch[i] = null;\n", to: "" }] },
  { name: "the peer does not start again while a discarded message is on its way", on: ANEW, edits: [ONCE_MORE] },
  { name: "a message with a date is always taken", on: DATED, real: true, edits: [{ from: " || x.type.k === \"date\" || x.type.k === \"timeline\")) add", to: " || x.type.k === \"timeline\")) add" }] },
  settles("a conversation per key", "keyed, provided", "(!!key && !again)"), settles("an instance per key", "an instance per key", "kind === \"inst\""), settles("exchanges", "exchange, required", "kind === \"exchange\""),
  settles("`dedup`", "dedup", "!!p.dedup"), settles("`loss`", "loss", "this.hasFault(i, \"loss\")"), settles("`dup`", "dup", "this.hasFault(i, \"dup\")"),
  settles("`reorder`", "reorder", "!ordered"), settles("a broker", "broker", "again", CROSSES), settles("dates", "dates", "p.contract.messages.get(head.m)!.fields.length > 0"),
  // (the peer that starts again and is told all that a timeout discarded comes to the same places, so that rule goes with it)
  { name: "a side made after a timeout takes no redelivery", on: AFTER, real: true, edits: [ONCE_MORE, { from: "again && (!mark || (mark.id", to: "again && !!mark && ((mark.id" }, { from: "|| (again && !!p.dedup);", to: "|| (again && !!mark && !!p.dedup);" }] },
  { name: "a redelivery tells that the broker passed what was sent", on: CROSSES, real: true, edits: [{ from: "else if (stays) to.push(c);", to: "else if (stays && its.every((x) => hasPassed(c, x.n))) to.push(c);" }] },
  { name: "the next message shows a receipt of an `Ack` though an earlier one left the queue with no word", on: "", walk: 641, port: "broker", real: true, edits: [{ from: "&& this.exact(i) && !this.ackOff(inst, qk, held)", to: "&& this.exact(i)" }] },
  ...[LOG_ENDS, LOG_GOES_ON].map((on) => ({ name: `the next message of a log shows a receipt of the \`Ack\` of the last one: ${on}`, on, real: true as const, edits: [{ from: 'const over = !p.dedup && arrival?.end === "presumed"', to: 'const over = arrival?.end === "presumed"' }] })),
  { name: "a log that sends a message again, which is not run since its Ack was made, does not move", on: LOG_AGAIN, real: true, edits: [{ from: "if (this.sem.ports[i].dedup) this.turnAway(", to: "if (false) this.turnAway(" }] },
  { name: "an `Ack` that its state does not have moves a log nowhere", on: LOG_ACKS, real: true, edits: [{ from: "const aLog = !run && !!port.dedup && this.redelivers(i),", to: "const aLog = false," }] },
  { name: "a message of a log is a send of its state, if it is not the one that was taken last", on: LOG_AWAY, real: true, edits: [{ from: "owed = marked || (again && !!p.dedup);", to: "owed = marked;" }] },
  { name: "an answer that settles with a later one moved the broker, though an `Ack` before it has no word", on: BEHIND, port: "broker", real: true, edits: [{ from: "|| !!q[x].g || before(x)] as const", to: "|| !!q[x].g] as const" }] },
  { name: "a late send of a message that is forgotten shows a receipt of the Ack of the next one", on: AGAIN, real: true, given: NONE_OVER, edits: [{ from: "!arrival.was && !arrival.late && id !== undefined", to: "!arrival.was && id !== undefined" }] },
  { name: "a message shows a receipt of the Ack of one that ran again since it was forgotten", on: AGAIN, real: true, given: NONE_OVER, edits: [{ from: " && !held.late", to: "" }] },
  { name: "what a broker delivered again never comes after a later message", on: AGAIN, real: true, given: NONE_OVER, edits: [{ from: "strays = again && (", to: "strays = !gone && (" }, { from: "this.peerDrops(i).size) ? cs.map(", to: "this.peerDrops(i).size) && !cs ? cs.map(" }] },
  { name: "an answer that settled behind an `Ack` with no word yet moved the broker for certain", on: STALE, real: true, edits: [{ from: "[id, !!q[k]?.g || before(k)]", to: "[id, !!q[k]?.g]" }] },
  { name: "an answer that is stale moves the broker as any other", on: STALE, real: true, edits: [{ from: "        if (!c.co.some((x) => x.g)) continue;", to: "        if (c) continue;" }] },
  { name: "the dead letter does not close", on: LAST_NACK, edits: [{ from: ", ...(letter && dm.slice(1) === \"Nack\" ? [CLOSED] : [])", to: "" }] },
  { name: "the state keeps what a contract timeout took off", on: TAKEN_OFF, real: true, edits: [{ from: "      if (this.redelivers(i)) this.outQueue(r.state, i, key).splice(0, gone.length);\n", to: "" }] },
  // (the runtime does not run a copy whose record has gone; one in another conversation, or of a message that was turned away, comes to this line the same way, so here the refusal is taken out)
  { name: "a copy whose record is gone says that the peer sent something new", on: NO_RECORD, real: true, given: [{ from: "const DEDUP_KEEP = 64;", to: "const DEDUP_KEEP = 0;" }, { from: "        this.onRecord(entity, inst, i, key ?? null, opts.id, fresh);\n", to: "" }], edits: [{ from: "|| (p.dedup && head.d === 1)) to.push(...was.cfg);", to: ") to.push(...was.cfg);" }] },
  { name: "what the component's transport gave up never comes", on: GIVEN_UP, real: true, edits: [{ from: "add({ ...c, p, f: more(c.f, x.m) });", to: "add({ ...c, p });" }] },
  { name: "what settled as lost never comes", on: SETTLED_LOST, real: true, edits: [{ from: ": late ? { ...c, f: more(c.f, lost.m) } : c);", to: ": c);" }] },
  { name: "what the peer's transport gave up is not in the start", on: OPENS_LATE, real: true, edits: [{ from: "u: loss ? gone(u, msg) : u });", to: "u });" }] },
  { name: "what the peer's transport gave up never comes", on: ITS_OWN, real: true, edits: [{ from: "u: gone(c.u, m) });", to: "u: ordered ? c.u : gone(c.u, m) });" }, { from: "u: loss ? gone(u, msg) : u });", to: "u });" }] },
];

/** `written`: the contracts above too; `own`: of them, those that name the port */
interface Row { ports: Port[]; size: [number, number, number, number]; timeouts?: "each" | "component" | "none"; step: number; left: World["left"]; real?: true; written?: true; own?: true; queue?: number }
/** what `npm test` plays: every contract of two states with one message each way (with a budget, `dedup` or a broker, one in `step`), and one in `step` of the larger ones */
const ROWS: Row[] = [
  { ports: PLAYED, size: [2, 1, 1, 4], step: 1, left: [2, 2, 1, 1, 0], written: true },
  { ports: OTHERS, size: [2, 1, 1, 4], step: 37, left: [2, 2, 1, 1, 1], written: true },
  { ports: PORTS, size: [3, 1, 1, 6], step: 1_009, left: [3, 2, 1, 1, 1] },
  { ports: PORTS, size: [4, 1, 1, 5], step: 5_003, left: [3, 2, 1, 1, 1] },
  { ports: PLAYED, size: [2, 1, 1, 4], step: 147, left: [2, 1, 1, 1, 0], real: true, written: true },
  { ports: REAL.filter((p) => !BOTH.includes(p)), size: [2, 1, 1, 4], step: 73, left: [1, 2, 1, 0, 1], real: true, own: true },
  { ports: BOTH, size: [2, 1, 1, 4], step: 59, left: [1, 2, 0, 0, 1], real: true, own: true },
  { ports: LETTERS, size: [2, 2, 1, 4], step: 601, left: [2, 2, 1, 0, 1], real: true },
  { ports: PLAIN, size: [2, 1, 1, 4], timeouts: "none", step: 11, left: [2, 2, 0, 0, 1], real: true },
  { ports: ROOM, size: [2, 1, 1, 4], timeouts: "none", step: 3, left: [2, 3, 0, 0, 1], real: true, queue: 1 },
  // (a `dead_letter` needs the two answers)
  { ports: LETTERS.filter((p) => p.faults?.includes("dup")), size: [2, 2, 1, 4], timeouts: "none", step: 31, left: [3, 3, 0, 0, 1], real: true, queue: 1 },
  { ports: ROOM.filter((p) => !p.broker), size: [3, 1, 1, 5], timeouts: "component", step: 997, left: [2, 3, 1, 0, 1], real: true, queue: 1 },
  // (one in five of these makes a program with a broker)
  { ports: ROOM.filter((p) => p.broker), size: [3, 1, 1, 5], timeouts: "component", step: 211, left: [2, 3, 1, 0, 1], real: true, queue: 1 },
];
/** the walks through larger contracts out of order: how many through each, and the steps of one */
const WALKS = 30, FAR: World["left"] = [9, 9, 0, 0, 1], TIMED: World["left"] = [9, 9, 2, 2, 1];
const SHOWN = [682, 1042, 1637, 2158, 9350, 10_001], SHOWN_IN_ORDER = [77, 515, 641, 658];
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
  { ports: REAL, size: [2, 1, 1, 4], step: 1, left: [2, 3, 1, 1, 1], real: true, own: true },
  { ports: REAL, size: [3, 1, 1, 6], step: 401, left: [2, 3, 1, 1, 1], real: true },
  { ports: BROKERS, size: [3, 2, 1, 5], step: 401, left: [2, 3, 1, 1, 1], real: true },
  { ports: BROKERS.filter((p) => !LETTERS.includes(p)), size: [3, 1, 2, 5], step: 401, left: [2, 3, 1, 1, 1], real: true },
  { ports: PLAIN, size: [3, 1, 2, 5], timeouts: "none", step: 17, left: [2, 3, 0, 0, 1], real: true },
  { ports: ROOM, size: [2, 1, 1, 4], step: 1, left: [3, 4, 1, 1, 1], real: true, queue: 1 },
  { ports: ROOM, size: [3, 1, 1, 6], step: 41, left: [4, 3, 1, 1, 1], real: true, queue: 2 },
  { ports: ROOM, size: [2, 2, 1, 6], step: 41, left: [4, 3, 1, 1, 1], real: true, queue: 2 },
  { ports: ROOM, size: [2, 1, 2, 6], step: 41, left: [3, 4, 1, 1, 1], real: true, queue: 1 },
];

export async function codeOf(tmp: string, n: string, edits: Edit[]): Promise<typeof Runtime> {
  const dir = path.join(tmp, n), file = path.join(dir, "runtime", "index.ts");
  fs.cpSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src"), dir, { recursive: true });
  for (const e of edits) {
    const at = e.file ? path.join(dir, "runtime", `${e.file}.ts`) : file, text = fs.readFileSync(at, "utf8");
    if (text.split(e.from).length !== 2) throw new Error(`the text to replace, '${e.from}', occurs ${text.split(e.from).length - 1} times`);
    fs.writeFileSync(at, text.replace(e.from, () => e.to));
  }
  return ((await import(pathToFileURL(file).href)) as { Runtime: typeof Runtime }).Runtime;
}
let made = 0;
const programs = new Map<string, unknown>();
/** `c` on `p` with the runtime `R` itself; null too where the checker refuses the contract, which `count` has. Any other error,
 *  one of the generated module too, is thrown */
export async function playReal(tmp: string, R: typeof Runtime, c: Small, p: Port, left: World["left"], count: Count, walks?: { n: number; next: (n: number) => number }): Promise<string | null> {
  const [svc, comp] = sources(c, p), k = `${svc}\n${comp}`;
  if (!programs.has(k)) {
    let pair: ReturnType<typeof load> | null = null;
    try { pair = load(svc, comp); } catch (e) { if (!(e instanceof LangError)) throw e; }
    programs.set(k, pair && (await loadGenerated(pair, tmp, `worlds-${++made}`)));
  }
  const gen = programs.get(k), clock = { now: 0 };
  // (one that was refused before is left out here too: another port can have the same text)
  if (!gen) { count.left = (count.left ?? 0) + 1; return null; }
  const rt = new R(gen as never, { output: () => {}, clock: () => clock.now, schedule: () => {}, onNotice: () => {}, instanceKey: () => KEY } as never);
  return explore(R, c, p, left, count, { rt, clock }, walks);
}
/** What `playReal` leaves out: a contract that the checker refuses, and nothing else; a program whose module cannot be made or
 *  loaded (its directory is a file) ends the run. Null, or what is wrong */
async function leftOut(tmp: string): Promise<string | null> {
  const file = path.join(tmp, "a-file"), count = { worlds: 0, checks: 0, left: 0 }, port = PORTS[0]!, one: Small = { states: 1, mine: 1, its: 1, to: [[0, 0]], ends: -1, late: -1 };
  fs.writeFileSync(file, "");
  const play = async (c: Small): Promise<string> => { try { return String(await playReal(file, Runtime, c, port, [0, 0, 0, 0, 0], count)); } catch (e) { return (e as { code?: string }).code ?? String(e); } };
  // (the first two have a queue of 0, which no contract may have: the second is known to be refused, as on a port with the text of the one before it)
  const got = [`${await play({ ...one, queue: 0 })}, ${count.left} left out`, `${await play({ ...one, queue: 0 })}, ${count.left} left out`, `${await play(one)}, ${count.left} left out`].join("; ");
  return got === "null, 1 left out; null, 2 left out; EEXIST, 2 left out" ? null : `a contract refused, twice, then a module that cannot be made: ${got}`;
}

/** the contract by chance of one seed, as the walks of `main` play it */
async function bySeed(seed: number, port: string): Promise<number> {
  const ports = [...PORTS, ...ROOM].filter((p, i, all) => (!port || p.name === port) && all.findIndex((q) => q.name === p.name) === i);
  if (!(Number.isInteger(seed) && seed > 0) || !ports.length) { console.error(`usage: tsx test/peer-worlds.ts --seed N [PORT], a port of: ${[...new Set([...PORTS, ...ROOM].map((p) => p.name))].join("; ")}`); return 2; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-worlds-"));
  let bad = 0, worlds = 0;
  try {
    for (const p of ports) {
      const count: Count = { worlds: 0, checks: 0 }, timed = p.kind !== "plain" && seed % 2 === 0, d = await playReal(tmp, Runtime, random(chance(seed), timed), p, timed ? TIMED : FAR, count, { n: WALKS, next: chance(seed + 7) });
      if (d) bad++;
      worlds += count.worlds;
      console.log(`  ${d ? "FAIL" : "ok  "} ${p.name}, seed ${seed}: ${d ?? (count.worlds ? `${count.worlds} worlds` : "it makes no program")}`);
    }
    if (!worlds) console.error("no program was made");
    return bad || !worlds ? 1 : 0;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
async function main(argv: string[]): Promise<number> {
  if (argv[0] === "--seed") return bySeed(Number(argv[1]), argv.slice(2).join(" "));
  const mode = argv[0] ?? "", part = argv[1]?.split("/").map(Number), from = argv[2] === undefined ? 1 : Number(argv[2]);
  if (!["", "--wide", "--mutations"].includes(mode) || argv.length > (mode === "--wide" ? 3 : mode ? 1 : 0) || !(from >= 1 && from <= WIDE.length && Number.isInteger(from)) || (part && !(part.length === 2 && part[0] >= 1 && part[0] <= part[1]))) { console.error("usage: tsx test/peer-worlds.ts [--wide [PART/PARTS [ROW]] | --seed N [PORT] | --mutations]"); return 2; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-worlds-"));
  let bad = 0;
  try {
    if (mode === "--mutations") {
      for (const [n, mu] of MUTATIONS.entries()) {
        const t0 = performance.now(), R = await codeOf(tmp, `mutant-${n}`, [...(mu.given ?? []), ...mu.edits]), count = { worlds: 0, checks: 0 };
        let why: string | null = null;
        const { c, left, on } = mu.walk ? { c: random(chance(mu.walk)), left: FAR, on: undefined } : WRITTEN[mu.on], port = mu.port ?? on;
        for (const p of port ? EVERY.filter((x) => x.name === port) : mu.real ? PLAYED : PORTS) why ??= mu.real ? await playReal(tmp, R, c, p, left, count, mu.walk ? { n: WALKS, next: chance(mu.walk + 7) } : undefined) : explore(R, c, p, left, count);
        const alone = why && mu.given ? await playReal(tmp, await codeOf(tmp, `given-${n}`, mu.given), c, PORTS.find((x) => x.name === port)!, left, count) : null;
        if (alone) { bad++; console.log(`  FAIL without the mutation '${mu.name}': ${alone.slice(0, 400)}`); }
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
    const left = await leftOut(tmp);
    if (left) { bad++; console.log(`  FAIL what is left out: ${left}`); }
    const total = { worlds: 0, checks: 0, contracts: 0, fits: 0, full: 0 };
    let turn = 0;
    for (const row of mode ? WIDE.slice(from - 1) : ROWS) for (const p of row.ports) {
      const t0 = performance.now(), count: Count & { left: number } = { worlds: 0, checks: 0, left: 0 };
      let k = 0, n = 0, first: string | null = null;
      // (the runtime with a bound at its smallest: on one kind of port each, and over the rules, on the ports beyond the plain ones, one contract of three)
      const at = row.ports.indexOf(p), known = row.written ? writtenOn(p) : row.own ? writtenOn(p).filter((x) => x.on) : [];
      for (const [j, { c, left }] of known.entries()) for (const [name, R] of row.real ? [codes[0], ...codes.slice(1).filter((_x, k) => k === at)] : codes.slice(0, row.ports === PLAYED || j % 3 === at % 3 ? 2 : 1)) { n++; const d = row.real ? await playReal(tmp, R, c, p, left, count) : explore(R, c, p, left, count); if (d) { bad++; first ??= `${name && `${name}: `}${d}`; } }
      for (const one of contracts(...row.size, p.kind === "plain" ? "none" : row.timeouts)) {
        if (row.queue !== undefined) one.queue = row.queue;
        if (k++ % row.step || (part && turn++ % part[1] !== part[0] - 1)) continue;
        // (the component's messages have other names, which say the same, but to a broker: `Ack` and another)
        // (over the rules alone a timeout and an opening are two steps with nothing between them, so `opens` adds none)
        for (const c of [...(p.broker && one.mine === 2 ? [one, { ...one, to: one.to.map(([a, b, ...x]) => [b, a, ...x]) }] : [one])].flatMap((x): Small[] => (row.real && !p.dated && x.ends >= 0 && x.to[0][0] >= 0 ? [x, { ...x, opens: true }] : [x]))) {
          n++;
          const d = row.real ? await playReal(tmp, Runtime, c, p, row.left, count) : explore(Runtime, c, p, row.left, count);
          if (d) { bad++; first ??= d; }
        }
      }
      total.fits += count.fits ?? 0; total.full += count.full ?? 0; total.worlds += count.worlds; total.checks += count.checks; total.contracts += n;
      if (first || mode || process.env.WORLDS_DEBUG) console.log(`  ${first ? "FAIL" : "ok  "} ${p.name}, ${row.size.slice(0, 3).join(" ")}${row.real ? ", the runtime itself" : ""}: ${n} contracts, ${count.left} left out, ${count.worlds} worlds, ${count.checks} sides compared (~${Math.round((performance.now() - t0) / 1000)} s)${first ? `\n       ${first}` : ""}`);
      // (with a broker the checker refuses most: those in which a message can come while another has no answer)
      if (p.broker ? n - count.left < 2 : count.left > n / 2) { bad++; console.log(`  FAIL ${p.name}: ${count.left} of ${n} contracts make no program`); }
    }
    // contracts by chance in which a step was once taken with no room, for what the broker had sent
    for (const p of mode ? [] : ROOM.filter((x) => x.broker && (x.none || x.faults!.includes("reorder"))).concat(PORTS.filter((x) => x.name === "broker"))) for (const seed of p.faults || p.none ? SHOWN : SHOWN_IN_ORDER) {
      const count: Count = { worlds: 0, checks: 0 }, timed = seed % 2 === 0, d = await playReal(tmp, Runtime, random(chance(seed), timed), p, timed ? TIMED : FAR, count, { n: WALKS, next: chance(seed + 7) });
      total.contracts++; total.fits += count.fits ?? 0; total.full += count.full ?? 0; total.worlds += count.worlds; total.checks += count.checks;
      if (d || !count.worlds) { bad++; console.log(`  FAIL ${p.name}, seed ${seed}: ${d ?? "it makes no program"}`); }
    }
    // the contracts by chance, on the ports out of order: `npm test` plays a few on each, and other ones on each
    for (const [j, p] of ROOM.filter((x) => x.none || x.faults!.includes("reorder")).entries()) {
      const t0 = performance.now(), count: Count = { worlds: 0, checks: 0 }, many = mode ? 400 : 3;
      let first: string | null = null, played = 0;
      // (a contract may make no program: `npm test` plays the next one in its place; `--wide` has the same seeds in any part of it)
      for (let k = 1; mode ? k <= many : played < many && k <= 100 * many; k++) {
        const seed = k + j * 100_000, before = count.worlds;
        if (part && turn++ % part[1] !== part[0] - 1) continue;
        const timed = p.kind !== "plain" && seed % 2 === 0, d = await playReal(tmp, Runtime, random(chance(seed), timed), p, timed ? TIMED : FAR, count, { n: WALKS, next: chance(seed + 7) });
        if (!d && count.worlds === before) continue;
        total.contracts++; played++;
        if (d) { bad++; first ??= `seed ${seed}: ${d}`; }
      }
      total.fits += count.fits ?? 0; total.full += count.full ?? 0; total.worlds += count.worlds; total.checks += count.checks;
      if (played < (part ? 1 : mode ? many / 20 : many)) { bad++; first ??= `only ${played} contracts of ${many} make a program`; }
      if (first || mode || process.env.WORLDS_DEBUG) console.log(`  ${first ? "FAIL" : "ok  "} ${p.name}, by chance: ${played} contracts, ${count.left ?? 0} left out, ${count.worlds} worlds (~${Math.round((performance.now() - t0) / 1000)} s)${first ? `\n       ${first}` : ""}`);
    }
    console.log(`${bad ? `\n${bad} FAILED` : "\nevery peer is where the runtime holds that it may be"}: ${total.contracts} contracts, ${total.worlds} worlds, ${total.checks} sides compared; with a small queue, ${total.fits} times the peer had room for a message of the component, and ${total.full} times none, and it was refused`);
    return bad ? 1 : 0;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
