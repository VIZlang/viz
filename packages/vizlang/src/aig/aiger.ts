// AIGER files, in text (`aag`) and binary (`aig`), of version 1.9 (docs/design/0.3-m0-solver.md, 4.5; Biere, "The AIGER
// And-Inverter Graph (AIG) Format", 2007; Biere, Heljanko and Wieringa, "AIGER 1.9 and Beyond", 2011). Untrusted, but
// the reader decides which model an answer is about, so it refuses what it does not take exactly as written.
import { Bytes, FormatError } from "../sat/bytes.js";
import { MAX_NODES } from "./graph.js";
import type { Sequential } from "./model.js";

/** A file that says more than VIZ takes: liveness properties (justice, fairness). Never read as if they were not there. */
export class Unsupported extends FormatError {
  constructor(message: string, at: number) { super(`unsupported: ${message}`, at); this.name = "Unsupported"; }
}
/** A model, with the symbol table and the comments of its file as they were, uninterpreted. */
export interface AigerFile { model: Sequential; text: Uint8Array }

const NEWLINE = 10, SPACE = 32, ZERO = 48, NINE = 57;

/** Reads a file. The leaves of the model are the inputs and the latches in the order of the file, and its ANDs keep their
 *  order, except in a text whose ANDs do not all come after their fanins. The larger fanin is first. */
export function parseAiger(bytes: Uint8Array): AigerFile {
  let pos = 0, line = 1;
  const fail = (message: string, at = pos): never => { throw new FormatError(`line ${line}: ${message}`, at); };
  const isDigit = (b: number | undefined): boolean => b !== undefined && b >= ZERO && b <= NINE;
  const number = (what: string): number => {
    if (!isDigit(bytes[pos])) fail(`${what} is expected`);
    if (bytes[pos] === ZERO && isDigit(bytes[pos + 1])) fail(`${what} starts with a 0`);
    let n = 0;
    while (isDigit(bytes[pos])) {
      n = 10 * n + bytes[pos++]! - ZERO;
      if (n >= 2 ** 31) fail(`${what} is too large`);
    }
    return n;
  };
  const expect = (byte: number): void => {
    if (bytes[pos] !== byte) fail(byte === SPACE ? "a space is expected" : "a new line is expected");
    pos++;
    if (byte === NEWLINE) line++;
  };

  // the header: a?g M I L O A [B [C [J [F]]]]
  const word = String.fromCharCode(...bytes.subarray(0, 4)), text = word === "aag ";
  if (!text && word !== "aig ") fail("the header is not 'aag' or 'aig' with M I L O A");
  pos = 3;
  const header: number[] = [];
  while (header.length < 9 && (header.length < 5 || bytes[pos] === SPACE)) { expect(SPACE); header.push(number(`the number ${"MILOABCJF"[header.length]} of the header`)); }
  if (header[7] || header[8]) throw new Unsupported("justice and fairness", pos);
  const [M, I, L, O, A, B = 0, C = 0] = header as [number, number, number, number, number, number?, number?];
  if (M >= MAX_NODES) fail(`an AIG has at most ${MAX_NODES} nodes`);
  if (I + L + A > M || (!text && I + L + A !== M)) fail(`M is ${M}, and I + L + A is ${I + L + A}`);
  expect(NEWLINE);
  // each of these takes two bytes or more (an input of a text too), so that no count makes the arrays larger than the file
  if (2 * (L + O + A + B + C + (text ? I : 0)) > bytes.length - pos) fail("the file is shorter than its header says");

  const literal = (what: string): number => {
    const at = pos, l = number(what);
    if (l > 2 * M + 1) fail(`the literal ${l} is over 2M + 1`, at);
    return l;
  };
  const model: Sequential = {
    inputs: I, next: new Int32Array(L), init: new Int32Array(L), ands: new Int32Array(2 * A),
    outputs: new Int32Array(O), bad: new Int32Array(B), constraints: new Int32Array(C),
  };
  // text only: the literal of the model for each variable of the file that is defined; an AND has none until its fanins do
  const defined = new Map<number, number>([[0, 0]]);
  const define = (what: string, value: number): number => {
    const at = pos, l = literal(what);
    if (l < 2 || l % 2 === 1) fail(`${what} is a positive literal, not ${l}`, at);
    if (defined.has(l >> 1)) fail(`the literal ${l} is defined twice`, at);
    defined.set(l >> 1, value);
    return l;
  };
  if (text) for (let i = 0; i < I; i++) { define("an input", 2 * (1 + i)); expect(NEWLINE); }
  for (let i = 0; i < L; i++) {
    let own = 2 * (1 + I + i);
    if (text) { own = define("a latch", own); expect(SPACE); }
    model.next[i] = literal("a next state");
    if (bytes[pos] === SPACE) {
      pos++;
      const at = pos, reset = literal("an initial value");
      if (reset > 1 && reset !== own) fail(`an initial value is 0, 1 or the latch ${own}, not ${reset}`, at);
      model.init[i] = reset === own ? -1 : reset;
    }
    expect(NEWLINE);
  }
  for (const [what, list] of [["an output", model.outputs], ["a bad state", model.bad], ["a constraint", model.constraints]] as const) {
    for (let i = 0; i < list.length; i++) { list[i] = literal(what); expect(NEWLINE); }
  }

  if (text) {
    const lhs: number[] = [], rhs: number[] = [], index = new Map<number, number>();
    for (let k = 0; k < A; k++) {
      lhs.push(define("an AND", -1));
      index.set(lhs[k]! >> 1, k);
      expect(SPACE);
      rhs.push(literal("a fanin"));
      expect(SPACE);
      rhs.push(literal("a fanin"));
      expect(NEWLINE);
    }
    const value = (l: number): number => {
      const v = defined.get(l >> 1);
      return v === undefined ? fail(`the literal ${l} is used and not defined`) : v < 0 ? -1 : v ^ (l & 1);
    };
    // each AND after its fanins: a walk with a stack of its own, since a graph can be deep
    let count = 0;
    const open = new Uint8Array(A);
    for (let from = 0; from < A; from++) {
      const stack = [from];
      while (stack.length > 0) {
        const k = stack[stack.length - 1]!;
        if (defined.get(lhs[k]! >> 1)! >= 0) { stack.pop(); continue; }
        const waits = [rhs[2 * k]!, rhs[2 * k + 1]!].filter((l) => value(l) < 0);
        if (waits.length > 0) {
          if (open[k] === 1) fail(`the AND ${lhs[k]} depends on itself`);
          open[k] = 1;
          for (const l of waits.reverse()) stack.push(index.get(l >> 1)!);
          continue;
        }
        const a = value(rhs[2 * k]!), b = value(rhs[2 * k + 1]!);
        model.ands[2 * count] = Math.max(a, b);
        model.ands[2 * count + 1] = Math.min(a, b);
        defined.set(lhs[k]! >> 1, 2 * (1 + I + L + count++));
        stack.pop();
      }
    }
    for (const list of [model.next, model.outputs, model.bad, model.constraints]) for (let i = 0; i < list.length; i++) list[i] = value(list[i]!);
  } else {
    // each AND as two differences, in groups of 7 bits from the low end
    const delta = (most: number): number => {
      const at = pos;
      let n = 0, unit = 1, b = 0;
      do {
        if (pos >= bytes.length) fail("the file ends inside an AND");
        b = bytes[pos++]!;
        n += (b & 127) * unit;
        unit *= 128;
        if (n > most || pos - at > 5) fail(`the difference of an AND is over ${most}`, at);
      } while (b > 127);
      return n;
    };
    for (let k = 0; k < A; k++) {
      const own = 2 * (1 + I + L + k), at = pos, first = own - delta(own);
      if (first === own) fail(`the AND ${own} is a fanin of itself`, at);
      model.ands[2 * k] = first;
      model.ands[2 * k + 1] = first - delta(first);
    }
  }

  // what follows is the symbol table and the comments. They are not interpreted; but a line that is neither shows a header
  // that counts too few of something, which would be left out in silence
  const rest = pos, counts: Record<string, number> = { i: I, l: L, o: O, b: B, c: C };
  while (pos < bytes.length) {
    const kind = String.fromCharCode(bytes[pos]!);
    if (kind === "c" && (bytes[pos + 1] === NEWLINE || pos + 1 === bytes.length)) break;
    if (counts[kind] === undefined) fail("a symbol or a comment is expected");
    pos++;
    const at = pos, i = number("the position of a symbol");
    if (i >= counts[kind]!) fail(`there is no '${kind}${i}'`, at);
    expect(SPACE);
    while (pos < bytes.length && bytes[pos] !== NEWLINE) pos++;
    expect(NEWLINE);
  }
  return { model, text: bytes.slice(rest) };
}

