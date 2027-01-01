// Item 1, OP-5 (docs/design/durable-p5.md): the exhaustive small-scope model of the store, the commits and the check
// K0 to K5 of docs/design/durable-proof.md (sections 2, 3 and 5), with a faulty store that may apply any operation of
// any commit it was asked for, at any later time, each at most once (or twice, with --repeat): lost updates, partial
// commits, commits applied after the store answered, commits answered `conflict` and applied anyway, and every
// combination of them; crashes of the executor at every point; one executor (runs one after another) or two at once.
//
// It enumerates every interleaving within the bounds (commit attempts, faulty commits, crashes, retries), depth first
// over a visited set of 64-bit fingerprints of the states (hash compaction), and checks at every check of the instance:
//   S1  a check that passes sees exactly the records an honest store holds after the chain of commits that ends at the
//       state record (the commits reached by parent links from the register down to the empty store);
//   S2  a check that passes sees a register that descends from the register of every earlier check that passed (no
//       rollback);
//   S3  a check that passes sees a register that descends from the commit of every effect sent so far (no effect from
//       a commit off the chain);
//   N   a check that fails names every effect sent since the last check that passed: its record is in the read, or its
//       key is in the live set of the register (P4).
// Two designs: `as-designed`, the deletion rule of durable-proof.md section 3.4 as written, and `fixed`, where a commit
// never deletes the commit record of the state record it read (durable-p5.md, section 4).
//   tsx test/durable-p5.ts [--full]           the matrix of durable-p5.md section 6, with the shortest counterexample
//   tsx test/durable-p5.ts --design fixed --execs 1 --attempts 5 --faults 3 --crashes 2 --R 0 --retries 0 [--repeat]
// The exit code is 1 when a result differs from what durable-p5.md states: the as-designed rule has a counterexample to
// S3, the fixed rule has none to S1, S2 or S3 (one and two executors), and N holds with one executor.

import { checkArgs, isMain } from "./durable-args.js";
/** run as a script, not imported (test/durable-store.ts imports the model to check the store's code against it) */
const main = isMain(import.meta.url);

export type Key = string; // "C<id>": the commit record of commit <id>; "O<id>": its outbox entry (at most one per commit)
export type Status = "none" | "pend" | "ack" | "uns" | "set";
// none: a commit record without an input; pend, ack: one with an input, pending or acknowledged in the manifest;
// uns, set: an outbox entry, unsettled or settled
export type Live = [Key, Status][]; // sorted by key

