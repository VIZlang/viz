// What the scripts of this folder do with their options and with a run that shows nothing (docs/design/0.3-m0-solver.md, 6.2).
import { parseArgs } from "node:util";

export type Values = Record<string, string | undefined>;
export interface Rules {
  /** an option, and those of which one must be given for the run to use it */
  needs?: Record<string, readonly string[]>;
  /** options of which a run uses one at most */
  apart?: readonly (readonly string[])[];
  /** options without a value; given, theirs is "yes" */
  flags?: readonly string[];
}
const list = (names: readonly string[], word: string): string => { const all = names.map((x) => `--${x}`); return all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} ${word} ${all.at(-1)!}`; };
/** `--name VALUE` for each of the names. One rule for all scripts: an option that is not known, that has no value, that is given
 *  twice, or that the run would not use is refused. A run that passes has done all that it was asked. */
export function values(args: string[], names: readonly string[], { needs = {}, apart = [], flags = [] }: Rules = {}): Values {
  const given = parseArgs({ args, options: Object.fromEntries([...names.map((k) => [k, { type: "string" as const, multiple: true }]), ...flags.map((k) => [k, { type: "boolean" as const, multiple: true }])]) }).values as Record<string, (string | boolean)[] | undefined>;
  const v: Values = {};
  for (const [k, all] of Object.entries(given)) {
    if (all!.length > 1) throw new Error(`--${k} is given twice`);
    v[k] = all![0] === true ? "yes" : String(all![0]);
    if (v[k]!.trim() === "") throw new Error(`--${k} has no value`);
  }
  for (const group of apart) if (group.filter((k) => v[k] !== undefined).length > 1) throw new Error(`one of ${list(group, "and")} is taken, not more`);
  for (const [k, with_] of Object.entries(needs)) if (v[k] !== undefined && with_.every((x) => v[x] === undefined)) throw new Error(`--${k} is used only with ${list(with_, "or")}`);
  return v;
}
/** the most of any count; ten times as much is still exact */
const MOST = 1e14;
/** the most seconds of a limit, eleven days: a timer holds twice as much, and some more */
export const MOST_SECONDS = 1e6;
/** The option as a whole number in its range. Another text is refused: "NaN" steps or conflicts would be a run of nothing that passes. */
export function whole(v: Values, name: string, otherwise: number, least?: number, most?: number): number;
export function whole(v: Values, name: string, otherwise?: number, least?: number, most?: number): number | undefined;
export function whole(v: Values, name: string, otherwise?: number, least = 0, most = MOST): number | undefined {
  const text = v[name];
  if (text === undefined) return otherwise;
  if (!/^\d+$/.test(text) || Number(text) < least || Number(text) > most) throw new Error(`--${name} takes a whole number from ${least} to ${most}, not ${JSON.stringify(text)}`);
  return Number(text);
}
/** What a run did not look at, each with its reason: one line for a reason, with the names. */
export function leftOut(all: readonly { name: string; why: string }[]): string[] {
  return [...new Set(all.map((x) => x.why))].map((why) => { const names = all.filter((x) => x.why === why).map((x) => x.name); return `left out, ${why}: ${names.length}: ${names.join(", ")}`; });
}
