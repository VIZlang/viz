// The solver's files, milestone M0.2 of 0.3 (docs/design/0.3-m0-solver.md, 2.6, 5.1 and 5.2): DIMACS (src/sat/dimacs.ts),
// LRAT in text and binary, and its translation to the checker's stream (src/sat/lrat.ts). None of it is trusted: what
// this test holds is that a proof is not lost, that a malformed file is refused with its place, and that the translation
// never turns a wrong proof of a satisfiable formula into an accepted one. A formula read wrong is worse: it can be refuted
// and the file's not. So the DIMACS reader is held to a second one, written from the grammar of 5.1, on each file one
// change away from a valid one.
//   tsx test/sat-formats.ts
import path from "node:path";
import * as bytesModule from "../src/sat/bytes.js";
import * as dimacsModule from "../src/sat/dimacs.js";
import * as lratModule from "../src/sat/lrat.js";
import { checkLrat } from "../src/trusted/lrat-check.js";
import { checks, pick, randomCnf, randomProof, rng, satisfiable, stream, type Proved, type Step, upTo } from "./sat-lib.js";
import { compile, read as readFile, SRC, type Edit } from "./sat-mutate.js";

const { line, end } = checks();
const { FormatError } = bytesModule, { dimacs, parseDimacs } = dimacsModule, { dratText, lratBinary, lratText, parseLrat, parseLratBinary, parseLratText, toChecker } = lratModule;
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

/** The grammar of DIMACS files (docs/design/0.3-m0-solver.md, 5.1), read line by line with no code of the reader; null for
 *  a file that is not in it. */
function byGrammar(file: string): { variables: number; clauses: number[][]; warnings: number } | null {
  const lines = file.split("\n").map((l) => l.split(/[ \t\v\f\r]+/).filter((t) => t !== "")).filter((t) => t.length > 0 && t[0] !== "c");
  const header = /^p cnf (0|[1-9][0-9]*) (0|[1-9][0-9]*)$/.exec(lines.shift()?.join(" ") ?? "");
  const end = lines.findIndex((t) => t.join(" ") === "%"), body = end < 0 ? lines : lines.slice(0, end), after = end < 0 ? [] : lines.slice(end + 1).flat();
  const tokens = body.flat(), numbers = tokens.map(Number), open = tokens.length > 0 && tokens.at(-1) !== "0";
  if (!header || !tokens.every((t) => /^(0|-?[1-9][0-9]*)$/.test(t)) || (after.length > 0 && after.join(" ") !== "0") || (end >= 0 && open)) return null;
  const V = Number(header[1]), used = Math.max(0, ...numbers.map(Math.abs));
  if (Math.max(V, used) >= 2 ** 30 || !Number.isSafeInteger(Number(header[2]))) return null;
  const clauses: number[][] = [[]];
  for (const n of numbers) if (n === 0) clauses.push([]); else clauses.at(-1)!.push(n);
  if (!open) clauses.pop();
  return { variables: Math.max(V, used), clauses, warnings: Number(open) + Number(used > V) + Number(clauses.length !== Number(header[2])) };
}
const VALID = ["p cnf 3 3\n-1 0\n-2 0\n1 2 3 0\n", "c a comment 1 0\np cnf 3 2\n1 -3 0\n2 3 -1 0\n", "p cnf 12 2\r\n10 -12\r\nc in a clause\r\n 0 3\t0", "p cnf 2 2\n0 1 0\n%\n0\n\n", "p cnf 1 1\n1 0\nc the end"];
/** Every file that is one change of a byte or of a token away from a valid one, with what the grammar says of it. */
function changedFiles(): { text: string; file: Uint8Array; want: string }[] {
  const seen = new Set<string>();
  for (const file of VALID) {
    const texts = [file];
    const parts = file.split(/([ \t\r\n]+)/); // tokens at the even places, what is between them at the odd ones
    for (let i = 0; i < parts.length; i++) {
      const to = i % 2 === 1 ? ["", " ", "\n", " \n "] : ["", "0", "-0", "00", "+1", "1.5", "1", "-2", "c", "c3", "3c", "%", "%x", "p", "cnf", "p cnf 1 1", "99999999999999999999", "1 0", "0 0", "\n%\n", "\nc 7 0\n", parts[(i + 2) % parts.length]!];
      for (const t of to) texts.push([...parts.slice(0, i), t, ...parts.slice(i + 1)].join(""), ...(i % 2 === 0 ? [[...parts.slice(0, i), t, " ", ...parts.slice(i)].join("")] : []));
    }
    for (let i = 0; i <= file.length; i++) for (const b of ["", " ", "\n", "\r", "\t", "0", "1", "9", "-", "+", ".", "c", "p", "%", "x", "\0", "\x0b"]) texts.push(file.slice(0, i) + b + file.slice(i), file.slice(0, i) + b + file.slice(i + 1), ...(b === "" ? [file.slice(0, i)] : []));
    for (const t of texts) seen.add(t);
  }
  return [...seen].map((t) => ({ text: t, file: bytes(t), want: JSON.stringify(byGrammar(t)) }));
}
const CHANGED = changedFiles();
/** Whether a reader refuses what the grammar refuses, and reads the same formula in the others: the first that it does
 *  not, or null. */
