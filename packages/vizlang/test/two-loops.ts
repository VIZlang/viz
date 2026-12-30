// The warning of L0-F15 (docs/design/durable-l0.md, "The warning of the checker"; src/check/two-loops.ts): two loops of a contract in which two services,
// each proved, wait for each other for ever once a contract timeout parted them.
//   - what is warned of happens: from the run found, two components are written; `viz check` proves each, and the runtime plays them to the wait;
//   - a judge that is written apart (every run of the two ends, with every world of the model of each, and a small bound) agrees on random contracts,
//     both ways: it finds the wait where there is a warning, and none where there is none;
//   - no contract of std, of the examples and of the conformance cases is warned of;
//   - the advice that the text gives is followed, by program, on each contract that is warned of: no wait after it;
//   - what the search costs is counted in steps, and bounded for every contract and every queue;
//   - the warning changes nothing else of a result; and mutations.
//   tsx test/two-loops.ts [--seeds N] [--from K]   (N random contracts for the judge in place of the usual number, from the seed K)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { loopWarnings } from "../src/check/explore.js";
import { check } from "../src/check/oracle.js";
import { Graph, stand, twoLoops, type Spot, type Step, type TwoLoops } from "../src/check/two-loops.js";
import { parse } from "../src/lang/parser.js";
import { buildModel, type RContract } from "../src/lang/typecheck.js";
import { Runtime, type Outbound, type Scheduled } from "../src/runtime/index.js";
import { eachMutant, type Mutation } from "./mutant.js";

const arg = (name: string, d: number) => { const i = process.argv.indexOf(name); return i < 0 ? d : Number(process.argv[i + 1]); };
const SEEDS = arg("--seeds", 150), FROM = arg("--from", 1);
let failed = 0;
const line = (ok: boolean, what: string) => { if (!ok) failed++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };

const rng = (seed: number) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

// ---------------------------------------------------------------------------------------------------------------------
// The contracts

type Dir = "!" | "?";
interface C { initial: string; queue: number; moves: [string, Dir, string, string][]; timeouts: [string, Dir, string][] }
const text = (c: C) => `contract Cli { key k: K  ${[...new Set(c.moves.map((m) => m[2]))].map((m) => `message ${m}`).join("  ")}  message Late  queue ${c.queue}
  protocol { initial ${c.initial}${c.moves.map((m) => `  ${m[0]} ${m[1]} ${m[2]} -> ${m[3]}`).join("")}${c.timeouts.map((t) => `  ${t[0]} after 5ms ${t[1]} ${t[2]} -> E`).join("")} } }`;
/** the service of a contract `Cli`, for the checker's own model; `rest`: its budgets */
const model = (cli: string, rest = "") => buildModel(parse(`type K = opaque\n${cli}\nservice V { provides cli: Cli${cli.includes("key k: K") ? " max 1" : ""}  time { timer lag 1ms }  ${rest} }`), null).service;
/** one end sends `n` messages in a row: its peer may be in any of `n + 1` places before a message has come */
const wide = (n: number) => `contract Cli { key k: K  message P  message R  message Late  queue 2
  protocol { initial I  ${Array.from({ length: n }, (_x, i) => `${i ? `S${i}` : "I"} ! P -> S${i + 1}`).join("  ")}  S${n} ? R -> I  S${n} ! P -> E  S1 after 5ms ? Late -> E } }`;
const contractOf = (cli: string): RContract => model(cli).portByName.get("cli")!.contract;

/** A contract with an opening to a state that has a timeout, a loop from there and one or two from the start, most of them with more messages the one way in one
 *  and the other way in the next, and a move or none beside them. Null: no contract (the timeout's state is final for another reason) */
function random(seed: number): C | null {
  const r = rng(seed), int = (n: number) => Math.floor(r() * n), moves: C["moves"] = [], kinds = int(3) ? 1 : 2, lean = int(2);
  const msg = (d: Dir) => (d === "!" ? ["P", "O"] : ["R", "Q"])[int(kinds)];
  const put = (a: string, d: Dir, m: string, b: string) => { if (moves.some((x) => x[0] === a && x[1] === d && x[2] === m)) return false; moves.push([a, d, m, b]); return true; };
  let n = 0;
  const loop = (at: string, name: string) => {
    const len = 2 + int(3), heavy: Dir = (r() < 0.85 ? (n + lean) % 2 : int(2)) ? "!" : "?", light: Dir = heavy === "!" ? "?" : "!", back = r() < 0.6 ? `${name}0` : at;
    let s = at;
    for (let k = 0; k < len; k++) { const d = r() < 0.65 ? heavy : light, to = k === len - 1 ? back : `${name}${k}`; if (put(s, d, msg(d), to)) s = to; }
    n++;
    if (back !== at && s !== at) put(s, heavy, msg(heavy), `${name}0`);
  };
  put("I", int(2) ? "!" : "?", "H", "T");
  if (int(3)) loop("I", "U");
  loop("T", "V");
  if (!int(3)) loop("I", "W");
  if (int(2)) { const xs = [...new Set(moves.flatMap((m) => [m[0], m[3]]))], from = xs[int(xs.length)], d: Dir = int(2) ? "!" : "?"; put(from, d, msg(d), int(4) ? xs[int(xs.length)] : "E"); }
  return { initial: "I", queue: 1 + int(3), moves, timeouts: [["T", int(2) ? "!" : "?", "Late"]] };
}

// ---------------------------------------------------------------------------------------------------------------------
// The judge: the two real ends, and beside each every world of its own model, written out (docs/spec.md, "Semantics"), step by step

interface World { peer: string; toPeer: string[]; toMe: string[] }
/** `known`: the worlds that the component cannot tell apart; `seen`: those that its runtime cannot, which knows also what was turned away */
interface End { open: boolean; at: string; known: World[]; seen: World[] }
interface Pair { ends: [End, End]; way: [string[], string[]]; old: [number, number]; fired: number }
const key = (w: World) => `${w.peer}/${w.toPeer.join()}/${w.toMe.join()}`;
/** The worlds of the contract `c`: `become`, an end that comes to a state, with all that its peer may do from there; `heads`, those in which `m` is the next message, without it */
function modelOf(c: C) {
  const over = (s: string) => !c.moves.some((m) => m[0] === s) && !c.timeouts.some((t) => t[0] === s), mine = (e: number) => (e ? "?" : "!");
  const go = (s: string, d: string, m: string) => c.moves.find((x) => x[0] === s && x[1] === d && x[2] === m)?.[3];
  const worlds = (e: number, x: { open: boolean; at: string }, from: World[], untold: boolean): World[] => {
    const all = new Map<string, World>(), todo = [...from];
    while (todo.length) {
      const w = todo.pop()!, k = key(w);
      if (all.has(k)) continue;
      if (!x.open && !w.toPeer.length && !w.toMe.length && w.peer !== c.initial) { todo.push({ ...w, peer: c.initial }); continue; }
      all.set(k, w);
      if (w.toPeer.length) { const t = go(w.peer, mine(e), w.toPeer[0]) ?? w.peer; todo.push({ ...w, peer: over(t) ? c.initial : t, toPeer: w.toPeer.slice(1) }); }
      if (w.toMe.length < c.queue) for (const m of c.moves) if (m[0] === w.peer && m[1] === mine(1 - e)) todo.push({ ...w, peer: over(m[3]) ? c.initial : m[3], toMe: [...w.toMe, m[2]] });
      // (turned away by the state, or refused at `max`, which an instance for each key does not have)
      if (untold && w.toMe.length && ((!x.open && e === 1) || go(x.at, mine(1 - e), w.toMe[0]) === undefined)) todo.push({ ...w, toMe: w.toMe.slice(1) });
    }
    return [...all.values()].sort((a, b) => (key(a) < key(b) ? -1 : 1));
  };
  const become = (e: number, open: boolean, at: string, known: World[], seen: World[]): End => { const x = { open: open && !over(at), at: over(at) ? c.initial : at }; return { ...x, known: worlds(e, x, known, true), seen: worlds(e, x, seen, false) }; };
  const zero: World[] = [{ peer: c.initial, toPeer: [], toMe: [] }], heads = (ws: World[], m: string) => ws.filter((w) => w.toMe[0] === m).map((w) => ({ ...w, toMe: w.toMe.slice(1) }));
  return { mine, go, become, zero, heads };
}
/** Whether some run of two components that keep the contract, whatever the others of each model do, comes to the wait, with at most `fires` timeouts and an end that
 *  holds back its peer's messages past `bound` of its own */
