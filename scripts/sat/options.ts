// What the scripts of this folder do with their options and with a run that shows nothing (docs/design/0.3-m0-solver.md, 6.2).
import { parseArgs } from "node:util";

export type Values = Record<string, string | undefined>;
/** `--name VALUE` for each of the names; another option is refused */
export const values = (args: string[], names: readonly string[]): Values => parseArgs({ args, options: Object.fromEntries(names.map((k) => [k, { type: "string" as const }])) }).values as Values;
/** The option as a whole number. Another text is refused: "NaN" steps or conflicts would be a run of nothing that passes. */
export function whole(v: Values, name: string, otherwise: number, least?: number): number;
export function whole(v: Values, name: string, otherwise?: number, least?: number): number | undefined;
export function whole(v: Values, name: string, otherwise?: number, least = 0): number | undefined {
  const text = v[name];
  if (text === undefined) return otherwise;
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) < least) throw new Error(`--${name} takes a whole number from ${least} on, not ${JSON.stringify(text)}`);
  return Number(text);
}
/** What a run did not look at, each with its reason: one line for a reason, with the names. */
export function leftOut(all: readonly { name: string; why: string }[]): string[] {
  return [...new Set(all.map((x) => x.why))].map((why) => { const names = all.filter((x) => x.why === why).map((x) => x.name); return `left out, ${why}: ${names.length}: ${names.join(", ")}`; });
}