export interface Attempt {
  id: number; parent: number; v: number; // parent: the commit id of the register it read (0: the empty store)
  input: boolean; settles: Key | null; live: Live; idx: number[]; K: Key[]; ins: Key[]; sig: string;
}
export type Phase = "restart" | "idle" | "commit" | "post" | "ack" | "posteff";
export interface Exec {
  phase: Phase; exp: number; // the expectation of K0 (-1: none)
  acked: Key[]; handed: Key | null; marked: boolean; cur: number; ok: boolean; run: number;
  op6: boolean; // in the ack phase: another executor's pass saw the record to acknowledge released
  intent: Intent | null; // the step computed from the read, committed next (its commit id is given at the commit)
}
export interface Intent { r: number; name: string; input: boolean; out: boolean; settles: Key | null }
export interface Effect { key: Key; commit: number; since: boolean; op6: boolean }
// since: sent after the last check that passed; op6: another executor's pass saw its record released between the
// check before it and the effect (lemma P4' of durable-p5.md: the only way a breach can miss it)
export interface State {
  reg: number; recs: Key[]; pend: string[]; // pend: "<id>:W" | "<id>:I:<key>" | "<id>:D:<key>" (+"#2" once landed, --repeat)
  at: Attempt[]; ex: Exec[]; eff: Effect[];
  faults: number; crashes: number; retries: number; lastPass: number; // the register of the last pass (-1: none yet)
}
export interface Cfg { kinds: string[]; fixed: boolean; execs: number; A: number; N: number; C: number; R: number; retries: number; repeat: boolean }

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const liveOf = (s: State, r: number): Live => (r === 0 ? [] : s.at[r - 1].live);
export const idxOf = (s: State, r: number): number[] => (r === 0 ? [] : s.at[r - 1].idx);
export const verOf = (s: State, r: number): number => (r === 0 ? 0 : s.at[r - 1].v);
const idOfKey = (k: Key) => Number(k.slice(1));
/** a ⪯ d: a is d or an ancestor of d by parent links (0, the empty store, is below every register) */
const below = (s: State, a: number, d: number): boolean => {
  for (let r = d; ; r = s.at[r - 1].parent) { if (r === a) return true; if (r === 0) return false; }
};
/** the records an honest store holds after the chain that ends at r (lemma P1 of durable-proof.md) */
const honest = (s: State, r: number): string => {
  const chain: Attempt[] = [];
  for (let c = r; c !== 0; c = s.at[c - 1].parent) chain.unshift(s.at[c - 1]);
  const recs = new Set<Key>();
  for (const a of chain) { for (const k of a.K) recs.delete(k); for (const k of a.ins) recs.add(k); }
  return [...recs].sort(cmp).join();
};
const clone = (s: State): State => ({
  reg: s.reg, recs: s.recs, pend: s.pend, at: s.at, ex: s.ex.map((e) => ({ ...e })), eff: s.eff.map((e) => ({ ...e })),
  faults: s.faults, crashes: s.crashes, retries: s.retries, lastPass: s.lastPass,
});
export const fresh = (run: number): Exec => ({ phase: "restart", exp: -1, acked: [], handed: null, marked: false, cur: 0, ok: false, run, intent: null, op6: false });

/** CHECK K0 to K5 (section 3.4) as executor e runs it; K3 and K5 hold of every record the runtime wrote (SA3) */
export const passes = (s: State, e: Exec): boolean => {
  if (e.exp >= 0 && s.reg !== e.exp) return false; // K0
  if (s.reg === 0) return s.recs.length === 0; // K1
  const live = liveOf(s, s.reg);
  if (!live.some(([k]) => k === `C${s.reg}`)) return false; // K4
  if (live.length !== s.recs.length) return false; // K2
  return live.every(([k], i) => k === s.recs[i]);
};

export type Verdict = { kind: "S1" | "S2" | "S3" | "N" | "N-OP6"; what: string } | null;
export interface Out { s: State; label: () => string; end?: boolean; bad?: Verdict }

/** a check by executor i, in place: whether it passes, and the property it breaks */
const check = (cfg: Cfg, s: State, i: number): { pass: boolean; bad: Verdict } => {
  const e = s.ex[i];
  if (!passes(s, e)) {
    const named = new Set<Key>([...s.recs, ...liveOf(s, s.reg).map(([k]) => k)]);
    const miss = s.eff.filter((f) => f.since && !named.has(f.key));
    if (!miss.length) return { pass: false, bad: null };
    return { pass: false, bad: { kind: miss.every((f) => f.op6) ? "N-OP6" : "N", what: `the breach does not name ${miss.map((f) => f.key).join(", ")}` } };
  }
  const orphan = s.eff.filter((f) => !below(s, f.commit, s.reg));
  if (orphan.length)
    return { pass: true, bad: { kind: "S3", what: `effect on ${orphan.map((f) => f.key).join(", ")} from a commit off the chain of register ${s.reg}` } };
  if (s.lastPass >= 0 && !below(s, s.lastPass, s.reg))
    return { pass: true, bad: { kind: "S2", what: `rollback: register ${s.reg} does not descend from ${s.lastPass}, seen by an earlier pass` } };
  const h = honest(s, s.reg);
  if (h !== s.recs.join()) return { pass: true, bad: { kind: "S1", what: `records [${s.recs}], the chain gives [${h}]` } };
  for (const f of s.eff) f.since = false;
  s.lastPass = s.reg;
  const live = new Map(liveOf(s, s.reg));
  s.ex.forEach((o, j) => {
    if (j === i || o.phase !== "ack") return;
    const k = `C${o.cur}`, st = live.get(k);
    if (st === undefined || releasedBy(cfg, s, s.reg, k, st)) s.ex[j] = { ...o, op6: true };
  });
  e.exp = s.reg;
  return { pass: true, bad: null };
};

