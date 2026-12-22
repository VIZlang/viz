// The comparison of gate G5 of item 4 (docs/design/item4-proof.md, section 9): one program with clocks of dates, checked
// by the zone search and by the region-graph reference, which computes those clocks itself. Shared by run-timed.ts
// --zones and by test/zones.ts, which runs it on mutations of the checker.
import type { check as Check } from "../../src/check/oracle.js";
import { type DateType, type RefUnit, canon, gcd, gridOf, refUnits } from "./reference.js";
import { referenceTimed } from "./regions.js";

/** `why`: how the two differ; or `notes`: what was compared */
export type Compared = { why: string } | { why?: undefined; notes: string[] };

/** the first and last instant at which every clock has a unit, or null */
const spanOf = (units: RefUnit[][]) => {
  if (units.some((us) => !us.length)) return null;
  const from = Math.max(...units.map((us) => us[0].from)), to = Math.min(...units.map((us) => us[us.length - 1].to));
  return from < to ? { from, to } : null;
};
/** the instant of a run's start as a counterexample writes it, with its offset: "@2027-03-28T01:30:00.000+01:00" */
function instant(text: string): number {
  const m = /^@(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3})(\d*)([+-])(\d\d):(\d\d)(?::(\d\d))?$/.exec(text);
  if (!m) throw new Error(`the start '${text}' has no offset`);
  const off = (Number(m[4]) * 60 + Number(m[5])) * 60 + Number(m[6] ?? 0);
  return Date.parse(`${m[1]}Z`) + Number(`0.${m[2] || 0}`) - (m[3] === "-" ? -1 : 1) * off * 1000;
}
/** whether the program reads the clock of type `d`: now(D), a window of D in a message, or a timer at a variable of D.
 *  Only these bound its runs (docs/spec.md, "The clock of dates") */
function reads(g: { service: string; component: string }, d: DateType): boolean {
  const vars = [...g.component.matchAll(new RegExp(`var (\\w+): ${d.name}\\b`, "g"))].map((m) => m[1]);
  return g.component.includes(`now(${d.name})`) || g.service.includes(`: ${d.name}[`) || vars.some((v) => new RegExp(`start \\w+ at ${v}\\b`).test(g.component));
}
const local = (d: DateType, unit: number) => new Date(d.a + unit * d.g).toISOString();

export function compareZones(check: typeof Check, g: { service: string; component: string; dates: DateType[] }, maxStates: number): Compared {
  const units = g.dates.map((d) => refUnits(d, g.dates.map(gridOf).reduce(gcd)));
  const read = g.dates.map((d) => reads(g, d)), clocks = units.filter((_, i) => read[i]);
  const mine = new Set<string>(), theirs = new Set<string>();
  let main: ReturnType<typeof Check>;
  try { main = check(g.service, g.component, { maxStates, discrete: mine }); } catch (e) { return { why: `the checker fails: ${(e as Error).message}` }; }
  if (main.result === "error") {
    const code = main.errors[0].code;
    if (code === "type.date_range_empty") return units.some((us) => !us.length) ? { notes: ["refused: every unit is empty"] } : { why: "refused as empty, and a unit has instants" };
    if (code === "type.date_ranges_disjoint") return clocks.length < 2 || spanOf(clocks) ? { why: "refused as disjoint, and the clocks read are fewer than two or have an instant in common" } : { notes: ["refused: disjoint ranges"] };
    return { why: `does not typecheck: ${JSON.stringify(main.errors)}` };
  }
  if (units.some((us) => !us.length)) return { why: "accepted, and every unit of a type is empty" };
  if (!spanOf(clocks)) return { why: "accepted, and no instant is in the range of every clock read" };
  // of the clocks read: the units of another type change nothing
  const notes: string[] = units.some((us, i) => read[i] && us.length < g.dates[i].n) ? ["with an empty unit"] : [];
  if (units.some((us, i) => read[i] && us.some((x) => x.to - x.from > g.dates[i].g))) notes.push("with a unit longer than G");
  if (main.result === "inconclusive") return { notes: ["skipped: checker budget exhausted"] };
  const ref = referenceTimed(g.service, g.component, { maxStates, discrete: theirs });
  if (ref.result === "inconclusive") return { notes: ["skipped: reference budget exhausted"] };
  if (ref.result === "error") return { why: `the reference fails: ${ref.message}` };
  if (main.result === "proved") {
    if (ref.result !== "proved") return { why: `checker proved; reference ${JSON.stringify(ref)}` };
    const form = (k: string) => canon(JSON.parse(k));
    const a = new Set([...mine].map(form)), b = new Set([...theirs].map(form));
    const only = [...a].filter((x) => !b.has(x)), missing = [...b].filter((x) => !a.has(x));
    if (only.length || missing.length) return { why: `the discrete states differ: ${only.length} only in the checker (${only[0] ?? ""}), ${missing.length} only in the reference (${missing[0] ?? ""})` };
    return { notes: [...notes, "agree: proved", "same reachable discrete states"] };
  }
  const verdict = `${main.kind}${main.property ? "/" + main.property : ""}`;
  let ok = main.kind === "unreachable_goal" ? ref.result === "unreachable_goal" : ref.result === "violation" && ref.failures.some((f) => f.kind === main.kind && f.property === main.property);
  if (!ok && ref.result === "violation" && main.kind !== "unreachable_goal") {
    // the two searches meet violations in different orders: the reference looks for the checker's alone
    const alone = referenceTimed(g.service, g.component, { maxStates, target: { kind: main.kind, ...(main.property !== undefined ? { property: main.property } : {}) } });
    if (alone.result === "inconclusive") return { notes: ["skipped: reference budget exhausted"] };
    ok = alone.result === "violation";
  }
  if (!ok) return { why: `checker ${verdict}; reference ${JSON.stringify(ref)}` };
  // the counterexample's instants: the dates it shows are the units of the definition at those instants
  const start = main.steps[0]?.start;
  if (start !== undefined) {
    // The run ends with the first range that ends. At that instant the checker takes no boundary step (5.2 (1)), so each
    // clock is in the unit it was in just before; `advance` moves on a clock whose boundary there starts no timer, as in
    // 0.1 (item4-proof.md, section 11), and no step can read it. Only there, both units are taken
    const names = Object.keys(main.steps[0].today!);
    const from = instant(start), end = spanOf(units.filter((_, i) => names.includes(g.dates[i].name)))!.to;
    for (const s of main.steps) {
      const at = from + Number(/^@([\d.]+)ms$/.exec(s.now!)![1]);
      for (const [name, shown] of Object.entries(s.today!)) {
        const i = g.dates.findIndex((d) => d.name === name);
        const now = units[i].filter((y) => (y.from <= at && at < y.to) || (at === end && y.to === at)).map((y) => local(g.dates[i], y.unit));
        if (!now.some((w) => w.slice(0, shown.length - 1) === shown.slice(1))) return { why: `${verdict}: step ${s.step} at ${new Date(at).toISOString()} shows ${name} ${shown}; it is ${now.join(" or ") || "outside its range"}` };
      }
    }
  }
  return { notes: [...notes, `agree: violation/${main.kind}`] };
}
