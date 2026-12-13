// Item 11, second part (docs/design/item11-encoding.md, option C): the store of the states of the search without
// time. A state is kept as the byte code of its canonical form (the JSON value of its canonical key), in an arena;
// a table of ids answers "seen before?" by comparing those bytes in full; `decode` rebuilds the JSON value.
//
// The code of a JSON value (section 3.1 of the note): one token per value, its first byte telling its kind and how
// much follows, so that the code is prefix-free:
//   0, 1, 2      null, false, true
//   3, varint    an integer of the 32-bit range outside 0..31 (zigzag)
//   4, 8 bytes   any other finite number (IEEE 754, little endian)
//   5, varint    a string, by its id
//   6, varint    an array of that length, then its elements
//   7, varint    an object of that shape, then its values in the shape's order
//   8 to 39      the integer 0 to 31
//   40 to 63     an array of length 0 to 23, then its elements
//   64 to 95     an object of shape 0 to 31, then its values
//   96 to 255    the string of id 0 to 159
// Strings and shapes (the keys of an object, in order) are interned: an id names one string or one shape, given in
// the order they are first met and never changed. Each value has one form (the one-byte forms when they apply), so
// a value has exactly one code, and equal codes are equal values (section 4.2).
//
// The writer (`json` and the token methods) writes into a reused buffer; the state's encoder, next to `canonical`
// in keyed.ts, uses them. `json` writes any value of a state as JSON.stringify writes it and JSON.parse reads it
// back: -0 as 0, a number that is not finite as null, an undefined element (or a function) as null; the caller
// leaves out an undefined property.

import type { State } from "../run/step.js";

/** For tests only. With `constantHash`, every record has the same hash, so that every look-up compares bytes with
 *  every stored record (section 5, "the table under collisions"); read when a store is made. `observe` receives each
 *  successor the search without time stores or finds again, with the collections and the width of the ordered values
 *  its encoder takes (test/encode.ts); read when a search starts. */
export const encodingHooks: { constantHash: boolean; observe?: (s: State, colls: ReadonlySet<string>, ow: number) => void } = { constantHash: false };

/** Each chunk of the arena holds this many bytes (a record longer than that gets a chunk of its own). */
const CHUNK = 1 << 20;

/** A node of the trie of shapes: the shape made of the keys on the path to it (`key`, after the keys of `up`), with
 *  its id once it is one. */
interface ShapeNode { id: number; next: Map<string, ShapeNode>; up: ShapeNode | null; key: string }

/** Whether JSON.stringify leaves out a property with this value (and writes null for it in an array). */
export const omitted = (y: unknown): boolean => y === undefined || typeof y === "function" || typeof y === "symbol";

/** A value as JSON sees it: an object that is not a plain object or array (a Date, a boxed string, a class) or that
 *  has a toJSON is replaced by what JSON.stringify writes for it, read back (undefined if it writes nothing), so the
 *  encoder agrees with canonical's JSON.stringify on values a host's own component may put in its variables. A
 *  plain value is returned as it is. */
export const plain = (y: unknown): unknown => {
  if (y === null || typeof y !== "object") return y;
  const proto = Object.getPrototypeOf(y);
  if (typeof (y as { toJSON?: unknown }).toJSON !== "function" && (proto === Object.prototype || proto === Array.prototype || proto === null)) return y;
  const t = JSON.stringify(y);
  return t === undefined ? undefined : JSON.parse(t);
};

export class StateStore {
  // the intern tables
  private readonly strs: string[] = [];
  private readonly strIds = new Map<string, number>();
  private readonly shapes: string[][] = [];
  private readonly shapeRoot: ShapeNode = { id: -1, next: new Map(), up: null, key: "" };
  private node: ShapeNode = this.shapeRoot;

  // the record being written: buf[0 .. p)
  private buf = new Uint8Array(4096);
  private p = 0;
  private readonly f64 = new DataView(new ArrayBuffer(8));

  // the arena: records never cross a chunk, and never move
  private readonly chunks: Uint8Array[] = [];
  private cur: Uint8Array = new Uint8Array(0);
  private used = 0;

  // per state, by id
  private cap = 1024;
  private chunkOf = new Uint32Array(this.cap);
  private offOf = new Uint32Array(this.cap);
  private lenOf = new Uint32Array(this.cap);
  private hashOf = new Uint32Array(this.cap);
  private nOf = new Uint32Array(this.cap);
  private parentOf = new Int32Array(this.cap);
  private howOf = new Uint32Array(this.cap);
  /** the number of states */
  size = 0;

  // the table of ids: open addressing, linear probing, at most half full; a slot holds id + 1, 0 when empty
  private table = new Int32Array(2048);
  private readonly constHash = encodingHooks.constantHash;

  /** whether the last `intern` added a state */
  added = false;

  // ---- writing a record

  /** Starts a new record. */
  begin(): void { this.p = 0; }

