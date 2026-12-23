// Generator of small random services and components for gate G2 of docs/design/item5-proof.md, the part without a clock
// of dates: engine E4 on date values, against the default engine and the reference explorer, which list every unit. One
// date type of a few units, in a fixed offset or a named zone, placed where the calendar has an edge: a month's end, a
// leap day, the first and the last dates of the years 0001 to 9999, a unit that a zone's clock never shows. Beside it a
// small integer, a `duration` type and, in some, an opaque value and a second date type. Each program has a focus: one
// operation on dates, in the condition of the only branch that sends Err. With a trap (`never cli!Err`) the verdict
// depends on it; run-e4.ts counts, per focus, the programs proved and the programs that fail there.
import { calendarRange, format } from "../../src/lang/dates.js";
import { tzRelease } from "../../src/lang/zones.js";
import { rng } from "./generate-timed.js";

const HOUR = 3_600_000, DAY = 24 * HOUR;
export const FOCI = ["plus", "minus", "plus duration", "minus duration", "plus duration value", "difference", "compare", "none", "weekday", "month_start", "day_start",
  "add_months", "add_months by an integer", "beyond the calendar", "argument", "store", "send", "duration field"] as const;
export interface GeneratedDates { seed: number; service: string; component: string; focus: (typeof FOCI)[number]; named: boolean;
  /** it has an opaque value too: the reference explorer, which renames none, is slow on it */
  opaque: boolean;
  /** its first property is `never cli!Err` */
  trap: boolean;
  /** with the focus store, send or argument, the component with another date stored or sent, or another integer passed:
   *  the verdict depends on the operation when it is not that of these. A stored date is read back, so it is also
   *  replaced by the first unit and by the last one, which an engine that ignores it could store; none of them for a
   *  `none` stored or sent, whose verdict depends on no date. A date sent is in no verdict but by its range: no property
   *  binds one (open item O8) */
  others?: { name: string; component: string }[];
  /** a copied message on the requires port: gate G3 is not compared (open item O7) */
  copies: boolean }

/** first units: [first, unit, zones the range is chosen for] */
const PLACES: [string, number, string[]][] = [
  ["2027-01-29", DAY, ["+00:00", "-03:00"]], ["2027-02-26", DAY, ["+00:00"]], ["2028-02-27", DAY, ["+00:00"]], ["2027-12-30", DAY, ["+05:30"]],
  ["9999-12-28", DAY, ["+00:00"]], ["9999-11-29", DAY, ["+00:00"]], ["0001-01-01", DAY, ["+00:00"]], ["0001-01-30", DAY, ["+00:00"]],
  ["2027-01-31T21:00", HOUR, ["+00:00", "-03:00"]], ["9999-12-31T20:00", HOUR, ["+00:00"]], ["2027-02-28T18:00", 3 * HOUR, ["+00:00"]],
  ["2027-03-28T01:00", HOUR, ["Europe/Paris"]], ["2027-10-31T00:00", HOUR, ["Europe/Paris"]], ["2027-03-27", DAY, ["Europe/Paris"]], ["2018-11-03", DAY, ["America/Sao_Paulo"]],
  ["2027-01-04", 7 * DAY, ["+00:00"]], ["9999-12-06", 7 * DAY, ["+00:00"]],
];
/** 0001-01-01T00:00 */
const FIRST = -62_135_596_800_000;
const dur = (ms: number) => (ms % DAY === 0 ? `${ms / DAY}d` : `${ms / HOUR}h`);

