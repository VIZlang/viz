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
import type * as DurT from "../src/runtime/durable/index.js";
import * as durable from "../src/runtime/durable/index.js";
import { serveDurable, serveHttp } from "../src/runtime/http-store.js";
import { Engine } from "../src/runtime/store/engine/index.js";
import { MemoryStore, newNonce } from "../src/runtime/store/index.js";
import type * as StoreT from "../src/runtime/store/index.js";
import { type Pair, load, loadGenerated } from "../../../test/conformance/harness.js";
import { rng } from "./differential/generate-timed.js";
import { Emu } from "./durable-engine-fs.js";
import { newStore, onEngine as engineStores } from "./engine-store.js";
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
const gen = (types: string, comp = COMP, faults = ""): Promise<Generated> => loadGenerated(load(service(types).replace(/\}\s*$/, `${faults}}\n`), comp), tmp, `m${++made}`);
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
    // a table with one transition or one offset moved, by quarters of an hour or by seconds: when a label's first
    // instant changes, or the wall clock at an instant of the span, so does the hash
    for (let m = 0; m < 6; m++) {
      const u = [...z.u], o = [...z.o], by = (1 + below(4)) * (r() < 0.5 ? 15 * MIN : 7_000) * (r() < 0.5 ? -1 : 1);
      const lo = Math.max(0, z.u.findIndex((x) => x >= from) - 1), j = Math.min(u.length - 1, lo + below(3));
      if (u.length && r() < 0.5) u[j] += by; else o[Math.min(o.length - 1, lo + below(3))] += by;
      if (u.some((x, k) => k > 0 && x <= u[k - 1])) continue;
      const other = { ...s, zone: { ...zone, table: dates.tableOf(u, o, z.end, z.until) } };
      let differs: boolean, h: string;
      const inside = [...z.u, ...u].filter((t) => t >= from && t < to);
      try { differs = firsts.some((f, k) => dates.firstInstant(a + k * g, other.zone.table) !== f) || inside.some((t) => dates.wallAt(t, other.zone.table) !== dates.wallAt(t, z)); h = Z.zoneRef(other).sha256; } catch { continue; }
      if (differs) { seen.changed++; if (h === hash) return `${name}, ${dates.format(0, spec)}, ${n} units of ${g} ms: a table with other first instants, or another wall clock in the span, has the same hash`; }
    }
    // what the zone does after the span is not a rule of the type
    const after = z.u.findIndex((x) => x > to);
    if (after >= 0) {
      seen.outside++;
      const other = { ...s, zone: { ...zone, table: dates.tableOf(z.u.slice(0, after), z.o.slice(0, after + 1), z.end, z.until) } };
      if (Z.zoneRef(other).sha256 !== hash) return `${name}, ${dates.format(0, spec)}: a transition after the span changes the hash`;
    }
  }
  // two hours inside one day, with no first instant of a label in them: the wall clock there is a rule of the type
  const a = Date.UTC(2000, 0, 1), short = (by: number) => ({ g: DAY, a, n: 4, zone: { name: "X/Y", release: REL, table: dates.tableOf([a + 30 * HOUR, a + 32 * HOUR], [0, by, 0]) } });
  const x = short(HOUR), y = short(HOUR / 2);
  if ([0, 1, 2, 3, 4].some((k) => dates.unitStart(k, x) !== dates.unitStart(k, y))) return "the offset inside a day moves the start of a day";
  if (Z.zoneRef(x).sha256 === Z.zoneRef(y).sha256) return "another wall clock inside a day, no day's start moved, has the same hash";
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

const kase = (name: string): Promise<Generated> => {
  const f = (x: string) => fs.readFileSync(path.resolve(src, "../../../test/conformance/cases", name, x), "utf8");
  return loadGenerated(load(f("service.viz"), f("component.viz")), tmp, `m${++made}`);
};
const gLater = await kase("zone-end-in-gap-later"), gWindow = await kase("zone-window");
/** The instants no trace of the conformance cases reaches: the end of the range that ends first, declared second, and
 *  each date of a window that crosses an empty unit */
function atEdges(R: Rt): string | null {
  // Hour, Paris, ends at 02:00 local, the first instant of the jump, 01:00 UTC; Five, declared first, goes on
  for (const [t, want] of [["2027-03-28T00:59:59.999Z", "received"], ["2027-03-28T01:00Z", "violation"]]) {
    const h = host(R, gLater, T(t)), d = h.rt.receive("e", "cli", "Go", [0]);
    if (d.outcome !== want) return `the range that ends first, declared second: a message at ${t} is ${d.outcome}`;
    if (want === "violation" && (d.violation?.kind !== "outside_date_range" || d.breach?.length !== 1 || !/^outside_date_range/.test(d.breach[0]) || JSON.stringify(h.calls) !== JSON.stringify(d.breach))) return `at the end of the range that ends first: ${JSON.stringify(d)}, ${JSON.stringify(h.calls)}`;
  }
  // Hour[0..2] counts labels: from 01:00 in Paris, to 03:00, the empty 02:00 one of them
  const wants: [string, string, string][] = [["2027-03-28T00:00Z", "2027-03-28T00:00", "rejected"], ["2027-03-28T00:00Z", "2027-03-28T01:00", "received"], ["2027-03-28T00:00Z", "2027-03-28T02:00", "received"], ["2027-03-28T00:00Z", "2027-03-28T03:00", "received"],
    ["2027-03-28T00:00Z", "2027-03-28T04:00", "rejected"], ["2027-03-28T01:00Z", "2027-03-28T02:00", "rejected"], ["2027-03-28T01:00Z", "2027-03-28T04:00", "received"]];
  for (const [t, d, want] of wants) {
    const got = host(R, gWindow, T(t)).rt.receive("e", "cli", "Go", [d]).outcome;
    if (got !== want) return `Hour[0..2] at ${t}: ${d} is ${got}, not ${want}`;
  }
  return null;
}
console.log("[the end of the range that ends first, and a window over an empty unit]");
{ const bad = atEdges(runtime); line(bad === null, bad ?? "a message at the end is refused, with its violation and breach; a window counts labels, an empty one too"); }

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
      // the values say what the module has and what the runtime has
      const v = thrown(() => new R.Runtime(g))!.coded?.values, sha = /"sha256":"([0-9a-f]{64})"/, first = (x: Generated) => sha.exec(JSON.stringify(part === "service" ? x.service : x.component[part]))![1];
      const lutetia = /not in/.test(what), want = { zone: what === "zone" ? "Europe/London" : lutetia ? "Europe/Lutetia" : "Europe/Paris", module: what === "release" ? "1999a" : first(g), runtime: what === "release" ? REL : lutetia ? "none" : what === "hash" ? first(gParis) : v?.runtime };
      if (JSON.stringify(v) !== JSON.stringify(want) || v?.module === v?.runtime) return `another ${what} in the ${part}, the values: ${JSON.stringify(v)}, not ${JSON.stringify(want)}`;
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
/** a build of the package with other tz data */
const build = async (name: string, change: (tz: string) => void): Promise<Rt> => {
  const dir = path.join(tmp, name);
  fs.cpSync(src, path.join(dir, "src"), { recursive: true });
  fs.cpSync(path.join(src, "..", "tz"), path.join(dir, "tz"), { recursive: true });
  fs.copyFileSync(path.join(src, "..", "package.json"), path.join(dir, "package.json"));
  change(path.join(dir, "tz"));
  return (await import(pathToFileURL(path.join(dir, "src", "runtime", "index.ts")).href)) as Rt;
};
console.log("[G6: the runtime refuses other rules]");
const older = await build("older", (tz) => { const f = path.join(tz, "release.json"); fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(`"${REL}"`, '"2026a"')); });
const other = await build("other", (tz) => fs.copyFileSync(path.join(tz, "zoneinfo/Europe/London"), path.join(tz, "zoneinfo/Europe/Paris")));
{
  const bad = loads(runtime);
  line(bad === null, bad ?? "a module with another hash, release or zone, in the service, a variable or a clock");
  const e = thrown(() => new runtime.Runtime(edited(gParis, (s) => s.replaceAll(`"release":"${REL}"`, '"release":"1999a"'))));
  line(e?.coded?.values?.zone === "Europe/Paris" && e.coded.values.module === "1999a" && e.coded.values.runtime === REL && /generate the module again/.test(e.message!), `the refusal says which zone and releases, and what to do: ${e?.message}`);
  // the other way round: this module, given to builds of the runtime with other tz data
  const e1 = thrown(() => new older.Runtime(gParis));
  line(e1?.code === "runtime.tz_mismatch" && e1.coded?.values?.runtime === "2026a", `a runtime built with another release refuses it: ${e1?.message ?? "taken"}`);
  const e2 = thrown(() => new other.Runtime(gParis));
  line(e2?.code === "runtime.tz_mismatch" && /sha256/.test(e2.message ?? ""), `so does one with the same release and other rules of the zone: ${e2?.message?.slice(0, 90) ?? "taken"}`);
}

// ---------------------------------------------------------------- an instance stored under other rules (5.8, O5)

