// The solver's files, milestone M0.2 of 0.3 (docs/design/0.3-m0-solver.md, 2.6, 5.1 and 5.2): DIMACS (src/sat/dimacs.ts),
// LRAT in text and binary, and its translation to the checker's stream (src/sat/lrat.ts). None of it is trusted: what
// this test holds is that a proof is not lost, that a malformed file is refused with its place, and that the translation
// never turns a wrong proof of a satisfiable formula into an accepted one.
//   tsx test/sat-formats.ts
import { FormatError } from "../src/sat/bytes.js";
import { dimacs, parseDimacs } from "../src/sat/dimacs.js";
import { dratText, lratBinary, lratText, parseLrat, parseLratBinary, parseLratText, toChecker } from "../src/sat/lrat.js";
import { checkLrat } from "../src/trusted/lrat-check.js";
import { pick, randomCnf, randomProof, rng, satisfiable, stream, type Proved, type Step } from "./sat-lib.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => {
  if (ok) passes++; else failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = (b: Uint8Array): string => new TextDecoder().decode(b);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const list = (a: ArrayLike<number>): number[] => Array.from(a);
/** the message of the FormatError that `f` throws */
const refusal = (f: () => unknown): string => {
  try { f(); return "accepted"; } catch (e) { return e instanceof FormatError ? e.message : `not a FormatError: ${String(e)}`; }
};
const refusals = (what: string, of: (input: never) => unknown, cases: [input: string | number[], message: string][]): void => {
  const wrong = cases.map(([input, want]) => [input, want, refusal(() => of((typeof input === "string" ? bytes(input) : Uint8Array.from(input)) as never))] as const).filter(([, want, got]) => got !== want);
  line(wrong.length === 0, `${what}: ${cases.length} malformed files refused, each with its place${wrong.map(([i, want, got]) => `; ${JSON.stringify(i)}: ${got}, not ${want}`).join("")}`);
};

console.log("[DIMACS]");
{
  const read = (s: string) => parseDimacs(bytes(s));
  line(same(read("c first\nc second\np cnf 3 2\n1 -3 0\n2 3 -1 0\n"), { variables: 3, clauses: [[1, -3], [2, 3, -1]], warnings: [] }), "a plain file");
  line(same(read("p  cnf\t3 3\r\n1\r\n-3 0 2\nc inside a clause 0 9\n3 0 -1"), { variables: 3, clauses: [[1, -3], [2, 3], [-1]], warnings: [] }), "comments anywhere, clauses across lines, CR LF, and a last clause without its 0");
  line(same(read("p cnf 2 2\n0 1 0\n%\n0\n"), { variables: 2, clauses: [[], [1]], warnings: [] }), "an empty clause, and the '%' that ends the files of an old library");
  line(same(read("p cnf 0 0"), { variables: 0, clauses: [], warnings: [] }), "no clause");
  line(same(read("p cnf 1 5\n1 -4 0\n"), { variables: 4, clauses: [[1, -4]], warnings: ["the header declares 1 variables, and the variable 4 is used", "the header declares 5 clauses, and there are 1"] }), "a header that disagrees with the contents: read, with warnings");
  refusals("the reader", parseDimacs, [
    ["", "line 1: the header 'p cnf VARIABLES CLAUSES' is missing"],
    ["c only\n", "line 2: the header 'p cnf VARIABLES CLAUSES' is missing"],
    ["1 0\n", "line 1: the header 'p cnf VARIABLES CLAUSES' is missing"],
    ["p", "line 1: the header is not 'p cnf VARIABLES CLAUSES'"],
    ["p wcnf 1 1\n1 0", "line 1: the header is not 'p cnf VARIABLES CLAUSES'"],
    ["p cnf 1", "line 1: the header has no number of clauses"],
    ["p cnf -1 1", "line 1: the header has a negative number of variables"],
    ["p cnf 1073741824 1", "line 1: more than 1073741823 variables"],
    ["p cnf 1 1\n\n1 x 0", "line 3: an integer is expected, not 'x'"],
    ["p cnf 1 1\n1- 0", "line 2: an integer is expected, not '1-'"],
    ["p cnf 1 1\n- 0", "line 2: an integer is expected, not '-'"],
    ["p cnf 1 1\n1.5 0", "line 2: an integer is expected, not '1.5'"],
    ["p cnf 1 1\n+1 0", "line 2: an integer is expected, not '+1'"],
    ["p cnf 1 1\n1073741824 0", "line 2: the variable 1073741824 is over 1073741823"],
    ["p cnf 1 1\n99999999999999999999 0", "line 2: an integer is expected, not '99999999999999999999'"],
  ]);
  line(text(dimacs([[1, -2], []], { assumptions: [-3, 1], variables: 5 })) === "p cnf 5 4\n1 -2 0\n0\nc assumptions\n-3 0\n1 0\nc end of the assumptions\n", "the assumptions are written as unit clauses, between two comments");
  const rnd = rng(3);
  let wrong = 0;
  for (let k = 0; k < 300; k++) {
    const clauses = randomCnf(rnd, 1 + rnd(200), rnd(60), 0, 5), assumptions = randomCnf(rnd, 9, rnd(3), 1, 1).map((c) => c[0]!);
    const back = parseDimacs(dimacs(clauses, { assumptions }));
    if (!same(back.clauses, [...clauses, ...assumptions.map((l) => [l])]) || back.warnings.length > 0) wrong++;
  }
  line(wrong === 0, "300 random formulas, written and read back: the same clauses, and no warning");
}

