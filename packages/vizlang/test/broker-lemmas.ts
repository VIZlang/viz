// The lemmas of docs/design/f9-redelivery-proof.md, section 4.1, on states and on whole searches: what the search may leave out, forget, name
// and list as it does.
//   M4, M5  a state of a port with `order none`, and the same state with the messages of its queues in another order: the same outcomes,
//           up to that order
//   M7, M8  a state, and the same state with other names and with its conversations, forgotten keys, used keys, memo and records in another
//           order: the same outcomes, up to those
//   M3      what a run of `viz run` can show (variables, monitors, goals, open conversations, violations) is shown by the search too; and
//           the run in which the search has no step for a late `Ack`, which the second part of Lemma L is for
//   mutations, each on the program that shows it
//   tsx test/broker-lemmas.ts [--count N] [--walks N]
import { DslComponent } from "../src/check/impl.js";
import { type Action, Semantics, type State } from "../src/run/step.js";
import type { RType, Value } from "../src/lang/typecheck.js";
import { type Program, load } from "./broker-corpus.js";
import { Explorer } from "./broker-explorer.js";
import { named, program, random, step as told } from "./broker-gates.js";
import { ledgerPrograms } from "./broker-ledger-programs.js";
import { type Mutation, eachMutant } from "./mutant.js";

const args = process.argv.slice(2), opt = { count: 60, walks: 2 };
for (let i = 0; i < args.length; i += 2) {
  const k = args[i].slice(2) as keyof typeof opt, n = Number(args[i + 1]);
  if (!args[i].startsWith("--") || !Object.hasOwn(opt, k) || !Number.isSafeInteger(n) || n < 1) throw new Error(`broker-lemmas: unknown option '${args[i]} ${args[i + 1]}'`);
  opt[k] = n;
}
let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
type Sem = typeof Semantics;
type Json = any;
const J = JSON.stringify;

// ------------------------------------------------------------------ the programs
const ADM = "contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }\n";
const jobs = (queue: string, body = "") => `type K = opaque\ncontract Deliver { key m: K  message Job${body}  message Ack  message Nack  queue ${queue}  protocol { initial Ready  Ready ? Job -> Working  Working ! Ack -> Done  Working ! Nack -> Ready } }\n`;
/** a stale answer stands beside a fresh one while the late `Ack` of the message may still come: random walks do not get there */
const TWO_ANSWERS = load("a stale answer beside a fresh one", `${jobs("2  order none")}${ADM}service W { provides jobs: Deliver max 1  provides adm: Adm  faults { redeliver on jobs, dead_letter 2 on jobs, dup 3 on jobs }  property p: for each k: after jobs[k]!Ack never jobs[k]!Nack }`,
  "component C for W { var n: int[0..2] = 0  var held: K  on jobs[m]?Job { if n < 2 { n = n + 1  send jobs[m]!Nack } else { held = m } }  on adm?Go { if held != none { send jobs[held]!Ack  held = none } } }");
const TWO_ANSWERS_RUN = ["env_send jobs", "deliver jobs", "env_receive jobs", "redeliver jobs", "deliver jobs", "dup jobs", "env_receive jobs", "redeliver jobs", "env_send jobs", "deliver jobs", "env_send adm", "deliver adm", "dup jobs 1", "lose jobs 1", "redeliver jobs", "env_receive jobs late"];
/** two keys are forgotten while the bodies of two kept messages name them: `wk` has two, in the order in which they came */
const TWO_KEYS = load("two forgotten keys", `${jobs("1", "(b: K)")}service W { provides jobs: Deliver max 1  faults { redeliver on jobs, dead_letter 2 on jobs }  property p: never jobs!Ack }`,
  "component C for W { var n: int[0..2] = 0  var x: K  var y: K  on jobs[m]?Job(b) { if n == 0 { n = 1  x = m } else { if n == 1 { n = 2  y = m } }  send jobs[m]!Nack } }");