type Dur = typeof DurT;
/** the two stores: each call gives one store's own, the function returned opens it for a run */
const inMemory = () => { const st = new MemoryStore(); return () => st; };
const onEngine = () => { const emu = new Emu(); return () => new Engine(emu, { nonce: newNonce() }); };
const inBuild = <X,>(name: string, file: string): Promise<X> => import(pathToFileURL(path.join(tmp, name, "src", "runtime", file)).href) as Promise<X>;
/** the module of the program, as the build with other rules generates it, and as the one with another release does */
const othersHash = String(thrown(() => new other.Runtime(gParis))?.coded?.values?.runtime);
const asBuilt = (of: Generated, f: (s: string) => string): Generated => { const g = edited(of, f); return { ...g, component: { ...g.component, handlers: of.component.handlers, init: of.component.init, ...(of.component.reads ? { reads: of.component.reads } : {}) } }; };
const others = (g: Generated) => asBuilt(g, (s) => s.replace(/("sha256":")[0-9a-f]{64}/g, `$1${othersHash}`));
/** the same dates, with a contract timeout an hour after a message, and two messages sent on a queue */
const gLapse = await loadGenerated(load(`${PARIS}
contract C { message Go  message Beat  protocol { initial I  I ? Go -> I  I ? Beat -> I } }
contract B { key exchange  message Req  message Late  message Ok  queue 1  protocol { initial I  I ? Req -> W  W ! Ok -> E  W after 1h ! Late -> E } }
contract Down { message Out  queue 4  protocol { initial I  I ? Out -> I } }
service S {
  tz ${REL}
  provides cli: C
  requires be: B
  requires down: Down
  time { timer lag 0ms }
}
`, "component X for S {\n  var d: D\n  on cli?Go { d = now(D)  send be!Req  send down!Out }\n  on cli?Beat { d = now(D)  send down!Out }\n  on be?Ok { }\n  on be?Late { }\n}\n"), tmp, `m${++made}`);
/** the same dates, with a read of what is stored of them */
const gReads = await loadGenerated(load(service(PARIS).replace("protocol { initial I  I ? Go -> I  I ? Ping -> I  I ! Fired -> I } }", "protocol { initial I  I ? Go -> I  I ? Ping -> I  I ! Fired -> I }  read Late(x: D): bool }"), COMP.replace("  timer T\n", "  timer T\n  read Late(x) = d < x\n")), tmp, `m${++made}`);
const gOther = others(gParis), gOlder = asBuilt(gParis, (s) => s.replaceAll(`"release":"${REL}"`, '"release":"2026a"'));
const durOther = await inBuild<Dur>("other", "durable/index.ts"), durOlder = await inBuild<Dur>("older", "durable/index.ts");
const STORED = "runtime.tz_stored_mismatch";

/** One run of the durable runtime on a store, its clock at `at`, whose transport keeps the hand-offs */
interface Turn { dr: DurT.DurableRuntime; at: number; due: RuntimeT.Scheduled[]; handed: DurT.HandOff[]; notes: string[]; breaches: string[] }
function turn(D: Dur, g: Generated, store: StoreT.Store, generation: number, at: number, opts: Partial<DurT.DurableOptions> = {}): Turn {
  const t: Turn = { dr: null as never, at, due: [], handed: [], notes: [], breaches: [] };
  t.dr = new D.DurableRuntime(g, { store, generation, clock: () => t.at, transport: (h) => { t.handed.push(h); }, schedule: (s) => { t.due.push(s); }, onBreach: (_e, b) => { t.breaches.push(...b); }, onNotice: (n) => { t.notes.push(n); }, ...opts });
  t.dr.start();
  return t;
}
const instOf = (t: Turn, x: string): string => JSON.stringify(t.dr.payload(x)?.inst);
/** Theorem 3 on the runtimes `R` and `D`, whose rules are this package's */
function storedRules(R: Rt, D: Dur, stores: () => () => StoreT.Store): string | null {
  const at = T("2027-03-28T00:30Z"), H = "2027-03-28T0";
  // the record, clock by clock: the hashes alone are compared, in order (Lemma 7)
  {
    const one = host(R, gTwo, T("2024-06-01T10:00Z"));
    one.rt.receive("e", "cli", "Ping", []);
    const d = one.rt.exportInstance("e")! as RuntimeT.InstanceData & { rules?: { type: string; zone: string; release: string; sha256: string }[] }, rs = d.rules ?? [];
    if (rs.map((r) => r.zone).join() !== "Europe/Helsinki,Europe/Dublin" || rs.some((r) => r.release !== REL)) return `the rules an instance carries: ${JSON.stringify(rs)}`;
    const take = (rules: typeof rs | undefined) => { const e = thrown(() => host(R, gTwo, one.at).rt.importInstance("e", { ...d, rules } as never)); return e === null ? "taken" : String(e.code); };
    const cases: [string, typeof rs | undefined, string][] = [
      ["the same", rs, "taken"], ["the same hashes of another release, zones and types", rs.map((r) => ({ ...r, release: "2026a", zone: "Europe/Lutetia", type: "Z" })), "taken"],
      ["another hash of the first", rs.map((r, k) => (k ? r : { ...r, sha256: othersHash })), STORED], ["another hash of the last", rs.map((r, k) => (k ? { ...r, sha256: othersHash } : r)), STORED],
      ["the two exchanged", [rs[1], rs[0]], STORED], ["one less", rs.slice(0, 1), STORED], ["one more", [...rs, rs[0]], STORED], ["none", [], STORED], ["no record", undefined, STORED],
    ];
    for (const [what, rules, want] of cases) { const got = take(rules); if (got !== want) return `an instance whose rules are ${what}: ${got}, not ${want}`; }
    // a program with fixed offsets records nothing, and does not take an instance of a named zone
    const fixed = host(R, gBeside2, T("2024-06-01T10:00Z"));
    fixed.rt.receive("e", "cli", "Ping", []);
    const f = fixed.rt.exportInstance("e")!;
    if ("rules" in f) return "an instance of a program with no named zone records rules";
    const e = thrown(() => fixed.rt.importInstance("e", { ...f, rules: rs } as never));
    if (e?.code !== STORED) return `a program with no named zone given an instance of one: ${String(e?.code ?? "taken")}`;
    const back = host(R, gTwo, one.at); back.rt.importInstance("e", { ...d, rules: rs.map((r) => ({ ...r, release: "2026a" })) } as never);
    back.rt.receive("e", "cli", "Ping", []);
    if (((back.rt.exportInstance("e") as typeof d).rules ?? []).some((r) => r.release !== REL)) return "the step of a new release leaves the record of the old one";
  }
  // (i) equal hashes under another release: the instance goes on, its timer armed at the same instant
  {
    const run = stores(), a = turn(durOlder, gOlder, run(), 1, at);
    a.dr.receive("e", "cli", "Go", [`${H}4:00`], { id: "m1" });
    const b = turn(D, gParis, run(), 2, at + MIN), due = b.due.at(-1);
    if (due?.at !== T("2027-03-28T02:00Z") || b.notes.length) return `another release with the same rules: armed at ${due && new Date(due.at).toISOString()}, notices ${JSON.stringify(b.notes)}`;
    b.at = due.at;
    const f = b.dr.fire("e", "T", due.generation);
    if (f.outcome !== "received" || b.handed.length !== 1) return `the timer of an instance of another release: ${JSON.stringify(f)}`;
    if (!instOf(b, "e").includes(`"release":"${REL}"`)) return "the record keeps the old release after a step";
  }
  // (ii) other hashes: no step, whatever the entry; what was committed goes out; the other instances go on
  const run = stores(), a = turn(durOther, gOther, run(), 1, at);
  a.dr.receive("idle", "cli", "Ping", [], { id: "p1" });
  a.dr.receive("armed", "cli", "Go", [`${H}4:00`], { id: "g1" });
  for (const x of ["sent", "asked"]) {
    a.dr.receive(x, "cli", "Go", [`${H}0:00`], { id: "s1" });
    const s0 = a.due.at(-1)!;
    a.dr.fire(x, "T", s0.generation); // (due at once; its message is handed, and not answered)
    a.dr.receive(x, "cli", "Go", [`${H}4:00`], { id: "s2" });
  }
  const old = a.due.find((t) => t.entity === "armed")!;
  if (old.at !== T("2027-03-28T03:00Z")) return `the old rules arm the timer at ${new Date(old.at).toISOString()}`;
  const before = new Map(["idle", "armed", "sent", "asked"].map((x) => [x, instOf(a, x)]));
  const b = turn(D, gParis, run(), 2, at + MIN);
  if (b.due.length) return `the restart arms a timer of other rules, for ${new Date(b.due[0].at).toISOString()} (the new rules: 2027-03-28T02:00:00.000Z)`;
  for (const x of before.keys()) if (b.notes.filter((n) => n.includes(`'${x}'`) && n.includes(STORED)).length !== 1) return `the restart's notices about '${x}': ${JSON.stringify(b.notes)}`;
  const entries: [string, (x: string) => unknown][] = [
    ["a message", (x) => b.dr.receive(x, "cli", "Ping", [], { id: "new" })], ["a message with no id", (x) => b.dr.receive(x, "cli", "Ping", [])],
    ["a unit", (x) => b.dr.receiveUnit(x, "cli", [{ msg: "Ping", values: [], id: "u1" }, { msg: "Ping", values: [], id: "u2" }])],
    ["a timer", (x) => b.dr.fire(x, "T", 1)], ["a tick", (x) => b.dr.tick(x)],
  ];
  for (let round = 0; round < 2; round++) for (const x of before.keys()) for (const [what, run] of entries) {
    const e = thrown(() => run(x)), v = e?.coded?.values;
    if (e?.code !== STORED) return `${what} to '${x}', stored under other rules: ${e ? `${String(e.code)} ${e.message}` : "taken"}`;
    if (v?.entity !== x || v.zone !== "Europe/Paris" || v.stored !== othersHash || !/^[0-9a-f]{64}$/.test(String(v.module)) || v.module === v.stored || !/version/.test(e.message!)) return `what the refusal says: ${JSON.stringify(v)}, ${e.message}`;
    if (instOf(b, x) !== before.get(x)) return `${what} to '${x}' changed what is stored`;
  }
  if (b.due.length || b.notes.length !== before.size) return `refused entries arm ${b.due.length} timers, and leave ${b.notes.length} notices`;
  // nor is a value of it read, whose variables are dates of the old rules
  {
    const run = stores(), a = turn(durOther, others(gReads), run(), 1, at), late = (t: Turn, x: string) => t.dr.read(x, "cli", "Late", [`${H}4:00`]);
    a.dr.receive("e", "cli", "Ping", [], { id: "p" });
    if (late(a, "e").value !== true) return "the version that stored an instance does not read it";
    const b = turn(D, gReads, run(), 2, at + MIN), was = instOf(b, "e"), e = thrown(() => late(b, "e"));
    if (e?.code !== STORED || instOf(b, "e") !== was) return `a read of an instance stored under other rules: ${e ? `${String(e.code)} ${e.message}` : "a value"}`;
    b.dr.receive("f", "cli", "Ping", [], { id: "p" });
    if (late(b, "f").value !== true) return "a read of another instance beside it is refused";
  }
  // a retry of what the old run took is answered from its record
  const acks: boolean[] = [], again = b.dr.receive("armed", "cli", "Go", [`${H}4:00`], { id: "g1", retry: true, ack: (_d, replayed) => { acks.push(replayed === true); } });
  if (again.outcome !== "received" || acks.join() !== "true") return `a retry of a message taken before: ${JSON.stringify(again)}, ${acks.join()}`;
  // a snapshot is of the state as committed
  if (b.dr.snapshot("idle").now !== at) return `a snapshot passes time to an instance of other rules: ${b.dr.snapshot("idle").now} and not ${at}`;
  // the message the old run committed is handed again, and settled; the instance keeps the rules it has
  const h = b.handed.find((x) => x.entity === "sent");
  if (!h) return "a message committed under the old rules is not handed";
  h.done("unknown"); b.dr.wake("sent");
  const h2 = b.handed.filter((x) => x.entity === "sent").at(-1)!;
  if (h2 === h) return "a wake does not hand it again";
  h2.done("taken");
  const inst = b.dr.payload("sent")!.inst as RuntimeT.InstanceData & { rules?: { sha256: string }[] };
  if (inst.inflight.some(([, ids]) => ids.length) || inst.rules?.[0].sha256 !== othersHash) return `the settlement leaves ${JSON.stringify([inst.inflight, inst.rules])}`;
  // the same, settled by the operator
  const byWord = b.handed.find((x) => x.entity === "asked");
  if (!byWord) return "a message committed under the old rules is not handed";
  const word = thrown(() => b.dr.settleUnit("asked", { unit: byWord.unit, as: "taken", reason: "the receiver has it", log: () => {} }));
  if (word) return `the operator's settlement: ${String(word.code)} ${word.message}`;
  const told = b.dr.payload("asked")!.inst as typeof inst;
  if (told.inflight.some(([, ids]) => ids.length) || told.rules?.[0].sha256 !== othersHash) return `the operator's settlement leaves ${JSON.stringify([told.inflight, told.rules])}`;
  // a new instance beside them, under the new rules
  b.dr.receive("fresh", "cli", "Go", [`${H}4:00`], { id: "f1" });
  if (b.due.length !== 1 || b.due[0].at !== T("2027-03-28T02:00Z")) return `a new instance beside them: ${JSON.stringify(b.due)}`;
  // the old version goes on where it was: its timers at their instants, the messages refused meanwhile taken; and it does not take the new one's
  const c = turn(durOther, gOther, run(), 3, at + 2 * MIN), its = c.due.filter((t) => t.entity === "armed");
  if (its.length !== 1 || its[0].at !== old.at || c.due.some((t) => t.entity === "fresh")) return `the old version arms ${JSON.stringify(c.due)}`;
  c.dr.receive("idle", "cli", "Ping", [], { id: "new" });
  c.at = old.at;
  const f = c.dr.fire("armed", "T", its[0].generation);
  if (f.outcome !== "received") return `the timer under the version that stored it: ${JSON.stringify(f)}`;
  return thrown(() => c.dr.receive("fresh", "cli", "Ping", []))?.code === STORED ? null : "the old version takes the instance of the new one";
}
/** over HTTP: a step refused, of an instance of the module's own rules, whose onViolation passes on the refusal of another
 *  runtime of the host's, and one whose clock does (no error of a hook ends a step of the adapter; the clock's does): an error
 *  of the host, not this instance's */
const gBad = await loadGenerated(load(`${PARIS}\ncontract C { message Bad  message Ans  protocol { initial I  I ? Bad -> W  W ! Ans -> I } }\nservice S {\n  tz ${REL}\n  provides cli: C\n}\n`, "component X for S {\n  var d: D\n  on cli?Bad { d = now(D)  send cli!Ans  send cli!Ans }\n}\n"), tmp, `m${++made}`);
async function foreignRefusal(serve: typeof serveDurable, R: Rt): Promise<string | null> { return (await foreignFrom("onViolation", serve, R)) ?? foreignFrom("clock", serve, R); }
async function foreignFrom(from: "onViolation" | "clock", serve: typeof serveDurable, R: Rt): Promise<string | null> {
  const at = T("2027-03-28T00:30Z"), mine = host(R, gParis, at), say = console.error;
  mine.rt.receive("q", "cli", "Ping", []);
  const its = { ...mine.rt.exportInstance("q")!, rules: [] };
  let passed = "", asked = false;
  const refuse = () => { try { mine.rt.importInstance("q", its); } catch (e) { passed = String((e as { code?: unknown }).code); throw e; } };
  console.error = () => {};
  const srv = await serve(gBad, { store: newStore(), generation: 1, clock: () => { if (asked && from === "clock") refuse(); return at; }, peers: {}, peerAuth: "none", onBreach: () => {}, onNotice: () => {}, onError: () => {}, onViolation: () => { if (from === "onViolation") refuse(); } });
  try {
    asked = true;
    const r = await fetch(`${srv.url}/v0/e/cli/Bad`, { method: "POST", headers: { "content-type": "application/json", "message-id": "b1" }, body: "{}" }), text = await r.text();
    return passed === STORED && r.status === 500 && r.headers.get("retry-after") === null ? null : `the refusal of another runtime, thrown by ${from} (${passed || "none"}): ${r.status} ${text}`;
  } finally { console.error = say; await srv.close(); }
}
/** the rest of 3.7's entries on such an instance: a pending breach, a contract timeout, what is answered before the refusal, a
 *  message settled lost, and the one notice */
function storedEntries(R: Rt, D: Dur, stores: () => () => StoreT.Store): string | null {
  const at = T("2027-03-28T00:30Z"), run = stores();
  // the old run has no onBreach: what its monitor finds (its rules are not the host's) stays pending; it keeps few records
  const a = turn(durOther, others(gLapse), run(), 1, at, { onBreach: undefined, horizon: 1 });
  a.dr.receive("e", "cli", "Go", [], { id: "g1", from: "SQ", generation: 5 });
  a.dr.receive("e", "cli", "Beat", [], { id: "g2", from: "SQ", generation: 5 });
  const lapse = a.due.find((t) => "port" in t) as Extract<RuntimeT.Scheduled, { port: string }> | undefined, before = instOf(a, "e");
  if (!lapse || a.dr.payload("e")!.breaches.length !== 1) return `the old run: ${JSON.stringify([a.due, a.dr.payload("e")!.breaches])}`;
  a.dr.stop();
  const b = turn(D, gLapse, run(), 2, at + MIN, { horizon: 1, copies: () => false });
  if (b.due.length) return `the restart arms a contract timeout of other rules: ${JSON.stringify(b.due)}`;
  if (b.breaches.length !== 1 || !/^tz_rules_differ/.test(b.breaches[0])) return `the breach the old run left pending, at the restart: ${JSON.stringify(b.breaches)}`;
  b.at = lapse.at;
  const code = (f: () => unknown) => { const e = thrown(f); return e === null ? "taken" : e instanceof D.StaleGeneration ? "fenced" : e instanceof R.StepError ? `finding: ${e.message}` : String(e.code); };
  const late = code(() => b.dr.timeout("e", lapse.port, lapse.msg, lapse.generation, lapse.key));
  if (late !== STORED || instOf(b, "e") !== before) return `a contract timeout of an instance of other rules: ${late}`;
  // a stale run of the sender is told so, whatever the instance's rules; and a message whose record is gone is not run again
  const stale = code(() => b.dr.receive("e", "cli", "Beat", [], { id: "z", from: "SQ", generation: 4 })), staleUnit = code(() => b.dr.receiveUnit("e", "cli", [{ msg: "Beat", values: [], id: "z" }], { from: "SQ", generation: 4 }));
  if (stale !== "fenced" || staleUnit !== "fenced") return `a request of a stale run of its sender: ${stale}, and in a unit ${staleUnit}`;
  const gone = code(() => b.dr.receive("e", "cli", "Go", [], { id: "g1", retry: true }));
  if (!/^finding: /.test(gone)) return `a retry of a message whose record left the horizon: ${gone}`;
  // marked again, and paid: the notice is not given again
  b.dr.owe("e"); b.dr.wake("e");
  if (b.notes.filter((n) => n.includes(STORED)).length !== 1) return `the notices about an instance paid twice: ${JSON.stringify(b.notes)}`;
  const down = () => b.handed.filter((h) => h.queue.port === "down"), left = () => (b.dr.payload("e")!.inst as RuntimeT.InstanceData).inflight.reduce((n, [, ids]) => n + ids.length, 0), had = left();
  down()[0]?.done("taken");
  const next = down().at(-1), e = next && down().length > 1 ? thrown(() => next.done("lost")) : { message: `${down().length} hand-offs` };
  const inst = b.dr.payload("e")!.inst as RuntimeT.InstanceData & { rules?: { sha256: string }[] };
  return e || left() !== had - 2 || inst.rules?.[0].sha256 !== othersHash ? `a message settled lost: ${e?.message}, leaves ${JSON.stringify([inst.inflight, inst.rules])}` : null;
}
const gSender = await loadGenerated(load("contract In { message Do  protocol { initial I  I ? Do -> I } }\ncontract C { message Ping  protocol { initial I  I ? Ping -> I } }\nservice S {\n  provides in: In\n  requires cli: C\n}\n", "component X for S {\n  on in?Do { send cli!Ping }\n}\n"), tmp, `m${++made}`);
/** over HTTP: a message to such an instance is answered 503, to be sent again, and nothing of it is recorded */
/** the same with the order of item 9 (a host that gives `cors`), whose answers are its own */
const ordered = (serve: typeof serveDurable): typeof serveDurable => (g, o) => serve(g, { ...o, cors: { origins: ["https://shop.example"] } } as never);
async function storedOverHttp(serve: typeof serveDurable): Promise<string | null> {
  const at = T("2027-03-28T00:30Z"), st = newStore(), a = turn(durOther, gOther, st, 1, at, { horizon: 1 });
  a.dr.receive("e", "cli", "Ping", [], { id: "p1", from: "SQ", generation: 2 });
  a.dr.receive("e", "cli", "Go", ["2027-03-28T04:00"], { id: "g1", from: "SQ", generation: 2 });
  const errors: string[] = [], srv = await serve(gParis, { store: st, generation: 2, clock: () => at + 10 * HOUR, peers: {}, peerAuth: "none", onBreach: () => {}, onNotice: () => {}, onError: (e) => { errors.push(e.message); }, horizon: 1 });
  try {
    const post = async (id: string, msg: string, body: unknown) => { const r = await fetch(`${srv.url}/v0/e/cli/${msg}`, { method: "POST", headers: { "content-type": "application/json", "message-id": id }, body: JSON.stringify(body) }); return { status: r.status, wait: r.headers.get("retry-after"), body: (await r.json()) as { outcome?: string; code?: string } }; };
    for (let k = 0; k < 2; k++) { const r = await post("n1", "Ping", {}); if (r.status !== 503 || r.wait !== "60" || r.body.code !== STORED || r.body.outcome !== "refused") return `a message over HTTP: ${JSON.stringify(r)}`; }
    // a unit of a durable VIZ sender: a 503 with this store's fencing headers, which it takes as a deferral (durable-op6.md 11.5)
    const u = await fetch(`${srv.url}/v0/e/cli`, { method: "POST", headers: { "content-type": "application/json", "viz-store": "SQ", "viz-generation": "2" }, body: JSON.stringify({ messages: ["u1", "u2"].map((id) => ({ message: "Ping", id, fields: {} })) }) });
    if (u.status !== 503 || u.headers.get("retry-after") !== "60" || !u.headers.get("viz-store") || ((await u.json()) as { code?: string }).code !== STORED) return `a unit over HTTP: ${u.status}, ${u.headers.get("viz-store")}`;
    // of a stale run of that sender: fenced, whatever the instance's rules; and a message whose record is gone is not run again
    const old = await fetch(`${srv.url}/v0/e/cli`, { method: "POST", headers: { "content-type": "application/json", "viz-store": "SQ", "viz-generation": "1" }, body: JSON.stringify({ messages: [{ message: "Ping", id: "u3", fields: {} }] }) });
    if (old.status !== 412) return `a unit of a stale run over HTTP: ${old.status} ${await old.text()}`;
    const gone = await post("p1", "Ping", {});
    if (gone.status !== 500 || gone.body.code !== "runtime.recorded_not_run") return `a message whose record left the horizon, over HTTP: ${JSON.stringify(gone)}`;
    const again = await post("g1", "Go", { d: "2027-03-28T04:00" });
    if (again.status !== 200) return `a retry of a message taken before, over HTTP: ${JSON.stringify(again)}`;
    // a sender of serveHttp knows that the message was not taken: it makes its `attempts`, then tells its host that it is lost
    const lost: string[] = [], http = await serveHttp(gSender, {}, { peers: { cli: srv.url }, attempts: 3, retryDelay: 1, onLost: (m, why) => { lost.push(`${m.msg}: ${why}`); } });
    try { http.runtime.receive("e", "in", "Do", []); for (let k = 0; k < 100 && !lost.length; k++) await new Promise((r) => setTimeout(r, 10)); } finally { await http.close(); }
    if (lost.join() !== "Ping: HTTP 503 runtime.tz_stored_mismatch") return `a message of a serveHttp sender: ${lost.join() || "not lost"}`;
    await new Promise((r) => setTimeout(r, 50));
    return errors.length ? `the adapter fires a timer of other rules: ${errors.join("; ")}` : null; // (its deadline is past at this clock)
  } finally { await srv.close(); }
}

// ---------------------------------------------------------------- the monitor of A-TZ1a (Q7)

const RealFormat = Intl.DateTimeFormat, realParts = RealFormat.prototype.formatToParts;
/** Runs `f` on a host whose tz data gives `zone` (or each zone of a list) an offset `skew(t)` ms above the real one, or (null) has no such zone */
function onHost<X>(zone: string | string[], skew: ((t: number) => number) | null, f: () => X): X {
  if (skew) RealFormat.prototype.formatToParts = function (this: Intl.DateTimeFormat, d?: Date | number) {
    const t = Number(d); return realParts.call(this, [zone].flat().includes(this.resolvedOptions().timeZone) ? t + skew(t) : t);
  } as typeof realParts;
  else (Intl as { DateTimeFormat: unknown }).DateTimeFormat = function (l: string, o: Intl.DateTimeFormatOptions) { if (o.timeZone === zone) throw new RangeError(`Invalid time zone specified: ${zone}`); return new RealFormat(l, o); };
  try { return f(); } finally { RealFormat.prototype.formatToParts = realParts; (Intl as { DateTimeFormat: unknown }).DateTimeFormat = RealFormat; }
}
/** The zones of the monitor's cases are read by no other part of this test: a runtime keeps what the host has for a zone.
 *  Their rules at these instants are in every release a supported Node has. (Over HTTP no peer is there for what the timer sends, which is then lost: the service says that it may be) */
const gRome = await gen(`${hours("Europe/Rome", "2024-06-01T00:00", "2024-06-02T00:00")}\ntype E = date 1d in @2024-06-01 .. @2024-06-03 zone Europe/Rome`,
  COMP.replace("var d: D", "var d: D\n  var e: E").replace("on cli?Ping { d = now(D) }", "on cli?Ping { d = now(D)  e = now(E) }"), "  faults { loss any on cli }\n");
const PAIR = "contract C { message Ping  message Fired  protocol { initial I  I ? Ping -> I  I ! Fired -> I } }";
const two = (a: string, b: string): Promise<Generated> => loadGenerated(load(`type A = date 1h in @2024-06-01T00:00 .. @2024-06-02T00:00 zone ${a}\ntype B = date 1h in @2024-06-01T00:00 .. @2024-06-02T00:00 zone ${b}\n${PAIR}\nservice S {\n  tz ${REL}\n  provides cli: C\n}\n`,
  "component X for S {\n  var a: A\n  var b: B\n  on cli?Ping { a = now(A)  b = now(B) }\n}\n"), tmp, `m${++made}`);
const gTwo = await two("Europe/Helsinki", "Europe/Dublin"), gBeside = await two("+05:00", "Europe/Dublin"), gBeside2 = await two("+05:00", "+01:00");
/** a contract timeout an hour after a message */
const gLate = await loadGenerated(load(`${hours("Europe/Rome", "2024-06-01T00:00", "2024-06-02T00:00")}\ncontract C { message Ping  protocol { initial I  I ? Ping -> I } }\ncontract B { key exchange  message Req  message Late  message Ok  queue 1  protocol { initial I  I ? Req -> W  W ! Ok -> E  W after 1h ! Late -> E } }\nservice S {\n  tz ${REL}\n  provides cli: C\n  requires be: B\n  time { timer lag 0ms }\n}\n`,
  "component X for S {\n  var d: D\n  on cli?Ping { d = now(D)  send be!Req }\n  on be?Ok { }\n  on be?Late { }\n}\n"), tmp, `m${++made}`);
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
    // the host agrees again: the episode ends
    h.at = at + 3 * HOUR; step();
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
    if (!(v.outcome === "violation" && v.breach?.length === 1 && /^outside_date_range/.test(v.breach[0]))) return `outside the range: ${JSON.stringify(v)}`;
    // a step refused outside the range says nothing of the host: the episode before it goes on after it
    const k = host(R, gRome, at);
    k.rt.tick("e"); k.at = at + 100 * DAY; k.rt.receive("e", "cli", "Ping", []); k.at = at + 2 * HOUR; k.rt.receive("e", "cli", "Ping", []);
    const tz = k.calls.filter((c) => /^tz_rules_differ/.test(c)).length;
    return tz === 1 && k.calls.length === 2 ? null : `an episode, a step outside the range, a step inside it: ${said(k)}`;
  });
  if (bad) return bad;
  // each entity has its own episode, and each zone; a clock with a fixed offset beside them has none
  bad = onHost("Europe/Dublin", () => HOUR, () => {
    const h = host(R, gTwo, at), names = () => h.calls.map((c) => /gives (\S+) /.exec(c)?.[1]).join();
    h.rt.receive("e", "cli", "Ping", []);
    if (names() !== "Europe/Dublin") return `two zones, the host's second one differs: ${said(h)}`;
    h.rt.receive("f", "cli", "Ping", []);
    if (names() !== "Europe/Dublin,Europe/Dublin") return `two entities where the host differs: ${said(h)}`;
    const b = host(R, gBeside, at);
    b.rt.receive("e", "cli", "Ping", []);
    return b.calls.length === 1 && / \+02:00, and tz .* \+01:00$/.test(b.calls[0]) ? null : `a zone beside a fixed offset: ${said(b)}`;
  });
  if (bad) return bad;
  // two zones that differ at the same time are two episodes, begun by one step and going on by the next
  bad = onHost(["Europe/Helsinki", "Europe/Dublin"], () => HOUR, () => {
    const h = host(R, gTwo, at);
    h.rt.receive("e", "cli", "Ping", []);
    h.rt.receive("e", "cli", "Ping", []);
    const names = h.calls.map((c) => /gives (\S+) /.exec(c)?.[1]).join();
    return names === "Europe/Helsinki,Europe/Dublin" ? null : `two zones that differ at once: ${said(h)}`;
  });
  if (bad) return bad;
  { const b = host(R, gBeside, at); b.rt.receive("e", "cli", "Ping", []); if (b.calls.length) return `a zone beside a fixed offset, a host that agrees: ${said(b)}`; }
  // a timer, and a timeout, that find the difference first
  bad = onHost("Europe/Rome", (t) => (t >= at + HOUR ? HOUR : 0), () => {
    for (const [what, g] of [["timer", gRome], ["timeout", gLate]] as [string, Generated][]) {
      const h = host(R, g, at);
      if (what === "timer") h.rt.receive("e", "cli", "Go", ["2024-06-01T13:00"]); else h.rt.receive("e", "cli", "Ping", []);
      const s = h.due.at(-1)!;
      if (h.calls.length || s?.at !== at + HOUR) return `a ${what} armed for an hour later: ${JSON.stringify(s)}, ${said(h)}`;
      h.at = s.at;
      const d = "timer" in s ? h.rt.fire("e", s.timer, s.generation) : h.rt.timeout("e", s.port, s.msg, s.generation);
      if (d.outcome !== "received" || d.breach?.length !== 1 || !/^tz_rules_differ/.test(d.breach[0]) || h.calls.length !== 1) return `a ${what} that finds the difference first: ${JSON.stringify(d)}, ${said(h)}`;
    }
    return null;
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
/** Theorem 3 (i), a zone under another name: an episode of A5 is of the rules, so it goes on where the zone's name changed */
/** (the clock of a fixed offset comes first: a clock's place in the ledger is its place in the record, which has the named zones alone; the
 *  step of Nope is refused, so a unit with it is refused whole) */
const renames = (a: string, b: string) => loadGenerated(load(`type F = date 1h in @2024-06-01T00:00 .. @2024-06-02T00:00 zone +01:00\n${["A", "B"].map((n, k) => `type ${n} = date 1h in @2024-06-01T00:00 .. @2024-06-02T00:00 zone ${[a, b][k]}`).join("\n")}\ncontract C { message Ping  message Go  message Nope  message Zed  protocol { initial I  I ? Ping -> I  I ? Go -> K  K ! Zed -> I  I ? Nope -> I } }\nservice S {\n  tz ${REL}\n  provides cli: C\n}\n`,
  "component X for S {\n  var f: F\n  var a: A\n  var b: B\n  on cli?Ping { f = now(F)  a = now(A)  b = now(B) }\n  on cli?Go { }\n  on cli?Nope { send cli!Zed }\n}\n"), tmp, `m${++made}`);
const gBefore = await renames("Europe/Paris", "Europe/Helsinki"), gAfter = await renames("Europe/Andorra", "Europe/Helsinki");
/** the names of two clocks of the same rules before and after a release: one renamed, one name split in two, two merged into
 *  one of them or into a third, and the two exchanged */
const NAMES: [string, [string, string], [string, string]][] = [
  ["renamed", ["Europe/Paris", "Europe/Paris"], ["Europe/Andorra", "Europe/Andorra"]], ["split", ["Europe/Paris", "Europe/Paris"], ["Europe/Andorra", "Europe/Paris"]],
  ["merged", ["Europe/Paris", "Europe/Andorra"], ["Europe/Andorra", "Europe/Andorra"]], ["merged under a third", ["Europe/Paris", "Europe/Andorra"], ["Europe/Madrid", "Europe/Madrid"]],
  ["exchanged", ["Europe/Paris", "Europe/Andorra"], ["Europe/Andorra", "Europe/Paris"]],
];
const gNames = new Map<string, Generated>();
for (const p of new Set(NAMES.flatMap(([, a, b]) => [a.join(), b.join()]))) gNames.set(p, await renames(...(p.split(",") as [string, string])));
/** each episode of each clock told once, by a report that names its zone, and nothing else told, over every change of names and
 *  every set of zones for which the host differs, before the release, after it, and back at the old one; `old`: the ledger as
 *  it was stored by names. Of the 0.1 runtime (a step), and of the durable one (a step, or a unit refused and then a step) */
function episodes(R: Rt, D: Dur): string | null {
  const at = T("2024-06-01T10:00Z"), zones3 = ["Europe/Paris", "Europe/Andorra", "Europe/Madrid"], sets = [...Array(8).keys()].map((m) => zones3.filter((_z, k) => m & (1 << k)));
  let away: string[] = [];
  RealFormat.prototype.formatToParts = function (this: Intl.DateTimeFormat, d?: Date | number) { return realParts.call(this, Number(d) + (away.includes(this.resolvedOptions().timeZone) ? HOUR : 0)); } as typeof realParts;
  try {
    for (const [what, before, after] of NAMES) for (const [how, old] of [["the 0.1 runtime", false], ["the 0.1 runtime", true], ["the durable runtime", false], ["the durable runtime", true]] as const) {
      const used = (n: string[]) => sets.filter((s) => s.every((z) => n.includes(z)));
      for (const s1 of used(before)) for (const s2 of used(after)) {
        const going = [false, false], said: string[] = [], want: string[] = [], st = newStore();
        let kept: RuntimeT.InstanceData | null = null, g = 0;
        // (one step begins the instance; the second goes on with what the first began)
        for (const [names, set] of [[before, s1], [after, s2], [before, s1]] as [[string, string], string[]][]) {
          away = set;
          const gen = gNames.get(names.join())!, told: string[] = [];
          const seen = () => {
            const news = names.filter((z, k) => set.includes(z) && !going[k]);
            names.forEach((z, k) => { going[k] = set.includes(z); });
            want.push([...new Set(news)].join("+"));
            said.push(told.splice(0).map((x) => /gives (\S+) /.exec(x)?.[1]).join("+"));
          };
          if (how === "the 0.1 runtime") {
            const h = host(R, gen, at, { onBreach: (_x, b) => { told.push(...b); } });
            if (kept) h.rt.importInstance("e", old && kept.tz ? ({ ...kept, tz: byName(kept) } as RuntimeT.InstanceData) : kept);
            for (let k = 0; k < 2; k++) { h.rt.receive("e", "cli", "Ping", []); seen(); }
            kept = h.rt.exportInstance("e");
          } else {
            const t = turn(D, gen, st, ++g, at, { onBreach: (_x, b) => { told.push(...b); } });
            if (old && g === 1) storesNames(t);
            t.dr.receiveUnit("e", "cli", ["Ping", "Nope"].map((msg) => ({ msg, values: [], id: `${g}${msg}` }))); seen();
            t.dr.receive("e", "cli", "Ping", [], { id: `${g}p` }); seen();
          }
        }
        if (said.join() !== want.join()) return `${how}, two clocks ${what} (${before.join()} to ${after.join()})${old ? ", the ledger stored by names" : ""}, the host off for ${s1.join("+") || "none"}, then ${s2.join("+") || "none"}: told ${said.join()}, not ${want.join()}`;
      }
    }
    return null;
  } finally { RealFormat.prototype.formatToParts = realParts; }
}
/** the durable runtime of `t` stores each ledger by names, as a version before did */
function storesNames(t: Turn): void {
  const inner = (t.dr as unknown as { inner: RuntimeT.Runtime }).inner, real = inner.exportInstance.bind(inner);
  inner.exportInstance = (x) => { const d = real(x); return d?.tz ? ({ ...d, tz: byName(d) } as unknown as RuntimeT.InstanceData) : d; };
}
/** A5's ledger as a version before stored it: the zones' names, by the record */
const byName = (d: RuntimeT.InstanceData): string[] => [...new Set((d.tz ?? []).map((k) => (typeof k === "number" ? d.rules![k].zone : k)))];
function renamed(R: Rt, D: Dur): string | null {
  const at = T("2024-06-01T10:00Z");
  let away = ["Europe/Paris", "Europe/Andorra"];
  RealFormat.prototype.formatToParts = function (this: Intl.DateTimeFormat, d?: Date | number) { return realParts.call(this, Number(d) + (away.includes(this.resolvedOptions().timeZone) ? HOUR : 0)); } as typeof realParts;
  try {
    const h1 = host(R, gBefore, at), step = (h: Host, from: Host | null) => { if (from) h.rt.importInstance("e", from.rt.exportInstance("e")); h.rt.receive("e", "cli", "Ping", []); const n = h.calls.length; h.calls.length = 0; return n; };
    const h2 = host(R, gAfter, at), got = [step(h1, null), step(h2, h1)];
    away = [];
    got.push(step(h2, null));
    away = ["Europe/Paris", "Europe/Andorra"];
    got.push(step(h1, h2), step(h2, h1));
    if (got.join() !== "1,0,0,1,0") return `one episode over a rename, its end under the new name, and another under the old: reported ${got.join()} times, not 1,0,0,1,0`;
    // a ledger stored by names, of the first of the two zones: a refused unit that finds nothing new leaves it as it was; and a
    // settlement of an instance of other rules writes back the ledger and the record it was given
    {
      const was = { ...h1.rt.exportInstance("e")!, tz: ["Europe/Paris"] } as RuntimeT.InstanceData, u = host(R, gAfter, at);
      u.rt.importInstance("e", was); u.rt.receive("e", "cli", "Ping", []);
      const text = JSON.stringify(was);
      if (u.calls.length || JSON.stringify(u.rt.observed("e", was, [])) !== text) return `a refused unit on a ledger stored by names: ${JSON.stringify([u.calls, was.tz, u.rt.observed("e", was, [])?.tz])}`;
      const theirs = { ...h1.rt.exportInstance("e")!, tz: [1], rules: was.rules!.map((r) => ({ ...r, sha256: othersHash })) };
      u.rt.importInstance("e", theirs, true);
      const back = u.rt.exportInstance("e")!;
      if (JSON.stringify([back.tz, back.rules]) !== JSON.stringify([theirs.tz, theirs.rules])) return `a settlement of an instance of other rules: ${JSON.stringify([back.tz, back.rules])}`;
    }
    // a tick on a ledger stored by names, of the clocks that differ still, commits nothing (durable-proof.md 3.7)
    {
      const kept = newStore(), t1 = turn(D, gBefore, kept, 1, at);
      storesNames(t1);
      for (const id of ["a1", "a2"]) t1.dr.receive("e", "cli", "Ping", [], { id });
      const was = instOf(t1, "e"), t2 = turn(D, gBefore, kept, 2, at);
      t2.dr.tick("e"); t2.dr.tick("e");
      if (!/"tz":\["Europe\/Paris"\]/.test(was) || instOf(t2, "e") !== was || t2.breaches.length) return `ticks on a ledger stored by names: ${was}, then ${instOf(t2, "e")}, told ${JSON.stringify(t2.breaches)}`;
    }
    // the durable runtime: a refused unit that finds nothing new leaves what is stored, and one that finds the other zone's keeps both
    const st = newStore(), a = turn(D, gBefore, st, 1, at);
    a.dr.receive("e", "cli", "Ping", [], { id: "a1" }); a.dr.receive("e", "cli", "Ping", [], { id: "a2" });
    const b = turn(D, gAfter, st, 2, at), was = instOf(b, "e");
    const unit = (n: string) => b.dr.receiveUnit("e", "cli", ["Ping", "Nope"].map((msg) => ({ msg, values: [], id: n + msg }))).outcome;
    const one = unit("u"), same = instOf(b, "e") === was;
    away.push("Europe/Helsinki");
    const two = unit("v"), left = b.dr.payload("e")!.inst as { tz?: number[] };
    b.dr.receive("e", "cli", "Ping", [], { id: "b1" }); b.dr.receive("e", "cli", "Ping", [], { id: "b2" });
    return a.breaches.length === 1 && one === "refused" && two === "refused" && same && left.tz?.join() === "0,1" && b.breaches.length === 1 && /gives Europe\/Helsinki/.test(b.breaches[0]) ? null
      : `a refused unit after a rename: ${JSON.stringify([a.breaches, one, same, two, left.tz, b.breaches])}`;
  } finally { RealFormat.prototype.formatToParts = realParts; }
}
/** a timer the HTTP adapter fires finds the difference first (no other path of the adapter's own): the clock is the test's,
 *  and stands before the difference until the request that arms the timer is answered */
async function adapterTimer(serve: typeof serveHttp): Promise<string | null> {
  const errors: string[] = [], seen: string[] = [], at = T("2024-06-01T10:59:59.950Z");
  let now = at;
  RealFormat.prototype.formatToParts = function (this: Intl.DateTimeFormat, d?: Date | number) { return realParts.call(this, Number(d) + (Number(d) >= at + 50 ? HOUR : 0)); } as typeof realParts;
  try {
    const srv = await serve(gRome, { clock: () => now, onBreach: (_e, b) => { seen.push(...b); } }, { peers: {}, onError: (e) => { errors.push(e.message); } });
    try {
      const res = await fetch(`${srv.url}/v0/e/cli/Go`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ d: "2024-06-01T13:00" }) });
      await res.arrayBuffer();
      if (res.status !== 200 || seen.length) return `the request that arms the timer: ${res.status}, ${JSON.stringify(seen)}`;
      now = at + 50;
      for (let k = 0; k < 50 && !seen.length; k++) await new Promise((r) => setTimeout(r, 20));
    } finally { await srv.close(); }
    return seen.length === 1 && /^tz_rules_differ: at 2024-06-01T11:00:00\.000Z/.test(seen[0]) && !errors.length ? null : `a timer the HTTP adapter fires where the host differs: ${JSON.stringify(seen)}; ${JSON.stringify(errors)}`;
  } finally { RealFormat.prototype.formatToParts = realParts; }
}
console.log("[an instance stored under other rules (O5)]");
for (const [name, stores] of [["the reference store", inMemory], ["the engine", onEngine]] as const) { const bad = storedRules(runtime, durable, stores); line(bad === null, bad ? `${name}: ${bad}` : `${name}: equal hashes go on under another release; other hashes: no step from any entry, nothing lost, and the old version goes on`); }
for (const [name, stores] of [["the reference store", inMemory], ["the engine", onEngine]] as const) { const bad = storedEntries(runtime, durable, stores); line(bad === null, bad ? `${name}: ${bad}` : `${name}: a pending breach reported, no contract timeout armed or taken, a stale run fenced, a finding thrown, one notice, a message settled lost`); }
for (const on of ["", "on VIZ's engine, "]) { const all = async () => (await storedOverHttp(serveDurable)) ?? (await storedOverHttp(ordered(serveDurable))) ?? (await foreignRefusal(serveDurable, runtime)), bad = await (on ? engineStores(all) : all()); line(bad === null, on + (bad ?? "over HTTP: 503 and Retry-After, a stale run fenced, a finding, a retry answered from its record, no timer fired; another runtime's refusal is a 500")); }
for (const on of ["", "on VIZ's engine, "]) { const all = async () => episodes(runtime, durable) ?? renamed(runtime, durable), bad = await (on ? engineStores(all) : all()); line(bad === null, on + (bad ?? "a zone renamed, split in two names or merged with another of the same rules: each clock's episode goes on, ends and begins on its own, told once")); }