function judge(c: C, bound: number, fires: number, limit = 20000): "waits" | "none" | "too large" {
  const { mine, go, become, zero, heads } = modelOf(c);
  const first: Pair = { ends: [become(0, false, c.initial, zero, zero), become(1, false, c.initial, zero, zero)], way: [[], []], old: [0, 0], fired: 0 };
  const id = (g: Pair) => JSON.stringify([g.ends.map((x) => [x.open, x.at, x.known.map(key), x.seen.map(key)]), g.way, g.old, g.fired]);
  const done = new Set([id(first)]), held = (g: Pair, e: number) => g.way[e].length - g.old[e] > bound, ends = (x: End, e: number) => x.open && c.timeouts.some((t) => t[0] === x.at && t[1] === mine(1 - e));
  for (let todo = [first]; todo.length; ) {
    const next: Pair[] = [];
    for (const g of todo) {
      if ([0, 1].every((e) => { const m = g.way[1 - e][0], x = g.ends[e]; return held(g, e) && m !== undefined && go(x.at, mine(1 - e), m) !== undefined && heads(x.seen, m).length > 0 && !ends(x, e); })) return "waits";
      const put = (e: number, x: End, way: Pair["way"], old: Pair["old"], fired = g.fired) => { const both: [End, End] = [...g.ends]; both[e] = x; const n = { ends: both, way, old, fired }, k = id(n); if (!done.has(k)) { done.add(k); next.push(n); } };
      for (const e of [0, 1]) {
        const x = g.ends[e], m = g.way[1 - e][0];
        if (x.known.every((w) => w.toPeer.length < c.queue)) for (const s of c.moves) if (s[0] === x.at && s[1] === mine(e)) {
          const more = (w: World) => ({ ...w, toPeer: [...w.toPeer, s[2]] }), way: Pair["way"] = [...g.way];
          way[e] = [...way[e], s[2]];
          put(e, become(e, true, s[3], x.known.map(more), x.seen.map(more)), way, g.old);
        }
        if (m !== undefined) {
          const t = go(x.at, mine(1 - e), m), way: Pair["way"] = [...g.way], old: Pair["old"] = [...g.old];
          way[1 - e] = way[1 - e].slice(1);
          if (old[1 - e]) old[1 - e]--;
          if (t === undefined) put(e, become(e, x.open, x.at, x.known, [...x.seen, ...heads(x.seen, m)]), way, old);
          else if (!held(g, e) && heads(x.known, m).length && heads(x.seen, m).length) put(e, become(e, true, t, heads(x.known, m), heads(x.seen, m)), way, old);
        }
        // (what it discards may still come, up to where its sender stopped)
        if (ends(x, e) && g.fired < fires) for (let keep = 0; keep <= g.way[e].length - g.old[e]; keep++) {
          const way: Pair["way"] = [...g.way], old: Pair["old"] = [...g.old];
          old[e] += keep;
          way[e] = way[e].slice(0, old[e]);
          put(e, become(e, false, c.initial, zero, zero), way, old, g.fired + 1);
        }
      }
      if (done.size > limit) return "too large";
    }
    todo = next;
  }
  return "none";
}

/** Walks the product at random, and holds what it has of each end against the worlds of its model. The view has all that the model has: no room where it has none, and
 *  each message that may come; and what the runtime is taken to know has no message that cannot come, as far as its worlds go. */
function viewsOf(G: typeof Graph, seed: number): string | null {
  const r = rng(seed), int = (n: number) => Math.floor(r() * n), n = 3 + int(3), moves: C["moves"] = [];
  for (let s = 0; s < n; s++) for (const [d, m] of [["!", "P"], ["?", "R"], ["!", "O"], ["?", "Q"]] as [Dir, string][]) if (r() < 0.5) moves.push([`S${s}`, d, m, r() < 0.3 ? "E" : `S${int(n)}`]);
  const live = new Set(["S0"]);
  for (const s of live) for (const m of moves) if (m[0] === s) live.add(m[3]);
  const c: C = { initial: "S0", queue: 1 + int(2), moves: moves.filter((m) => live.has(m[0])), timeouts: [[[...live].find((s) => s !== "S0" && s !== "E") ?? "S0", int(2) ? "!" : "?", "Late"]] };
  let ct: RContract;
  try { ct = contractOf(text(c)); } catch { return null; }
  const g = new G(ct, false), { become, zero, heads } = modelOf(c), own = [0, 1].map((e) => become(e, false, c.initial, zero, zero)) as [End, End];
  let s = g.start()!, told = [g.none(), g.none()];
  for (let k = 0; k < 40; k++) {
    for (const e of [0, 1] as const) {
      const room = own[e].known.every((w) => w.toPeer.length < c.queue), has = s.ends[e].view.every((x) => x % (g.Q + 1) < g.Q);
      if (has && !room) return `the end ${e} has room in its view, and none in its model, after ${k} moves`;
      for (const m of g.by[1 - e]) { const name = g.text.get(m)!.slice(2), may = heads(own[e].known, name).length > 0; if (may && !g.sent(e, s.ends[e], m).length) return `${name} can come to the end ${e} in its model, and not in its view, after ${k} moves`; if (!heads(own[e].seen, name).length && g.sent(e, told[e], m, true).length) return `${name} cannot come to the end ${e} in the worlds of its runtime, and the runtime is taken to know that it can, after ${k} moves`; }
    }
    const next = g.moveList(s, 6).map((v) => [v, g.step(s, v)] as const).filter((x) => x[1] && g.told(x[0].e, told[x[0].e], x[0], x[1].ends[x[0].e].p));
    if (!next.length) break;
    const [v, to] = next[int(next.length)], { e } = v, x = own[e];
    if (v.k === "timeout") own[e] = become(e, false, c.initial, zero, zero);
    else {
      const m = g.text.get(v.m)!.slice(2), t = c.moves.find((y) => y[0] === x.at && y[2] === m)?.[3];
      if (v.k === "send") { const more = (w: World) => ({ ...w, toPeer: [...w.toPeer, m] }); own[e] = become(e, true, t!, x.known.map(more), x.seen.map(more)); }
      else if (t !== undefined) own[e] = become(e, true, t, heads(x.known, m), heads(x.seen, m));
      else own[e] = become(e, x.open, x.at, x.known, [...x.seen, ...heads(x.seen, m)]);
    }
    told[e] = g.told(e, told[e], v, to!.ends[e].p)!;
    s = to!;
  }
  return null;
}