function oneChange(parse: typeof parseDimacs): { refused: number; wrong: string | null } {
  let refused = 0;
  for (const { text: t, file, want } of CHANGED) {
    let got = "null";
    try { const r = parse(file); got = JSON.stringify({ ...r, warnings: r.warnings.length }); } catch (e) { refused++; if ((e as Error).name !== "FormatError") got = String(e); }
    if (got !== want) return { refused, wrong: `${JSON.stringify(t)} is read as ${got}, and it is ${want}` };
  }
  return { refused, wrong: null };
}

console.log("[DIMACS]");
{
  const read = (s: string) => parseDimacs(bytes(s));
  line(same(read("c first\nc second\np cnf 3 2\n1 -3 0\n2 3 -1 0\n"), { variables: 3, clauses: [[1, -3], [2, 3, -1]], warnings: [] }), "a plain file");
  line(same(read("p  cnf\t3 3\r\n1\r\n-3 0 2\n c inside a clause 0 9\n3 0 -1"), { variables: 3, clauses: [[1, -3], [2, 3], [-1]], warnings: ["the last clause has no 0: the file may be cut"] }), "a comment on a line between those of a clause, clauses across lines, CR LF, and a last clause without its 0, with a warning");
  line(same(read("p cnf 2 2\n0 1 0\n%\n0\n\n"), { variables: 2, clauses: [[], [1]], warnings: [] }), "an empty clause, and the '%' and the 0 that end the files of an old library");
  line(same(read("p cnf 0 0"), { variables: 0, clauses: [], warnings: [] }), "no clause");
  line(same(read("p cnf 1 5\n1 -4 0\n"), { variables: 4, clauses: [[1, -4]], warnings: ["the header declares 1 variables, and the variable 4 is used", "the header declares 5 clauses, and there are 1"] }), "a header that disagrees with the contents: read, with warnings");
  refusals("the reader", parseDimacs, [
    ["", "line 1: the header 'p cnf VARIABLES CLAUSES' is missing"],
    ["c only\n", "line 1: the header 'p cnf VARIABLES CLAUSES' is missing"],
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
    ["p cnf 1\n1 0\n", "line 1: the header has no number of clauses"],
    ["p\ncnf 1 1\n1 0", "line 1: the header is not 'p cnf VARIABLES CLAUSES'"],
    ["p cnf 1 2 0\n1 0\n", "line 1: the header has more than its two numbers"],
    ["p cnf 2 1 1\n2 0\n", "line 1: the header has more than its two numbers"],
    ["p cnf 1 1 c one\n1 0\n", "line 1: the header has more than its two numbers"],
    ["p cnf 3 3\n-1 0\n-2 0\n1 2 c3 0\n", "line 4: an integer is expected, not 'c3'"],
    ["p cnf 3 1\n1 c 2 0\n3 0\n", "line 2: an integer is expected, not 'c'"],
    ["p cnf 3 1\nc3 0\n", "line 2: an integer is expected, not 'c3'"],
    ["cnf\np cnf 3 1\n3 0\n", "line 1: the header 'p cnf VARIABLES CLAUSES' is missing"],
    ["p cnf 3 1\n3c 0\n", "line 2: an integer is expected, not '3c'"],
    ["p cnf 3 3\n-1 0\n-2 0\n1 2 %x 3 0\n", "line 4: an integer is expected, not '%x'"],
    ["p cnf 1 1\n1 0 %\n", "line 2: '%' stands on a line of its own, after a closed clause"],
    ["p cnf 1 1\n1\n%\n", "line 3: '%' stands on a line of its own, after a closed clause"],
    ["p cnf 1 1\n1 0\n% 0\n", "line 3: '%' stands on a line of its own, after a closed clause"],
    ["p cnf 1 1\n1 0\n%\n-1 0\n", "line 4: after '%' there may be one 0 and nothing else"],
    ["p cnf 1 1\n1 0\n%\n0 0\n", "line 4: after '%' there may be one 0 and nothing else"],
    ["p cnf 2 3\n-1 0\n1 -0 2 0\n", "line 3: an integer is expected, not '-0'"],
    ["p cnf 1 1\n01 0\n", "line 2: an integer is expected, not '01'"],
    ["p cnf 1 1\n-1073741824 0", "line 2: the variable 1073741824 is over 1073741823"],
    ["p cnf 1 1\n1073741824 0", "line 2: the variable 1073741824 is over 1073741823"],
    ["p cnf 1 1\n99999999999999999999 0", "line 2: an integer is expected, not '99999999999999999999'"],
  ]);
  line(text(dimacs([[1, -2], []], { assumptions: [-3, 1], variables: 5 })) === "p cnf 5 4\n1 -2 0\n0\nc assumptions\n-3 0\n1 0\nc end of the assumptions\n", "the assumptions are written as unit clauses, between two comments");
  const { refused, wrong: differ } = oneChange(parseDimacs), changed = CHANGED.length;
  line(differ === null && refused > 2000 && changed - refused > 1000, `${changed} files, each one byte or one token away from one of ${VALID.length} valid files: ${refused} refused, and the ${changed - refused} others read as the grammar says${differ ? `: ${differ}` : ""}`);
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
    ["9 del 1 0", "line 1: an integer is expected, not 'del'"],
    ["9 1 -0 2 0", "line 1: an integer is expected, not '-0'"],
    ["9 1 0 2 c3 0", "line 1: an integer is expected, not 'c3'"],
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
    const clause = s.clause.map(lit);
    if (clause.length > 0 && rnd(3) === 0) clause.push(pick(rnd, clause));
    out.push({ id: last, clause, hints: [...again, ...groups.flat()].map(id) });
    if (rnd(4) === 0) { // a tautology over a variable of its own, sometimes named by a later hint, sometimes deleted
      out.push({ id: last += 1 + rnd(9), clause: [9e6, -1, -9e6], hints: [] });
      if (rnd(2)) out.push({ deleted: [last] });
    }
    live.add(s.id);
  }
  return stream(out);
}

