// Item 1, OP-6 (docs/design/durable-op6.md): the exhaustive small-scope model of fencing by generation. It extends the
// model of test/durable-p5.ts (the store, the commits, the check K0 to K5 of docs/design/durable-proof.md, the
// deletion rule with D1, a faulty store, crashes) with what durable-op6.md adds:
//   - a generation per run, taken when the run starts, and the store's fence F: `fence(g)` raises F to g (R1);
//   - a commit applies only if its version is `expect` and its generation is F, in one atomic step (R1); its answer
//     may come later, after a fence of another run: then it is `fenced` although the commit applied (it was
//     linearized before the fence), and the executor stops as at a crash at the commit point (durable-op6.md 3.1);
//   - K6: a check whose executor's generation is below F is fenced: the executor stops, no breach (R2);
//   - the receivers VIZ controls: the peer that takes hand-offs and the client that takes acknowledgements keep the
//     highest generation they took from the instance's store and refuse a lower one (R3); the client's requests carry
//     that generation back (its echo);
//   - holds: the first commit of a run holds every record a run of a lower generation may still act on (an
//     unsettled outbox entry; a commit record with an input that is not released); a held record is not released
//     until its receiver has shown it refuses the lower generations: the settlement of a hand-off the run made itself,
//     or a request of the client whose echo is at least the hold's generation (R4); or until the stop record of every
//     lower run that may act on it is found before the check (O2 (b), `holdLift`);
//   - the fence first: a run fences the store before its restart's read (R5);
//   - tombstones (R6): the first commit of a run marks every record a run of a lower generation may still act on and
//     whose receiver cannot be fenced (a commit record with an input from the client outside VIZ, pending or within
//     the response index; the head outbox entry for a peer outside VIZ that does not honor EF), with the generations
//     that may still act on it; the mark survives the record's release and deletion, and a failing check names it.
//     A generation leaves a tombstone only when the commit's read, before its check, found that generation's stop
//     record: written by the run after it stopped (its fenced check, or a commit answered fenced), or by the operator
//     on behalf of a run whose process is gone (modelled at its crash, the earliest an honest operator can).
// Executors act at once, and every action of one may be delayed by any number of actions of the others: a pause of
// any length at any point. The publisher's check and its hand-off are two actions, and so are a retry's check and its
// answer (durable-p5.ts made each one action), so that a pause between them is explored too.
//
// It checks, at every check of the instance:
//   S1 to S3  P5 (a) to (c), as in durable-p5.ts, at a check that passes;
//   N         at a check that fails (a breach, or a fenced check), every effect taken by its receiver since the last
//             check that passed is named: its record is in the read, its key is in the live set, or a tombstone of it
//             is in the manifest (P4); a miss whose every effect lies in a window of R1 to R5 (W-ext: an answer to the
//             client outside VIZ; W-peer: a hand-off to the peer outside VIZ; each sent by a run whose last check read
//             its own generation, after a higher fence) is reported as N-W;
//   B         a check that fails as a breach (not fenced) on a run with no faulty commit: with fencing, a pause and a
//             takeover are a delay, never a breach.
//   tsx test/durable-op6.ts [--full]          the matrix of durable-op6.md section 8, mutations included
//   tsx test/durable-op6.ts --run --execs 2 --attempts 4 --faults 0 --crashes 1 [--R 1 --retries 1] [--external]
//                            [--external-peer] [--lift stop|commit|time|late] [--no R1,R2,R3,R4,R5,R6]
//                            [--hold-lift stop|one|late] [--kinds input,timer+out]
// --lift names the mutations of the lift of a tombstone: `commit` (a generation is taken as done with a record once a
// later commit of it is on the chain), `time` (a tombstone expires at the next commit), `late` (the stop records are
// read when the commit is made, after its check, instead of before the read).
// --hold-lift: the holds lifted by the stop records too (O2 (b), section 10): `stop` as built; `one` the mutation that
// takes the stop record of one lower run for all of them; `late` reads them when the commit is made, after its check.
// The exit code is 1 when a result differs from what durable-op6.md states.

import { checkArgs, isMain } from "./durable-args.js";
/** run as a script, not imported (test/durable-store.ts imports the model to check the store's code against it) */
const main = isMain(import.meta.url);

export type Key = string; // "C<id>": the commit record of commit <id>; "O<id>": its outbox entry (at most one per commit)
export type Status = "none" | "pend" | "ack" | "uns" | "set";
export type Live = [Key, Status][]; // sorted by key
export type Held = [Key, number][]; // a held key, with the generation of the run that holds it; sorted by key
export type Tomb = [Key, number[]][]; // a tombstone: a key, with the generations that may still act on it; sorted by key

