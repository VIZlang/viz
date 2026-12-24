// L0-F8 (docs/design/durable-l0.md, section 3): honest peers played at random against the runtime, with no model beside
// it. Each seed makes a contract, a component that follows it whatever comes, and peers that keep it: a peer sends what
// its own state allows, takes the messages of the component in order (or as the port's faults let the network), and does
// not know what the component did with what it sent. The network holds what is on its way in both directions for any
// time; each settlement comes any time after the take. A broker delivers again what it has not seen acknowledged.
// Three claims, none of which reads how the runtime reached its answer:
//   - no loss: a message leaves the messages in flight only once its peer took it, or the network lost it;
//   - I6: the point of the peer after its last send that the runtime took off the network is one of the configurations;
//   - a deferral ends: once every peer took what was sent to it and the settlements came, no message on its way is
//     deferred.
//   tsx test/honest-peers.ts [seed]   (one seed alone, with its programs and what happened)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { Runtime, type Outbound } from "../src/runtime/index.js";
import { DurableRuntime, type HandOff } from "../src/runtime/durable/index.js";
import { MemoryStore } from "../src/runtime/store/memory.js";

const ONLY = process.argv[2] === undefined ? 0 : Number(process.argv[2]);
if (!Number.isSafeInteger(ONLY) || ONLY < 0) { console.error("usage: tsx test/honest-peers.ts [seed]"); process.exit(2); }
const SEEDS = 330, WALKS = 24, STEPS = 34;
const FORMS = ["", "late", "line", "dedup", "dup", "loss", "reorder", "redeliver", "dead_letter"] as const;
const KINDS = ["plain", "keyed", "instance"] as const;
type Form = (typeof FORMS)[number];

const rng = (seed: number) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

interface Move { from: number; m: string; to: number }
interface Program { form: Form; kind: (typeof KINDS)[number]; states: number; queue: number; max: number; moves: Move[]; svc: string; comp: string; valued: boolean; its: string[]; mine: string[] }

