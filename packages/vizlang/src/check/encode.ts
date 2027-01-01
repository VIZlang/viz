// Item 11, second part (docs/design/item11-encoding.md, option C, and docs/design/item11-sharing.md, option G): the
// store of the states of the 0.1 search; with time, of their discrete parts, each state being a record of it and a zone
// (docs/design/item11-timed.md). A state is kept as the byte code of its canonical form (the JSON
// value of its canonical key), with its sub-records (the fields of the state and each conversation) stored
// once each in exact tables and referenced by id; a table of ids answers "seen before?" by comparing the stored
// bytes in full; `decode` rebuilds the JSON value.
//
// The code of a JSON value (section 3.1 of the encoding note, with the strings' one-byte range narrowed by the
// sharing note): one token per value, its first byte telling its kind and how much follows, so that the code is
// prefix-free:
//   0, 1, 2      null, false, true
//   3, varint    an integer of the 32-bit range outside 0..31 (zigzag)
//   4, 8 bytes   any other finite number (IEEE 754, little endian)
//   5, varint    a string, by its id
//   6, varint    an array of that length, then its elements
//   7, varint    an object of that shape, then its values in the shape's order
//   8 to 39      the integer 0 to 31
//   40 to 63     an array of length 0 to 23, then its elements
//   64 to 95     an object of shape 0 to 31, then its values
//   96 to 223    the string of id 0 to 127
// Strings and shapes (the keys of an object, in order) are interned: an id names one string or one shape, given in
// the order they are first met and never changed. Each value has one form (the one-byte forms when they apply), so
// a value has exactly one code, and equal codes are equal values (section 4.2 of the encoding note).
//
// The stored form (the sharing note, section 3). A state's record is the head of its object (its shape), then for each
// of its keys, in the shape's order, the id (a varint) of that field's value in the sub-table of the key. A value is
// stored in a sub-table in stored form: its code, except that the code of a value at an inner sharing place (a
// conversation), when longer than 2 bytes, is replaced by a reference:
//   224 to 255, varint   the value whose stored form is record `id` (the varint) of sub-table 0 to 31
// No token of the code starts with 224 to 255, so a reference is a token of its own, and the stored form is
// prefix-free too. A record that is not an object (a host's state: its key text, one string token) is its code.
//
// The writer (`json` and the token methods) writes into a reused buffer; the state's encoder, next to `canonical`
// in keyed.ts, uses them, with `mark` and `share` around each sharing place. `json` writes any value of a state as
// JSON.stringify writes it and JSON.parse reads it back: -0 as 0, a number that is not finite as null, an undefined
// element (or a function) as null; the caller leaves out an undefined property.

import type { State } from "../run/step.js";

/** For tests only. With `constantHash`, every record has the same hash, in every table, so that every look-up
 *  compares bytes with every stored record of its table (section 5, "the table under collisions"); read when a store
 *  is made. `observe` receives each successor the search stores or finds again (with time, its discrete part), with the
 *  collections and the width of the ordered values its encoder takes (test/encode.ts); read when a search starts. With
 *  `keepStore`, `lastStore` is the store of the last search without time (test/parallel.ts compares two stores). */
export const encodingHooks: { constantHash: boolean; observe?: (s: State, colls: ReadonlySet<string>, ow: number) => void; keepStore?: boolean; lastStore?: StateStore } = { constantHash: false };

/** The largest chunk of an arena: a table's chunks start at 4 KiB and double up to this (a record longer than a
 *  chunk gets a chunk of its own). */
const CHUNK_BITS = 20, CHUNK = 1 << CHUNK_BITS, MAX_CHUNKS = 4096;
/** The first token of a reference to sub-table 0; sub-tables 0 to 31 (the sharing note, 3.1). */
export const REF = 224;
/** The number of sub-tables. */
export const SUBTABLES = 32;

/** A node of the trie of shapes: the shape made of the keys on the path to it (`key`, after the keys of `up`), with
 *  its id once it is one. */
interface ShapeNode { id: number; next: Map<string, ShapeNode>; up: ShapeNode | null; key: string }

/** Whether JSON.stringify leaves out a property with this value (and writes null for it in an array). */
export const omitted = (y: unknown): boolean => y === undefined || typeof y === "function" || typeof y === "symbol";

/** The per-id columns of a table: pages of numbers that never move. The first page
 *  doubles from 64 entries up to PAGE; past it, a new page of PAGE entries is added, so the columns never hold more
 *  than one page of slack and are never copied once past the first page. An id's entry is page id >>> PAGE_BITS,
 *  place id & (PAGE - 1). Ids are given in order 0, 1, 2, ...: `set(i)` is called for i < size + 1. */
const PAGE_BITS = 16, PAGE = 1 << PAGE_BITS, PMASK = PAGE - 1;
type Num = Uint8Array | Uint16Array | Uint32Array | Int32Array;
class Col<A extends Num> {
  pages: A[];
  private cap = 64;
  constructor(private readonly make: (n: number) => A) { this.pages = [make(64)]; }
  get(i: number): number { return this.pages[i >>> PAGE_BITS][i & PMASK]; }
  set(i: number, v: number): void {
    if (i >= this.cap) {
      if (this.cap < PAGE) { const x = this.make(this.cap * 2); x.set(this.pages[0]); this.pages[0] = x; this.cap *= 2; }
      else { this.pages.push(this.make(PAGE)); this.cap += PAGE; }
    }
    this.pages[i >>> PAGE_BITS][i & PMASK] = v;
  }
  bytes(): number { let n = 0; for (const p of this.pages) n += p.byteLength; return n; }
}
/** A column of small numbers with an escape: an entry is the number if below `esc`, else `esc`, and then the number
 *  is in `big`. `get` returns the number set, whatever its size (any non-negative integer below 2^53). */