console.log("[LRAT, text and binary]");
{
  const file = "c a comment\n9 1 -2 0 3 -4 5 0\n9 d 3 4 0\n10 0 9\n8 0\n";
  const steps = [1, 9, 1, -2, 0, 3, -4, 5, 0, 2, 3, 4, 0, 1, 10, 0, 9, 8, 0];
  line(same(list(parseLrat(bytes(file))), steps), "a text, with a comment, a RAT group and a deletion");
  line(text(lratText(steps, 8)) === "9 1 -2 0 3 -4 5 0\n9 d 3 4 0\n10 0 9 8 0\n", "written as text, the deletion with the id of the last step");
  // by hand: 'a', then 2|n|, plus 1 if negative, in groups of 7 bits
  const binary = [97, 128, 2, 126, 129, 1, 0, 6, 9, 10, 0, 100, 6, 8, 0];
  const big = [1, 128, 63, -64, 0, 3, -4, 5, 0, 2, 3, 4, 0];
  line(same(list(lratBinary(big)), binary) && same(list(parseLrat(Uint8Array.from(binary))), big), "the binary form, byte for byte");
  const wide = [1, 2 ** 40, 2 ** 30, 0, 2 ** 40 - 1, -(2 ** 41), 0];
  line(same(list(parseLrat(lratBinary(wide))), wide) && same(list(parseLrat(lratText(wide, 0))), wide), "ids over 32 bits");
  line(parseLrat(new Uint8Array(0)).length === 0, "an empty proof");
  refusals("the text reader", parseLratText, [
    ["9 1 0 2", "line 1: the proof ends inside a step"],
    ["9 1 0 2 0\n10", "line 2: the proof ends inside a step"],
    ["9 1 0 2 0\n10 x 0 0", "line 2: an integer is expected, not 'x'"],
    ["9 del 1 0", "line 1: 'd' is expected, not 'del'"],
    ["9 d 1", "line 1: the proof ends inside a step"],
  ]);
  refusals("the binary reader", parseLratBinary, [
    [[98], "byte 0: a step starts with 'a' or 'd'"],
    [[97, 2, 0], "byte 3: the proof ends inside a step"],
    [[100, 130], "byte 2: the proof ends inside a step"],
    [[100, 1, 0], "byte 1: a negative zero"],
    [[100, 255, 255, 255, 255, 255, 255, 255, 255, 127, 0], "byte 1: the number is too large"],
    [[100, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 0], "byte 1: the number is too large"],
  ]);
}

