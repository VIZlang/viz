// The parts of the CI (scripts/ci-parts.ts): together they are every test of the scripts, each once, and the check of that finds
// a test left out, one run twice, a part of a suite that no job runs, and a last job that would pass though another did not.
//   tsx test/ci-parts.ts
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BESIDE, LONG, partsOf, SPLIT, uncovered, wrongIn } from "../../../scripts/ci-parts.js";
import { commandsOf, testCommands } from "../../../scripts/test-commands.js";
import { partOf, passed } from "./durable-args.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string): void => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const says = (f: () => unknown): string => { try { return `no error: ${JSON.stringify(f())}`; } catch (e) { return (e as Error).message; } };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.."), { unit, rest } = testCommands(root), all = [...unit, ...rest], parts = partsOf(all);
const yml = fs.readFileSync(path.join(root, ".github", "workflows", "ci.yml"), "utf8").replaceAll("\r\n", "\n"), names = parts.map((p) => p.name);

// the commands, against the text of the scripts
const text = (dir: string, n: string): string => (JSON.parse(fs.readFileSync(path.join(root, dir, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts[n]!;
const written = [text("packages/vizlang", "test"), text(".", "test:examples"), text(".", "test:replay"), text(".", "test:conformance")].join(" && ");
line(all.map((c) => `tsx ${c.words.join(" ")}`).join(" && ") === written, `the ${all.length} commands are those of the scripts, in their order`);
const now = wrongIn(yml, all, parts);
line(now.length === 0, `the workflow runs each of them once${now.length ? `; not so: ${now.join("; ")}` : ""}`);

// the workflow with a defect
const list = `part: [${names.join(", ")}]`, defects: [name: string, from: string, to: string, says: string][] = [
  ["a part is left out", ", durable-runtime-3", "", "part 3/4, is run 0 times"],
  ["the part of all the rest is left out", "general, ", "", "'packages/vizlang: test/selftest.ts' is run 0 times"],
  ["a part is there twice", "durable-runtime-3", "durable-runtime-2", "part 2/4, is run 2 times"],
  ["a part that does not exist", list, `${list.slice(0, -1)}, more]`, "there is no part 'more'"],
  ["the parts are not run", " --part ${{ matrix.part }}", "", "has a list of parts and does not run them"],
  ["the parts are run twice", "      - name: Tests\n", "      - name: Again\n        run: npx tsx scripts/ci-parts.ts --part ${{ matrix.part }}\n      - name: Tests\n", "runs its parts 2 times"],
  ["the check of the parts is not run", "        run: npx tsx scripts/ci-parts.ts\n", "        run: npm --version\n", "no job runs 'npx tsx scripts/ci-parts.ts'"],
  ["no typecheck", "run: npm run typecheck", "run: npm --version", "no job runs 'npm run typecheck'"],
  ["no check of the time zones", "run: scripts/tz-check.sh", "run: npm --version", "no job runs 'scripts/tz-check.sh'"],
  ["the last job has another name", "name: ubuntu-latest, Node 22", "name: ubuntu-latest, Node 24", "0 jobs have the name"],
  ["a second job has its name", "name: Tests, ${{ matrix.part }}", "name: ubuntu-latest, Node 22", "2 jobs have the name"],
  ["the last job does not need the tests", "needs: [checks, tests]", "needs: [checks]", "does not need all the others"],
  ["a new job that the last one does not need", "  tests:\n", "  more:\n    runs-on: ubuntu-latest\n  tests:\n", "does not need all the others"],
  ["the last job is skipped", "    if: always()\n", "", "the last job is skipped"],
  ["the last job runs only after a success", "if: always()", "if: success()", "the last job is skipped"],
  ["the last job looks at one result", "needs.*.result", "needs.checks.result", "does not look at the result"],
  ["the last job lets a skip pass", '[ "$r" = success ]', '[ "$r" != failure ]', "does not look at the result"],
  ["what comes after its loop hides it", "|| exit 1; done\n", "|| exit 1; done\n          true\n", "does not look at the result"],
  ["a step may fail", "      - name: Typecheck\n", "      - name: Typecheck\n        continue-on-error: true\n", "has 'continue-on-error: true'"],
  ["a step may be left out", "      - name: Typecheck\n", "      - if: github.event_name == 'push'\n        name: Typecheck\n", "has '- if:"],
  ["a part is excluded", "      matrix:\n", "      matrix:\n        exclude: [{ part: general }]\n", "has 'exclude:"],
  ["a form that is not read", "  tests:\n", "  \"tests\":\n", "not a line of a job"],
];
for (const [name, from, to, want] of defects) {
  const n = yml.split(from).length - 1, wrong = wrongIn(yml.replace(from, () => to), all, parts).join("; ");
  line(n === 1 && wrong.includes(want), `found: ${name}${n !== 1 ? `; the text occurs ${n} times` : wrong.includes(want) ? "" : `; what was found: ${wrong || "nothing"}`}`);
}
// a test that is added is in a part without a change, and one that is there twice is told
const more = [...all, ...commandsOf("tsx test/new.ts --x 1", root, root)];
line(wrongIn(yml, more, partsOf(more)).length === 0 && wrongIn(yml, more, parts).join().includes("'.: test/new.ts --x 1' is run 0 times"), "a new test is in a part at once, and is found when it is in none");
line(uncovered([...all, all[0]!], names, partsOf([...all, all[0]!])).join().includes("is there 2 times") && uncovered(all.slice(1), names, parts).join().includes("is no test of the scripts"), "a test that is there twice, and one that no script has, are found");
line(uncovered(all, names, partsOf(all, [{ ...SPLIT[0]!, parts: 5 }])).join().includes("part 5/5, is run 0 times") && uncovered(all, names, partsOf(all, [{ ...SPLIT[0]!, test: "test/gone.ts" }], LONG, {})).join().includes("has no test")
  && wrongIn(yml, all, parts, LONG, BESIDE, [{ ...SPLIT[0]!, test: "test/gone.ts" }]).join() === "the list of the split tests has 'test/gone.ts', which is no test of the scripts", "a split into more parts than the workflow has, and a split of a test that is gone, are found");
line(wrongIn(yml, all, parts, ["test/gone.ts"]).join() === "the list of the long tests has 'test/gone.ts', which is no test of the scripts", "a long test that is gone is found");
line(wrongIn(yml, all, parts, LONG, { ...BESIDE, "durable-runtime-1": ["test/gone.ts"] }).join() === "the list of the 'durable-runtime-1' tests has 'test/gone.ts', which is no test of the scripts", "a test that is gone, in the list of those beside a part, is found");
const moved = (to: string, t = "test/sat.ts"): string => uncovered(all, names, partsOf(all, SPLIT, LONG, { ...BESIDE, [to]: [...(BESIDE[to] ?? []), t] })).join("; ");
line(moved("durable-runtime-3") === "" && moved("durable-runtime-9").includes("'packages/vizlang: test/sat.ts' is run 0 times") && moved("durable-runtime-3", "test/parallel.ts").includes("'packages/vizlang: test/parallel.ts' is run 2 times")
  && moved("durable-runtime-3", LONG[0]).includes("is run 2 times"), "a test moved beside a part is run once; one beside a part that does not exist, beside two, or beside one and among the long, is found");

// the parts of a suite's mutations
const seven = [1, 2, 3, 4, 5, 6, 7], split = (n: number): number[][] => Array.from({ length: n }, (_, i) => partOf(seven, `${i + 1}/${n}`).list);
line(JSON.stringify(split(3)) === "[[1,4,7],[2,5],[3,6]]" && seven.every((n) => split(n).flat().sort().join() === seven.join()), "the parts 1 to N of a list have every element once");
line(["0/3", "4/3", "1/8", "1", "1/3x", "01/3", "1/0"].every((x) => says(() => partOf(seven, x)).startsWith("--shard takes a part K/N")), "a part that does not exist, or would be empty, is an error");
line(passed({ code: false, mutants: 187, part: { k: 2, n: 4, of: 747 } }) === "each of the 187 mutations of part 2/4 (of 747 in all) fails its gate (the code itself was not run)", "a part claims only what it ran");

// the scripts, run: a wrong name, a failing test, what is not reproduced
const tsx = path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), run = (args: string[], cwd = root): [number | null, string] => { const r = spawnSync(process.execPath, [tsx, ...args], { cwd, encoding: "utf8" }); return [r.status, r.stdout + r.stderr]; };
for (const args of [["--part", "none"], ["--part"], ["general"], ["--part", "general", "x"]]) { const [code, out] = run([path.join(root, "scripts", "ci-parts.ts"), ...args]); line(code === 1 && out.includes("--part takes one of"), `refused: ci-parts.ts ${args.join(" ")}`); }
for (const [args, want] of [[["--shard", "5/4"], "--shard takes a part K/N"], [["--shard", "1/4", "--no-mutants"], "a part of the whole suite"], [["--shard", "x"], "--shard takes"]] as const) { const [code, out] = run([path.join(root, "packages", "vizlang", "test", "durable-runtime.ts"), "--quick", ...args]); line(code === 1 && out.includes(want), `refused: durable-runtime.ts ${args.join(" ")}`); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-ci-parts-"));
try {
  // a copy of the scripts over tests of its own: both parts run what is theirs, and a failure does not end a part
  const put = (f: string, s: string): void => { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), s); }, pkgOf = (dir: string): { scripts: Record<string, string> } => JSON.parse(fs.readFileSync(path.join(root, dir, "package.json"), "utf8")) as { scripts: Record<string, string> };
  for (const f of ["scripts/ci-parts.ts", "scripts/test-commands.ts", "packages/vizlang/test/durable-args.ts"]) put(f, fs.readFileSync(path.join(root, f), "utf8"));
  fs.symlinkSync(path.join(root, "node_modules"), path.join(tmp, "node_modules"), "junction");
  const say = (s: string, code = 0): string => `console.log("ran ${s}", process.argv.slice(2).join(" ")); process.exit(${code});\n`, of = (part: string): [number | null, string] => { const [code, out] = run(["scripts/ci-parts.ts", "--part", part], tmp); return [code, out.split("\n").filter((l) => /^(ran|FAILED)/.test(l)).join("|")]; }, top = pkgOf("."), viz = (test: string): string => JSON.stringify({ type: "module", scripts: { test } });
  put("package.json", JSON.stringify({ type: "module", scripts: { ...top.scripts, "test:examples": "tsx test/c.ts", "test:replay": "tsx test/d.ts", "test:conformance": "tsx test/e.ts --http" } }));
  put("packages/vizlang/package.json", viz("tsx test/a.ts && tsx test/durable-runtime.ts --quick && tsx test/b.ts"));
  for (const f of ["a", "b", "durable-runtime"]) put(`packages/vizlang/test/${f}.ts`, say(f, f === "b" ? 1 : 0));
  put("test/c.ts", say("c")); put("test/d.ts", say("d", 3)); put("test/e.ts", say("e"));
  const got = [of("general"), of("durable-runtime-2")];
  const right = JSON.stringify(got) === JSON.stringify([[1, "ran a |ran b |ran c |ran d |ran e --http|FAILED: packages/vizlang: test/b.ts, .: test/d.ts"], [0, "ran durable-runtime --quick --shard 2/4"]]);
  line(right, `a part runs all its tests in their order, and names each that failed${right ? "" : `; not so: ${JSON.stringify(got)}`}`);
  const refused = (scripts: Record<string, string>, test = "tsx test/a.ts"): string => { put("package.json", JSON.stringify({ scripts: { ...top.scripts, ...scripts } })); put("packages/vizlang/package.json", viz(test)); return says(() => testCommands(tmp)); };
  line(refused({ check: "npm test" }).includes("the script 'check' is not the one") && refused({ pretest: "x" }).includes("package.json: pretest") && refused({}, "tsx test/a.ts && node b.js").includes("not 'tsx") && refused({}, "tsx 'test/a.ts'").includes("shell syntax"), "a script that goes another way, a hook, and a command that is not a plain tsx are refused");
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks of the CI's parts passed`);
process.exitCode = failures ? 1 : 0;
