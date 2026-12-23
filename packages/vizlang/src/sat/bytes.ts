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

const NEWLINE = 10, MINUS = 45, ZERO = 48, NINE = 57, C = 99;
const isSpace = (b: number): boolean => b === 32 || (b >= 9 && b <= 13);

/** Words of a text file, one after another; a word that starts with `c` begins a comment, up to the end of its line. */
export class TextReader {
  private pos = 0;
  constructor(private readonly bytes: Uint8Array) {}
  /** moves to the next word that is not in a comment (with `comments` false: to the next word); false at the end */
  more(comments = true): boolean {
    const b = this.bytes;
    for (;;) {
      while (this.pos < b.length && isSpace(b[this.pos]!)) this.pos++;
      if (this.pos >= b.length) return false;
      if (!comments || b[this.pos] !== C) return true;
      while (this.pos < b.length && b[this.pos] !== NEWLINE) this.pos++;
    }
  }
  /** the next word, as text */
  word(): string {
    const from = this.pos;
    while (this.pos < this.bytes.length && !isSpace(this.bytes[this.pos]!)) this.pos++;
    return String.fromCharCode(...this.bytes.subarray(from, Math.min(this.pos, from + 40)));
  }
  /** whether the next word starts with this character */
  starts(char: string): boolean { return this.bytes[this.pos] === char.charCodeAt(0); }
  /** the next word, an integer that a JavaScript number holds exactly */
  int(): number {
    const b = this.bytes, from = this.pos, negative = b[from] === MINUS;
    if (negative) this.pos++;
    const digits = this.pos;
    let n = 0;
    while (this.pos < b.length && b[this.pos]! >= ZERO && b[this.pos]! <= NINE) n = 10 * n + b[this.pos++]! - ZERO;
    const ended = this.pos >= b.length || isSpace(b[this.pos]!);
    if (this.pos === digits || !ended || n > Number.MAX_SAFE_INTEGER) {
      this.pos = from;
      this.fail(`an integer is expected, not '${this.word()}'`, from);
    }
    return negative && n !== 0 ? -n : n;
  }
  fail(message: string, at = this.pos): never {
    let line = 1;
    for (let i = 0; i < at; i++) if (this.bytes[i] === NEWLINE) line++;
    throw new FormatError(`line ${line}: ${message}`, at);
  }
}
