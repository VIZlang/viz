// Frames (docs/design/durable-proof.md 6.3): a header (the magic number, the frame type, the length of the body, the
// instance), the SHA-256 of the header alone, the body (canonical JSON in UTF-8), and the SHA-256 of header and body.
// The header's own hash lets recovery read the length and the instance of a frame whose body is damaged (6.5).
//
//   header  magic "VIZF" (4 bytes) | type (1) | body length (4, big-endian) | instance length (2) | instance (UTF-8)
//   then    SHA-256(header) (32) | body | SHA-256(header || body) (32)
//
// The instance is empty for the frames that belong to no instance (SEG, SEAL, CLOSE, SNAP).
import crypto from "node:crypto";
import { canonical, type Json } from "../canonical.js";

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
const sha = (...parts: Uint8Array[]): Buffer => { const h = crypto.createHash("sha256"); for (const p of parts) h.update(p); return h.digest(); };

export function encodeFrame(type: FrameType, x: string, body: Json): Buffer {
  const xb = Buffer.from(x, "utf8"), bb = Buffer.from(canonical(body), "utf8");
  if (xb.length > 0xffff) throw new Error("an instance id longer than 65535 bytes");
  const head = Buffer.alloc(FIXED + xb.length);
  MAGIC.copy(head, 0); head.writeUInt8(type, 4); head.writeUInt32BE(bb.length, 5); head.writeUInt16BE(xb.length, 9); xb.copy(head, FIXED);
  return Buffer.concat([head, sha(head), bb, sha(head, bb)]);
}

export interface Frame { type: FrameType; x: string; body: Json; start: number; end: number }

/** What lies at an offset of a file:
 *  - `frame`: a whole frame whose two hashes hold;
 *  - `short`: fewer bytes than a header (with its hash);
 *  - `bad-header`: the magic number, the type or the header's hash fails;
 *  - `cut`: the header holds and the bytes end before the length it declares;
 *  - `bad-hash`: the header holds, the frame is whole, and its hash fails. */
export type At =
  | { kind: "frame"; f: Frame }
  | { kind: "short" }
  | { kind: "bad-header" }
  | { kind: "cut"; type: FrameType; x: string }
  | { kind: "bad-hash"; type: FrameType; x: string; end: number };

export function at(buf: Uint8Array, off: number): At {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), rem = b.length - off;
  if (rem < FIXED) return { kind: "short" };
  if (!b.subarray(off, off + 4).equals(MAGIC) || !TYPES.has(b[off + 4])) return { kind: "bad-header" };
  const blen = b.readUInt32BE(off + 5), xlen = b.readUInt16BE(off + 9), hlen = FIXED + xlen;
  if (rem < hlen + HASH) return { kind: "short" };
  const head = b.subarray(off, off + hlen);
  if (!sha(head).equals(b.subarray(off + hlen, off + hlen + HASH))) return { kind: "bad-header" };
  const type = b[off + 4] as FrameType, x = head.subarray(FIXED).toString("utf8");
  const bodyAt = off + hlen + HASH, end = bodyAt + blen + HASH;
  if (b.length < end) return { kind: "cut", type, x };
  const body = b.subarray(bodyAt, bodyAt + blen);
  if (!sha(head, body).equals(b.subarray(bodyAt + blen, end))) return { kind: "bad-hash", type, x, end };
  return { kind: "frame", f: { type, x, body: JSON.parse(body.toString("utf8")) as Json, start: off, end } };
}

/** the whole frames of a file from its start, up to `bad`: the offset of the first that is not one (its length if
 *  every byte is in a whole frame) */
export function scan(buf: Uint8Array): { frames: Frame[]; bad: number } {
  const frames: Frame[] = [];
  let off = 0;
  while (off < buf.length) {
    const a = at(buf, off);
    if (a.kind !== "frame") break;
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

/** The classification of the bytes of the last frame of the log, from that frame on (6.5 step 3, OP-7):
 *  - `torn`: a torn append: fewer bytes than a header, all zero, or a valid header and the bytes end before the length
 *    it declares;
 *  - `acked?`: possibly an acknowledged frame: the header holds, the frame is whole, and its hash fails; for a COMMIT,
 *    its instance is quarantined;
 *  - `unreadable`: the bytes are not all zero and the header does not hold: no instance can be named, and recovery
 *    stops. This includes a header of zeros followed by bytes that are not all zero, a case the classification of 6.5
 *    does not name; it is taken on the safe side. */
export type Tail = { kind: "torn"; why: string } | { kind: "acked?"; type: FrameType; x: string } | { kind: "unreadable" };

export function classify(tail: Uint8Array): Tail {
  if (tail.every((v) => v === 0)) return { kind: "torn", why: "all zero" };
  const a = at(tail, 0);
  switch (a.kind) {
    case "short": return { kind: "torn", why: "fewer bytes than a header" };
    case "cut": return { kind: "torn", why: "cut short of the length its header declares" };
    case "bad-hash": return { kind: "acked?", type: a.type, x: a.x };
    case "bad-header": return { kind: "unreadable" };
    case "frame": throw new Error("classify: the bytes begin with a whole frame");
  }
}