export interface Attempt {
  id: number; parent: number; v: number; gen: number;
  input: boolean; settles: Key | null; live: Live; idx: number[]; held: Held; tomb: Tomb; K: Key[]; ins: Key[]; sig: string;
}
export type Phase = "fence" | "restart" | "idle" | "commit" | "post" | "ack" | "send" | "posteff" | "stopped";
export type Res = "ok" | "conflict" | "fenced" | "late"; // late: applied, its answer still to come (ok, or fenced)
export interface Send { kind: "hand" | "retry"; key: Key }
export interface Exec {
  phase: Phase; gen: number; exp: number; acked: Key[]; handed: Key | null; marked: boolean; cur: number; res: Res;
  run: number; intent: Intent | null; send: Send | null;
  preF: number; // the fence F that the executor's last passing check read
}
export interface Intent {
  r: number; name: string; input: boolean; out: boolean; settles: Key | null; echo: number;
  stops: number[]; // the stop records the read found, before its check (R6)
}
export interface Effect { key: Key; commit: number; since: boolean; w: boolean }
export interface State {
  reg: number; recs: Key[]; pend: string[]; F: number; G: number; gy: number; gc: number;
  at: Attempt[]; ex: Exec[]; eff: Effect[];
  stops: number[]; // the generations whose stop record is written (R6), sorted
  faults: number; crashes: number; retries: number; lastPass: number;
}
export type Rule = "R1" | "R2" | "R3" | "R4" | "R5" | "R6";
export type Lift = "stop" | "commit" | "time" | "late";
export interface Cfg {
  kinds: string[]; execs: number; A: number; N: number; C: number; R: number; retries: number; external: boolean;
  extPeer: boolean; // the peer is outside VIZ and does not honor EF: it takes every hand-off
  off: Rule[];
  lift: Lift; // how a tombstone is lifted: `stop` is R6; the others are mutations
  /** O2 (b): a hold is lifted too once the stop record of every lower generation that may act on its record is found:
   *  before the read's check (`stop`); a mutation, that of one of them only (`one`); a variant, read when the commit is
   *  made (`late`), which no run tells from `stop`: a check of the run comes between the lift and the deletion, which a
   *  later commit makes; not set: R4's two lifts only */
  holdLift?: "stop" | "one" | "late";
  anyGen: boolean; // the faulty store may apply an operation of a commit of generation g while F > g (SA2g broken)
}
export const on = (cfg: Cfg, r: Rule) => !cfg.off.includes(r);
/** whether tombstones and stop records are in play: R6, with a receiver outside VIZ that cannot be fenced */
const tombs = (cfg: Cfg) => on(cfg, "R6") && (cfg.external || cfg.extPeer);
/** whether stop records are in play: for the tombstones, or for the holds (O2 (b)) */
const stopping = (cfg: Cfg) => tombs(cfg) || cfg.holdLift !== undefined;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const liveOf = (s: State, r: number): Live => (r === 0 ? [] : s.at[r - 1].live);
export const idxOf = (s: State, r: number): number[] => (r === 0 ? [] : s.at[r - 1].idx);
export const heldOf = (s: State, r: number): Held => (r === 0 ? [] : s.at[r - 1].held);
export const tombOf = (s: State, r: number): Tomb => (r === 0 ? [] : s.at[r - 1].tomb);
export const verOf = (s: State, r: number): number => (r === 0 ? 0 : s.at[r - 1].v);
const idOfKey = (k: Key) => Number(k.slice(1));
const below = (s: State, a: number, d: number): boolean => {
  for (let r = d; ; r = s.at[r - 1].parent) { if (r === a) return true; if (r === 0) return false; }
};
const honest = (s: State, r: number): string => {
  const chain: Attempt[] = [];
  for (let c = r; c !== 0; c = s.at[c - 1].parent) chain.unshift(s.at[c - 1]);
  const recs = new Set<Key>();
  for (const a of chain) { for (const k of a.K) recs.delete(k); for (const k of a.ins) recs.add(k); }
  return [...recs].sort(cmp).join();
};
const clone = (s: State): State => ({ ...s, ex: s.ex.map((e) => ({ ...e })), eff: s.eff.map((e) => ({ ...e })) });
/** a stop record of generation g (R6): written by the run after it stopped, or by the operator for a run that is gone */
const stopRecord = (cfg: Cfg, s: State, g: number) => { if (stopping(cfg) && g > 0 && !s.stops.includes(g)) s.stops = [...s.stops, g].sort((a, b) => a - b); };
/** the head unit of the queue in a live set: the unsettled entry of the oldest commit (PUBLISH line 2) */
const headOf = (s: State, live: Live): Key | undefined =>
  live.filter(([, st]) => st === "uns").map(([k]) => k).sort((a, b) => verOf(s, idOfKey(a)) - verOf(s, idOfKey(b)))[0];
export const fresh = (cfg: Cfg, run: number): Exec => ({
  phase: on(cfg, "R5") ? "fence" : "restart", gen: 0, exp: -1, acked: [], handed: null, marked: false, cur: 0,
  res: "ok", run, intent: null, send: null, preF: 0,
});

/** K0 to K5 (section 3.4 of durable-proof.md) */
export const passes = (s: State, e: Exec): boolean => {
  if (e.exp >= 0 && s.reg !== e.exp) return false; // K0
  if (s.reg === 0) return s.recs.length === 0; // K1
  const live = liveOf(s, s.reg);
  if (!live.some(([k]) => k === `C${s.reg}`)) return false; // K4
  if (live.length !== s.recs.length) return false; // K2
  return live.every(([k], i) => k === s.recs[i]);
};

export type Verdict = { kind: "S1" | "S2" | "S3" | "N" | "N-W" | "B"; what: string } | null;
export interface Out { s: State; label: () => string; end?: boolean; bad?: Verdict }

