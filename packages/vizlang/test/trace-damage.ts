// What the trace checker makes of any text (src/trace/form.ts, docs/design/item2-proof.md 3.2), gate G10: a trace is a file that anybody can write, so
// each has one of the four answers, and none makes the checker throw.
//   1. each part of an entry of form 1, in its place, as a value of each other kind, and taken out: the trace is malformed, and the part is named.
//      `PARTS` says here, once more, what each part is; each one of it is in some trace, no trace has another, and the types of the runtime have none that it lacks;
//      And a part that form 1 does not have there, under any name that is one elsewhere: the answer is what it was;
//   2. by hand: texts that made the checker throw once, and their like;
//   3. at random, with a seed: a part of a line replaced by a value of another kind, by one of its own kind, or by another part of the trace; taken out; or doubled;
//      and bytes of the text changed, taken out, or put twice.
//   tsx test/trace-damage.ts [--long] [--seed N]   --long: more texts, some minutes
//   tsx test/trace-damage.ts --mutations [name]    each check that is left out of form.ts fails 1 or 2
import fs from "node:fs";
import ts from "typescript";
import type { TraceEntry, TraceStep } from "../src/trace/form.js";
import { checkTrace, type TraceReport } from "../src/trace/index.js";
import { load, type Pair } from "../../../test/conformance/harness.js";
import { corpus } from "./broker-corpus.js";
import { ledgerPrograms } from "./broker-ledger-programs.js";
import { chosen, eachMutant, type Mutation } from "./mutant.js";
import { DATED, DUE, dated, enqueued, outside, programs } from "./trace-programs.js";
import { HEADER, chained, given, rng, settlement, text, wild, write } from "./trace-writer.js";

