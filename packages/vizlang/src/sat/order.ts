// The decision order: EVSIDS scores (docs/design/0.3-m0-solver.md, 3.4) and a binary heap over the variables.
//
// Floating point: the scores are doubles, changed by addition, multiplication and one division of constants only.
// ECMAScript defines these exactly (IEEE 754, round to nearest, ties to even), so they give the same bits on every
// machine. Math.pow and Math.exp, whose result an engine may choose, are not used.
//
// The order is total: the higher score first, then the lower index, so equal scores never depend on the heap's history.

const RESCALE_ABOVE = 1e100;
const RESCALE_BY = 1e-100;
const GROWTH = 1 / 0.95;

export class VarOrder {
  score = new Float64Array(0);
  /** the heap's cells, and each variable's place in them (-1: not in the heap) */
  heap = new Int32Array(0);
  place = new Int32Array(0);
  size = 0;
  increment = 1;

  /** Makes room for `n` variables. */
  grow(n: number): void {
    const score = new Float64Array(n), heap = new Int32Array(n), place = new Int32Array(n).fill(-1);
    score.set(this.score);
    heap.set(this.heap);
    place.set(this.place);
    this.score = score;
    this.heap = heap;
    this.place = place;
  }

  before(v: number, w: number): boolean {
    const a = this.score[v]!, b = this.score[w]!;
    return a > b || (a === b && v < w);
  }

  /** Puts a variable back; one that is there stays where it is. */
  insert(v: number): void {
    if (this.place[v]! >= 0) return;
    this.up(this.size++, v);
  }

  /** Takes the first variable out. The heap must not be empty. */
  pop(): number {
    const heap = this.heap, first = heap[0]!, last = heap[--this.size]!;
    this.place[first] = -1;
    if (this.size > 0) this.down(0, last);
    return first;
  }

  bump(v: number): void {
    const s = this.score[v]! + this.increment;
    this.score[v] = s;
    if (s > RESCALE_ABOVE) this.rescale();
    else if (this.place[v]! >= 0) this.up(this.place[v]!, v);
  }

  /** What is bumped after this counts more than what was bumped before. */
  decay(): void {
    this.increment *= GROWTH;
  }

  /** Rounding can make two scores equal here (two small ones become 0), which hands their order to the index: so the
   *  heap is built again. */
  rescale(): void {
    for (let v = 0; v < this.score.length; v++) this.score[v] = this.score[v]! * RESCALE_BY;
    this.increment *= RESCALE_BY;
    for (let i = (this.size >> 1) - 1; i >= 0; i--) this.down(i, this.heap[i]!);
  }

  /** Puts `v` at cell `i` or above it. */
  private up(i: number, v: number): void {
    const heap = this.heap, place = this.place;
    while (i > 0) {
      const parent = (i - 1) >> 1, w = heap[parent]!;
      if (!this.before(v, w)) break;
      heap[i] = w;
      place[w] = i;
      i = parent;
    }
    heap[i] = v;
    place[v] = i;
  }

  /** Puts `v` at cell `i` or below it. */
  private down(i: number, v: number): void {
    const heap = this.heap, place = this.place, size = this.size;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= size) break;
      if (child + 1 < size && this.before(heap[child + 1]!, heap[child]!)) child++;
      const w = heap[child]!;
      if (!this.before(w, v)) break;
      heap[i] = w;
      place[w] = i;
      i = child;
    }
    heap[i] = v;
    place[v] = i;
  }
}
