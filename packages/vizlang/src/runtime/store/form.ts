// What the record of a program says of its contract (docs/design/log-store.md, section 7): everything by which a stored state is read, or on which what is proved of it rests. A state has the
// ports, the timers, the properties, the goals and the faults of a program by their places, and its variables, the states of the protocols and the messages by their names.
//
// What is written here is on the disk, and is compared with what a later version of vizlang writes of the same contract. So each text stays as it is for ever, whatever the types, the module or the
// messages of vizlang look like then: this file writes its texts itself, and the gate `form` of test/store-folder.ts has some of them letter by letter (test/store-form.txt). Two rules keep an older record readable:
//   - a text says what the program has, and nothing of what it does not have (there is no "dedup: no"). What a later version adds to the language is so in no text of a program that does not use it;
//   - a kind of thing that the record lacks is one that the program had none of.
// A change of a text that is there already takes another `format` of the record (`Program`), and a reader of this one.
import { fromData } from "../../gen/model.js";
import type { Amount, EventRef, EventSet, Property, Scope, Term } from "../../lang/ast.js";
import type { ZoneRef } from "../../lang/dates.js";
import type { RComponent, RPort, RService, RType } from "../../lang/typecheck.js";
import type { Generated } from "../index.js";

/** each thing of one kind, in the order in which the state has them: its name, and what the contract says of it */
type Things = [name: string, says: string[]][];
/** by kind; one that the program has none of is not there */
export type Form = { [kind in Kind]?: Things };
/** the kinds, in the order in which they are compared, and how one thing of it is called */
const KINDS = {
  service: "the service", component: "the component", per: "the key of 'per'", variables: "the variable", timers: "the timer", clocks: "the date clock", timelines: "the timeline",
  ports: "the port", properties: "the property", goals: "the goal", faults: "the fault budget", externals: "the external predicate", time: "the",
} as const;
type Kind = keyof typeof KINDS;

/** (the checker numbers a type without a name) */
const nameOf = (name: string): string => (name.includes("#") ? "" : ` ${name}`), called = (name: string): string => nameOf(name).trim() || "without a name";
function typeText(t: RType): string {
  switch (t.k) {
    case "bool": return "bool";
    case "int": return `int[${t.lo}..${t.hi}]`;
    case "enum": return `enum${nameOf(t.name)} {${t.values.join(", ")}}`;
    case "opaque": return `opaque${nameOf(t.name)}`;
    case "ordered": return `ordered${nameOf(t.name)}`;
    case "time": return t.lo === undefined ? "time" : `time[${t.lo}ms..${t.hi}ms]`;
    case "duration": return `duration${nameOf(t.name)} {${t.values.map((ms) => `${ms}ms`).join(", ")}}`;
    case "timeline": return `timeline${nameOf(t.name)} back ${t.R} max ${t.N}${t.win ? ` [${t.win.lo}..${t.win.hi}]` : ""}`;
    // (the release of a zone's rules, and their hash, are of no text: an instance has them, and is refused by itself where they are others, `otherRules`)
    case "date": return `date${nameOf(t.name)} of ${t.g}ms from ${t.a}ms, ${t.n} units, ${t.zone ? `zone ${(t.zone as unknown as ZoneRef).name}` : `offset ${t.off ?? 0}min`}${t.win ? ` [${t.win.lo}..${t.win.hi}]` : ""}`;
    case "map": return `map ${typeText(t.key)} -> {${[...fieldsOf(t.fields), ...(t.timers ?? []).map((x) => `${x}: timer`)].join(", ")}} max ${t.max}`;
    case "set": return `set ${typeText(t.key)} max ${t.max}`;
  }
}
const fieldsOf = (fields: readonly { name: string; type: RType }[]): string[] => fields.map((f) => `${f.name}: ${typeText(f.type)}`);