const TWO_KEYS_RUN = ["#1 #2", "#3 #4", "#2 #2", "#4 #4"].flatMap((m) => [`env_send jobs ${m}`, `deliver jobs ${m.slice(0, 2)}`, `env_receive jobs ${m.slice(0, 2)}`]);
/** the lists of `wk` in up to 6 orders */
const twoKeys = (S: Sem): string | null => { for (let k = 1; k <= 6; k++) { const w = twoForms(S, TWO_KEYS, "lists", k, undefined, TWO_KEYS_RUN); if (w) return w; } return null; };
/** `p` with `order none` on its first contract, and with copies, so that a queue has messages of more than one text */
const unordered = (p: { name: string; svc: string; comp: string }): Program => load(`${p.name}, out of order`,
  p.svc.replace(/(contract Deliver \{[^]*?queue \d+)(?!\s+order none)/, "$1  order none").replace(/, (dup|reorder) \d+( on jobs)?/g, "").replace("redeliver on jobs", "redeliver on jobs, dup 4 on jobs"), p.comp);
/** each program that the checker takes */
const some = (make: (n: number) => Program): Program[] => Array.from({ length: opt.count }, (_x, i) => i + 1).flatMap((n) => { try { const p = make(n), s = new Semantics(p.service, new DslComponent(p.component, p.service), { brokerSearch: true }); return s.timed || s.lines.length ? [] : [p]; } catch { return []; } });

// ------------------------------------------------------------------ one state in two forms
const sorted = (x: Json): Json => Array.isArray(x) ? x.map(sorted) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])) : x;
/** The two ways to write a state otherwise: `other` makes the second form of `s` (null where it has none), with what takes a name of it back;
 *  `norm` is the text that both must share. */