/** a check by executor i, in place */
const check = (cfg: Cfg, s: State, i: number): { pass: boolean; fenced: boolean; bad: Verdict } => {
  const e = s.ex[i];
  const fenced = on(cfg, "R2") && e.gen > 0 && e.gen < s.F; // K6 (before its fence, under R5 removed, it is skipped)
  if (fenced || !passes(s, e)) {
    // named: a record in the read, a key of the live set, or a tombstone of the manifest (R6)
    const named = new Set<Key>([...s.recs, ...liveOf(s, s.reg).map(([k]) => k), ...tombOf(s, s.reg).map(([k]) => k)]);
    const miss = s.eff.filter((f) => f.since && !named.has(f.key));
    if (miss.length)
      return { pass: false, fenced, bad: { kind: miss.every((f) => f.w) ? "N-W" : "N", what: `the ${fenced ? "fenced check" : "breach"} does not name ${miss.map((f) => f.key).join(", ")}` } };
    if (!fenced && s.faults === 0) return { pass: false, fenced, bad: { kind: "B", what: `a breach with no faulty commit (register ${s.reg}, records [${s.recs}])` } };
    return { pass: false, fenced, bad: null };
  }
  const orphan = s.eff.filter((f) => !below(s, f.commit, s.reg));
  if (orphan.length) return { pass: true, fenced, bad: { kind: "S3", what: `effect on ${orphan.map((f) => f.key).join(", ")} from a commit off the chain of register ${s.reg}` } };
  if (s.lastPass >= 0 && !below(s, s.lastPass, s.reg)) return { pass: true, fenced, bad: { kind: "S2", what: `rollback to register ${s.reg} from ${s.lastPass}` } };
  const h = honest(s, s.reg);
  if (h !== s.recs.join()) return { pass: true, fenced, bad: { kind: "S1", what: `records [${s.recs}], the chain gives [${h}]` } };
  for (const f of s.eff) f.since = false;
  s.lastPass = s.reg;
  e.exp = s.reg; e.preF = s.F;
  return { pass: true, fenced, bad: null };
};

/** whether the live set of state record r releases key k with status st: the deletion rule with D1, and R4's holds */
export const releasedBy = (cfg: Cfg, s: State, r: number, k: Key, st: Status): boolean =>
  !(on(cfg, "R4") && heldOf(s, r).some(([h]) => h === k)) &&
  (st === "set" || (st === "none" && k !== `C${r}`) || (st === "ack" && !idxOf(s, r).includes(idOfKey(k))));

/** the transaction of a step by executor e on the register it read (STEP line 6, the deletion rule, R4) */
export const build = (cfg: Cfg, s: State, e: Exec, { r, input, out, settles, echo, stops }: Intent): Attempt => {
  const Lr = liveOf(s, r), idx = idxOf(s, r);
  const id = s.at.length + 1;
  const K = Lr.filter(([k, st]) => releasedBy(cfg, s, r, k, st)).map(([k]) => k);
  const m = new Map<Key, Status>(Lr);
  const held = new Map<Key, number>(heldOf(s, r));
  if (!e.marked && on(cfg, "R4")) // the first commit of a run holds what a lower generation may still act on
    for (const [k, st] of Lr) {
      const client = (st === "pend" || st === "ack") && !releasedBy(cfg, s, r, k, st);
      if ((client && !cfg.external) || st === "uns") held.set(k, Math.max(held.get(k) ?? 0, e.gen));
    }
  for (const [k, st] of Lr) if (st === "pend" && (e.acked.includes(k) || !e.marked)) m.set(k, "ack"); // acked(x); restart
  if (settles) {
    m.set(settles, "set");
    if ((held.get(settles) ?? Infinity) <= e.gen) held.delete(settles); // its own accepted hand-off fenced the peer
  }
  if (input && !cfg.external) // the client's request echoes the generation it holds
    for (const [k, g] of [...held]) if (k[0] === "C" && g <= echo) held.delete(k);
  if (cfg.holdLift) { // O2 (b): no run below the hold may still act on the record
    const found = cfg.holdLift === "late" ? s.stops : stops;
    for (const [k, h] of [...held]) {
      const lower: number[] = [];
      for (let g = s.at[idOfKey(k) - 1].gen; g < h; g++) lower.push(g);
      if (cfg.holdLift === "one" ? lower.some((g) => found.includes(g)) : lower.every((g) => found.includes(g))) held.delete(k);
    }
  }
  for (const k of K) { m.delete(k); held.delete(k); }
  // R6: tombstones. The stop records that lift: those the read found before its check (`late`: those there now).
  const seen = cfg.lift === "late" ? s.stops : stops;
  const tomb = new Map<Key, number[]>(cfg.lift === "time" ? [] : tombOf(s, r)); // `time`: every old one has expired
  if (!e.marked && tombs(cfg)) { // the first commit of a run marks what a lower generation may still act on
    const head = cfg.extPeer ? headOf(s, Lr) : undefined;
    for (const [k, st] of Lr) {
      const client = cfg.external && k[0] === "C" && (st === "pend" || (st === "ack" && idx.includes(idOfKey(k))));
      if (!client && k !== head) continue;
      const gs = new Set(tomb.get(k) ?? []);
      for (let g = s.at[idOfKey(k) - 1].gen; g < e.gen; g++) gs.add(g); // the generations that may act on it
      tomb.set(k, [...gs].sort((a, b) => a - b));
    }
  }
  const after = (k: Key): number[] => { // `commit`: the generations of the commits after k's on the chain read
    const gs: number[] = [];
    for (let c = r; c !== 0 && c !== idOfKey(k); c = s.at[c - 1].parent) gs.push(s.at[c - 1].gen);
    return gs;
  };
  for (const [k, gs] of [...tomb]) {
    const done = cfg.lift === "commit" ? after(k) : seen;
    const left = gs.filter((g) => !done.includes(g));
    if (left.length) tomb.set(k, left); else tomb.delete(k);
  }
  const ins: Key[] = [`C${id}`];
  m.set(`C${id}`, input ? "pend" : "none");
  if (out) { m.set(`O${id}`, "uns"); ins.push(`O${id}`); }
  const live = [...m.entries()].sort((a, b) => cmp(a[0], b[0]));
  const hl = [...held.entries()].sort((a, b) => cmp(a[0], b[0]));
  const tb: Tomb = [...tomb.entries()].sort((a, b) => cmp(a[0], b[0]));
  const nidx = input ? (cfg.R === 0 ? [] : [...idx, id].slice(-cfg.R)) : idx;
  return { id, parent: r, v: verOf(s, r) + 1, gen: e.gen, input, settles, live, idx: nidx, held: hl, tomb: tb, K, ins,
    sig: `${r}/${e.gen}/${live.map(([k, st]) => k + st).join(",")}/${nidx}/${hl.map(([k, g]) => k + g).join(",")}` +
      (tb.length ? `/${tb.map(([k, gs]) => k + gs.join(".")).join(",")}` : "") };
};

