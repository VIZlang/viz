// What comes first by an order, one after the other, where more can come in between: the times for which keys wait (./reader.ts), and what leaves a
// log that is full (./rules.ts). The list is a binary heap: nothing is before the one at half its index.

export class Heap<T> {
  private readonly list: T[] = [];
  constructor(private readonly before: (a: T, b: T) => boolean) {}
  get first(): T | undefined { return this.list[0]; }
  push(x: T): void {
    const { list } = this;
    let i = list.push(x) - 1;
    for (let up = (i - 1) >> 1; i > 0 && this.before(x, list[up]!); i = up, up = (i - 1) >> 1) { list[i] = list[up]!; list[up] = x; }
  }
  /** the first one, which is there no more */
  pop(): T | undefined {
    const { list } = this, first = list[0], last = list.pop();
    if (!list.length) return first;
    list[0] = last!;
    for (let i = 0; ;) {
      const l = 2 * i + 1, least = [l, l + 1].reduce((m, k) => (k < list.length && this.before(list[k]!, list[m]!) ? k : m), i);
      if (least === i) return first;
      [list[i], list[least]] = [list[least]!, list[i]!];
      i = least;
    }
  }
}
