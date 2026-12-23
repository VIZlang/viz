// DIMACS CNF files (docs/design/0.3-m0-solver.md, section 5.1). Untrusted: no verdict of VIZ rests on a file.
import { Bytes, TextReader } from "./bytes.js";
import type { Clauses, Literal } from "./types.js";

/** the largest variable that the checker takes (src/trusted/lrat-check.ts) */
const MAX_VAR = 2 ** 30 - 1;

export interface Dimacs {
  /** the number of variables: the header's, or the largest one used if that is more */
  variables: number;
  clauses: number[][];
  /** where the header disagrees with the contents */
  warnings: string[];
}

/** Reads a `p cnf V C` file: comments anywhere, clauses across lines, a last clause without its 0. The `%` that ends
 *  the files of an old benchmark library ends the file here too: what follows it there is not a clause. */
export function parseDimacs(bytes: Uint8Array): Dimacs {
  const r = new TextReader(bytes);
  if (!r.more() || !r.starts("p")) r.fail("the header 'p cnf VARIABLES CLAUSES' is missing");
  if (r.word() !== "p" || !r.more(false) || r.word() !== "cnf") r.fail("the header is not 'p cnf VARIABLES CLAUSES'");
  const count = (what: string): number => {
    if (!r.more()) r.fail(`the header has no number of ${what}`);
    const n = r.int();
    if (n < 0) r.fail(`the header has a negative number of ${what}`);
    return n;
  };
  const declared = count("variables"), expected = count("clauses");
  if (declared > MAX_VAR) r.fail(`more than ${MAX_VAR} variables`);
  const clauses: number[][] = [], warnings: string[] = [];
  let clause: number[] = [], used = 0;
  while (r.more() && !r.starts("%")) {
    const l = r.int();
    if (l === 0) { clauses.push(clause); clause = []; continue; }
    if (Math.abs(l) > MAX_VAR) r.fail(`the variable ${Math.abs(l)} is over ${MAX_VAR}`);
    used = Math.max(used, Math.abs(l));
    clause.push(l);
  }
  if (clause.length > 0) clauses.push(clause);
  if (used > declared) warnings.push(`the header declares ${declared} variables, and the variable ${used} is used`);
  if (clauses.length !== expected) warnings.push(`the header declares ${expected} clauses, and there are ${clauses.length}`);
  return { variables: Math.max(declared, used), clauses, warnings };
}

/** Writes a file. The assumptions of a query are unit clauses between two comments, so that another solver answers the
 *  same query. */
export function dimacs(clauses: Clauses, options: { variables?: number; assumptions?: readonly Literal[] } = {}): Uint8Array {
  const { assumptions = [] } = options;
  let variables = options.variables ?? 0;
  const see = (l: number): void => { variables = Math.max(variables, Math.abs(l)); };
  for (const c of clauses) for (const l of c) see(l);
  for (const l of assumptions) see(l);
  const out = new Bytes();
  out.text(`p cnf ${variables} ${clauses.length + assumptions.length}\n`);
  for (const c of clauses) {
    for (const l of c) out.text(`${l} `);
    out.text("0\n");
  }
  if (assumptions.length > 0) {
    out.text("c assumptions\n");
    for (const l of assumptions) out.text(`${l} 0\n`);
    out.text("c end of the assumptions\n");
  }
  return out.take();
}