const land = (s: State, op: string) => {
  const [id, kind, key] = op.split(":");
  if (kind === "W") s.reg = Number(id);
  else if (kind === "I") { if (!s.recs.includes(key)) s.recs = [...s.recs, key].sort(cmp); }
  else s.recs = s.recs.filter((k) => k !== key);
};

/** whether the executor's next action reads or writes the store (the store's own steps are explored before those) */
const observes = (e: Exec) => e.phase !== "ack" && e.phase !== "send" && e.phase !== "stopped";

/** a receiver takes an effect of generation g, or refuses it (R3); the client outside VIZ takes every answer */
const take = (cfg: Cfg, s: State, to: "peer" | "client", g: number): boolean => {
  if (to === "client" && cfg.external) return true;
  if (to === "peer" && cfg.extPeer) return true; // a peer outside VIZ without EF
  const have = to === "peer" ? s.gy : s.gc;
  if (on(cfg, "R3") && g < have) return false;
  if (to === "peer") s.gy = Math.max(s.gy, g); else s.gc = Math.max(s.gc, g);
  return true;
};

export const STEP_KINDS: [string, boolean, boolean][] = [["input", true, false], ["input+out", true, true], ["timer", false, false], ["timer+out", false, true]];

export const successors = (cfg: Cfg, s0: State): Out[] => {
  const outs: Out[] = [];
  if (s0.pend.length && s0.ex.some(observes))
    for (const op of new Set(s0.pend)) {
      const s = clone(s0);
      s.pend = s.pend.filter((x, j) => j !== s.pend.indexOf(op));
      land(s, op);
      outs.push({ s, label: () => `the store applies ${op}` });
    }
  for (let i = 0; i < s0.ex.length; i++) {
    const e0 = s0.ex[i];
    const E = `E${i + 1} (run ${e0.run}, generation ${e0.gen || "-"})`;
    if (s0.crashes < cfg.C && e0.phase !== "fence" && e0.phase !== "restart" && e0.phase !== "commit") {
      const s = clone(s0); s.ex[i] = fresh(cfg, e0.run + 1); s.crashes++;
      const lifted = stopping(cfg) && e0.phase !== "stopped" && e0.gen > 0;
      stopRecord(cfg, s, e0.gen); // the operator's lift (O5): the process is gone, so its stop record is written for it
      outs.push({ s, label: () => `${E} ${e0.phase === "stopped" ? "is started again" : "crashes"}${lifted ? `; the operator writes the stop record of generation ${e0.gen}` : ""}` });
    }
    const readCheck = (label: string, then: (s: State, e: Exec) => Out | Out[] | null) => {
      const s = clone(s0);
      const r = check(cfg, s, i);
      if (!r.pass || r.bad) {
        if (r.pass || !r.fenced || r.bad) {
          outs.push({ s, label: () => `${E} ${label}: the check ${r.pass ? "passes" : r.fenced ? "is fenced" : "fails"} (register ${s.reg}, records [${s.recs}], F ${s.F})`, end: true, bad: r.bad });
          return;
        }
        s.ex[i] = { ...s.ex[i], phase: "stopped", intent: null, send: null, handed: null };
        stopRecord(cfg, s, s.ex[i].gen); // after the stop: every effect of the run precedes it
        outs.push({ s, label: () => `${E} ${label}: the check is fenced (F ${s.F}); the executor stops${stopping(cfg) ? " and writes its stop record" : ""}` });
        return;
      }
      const o = then(s, s.ex[i]);
      if (o) for (const x of Array.isArray(o) ? o : [o]) outs.push(x);
    };
    switch (e0.phase) {
      case "fence": {
        const s = clone(s0); const e = s.ex[i];
        e.gen = ++s.G; s.F = Math.max(s.F, e.gen); // LOCK-g gives a unique generation; the fence raises F
        // SA2g: no operation of a commit of a lower generation lands after the fence (they are void, as frames
        // beyond a seal are in VIZ's engine)
        if (!cfg.anyGen) s.pend = s.pend.filter((op) => s.at[Number(op.split(":")[0]) - 1].gen >= s.F);
        e.phase = on(cfg, "R5") ? "restart" : "idle";
        outs.push({ s, label: () => `${E} takes generation ${e.gen} and fences the store (F ${s.F})` });
        break;
      }
      case "restart":
        readCheck("restarts", (s, e) => {
          e.phase = on(cfg, "R5") ? "idle" : "fence";
          return { s, label: () => `${E} restarts: the check passes on register ${s.reg}` };
        });
        break;
      case "idle": {
        if (s0.at.length < cfg.A) {
          for (const [name, input, out] of STEP_KINDS.filter(([n]) => cfg.kinds.includes(n)))
            readCheck("reads for a step", (s, e) => {
              e.intent = { r: s.reg, name, input, out, settles: null, echo: input && !cfg.external ? s.gc : 0, stops: s.stops };
              e.phase = "commit";
              return { s, label: () => `${E} reads register ${s.reg}, the check passes; computes a step (${name}${input && !cfg.external ? `, the client's echo ${s.gc}` : ""})` };
            });
          if (e0.handed)
            readCheck("reads for a settlement", (s, e) => {
              if (!liveOf(s, s.reg).some(([k, st]) => k === e.handed && st === "uns")) return null;
              const u = e.handed!;
              e.intent = { r: s.reg, name: `settles ${u}`, input: false, out: false, settles: u, echo: 0, stops: s.stops }; e.phase = "commit";
              return { s, label: () => `${E} reads register ${s.reg}, the check passes; computes the settlement of ${u}` };
            });
        }
        if (!e0.handed)
          readCheck("reads to publish", (s, e) => {
            const u = headOf(s, liveOf(s, s.reg));
            if (!u) return null;
            e.send = { kind: "hand", key: u }; e.phase = "send";
            return { s, label: () => `${E} reads register ${s.reg}, the check passes; will hand ${u}` };
          });
        if (s0.retries < cfg.retries)
          readCheck("reads for a retry", (s) => {
            const res: Out[] = [];
            for (const [k, st] of liveOf(s, s.reg)) {
              if (!(st === "pend" || st === "ack") || !idxOf(s, s.reg).includes(idOfKey(k))) continue;
              const t = clone(s); const te = t.ex[i];
              te.send = { kind: "retry", key: k }; te.phase = "send"; t.retries++;
              res.push({ s: t, label: () => `${E} reads register ${s.reg}, the check passes; will answer a retry from ${k}` });
            }
            return res;
          });
        readCheck("reads", (s) => ({ s, label: () => `${E} reads register ${s.reg}, the check passes; commits nothing` }));
        break;
      }
      case "commit": {
        const a = build(cfg, s0, e0, e0.intent!);
        const what = `commit ${a.id} (${e0.intent!.name}, generation ${e0.gen}, from register ${a.parent}, deletes [${a.K}]${a.held.length ? `, holds [${a.held.map(([k, g]) => `${k}@${g}`)}]` : ""})`;
        {
          const s = clone(s0); const e = s.ex[i];
          s.at = [...s.at, a]; e.cur = a.id; e.intent = null;
          if (on(cfg, "R1") && e.gen < s.F) e.res = "fenced";
          else if (verOf(s, s.reg) === a.v - 1) {
            s.reg = a.id; s.recs = [...new Set([...s.recs.filter((k) => !a.K.includes(k)), ...a.ins])].sort(cmp);
            e.res = "ok"; e.exp = a.id;
          } else e.res = "conflict";
          e.phase = "post";
          outs.push({ s, label: () => `${E} commits ${what}: the store is honest and answers ${e.res}` });
          if (e.res === "ok") { // the same commit, its answer delayed past any actions of the others (a fence among them)
            const s2 = clone(s); s2.ex[i].res = "late";
            outs.push({ s: s2, label: () => `${E} commits ${what}: the store is honest and applies it; the answer is not yet back` });
          }
        }
        if (s0.faults < cfg.N)
          for (const ok of [true, false]) {
            const s = clone(s0); const e = s.ex[i];
            s.at = [...s.at, a]; e.cur = a.id; e.intent = null; s.faults++;
            if (cfg.anyGen || e.gen >= s.F) // under SA2g, nothing of a commit of a fenced generation ever lands
              s.pend = [...s.pend, `${a.id}:W`, ...a.ins.map((k) => `${a.id}:I:${k}`), ...a.K.map((k) => `${a.id}:D:${k}`)].sort(cmp);
            e.res = ok ? "ok" : "conflict"; if (ok) e.exp = a.id; e.phase = "post";
            outs.push({ s, label: () => `${E} commits ${what}: the store answers ${ok ? "ok" : "conflict"} and applies nothing yet (FAULTY)` });
          }
        break;
      }
      case "post":
        if (e0.res === "late" && on(cfg, "R1") && e0.gen < s0.F) { // the append preceded the fence; the answer follows it
          const s = clone(s0);
          s.ex[i] = { ...s.ex[i], phase: "stopped", intent: null, send: null, handed: null, res: "fenced" };
          stopRecord(cfg, s, e0.gen);
          outs.push({ s, label: () => `${E}'s commit ${e0.cur} applied before the fence (F ${s.F}); the store answers fenced; the executor stops${stopping(cfg) ? " and writes its stop record" : ""}` });
          break;
        }
        readCheck("checks after its commit", (s, e) => {
          if (e.res === "late") e.res = "ok"; // no fence came between: the answer is ok
          if (e.res === "fenced") {
            s.ex[i] = { ...e, phase: "stopped", handed: null };
            stopRecord(cfg, s, e.gen);
            return { s, label: () => `${E} checks after its commit: the store answered fenced; the executor stops${stopping(cfg) ? " and writes its stop record" : ""}` };
          }
          if (e.res === "conflict")
            return { s, label: () => `${E} checks after its commit: passes; reports the conflict`, end: true, bad: s.faults === 0 ? { kind: "B", what: "a conflict reported with no faulty commit" } : null };
          e.acked = []; e.marked = true;
          const a = s.at[e.cur - 1];
          if (a.settles && a.settles === e.handed) e.handed = null;
          e.phase = a.input ? "ack" : "idle"; if (!a.input) e.cur = 0;
          return { s, label: () => `${E} checks after its commit: passes on register ${s.reg}` };
        });
        break;
      case "ack": {
        const s = clone(s0); const e = s.ex[i];
        const k = `C${e.cur}`, c = e.cur;
        const w = cfg.external && e.gen < s.F && e.preF === e.gen;
        const took = take(cfg, s, "client", e.gen);
        e.acked = [...new Set([...e.acked, k])].sort(cmp); e.phase = "posteff"; e.cur = 0;
        if (took) s.eff = [...s.eff, { key: k, commit: c, since: true, w }];
        outs.push({ s, label: () => `${E} acknowledges the input of commit ${c} (generation ${e.gen}): ${took ? "the client takes it (effect)" : "the client refuses it"}` });
        break;
      }
      case "send": {
        const s = clone(s0); const e = s.ex[i];
        const { kind, key } = e.send!;
        e.send = null; e.phase = "posteff";
        if (kind === "hand") {
          const w = cfg.extPeer && e.gen < s.F && e.preF === e.gen; // W-peer
          const took = take(cfg, s, "peer", e.gen);
          if (took) { e.handed = key; s.eff = [...s.eff, { key, commit: idOfKey(key), since: true, w }]; }
          outs.push({ s, label: () => `${E} hands ${key} (generation ${e.gen}): ${took ? "the peer takes it (effect)" : "the peer refuses it"}` });
        } else {
          const w = cfg.external && e.gen < s.F && e.preF === e.gen;
          const took = take(cfg, s, "client", e.gen);
          if (took) { e.acked = [...new Set([...e.acked, key])].sort(cmp); s.eff = [...s.eff, { key, commit: idOfKey(key), since: true, w }]; }
          outs.push({ s, label: () => `${E} answers a retry from ${key} (generation ${e.gen}): ${took ? "the client takes it (effect)" : "the client refuses it"}` });
        }
        break;
      }
      case "posteff":
        readCheck("checks after the effect", (s, e) => { e.phase = "idle"; return { s, label: () => `${E} checks after the effect: passes on register ${s.reg}` }; });
        break;
      case "stopped":
        break;
    }
  }
  return outs;
};

const keyOf = (s: State) =>
  `${s.reg}|${s.recs}|${s.pend}|${s.F},${s.G},${s.gy},${s.gc}${s.stops.length ? `,stops ${s.stops}` : ""}|${s.at.map((a) => a.sig).join(";")}|` +
  s.ex.map((e) => `${e.phase},${e.gen},${e.exp},${e.acked},${e.handed},${e.marked},${e.cur},${e.res},${e.preF},${e.intent ? `${e.intent.r}${e.intent.name}${e.intent.echo}${e.intent.stops.length ? `s${e.intent.stops}` : ""}` : ""},${e.send ? e.send.kind + e.send.key : ""}`).join(";") +
  `|${s.eff.map((f) => f.key + (f.since ? "+" : "-") + (f.w ? "w" : "")).join(",")}|${s.faults},${s.crashes},${s.retries},${s.lastPass}`;

/** a set of 64-bit fingerprints (two 32-bit FNV-1a variants), open addressing, as in durable-p5.ts */
class Seen {
  private a = new Uint32Array(1 << 20); private b = new Uint32Array(1 << 20);
  size = 0;
  add(str: string): boolean {
    let h1 = 0x811c9dc5, h2 = 0x9747b28c;
    for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 ^ c, 2246822519) ^ (h2 >>> 15); }
    h1 = (h1 | 1) >>> 0; h2 = h2 >>> 0;
    if (this.size * 10 > this.a.length * 6) this.grow();
    const mask = this.a.length - 1;
    for (let j = (h1 ^ h2) & mask; ; j = (j + 1) & mask) {
      if (this.a[j] === 0) { this.a[j] = h1; this.b[j] = h2; this.size++; return true; }
      if (this.a[j] === h1 && this.b[j] === h2) return false;
    }
  }
  private grow() {
    const { a, b } = this;
    this.a = new Uint32Array(a.length * 2); this.b = new Uint32Array(a.length * 2);
    const mask = this.a.length - 1;
    for (let i = 0; i < a.length; i++) if (a[i] !== 0)
      for (let j = (a[i] ^ b[i]) & mask; ; j = (j + 1) & mask) if (this.a[j] === 0) { this.a[j] = a[i]; this.b[j] = b[i]; break; }
  }
}

