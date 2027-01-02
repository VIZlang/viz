// The binding of components to the logs of a folder (src/runtime/log/bind.ts; docs/design/0.4-log.md 2.6, 3.4, 4.1, 4.4 and 9.2), on the reference store.
//   refusals  each refusal by its code and its values, by a host that gets it and leaves the folder as it was; beside one that differs in that alone and is bound;
//   closed    contracts by chance: one is refused just when `viz check` proves nothing on a port with it, in the same words;
//   types     every pair of types of a field, of each kind: a reader is bound just when it takes each value that the log can have of it, and one that appends just when the log
//             takes each value that it can send; what is appended by a component and by a client is the same record;
//   sizes     the longest text through a component: bound just when what it appends of it is a record of the next log; and the room for a step: just when the rule of the log
//             gives it a place in an empty log;
//   circles   every way to bind two components to two logs, with each policy, and with one that answers the other: refused just when a way leads back to where it began, and the
//             way in the error is one of the shortest;
//   limits    other limits on logs by chance: what the error and the notice say is what the rules of the log then take away;
//   restore   a restore that is cut after each of its frames, and cut again: no log keeps the identity of the copy, and none gets another one twice;
//   groups    runs of a host by chance (components that come, go, are removed, change their ports and their logs): a start is refused just when a book of what each set of
//             instances has read says so, and a group that is there stays as it is;
//   cut       a start that is killed after each of its frames, and made again: the same folder as without the kill.
// Each check of the binding is taken out by a mutation, which the gate that its row names has to find.
//   npx tsx test/log-bind.ts [--gate NAME] [--find]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { clientGoesOn } from "../src/check/explore.js";
import * as real from "../src/runtime/log/bind.js";
import { done, remove, retain, step } from "../src/runtime/log/rules.js";
import { CODES, type CodeInfo } from "../src/codes/index.js";
import type { RService } from "../src/lang/typecheck.js";
import { refusalOf } from "../src/runtime/wire.js";
import { sizeOf, type Change, type Json, type Limits, type Log } from "../src/runtime/store/index.js";
import type { Asks, Bindable, LogOptions, LogType, PortBinding } from "../src/runtime/log/bind.js";
import { checkNames } from "./names.js";
import { Folder, mail, pass, REFUSALS, service, shop, told, type AtLog, type Binding } from "./log-services.js";