const LONG = process.argv.includes("--long"), at = process.argv.indexOf("--mutations"), seed = process.argv.indexOf("--seed"), SEED = seed > 0 ? Number(process.argv[seed + 1]) : 1;
let failures = 0;
const line = (ok: boolean, what: string): void => { if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
type Lib = { checkTrace: typeof checkTrace };
interface Trace { name: string; pair: Pair; header: object; entries: TraceEntry[] }
type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
/** what the checker says of a text, in short, or what it threw */
const said = (lib: Lib, pair: Pair, text: string): { got: string; report?: TraceReport } => {
  try {
    const report = lib.checkTrace(pair.service, pair.component, [{ name: "t", text }]), { result, malformed: no, inconclusive, stopped } = report, codes = [...inconclusive ?? [], ...stopped ?? []].map((x) => x.code);
    return { got: `${result}${no ? ` by ${no.rule}: ${no.message}` : ""}${codes.length ? ` (${codes.join()})` : ""}`, report };
  } catch (e) { return { got: `an error: ${String((e as Error).stack).split("\n").slice(0, 2).map((x) => x.trim().replace(/\(.*[\\/](?=\w+[\\/]\w+\.ts)/, "(")).join(" ")}` }; }
};

// ---- the traces

const pairs = new Map<string, Pair>();
const pairOf = (p: { svc: string; comp: string }): Pair => { const k = `${p.svc}\n${p.comp}`; let x = pairs.get(k); if (!x) pairs.set(k, (x = load(p.svc, p.comp))); return x; };
/** The trace as a store has it: each message has a key, by its place in the commit that sent it */
function stored(entries: readonly TraceEntry[]): TraceEntry[] {
  const key = new Map<string, string>();
  return chained(chained(entries).map((e) => {
    for (const [n, m] of (e.steps ?? []).flatMap((s) => s.sent).entries()) key.set(m.ref ?? m.id, `O:${e.v}:${e.c}:${n + 1}`);
    const keys = (ids: string[]): string[] => ids.map((id) => key.get(id) ?? "none");
    return { ...e, ...(e.settles ? { settles: { ...e.settles, keys: keys(e.settles.ids) } } : {}), ...(e.left ? { left: { ...e.left, keys: keys(e.left.ids) } } : {}), ...(e.counted ? { counted: e.counted.map((c) => ({ ...c, key: key.get(c.id) ?? "none" })) } : {}) };
  }));
}
/** what the words of an entry are that no run above gives: no step, or one of each kind, has them */
function told(e: TraceEntry): TraceEntry[] {
  const { steps: _s, ...head } = e, st = e.steps![0], threw = { kind: "runtime_error", message: "m", code: "runtime.none_sent", where: "line 1", values: { type: "T" }, property: "p", copy: "m1" }, { after: _a, ...tried } = st;
  const words: Partial<TraceEntry>[] = [
    { kind: "delivery", answered: [{ port: "a", key: "#1", id: "m1", outcome: "discarded", reason: "copy", code: "c" }], notes: ["a: note"] }, { kind: "observation", breach: [{ id: "b1", breach: ["a", "b"] }], first: [] },
    { kind: "settlement", settles: { queue: { port: "a", conv: "#1" }, ids: ["o1"], how: "taken", operator: { unit: "u", reason: "r", at: "1" }, rejected: ["o1"], unread: true } },
    { kind: "observation", counted: [{ id: "o1" }], beyond: { id: "b1", copies: 1 }, readings: { h: 1 }, losses: [{ port: "a", key: "#1", id: "o1", n: 2, over: 1, finding: "b1" }] },
    { kind: "refusal", refusal: { steps: [{ ...tried, outcome: "violation", violation: threw }], violation: threw } }, { kind: "refusal", refusal: { steps: [{ ...tried, outcome: "violation", violation: { kind: "runtime_error", host: true } }], violation: { kind: "runtime_error", host: true } } },
    { kind: "observation", left: { ids: ["o1"], keys: ["O:1:c1:1"] }, first: ["m1"] }, { kind: "timeout", steps: [{ ...st, act: { type: "timeout", port: "a", msg: "P" } }] },
    { kind: "delivery", steps: [{ ...st, sent: [{ port: "a", msg: "P", values: ["#1"], id: "o1", ref: "o2", copy: true, answers: { id: "m1", enqueued: "e", delivery: 1, stale: false } }], after: { ...st.after!, dd: [{ p: 0, k: null, id: 1, r: [{ m: "P", a: ["#1"], id: 1, d: 1, g: 1, l: 1 }] }] } }] },
    { kind: "observation", short: true }, { kind: "dead_letter", steps: [{ act: { type: "redeliver", port: "a" }, message: { msg: "P", values: [], id: "m1", delivery: 2, enqueued: "e" }, outcome: "dead_letter", inferred: true, violated: ["p"], events: [], externals: [], sent: [], after: st.after } as TraceStep] },
  ];
  return [e, ...words.map((w) => ({ ...head, ...w }) as TraceEntry)];
}
function traces(): Trace[] {
  const out: Trace[] = [], add = (name: string, pair: Pair, entries: TraceEntry[]): void => {
    if (!entries.length) return;
    out.push({ name, pair, header: HEADER, entries: chained(entries) }, { name: `${name}, in a store`, pair, header: { ...HEADER, runtime: "durable", store: "s" }, entries: stored(entries) });
  };
  for (const [k, p] of [...programs, ...corpus(), ...ledgerPrograms.filter((_p, k) => k % 6 === 0)].entries()) {
    let pair: Pair;
    try { pair = pairOf(p); } catch { continue; }
    if (pair.component.clocks?.length) continue;
    for (let n = 1; n <= (k < programs.length ? 4 : 1); n++) add(p.name, pair, write(pair, n, { steps: 12, units: true }).entries);
    add(`${p.name}, no run`, pair, given(pair, wild(pair, rng(5), 4)));
  }
  const broker = pairOf(programs.find((p) => p.name === "a broker and records")!);
  add("a broker with names of its own", broker, enqueued(write(broker, 2, { steps: 9 }).entries));
  for (const p of [DATED, DUE]) add(p.name, pairOf(p), [dated(p), outside(0)]);
  for (const e of told(dated(DATED))) out.push({ name: "each word of an entry", pair: pairOf(DATED), header: HEADER, entries: chained([e]) });
  return out;
}

// ---- 1. each part of an entry

/** What each part is: `n` null, `b` true or false, `t` true and not false, `i` a whole number, `s` a text, `l` a list, `o` an object; `?`, it may be taken out; `*`, any value */
const STEP = `
  act o; act.type s; act.port s; act.key nbis?; act.timer s; act.msg s; act.times l?; act.times[] i; act.late t?; act.lines l?; act.lines[] is
  message o?; message.msg s; message.values l; message.values[] nbis; message.id s?; message.key nbis?; message.delivery i?; message.enqueued s?
  outcome s; reason s?; inferred t?; violated l?; violated[] s; now i?; lines l?; lines[] i
  events l; events[] o; events[].port s; events[].dir s; events[].msg s; events[].values l; events[].values[] nbis; events[].key nbis?
  externals l; externals[] o; externals[].name s; externals[].args l; externals[].args[] nbis; externals[].result b; externals[].memo t?
  sent l; sent[] o; sent[].port s; sent[].key nbis?; sent[].msg s; sent[].values l; sent[].values[] nbis; sent[].id s; sent[].ref s?; sent[].copy t?
  sent[].answers o?; sent[].answers.id s?; sent[].answers.enqueued s?; sent[].answers.delivery i; sent[].answers.stale b
  replies l?; replies[] o; replies[].port s; replies[].key nbis?; replies[].msg s; replies[].id s; replies[].request s`;
const AFTER = `
  after o?; after.v o; after.v.* nbisl?; after.v.*[] nbisl; after.v.*[][0] nbis; after.v.*[][1] o; after.v.*[][1].* nbis?; after.mv l; after.mv[] s; after.mon l; after.mon[] il; after.mon[][] nbis; after.goal l; after.goal[] i
  after.ik nbis?; after.now i?; after.tm l?; after.tm[] ni; after.tc l?; after.tc[] l; after.tc[][] ni; after.dk o?; after.dk.t l; after.dk.t[] i; after.dk.h l; after.dk.h[] ni; after.dk.ta l
  after.cv l?; after.cv[] l; after.cv[][] o; after.cv[][].k nbis; after.cv[][].o i; after.cv[][].mv s; after.cv[][].te ni?; after.tl o?; after.tl.h l; after.tl.h[] i; after.tl.r l; after.tl.r[] i
  after.dd l?; after.dd[] o; after.dd[].p i; after.dd[].k nbis; after.dd[].id i; after.dd[].r l; after.dd[].r[] o; after.dd[].r[].m s; after.dd[].r[].a l; after.dd[].r[].a[] nbis; after.dd[].r[].id i?; after.dd[].r[].d i?; after.dd[].r[].g i?; after.dd[].r[].l i?
  after.px l?; after.px[] o; after.px[].n s; after.px[].a l; after.px[].a[] nbis; after.px[].r b`;
const BROKEN = "violation o; violation.kind s; violation.property s?; violation.message s?; violation.where s?; violation.code s?; violation.values o?; violation.values.* *?; violation.copy s?; violation.host t?";
const PARTS = new Map(Object.entries({
  "": `x s; v i; c s; g i; hprev ns; hstate s; kind s; form i; steps l?; steps[] o; answered l?; answered[] o; answered[].port s; answered[].key nbis?; answered[].id s?; answered[].outcome s; answered[].reason s?; answered[].code s?
  settles o?; settles.queue o; settles.queue.port s; settles.queue.conv nbis?; settles.ids l; settles.ids[] s; settles.keys l?; settles.keys[] s; settles.how s; settles.operator o?; settles.operator.unit s; settles.operator.reason s; settles.operator.at s; settles.rejected l?; settles.rejected[] s; settles.unread t?
  left o?; left.ids l; left.ids[] s; left.keys l?; left.keys[] s; counted l?; counted[] o; counted[].id s; counted[].key s?; beyond o?; beyond.id s; beyond.copies i; readings *?; readings.* *?; losses l?; losses[] o; losses[].port s; losses[].key nbis?; losses[].id s?; losses[].n i; losses[].over i?; losses[].finding s?; first l?; first[] s
  refusal o?; refusal.steps l; refusal.steps[] o; breach l?; breach[] o; breach[].id s; breach[].breach l; breach[].breach[] s; notes l?; notes[] s; short t?`,
  "steps[].": `${STEP}\n${AFTER}\n${BROKEN.replace(" o;", " o?;")}`, "refusal.": BROKEN,
}).flatMap(([of, list]) => list.split(/[;\n]/).map((x) => x.trim()).filter(Boolean).map((x): [string, string] => { const [part, is] = x.split(" "); return [of + part, is]; })));
const KINDS: [kind: string, v: Json][] = [["n", null], ["b", false], ["i", 7], ["s", "x"], ["l", [[[]]]], ["o", { x: {} }]];

/** The parts of an entry by the types of the runtime that writes it (src/runtime/trace.ts), but for the two that no version writes: a part that the reader has not is left out of what is checked, and in no answer */
function written(): string[] {
  const sf = ts.createSourceFile("trace.ts", fs.readFileSync(new URL("../src/runtime/trace.ts", import.meta.url), "utf8"), ts.ScriptTarget.ES2022, true), types = new Map<string, ts.Node>(), out = new Set<string>();
  for (const n of sf.statements) if (ts.isInterfaceDeclaration(n)) types.set(n.name.text, n); else if (ts.isTypeAliasDeclaration(n)) types.set(n.name.text, n.type);
  // (a type of another file is followed no further)
  const see = (n: ts.Node, at: string): void => {
    if (ts.isArrayTypeNode(n)) { out.add(`${at}[]`); see(n.elementType, `${at}[]`); } else if (ts.isUnionTypeNode(n)) n.types.forEach((t) => see(t, at));
    else if (ts.isParenthesizedTypeNode(n)) see(n.type, at); else if (ts.isTypeReferenceNode(n)) { const to = types.get(n.typeName.getText()); if (to) see(to, at); }
    else if (ts.isInterfaceDeclaration(n) || ts.isTypeLiteralNode(n)) for (const m of n.members) if (ts.isPropertySignature(m) && m.type) { const p = `${at}${at && "."}${m.name.getText()}`; out.add(p); see(m.type, p); }
  };
  see(types.get("TraceEntry")!, "");
  return [...new Set([...out].map((p) => p.replace(/^refusal\.steps\[\]\./, "steps[].")))].filter((p) => !/^(log|instance)\b/.test(p));
}
interface Place { /** where it is, and the same with no numbers */ at: string; part: string; of: Json[] | { [k: string]: Json }; k: string | number }
/** Every place of an entry. (A map is a list of pairs, of which the first is a key and the second what it has) */
function places(v: Json, at = "", part = "", out: Place[] = []): Place[] {
  const inVars = /\bafter\.v\.\*/.test(part), any = part.endsWith("after.v") || part.endsWith("violation.values") || part === "readings" || part.endsWith("[][1]");
  if (Array.isArray(v)) v.forEach((x, k) => { const p = part + (inVars && part.endsWith("[]") ? `[${k}]` : "[]"); out.push({ at: `${at}[${k}]`, part: p, of: v, k }); places(x, `${at}[${k}]`, p, out); });
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { const dot = part && "."; out.push({ at: `${at}${dot}${k}`, part: `${part}${dot}${any ? "*" : k}`, of: v, k }); places(x, `${at}${dot}${k}`, `${part}${dot}${any ? "*" : k}`, out); }
  return out;
}
/** Each part in one entry, once: what the checker says of each other kind of value there. The first that is wrong, or null */
function parts(lib: Lib, all: readonly Trace[], tell?: (texts: number, seen: number) => void): string | null {
  const seen = new Set<string>();
  let texts = 0;
  for (const t of all) for (const [n, e] of t.entries.entries()) for (const [k, { at, part }] of places(copy(e) as unknown as Json).entries()) {
    // (a step that is refused has the parts of any)
    const of = part.replace(/^refusal\.steps\[\]\./, "steps[]."), is = PARTS.get(of);
    if (is === undefined) return `${t.name}, entry ${n + 1}: '${at}' is no part that the list here has`;
    // (a value of the variables may be of each kind that a variable has: each kind of it is a part of its own)
    const name = `${part}${part.includes("after.v.*") ? ` ${JSON.stringify(e).length % 3}` : ""}`;
    seen.add(of);
    if (seen.has(`at ${name}`) || is.includes("*")) continue;
    seen.add(`at ${name}`);
    for (const [kind, v] of [...KINDS.filter(([x]) => !is.includes(x)), ...(is.includes("?") || at.endsWith("]") ? [] : [["out", undefined] as const])]) {
      const x = copy(e) as unknown as Json, p = places(x)[k];
      if (v === undefined) delete (p.of as Record<string, Json>)[p.k]; else (p.of as Record<string | number, Json>)[p.k] = copy(v);
      const { got } = said(lib, t.pair, text([...t.entries.slice(0, n), x as unknown as TraceEntry, ...t.entries.slice(n + 1)], t.header));
      texts++;
      // (an act that is none, and a value of a map or of a set that is of neither, is told where its type is)
      if (!/^malformed by form: /.test(got) || ![`'${at}`, ...(part.endsWith("act") ? [`'${at}.type'`] : [])].some((w) => got.includes(w))) return `${t.name}, entry ${n + 1}, '${at}' ${kind === "out" ? "taken out" : `as ${JSON.stringify(v)}`}: ${got}`;
    }
  }
  const never = [...PARTS.keys()].filter((p) => !seen.has(p));
  if (never.length) return `no trace has ${never.join(", ")}`;
  tell?.(texts, PARTS.size);
  return null;
}

/** Each object of one entry, once, with a part of every name that `PARTS` has elsewhere and not there: of a trace that is read whole, the checker says what it said without it. The first that is wrong, or null */
function strange(lib: Lib, all: readonly Trace[], tell?: (texts: number) => void): string | null {
  const names = [...new Set([...PARTS.keys()].map((p) => p.split(".").at(-1)!.replace(/[[\]01]/g, "")))].filter((x) => x && x !== "*"), seen = new Set<string>();
  let texts = 0;
  for (const t of all) for (const [n, e] of t.entries.entries()) for (const [k, { part, of, k: key }] of [{ at: "", part: "", of: [e as unknown as Json], k: 0 } as Place, ...places(copy(e) as unknown as Json)].entries()) {
    const v = (of as Record<string, Json>)[key], here = part.replace(/^refusal\.steps\[\]/, "steps[]"), kind = v && typeof v === "object" && "type" in v ? `${part} ${String(v.type)}` : part;
    // (the names of the variables, and those of the values of a violation, are the program's)
    if (!v || typeof v !== "object" || Array.isArray(v) || /after\.v(\.|$)|\.values$|^log$/.test(part) || seen.has(kind)) continue;
    seen.add(kind);
    const was = said(lib, t.pair, text(t.entries, t.header)).report;
    for (const name of names) {
      // (a part that is there, or may be; the words of another act; and the place in a log, which goes with its kind: trace-check.ts)
      if (PARTS.has(here ? `${here}.${name}` : name) || (!here && name === "log")) continue;
      const x = copy(e) as unknown as Json, p = places(x)[k - 1];
      ((p ? (p.of as Record<string | number, Json>)[p.k] : x) as Record<string, Json>)[name] = [7];
      const es = [...t.entries.slice(0, n), x as unknown as TraceEntry, ...t.entries.slice(n + 1)], { got, report } = said(lib, t.pair, text("store" in t.header ? es : chained(es), t.header));
      texts++;
      if (JSON.stringify(report) !== JSON.stringify(was)) return `${t.name}, entry ${n + 1}, with a part '${name}' in '${part}', which form 1 has not: ${got}, and it was ${was?.result}`;
    }
  }
  tell?.(texts);
  return null;
}

// ---- 2. by hand

/** a list in a list in a list */
const nested = (n: number): string => `${"[".repeat(n)}${"]".repeat(n)}`;
/** each text, and what the checker says of it. The first five made it throw, as they are or as the steps of a refusal */
function byHand(): { name: string; text: string; want: RegExp }[] {
  const [first, late] = chained([dated(DATED), outside(0)]), header = JSON.stringify(HEADER), named = (part: string): RegExp => new RegExp(`^malformed by form: .*'${part.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}'`), newer = /^inconclusive \(trace\.newer_form\)$/;
  const of = (...es: (TraceEntry | string)[]): string => [header, ...es.map((e) => (typeof e === "string" ? e : JSON.stringify(e)))].map((x) => `${x}\n`).join("");
  const edit = (e: TraceEntry, f: (x: any) => void): TraceEntry => { const x = copy(e); f(x); return x; };
  const one = (name: string, f: (x: any) => void, want: RegExp) => ({ name, text: of(...chained([edit(first, f)])), want });
  const refusal = (f: (x: any) => void) => of(first, edit(late, f));
  return [
    { name: "a trace as it was", text: of(first, late), want: /^accepted$/ },
    one("steps that are an object", (e) => { e.steps = { port: "a" }; }, named("steps")),
    one("a step that is null", (e) => { e.steps = [null]; }, named("steps[0]")),
    { name: "a refusal whose steps are an object", text: refusal((e) => { e.refusal.steps = { port: "a" }; }), want: named("refusal.steps") },
    one("steps that are an empty text", (e) => { e.steps = ""; }, named("steps")),
    one("an entry of another form, with a breach that is a number", (e) => { e.form = 2; e.breach = 1; }, newer),
    one("an entry whose form is no number", (e) => { e.form = ""; }, named("form")),
    one("an act of a later version, with a breach that has no text", (e) => { e.steps[0].act.type = "later"; e.breach = [{ id: "b1" }]; }, newer),
    { name: "the same, and then a breach that is a number", text: of(...chained([edit(first, (e) => { e.steps[0].act.type = "later"; }), edit(first, (e) => { e.form = 2; e.breach = 1; })])), want: newer },
    one("the same, with an event that is null", (e) => { e.steps[0].act.type = "later"; e.steps[0].events = [null]; }, newer),
    one("an outcome of a later version, and steps that are numbers", (e) => { e.steps = [7, { ...e.steps[0], outcome: "later" }]; }, newer),
    one("a refusal that is zero, in an entry that is none", (e) => { e.refusal = 0; }, named("refusal")),
    { name: "a violation that is null", text: refusal((e) => { e.refusal.violation = null; }), want: named("refusal.violation") },
    { name: "an error of the host's whose code is a number", text: refusal((e) => { e.refusal.violation = { kind: "runtime_error", host: true, code: 7 }; }), want: named("refusal.violation.code") },
    { name: "a message that an entry sent which this version does not know, and then its settlement", text: of(...chained([edit(first, (e) => { e.steps[0].outcome = "later"; }), settlement([], "o1", "taken")])), want: newer },
    { name: "a generation that is no number, which has no order", text: of(edit(first, (e) => { e.form = 2; }), edit(late, (e) => { e.form = 2; e.g = { valueOf: 1, toString: 1 }; })), want: named("g") },
    one("an entry of a map with three parts", (e) => { e.steps[0].after.v.d = [[1, {}, 2]]; }, named("steps[0].after.v.d[0]")),
    one("a message that was sent no time", (e) => { e.steps[0].message.delivery = 0; }, named("steps[0].message.delivery")),
    one("a record that has a mark of two", (e) => { e.steps[0].after.dd = [{ p: 0, k: null, id: 1, r: [{ m: "P", a: [], d: 2 }] }]; }, named("steps[0].after.dd[0].r[0].d")),
    one("a number that is no whole one", (e) => { e.steps[0].now = 0.5; }, /^malformed by form: the line holds 0\.5 is no safe integer$/),
    ...[90, 2000, 1_000_000].map((n) => ({ name: `a part that no entry has, ${n} lists one in another`, text: of(chained([first])[0], "").replace(/\n\n$/, "\n").replace(/\}\n$/, `,"more":${nested(n)}}\n`), want: n < 100 ? /^malformed by W2/ : /^malformed by form: the line (holds more than 100 lists and objects, one in another|is not an entry)$/ })),
    { name: "a header with 2000 lists one in another", text: `${header.replace('"viz-trace":1', `"viz-trace":${nested(2000)}`)}\n`, want: /^malformed by form: the line holds more than 100 lists/ },
    ...["null", "7", "[]", '"x"', "{}", "{"].map((x) => ({ name: `a line that is ${x}`, text: of(x, first), want: /^malformed by form: the line is not an entry/ })),
    ...["null", "7", "[]", '{"viz-trace":{}}', '{"viz-trace":1}', header.replace('"0"', "{}"), header.replace('"in-process"', "[]")].map((x) => ({ name: `a header that is ${x}`, text: `${x}\n`, want: /^malformed by form: the (first line is not the header|header)/ })),
  ];
}
const hand = (lib: Lib): string[] => byHand().flatMap(({ name, text, want }) => { const { got } = said(lib, pairOf(DATED), text); return want.test(got) ? [] : [`${name}: ${got.slice(0, 300)}, and not ${want}`]; });