interface Result { states: number; ends: number; first: Map<string, string[]>; counts: Map<string, number>; ms: number }

const explore = (cfg: Cfg): Result => {
  const t0 = performance.now();
  const init: State = { reg: 0, recs: [], pend: [], F: 0, G: 0, gy: 0, gc: 0, at: [], ex: Array.from({ length: cfg.execs }, () => fresh(cfg, 1)), eff: [],
    stops: [], faults: 0, crashes: 0, retries: 0, lastPass: -1 };
  const seen = new Seen();
  seen.add(keyOf(init));
  const first = new Map<string, string[]>(), counts = new Map<string, number>();
  let ends = 0;
  const trace: (() => string)[] = [];
  const go = (s: State) => {
    for (const o of successors(cfg, s)) {
      trace.push(o.label);
      if (o.bad) {
        counts.set(o.bad.kind, (counts.get(o.bad.kind) ?? 0) + 1);
        const f = first.get(o.bad.kind);
        if (!f || f.length > trace.length + 1) first.set(o.bad.kind, [...trace.map((l) => l()), `VIOLATION ${o.bad.kind}: ${o.bad.what}`]);
      }
      if (o.end || o.bad) ends++;
      else if (seen.add(keyOf(o.s))) go(o.s);
      trace.pop();
    }
  };
  go(init);
  return { states: seen.size, ends, first, counts, ms: performance.now() - t0 };
};

