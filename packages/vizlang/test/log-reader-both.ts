// N5 of docs/design/log-proof.md, both ways: what the runtime does on a log is a run of `viz run`, and a run of the model in which the peer of the port is
// a log is one that the runtime makes. Random programs of what happens, each from its seed.
import { runComponent } from "../src/check/oracle.js";
import type { State } from "../src/run/step.js";
import { type Kit, type Program, type Setting, World, Wrong, conversations, sorted, worldOf } from "./log-reader-world.js";

/** mulberry32 */
export function random(seed: number): (n: number) => number { let a = seed >>> 0; return (n) => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n); }; }
type Op = { in: string; body: string; n: number } | { client: string; id: string } | { time: number } | { turns: number };

/** The runtime first: a random run, killed or without room somewhere or not; then the actions that the model took beside it, given to `viz run` */
export function forth(kit: Kit, programs: Program[], seed: number, met: { steps: number; gaps: number; kills: number }): void {
  const rnd = random(seed), ops: Op[] = [], o: Setting = {};
  let n = 0;
  for (let i = 12 + rnd(20); i > 0; i--) {
    const k = ["a", "b", "c"][rnd(3)]!, what = rnd(10);
    if (what < 6) ops.push({ in: k, body: `#${["1", "1", "n", "w"][rnd(4)]}.${n}`, n: n++ }); else if (what < 7) ops.push({ client: k, id: `c${i}` }); else if (what < 8) ops.push({ time: [1, 2_000, 5_000, 30_000][rnd(4)]! }); else ops.push({ turns: 1 + rnd(6) });
  }
  if (rnd(2)) o.killAt = rnd(20 + 8 * n);
  if (rnd(3) === 0) o.fullAt = 2 + rnd(5 + 2 * n);
  // (the group of these programs hears of what has left; the steps that they append with are of two records at most)
  o.limits = { ...(rnd(2) && { in: { age: 3_000 + rnd(20_000) } }), ...(rnd(2) && programs.some((p) => Object.values(p.reads).includes("out")) && { out: { largest: 300, room: { bytes: LEAST + rnd(1_500), policy: rnd(2) ? "oldest" : "refuse" } } }) };
  const kill = o.killAt !== undefined;
  let at = 0;
  const w = worldOf(kit, programs, o).all((v) => {
    for (; at < ops.length; at++) {
      const op = ops[at]!;
      if ("in" in op) { while (v.ever.get("in")!.length <= op.n) if (v.logs.append("in", [{ log: "in", key: JSON.stringify(`#${op.in}`), body: ["Entry", op.body] }] as never) === "full") v.now += 1_000; }
      else if ("client" in op) for (const s of v.served) { if (s.name === "copy") v.client(s, op.client, "adm", "Put", ["#cl"], { id: op.id }); else if (!s.prog.component.per) v.client(s, v.one, "adm", "Go", []); }
      else if ("time" in op) v.now += op.time;
      else for (let i = op.turns; i > 0; i--) v.logs.turn();
    }
    for (let i = 0; i < 6; i++) { v.quiet(); for (const s of v.served) if (!s.prog.component.per) v.client(s, v.one, "adm", "Go", []); }
    v.quiet();
  });
  w.end();
  if (kill && o.killAt === undefined) met.kills++;
  for (const s of w.served) for (const x of s.store.list()) replay(w, s.prog, `${s.name}|${x}`, x, met);
}
/** the same actions in `viz run`, and the state that they come to */
function replay(w: World, p: Program, id: string, x: string, met: { steps: number; gaps: number }): void {
  // (an opaque value is written there as the how-manyeth one it is: the step function asks only which are the same)
  const acts = w.acts.get(id)!, names = new Map([[`#${x}`, "#1"]]), as = (v: unknown): string => JSON.stringify(v, (_k, y: unknown) => { if (typeof y !== "string" || y[0] !== "#") return y; let n = names.get(y); if (!n) names.set(y, n = `#${names.size + 1}`); return n; });
  let last: State | undefined;
  const r = runComponent(p.source.service, p.source.component, { trace: JSON.parse(as(acts.map(({ act: { key, ...act }, answers }) => ({ act: p.component.per || key === undefined ? act : { ...act, key }, externals: answers.map((result) => ({ result })) })))) as unknown[], atEnd: (s) => { last = s; } });
  // (at the end of the trace, and with each of its actions made: a run that stops before says nothing of the rest)
  if (r.result !== "stopped" || r.code !== "stop.end_of_trace" || r.steps.length !== acts.length + 1) throw new Wrong(`N5: viz run makes ${JSON.stringify({ ...r, steps: undefined })} of the actions of ${id}: ${as(acts.slice(0, 4))}`);
  const s = w.models.get(id)!.s, [one, two] = [as(JSON.parse(sorted([s.v, conversations(s, p.service), s.mon]))), JSON.stringify(JSON.parse(sorted([last!.v, conversations(last!, p.service), last!.mon])))];
  if (one !== two) throw new Wrong(`N5: viz run comes to\n${two}\nand the runtime to\n${one}`);
  met.steps += acts.length;
  met.gaps += acts.filter(({ act }) => act.type === "env_send" && act.msg === "Truncated").length;
}

