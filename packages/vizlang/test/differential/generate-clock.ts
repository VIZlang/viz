// Generator of small random services and components for gate G2 of docs/design/item5-proof.md, the part with the clock of
// dates: engine E4 on programs that read now(D) or take a date in a window, without `time`, against the default engine and
// the reference explorer, which lists every unit and computes the clocks by itself (reference.ts, `refUnits`). One date
// type of a few units, or two whose boundaries meet, cross, or fall where the other's range ends, in fixed offsets or named
// zones: a unit that the clock never shows (first, inside or last in the range), one that lasts longer, a day that a
// zone skipped. The window is on the client's message, on a second field of it, or on the answer of a requires port. Each program has a focus: what the condition of the only branch that sends Err reads. With a trap
// (`never cli!Err`) the verdict depends on it; run-e4.ts counts, per focus, the programs proved and those that fail there.
import { format } from "../../src/lang/dates.js";
import { tzRelease } from "../../src/lang/zones.js";
import { rng } from "./generate-timed.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const CLOCK_FOCI = ["now", "now stored", "a unit after now", "window", "now in a window", "calendar of now", "two clocks", "two clocks stored", "the end of the range", "a second window", "a window on a requires port", "an external"] as const;
export interface GeneratedClock { seed: number; service: string; component: string; focus: (typeof CLOCK_FOCI)[number]; named: boolean; two: boolean;
  /** it has an opaque value too: the reference explorer, which renames none, is slow on it */
  opaque: boolean; trap: boolean; copies: boolean;
  /** an integer type with negative values: E4 encodes each place as an offset from the least bound of the program */
  negative: boolean;
  /** a copied message on a requires port: gate G3 is not compared (open item O7) */
  split: boolean;
  /** the failure of the focus is a deadlock, or an obligation: the branch of the condition answers nothing, where it sends
   *  Err otherwise, or a requires port waits */
  silent: boolean;
  /** Programs that differ in what the focus reads only. The verdict depends on the focus when a proof fails in one of
   *  `loose`, or a failure is gone, with everything else proved, in one of `tight`. They are the program with a variable
   *  that holds the first unit in place of now(…), and those whose condition reads now(…) a unit early or late. For a window, `loose` leaves it out; a window left out only adds runs,
   *  so no failure goes away with it, and `tight` has it one unit shorter at each end (or moved, when it is one unit). An
   *  answer that is out of its window is not delivered, a deadlock: so on a requires port it is the other way round, a
   *  failure goes away without the window (`tight`), and a proof fails with a shorter one (`loose`) */
  loose: Source[]; tight: Source[] }