/** the proof with the habits of another solver: ids with gaps, variables of its own, hints that do nothing, RAT groups in
 *  another order */
function foreign(rnd: (n: number) => number, { clauses, steps, variables }: Proved): number[] {
  const m = clauses.length, known = Math.max(...clauses.flat().map(Math.abs));
  const ids = new Map<number, number>();
  let last = 2 ** 33 + 2 ** 30;
  const id = (j: number): number => (Math.abs(j) <= m ? j : Math.sign(j) * ids.get(Math.abs(j))!);
  const lit = (l: number): number => (Math.abs(l) <= known ? l : Math.sign(l) * (5000 + 7 * (variables - Math.abs(l))));
  const out: Step[] = [];
  const live = new Set(clauses.map((_, i) => i + 1));
  for (const s of steps) {
    if ("deleted" in s) { s.deleted.forEach((j) => live.delete(j)); out.push({ deleted: s.deleted.map(id) }); continue; }
    ids.set(s.id, last += 1 + rnd(9));
    const cut = s.hints.findIndex((h) => h < 0), rup = cut < 0 ? s.hints : s.hints.slice(0, cut), groups: number[][] = [];
    for (const h of cut < 0 ? [] : s.hints.slice(cut)) if (h < 0) groups.push([h]); else groups.at(-1)!.push(h);
    groups.reverse();
    // a hint used is satisfied from then on, so it can be given again; after a conflict, anything can
    const again = rup.flatMap((h, i) => (rnd(3) === 0 && i < rup.length - 1 ? [h, h] : [h]));
    if (s.clause.length === 0 && rnd(3) > 0) again.push(pick(rnd, [...live]));
    out.push({ id: last, clause: s.clause.map(lit), hints: [...again, ...groups.flat()].map(id) });
    live.add(s.id);
  }
  return stream(out);
}