/** Writes a file, binary or (`text`) in text. The variables are numbered as the model's nodes are, and the fanins of an AND
 *  have the larger first, as the binary form asks. */
export function writeAiger(file: AigerFile, format: "binary" | "text" = "binary"): Uint8Array {
  const { inputs: I, next, init, ands, outputs, bad, constraints } = file.model, L = next.length, A = ands.length / 2;
  const out = new Bytes(), text = format === "text";
  const header = [I + L + A, I, L, outputs.length, A];
  if (bad.length + constraints.length > 0) header.push(bad.length);
  if (constraints.length > 0) header.push(constraints.length);
  out.text(`${text ? "aag" : "aig"} ${header.join(" ")}\n`);
  if (text) for (let i = 0; i < I; i++) out.text(`${2 * (1 + i)}\n`);
  for (let i = 0; i < L; i++) {
    const own = 2 * (1 + I + i);
    out.text(`${text ? `${own} ` : ""}${next[i]}${init[i] === 0 ? "" : ` ${init[i] === 1 ? 1 : own}`}\n`);
  }
  for (const list of [outputs, bad, constraints]) for (const l of list) out.text(`${l}\n`);
  const delta = (n: number): void => {
    for (; n > 127; n = Math.floor(n / 128)) out.byte((n % 128) + 128);
    out.byte(n);
  };
  for (let k = 0; k < A; k++) {
    const own = 2 * (1 + I + L + k), a = Math.max(ands[2 * k]!, ands[2 * k + 1]!), b = Math.min(ands[2 * k]!, ands[2 * k + 1]!);
    if (a >= own || b < 0) throw new RangeError(`the AND ${own} does not come after its fanins`);
    if (text) out.text(`${own} ${a} ${b}\n`); else { delta(own - a); delta(a - b); }
  }
  for (const b of file.text) out.byte(b);
  return out.take();
}
