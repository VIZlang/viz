// Frames (docs/design/durable-proof.md 6.3): a header (the magic number, the frame type, the length of the body, the
// instance), the SHA-256 of the header alone, the body (canonical JSON in UTF-8), and the SHA-256 of header and body.
// The header's own hash lets recovery read the length and the instance of a frame whose body is damaged (6.5).
//
//   header  magic "VIZ1" | type (1 byte, 1 to 9) | body length (8 hexadecimal digits) | instance (its UTF-8 in base64url) | "."
//   then    SHA-256(header) (43 characters of base64url) | body | SHA-256(header || body) (43)
//
// A frame that changes a log, or that is of a component other than the first, has the type WIDE (docs/design/log-store.md 4). Behind its instance the header has a "," and what else the frame
// is of: the number of the component, and of each log that was there before the frame, with a "," between them; or "*N" for the logs, when they are too many for a header: any of the N that were there. Its body is in
// two parts: 8 hexadecimal digits with the length of the first one, the first one (canonical JSON), and the texts of the bodies of records, one behind the other, each of which is read later by its place in the file alone.
//
// The magic number is "VIZ" and the number of the format, one character. Whatever a later format changes, this stays: its files keep the names
// `log-N.viz` and `BASE-N`, and each begins with "VIZ" and another number (the digits, then the small letters). So each version tells the files of
// another from damaged ones by their first four bytes (`formatOf`), and the engine reads no more of them, and a start writes nothing beside them.
//
// The type is the one byte of a frame below 0x20: every other byte is of a text that has no control character, whatever a
// client chose (its instances' names, the messages in a body) and whatever a hash is. So the magic number with a type after
// it is where a frame begins, and nowhere else (6.5 rests on it), and no name holds the "." that ends it.
//
// The instance is empty for the frames that belong to no instance (SEG, SEAL, CLOSE, SNAP). A header with its hash
// is shorter than a sector (399 bytes at most, and 495 of a WIDE one: the instance has at most MAX_INSTANCE_BYTES bytes), and in a segment no header crosses a
// 512-byte sector boundary: an append whose header would cross one first fills the rest of the sector with the byte
// FILL (0xFF, which no frame begins with and no UTF-8 holds), so that a crash, which keeps or loses whole sectors,
// keeps a header whole or loses it whole (a header of zeros: a torn append), and never cuts it.
import crypto from "node:crypto";
import { canonical, type Json } from "../canonical.js";
import { MAX_INSTANCE_BYTES, instanceTooLong } from "../types.js";

/** the number of this format of the files */
export const FORMAT = "1";
export const MAGIC = Buffer.from(`VIZ${FORMAT}`, "latin1");
/** The frame types: SEG begins each segment (durable-op6.md 4.1; the OPEN frame of 6.3 is a run's first SEG), COMMIT
 *  is one transaction, SEAL the length of a segment a fencing run read (4.2), BASE an instance in a snapshot, CLOSE a
 *  clean stop, and SNAP the first frame of a snapshot (its segment number, the store's id and the generations that
 *  fenced the store, which compaction keeps: durable-op6.md 4.1). WIDE is a transaction that is of a log too, or of a further component, MOVED the
 *  bodies of records that are written again, and LOG a part of a log in a snapshot (log-store.md 4). */
