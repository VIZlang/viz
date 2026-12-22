// Gate G7 of docs/design/item4-proof.md (section 9): a program whose dates are in fixed offsets gives what it gave before
// named zones, byte for byte. dates-golden.json holds, recorded with the checker as it was before milestone M2, a digest
// for each program of the corpus that reads dates and for the programs of generate-zones.ts in fixed offsets: of the
// whole result of the check, of the generated module, and of three runs in which time passes in parts.
// `npx tsx test/zones.ts --record` writes it again: only after a human has reviewed why an output changed (AGENTS.md,
// "Never change a verdict").
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { corpusPrograms } from "../po17-programs.js";
import { generateZones, inOffsets } from "./generate-zones.js";
import { rng } from "./generate-timed.js";

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "dates-golden.json");
export const SEEDS = 300;
/** the functions of check/oracle.ts under test */
export type Tool = Pick<typeof import("../../src/check/oracle.js"), "check" | "generate" | "runComponent">;

export function datePrograms(): { name: string; service: string; component: string }[] {
  const out = corpusPrograms().filter((p) => /\bdate\s+\d/.test(p.svc + p.comp)).map((p) => ({ name: p.name, service: p.svc, component: p.comp }));
  for (let s = 1; s <= SEEDS; s++) out.push({ name: `seed ${s}`, ...inOffsets(generateZones(s)) });
  return out;
}
/** three runs: from the default start, from a random instant of the first units, and from it with another offset */
function runs(tool: Tool, p: { service: string; component: string }, seed: number): unknown[] {
  const rnd = rng(seed * 31 + 7), m = /date (\d+)(min|h|d|ms|s) in (@\S+)/.exec(p.service + p.component)!;
  const g = Number(m[1]) * { ms: 1, s: 1000, min: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as "ms"];
  const from = Date.parse(`${m[3].slice(1, 11)}T${m[3].slice(12) || "00:00"}Z`) + Math.floor(rnd() * 2 * g);
  const start = `@${new Date(from).toISOString().slice(0, 23)}`;
  const trace = Array.from({ length: 5 }, () => ({ act: { type: "advance", ms: Math.floor(rnd() * 1.5 * g) } }));
  return [undefined, start, `${start}+01:00`].map((s) => tool.runComponent(p.service, p.component, { trace, ...(s ? { start: s } : {}) }));
}
export const digest = (tool: Tool, p: { name: string; service: string; component: string }, i: number): string =>
  createHash("sha256").update(JSON.stringify([tool.check(p.service, p.component, { maxStates: 5000 }), tool.generate(p.service, p.component, { maxStates: 5000 } as never), runs(tool, p, i)])).digest("hex").slice(0, 16);

/** The first difference from the record, or null. A record that does not hold exactly the programs is a difference. */
export function compareDates(tool: Tool, programs = datePrograms()): string | null {
  const want = JSON.parse(fs.readFileSync(FILE, "utf8")) as Record<string, string>;
  const names = programs.map((p) => p.name);
  if (JSON.stringify(names) !== JSON.stringify(Object.keys(want))) return `the record holds ${Object.keys(want).length} programs, not these ${names.length}`;
  for (const [i, p] of programs.entries()) {
    let got: string;
    try { got = digest(tool, p, i); } catch (e) { got = `throws ${(e as Error).message}`; }
    if (got !== want[p.name]) return `${p.name}: ${got}, not ${want[p.name]}`;
  }
  return null;
}
export function recordDates(tool: Tool): number {
  const ps = datePrograms();
  fs.writeFileSync(FILE, `${JSON.stringify(Object.fromEntries(ps.map((p, i) => [p.name, digest(tool, p, i)])), null, 1)}\n`);
  return ps.length;
}
