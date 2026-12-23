// Named time zones in generated code and the runtime (item 4, milestone M4; docs/design/item4-proof.md 5.6): what a
// module records of a zone and what the validator refuses, Lemma 7 (the hash holds every rule the clock of the type
// reads), G6 (the runtime refuses a module of other rules, before any step), a timer at a date armed across a transition
// (5.2 (5)), and the monitor of A-TZ1a on a host whose tz data differs, or lacks the zone. Each guard has a mutation that
// fails here. The conformance cases of G3 are test/conformance/cases/zone-*.
//   npx tsx test/zones-runtime.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateTs } from "../src/gen/ts.js";
import type * as ValidateT from "../src/gen/validate/index.js";
import * as validate from "../src/gen/validate/index.js";
import type * as DatesT from "../src/lang/dates.js";
import * as dates from "../src/lang/dates.js";
import type * as ZonesT from "../src/lang/zones.js";
import * as zones from "../src/lang/zones.js";
import { hostOffset } from "../src/runtime/host-zone.js";
import type * as RuntimeT from "../src/runtime/index.js";
import * as runtime from "../src/runtime/index.js";
import { type Pair, load, loadGenerated } from "../../../test/conformance/harness.js";
import { rng } from "./differential/generate-timed.js";
import { type Mutation, eachMutant } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
const t0 = Date.now();
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, REL = zones.tzRelease();
const T = (s: string) => Date.parse(s);
const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-zones-runtime-"));

type Generated = Awaited<ReturnType<typeof loadGenerated>>;
type Rt = typeof RuntimeT;

// ---------------------------------------------------------------- programs

const service = (types: string) => `${types}
contract C { message Go(d: D)  message Ping  message Fired  queue 1  protocol { initial I  I ? Go -> I  I ? Ping -> I  I ! Fired -> I } }
service S {
  tz ${REL}
  provides cli: C
  time { timer lag 0ms }
}
`;
const COMP = "component X for S {\n  timer T\n  var d: D\n  on cli?Go(x) { d = now(D)  start T at x }\n  on cli?Ping { d = now(D) }\n  on T { send cli!Fired }\n}\n";
const hours = (zone: string, a: string, b: string) => `type D = date 1h in @${a} .. @${b} zone ${zone}`;
const PARIS = hours("Europe/Paris", "2027-03-28T00:00", "2027-03-28T05:00");
let made = 0;
const gen = (types: string, comp = COMP): Promise<Generated> => loadGenerated(load(service(types), comp), tmp, `m${++made}`);
const code = (p: Pair) => generateTs(p.service, p.component, { runtime: "vizlang/runtime", sources: { service: p.serviceSrc, component: p.componentSrc } });
const thrown = (f: () => unknown): { code?: unknown; message?: string; coded?: { values?: Record<string, unknown> } } | null => { try { f(); return null; } catch (e) { return e as Error; } };

// ---------------------------------------------------------------- the module's data

const pair = load(service(PARIS), COMP), text = code(pair);
/** the edits of a module that names other rules than its sources: each must be refused by the validator */
function moduleChecks(V: typeof ValidateT): string | null {
  const findings = (c: string) => V.validateModule(pair.service, pair.component, c).findings;
  if (findings(text).length) return `the module of viz gen is refused: ${findings(text)[0].message}`;
  const sha = /"sha256":"([0-9a-f]{64})"/g, places = [...text.matchAll(sha)].map((m) => m.index);
  if (places.length < 4) return `the hash is in ${places.length} places only: not in the types, the service, the variables and the clocks`;
  for (const at of places) {
    const i = at + '"sha256":"'.length, c = text.slice(0, i) + (text[i] === "0" ? "1" : "0") + text.slice(i + 1);
    if (!findings(c).length) return `a module with another hash at ${i} is taken`;
  }
  for (const [what, a, b] of [["release", `"release":"${REL}"`, '"release":"1999a"'], ["zone", '"name":"Europe/Paris"', '"name":"Europe/London"']]) {
    for (let i = text.indexOf(a); i >= 0; i = text.indexOf(a, i + 1)) if (!findings(text.slice(0, i) + b + text.slice(i + a.length)).length) return `a module with another ${what} at ${i} is taken`;
  }
  return null;
}
console.log("[the module's data and the validator]");
{
  line(!/"table"/.test(text) && text.includes(`"zone":{"name":"Europe/Paris","release":"${REL}","sha256":"`), "a module names the zone, the release and the hash of its rules, not the table");
  const bad = moduleChecks(validate);
  line(bad === null, bad ?? "the validator takes it, and refuses it with a hash, a release or a zone changed, wherever it is");
}