/** the transaction of a step by executor e on the register it read (STEP line 6, the deletion rule of 3.4) */
/** whether the live set of state record r releases key k with status st (the deletion rule of 3.4; with D1) */
export const releasedBy = (cfg: Cfg, s: State, r: number, k: Key, st: Status): boolean =>
  st === "set" || // an outbox entry marked settled
  (st === "none" && !(cfg.fixed && k === `C${r}`)) || // a commit record without an input (D1: not the read one)
  (st === "ack" && !idxOf(s, r).includes(idOfKey(k))); // acknowledged, and out of the response index

export const build = (cfg: Cfg, s: State, e: Exec, { r, input, out, settles }: Intent): Attempt => {
  const Lr = liveOf(s, r), idx = idxOf(s, r);
  const id = s.at.length + 1;
  const K: Key[] = [];
  for (const [k, st] of Lr) {
    if (releasedBy(cfg, s, r, k, st)) K.push(k);
  }
  const m = new Map<Key, Status>(Lr);
  for (const [k, st] of Lr) if (st === "pend" && (e.acked.includes(k) || !e.marked)) m.set(k, "ack"); // acked(x); restart
  if (settles) m.set(settles, "set");
  for (const k of K) m.delete(k);
  const ins: Key[] = [`C${id}`];
  m.set(`C${id}`, input ? "pend" : "none");
  if (out) { m.set(`O${id}`, "uns"); ins.push(`O${id}`); }
  const live = [...m.entries()].sort((a, b) => cmp(a[0], b[0]));
  const nidx = input ? (cfg.R === 0 ? [] : [...idx, id].slice(-cfg.R)) : idx;
  const v = verOf(s, r) + 1;
  return { id, parent: r, v, input, settles, live, idx: nidx, K, ins, sig: `${r}/${live.map(([k, st]) => k + st).join(",")}/${nidx}` };
};

const land = (s: State, op: string) => {
  const [id, kind, key] = op.split(":");
  if (kind === "W") s.reg = Number(id);
  else if (kind === "I") { if (!s.recs.includes(key)) s.recs = [...s.recs, key].sort(cmp); }
  else s.recs = s.recs.filter((k) => k !== key);
};

/** whether the executor's next action reads or writes the store: the store's own steps are explored only before such
 *  an action (a step of the store commutes with a crash, an acknowledgement and a faulty commit, which do not) */
const observes = (e: Exec) => e.phase !== "ack";

export const STEP_KINDS: [string, boolean, boolean][] = [["input", true, false], ["input+out", true, true], ["timer", false, false], ["timer+out", false, true]];