// ---- 3. at random

const WORDS = ["", "x", "#1", "__proto__", "constructor", "toString", "one", "a", "P", "c1", "deliver", "redeliver", "timer", "timeout", "received", "rejected", "replayed", "refused", "dead_letter", "violation", "delivery", "unit", "settlement", "observation", "refusal", "start", "log", "9".repeat(400)];
const JUNK: (() => Json)[] = [
  ...[null, true, false, 0, 1, -1, 7, 1.5, 1e300, 2 ** 53, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER].map((x) => () => x), ...[[], {}, [[]], [null], [{}], { length: 3 }, { toString: 1, valueOf: 1 }, ["a", 1, null]].map((x) => () => copy(x as Json)),
  () => JSON.parse('{"__proto__":{"x":1}}') as Json, () => JSON.parse(nested(150)) as Json,
];
type Rnd = (n: number) => number;
const pick = <T>(xs: readonly T[], rnd: Rnd): T => xs[rnd(xs.length)];
const kindOf = (v: Json): string => (v === null ? "null" : Array.isArray(v) ? "list" : typeof v);
/** One change of the lines `ls`, the header among them, which are JSON values */
function damage(ls: Json[], rnd: Rnd): void {
  const k = rnd(12) ? 1 + rnd(ls.length - 1) : 0, how = rnd(20);
  if (how === 0) { ls.splice(k, 1); return; }
  if (how === 1) { ls.splice(rnd(ls.length + 1), 0, copy(ls[k])); return; }
  const all = places(ls[k] ?? null);
  if (!all.length) { ls[k] = pick(JUNK, rnd)(); return; }
  const { of, k: key } = pick(all, rnd), put = (v: Json): void => { Object.defineProperty(of, key, { value: v, enumerable: true, configurable: true, writable: true }); }, was = (of as Record<string, Json>)[key];
  if (how < 6) put(rnd(3) ? pick(JUNK, rnd)() : pick(WORDS, rnd));
  else if (how < 12) { const like = ls.flatMap((x) => places(x)).map((p) => (p.of as Record<string, Json>)[p.k]).filter((x) => kindOf(x) === kindOf(was)); put(copy(pick(like, rnd))); }
  else if (how < 15) { if (Array.isArray(of)) of.splice(Number(key), 1); else delete of[key]; }
  else if (Array.isArray(of)) of.splice(Number(key), 0, copy(was));
  // (under a name that another part of the trace has)
  else { const names = ls.flatMap((x) => places(x)).flatMap((p) => (typeof p.k === "string" ? [p.k] : [])); Object.defineProperty(of, pick(names, rnd), { value: copy(was), enumerable: true, configurable: true, writable: true }); }
}
/** A text with some of its bytes changed, taken out, or put twice */
function bytes(text: string, rnd: Rnd): string {
  const b = Buffer.from(text, "utf8"), i = rnd(b.length), n = rnd(3) ? 1 + rnd(4) : rnd(b.length), rest = b.subarray(i + n);
  return Buffer.concat(pick([() => [b.subarray(0, i), rest], () => [b.subarray(0, i + n), b.subarray(i)], () => [b.subarray(0, i), Buffer.from(pick([...'"{}[],:\\0-9.eE \n\u0000', "null", "true", "\ufeff"], rnd)), b.subarray(i + 1)], () => [b.subarray(0, i), Buffer.from([rnd(256)]), b.subarray(i + 1)], () => [b.subarray(0, i)]], rnd)()).toString("utf8");
}
function random(lib: Lib, all: readonly Trace[], per: number, seed: number): { n: number; by: Record<string, number>; bad: string[] } {
  const by: Record<string, number> = {}, bad: string[] = [];
  let n = 0;
  for (const [j, t] of all.entries()) for (let k = 0; k < per; k++) {
    const rnd = rng(seed * 1_000_003 + j * 1009 + k);
    let x: string;
    if (rnd(6)) {
      const ls = copy([t.header, ...t.entries]) as unknown as Json[];
      for (let m = rnd(3) ? 1 : 2; m > 0 && ls.length > 1; m--) damage(ls, rnd);
      // (in process an entry has the hash of itself: mostly it is made again, so that what comes after the form is asked too)
      const again = rnd(4) && ls.slice(1).every((e) => kindOf(e) === "object") ? [ls[0], ...chained(ls.slice(1) as unknown as TraceEntry[])] : ls;
      x = again.map((e) => `${JSON.stringify(e)}\n`).join("");
    } else x = bytes(text(t.entries, t.header), rnd);
    const { got, report } = said(lib, t.pair, x), is = report?.result ?? "error";
    n++;
    by[is] = (by[is] ?? 0) + 1;
    // (nor does the checker find a run that it can not play, which it would say is an error of its own)
    if (!["accepted", "rejected", "malformed", "inconclusive"].includes(is) || got.includes("trace.replay")) bad.push(`${t.name}, seed ${seed}, text ${k + 1}: ${got.slice(0, 400)}`);
  }
  return { n, by, bad };
}