console.log("[the translation to the checker's stream]");
{
  const rnd = rng(4);
  let proofs = 0, again = 0, accepted = 0, raw = 0, viaText = 0, viaBinary = 0, rat = 0, useless = 0, drat = 0;
  let mutants = 0, unsound = 0, crashes = 0, stillAccepted = 0, easier = 0;
  while (proofs < 300) {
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
      const f = clauses.map((c) => [...c]), p = [...other];
      const before = JSON.stringify([f, p]);
      if (k < 5) { const c = pick(rnd, f), i = rnd(c.length); if (rnd(2)) c[i] = -c[i]!; else c.push(-c[i]!); }
      if (k > 2) { const i = rnd(p.length); if (rnd(2)) p.splice(i, 1); else p[i] = pick(rnd, [0, 1, 2, -1, -p[i]!, p[i]! + 1, p[rnd(p.length)]!]); }
      if (JSON.stringify([f, p]) === before) { k--; continue; } // the change changed nothing
      mutants++;
      const sat = satisfiable(f);
      if (sat) easier++;
      try {
        if (checkLrat(f, toChecker(f, p)).accepted) { stillAccepted++; if (sat) unsound++; }
      } catch (e) { if (!(e instanceof FormatError)) crashes++; }
    }
  }
  line(accepted === proofs && raw === 0, `${accepted} of ${proofs} proofs with ids over 32 bits, other variables, useless hints and unsorted RAT groups are accepted once translated, and ${raw} before`);
  line(again === proofs, "each has the length of the proof it was made from, and a second translation changes nothing");
  line(rat > 50 && useless > 200, `among them ${rat} with RAT groups and ${useless} with hints to drop`);
  line(viaText === proofs && viaBinary === proofs, "the same translation after a round trip through the text and through the binary form");
  line(drat === proofs, "the DRAT text has the clauses of the proof, added and deleted, in order");
  line(unsound === 0 && crashes === 0 && easier > 150 && stillAccepted > 100, `${mutants} wrong formulas or proofs, translated: no crash, none of the ${easier} satisfiable formulas accepted (${stillAccepted} are still proofs)`);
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

