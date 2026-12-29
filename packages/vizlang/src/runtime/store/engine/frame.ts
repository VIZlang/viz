// Frames (docs/design/durable-proof.md 6.3): a header (the magic number, the frame type, the length of the body, the
// instance), the SHA-256 of the header alone, the body (canonical JSON in UTF-8), and the SHA-256 of header and body.
// The header's own hash lets recovery read the length and the instance of a frame whose body is damaged (6.5).
//
//   header  magic "VIZF" (4 bytes) | type (1) | body length (4, big-endian) | instance length (2) | instance (UTF-8)
//   then    SHA-256(header) (32) | body | SHA-256(header || body) (32)
//
// The instance is empty for the frames that belong to no instance (SEG, SEAL, CLOSE, SNAP). A header with its hash
// is shorter than a sector (the instance is at most MAX_INSTANCE_BYTES bytes), and in a segment no header crosses a
// 512-byte sector boundary: an append whose header would cross one first fills the rest of the sector with the byte
// FILL (0xFF, which no frame begins with and no UTF-8 holds), so that a crash, which keeps or loses whole sectors,
// keeps a header whole or loses it whole (a header of zeros: a torn append), and never cuts it.
import crypto from "node:crypto";
import { canonical, type Json } from "../canonical.js";
import { MAX_INSTANCE_BYTES } from "../types.js";

export const MAGIC = Buffer.from("VIZF", "latin1");
/** The frame types: SEG begins each segment (durable-op6.md 4.1; the OPEN frame of 6.3 is a run's first SEG), COMMIT
 *  is one transaction, SEAL the length of a segment a fencing run read (4.2), BASE an instance in a snapshot, CLOSE a
 *  clean stop, and SNAP the first frame of a snapshot (its segment number, the store's id and the generations that
 *  fenced the store, which compaction keeps: durable-op6.md 4.1). */
export const FT = { SEG: 1, COMMIT: 2, SEAL: 3, BASE: 4, CLOSE: 5, SNAP: 6 } as const;
export type FrameType = (typeof FT)[keyof typeof FT];
const TYPES = new Set<number>(Object.values(FT));
const FIXED = 11; // magic, type, body length, instance length
const HASH = 32;
/** the sector size the layout assumes (6.3): the unit a crash keeps or loses */
export const SECTOR = 512;
/** the filler of the rest of a sector before a header that would cross its end */
export const FILL = 0xff;
const sha = (a: Uint8Array, more: Uint8Array[] = []): Buffer => { const h = crypto.createHash("sha256").update(a); for (const p of more) h.update(p); return h.digest(); };

export const encodeFrame = (type: FrameType, x: string, body: Json): Buffer => frameOf(type, x, [canonical(body)]);
/** the frame whose body is the canonical text that these pieces are together (none ends within a surrogate pair) */
export function frameOf(type: FrameType, x: string, body: string[]): Buffer {
  const xb = Buffer.from(x, "utf8"), bs = body.map((s) => Buffer.from(s, "utf8"));
  if (xb.length > MAX_INSTANCE_BYTES) throw new Error(`an instance id longer than ${MAX_INSTANCE_BYTES} bytes`);
  const head = Buffer.alloc(FIXED + xb.length);
  MAGIC.copy(head, 0); head.writeUInt8(type, 4); head.writeUInt32BE(bs.reduce((n, b) => n + b.length, 0), 5); head.writeUInt16BE(xb.length, 9); xb.copy(head, FIXED);
  return Buffer.concat([head, sha(head), ...bs, sha(head, bs)]);
}

/** the length of a frame's header with its hash */
const headLen = (frame: Uint8Array): number => FIXED + ((frame[9] << 8) | frame[10]) + HASH;

/** the bytes to append at offset `off` of a segment: the frame, after FILL up to the next sector boundary if its
 *  header would cross it there */
export function placed(off: number, frame: Buffer): Buffer {
  const rem = SECTOR - (off % SECTOR);
  if (headLen(frame) > rem) return Buffer.concat([Buffer.alloc(rem, FILL), frame]);
  return frame;
}

/** the offset of the frame in bytes that `placed` gave (after its filler) */
export const unplaced = (bytes: Uint8Array): number => { let i = 0; while (i < bytes.length && bytes[i] === FILL) i++; return i; };

export interface Frame { type: FrameType; x: string; body: Json; start: number; end: number }

/** What lies at an offset of a file:
 *  - `frame`: a whole frame whose two hashes hold;
 *  - `short`: fewer bytes than a header (with its hash), and no other length of the instance makes a header of them;
 *  - `bad-header`: the magic number, the type, the length of the instance (above MAX_INSTANCE_BYTES, which no writer
 *    writes) or the header's hash fails, or the bytes hold a whole header whose length of the instance is damaged;
 *  - `cut`: the header holds and the bytes end before the length it declares;
 *  - `bad-hash`: the header holds, the frame is whole, and its hash fails. */
export type At =
  | { kind: "frame"; f: Frame }
  | { kind: "short" }
  | { kind: "bad-header" }
  | { kind: "cut"; type: FrameType; x: string }
  | { kind: "bad-hash"; type: FrameType; x: string; end: number };

/** a run of padding at `off` (of a file that starts at offset `base` of its segment): the bytes up to the next sector
 *  boundary, all FILL, or all zero (a sector lost to a crash); the boundary, or -1 if there is none */