// ---------------------------------------------------------------- Lemma 7

/** The first instant of every label of `s` by the rules alone, and the hash against changed tables: null, or a difference */
function rulesHold(D: typeof DatesT, Z: typeof ZonesT, draws: number, seen: { changed: number; jumped: number; crossed: number; outside: number }): string | null {
  const r = rng(77), below = (n: number) => Math.floor(r() * n), names = zones.zoneNames();
  for (let i = 0; i < draws; i++) {
    const g = [15 * MIN, 30 * MIN, HOUR, DAY][below(4)], n = 1 + below(40), name = names[below(names.length)];
    // near a transition of the zone, on either side of it
    const wide = zones.namedZone(name, { g: DAY, a: Date.UTC(1850, 0, 1), n: 73_000 })!.table;
    const near = wide.u.length ? wide.u[below(wide.u.length)] + wide.o[below(2)] : Date.UTC(2000, 0, 1);
    const a = Math.floor(near / g - below(n + 1)) * g, spec = { g, a, n };
    let zone: DatesT.NamedZone;
    try { zone = zones.namedZone(name, spec)!; } catch { continue; }
    const s = { ...spec, zone }, z = zone.table, rules = D.spanRules(s), hash = Z.zoneRef(s).sha256;
    const from = dates.unitStart(0, s), to = dates.unitStart(n, s);
    if (rules.u.length) seen.crossed++;
    if (from !== a - rules.o[0]) seen.jumped++;
    const alone = dates.tableOf(rules.u, rules.o), firsts: number[] = [];
    for (let k = 0; k <= n; k++) {
      const L = a + k * g, f = dates.firstInstant(L, z);
      firsts.push(f);
      if (Math.max(rules.from, dates.firstInstant(L, alone)) !== f) return `${name}, ${dates.format(0, spec)}, unit ${k} of ${g} ms: the rules alone give another first instant`;
      if (f < to && dates.wallAt(f, alone) !== dates.wallAt(f, z)) return `${name}, ${dates.format(0, spec)}, unit ${k}: the rules alone give another offset`;
    }
    // a table with one transition or one offset moved: when a label's first instant changes, so does the hash
    for (let m = 0; m < 6; m++) {
      const u = [...z.u], o = [...z.o], by = (1 + below(4)) * 15 * MIN * (r() < 0.5 ? -1 : 1);
      const lo = Math.max(0, z.u.findIndex((x) => x >= from) - 1), j = Math.min(u.length - 1, lo + below(3));
      if (u.length && r() < 0.5) u[j] += by; else o[Math.min(o.length - 1, lo + below(3))] += by;
      if (u.some((x, k) => k > 0 && x <= u[k - 1])) continue;
      const other = { ...s, zone: { ...zone, table: dates.tableOf(u, o, z.end, z.until) } };
      let differs: boolean, h: string;
      try { differs = firsts.some((f, k) => dates.firstInstant(a + k * g, other.zone.table) !== f); h = Z.zoneRef(other).sha256; } catch { continue; }
      if (differs) { seen.changed++; if (h === hash) return `${name}, ${dates.format(0, spec)}, ${n} units of ${g} ms: a table with other first instants has the same hash`; }
    }
    // what the zone does after the span is not a rule of the type
    const after = z.u.findIndex((x) => x > to);
    if (after >= 0) {
      seen.outside++;
      const other = { ...s, zone: { ...zone, table: dates.tableOf(z.u.slice(0, after), z.o.slice(0, after + 1), z.end, z.until) } };
      if (Z.zoneRef(other).sha256 !== hash) return `${name}, ${dates.format(0, spec)}: a transition after the span changes the hash`;
    }
  }
  return null;
}
console.log("[Lemma 7: the hash holds what the clock reads]");
{
  const seen = { changed: 0, jumped: 0, crossed: 0, outside: 0 }, bad = rulesHold(dates, zones, 2500, seen);
  line(bad === null && seen.changed > 500 && seen.jumped > 20 && seen.crossed > 500 && seen.outside > 100, `${bad ?? "the rules alone give every first instant and offset, and a table that changes one has another hash"} (${JSON.stringify(seen)})`);
}

