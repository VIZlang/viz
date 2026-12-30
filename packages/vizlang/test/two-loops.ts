// The warning of L0-F15 (docs/design/durable-l0.md, "The warning of the checker"; src/check/two-loops.ts): two loops of a contract in which two services,
// each proved, wait for each other for ever once a contract timeout parted them.
//   - what is warned of happens: from the run found, two components are written; `viz check` proves each, and the runtime plays them to the wait;
//   - a judge that is written apart (every run of the two ends, with every world of the model of each, and a small bound) agrees on random contracts,
//     both ways: it finds the wait where there is a warning, and none where there is none;
//   - no contract of std, of the examples and of the conformance cases is warned of;
//   - the warning changes nothing else of a result; and mutations.
//   tsx test/two-loops.ts [--seeds N] [--from K]   (N random contracts for the judge in place of the usual number, from the seed K)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { loopWarnings } from "../src/check/explore.js";
import { check } from "../src/check/oracle.js";
import { Graph, twoLoops, type Step, type TwoLoops } from "../src/check/two-loops.js";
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
  let s = g.start(), told = [g.none(), g.none()];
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

// ---------------------------------------------------------------------------------------------------------------------
// The two components of a run, and the runtime

/** The service and the component of end `e` that does its part of the run, and goes on in its loop. Each send waits for a `Go` of the port `adm`. Once something comes that
 *  is not of the run, it sends no more. The end that provides has an instance for each key; the other a map with the one key it goes on with. */
function written(cli: string, run: TwoLoops["run"], e: 0 | 1): [string, string] {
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
  return [`type K = opaque\ncontract Adm { ${adm} }\n${cli}\nservice V { ${e ? "requires" : "provides"} cli: Cli${map ? " max 1" : ""}  provides adm: Adm  time { timer lag 1ms } }`, comp];
}