const argOf = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const only = argOf("gate"), FIND = process.argv.includes("--find");
let failures = 0;
const say = (ok: boolean, text: string): void => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${text}`); };
const numbers = (seed: number) => { let x = (seed * 2654435761 + 12345) >>> 0; return (n: number): number => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; }; };

type Coded = { coded?: { code?: string; values?: Record<string, unknown> }; message: string };
const refusedBy = (f: () => unknown): Coded | null => { try { f(); return null; } catch (e) { return e as Coded; } };
const codeOf = (e: Coded | null): string => (e === null ? "bound" : e.coded?.code ?? `${(e as unknown as Error).stack}`);
const typeOf = (l: Log): LogType => l.layouts[0]!.type as unknown as LogType;
const create = true;

// ---------------------------------------------------------------- each refusal

function refusals(B: Binding): string | null {
  const seen = new Set<string>();
  for (const r of REFUSALS) {
    const f = new Folder(B);
    r.before?.(f);
    const was = f.text(), e = refusedBy(() => f.start(r.bad));
    if (codeOf(e) !== r.code) return `${r.what}: ${codeOf(e)} and not ${r.code}`;
    const values = e!.coded!.values ?? {}, want = (CODES as Record<string, CodeInfo>)[r.code]!.values ?? [];
    for (const [k, x] of Object.entries(r.values)) if (x instanceof RegExp ? !x.test(String(values[k])) : JSON.stringify(values[k]) !== JSON.stringify(x)) return `${r.what}: ${k} is ${JSON.stringify(values[k])} and not ${x instanceof RegExp ? String(x) : JSON.stringify(x)}`;
    if (JSON.stringify(Object.keys(values).sort()) !== JSON.stringify([...want].sort())) return `${r.what}: the values ${Object.keys(values).join()} are not those of the code, ${want.join()}`;
    if (r.needs && !r.needs.test(e!.message)) return `${r.what}: the text says nothing of ${String(r.needs)}: ${e!.message}`;
    if (f.text() !== was) return `${r.what}: the folder is not as it was`;
    const g = new Folder(B);
    (r.goodBefore ?? r.before)?.(g);
    const no = refusedBy(() => g.start(r.good));
    if (no) return `${r.what}: and the one that is to be bound is refused: ${no.message}`;
    seen.add(r.code);
  }
  // (of the others an append and a read are refused, by the host; and a component that is not there, by the one who opens the folder: log-serve.ts)
  const all = Object.entries(CODES as Record<string, CodeInfo>).filter(([c, { rule }]) => rule === "spec.md#components-and-logs-in-one-folder" && !/log_(record|place)$|component_missing$/.test(c)).map(([c]) => c), none = all.find((c) => !seen.has(c));
  return none ? `no host gets ${none}` : wrong(B);
}
/** what is no host's configuration at all: a TypeError that names the option */
function wrong(B: Binding): string | null {
  const ok: Asks = { create, components: { mail: { service: mail, logs: { jobs: "orders" } } }, logs: { orders: {} } }, L = (o: unknown): Asks => ({ ...ok, logs: { orders: o as LogOptions } }), P = (b: unknown): Asks => ({ ...ok, components: { mail: { service: mail, logs: { jobs: b as PortBinding } } } });
  const CALLS: [Asks, RegExp][] = [
    [L({ age: 0 }), /logs\.orders\.age/], [L({ age: 1.5 }), /logs\.orders\.age/], [L({ largest: "1" }), /largest/], [L({ loses: -1 }), /loses/], [L({ lag: NaN }), /lag/], [L({ ages: 7 }), /no option 'ages'/], [L(null), /an object/],
    [L({ room: 5 }), /room is \{/], [L({ room: { policy: "oldest" } }), /room\.bytes/], [L({ room: { bytes: 1e9 } }), /no default/], [L({ room: { bytes: 1e9, policy: "drop" } }), /policy/], [L({ room: { bytes: 1e9, policy: "oldest", most: 1 } }), /no option 'most'/], [L({ takes: [] }), /takes/], [L({ takes: ["Entry", "Entry"] }), /twice/],
    [P(7), /name of a log/], [P({ from: "end" }), /name of a log/], [P({ log: "orders", from: "start" }), /from/], [P({ log: "orders", at: 1 }), /no option 'at'/], [P({ log: "orders", retryDelay: 0 }), /retryDelay/], [P({ log: "orders", stalledAfter: 1.5 }), /stalledAfter/], [P({ log: "or ders" }), /a name is/], [P(""), /a name is/],
    [{ create, components: { shop: { service: shop, logs: { out: { log: "orders", from: "end" } } } } }, /no option 'from'/], [{ ...ok, logs: { "a.b": {} } }, /a name is/], [{ create, components: { "a.b": ok.components.mail! } }, /a name is/],
    [{ create, components: { mail: { service: mail, logs: { jobs: "orders", job: "orders" } } } }, /no port 'job'/], [{ create, components: { mail: { service: mail, logs: 5 as never } } }, /logs is an object/],
  ];
  const numbersOf = (b: PortBinding, o: LogOptions) => JSON.stringify(new Folder(B).start({ create, components: { mail: { service: told, logs: { jobs: b } } }, logs: { orders: o } }).bound.get("mail")!.reads.get("jobs"), (k, v: unknown) => (k === "group" ? undefined : v));
  const NUMBERS: [PortBinding, LogOptions, number, number, number][] = [["orders", {}, 1000, 3, 3_600_000], [{ log: "orders", retryDelay: 50, stalledAfter: 9 }, { lag: 7 }, 50, 9, 7], ["orders", { age: 1000 }, 1000, 3, 800], ["orders", { age: 1 }, 1000, 3, 1], ["orders", { age: 1e9 }, 1000, 3, 3_600_000]];
  for (const [b, o, again, times, ms] of NUMBERS) { const want = JSON.stringify({ log: "orders", again, stall: { times, ms } }); if (numbersOf(b, o) !== want) return `${JSON.stringify([b, o])}: a port that reads has ${numbersOf(b, o)}, and not ${want}`; }
  for (const [asks, want] of CALLS) { const e = refusedBy(() => new Folder(B).start(asks)); if (!(e instanceof TypeError) || !want.test(e.message)) return `${JSON.stringify(asks.logs)} ${JSON.stringify(asks.components.mail?.logs)}: ${e ? e.message : "bound"}, and not a TypeError with ${String(want)}`; }
  return null;
}

// ---------------------------------------------------------------- closed contracts

/** the service of a contract with these transitions; none, if it is no contract */
function serviceOf(lines: readonly string[]): RService | undefined {
  const has = (m: string) => lines.some((l) => l.includes(` ${m} `));
  try { return service({ jobs: { msgs: ["Entry(b: Body)", ...(has("Late") ? ["Late(b: Body)"] : [])], more: has("Seen") ? "  message Seen\n" : "", protocol: lines.map((l) => `    ${l}`).join("\n") } }); } catch { return undefined; }
}
/** Contracts by chance, of three states: one is refused just when `viz check` proves nothing on a port with it, in its words */
function closed(B: Binding): string | null {
  const pick = numbers(7), states = ["Ready", "Mid", "End"], to = (): string => states[pick(3)]!, f = new Folder(B), kinds = new Map<string, number>();
  f.start({ create, components: { shop: { service: shop, logs: { out: "orders" } } } });
  for (let i = 0; i < 1500; i++) {
    // (the log speaks mostly at the start, and seldom twice: else it is no contract of a port with a log)
    const lines = [`Ready ? Entry -> ${states[1 + pick(2)]}`, ...states.flatMap((s) => ["? Late", "! Ack", "! Nack", "! Seen", "? Entry"].flatMap((e, k) => (pick(e.startsWith("?") !== (s === "Ready") ? 6 : 2) || (s === "Ready" && k === 4) ? [] : [`${s} ${e} -> ${e.startsWith("?") ? states[1 + pick(2)] : to()}`])))];
    if (!pick(4)) lines.push(`Mid after 5s ! Seen -> ${to()}`);
    const s = serviceOf(lines), port = s?.portByName.get("jobs");
    if (!s || !port) continue;
    const why = clientGoesOn(port), e = refusedBy(() => B.bind({ create, components: { mail: { service: s, logs: { jobs: "orders" } } } }, f.has(), f.draw)), is = e === null ? null : e.coded?.values?.why, kind = why?.slice(0, 20) ?? "closed";
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    if (is !== why) return `${lines.join("; ")}: ${why ? `'viz check' proves nothing (${why})` : "it is closed"}, and the binding says ${JSON.stringify(is)}`;
    if (e && !/Write '|End the conversation there: '|Take it out/.test(e.message)) return `${lines.join("; ")}: the refusal does not say what to change: ${e.message}`;
  }
  return kinds.size === 4 && Math.min(...kinds.values()) > 9 ? null : `too few contracts: ${[...kinds].map(([k, x]) => `${x} of "${k}"`).join(", ")}`;
}

// ---------------------------------------------------------------- types

interface Kind { types: string[]; values: Json[]; sent: boolean }
const days = (l: string[]) => l.flatMap((d) => ["", "T00:00", "T01:00", "T12:00", "T13:00", "T23:00"].map((t) => d + t));
const ranges = (lo: number, hi: number): string[] => { const out: string[] = []; for (let a = lo; a <= hi; a++) for (let b = a; b <= hi; b++) out.push(`int[${a}..${b}]`); return out; };
const DATES = ["1d in @2027-01-01 .. @2027-01-03 zone +00:00", "1d in @2027-01-02 .. @2027-01-03 zone +00:00", "1d in @2027-01-02 .. @2027-01-02 zone +00:00", "12h in @2027-01-01 .. @2027-01-03 zone +00:00", "1h in @2027-01-01 .. @2027-01-03T23:00 zone +00:00", "1h in @2027-01-01T01:00 .. @2027-01-02T12:00 zone +00:00", "12h in @2027-01-01T12:00 .. @2027-01-01T12:00 zone +00:00",
  "2d in @2027-01-01 .. @2027-01-03 zone +00:00", "1d in @2027-01-03 .. @2027-01-03 zone +00:00", "1d in @2027-01-01 .. @2027-01-03 zone -03:00", "1d in @2027-01-01 .. @2027-01-03 zone Europe/Paris", "1h in @2027-01-01 .. @2027-01-03T23:00 zone Europe/Paris", "1h in @2027-01-01 .. @2027-01-03T23:00 zone Europe/Rome"];
const DECLS = `type D1 = duration { 1s }\ntype D2 = duration { 1s, 5s }\ntype D3 = duration { 5s, 1s, 1min }\ntype D4 = duration { 1min }\ntype Other = opaque\ntype Price = ordered\ntype Height = timeline back 6 max 2\ntype Slot = timeline\n${DATES.map((d, i) => `type Z${i} = date ${d}`).join("\n")}`;
const KINDS: Record<string, Kind> = {
  bool: { types: ["bool"], values: [true, false, 0, "true"], sent: true },
  int: { types: ranges(-1, 3), values: [-2, -1, 0, 1, 2, 3, 4, "1", 0.5], sent: true },
  enum: { types: ["enum { A }", "enum { B }", "enum { C }", "enum { A, B }", "enum { B, A }", "enum { A, C }", "enum { B, C }", "enum { A, B, C }"], values: ["A", "B", "C", "D", "#A"], sent: true },
  duration: { types: ["D1", "D2", "D3", "D4"], values: [1000, 5000, 60_000, 2000, "1s"], sent: true },
  opaque: { types: ["Body", "Other", "Key"], values: ["#", "#a", "a", "#\u00e9", 5, "#\ud800"], sent: true },
  ordered: { types: ["Price"], values: [1, -0.5, "12.50", "1e3", 1e21, "9007199254740993", "#a", -0], sent: true },
  date: { types: [...DATES.map((_, i) => `Z${i}`), "Z0[0..1]", "Z4[-3..30]"], values: [...days(["2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04"]), "2027-01-01T00:30", "yesterday", 0], sent: true },
  time: { types: ["time[0ms..5s]", "time[1s..2s]"], values: [0, -5, 2 ** 53 - 1, 2 ** 53, "0"], sent: false },
  timeline: { types: ["Height[1..5]", "Height[0..9]", "Slot[1..5]"], values: [0, 7, -7, 2 ** 53 - 1, 2 ** 53, "7"], sent: false },
};
const ONCE = new Map<string, RService>();
/** a service that reads, or that appends, messages with one field of this type */
function fieldOf(type: string, way: "reads" | "appends"): RService {
  const k = `${way} ${type}`, had = ONCE.get(k), more = { contracts: "", ports: "  tz 2026f\n  time { timer lag 50ms }" };
  if (had) return had;
  const s = way === "reads" ? service({ jobs: { msgs: [`Entry(f: ${type})`], gaps: true, ...(type.includes("[") && !type.startsWith("int") && { protocol: "    Ready ? Entry -> Working\n    Ready ? Truncated -> Working\n    Working ! Ack -> Done" }) } }, {}, DECLS, more) : service({}, { out: { msgs: [`Entry(f: ${type})`] } }, DECLS, more);
  ONCE.set(k, s);
  return s;
}
/** what a value does not say by itself: of a date the clock that it is counted on, and of a value of a timeline which one it is */
const clockOf = (t: unknown): string => { const { off, zone, k, name } = t as { off?: number; zone?: { name: string }; k: string; name: string }; return k === "date" ? zone?.name ?? String(off) : k === "timeline" ? name : ""; };
function types(B: Binding): string | null {
  const all = Object.entries(KINDS).flatMap(([name, kind]) => kind.types.map((type) => ({ name, kind, type }))), typeIn = (s: RService, p: string) => s.portByName.get(p)!.contract.messages.get("Entry")!.fields[0]!.type;
  for (const a of all) {
    const f = new Folder(B), first = fieldOf(a.type, "reads"), of = typeIn(first, "jobs");
    f.start({ create, components: { first: { service: first, logs: { jobs: "l" } } } });
    const T = typeOf(f.log("l")), has = (v: Json) => B.recordFrom(T, "Entry", "#k", { f: v });
    if (/"(win|lo|hi|table|sha256)"/.test(JSON.stringify(T)) && a.name !== "int") return `a log of ${a.type} has on record what is not of its values: ${JSON.stringify(T)}`;
    // what the log takes of the values of its kind: those of the type, each in one form
    const kept = a.kind.values.flatMap((v) => { const r = has(v); return "refused" in r ? [] : [{ v, is: B.fieldsOf(T, r.body).fields.f!, body: r.body }]; });
    for (const v of a.kind.values) if (("refused" in has(v)) !== (refusalOf(of, v, "f") !== null || v === "#\ud800")) return `a log of ${a.type}: ${JSON.stringify(v)} is ${"refused" in has(v) ? "refused" : "taken"}`;
    for (const k of kept) if (JSON.stringify(has(k.is)) !== JSON.stringify(has(k.v))) return `a log of ${a.type}: ${JSON.stringify(k.v)} is read as ${JSON.stringify(k.is)}, and that is another record`;
    if (a.name === "date") for (const d of kept) { const other = kept.find((k) => k.v === `${d.v as string}T00:00`); if (other && JSON.stringify(other.body) !== JSON.stringify(d.body)) return `a log of ${a.type}: ${JSON.stringify(d.v)} and ${JSON.stringify(other.v)} are two records`; }
    for (const b of all) {
      const reader = fieldOf(b.type, "reads"), its = typeIn(reader, "jobs"), same = a.name === b.name && clockOf(of) === clockOf(its);
      const reads = refusedBy(() => B.bind({ create, components: { first: { service: first, logs: { jobs: "l" } }, second: { service: reader, logs: { jobs: "l" } } } }, f.has(), f.draw)), can = same && kept.every(({ is }) => refusalOf(its, is, "f") === null);
      if (codeOf(reads) !== (can ? "bound" : "runtime.log_type")) return `a log of ${a.type}, and a reader of ${b.type}: ${codeOf(reads)}, and ${can ? "each value is one of its" : "not each value is one of its"}`;
      if (!b.kind.sent || b.type.includes("[") && b.name === "date") continue;
      const sent = b.kind.values.filter((v) => refusalOf(its, v, "f") === null && v !== "#\ud800"), fits = same && sent.every((v) => !("refused" in has(v)));
      const appends = refusedBy(() => B.bind({ create, components: { second: { service: fieldOf(b.type, "appends"), logs: { out: "l" } } } }, f.has(), f.draw));
      if (codeOf(appends) !== (fits ? "bound" : "runtime.log_type")) return `a log of ${a.type}, and one that appends ${b.type}: ${codeOf(appends)}, and ${fits ? "each value is one of the log" : "not each value is one of the log"}`;
      if (fits) for (const v of sent) { const r = has(v) as { body: Json }; if (JSON.stringify(B.bodyOf(T, "Entry", ["f"], [v])) !== JSON.stringify(r.body)) return `a log of ${a.type}: ${JSON.stringify(v)} of a component and of a client are two records`; }
    }
  }
  return fields(B) ?? widest(B) ?? outside(B);
}
/** the fields of a message in another order, and under other names */
function fields(B: Binding): string | null {
  const f = new Folder(B), P = (m: string): RService => service({ jobs: { msgs: [m] } }), A = (m: string): RService => service({}, { out: { msgs: [m] } });
  f.start({ create, components: { one: { service: P("Entry(a: int[0..3], b: bool)"), logs: { jobs: "l" } } } });
  const T = typeOf(f.log("l")), to = (s: RService, port: string) => codeOf(refusedBy(() => B.bind({ create, components: { two: { service: s, logs: { [port]: "l" } } } }, f.has(), f.draw)));
  for (const [m, want] of [["Entry(b: bool, a: int[0..3])", "bound"], ["Entry(a: int[0..3])", "runtime.log_type"], ["Entry(a: int[0..3], b: bool, c: bool)", "runtime.log_type"], ["Entry(a: int[0..3], c: bool)", "runtime.log_type"], ["Entry(a: bool, b: int[0..3])", "runtime.log_type"]] as const) {
    if (to(P(m), "jobs") !== want || to(A(m), "out") !== want) return `a log of Entry(a: int[0..3], b: bool), and ${m}: read ${to(P(m), "jobs")}, appended ${to(A(m), "out")}, and not ${want}`;
  }
  const body = B.bodyOf(T, "Entry", ["b", "a"], [true, 2]), is = B.fieldsOf(T, body);
  return JSON.stringify([body, is]) === JSON.stringify([["Entry", 2, true], { message: "Entry", fields: { a: 2, b: true } }]) ? null : `fields in another order: ${JSON.stringify([body, is])}`;
}
/** what a new log takes: of those that append the widest form, and of those that read the narrowest, whoever is named first; and the messages that all have */
function widest(B: Binding): string | null {
  const A = (m: string[]): Bindable => ({ service: service({}, { out: { msgs: m } }), logs: { out: "l" } }), R = (m: string[]): Bindable => ({ service: service({ jobs: { msgs: m } }), logs: { jobs: "l" } }), three = "Entry(n: int[0..3])", five = "Entry(n: int[0..5])";
  const CASES: [Record<string, Bindable>, string[] | undefined, [string, number][]][] = [[{ a: A([three]), b: A([five]) }, undefined, [["Entry", 5]]], [{ a: A([five]), b: A([three]) }, undefined, [["Entry", 5]]], [{ a: R([three]), b: R([five]) }, undefined, [["Entry", 3]]], [{ a: R([five]), b: R([three]) }, undefined, [["Entry", 3]]], [{ a: A([three]), b: R([five]) }, undefined, [["Entry", 3]]], [{ a: R([five, "More(n: int[0..1])"]), b: R(["More(n: int[0..1])", three]) }, undefined, [["Entry", 3], ["More", 1]]], [{ a: R([five, "More(n: int[0..1])"]), b: R([three]) }, undefined, [["Entry", 3]]],
    [{ a: A([three]), b: R([five, "More(n: int[0..1])"]) }, undefined, [["Entry", 3]]], [{ a: A([three]), b: R([five, "More(n: int[0..1])"]) }, ["Entry", "More"], [["Entry", 3], ["More", 1]]], [{ a: A([three]), b: A(["More(n: int[0..1])"]) }, undefined, [["Entry", 3], ["More", 1]]]];
  for (const [i, [components, takes, want]] of CASES.entries()) { const f = new Folder(B), e = refusedBy(() => f.start({ create, components, ...(takes && { logs: { l: { takes } } }) })), is = e ?? typeOf(f.log("l")).messages.map((m) => [m.name, (m.fields[0]!.type as { hi: number }).hi]); if (JSON.stringify(is) !== JSON.stringify(want)) return `a new log, case ${i}: it takes ${e?.message ?? JSON.stringify(is)}, and not ${JSON.stringify(want)}`; }
  return null;
}
/** what comes from outside, and is no message of the log */
function outside(B: Binding): string | null {
  const T: LogType = { form: 1, text: 10, messages: [{ name: "Entry", fields: [{ name: "b", type: { k: "opaque", name: "Body" } }] }] }, KEY = `#${"k".repeat(256)}`;
  const CALLS: [string, unknown, unknown, RegExp | null][] = [["Entry", "#k", { b: "#1234567" }, null], ["Entry", "#k", { b: "#12345678" }, /11 bytes, and there is room for 10/], ["Entry", "#k", { b: "#\u00e9\u00e9\u00e9\u00e9" }, /11 bytes/], ["Entry", "#k", { b: "#\n\n\n\n" }, /11 bytes/],
    ["Entry", KEY, { b: "#" }, null], ["Entry", `${KEY}k`, { b: "#" }, /'key' has a text of 260 bytes/], ["Entry", "k", { b: "#" }, /'key'/], ["Entry", undefined, { b: "#" }, /'key'/], ["Entry", "#\udc00", { b: "#" }, /surrogate/], ["Entry", "#k", { b: "#\udc00\ud800" }, /surrogate/], ["Entry", "#\ud83d\udca1", { b: "#" }, null],
    ["Entri", "#k", { b: "#" }, /takes Entry\(b: Body\), and no Entri/], ["Truncated", "#k", {}, /only the log itself says Truncated/], ["Entry", "#k", {}, /'b' of Entry is missing/], ["Entry", "#k", { b: "#", c: 1 }, /no field 'c'/], ["Entry", "#k", null, /an object/], ["Entry", "#k", Object.create({ b: "#" }), /'b' of Entry is missing/]];
  for (const [m, key, its, want] of CALLS) { const r = B.recordFrom(T, m, key, its as never); if ("refused" in r ? !want?.test(r.refused) : want) return `${m} ${JSON.stringify(key)?.slice(0, 20)} ${JSON.stringify(its)}: ${"refused" in r ? r.refused : "taken"}, and not ${want ? String(want) : "taken"}`; }
  return null;
}