// ---------------------------------------------------------------- the runtime

interface Host { rt: RuntimeT.Runtime; at: number; due: RuntimeT.Scheduled[]; calls: string[] }
function host(R: Rt, g: Generated, at: number, opts: Partial<RuntimeT.RuntimeOptions> = {}): Host {
  const h: Host = { rt: null as never, at, due: [], calls: [] };
  h.rt = new R.Runtime(g, { clock: () => h.at, schedule: (t) => { h.due.push(t); }, onBreach: (_e, b) => { h.calls.push(...b); }, ...opts });
  return h;
}

const gParis = await gen(PARIS);
const gOctober = await gen(hours("Europe/Paris", "2027-10-31T00:00", "2027-10-31T05:00"));
const gLord = await gen("type D = date 30min in @2027-04-04T00:00 .. @2027-04-04T04:00 zone Australia/Lord_Howe");
const gEnd = await gen(hours("Europe/Paris", "2027-03-28T00:00", "2027-03-28T02:00"));
/** a timer at each date, armed at the first instant of the range: the instants of the zone's authorities, written here */
function timersAtDates(R: Rt): string | null {
  const cases: [string, Generated, string, [number, string][]][] = [
    ["Paris, the night of March", gParis, "2027-03-27T23:00Z", [[1, "2027-03-28T00:00Z"], [2, "2027-03-28T01:00Z"], [3, "2027-03-28T01:00Z"], [4, "2027-03-28T02:00Z"], [5, "2027-03-28T03:00Z"]]],
    ["Paris, the night of October", gOctober, "2027-10-30T22:00Z", [[2, "2027-10-31T00:00Z"], [3, "2027-10-31T02:00Z"], [5, "2027-10-31T04:00Z"]]],
    ["Lord Howe, 30 minutes", gLord, "2027-04-03T13:00Z", [[3, "2027-04-03T14:30Z"], [4, "2027-04-03T15:30Z"], [6, "2027-04-03T16:30Z"]]],
    ["Paris, a range that ends in the gap", gEnd, "2027-03-27T23:00Z", [[1, "2027-03-28T00:00Z"], [2, "2027-03-28T01:00Z"]]],
  ];
  for (const [what, g, from, xs] of cases) for (const [d, want] of xs) {
    const h = host(R, g, T(from));
    const r = h.rt.receive("e", "cli", "Go", [dates.format(d, g.component.clocks![0])]), at = h.due.at(-1)?.at;
    if (r.outcome !== "received" || at !== T(want)) return `${what}: the timer at unit ${d} is armed at ${at === undefined ? "nothing" : new Date(at).toISOString()}, not ${want}`;
    h.at = at;
    const s = h.due.at(-1)! as { timer: string; generation: number }, f = h.rt.fire("e", s.timer, s.generation);
    if (g === gEnd && d === 2) { if (f.outcome !== "violation" || !/outside_date_range/.test(f.breach?.[0] ?? "")) return `${what}: the timer at the end of the range is not refused: ${JSON.stringify(f)}`; } else if (f.outcome !== "received") return `${what}: the timer at unit ${d} does not fire: ${JSON.stringify(f)}`;
  }
  return null;
}
console.log("[a timer at a date, across a transition]");
{ const bad = timersAtDates(runtime); line(bad === null, bad ?? "armed at the date's first instant, before a gap, at an empty date, before an overlap and at the end of the range"); }