class SmallCol<A extends Uint8Array | Uint16Array> {
  private readonly col: Col<A>;
  private readonly big = new Map<number, number>();
  constructor(make: (n: number) => A, private readonly esc: number) { this.col = new Col(make); }
  get(i: number): number { const x = this.col.get(i); return x < this.esc ? x : this.big.get(i)!; }
  set(i: number, v: number): void {
    if (v < this.esc) { this.col.set(i, v); return; }
    this.col.set(i, this.esc);
    this.big.set(i, v);
  }
  bytes(): number { return this.col.bytes() + this.big.size * 32; }
  escapes(): number { return this.big.size; }
}
// The columns of an exact table, read at every look-up, have classes of their own (item 11,
// docs/design/item11-target.md, 2.4): `Col` and `SmallCol` above, one class over four kinds of typed array, made each
// of their reads a megamorphic access. `U32Col` is `Col` over Uint32Array and `U8Col` is `SmallCol` over Uint8Array
// with the escape 255, line for line; they store and return the same numbers.
class U32Col {
  pages: Uint32Array[] = [new Uint32Array(64)];
  private cap = 64;
  get(i: number): number { return this.pages[i >>> PAGE_BITS][i & PMASK]; }
  set(i: number, v: number): void {
    if (i >= this.cap) {
      if (this.cap < PAGE) { const x = new Uint32Array(this.cap * 2); x.set(this.pages[0]); this.pages[0] = x; this.cap *= 2; }
      else { this.pages.push(new Uint32Array(PAGE)); this.cap += PAGE; }
    }
    this.pages[i >>> PAGE_BITS][i & PMASK] = v;
  }
  bytes(): number { let n = 0; for (const p of this.pages) n += p.byteLength; return n; }
}
class U8Col {
  pages: Uint8Array[] = [new Uint8Array(64)];
  private cap = 64;
  private readonly big = new Map<number, number>();
  get(i: number): number { const x = this.pages[i >>> PAGE_BITS][i & PMASK]; return x < 255 ? x : this.big.get(i)!; }
  set(i: number, v: number): void {
    if (i >= this.cap) {
      if (this.cap < PAGE) { const x = new Uint8Array(this.cap * 2); x.set(this.pages[0]); this.pages[0] = x; this.cap *= 2; }
      else { this.pages.push(new Uint8Array(PAGE)); this.cap += PAGE; }
    }
    this.pages[i >>> PAGE_BITS][i & PMASK] = v < 255 ? v : 255;
    if (v >= 255) this.big.set(i, v);
  }
  bytes(): number { let n = 0; for (const p of this.pages) n += p.byteLength; return n + this.big.size * 32; }
}

/** The hash of the bytes b[a .. e) that the tables use: FNV-1a, then a final mix. Any function is exact (it only
 *  skips comparisons), as long as every look-up in one table uses the same one. */
export function recordHash(b: Uint8Array, a: number, e: number): number {
  let h = 0x811c9dc5 | 0;
  for (let i = a; i < e; i++) h = Math.imul(h ^ b[i], 0x01000193);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12;
  return h >>> 0;
}

/** An exact table of byte strings (the sharing note, 3.2): `intern` gives the id of a string, the same id as an
 *  equal string stored before, found by comparing every byte, or else the next id. An id names one string for the
 *  life of the table: no string is changed, moved or removed, and no id is reused. The bytes are kept in an arena of
 *  chunks that never move; per id, its place (chunk * CHUNK + offset, one 32-bit number), its length (one byte, or
 *  255 and the length in a map) and its hash, in columns of pages; and a table of ids, open addressing with linear
 *  probing, at most half full, doubled and rebuilt from the stored hashes. The hash only skips comparisons. */
export class ExactTable {
  private readonly chunks: Uint8Array[] = [];
  private cur: Uint8Array = new Uint8Array(0);
  private used = 0;
  private readonly posOf = new U32Col();
  private readonly lenOf = new U8Col();
  private readonly hashOf = new U32Col();
  private table = new Int32Array(128);
  /** the number of strings */
  size = 0;
  /** whether the last `intern` added a string */
  added = false;

  constructor(private readonly constHash: boolean) {}

  private hash(b: Uint8Array, a: number, e: number): number {
    return this.constHash ? 7 : recordHash(b, a, e);
  }
  /** The stored string `id`, without a copy (valid while the table lives). */
  record(id: number): Uint8Array { const c = this.chunk(id), o = this.start(id); return c.subarray(o, o + this.length(id)); }
  /** A copy of the strings `from` to `to - 1`, one after the other, with their lengths. */
  range(from: number, to: number): { bytes: Uint8Array; lens: Uint32Array } {
    const lens = new Uint32Array(to - from);
    let n = 0;
    for (let id = from; id < to; id++) n += lens[id - from] = this.length(id);
    const bytes = new Uint8Array(n);
    for (let id = from, o = 0; id < to; id++) { bytes.set(this.record(id), o); o += lens[id - from]; }
    return { bytes, lens };
  }