// ---------------------------------------------------------------- sizes

/** a text of `n` bytes as JSON has it */
const textOf = (n: number): string => `#${"x".repeat(n - 3)}`;
function sizes(B: Binding): string | null {
  const T = "type Name = opaque\ntype Price = ordered", CAPS = [3, 258, 259, 260, 700], KEY = 259, LONG = textOf(KEY);
  // a program that reads and appends: what it is given, what it appends, and the longest text that each part of that can have, when the longest of the first log is `a`
  const PASS: { in_: string; also?: string; out: string; key: (a: number) => number; fields: (a: number) => Record<string, Json>; cap: string; most: (b: number) => number | undefined }[] = [
    { in_: "Entry(b: Body)", out: "Note(b: Body)", key: () => KEY, fields: (a) => ({ b: textOf(a) }), cap: "Body", most: (b) => b },
    { in_: "Entry(b: Body)", out: "Note(b: Key)", key: () => KEY, fields: () => ({ b: LONG }), cap: "Key", most: (b) => Math.min(b, KEY) },
    { in_: "Entry(b: Key)", out: "Note(b: Key)", key: (a) => Math.max(a, KEY), fields: (a) => ({ b: textOf(Math.max(a, KEY)) }), cap: "Key", most: (b) => Math.min(b, KEY) },
    { in_: "Entry(b: Name)", out: "Note(b: Body, c: Name)", key: () => KEY, fields: (a) => ({ b: "#", c: textOf(a) }), cap: "Name", most: (b) => b },
    { in_: "Entry(b: Key)", out: "Note(n: int[0..3])", key: (a) => Math.max(a, KEY), fields: () => ({ n: 3 }), cap: "Key", most: () => KEY },
    { in_: "Entry(b: Price)", out: "Note(b: Price)", key: () => KEY, fields: (a) => ({ b: "9".repeat(a - 2) }), cap: "Price", most: (b) => b },
    // (the log has no `More`, which the contract could take)
    { in_: "Entry(n: bool)", also: "More(b: Body)", out: "Note(b: Body)", key: () => KEY, fields: () => ({ b: "#" }), cap: "Body", most: (b) => b },
    { in_: "Entry(b: Price)", out: "Note(b: Body)", key: () => KEY, fields: () => ({ b: "#" }), cap: "Price", most: () => undefined },
  ];
  for (const { in_, also, out, key, fields: F, cap, most } of PASS) for (const a of CAPS) for (const b of CAPS) {
    const c = service({ jobs: { msgs: [in_, ...(also ? [also] : [])], gaps: true } }, { out: { msgs: [out] } }, T), f = new Folder(B), asks: Asks = { create, components: { c: { service: c, logs: { jobs: "a", out: "b" } } }, logs: { a: { largest: a, takes: ["Entry"] }, b: { largest: b } } }, e = refusedBy(() => f.start(asks)), g = new Folder(B);
    g.start({ create, components: { c: { service: service({}, { out: { msgs: [out] } }, T), logs: { out: "b" } } }, logs: { b: { largest: b } } });
    const fits = !("refused" in B.recordFrom(typeOf(g.log("b")), "Note", textOf(key(a)), F(a)));
    if (codeOf(e) !== (fits ? "bound" : "runtime.log_too_small")) return `${in_} of up to ${a} bytes to ${out} of up to ${b}: ${codeOf(e)}, and ${fits ? "the longest is a record" : "the longest is none"}`;
    // and what comes in by other ways: as long as the least place that it can come to
    const has = e ? undefined : B.bind({ ...asks, create: false }, f.has()).bound.get("c")!.texts.get(cap);
    if (!e && has !== most(b)) return `${in_} to ${out} of up to ${b}: a text of ${cap} is to have at most ${has} bytes, and not ${most(b)}`;
  }
  return room(B) ?? largest(B);
}
/** the room that a step needs, by the rule of the log that makes it */
function room(B: Binding): string | null {
  for (const most of [1, 2, 3]) for (const msgs of [["Entry(b: Body)"], ["Entry(b: Body, c: Body)", "Other"], ["Entry(n: int[-100..7], e: enum { Abc, D }, b: bool, t: Long, d: Day)"], ["Other"]]) for (const two of [false, true]) {
    const s = service({}, { out: { msgs, most }, ...(two && { more: { msgs: ["Other"], most: 1 } }) }, "type Long = duration { 1s, 100d }\ntype Day = date 1h in @2027-01-01 .. @2027-01-31 zone +00:00", { contracts: "", ports: "  time { timer lag 50ms }" }), text = 40;
    const ask = (bytes: number): Asks => ({ create, components: { c: { service: s, logs: { out: "l", ...(two && { more: "l" }) } } }, logs: { l: { largest: text, room: { bytes, policy: "oldest" } } } });
    const f = new Folder(B);
    f.start(ask(1_000_000));
    const T = typeOf(f.log("l")), V: Record<string, Json> = { b: msgs[0]!.includes("bool") ? false : textOf(text), c: textOf(text), n: -100, e: "Abc", t: 8_640_000_000, d: "2027-01-31T00:00" };
    const rec = (m: string) => { const t = T.messages.find((x) => x.name === m)!, r = B.recordFrom(T, m, textOf(259), Object.fromEntries(t.fields.map((x) => [x.name, V[x.name]]))); if ("refused" in r) throw new Error(r.refused); return { log: "l", ...r, size: sizeOf(r.key, r.body), time: 0 }; };
    const biggest = msgs.map((m) => rec(m.split("(")[0]!)).sort((x, y) => y.size - x.size)[0]!, all = [...Array.from({ length: most }, () => biggest), ...(two ? [rec("Other")] : [])], needs = all.reduce((n, r) => n + r.size, 0);
    for (const bytes of [needs - 1, needs]) {
      const log = { ...f.log("l"), pieces: f.log("l").pieces, groups: [], layouts: f.log("l").layouts, limits: { largest: needs, room: { bytes, policy: "oldest" as const } } } as unknown as Log, can = !("large" in step(new Map([["l", log]]), { rows: [], appends: all })), e = refusedBy(() => new Folder(B).start(ask(bytes)));
      if (codeOf(e) !== (can ? "bound" : "runtime.log_too_small")) return `${most} of ${msgs.join(", ")}${two ? " and another port" : ""} in ${bytes} bytes: ${codeOf(e)}, and the rule ${can ? "gives the step a place" : "never gives it one"}`;
      if (e && e.coded!.values!.needs !== needs) return `${most} of ${msgs.join(", ")}: ${String(e.coded!.values!.needs)} bytes are asked for, and ${needs} are enough`;
    }
  }
  return null;
}
/** the largest record of a log is what its limit says, for each kind of value */
function largest(B: Binding): string | null {
  for (const [name, kind] of Object.entries(KINDS)) for (const type of kind.types) {
    const f = new Folder(B);
    f.start({ create, components: { c: { service: fieldOf(type, "reads"), logs: { jobs: "l" } } }, logs: { l: { largest: 30 } } });
    const more: Json[] = name === "opaque" ? [textOf(30)] : name === "ordered" ? ["9".repeat(28)] : name === "time" || name === "timeline" ? [-(2 ** 53 - 1)] : [];
    const all = [...kind.values, ...more].flatMap((v) => { const r = B.recordFrom(typeOf(f.log("l")), "Entry", textOf(259), { f: v }); return "refused" in r ? [] : [sizeOf(r.key, r.body)]; }), most = Math.max(...all);
    if (most !== f.log("l").limits.largest) return `the largest record of a log of ${type} has ${most} bytes, and its limit is ${f.log("l").limits.largest}`;
  }
  return null;
}