console.log("[Q7: the host's tz data against the pinned table]");
{
  const bad = monitored(runtime, 0);
  line(bad === null, bad ?? "an hour apart, or no data: reported once an episode of an entity and a zone, by a message, a timer, a timeout, a tick or a restored instance, and no step follows the host");
  const late = await adapterTimer(serveHttp);
  line(late === null, late ?? "a timer the HTTP adapter fires finds the difference, which the request before it did not: reported once");
  // the reading itself, against instants whose offsets every release has had for decades
  const known: [string, string, string][] = [["Europe/Paris", "2020-07-01T00:00Z", "+02:00"], ["Europe/Paris", "1911-03-01T00:00Z", "+00:09:21"], ["America/St_Johns", "2020-01-01T00:00Z", "-03:30"], ["Asia/Kolkata", "2020-01-01T23:59:59.999Z", "+05:30"], ["America/New_York", "1000-01-01T00:00Z", "-04:56:02"], ["America/New_York", "0001-01-01T00:00Z", "-04:56:02"]];
  const wrong = known.filter(([z, t, o]) => { const h = hostOffset(z, T(t)); return h === null || dates.offsetText(h) !== o; });
  line(!wrong.length, wrong.length ? `the host's offset: ${wrong.map(([z, t]) => `${z} at ${t}: ${hostOffset(z, T(t))}`).join("; ")}` : "the host's offset is read to the second, before 1970 and before 1582 too");
  line(hostOffset("Nowhere/Land", 0) === null && hostOffset("Europe/Paris", NaN) === null, "a zone the host does not know, or an instant it does not take, is no data, not an error");
}