/** A contract, and the component whose state is the contract's: `adm` tells it what to send. */
function program(seed: number): Program | null {
  const rnd = rng(seed), int = (n: number) => Math.floor(rnd() * n);
  const form = FORMS[seed % FORMS.length], broker = form === "redeliver" || form === "dead_letter";
  const kind = broker ? "keyed" : KINDS[Math.floor(seed / FORMS.length) % 3], one = kind === "instance", open = kind !== "plain";
  const states = 4 + int(3), queue = 1 + int(3), max = kind === "keyed" ? 1 + int(2) : 1, valued = !broker && form !== "line" && int(4) === 0;
  const its = ["A", "B", "C"], mine = broker ? ["Ack", "Nack"] : ["X", "Y"];
  const all: Move[] = [];
  // (a port with conversations has final states, one without goes on)
  for (let from = 0; from < states - (open ? 1 : 0); from++) for (const m of [...its, ...mine])
    if (rnd() < (its.includes(m) ? (from ? 0.45 : 0.6) : open && !from ? 0 : 0.35)) all.push({ from, m, to: open ? 1 + int(states - 1) : int(states) });
  if (!all.some((x) => !x.from && its.includes(x.m))) all.push({ from: 0, m: "A", to: 1 });
  if (broker) for (const m of mine) if (!all.some((x) => x.m === m)) all.push({ from: 1, m, to: 1 + int(states - 1) });
  const live = new Set([0]);
  for (const x of live) for (const y of all) if (y.from === x) live.add(y.to);
  const moves = all.filter((x) => live.has(x.from)), used = [...its, ...mine].filter((m) => moves.some((x) => x.m === m));
  if (broker && !mine.every((m) => used.includes(m))) return null;
  const final = (s: number) => !moves.some((x) => x.from === s), timed = form === "late" || form === "line";
  const field = (m: string) => (m === "B" && timed ? form === "late" ? "(t: time[0ms..1ms])" : "(t: H[0..1])" : m === "C" && valued ? "(v: K)" : "");
  const at = open && !one ? "st[k].s" : "st", port = open && !one ? "cli[k]" : "cli";
  const go = (x: Move) => (open && !one ? (final(x.to) ? "remove st[k]" : `st[k] = { s: ${x.to} }`) : `st = ${open && final(x.to) ? 0 : x.to}`) + (mine.includes(x.m) ? `  send ${port}!${x.m}` : "");
  // (the dead letter ends the conversation wherever its Nack leads)
  const dead = (x: Move): Move => (form === "dead_letter" && x.m === "Nack" ? { ...x, to: moves.find((y) => final(y.to))?.to ?? -1 } : x);
  if (moves.some((x) => dead(x).to < 0)) return null;
  const chain = (xs: Move[]) => xs.map(dead).reduceRight((rest, x) => `if ${at} == ${x.from} { ${go(x)} }${rest && ` else { ${rest} }`}`, "");
  const body = (m: string, sends: boolean) => {
    const xs = moves.filter((x) => x.m === m), first = xs.find((x) => !x.from);
    if (!open || one) return chain(xs);
    const rest = chain(xs.filter((x) => x.from));
    return `if k in st { ${rest} }${!sends && first && !final(first.to) ? ` else { st[k] = { s: ${first.to} } }` : ""}`;
  };
  const sends = used.filter((m) => mine.includes(m)), key = open ? "key k: K  " : "", keyField = open && !one ? "(k: K)" : "";
  const fault = form === "redeliver" ? "redeliver on cli" : broker || ["dup", "loss", "reorder"].includes(form) ? `${form} 1 on cli` : "";
  const args = (m: string) => (field(m) ? `(${field(m)[1]})` : "");
  return { form, kind, states, queue, max, moves, valued, its: used.filter((m) => its.includes(m)), mine: sends,
    svc: `type K = opaque${form === "line" ? "\ntype H = timeline" : ""}
contract Admin { ${one ? key : ""}${["Tick", ...sends.map((m) => `T${m}`)].map((m) => `message ${m}${m === "Tick" ? "" : keyField}`).join("  ")}  queue 1
  protocol { initial I  I ? Tick -> I${sends.map((m) => `  I ? T${m} -> I`).join("")} } }
contract Cli {
  ${key}${used.map((m) => `message ${m}${field(m)}`).join("  ")}
  queue ${queue}
  protocol { initial S0 ${moves.map((x) => ` S${x.from} ${its.includes(x.m) ? "?" : "!"} ${x.m} -> S${x.to}`).join("")} }
}
service S { provides cli: Cli${kind === "keyed" ? ` max ${max}` : ""}${form === "dedup" ? " dedup" : ""}  provides adm: Admin${fault ? `  faults { ${fault} }` : ""}${form === "late" ? "  time { timer lag 1ms }" : ""} }`,
    comp: `component C for S${one ? " per one: K" : ""} {
  var st: ${open && !one ? `map K -> { s: int[0..${states - 1}] } max ${max + 1}` : `int[0..${states - 1}] = 0`}
${used.filter((m) => its.includes(m)).map((m) => `  on ${port}?${m}${args(m)} { ${body(m, false)} }`).join("\n")}
  on adm?Tick { }
${sends.map((m) => `  on adm?T${m}${keyField && "(k)"} { ${body(m, true)} }`).join("\n")}
}` };
}

interface Way { m: string; id: string; value: unknown[]; state: number; took: Set<string>; again?: true }
interface Peer { state: number; coming: { id: string; m: string }[]; way: Way[]; took: Set<string>; lost: Set<string>; owed: string[]; last?: Way; unacked?: Way }
type Answer = { outcome: string; reason?: string };
/** the runtime under test, as its host sees it */
interface Host { take(msgs: { m: string; id: string; value: unknown[] }[], key?: string): Answer; adm(m: string, value: unknown[], id: string): Answer; settle(id: string, how: "received" | "lost"): void; flight(): Set<string>; side(q: string): { cl: { e: string; p: number[]; f: string[] }[]; log: { n: number; id?: string }[] } | null; restart(): void }

const stats = { programs: 0, walks: 0, sent: 0, received: 0, rejected: 0, refused: 0, deferred: 0, points: 0, settledBySend: 0, restarts: 0, violations: 0 };
const byForm: Record<string, number> = {};