/** Two loops at random: whether both ends come to stand, by `of` and by a plain count of each message; and that `of` takes no longer where the bound is far */
function standOf(of: typeof stand, seed: number): string | null {
  const r = rng(seed), int = (n: number) => Math.floor(r() * n), spots = [0, 1].map(() => Array.from({ length: 1 + int(7) }, (): Spot => { const move = int(2) ? 1 : -1, takes = move < 0 && int(3) > 0; return { move, takes, stays: takes && int(3) > 0 }; })) as [Spot[], Spot[]];
  const again = spots.map((x) => int(x.length)), way: [number, number] = [int(5), int(5)], bound = 1 + int(90), at = [0, 0], w = [...way], g = { work: 0 };
  let stands = false;
  for (let n = 0, moved = true; moved && n < 6000; n++) {
    moved = false;
    for (const e of [0, 1]) {
      const x = spots[e][at[e]];
      if (x.move < 0) { if (!w[1 - e] || (x.takes && w[e] > bound)) continue; w[1 - e]--; } else w[e]++;
      if (++at[e] === spots[e].length) at[e] = again[e];
      moved = true;
    }
    if (!moved) stands = [0, 1].every((e) => w[e] > bound && spots[e][at[e]].stays);
  }
  if (of(g, spots, again, [...way], bound) !== stands) return stands ? "they stand, and it says no" : "they do not stand, and it says so";
  of(g, spots, again, [...way], 2_000_000_000);
  return g.work > 2000 ? `${g.work} steps` : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The two components of a run, and the runtime

/** The service and the component of end `e` that does its part of the run, and goes on in its loop. Each send waits for a `Go` of the port `adm`. Once something comes that
 *  is not of the run, it sends no more. The end that provides has an instance for each key; the other a map with the one key it goes on with. */
function written(cli: string, run: TwoLoops["run"], e: 0 | 1, rest = "", dedup = false): [string, string] {
  const mine = (xs: Step[]) => xs.filter((x) => x.e === e && (x.k !== "have" || x.on)), a = mine(run.before), all = [...a, ...mine(run.loop)], next = (i: number) => (i + 1 === all.length ? a.length : i + 1), OFF = all.length;
  const exchange = cli.includes("key exchange"), map = e === 1 && !exchange, K = map ? "[k]" : "", s = map ? "st[k].s" : "s", set = (i: number) => (map ? `st[k] = { s: ${i} }` : `s = ${i}`);
  const has = [...cli.matchAll(/message (\w+)/g)].map((x) => x[1]).filter((m) => m !== "Late" && new RegExp(`\\? ${m} ->`).test(cli) === (e === 0)), late = /after 5ms \? Late/.test(cli) === (e === 0);
  const body = (k: Step["k"], m: string | undefined, rest: string) => {
    const xs = all.flatMap((x, i): [number, string][] => (x.k === k && (m === undefined || (x as { m: string }).m === m) ? [[i, `${set(next(i))}${x.k === "send" ? `  send cli${K}!${x.m}` : ""}`]] : []));
    const chain = xs.reduceRight((r, [i, x]) => `if ${s} == ${i} { ${x} } else { ${r} }`, rest), first = xs.find(([i]) => i === 0)?.[1] ?? rest;
    return map ? `if k in st { ${chain} } else { if size(st) < 1 { ${first} }${rest && " else { alone = false }"} }` : chain;
  };
  const comp = `component C for V${exchange || map ? "" : " per k: K"} { var ${map ? `st: map K -> { s: int[0..${OFF}] } max 1  var alone: bool = true` : `s: int[0..${OFF}] = 0`}
  on adm?Go${map ? "(k) { if alone {" : " {"} ${body("send", undefined, "")} }${map ? " }" : ""}
${has.map((m) => `  on cli${K}?${m} { ${body("have", m, set(OFF))} }`).join("\n")}
${late ? `  on cli${K}?Late { ${body("timeout", undefined, set(OFF))} }` : ""} }`;
  const adm = map ? "message Go(k: K)  queue 1  protocol { initial I  I ? Go -> I }" : `${exchange ? "" : "key a: K  "}message Go  queue 1  protocol { initial I  I ? Go -> J  J ? Go -> J }`;
  return [`type K = opaque\ncontract Adm { ${adm} }\n${cli}\nservice V { ${e ? "requires" : "provides"} cli: Cli${map ? " max 1" : ""}${dedup && !e ? " dedup" : ""}  provides adm: Adm  time { timer lag 1ms }  ${rest} }`, comp];
}

/** Checks the two components of `x`, a warning on the contract `cli`, and plays them on the runtime: null when both are proved and both wait */
async function real(cli: string, queue: number, x: TwoLoops, tmp: string, name: string, rest = "", dedup = false, prove = true, comps?: [string, string][]): Promise<string | null> {
  const { before, loop } = x.run, gens: unknown[] = [];
  for (const e of [0, 1] as const) {
    const p = comps?.[e] ?? written(cli, x.run, e, rest, dedup), r = !prove ? { result: "proved" } : check(p[0], p[1], { maxStates: 300_000 }) as { result: string; kind?: string; message?: string };
    if (r.result !== "proved") return `the component of the end that ${e ? "requires" : "provides"} is not proved: ${r.kind ?? r.message ?? r.result}`;
    gens.push(await loadGenerated(load(...p), tmp, `${name}-${e}`));
  }
  const exchange = cli.includes("key exchange"), E = exchange ? "e" : "#a", way: Outbound[][] = [[], []], alarms: Scheduled[][] = [[], []], now = { t: 1000 };
  type Rt = { receive(e: string, p: string, m: string, v: unknown[], o: object): Said; timeout(e: string, p: string, m: string, g: number, k?: unknown): Said; settle(e: string, p: string, id: string): void; snapshot(e: string): { in_flight: Record<string, string[]> } };
  type Said = { outcome: string; violation?: { kind: string } };
  const rts = [0, 1].map((e) => new Runtime(gens[e] as never, { clock: () => now.t, schedule: (t: Scheduled) => { alarms[e].push(t); }, onNotice: () => {}, output: (m: Outbound) => { if (m.port === "cli") way[e].push(m); } } as never) as unknown as Rt);
  const said = (d: Said) => (d.violation ? `violation ${d.violation.kind}` : d.outcome), fire = (e: number) => alarms[e].splice(0).map((t) => ("port" in t && t.at <= now.t ? said(rts[e].timeout(E, t.port, t.msg, t.generation, t.key)) : "none")).includes("received");
  let n = 0;
  const come = (e: number) => { const m = way[1 - e][0], d = said(rts[e].receive(E, "cli", m.msg, m.values, { id: m.id, ...(m.key !== undefined ? { key: m.key } : {}) })); if (d !== "deferred") { way[1 - e].shift(); rts[1 - e].settle(E, "cli", m.id); } return d; };
  const step = (v: Step): string | null => {
    if (v.k === "send") { const was = way[v.e].length, d = said(rts[v.e].receive(E, "adm", "Go", v.e && !exchange ? [E] : [], { id: `t${++n}` })); return d === "received" && way[v.e].length === was + 1 && way[v.e][was].msg === v.m ? null : `a send of ${v.m} is ${d}`; }
    if (v.k === "have") { if (way[1 - v.e][0]?.msg !== v.m) return `${way[1 - v.e][0]?.msg} comes, and not ${v.m}`; const d = come(v.e); return d === (v.on ? "received" : "rejected") ? null : d; }
    now.t += 5;
    way[v.e] = [];
    return fire(v.e) ? null : "the timeout does not fire";
  };
  for (const [i, v] of before.entries()) { const w = step(v); if (w) return `step ${i + 1}: ${w}`; }
  const mine = [0, 1].map((e) => loop.filter((v) => v.e === e)), at = [0, 0];
  for (let moved = true; moved; ) {
    moved = false;
    for (const e of [0, 1]) for (;;) {
      const v = mine[e][at[e] % mine[e].length], w = v.k === "have" && !way[1 - e].length ? "deferred" : step(v);
      if (w === "deferred") break;
      if (w || at[e]++ > 20 * (queue + 64) * loop.length) return `in the loops: ${w ?? "they go on"}`;
      moved = true;
    }
  }
  now.t += 1000;
  if (fire(0) || fire(1)) return "a timeout ends the wait";
  const flight = rts.map((rt) => Object.entries(rt.snapshot(E).in_flight).filter(([q]) => q.startsWith("cli")).flatMap(([, ids]) => ids).length), last = [come(0), come(1)];
  return last.every((d) => d === "deferred") && flight.every((f) => f > queue + Math.max(queue, 64)) ? null : `it ends with ${last.join(" and ")}, and ${flight.join(" and ")} messages in flight`;
}

// ---------------------------------------------------------------------------------------------------------------------

/** the two reproductions of the finding: test/two-services.ts plays their own components, and asks for this warning there */
const ONE = (rest = "", key = "key k: K", late = "?") => `contract Cli { ${key}  message H  message P  message R  message Late  ${rest}  queue 2
  protocol { initial I  I ! H -> T  T after 5ms ${late} Late -> E  I ! P -> U1  U1 ! P -> U2  U2 ? R -> U0  U0 ! P -> U1  T ! P -> V0  V0 ? R -> V1  V1 ? R -> V2  V2 ! P -> V0 } }`;
const TWO = `contract Cli { key k: K  message H  message R  message Q  message Late  queue 2
  protocol { initial I  I ! H -> T  T after 5ms ? Late -> E  T ? Q -> T1  T1 ? Q -> T2  T2 ! R -> T  I ? Q -> S0  S0 ! R -> S1  S1 ! R -> S2  S2 ? Q -> S0 } }`;
/** both ends can wait with no conversation; and only the end that provides, which no timeout ends */
const BOTH = TWO, SHUT = `contract Cli { key k: K  message Q  message R  message O  message P  message Late  queue 4
  protocol { initial I  I ? Q -> S2  I ? R -> S2  S2 ! O -> E  S2 ! P -> S3  S3 ! O -> S2  S3 after 5ms ! Late -> E } }`;
/** `cli` with a chain of `n` more states, which changes no loop */
const longer = (cli: string, n: number) => cli.replace("  queue", "  message Far  queue").replace(/ } }$/, `  ${Array.from({ length: n }, (_x, i) => `${i ? `Z${i}` : "I"} ! Far -> Z${i + 1}`).join("  ")}  Z${n} ! Far -> E } }`);
/** one loop of 216 moves, so one proportion: too long for the second advice. two proved ends wait all the same. (Their proof has more than 300,000 states: here each
 *  move of the run is one of the product, which is what makes them provable) */
