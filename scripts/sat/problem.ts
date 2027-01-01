// What the solvers are asked (docs/design/0.3-m0-solver.md, 6.2): a formula that grows, with a query after each part.
// A plain CNF is a problem with one query, of all its clauses and no assumptions.
import { dimacs, parseDimacs } from "../../packages/vizlang/src/sat/dimacs.js";

/** the largest variable of a DIMACS file here (src/sat/dimacs.ts) */
const MOST = 2 ** 30 - 1;
export type Answer = "sat" | "unsat";
export interface Query {
  /** the clauses that are there: the first `clauses` of the problem */
  clauses: number;
  assumptions: number[];
  /** the answer, when something other than a solver gives it */
  known: Answer | null;
}
export interface Problem { name: string; variables: number; clauses: number[][]; queries: Query[] }

export const plain = (name: string, variables: number, clauses: number[][], known: Answer | null = null): Problem =>
  ({ name, variables, clauses, queries: [{ clauses: clauses.length, assumptions: [], known }] });

export const clausesOf = (p: Problem, q: Query): number[][] => p.clauses.slice(0, q.clauses);
/** the query as one formula: its assumptions are unit clauses at the end */
export const asOne = (p: Problem, q: Query): number[][] => [...clausesOf(p, q), ...q.assumptions.map((l) => [l])];
export const queryFile = (p: Problem, q: Query): Uint8Array => dimacs(clausesOf(p, q), { variables: p.variables, assumptions: q.assumptions });

/** The incremental form of DIMACS: the header `p inccnf`, clauses, and a line `a LITERALS 0` for each query, which is
 *  about the clauses before it. Known answers and the name are comments that this reader takes back. */
export function writeProblem(p: Problem): string {
  const out = [`c name ${p.name}`, `c variables ${p.variables}`, "p inccnf"];
  let done = 0;
  for (const q of p.queries) {
    for (; done < q.clauses; done++) out.push([...p.clauses[done]!, 0].join(" "));
    if (q.known) out.push(`c known ${q.known}`);
    out.push(["a", ...q.assumptions, 0].join(" "));
  }
  for (; done < p.clauses.length; done++) out.push([...p.clauses[done]!, 0].join(" "));
  return `${out.join("\n")}\n`;
}
/** Reads what `writeProblem` writes, or a DIMACS file. Every line is a comment, a clause or a query, whole. */
export function readProblem(bytes: Uint8Array, name: string): Problem {
  const text = new TextDecoder().decode(bytes);
  if (!/^p inccnf\s*$/m.test(text)) {
    let f: ReturnType<typeof parseDimacs>;
    try { f = parseDimacs(bytes); } catch (e) { throw new Error(`${name}: ${(e as Error).message}`); }
    if (f.warnings.length > 0) throw new Error(`${name}: ${f.warnings.join("; ")}`);
    return plain(name, f.variables, f.clauses);
  }
  const p: Problem = { name, variables: 0, clauses: [], queries: [] };
  let known: Answer | null = null, header = false;
  text.split("\n").forEach((line, i) => {
    const bad = (why: string): never => { throw new Error(`${name}, line ${i + 1}: ${why}`); };
    const words = line.trim().split(/\s+/).filter((w) => w !== "");
    if (words.length === 0) return;
    if (words[0] === "c") {
      if (words[1] === "name") p.name = words.slice(2).join(" ");
      if (words[1] === "variables") p.variables = Math.max(p.variables, words.length === 3 && /^\d+$/.test(words[2]!) && Number(words[2]) <= MOST ? Number(words[2]) : bad("a number of variables is expected"));
      if (words[1] === "known") known = words[2] === "sat" || words[2] === "unsat" ? words[2] : bad("a known answer is sat or unsat");
      return;
    }
    if (words[0] === "p") { if (header || words.join(" ") !== "p inccnf") bad("one header 'p inccnf' is expected"); header = true; return; }
    if (!header) bad("the header comes first");
    const query = words[0] === "a", numbers = query ? words.slice(1) : words;
    if (!numbers.every((w) => /^(0|-?[1-9][0-9]*)$/.test(w))) bad("not an integer");
    const literals = numbers.map(Number);
    if (literals.indexOf(0) !== literals.length - 1 || literals.length === 0) bad("one 0 at the end of the line is expected");
    literals.pop();
    if (literals.some((l) => Math.abs(l) > MOST)) bad(`a variable is over ${MOST}`);
    for (const l of literals) p.variables = Math.max(p.variables, Math.abs(l));
    if (query) { p.queries.push({ clauses: p.clauses.length, assumptions: literals, known }); known = null; } else p.clauses.push(literals);
  });
  return p;
}