function inMemory(gen: unknown, out: (o: Outbound) => void, clock: () => number, counter: () => number): Host {
  const rt = new Runtime(gen as never, { output: out, clock, schedule: () => {}, counters: { H: counter }, instanceKey: () => "#a" } as never);
  const inst = () => (rt as unknown as { instances: Map<string, { inflight: Map<string, string[]>; peer: Map<string, { log: { n: number; id?: string }[]; cfg: unknown }> }> }).instances.get("e");
  return {
    take: ([x], key) => rt.receive("e", "cli", x.m, x.value, { id: x.id, ...(key ? { key } : {}) }),
    adm: (m, value, id) => rt.receive("e", "adm", m, value, { id }),
    settle: (id, how) => { rt.settle("e", "cli", id, how === "lost" ? "lost" : "taken"); },
    flight: () => new Set([...inst()?.inflight.entries() ?? []].filter(([q]) => q.startsWith("0|")).flatMap(([, ids]) => ids)),
    side: (q) => { const s = inst()?.peer.get(q); return s ? { log: s.log, cl: (rt as unknown as { peerClosure(i: number, s: unknown, c: unknown): { e: string; p: number[]; f: string[] }[] }).peerClosure(0, s, s.cfg) } : null; },
    restart: () => {},
  };
}
/** the durable runtime, whose units (a VIZ sender's hand-offs) and restarts are played too */
function durable(gen: unknown, out: (o: Outbound) => void, clock: () => number, counter: () => number): Host {
  const store = new MemoryStore();
  let generation = 0, dr!: DurableRuntime;
  // the hand-off each message is in, and the key of its entry in the store
  const hands = new Map<string, HandOff>(), entry = new Map<string, unknown>();
  const start = () => {
    hands.clear();
    dr = new DurableRuntime(gen as never, { store, generation: ++generation, clock, copies: () => false, onBreach: () => {}, onUnknown: () => {}, schedule: () => {}, counters: { H: counter }, instanceKey: () => "#a",
      transport: (h: HandOff) => { h.messages.forEach((o, j) => { hands.set(o.id, h); entry.set(o.id, h.keys[j]); out(o); }); } } as never);
    dr.start();
    dr.wake("e");
  };
  start();
  const done = new Set<string>();
  return {
    take: (xs, key) => {
      if (xs.length === 1 && xs[0].id.endsWith("0")) return dr.receive("e", "cli", xs[0].m, xs[0].value, { id: xs[0].id, ...(key ? { key } : {}), ack: () => {} });
      const a = dr.receiveUnit("e", "cli", xs.map((x) => ({ msg: x.m, values: x.value, id: x.id })), { ...(key ? { key } : {}), ack: () => {} });
      return a.outcome === "taken" ? { outcome: "received" } : a.deliveries[a.deliveries.length - 1];
    },
    adm: (m, value, id) => dr.receive("e", "adm", m, value, { id, ack: () => {} }),
    settle: (id, how) => {
      const h = hands.get(id);
      done.add(id);
      // (a unit is answered whole: once each message of it was taken)
      if (h && h.messages.every((o) => done.has(o.id))) { for (const o of h.messages) hands.delete(o.id); h.done(how === "lost" ? "lost" : "taken"); }
    },
    flight: () => {
      const there = new Set<unknown>((store.read("e").state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled").map((e) => e.key));
      return new Set([...entry].filter(([, key]) => there.has(key)).map(([id]) => id));
    },
    side: () => null,
    restart: () => { start(); },
  };
}

/** One walk; what is wrong, or null. */
function walk(p: Program, gen: unknown, seed: number, how: "memory" | "durable", trail: string[]): string | null {
  const rnd = rng(seed), int = (n: number) => Math.floor(rnd() * n);
  const keyed = p.kind === "keyed", keys = keyed ? ["#a", "#b"] : [""], ordered = p.form !== "reorder", conv = p.kind !== "plain";
  let now = 1000, height = 5, n = 0, faults = 1;
  const next = (s: number, m: string) => p.moves.find((x) => x.from === s && x.m === m)?.to;
  const rest = (s: number) => (conv && !p.moves.some((x) => x.from === s) ? 0 : s);
  const peers = new Map<string, Peer>(keys.map((k) => [k, { state: 0, coming: [], way: [], took: new Set<string>(), lost: new Set<string>(), owed: [] }]));
  const known = new Set<string>();
  const host = (how === "memory" ? inMemory : durable)(gen, (o) => {
    if (o.port !== "cli" || known.has(o.id)) return;
    known.add(o.id);
    const x = peers.get(keyed ? o.key as string : "")!;
    x.coming.push({ id: o.id, m: o.msg });
    x.owed.push(o.id);
  }, () => now, () => height);
  const lostNow = (): string | null => {
    const there = host.flight();
    for (const [k, x] of peers) for (const id of x.owed) if (!there.has(id)) {
      if (!x.took.has(id) && !x.lost.has(id)) return `${id} on ${k || "cli"} is settled, and its peer has not taken it`;
      x.owed = x.owed.filter((y) => y !== id);
      stats.settledBySend++;
    }
    return null;
  };
  const point = (k: string, x: Peer): string | null => {
    const side = ordered ? host.side(keyed ? `0|${JSON.stringify(k)}` : "0|") : null;
    if (!side) return null;
    stats.points++;
    const first = x.way[0], state = first ? first.state : x.state, took = first ? first.took : new Set([...x.took, ...x.lost]);
    // (what is settled has no id any more: those the log still holds passed or not are told by the ones it can tell)
    const said = side.log.filter((y) => y.id !== undefined);
    const ok = side.cl.some((c) => c.e === `S${state}` && (c.f[0] === "\u0002" || said.every((y) => c.p.includes(y.n) === took.has(y.id!))));
    return ok ? null : `the peer of ${k || "cli"} was in S${state} when it sent its next message, with ${[...took].join() || "nothing"} taken, which no configuration holds: ${JSON.stringify(side)}`;
  };
  const receive = (k: string, x: Peer, xs: Way[]): Answer => {
    const d = host.take(xs, keyed ? k : undefined);
    trail.push(`${k} ${xs.map((y) => y.m).join("+")} arrives: ${d.outcome}${d.reason ? `/${d.reason}` : ""}`);
    if (d.outcome === "violation") { stats.violations++; return d; }
    if (d.outcome === "deferred") { stats.deferred++; return d; }
    if (d.outcome === "rejected") stats.rejected++; else if (d.outcome === "refused") stats.refused++; else stats.received++;
    if (d.outcome === "received") x.last = x.unacked = xs[xs.length - 1];
    return d;
  };
  const take = (k: string, x: Peer, j: number) => {
    const [c] = x.coming.splice(j, 1), to = next(x.state, c.m);
    x.took.add(c.id);
    if (to !== undefined) x.state = rest(to);
    if (c.m === "Ack" || (c.m === "Nack" && p.form === "dead_letter")) delete x.unacked;
    trail.push(`${k} takes ${c.m}`);
  };
  for (let step = 0; step < STEPS; step++) {
    const k = keys[int(keys.length)], x = peers.get(k)!, what = int(14);
    if (what < 4) {
      const can = p.its.filter((m) => next(x.state, m) !== undefined);
      if (!can.length || x.way.length >= p.queue) continue;
      const m = can[int(can.length)], id = `m${++n}${int(2)}`;
      x.way.push({ m, id, value: m === "B" && p.form === "late" ? [now] : m === "B" && p.form === "line" ? [height] : m === "C" && p.valued ? [`#v${n}`] : [], state: x.state, took: new Set([...x.took, ...x.lost]) });
      x.state = rest(next(x.state, m)!);
      stats.sent++;
      trail.push(`${k} sends ${m}`);
    } else if (what < 8) {
      if (!x.way.length) continue;
      const j = ordered || !faults ? 0 : int(x.way.length), xs = how === "durable" && ordered && int(4) === 0 && !x.way.slice(0, 2).some((y) => y.again) ? x.way.slice(0, 2) : [x.way[j]];
      if (j) faults--;
      const d = receive(k, x, xs);
      if (d.outcome === "violation") return null;
      if (d.outcome !== "deferred") x.way = x.way.filter((y) => !xs.includes(y));
    } else if (what === 8) {
      // a copy: the client's retry, or the network's; the broker's redelivery, of what it has not seen acknowledged
      if (p.form === "redeliver") {
        if (!x.unacked || x.way.length || x.coming.length) continue;
        x.way.push({ ...x.unacked, again: true, state: x.state, took: new Set([...x.took, ...x.lost]) });
        const to = next(x.state, x.unacked.m);
        if (to !== undefined) x.state = rest(to);
        trail.push(`${k} delivers ${x.unacked.m} again`);
      } else if (x.last && !x.way.length && (p.form === "dedup" || (p.form === "dup" && faults))) {
        if (p.form === "dup") faults--;
        if (receive(k, x, [x.last]).outcome === "violation") return null;
      }
    } else if (what < 11) {
      if (!p.mine.length) continue;
      const m = p.mine[int(p.mine.length)], d = host.adm(`T${m}`, keyed ? [k] : [], `a${++n}`);
      trail.push(`the component is told to send ${m}${k ? ` on ${k}` : ""}: ${d.outcome}`);
      if (d.outcome === "violation") { stats.violations++; return null; }
    } else if (what === 11) {
      const j = ordered || !faults ? 0 : int(x.coming.length);
      if (!x.coming.length) continue;
      if (j) faults--;
      if (p.form === "loss" && faults && int(3) === 0) {
        faults--;
        const [c] = x.coming.splice(0, 1);
        x.lost.add(c.id);
        trail.push(`${k} never gets ${c.m}`);
      } else take(k, x, j);
    } else if (what === 12) {
      const id = x.owed.find((y) => x.took.has(y) || x.lost.has(y));
      if (id === undefined) continue;
      x.owed = x.owed.filter((y) => y !== id);
      trail.push(`the settlement of ${id}`);
      host.settle(id, x.lost.has(id) ? "lost" : "received");
    } else {
      now += int(3);
      height += int(3);
      if (how === "durable" && int(3) === 0) { stats.restarts++; trail.push("the run restarts"); host.restart(); }
    }
    const wrong = lostNow() ?? (how === "memory" ? [...peers].map(([q, y]) => point(q, y)).find((d) => d) : null);
    if (wrong) return wrong;
  }
  // a deferral ends: every peer takes what comes, and the settlements arrive
  for (let round = 0; round < 4; round++) for (const [k, x] of peers) {
    while (x.coming.length) take(k, x, 0);
    for (const id of x.owed.splice(0)) host.settle(id, x.lost.has(id) ? "lost" : "received");
  }
  for (const [k, x] of peers) for (const y of x.way.splice(0)) {
    const d = receive(k, x, [y]);
    if (d.outcome === "violation") return null;
    if (d.outcome === "deferred") return `${y.m} of ${k || "cli"} is still deferred (${d.reason}) with nothing in flight`;
  }
  return null;
}

const t0 = performance.now();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-honest-"));
let failures = 0;
try {
  for (let seed = ONLY || 1; seed <= (ONLY || SEEDS); seed++) {
    const p = program(seed);
    if (!p) continue;
    if (ONLY) console.log(`${p.svc}\n${p.comp}\n`);
    let gen: unknown;
    try { gen = await loadGenerated(load(p.svc, p.comp), tmp, `honest-${seed}`); } catch (e) { if (ONLY) console.log((e as Error).message); continue; }
    stats.programs++;
    const name = `${p.form || "no fault"}, ${p.kind}`;
    byForm[name] = (byForm[name] ?? 0) + 1;
    for (const how of ["memory", "durable"] as const) for (let w = 0; w < (how === "memory" ? WALKS : WALKS / 4); w++) {
      const trail: string[] = [];
      let wrong: string | null;
      stats.walks++;
      try { wrong = walk(p, gen, seed * 1000 + w + (how === "durable" ? 500 : 0), how, trail); } catch (e) { wrong = `threw ${(e as Error).stack}`; }
      if (!wrong) continue;
      failures++;
      if (failures <= 5 || ONLY) console.log(`  FAIL seed ${seed}, ${name}, ${how}, walk ${w}: ${wrong}\n       ${trail.join("; ")}`);
      break;
    }
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
if (!ONLY) {
  // (a generator that makes few of a kind checks little of it)
  for (const f of FORMS) for (const k of f === "redeliver" || f === "dead_letter" ? ["keyed"] as const : KINDS) {
    const name = `${f || "no fault"}, ${k}`;
    if ((byForm[name] ?? 0) < 8) { failures++; console.log(`  FAIL ${byForm[name] ?? 0} programs with ${name}, and at least 8 are asked for`); }
  }
  for (const [name, least] of [["rejected", 500], ["refused", 50], ["deferred", 100], ["settledBySend", 100], ["restarts", 200], ["points", 20_000]] as const)
    if (stats[name] < least) { failures++; console.log(`  FAIL ${name}: ${stats[name]}, and at least ${least} are asked for`); }
}
console.log(`${failures ? `\n${failures} FAILED` : "\nno honest peer lost a message or waits for ever"}: ${Object.entries(stats).map(([k, v]) => `${k} ${v}`).join(", ")} (~${Math.round((performance.now() - t0) / 1000)} s)`);
process.exit(failures ? 1 : 0);