  // ---- a replica's tentative strings (the parallel search, docs/design/item11-parallel.md): a worker's copy of a
  // table interns past a checkpoint, then takes those strings back, the last one first

  private cp = { size: 0, chunks: 0, used: 0 };
  /** Marks the strings stored now as kept by `rollback`. */
  checkpoint(): void { this.cp = { size: this.size, chunks: this.chunks.length, used: this.used }; }
  /** The size at the last checkpoint (0 before any). */
  kept(): number { return this.cp.size; }
  /** Takes back every string interned since the checkpoint. Each is taken out of the table of ids in the reverse order
   *  of its insertion: with linear probing and no deletion, a string's probe path holds only strings inserted before
   *  it (a rebuild inserts again in id order), so the slot of the last one is on no other string's path and emptying
   *  it loses no look-up. */
  rollback(): void {
    const t = this.table, mask = t.length - 1;
    for (let id = this.size - 1; id >= this.cp.size; id--) {
      let i = this.hashOf.get(id) & mask;
      while (t[i] !== id + 1) i = (i + 1) & mask;
      t[i] = 0;
    }
    this.size = this.cp.size;
    this.chunks.length = this.cp.chunks;
    this.cur = this.chunks.length ? this.chunks[this.chunks.length - 1] : new Uint8Array(0);
    this.used = this.cp.used;
  }
  /** Whether string `id` equals b[a .. e), byte for byte. */
  equals(id: number, b: Uint8Array, a: number, e: number): boolean {
    const L = e - a;
    if (this.lenOf.get(id) !== L) return false;
    const pos = this.posOf.get(id);
    const c = this.chunks[pos >>> CHUNK_BITS], o = pos & (CHUNK - 1);
    for (let j = 0; j < L; j++) if (c[o + j] !== b[a + j]) return false;
    return true;
  }
  /** The id of the string b[a .. e): the stored string with the same bytes, or a new one (then `added`). `hh`, when
   *  given, is `recordHash` of those bytes, computed elsewhere (by a worker of the parallel search). */
  intern(b: Uint8Array, a: number, e: number, hh = -1): number {
    const h = this.constHash ? 7 : hh >= 0 ? hh : this.hash(b, a, e), L = e - a;
    const t = this.table, mask = t.length - 1;
    let i = h & mask;
    for (;;) {
      const x = t[i];
      if (x === 0) break;
      const id = x - 1;
      if (this.hashOf.get(id) === h && this.equals(id, b, a, e)) { this.added = false; return id; }
      i = (i + 1) & mask;
    }
    const id = this.size;
    // the first record opens a chunk even when it is empty, so every record names a chunk that exists; and a record
    // opens a chunk when the current one has CHUNK bytes or more (full, or holding one longer record), even when the
    // record is empty, so that every offset is below CHUNK and a place names its own chunk
    if (this.chunks.length === 0 || this.used + L > this.cur.length || this.used >= CHUNK) {
      // a place is chunk * CHUNK + offset in 32 bits: at most 4,096 chunks (4 GiB of records)
      if (this.chunks.length === MAX_CHUNKS) throw new Error(`internal error: more than ${MAX_CHUNKS} chunks of records`);
      this.cur = new Uint8Array(Math.max(Math.min(CHUNK, 4096 * 2 ** this.chunks.length), L));
      this.chunks.push(this.cur);
      this.used = 0;
    }
    this.cur.set(b.subarray(a, e), this.used);
    // the offset is below CHUNK (the test above)
    this.posOf.set(id, (this.chunks.length - 1) * CHUNK + this.used);
    this.lenOf.set(id, L);
    this.hashOf.set(id, h);
    this.used += L;
    this.size = id + 1;
    t[i] = id + 1;
    if (this.size * 2 > t.length) this.rebuild();
    this.added = true;
    return id;
  }
  /** Doubles the table and puts every id back from its stored hash, in id order. */
  private rebuild(): void {
    const t = new Int32Array(this.table.length * 2), mask = t.length - 1;
    for (let id = 0; id < this.size; id++) {
      let i = this.hashOf.get(id) & mask;
      while (t[i] !== 0) i = (i + 1) & mask;
      t[i] = id + 1;
    }
    this.table = t;
  }
  /** The chunk holding string `id`; it starts at `start(id)` and has `length(id)` bytes. */
  chunk(id: number): Uint8Array { return this.chunks[this.posOf.get(id) >>> CHUNK_BITS]; }
  start(id: number): number { return this.posOf.get(id) & (CHUNK - 1); }
  length(id: number): number { return this.lenOf.get(id); }
  /** Bytes held (chunks, per-id columns, table), for measurements. */
  bytes(): number {
    let n = 0;
    for (const c of this.chunks) n += c.length;
    return n + this.posOf.bytes() + this.lenOf.bytes() + this.hashOf.bytes() + this.table.byteLength;
  }
}

/** The kinds of token `head` reads. */
const enum Tok { Null, False, True, Int, Num, Str, Arr, Obj, Ref }

