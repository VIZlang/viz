// The canonical bytes of a record and their SHA-256 (docs/design/durable-proof.md 5.6 and 6.3; decisions Q3, Q4):
// JSON with the keys of every object in sorted order, no spaces, integers only (a state has no float), in UTF-8.
import crypto from "node:crypto";

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** The texts kept (5.6, lemma CT): of a record that the store read out of a text of its own, that text, and what the record was then: every
 *  object and array in it, in order, with its keys or its length, and every other value. The text is the store's, so that keeping it takes no room
 *  while the store has the record (a snapshot held after that holds the text too); the texts of a commit that is computed are not kept, since they would be there once more beside the store's. A large value of a record is few parts (a
 *  message is one string), and a string is compared with itself at no cost, so asking whether a value is still what it was
 *  costs its parts and not its bytes. A value that was changed since has no kept text: its text is made again. A value with an
 *  accessor in it has none either (`dataOf`). */
const kept = new WeakMap<object, { text: string; parts: unknown[] }>();

function partsOf(v: unknown, out: unknown[] = []): unknown[] {
  out.push(v);
  if (Array.isArray(v)) { out.push(v.length); for (const e of v) partsOf(e, out); }
  else if (typeof v === "object" && v !== null) {
    const ks = Object.keys(v);
    out.push(ks.length);
    for (const k of ks) { out.push(k); partsOf((v as Record<string, unknown>)[k], out); }
  }
  return out;
}

/** whether the text of `v` is worth its keeping: it is long for the parts that are kept with it (a list of many small values is made anew:
 *  its parts would take as much as its text) */
function worth(v: unknown): boolean {
  let parts = 0, chars = 0;
  const weigh = (u: unknown): void => {
    parts++;
    if (typeof u === "string") chars += u.length;
    else if (Array.isArray(u)) { parts++; for (const e of u) weigh(e); }
    else if (typeof u === "object" && u !== null) for (const k of Object.keys(u)) { parts += 2; weigh((u as Record<string, unknown>)[k]); }
  };
  weigh(v);
  return chars >= 32 * parts;
}

/** the field `k` of `o` when it is data. An accessor, which may answer otherwise the next time, is not asked: no part is `undefined`, so its value is made anew */
const dataOf = (o: object, k: PropertyKey): unknown => Object.getOwnPropertyDescriptor(o, k)?.value;

/** whether `v` is what it was when `parts` were taken, from the place `at` on: the place after it, or -1 */
function still(v: unknown, parts: unknown[], at: number): number {
  if (!Object.is(v, parts[at++])) return -1;
  if (Array.isArray(v)) {
    if (v.length !== parts[at++]) return -1;
    for (let i = 0; i < v.length && at >= 0; i++) at = still(dataOf(v, i), parts, at);
  } else if (typeof v === "object" && v !== null) {
    const ks = Object.keys(v), proto = Object.getPrototypeOf(v);
    if ((proto !== Object.prototype && proto !== null) || ks.length !== parts[at++]) return -1;
    for (const k of ks) { if (at < 0 || k !== parts[at++]) return -1; at = still(dataOf(v, k), parts, at); }
  }
  return at;
}

/** the value of `text`, which `canonical` made, with that text kept (the text of anyone else must not come here: `canonical`
 *  would give it whether it is canonical or not) */
export function parsed(text: string): unknown {
  const v = JSON.parse(text) as unknown;
  if (typeof v === "object" && v !== null && worth(v)) kept.set(v, { text, parts: partsOf(v) });
  return v;
}

/** lets the texts of these records go, which nothing will ask for again: the records stay, and a text asked for all the same is made again */
export function letGo(records: Iterable<object | null>): void { for (const r of records) if (r) kept.delete(r); }

/** a piece of text of this length is handed on as it is, a shorter one with those around it */
const LONG = 1024;
/** a string is written in parts of this length at the most, so that what writes it out needs no room for it twice */
const PART = 65_536;
/** gives `put` the canonical text of `v`, piece after piece, without making it whole: a kept text is one piece. No piece ends within a
 *  character, so the bytes of the pieces are those of the whole (half a surrogate pair is escaped, as JSON.stringify does) */