const arg = (name: string, d: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : d; };
const show = (name: string, r: Result) => {
  console.log(`${name}\n  ${r.states} states, ${r.ends} ends of a run, ~${(r.ms / 1000).toFixed(1)} s`);
  for (const [k, n] of [...r.counts].sort()) console.log(`  violations ${k}: ${n}`);
};
const print = (title: string, tr: string[]) => { console.log(`  ${title} (${tr.length - 1} actions):`); tr.forEach((l, j) => console.log(`    ${j + 1}. ${l}`)); };

// a bound the exploration does not have, a rule or a lift it does not know, would explore another model than was asked
const count = /^(0|[1-9]\d*)$/, kindList = new RegExp(`^(${STEP_KINDS.map(([n]) => n.replace("+", "\\+")).join("|")})(,(${STEP_KINDS.map(([n]) => n.replace("+", "\\+")).join("|")}))*$`);
if (main) checkArgs(process.argv.includes("--run") ? ["run", "external", "external-peer", "any-gen"] : ["full", "traces"], process.argv.includes("--run")
  ? { kinds: kindList, execs: count, attempts: count, faults: count, crashes: count, R: count, retries: count, no: /^R[1-6](,R[1-6])*$/,
    lift: ["stop", "commit", "time", "late"], "hold-lift": ["stop", "one", "late"] } : {});