  private byte(b: number): void {
    if (this.p === this.buf.length) { const nb = new Uint8Array(this.buf.length * 2); nb.set(this.buf); this.buf = nb; }
    this.buf[this.p++] = b;
  }
  private varint(n: number): void {
    while (n >= 128) { this.byte((n & 127) | 128); n >>>= 7; }
    this.byte(n);
  }
  nul(): void { this.byte(0); }
  bool(b: boolean): void { this.byte(b ? 2 : 1); }
  /** A number as JSON writes it and reads it back: not finite is null, -0 is 0. */
  num(x: number): void {
    if (!Number.isFinite(x)) { this.byte(0); return; }
    if (x === 0) { this.byte(8); return; }
    if (x > 0 && x < 32 && Number.isInteger(x)) { this.byte(8 + x); return; }
    if ((x | 0) === x) { this.byte(3); this.varint(((x << 1) ^ (x >> 31)) >>> 0); return; }
    this.byte(4);
    this.f64.setFloat64(0, x, true);
    for (let i = 0; i < 8; i++) this.byte(this.f64.getUint8(i));
  }
  str(s: string): void {
    let id = this.strIds.get(s);
    if (id === undefined) { id = this.strs.length; this.strs.push(s); this.strIds.set(s, id); }
    if (id < 160) this.byte(96 + id);
    else { this.byte(5); this.varint(id); }
  }
  /** The head of an array of `n` elements; the caller writes them. */
  arr(n: number): void {
    if (n < 24) this.byte(40 + n);
    else { this.byte(6); this.varint(n); }
  }
  /** The head of an object of shape `id` (from `shape`); the caller writes its values in the shape's order. */
  obj(id: number): void {
    if (id < 32) this.byte(64 + id);
    else { this.byte(7); this.varint(id); }
  }
  /** Starts a shape; `key` adds its keys in order, `shapeId` gives its id. */
  shapeStart(): void { this.node = this.shapeRoot; }
  key(k: string): void {
    const node = this.node;
    let nx = node.next.get(k);
    if (!nx) { nx = { id: -1, next: new Map(), up: node, key: k }; node.next.set(k, nx); }
    this.node = nx;
  }
  shapeId(): number {
    const node = this.node;
    if (node.id < 0) {
      const keys: string[] = [];
      for (let x: ShapeNode = node; x.up; x = x.up) keys.push(x.key);
      node.id = this.shapes.length;
      this.shapes.push(keys.reverse());
    }
    return node.id;
  }
  /** The id of the shape `keys` (keys in the order JSON writes them). */
  shape(keys: readonly string[]): number {
    this.shapeStart();
    for (const k of keys) this.key(k);
    return this.shapeId();
  }
  /** Any value of a state, as JSON.stringify writes it in an array (undefined and functions as null) and JSON.parse
   *  reads it back; with `f`, each string `y` as `f(y)` (as a reviver of JSON.parse that maps strings). */
  json(x: unknown, f?: (y: string) => unknown): void {
    x = plain(x);
    if (x === null) { this.byte(0); return; }
    switch (typeof x) {
      case "boolean": this.byte(x ? 2 : 1); return;
      case "number": this.num(x); return;
      case "string": {
        if (!f) { this.str(x); return; }
        const y = f(x);
        if (typeof y === "string") this.str(y); else this.json(y);
        return;
      }
      case "object": {
        if (Array.isArray(x)) {
          const n = x.length;
          this.arr(n);
          for (let i = 0; i < n; i++) this.json(x[i], f);
          return;
        }
        const o = x as Record<string, unknown>;
        const ks = Object.keys(o);
        // plain twice, not an array of values: no allocation per object (it is the value itself unless the host put
        // an object JSON writes another way)
        this.shapeStart();
        for (const k of ks) if (!omitted(plain(o[k]))) this.key(k);
        this.obj(this.shapeId());
        for (const k of ks) { const y = plain(o[k]); if (!omitted(y)) this.json(y, f); }
        return;
      }
      case "undefined": case "function": case "symbol": this.byte(0); return;
      default: throw new Error(`internal error: a state holds a ${typeof x}`);
    }
  }

  /** The record written since `begin`, as a copy (for tests). */
  written(): Uint8Array { return this.buf.slice(0, this.p); }

  // ---- the table