function eventText(e: EventRef): string {
  const binds = e.binds ? `(${e.binds.map((b) => b ?? "_").join(", ")})` : "";
  if (e.dir === "is") return `${e.port}${binds} is ${e.msg}`;
  return `${e.port}${e.key === undefined ? "" : `[${e.key}]`}${e.dir}${e.msg}${binds}${e.sender === undefined ? "" : ` from ${e.sender}`}${e.fromAt === undefined ? "" : ` from ${e.fromAt}`}`;
}
const eventsText = (s: EventSet): string => s.map(eventText).join(" or ");
function amountText(a: Amount): string { return `${a.op}(${eventsText(a.e)}${a.x === undefined ? "" : `: ${a.x}`})${a.bound === undefined ? "" : ` bound ${a.bound}`}`; }
function termText(t: Term): string {
  switch (t.k) {
    case "int": return String(t.v);
    case "add": return `(${termText(t.l)} ${t.op} ${termText(t.r)})`;
    case "mul": return `${t.c} * ${termText(t.t)}`;
    case "amount": return amountText(t);
  }
}
function scopeText(s: Scope | undefined): string {
  switch (s?.k) {
    case undefined: return "";
    case "per": return `per ${eventsText(s.s)}: `;
    case "after_until": return `after ${eventsText(s.s)} until ${eventsText(s.t)}: `;
    case "for": return `after ${eventsText(s.s)} for ${s.d}ms: `;
  }
}
/** the whole body: two properties with one name and another body count other events, or to another number */
function propertyText(p: Property): string {
  const within = (ms: number | undefined) => (ms === undefined ? "" : ` within ${ms}ms`);
  switch (p.k) {
    case "never": return `${scopeText(p.scope)}never ${eventsText(p.e)}`;
    case "at_most": return `${scopeText(p.scope)}at_most ${p.n} ${eventsText(p.e)}${within(p.within)}`;
    case "precedes": return `${p.first ? "first " : ""}${eventsText(p.a)} precedes ${p.each ? "each " : ""}${eventsText(p.b)}${within(p.within)}`;
    case "after_never": return `after ${eventsText(p.a)} never ${eventsText(p.b)}`;
    case "respond": return `after ${eventsText(p.a)} respond ${eventsText(p.b)}${within(p.within)}`;
    case "only_if": return `${eventsText(p.b)} only if ${eventsText(p.c)}`;
    case "always": return `always ${termText(p.l)} ${p.cmp} ${termText(p.r)}`;
  }
}

function portSays(p: RPort, s: Pick<RService, "broker">): string[] {
  const c = p.contract, b = s.broker && Object.hasOwn(s.broker, p.name) ? s.broker[p.name]! : {}, log = p.append || b.log;
  return [
    p.provided ? "provides" : "requires",
    // (a port that reads a log has the freedoms of a broker too: `log` says them)
    ...(log ? ["log"] : []), ...(b.redeliver && !log ? ["redeliver"] : []), ...(b.deadLetter === undefined ? [] : [`dead_letter ${b.deadLetter}`]),
    ...(p.dedup ? ["dedup"] : []), ...(p.max === undefined ? [] : [`max ${p.max}`]), ...(p.serve === undefined ? [] : [`serve within ${p.serve}ms`]),
    ...(p.from ? [`from ${typeText(p.from.type)}`, ...p.from.allow.map((a) => `allow ${a.ev} by ${a.by === "any" ? "any" : a.by.join(", ")}`)] : []),
    `contract ${c.name}`, ...(c.key ? [`key ${c.key.fresh ? "fresh " : ""}${c.key.name}: ${typeText(c.key.type)}`] : []), ...(c.exchange ? ["key exchange"] : []),
    `queue ${c.queue}`, ...(c.orderNone ? ["order none"] : []),
    ...[...c.messages.values()].map((m) => `message ${c.msgDir.get(m.name)}${m.name}(${fieldsOf(m.fields).join(", ")})${c.idempotent.has(m.name) ? " idempotent" : ""}`),
    `initial ${c.initial}`,
    ...[...c.trans].flatMap(([from, to]) => [`state ${from}`, ...[...to].map(([dm, next]) => `${from} ${dm} -> ${next}`), ...(c.timeouts?.get(from) ?? []).map((t) => `${from} after ${t.d}ms ${t.dm} -> ${t.to}`)]),
    ...(c.requests ?? []).map((r) => `request ${r.msg} -> ${r.replies.join(", ")} within ${r.within}ms else ${r.else}`),
    ...(c.reads ?? []).map((r) => `read ${r.name}(${fieldsOf(r.params).join(", ")}): ${typeText(r.type)}`),
  ];
}

