// Item 3, milestones M1 and M2: the measurements of docs/design/item3-proof.md. Not a test: the numbers are reported, not
// promised (G6). It fails only if a row of the table of section 1.3 has other counts or verdicts than the document's.
//   tsx test/broker-measure.ts [--only TEXT] [--max-states N]    every broker program of the corpus: the checker's states
//                         and time in both modes, and the explorer's states for R, B, C, and B and C (section 1.3)
//   tsx test/broker-measure.ts --profile [--only TEXT]   what the conversations cost the search without time, and what a
//                         compact record of them (layer A) would save (Q7)
import { DslComponent } from "../src/check/impl.js";
import { StateStore, encodingHooks } from "../src/check/encode.js";
import { exploreKeyed, opaqueName, stateEncoder } from "../src/check/keyed.js";
import { check } from "../src/check/oracle.js";
import type { Conv, Msg, State } from "../src/run/step.js";
import { brokerPrograms, corpus, type Program } from "./broker-corpus.js";
import { Explorer, measure, verdictOf } from "./broker-explorer.js";

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const only = opt("--only") ?? "", max = Number(opt("--max-states") ?? 1_000_000);
if (!Number.isSafeInteger(max) || max < 1) throw new Error("broker-measure: --max-states takes a whole number above 0");
const n = (x: number) => x.toLocaleString("en-US");
const programs: (Program & { paper?: number[] })[] = [...corpus().filter((p) => p.service.broker), ...brokerPrograms()].filter((p) => p.name.includes(only));
if (!programs.length) throw new Error(`broker-measure: no broker program has '${only}' in its name`);

/** The states and the time of a check, three runs, the least time. */
function timed(p: Program, brokers: "native" | "reference") {
  let ms = Infinity, r = check(p.svc, p.comp, { brokers, maxStates: max });
  for (let i = 0; i < 3; i++) { const t = performance.now(); r = check(p.svc, p.comp, { brokers, maxStates: max }); ms = Math.min(ms, performance.now() - t); }
  if (r.result === "error") throw new Error(`${p.name}: ${r.errors[0].message}`);
  return { states: r.states, ms, result: verdictOf(r), verdict: r.result === "violation" ? `violation, ${r.property ?? r.kind}` : r.result };
}

function counts(): void {
  console.log("| Program | reference: states, ms | native: states, ms | `R` | `B` | `C` | `B` and `C` | verdict (level in `R`, `C`) |");
  console.log("|---|---|---|---|---|---|---|---|");
  let bad = 0;
  for (const p of programs) {
    const ref = timed(p, "reference"), nat = timed(p, "native"), x = new Explorer(p);
    const at = (b: boolean, c: boolean, on: boolean) => (on ? measure(x, { b, c }, max) : null);
    const cols = [at(false, false, true), at(true, false, x.hasB), at(false, true, x.hasC), at(true, true, x.hasB && x.hasC)];
    const met = cols.filter((c) => c !== null);
    // the explorer's verdict is the checker's, in every column
    const same = (ref.result === null || met.every((c) => c.result === ref.result)) && new Set(met.map((c) => c.result)).size <= 1 && (x.hasB ? nat.verdict.startsWith("violation") || nat.states <= ref.states : nat.states === ref.states) && ref.verdict === nat.verdict;
    const paper = !p.paper || p.paper.join() === cols.map((c) => c?.states).join();
    if (!same || !paper) bad++;
    const levels = met[0]?.level === undefined ? "" : ` (${met[0].level}${cols[2]?.level === undefined ? "" : `, ${cols[2].level}`})`;
    console.log(`| ${p.name} | ${n(ref.states)}, ${ref.ms.toFixed(0)} | ${n(nat.states)}, ${nat.ms.toFixed(0)} | ${[
      cols[0] ? n(cols[0].states) : `over ${n(max)}`, cols[1] ? n(cols[1].states) : x.hasB ? `over ${n(max)}` : "no (NB)",
      cols[2] ? n(cols[2].states) : x.hasC ? `over ${n(max)}` : "no (NC)", cols[3] ? n(cols[3].states) : x.hasC ? `over ${n(max)}` : "no (NC)"].join(" | ")} | ${ref.verdict}${levels}${same ? "" : ` DIFFERENT VERDICTS: ${met.map((c) => c.result).join(" / ")}`}${paper ? "" : ` THE DOCUMENT HAS ${p.paper!.map(n).join(", ")}`} |`);
  }
  console.log(bad ? `${bad} programs differ` : `${programs.length} programs: one verdict in every column, the document's counts where it has them`);
  process.exitCode = bad ? 1 : 0;
}

/** Q7: the share of the conversations in the memory of the store and in the time of the search, and the saving of a
 *  compact record: the protocol states, `o`, `nk` and the queues in one number, the body once with flags. The search
 *  is not changed: the record is written for the same states, in a store of its own, and read by nobody: it has no
 *  decoder, so only the time to encode it is compared. */
