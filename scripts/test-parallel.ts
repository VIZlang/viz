// `npm run check` on every core: the same build, typecheck and tests, the differential tests split by seed.
//   npx tsx scripts/test-parallel.ts [--jobs N] [--shards K] [--verbose]
// It builds first (the tests read dist/), then runs the typecheck and every test of `npm test`, `test:examples`,
// `test:replay` and `test:conformance` (read from the package.json files, so a new test is picked up) in a pool of
// N processes (default: the number of cores). A differential test (test/differential/run*.ts with --count) runs as K
// parts of its seeds (default: N) and a merge that makes its checks over the totals (test/differential/shard.ts), so
// it checks what one run over all the seeds checks. Each test's output is printed when it ends (in full for a
// failure, its last lines otherwise; all of it with --verbose), then the time of each test. The exit code is 1 if
// any failed. The tests share nothing: temporary directories are their own, servers listen on port 0. A test with
// workers of its own (test/durable-runtime.ts, default: every core but one) runs on one process here (--jobs 1), the
// pool already using every core; its output is the same either way.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SAT_TESTS } from "../packages/vizlang/test/sat-list.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = path.join(root, "packages", "vizlang");
const tsx = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
const args = process.argv.slice(2);
for (const a of args) if (a.startsWith("--") && !["--jobs", "--shards", "--verbose"].includes(a)) throw new Error(`test-parallel: unknown option '${a}'`);
const whole = (name: string, def: number) => {
  const i = args.indexOf(name);
  if (i < 0) return def;
  const v = args[i + 1];
  if (!/^[1-9][0-9]*$/.test(v)) throw new Error(`${name} takes a whole number above 0, got '${v}'`);
  return Number(v);
};
const jobs = whole("--jobs", os.cpus().length);
const shards = whole("--shards", jobs);
const verbose = args.includes("--verbose");

interface Job { name: string; cwd: string; argv: string[]; after?: string[] }
interface Done { job: Job; code: number; out: string; ms: number }

/** The commands of an npm script: `tsx a.ts --x 1 && tsx b.ts`, each a tsx run in `cwd`. */
const commandsOf = (script: string, cwd: string): Job[] => script.split("&&").map((c) => c.trim()).map((c) => {
  // plain words only: a quote, an escape, a variable, a glob or another operator means something to the shell npm runs
  // the script in, which this split would not reproduce (a quoted '--entries' would reach the test with its quotes)
  // (words are separated by spaces only: a newline would start another command, a tab is not needed)
  if (/[^\w ./:=,@+-]/.test(c)) throw new Error(`test-parallel: a test command with shell syntax this runner does not reproduce: ${c}`);
  const words = c.split(/\s+/);
  if (words[0] !== "tsx") throw new Error(`test-parallel: a test command that is not 'tsx …': ${c}`);
  return { name: `${path.relative(root, cwd) || "."}: ${words.slice(1).join(" ")}`, cwd, argv: [tsx, ...words.slice(1)] };
});

const rootPkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
const vizPkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")) as { scripts: Record<string, string> };
// npm runs a script's pre and post hooks around it; this runner launches the commands of the scripts directly, so a
// hook on any script `npm run check` goes through would be skipped here: refuse to run rather than pass without it
const hooked = [
  ...["check", "build", "typecheck", "test", "test:examples", "test:replay", "test:conformance"].map((n) => ({ pkg: rootPkg, where: "package.json", n })),
  ...["build", "test"].map((n) => ({ pkg: vizPkg, where: "packages/vizlang/package.json", n })),
].flatMap(({ pkg, where, n }) => ["pre", "post"].filter((p) => Object.hasOwn(pkg.scripts, p + n)).map((p) => `${where}: ${p}${n}`));
// the scripts around the tests, which this runner does itself (the build, the typecheck, npm test into the package):
// a command added to one of them would run in npm run check and not here, so they must be these
const mirrored: [Record<string, string>, string, string][] = [
  [rootPkg.scripts, "check", "npm run build && npm run typecheck && npm test && npm run test:examples && npm run test:replay && npm run test:conformance"],
  [rootPkg.scripts, "build", "npm run build --workspace vizlang"],
  [rootPkg.scripts, "typecheck", "tsc --noEmit"],
  [rootPkg.scripts, "test", "npm run test --workspace vizlang"],
];
for (const [scripts, n, body] of mirrored) if (scripts[n] !== body) throw new Error(`test-parallel: the script '${n}' is not the one this runner does ('${body}'): update scripts/test-parallel.ts with it`);
if (hooked.length) throw new Error(`test-parallel: npm hooks this runner does not run (${hooked.join(", ")}); run npm run check, or add their commands to the runner`);
const tests: Job[] = [
  // test/sat.ts runs the solver's tests in one process; here each is a job
  ...(/\btsx test\/sat\.ts(?= &&|$)/.test(vizPkg.scripts.test) ? commandsOf(vizPkg.scripts.test.replace(/\btsx test\/sat\.ts(?= &&|$)/, SAT_TESTS.map((t) => `tsx test/${t}.ts`).join(" && ")), pkgDir)
    : (() => { throw new Error("test-parallel: 'tsx test/sat.ts' is not in npm test: update scripts/test-parallel.ts with it"); })()),
  ...["test:examples", "test:replay", "test:conformance"].flatMap((s) => commandsOf(rootPkg.scripts[s], root)),
];

