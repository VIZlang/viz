// Every test of the solver of 0.3 in one process, so that the start of tsx and the TypeScript compiler, which the
// mutations use, are paid for once (docs/design/0.3-m0-solver.md, 6.1). Each file also runs alone.
//   tsx test/sat.ts
import fs from "node:fs";
import { SAT_SHARED, SAT_TESTS } from "./sat-list.js";

// a file that is in neither list would be a test that nothing runs
const files = fs.readdirSync(new URL(".", import.meta.url)).filter((f) => /^sat-.*\.ts$/.test(f)).map((f) => f.slice(0, -3));
const listed = [...SAT_TESTS, ...SAT_SHARED];
const strays = [...files.filter((f) => !listed.includes(f)), ...listed.filter((f) => !files.includes(f))];
if (strays.length > 0) throw new Error(`test/sat-list.ts and the files test/sat-*.ts differ: ${strays.join(", ")}`);

// A test may end with process.exit(0), which would end the tests after it unseen: here it ends that test only. A test that
// fails ends the process, with its exit code.
const PASSED = Symbol("passed"), exit = process.exit.bind(process);
process.exit = ((code?: number) => { if ((code ?? process.exitCode ?? 0) !== 0) exit(code); throw PASSED; }) as typeof process.exit;

const times: string[] = [];
for (const name of SAT_TESTS) {
  console.log(`\n== ${name}`);
  const start = performance.now();
  try { await import(`./${name}.js`); } catch (e) { if (e !== PASSED) throw e; }
  times.push(`${name} ${((performance.now() - start) / 1000).toFixed(1)} s`);
}
console.log(`\nall ${SAT_TESTS.length} tests of the solver passed: ${times.join(", ")}`);
const cpu = process.cpuUsage();
console.log(`${(cpu.user / 1e6).toFixed(1)} s of user CPU time (all threads) and ${(cpu.system / 1e6).toFixed(1)} s of system time in ${process.uptime().toFixed(1)} s`);