function write(v: unknown, put: (piece: string) => void): void {
  let few: string[] = [];
  const flush = () => { if (few.length) { put(few.join("")); few = []; } };
  const out = (s: string) => { if (s.length >= LONG) { flush(); put(s); } else if (few.push(s) >= LONG) flush(); };
  /** a string as JSON: a long one in parts, none of which ends between the halves of a surrogate pair */
  const text = (s: string) => {
    if (s.length <= PART) { out(JSON.stringify(s)); return; }
    out('"');
    for (let at = 0; at < s.length;) {
      let end = Math.min(at + PART, s.length);
      if (end < s.length && (s.charCodeAt(end - 1) & 0xfc00) === 0xd800) end--;
      out(JSON.stringify(s.slice(at, end)).slice(1, -1));
      at = end;
    }
    out('"');
  };
  const go = (u: unknown): void => {
    if (u === null) { out("null"); return; }
    switch (typeof u) {
      case "boolean": out(u ? "true" : "false"); return;
      case "string": text(u); return;
      case "number":
        if (!Number.isSafeInteger(u)) throw new TypeError(`canonical JSON: ${u} is not a safe integer`);
        out(String(u === 0 ? 0 : u)); return; // -0 is 0
      case "object": {
        const k = kept.get(u);
        if (k && still(u, k.parts, 0) >= 0) { out(k.text); return; }
        if (Array.isArray(u)) {
          for (let i = 0; i < u.length; i++) if (!(i in u)) throw new TypeError(`canonical JSON: an array with a hole at ${i}`);
          out("[");
          for (let i = 0; i < u.length; i++) { if (i) out(","); go(u[i]); }
          out("]");
          return;
        }
        const proto = Object.getPrototypeOf(u);
        if (proto !== Object.prototype && proto !== null) throw new TypeError(`canonical JSON: an object that is not plain (${proto?.constructor?.name ?? "unknown"})`);
        let sep = "{";
        for (const f of Object.keys(u).filter((f) => (u as Record<string, unknown>)[f] !== undefined).sort()) {
          out(`${sep}${JSON.stringify(f)}:`); sep = ",";
          go((u as Record<string, unknown>)[f]);
        }
        out(sep === "{" ? "{}" : "}");
        return;
      }
      default: throw new TypeError(`canonical JSON: a value of type ${typeof u}`);
    }
  };
  go(v);
  flush();
}

/** the canonical JSON of `v`; throws on a number that is not a safe integer, and on a value that is not JSON: an
 *  array with a hole, an object that is not plain (its prototype is neither `Object.prototype` nor null: a Date, a
 *  Map, a class instance), and any other type. An object's field whose value is `undefined` is left out (an absent
 *  optional field), as JSON.stringify does. */
export function canonical(v: unknown): string {
  const pieces: string[] = [];
  write(v, (s) => { pieces.push(s); });
  return pieces.length === 1 ? pieces[0]! : pieces.join("");
}

/** the SHA-256 of the canonical bytes of `v`, in hex */
export function sha256(v: unknown): string {
  const h = crypto.createHash("sha256");
  write(v, (s) => { h.update(s, "utf8"); });
  return h.digest("hex");
}

/** The SHA-256 of the canonical bytes of `v` with `to` in the place of `from`, out of the text that is kept of `v`, which is then not written anew; null where none is kept, or
 *  where it does not have `from` exactly once */
export function sha256With(v: object, from: string, to: string): string | null {
  const k = kept.get(v), at = k && still(v, k.parts, 0) >= 0 ? k.text.indexOf(from) : -1;
  if (!k || at < 0 || k.text.indexOf(from, at + 1) >= 0) return null;
  return crypto.createHash("sha256").update(k.text.slice(0, at), "utf8").update(to, "utf8").update(k.text.slice(at + from.length), "utf8").digest("hex");
}