const LONG = (() => {
  const u = 8, k = 12, half = Array.from({ length: k }, () => [...Array.from({ length: u }, () => "! P"), "? R"]).flat(), seq = [...half, ...Array.from({ length: k }, () => [...Array.from({ length: u }, () => "? R"), "! P"]).flat()];
  const at = (i: number) => (i % seq.length ? `S${i % seq.length}` : "I"), move = (e: 0 | 1, x: string): Step => ({ e, k: (x[0] === "!") === (e === 0) ? "send" : "have", m: x[2], on: true });
  const cli = `contract Cli { key k: K  message P  message R  message Late  queue 9
  protocol { initial I${seq.map((x, i) => `  ${at(i)} ${x} -> ${at(i + 1)}`).join("")}  ${at(half.length)} after 5ms ? Late -> E } }`;
  const before: Step[] = [...half.flatMap((x) => { const e = x[0] === "!" ? 0 : 1; return [move(e, x), move(e ? 0 : 1, x)]; }), { e: 0, k: "timeout" }];
  return { cli, queue: 9, run: { before, loop: [...seq.map((x) => move(0, x)), ...[...seq.slice(half.length), ...half].map((x) => move(1, x))] } };
})();
/** a random contract whose loops wait in several places, with a timeout in one */
const PLACE = text(random(13882)!).replace("  queue", "  message Gone  queue").replace(/ } }$/, "  U1 after 9ms ! Gone -> E } }");
/** a wait of two ends that count on no lost message: with a `loss` budget, the peer of one of them can have moved on, and that end is not proved */
const LOST = `contract Cli { key k: K  message P  message O  message Q  message R  message Late  queue 3
  protocol { initial I  I ! P -> S3  S1 ! P -> S2  S1 ! O -> I  S2 ? Q -> S2  S2 ? R -> I  S3 ? R -> S1  S3 ? Q -> E  S2 after 5ms ? Late -> E } }`, LOSS = "faults { loss 1 on cli }";
/** `LOST` with moves left out, added or changed */
function lossy(seed: number): string {
  const r = rng(seed), int = (n: number) => Math.floor(r() * n), N = ["I", "S1", "S2", "S3"], mv = [...LOST.matchAll(/(\w+) ([!?]) ([POQR]) -> (\w+)/g)].map((m) => m.slice(1, 5)).filter(() => int(8) > 0);
  for (let k = int(4); k > 0; k--) {
    const d = int(2) ? "!" : "?", a = N[int(4)], m = (d === "!" ? ["P", "O"] : ["Q", "R"])[int(2)], i = mv.findIndex((x) => x[0] === a && x[2] === m);
    if (i >= 0) mv.splice(i, 1);
    mv.push([a, d, m, [...N, "E"][int(5)]]);
  }
  return `${LOST.slice(0, LOST.indexOf("queue"))}queue ${1 + int(3)}\n  protocol { initial I  ${mv.map(([a, d, m, to]) => `${a} ${d} ${m} -> ${to}`).join("  ")}  ${N[1 + int(3)]} after 5ms ${int(2) ? "?" : "!"} Late -> E } }`;
}
/** contracts of `n` states with `ms` messages in each, at random: the search has no end on them but its count */
function dense(seed: number, n: number, ms: number, queue = 2): string {
  const r = rng(seed), int = (k: number) => Math.floor(r() * k), name = (s: number) => (s ? `S${s}` : "I");
  return text({ initial: "I", queue, moves: Array.from({ length: n }, (_x, s) => Array.from({ length: ms }, (_y, m): C["moves"][number] => [name(s), m % 2 ? "!" : "?", `M${m}`, name(m || s === n - 1 ? int(n) : s + 1)])).flat(), timeouts: Array.from({ length: n - 1 }, (_x, s) => [name(s + 1), "?", "Late"]) });
}
/** the steps that all the contracts of a service may take: the count, and what each may go past it in its last play */
const STEPS = 510_000;
/** What is wrong with the count of the steps: one for all the contracts of a service, the same to each, whatever their order; and each message looked at is in it */
function countOf(by: typeof loopWarnings, G: typeof Graph): string | null {
  const five = [dense(1, 5, 14), dense(2, 5, 14), text(random(19589)!), dense(3, 5, 14), dense(4, 5, 14)].map((cli, i) => cli.replace("contract Cli", `contract Cli${i}`));
  const service = (order: number[], ports = order) => buildModel(parse(`type K = opaque\n${order.map((i) => five[i]).join("\n")}\nservice V { ${ports.map((i, n) => `provides p${n}: Cli${i}`).join("  ")}  time { timer lag 1ms } }`), null).service;
  const steps = (order: number[], ports?: number[]) => { const m = { work: 0 }, on = by(service(order, ports), m).map((w) => w.values.contract).join(); return { on, work: m.work }; };
  const was = steps([0, 1, 2, 3, 4]);
  if (was.work > STEPS || was.work < 490_000) return `${was.work} steps for five contracts`;
  for (const order of [[4, 3, 2, 1, 0], [2, 0, 1, 3, 4], [0, 1, 3, 4, 2]]) { const x = steps(order); if (x.on !== "Cli2" || x.work !== was.work) return `in the order ${order}: warned of ${x.on || "none"}, ${x.work} steps, and ${was.work} in the other`; }
  const one = steps([2]), two = steps([2], [2, 2, 2]);
  if (two.work !== one.work || two.on !== "Cli2,Cli2,Cli2") return `one contract on three ports: ${two.work} steps, and ${one.work} on one; warned of ${two.on}`;
  const g = new G(contractOf(dense(5, 3, 400)), false), before = g.work;
  let looked = 0;
  for (const xs of g.sends.flat()) { const all = [...xs]; xs[Symbol.iterator] = function* () { for (const x of all) { looked++; yield x; } } as never; }
  g.start();
  return looked >= 800 && g.work - before >= looked ? null : `${looked} messages looked at, in ${g.work - before} steps`;
}
/** Every loop of the contract has one proportion of messages, 8 of one end for each of the other, in at most 33 states; and one end is timed out 88 times, each time before it takes
 *  what the other sent: the two proved ends wait. So that advice is for one timeout */