/** a copy of the generated data, edited as text */
const edited = (g: Generated, f: (s: string) => string): Generated => ({ ...JSON.parse(f(JSON.stringify({ service: g.service, component: g.component }))), version: g.version, component: { ...g.component, ...(JSON.parse(f(JSON.stringify(g.component))) as object) } } as Generated);
const only = (g: Generated, part: "service" | "variables" | "clocks", f: (s: string) => string): Generated => {
  const put = <X,>(x: X): X => JSON.parse(f(JSON.stringify(x))) as X;
  return part === "service" ? { ...g, service: put(g.service) } : { ...g, component: { ...g.component, [part]: put(g.component[part]) } };
};
const gUnused = await gen(`type D = date 1h in @2027-01-01T00:00 .. @2027-01-01T05:00 zone +00:00\ntype U = date 1d in @2027-01-01 .. @2027-01-02 zone Asia/Tokyo`);
/** G6: a module of other rules, refused when the runtime is made */
function loads(R: Rt): string | null {
  const refused = (g: Generated) => { const e = thrown(() => new R.Runtime(g)); return e === null ? "taken" : String(e.code); };
  if (refused(gParis) !== "taken") return `the module of this version is refused: ${thrown(() => new R.Runtime(gParis))?.message}`;
  for (const part of ["service", "variables", "clocks"] as const) {
    for (const [what, f] of [
      ["hash", (s: string) => s.replace(/("sha256":")(.)/g, (_m, a: string, c: string) => a + (c === "0" ? "1" : "0"))],
      ["release", (s: string) => s.replaceAll(`"release":"${REL}"`, '"release":"1999a"')],
      ["zone", (s: string) => s.replaceAll('"name":"Europe/Paris"', '"name":"Europe/London"')],
      ["zone that is not in the release", (s: string) => s.replaceAll('"name":"Europe/Paris"', '"name":"Europe/Lutetia"')],
    ] as [string, (s: string) => string][]) {
      const g = only(gParis, part, f);
      if (JSON.stringify([g.service, g.component]) === JSON.stringify([gParis.service, gParis.component])) return `the ${part} hold no ${what}`;
      const got = refused(g);
      if (got !== "runtime.tz_mismatch") return `another ${what} in the ${part}: ${got}`;
    }
  }
  // of another version and another release, the version is what the refusal says
  const old = refused({ ...only(gParis, "service", (s) => s.replaceAll(`"release":"${REL}"`, '"release":"1999a"')), version: "0.0.1" });
  if (old !== "runtime.module_version") return `a module of another version: ${old}`;
  // a zone that no type of the module names (a type nothing uses): the release of the service's record alone
  const got = refused(only(gUnused, "service", (s) => s.replaceAll(`"release":"${REL}"`, '"release":"1999a"')));
  if (refused(gUnused) !== "taken" || got !== "runtime.tz_mismatch") return `another release of a zone no type of the module names: ${got}`;
  return null;
}
console.log("[G6: the runtime refuses other rules]");
{
  const bad = loads(runtime);
  line(bad === null, bad ?? "a module with another hash, release or zone, in the service, a variable or a clock");
  const e = thrown(() => new runtime.Runtime(edited(gParis, (s) => s.replaceAll(`"release":"${REL}"`, '"release":"1999a"'))));
  line(e?.coded?.values?.zone === "Europe/Paris" && e.coded.values.module === "1999a" && e.coded.values.runtime === REL && /generate the module again/.test(e.message!), `the refusal says which zone and releases, and what to do: ${e?.message}`);
  // the other way round: this module, given to builds of the runtime with other tz data
  const build = async (name: string, change: (tz: string) => void): Promise<Rt> => {
    const dir = path.join(tmp, name);
    fs.cpSync(src, path.join(dir, "src"), { recursive: true });
    fs.cpSync(path.join(src, "..", "tz"), path.join(dir, "tz"), { recursive: true });
    fs.copyFileSync(path.join(src, "..", "package.json"), path.join(dir, "package.json"));
    change(path.join(dir, "tz"));
    return (await import(pathToFileURL(path.join(dir, "src", "runtime", "index.ts")).href)) as Rt;
  };
  const older = await build("older", (tz) => { const f = path.join(tz, "release.json"); fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(`"${REL}"`, '"2026a"')); });
  const e1 = thrown(() => new older.Runtime(gParis));
  line(e1?.code === "runtime.tz_mismatch" && e1.coded?.values?.runtime === "2026a", `a runtime built with another release refuses it: ${e1?.message ?? "taken"}`);
  const other = await build("other", (tz) => fs.copyFileSync(path.join(tz, "zoneinfo/Europe/London"), path.join(tz, "zoneinfo/Europe/Paris")));
  const e2 = thrown(() => new other.Runtime(gParis));
  line(e2?.code === "runtime.tz_mismatch" && /sha256/.test(e2.message ?? ""), `so does one with the same release and other rules of the zone: ${e2?.message?.slice(0, 90) ?? "taken"}`);
}

// ---------------------------------------------------------------- the monitor of A-TZ1a (Q7)

const RealFormat = Intl.DateTimeFormat, realParts = RealFormat.prototype.formatToParts;
/** Runs `f` on a host whose tz data gives `zone` an offset `skew(t)` ms above the real one, or (null) has no such zone */
function onHost<X>(zone: string, skew: ((t: number) => number) | null, f: () => X): X {
  if (skew) RealFormat.prototype.formatToParts = function (this: Intl.DateTimeFormat, d?: Date | number) {
    const t = Number(d); return realParts.call(this, this.resolvedOptions().timeZone === zone ? t + skew(t) : t);
  } as typeof realParts;
  else (Intl as { DateTimeFormat: unknown }).DateTimeFormat = function (l: string, o: Intl.DateTimeFormatOptions) { if (o.timeZone === zone) throw new RangeError(`Invalid time zone specified: ${zone}`); return new RealFormat(l, o); };
  try { return f(); } finally { RealFormat.prototype.formatToParts = realParts; (Intl as { DateTimeFormat: unknown }).DateTimeFormat = RealFormat; }
}
/** The zones of the monitor's cases are read by no other part of this test: a runtime keeps what the host has for a zone.
 *  Their rules at these instants are in every release a supported Node has. */
const gRome = await gen(`${hours("Europe/Rome", "2024-06-01T00:00", "2024-06-02T00:00")}\ntype E = date 1d in @2024-06-01 .. @2024-06-03 zone Europe/Rome`,
  COMP.replace("var d: D", "var d: D\n  var e: E").replace("on cli?Ping { d = now(D) }", "on cli?Ping { d = now(D)  e = now(E) }"));
const NONE = ["Europe/Lisbon", "Europe/Madrid", "Europe/Vienna", "Europe/Berlin"], gNone = await Promise.all(NONE.map((z) => gen(hours(z, "2024-06-01T00:00", "2024-06-02T00:00"))));
/** `which`: the case without the zone reads a new zone each time it runs in one process */
function monitored(R: Rt, which: number): string | null {
  const at = T("2024-06-01T10:00Z"), said = (h: Host) => JSON.stringify(h.calls);
  let bad = onHost("Europe/Rome", (t) => (t >= at && t < at + 2 * HOUR ? HOUR : 0), () => {
    const h = host(R, gRome, at - HOUR), step = () => h.rt.receive("e", "cli", "Ping", []);
    const d0 = step();
    if (d0.breach || h.calls.length) return `a host that agrees: ${said(h)}`;
    h.at = at;
    const d1 = step(), want = `tz_rules_differ: at 2024-06-01T10:00:00.000Z the host's tz data gives Europe/Rome the offset +03:00, and tz ${REL}, which this runtime follows, +02:00`;
    if (JSON.stringify(d1.breach) !== JSON.stringify([want]) || said(h) !== JSON.stringify([want])) return `the first step where the host differs, of two clocks in the zone: ${JSON.stringify(d1.breach)}, ${said(h)}`;
    // the clock and the step follow the pinned table: 10:00 UTC is 12:00 in Rome
    if (d1.outcome !== "received" || h.rt.snapshot("e")?.variables.d !== 12) return `the step follows the host: ${JSON.stringify(h.rt.snapshot("e")?.variables)}`;
    // the episode goes on: a message, a tick, a timer; and in a run that restored the instance
    h.at += HOUR; step(); h.rt.tick("e"); h.rt.receive("e", "cli", "Go", ["2024-06-01T13:00"]);
    h.rt.fire("e", "T", (h.due.at(-1) as { generation: number }).generation);
    if (h.calls.length !== 1) return `the same episode again: ${said(h)}`;
    const h2 = host(R, gRome, h.at);
    h2.rt.importInstance("e", h.rt.exportInstance("e")!);
    h2.rt.receive("e", "cli", "Ping", []);
    if (h2.calls.length) return `the same episode, of an instance restored: ${said(h2)}`;
    // the host agrees again, then differs again: a new episode; another entity has its own
    h.at = at + 3 * HOUR; step(); h.at = at + 3 * HOUR;
    if (h.calls.length !== 1) return `a host that agrees again: ${said(h)}`;
    h.rt.receive("f", "cli", "Ping", []);
    return h.calls.length === 1 ? null : `another entity, a host that agrees: ${said(h)}`;
  });
  if (bad) return bad;
  bad = onHost("Europe/Rome", (t) => (Math.floor((t - at) / HOUR) % 2 === 0 ? -HOUR : 0), () => {
    const h = host(R, gRome, at);
    for (let k = 0; k < 4; k++) { h.at = at + k * HOUR; h.rt.receive("e", "cli", "Ping", []); }
    if (h.calls.length !== 2) return `two episodes: ${said(h)}`;
    const t = host(R, gRome, at), r = t.rt.tick("e");
    if (r.breach.length !== 1 || t.calls.length !== 1) return `a tick that finds it: ${said(t)}`;
    // outside the range the table answers for nothing: the step is refused for the range alone
    const o = host(R, gRome, at + 100 * DAY), v = o.rt.receive("e", "cli", "Ping", []);
    return v.outcome === "violation" && v.breach?.length === 1 && /^outside_date_range/.test(v.breach[0]) ? null : `outside the range: ${JSON.stringify(v)}`;
  });
  if (bad) return bad;
  return onHost(NONE[which], null, () => {
    const h = host(R, gNone[which], at), d = h.rt.receive("e", "cli", "Ping", []);
    h.at += HOUR;
    h.rt.receive("e", "cli", "Ping", []);
    const want = `tz_rules_differ: the host has no tz data for ${NONE[which]}, to compare with tz ${REL}`;
    return d.outcome === "received" && said(h) === JSON.stringify([want]) ? null : `a host without the zone: ${JSON.stringify(d)}, ${said(h)}`;
  });
}
console.log("[Q7: the host's tz data against the pinned table]");
{
  const bad = monitored(runtime, 0);
  line(bad === null, bad ?? "an hour apart, or no data: reported once an episode, by a message, a tick or a restored instance, and no step follows the host");
  // the reading itself, against instants whose offsets every release has had for decades
  const known: [string, string, string][] = [["Europe/Paris", "2020-07-01T00:00Z", "+02:00"], ["Europe/Paris", "1911-03-01T00:00Z", "+00:09:21"], ["America/St_Johns", "2020-01-01T00:00Z", "-03:30"], ["Asia/Kolkata", "2020-01-01T23:59:59.999Z", "+05:30"], ["America/New_York", "1000-01-01T00:00Z", "-04:56:02"], ["America/New_York", "0001-01-01T00:00Z", "-04:56:02"]];
  const wrong = known.filter(([z, t, o]) => { const h = hostOffset(z, T(t)); return h === null || dates.offsetText(h) !== o; });
  line(!wrong.length, wrong.length ? `the host's offset: ${wrong.map(([z, t]) => `${z} at ${t}: ${hostOffset(z, T(t))}`).join("; ")}` : "the host's offset is read to the second, before 1970 and before 1582 too");
  line(hostOffset("Nowhere/Land", 0) === null && hostOffset("Europe/Paris", NaN) === null, "a zone the host does not know, or an instant it does not take, is no data, not an error");
}

// ---------------------------------------------------------------- the mutations

type Gate = "module" | "rules" | "timers" | "loads" | "monitor";
const MUTANTS: (Mutation & { gate: Gate | null })[] = [
  { gate: null, name: "none", file: "lang/zones.ts", from: '.digest("hex")', to: '.digest("hex")' },
  { gate: "rules", name: "the hash without the first instant", file: "lang/zones.ts", from: "[r.from, r.u, r.o]", to: "[r.u, r.o]" },
  { gate: "rules", name: "the hash without the transitions", file: "lang/zones.ts", from: "[r.from, r.u, r.o]", to: "[r.from, r.o]" },
  { gate: "rules", name: "the hash without the offsets", file: "lang/zones.ts", from: "[r.from, r.u, r.o]", to: "[r.from, r.u]" },
  { gate: "rules", name: "the rules end a stretch early", file: "lang/dates.ts", from: "u: z.u.slice(a, b), o: z.o.slice(a, b + 1)", to: "u: z.u.slice(a, Math.max(a, b - 1)), o: z.o.slice(a, Math.max(a + 1, b))" },
  { gate: "rules", name: "the hash of the whole table", file: "lang/dates.ts", from: "u: z.u.slice(a, b), o: z.o.slice(a, b + 1)", to: "u: z.u.slice(a), o: z.o.slice(a)" },
  { gate: "module", name: "the validator compares the types without their zones", file: "gen/validate/index.ts", from: "deepEq(types.get(n.v), inModule(t))", to: "deepEq({ ...(types.get(n.v) as object), zone: 0 }, { ...(inModule(t) as object), zone: 0 })" },
  { gate: "module", name: "the validator computes the hash of the zone's name", file: "gen/model.ts", from: "mapZones(x, (t) => zoneRef(", to: "mapZones(x, (t) => ((r) => ({ ...r, sha256: r.name }))(" },
  { gate: "timers", name: "a timer at a date armed at absStart + d G", file: "run/step.ts", from: "this.clock.make(unitStart(op.date, this.dclocks[c]) - done.now!)", to: "this.clock.make(unitStart(0, this.dclocks[c]) + op.date * this.dclocks[c].g - done.now!)" },
  { gate: "loads", name: "the runtime skips the hash check", file: "runtime/index.ts", from: "if (hash !== mine) throw", to: "if (false) throw" },
  { gate: "loads", name: "the runtime skips the release check", file: "runtime/index.ts", from: "if (release !== tzRelease()) throw", to: "if (false) throw" },
  { gate: "loads", name: "the zones are looked up before the version is checked", file: "runtime/index.ts", from: "    checkModuleVersion(generated);\n    // item 4", to: "    // item 4" },
  { gate: "loads", name: "the runtime does not check the release of the service's record", file: "runtime/index.ts", from: "if (tz && tz.release !== tzRelease()) throw", to: "if (false) throw" },
  { gate: "loads", name: "the runtime does not check the zones of the service", file: "runtime/index.ts", from: "serviceFromData(withTables(generated.service))", to: "serviceFromData(generated.service)" },
  { gate: "loads", name: "the runtime does not check the zones of the variables", file: "runtime/index.ts", from: "variables: generated.component.variables }) as", to: "variables: [] }) as" },
  { gate: "monitor", name: "the monitor off", file: "runtime/index.ts", from: "if (!out) this.observeZones(inst, now, fresh);", to: "" },
  { gate: "monitor", name: "an episode reported at each step", file: "runtime/index.ts", from: "if (inst.tz?.includes(name)) return;", to: "" },
  { gate: "monitor", name: "an episode that never ends", file: "runtime/index.ts", from: "if (host === pinned) { if (inst.tz) inst.tz = inst.tz.filter((z) => z !== name); return; }", to: "if (host === pinned) return;" },
  { gate: "monitor", name: "one report for each clock of the zone", file: "runtime/index.ts", from: "if (!c.zone || seen.has(c.zone.name)) return;", to: "if (!c.zone) return; if (seen.has(c.zone.name)) inst.tz = [];" },
  { gate: "monitor", name: "the episode lost when the instance is exported", file: "runtime/index.ts", from: "...(i.tz?.length ? { tz: i.tz } : {}), ", to: "" },
  { gate: "monitor", name: "the episode lost when the instance is restored", file: "runtime/index.ts", from: "...(x.tz?.length ? { tz: x.tz } : {}), ", to: "" },
  { gate: "monitor", name: "the monitor asked outside the ranges", file: "runtime/index.ts", from: "if (!out) this.observeZones(inst, now, fresh);", to: "this.observeZones(inst, now, fresh);" },
  { gate: "monitor", name: "a host without the zone is an error of the step", file: "runtime/host-zone.ts", from: "} catch { return null; }", to: "} catch (e) { throw e; }" },
];
console.log("[the mutations: each must fail its gate]");
let run = 0;
await eachMutant(MUTANTS, async (x, _check, loadFile) => {
  const m = x as (typeof MUTANTS)[number];
  const D = (await loadFile("lang/dates.ts")) as typeof DatesT, Z = (await loadFile("lang/zones.ts")) as typeof ZonesT, R = (await loadFile("runtime/index.ts")) as Rt, V = (await loadFile("gen/validate/index.ts")) as typeof ValidateT;
  const gates: Record<Gate, () => string | null> = {
    module: () => moduleChecks(V), rules: () => rulesHold(D, Z, 600, { changed: 0, jumped: 0, crossed: 0, outside: 0 }), timers: () => timersAtDates(R), loads: () => loads(R), monitor: () => monitored(R, 1),
  };
  run++;
  if (m.gate === null) {
    const bad = (Object.keys(gates) as Gate[]).flatMap((g) => { try { const b = gates[g](); return b === null ? [] : [`${g}: ${b}`]; } catch (e) { return [`${g} throws: ${(e as Error).message}`]; } });
    line(!bad.length, `the control, a copy with no mutation, ${bad.length ? `fails ${bad.join("; ").slice(0, 400)}` : "passes every gate"}`);
    return;
  }
  let bad: string | null;
  try { bad = gates[m.gate](); } catch (e) { bad = `throws: ${(e as Error).message}`; }
  line(bad !== null, `the mutation '${m.name}' ${bad !== null ? "fails" : "passes"} the gate ${m.gate}${bad ? `: ${bad.slice(0, 150)}` : ""}`);
}, true);
line(run === MUTANTS.length, `${run} copies played`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${failures ? `${failures} FAILED, ${passes} ok` : `all ${passes} ok`} in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exitCode = failures ? 1 : 0;
