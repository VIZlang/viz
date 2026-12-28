// The table of section 5 of docs/design/f9-redelivery-proof.md: how many results of the broker programs changed with the ledger. Not a test: it prints the
// table. broker-table.jsonl has the programs (46 of the examples, the tests and the benchmarks, and 457 random ones, as they were then: the generators have
// changed since) with `redeliver` added where `dead_letter` stood alone, and `before`, the result of each at the last commit before the ledger.
//   tsx test/broker-table.ts [--list] [--save FILE] [--with FILE]
//   --list: each program whose result is another one. --save: the results, one line for each program. --with: the results saved by another version, in the place
//   of `before`
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { check, runComponent, type OracleResult } from "../src/check/oracle.js";

const { values: args } = parseArgs({ options: { list: { type: "boolean", default: false }, save: { type: "string" }, with: { type: "string" } } });
const MODES = ["reference", "native"] as const;
type Mode = (typeof MODES)[number];
interface Row { name: string; set: "corpus" | "random"; before: string; svc: string; comp: string }
type Saved = { name: string } & Record<Mode, string>;
const lines = <T>(file: string): T[] => fs.readFileSync(file, "utf8").trim().split("\n").map((x) => JSON.parse(x) as T);
const rows = lines<Row>(path.join(path.dirname(fileURLToPath(import.meta.url)), "broker-table.jsonl"));
const other = args.with === undefined ? null : new Map(lines<Saved>(args.with).map((x) => [x.name, x]));

/** The result in a few words. A counterexample has to be one of `viz run` too. */
function result(p: Row, brokers: Mode): string {
  const r = check(p.svc, p.comp, { maxStates: p.set === "corpus" ? 60_000 : 4_000, brokers }) as OracleResult;
  if (r.result === "error") return `error ${r.errors[0].code}`;
  if (r.result !== "violation") return r.result;
  if (r.kind === "unreachable_goal") return r.kind;
  const w = runComponent(p.svc, p.comp, { trace: JSON.parse(JSON.stringify(r.steps)) }) as OracleResult;
  if (w.result !== "violation" || w.kind !== r.kind || w.property !== r.property) throw new Error(`${p.name}, ${brokers}: viz run does not give the violation (${r.kind})`);
  return `${r.kind}${r.property !== undefined ? ` ${r.property}` : ""}`;
}
const word = (x: string): string => (["proved", "inconclusive", "unreachable_goal"].includes(x) ? x : "a violation");
const change = (was: string, now: string): string => (now.startsWith("error") ? "refused by the types" : was === now ? "the same result"
  : `${word(was)}, and ${word(was) === "a violation" && word(now) === "a violation" ? "another one" : word(now)} now`);

const saved: Saved[] = [], counts = new Map<string, Record<string, number>>();
for (const p of rows) {
  const now = { name: p.name } as Saved;
  for (const mode of MODES) {
    const was = other?.get(p.name)?.[mode] ?? p.before, is = now[mode] = result(p, mode), what = change(was, is), c = counts.get(what) ?? {};
    c[`${p.set} ${mode}`] = (c[`${p.set} ${mode}`] ?? 0) + 1;
    counts.set(what, c);
    if (args.list && was !== is) console.log(`${p.name} (${mode}): ${was} -> ${is}`);
  }
  saved.push(now);
}
if (args.save !== undefined) fs.writeFileSync(args.save, `${saved.map((x) => JSON.stringify(x)).join("\n")}\n`);
console.log("| | corpus: reference | native | random: reference | native |\n|---|---|---|---|---|");
for (const [what, c] of [...counts].sort(([a], [b]) => (a < b ? -1 : 1))) console.log(`| ${what} | ${(["corpus", "random"] as const).flatMap((set) => MODES.map((mode) => c[`${set} ${mode}`] ?? 0)).join(" | ")} |`);