// ---------------------------------------------------------------- circles

function circles(B: Binding): string | null {
  const P: AtLog = { msgs: ["Entry(b: Body)"], gaps: true }, made = new Map<number, RService>();
  const of = (bits: number): RService => { let s = made.get(bits); if (!s) made.set(bits, (s = service({ ...(bits & 1 && { in0: P }), ...(bits & 2 && { in1: P }) }, { ...(bits & 4 && { out0: { msgs: P.msgs } }), ...(bits & 8 && { out1: { msgs: P.msgs } }) }, "", { contracts: "contract Echo { message Ping message Pong protocol { initial I I ? Ping -> W W ! Pong -> I } }", ports: "  provides cli: Echo" }))); return s; };
  const logsOf = (bits: number): Record<string, string> => Object.fromEntries(["in0", "in1", "out0", "out1"].flatMap((p, i) => (bits & (1 << i) ? [[p, `l${i % 2}`]] : [])));
  const nodes = ["c0", "c1", "log l0", "log l1"];
  for (let policies = 0; policies < 4; policies++) {
    const refuses = [policies & 1, policies & 2], f = new Folder(B), logs = Object.fromEntries([0, 1].map((l): [string, LogOptions] => [`l${l}`, { largest: 300, room: { bytes: 2000, policy: refuses[l] ? "refuse" : "oldest" } }]));
    // (so that both logs are there, whoever is bound)
    f.start({ create, components: { first: { service: of(12), logs: logsOf(12) } }, logs });
    for (let x = 0; x < 32; x++) for (let y = 0; y < 32; y++) {
      const C = [x, y], edges = new Set<string>();
      C.forEach((b, i) => { for (const l of [0, 1]) if (refuses[l]) { if (b & (4 << l)) edges.add(`c${i}>log l${l}`); if (b & (1 << l)) edges.add(`log l${l}>c${i}`); } if (b & 16) edges.add(`c${i}>c${1 - i}`); });
      // the length of the shortest way back, by the definition: one more edge at a time
      let back = 0;
      const far = new Map<string, number>();
      for (let reach = new Set(edges), n = 1; n <= 4; n++) { for (const w of reach) if (!far.has(w)) far.set(w, n); if (!back && nodes.some((v) => reach.has(`${v}>${v}`))) back = n; reach = new Set([...reach].flatMap((r) => { const [a, m] = r.split(">") as [string, string]; return [...edges].filter((e) => e.startsWith(`${m}>`)).map((e) => `${a}>${e.slice(m.length + 1)}`); })); }
      const e = refusedBy(() => B.bind({ create, components: Object.fromEntries(C.map((b, i): [string, Bindable] => [`c${i}`, { service: of(b & 15), logs: logsOf(b & 15), ...(b & 16 && { calls: { ask: `c${1 - i}` } }) }])), logs }, f.has(), f.draw));
      if (codeOf(e) !== (back ? "runtime.log_circle" : "bound")) return `${JSON.stringify(C)} with the policies ${policies}: ${codeOf(e)}, and the ways are ${[...edges].join(" ")}`;
      // the same asked of a plan, for calls that are known later; and of the call of one component alone, whether a way back begins with it. (A port can have more than one that may answer it)
      const plain: { plan?: ReturnType<Binding["bind"]> } = {};
      refusedBy(() => { plain.plan = B.bind({ create, components: Object.fromEntries(C.map((b, i): [string, Bindable] => [`c${i}`, { service: of(b & 15), logs: logsOf(b & 15) }])), logs }, f.has(), f.draw); });
      if (plain.plan) {
        const calls = Object.fromEntries(C.map((b, i) => [`c${i}`, b & 16 ? { ask: ["nobody", `c${1 - i}`] } : undefined])), all = plain.plan.circle(calls);
        if (all?.message !== e?.message) return `${JSON.stringify(C)} with the policies ${policies}: bound with its calls it is ${codeOf(e)}, and a plan says of the same calls ${all?.message}`;
        for (const i of [0, 1]) {
          const own = C[i]! & 16 ? far.get(`c${1 - i}>c${i}`) : undefined, its = plain.plan.circle(calls, [`c${i}`, "ask"])?.coded!.values!.path as string[] | undefined;
          if ((its?.length ?? 0) !== (own === undefined ? 0 : own + 2) || (its && (its[0] !== `c${i}` || its[1] !== `c${1 - i}` || its.at(-1) !== `c${i}`))) return `${JSON.stringify(C)} with the policies ${policies}: a way back that begins with the call of c${i} is ${its?.join(" > ")}, and the shortest one has ${own} steps after it`;
        }
      }
      if (!e) continue;
      const way = e.coded!.values!.path as string[];
      if (way[0] !== way.at(-1) || way.length !== back + 1 || way.slice(1).some((n, i) => !edges.has(`${way[i]}>${n}`))) return `${JSON.stringify(C)} with the policies ${policies}: the way ${way.join(" > ")} is none of the shortest (${back}) of ${[...edges].join(" ")}`;
    }
  }
  return null;
}