export const FT = { SEG: 1, COMMIT: 2, SEAL: 3, BASE: 4, CLOSE: 5, SNAP: 6, WIDE: 7, MOVED: 8, LOG: 9 } as const;
export type FrameType = (typeof FT)[keyof typeof FT];
const TYPES = new Set<number>(Object.values(FT));
const FIXED = 13; // magic, type, body length
const END = 0x2e; // ".", after the instance
const HASH = 43;
/** the longest instance, in base64url */
const NAME = Math.ceil((MAX_INSTANCE_BYTES * 4) / 3);
/** the most characters of what a WIDE frame is of, beside its instance, with the "," before it */
const WIDTH = 96;
/** the sector size the layout assumes (6.3): the unit a crash keeps or loses */
export const SECTOR = 512;
/** the filler of the rest of a sector before a header that would cross its end */
export const FILL = 0xff;
const sha = (a: Uint8Array, more: Uint8Array[] = []): Buffer => { const h = crypto.createHash("sha256").update(a); for (const p of more) h.update(p); return Buffer.from(h.digest("base64url"), "latin1"); };
const nameOf = (x: string): string => Buffer.from(x, "utf8").toString("base64url");
const instanceOf = (name: Buffer): string => Buffer.from(name.toString("latin1"), "base64url").toString("utf8");
/** the types whose body has texts behind its first part */
const TEXTS = new Set<number>([FT.WIDE, FT.MOVED]);
/** whether a byte is one of base64url */
const isName = (c: number): boolean => (c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39) || c === 0x2d || c === 0x5f;

export const encodeFrame = (type: FrameType, x: string, body: Json): Buffer => frameOf(type, x, [canonical(body)]);
/** the frame whose body is the canonical text that these pieces are together (none ends within a surrogate pair) */
export function frameOf(type: FrameType, x: string, body: string[]): Buffer {
  const bs = body.map((s) => Buffer.from(s, "utf8")), len = bs.reduce((n, b) => n + b.length, 0);
  if (len > 0xffffffff) throw new RangeError(`a body of ${len} bytes: a frame holds at most ${0xffffffff}`);
  if (instanceTooLong(x)) throw new Error(`an instance id longer than ${MAX_INSTANCE_BYTES} bytes`);
  const head = Buffer.concat([MAGIC, Buffer.from([type]), Buffer.from(`${len.toString(16).padStart(8, "0")}${nameOf(x)}.`, "latin1")]);
  return Buffer.concat([head, sha(head), ...bs, sha(head, bs)]);
}

/** A frame with texts: of the instance `x` ("": none), and of `of`, the numbers of its component and of its logs, of the `had` that there are before it. `texts`: where its first text begins, from the start of the frame */
export function wideFrame(type: typeof FT.WIDE | typeof FT.MOVED, x: string, of: number[], had: number, head: string[], texts: Buffer[]): { frame: Buffer; texts: number } {
  const all = `,${of.join(",")}`, its = all.length <= WIDTH ? all : `,${of[0] ?? 0},*${had}`;
  const one = head.map((s) => Buffer.from(s, "utf8")), n = one.reduce((a, b) => a + b.length, 0), len = 8 + n + texts.reduce((a, b) => a + b.length, 0);
  if (n > 0xffffffff || len > 0xffffffff) throw new RangeError(`a body of ${len} bytes: a frame holds at most ${0xffffffff}`);
  if (instanceTooLong(x)) throw new Error(`an instance id longer than ${MAX_INSTANCE_BYTES} bytes`);
  const h = Buffer.concat([MAGIC, Buffer.from([type]), Buffer.from(`${len.toString(16).padStart(8, "0")}${nameOf(x)}${type === FT.WIDE ? its : ""}.`, "latin1")]), bs = [Buffer.from(n.toString(16).padStart(8, "0"), "latin1"), ...one, ...texts];
  return { frame: Buffer.concat([h, sha(h), ...bs, sha(h, bs)]), texts: h.length + HASH + 8 + n };
}

/** the length of a frame's header with its hash */
const headLen = (frame: Uint8Array): number => frame.indexOf(END, FIXED) + 1 + HASH;

/** the bytes to append at offset `off` of a segment: the frame, after FILL up to the next sector boundary if its
 *  header would cross it there */
export function placed(off: number, frame: Buffer): Buffer {
  const rem = SECTOR - (off % SECTOR);
  if (headLen(frame) > rem) return Buffer.concat([Buffer.alloc(rem, FILL), frame]);
  return frame;
}