export interface Source { service: string; component: string }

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
  const calendar = focus === "calendar of now", twice = focus === "a second window", asks = focus === "a window on a requires port", external = focus === "an external";
  const [first, g, zone, others] = pick(PLACES.filter((p) => !calendar || p[1] <= DAY));
  const two = focus.startsWith("two") || (focus === "the end of the range" && chance(0.7)) || chance(0.15);
  const D = { g, a: Date.parse(`${first}Z`), n: int(2, asks || twice ? 3 : 5) };
  const [f2, g2, z2] = pick(others), E = { g: g2, a: Date.parse(`${f2}Z`), n: int(2, 5) };
  const at = (s: typeof D, i: number) => `@${format(i, s)}`;
  const named = zone.includes("/") || (two && z2.includes("/"));
  const hi = int(1, 2), opaque = chance(0.12), copies = chance(0.12), loss = !copies && chance(0.1);
  const windowed = focus === "window" || focus === "now in a window" || twice || chance(0.2), negative = chance(0.3), silent = !asks && chance(0.2);
  // (a copied request is answered too: with a longer queue some of these programs are proved)
  const queue = copies ? int(1, 2) : 1;
  if (copies) D.n = Math.min(D.n, 3);
  const window = () => { const l = int(-2, 1); return [l, l + int(0, 2)]; };
  // `w` is on the field d of Req, `w2` on what the focus reads: its second field, or the field of the answer. An answer
  // waits for ever when a unit of the clock admits none of its dates or not all of them, so a proof needs a window that
  // admits every date at every unit (`all`)
  const w = window(), all = asks && chance(0.3), w2 = all ? [1 - D.n, D.n - 1] : twice || asks ? window() : w;
  const cmp = () => pick(["==", "!=", "<", "<=", ">", ">="]), eq = () => pick(["==", ">=", "<="]);
  const litD = () => at(D, int(0, D.n - 1)), litE = () => at(E, int(0, E.n - 1)), k = () => int(0, 2);
  const last = at(D, D.n - 1);
  const late = `now(D) ${eq()} ${at(D, D.n - 1 - int(0, 1))}`;
  const plus = (x: number) => (x < 0 ? ` - ${-x}` : ` + ${x}`);
  /** never true for a date in the window, and true at one of its ends only */
  const ends = (x: string, [l, h]: number[]) => [`${x} < now(D)${plus(l)}`, `${x} > now(D)${plus(h)}`, `${x} - now(D) == ${l}`, `${x} - now(D) == ${h}`];
  const cond = ((): string => {
    switch (focus) {
      case "now": return pick([`now(D) > ${last}`, `now(D) < ${at(D, 0)}`, `now(D) ${cmp()} ${litD()}`, `d ${cmp()} now(D)`, `now(D) ${cmp()} d + n`]);
      case "now stored": return pick([`a != none and now(D) < a`, `a != none and now(D) - a == ${D.n}`, `a != none and now(D) - a ${cmp()} ${k()}`, `a != none and now(D) ${cmp()} a + n`, `a == none or now(D) < a`, `a != none and a == now(D) and d == a`]);
      case "a unit after now": return pick([`now(D) + ${1 + k()} > ${at(D, D.n + 2)}`, `now(D) - 1 == ${at(D, D.n - 2)}`, `now(D) + ${dur(g)} == ${last}`, `now(D) + ${1 + k()} ${cmp()} d`, `now(D) - n ${cmp()} ${litD()}`, `d - now(D) ${cmp()} ${int(-2, 2)}`, `now(D) + ${dur(g * int(1, 2))} ${cmp()} d`]);
      case "window": return pick([...ends("d", w), `d ${cmp()} ${litD()}`, `d == ${litD()} and n == 0`]);
      case "now in a window": return pick([`d - now(D) == ${int(w[0], w[1])}`, `d ${cmp()} now(D) and ${late}`, `a != none and d ${cmp()} a and a != now(D)`]);
      case "a second window": return pick([...ends("e", w2), ...ends("e", w2), `e - now(D) == ${int(w2[0], w2[1])} and ${late}`, `d ${cmp()} e`]);
      case "a window on a requires port": return pick([...ends("r", w2), ...ends("r", w2), `r - now(D) == ${int(w2[0], w2[1])} and ${late}`, `a != none and r ${cmp()} a and a != now(D)`]);
      case "an external": {
        // the result is free, so the argument is in the verdict only by its size: the greatest one, at the last unit, is
        // 2^53 - 1 or one more, or the least one, at the first unit, its negative or one less (in two steps: a program
        // cannot write 2^53)
        const over = int(0, 1), [least, most] = negative ? [-hi, 0] : [0, hi], n = chance(0.5), by = Number.MAX_SAFE_INTEGER;
        return `chk(now(D) ${chance(0.5) ? `+ ${by - (D.n - 1) - (n ? most : 0) + over}` : `- ${by - 9} - ${9 + (n ? least : 0) + over}`}${n ? " + n" : ""}) and n != n`;
      }
      case "calendar of now": return pick([`weekday(now(D)) == ${(new Date(D.a).getUTCDay() + 5) % 7}`, `day_start(now(D)) > ${last}`, `weekday(now(D)) ${eq()} ${int(0, 6)}`, `month_start(now(D)) ${cmp()} ${litD()}`, `now(D) - day_start(now(D)) ${eq()} ${k()}`, `add_months(now(D), n) ${cmp()} d`, `day_start(now(D)) == now(D) and a != none and a != now(D)`]);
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
  const props = [...(trap ? ["never cli!Err"] : []), ...(chance(0.3) ? ["after cli?Req respond cli!Ok or cli!Err"] : []), ...(chance(0.15) ? ["at_most 2 cli!Ok"] : []), ...(opaque && chance(0.5) ? [`cli?Req(_, _${twice ? ", _" : ""}, v) precedes each cli!Err`] : [])];
  const type = (name: string, s: typeof D, z: string) => `type ${name} = date ${dur(s.g)} in ${at(s, 0)} .. ${at(s, s.n - 1)} zone ${z}`;
  const types = [type("D", D, zone), ...(two ? [type("E", E, z2)] : [])];
  if (chance(0.5)) types.reverse();
  const field = (x: string, [l, h]: number[] | []) => `${x}: D${l === undefined ? "" : `[${l}..${h}]`}`;
  const serviceOf = (on: number[] | [], second: number[] | []) => [
    ...types, `type N = int[${negative ? -hi : 0}..${negative ? 0 : hi}]`, ...(opaque ? ["type T = opaque"] : []),
    "contract C {", `  message Req(${field("d", on)}, n: N${twice ? `, ${field("e", second)}` : ""}${opaque ? ", t: T" : ""})`, `  message Ok${sent ? "(x: D)" : ""}`, "  message Err",
    `  queue ${queue}`, "  protocol { initial I  I ? Req -> W  W ! Ok -> I  W ! Err -> I }", "}",
    ...(asks ? ["contract B {", "  message Ask", `  message Ans(${field("r", second)})`, "  queue 1", "  protocol { initial R  R ? Ask -> A  A ! Ans -> R }", "}"] : []),
    "service S {", ...(named ? [`  tz ${tzRelease()}`] : []), "  provides cli: C", ...(asks ? ["  requires be: B"] : []), ...(external ? ["  external chk(x: D): bool"] : []),
    ...props.map((p, i) => `  property p${i}: ${p}`), "  goal g: reach cli!Ok", ...(copies ? ["  faults { dup 1 }"] : loss ? ["  faults { loss 1 }"] : []), "}", "",
  ].join("\n");
  const ok = `send cli!Ok${sent ? `(${pick(["now(D)", "now(D)", asks ? "r" : "d", "a"])})` : ""}`;
  // which clock is read first is the clocks' order, and with it that of two boundaries at one instant
  const read = two && chance(0.5) ? "if now(E) < now(E) { }  " : "";
  const answer = (c: string) => `if ${c} { ${asks ? "" : `${stores.join("  ")}  `}${silent ? "" : "send cli!Err"} } else { ${asks ? "" : `${stores.join("  ")}  `}${ok} }`;
  const componentOf = (c: string, more: string[] = [], first = "") => [
    "component Impl for S {", ...more, "  var a: D", ...(two ? ["  var h: E"] : []), ...(opaque ? ["  var u: T"] : []),
    `  on cli?Req(d, n${twice ? ", e" : ""}${opaque ? ", t" : ""}) { ${first}${read}${asks ? `${stores.join("  ")}  send be!Ask` : answer(c)} }`,
    ...(asks ? [`  on be?Ans(r) { ${answer(c)} }`] : []), "}", "",
  ].join("\n");
  const on = windowed ? w : [], second = twice || asks ? w2 : [], service = serviceOf(on, second), component = componentOf(cond);
  if (focus === "window" || focus === "now in a window" || twice || asks) {
    const [l, h] = w2, windowOf = (x: number[] | []): Source => ({ service: twice || asks ? serviceOf(on, x) : serviceOf(x, []), component });
    const shorter = (h > l ? [[l + 1, h], [l, h - 1]] : [[l + 1, h + 1], [l - 1, h - 1]]).map(windowOf);
    return { seed, service, component, focus, named, two, opaque, trap, copies, negative, silent: silent || asks, split: copies && asks, loose: asks ? shorter : [windowOf([])], tight: asks ? [windowOf([])] : shorter };
  }
  // now(…) as a variable that keeps the first unit (a literal has no type of its own, which weekday(…) needs), or read a
  // unit early or late by the condition
  const clocks = focus.startsWith("two") ? "E" : "D", still = componentOf(cond, [`  var z: ${clocks}`], `z = ${at(clocks === "E" ? E : D, 0)}  `).replaceAll(`now(${clocks})`, "z");
  const other = [still, ...["+", "-"].map((op) => componentOf(cond.replaceAll(`now(${clocks})`, `(now(${clocks}) ${op} 1)`)))].map((x) => ({ service, component: x }));
  return { seed, service, component, focus, named, two, opaque, trap, copies, negative, silent, split: false, loose: other, tight: other };
}