let failed = 0;
const expect = (ok: boolean, what: string) => { if (!ok) failed++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const two = ["input", "timer+out"]; // an acknowledged input, and a message handed and settled
const base: Cfg = { kinds: two, execs: 2, A: 4, N: 0, C: 1, R: 0, retries: 0, external: false, extPeer: false, off: [], anyGen: false, lift: "stop" };
if (!main) {
  // imported: the definitions above only
} else if (process.argv.includes("--run")) {
  const cfg: Cfg = { kinds: arg("kinds", two.join(",")).split(","), execs: Number(arg("execs", "2")), A: Number(arg("attempts", "4")),
    N: Number(arg("faults", "0")), C: Number(arg("crashes", "1")), R: Number(arg("R", "0")), retries: Number(arg("retries", "0")),
    external: process.argv.includes("--external"), extPeer: process.argv.includes("--external-peer"), anyGen: process.argv.includes("--any-gen"),
    off: (arg("no", "") ? arg("no", "").split(",") : []) as Rule[], lift: arg("lift", "stop") as Lift,
    ...(process.argv.includes("--hold-lift") ? { holdLift: arg("hold-lift", "stop") as "stop" | "one" | "late" } : {}) };
  const r = explore(cfg);
  show(JSON.stringify(cfg), r);
  for (const [k, tr] of r.first) print(`a counterexample to ${k}`, tr);
} else {
  const has = (r: Result, k: string) => r.counts.has(k);
  const S = (r: Result) => ["S1", "S2", "S3"].some((k) => has(r, k));
  const holds = (r: Result) => {
    expect(!S(r), "S1, S2, S3 hold (P5)"); expect(!has(r, "N") && !has(r, "N-W"), "N holds (P4 with fencing)");
    expect(!has(r, "B"), "no breach without a faulty commit (a pause is a delay)");
  };
  const fails = (k: string) => (r: Result) => { expect(!S(r), "S1, S2, S3 hold (P5)"); expect(has(r, k), `${k} fails without the rule`); };
  const inWindow = (w: string) => (r: Result) => { // without R6: misses, each one inside the window
    expect(!S(r), "S1, S2, S3 hold (P5)"); expect(!has(r, "N"), `N holds outside ${w}`); expect(has(r, "N-W"), `a miss inside ${w} exists`);
    expect(!has(r, "B"), "no breach without a faulty commit");
  };
  const misses = (what: string) => (r: Result) => { // a mutation of R6's lift: a miss (in the window, or not)
    expect(!S(r), "S1, S2, S3 hold (P5)"); expect(has(r, "N") || has(r, "N-W"), `N fails when ${what}`);
  };
  const runs: [string, Cfg, (r: Result) => void][] = [
    ["fencing, two executors at once, a restart", base, holds],
    ["fencing, two executors, one faulty commit", { ...base, A: 3, N: 1 }, holds],
    ["fencing, R = 1 and a retry", { ...base, A: 3, R: 1, retries: 1 }, holds],
    ["fencing without R6, a client outside VIZ (the window W-ext)", { ...base, external: true, off: ["R6"] }, inWindow("W-ext")],
    ["fencing with tombstones (R6), a client outside VIZ and a paused old run", { ...base, external: true }, holds],
    ["R6, a client outside VIZ, R = 1 and a retry", { ...base, A: 3, R: 1, retries: 1, external: true }, holds],
    ["fencing without R6, a peer outside VIZ without EF (the window W-peer)", { ...base, A: 3, extPeer: true, off: ["R6"] }, inWindow("W-peer")],
    ["R6, a peer outside VIZ without EF", { ...base, A: 3, extPeer: true }, holds],
    ["R6, a client outside VIZ, R = 1 and a retry, four commits, no crash", { ...base, C: 0, R: 1, retries: 1, external: true }, holds],
    ["R6 lifted by a later commit of the old run, not its stop record", { ...base, C: 0, R: 1, retries: 1, external: true, lift: "commit" }, misses("the old run's commit lifts")],
    ["R6 lifted by time (a tombstone expires at the next commit)", { ...base, A: 3, external: true, lift: "time" }, misses("a tombstone expires")],
    ["R6 with the stop records read after the check, at the commit", { ...base, A: 3, external: true, lift: "late" }, misses("the stop records are read after the check")],
    ["O2 (b), the holds lifted by the stop records too", { ...base, A: 3, holdLift: "stop" }, holds],
    ["O2 (b), one faulty commit", { ...base, A: 3, N: 1, holdLift: "stop" }, holds],
    ["O2 (b) with a hold lifted by the stop record of one lower run, another still paused", { ...base, A: 3, holdLift: "one" }, fails("N")],
    ["fencing, a faulty store that applies a commit of a fenced generation (SA2g broken)", { ...base, A: 3, N: 1, anyGen: true }, fails("N")],
    ["no fencing (OP-6 as it stood)", { ...base, A: 3, off: ["R1", "R2", "R3", "R4", "R5"] }, fails("N")],
    ["without R4 (no holds)", { ...base, A: 3, off: ["R4"] }, fails("N")],
    ["without R3 (receivers take a lower generation)", { ...base, A: 3, off: ["R3"] }, fails("N")],
    ["without R1 (the commit does not compare the generation)", { ...base, A: 3, off: ["R1"] }, fails("B")],
    ["without R2 (no K6: a check does not read the fence)", { ...base, A: 3, off: ["R2"] }, fails("B")],
    ["without R5 (the restart reads before it fences)", { ...base, A: 3, off: ["R5"] }, fails("B")],
  ];
  if (process.argv.includes("--full"))
    runs.push(
      ["fencing, two executors, every commit faulty", { ...base, A: 3, N: 3 }, holds],
      ["fencing, two executors, two restarts", { ...base, A: 3, C: 2 }, holds],
      ["fencing, three executors at once", { ...base, execs: 3, A: 3, C: 0 }, holds],
      ["fencing, every step kind", { ...base, kinds: STEP_KINDS.map(([n]) => n), A: 3 }, holds],
      ["R6, a client outside VIZ, one faulty commit", { ...base, A: 3, N: 1, external: true }, holds],
      ["R6, a client and a peer outside VIZ, R = 1 and a retry", { ...base, A: 3, R: 1, retries: 1, external: true, extPeer: true }, holds],
    );
  for (const [name, cfg, judge] of runs) {
    const r = explore(cfg);
    show(`${name} ${JSON.stringify(cfg)}`, r);
    judge(r);
    for (const [k, tr] of r.first) if (process.argv.includes("--traces") || k !== "B") print(`a run that breaks ${k}`, tr);
  }
  console.log(failed ? `durable-op6: ${failed} FAILED` : "durable-op6: every result as durable-op6.md states it");
  process.exit(failed ? 1 : 0);
}