const MANY = (() => {
  const u = 8, chain = 12, queue = 12, C = queue + 64, s = (i: number) => (i ? `S${i}` : "I"), y = (i: number) => (i ? `Y${i}` : `X${chain}`), up = Array.from({ length: u }, (_x, i) => i);
  const cli = `contract Cli { key exchange  message P  message R  message X  message Late  queue ${queue}
  protocol { initial I  ${[...up.map((i) => `${s(i)} ! P -> ${s(i + 1)}`), `${s(u)} ? R -> I`, ...Array.from({ length: chain }, (_x, i) => `${i ? `X${i}` : s(u)} ? X -> X${i + 1}`), ...up.map((i) => `${y(i)} ! P -> ${y(i + 1)}`), `${y(u)} ? R -> ${y(0)}`].join("  ")}  ${s(u - 1)} after 5ms ? Late -> E } }`;
  const move = (e: 0 | 1, k: "send" | "have", m: string): Step => ({ e, k, m, on: true }), before: Step[] = [];
  let got = 0, out = 0, times = 0;
  for (let done = false; !done; ) {
    for (let i = 0; i < u - 1 && !done; i++) {
      before.push(move(0, "send", "P"), move(1, "have", "P"));
      if (++got % u) continue;
      if (out === C) done = true; else { before.push(move(1, "send", "R")); out++; }
    }
    times++;
    before.push({ e: 0, k: "timeout" });
  }
  for (let i = 0; i < chain; i++) before.push(move(1, "send", "X"));
  const loop = [...up.map(() => move(0, "send", "P")), move(0, "have", "R"), ...up.map(() => move(1, "have", "P")), move(1, "send", "R")];
  const svc = (e: number) => `type K = opaque\ncontract Adm { message Go  queue 1  protocol { initial I  I ? Go -> J  J ? Go -> J } }\n${cli}\nservice V { ${e ? "requires" : "provides"} cli: Cli  provides adm: Adm  time { timer lag 1ms } }`;
  const comps: [string, string][] = [[svc(0), `component C for V { var r: int[0..${times}] = 0  var p: int[0..8] = 0  var off: bool = false
  on adm?Go { if off { } else { if r < ${times} { if p < 7 { p = p + 1  send cli!P } } else { if p < 8 { p = p + 1  send cli!P } } } }
  on cli?R { if r == ${times} and p == 8 { p = 0 } else { off = true } }
  on cli?X { off = true }
  on cli?Late { if r < ${times} { r = r + 1  p = 0 } else { off = true } } }`], [svc(1), `component C for V { var g: int[0..8] = 0  var n: int[0..${out}] = 0  var x: int[0..${chain}] = 0  var off: bool = false
  on adm?Go { if off { } else { if x == ${chain} { if g == 8 { g = 0  send cli!R } } else { if g == 8 { if n < ${out} { n = n + 1  g = 0  send cli!R } else { if x < ${chain} { x = x + 1  if x == ${chain} { g = 0 }  send cli!X } } } } } }
  on cli?P { if g < 8 { g = g + 1 } else { off = true } } }`]];
  return { cli, queue, times, run: { before, loop }, comps };
})();
/** contracts with their budgets, and whether they are warned of */
const DIRECTED: [string, string, string, boolean][] = [
  ["the end that timed out opens the key again", ONE(), "", true],
  ["a late message opens the key again", TWO, "", true],
  ["the same with 'key exchange'", ONE("", "key exchange"), "", true],
  ["a 'loss' budget", ONE(), "faults { loss 1 on cli }", true],
  ["a 'dup' budget of 0", ONE(), "faults { dup 0 on cli }", true],
  ["a 'dup' budget: no message is held back", ONE(), "faults { dup 1 on cli }", false],
  ["a 'reorder' budget: the same", ONE(), "faults { reorder 1 on cli }", false],
  ["'order none': the same", ONE("order none"), "", false],
  ["no timeout", ONE().replace("T after 5ms ? Late -> E", "").replace("message Late", ""), "", false],
  ["a timeout wherever the end that timed out waits", ONE().replace("U2 ? R -> U0", "U2 ? R -> U0  U2 after 9ms ? Late -> E"), "", false],
  ["a timeout wherever the other end waits", ONE("message Gone").replace("V2 ! P -> V0", "V2 ! P -> V0  V2 after 9ms ! Gone -> E"), "", false],
  ["a timeout of the other end where it sends", ONE("message Gone").replace("V0 ? R -> V1", "V0 ? R -> V1  V0 after 9ms ! Gone -> E"), "", true],
  ["the two loops with as many messages each way", ONE().replace("V1 ? R -> V2  V2 ! P -> V0", "V1 ! P -> V2  V2 ! P -> V0"), "", false],
  ["an end that waits with no conversation", SHUT, "", true],
  ["a timeout in one of the places of a loop, the one where it would stand", PLACE, "", false],
  ["255 messages in a row", wide(255), "", false],
  ["300 messages in a row: more places of the peer than the search takes up", wide(300), "", false],
  ["the same with a 'loss' budget", wide(300), "faults { loss 1 on cli }", false],
];
/** The contract `cli` changed as the advice of the text `says`: the timeouts it asks for, and the same proportion each way, by an answer to each message. Null: not given */
function followed(cli: string, says: string): { timeouts: string | null; even: string | null } {
  const g = /give the end that (provides|requires) it a contract timeout in (?:the state|each of the states) ((?:'\w+'(?:, )?)+)/.exec(says), moves = [...cli.matchAll(/(\w+) ([!?]) (\w+) -> (\w+)/g)].filter((m) => !/after \d+ms $/.test(cli.slice(0, m.index)) && !/^\d+ms$/.test(m[1]));
  const dir = g?.[1] === "provides" ? "?" : "!", timeouts = g && cli.replace("  queue", "  message Gone  queue").replace(/ } }$/, `${[...g[2].matchAll(/\w+/g)].map(([s]) => `  ${s} after 9ms ${dir} Gone -> E`).join("")} } }`);
  let n = 0;
  const even = /at most 33 states/.test(says) ? cli.replace("  queue", "  message Yes  message Sure  queue").replace(/(\w+) ([!?]) (\w+) -> (\w+)/g, (all, s: string, d: string, m: string, to: string) => (moves.some((x) => x[0] === all) && !/^\d+ms$/.test(s) ? `${s} ${d} ${m} -> Y${++n}  Y${n} ${d === "!" ? "? Yes" : "! Sure"} -> ${to}` : all)) : null;
  return { timeouts, even };
}
/** the contract `cli` for the judge */
function readBack(cli: string): C {
  const protocol = cli.slice(cli.indexOf("protocol"));
  return { initial: /initial (\w+)/.exec(protocol)![1], queue: Number(/queue (\d+)/.exec(cli)![1]), timeouts: [...protocol.matchAll(/(\w+) after \d+ms ([!?]) (\w+) -> \w+/g)].map((m) => [m[1], m[2] as Dir, m[3]]),
    moves: [...protocol.replace(/\w+ after \d+ms [!?] \w+ -> \w+/g, "").matchAll(/(\w+) ([!?]) (\w+) -> (\w+)/g)].map((m) => [m[1], m[2] as Dir, m[3], m[4]]) };
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-two-loops-")), root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  try {
    console.log("[written contracts]");
    for (const [what, cli, rest, warned] of DIRECTED) line((loopWarnings(model(cli, rest)).length > 0) === warned, `${what}: ${warned ? "a warning" : "none"}`);
    for (const [n, [what, cli]] of DIRECTED.filter((d) => d[3] && !d[2]).entries()) { const x = twoLoops(contractOf(cli))!, w = await real(cli, readBack(cli).queue, x, tmp, `d${n}`); line(!w, `${what}: played to the wait${w ? `: ${w}` : ""}`); }
    {
      const x = check(...written(ONE(), twoLoops(contractOf(ONE()))!.run, 0)) as { result: string; warnings?: string[]; warning_codes?: { code: string; values: Record<string, unknown> }[] }, [c] = x.warning_codes ?? [], [w] = x.warnings ?? [];
      line(x.result === "proved" && x.warnings?.length === 1 && x.warning_codes?.length === 1 && c?.code === "warning.two_loops", `viz check: proved, with one warning, ${c?.code}`);
      line(JSON.stringify(c?.values) === JSON.stringify({ port: "cli", contract: "Cli", timeout: "T after 5ms ? Late -> E", at: "provides", provides: ["U0 ! P -> U1", "U1 ! P -> U2", "U2 ? R -> U0"], requires: ["V1 ? R -> V2", "V2 ! P -> V0", "V0 ? R -> V1"], add_timeouts: { at: "provides", states: ["U2", "V0", "V1"] } })
        && !!w?.includes("T after 5ms ? Late -> E") && w.includes("U0 ! P -> U1, U1 ! P -> U2, U2 ? R -> U0") && w.includes("V1 ? R -> V2, V2 ! P -> V0, V0 ? R -> V1"), `it names the timeout and the two loops: ${JSON.stringify(c?.values)}`);
      const now = Date.now;
      let t = 0, ms: unknown;
      // (each reading is a second after the one before: the one between the two searches is in neither)
      try { Date.now = () => (t += 1000); ms = (check(...written(ONE(), twoLoops(contractOf(ONE()))!.run, 0), { timing: true }) as { ms?: number }).ms; } finally { Date.now = now; }
      line(ms === t - 2000, `its time is that of both searches: ${String(ms)} ms of ${t - 2000}`);
    }

    for (const [what, rest, dedup] of [["dedup", "", true], ["a loss budget", "faults { loss 1 on cli }", false], ["a loss budget and dedup", "faults { loss 1 on cli }", true]] as const) for (const [n, cli] of [ONE(), TWO].entries()) {
      const x = twoLoops(contractOf(cli), !!rest), w = x ? await real(cli, 2, x, tmp, `l${n}${dedup ? "d" : ""}${rest ? "l" : ""}`, rest, dedup) : "no warning";
      line(!w, `${what}, reproduction ${n + 1}: played to the wait${w ? `: ${w}` : ""}`);
    }

    console.log("[the advice]");
    /** the text of the warning on a contract, or none */
    const says = (cli: string, by = loopWarnings) => by(model(cli))[0]?.text ?? "", advice = (cli: string) => says(cli).split("To prevent it, ")[1] ?? "none";
    line(advice(SHUT).startsWith("give the end that requires it a contract timeout in the state 'S2', where") && !advice(SHUT).includes("'I'"), `an end that waits with no conversation is not told to give it a timeout: ${advice(SHUT)}`);
    line(!advice(BOTH).includes("timeout in") && advice(BOTH).startsWith("give every loop"), `where both ends can: ${advice(BOTH)}`);
    line(advice(longer(BOTH, 40)).startsWith("do without the timeouts") && advice(longer(ONE(), 40)).includes("timeout in") && !advice(longer(ONE(), 40)).includes("every loop"), `with more than 33 states: ${advice(longer(BOTH, 40))}`);
    {
      const g = new Graph(contractOf(LONG.cli), false), name = (m: string) => [...g.text].find(([, x]) => x.slice(2) === m)![0];
      let s: ReturnType<Graph["step"]> = g.start();
      const make = (v: Step) => { s &&= g.step(s, v.k === "timeout" ? { ...v, n: 0 } : { e: v.e, k: v.k, m: name(v.m) }); };
      for (const v of LONG.run.before) make(v);
      // (each goes on in its loop up to where the runtime holds its peer's next message back)
      const bound = LONG.queue + 64, todo = [0, 1].map((e) => LONG.run.loop.filter((v) => v.e === e));
      for (let moved = true; moved; ) { moved = false; for (const [e, xs] of todo.entries()) while (s && xs.length && (xs[0].k !== "have" || (s.way[1 - e].length && s.way[e].length <= bound))) { make(xs.shift()!); moved = true; } }
      if (s?.way.some((x) => x.length <= bound)) s = null;
      const w = s ? await real(LONG.cli, LONG.queue, LONG as unknown as TwoLoops, tmp, "long", "", false, false) : "it is no run of the product";
      line(!w, `a contract of ${contractOf(LONG.cli).trans.size} states with one proportion: two proved ends wait, so the bound is needed${w ? `: ${w}` : ""}`);
      const many = await real(MANY.cli, MANY.queue, MANY as unknown as TwoLoops, tmp, "many", "", false, true, MANY.comps), { size } = contractOf(MANY.cli).trans;
      line(!many && size <= 33 && MANY.times === 88 && !says(MANY.cli) && [BOTH, ONE()].every((x) => advice(x).includes("after one timeout") === (x === BOTH)), `${size} states with one proportion, and ${MANY.times} timeouts: two proved ends wait, so the text says that it is for one${many ? `: ${many}` : ""}`);
    }

    console.log("[what it costs, in steps]");
    {
      const steps = (cli: string, queue: number) => { const m = { work: 0 }; twoLoops(contractOf(cli.replace(/queue \d+/, `queue ${queue}`)), false, m); return m.work; };
      const STREAM = `contract Cli { key k: K  message Go  message P  message Ping  message End  message Late  queue 2
  protocol { initial I  I ? Go -> S  S ! P -> S  S ? Ping -> S  S after 5s ? Late -> E  S ! End -> E } }`;
      const usual: [string, string][] = [["a stream", STREAM], ...DIRECTED.filter((d) => !d[2] && d[1] !== PLACE && !d[0].includes("in a row")).map((d): [string, string] => [d[0], d[1]])], most = Math.max(...usual.flatMap(([, cli]) => [2, 8, 1000].map((q) => steps(cli, q))));
      line(most <= 60_000, `${usual.length} usual contracts with a queue of 2, 8 and 1,000: ${most} at most`);
      line(usual.every(([, cli]) => steps(cli, 8) === steps(cli, 20_000)), "the same for a queue of 8 and of 20,000");
      const r = rng(7), int = (n: number) => Math.floor(r() * n), top = Math.max(...Array.from({ length: 30 }, (_x, k) => dense(100 + k, 4 + int(20), 3 + int(12), [2, 8, 64][int(3)])).concat(dense(5, 2, 400), dense(6, 5, 400)).map((cli) => { const m = { work: 0 }; twoLoops(contractOf(cli), false, m); return m.work; }));
      line(top > 490_000 && top <= STEPS, `32 dense contracts of up to 23 states and 400 messages: ${top} at most`);
      const w = countOf(loopWarnings, Graph);
      line(!w, `five contracts on one service: one count, the same to each, in any order; a contract on three ports is searched once; each message looked at is counted${w ? `: ${w}` : ""}`);
    }

    console.log("[the contracts of std, the examples and the conformance cases]");
    {
      let services = 0, timed = 0;
      const dirs = ["examples", "test/conformance/cases"].flatMap((d) => fs.readdirSync(path.join(root, d)).map((x) => path.join(root, d, x))), warned: string[] = [];
      for (const dir of dirs) {
        const f = path.join(dir, "service.viz");
        if (!fs.existsSync(f)) continue;
        const { service } = buildModel(parse(fs.readFileSync(f, "utf8")), null);
        services++;
        for (const p of service.ports) { if (p.contract.timeouts) timed++; if (twoLoops(p.contract)) warned.push(`${path.basename(dir)}, ${p.name}`); }
      }
      const std = fs.readFileSync(path.join(root, "packages/vizlang/std/broker.viz"), "utf8");
      line(services > 40 && timed >= 2 && !warned.length && !/\bafter\b[^\n]*->/.test(std.replace(/\/\/[^\n]*/g, "")), `${services} services, ${timed} ports whose contract has a timeout, and std, which has none: no warning (${warned.join("; ")})`);
    }

    console.log("[random contracts]");
    const bad = Array.from({ length: 1500 }, (_x, k) => [k + 1, viewsOf(Graph, k + 1)] as const).filter(([, w]) => w);
    line(!bad.length, `1500 walks: the view of each end has all that its model has, and what its runtime is taken to know, nothing more${bad.slice(0, 3).map(([k, w]) => `\n    seed ${k}: ${w}`).join("")}`);
    const uneven = Array.from({ length: 4000 }, (_x, k) => [k + 1, standOf(stand, k + 1)] as const).filter(([, w]) => w);
    line(!uneven.length, `4000 pairs of loops: the count of the messages is the plain one, and no longer for a bound of 2,000,000,000${uneven.slice(0, 3).map(([k, w]) => `\n    seed ${k}: ${w}`).join("")}`);
    /** by seed: whether the contract is warned of */
    const found = new Map<number, boolean>(), contracts = new Map<number, [C, string, RContract]>();
    for (let seed = 1; seed <= 1500; seed++) {
      const c = random(seed)!, cli = text(c);
      let ct: RContract;
      try { ct = contractOf(cli); } catch { continue; }
      contracts.set(seed, [c, cli, ct]);
      found.set(seed, !!twoLoops(ct));
    }
    const warned = [...found].filter(([, w]) => w).map(([s]) => s), t0 = performance.now();
    line(warned.length >= 8, `of ${found.size} contracts, ${warned.length} are warned of`);
    const wrong: string[] = [], counts = { waits: 0, none: 0, "too large": 0 };
    const judged = async (seed: number, c: C, ct: RContract) => { const j = judge(c, 5, 1), w = !!twoLoops(ct); counts[j]++; if (w ? j === "none" : j === "waits") wrong.push(`seed ${seed}: ${w ? "warned" : "not warned"}, and the judge says ${j}: ${text(c)}`); };
    for (const seed of warned) await judged(seed, contracts.get(seed)![0], contracts.get(seed)![2]);
    for (let seed = FROM, n = 0; n < SEEDS; seed++) { const c = random(seed)!; let ct: RContract; try { ct = contractOf(text(c)); } catch { continue; } n++; if (!(FROM === 1 && found.get(seed))) await judged(seed, c, ct); }
    line(!wrong.length, `the judge agrees on ${counts.waits + counts.none}: ${counts.waits} with the wait and ${counts.none} without; ${counts["too large"]} are too large for it (~${((performance.now() - t0) / 1000).toFixed(0)} s)${wrong.map((x) => `\n    ${x}`).join("")}`);
    // (the wider sample, of which only the contracts that were warned of are kept)
    const SEEN = [1294, 10667, 11421, 12589, 13146, 14899, 15698, 33348, 33925, 35293, 47687, 52290, 83538];
    line(SEEN.every((s) => twoLoops(contractOf(text(random(s)!)))), `${SEEN.length} more, of those that take the longest search`);
    {
      const bad: string[] = [], told = { timeouts: 0, even: 0, given: 0, neither: 0 };
      for (const seed of [...warned, ...SEEN]) {
        const cli = text(random(seed)!), f = followed(cli, says(cli)), given = !!f.even;
        // (the proportion is tried on each, given or not)
        f.even ??= followed(cli, "at most 33 states").even;
        if (!f.timeouts && !given) told.neither++;
        if (f.timeouts) { told.timeouts++; if (says(f.timeouts)) bad.push(`seed ${seed}: warned with the timeouts`); const j = judge(readBack(f.timeouts), 5, 1, 6000); if (j === "waits") bad.push(`seed ${seed}: the judge has the wait with the timeouts`); }
        if (f.even && contractOf(f.even).trans.size > 33) { if (given) bad.push(`seed ${seed}: too many states`); } else if (f.even) { told.even++; if (given) told.given++; if (says(f.even)) bad.push(`seed ${seed}: warned with one proportion`); }
      }
      line(!bad.length && told.timeouts > 10 && told.even > 10 && told.given > 1, `the advice followed on ${warned.length + SEEN.length}: ${told.timeouts} with timeouts, ${told.even} with one proportion (${told.given} are told so), ${told.neither} with neither: no warning after it, and the judge has no wait with the timeouts${bad.map((x) => `\n    ${x}`).join("")}`);
    }
    let n = 0;
    for (const seed of warned) for (const how of ["key k: K", "key exchange"]) {
      const c = random(seed)!, cli = text(c).replace("key k: K", how), x = twoLoops(contractOf(cli)), w = x ? await real(cli, c.queue, x, tmp, `s${seed}-${how === "key exchange" ? "x" : "k"}`) : null;
      if (w) line(false, `seed ${seed}, ${how}: ${w}`); else if (x) n++;
    }
    line(n > warned.length, `${n} of the runs found, keyed and with 'key exchange': two proved components, played on the runtime to the wait`);
    // (the view of an end has a message of its peer that was lost)
    line(!twoLoops(contractOf(LOST), true) && !!twoLoops(contractOf(LOST)), "a wait that a lost message would keep from one of the ends: warned of without a 'loss' budget, and not with it");
    const lost: string[] = [];
    let drawn = 0, wrongs = 0;
    for (const cli of [...[...warned, ...SEEN].map((s) => text(random(s)!)), ...Array.from({ length: 3000 }, (_x, k) => lossy(k + 1))]) {
      let ct: RContract;
      try { ct = contractOf(cli); } catch { continue; }
      drawn++;
      const x = twoLoops(ct, true);
      if (!x) continue;
      lost.push(cli);
      const w = await real(cli, readBack(cli).queue, x, tmp, `b${drawn}`, LOSS);
      if (w) { wrongs++; line(false, `with a 'loss' budget, ${cli}: ${w}`); }
    }
    line(!wrongs && lost.length > 20, `with a 'loss' budget, ${lost.length} of ${drawn} contracts are warned of: each of the two components is proved with the budget, and they are played to the wait`);

    console.log("[mutations]");
    const T = "check/two-loops.ts" as const, X = "check/explore.ts" as const;
    const SHORT = "if (spots.every((xs) => xs.every((x) => !x.takes || x.stays))) return true;";
    const MUTATIONS: Mutation[] = [
      { name: "a peer in more places than are taken up, at the start", file: T, from: "if (!s0) return null;", to: "" },
      { name: "a fifth of the steps", file: T, from: "WORK = 500_000", to: "WORK = 100_000" },
      { name: "queues of up to 2 only", file: T, from: "ROOM = 3, MOST = 8", to: "ROOM = 2, MOST = 2" },
      { name: "the end with the longer word moves", file: T, from: "s.way[e].length > s.way[1 - e].length) continue", to: "s.way[e].length < s.way[1 - e].length) continue" },
      { name: "words that agree in the first turn only", file: T, from: "!== had[i % had.length]) return false;", to: "!== had[i % had.length]) { if (i < had.length) return false; break; }" },
      { name: "a timeout asked of an end that waits with no conversation", file: T, from: "return takes(g.init) ? null : g", to: "return g" },
      { name: "one proportion advised for any number of states", file: T, from: "EVEN = 33", to: "EVEN = 1000" },
      { name: "a queue with one place more", file: T, from: "this.Q = queue;", to: "this.Q = queue + 1;" },
      { name: "a message turned away that the component is taken to know of", file: T, from: "(this.loss || !mine.has(m) || (this.refuses && e === 1 && p === CLOSED))", to: "(this.loss || (this.refuses && e === 1 && p === CLOSED))" },
      { name: "a lost message of the peer that the component is taken to know of", file: T, from: "(this.loss || !mine.has(m)", to: "(!mine.has(m)" },
      { name: "a count for each contract", file: T, from: "const to = Math.floor(left / open.length);", to: "const to = WORK;" },
      { name: "all the steps to the first contract", file: T, from: "work[i] < until; )", to: "work.reduce((a, b) => a + b, 0) < WORK; )" },
      { name: "messages looked at that are not counted", file: T, from: "this.work += this.sends[1 - e][s].length; ", to: "" },
      { name: "a search for each port", file: X, from: "ids = [...new Set(ports.map((p) => p.id))]", to: "ids = ports.map((p) => p.id)" },
      { name: "the proportion advised with no word on one timeout", file: X, from: " after one timeout,", to: "," },
      { name: "an opening refused at max that the component is taken to know of", file: T, from: "(this.refuses && e === 1 && p === CLOSED)", to: "false" },
      { name: "a peer that sends from the middle of a conversation that is over", file: T, from: "if (sure && x.p === CLOSED && !left && s !== this.init) return;", to: "" },
      { name: "a timeout's end keeps what it knew", file: T, from: "to = this.end(e, CLOSED, [this.init * (this.Q + 1)], \"\");", to: "to = this.end(e, CLOSED, x.view, x.tail);" },
      { name: "a timeout that ends the wait is not seen", file: T, from: " && (x.p === CLOSED || !g.timeouts[x.p][e].length) });", to: " });" },
      { name: "a wait wherever the bound comes", file: T, from: "if (spots.every((xs) => xs.every((x) => !x.takes || x.stays))) return true;", to: "return true;" },
      { name: "a message that the state turns away waits too", file: T, from: "        if (x.takes) {", to: "        {" },
      { name: "turns made at once past where an answer changes", file: T, from: "times = Math.min(...[0, 1]", to: "times = 1 + Math.min(...[0, 1]" },
      { name: "a timeout of the other end", file: T, from: "return [of(\"?\"), of(\"!\")];", to: "return [of(\"!\"), of(\"?\")];" },
      { name: "a port with a dup budget", file: X, from: " || has(\"dup\", name) ||", to: " ||" },
      { name: "a port with a reorder budget", file: X, from: " || has(\"reorder\", name)", to: "" },
      { name: "a port with no order", file: X, from: "ct.orderNone || ", to: "" },
      { name: "a budget of 0 read as one", file: X, from: "f.kind === kind && f.n !== 0", to: "f.kind === kind" },
    ];
    await eachMutant(MUTATIONS, async (m, _check, load) => {
      const M = (await load(T)) as { twoLoops: typeof twoLoops; Graph: typeof Graph; stand: typeof stand }, E = (await load(X)) as { loopWarnings: typeof loopWarnings };
      const warns = (cli: string, rest: string): boolean | string => { try { return E.loopWarnings(model(cli, rest)).length > 0; } catch (e) { return (e as Error).message; } };
      let why: string | undefined = DIRECTED.map(([what, cli, rest, w]) => { const x = warns(cli, rest); return x === w ? "" : typeof x === "string" ? `${what}: ${x}` : what; }).find((x) => x);
      for (const cli of [SHUT, BOTH, longer(ONE(), 40), longer(BOTH, 40)]) if (!why && says(cli, E.loopWarnings) .split("To prevent it, ")[1] !== says(cli).split("To prevent it, ")[1]) why = `the advice: ${says(cli, E.loopWarnings).split("To prevent it, ")[1]}`;
      for (let k = 1; !why && k <= 4000; k++) { const w = standOf(M.stand, k); if (w) why = `loops ${k}: ${w}`; }
      for (let k = 1; !why && k <= 1500; k++) { const w = viewsOf(M.Graph, k); if (w) why = `walk ${k}: ${w}`; }
      why ??= countOf(E.loopWarnings, M.Graph) ?? undefined;
      for (const cli of why ? [] : [LOST, ...lost]) { const x = M.twoLoops(contractOf(cli), true), w = x ? await real(cli, readBack(cli).queue, x, tmp, `n${MUTATIONS.indexOf(m)}-${lost.indexOf(cli)}`, LOSS) : null; if (w) { why = `with a loss budget: ${w}`; break; } }
      for (const [seed, w] of why ? [] : [...found, ...SEEN.map((s) => [s, true] as const)]) {
        const c = random(seed)!, cli = text(c);
        let x: TwoLoops | null;
        try { x = M.twoLoops(contractOf(cli)); } catch (e) { why = `seed ${seed}: ${(e as Error).message}`; break; }
        if (!!x !== w) { const j = judge(c, 5, 1); why = `seed ${seed}: ${x ? "warned" : "not warned"}, and the judge says ${j}`; if (j === (x ? "none" : "waits")) break; why = undefined; continue; }
        if (x && w) { const r = await real(cli, c.queue, x, tmp, `m${MUTATIONS.indexOf(m)}-${seed}`); if (r) { why = `seed ${seed}: ${r}`; break; } }
      }
      line(!!why, `${m.name}: ${why ?? "nothing fails"}`);
    });
    // what is left out before the search has no warning with it either
    await eachMutant([{ name: "no contract left out", file: T, from: "if (rest.some((x) => x && !x.length) || (few && even(g))) return [null, g.work];", to: "" }], async (_m, _check, load) => {
      const M = (await load(T)) as { twoLoops: typeof twoLoops }, bad: string[] = [];
      let left = 0, n = 0;
      const same = (cli: string) => { const m = { work: 0 }, all = { work: 0 }, ct = contractOf(cli), a = !!twoLoops(ct, false, m); n++; if (!!M.twoLoops(ct, false, all) !== a) bad.push(cli); if (m.work < all.work) left++; };
      for (const [, cli] of contracts.values()) same(cli);
      for (const seed of [...warned, ...SEEN]) { const cli = text(random(seed)!), f = followed(cli, says(cli)); for (const x of [f.timeouts, f.even]) if (x) same(x); }
      line(!bad.length && left > 30, `${left} of ${n} contracts are left out before the search, and it finds nothing on them${bad.map((x) => `\n    ${x}`).join("")}`);
    });
    // and the count of the messages says the same as the line before it
    await eachMutant([{ name: "the count alone", file: T, from: SHORT, to: "" }], async (_m, _check, load) => {
      const M = (await load(T)) as { twoLoops: typeof twoLoops }, bad = [...DIRECTED.map((d) => d[1]), ...[...warned, ...SEEN].map((s) => text(random(s)!))].filter((cli) => JSON.stringify(M.twoLoops(contractOf(cli))) !== JSON.stringify(twoLoops(contractOf(cli))));
      line(!bad.length, `the count of the messages gives the same runs${bad.map((x) => `\n    ${x}`).join("")}`);
    });
    // the rest of a result is the same without it
    await eachMutant([{ name: "no warning at all", file: X, from: ", ...loopWarnings(service)];", to: "];" }], (_m, plain) => {
      const p = [0, 1].map((e) => written(ONE(), twoLoops(contractOf(ONE()))!.run, e as 0 | 1)), bad: [string, string] = [p[0][0], p[0][1].replace("send cli!P }", "send cli!P  send cli!P }")];
      for (const [svc, comp] of [...p, bad]) { const { warnings, warning_codes, ...rest } = check(svc, comp) as unknown as Record<string, unknown>; line(!!warnings && !!warning_codes && JSON.stringify(rest) === JSON.stringify(plain(svc, comp)), `a result (${String(rest.result)}) is the same but for its warning`); }
    });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log(failed ? `\n${failed} FAILED` : "\ntwo loops: all passed");
  process.exit(failed ? 1 : 0);
}
await main();
