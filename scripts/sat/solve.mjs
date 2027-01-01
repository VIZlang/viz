// The solver as a program, from the built package: what the speed report runs (docs/design/0.3-m0-solver.md, 6.4).
//   node scripts/sat/solve.mjs FILE.cnf [PROOF.lrat]
// It prints the answer and the model as the SAT competitions do, and ends with 10 (sat), 20 (unsat) or 0 (unknown). With a
// second file it writes the proof there, as binary LRAT, and checks it. Development only: it is not in the package.
import fs from "node:fs";
import { parseDimacs } from "../../packages/vizlang/dist/sat/dimacs.js";
import { lratBinary } from "../../packages/vizlang/dist/sat/lrat.js";
import { CdclSolver } from "../../packages/vizlang/dist/sat/solver.js";
import { checkLrat } from "../../packages/vizlang/dist/trusted/lrat-check.js";

const [file, proofFile] = process.argv.slice(2);
if (!file) { console.error("a DIMACS file is expected"); process.exit(1); }
const seconds = (f) => { const start = performance.now(), r = f(); return [r, (performance.now() - start) / 1000]; };
const [f, parsing] = seconds(() => parseDimacs(fs.readFileSync(file)));
const [[solver, answer], solving] = seconds(() => {
  const s = new CdclSolver({ proof: proofFile !== undefined });
  for (let v = 0; v < f.variables; v++) s.newVar();
  for (const c of f.clauses) s.addClause(c);
  return [s, s.solve()];
});
const out = [`c parse seconds: ${parsing}`, `c solve seconds: ${solving}`, `c total seconds: ${parsing + solving}`], stats = solver.stats();
for (const k of ["conflicts", "decisions", "propagations"]) out.push(`c ${k}: ${stats[k]}`);
if (answer === "sat") {
  const model = Array.from({ length: f.variables }, (_, i) => (solver.value(i + 1) ? i + 1 : -i - 1)), yes = new Set(model);
  if (!f.clauses.every((c) => c.some((l) => yes.has(l)))) throw new Error("the model does not satisfy the formula");
  out.push("s SATISFIABLE");
  for (let i = 0; i < model.length; i += 20) out.push(`v ${model.slice(i, i + 20).join(" ")}`);
  out.push("v 0");
} else if (answer === "unsat") {
  if (proofFile) {
    const proof = solver.takeProof(), [checked, checking] = seconds(() => checkLrat(f.clauses, proof));
    if (!checked.accepted) throw new Error(`the proof is refused: ${checked.reason}`);
    out.push(`c check seconds: ${checking}`);
    fs.writeFileSync(proofFile, lratBinary(proof));
  }
  out.push("s UNSATISFIABLE");
} else out.push("s UNKNOWN");
fs.writeSync(1, `${out.join("\n")}\n`);
process.exitCode = answer === "sat" ? 10 : answer === "unsat" ? 20 : 0;
