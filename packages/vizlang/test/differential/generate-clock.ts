// Generator of small random services and components for gate G2 of docs/design/item5-proof.md, the part with the clock of
// dates: engine E4 on programs that read now(D) or take a date in a window, without `time`, against the default engine and
// the reference explorer, which lists every unit and computes the clocks by itself (reference.ts, `refUnits`). One date
// type of a few units, or two whose boundaries meet, cross, or fall where the other's range ends, in fixed offsets or named
// zones: a unit that the clock never shows (first, inside or last in the range), one that lasts longer, a day that a
// zone skipped. Each program has a focus: what the condition of the only branch that sends Err reads. With a trap
// (`never cli!Err`) the verdict depends on it; run-e4.ts counts, per focus, the programs proved and those that fail there.
import { format } from "../../src/lang/dates.js";
import { tzRelease } from "../../src/lang/zones.js";
import { rng } from "./generate-timed.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const CLOCK_FOCI = ["now", "now stored", "a unit after now", "window", "now in a window", "calendar of now", "two clocks", "two clocks stored", "the end of the range"] as const;
export interface GeneratedClock { seed: number; service: string; component: string; focus: (typeof CLOCK_FOCI)[number]; named: boolean; two: boolean;
  /** it has an opaque value too: the reference explorer, which renames none, is slow on it */
  opaque: boolean; trap: boolean; copies: boolean;
  /** the program without what the focus reads: a window left out, or now(…) the first unit. The verdict depends on the
   *  focus when it is not that of this one */
  other: { service: string; component: string };
  /** the same for a failure under a window, which a program without the window has too: one with a window that no date is in */
  shut?: { service: string; component: string } }

/** where a range starts: [first unit, unit, zone, the second clock's [first, unit, zone]] */
const PLACES: [string, number, string, [string, number, string][]][] = [
  // boundaries that coincide: a day and hours, in the same offset; and that never do
  ["2027-01-30T00:00", DAY, "+00:00", [["2027-01-30T00:00", 12 * HOUR, "+00:00"], ["2027-01-30T12:00", 12 * HOUR, "+00:00"], ["2027-01-29T00:00", DAY, "+00:00"], ["2027-01-30T00:00", DAY, "-03:00"], ["2027-01-30T08:00", 8 * HOUR, "+02:00"]]],
  ["2027-03-01T00:00", 6 * HOUR, "+05:30", [["2027-02-28T18:00", 6 * HOUR, "-00:30"], ["2027-02-28T18:00", 3 * HOUR, "+00:00"], ["2027-03-01T03:00", 3 * HOUR, "+05:30"]]],
  ["2027-01-04T00:00", 7 * DAY, "+00:00", [["2027-01-08T00:00", 3 * DAY, "+00:00"], ["2027-01-09T00:00", DAY, "+00:00"]]],
  // an hour that the clock never shows, inside the range, first in it, and last in it with a short one
  ["2027-03-28T01:00", HOUR, "Europe/Paris", [["2027-03-28T00:00", HOUR, "+00:00"], ["2027-03-28T00:00", 2 * HOUR, "Europe/Paris"], ["2027-03-28T01:00", HOUR, "Europe/Berlin"]]],
  ["2027-03-28T02:00", HOUR, "Europe/Paris", [["2027-03-28T00:00", 2 * HOUR, "+00:00"]]],
  ["2027-03-28T00:00", HOUR, "Europe/Paris", [["2027-03-27T23:00", HOUR, "+00:00"]]],
  // an hour that lasts two, a day of 25 hours and one of 23, half an hour's shift
  ["2027-10-31T01:00", HOUR, "Europe/Paris", [["2027-10-31T00:00", HOUR, "+00:00"], ["2027-10-30T22:00", 2 * HOUR, "+00:00"]]],
  ["2027-10-30T00:00", DAY, "Europe/Paris", [["2027-10-30T00:00", DAY, "+02:00"], ["2027-10-31T00:00", 12 * HOUR, "Europe/Paris"], ["2027-10-31T00:00", DAY, "+00:00"]]],
  ["2027-04-04T00:30", 30 * MIN, "Australia/Lord_Howe", [["2027-04-03T14:00", HOUR, "+00:00"]]],
  // a midnight that is not shown, and a day that a zone skipped
  ["2018-11-03T00:00", DAY, "America/Sao_Paulo", [["2018-11-03T00:00", DAY, "-03:00"], ["2018-11-03T00:00", 12 * HOUR, "-03:00"]]],
  ["2011-12-28T00:00", DAY, "Pacific/Apia", [["2011-12-29T00:00", DAY, "+00:00"], ["2011-12-28T00:00", DAY, "-10:00"]]],
];
const dur = (ms: number) => (ms % DAY === 0 ? `${ms / DAY}d` : ms % HOUR === 0 ? `${ms / HOUR}h` : `${ms / MIN}min`);