/** the offset of the frame in bytes that `placed` gave (after its filler) */
export const unplaced = (bytes: Uint8Array): number => { let i = 0; while (i < bytes.length && bytes[i] === FILL) i++; return i; };

/** `of`: of a WIDE frame, the numbers of its component and of its logs; `texts`: where its first text begins */
export interface Frame { type: FrameType; x: string; body: Json; start: number; end: number; of?: Of; texts?: number }
/** `logs`: of a header with "*N" the numbers below N. null: "*" alone, as a build before the release of 0.2.0 wrote it */
export interface Of { component: number; logs: number[] | null }

/** What lies at an offset of a file:
 *  - `frame`: a whole frame whose two hashes hold;
 *  - `short`: the bytes end within a header (with its hash), and what is there of it is as a writer writes it;
 *  - `bad-header`: the magic number, the type, the length of the body, the instance (another character than base64url
 *    has, no end, or longer than MAX_INSTANCE_BYTES bytes are, which no writer writes) or the header's hash fails;
 *  - `cut`: the header holds and the bytes end before the length it declares;
 *  - `bad-hash`: the header holds, the frame is whole, and its hash fails. */
export type At =
  | { kind: "frame"; f: Frame }
  | { kind: "short" }
  | { kind: "bad-header" }
  | { kind: "cut"; type: FrameType; x: string }
  | { kind: "bad-hash"; type: FrameType; x: string; end: number; of?: Of };

/** The number of the format of a log or a snapshot, when it is another than this one; null: this one's, or damaged. A file of this format whose number alone is
 *  damaged is told by its first header, which holds with the right one */
export function formatOf(file: Uint8Array): string | null {
  const b = Buffer.from(file.buffer, file.byteOffset, file.byteLength), its = b.subarray(0, 4).toString("latin1");
  if (its.length < 4 || !its.startsWith("VIZ") || its[3] === FORMAT || !/[0-9A-Za-z]/.test(its[3]!)) return null;
  const a = at(Buffer.concat([MAGIC, b.subarray(4, FIXED + NAME + WIDTH + 1 + HASH)]), 0);
  return a.kind === "short" || a.kind === "bad-header" ? its[3]! : null;
}

/** a run of padding at `off` (of a file that starts at offset `base` of its segment): the bytes up to the next sector
 *  boundary, all FILL, or all zero (a sector lost to a crash); the boundary, or -1 if there is none */
function padTo(b: Buffer, off: number, base: number): number {
  const c = b[off];
  if (c !== FILL && c !== 0) return -1;
  const to = Math.min(b.length, off + SECTOR - ((base + off) % SECTOR));
  for (let i = off; i < to; i++) if (b[i] !== c) return -1;
  return to;
}