console.log("[the translation to the checker's stream]");
{
  const rnd = rng(4);
  let proofs = 0, again = 0, accepted = 0, raw = 0, viaText = 0, viaBinary = 0, rat = 0, useless = 0, drat = 0;
  let mutants = 0, unsound = 0, crashes = 0, stillAccepted = 0, easier = 0;
  while (proofs < 600) {
    const proved = randomProof(rnd, 5);
    if (!proved) continue;
    proofs++;
    const { clauses, steps } = proved, own = stream(steps);
    const other = foreign(rnd, proved);
    if (steps.some((s) => "hints" in s && s.hints.some((h) => h < 0))) rat++;
    if (checkLrat(clauses, Int32Array.from(other)).accepted) raw++;
    const t = toChecker(clauses, other);
    if (t.length < other.length) useless++;
    if (checkLrat(clauses, t).accepted) accepted++;
    // nothing is lost: the proof has the length of the one it was made from, and a second translation changes nothing
    if (t.length === own.length && same(list(toChecker(clauses, t)), list(t))) again++;
    if (same(list(toChecker(clauses, parseLrat(lratText(other, clauses.length)))), list(t))) viaText++;
    if (same(list(toChecker(clauses, parseLrat(lratBinary(other)))), list(t))) viaBinary++;
    // DRAT: the same clauses, in the same order
    const lines = text(dratText(own, clauses)).trimEnd().split("\n");
    const alive = new Map(clauses.map((c, i) => [i + 1, c]));
    const want = steps.flatMap((s) => {
      if ("deleted" in s) return s.deleted.map((j) => `d ${[...alive.get(j)!, 0].join(" ")}`);
      alive.set(s.id, s.clause);
      return [[...s.clause, 0].join(" ")];
    });
    if (same(lines, want)) drat++;
    // a wrong proof, or the proof of another formula: refused by the translation or by the checker, never lost in a crash
    for (let k = 0; k < 10; k++) {
      mutants++;
      const f = clauses.map((c) => [...c]), p = [...other];
      if (k < 5) { const c = pick(rnd, f), i = rnd(c.length); if (rnd(2)) c[i] = -c[i]!; else c.push(-c[i]!); }
      if (k > 2) { const i = rnd(p.length); if (rnd(2)) p.splice(i, 1); else p[i] = pick(rnd, [0, 1, 2, -1, -p[i]!, p[i]! + 1, p[rnd(p.length)]!]); }
      const sat = satisfiable(f);
      if (sat) easier++;
      try {
        if (checkLrat(f, toChecker(f, p)).accepted) { stillAccepted++; if (sat) unsound++; }
      } catch (e) { if (!(e instanceof FormatError)) crashes++; }
    }
  }
  line(accepted === proofs && raw === 0, `${accepted} of ${proofs} proofs with ids over 32 bits, other variables, useless hints and unsorted RAT groups are accepted once translated, and ${raw} before`);
  line(again === proofs, "each has the length of the proof it was made from, and a second translation changes nothing");
  line(rat > 100 && useless > 200, `among them ${rat} with RAT groups and ${useless} with hints to drop`);
  line(viaText === proofs && viaBinary === proofs, "the same translation after a round trip through the text and through the binary form");
  line(drat === proofs, "the DRAT text has the clauses of the proof, added and deleted, in order");
  line(unsound === 0 && crashes === 0 && easier > 300 && stillAccepted > 100, `${mutants} wrong formulas or proofs, translated: no crash, none of the ${easier} satisfiable formulas accepted (${stillAccepted} are still proofs)`);
}
{
  // the first empty clause ends the proof: what follows it is not read
  line(same(list(toChecker([[1], [-1]], [1, 9, 0, 1, 2, 0, 1, 3])), [1, 3, 0, 1, 2, 0]), "what follows the empty clause is not read");
  const f = [[1, 2], [-1, 2], [1, -2], [-1, -2]];
  line(same(list(toChecker(f, [1, 9, 2, 0, 1, 2, -3, 4, -4, 0])), [1, 5, 2, 0, 1, 2, 0]), "RAT groups after a conflict are dropped");
  const closed = toChecker([[1, 2], [-1, 2, -2], [-2]], [1, 9, 1, 0, -2, 1, 0]);
  line(same(list(closed), [1, 4, 1, 0, -2, 0]) && checkLrat([[1, 2], [-1, 2, -2], [-2]], closed).step === 1, "the hints of a RAT group that needs none are dropped");
  const gone = toChecker([[1], [1, 2], [-1]], [2, 2, 0, 1, 9, 0, 1, 2, 3, 0]), refused = checkLrat([[1], [1, 2], [-1]], gone);
  line(same(list(gone), [2, 2, 0, 1, 4, 0, 1, 2, 3, 0]) && !refused.accepted && refused.reason === "unknown_id", "a deleted clause that would be satisfied is passed on, and the checker refuses it");
  const wrong = [
    ["an id twice", [1, 9, 1, 0, 0, 1, 9, 0, 0], "the id 9 is not greater than the last one, 9"],
    ["an id of the formula", [1, 2, 0, 0], "the id 2 is not greater than the last one, 2"],
    ["a cut step", [1, 9, 0, 1], "the stream ends inside a step"],
    ["a token that starts no step", [3, 0], "a step starts with 1 or 2, not 3"],
  ] as const;
  for (const [name, p, message] of wrong) line(refusal(() => toChecker([[1], [-1]], p)) === message, `${name}: refused`);
  const r = checkLrat([[1], [-1]], toChecker([[1], [-1]], [1, 9, 0, 7, 0]));
  line(!r.accepted && r.reason === "unknown_id", "a hint with an id that no clause has is passed on, and the checker refuses it");
}

console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
if (failures) process.exit(1);