// ---------------------------------------------------------------- limits

function limits(B: Binding): string | null {
  const seen = { refused: 0, told: 0, lost: 0, none: 0 };
  for (let seed = 1; seed <= 400; seed++) {
    const r = numbers(seed), f = new Folder(B), draw = (): LogOptions => { const k = r(4); return { largest: 300, ...(k & 1 && { age: 1000 * (1 + r(12)) }), ...(k & 2 && { room: { bytes: 900 + 300 * r(12), policy: r(4) ? "oldest" : "refuse" } }) }; };
    const components: Record<string, Bindable> = Object.fromEntries(Array.from({ length: r(3) }, (_, i) => [`m${i}`, { service: told, logs: { jobs: "l" } }])), first = draw(), then = r(8) ? draw() : first;
    components.shop = { service: shop, logs: { out: "l" } };
    f.start({ create, components, logs: { l: first } });
    for (let i = r(12); i >= 0; i--) { f.now += 1000 * r(3); f.append("l", "Entry", `#k${r(3)}`, { b: textOf(5 + r(290)) }); }
    const log = (): Log => f.log("l"), all = [...log().pieces[0]!.records];
    for (const g of log().groups) { // some of it is done: all below a floor, and some of a key above it
      const to = r(all.length + 1), changes: Change[] = [{ do: "floor", group: g.id, piece: 0, to: to < all.length ? all[to]!.at[3] : log().pieces[0]!.end }], e = all[to + 1 + r(3)];
      if (e) changes.push({ do: "row", group: g.id, key: e.key, row: { c: e.at } });
      f.frame("l", changes);
    }
    f.now += 1000 * r(4);
    // what the rules then take away: by age at once; for room as much as is over
    const view = (l: Limits): Log => ({ name: "l", id: log().id, life: 0, layouts: log().layouts, pieces: log().pieces, limits: l, groups: log().groups, past: [], seen: 0 });
    const gone = (l: Limits): number => { const byAge = retain(view(l), f.now, f.has().closings, Infinity).filter((c) => c.do === "leave").length; let n = 0; if (l.room?.policy === "oldest") while (all.slice(n).reduce((s, e) => s + e.size, 0) > l.room.bytes) n++; return Math.max(byAge, n); };
    const open = all.map((e) => !log().groups.length || log().groups.some((g) => !done(g, e))), old = gone(log().limits), to = Math.max(old, gone({ largest: log().limits.largest, ...(then.age && { age: then.age }), ...(then.room && { room: then.room }) }));
    const rest = open.slice(old).filter((x) => x).length, lost = open.slice(old, to).filter((x) => x).length, much = lost * 2 > rest, same = JSON.stringify([first.age, first.room]) === JSON.stringify([then.age, then.room]);
    const e = refusedBy(() => B.bind({ components, logs: { l: then } }, f.has(), f.draw)), at = `seed ${seed}: ${lost} of ${rest} would leave`;
    if (codeOf(e) !== (much ? "runtime.log_limits" : "bound")) return `${at}, and it is ${codeOf(e)}`;
    if (e && e.coded!.values!.loses !== lost) return `${at}, and the error says ${String(e.coded!.values!.loses)}`;
    if (e && codeOf(refusedBy(() => B.bind({ components, logs: { l: { ...then, loses: lost - 1 } } }, f.has(), f.draw))) !== "runtime.log_limits") return `${at}, and it is bound when the host says ${lost - 1}`;
    const plan = B.bind({ components, logs: { l: { ...then, loses: lost } } }, f.has(), f.draw), notice = plan.notices.find((n) => n.startsWith("log_limits")) ?? "";
    if (same ? notice || plan.frames.length : !notice) return `${at}: ${same ? "nothing is changed" : "the limits are changed"}, and the host is told: ${notice}`;
    if (!same && !(to > old ? new RegExp(`${to - old} records? leaves? by it, ${lost} of them not done`).test(notice) : /No record leaves/.test(notice))) return `${at}, ${to - old} records in all, and the host is told: ${notice}`;
    for (const x of plan.frames) f.frame(x.log, x.changes);
    if (JSON.stringify([log().limits.age, log().limits.room]) !== JSON.stringify([then.age, then.room])) return `seed ${seed}: the limits are ${JSON.stringify(log().limits)}`;
    if (B.bind({ components }, f.has(), f.draw).frames.length) return `seed ${seed}: the host says nothing of the log, and it is changed`;
    seen[much ? "refused" : same ? "none" : lost ? "lost" : "told"]++;
  }
  return Object.values(seen).some((n) => n < 20) ? `too few of a kind: ${JSON.stringify(seen)}` : notices(B);
}

/** what the host is told of a start: what it made, whom it does not serve, what was restored */
function notices(B: Binding): string | null {
  const f = new Folder(B), shops = { shop: { service: shop, logs: { out: "a" } }, mail: { service: mail, logs: { jobs: "a" } } }, more = { ...shops, audit: { service: told, logs: { jobs: "b" } } };
  const RUNS: [Asks, RegExp[]][] = [[{ create, components: shops, logs: { a: { largest: 300, room: { bytes: 5000, policy: "refuse" } } } }, [/^made: the folder "data", the log a, the component shop and the component mail\./]], [{ create, components: shops }, []], [{ create, components: more }, [/^made: the log b and the component audit\./]],
    [{ components: { mail: shops.mail }, restored: true }, [/^restored: the logs a and b have another identity/, /^log_unserved: the group audit\.jobs of the log b .* stays for it\. If/]], [{ components: { shop: shops.shop, audit: more.audit } }, [/^log_unserved: the group mail\.jobs of the log a .*takes the room of the log.*service\.remove\("mail"\)/]]];
  for (const [i, [asks, want]] of RUNS.entries()) { const { notices: n } = f.start(asks); if (n.length !== want.length || want.some((w, k) => !w.test(n[k]!))) return `start ${i}: the host is told ${JSON.stringify(n)}, and not ${want.join(" ")}`; }
  return null;
}

// ---------------------------------------------------------------- a restore

function restore(B: Binding): string | null {
  for (let n = 1; n <= 4; n++) for (let cut = 0; cut <= n; cut++) for (const again of [false, true]) for (let cut2 = 0; cut2 <= n; cut2++) {
    const names = Array.from({ length: n }, (_, i) => `l${i}`), components = Object.fromEntries(names.map((l, i) => [`m${i}`, { service: mail, logs: { jobs: l } }])), f = new Folder(B), ids = () => names.map((l) => f.log(l).id), what = `${n} logs, cut after ${cut} frames, ${again ? "with" : "without"} the flag again, cut after ${cut2}`;
    const frames = () => B.bind({ components }, f.has()).frames.length;
    f.start({ create, components });
    f.start({ components, restored: true }); // (an older restore, which was done: its list is there still, and says nothing)
    const copy = ids();
    if (frames()) return `${what}: a restore that was done is done again`;
    f.start({ components, restored: true }, cut);
    const half = ids(), other = (l: string[]) => l.filter((x, i) => x !== copy[i]).length;
    if (other(half) !== cut) return `${what}: ${cut} frames, and ${other(half)} logs have another identity`;
    if (frames() !== (cut ? n - cut : 0)) return `${what}: ${cut ? n - cut : 0} logs are to come, and the next start makes ${frames()} frames`;
    f.start({ components, ...(again && { restored: true }) }, cut2);
    f.start({ components });
    const all = ids(), none = cut === 0 && !(again && cut2 > 0);
    if (other(all) !== (none ? 0 : n)) return `${what}: ${other(all)} logs have another identity than in the copy`;
    if (!again) for (let i = 0; i < cut; i++) if (all[i] !== half[i]) return `${what}: ${names[i]} got another identity twice`;
    if (frames()) return `${what}: it is not done`;
  }
  return null;
}