/** what the record of the program of `g` says of its contract */
export function formOf(g: Generated): Form {
  const s = fromData(g.service ?? {}) as Partial<RService>, c = g.component as unknown as Pick<RComponent, "name" | "per" | "clocks" | "lines"> & { variables?: { name: string; type: RType }[]; timers?: string[] };
  const all: { [kind in Kind]: Things } = {
    service: [[String(s.name), s.durable ? ["durable"] : []]],
    component: [[c.name, []]],
    per: c.per ? [[c.per.name, [typeText(c.per.type)]]] : [],
    variables: (c.variables ?? []).map((v) => [v.name, [typeText(v.type)]]),
    timers: (c.timers ?? []).map((t) => [t, []]),
    // (those that its handlers read: a handler that is the first to read one gives the state another place)
    clocks: (c.clocks ?? []).map((t) => [called(t.name), [typeText(t)]]),
    timelines: (c.lines ?? []).map((l) => [called(l.name), [`back ${l.R} max ${l.N}`]]),
    ports: (s.ports ?? []).map((p) => [p.name, portSays(p, s)]),
    properties: (s.properties ?? []).map((p) => [p.name, [`${p.forEach ? `for each ${p.forEach.name}: ${typeText(p.forEach.type)}: ` : ""}${propertyText(p.p)}`]]),
    goals: (s.goals ?? []).map((x) => [x.name, [x.seq.map(eventText).join(" then ")]]),
    faults: (s.faults?.list ?? []).map((f) => [`${f.kind} on ${f.ports.join(", ")}`, [String(f.n)]]),
    externals: [...(s.externals ?? [])].map(([name, params]) => [name, [`(${params.map(typeText).join(", ")})`, ...(s.pure?.includes(name) ? ["pure"] : [])]]),
    time: s.time ? [["timer lag", [`${s.time.lag}ms`]]] : [],
  };
  return Object.fromEntries(Object.entries(all).filter(([, things]) => things.length)) as Form;
}

/** a text of a contract in an error: a long one is cut */
const shown = (says: string): string => (says.length > 200 ? `${says.slice(0, 200)}…` : says);
const word = (says: string): string => says.split(" ", 1)[0]!;
/** The first thing in which the program of `is` differs from that of `was`, in words; null: in nothing. A kind that only the record has is one of a later version */
export function differs(was: Form, is: Form): string | null {
  for (const kind of new Set([...Object.keys(KINDS), ...Object.keys(was)]) as Set<Kind>) {
    const a = was[kind] ?? [], b = is[kind] ?? [], of = KINDS[kind] ?? `the ${String(kind)}`, had = a.map(([name]) => name), has = b.map(([name]) => name);
    const gone = had.find((x) => !has.includes(x)), come = has.find((x) => !had.includes(x));
    // (a handler makes one, and the program has no word for it)
    if (kind === "clocks" && (gone ?? come) !== undefined) return `${gone === undefined ? "a" : "no"} handler uses 'now(${gone ?? come})', or a timer at such a date, ${gone === undefined ? "for the first time, so the state has a clock for it" : "any more, and the state has a clock for it"}`;
    if (gone !== undefined) return `${of} ${gone} is not there any more${come === undefined ? "" : `, and ${come} is new`}`;
    if (come !== undefined) return `${of} ${come} is new`;
    const at = had.findIndex((x, i) => x !== has[i]);
    if (at >= 0 && has[at] !== undefined) return `${of.replace(/y$/, "ie")}s ${had[at]} and ${has[at]} are in another order`;
    if (a.length !== b.length) return `${of} ${has.at(-1)} was there ${a.length} times, and is ${b.length} times`;
    for (const [i, [name, before]] of a.entries()) {
      const now = b[i]![1];
      if (before.length === now.length && before.every((x, j) => x === now[j])) continue;
      // (what it is now is told beside what it was where the two are of one word)
      const lost = before.find((x) => !now.includes(x)), got = now.find((x) => !before.includes(x) && (lost === undefined || kind !== "ports" || word(x) === word(lost)));
      if (lost === undefined && got === undefined) return `what the contract says of ${of} ${name} is in another order`;
      const [did, does] = kind === "ports" ? ["had", "has"] : ["was", "is"];
      return `${of} ${name} ${lost === undefined ? `${does} '${shown(got!)}', and ${did} not` : `${did} '${shown(lost)}', and ${does} ${got === undefined ? "not any more" : `'${shown(got)}'`}`}`;
    }
  }
  return null;
}
