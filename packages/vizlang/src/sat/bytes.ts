// Reading and writing the solver's files (DIMACS, LRAT, DRAT): numbers in text, and buffers that grow. Untrusted
// (docs/design/0.3-m0-solver.md, section 2.6). A file is bytes, not a string: a proof can be longer than a string may be.

/** A file that is not in its format. `at` is the byte where that shows. */
export class FormatError extends Error {
  constructor(message: string, readonly at: number) { super(message); this.name = "FormatError"; }
}

/** Numbers, in an array that grows. */
export class Numbers {
  private cells = new Float64Array(1024);
  length = 0;
  push(x: number): void {
    if (this.length === this.cells.length) { const more = new Float64Array(2 * this.length); more.set(this.cells); this.cells = more; }
    this.cells[this.length++] = x;
  }
  at(i: number): number { return this.cells[i]!; }
  set(i: number, x: number): void { this.cells[i] = x; }
  /** the numbers, without a copy: valid until the next push */
  view(): Float64Array { return this.cells.subarray(0, this.length); }
}

/** Bytes, in an array that grows. */
export class Bytes {
  private cells = new Uint8Array(4096);
  private length = 0;
  byte(b: number): void {
    if (this.length === this.cells.length) { const more = new Uint8Array(2 * this.length); more.set(this.cells); this.cells = more; }
    this.cells[this.length++] = b;
  }
  /** ASCII text */
  text(s: string): void { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
  take(): Uint8Array { return this.cells.slice(0, this.length); }
}

const NEWLINE = 10, MINUS = 45, ZERO = 48, NINE = 57;
const isSpace = (b: number): boolean => b === 32 || (b >= 9 && b <= 13);
const isDigit = (b: number | undefined): boolean => b !== undefined && b >= ZERO && b <= NINE;

/** The tokens of a text file, by the rules that the design states in 5.1: a token is all that stands between two
 *  spaces, and a comment is a line whose first token is `c` alone. A `c` anywhere else is a token like any other, so
 *  nothing of a damaged line is left out in silence. */
export class TextReader {
  private pos = 0;
  /** whether no token of this line has been read */
  private fresh = true;
  /** the end of the last token */
  private last = 0;
  constructor(private readonly bytes: Uint8Array) {}
  /** moves to the next token that is not in a comment; false at the end of the file */
  more(): boolean {
    const b = this.bytes;
    for (;;) {
      for (; this.pos < b.length && isSpace(b[this.pos]!); this.pos++) if (b[this.pos] === NEWLINE) this.fresh = true;
      if (this.pos >= b.length) return false;
      if (!this.fresh || !this.is("c")) return true;
      while (this.pos < b.length && b[this.pos] !== NEWLINE) this.pos++;
    }
  }
  /** moves to the next token if there is one on this line */
  moreOnLine(): boolean { return this.more() && !this.fresh; }
  /** whether the next token is the first of its line */
  startsLine(): boolean { return this.fresh; }
  private end(): number {
    let end = this.pos;
    while (end < this.bytes.length && !isSpace(this.bytes[end]!)) end++;
    return end;
  }
  /** whether the next token is this character alone */
  is(char: string): boolean { return this.bytes[this.pos] === char.charCodeAt(0) && this.end() === this.pos + 1; }
  /** the next token, as text; of a long one, its start */
  word(): string {
    const from = this.pos;
    this.pos = this.last = this.end();
    this.fresh = false;
    return String.fromCharCode(...this.bytes.subarray(from, Math.min(this.pos, from + 40)));
  }
  /** The next token, an integer that a JavaScript number holds exactly: 0, or digits that do not start with 0, after a
   *  `-` or not. So -0, +1 and 01 are none. */
  int(): number {
    const b = this.bytes, from = this.pos, negative = b[from] === MINUS;
    let i = negative ? from + 1 : from, n = 0;
    const digits = i;
    while (isDigit(b[i])) n = 10 * n + (b[i++]! - ZERO); // the digit first: 10 * n + 48 can be over what a number holds exactly
    const ended = i >= b.length || isSpace(b[i]!), leading = b[digits] === ZERO && (negative || i > digits + 1);
    if (i === digits || !ended || leading || n > Number.MAX_SAFE_INTEGER) this.fail(`an integer is expected, not '${this.word()}'`, from);
    this.pos = this.last = i;
    this.fresh = false;
    return negative ? -n : n;
  }
  /** refuses the file; the place is the end of the last token, unless another is given */
  fail(message: string, at = this.last): never {
    let line = 1;
    for (let i = 0; i < at; i++) if (this.bytes[i] === NEWLINE) line++;
    throw new FormatError(`line ${line}: ${message}`, at);
  }
}