export function at(buf: Uint8Array, off: number): At {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), rem = b.length - off;
  if (rem < FIXED) return { kind: "short" };
  if (!b.subarray(off, off + 4).equals(MAGIC) || !TYPES.has(b[off + 4])) return { kind: "bad-header" };
  const digits = b.subarray(off + 5, off + FIXED).toString("latin1");
  if (!/^[0-9a-f]{8}$/.test(digits)) return { kind: "bad-header" };
  let n = off + FIXED;
  while (n < b.length && n - off - FIXED <= NAME && isName(b[n])) n++;
  if (n - off - FIXED > NAME) return { kind: "bad-header" };
  const name = n;
  if (b[off + 4] === FT.WIDE) { while (n < b.length && n - name <= WIDTH && isOf(b[n]!)) n++; if (n - name > WIDTH) return { kind: "bad-header" }; }
  if (n === b.length) return { kind: "short" };
  if (b[n] !== END) return { kind: "bad-header" };
  const hlen = n + 1 - off, head = b.subarray(off, off + hlen), its = b.subarray(off + hlen, off + hlen + HASH);
  if (!sha(head).subarray(0, its.length).equals(its)) return { kind: "bad-header" };
  if (its.length < HASH) return { kind: "short" };
  const type = b[off + 4] as FrameType, x = instanceOf(head.subarray(FIXED, name - off)), blen = parseInt(digits, 16), of = ofOf(head.subarray(name - off, hlen - 1));
  // (a header whose hash holds is as its writer wrote it)
  if (type === FT.WIDE && !of) return { kind: "bad-header" };
  const bodyAt = off + hlen + HASH, end = bodyAt + blen + HASH;
  if (b.length < end) return { kind: "cut", type, x };
  const body = b.subarray(bodyAt, bodyAt + blen);
  if (!sha(head, [body]).equals(b.subarray(bodyAt + blen, end))) return { kind: "bad-hash", type, x, end, ...(of && { of }) };
  if (!TEXTS.has(type)) return { kind: "frame", f: { type, x, body: JSON.parse(body.toString("utf8")) as Json, start: off, end } };
  const first = parseInt(body.subarray(0, 8).toString("latin1"), 16);
  return { kind: "frame", f: { type, x, body: JSON.parse(body.subarray(8, 8 + first).toString("utf8")) as Json, start: off, end, ...(of && { of }), texts: bodyAt + 8 + first } };
}
/** whether a byte is one of what a WIDE frame is of */
const isOf = (c: number): boolean => c === 0x2c || c === 0x2a || (c >= 0x30 && c <= 0x39);
function ofOf(b: Buffer): Of | null {
  const m = /^,(\d+)(?:((?:,\d+)*)|,\*(\d*))$/.exec(b.toString("latin1"));
  return m && { component: Number(m[1]), logs: m[2] !== undefined ? m[2].split(",").slice(1).map(Number) : m[3] ? Array.from({ length: Number(m[3]) }, (_, i) => i) : null };
}

/** the whole frames of a file from its start, up to `bad`: the end of the last (its length if every byte is in a
 *  whole frame). Padding before a frame is taken only where `placed` puts it: up to a sector boundary, and only if the
 *  frame's header would not have fit before it. */
export function scan(buf: Uint8Array): { frames: Frame[]; bad: number } {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), frames: Frame[] = [];
  let off = 0;
  while (off < b.length) {
    let p = off;
    if (b[off] === FILL || b[off] === 0) {
      p = padTo(b, off, 0);
      if (p < 0 || p >= b.length) break;
    }
    const a = at(b, p);
    if (a.kind !== "frame" || (p > off && headLen(b.subarray(p)) <= p - off)) break;
    frames.push(a.f); off = a.f.end;
  }
  return { frames, bad: off };
}

/** Where, in the bytes of a first append that is not whole (`b`, at offset `base` of its segment), those of a later one begin: behind the
 *  length that the first one's header declares, if that holds: what is within it is its own, whatever it is (the end of `b` when the frame goes
 *  beyond it). Behind a filler in which that header would have had room, it is a later one itself. -1: the first header is lost */
function behind(b: Buffer, base: number): number {
  const p = b[0] === FILL || b[0] === 0 ? padTo(b, 0, base) : 0;
  if (p < 0 || p >= b.length) return -1;
  const a = at(b, p);
  // (one that is cut says how long it is once its name has its end)
  const rest = b.subarray(p), H = a.kind !== "bad-header" && rest.indexOf(END, FIXED) >= 0 ? headLen(rest) : Infinity;
  if (p > 0 && H <= p) return p;
  if (a.kind === "short" || a.kind === "bad-header") return -1;
  return a.kind === "frame" ? a.f.end : a.kind === "bad-hash" ? a.end : b.length;
}
/** where a header that holds is, from `from` on, and what is there (6.5: the magic number and a type are nowhere but where a frame begins) */
function* headers(b: Buffer, from: number): Generator<{ i: number; a: At }> {
  for (let i = b.indexOf(MAGIC, from); i >= 0; i = b.indexOf(MAGIC, i + 1)) { const a = at(b, i); if (a.kind !== "short" && a.kind !== "bad-header") yield { i, a }; }
}