// ---- the probes, and the mutations that each must see ----

type Api = typeof dimacsModule & typeof lratModule;
const SOURCES = { bytes: readFile(path.join(SRC, "sat", "bytes.ts")), dimacs: readFile(path.join(SRC, "sat", "dimacs.ts")), lrat: readFile(path.join(SRC, "sat", "lrat.ts")) };
const mutant = (file: keyof typeof SOURCES, edits: readonly Edit[]): Api => {
  const of = (f: keyof typeof SOURCES): readonly Edit[] => (f === file ? edits : []), imports = { "./bytes.js": compile<typeof bytesModule>(SOURCES.bytes, of("bytes")) };
  return { ...compile<typeof dimacsModule>(SOURCES.dimacs, of("dimacs"), imports), ...compile<typeof lratModule>(SOURCES.lrat, of("lrat"), imports) };
};
const show = (f: () => unknown): string => {
  try { return JSON.stringify(f(), (_, v: unknown) => (ArrayBuffer.isView(v) ? Array.from(v as unknown as number[]) : v)); } catch (e) { return `${(e as Error).name} at ${(e as { at?: number }).at}: ${(e as Error).message}`; }
};
/** two variables, no model */
const FOUR = [[1, 2], [1, -2], [-1, 2], [-1, -2]];
const verdict = (api: Api, f: number[][], proof: readonly number[]): string => show(() => { const r = checkLrat(f, api.toChecker(f, proof)); return r.accepted ? "accepted" : `${r.reason} at ${r.step}`; });
type Probe = [name: string, run: (api: Api) => string, want: string];
const probes: Probe[] = [
  // the place of a refusal, as a field
  ["the place, as a field", (api) => show(() => api.parseDimacs(bytes("p cnf 1 1\n1 x 0"))), "FormatError at 12: line 2: an integer is expected, not 'x'"],
  ["-2^30 in a clause", (api) => show(() => api.parseDimacs(bytes("p cnf 1 1\n-1073741824 0"))), "FormatError at 21: line 2: the variable 1073741824 is over 1073741823"],
  // a satisfied hint does nothing, wherever its true literal is; the same for a hint that comes after
  ...[[3, 4, 1], [3, 1, 4], [1, 3, 4]].map((last): Probe => [`the satisfied hint ${last}`, (api) => verdict(api, [...FOUR, last], [1, 6, 1, 0, 1, 2, 0, 1, 7, 0, 6, 5, 3, 4, 0]), '"accepted"']),
  // an added clause with a literal twice, and tautologies: used in no step, deleted, and with a RAT group of their own
  ["a literal twice", (api) => verdict(api, FOUR, [1, 5, 1, 1, 0, 1, 2, 0, 1, 6, 0, 5, 3, 4, 0]), '"accepted"'],
  ["a tautology that is not used", (api) => verdict(api, FOUR, [1, 5, 1, -1, 0, 0, 1, 6, 1, 0, 1, 2, 0, 1, 7, 0, 6, 3, 4, 0]), '"accepted"'],
  ["a tautology that is deleted", (api) => show(() => api.toChecker(FOUR, [1, 5, 3, 1, -3, 0, 0, 2, 5, 4, 0, 1, 6, 1, 0, 1, 2, 0])), "[2,4,0,1,5,1,0,1,2,0]"],
  ["a tautology with a RAT group, and as a hint", (api) => verdict(api, [[1], [-1]], [1, 3, 2, -2, 4, 0, 0, 1, 4, -2, 0, -3, 0, 1, 5, 0, 3, 1, 2, 0]), '"accepted"'],
  // a wrong step stays wrong
  ["a hint with two literals open", (api) => verdict(api, [...FOUR, [3, 4]], [1, 6, 1, 0, 5, 1, 2, 0, 1, 7, 0, 6, 3, 4, 0]), '"not_unit at 1"'],
  ["a hint that is deleted", (api) => verdict(api, [...FOUR, [3]], [2, 5, 0, 1, 6, 1, 0, 5, 1, 2, 0]), '"unknown_id at 2"'],
  ["a step that names itself", (api) => verdict(api, FOUR, [1, 9, 1, 0, 9, 0]), '"unknown_id at 1"'],
  ["a hint that is unknown", (api) => verdict(api, FOUR, [1, 6, 1, 0, 9, 1, 2, 0]), '"unknown_id at 1"'],
  ["what follows a wrong hint", (api) => show(() => api.toChecker([...FOUR, [3, 4]], [1, 6, 1, 0, 5, 1, 2, 0])), "[1,6,1,0,5,1,2,0]"],
  ["a RAT group of an unknown clause", (api) => verdict(api, [[1], [-1]], [1, 3, 2, 0, -9, 0, 1, 4, 0, 1, 2, 0]), '"rat_candidates at 1"'],
  ["a RAT group twice", (api) => verdict(api, [[1], [-1], [-2, 3]], [1, 4, 2, -3, 0, -3, -3, 0, 1, 5, 0, 1, 2, 0]), '"rat_candidates at 1"'],
  ["a RAT group missing", (api) => verdict(api, [[1], [-1], [-2, 3]], [1, 4, 2, 0, 0, 1, 5, 0, 1, 2, 0]), '"rat_candidates at 1"'],
  ["an unknown clause deleted", (api) => verdict(api, [[1], [-1]], [2, 9, 0, 1, 3, 0, 1, 2, 0]), '"unknown_id at 1"'],
  ["a clause deleted twice", (api) => verdict(api, [[1], [-1], [2]], [2, 3, 0, 2, 3, 0, 1, 4, 0, 1, 2, 0]), '"unknown_id at 2"'],
  ["a tautology deleted twice", (api) => verdict(api, [[1], [-1]], [1, 3, 2, -2, 0, 0, 2, 3, 0, 2, 3, 0, 1, 4, 0, 1, 2, 0]), '"unknown_id at 1"'],
  // files
  ["a binary proof that starts with a deletion", (api) => show(() => api.parseLrat(Uint8Array.of(100, 6, 0))), "[2,3,0]"],
  ["-0 in a text", (api) => show(() => api.parseLrat(bytes("5 1 -0 1 2 0"))), "FormatError at 4: line 1: an integer is expected, not '-0'"],
  // the largest integers, 2^53 - 1 and below, each as itself, and none over them; and a sign changes nothing
  ...[["", ""], ["-", "-"]].flatMap(([sign]) => ["9007199254740987", "9007199254740988", "9007199254740989", "9007199254740990", "9007199254740991", "9007199254740992", "9007199254740993", "9007199254740999", "90071992547409910"].map((n): Probe =>
    [`the hint ${sign}${n} in a text`, (api) => show(() => api.parseLrat(bytes(`5 1 0 ${sign}${n} 0`))), n.length === 16 && n <= "9007199254740991" ? `[1,5,1,0,${sign}${n},0]` : `FormatError at 6: line 1: an integer is expected, not '${sign}${n}'`])),
  ...["9007199254740988", "9007199254740989", "9007199254740991", "9007199254740992"].map((n): Probe =>
    [`${n} clauses in a header`, (api) => show(() => api.parseDimacs(bytes(`p cnf 1 ${n}\n1 0`)).warnings), n <= "9007199254740991" ? `["the header declares ${n} clauses, and there are 1"]` : `FormatError at 8: line 1: an integer is expected, not '${n}'`]),
  ["DRAT: a deletion of no clause", (api) => show(() => api.dratText([2, 9, 0], FOUR)), "FormatError at 1: the clause 9 is deleted and does not exist"],
  ["the largest id of the binary form", (api) => show(() => api.parseLrat(api.lratBinary([1, 2 ** 52 - 1, 0, 1, 0]))), `[1,${2 ** 52 - 1},0,1,0]`],
  ["an id over it", (api) => show(() => api.lratBinary([1, 2 ** 52, 0, 1, 0])), `FormatError at 1: ${2 ** 52} is too large for the binary form`],
  // over 1024 numbers and 4096 bytes: 1 -> 2 -> … -> 1500, by units
  ["a long proof, in every form", (api) => show(() => {
    const n = 1500, f = [[1], ...upTo(n - 1).map((v) => [-v, v + 1]), [-n]];
    const proof = [...upTo(n - 1).flatMap((v) => [1, n + 1 + v, v + 1, 0, v === 1 ? 1 : n + v, v + 1, 0]), 1, 2 * n + 1, 0, 2 * n, n + 1, 0];
    const t = api.toChecker(f, proof), back = [api.parseLrat(api.lratText(proof, f.length)), api.parseLrat(api.lratBinary(proof)), t];
    return `${checkLrat(f, t).accepted}, ${back.map((s) => same(list(s), proof)).join()}, ${same(api.parseDimacs(api.dimacs(f)).clauses, f)}`;
  }), '"true, true,true,true, true"'],
];
console.log("[the probes]");
{
  const real: Api = { ...dimacsModule, ...lratModule };
  const wrong = probes.map(([name, run, want]) => [name, run(real), want]).filter(([, got, want]) => got !== want);
  line(wrong.length === 0, `${probes.length} files and proofs, each with its answer${wrong.map(([name, got, want]) => `; ${name}: ${got}, not ${want}`).join("")}`);
}
console.log("[the mutations]");
{
  const D = "dimacs", B = "bytes", L = "lrat";
  // the reader of DIMACS files: each must read some file, one change away from a valid one, against the grammar
  const reader: [name: string, file: "dimacs" | "bytes", ...edits: Edit[]][] = [
    ["the header's first word on another line", D, ["!r.moreOnLine() || r.word() !== \"cnf\"", "!r.more() || r.word() !== \"cnf\""]],
    ["the header's numbers on another line", D, ["if (!r.moreOnLine()) r.fail(`the header has no", "if (!r.more()) r.fail(`the header has no"]],
    ["more in the header than its numbers", D, ['if (r.moreOnLine()) r.fail("the header has more than its two numbers");', ""]],
    ["a comment anywhere on a line", B, ['if (!this.fresh || !this.is("c")) return true;', 'if (!this.is("c")) return true;']],
    ["a comment is a word that starts with c", B, ['!this.is("c")', "b[this.pos] !== 99"]],
    ["'%' is a word that starts with %", B, [" && this.end() === this.pos + 1; }", "; }"]],
    ["'%' with a clause open", D, ["clause.length > 0 || !r.startsLine()", "!r.startsLine()"]],
    ["'%' after another token", D, ["clause.length > 0 || !r.startsLine()", "clause.length > 0"]],
    ["another token after '%'", D, ["if (inside || r.moreOnLine())", "if (inside)"]],
    ["anything after the line of '%'", D, ["if (r.more() && (r.word() !== \"0\" || r.more()))", "if (false)"]],
    ["one token after the line of '%'", D, ["r.word() !== \"0\" || r.more()", "(r.word(), r.more())"]],
    ["more than one 0 after '%'", D, ["r.word() !== \"0\" || r.more()", 'r.word() !== "0"']],
    ["-0, 00 and 01", B, ["|| leading ", ""]],
    ["00 and 01", B, ["(negative || i > digits + 1)", "negative"]],
    ["-0", B, ["(negative || i > digits + 1)", "(i > digits + 1)"]],
    ["a word glued to a number", B, ["!ended || ", ""]],
    ["a sign alone", B, ["i === digits || ", ""]],
    ["no warning for a last clause that is open", D, ['warnings.push("the last clause has no 0: the file may be cut"); ', ""]],
    ["no warning for the variables", D, ["if (used > declared) warnings", "if (false) warnings"]],
    ["no warning for the clauses", D, ["if (clauses.length !== expected) warnings", "if (false) warnings"]],
  ];
  const missed = reader.filter(([, file, ...edits]) => oneChange(mutant(file, edits).parseDimacs).wrong === null).map(([name]) => name);
  line(missed.length === 0, `${reader.length} mutations of the DIMACS reader: each reads a file against the grammar${missed.length ? `; not found: ${missed.join("; ")}` : ""}`);

  const others: [name: string, file: keyof typeof SOURCES, ...edits: Edit[]][] = [
    ["the place dropped", B, ["super(message);", "super(message); at = -1;"], ["readonly at: number", "at: number"]],
    ["a digit is added before 48 is taken off", B, ["10 * n + (b[i++]! - ZERO)", "10 * n + b[i++]! - ZERO"]],
    ["the largest integer refused", B, ["n > Number.MAX_SAFE_INTEGER", "n >= Number.MAX_SAFE_INTEGER"]],
    ["an integer over the largest taken", B, ["n > Number.MAX_SAFE_INTEGER", "n > Number.MAX_SAFE_INTEGER + 1"]],
    ["the limit of a positive literal only", D, ["if (Math.abs(l) > MAX_VAR)", "if (l > MAX_VAR)"]],
    ["numbers that grow lose what they had", B, ["more = new Float64Array(2 * this.length); more.set(this.cells);", "more = new Float64Array(2 * this.length);"]],
    ["bytes that grow lose what they had", B, ["more = new Uint8Array(2 * this.length); more.set(this.cells);", "more = new Uint8Array(2 * this.length);"]],
    ["a satisfied hint found only before two open literals", L, ["c >= 0 && !satisfied", "!wrong && !satisfied"]],
    ["a literal written twice", L, ["for (const x of clause) {", "for (const x of proof.slice(c, cEnd) as number[]) {"]],
    ["a tautology passed on", L, ["if (tautology) {", "if (false) {"]],
    ["the RAT group of a tautology passed on", L, ["if (j !== LEFT_OUT) groups", "groups"]],
    ["the hint of a tautology passed on", L, ["      if (id === LEFT_OUT) continue;\n", ""]],
    ["the deletion of a tautology passed on", L, ["if (id === LEFT_OUT) { given.set(find(proof[i]!), NO_ID); continue; }", ""]],
    ["the second deletion of a tautology dropped", L, ["given.set(find(proof[i]!), NO_ID); ", ""]],
    ["a hint with two literals open dropped", L, ["if (satisfied) continue;", "if (satisfied || (wrong && c >= 0)) continue;"]],
    ["an unknown or deleted hint dropped", L, ["if (satisfied) continue;", "if (satisfied || c < 0) continue;"]],
    ["what follows a wrong hint dropped", L, ["for (let k = h + 1; k < to; k++) if (idOf(proof[k]!) !== LEFT_OUT) out.push(idOf(proof[k]!)); return false;", "return false;"]],
    ["a RAT group of an unknown clause dropped", L, ["if (j !== LEFT_OUT) groups", "if (j !== LEFT_OUT && j !== NO_ID) groups"]],
    ["a second RAT group dropped", L, ["if (j !== LEFT_OUT) groups", "if (j !== LEFT_OUT && !groups.some((g) => g.id === j)) groups"]],
    ["the deletion of an unknown clause dropped", L, ["        ids.push(id);\n", "        if (id !== NO_ID) ids.push(id);\n"]],
    ["a second deletion dropped", L, ["        ids.push(id);\n", "        if (id === NO_ID || start.at(id) >= 0) ids.push(id);\n"]],
    ["a binary proof that starts with a deletion read as text", L, ["bytes[0] === BYTE_A || bytes[0] === BYTE_D", "bytes[0] === BYTE_A"]],
    ["DRAT: a deletion of no clause written", L, ["if (t === undefined) throw new FormatError(`the clause ${stream[i]} is deleted and does not exist`, i);", ""]],
    ["an id that the binary reader refuses written", L, ["if (Math.abs(n) > MAX_BINARY) throw new FormatError(`${n} is too large for the binary form`, at);", ""]],
  ];
  const alive = others.filter(([, file, ...edits]) => { const api = mutant(file, edits); return probes.every(([, run, want]) => run(api) === want); }).map(([name]) => name);
  line(alive.length === 0, `${others.length} mutations of the files and of the translation: each changes the answer of a probe${alive.length ? `; not found: ${alive.join("; ")}` : ""}`);
}

end();