function padTo(b: Buffer, off: number, base: number): number {
  const c = b[off];
  if (c !== FILL && c !== 0) return -1;
  const to = Math.min(b.length, off + SECTOR - ((base + off) % SECTOR));
  for (let i = off; i < to; i++) if (b[i] !== c) return -1;
  return to;
}

/** whether the bytes at `off` hold a whole header but for its length of the instance: with another length its hash
 *  holds. A cut header lacks a part of its hash, so no length makes it hold, but for an id made to hold, within its own
 *  bytes, the hash of a header with a shorter id: a cut frame of such an id is taken for damage, and recovery stops
 *  where it could go on (it never drops the frame: the safe side; durable-proof.md 6.5). */
function lengthDamaged(b: Buffer, off: number): boolean {
  const most = Math.min(MAX_INSTANCE_BYTES, b.length - off - FIXED - HASH);
  for (let n = 0; n <= most; n++) {
    const head = Buffer.from(b.subarray(off, off + FIXED + n));
    head.writeUInt16BE(n, 9);
    if (sha(head).equals(b.subarray(off + FIXED + n, off + FIXED + n + HASH))) return true;
  }
  return false;
}

export function at(buf: Uint8Array, off: number): At {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), rem = b.length - off;
  if (rem < FIXED) return { kind: "short" };
  if (!b.subarray(off, off + 4).equals(MAGIC) || !TYPES.has(b[off + 4])) return { kind: "bad-header" };
  const blen = b.readUInt32BE(off + 5), xlen = b.readUInt16BE(off + 9), hlen = FIXED + xlen;
  if (xlen > MAX_INSTANCE_BYTES) return { kind: "bad-header" };
  if (rem < hlen + HASH) return { kind: lengthDamaged(b, off) ? "bad-header" : "short" };
  const head = b.subarray(off, off + hlen);
  if (!sha(head).equals(b.subarray(off + hlen, off + hlen + HASH))) return { kind: "bad-header" };
  const type = b[off + 4] as FrameType, x = head.subarray(FIXED).toString("utf8");
  const bodyAt = off + hlen + HASH, end = bodyAt + blen + HASH;
  if (b.length < end) return { kind: "cut", type, x };
  const body = b.subarray(bodyAt, bodyAt + blen);
  if (!sha(head, [body]).equals(b.subarray(bodyAt + blen, end))) return { kind: "bad-hash", type, x, end };
  return { kind: "frame", f: { type, x, body: JSON.parse(body.toString("utf8")) as Json, start: off, end } };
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

/** whether a whole frame begins at some offset after `from` (6.5 step 3: a valid frame after a damaged one) */
export function validAfter(buf: Uint8Array, from: number): boolean {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = b.indexOf(MAGIC, from + 1); i >= 0; i = b.indexOf(MAGIC, i + 1)) if (at(b, i).kind === "frame") return true;
  return false;
}

/** The classification of the bytes of the last frame of the log, from the end of the whole frames on, at offset
 *  `base` of its segment (6.5 step 3, OP-7). Its padding is skipped first: FILL up to the sector boundary, or zeros
 *  (that sector lost). Then:
 *  - `torn`: a torn append: all zero, padding only, fewer bytes than a header (and no other length of the instance makes a
 *    header of them: that is damage), zeros from the header to the end of its sector (the sector lost: a crash keeps or
 *    loses it whole, so zeros over a part of it are damage), the bytes after a lost sector of zeros where the header was, or a valid
 *    header and the bytes end before the length it declares;
 *  - `acked?`: possibly an acknowledged frame: the header holds, the frame is whole, and its hash fails; for a COMMIT,
 *    its instance is quarantined; `end`: the end of the frame in `tail`;
 *  - `unreadable`: a header that does not hold over bytes that are not zero, where a crash leaves none (the header's
 *    sector was kept): damage, and recovery stops. */
export type Tail = { kind: "torn"; why: string } | { kind: "acked?"; type: FrameType; x: string; end: number } | { kind: "unreadable" };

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
    case "bad-hash": return { kind: "acked?", type: a.type, x: a.x, end: a.end };
    case "bad-header": return pad === 0 ? { kind: "torn", why: "the bytes after a lost sector that held the header" } : { kind: "unreadable" };
    case "frame": return { kind: "unreadable" };
  }
}

/** Where in `tail` (as `classify` takes it, and gave `t`) an append after its first one shows; -1: nowhere. An append is made only once the one
 *  before is durable (6.4), and a crash damages none that is, so the first frame was damaged on the disk, and what was behind it may have been
 *  answered. It shows by bytes behind a whole frame, or by a header that holds where the first frame has none: a body is canonical JSON, which has no
 *  byte of a frame's type, so no part of one frame reads as the header of another */
export function laterAppend(tail: Uint8Array, t: Tail, base = 0): number {
  const b = Buffer.from(tail.buffer, tail.byteOffset, tail.byteLength);
  if (t.kind === "acked?" && t.end < b.length) return t.end;
  const first = b[0] === FILL || b[0] === 0 ? padTo(b, 0, base) : 0;
  for (let i = b.indexOf(MAGIC, 1); i >= 0; i = b.indexOf(MAGIC, i + 1)) if (i !== first && ["frame", "cut", "bad-hash"].includes(at(b, i).kind)) return i;
  return -1;
}
