// The set of states the search has found. Each state is a short byte string (see state.ts); the bytes live in
// append-only chunks outside the JavaScript heap, and an open-addressing hash table maps them to the state's number.
// States are numbered in the order they are found, which is the breadth-first order of the search, so the search
// queue is just a counter. For each state the store also keeps the state it was found from and the position of that
// successor among the successors of its parent: a counterexample is rebuilt by replaying those choices.

/** A growable byte buffer written with unsigned variable-length integers (7 bits per byte). */
export class Writer {
  buf = new Uint8Array(1 << 12);
  pos = 0;
  u(x: number) {
    if (this.pos + 8 > this.buf.length) {
      const b = new Uint8Array(this.buf.length * 2);
      b.set(this.buf);
      this.buf = b;
    }
    while (x >= 0x80) {
      this.buf[this.pos++] = (x & 0x7f) | 0x80;
      x = Math.floor(x / 0x80);
    }
    this.buf[this.pos++] = x;
  }
}

/** Reads what a Writer wrote. */
export class Reader {
  constructor(public buf: Uint8Array, public pos: number) {}
  u(): number {
    let x = 0, mul = 1, b: number;
    do {
      b = this.buf[this.pos++];
      x += (b & 0x7f) * mul;
      mul *= 0x80;
    } while (b & 0x80);
    return x;
  }
}

function hashBytes(b: Uint8Array, s: number, e: number): number {
  let h = 0x811c9dc5 | 0;
  for (let i = s; i < e; i++) h = Math.imul(h ^ b[i], 0x01000193);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h;
}

const CHUNK_BITS = 24;
const CHUNK_MAX = 1 << CHUNK_BITS;

export class StateStore {
  private chunks: Uint8Array[] = [new Uint8Array(1 << 16)];
  private fill = 0; // bytes used in the last chunk
  /** where each state's bytes start: chunk number * 2^24 + offset; the bytes are prefixed by their length */
  private at = new Float64Array(1 << 10);
  private hashes = new Int32Array(1 << 10);
  /** the state each state was found from (-1 for the initial state) */
  parent = new Int32Array(1 << 10);
  /** the position of each state among the successors of its parent */
  how = new Int32Array(1 << 10);
  private table = new Int32Array(1 << 11).fill(-1);
  private mask = (1 << 11) - 1;
  /** number of states */
  count = 0;
  /** bytes of state encodings written (without the length prefixes) */
  payload = 0;

  /** Adds the state encoded in b[s..e). Returns its number when it is new, or -1 - (number of the equal state). */
  add(b: Uint8Array, s: number, e: number, parent: number, how: number): number {
    const h = hashBytes(b, s, e);
    let i = h & this.mask;
    for (;;) {
      const id = this.table[i];
      if (id < 0) break;
      if (this.hashes[id] === h && this.equal(id, b, s, e)) return -1 - id;
      i = (i + 1) & this.mask;
    }
    const id = this.count;
    if (id === this.at.length) this.growIds();
    this.at[id] = this.write(b, s, e);
    this.hashes[id] = h;
    this.parent[id] = parent;
    this.how[id] = how;
    this.table[i] = id;
    this.count++;
    this.payload += e - s;
    if (this.count * 10 > (this.mask + 1) * 7) this.rehash();
    return id;
  }

  /** The bytes of state `id`: [buffer, start, end]. */
  view(id: number): [Uint8Array, number, number] {
    const a = this.at[id];
    const c = Math.floor(a / CHUNK_MAX), off = a - c * CHUNK_MAX;
    const r = new Reader(this.chunks[c], off);
    const len = r.u();
    return [this.chunks[c], r.pos, r.pos + len];
  }

  /** Bytes held by the store: chunks, per-state arrays and the hash table. */
  bytes(): number {
    let n = 0;
    for (const c of this.chunks) n += c.byteLength;
    return n + this.at.byteLength + this.hashes.byteLength + this.parent.byteLength + this.how.byteLength + this.table.byteLength;
  }

  private equal(id: number, b: Uint8Array, s: number, e: number): boolean {
    const [buf, from, to] = this.view(id);
    if (to - from !== e - s) return false;
    for (let i = 0; i < e - s; i++) if (buf[from + i] !== b[s + i]) return false;
    return true;
  }

  private write(b: Uint8Array, s: number, e: number): number {
    const len = e - s;
    const need = len + 8;
    let c = this.chunks.length - 1;
    if (this.fill + need > this.chunks[c].length) {
      const size = Math.min(CHUNK_MAX, this.chunks[c].length * 2);
      if (need > size) throw new Error(`a state of ${len} bytes is too large to store`);
      this.chunks.push(new Uint8Array(size));
      this.fill = 0;
      c++;
    }
    const chunk = this.chunks[c];
    const where = c * CHUNK_MAX + this.fill;
    let x = len;
    while (x >= 0x80) { chunk[this.fill++] = (x & 0x7f) | 0x80; x = Math.floor(x / 0x80); }
    chunk[this.fill++] = x;
    chunk.set(b.subarray(s, e), this.fill);
    this.fill += len;
    return where;
  }

  private growIds() {
    const n = this.at.length * 2;
    const at = new Float64Array(n); at.set(this.at); this.at = at;
    const hs = new Int32Array(n); hs.set(this.hashes); this.hashes = hs;
    const p = new Int32Array(n); p.set(this.parent); this.parent = p;
    const w = new Int32Array(n); w.set(this.how); this.how = w;
  }

  private rehash() {
    const size = (this.mask + 1) * 2;
    const t = new Int32Array(size).fill(-1);
    const mask = size - 1;
    for (let id = 0; id < this.count; id++) {
      let i = this.hashes[id] & mask;
      while (t[i] >= 0) i = (i + 1) & mask;
      t[i] = id;
    }
    this.table = t;
    this.mask = mask;
  }
}
