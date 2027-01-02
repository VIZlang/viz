// The tests of the CI in parts, one for each parallel job of .github/workflows/ci.yml:
//   npx tsx scripts/ci-parts.ts              checks that the parts the workflow runs are together every test of `npm test`,
//                                            `test:examples`, `test:replay` and `test:conformance`, each once, and that the
//                                            workflow's last job passes only if every other one did
//   npx tsx scripts/ci-parts.ts --part NAME  runs a part, one test after another, and names at its end each that failed
// Nothing has to be added here for a new test: what is not split or listed below is in the part `general`. test/ci-parts.ts tests the check.
//
// Measured (a run of 2026-12-26, on GitHub's runner with 4 processors; the start of a job, install and build, takes less than one
// minute). The four parts of test/durable-runtime.ts --quick, split by its own --shard, take 14, 12, 17 and 17 minutes: the first has the
// gates on the code too, and each a fourth of the 1,092 mutations. All the rest takes 84: 31 of them the part `general`, and 30 one
// test, test/differential/run-timed.ts --entries, with whose other runs the part `long` takes 33. So the other long tests (20 minutes)
// are beside the parts of the split suite, some 20 minutes each then, and that one test is what the slowest job waits for.
// The tests of the brokers came after that (2026-12-28): the 180 mutations of test/f9-runtime.ts take 68 minutes on a laptop, those of
// test/broker-units.ts 17, so the first is split too, and the others are beside its parts. Two days later (2026-12-30) the mutations of
// test/broker-units.ts took 50 minutes there, and the part `general` 55, of a run of 77: so that test is split in four, and the longest
// tests of `general` are beside its parts and those of test/f9-runtime.ts, for parts of 20 to 27 minutes. The tests of the native log
// (2027-01-01) have four parts of their own, of six minutes at the most each on a laptop: a fourth of test/log-engine.ts --quick takes 1.8 to 3.3
// there, test/log-store.ts --quick 1.7, log-bind.ts 1, log-rules.ts 1.3, test/examples/order-log.ts 1.4, log-host.ts 1.7, log-serve.ts 2.6 and
// log-programs.ts 2.2. The full forms are in .github/workflows/sweep.yml.
// The first run on GitHub had them through in 2 to 7 minutes, and the slowest parts took 41, 40 and 39 (2027-01-02); so the longest tests beside other parts and of `general` are beside these now,
// for parts of 31 minutes at the most: that is test/f9-runtime.ts --shard 1/5 alone, and nearly the one long test. Each run of a part ends with the time of each test, to choose the
// numbers and the lists again.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../packages/vizlang/test/durable-args.js";
import { testCommands, type Command } from "./test-commands.js";

export interface Part { name: string; commands: Command[] }
/** a test that is split, by its `--shard K/N`; the name of its parts; and how many */
export interface Split { test: string; name: string; parts: number }
export const SPLIT: readonly Split[] = [{ test: "test/durable-runtime.ts", name: "durable-runtime", parts: 4 }, { test: "test/f9-runtime.ts", name: "f9-runtime", parts: 5 }, { test: "test/broker-units.ts", name: "broker-units", parts: 4 },
  { test: "test/log-engine.ts", name: "log-engine", parts: 4 }];
/** the tests of the part `long`, with whatever options they are run */
export const LONG: readonly string[] = ["test/differential/run-timed.ts"];
/** the tests run beside a part of a split one, by the name of the part, with whatever options they are run */
export const BESIDE: Readonly<Record<string, readonly string[]>> = {
  "durable-runtime-2": ["test/tz-host.ts"],
  "durable-runtime-3": ["test/honest-peers.ts"],
  "durable-runtime-4": ["test/frontend.ts", "test/conformance/conformance.ts"],
  "f9-runtime-2": ["test/brokers-orbit.ts"],
  "f9-runtime-3": ["test/broker-answers.ts", "test/broker-small.ts", "test/broker-closed.ts", "test/broker-lemma-c.ts"],
  "f9-runtime-4": ["test/broker-lemmas.ts", "test/brokers-native.ts"],
  "f9-runtime-5": ["test/broker-ledger.ts"],
  "broker-units-1": ["test/peer-worlds.ts"],
  "broker-units-2": ["test/request-faults.ts", "test/host-hooks.ts"],
  "broker-units-3": ["test/timeline-zones.ts", "test/frontend-durable.ts", "test/frontend-http.ts", "test/http-sender.ts"],
  "broker-units-4": ["test/parallel.ts", "test/encode-timed.ts"],
  "log-engine-1": ["test/log-store.ts", "test/log-host.ts"],
  "log-engine-2": ["test/log-rules.ts", "test/examples/order-log.ts", "test/log-bind.ts", "test/store-folder.ts"],
  "log-engine-3": ["test/log-serve.ts", "test/unit-http.ts", "test/openapi.ts", "test/log-reader.ts", "test/two-loops.ts"],
  "log-engine-4": ["test/log-programs.ts", "test/durable-l0.ts", "test/log-durable.ts"],
};

