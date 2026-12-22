// Gate G4 of docs/design/item5-proof.md (section 9): every program engine E4 accepted before item 5 gives the same
// output, byte for byte. e4-golden.json holds, recorded with the engine as it was before item 5 (release/0.2 at
// 5617229), a digest of E4's whole result: with every failure of its level, for the seeds 1..1000 of generate-ints.ts
// (compared by run-e4.ts); for each program of test/e4.ts; and for the corpus of test/e4-opaque.ts, refusals included.
// The programs refused then for their opaque values are left out: E4 takes them since milestone M1. `--record` on one of
// the three scripts writes its part again: only after a human has reviewed why an output changed (AGENTS.md, "Never
// change a verdict").
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "e4-golden.json");
export interface Golden { seeds: string[]; programs: Record<string, string>; corpus: Record<string, string> }
export const goldenText = (): string => (fs.existsSync(FILE) ? fs.readFileSync(FILE, "utf8") : '{"seeds":[],"programs":{},"corpus":{}}');
export const golden = (text = goldenText()): Golden => ({ seeds: [], programs: {}, corpus: {}, ...JSON.parse(text) }) as Golden;
export const digestOf = (x: unknown): string => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 16);
/** The digests of the seeds with those of a run in their places (`run[seed - 1]`): a seed the run did not cover keeps
 *  its digest, so recording a few seeds never drops the others from the gate. A seed without a digest is an error. */
export function mergeSeeds(old: string[], run: string[]): string[] {
  return Array.from({ length: Math.max(old.length, run.length) }, (_, i) => {
    const d = run[i] ?? old[i];
    if (d === undefined) throw new Error(`seed ${i + 1} has no digest: record every seed from 1`);
    return d;
  });
}
export function record(part: Partial<Golden>) {
  const g = { ...golden(), ...part };
  const list = (xs: string[]) => (xs.length ? `\n${xs.map((x) => `    ${x}`).join(",\n")}\n  ` : "");
  const object = (o: Record<string, string>) => `{${list(Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`))}}`;
  fs.writeFileSync(FILE, `{\n  "seeds": [${list(g.seeds.map((d) => JSON.stringify(d)))}],\n  "programs": ${object(g.programs)},\n  "corpus": ${object(g.corpus)}\n}\n`);
}