// ---------------------------------------------------------------- the mutations

type Gate = "module" | "rules" | "timers" | "edges" | "loads" | "monitor" | "adapter" | "stored" | "entries" | "storedHttp" | "renamed" | "again";
const MUTANTS: (Mutation & { gate: Gate | null })[] = [
  { gate: null, name: "none", file: "lang/zones.ts", from: '.digest("hex")', to: '.digest("hex")' },
  { gate: "rules", name: "the hash without the first instant", file: "lang/zones.ts", from: "[r.from, r.u, r.o]", to: "[r.u, r.o]" },
  { gate: "rules", name: "the hash without the transitions", file: "lang/zones.ts", from: "[r.from, r.u, r.o]", to: "[r.from, r.o]" },
  { gate: "rules", name: "the hash without the offsets", file: "lang/zones.ts", from: "[r.from, r.u, r.o]", to: "[r.from, r.u]" },
  { gate: "rules", name: "the rules end a stretch early", file: "lang/dates.ts", from: "u: z.u.slice(a, b), o: z.o.slice(a, b + 1)", to: "u: z.u.slice(a, Math.max(a, b - 1)), o: z.o.slice(a, Math.max(a + 1, b))" },
  { gate: "rules", name: "the hash of the whole table", file: "lang/dates.ts", from: "u: z.u.slice(a, b), o: z.o.slice(a, b + 1)", to: "u: z.u.slice(a), o: z.o.slice(a)" },
  { gate: "rules", name: "the hash of offsets rounded to minutes", file: "lang/zones.ts", from: "JSON.stringify([r.from, r.u, r.o])", to: "JSON.stringify([r.from, r.u, r.o.map((x) => Math.round(x / 60000))])" },
  { gate: "rules", name: "the hash without the stretches that hold no label's first instant", file: "lang/zones.ts", from: "export function zoneRef(s: DateSpec & { zone: NamedZone }): ZoneRef {\n  const r = spanRules(s);", to: "import { unitStart } from \"./dates.js\";\nexport function zoneRef(s: DateSpec & { zone: NamedZone }): ZoneRef {\n  const r0 = spanRules(s), kept = r0.o.map((_o, k) => { for (let L = 0; L <= s.n; L++) { const f = unitStart(L, s); if (f >= (r0.u[k - 1] ?? -Infinity) && f < (r0.u[k] ?? Infinity)) return true; } return false; });\n  const r = { from: r0.from, u: r0.u.filter((_u, k) => kept[k + 1]), o: r0.o.filter((_o, k) => kept[k]) };" },
  { gate: "edges", name: "the ranges end with the first clock's", file: "run/step.ts", from: "if (!(rel >= 0 && rel < cl.span)) return false;", to: "if (!(rel >= 0 && rel < (cl.cs[0].zone ? unitStart(cl.cs[0].n, cl.cs[0] as never) : unitStart(0, cl.cs[0] as never) + cl.cs[0].n * cl.cs[0].g) - cl.from)) return false;" },
  { gate: "edges", name: "a window counts the units that are not empty", file: "run/step.ts", from: "      if (d < today + t.win.lo || d > today + t.win.hi) {", to: "      let top = today;\n      for (let q = 0; q < t.win.hi && top < t.n;) { top++; if (top >= t.n || unitStart(top + 1, t as never) > unitStart(top, t as never)) q++; }\n      if (d < today + t.win.lo || d > top) {" },
  { gate: "module", name: "the validator compares the types without their zones", file: "gen/validate/index.ts", from: "deepEq(types.get(n.v), inModule(t))", to: "deepEq({ ...(types.get(n.v) as object), zone: 0 }, { ...(inModule(t) as object), zone: 0 })" },
  { gate: "module", name: "the validator computes the hash of the zone's name", file: "gen/model.ts", from: "mapZones(x, (t) => zoneRef(", to: "mapZones(x, (t) => ((r) => ({ ...r, sha256: r.name }))(" },
  { gate: "timers", name: "a timer at a date armed at absStart + d G", file: "run/step.ts", from: "this.clock.make(unitStart(op.date, this.dclocks[c]) - done.now!)", to: "this.clock.make(unitStart(0, this.dclocks[c]) + op.date * this.dclocks[c].g - done.now!)" },
  { gate: "again", name: "now(D) of a step is what the wall clock shows", file: "runtime/index.ts", from: "    this.sem.syncDates(s);\n    this.observeLag(inst, s, now, fresh);\n    // an entry", to: "    this.sem.syncDates(s);\n    this.sem.clocks?.cs.forEach((c, i) => { if (c.zone) s.dk!.t[i] = Math.floor((now + this.sem.clocks!.offsetAt(i, now)! - c.a) / c.g); });\n    this.observeLag(inst, s, now, fresh);\n    // an entry" },
  { gate: "loads", name: "the runtime skips the hash check", file: "runtime/index.ts", from: "if (hash !== mine) throw", to: "if (false) throw" },
  { gate: "loads", name: "the runtime skips the release check", file: "runtime/index.ts", from: "if (release !== tzRelease()) throw", to: "if (false) throw" },
  { gate: "loads", name: "the zones are looked up before the version is checked", file: "runtime/index.ts", from: "    checkModuleVersion(generated);\n    // item 4", to: "    // item 4" },
  { gate: "loads", name: "the runtime does not check the release of the service's record", file: "runtime/index.ts", from: "if (tz && tz.release !== tzRelease()) throw", to: "if (false) throw" },
  { gate: "loads", name: "the runtime does not check the zones of the service", file: "runtime/index.ts", from: "serviceFromData(withTables(generated.service))", to: "serviceFromData(generated.service)" },
  { gate: "loads", name: "the runtime does not check the zones of the variables", file: "runtime/index.ts", from: "variables: generated.component.variables }) as", to: "variables: [] }) as" },
  { gate: "loads", name: "the hash of the module and the runtime's exchanged in the refusal", file: "runtime/index.ts", from: "throw mismatch(name, hash, mine,", to: "throw mismatch(name, mine, hash," },
  { gate: "loads", name: "a zone the release lacks gives one value twice", file: "runtime/index.ts", from: 'mismatch(name, hash, "none",', to: "mismatch(name, release, tzRelease()," },
  { gate: "stored", name: "an instance of other rules is taken", file: "runtime/index.ts", from: "if (other && !settling) throw other;", to: "" },
  { gate: "stored", name: "only the first clock's hash is compared", file: "runtime/index.ts", from: "n = Math.max(had.length, this.rules.length);", to: "n = Math.min(1, Math.max(had.length, this.rules.length));" },
  { gate: "stored", name: "the hashes compared as a set", file: "runtime/index.ts", from: "had[k]?.sha256 === this.rules[k]?.sha256) k++;", to: "had.length === this.rules.length && this.rules.some((r) => r.sha256 === had[k].sha256)) k++;" },
  { gate: "stored", name: "the clocks of the shorter list alone compared", file: "runtime/index.ts", from: "n = Math.max(had.length, this.rules.length);", to: "n = Math.min(had.length, this.rules.length);" },
  { gate: "stored", name: "an instance with no record is taken", file: "runtime/index.ts", from: "if (!d) return null;\n    const had", to: "if (!d?.rules) return null;\n    const had" },
  { gate: "stored", name: "the release is compared", file: "runtime/index.ts", from: "had[k]?.sha256 === this.rules[k]?.sha256) k++;", to: "had[k]?.sha256 === this.rules[k]?.sha256 && had[k]?.release === this.rules[k]?.release) k++;" },
  { gate: "stored", name: "the name of the zone is compared", file: "runtime/index.ts", from: "had[k]?.sha256 === this.rules[k]?.sha256) k++;", to: "had[k]?.sha256 === this.rules[k]?.sha256 && had[k]?.zone === this.rules[k]?.zone) k++;" },
  { gate: "stored", name: "the record lost when the instance is exported", file: "runtime/index.ts", from: "...(i.rules ? { rules: i.rules } : {}),", to: "" },
  { gate: "stored", name: "a settlement writes the module's rules", file: "runtime/index.ts", from: "...(other || !this.rules.length ? {} : { rules: this.rules })", to: "...(!this.rules.length ? {} : { rules: this.rules })" },
  { gate: "stored", name: "the record keeps the release of the first version", file: "runtime/index.ts", from: "...(other || !this.rules.length ? {} : { rules: this.rules })", to: "...{}" },
  { gate: "stored", name: "the restart arms the timers of other rules", file: "runtime/durable/index.ts", from: "(other ? [] : P.inst?.due ?? [])", to: "(P.inst?.due ?? [])" },
  { gate: "entries", name: "the restart arms the contract timeouts of other rules", file: "runtime/durable/index.ts", from: "(other ? [] : P.inst?.due ?? [])", to: "(P.inst?.due ?? []).filter(([, t]) => !other || !(\"timer\" in t))" },
  { gate: "entries", name: "a contract timeout is taken by an instance of other rules", file: "runtime/durable/index.ts", from: "    this.importFrom(x, D, P);\n    let ds: Delivery[] = [];", to: "    this.importFrom(x, D, P, !inp && /inner\\.timeout/.test(String(run)));\n    let ds: Delivery[] = [];" },
  { gate: "entries", name: "the pending breaches of an instance of other rules are not reported", file: "runtime/durable/index.ts", from: "    for (const b of P.breaches) {\n      if (this.stopped", to: "    if (!other) for (const b of P.breaches) {\n      if (this.stopped" },
  { gate: "entries", name: "a message settled lost is refused", file: "runtime/durable/index.ts", from: "        this.importFrom(x, D, P, true);", to: "        this.importFrom(x, D, P, how !== \"lost\");" },
  { gate: "entries", name: "the notice given at each payment", file: "runtime/durable/index.ts", from: "if (other && !m.told) {", to: "if (other) {" },
  { gate: "entries", name: "the refusal before the fence and the findings (in process)", file: "runtime/durable/index.ts", from: "      let P = this.payloadOf(D);\n      // R3: a message of a store at a generation below", to: "      let P = this.payloadOf(D);\n      { const o = this.inner.otherRules(x, P.inst); if (o && !(inp && inp.retry && inp.ids.length && entriesOf(P.index, inp.port).some((e) => inp.ids.every((id) => e.ids.includes(id))))) throw o; }\n      // R3: a message of a store at a generation below" },
  { gate: "storedHttp", name: "the refusal before the fence and the findings (over HTTP)", file: "runtime/durable/index.ts", from: "      let P = this.payloadOf(D);\n      // R3: a message of a store at a generation below", to: "      let P = this.payloadOf(D);\n      { const o = this.inner.otherRules(x, P.inst); if (o && !(inp && inp.retry && inp.ids.length && entriesOf(P.index, inp.port).some((e) => inp.ids.every((id) => e.ids.includes(id))))) throw o; }\n      // R3: a message of a store at a generation below" },
  { gate: "storedHttp", name: "the refusal of another runtime taken for this one's", file: "runtime/http.ts", from: "const stored = mine && isA(e, OtherRules) && heldBy(e, \"runtime\") === runtime.inner;", to: "const stored = isA(e, OtherRules);" },
  { gate: "renamed", name: "a ledger stored by names is not read", file: "runtime/index.ts", from: "(d.rules ?? []).flatMap((r, k) => (r.zone === z ? [k] : []))", to: "[]" },
  { gate: "renamed", name: "a ledger stored by names is read for the first clock of a zone alone", file: "runtime/index.ts", from: "(d.rules ?? []).flatMap((r, k) => (r.zone === z ? [k] : []))", to: "(d.rules ?? []).flatMap((r, k) => (r.zone === z ? [k] : [])).slice(0, 1)" },
  { gate: "renamed", name: "a clock's episode hidden by that of another clock under its name", file: "runtime/index.ts", from: "const starts = clocks.filter((k) => !inst.tz?.includes(k));", to: "const starts = clocks.some((k) => inst.tz?.includes(k)) ? [] : clocks;" },
  { gate: "renamed", name: "an episode begun for the first clock of its zone alone", file: "runtime/index.ts", from: "(inst.tz ??= []).push(...starts);", to: "(inst.tz ??= []).push(...starts); inst.tz = inst.tz.filter((k) => k !== clocks[1]);" },
  { gate: "renamed", name: "an episode ended for the first clock of its zone alone", file: "runtime/index.ts", from: "inst.tz.filter((k) => !clocks.includes(k)); return; }", to: "inst.tz.filter((k) => k !== clocks[0]); return; }" },
  { gate: "renamed", name: "a clock's place counted with the clocks of a fixed offset", file: "runtime/index.ts", from: "const clocks = this.rules.flatMap((r, k) => (r.zone === name ? [k] : []));", to: "const clocks = cl.cs.flatMap((x, k) => (x.zone?.name === name ? [k] : []));" },
  { gate: "renamed", name: "a tick takes a ledger stored by names for a changed one", file: "runtime/durable/index.ts", from: "tz: i ? clocksOff(i) : []", to: "tz: i?.tz ?? []" },
  { gate: "renamed", name: "a refused unit takes a ledger stored by names for a new observation", file: "runtime/index.ts", from: "clocksOff(d), d.origin,", to: "d.tz ?? [], d.origin," },
  { gate: "stored", name: "the restart says nothing", file: "runtime/durable/index.ts", from: "if (other && !m.told) {", to: "if (false) {" },
  { gate: "stored", name: "a settlement is refused", file: "runtime/durable/index.ts", from: "this.importFrom(x, D, P, true); // (a settlement", to: "this.importFrom(x, D, P); // (a settlement" },
  { gate: "stored", name: "the operator's settlement is refused", file: "runtime/durable/index.ts", from: "this.importFrom(x, D, P, true);\n      for", to: "this.importFrom(x, D, P);\n      for" },
  { gate: "stored", name: "a read of an instance of other rules", file: "runtime/durable/index.ts", from: "this.inner.importInstance(x, inst);\n      return { value", to: "this.inner.importInstance(x, inst, true);\n      return { value" },
  { gate: "stored", name: "a snapshot passes time to it", file: "runtime/durable/index.ts", from: "if (!view.otherRules(entity, inst)) try", to: "try" },
  { gate: "storedHttp", name: "the refusal over HTTP is a 500", file: "runtime/http.ts", from: "const stored = mine && isA(e, OtherRules) && heldBy(e, \"runtime\") === runtime.inner;", to: "const stored = false;" },
  { gate: "storedHttp", name: "the refusal over HTTP is a 500 in the order of item 9", file: "runtime/http.ts", from: "    if (isA(e, OtherRules) && heldBy(e, \"runtime\") === runtime.inner) return", to: "    if (false) return" },
  { gate: "storedHttp", name: "the refusal has no Retry-After", file: "runtime/http.ts", from: 'error: describeThrown(e) }, { "retry-after": STORED_RULES_WAIT }', to: "error: describeThrown(e) }, {}" },
  { gate: "monitor", name: "each zone compared with the first clock's offset", file: "runtime/index.ts", from: "cl.offsetAt(i, now)!", to: "cl.offsetAt(0, now)!" },
  { gate: "monitor", name: "only the first zone compared", file: "runtime/index.ts", from: "seen.has(c.zone.name)) return;", to: "seen.size) return;" },
  { gate: "monitor", name: "an entity's episode hidden by another's", file: "runtime/index.ts", from: "      this.found(fresh, `tz_rules_differ", to: "      if ([...this.instances.values()].some((x) => x !== inst && x.tz?.length)) return;\n      this.found(fresh, `tz_rules_differ" },
  { gate: "monitor", name: "a timer or a timeout does not look at the host", file: "runtime/index.ts", from: "if (this.sem.timed) this.observeClock(inst, now, v, fresh);", to: "if (this.sem.timed) this.observeRange(inst, v, fresh);" },
  { gate: "adapter", name: "a timer the HTTP adapter fires does not look at the host", file: "runtime/index.ts", from: "if (this.sem.timed) this.observeClock(inst, now, v, fresh);", to: "if (this.sem.timed) this.observeRange(inst, v, fresh);" },
  { gate: "monitor", name: "a step outside the ranges ends the episode", file: "runtime/index.ts", from: "if (!out) this.observeZones(inst, now, fresh);", to: "if (!out) this.observeZones(inst, now, fresh); else delete inst.tz;" },
  { gate: "monitor", name: "the monitor off", file: "runtime/index.ts", from: "if (!out) this.observeZones(inst, now, fresh);", to: "" },
  { gate: "monitor", name: "an episode reported at each step", file: "runtime/index.ts", from: "if (!starts.length) return;", to: "" },
  { gate: "monitor", name: "an episode of one zone hides another's", file: "runtime/index.ts", from: "if (!starts.length) return;", to: "if (inst.tz?.length) return;" },
  { gate: "monitor", name: "an episode that never ends", file: "runtime/index.ts", from: "if (host === pinned) { if (inst.tz) inst.tz = inst.tz.filter((k) => !clocks.includes(k)); return; }", to: "if (host === pinned) return;" },
  { gate: "monitor", name: "one report for each clock of the zone", file: "runtime/index.ts", from: "if (!c.zone || seen.has(c.zone.name)) return;", to: "if (!c.zone) return; if (seen.has(c.zone.name)) inst.tz = [];" },
  { gate: "monitor", name: "the episode lost when the instance is exported", file: "runtime/index.ts", from: "...(i.tz?.length ? { tz: i.tz } : {}), ", to: "" },
  { gate: "monitor", name: "the episode lost when the instance is restored", file: "runtime/index.ts", from: "...(tz.length ? { tz } : {}), ", to: "" },
  { gate: "monitor", name: "the monitor asked outside the ranges", file: "runtime/index.ts", from: "if (!out) this.observeZones(inst, now, fresh);", to: "this.observeZones(inst, now, fresh);" },
  { gate: "monitor", name: "a host without the zone is an error of the step", file: "runtime/host-zone.ts", from: "} catch { return null; }", to: "} catch (e) { throw e; }" },
];
// ---------------------------------------------------------------- the hour that a clock shows again