export function partsOf(all: readonly Command[], split = SPLIT, long = LONG, beside = BESIDE): Part[] {
  const of = (c: Command): Split | undefined => split.find((s) => s.test === c.words[0]);
  const rest = all.filter((c) => !of(c)), isLong = (c: Command): boolean => long.includes(c.words[0]!);
  // (one beside a part that does not exist is in none, which `uncovered` finds)
  const placed = Object.values(beside).flat();
  return [{ name: "general", commands: rest.filter((c) => !isLong(c) && !placed.includes(c.words[0]!)) }, { name: "long", commands: rest.filter(isLong) }, ...split.flatMap((s) => Array.from({ length: s.parts }, (_, i) => ({
    name: `${s.name}-${i + 1}`, commands: [...all.filter((c) => of(c) === s).map((c) => ({ ...c, name: `${c.name} --shard ${i + 1}/${s.parts}`, words: [...c.words, "--shard", `${i + 1}/${s.parts}`] })),
      ...rest.filter((c) => beside[`${s.name}-${i + 1}`]?.includes(c.words[0]!))],
  })))];
}

/** What is not run exactly once by the parts of these names. */
export function uncovered(all: readonly Command[], names: readonly string[], parts: readonly Part[]): string[] {
  const wrong: string[] = [], runs = new Map<string, string[]>();
  for (const name of names) {
    const part = parts.find((p) => p.name === name);
    if (!part) { wrong.push(`there is no part '${name}'`); continue; }
    if (part.commands.length === 0) wrong.push(`the part '${name}' has no test`);
    for (const c of part.commands) {
      const [, whole, shard] = /^(.*?)(?: --shard (\d+\/\d+))?$/.exec(c.name)!;
      runs.set(whole!, [...(runs.get(whole!) ?? []), shard ?? "1/1"]);
    }
  }
  for (const c of all) {
    const got = runs.get(c.name) ?? [], n = Number(got[0]?.split("/")[1] ?? 1), want = Array.from({ length: n }, (_, i) => `${i + 1}/${n}`), i = all.filter((x) => x.name === c.name).length;
    if (i > 1) wrong.push(`'${c.name}' is there ${i} times`);
    for (const s of want) if (got.filter((x) => x === s).length !== 1) wrong.push(`'${c.name}'${n > 1 ? `, part ${s},` : ""} is run ${got.filter((x) => x === s).length} times`);
    for (const s of new Set(got)) if (!want.includes(s)) wrong.push(`'${c.name}' is run in parts of different numbers: ${got.join(", ")}`);
  }
  for (const n of runs.keys()) if (!all.some((c) => c.name === n)) wrong.push(`'${n}' is no test of the scripts`);
  return wrong;
}

/** the check that the rules of the branches ask for: the job of this name */
export const REQUIRED = "ubuntu-latest, Node 22";
const RUN = "npx tsx scripts/ci-parts.ts";
/** what the other jobs run beside the parts */
const CHECKS = ["npm run typecheck", "scripts/tz-check.sh", RUN];
const GATE = ["        run: |", '          echo "$RESULTS"', '          for r in $RESULTS; do [ "$r" = success ] || exit 1; done'].map((l) => l.slice(4)).join("\n");