  private hash(): number {
    if (this.constHash) return 7;
    // FNV-1a, then a final mix: the hash only skips comparisons, any function is exact
    let h = 0x811c9dc5 | 0;
    const b = this.buf, p = this.p;
    for (let i = 0; i < p; i++) h = Math.imul(h ^ b[i], 0x01000193);
    h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12;
    return h >>> 0;
  }
  /** Whether the record written equals the stored record `id`, byte for byte. */
  equals(id: number): boolean {
    const L = this.p;
    if (this.lenOf[id] !== L) return false;
    const a = this.chunks[this.chunkOf[id]], o = this.offOf[id], b = this.buf;
    for (let j = 0; j < L; j++) if (a[o + j] !== b[j]) return false;
    return true;
  }
  /** The id of the record written: the stored state with the same bytes, or a new state (then `added`), whose count
   *  of opaque values is `n` and whose predecessor and successor number are `parent` and `how`. */
  intern(n: number, parent: number, how: number): number {
    const h = this.hash(), L = this.p;
    const t = this.table, mask = t.length - 1;
    let i = h & mask;
    for (;;) {
      const e = t[i];
      if (e === 0) break;
      const id = e - 1;
      if (this.hashOf[id] === h && this.equals(id)) { this.added = false; return id; }
      i = (i + 1) & mask;
    }
    const id = this.size;
    if (id === this.cap) this.growStates();
    if (this.used + L > this.cur.length) {
      this.cur = new Uint8Array(Math.max(CHUNK, L));
      this.chunks.push(this.cur);
      this.used = 0;
    }
    this.cur.set(this.buf.subarray(0, L), this.used);
    this.chunkOf[id] = this.chunks.length - 1;
    this.offOf[id] = this.used;
    this.lenOf[id] = L;
    this.used += L;
    this.hashOf[id] = h;
    this.nOf[id] = n;
    this.parentOf[id] = parent;
    this.howOf[id] = how;
    this.size = id + 1;
    t[i] = id + 1;
    if (this.size * 2 > t.length) this.growTable();
    this.added = true;
    return id;
  }
  private growStates(): void {
    this.cap *= 2;
    const g = <A extends Uint32Array | Int32Array>(a: A): A => { const x = new (a.constructor as new (n: number) => A)(this.cap); x.set(a); return x; };
    this.chunkOf = g(this.chunkOf); this.offOf = g(this.offOf); this.lenOf = g(this.lenOf); this.hashOf = g(this.hashOf);
    this.nOf = g(this.nOf); this.parentOf = g(this.parentOf); this.howOf = g(this.howOf);
  }
  /** Doubles the table and puts every id back from its stored hash, in id order. */
  private growTable(): void {
    const t = new Int32Array(this.table.length * 2), mask = t.length - 1;
    for (let id = 0; id < this.size; id++) {
      let i = this.hashOf[id] & mask;
      while (t[i] !== 0) i = (i + 1) & mask;
      t[i] = id + 1;
    }
    this.table = t;
  }

  /** The count of opaque values of state `id` (#1 … #n). */
  count(id: number): number { return this.nOf[id]; }
  parent(id: number): number { return this.parentOf[id]; }
  how(id: number): number { return this.howOf[id]; }

  // ---- reading a record

  private rb: Uint8Array = new Uint8Array(0);
  private rp = 0;

  /** The JSON value of state `id`, as fresh plain objects and arrays. */
  decode(id: number): unknown {
    this.rb = this.chunks[this.chunkOf[id]];
    this.rp = this.offOf[id];
    return this.read();
  }
  /** The JSON value of a code given as bytes (for tests: `written()`). */
  decodeBytes(b: Uint8Array): unknown {
    this.rb = b;
    this.rp = 0;
    const x = this.read();
    if (this.rp !== b.length) throw new Error("internal error: bytes left after a value");
    return x;
  }
  private rvarint(): number {
    let n = 0, sh = 0, b: number;
    do { b = this.rb[this.rp++]; n += (b & 127) * 2 ** sh; sh += 7; } while (b & 128);
    return n;
  }
  private read(): unknown {
    const b = this.rb[this.rp++];
    if (b >= 96) return this.strs[b - 96];
    if (b >= 64) return this.readObj(this.shapes[b - 64]);
    if (b >= 40) return this.readArr(b - 40);
    if (b >= 8) return b - 8;
    switch (b) {
      case 0: return null;
      case 1: return false;
      case 2: return true;
      case 3: { const z = this.rvarint(); return (z >>> 1) ^ -(z & 1); }
      case 4: {
        for (let i = 0; i < 8; i++) this.f64.setUint8(i, this.rb[this.rp++]);
        return this.f64.getFloat64(0, true);
      }
      case 5: return this.strs[this.rvarint()];
      case 6: return this.readArr(this.rvarint());
      case 7: return this.readObj(this.shapes[this.rvarint()]);
    }
    throw new Error(`internal error: no token starts with byte ${b}`);
  }
  private readArr(n: number): unknown[] {
    const x = new Array<unknown>(n);
    for (let i = 0; i < n; i++) x[i] = this.read();
    return x;
  }
  private readObj(keys: string[]): Record<string, unknown> {
    const o: Record<string, unknown> = {};
    for (const k of keys) {
      const y = this.read();
      // an own '__proto__' is data, as JSON.parse makes it: an assignment would call the inherited setter
      if (k === "__proto__") Object.defineProperty(o, k, { value: y, writable: true, enumerable: true, configurable: true });
      else o[k] = y;
    }
    return o;
  }

  /** Bytes held by the store (arena chunks, per-state arrays, table), for measurements. */
  bytes(): number {
    let n = 0;
    for (const c of this.chunks) n += c.length;
    return n + this.cap * 4 * 7 + this.table.byteLength;
  }
}