interface Way { other(s: State, rnd: (n: number) => number): { s: State; to: (v: string) => string; back: (v: string) => string } | null; norm(s: State): string }
const shuffled = <T,>(q: readonly T[], rnd: (n: number) => number): T[] => { const a = [...q]; for (let j = a.length - 1; j > 0; j--) { const y = rnd(j + 1); [a[j], a[y]] = [a[y], a[j]]; } return a; };
const same = (v: string) => v;
/** M4 and M5: the messages of the queues in another order, on the ports with `order none` */
const places = (none: readonly boolean[]): Way => ({
  other(s, rnd) {
    if (!s.cv!.some((cs, i) => none[i] && cs.some((c) => [c.ci, c.co].some((q) => new Set(q.map((m) => J(sorted(m)))).size > 1)))) return null;
    const mix = <T,>(q: T[]): T[] => { const a = shuffled(q, rnd); return J(a) === J(q) ? a.reverse() : a; };
    return { s: { ...s, cv: s.cv!.map((cs, i) => (none[i] ? cs.map((c) => ({ ...c, ci: mix(c.ci), co: mix(c.co) })) : cs)) }, to: same, back: same };
  },
  norm(s) { const x = sorted(s); x.cv.forEach((cs: Json[], i: number) => { if (none[i]) for (const c of cs) for (const q of ["ci", "co"]) c[q] = c[q].map(J).sort(); }); return J(x); },
});
/** M7 and M8: other names, and the lists of the search in another order. The ids are numbered in each conversation with its records. */
const lists: Way = {
  other(s, rnd) {
    if (!s.wk && !s.cv!.some((cs) => cs.length > 1 || cs.some((c) => c.k === null))) return null;
    const has = [...new Set(J(s).match(/#\d+/g) ?? [])], to = shuffled(has, rnd), there = new Map(has.map((v, j) => [v, to[j]])), back = new Map(to.map((v, j) => [v, has[j]]));
    const n = JSON.parse(J(s).replace(/#\d+/g, (v) => there.get(v)!)) as Json;
    n.cv = n.cv.map((cs: Json[]) => shuffled(cs, rnd));
    for (const q of ["wk", "uk"]) if (n[q]) n[q] = n[q].map((ks: Json[]) => shuffled(ks, rnd));
    for (const q of ["px", "dd"]) if (n[q]) n[q] = shuffled(n[q], rnd);
    return { s: n, to: (v) => there.get(v) ?? v, back: (v) => back.get(v) ?? v };
  },
  norm(s) {
    const x = sorted(s), dd: Json[] = x.dd ?? [];
    x.cv = x.cv.map((cs: Json[], i: number) => cs.map((c) => {
      const ms = [c.rd, c.last, ...c.ci, ...c.co].filter(Boolean), ids = new Map<number, number>();
      const own = dd.filter((r) => r.p === i && ms.some((m) => m.id === r.id));
      const num = (id: number) => { if (!ids.has(id)) ids.set(id, ids.size + 1); return ids.get(id); };
      for (const m of ms) if (m.id !== undefined) m.id = num(m.id);
      return J([c, own.map((r) => J({ ...r, id: ids.get(r.id) })).sort()]);
    }).sort());
    x.dd = dd.length;
    for (const q of ["wk", "uk"]) if (x[q]) x[q] = x[q].map((ks: Json[]) => [...ks].sort());
    if (x.px) x.px = x.px.map(J).sort();
    return J(x);
  },
};
type Out = { x: Action; to: State | null; text: string };
/** Every outcome of `s`, with every choice of its steps, as a text in the names of the first form */
function outcomes(sem: Semantics, s: State, names: string[], way: Way, back: (v: string) => string): Out[] {
  const values = (t: RType): Value[] => t.k === "opaque" ? names : t.k === "enum" ? [...t.values] : t.k === "bool" ? [false, true] : t.k === "int" ? [t.lo, t.hi] : [null];
  const plain = <T,>(x: T): T => JSON.parse(J(x ?? null).replace(/#\d+/g, back));
  const out: Out[] = [];
  for (const x of sem.enabled(s, values)) {
    const go = (watch: boolean[], order: number[], ext: boolean[]): void => {
      const r = sem.step(s, { ...x, watch, order } as Action, ext, { fork: true }) as Json;
      if (r.k === "need_order") return go(watch, [...order, 0], ext);
      if (r.k === "need_external") { go(watch, order, [...ext, false]); return go(watch, order, [...ext, true]); }
      if (r.k === "need_watch") { go([...watch, false], order, ext); return go([...watch, true], order, ext); }
      const ok = r.k === "ok";
      out.push({ x, to: ok ? r.state : null, text: J([r.k, r.kind, r.property, r.outcome, plain(r.events), ok ? way.norm(plain(r.state)) : 0, ok ? sem.checkState(r.state) : 0, ext, watch]) });
    };
    go([], [], []);
  }
  return out;
}
const say = (x: Action) => [x.type, "port" in x ? x.port : "", (x as { index?: number }).index || "", (x as { late_ack?: string }).late_ack ? "late" : ""].filter(Boolean).join(" ");
/** Walks of the search on `p`; at each state that has a second form both have the same outcomes. Null, or what differs. */
function twoForms(S: Sem, p: Program, kind: "places" | "lists", seed: number, n = { states: 0, outs: 0, seen: new Set<string>() }, script?: readonly string[]): string | null {
  const sem = new S(p.service, new DslComponent(p.component, p.service), { brokerSearch: true }), way = kind === "lists" ? lists : places(p.service.ports.map((x) => !!x.contract.orderNone));
  const { rnd } = random(seed), start = sem.initial();
  if (start.k !== "ok") return "no first state";
  let s = start.state;
  for (let d = 0; d < (script?.length ?? 32) + (script ? 1 : 0); d++) {
    const has = [...new Set(J(s).match(/#\d+/g) ?? [])], top = Math.max(0, ...has.map((v) => Number(v.slice(1)))), names = [...has, `#${top + 1}`, `#${top + 2}`, `#${top + 3}`];
    const here = outcomes(sem, s, names, way, same), o = way.other(s, rnd);
    if (o) {
      const a = new Set(here.map((x) => x.text)), b = new Set(outcomes(sem, o.s, names.map(o.to), way, o.back).map((x) => x.text));
      n.states++; n.outs += a.size;
      if (s.wk) n.seen.add("a forgotten key"); if (s.wl) n.seen.add("a marker"); if (s.dd?.length) n.seen.add("a record"); if (s.px?.length) n.seen.add("a memo");
      if (s.cv!.some((cs) => cs.some((c) => c.k === null))) n.seen.add("a kind");
      if (s.cv!.some((cs) => cs.some((c) => c.rd?.l))) n.seen.add("a late Ack");
      const odd = [...a].find((t) => !b.has(t)) ?? [...b].find((t) => !a.has(t));
      if (odd) return `step ${d}: only one form has ${odd.slice(0, 200)}`;
      if (J(sem.checkState(s)) !== J(sem.checkState(o.s))) return `step ${d}: another check of the state`;
    }
    if (script && d === script.length) break;
    // (copies, redeliveries and deliveries more often than answers taken, so that the queues fill)
    const ok = here.filter((x) => x.to), busy = ok.filter((x) => ["dup", "resend", "redeliver", "deliver"].includes(x.x.type)), like = ok.filter((x) => x.x.type !== "env_receive" && x.x.type !== "lose");
    const pool = script ? ok.filter((x) => script[d].includes("#") ? told(x.x) === script[d] : say(x.x) === script[d] && (x.x.type !== "env_send" || x.x.port !== "jobs" || x.x.key === "#1")) : busy.length && rnd(3) ? busy : like.length && rnd(4) ? like : ok;
    if (!pool.length) return script ? `the script has no step ${d + 1}, ${script[d]}` : null;
    s = pool[script ? 0 : rnd(pool.length)].to!;
  }
  return null;
}

// ------------------------------------------------------------------ the search beside `viz run`
/** What a state shows: the variables, the monitors, the goals and the conversations that the component is in, by first appearance */
const shows = (s: State): string => {
  const at = new Map<string, string>(), ren = (x: unknown): string => J(x).replace(/#\d+/g, (v) => { if (!at.has(v)) at.set(v, `@${at.size}`); return at.get(v)!; });
  const head = ren([s.v, s.mon, s.goal]);
  return J([head, s.mv, s.cv!.map((cs) => cs.filter((c) => c.o === 1).map((c) => [at.get(c.k as string) ?? "~", c.mv]).sort((a, b) => (J(a) < J(b) ? -1 : 1)))]);
};
/** Every state of `x`, up to `max`, breadth first; what each shows and each violation go to `sink`, which stops the search with false. */
function shown(x: Explorer, max: number, sink: (what: string) => boolean): { end: boolean; n: number } {
  const seen = new Set<string>(), todo: string[] = [], add = (s: State) => { const { key } = x.form(s); if (!seen.has(key)) { seen.add(key); todo.push(key); } };
  add(x.initial());
  for (let i = 0; i < todo.length; i++) {
    if (i >= max) return { end: false, n: i };
    const s = JSON.parse(todo[i]) as State, at = x.observe(s);
    todo[i] = "";
    if (!sink(shows(s)) || (at && !sink(`check: ${J(at)}`))) return { end: false, n: i };
    for (const { out } of x.successors(s)) {
      if (out.k === "edge") add(out.to);
      else if (!sink(out.k === "cut" ? "cut" : `violation: ${out.what}, ${shows(s)}`)) return { end: false, n: i };
    }
  }
  return { end: true, n: todo.length };
}
/** the step function of `viz run`: nothing is forgotten, not the memo and the used keys either */
const whole = (S: Sem): Sem => class extends S { constructor(...[a, b, o]: ConstructorParameters<Sem>) { super(a, b, { ...o, brokerSearch: false, keepMemo: true, keepUsed: true } as typeof o); } } as Sem;
/** Lemma M3: null, or something that `viz run` can show and the search cannot. The search has to end; the other side goes as far as `max`. */
function beside(S: Sem, p: Program, max: number, n = { search: 0, run: 0, ended: 0 }): string | null {
  const all = new Set<string>(), a = shown(new Explorer(p, S), 30_000, (t) => (all.add(t), true));
  if (!a.end) return "the search does not end";
  let lost: string | null = null;
  const e = shown(new Explorer(p, whole(Semantics), true), max, (t) => { if (!all.has(t)) lost = t; return lost === null; });
  n.search += a.n; n.run += e.n; if (e.end) n.ended++;
  return lost === null ? null : `only viz run shows ${(lost as string).slice(0, 200)}`;
}
/** A stale copy of a forgotten message is on its way beside a new message of its key, so `viz run` can take the late `Ack` of the new one while that waits. */
const stale = (none: boolean) => load(`a stale copy beside a new message, ${none ? "out of order" : "with a reorder"}`,
  `${jobs(`2${none ? "  order none" : ""}`)}${ADM}service W { provides jobs: Deliver max 2 dedup  provides adm: Adm  faults { redeliver on jobs${none ? "" : ", reorder 1 on jobs"} }  goal g: reach jobs!Ack, jobs!Ack }`,
  "component C for W { var n: int[0..2] = 0  var last: K  var held: K  var f: bool = false  on jobs[m]?Job { if n < 2 { n = n + 1  if m == last { f = true }  if n == 2 { last = m }  held = m } }  on adm?Go { if held != none { send jobs[held]!Ack  held = none } } }");
const STALE_RUN = ["env_send jobs", "deliver jobs", "env_send adm", "deliver adm", "lose jobs", "redeliver jobs", "env_receive jobs late", "env_send jobs", "deliver jobs 1", "env_send adm", "deliver adm", "lose jobs", "env_receive jobs late"], LATE_ACK = "env_receive jobs late";
/** The run of `STALE_RUN`, which `viz run` makes and in which the search, as it follows, has no last step: null, or what is otherwise */
function hole(p: Program): string | null {
  const run = (S: Sem, ends: boolean): number => {
    const x = new Explorer(p, S, ends);
    let s = x.initial();
    for (const [i, what] of STALE_RUN.entries()) {
      // (the search has nothing to pass where viz run passes the stale copy)
      const next = x.successors(s).find((o) => o.out.k === "edge" && say(o.a) === (ends ? what : what.replace(" 1", "")) && !(o.a as { from?: number }).from && (o.a.type !== "env_send" || o.a.port !== "jobs" || o.a.key === "#1"));
      // (and no step for a message that it has forgotten: the redelivery that the record answers, and the late Ack of it)
      if (!next && !ends && (what === "redeliver jobs" || i === STALE_RUN.indexOf(LATE_ACK))) continue;
      if (!next) return i;
      s = (next.out as { to: State }).to;
    }
    return STALE_RUN.length;
  };
  const e = run(whole(Semantics), true), a = run(Semantics, false);
  return e !== STALE_RUN.length ? `viz run has no step ${e + 1}` : a === STALE_RUN.length ? "the search has the last step" : a < STALE_RUN.length - 1 ? `the search has no step ${a + 1}` : null;
}
const small = (faults: string, comp: string, rule: string, port = "max 1", body = "") => load(`${faults}, ${port}: ${rule}`, `${jobs("1", body)}${ADM}service W { provides jobs: Deliver ${port}  provides adm: Adm  external pure ok(k: K): bool  faults { redeliver on jobs${faults && `, ${faults}`} }  ${rule} }`, `component C for W { ${comp} }`);
const MEMO = "var n: int[0..2] = 0  var last: K  var f: bool = false  on jobs[m]?Job(b) { if n < 2 { n = n + 1  if ok(b) { last = b  send jobs[m]!Nack } else { if ok(m) { last = m  send jobs[m]!Ack } else { send jobs[m]!Nack } } } }  on adm?Go { if last != none { if ok(last) { f = true } } }";
const LATE = "var n: int[0..2] = 0  var last: K  var held: K  var f: bool = false  on jobs[m]?Job { if n < 2 { n = n + 1  if last == m { f = true }  if ok(m) { held = m  last = m } else { send jobs[m]!Nack } } }  on adm?Go { if held != none { send jobs[held]!Ack  held = none } }";
const TWICE = "var n: int[0..2] = 0  var last: K  on jobs[m]?Job { if n < 2 { n = n + 1  last = m  send jobs[m]!Nack } }  on adm?Go { }";
const BESIDE: Program[] = [stale(false), stale(true),
  small("", MEMO, "goal g: reach jobs!Nack, jobs!Ack", "max 1", "(b: K)"), small("dead_letter 1 on jobs", MEMO, "property p: for each k: at_most 1 jobs[k]!Nack", "max 1", "(b: K)"),
  small("", LATE, "goal g: reach jobs!Ack, jobs!Ack"), small("dead_letter 1 on jobs", LATE, "property p: for each k: after jobs[k]!Ack never jobs[k]~DeadLetter"), small("loss 1 on jobs", LATE, "goal g: reach jobs!Ack, jobs!Ack"),
  small("dead_letter 1 on jobs, dup 1 on jobs", TWICE, "property p: for each k: at_most 1 jobs[k]!Nack"), small("reorder 1 on jobs", LATE, "goal g: reach jobs!Ack, jobs!Ack", "max 1 dedup"),
  ...ledgerPrograms.filter((p) => p.name === "an answered job given up at the cost of a dup, while another has the place").map((p) => load(p.name, p.svc, p.comp))];

// ------------------------------------------------------------------ the gates
const none = some((n) => unordered(named(n))).concat(some((n) => unordered(program(n)))), all = some((n) => { const p = named(n); return load(p.name, p.svc, p.comp); }).concat(some((n) => { const p = program(n); return load(p.name, p.svc, p.comp); }), BESIDE);
const walks = (S: Sem, ps: readonly Program[], kind: "places" | "lists", n = { states: 0, outs: 0, seen: new Set<string>() }): string | null => {
  for (const p of ps) for (let w = 1; w <= opt.walks; w++) { const bad = twoForms(S, p, kind, w * 131 + 7, n); if (bad) return `${p.name}: ${bad}`; }
  return null;
};
console.log("[M4 and M5: the queues of a port with `order none` in another order]");
{
  const n = { states: 0, outs: 0, seen: new Set<string>() }, w = walks(Semantics, none, "places", n);
  line(!w && n.states > 100 && n.seen.has("a late Ack"), `${none.length} programs, ${n.states} states, ${n.outs} outcomes; met: ${[...n.seen].sort().join(", ")}${w ? `; ${w}` : ""}`);
  const s = twoForms(Semantics, TWO_ANSWERS, "places", 1, undefined, TWO_ANSWERS_RUN);
  line(!s, `${TWO_ANSWERS.name}, while the late Ack may come${s ? `; ${s}` : ""}`);
}
console.log("[M7 and M8: other names, and the lists of the search in another order]");
{
  const n = { states: 0, outs: 0, seen: new Set<string>() }, w = walks(Semantics, all, "lists", n);
  const need = ["a forgotten key", "a kind", "a late Ack", "a memo"].filter((x) => !n.seen.has(x));
  line(!w && n.states > 500 && !need.length, `${all.length} programs, ${n.states} states, ${n.outs} outcomes; met: ${[...n.seen].sort().join(", ")}${need.length ? `; not met: ${need.join(", ")}` : ""}${w ? `; ${w}` : ""}`);
  const k = twoKeys(Semantics);
  line(!k, `${TWO_KEYS.name}${k ? `; ${k}` : ""}`);
}
console.log("[M3: what viz run can show, the search shows]");
{
  for (const p of [stale(false), stale(true)]) { const w = hole(p); line(!w, `${p.name}: viz run takes the late Ack of a message that waits, and the search has no such step${w ? `; ${w}` : ""}`); }
  const n = { search: 0, run: 0, ended: 0 }, bad = BESIDE.flatMap((p) => { const w = beside(Semantics, p, 6_000, n); return w ? [`${p.name}: ${w}`] : []; });
  line(!bad.length && n.ended > 2, `${BESIDE.length} programs, ${n.search} states of the search and ${n.run} of viz run, ${n.ended} to their end${bad.length ? `; ${bad[0]}` : ""}`);
}

// ------------------------------------------------------------------ mutations
console.log("[mutations; each must fail on its gate]");
{
  const S = "run/step.ts" as const;
  const M: (Mutation & { gate: (Sem: Sem) => string | null })[] = [
    { name: "none (the control)", file: S, from: "private lateComes(", to: "private lateComes(", gate: (X) => walks(X, none.slice(0, 20), "places") ?? walks(X, all.slice(0, 20), "lists") ?? beside(X, BESIDE[4], 6_000) },
    { name: "M4: the late Ack does not come past a stale answer at the head", file: S, from: "return !!c.rd?.l && !c.rd.g && (c.o === 1 || !!c.ci.length); }", to: "return !!c.rd?.l && !c.rd.g && (c.o === 1 || !!c.ci.length) && !c.co[0]?.g; }", gate: (X) => twoForms(X, TWO_ANSWERS, "places", 1, undefined, TWO_ANSWERS_RUN) },
    { name: "M4: the time of a late Ack ends only at the head", file: S, from: "return !!q[index]?.l && (index === 0 || !!this.ports[i].contract.orderNone); }", to: "return !!q[index]?.l && index === 0; }", gate: (X) => walks(X, none, "places") },
    { name: "M8: the first forgotten key of the list is not offered", file: S, from: "return all.filter((v) => v === fresh", to: "return all.filter((v) => v === s.wk?.[i][0] ? false : v === fresh", gate: twoKeys },
    { name: "M3: the answers first also with a dup left", file: S, from: " || this.budget(s, \"dup\", i) >= 0) continue;", to: ") continue;", gate: (X) => { for (const p of BESIDE) { const w = beside(X, p, 6_000); if (w) return `${p.name}: ${w}`; } return null; } },
  ];
  await eachMutant(M, async (m, _run, loadFile) => {
    const X = ((await loadFile(S)) as { Semantics: Sem }).Semantics;
    let bad: string | null;
    try { bad = (m as (typeof M)[number]).gate(X); } catch (e) { bad = (e as Error).message; }
    const control = m.name.startsWith("none");
    line((bad === null) === control, `${m.name}: ${control ? bad ?? "passes" : bad === null ? "NOT FOUND" : `fails: ${bad.slice(0, 160)}`}`);
  }, false, false);
}
console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
process.exitCode = failures ? 1 : 0;