/** Whether two JSON values are the same value, strictly: the same kind, numbers by Object.is (-0 is not 0), arrays
 *  of the same length with no hole and equal elements, objects with the same own keys in the same order and equal
 *  values. For the self-check, which a comparison of texts would not make (JSON writes -0 as 0 and a hole as null). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return Object.is(a, b);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const y = b as unknown[];
    if (a.length !== y.length) return false;
    for (let i = 0; i < a.length; i++) if (!(i in a) || !(i in y) || !sameJson(a[i], y[i])) return false;
    return true;
  }
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i] || !sameJson((a as Record<string, unknown>)[ka[i]], (b as Record<string, unknown>)[kb[i]])) return false;
  return true;
}

/** The sizes of the tables a record names: strings, shapes, and each sub-table (0 for one not made). */
export interface TableSizes { strs: number; shapes: number; subs: number[] }
/** Entries of the tables a record names, in id order: strings, shapes (their keys), and per sub-table its records
 *  one after the other with their lengths (null for none). */
export interface TableDelta { strs: string[]; shapes: string[][]; subs: ({ bytes: Uint8Array; lens: Uint32Array } | null)[] }
/** What `transcode` needs of a worker's chunk: the main tables' sizes when it was sent (`sb`, `hb`, `base`), and the
 *  worker's tentative entries past them (`ts`, `th`, `subs`); `memo` and `offs` are filled as the chunk is merged. */