export const successors = (cfg: Cfg, s0: State): Out[] => {
  const outs: Out[] = [];
  if (s0.pend.length && s0.ex.some(observes))
    for (const op of new Set(s0.pend)) {
      const s = clone(s0);
      const base = op.replace("#2", "");
      const j = s.pend.indexOf(op);
      s.pend = cfg.repeat && !op.endsWith("#2")
        ? [...s.pend.slice(0, j), op + "#2", ...s.pend.slice(j + 1)].sort(cmp) : [...s.pend.slice(0, j), ...s.pend.slice(j + 1)];
      land(s, base);
      outs.push({ s, label: () => `the store applies ${base}` });
    }
  for (let i = 0; i < s0.ex.length; i++) {
    const e0 = s0.ex[i];
    const E = s0.ex.length > 1 ? `E${i + 1} (run ${e0.run})` : `run ${e0.run}`;
    if (s0.crashes < cfg.C && e0.phase !== "restart" && e0.phase !== "commit") {
      const s = clone(s0); s.ex[i] = fresh(e0.run + 1); s.crashes++;
      outs.push({ s, label: () => `${E} crashes` });
    }
    /** a read and its check, then `then`; a check that fails ends the run of the model */
    const readCheck = (label: string, then: (s: State, e: Exec) => Out | Out[] | null) => {
      const s = clone(s0);
      const r = check(cfg, s, i);
      if (!r.pass || r.bad) { outs.push({ s, label: () => `${E} ${label}: the check ${r.pass ? "passes" : "fails"} (register ${s.reg}, records [${s.recs}])`, end: true, bad: r.bad }); return; }
      const o = then(s, s.ex[i]);
      if (o) for (const x of Array.isArray(o) ? o : [o]) outs.push(x);
    };
    switch (e0.phase) {
      case "restart":
        readCheck("restarts", (s, e) => { e.phase = "idle"; return { s, label: () => `${E} restarts: the check passes on register ${s.reg}` }; });
        break;
      case "idle": {
        if (s0.at.length < cfg.A) {
          for (const [name, input, out] of STEP_KINDS.filter(([n]) => cfg.kinds.includes(n)))
            readCheck(`reads for a step`, (s, e) => {
              e.intent = { r: s.reg, name, input, out, settles: null }; e.phase = "commit";
              return { s, label: () => `${E} reads register ${s.reg}, the check passes; computes a step (${name})` };
            });
          if (e0.handed)
            readCheck("reads for a settlement", (s, e) => {
              if (!liveOf(s, s.reg).some(([k, st]) => k === e.handed && st === "uns")) return null;
              const u = e.handed;
              e.intent = { r: s.reg, name: `settles ${u}`, input: false, out: false, settles: u }; e.phase = "commit";
              return { s, label: () => `${E} reads register ${s.reg}, the check passes; computes the settlement of ${u}` };
            });
        }
        if (!e0.handed)
          readCheck("reads to publish", (s, e) => {
            const u = liveOf(s, s.reg).filter(([, st]) => st === "uns").map(([k]) => k)
              .sort((a, b) => verOf(s, idOfKey(a)) - verOf(s, idOfKey(b)))[0];
            if (!u) return null;
            e.handed = u; e.phase = "posteff"; s.eff = [...s.eff, { key: u, commit: idOfKey(u), since: true, op6: false }];
            return { s, label: () => `${E} reads register ${s.reg}, the check passes; hands ${u} to the transport (effect)` };
          });
        if (s0.retries < cfg.retries)
          readCheck("reads for a retry", (s) => {
            const res: Out[] = [];
            for (const [k, st] of liveOf(s, s.reg)) {
              if (!(st === "pend" || st === "ack") || !idxOf(s, s.reg).includes(idOfKey(k))) continue;
              const t = clone(s); const te = t.ex[i];
              te.acked = [...new Set([...te.acked, k])].sort(cmp); te.phase = "posteff"; t.retries++;
              t.eff = [...t.eff, { key: k, commit: idOfKey(k), since: true, op6: false }];
              res.push({ s: t, label: () => `${E} reads register ${s.reg}, the check passes; answers a retry from ${k} (effect)` });
            }
            return res;
          });
        readCheck("reads", (s) => ({ s, label: () => `${E} reads register ${s.reg}, the check passes; commits nothing` }));
        break;
      }
      case "commit": {
        const a = build(cfg, s0, e0, e0.intent!);
        const what = `commit ${a.id} (${e0.intent!.name}, from register ${a.parent}, deletes [${a.K}])`;
        { // an honest store: SA1 and SA2
          const s = clone(s0); const e = s.ex[i];
          s.at = [...s.at, a]; e.cur = a.id; e.intent = null;
          if (verOf(s, s.reg) === a.v - 1) {
            s.reg = a.id; s.recs = [...new Set([...s.recs.filter((k) => !a.K.includes(k)), ...a.ins])].sort(cmp);
            e.ok = true; e.exp = a.id;
          } else e.ok = false;
          e.phase = "post";
          outs.push({ s, label: () => `${E} commits ${what}: the store is honest and answers ${e.ok ? "ok" : "conflict"}` });
        }
        if (s0.faults < cfg.N)
          for (const ok of [true, false]) {
            const s = clone(s0); const e = s.ex[i];
            s.at = [...s.at, a]; e.cur = a.id; e.intent = null;
            s.faults++;
            s.pend = [...s.pend, `${a.id}:W`, ...a.ins.map((k) => `${a.id}:I:${k}`), ...a.K.map((k) => `${a.id}:D:${k}`)].sort(cmp);
            e.ok = ok; if (ok) e.exp = a.id; e.phase = "post";
            outs.push({ s, label: () => `${E} commits ${what}: the store answers ${ok ? "ok" : "conflict"} and applies nothing yet (FAULTY)` });
          }
        break;
      }
      case "post":
        readCheck("checks after its commit", (s, e) => {
          if (!e.ok) return { s, label: () => `${E} checks after its commit: passes; reports the conflict`, end: true, bad: null };
          e.acked = []; e.marked = true;
          const a = s.at[e.cur - 1];
          if (a.settles && a.settles === e.handed) e.handed = null;
          e.phase = a.input ? "ack" : "idle"; e.ok = false; e.op6 = false; if (!a.input) e.cur = 0;
          return { s, label: () => `${E} checks after its commit: passes on register ${s.reg}` };
        });
        break;
      case "ack": {
        const s = clone(s0); const e = s.ex[i];
        const k = `C${e.cur}`;
        const c = e.cur;
        e.acked = [...new Set([...e.acked, k])].sort(cmp); e.phase = "posteff"; e.cur = 0;
        s.eff = [...s.eff, { key: k, commit: c, since: true, op6: e.op6 }]; e.op6 = false;
        outs.push({ s, label: () => `${E} acknowledges the input of commit ${c} (effect)` });
        break;
      }
      case "posteff":
        readCheck("checks after the effect", (s, e) => { e.phase = "idle"; return { s, label: () => `${E} checks after the effect: passes on register ${s.reg}` }; });
        break;
    }
  }
  return outs;
};