export function generateClock(seed: number): GeneratedClock {
  const rnd = rng(seed * 13 + 5);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)];
  const chance = (p: number) => rnd() < p;

  const focus = CLOCK_FOCI[seed % CLOCK_FOCI.length];
  const calendar = focus === "calendar of now";
  const [first, g, zone, others] = pick(PLACES.filter((p) => !calendar || p[1] <= DAY));
  const two = focus.startsWith("two") || (focus === "the end of the range" && chance(0.7)) || chance(0.15);
  const D = { g, a: Date.parse(`${first}Z`), n: int(2, 5) };
  const [f2, g2, z2] = pick(others), E = { g: g2, a: Date.parse(`${f2}Z`), n: int(2, 5) };
  const at = (s: typeof D, i: number) => `@${format(i, s)}`;
  const named = zone.includes("/") || (two && z2.includes("/"));
  const hi = int(1, 2), opaque = chance(0.12), copies = chance(0.12), loss = !copies && chance(0.1);
  const windowed = focus === "window" || focus === "now in a window" || chance(0.2);
  const w = [int(-2, 1), 0]; w[1] = w[0] + int(0, 2);
  const cmp = () => pick(["==", "!=", "<", "<=", ">", ">="]), eq = () => pick(["==", ">=", "<="]);
  const litD = () => at(D, int(0, D.n - 1)), litE = () => at(E, int(0, E.n - 1)), k = () => int(0, 2);
  const late = `now(D) ${eq()} ${at(D, D.n - 1 - int(0, 1))}`;
  const cond = ((): string => {
    switch (focus) {
      case "now": return pick([`now(D) ${cmp()} ${litD()}`, `d ${cmp()} now(D)`, `now(D) ${cmp()} d + n`]);
      case "now stored": return pick([`a != none and now(D) - a ${cmp()} ${k()}`, `a != none and now(D) ${cmp()} a + n`, `a == none or now(D) < a`, `a != none and a == now(D) and d == a`]);
      case "a unit after now": return pick([`now(D) + ${1 + k()} ${cmp()} d`, `now(D) - n ${cmp()} ${litD()}`, `d - now(D) ${cmp()} ${int(-2, 2)}`, `now(D) + ${dur(g * int(1, 2))} ${cmp()} d`]);
      case "window": return pick([`d < now(D)${w[0] < 0 ? ` - ${-w[0]}` : ` + ${w[0]}`}`, `d > now(D)${w[1] < 0 ? ` - ${-w[1]}` : ` + ${w[1]}`}`, `d ${cmp()} ${litD()}`, `d == ${litD()} and n == 0`]);
      case "now in a window": return pick([`d - now(D) == ${int(w[0], w[1])}`, `d ${cmp()} now(D) and ${late}`, `a != none and d ${cmp()} a and a != now(D)`]);
      case "calendar of now": return pick([`weekday(now(D)) ${eq()} ${int(0, 6)}`, `month_start(now(D)) ${cmp()} ${litD()}`, `now(D) - day_start(now(D)) ${eq()} ${k()}`, `add_months(now(D), n) ${cmp()} d`, `day_start(now(D)) == now(D) and a != none and a != now(D)`]);
      case "two clocks": return pick([`now(D) ${eq()} ${litD()} and now(E) ${eq()} ${litE()}`, `now(E) ${cmp()} ${litE()} or now(D) ${eq()} ${litD()}`, `now(E) - ${at(E, 0)} == ${k()} and now(D) - ${at(D, 0)} == ${k()}`]);
      case "two clocks stored": return pick([`h != none and now(E) - h ${eq()} ${k()} and now(D) ${cmp()} a`, `a != none and now(D) != a and now(E) == h`, `h != none and now(E) != h and now(D) == a`]);
      case "the end of the range": return two ? pick([`now(D) == ${at(D, D.n - 1)} and now(E) ${eq()} ${litE()}`, `now(E) == ${at(E, E.n - 1)} and now(D) ${eq()} ${litD()}`, `now(E) == ${at(E, E.n - 1)} and a != none and a != now(D)`])
        : pick([late, `now(D) == ${at(D, D.n - 1)} and a != none and a < now(D)`, `now(D) > ${at(D, D.n - 1)}`]);
    }
  })();
  const stores = [
    `a = ${pick(["now(D)", "now(D)", "now(D)", "d", ...(chance(0.3) ? ["now(D) + 1", "now(D) - n"] : [])])}`,
    ...(two ? ["h = now(E)"] : []), ...(opaque ? ["u = t"] : []),
  ];
  const trap = chance(0.8), sent = chance(0.25);
  const props = [...(trap ? ["never cli!Err"] : []), ...(chance(0.3) ? ["after cli?Req respond cli!Ok or cli!Err"] : []), ...(chance(0.15) ? ["at_most 2 cli!Ok"] : []), ...(opaque && chance(0.5) ? ["cli?Req(_, _, v) precedes each cli!Err"] : [])];
  const type = (name: string, s: typeof D, z: string) => `type ${name} = date ${dur(s.g)} in ${at(s, 0)} .. ${at(s, s.n - 1)} zone ${z}`;
  const types = [type("D", D, zone), ...(two ? [type("E", E, z2)] : [])];
  if (chance(0.5)) types.reverse();
  const service = [
    ...types, `type N = int[0..${hi}]`, ...(opaque ? ["type T = opaque"] : []),
    "contract C {", `  message Req(d: D${windowed ? `[${w[0]}..${w[1]}]` : ""}, n: N${opaque ? ", t: T" : ""})`, `  message Ok${sent ? "(x: D)" : ""}`, "  message Err",
    "  queue 1", "  protocol { initial I  I ? Req -> W  W ! Ok -> I  W ! Err -> I }", "}",
    "service S {", ...(named ? [`  tz ${tzRelease()}`] : []), "  provides cli: C",
    ...props.map((p, i) => `  property p${i}: ${p}`), "  goal g: reach cli!Ok", ...(copies ? ["  faults { dup 1 }"] : loss ? ["  faults { loss 1 }"] : []), "}", "",
  ].join("\n");
  const ok = `send cli!Ok${sent ? `(${pick(["now(D)", "now(D)", "d", "a"])})` : ""}`;
  // which clock is read first is the clocks' order, and with it that of two boundaries at one instant
  const read = two && chance(0.5) ? "if now(E) < now(E) { }  " : "";
  const component = [
    "component Impl for S {", "  var a: D", ...(two ? ["  var h: E"] : []), ...(opaque ? ["  var u: T"] : []),
    `  on cli?Req(d, n${opaque ? ", t" : ""}) { ${read}if ${cond} { ${stores.join("  ")}  send cli!Err } else { ${stores.join("  ")}  ${ok} } }`, "}", "",
  ].join("\n");
  const under = focus === "window" || focus === "now in a window", windowOf = (x: string) => ({ service: service.replace(/\[-?\d+\.\.-?\d+\](?=, n)/, x), component });
  const other = under ? windowOf("")
    : { service, component: focus.startsWith("two") ? component.replaceAll("now(E)", at(E, 0)) : component.replaceAll("now(D)", at(D, 0)) };
  return { seed, service, component, focus, named, two, opaque, trap, copies, other, ...(under ? { shut: windowOf(`[${D.n}..${D.n}]`) } : {}) };
}
