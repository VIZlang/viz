// The proof that the solver writes while it searches, in the checker's stream (docs/design/0.3-m0-solver.md, 2.3 and 3.8):
// `1, id, literals, 0, hints, 0` adds a clause, `2, ids, 0` deletes. Untrusted: the checker judges it.
//
// The numbers go to blocks that are never moved, so the search never waits for a copy, and the proof takes its own size.
// `take` joins them, and gives each block up as it is copied.

/** A fixed limit of the solver was reached. */
export class Limit extends RangeError {}

const FIRST_BLOCK = 1024;
const LARGEST_BLOCK = 2 ** 20;

export class ProofLog {
  /** the most numbers the whole proof may have, those already taken included; past it a `Limit` is thrown */
  limit = 0;
  private blocks: Int32Array<ArrayBuffer>[] = [];
  private block = new Int32Array(0);
  private at = 0;
  /** the numbers in `blocks` */
  private before = 0;
  /** the numbers that `take` gave */
  private taken = 0;

  get length(): number {
    return this.before + this.at;
  }

  push(n: number): void {
    if (this.at === this.block.length) this.next();
    this.block[this.at++] = n;
  }

  private next(): void {
    const length = this.length, room = this.limit - this.taken - length;
    if (room <= 0) throw new Limit("the proof is too long");
    const block = new Int32Array(Math.min(room, LARGEST_BLOCK, Math.max(FIRST_BLOCK, 2 * this.block.length)));
    if (this.at > 0) this.blocks.push(this.block);
    this.before = length;
    this.block = block;
    this.at = 0;
  }

  /** What was written since the last call, in one array; the log is empty after it. */
  take(): Int32Array {
    const all = new Int32Array(this.length), last = this.block.subarray(0, this.at);
    let to = 0;
    for (let b = this.blocks.shift(); b !== undefined; b = this.blocks.shift()) {
      all.set(b, to);
      to += b.length;
    }
    all.set(last, to);
    this.taken += all.length;
    this.block = new Int32Array(0);
    this.at = 0;
    this.before = 0;
    return all;
  }
}