export interface Tentative {
  sb: number; ts: string[]; hb: number; th: string[][]; base: number[];
  subs: ({ bytes: Uint8Array; lens: Uint32Array } | null)[];
  memo: (Int32Array | undefined)[]; offs: (Uint32Array | undefined)[];
}
/** Where each record starts, and the end, from the lengths. */
const offsets = (lens: Uint32Array): Uint32Array => {
  const o = new Uint32Array(lens.length + 1);
  for (let k = 0; k < lens.length; k++) o[k + 1] = o[k] + lens[k];
  return o;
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

  private readonly constHash = encodingHooks.constantHash;
  /** the states: their stored forms, by id */
  private states = new ExactTable(this.constHash);
  /** the sub-tables, made when first used */
  private readonly subs: ExactTable[] = [];
  // per state, by id
  private nOf = new SmallCol((n) => new Uint8Array(n), 255);
  private parentOf = new Col((n) => new Int32Array(n));
  private howOf = new SmallCol((n) => new Uint16Array(n), 65535);
  /** the number of states */
  size = 0;
  /** whether the last `intern` added a state */
  added = false;

  // ---- writing a record

  /** Lets go of every record and of the tables they name: the search that made them is over (item7-proof.md, section 8,
   *  Proposition D: another one runs beside it), and nothing is read from the store after this. */
  release(): void {
    this.strs.length = this.shapes.length = this.subs.length = this.size = 0;
    this.strIds.clear();
    this.shapeRoot.next.clear();
    this.node = this.shapeRoot;
    this.states = new ExactTable(this.constHash);
    this.nOf = new SmallCol((n) => new Uint8Array(n), 255);
    this.parentOf = new Col((n) => new Int32Array(n));
    this.howOf = new SmallCol((n) => new Uint16Array(n), 65535);
    // and of the chunks that the last state read names, which are not those of the new tables
    this.hint.fill(-1);
    this.hintChunk.fill(new Uint8Array(0));
    this.rb = new Uint8Array(0);
    this.tablesByShape.length = 0;
    this.buf = new Uint8Array(4096);
  }
  /** For tests: what the store holds more than a new one: the entries of its lists and maps and the bytes of its arrays,
   *  found by a walk of every field, so that what `release` forgets to let go of is counted too. */
  held(): number {
    const size = (x: StateStore): number => {
      const met = new Set<unknown>(), todo: unknown[] = [x];
      let n = 0;
      while (todo.length) {
        const y = todo.pop();
        if (y === null || typeof y !== "object" || met.has(y)) continue;
        met.add(y);
        if (ArrayBuffer.isView(y)) n += y.byteLength;
        else if (y instanceof Map) { n += y.size; todo.push(...y.keys(), ...y.values()); }
        else {
          if (Array.isArray(y)) n += y.length;
          for (const z of Object.values(y)) todo.push(z);
        }
      }
      return n;
    };
    const fresh = new StateStore();
    fresh.fields([...this.fieldTable.keys()]);
    return size(this) - size(fresh);
  }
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
    this.strTok(id);
  }
  /** The token of the string of id `id`. */
  private strTok(id: number): void {
    if (id < 128) this.byte(96 + id);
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
        this.shapeStart();
        for (const k of ks) if (!omitted(o[k])) this.key(k);
        this.obj(this.shapeId());
        for (const k of ks) { const y = o[k]; if (!omitted(y)) this.json(y, f); }
        return;
      }
      case "undefined": case "function": case "symbol": this.byte(0); return;
      default: throw new Error(`internal error: a state holds a ${typeof x}`);
    }
  }

  // ---- sharing (the sharing note, 3.1)

  /** The sub-table of each key of a state (its fields), given by the encoder: the key's place in its list. */
  private readonly fieldTable = new Map<string, number>();
  /** the id of each field of the state last decoded, or -1: the first candidate of `field` */
  private readonly hint = new Int32Array(SUBTABLES).fill(-1);
  // where the bytes of each hinted field are (item 11, docs/design/item11-target.md, 2.4): its chunk, its offset and its
  // length in its sub-table, read when it was decoded; a stored record never moves or changes, so they stay its bytes
  private readonly hintChunk: Uint8Array[] = new Array<Uint8Array>(SUBTABLES).fill(new Uint8Array(0));
  private readonly hintStart = new Int32Array(SUBTABLES);
  private readonly hintLen = new Int32Array(SUBTABLES);
  /** The keys a state may have, in order; the field of key `keys[i]` is stored in sub-table `i`. */
  fields(keys: readonly string[]): void {
    if (keys.length > SUBTABLES) throw new Error(`internal error: ${keys.length} fields, more than the ${SUBTABLES} sub-tables a reference byte can name`);
    keys.forEach((k, i) => this.fieldTable.set(k, i));
  }
  /** Whether buf[a .. p) equals the stored record of the hint of sub-table `t`, byte for byte: `sub.equals(hint)`,
   *  with the place and the length of the record read at its decoding. */
  private sameHint(t: number, a: number): boolean {
    const L = this.p - a;
    if (this.hintLen[t] !== L) return false;
    const c = this.hintChunk[t], o = this.hintStart[t], b = this.buf;
    for (let j = 0; j < L; j++) if (c[o + j] !== b[a + j]) return false;
    return true;
  }
  /** Where the value written next starts: give it to `share` or `field` once the value is written. */
  mark(): number { return this.p; }
  /** The value written since `mark` is the field of key `fields()[t]` of the state: it is stored once in sub-table
   *  `t` and replaced here by its id, always (the record of a state is its head and the ids of its fields). */
  field(t: number, a: number): number {
    if (!(t >= 0 && t < SUBTABLES)) throw new Error(`internal error: sub-table ${t} is not one of the ${SUBTABLES}`);
    let sub = this.subs[t];
    if (!sub) sub = this.subs[t] = new ExactTable(this.constHash);
    // most fields of a successor are those of the state expanded (the last one decoded): its field's id is tried
    // first, by comparing every byte, before the table is looked up; either way the id is that of equal bytes
    const h = this.hint[t];
    const id = h >= 0 && this.sameHint(t, a) ? h : sub.intern(this.buf, a, this.p);
    this.p = a;
    this.varint(id);
    return id;
  }
  /** The value written since `mark` (one complete value, in stored form) is a sub-record of sub-table `t`: if its
   *  bytes are more than 2, they are stored once in that sub-table and replaced here by a reference to them: its id,
   *  or -1 when the value stays as it is (`inlined` counts those). */
  share(t: number, a: number): number {
    // REF + t must stay one byte of the reference range: a larger t would wrap into another token
    if (!(t >= 0 && t < SUBTABLES)) throw new Error(`internal error: sub-table ${t} is not one of the ${SUBTABLES}`);
    if (this.p - a <= 2) { this.inlined++; return -1; }
    let sub = this.subs[t];
    if (!sub) sub = this.subs[t] = new ExactTable(this.constHash);
    const id = sub.intern(this.buf, a, this.p);
    this.p = a;
    this.byte(REF + t);
    this.varint(id);
    return id;
  }
  /** How many times `share` left a value as it is (the parallel search: such a decision depends on the ids, so a
   *  worker leaves the state to the main thread). */
  inlined = 0;

  /** The record written since `begin`, as a copy (for tests). */
  written(): Uint8Array { return this.buf.slice(0, this.p); }

  // ---- the table of states

  /** Whether the record written equals the stored record `id`, byte for byte. */
  equals(id: number): boolean { return this.states.equals(id, this.buf, 0, this.p); }
  /** The id of the record written: the stored state with the same bytes, or a new state (then `added`), whose count
   *  of opaque values is `n` and whose predecessor and successor number are `parent` and `how`. */
  intern(n: number, parent: number, how: number): number {
    const id = this.states.intern(this.buf, 0, this.p);
    this.added = this.states.added;
    if (!this.added) return id;
    this.nOf.set(id, n);
    this.parentOf.set(id, parent);
    this.howOf.set(id, how);
    this.size = id + 1;
    return id;
  }

  /** The count of opaque values of state `id` (#1 … #n). */
  count(id: number): number { return this.nOf.get(id); }
  parent(id: number): number { return this.parentOf.get(id); }
  how(id: number): number { return this.howOf.get(id); }

  // ---- reading: one reader of the tokens, for `decode` and `expand`

  private rb: Uint8Array = new Uint8Array(0);
  private rp = 0;
  /** what `head` read: the kind of the token, and its value (an integer, a string id, an array's length, a shape id,
   *  a sub-table), and for a reference its record id */
  private hk: Tok = Tok.Null;
  private hv = 0;
  private hid = 0;
  private rvarint(): number {
    let n = 0, sh = 0, b: number;
    do { b = this.rb[this.rp++]; n += (b & 127) * 2 ** sh; sh += 7; } while (b & 128);
    return n;
  }
  /** Reads the head of the token at rb[rp] (its first byte and the varint or the 8 bytes that follow), not the
   *  elements or values of an array or an object, which are the tokens after it. */
  private head(): void {
    const b = this.rb[this.rp++];
    if (b >= REF) { this.hk = Tok.Ref; this.hv = b - REF; this.hid = this.rvarint(); return; }
    if (b >= 96) { this.hk = Tok.Str; this.hv = b - 96; return; }
    if (b >= 64) { this.hk = Tok.Obj; this.hv = b - 64; return; }
    if (b >= 40) { this.hk = Tok.Arr; this.hv = b - 40; return; }
    if (b >= 8) { this.hk = Tok.Int; this.hv = b - 8; return; }
    switch (b) {
      case 0: this.hk = Tok.Null; return;
      case 1: this.hk = Tok.False; return;
      case 2: this.hk = Tok.True; return;
      case 3: { const z = this.rvarint(); this.hk = Tok.Int; this.hv = (z >>> 1) ^ -(z & 1); return; }
      case 4: {
        for (let i = 0; i < 8; i++) this.f64.setUint8(i, this.rb[this.rp++]);
        this.hk = Tok.Num; this.hv = this.f64.getFloat64(0, true);
        return;
      }
      case 5: this.hk = Tok.Str; this.hv = this.rvarint(); return;
      case 6: this.hk = Tok.Arr; this.hv = this.rvarint(); return;
      case 7: this.hk = Tok.Obj; this.hv = this.rvarint(); return;
    }
    throw new Error(`internal error: no token starts with byte ${b}`);
  }
  /** The sub-table of a reference, which must exist. */
  private sub(t: number): ExactTable {
    const s = this.subs[t];
    if (!s) throw new Error(`internal error: a reference to the empty sub-table ${t}`);
    return s;
  }

  /** The JSON value of state `id`, as fresh plain objects and arrays. */
  decode(id: number): unknown {
    this.rb = this.states.chunk(id);
    this.rp = this.states.start(id);
    return this.readRecord();
  }
  /** The JSON value of a state's record given as bytes (for tests: `written()` after the encoder). */
  decodeRecord(b: Uint8Array): unknown {
    this.rb = b;
    this.rp = 0;
    const x = this.readRecord();
    if (this.rp !== b.length) throw new Error("internal error: bytes left after a record");
    return x;
  }
  /** A state's record at rb[rp]: an object's head then the ids of its fields, or else a code (a host's state). */
  private readRecord(): unknown {
    const at = this.rp;
    this.head();
    if (this.hk !== Tok.Obj) { this.rp = at; return this.read(); }
    const o: Record<string, unknown> = {};
    this.hint.fill(-1);
    const keys = this.shapes[this.hv], ts = this.tablesOf(this.hv);
    for (let j = 0; j < keys.length; j++) {
      const k = keys[j], t = ts[j], s = this.sub(t), id = this.rvarint();
      this.hint[t] = id;
      const rb = this.rb, rp = this.rp;
      this.rb = s.chunk(id); this.rp = s.start(id);
      this.hintChunk[t] = this.rb; this.hintStart[t] = this.rp; this.hintLen[t] = s.length(id);
      const y = this.read();
      this.rb = rb; this.rp = rp;
      if (k === "__proto__") Object.defineProperty(o, k, { value: y, writable: true, enumerable: true, configurable: true });
      else o[k] = y;
    }
    return o;
  }
  /** The sub-table of each key of shape `sid`, in order. */
  private readonly tablesByShape: number[][] = [];
  private tablesOf(sid: number): number[] { return (this.tablesByShape[sid] ??= this.shapes[sid].map((k) => this.fieldOf(k))); }
  private fieldOf(k: string): number {
    const t = this.fieldTable.get(k);
    if (t === undefined) throw new Error(`internal error: a state's key '${k}' has no sub-table`);
    return t;
  }
  /** The JSON value of a code given as bytes (for tests: `written()` after `json`). */
  decodeBytes(b: Uint8Array): unknown {
    this.rb = b;
    this.rp = 0;
    const x = this.read();
    if (this.rp !== b.length) throw new Error("internal error: bytes left after a value");
    return x;
  }
  private read(): unknown {
    this.head();
    switch (this.hk) {
      case Tok.Null: return null;
      case Tok.False: return false;
      case Tok.True: return true;
      case Tok.Int: case Tok.Num: return this.hv;
      case Tok.Str: return this.strs[this.hv];
      case Tok.Arr: {
        const n = this.hv;
        const x = new Array<unknown>(n);
        for (let i = 0; i < n; i++) x[i] = this.read();
        return x;
      }
      case Tok.Obj: {
        const o: Record<string, unknown> = {};
        for (const k of this.shapes[this.hv]) {
          const y = this.read();
          // an own '__proto__' is data, as JSON.parse makes it: an assignment would call the inherited setter
          if (k === "__proto__") Object.defineProperty(o, k, { value: y, writable: true, enumerable: true, configurable: true });
          else o[k] = y;
        }
        return o;
      }
      case Tok.Ref: {
        // the value of the sub-record, read where it is stored, then back here
        const s = this.sub(this.hv), id = this.hid;
        const rb = this.rb, rp = this.rp;
        this.rb = s.chunk(id); this.rp = s.start(id);
        const x = this.read();
        this.rb = rb; this.rp = rp;
        return x;
      }
    }
  }

  /** The code (without references) of state `id`: its stored form with each reference replaced by the code of its
   *  sub-record (the sharing note, X of 4.2), for the self-check and the tests. */
  expand(id: number): Uint8Array { return this.expandFrom(this.states.chunk(id), this.states.start(id), this.states.length(id)); }
  /** The code of a state's record given as bytes (for tests: `written()` after the encoder). */
  expandRecord(b: Uint8Array): Uint8Array { return this.expandFrom(b, 0, b.length); }
  private expandFrom(b: Uint8Array, a: number, L: number): Uint8Array {
    const out: number[] = [];
    const walk = (b: Uint8Array, a: number, e: number) => {
      this.rb = b; this.rp = a;
      while (this.rp < e) {
        const i = this.rp;
        this.head();
        if (this.hk !== Tok.Ref) { for (let j = i; j < this.rp; j++) out.push(b[j]); continue; }
        // the tokens of a value follow one another (heads before their elements), so a reference is replaced in place
        const s = this.sub(this.hv), id = this.hid, back = this.rp;
        walk(s.chunk(id), s.start(id), s.start(id) + s.length(id));
        this.rb = b; this.rp = back;
      }
    };
    // a state's record: its head, then the code of each field from its sub-table
    this.rb = b; this.rp = a;
    this.head();
    if (this.hk !== Tok.Obj) walk(b, a, a + L);
    else {
      for (let j = a; j < this.rp; j++) out.push(b[j]);
      for (const k of this.shapes[this.hv]) {
        const s = this.sub(this.fieldOf(k)), id = this.rvarint(), back = this.rp;
        walk(s.chunk(id), s.start(id), s.start(id) + s.length(id));
        this.rb = b; this.rp = back;
      }
      if (this.rp !== a + L) throw new Error("internal error: bytes left after a record");
    }
    return Uint8Array.from(out);
  }

  // ---- the parallel search (docs/design/item11-parallel.md): a worker keeps a replica of the tables a record names
  // (strings, shapes, sub-tables), as the main store's were when its chunk was sent; what it interns past them is
  // tentative, sent back, and taken back before its next chunk. The main thread rewrites (`transcode`) a record that
  // names a tentative id, making the get-or-create calls the serial encoder makes, in its order.

  /** Bumped when interned entries are taken back (`rollback`): a cache of shape ids made before is stale. */
  epoch = 0;
  /** The sizes of the tables a record names. */
  sizes(): TableSizes {
    const subs = new Array<number>(SUBTABLES).fill(0);
    this.subs.forEach((s, t) => { if (s) subs[t] = s.size; });
    return { strs: this.strs.length, shapes: this.shapes.length, subs };
  }
  /** What the tables gained since `from` (sizes of this store's own tables, earlier), in id order. */
  delta(from: TableSizes): TableDelta {
    return {
      strs: this.strs.slice(from.strs),
      shapes: this.shapes.slice(from.shapes),
      subs: Array.from({ length: SUBTABLES }, (_x, t) => { const s = this.subs[t]; return s && s.size > from.subs[t] ? s.range(from.subs[t], s.size) : null; }),
    };
  }
  /** A replica: appends the main store's new entries (`delta` of its tables since the replica's sizes), in its order,
   *  so that each gets the id it has there. */
  adopt(d: TableDelta): void {
    for (const s of d.strs) { this.strIds.set(s, this.strs.length); this.strs.push(s); }
    for (const keys of d.shapes) {
      this.shapeStart();
      for (const k of keys) this.key(k);
      const nd = this.node;
      if (nd.id >= 0) throw new Error("internal error: a shape adopted twice");
      nd.id = this.shapes.length;
      this.shapes.push(keys);
    }
    d.subs.forEach((r, t) => {
      if (!r) return;
      const sub = (this.subs[t] ??= new ExactTable(this.constHash));
      for (let k = 0, o = 0; k < r.lens.length; o += r.lens[k], k++) {
        const want = sub.size, id = sub.intern(r.bytes, o, o + r.lens[k]);
        if (id !== want || !sub.added) throw new Error(`internal error: the replica of sub-table ${t} differs from the main one`);
      }
    });
  }
  private cp: TableSizes = { strs: 0, shapes: 0, subs: new Array<number>(SUBTABLES).fill(0) };
  /** A replica: what is interned from now on is tentative. */
  checkpoint(): void {
    this.cp = this.sizes();
    for (const s of this.subs) s?.checkpoint();
  }
  /** A replica: takes back every entry interned since the checkpoint. */
  rollback(): void {
    for (let i = this.cp.strs; i < this.strs.length; i++) this.strIds.delete(this.strs[i]);
    this.strs.length = this.cp.strs;
    if (this.shapes.length > this.cp.shapes) {
      for (let i = this.cp.shapes; i < this.shapes.length; i++) {
        this.shapeStart();
        for (const k of this.shapes[i]) this.key(k);
        this.node.id = -1;
      }
      this.shapes.length = this.cp.shapes;
      // a shape id may name another shape after the next `adopt`: the encoder's cache and the tables by shape are stale
      this.tablesByShape.length = Math.min(this.tablesByShape.length, this.cp.shapes);
      this.epoch++;
    }
    // a sub-table made since the checkpoint has its own checkpoint at 0: it is emptied
    for (const s of this.subs) s?.rollback();
    this.hint.fill(-1);
  }
  /** A replica: the entries interned since the checkpoint (sub-table `t`'s are its ids from the checkpoint on). */
  tentatives(): TableDelta { return this.delta(this.cp); }
  /** A replica: whether the record written names only ids below the checkpoint: its shape, and each field's id (a
   *  field's record below the checkpoint was adopted, and names only entries adopted before it). */
  writtenClean(): boolean {
    this.rb = this.buf; this.rp = 0;
    this.head();
    if (this.hk !== Tok.Obj) throw new Error("internal error: the parallel search met a record that is not an object");
    if (this.hv >= this.cp.shapes) return false;
    for (const t of this.tablesOf(this.hv)) if (this.rvarint() >= this.cp.subs[t]) return false;
    return true;
  }
  /** The bytes written since `begin`, without a copy (valid until the next write). */
  writtenView(): Uint8Array { return this.buf.subarray(0, this.p); }
  /** The stored record of state `id`, without a copy. */
  record(id: number): Uint8Array { return this.states.record(id); }
  /** As `intern`, for the record src[a .. e) as it is (its hash `h` given, or -1), instead of the record written. */
  internFrom(src: Uint8Array, a: number, e: number, h: number, n: number, parent: number, how: number): number {
    const id = this.states.intern(src, a, e, h);
    this.added = this.states.added;
    if (!this.added) return id;
    this.nOf.set(id, n);
    this.parentOf.set(id, parent);
    this.howOf.set(id, how);
    this.size = id + 1;
    return id;
  }
  /** Writes (as the record written, for `intern`) the stored form the serial encoder writes for the state whose
   *  record a worker wrote as src[a .. e): ids below the tables' sizes at the chunk's dispatch (`x`) are this store's;
   *  each id above names a tentative entry of the worker (`x`), and is replaced by the id that the get-or-create call
   *  of the serial encoder at that token gives: `str` for a string, `shape` for a shape, the worker's sub-record
   *  written out (rewritten the same way, its inner references first) then `field` or `share` for a sub-record. The
   *  calls come in the order of the tokens, which is the encoder's order (heads before their elements, a sub-record
   *  interned where it ends). A sub-record already rewritten in this chunk gets its id again from `x.memo`: the call
   *  would find it. */
  transcode(src: Uint8Array, a: number, e: number, x: Tentative): void {
    this.p = 0;
    this.rb = src; this.rp = a;
    this.head();
    if (this.hk !== Tok.Obj) throw new Error("internal error: the parallel search met a record that is not an object");
    const sid = this.hv < x.hb ? this.hv : this.shape(x.th[this.hv - x.hb]);
    this.obj(sid);
    for (const t of this.tablesOf(sid)) {
      const id = this.rvarint();
      if (id < x.base[t]) { this.varint(id); continue; }
      const k = id - x.base[t], memo = (x.memo[t] ??= new Int32Array(x.subs[t]!.lens.length).fill(-1));
      if (memo[k] >= 0) { this.varint(memo[k]); continue; }
      const back = this.rp, at = this.mark();
      this.tcRecord(x, t, k);
      memo[k] = this.field(t, at);
      this.rb = src; this.rp = back;
    }
    if (this.rp !== e) throw new Error("internal error: bytes left after a record");
  }
  /** Writes the worker's tentative record `k` of sub-table `t`, rewritten. */
  private tcRecord(x: Tentative, t: number, k: number): void {
    const r = x.subs[t]!, offs = (x.offs[t] ??= offsets(r.lens));
    const src = r.bytes, e = offs[k + 1];
    this.rb = src; this.rp = offs[k];
    while (this.rp < e) {
      const i = this.rp;
      this.head();
      switch (this.hk) {
        case Tok.Str: if (this.hv < x.sb) this.strTok(this.hv); else this.str(x.ts[this.hv - x.sb]); break;
        case Tok.Obj: this.obj(this.hv < x.hb ? this.hv : this.shape(x.th[this.hv - x.hb])); break;
        case Tok.Ref: {
          const u = this.hv, id = this.hid;
          if (id < x.base[u]) { this.byte(REF + u); this.varint(id); break; }
          const k2 = id - x.base[u], memo = (x.memo[u] ??= new Int32Array(x.subs[u]!.lens.length).fill(-1));
          if (memo[k2] >= 0) { this.byte(REF + u); this.varint(memo[k2]); break; }
          const back = this.rp, at = this.mark();
          this.tcRecord(x, u, k2);
          const got = this.share(u, at);
          if (got >= 0) memo[k2] = got;
          this.rb = src; this.rp = back;
          break;
        }
        // any other token names no id: its bytes as they are
        default: for (let j = i; j < this.rp; j++) this.byte(src[j]);
      }
    }
  }

  /** For tests: the whole store, every table in id order (the parallel search's test compares two stores). */
  dump(): { strs: readonly string[]; shapes: readonly (readonly string[])[]; states: ExactTable; subs: readonly (ExactTable | undefined)[]; n: (id: number) => number; parent: (id: number) => number; how: (id: number) => number } {
    return { strs: this.strs, shapes: this.shapes, states: this.states, subs: this.subs, n: (i) => this.count(i), parent: (i) => this.parent(i), how: (i) => this.how(i) };
  }

  /** Bytes held by the store (the table of states with its arena, the per-state arrays, the sub-tables), for
   *  measurements. */
  bytes(): number {
    let n = this.states.bytes() + this.nOf.bytes() + this.parentOf.bytes() + this.howOf.bytes();
    for (const s of this.subs) if (s) n += s.bytes();
    return n;
  }
  /** For measurements: the number of states' stored bytes, and per sub-table its records and bytes held. */
  stats(): { records: number; subs: { t: number; size: number; bytes: number }[] } {
    let records = 0;
    for (let id = 0; id < this.size; id++) records += this.states.length(id);
    return { records, subs: this.subs.flatMap((s, t) => (s ? [{ t, size: s.size, bytes: s.bytes() }] : [])) };
  }
}