const LIB: Lib = { checkTrace }, ALL = traces();
if (at < 0) {
  const all = written(), lacks = all.filter((p) => !PARTS.has(p));
  line(all.length > 60 && !lacks.length, `the ${all.length} parts that the runtime's types have are in the list here${lacks.length ? `, but for ${lacks.join(", ")}` : ""}`);
  const no = parts(LIB, ALL, (n, k) => line(true, `each of the ${k} parts of an entry, as a value of each other kind, or taken out: ${n} traces, each malformed by that part`));
  if (no) line(false, no);
  const other = strange(LIB, ALL, (n) => line(true, `a part that form 1 has not: ${n} traces, each with the answer that it had`));
  if (other) line(false, other);
  const not = hand(LIB);
  line(!not.length, `by hand: ${byHand().length} texts${not.map((x) => `\n       ${x}`).join("")}`);
  const t = performance.now(), { n, by, bad } = random(LIB, ALL, LONG ? 600 : 30, SEED);
  // (each answer comes often, or the texts are no test of it)
  line(!bad.length && Object.values(by).length === 4 && Object.values(by).every((x) => x > n / 100), `at random, seed ${SEED}: ${n} texts in ${Math.round((performance.now() - t) / 1000)} s, ${Object.entries(by).sort().map(([k, x]) => `${x} ${k}`).join(", ")}${bad.length ? `; ${bad.length} are not answered:${bad.slice(0, 8).map((x) => `\n       ${x}`).join("")}` : ""}`);
} else {
  const F = "trace/form.ts", ONLY = process.argv[at + 1];
  const MUTATIONS: Mutation[] = [
    { name: "a list is any value", file: F, from: "  if (!Array.isArray(v)) return new Amiss(at);\n  const out: T[] = [];", to: "  if (!Array.isArray(v)) return v as T[];\n  const out: T[] = [];" },
    { name: "what a list has is any value", file: F, from: "const x = t(e, `${at}[${k}]`); if (x instanceof Amiss) return x; out.push(x);", to: "const x = t(e, `${at}[${k}]`); out.push(x as T);" },
    { name: "an object is any value", file: F, from: "  if (!isObject(v)) return new Amiss(at);\n  const out: [string, unknown][] = [];", to: "  if (!isObject(v)) return v as object;\n  const out: [string, unknown][] = [];" },
    { name: "the parts of an object are any value", file: F, from: "if (x instanceof Amiss) return x; if (x !== undefined) out.push([k, x]);", to: "if (x !== undefined) out.push([k, x instanceof Amiss ? v[k] : x]);" },
    { name: "a part that is not there is as it should be", file: F, from: "const x = of(k)(v[k], `${at}.${k}`);", to: "const x = v[k] === undefined ? undefined : of(k)(v[k], `${at}.${k}`);" },
    { name: "an object has the parts that form 1 has not", file: F, from: "  return Object.fromEntries(out);", to: "  return { ...v, ...Object.fromEntries(out) };" },
    { name: "an entry of a map has any number of parts", file: F, from: "if (!Array.isArray(v) || v.length !== 2)", to: "if (!Array.isArray(v))" },
    { name: "what is null is not there", file: F, from: "(v === undefined ? undefined : t(v, at));", to: "(v === undefined || v === null ? undefined : t(v, at));" },
    { name: "one of two types is any", file: F, from: "return x instanceof Amiss ? b(v, at) : x; };", to: "return x instanceof Amiss ? v as never : x; };" },
    { name: "a value is what it should be", file: F, from: "(is(v) ? v : new Amiss(at));", to: "(is(v) || at ? v as never : new Amiss(at));" },
    { name: "a word is any value", file: F, from: "(of as unknown[]).includes(v));", to: "(of as unknown[]).includes(v) || true);" },
    { name: "a text is any value", file: F, from: 'text = one((v) => typeof v === "string")', to: "text = one((_v): _v is string => true)" },
    { name: "a whole number is any value", file: F, from: "whole = one((v): v is number => Number.isSafeInteger(v))", to: "whole = one((_v): _v is number => true)" },
    { name: "a message was sent any number of times", file: F, from: "Number.isSafeInteger(v) && (v as number) > 0", to: "Number.isSafeInteger(v)" },
    { name: "an answer is any value", file: F, from: 'flag = one((v) => typeof v === "boolean")', to: "flag = one((_v): _v is boolean => true)" },
    { name: "a value is a list or an object too", file: F, from: 'v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean")', to: "v !== undefined)" },
    { name: "a value that is not there is one", file: F, from: 'v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean")', to: 'typeof v !== "object" || v === null)' },
    { name: "an act is any value", file: F, from: "if (!isObject(v) || !isAct(v.type)) return new Amiss(`${at}.type`);", to: "if (!isObject(v) || !isAct(v.type)) return v as unknown as TraceAct;" },
    { name: "what each entry has is any value", file: F, from: 'const e = record(HEAD)(read, "");\n      if (e instanceof Amiss || ', to: 'const e = ((x: Head | Amiss) => (x instanceof Amiss && x.at ? read as Head : x))(record(HEAD)(read, ""));\n      if (e instanceof Amiss || ' },
    { name: "the words of an entry are read of what is no object", file: F, from: "(isObject(v) ? v[k] : undefined)", to: "(v as Record<string, unknown>)[k]" },
    { name: "the words of an entry are read of what is no list", file: F, from: "(Array.isArray(v) ? v : []);", to: "((v ?? []) as unknown[]);" },
    { name: "an act that is no text is of a later version", file: F, from: 'if (typeof type === "string" && !isAct(type))', to: "if (!isAct(type))" },
    { name: "an outcome that is no text is of a later version", file: F, from: 'if (typeof outcome === "string" && !', to: "if (!" },
    { name: "a code that is no text is of a later version", file: F, from: 'typeof code === "string" && !Object.hasOwn(RUNTIME, code)', to: "code !== undefined && !Object.hasOwn(RUNTIME, code as string)" },
    { name: "an entry that this version does not know is read all the same", file: F, from: "entry = newer ? undefined : entryOf(read);", to: "entry = entryOf(read);" },
    { name: "the entries after one that this version does not know are read", file: F, from: "(entry && (!newer || entry.v < newer.v) ? [entry] : [])", to: "(entry ? [entry] : [])" },
    { name: "lists are one in another without end", file: F, from: "if (deep === DEEP) throw", to: "if (false) throw" },
    { name: "a line may hold any number", file: F, from: "try { if (read !== undefined) text = canonical(read); } catch (x) {", to: "if (read !== undefined) text = canonical(read); try { /* */ } catch (x) {" },
    { name: "a header names any program", file: F, from: "  if (h instanceof Amiss) return `the header does not name", to: "  if (h instanceof Amiss && h.at !== \".service\") return `the header does not name", also: [["store !== h.store || first.runtime !== h.runtime) ? \"the files are not of one program and one store\" : h;", "store !== h.store || first.runtime !== h.runtime) ? \"the files are not of one program and one store\" : h as TraceHeader;"], ["  return first && (first.service !== h.service || ", "  if (h instanceof Amiss) return v as unknown as TraceHeader;\n  return first && (first.service !== h.service || "]] },
  ];
  const these = chosen(MUTATIONS, ONLY);
  const now = hand(LIB)[0] ?? parts(LIB, ALL) ?? strange(LIB, ALL);
  line(!now, `the checker as it is: ${now ?? "as expected"}`);
  await eachMutant(these, async (m, _c, from) => {
    const lib = (await from("trace/index.ts")) as Lib, first = hand(lib)[0] ?? parts(lib, ALL) ?? strange(lib, ALL);
    line(!!first, `mutation "${m.name}" fails: ${first?.slice(0, 260) ?? "NOT FOUND"}`);
  }, false, false);
}
if (failures) { console.error(`${failures} failures`); process.exit(1); }
console.log("trace-damage: all as expected");