/** What is wrong with the workflow, read as text: it is written in the plain form that this knows, and any other is refused. */
export function wrongIn(yml: string, all: readonly Command[], parts: readonly Part[], long = LONG, beside = BESIDE, split = SPLIT): string[] {
  const wrong: string[] = [], lines = yml.replaceAll("\r\n", "\n").split("\n").filter((l) => !/^\s*(#|$)/.test(l)).map((l) => l.replace(/\s+$/, ""));
  const at = lines.indexOf("jobs:"), jobs = new Map<string, string[]>();
  if (at < 0) return ["the workflow has no line 'jobs:'"];
  let of: string[] = [];
  for (const l of lines.slice(at + 1)) {
    const id = /^ {2}([\w-]+):$/.exec(l);
    if (id) jobs.set(id[1]!, of = []); else if (/^ {4}/.test(l)) of.push(l.slice(4)); else wrong.push(`not a line of a job: ${l}`);
  }
  const has = (job: string[], line: string): boolean => job.some((l) => l.replace(/^ *(- )?/, "") === line), last = [...jobs].filter(([, j]) => j.includes(`name: ${REQUIRED}`));
  if (last.length !== 1) return [...wrong, `${last.length} jobs have the name '${REQUIRED}'`];
  const [id, gate] = last[0]!, others = [...jobs].filter(([n]) => n !== id);
  if (!gate.includes(`needs: [${others.map(([n]) => n).join(", ")}]`)) wrong.push(`the last job does not need all the others: needs: [${others.map(([n]) => n).join(", ")}]`);
  if (!gate.includes("if: always()")) wrong.push("the last job is skipped, which counts as passed, when another fails: if: always()");
  if (!has(gate, "RESULTS: ${{ join(needs.*.result, ' ') }}") || !gate.join("\n").endsWith(GATE)) wrong.push("the last job does not look at the result of each other job");
  // a step or a job that may be left out, or may fail
  for (const [n, job] of jobs) for (const l of job) if (/^ *(- )?["']?(continue-on-error|if|include|exclude)["']? *:/.test(l) && !(n === id && l === "if: always()")) wrong.push(`the job '${n}' has '${l.trim()}'`);
  const run = others.flatMap(([, j]) => j), lists = run.flatMap((l) => /^ {4}part: \[([\w, -]+)\]$/.exec(l)?.[1]!.split(/, */) ?? []);
  for (const c of CHECKS) if (!has(run, `run: ${c}`)) wrong.push(`no job runs '${c}'`);
  for (const [n, j] of others) {
    const runs = j.filter((l) => l.replace(/^ *(- )?/, "") === `run: ${RUN} --part \${{ matrix.part }}`).length;
    if ((runs > 0) !== j.some((l) => l.startsWith("    part: "))) wrong.push(`the job '${n}' has a list of parts and does not run them, or has none`);
    else if (runs > 1) wrong.push(`the job '${n}' runs its parts ${runs} times`);
  }
  for (const [list, tests] of [["long", long], ["split", split.map((s) => s.test)], ...Object.entries(beside).map(([part, ts]) => [`'${part}'`, ts] as const)] as const)
    for (const t of tests) if (!all.some((c) => c.words[0] === t)) wrong.push(`the list of the ${list} tests has '${t}', which is no test of the scripts`);
  return [...wrong, ...uncovered(all, lists, parts)];
}

/** Runs a part, and returns the exit code. */
function runPart(root: string, part: Part): number {
  const tsx = path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), times: string[] = [];
  const failed: string[] = [];
  for (const c of part.commands) {
    console.log(`\n== ${c.name}`);
    const start = performance.now(), code = spawnSync(process.execPath, [tsx, ...c.words], { cwd: c.cwd, stdio: "inherit" }).status;
    times.push(`${((performance.now() - start) / 1000).toFixed(1).padStart(8)} s  ${c.name}`);
    // (npm would end here: the tests after it are run too, so that one run of the CI tells all that fails)
    if (code !== 0) failed.push(c.name);
  }
  console.log(`\n${times.join("\n")}\n${failed.length ? `FAILED: ${failed.join(", ")}` : `the part '${part.name}' passed: ${part.commands.length} of the tests`}`);
  return failed.length ? 1 : 0;
}

if (isMain(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), args = process.argv.slice(2);
  const { unit, rest } = testCommands(root), all = [...unit, ...rest], parts = partsOf(all), part = parts.find((p) => p.name === args[1]);
  if (args.length === 0) {
    const wrong = wrongIn(fs.readFileSync(path.join(root, ".github", "workflows", "ci.yml"), "utf8"), all, parts);
    for (const p of parts) console.log(`${p.name}: ${p.commands.length === 1 ? p.commands[0]!.name : `${p.commands.length} commands`}`);
    console.log(wrong.length ? `FAILED:\n  ${wrong.join("\n  ")}` : `the ${parts.length} parts are the ${all.length} tests, each once, and the last job needs them all`);
    process.exitCode = wrong.length ? 1 : 0;
  } else if (args.length === 2 && args[0] === "--part" && part && part.commands.length > 0) process.exitCode = runPart(root, part);
  else throw new Error(`--part takes one of ${parts.map((p) => p.name).join(", ")}, not '${args.join(" ")}'`);
}