// the differential tests as parts, each followed by its merge
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-test-parallel-"));
const merges = new Map<string, { job: Job; parts: string[] }>();
const queue: Job[] = [{ name: "typecheck", cwd: root, argv: [path.join(root, "node_modules", "typescript", "bin", "tsc"), "--noEmit"] }];
for (const t of tests) {
  // a test that would start workers of its own on every core: one process, as the pool already uses every core
  if (/test[\\/]durable-runtime\.ts$/.test(t.argv[1]) && !t.argv.includes("--jobs")) t.argv.push("--jobs", "1");
  const i = t.argv.indexOf("--count");
  const n = i < 0 ? NaN : Number(t.argv[i + 1]);
  // run as it is, as npm test runs it: not a differential test, one part asked for, or fewer than two seeds (a count of
  // 0 still tests the fixtures of part 1; a count that is not a whole number is the test's to refuse)
  if (!/test[\\/]differential[\\/]run[\w-]*\.ts$/.test(t.argv[1]) || shards === 1 || !Number.isSafeInteger(n) || n < 2) { queue.push(t); continue; }
  const k = Math.min(shards, n);
  const file = path.join(tmp, `${merges.size}.json`);
  const parts = Array.from({ length: k }, (_, j) => `${t.name} [part ${j + 1}/${k}]`);
  merges.set(t.name, { job: { name: `${t.name} [merge of ${k}]`, cwd: t.cwd, argv: [...t.argv, "--merge", file] }, parts });
  for (let j = 1; j <= k; j++) queue.push({ name: parts[j - 1], cwd: t.cwd, argv: [...t.argv, "--shard", `${j}/${k}`] });
}
// the longest first, by the times of the last run (kept in node_modules/.cache), the parts before the rest otherwise
const timesFile = path.join(root, "node_modules", ".cache", "viz-test-times.json");
let lastTimes: Record<string, number> = {};
try { lastTimes = JSON.parse(fs.readFileSync(timesFile, "utf8")) as Record<string, number>; } catch { lastTimes = {}; }
const guess = (j: Job) => lastTimes[j.name] ?? (/\[part /.test(j.name) ? 60_000 : 10_000);
queue.sort((a, b) => guess(b) - guess(a));

/** A process, as a result: its exit code and output; a process that cannot start is a failed result, settled once. */
const start = (job: Job, cmd: string, argv: string[], opts: { cwd: string; shell?: boolean }): Promise<Done> => new Promise((resolve) => {
  const t0 = Date.now();
  let out = "", settled = false;
  const settle = (code: number) => { if (!settled) { settled = true; resolve({ job, code, out, ms: Date.now() - t0 }); } };
  let p: ReturnType<typeof spawn>;
  try { p = spawn(cmd, argv, { ...opts, env: process.env }); } catch (e) { out = `could not start: ${(e as Error).message}`; settle(1); return; }
  p.stdout?.on("data", (d) => { out += d; });
  p.stderr?.on("data", (d) => { out += d; });
  p.on("error", (e) => { out += `\ncould not start: ${e.message}`; settle(1); });
  p.on("close", (code) => settle(code ?? 1));
});
const run = (job: Job): Promise<Done> => start(job, process.execPath, job.argv, { cwd: job.cwd });

const t0 = Date.now();
const done: Done[] = [];
const report = (d: Done) => {
  const ok = d.code === 0;
  console.log(`${ok ? "ok  " : "FAIL"} ${d.job.name} (${(d.ms / 1000).toFixed(1)} s)`);
  const lines = d.out.trimEnd().split("\n").filter((l) => !l.startsWith("SHARD-RESULT "));
  const shown = ok && !verbose ? lines.slice(-2) : lines;
  for (const l of shown) if (l.trim()) console.log(`     ${l}`);
};

// 1. the build, alone: the tests read dist/
{
  const b = await start({ name: "build", cwd: root, argv: [] }, process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"], { cwd: root, shell: process.platform === "win32" });
  done.push(b);
  report(b);
  if (b.code !== 0) { console.log("test-parallel: the build failed"); process.exit(1); }
}

// 2. the pool
const results = new Map<string, Done>();
await new Promise<void>((resolve) => {
  let running = 0;
  const next = () => {
    if (!queue.length && !running) { resolve(); return; }
    while (running < jobs && queue.length) {
      const job = queue.shift()!;
      running++;
      void run(job).then((d) => {
        running--;
        results.set(job.name, d);
        done.push(d);
        report(d);
        // a differential test whose parts have all ended: its merge, with their counters
        for (const [name, m] of merges) {
          if (!m.parts.includes(job.name) || !m.parts.every((p) => results.has(p))) continue;
          const counters = m.parts.map((p) => results.get(p)!.out.split("\n").find((l) => l.startsWith("SHARD-RESULT ")));
          if (counters.every((c) => c !== undefined)) {
            const file = m.job.argv[m.job.argv.length - 1];
            fs.writeFileSync(file, JSON.stringify(counters.map((c) => JSON.parse(c!.slice("SHARD-RESULT ".length)))));
            queue.unshift(m.job);
          } else {
            const d2: Done = { job: m.job, code: 1, out: `${name}: a part ended without its counters`, ms: 0 };
            done.push(d2);
            report(d2);
          }
        }
        next();
      });
    }
  };
  next();
});

const failed = done.filter((d) => d.code !== 0);
const wall = Date.now() - t0;
const cpu = done.reduce((a, d) => a + d.ms, 0);
console.log(`\ntimes (the longest first):`);
for (const d of [...done].sort((a, b) => b.ms - a.ms).slice(0, 15)) console.log(`  ${(d.ms / 1000).toFixed(1).padStart(7)} s  ${d.job.name}`);
console.log(`\n${done.length} runs on ${jobs} processes: ${(wall / 1000).toFixed(1)} s (the runs one after another: ${(cpu / 1000).toFixed(1)} s)`);
fs.rmSync(tmp, { recursive: true, force: true });
try {
  fs.mkdirSync(path.dirname(timesFile), { recursive: true });
  fs.writeFileSync(timesFile, JSON.stringify(Object.fromEntries(done.map((d) => [d.job.name, d.ms]))));
} catch { /* the order of the next run is only a guess */ }
if (failed.length) {
  console.log(`test-parallel FAILED: ${failed.length} run(s): ${failed.map((d) => d.job.name).join("; ")}`);
  process.exitCode = 1;
} else console.log("test-parallel PASSED: the build, the typecheck and every test");