function profile(): void {
  console.log("| Program | states | bytes per state | conversations: memory | conversations: time to encode and decode | compact record: memory saved | compact record: time saved, to encode |");
  console.log("|---|---|---|---|---|---|---|");
  for (const p of programs) {
    const run = () => { const t = performance.now(); exploreKeyed(p.service, new DslComponent(p.component, p.service), { maxStates: max }); return performance.now() - t; };
    run();
    const base = Math.min(run(), run(), run());
    const all: State[] = [];
    encodingHooks.observe = (s) => { all.push(s); };
    try { run(); } finally { encodingHooks.observe = undefined; }
    const none = new Set<string>(), T_CV = 9, T_CONV = 18;
    /** the first state of `all` with each record of the full store: what every store decodes */
    let firsts: number[] | null = null;
    /** encodes every successor of the search into a new store, then decodes, once for each record of the full store,
     *  the record that has its state: as many decodes in a store where several states share a record */
    const best = (write: (w: StateStore) => (s: State) => number): { enc: number; dec: number; w: StateStore } => {
      let enc = Infinity, dec = Infinity, w = new StateStore();
      for (let i = 0; i < 5; i++) {
        w = new StateStore();
        const e = write(w);
        let t = performance.now();
        const ids = all.map((s) => { w.begin(); const k = e(s); return w.intern(k, 0, 0); });
        enc = Math.min(enc, performance.now() - t);
        if (!firsts) { const met = new Set<number>(); firsts = ids.flatMap((id, j) => (met.has(id) ? [] : (met.add(id), [j]))); }
        const reads = firsts.map((j) => ids[j]);
        t = performance.now();
        for (const id of reads) w.decode(id);
        dec = Math.min(dec, performance.now() - t);
      }
      return { enc, dec, w };
    };
    const full = best((w) => stateEncoder(w, none, 0));
    const bare = best((w) => { const e = stateEncoder(w, none, 0); return (s) => e({ ...s, cv: s.cv!.map(() => []) }); });
    const states = new Map<string, number>(), msgs = new Map<string, number>();
    const compact = best((w) => {
      const e = stateEncoder(w, none, 0), names = new Map<unknown, number>();
      const idOf = (m: Map<string, number>, x: string) => { let k = m.get(x); if (k === undefined) { k = m.size; m.set(x, k); } return k; };
      const val = (v: unknown) => { if (typeof v !== "string" || !v.startsWith("#")) { w.json(v); return; } let k = names.get(v); if (k === undefined) { k = names.size + 1; names.set(v, k); } w.str(opaqueName(k)); };
      const body = (m: Msg) => { w.arr(m.a.length); m.a.forEach(val); };
      const same = (a: Msg | null | undefined, b: Msg | null | undefined) => !!a && !!b && a.id === b.id && a.a.every((v, i) => v === b.a[i]);
      const conv = (c: Conv) => {
        const a = w.mark();
        val(c.k);
        let bits = c.o + 2 * idOf(states, c.mv) + 16 * idOf(states, c.ev) + 128 * (c.last ? 1 : 0) + 256 * (c.rd ? 1 : 0) + 512 * (same(c.last, c.rd) ? 1 : 0) + 1024 * c.ci.length;
        for (const m of [...c.ci, ...c.co]) bits = bits * 16 + idOf(msgs, m.m) + (m.d ? 8 : 0);
        w.num(bits);
        w.num(c.nk ?? 0);
        if (c.last) body(c.last);
        if (c.rd && !same(c.last, c.rd)) body(c.rd);
        for (const m of c.ci) if (!same(m, c.last)) body(m);
        w.share(T_CONV, a);
      };
      return (s) => {
        names.clear();
        const k = e({ ...s, cv: undefined });
        // the values the fields before the conversations name first (variables, queues, monitors)
        const name = (y: unknown): void => { if (typeof y === "string") { if (y.startsWith("#") && !names.has(y)) names.set(y, names.size + 1); } else if (y && typeof y === "object") Object.values(y).forEach(name); };
        [s.v, s.ci, s.co, s.last, s.mon].forEach(name);
        const a = w.mark();
        w.arr(s.cv!.length);
        for (const cs of s.cv!) { w.arr(cs.length); cs.forEach(conv); }
        w.field(T_CV, a);
        return k;
      };
    });
    const bytes = full.w.bytes(), subs = full.w.stats().subs, of = (t: number) => subs.find((x) => x.t === t)?.bytes ?? 0;
    const pc = (x: number) => `${(100 * x).toFixed(1)}%`;
    console.log(`| ${p.name} | ${n(full.w.size)} | ${(bytes / full.w.size).toFixed(0)} | ${pc((of(T_CV) + of(T_CONV)) / bytes)} (lists ${pc(of(T_CV) / bytes)}, records ${pc(of(T_CONV) / bytes)}) | ` +
      `${pc((full.enc - bare.enc + full.dec - bare.dec) / base)} | ${pc((bytes - compact.w.bytes()) / bytes)}${compact.w.size === full.w.size ? "" : ` (${n(compact.w.size)} records: not injective here)`} | ${pc((full.enc - compact.enc) / base)} |`);
  }
}

if (args.includes("--profile")) profile(); else counts();