/** The model first: each step is drawn from what it allows when the peer is a log (the next message of a key, or the one that it keeps, each where there is a place), and the runtime makes that one */
export function back(kit: Kit, p: Program, seed: number, met: { steps: number }): void {
  const rnd = random(seed), w = new World(kit, [p], { again: 0 }).open(), s = w.served[0]!, per = !!p.component.per, x = per ? "a" : "one", id = `${s.name}|${x}`, i = p.service.ports.findIndex((q) => q.name === "jobs"), max = p.service.ports[i]!.max ?? 1;
  for (let n = 0; n < 40; n++) {
    const m = w.models.get(id)?.s, cv = m?.cv![i] ?? [], place = cv.filter((c) => c.o === 1).length < max, had = w.acts.get(id)?.length ?? 0, can: [want: string[], f: () => unknown][] = [];
    for (const k of per ? ["a"] : ["a", "b", "c"]) {
      const c = cv.find((q) => q.k === `#${k}`), key = `#${k}`;
      if (place && !c?.rd) { const body = `#${["1", "n", "w"][rnd(3)]}.${n}`; can.push([["env_send Entry", "deliver"], () => { w.logs.append("in", [{ log: "in", key: JSON.stringify(key), body: ["Entry", body] }] as never); return w.hands(s, x, "jobs", key); }]); }
      if (place && c?.rd && c.o !== 1) can.push([["redeliver", "deliver"], () => w.hands(s, x, "jobs", key)]);
    }
    if (per) can.push([["env_send Put", "deliver"], () => w.client(s, x, "adm", "Put", ["#cl"])]); else can.push([["env_send Go", "deliver"], () => w.client(s, x, "adm", "Go", [])]);
    const due = w.due(s, x);
    if (due !== undefined) can.push([["timer"], () => { w.now = Math.max(w.now, due); return w.timers(s, x); }]);
    const [want, f] = can[rnd(can.length)]!, got = f();
    const made = (w.acts.get(id) ?? []).slice(had).map(({ act }) => act).filter((a) => a.type !== "advance" && a.type !== "env_receive").map((a) => (a.type === "env_send" ? `env_send ${a.msg}` : a.type));
    if (made.join() !== want.join()) throw new Wrong(`N5: the model allows ${want.join(", ")}, and the runtime makes ${made.join(", ") || "nothing"} (${JSON.stringify(got).slice(0, 200)})`);
    while (w.settle(s, x) === "ok") { /* the mail of it goes */ }
    met.steps++;
  }
}
/** the room of the largest step of these programs: two records */
const LEAST = 700;