/** Checks the two components of `x`, a warning on the contract `cli`, and plays them on the runtime: null when both are proved and both wait */
async function real(cli: string, queue: number, x: TwoLoops, tmp: string, name: string): Promise<string | null> {
  const { before, loop } = x.run, gens: unknown[] = [];
  for (const e of [0, 1] as const) {
    const p = written(cli, x.run, e), r = check(p[0], p[1], { maxStates: 300_000 }) as { result: string; kind?: string; message?: string };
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
  now.t += 5;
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
];

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-two-loops-")), root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  try {
    console.log("[written contracts]");
    for (const [what, cli, rest, warned] of DIRECTED) line((loopWarnings(model(cli, rest)).length > 0) === warned, `${what}: ${warned ? "a warning" : "none"}`);
    for (const [n, [what, cli]] of DIRECTED.filter((d) => d[3] && !d[2]).entries()) { const x = twoLoops(contractOf(cli))!, w = await real(cli, 2, x, tmp, `d${n}`); line(!w, `${what}: played to the wait${w ? `: ${w}` : ""}`); }
    {
      const x = check(...written(ONE(), twoLoops(contractOf(ONE()))!.run, 0)) as { result: string; warnings?: string[]; warning_codes?: { code: string; values: Record<string, unknown> }[] }, [c] = x.warning_codes ?? [], [w] = x.warnings ?? [];
      line(x.result === "proved" && x.warnings?.length === 1 && x.warning_codes?.length === 1 && c?.code === "warning.two_loops", `viz check: proved, with one warning, ${c?.code}`);
      line(JSON.stringify(c?.values) === JSON.stringify({ port: "cli", contract: "Cli", timeout: "T after 5ms ? Late -> E", at: "provides", provides: ["U0 ! P -> U1", "U1 ! P -> U2", "U2 ? R -> U0"], requires: ["V1 ? R -> V2", "V2 ! P -> V0", "V0 ? R -> V1"] })
        && !!w?.includes("T after 5ms ? Late -> E") && w.includes("U0 ! P -> U1, U1 ! P -> U2, U2 ? R -> U0") && w.includes("V1 ? R -> V2, V2 ! P -> V0, V0 ? R -> V1"), `it names the timeout and the two loops: ${JSON.stringify(c?.values)}`);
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
    let n = 0;
    for (const seed of warned) for (const how of ["key k: K", "key exchange"]) {
      const c = random(seed)!, cli = text(c).replace("key k: K", how), x = twoLoops(contractOf(cli)), w = x ? await real(cli, c.queue, x, tmp, `s${seed}-${how === "key exchange" ? "x" : "k"}`) : null;
      if (w) line(false, `seed ${seed}, ${how}: ${w}`); else if (x) n++;
    }
    line(n > warned.length, `${n} of the runs found, keyed and with 'key exchange': two proved components, played on the runtime to the wait`);

    console.log("[mutations]");
    const T = "check/two-loops.ts" as const, X = "check/explore.ts" as const;
    const MUTATIONS: Mutation[] = [
      { name: "a search that stops at 6,000 nodes", file: T, from: "(i < NODES || work < WORK)", to: "i < NODES" },
      { name: "a queue with one place more", file: T, from: "this.Q = ct.queue;", to: "this.Q = ct.queue + 1;" },
      { name: "a message turned away that the component is taken to know of", file: T, from: "(!mine.has(m) || (this.refuses && e === 1 && p === CLOSED))", to: "(this.refuses && e === 1 && p === CLOSED)" },
      { name: "an opening refused at max that the component is taken to know of", file: T, from: "(this.refuses && e === 1 && p === CLOSED)", to: "false" },
      { name: "a peer that sends from the middle of a conversation that is over", file: T, from: "if (sure && x.p === CLOSED && !left && s !== this.init) return;", to: "" },
      { name: "a timeout's end keeps what it knew", file: T, from: "to = this.end(e, CLOSED, [this.init * (this.Q + 1)], \"\");", to: "to = this.end(e, CLOSED, x.view, x.tail);" },
      { name: "a timeout that ends the wait is not seen", file: T, from: "&& (s.ends[e].p === CLOSED || !g.timeouts[s.ends[e].p][e].length)", to: "" },
      { name: "a wait of one end", file: T, from: "return ([0, 1] as const).every(", to: "return ([0, 1] as const).some(" },
      { name: "a message that the state turns away waits too", file: T, from: "(holds(e) && takes(e))", to: "holds(e)" },
      { name: "a timeout of the other end", file: T, from: "return [of(\"?\"), of(\"!\")];", to: "return [of(\"!\"), of(\"?\")];" },
      { name: "a port with a dup budget", file: X, from: " || has(\"dup\", name) ||", to: " ||" },
      { name: "a port with a reorder budget", file: X, from: " || has(\"reorder\", name)", to: "" },
      { name: "a port with no order", file: X, from: "ct.orderNone || ", to: "" },
      { name: "a budget of 0 read as one", file: X, from: "f.kind === kind && f.n !== 0", to: "f.kind === kind" },
    ];
    await eachMutant(MUTATIONS, async (m, _check, load) => {
      const M = (await load(T)) as { twoLoops: typeof twoLoops; Graph: typeof Graph }, E = (await load(X)) as { loopWarnings: typeof loopWarnings };
      let why: string | undefined = DIRECTED.filter(([, cli, rest, w]) => (E.loopWarnings(model(cli, rest)).length > 0) !== w).map(([what]) => what)[0];
      for (let k = 1; !why && k <= 1500; k++) { const w = viewsOf(M.Graph, k); if (w) why = `walk ${k}: ${w}`; }
      // (33925: a loop whose message is turned away past the bound; 12589: one found after more than 6,000 nodes)
      for (const [seed, w] of why ? [] : [...found, [33925, true] as const, [12589, true] as const]) {
        const c = random(seed)!, cli = text(c);
        let x: TwoLoops | null;
        try { x = M.twoLoops(contractOf(cli)); } catch (e) { why = `seed ${seed}: ${(e as Error).message}`; break; }
        if (!!x !== w) { const j = judge(c, 5, 1); why = `seed ${seed}: ${x ? "warned" : "not warned"}, and the judge says ${j}`; if (j === (x ? "none" : "waits")) break; why = undefined; continue; }
        if (x && w) { const r = await real(cli, c.queue, x, tmp, `m${MUTATIONS.indexOf(m)}-${seed}`); if (r) { why = `seed ${seed}: ${r}`; break; } }
      }
      line(!!why, `${m.name}: ${why ?? "nothing fails"}`);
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