const keyOf = (s: State) =>
  `${s.reg}|${s.recs}|${s.pend}|${s.at.map((a) => a.sig).join(";")}|` +
  s.ex.map((e) => `${e.phase},${e.exp},${e.acked},${e.handed},${e.marked},${e.cur},${e.ok},${e.intent ? e.intent.r + e.intent.name : ""},${e.op6}`).join(";") +
  `|${s.eff.map((f) => f.key + (f.since ? "+" : "-") + (f.op6 ? "!" : "")).join(",")}|${s.faults},${s.crashes},${s.retries},${s.lastPass}`;

/** a set of 64-bit fingerprints (two 32-bit FNV-1a variants), open addressing; with a depth per entry */
class Seen {
  private a = new Uint32Array(1 << 20); private b = new Uint32Array(1 << 20); private d = new Uint8Array(1 << 20);
  size = 0;
  /** true if the state is new, or now reached at a smaller depth (only when `byDepth`) */
  add(str: string, depth: number, byDepth: boolean): boolean {
    let h1 = 0x811c9dc5, h2 = 0x9747b28c;
    for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 ^ c, 2246822519) ^ (h2 >>> 15); }
    h1 = (h1 | 1) >>> 0; h2 = h2 >>> 0; // h1 never 0: 0 marks an empty slot
    if (this.size * 10 > this.a.length * 6) this.grow();
    const mask = this.a.length - 1;
    for (let j = (h1 ^ h2) & mask; ; j = (j + 1) & mask) {
      if (this.a[j] === 0) { this.a[j] = h1; this.b[j] = h2; this.d[j] = Math.min(depth, 255); this.size++; return true; }
      if (this.a[j] === h1 && this.b[j] === h2) {
        if (byDepth && depth < this.d[j]) { this.d[j] = depth; return true; }
        return false;
      }
    }
  }
  private grow() {
    const { a, b, d } = this;
    this.a = new Uint32Array(a.length * 2); this.b = new Uint32Array(a.length * 2); this.d = new Uint8Array(a.length * 2);
    const mask = this.a.length - 1;
    for (let i = 0; i < a.length; i++) if (a[i] !== 0)
      for (let j = (a[i] ^ b[i]) & mask; ; j = (j + 1) & mask) if (this.a[j] === 0) { this.a[j] = a[i]; this.b[j] = b[i]; this.d[j] = d[i]; break; }
  }
}