/** whether a whole frame of a later append is behind the one at `from`, which is not whole (6.5 step 3: a valid frame after a damaged one) */
export function validAfter(buf: Uint8Array, from: number): boolean {
  const b = Buffer.from(buf.buffer, buf.byteOffset + from, buf.byteLength - from), own = behind(b, from);
  for (const { a } of headers(b, own < 0 ? 1 : own)) if (a.kind === "frame") return true;
  return false;
}

/** The classification of the bytes of the last frame of the log, from the end of the whole frames on, at offset
 *  `base` of its segment (6.5 step 3, OP-7). Its padding is skipped first: FILL up to the sector boundary, or zeros
 *  (that sector lost). Then:
 *  - `torn`: a torn append: all zero, padding only, the beginning of a header, zeros from the header to the end of its sector (the sector lost: a crash keeps or
 *    loses it whole, so zeros over a part of it are damage), the bytes after a lost sector of zeros where the header was, or a valid
 *    header and the bytes end before the length it declares;
 *  - `acked?`: possibly an acknowledged frame: the header holds, the frame is whole, and its hash fails; for a COMMIT,
 *    its instance is quarantined, and for a WIDE one its logs too (`of`); `end`: the end of the frame in `tail`;
 *  - `unreadable`: a header that does not hold over bytes that are not zero, where a crash leaves none (the header's
 *    sector was kept): damage, and recovery stops. */
export type Tail = { kind: "torn"; why: string } | { kind: "acked?"; type: FrameType; x: string; end: number; of?: Of } | { kind: "unreadable" };

export function classify(tail: Uint8Array, base = 0): Tail {
  const b = Buffer.from(tail.buffer, tail.byteOffset, tail.byteLength);
  if (b.every((v) => v === 0)) return { kind: "torn", why: "all zero" };
  let p = 0;
  const pad = b[0] === FILL || b[0] === 0 ? b[0] : -1;
  if (pad >= 0) {
    p = padTo(b, 0, base);
    if (p < 0) return { kind: "unreadable" };
    if (p >= b.length) return { kind: "torn", why: "padding only" };
  }
  if (b[p] === 0 && padTo(b, p, base) > 0) return { kind: "torn", why: "a header of zeros (its sector lost)" };
  const a = at(b, p);
  switch (a.kind) {
    case "short": return { kind: "torn", why: "fewer bytes than a header" };
    case "cut": return { kind: "torn", why: "cut short of the length its header declares" };
    case "bad-hash": return { kind: "acked?", type: a.type, x: a.x, end: a.end, ...(a.of && { of: a.of }) };
    case "bad-header": return pad === 0 ? { kind: "torn", why: "the bytes after a lost sector that held the header" } : { kind: "unreadable" };
    case "frame": return { kind: "unreadable" };
  }
}

/** Where in `tail` (as `classify` takes it) an append after its first one shows; -1: nowhere. An append is made only once the one
 *  before is durable (6.4), and a crash damages none that is, so the first frame was damaged on the disk, and what was behind it may have been
 *  answered. It shows by any byte behind the length that a header declares, or, where the first one is lost, by a mark: the magic number and a type
 *  (6.5, Lemma MK), whatever is left of what followed it. But where a filler ends, a mark is the first append's own, cut within its header */
export function laterAppend(tail: Uint8Array, base = 0): number {
  const b = Buffer.from(tail.buffer, tail.byteOffset, tail.byteLength), own = behind(b, base);
  if (own >= 0) return own < b.length ? own : -1;
  const its = b[0] === FILL || b[0] === 0 ? padTo(b, 0, base) : 0;
  for (let i = b.indexOf(MAGIC, 1); i >= 0; i = b.indexOf(MAGIC, i + 1)) if (i !== its && TYPES.has(b[i + 4])) return i;
  return -1;
}
