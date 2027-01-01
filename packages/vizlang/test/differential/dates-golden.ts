// Gate G7 of docs/design/item4-proof.md (section 9): a program whose dates are in fixed offsets gives what it gave before
// named zones, but for the changes the owner reviewed (items O4 and O6 there, in the runs alone). dates-golden.json holds the programs themselves (the programs of the corpus that read
// dates, and programs of generate-zones.ts put in fixed offsets) with three digests of each: of the whole result of the check and of the
// generated module, recorded with the checker as it was before milestone M2, and of runs in which time passes in parts
// (`runs`), of which those two changes wrote 299 again. Every difference was compared field by field before. Holding the texts, the record depends on neither the tz release, nor the generator, nor the corpus as
// they are now, and the module is generated under a fixed version: a new version of vizlang or a new tz release leaves
// it as it is, so the comparison stays one with those outputs.
//
// `npx tsx test/zones.ts --record NAME=PART,...` (PART: check, module or runs) writes those digests again, and no other:
// only after a human has reviewed why each output changed (AGENTS.md, "Never change a verdict").
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rng } from "./generate-timed.js";

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "dates-golden.json");
/** the version the record's modules are generated under, whatever the package's is */
const VERSION = "0.1.0";
/** the number of programs in the record: one that lost some would compare fewer without a word */
const PROGRAMS = 305;
/** the functions of check/oracle.ts under test */
export type Tool = Pick<typeof import("../../src/check/oracle.js"), "check" | "generate" | "runComponent">;
export const PARTS = ["check", "module", "runs"] as const;
type Part = (typeof PARTS)[number];
export interface Recorded extends Record<Part, string> { name: string; service: string; component: string }

const MS: Record<string, number> = { ms: 1, s: 1000, min: 60_000, h: 3_600_000, d: 86_400_000 };
const iso = (s: string) => Date.parse(`${s.slice(0, 10)}T${s.slice(11) || "00:00"}Z`);
/** each date type of the program: its offset, and its first and last instants (ms since 1970-01-01 UTC) */
function rangesOf(p: { service: string; component: string }): Map<string, { off: number; from: number; to: number }> {
  const out = new Map<string, { off: number; from: number; to: number }>();
  for (const [, name, n, u, a, b, sign, hh, mm] of `${p.service}\n${p.component}`.matchAll(/type\s+(\w+)\s*=\s*date (\d+)(ms|s|min|h|d) in @(\S+) \.\. @(\S+) zone ([+-])(\d\d):(\d\d)/g)) {
    const off = (sign === "-" ? -1 : 1) * (Number(hh) * 60 + Number(mm)) * 60_000;
    out.set(name, { off, from: iso(a) - off, to: iso(b) + Number(n) * MS[u] - off });
  }
  return out;
}
/** A run of no time and, when the check takes the program and it reads a clock, four in the range where its clocks
 *  overlap: from the default start to its exact end in five parts; from
 *  an instant inside it, written without an offset; from the same one written in UTC, to 1 ms past the end, which is
 *  refused; and one whose first message has arrived, when it has no fields, so that timers wait while time passes. */
export function runs(tool: Tool, p: { service: string; component: string }, seed: number): unknown[] {
  const rnd = rng(seed * 31 + 7), below = (n: number) => Math.floor(rnd() * n);
  const run = (trace: unknown[], start?: string) => tool.runComponent(p.service, p.component, { trace: trace as never, ...(start ? { start } : {}) });
  const advance = (ms: number) => ({ act: { type: "advance", ms } });
  const first = run([advance(0)]) as { steps?: { today?: Record<string, string> }[] };
  const types = rangesOf(p), clocks = Object.keys(first.steps?.[0]?.today ?? {}).map((n) => {
    const t = types.get(n);
    // (never the run of no time alone, which would compare less without a word)
    if (!t) throw new Error(`the range of the clock ${n} is not read from the program's text`);
    return t;
  });
  if (!clocks.length) return [first];
  const from = Math.max(...clocks.map((c) => c.from)), span = Math.min(...clocks.map((c) => c.to)) - from;
  /** `ms` in five parts, some of them 0 */
  const parts = (ms: number) => { const cuts = [0, below(ms + 1), below(ms + 1), below(ms + 1), below(ms + 1), ms].sort((x, y) => x - y); return cuts.slice(1).map((c, i) => advance(c - cuts[i])); };
  const at = below(Math.ceil(span / 2)), text = (ms: number) => `@${new Date(ms).toISOString().slice(0, 23)}`;
  const go = /message Req\b(?!\()/.test(p.service) ? [{ act: { type: "env_send", port: "cli", msg: "Req", values: [] } }, { act: { type: "deliver", port: "cli" } }] : [];
  return [first, run(parts(span)), run(parts(below(span - at)), text(from + at + clocks[0].off)), run([...parts(span - at), advance(1)], `${text(from + at)}Z`), run([...go, ...parts(span)])];
}
export const outputs = (tool: Tool, p: { service: string; component: string }, i: number): Record<Part, unknown> => ({
  check: tool.check(p.service, p.component, { maxStates: 5000 }),
  module: tool.generate(p.service, p.component, { version: VERSION }),
  runs: runs(tool, p, i),
});
const digest = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 16);

export const recorded = (): Recorded[] => JSON.parse(fs.readFileSync(FILE, "utf8")) as Recorded[];
/** Every output that is not the record's: the program, the part, and the digest it gives now */
export function datesChanged(tool: Tool, all = recorded()): { name: string; part: Part; got: string }[] {
  if (all.length !== PROGRAMS) throw new Error(`the record holds ${all.length} programs, not ${PROGRAMS}`);
  return all.flatMap((p, i) => {
    let got: Record<Part, unknown> | string;
    try { got = outputs(tool, p, i); } catch (e) { got = `throws ${(e as Error).message}`; }
    return PARTS.flatMap((part) => { const d = typeof got === "string" ? got : digest(got[part]); return d === p[part] ? [] : [{ name: p.name, part, got: d }]; });
  });
}
/** The first differences from the record, or null */
export function compareDates(tool: Tool, all = recorded()): string | null {
  const bad = datesChanged(tool, all);
  return bad.length ? `${bad.length} outputs differ: ${bad.slice(0, 6).map((b) => `${b.name}=${b.part}`).join(", ")}` : null;
}
export function writeRecord(all: Recorded[]): void { fs.writeFileSync(FILE, `[\n${all.map((p) => JSON.stringify(p)).join(",\n")}\n]\n`); }
/** Writes again the digests named ("NAME=PART,..."), each of which must have changed */
export function recordDates(tool: Tool, which: string): number {
  const all = recorded(), changed = new Map(datesChanged(tool, all).map((c) => [`${c.name}=${c.part}`, c]));
  const names = which.split(",").filter(Boolean);
  for (const n of names) {
    const c = changed.get(n);
    if (!c) throw new Error(`'${n}' is not an output that differs from the record`);
    if (c.got.startsWith("throws ")) throw new Error(`'${n}' is no output: the checker ${c.got}`);
    all.find((p) => p.name === c.name)![c.part] = c.got;
  }
  if (names.length) writeRecord(all);
  return names.length;
}
export { digest };