interface Result { states: number; ends: number; first: Map<string, string[]>; counts: Map<string, number>; ms: number }

/** every state reachable within the bounds, depth first; with `depth`, only traces of at most that many actions, a
 *  state being explored again when it is reached by a shorter trace (iterative deepening: a shortest counterexample) */
const explore = (cfg: Cfg, depth = Infinity): Result => {
  const t0 = performance.now();
  const init: State = { reg: 0, recs: [], pend: [], at: [], ex: Array.from({ length: cfg.execs }, () => fresh(1)), eff: [],
    faults: 0, crashes: 0, retries: 0, lastPass: -1 };
  const byDepth = depth !== Infinity;
  const seen = new Seen();
  seen.add(keyOf(init), 0, byDepth);
  const first = new Map<string, string[]>(), counts = new Map<string, number>();
  let ends = 0;
  const trace: (() => string)[] = [];
  const go = (s: State) => {
    if (trace.length >= depth) return;
    for (const o of successors(cfg, s)) {
      trace.push(o.label);
      if (o.bad) {
        const tag = `${o.bad.kind} (${o.s.faults} faulty commit${o.s.faults === 1 ? "" : "s"})`;
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
        const f = first.get(o.bad.kind);
        if (!f || f.length > trace.length + 1) first.set(o.bad.kind, [...trace.map((l) => l()), `VIOLATION ${o.bad.kind}: ${o.bad.what}`]);
      }
      if (o.end || o.bad) ends++;
      else if (seen.add(keyOf(o.s), trace.length, byDepth)) go(o.s);
      trace.pop();
    }
  };
  go(init);
  return { states: seen.size, ends, first, counts, ms: performance.now() - t0 };
};

/** the shortest counterexample of kind k: iterative deepening */
const shortest = (cfg: Cfg, k: string, max = 40): string[] | null => {
  for (let d = 1; d <= max; d++) { const r = explore(cfg, d); const t = r.first.get(k); if (t) return t; }
  return null;
};

const arg = (name: string, d: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : d; };
const show = (name: string, r: Result) => {
  console.log(`${name}\n  ${r.states} states, ${r.ends} ends of a run, ~${(r.ms / 1000).toFixed(1)} s`);
  for (const [k, n] of [...r.counts].sort()) console.log(`  violations ${k}: ${n}`);
};
const print = (title: string, tr: string[]) => { console.log(`  ${title} (${tr.length - 1} actions):`); tr.forEach((l, j) => console.log(`    ${j + 1}. ${l}`)); };

// a bound the exploration does not have, or a step kind it does not know, would explore less than was asked
const count = /^(0|[1-9]\d*)$/, kindList = new RegExp(`^(${STEP_KINDS.map(([n]) => n.replace("+", "\\+")).join("|")})(,(${STEP_KINDS.map(([n]) => n.replace("+", "\\+")).join("|")}))*$`);
if (main) checkArgs(process.argv.includes("--design") ? ["repeat", "shortest"] : ["full"], process.argv.includes("--design")
  ? { design: ["fixed", "designed"], kinds: kindList, execs: count, attempts: count, faults: count, crashes: count, R: count, retries: count } : {});