const gAgain = [await kase("zone-midnight"), await kase("zone-midnight-passed")];
/** a step at each quarter of an hour of two programs whose clock goes back: each now(D) is the last unit whose label the wall
 *  clock has shown or passed, by a scan of every minute from the range's start (so not the one it shows again) */
function shownAgain(R: Rt): string | null {
  for (const g of gAgain) {
    const cs = (g.component.clocks ?? []).map((c) => ({ ...c, zone: zones.namedZone(c.zone!.name, c)! }));
    const from = Math.max(...cs.map((c) => dates.unitStart(0, c))), to = Math.min(...cs.map((c) => dates.unitStart(c.n, c)));
    const top = cs.map(() => -1);
    let back = 0;
    // (the program starts a timer an hour after now(Hour), which the last hour of the range does not have)
    for (let t = from; t < to - HOUR; t += MIN) {
      const shown = cs.map((c) => Math.floor((dates.wallAt(t, c.zone.table) - c.a) / c.g));
      shown.forEach((u, i) => { top[i] = Math.max(top[i], u); });
      if ((t - from) % (15 * MIN)) continue;
      if (shown.some((u, i) => u < top[i])) back++;
      const out: unknown[][] = [], rt = new R.Runtime(g, { clock: () => t, output: (m) => { out.push(m.values); } });
      rt.receive("e", "cli", "Go", [0]);
      const got = out[0]?.join(), want = cs.map((c, i) => dates.format(top[i], c)).join();
      if (got !== want) return `at ${new Date(t).toISOString()} the clocks ${cs.map((c) => c.name).join(", ")} are ${want}, and the runtime's are ${got}`;
    }
    if (back < 2) return `only ${back} steps at which ${cs[0].zone.name} shows a unit again`;
  }
  return null;
}
console.log("[the hour that a clock shows again]");
{ const bad = shownAgain(runtime); line(bad === null, bad ?? "Sao Paulo and St John's at midnight, a step at each quarter of an hour: no unit is current again"); }