// ---------------------------------------------------------------- the groups

/** what a set of instances has read: of each port its log, where it began, and whether it is told of gaps */
interface Instances { ports: Map<string, { log: string; from: string; tells: boolean }>; gone: boolean }
function groups(B: Binding): string | null {
  const M = ["Entry(b: Body)"], S = [false, true].map((g) => { const p: AtLog = { msgs: M, ...(g && { gaps: true }) }; return new Map(["jobs", "other", "jobs other"].map((k) => [k, service(Object.fromEntries(k.split(" ").map((n) => [n, p])))])); }), seen: Record<string, number> = {};
  for (let seed = 1; seed <= 500; seed++) {
    const r = numbers(seed), f = new Folder(B), book = new Map<string, Instances>(), LOGS = ["a", "b"], had = new Map<string, { records: number; gone: number }>();
    for (let n = 0; n < 14; n++) {
      const op = r(10), at = `seed ${seed}, step ${n}`;
      if (op < 2) { const l = LOGS[r(2)]!; if (f.store.log(l)) { f.append(l, "Entry", "#k", { b: "#" }); had.get(l)!.records++; } continue; }
      if (op === 2 || op === 3) { const l = LOGS[r(2)]!, e = f.store.log(l) && [...f.log(l).pieces[0]!.records][0]; if (e && f.log(l).groups.every((g) => g.tells)) { f.frame(l, [{ do: "leave", at: e.at, why: "room" }]); had.get(l)!.gone++; } continue; }
      if (op === 4) { // its groups are removed, and the host may be killed before the last one is
        const name = `m${r(5)}`, its = f.store.logs().flatMap((l) => f.log(l).groups.filter((g) => g.component === name).map((g) => ({ l, g })));
        for (const { l, g } of its.slice(0, 1 + r(2))) f.frame(l, remove(f.log(l), g.id));
        if (its.length) book.get(name)!.gone = true;
        continue;
      }
      const components: Record<string, Bindable> = {}, asked: { c: string; p: string; log: string; from?: string; tells: boolean }[] = [];
      for (const c of ["m0", "m1", "m2", "m3", "m4"]) {
        if (r(3)) continue;
        const its = book.get(c), again = its && r(4) ? its : undefined, ports = again ? [...again.ports.keys()] : [["jobs"], ["other"], ["jobs", "other"]][r(3)]!, tells = again && r(8) ? [...again.ports.values()][0]!.tells : seed % 2 ? r(6) > 0 : !r(2), logs: Record<string, PortBinding> = {};
        for (const p of ports) { const old = again?.ports.get(p), log = old && r(6) ? old.log : LOGS[r(2)]!, from = r(3) ? undefined : (["end", "left", "beginning"] as const)[r(3)]; logs[p] = from ? { log, from } : log; asked.push({ c, p, log, tells, ...(from && { from }) }); }
        components[c] = { service: S[tells ? 1 : 0]!.get([...ports].sort().reverse().sort((a) => (a === "jobs" ? -1 : 1)).join(" "))!, logs };
      }
      // the book: may each port go on, or begin? All that is in its way
      const no = asked.map(({ c, p, log, from, tells }): string[] => {
        const its = book.get(c), old = its?.ports.get(p), l = had.get(log), others = [...(its?.ports ?? [])].filter(([q]) => q !== p).map(([, x]) => x.log);
        if (its?.gone) return ["removed"];
        const way = [...(others.includes(log) || asked.some((x) => x.c === c && x.p !== p && x.log === log) ? ["port"] : []), ...(old && old.log !== log ? ["log"] : [])];
        if (way.length) return way;
        if (old) return [...(old.tells !== tells ? ["terms"] : []), ...(from !== undefined && from !== old.from ? ["place"] : [])];
        return l?.records && !from ? ["from"] : from === "beginning" && l?.gone ? ["gone"] : [];
      }).find((x) => x.length) ?? ([...book].some(([c, its]) => components[c] && !its.gone && [...its.ports.keys()].some((p) => !asked.some((x) => x.c === c && x.p === p))) ? ["unread"] : []);
      const was = f.text(), shown = (g: Log["groups"][number]) => JSON.stringify({ ...g, rows: [...g.rows] }), kept = new Map(f.store.logs().flatMap((l) => f.log(l).groups.map((g) => [`${l} ${g.name}`, shown(g)]))), e = refusedBy(() => f.start({ create, components }));
      for (const k of no.length ? no : ["bound"]) seen[k] = (seen[k] ?? 0) + 1;
      if (codeOf(e) !== (no.length ? "runtime.log_group" : "bound") || (e && !no.includes(e.coded!.values!.why as string))) return `${at}: ${codeOf(e)} ${e?.message ?? ""}, and the book says ${no.join() || "that it goes on"}: ${JSON.stringify(asked)}`;
      if (e) { if (f.text() !== was) return `${at}: it is refused, and the folder is another`; continue; }
      for (const { c, p, log, from, tells } of asked) {
        if (!book.has(c)) book.set(c, { ports: new Map(), gone: false });
        if (!had.has(log)) had.set(log, { records: 0, gone: 0 });
        const its = book.get(c)!, g = f.log(log).groups.find((x) => x.name === `${c}.${p}`), end = f.log(log).pieces[0]!.end, fresh = !its.ports.has(p);
        if (!g || g.component !== c || g.tells !== tells) return `${at}: ${c}.${p} is bound to ${log}, and its group is ${JSON.stringify(g)}`;
        if (fresh && (g.floors[0] !== (from === "end" ? end : 0) || g.began.gone !== had.get(log)!.gone)) return `${at}: ${c}.${p} begins at ${from}, and its group is ${JSON.stringify(g)}`;
        if (fresh) its.ports.set(p, { log, from: from ?? "beginning", tells });
      }
      for (const l of f.store.logs()) {
        const { groups: all, past } = f.log(l);
        for (const g of all) if (past.includes(g.set) || book.get(g.component)?.gone) return `${at}: the group ${g.name} of ${l} is there, and the component was removed`;
        if (new Set(all.map((g) => g.set)).size < all.length) return `${at}: two groups of ${l} are of one set of instances`;
        for (const g of all) { const old = kept.get(`${l} ${g.name}`); if (old && old !== shown(g)) return `${at}: the group ${g.name} of ${l} was ${old}, and is another`; }
      }
    }
  }
  const [one, two] = ["1", "2"].map((s) => B.setOf(s.repeat(32), "mail"));
  if (one === two || one === B.setOf("1".repeat(32), "post") || one !== B.setOf("1".repeat(32), "mail")) return "the instances of two stores, or of two components, are one set, or those of one are two";
  const few = ["bound", "removed", "log", "port", "terms", "place", "from", "gone", "unread"].filter((k) => (seen[k] ?? 0) < 5);
  return few.length ? `too few of ${few.join()}: ${JSON.stringify(seen)}` : null;
}

// ---------------------------------------------------------------- a start that is cut

function cut(B: Binding): string | null {
  const three = { shop: { service: shop, logs: { out: "a" } }, pass: { service: pass, logs: { jobs: "a", out: "b" } }, mail: { service: mail, logs: { jobs: "b" } }, audit: { service: told, logs: { jobs: "c" } } }, some: Asks = { create, components: three, logs: { c: { takes: ["Entry"] } } };
  const more: Asks = { create, restored: true, components: { ...three, late: { service: told, logs: { jobs: { log: "a", from: "left" } } }, first: { service: told, logs: { jobs: "d" } } }, logs: { a: { age: 5_000_000 }, b: { largest: 2_000_000 }, d: { largest: 2_000_000 } } };
  const shown = (f: Folder) => JSON.stringify(f.has().logs.map((l) => [l.name, l.layouts, l.limits, l.pieces[0]!.end, l.groups.map(({ name, component, set, tells, began, floors }) => ({ name, component, set, tells, began, floors }))]));
  const to = (first: number, then: number): Folder => { const f = new Folder(B); f.start(some, first); f.start(some); f.append("a", "Entry", "#k", { b: "#" }); f.start(more, then); f.start(more); return f; };
  const whole = shown(to(Infinity, Infinity));
  for (let i = 0; i < 4; i++) for (let j = 0; j < 9; j++) { const f = to(i, j); if (shown(f) !== whole) return `cut after ${i} frames, and the next start after ${j}: ${shown(f)}, and not ${whole}`; }
  const again = B.bind({ ...more, restored: false }, to(1, 1).has());
  return again.frames.length ? `all is there, and the next start makes ${again.frames.length} frames` : null;
}

// ---------------------------------------------------------------- the gates, and the binding with one check less