export function generateDates(seed: number): GeneratedDates {
  const rnd = rng(seed * 7 + 3);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)];
  const chance = (p: number) => rnd() < p;

  const focus = FOCI[seed % FOCI.length];
  const calendar = ["weekday", "month_start", "day_start", "add_months", "add_months by an integer", "beyond the calendar"].includes(focus);
  // the calendar functions take units that divide a day
  const [first, g, zones] = pick(PLACES.filter((p) => !calendar || p[1] <= DAY));
  const a = Date.parse(first.includes("T") ? `${first}:00Z` : `${first}T00:00:00Z`), end = Date.UTC(9999, 11, 31) + DAY;
  const n = Math.min(int(3, 6), Math.floor((end - a) / g));
  const spec = { g, a, n }, zone = pick(zones), named = zone.includes("/");
  const unit = (i: number) => `@${format(i, spec)}`;
  const lo = chance(0.3) ? -int(1, 2) : 0, hi = int(1, 3);
  const wide = chance(0.15), opaque = chance(0.15), backend = chance(0.2), second = chance(0.15);
  const gs = [...new Set([int(1, 2), int(1, n), int(2, 3)])].sort((x, y) => x - y);
  const copies = backend && chance(0.4);

  // the message: a date, an integer, sometimes a duration or a second date
  const params: [string, string][] = [["d", "Day"], ["n", "N"]];
  if (focus === "duration field" || focus === "plus duration value" || chance(0.2)) params.push(["g", "G"]);
  else if (chance(0.4)) params.push(["e", "Day"]);
  if (opaque) params.push(["t", "T"]);
  const has = (t: string) => params.filter((p) => p[1] === t).map((p) => p[0]);

  const cmp = () => pick(["==", "!=", "<", "<=", ">", ">="]);
  /** a date the component holds: one received, or the variable once it is not none */
  const held = () => pick([...has("Day"), "d"]);
  /** a date of the condition: held, or a literal, also one unit outside the range where the years have it */
  const near = () => { const i = int(-1, n), t = a + i * g; return chance(0.4) ? held() : unit(t < FIRST ? 0 : t >= end ? n - 1 : i); };
  const months = () => pick(["1", "-1", "2", "12", "-12", "0", "1200"]);
  const D = calendarRange(spec);
  /** `d + off` for the dates of the range: around an end of the calendar's domain, or inside it up to the end */
  const most = Math.max(hi, -lo), over = chance(0.4) ? -most : int(0, n - 1);
  const off = chance(0.5) ? `+ ${D.hi - (n - 1) + over}` : `- ${-D.lo + over}`;
  const calls = () => pick(["weekday(X)", "month_start(X)", "day_start(X)", "add_months(X, -1000)", "add_months(X, n)"]);
  const cond = ((): string => {
    switch (focus) {
      case "plus": return `d + ${pick(["n", String(int(1, 3)), "n + n"])} ${cmp()} ${near()}`;
      case "minus": return `d - ${pick(["n", String(int(1, 3))])} ${cmp()} ${near()}`;
      case "plus duration": return `d + ${dur(g * int(1, 3))} ${cmp()} ${near()}`;
      case "minus duration": return `d - ${dur(g * int(1, 3))} ${cmp()} ${near()}`;
      case "plus duration value": return `d ${pick(["+", "-"])} ${pick(["g", "kept"])} ${cmp()} ${near()}`;
      case "difference": return pick([`a != none and d - a ${cmp()} ${int(-2, 3)}`, `d - a ${cmp()} n`, `d - ${unit(int(0, n - 1))} ${cmp()} ${int(0, 3)}`, `a == none or a - d ${cmp()} n + 1`]);
      case "compare": return pick([`d ${cmp()} ${near()}`, `a ${pick(["<", ">="])} d`, `a != none and a ${cmp()} d`, `${unit(int(0, n - 1))} ${cmp()} d`]);
      case "none": return pick(["a == none", "none != a", "a == b", "a != b", "a == d", `a == b and a != none`, "none == b and a != none"]);
      case "weekday": return `weekday(${pick(["d", "d + n"])}) ${cmp()} ${int(0, 6)}`;
      case "month_start": return pick([`month_start(d) ${cmp()} ${near()}`, `d - month_start(${pick(["d", "d + n"])}) ${cmp()} ${int(0, 30)}`]);
      case "day_start": return pick([`day_start(d) ${cmp()} ${near()}`, `d - day_start(d + n) ${cmp()} ${int(-1, 3)}`]);
      case "add_months": return pick([`add_months(d, ${months()}) ${cmp()} ${near()}`, `add_months(d, ${months()}) - d ${cmp()} ${pick(["28", "29", "30", "31", "-31", "365", "0"])}`, `add_months(a, 1) > d`]);
      case "add_months by an integer": return pick([`add_months(d, n) ${cmp()} ${near()}`, `add_months(d, n) - d ${cmp()} ${pick(["28", "31", "59", "0"])}`, `add_months(d + n, -n) ${cmp()} d`]);
      case "beyond the calendar": { const c = calls().replace("X", `d ${off} ${pick(["+ n", "- n", ""])}`.trim()); return c.startsWith("weekday") ? `${c} == ${int(0, 6)}` : `${c} == ${near()}`; }
      case "argument": return `chk(d ${pick(["+ n", "- n", "", "+ 9007199254740989 + n", "- 9007199254740989 - n"])})`;
      case "duration field": return pick([`g == ${dur(g * pick(gs))}`, "g != kept", `d + g ${cmp()} ${near()}`]);
      // the operations of the stores and of the fields sent, below
      case "store": case "send": return `d == ${unit(int(0, n - 1))} and n == ${hi}`;
    }
  })();
  const date = (safe: boolean): string => {
    const xs = ["d", unit(int(0, n - 1)), held()];
    if (!safe) xs.push("d + n", "d - 1", `d + ${dur(g)}`, "none", "a", ...(calendar ? ["add_months(d, 1)", "month_start(d)", "day_start(d)"] : []));
    return pick(xs);
  };
  const risky = focus === "store" || focus === "send" || chance(0.25);
  const number = (safe: boolean) => pick(["n", String(hi), ...(safe ? [] : ["n + 1", "d - a", `d - ${unit(0)}`, ...(g <= DAY ? ["weekday(d)"] : [])])]);
  const guard = (what: string) => (chance(0.5) ? `if d + n <= ${unit(n - 1)} and d + n >= ${unit(0)} { ${what.replace(/=.*$/, "= d + n")} }` : what);
  const stores = [
    ...(chance(0.7) || focus === "none" || focus === "difference" ? [focus === "store" ? guard(`a = ${date(false)}`) : `a = ${date(!risky)}`] : []),
    ...(chance(0.4) || focus === "none" ? [`b = ${pick(["a", "none", "d"])}`] : []),
    ...(chance(0.3) ? [`m = ${number(!risky)}`] : []),
    ...(has("G").length ? [`kept = ${pick(["g", dur(g * gs[0])])}`] : []),
    ...(opaque ? ["u = t"] : []),
  ];
  const okFields = ["Day", ...(chance(0.3) ? ["N"] : []), ...(chance(0.2) ? ["G"] : [])];
  const arg = (t: string) => (t === "Day" ? date(!(risky && focus !== "store")) : t === "N" ? number(true) : pick([...has("G"), "kept"]));
  const ok = `send cli!Ok(${okFields.map(arg).join(", ")})`;
  const trap = chance(0.75);
  const props = [...(trap ? ["never cli!Err"] : []), ...(chance(0.4) ? ["after cli?Req respond cli!Ok or cli!Err"] : []), ...(chance(0.2) ? ["at_most 2 cli!Ok"] : []),
    ...(opaque && chance(0.5) ? ["cli?Req(_, _, " + (params.length > 3 ? "_, v" : "v") + ") precedes each cli!Err"] : []), ...(chance(0.2) ? ["cli?Req precedes cli!Ok"] : [])];
  const fields = (ps: [string, string][]) => ps.map(([x, t]) => `${x}: ${t}`).join(", ");
  const service = [
    `type Day = date ${dur(g)} in ${unit(0)} .. ${unit(n - 1)} zone ${zone}`,
    ...(second ? [`type Other = date 1d in @2027-06-01 .. @2027-06-0${int(2, 4)} zone +00:00`] : []),
    `type N = int[${lo}..${hi}]`, ...(wide ? ["type W = int[-50..90]"] : []),
    `type G = duration { ${gs.map((x) => dur(g * x)).join(", ")} }`, ...(opaque ? ["type T = opaque"] : []),
    "contract C {", `  message Req(${fields(params)})`, `  message Ok(${okFields.map((t, i) => `x${i}: ${t}`).join(", ")})`, "  message Err",
    "  queue 1", "  protocol { initial I  I ? Req -> W  W ! Ok -> I  W ! Err -> I }", "}",
    ...(backend ? ["contract B {", "  message Ask(d: Day)", "  message Yes(d: Day)", "  queue 1", "  protocol { initial R  R ? Ask -> W  W ! Yes -> R }", "}"] : []),
    "service S {", ...(named ? [`  tz ${tzRelease()}`] : []), "  provides cli: C", ...(backend ? ["  requires be: B"] : []),
    ...(focus === "argument" ? ["  external chk(x: Day): bool"] : []),
    ...props.map((p, i) => `  property p${i}: ${p}`), "  goal g: reach cli!Ok", ...(copies ? ["  faults { dup 1 }"] : []), "}", "",
  ].join("\n");
  const answer = backend ? "send be!Ask(d)" : ok;
  const before = `${second ? "if o == none { o = @2027-06-01 } else { if o < @2027-06-02 { o = o + 1 } }  " : ""}${wide ? "w = n - 50  " : ""}`;
  const whole = `if ${cond} { ${stores.join("  ")}  send cli!Err } else { ${stores.join("  ")}  ${answer} }`;
  /** the handler of the focuses whose operation is not in a condition, with its expression and with another one */
  const [body, changed] = ((): [string, [string, string][] | null] => {
    const x = pick(["d + n", "d - n", "d + 1", "d - 1", `d + ${dur(g)}`, `d - ${dur(g)}`]), none = chance(0.15), inside = `${x} <= ${unit(n - 1)} and ${x} >= ${unit(0)}`, guarded = chance(0.6);
    if (focus === "store") {
      // the value stored is read back, by a calendar function too where the units divide a day
      const test = none ? pick(["a == none", "a != none"]) : g <= DAY && chance(0.3) ? `weekday(a) ${pick(["==", "!="])} ${int(0, 6)}` : `a ${cmp()} ${pick(["d", unit(int(0, n - 1))])}`;
      const f = (y: string) => { const s = `a = ${y}  if ${test} { send cli!Err } else { ${answer} }`; return guarded && !none ? `if ${inside} { ${s} } else { ${answer} }` : s; };
      return [f(none ? "none" : x), none ? [] : [["the date received", f("d")], ["the first unit", f(unit(0))], ["the last unit", f(unit(n - 1))]]];
    }
    if (focus === "send") {
      const rest = okFields.slice(1).map(arg), one = (y: string) => `send cli!Ok(${[y, ...rest].join(", ")})`;
      const other = (y: string): [string, string][] => [["another date", y]];
      return guarded && !none ? [`if ${inside} { ${one(x)} } else { ${one("d")} }`, other(`if ${inside} { ${one(`${x} + ${n}`)} } else { ${one("d")} }`)] : [one(none ? "a" : x), none ? [] : other(one("d"))];
    }
    if (focus === "argument") {
      // the greatest argument is 2^53 - 1 or one more, or the least one its negative or one less
      const over = int(0, 1), up = chance(0.5), f = (o: number) => `if chk(d ${up ? `+ ${Number.MAX_SAFE_INTEGER - (n - 1) - hi + o} + n` : `- ${Number.MAX_SAFE_INTEGER - hi + o} - n`}) { b = d }  ${answer}`;
      return [f(over), [["an integer one unit away", f(1 - over)]]];
    }
    return [whole, null];
  })();
  const componentOf = (handler: string) => [
    "component Impl for S {",
    "  var a: Day", "  var b: Day", `  var m: N = ${hi}`, `  var kept: G = ${dur(g * gs[gs.length - 1])}`,
    ...(second ? ["  var o: Other"] : []), ...(wide ? ["  var w: W = 0"] : []), ...(opaque ? ["  var u: T"] : []),
    `  on cli?Req(${params.map((p) => p[0]).join(", ")}) { ${before}${handler} }`,
    ...(backend ? [`  on be?Yes(d) { send cli!Ok(${okFields.map((t) => (t === "Day" ? "d" : t === "N" ? "m" : "kept")).join(", ")}) }`] : []),
    "}", "",
  ].join("\n");
  return { seed, service, component: componentOf(body), focus, named, opaque, trap, copies, ...(changed !== null ? { others: changed.map(([name, y]) => ({ name, component: componentOf(y) })) } : {}) };
}