console.log("[the mutations: each must fail its gate]");
let run = 0;
await eachMutant(MUTANTS, async (x, _check, loadFile) => {
  const m = x as (typeof MUTANTS)[number];
  const D = (await loadFile("lang/dates.ts")) as typeof DatesT, Z = (await loadFile("lang/zones.ts")) as typeof ZonesT, R = (await loadFile("runtime/index.ts")) as Rt, V = (await loadFile("gen/validate/index.ts")) as typeof ValidateT;
  const gates: Record<Gate, () => string | null | Promise<string | null>> = {
    module: () => moduleChecks(V), rules: () => rulesHold(D, Z, 600, { changed: 0, jumped: 0, crossed: 0, outside: 0 }), timers: () => timersAtDates(R), edges: () => atEdges(R), loads: () => loads(R), monitor: () => monitored(R, 1), again: () => shownAgain(R),
    stored: async () => storedRules(R, (await loadFile("runtime/durable/index.ts")) as Dur, inMemory),
    entries: async () => storedEntries(R, (await loadFile("runtime/durable/index.ts")) as Dur, inMemory),
    renamed: async () => { const D2 = (await loadFile("runtime/durable/index.ts")) as Dur; return episodes(R, D2) ?? renamed(R, D2); },
    storedHttp: async () => { const { serveDurable: serve } = (await loadFile("runtime/http-store.ts")) as { serveDurable: typeof serveDurable }; return (await storedOverHttp(serve)) ?? (await storedOverHttp(ordered(serve))) ?? foreignRefusal(serve, R); },
    adapter: async () => adapterTimer(((await loadFile("runtime/http-store.ts")) as { serveHttp: typeof serveHttp }).serveHttp),
  };
  run++;
  if (m.gate === null) {
    const bad: string[] = [];
    for (const g of Object.keys(gates) as Gate[]) { try { const b = await gates[g](); if (b !== null) bad.push(`${g}: ${b}`); } catch (e) { bad.push(`${g} throws: ${(e as Error).message}`); } }
    line(!bad.length, `the control, a copy with no mutation, ${bad.length ? `fails ${bad.join("; ").slice(0, 400)}` : "passes every gate"}`);
    return;
  }
  let bad: string | null;
  try { bad = await gates[m.gate](); } catch (e) { bad = `throws: ${(e as Error).message}`; }
  line(bad !== null, `the mutation '${m.name}' ${bad !== null ? "fails" : "passes"} the gate ${m.gate}${bad ? `: ${bad.slice(0, 150)}` : ""}`);
}, true);
line(run === MUTANTS.length, `${run} copies played`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${failures ? `${failures} FAILED, ${passes} ok` : `all ${passes} ok`} in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exitCode = failures ? 1 : 0;