let failed = 0;
const expect = (ok: boolean, what: string) => { if (!ok) failed++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
if (!main) {
  // imported: the definitions above only
} else if (process.argv.includes("--design")) {
  const cfg: Cfg = { kinds: arg("kinds", "input,input+out,timer,timer+out").split(","), fixed: arg("design", "fixed") === "fixed", execs: Number(arg("execs", "1")), A: Number(arg("attempts", "5")),
    N: Number(arg("faults", "2")), C: Number(arg("crashes", "2")), R: Number(arg("R", "0")), retries: Number(arg("retries", "0")),
    repeat: process.argv.includes("--repeat") };
  const r = explore(cfg);
  show(JSON.stringify(cfg), r);
  for (const [k, tr] of r.first) print(`a counterexample to ${k}`, process.argv.includes("--shortest") ? shortest(cfg, k) ?? tr : tr);
} else {
  const S = (r: Result) => [...r.counts.keys()].filter((k) => k[0] === "S");
  const N = (r: Result) => [...r.counts.keys()].filter((k) => k.startsWith("N ")); // N-OP6 is reported, not a failure
  const two = ["input", "timer+out"]; // an acknowledged input, and a message handed and settled
  const base: Cfg = { kinds: two, fixed: false, execs: 1, A: 4, N: 2, C: 2, R: 0, retries: 0, repeat: false };
  const holds = (r: Result) => { expect(S(r).length === 0, "S1, S2, S3 hold"); expect(N(r).length === 0, "N holds"); };
  const runs: [string, Cfg, (r: Result) => void][] = [
    ["as designed, one executor, one faulty commit (Theorem 2)", { ...base, N: 1 }, holds],
    ["as designed, one executor, two faulty commits", base,
      (r) => expect(S(r).some((k) => k.startsWith("S3")), "P5 is false as designed: a counterexample to S3")],
    ["D1, one executor, every commit faulty", { ...base, fixed: true, N: 4 }, holds],
    ["D1, one executor, R = 1 and a retry", { ...base, fixed: true, N: 4, R: 1, retries: 1 }, holds],
    ["D1, one executor, each operation applied up to twice", { ...base, fixed: true, A: 3, N: 2, repeat: true }, holds],
    ["D1, two executors at once", { ...base, fixed: true, execs: 2, A: 3, N: 1, C: 1 },
      (r) => { expect(S(r).length === 0, "S1, S2, S3 hold"); expect(N(r).length === 0, "N holds outside OP-6's cases (N-OP6: P4' says why)"); }],
  ];
  if (process.argv.includes("--full"))
    runs.push(
      ["D1, one executor, five commits", { ...base, fixed: true, A: 5, N: 2 }, holds],
      ["D1, one executor, three crashes", { ...base, fixed: true, N: 4, C: 3 }, holds],
      ["D1, one executor, each operation applied up to twice, three faulty commits", { ...base, fixed: true, A: 3, N: 3, repeat: true }, holds],
      ["D1, one executor, every step kind", { ...base, fixed: true, kinds: STEP_KINDS.map(([n]) => n), N: 4 }, holds],
      ["D1, two executors at once, two faulty commits", { ...base, fixed: true, execs: 2, A: 3, N: 2, C: 1 },
        (r) => { expect(S(r).length === 0, "S1, S2, S3 hold"); expect(N(r).length === 0, "N holds outside OP-6's cases"); }],
    );
  for (const [name, cfg, judge] of runs) {
    const r = explore(cfg);
    show(`${name} ${JSON.stringify(cfg)}`, r);
    judge(r);
    if (r.first.has("S3")) { const t = shortest({ ...cfg }, "S3"); if (t) print("the shortest counterexample to S3", t); }
    else for (const [k, tr] of r.first) print(`a counterexample to ${k}`, tr);
  }
  console.log(failed ? `durable-p5: ${failed} FAILED` : "durable-p5: every result as durable-p5.md states it");
  process.exit(failed ? 1 : 0);
}