const GATES: Record<string, (B: Binding) => string | null> = { refusals, closed, types, sizes, circles, limits, restore, groups, cut };
/** `what`: what is wrong with it */
interface Mutation { name: string; gate: string; what: string; from: string; to: string }
const MUTATIONS: Mutation[] = [
  { name: "log-unasked", gate: "refusals", what: "a log that the folder has not is made", from: "if (!of.has(n) && !create) throw", to: "if (false) throw" },
  { name: "unbound", gate: "refusals", what: "a port at a log without a log is let pass", from: "if (r || a) throw", to: "if (false) throw" },
  { name: "bound-for-nothing", gate: "refusals", what: "a log for a port that is at none", from: "if (!r && !a) throw", to: "if (false) throw" },
  { name: "option-later", gate: "refusals", what: "an option that is to come is an unknown one", from: "if (Object.hasOwn(LATER, k)) throw form(LATER[k]!, `${what}.${k}`);", to: "" },
  { name: "option-any", gate: "refusals", what: "an option that nobody knows is let pass", from: "throw bad(`${what} has no option '${k}'; it has ${list(names)}`);", to: "continue;" },
  { name: "truncated-unasked", gate: "refusals", what: "a log that removes, for a contract without Truncated", from: "if (removes(limits)) for (const u of its.reads)", to: "if (false) for (const u of its.reads)" },
  { name: "truncated-age-alone", gate: "refusals", what: "a log that removes the oldest is taken for one that removes nothing", from: "l.age !== undefined || l.room?.policy === \"oldest\"", to: "l.age !== undefined" },
  { name: "append-name-any", gate: "refusals", what: "a message that the log does not have is appended", from: "t ? apart(m, t) : \"the log does not take it\"", to: "t ? apart(m, t) : null" },
  { name: "read-name-any", gate: "refusals", what: "a message of the log that the contract does not have", from: "m ? apart(t, m) : \"it has no such message\"", to: "m ? apart(t, m) : null" },
  { name: "closed-unasked", gate: "refusals", what: "a contract that goes on is let pass", from: "if (open) throw misfit(", to: "if (false) throw misfit(" },
  { name: "closed-client", gate: "closed", what: "the client speaks in the middle", from: "if (ev[0] === \"?\" && from !== start) {", to: "if (false) {" },
  { name: "closed-first", gate: "closed", what: "the component speaks first", from: "if (ev[0] === \"!\" && from === start) return", to: "if (false) return" },
  { name: "closed-ack", gate: "closed", what: "a conversation goes on after its Ack", from: "if (ev === \"!Ack\" && to !== start && !isFinal(c, to)) {", to: "if (false) {" },
  { name: "closed-end", gate: "closed", what: "an end is taken for a state in which it goes on", from: " && !isFinal(c, to)) {", to: ") {" },
  { name: "retry-unheard", gate: "refusals", what: "the host's own retryDelay is not heard", from: "again: b.retryDelay ?? RETRY", to: "again: RETRY" },
  { name: "stalled-unheard", gate: "refusals", what: "the host's own stalledAfter is not heard", from: "times: b.stalledAfter ?? STALLED", to: "times: STALLED" },
  { name: "lag-of-age", gate: "refusals", what: "the lag of a log with a short age is an hour", from: "age === undefined ? LAG : Math.max(1, Math.min(LAG, Math.floor(age * 0.8)))", to: "LAG" },
  { name: "new-nobody", gate: "refusals", what: "a new log that nobody is at", from: "if (!its.reads.length && !its.appends.length) throw", to: "if (false) throw" },
  { name: "new-truncated", gate: "refusals", what: "a log takes Truncated from others", from: "if (n === TRUNCATED) throw", to: "if (false) throw" },
  { name: "new-wide", gate: "types", what: "of two that append, the first one says what the log takes", from: "wide ? apart(y, x) : apart(x, y)", to: "wide ? null : apart(x, y)" },
  { name: "new-narrow", gate: "types", what: "of two that read, the widest says what the log takes", from: "wide ? apart(y, x) : apart(x, y)", to: "apart(y, x)" },
  { name: "new-first-reader", gate: "types", what: "a new log takes what its first reader takes, also when another one does not", from: ".filter((n) => sent.length || read.every((l) => l.some((m) => m.name === n)))", to: "" },
  { name: "new-takes-unheard", gate: "types", what: "the messages that the host names for a new log are not heard", from: "const names = o.takes ?? [", to: "const names = [" },
  { name: "growth", gate: "refusals", what: "a log takes a message more", from: "if (more !== undefined) throw form(", to: "if (false) throw form(" },
  { name: "type-less", gate: "refusals", what: "a log takes a message less", from: "if (less) throw refused(", to: "if (false) throw refused(" },
  { name: "text-less", gate: "refusals", what: "the longest text becomes less", from: "if (o?.largest !== undefined && o.largest < was.text) throw", to: "if (false) throw" },
  { name: "kind-any", gate: "types", what: "a value of one kind for one of another", from: "if (a.k !== b.k) return other;", to: "" },
  { name: "int-low", gate: "types", what: "an integer below the range", from: "a.lo >= (b as typeof a).lo && ", to: "" },
  { name: "int-high", gate: "types", what: "an integer above the range", from: " && a.hi <= (b as typeof a).hi ? null", to: " ? null" },
  { name: "enum-any", gate: "types", what: "a name that an enum does not have", from: "return v === undefined ? null : `can be ${v}, which", to: "return true ? null : `can be ${v}, which" },
  { name: "duration-any", gate: "types", what: "a duration that is none of the set", from: "return v === undefined ? null : `can be ${v} ms", to: "return true ? null : `can be ${v} ms" },
  { name: "timeline-any", gate: "types", what: "a value of another timeline", from: "return a.name === (b as typeof a).name ? null : other;", to: "return null;" },
  { name: "date-offset", gate: "types", what: "a date of another offset", from: "a.off !== z.off || ", to: "" },
  { name: "date-zone", gate: "types", what: "a date of another zone", from: " || a.zone?.name !== z.zone?.name) return", to: ") return" },
  { name: "date-phase", gate: "types", what: "a date between two units, by where they begin", from: "(a.a - z.a) % z.g !== 0 || ", to: "" },
  { name: "date-unit", gate: "types", what: "a date between two units, by their length", from: " || (a.n > 1 && a.g % z.g !== 0)) return", to: ") return" },
  { name: "date-one", gate: "types", what: "the unit of a type with one date is looked at", from: "(a.n > 1 && a.g % z.g !== 0)", to: "(a.g % z.g !== 0)" },
  { name: "date-first", gate: "types", what: "a date before the first one", from: "a.a >= z.a && a.a + (a.n", to: "a.a + (a.n" },
  { name: "date-last", gate: "types", what: "a date after the last one", from: "a.a >= z.a && a.a + (a.n - 1) * a.g <= z.a + (z.n - 1) * z.g ?", to: "a.a >= z.a ?" },
  { name: "window-kept", gate: "types", what: "the window of a type is on record with the log", from: "if (t.k !== \"time\" && t.k !== \"timeline\" && t.k !== \"date\") return t;", to: "if (t) return t;" },
  { name: "field-less", gate: "types", what: "a field that the log does not have", from: "if (missing !== undefined) return", to: "if (false) return" },
  { name: "field-more", gate: "types", what: "a field that is missing", from: "if (more !== undefined) return `it has no field", to: "if (false) return `it has no field" },
  { name: "field-by-place", gate: "types", what: "the values of a component in the order of its own fields", from: "kept(f.type, values[names.indexOf(f.name)])", to: "kept(f.type, values[type.messages.find((m) => m.name === message)!.fields.indexOf(f)])" },
  { name: "date-as-sent", gate: "types", what: "a date as its sender writes it", from: "t.k === \"date\" ? format(parseUnit(v, t as unknown as DateSpec, \"\") as number, t) : ", to: "" },
  { name: "ordered-as-sent", gate: "types", what: "an ordered value as its sender writes it", from: "ordOf(v)!.slice(1)", to: "String(v)" },
  { name: "surrogate", gate: "types", what: "half of a surrogate pair", from: "if (/[\\uD800-\\uDBFF](?![\\uDC00-\\uDFFF])|(?<![\\uD800-\\uDBFF])[\\uDC00-\\uDFFF]/.test(v)) return", to: "if (false) return" },
  { name: "text-chars", gate: "types", what: "a text is counted in characters", from: "const n = bytesOf(v);", to: "const n = v.length + 2;" },
  { name: "key-longer", gate: "types", what: "a key that is no name of an instance", from: "export const KEY = MAX_INSTANCE_BYTES + 3;", to: "export const KEY = MAX_INSTANCE_BYTES + 4;" },
  { name: "outside-more", gate: "types", what: "a field from outside that the message does not have", from: "if (more !== undefined) return { refused", to: "if (false) return { refused" },
  { name: "text-to-text", gate: "sizes", what: "a text goes to a log that does not take it", from: "if (k.name !== s.name || s.most <= k.most) continue;", to: "if (k.name !== s.name || s.most <= k.most || k.as === \"largest\") continue;" },
  { name: "text-to-key", gate: "sizes", what: "a text goes to a key that is shorter", from: "if (k.name !== s.name || s.most <= k.most) continue;", to: "if (k.name !== s.name || s.most <= k.most || k.as === \"key\") continue;" },
  { name: "text-of-any-type", gate: "sizes", what: "the texts of two types are one", from: "if (k.name !== s.name || s.most", to: "if (s.most" },
  { name: "text-not-of-log", gate: "sizes", what: "a message that the log does not have counts", from: ".filter((m) => typeIn(u.log).messages.some((x) => x.name === m.name))", to: "" },
  { name: "texts-most", gate: "sizes", what: "what comes in may be as long as the widest place for it", from: "Math.min(out.get(k.name) ?? Infinity, k.most)", to: "Math.max(out.get(k.name) ?? 0, k.most)" },
  { name: "room-step", gate: "sizes", what: "room for less than a step", from: "if (needs > room.bytes) throw", to: "if (false) throw" },
  { name: "room-message", gate: "refusals", what: "room for less than a message", from: "if (largest > room.bytes) throw", to: "if (false) throw" },
  { name: "room-one-port", gate: "sizes", what: "a step is what it sends on one port", from: "(n.get(u.component) ?? 0) + stepOf(u, type)", to: "stepOf(u, type)" },
  { name: "room-one-message", gate: "sizes", what: "a step is one message", from: "return most * Math.max(", to: "return Math.max(" },
  { name: "longest-int", gate: "sizes", what: "the longest integer is the last one", from: "Math.max(bytesOf(t.lo), bytesOf(t.hi))", to: "bytesOf(t.hi)" },
  { name: "longest-bool", gate: "sizes", what: "a truth value has four bytes", from: "case \"bool\": return 5;", to: "case \"bool\": return 4;" },
  { name: "longest-instant", gate: "sizes", what: "an instant is not negative", from: "default: return bytesOf(-Number.MAX_SAFE_INTEGER);", to: "default: return bytesOf(Number.MAX_SAFE_INTEGER);" },
  { name: "circle-append", gate: "circles", what: "nobody waits for room", from: "if (refuses(u.log)) add(u.component, log(u.log)", to: "if (false) add(u.component, log(u.log)" },
  { name: "circle-answer", gate: "circles", what: "nobody waits for an answer", from: "if (names.includes(peer)) add(c, peer", to: "if (false) add(c, peer" },
  { name: "circle-oldest", gate: "circles", what: "a log that removes the oldest is waited for", from: "limits.room?.policy === \"refuse\", by), stands", to: "limits.room !== undefined, by), stands" },
  { name: "circle-by", gate: "circles", what: "a way that does not begin with this call counts for it", from: "if (w.before || !by || e.port === by[1]) {", to: "{" },
  { name: "circle-other", gate: "circles", what: "a way of another component counts for this call", from: "(by ? [by[0]] : names).flatMap(", to: "names.flatMap(" },
  { name: "circle-may", gate: "circles", what: "of those that may answer a call the first one counts alone", from: "for (const peer of [to].flat()) if", to: "for (const peer of [to].flat().slice(0, 1)) if" },
  { name: "circle-long", gate: "circles", what: "the way in the error is not the shortest", from: ".sort((x, y) => x.way.length - y.way.length)[0];", to: ".at(-1);" },
  { name: "group-removed", gate: "groups", what: "the instances of a removed group read on", from: "if (past.has(set)) throw no(", to: "if (false) throw no(" },
  { name: "group-port", gate: "groups", what: "a port goes on for another", from: "if (l === log) throw no(\"port\"", to: "if (false) throw no(\"port\"" },
  { name: "group-log", gate: "groups", what: "a port goes over to another log", from: "if (g.name === u.at) throw no(\"log\"", to: "if (false) throw no(\"log\"" },
  { name: "group-twin", gate: "groups", what: "two ports of a component read one log", from: "if (twin !== undefined) throw", to: "if (false) throw" },
  { name: "group-terms", gate: "groups", what: "a group is told of gaps or not, and the program is another", from: "if (g.tells !== tells(u.port)) throw", to: "if (false) throw" },
  { name: "group-place", gate: "groups", what: "another place than on record is not heard", from: "if (u.from !== undefined && u.from !== g.began.place) throw", to: "if (false) throw" },
  { name: "group-from", gate: "groups", what: "a late group begins where nobody said", from: "if (u.from === undefined && end > 0) throw", to: "if (false) throw" },
  { name: "group-gone", gate: "groups", what: "a late group begins at a beginning that has left", from: "if (u.from === \"beginning\" && gone > 0) throw", to: "if (false) throw" },
  { name: "group-unread", gate: "groups", what: "a group that no port reads for is left", from: "if (past.has(g.set) || ![...sets.values()].includes(g.set) || reads.some(", to: "if (true || reads.some(" },
  { name: "group-rest", gate: "groups", what: "a removal that was cut is not brought to its end", from: "if (past.has(g.set)) frames.push(", to: "if (false) frames.push(" },
  { name: "set-of-name", gate: "groups", what: "the instances of two stores are one set", from: "\"the instances of a component\", store, component]", to: "\"the instances of a component\", component]" },
  { name: "loses-unasked", gate: "limits", what: "a limit that takes most of it away is let pass", from: "if (lost * 2 > all && !(", to: "if (false && !(" },
  { name: "loses-half", gate: "limits", what: "a limit that takes away all alone is refused", from: "if (lost * 2 > all && !(", to: "if (lost >= all && !(" },
  { name: "loses-less", gate: "limits", what: "fewer are allowed to leave, and more do", from: "loses !== undefined && lost <= loses", to: "loses !== undefined" },
  { name: "loses-old", gate: "limits", what: "what leaves anyway is counted", from: "has).slice(old), lost", to: "has), lost" },
  { name: "loses-no-group", gate: "limits", what: "in a log without a group all counts as done", from: "!log.groups.length || log.groups.some(", to: "log.groups.some(" },
  { name: "loses-age", gate: "limits", what: "what leaves by age is not counted", from: "!(age !== undefined && due(", to: "!(false && due(" },
  { name: "loses-room", gate: "limits", what: "what leaves for room is not counted", from: "!(room?.policy === \"oldest\" && stay > room.bytes)", to: "!(false)" },
  { name: "limits-not-named", gate: "limits", what: "a log that the host does not name loses its limits", from: "was && !o ? was.limits : {", to: "{" },
  { name: "made-untold", gate: "limits", what: "the host is not told what a start made", from: "if (made.length) notices.unshift(", to: "if (false) notices.unshift(" },
  { name: "restore-forgotten", gate: "restore", what: "the logs that are to come are not on record", from: "...(i === 0 && rest.length && { rest })", to: "" },
  { name: "restore-old", gate: "restore", what: "a restore that was done is done again", from: "x.name === l.name && x.id === l.id", to: "x.name === l.name" },
  { name: "restore-unheard", gate: "restore", what: "a restore that was cut is left", from: "logs.some((first) => first.rest?.some(", to: "logs.some(() => [].some(" },
  { name: "cut-in-two", gate: "cut", what: "a group is registered in a frame before the one of its log's new type and limits", from: "const changes = [...(next ?? []), ...p.changes];", to: "if (next?.length) frames.push({ log: n, changes: [] }); const changes = [...(was && !next?.length ? p.changes : []), ...(next?.length || !was ? [...(next ?? []), ...p.changes] : [])].slice(0, has.components.length ? undefined : 1);" },
];

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "runtime", "log", "bind.ts"), text = fs.readFileSync(src, "utf8").replace(/\r\n/g, "\n");
/** the binding with this text, beside the other files of src as they are */
async function mutated(dir: string, name: string, its: string): Promise<Binding> {
  const file = path.join(dir, `${name}.mts`);
  fs.writeFileSync(file, its.replace(/from "(\.[^"]+)\.js"/g, (_, p: string) => `from ${JSON.stringify(pathToFileURL(path.resolve(path.dirname(src), `${p}.ts`)).href)}`));
  return await import(pathToFileURL(file).href) as Binding;
}
const t0 = Date.now();
for (const [name, gate] of Object.entries(GATES)) {
  if (only && name !== only) continue;
  const t = Date.now(), bad = gate(real);
  say(!bad, `${name}${bad ? `: ${bad}` : ""} (${Date.now() - t} ms)`);
}
if (!failures) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-log-bind-")), t = Date.now(), mine = MUTATIONS.filter((m) => !only || m.gate === only);
  let found = 0;
  try {
    for (const m of mine) {
      const n = text.split(m.from).length - 1;
      if (n !== 1) { say(false, `mutation ${m.name}: the text to replace occurs ${n} times`); continue; }
      const its = text.replace(m.from, () => m.to);
      checkNames(m.name, "bind.ts", text, its);
      const B = await mutated(dir, m.name, its), by = (FIND ? Object.keys(GATES) : [m.gate]).flatMap((g) => { try { const bad = GATES[g]!(B); return bad ? [[g, bad]] : []; } catch (e) { return [[g, `it throws: ${String(e)}`]]; } });
      if (FIND) console.log(`${m.name}: ${by.map(([g, bad]) => `${g} (${bad!.slice(0, 140)})`).join("; ") || "NOT FOUND"}`);
      if (by.some(([g]) => g === m.gate)) found++; else say(false, `mutation ${m.name}: the gate ${m.gate} does not find it`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  say(found === mine.length, `${found} of ${mine.length} mutations are found, ${Date.now() - t} ms`);
}
console.log(`${failures ? `${failures} failures` : "all as they should"}, ${Date.now() - t0} ms`);
process.exit(failures ? 1 : 0);
