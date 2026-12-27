// The canonical bytes of a record and their SHA-256 (docs/design/durable-proof.md 5.6 and 6.3; decisions Q3, Q4):
// JSON with the keys of every object in sorted order, no spaces, integers only (a state has no float), in UTF-8.
import crypto from "node:crypto";

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** The texts kept (5.6, lemma CT): of a value whose canonical text was made or read, that text, and what the value was then: every
 *  object and array in it, in order, with its keys or its length, and every other value. A large value of a record is few parts (a
 *  message is one string), and a string is compared with itself at no cost, so asking whether a value is still what it was
 *  costs its parts and not its bytes. A value that was changed since has no kept text: its text is made again. */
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

/** whether `v` is what it was when `parts` were taken, from the place `at` on: the place after it, or -1 */
function still(v: unknown, parts: unknown[], at: number): number {
  if (!Object.is(v, parts[at++])) return -1;
  if (Array.isArray(v)) {
    if (v.length !== parts[at++]) return -1;
    for (let i = 0; i < v.length && at >= 0; i++) at = still(v[i], parts, at);
  } else if (typeof v === "object" && v !== null) {
    const ks = Object.keys(v), proto = Object.getPrototypeOf(v);
    if ((proto !== Object.prototype && proto !== null) || ks.length !== parts[at++]) return -1;
    for (const k of ks) { if (at < 0 || k !== parts[at++]) return -1; at = still((v as Record<string, unknown>)[k], parts, at); }
  }
  return at;
}

/** makes the canonical text of `v` and keeps it: `canonical` gives it, for `v` alone or within another value, while `v` is not changed */
export function keep<T>(v: T): T {
  if (typeof v === "object" && v !== null) kept.set(v, { text: canonical(v), parts: partsOf(v) });
  return v;
}

/** the value of `text`, which `canonical` made, with that text kept (the text of anyone else must not come here: `canonical`
 *  would give it whether it is canonical or not) */
export function parsed(text: string): unknown {
  const v = JSON.parse(text) as unknown;
  if (typeof v === "object" && v !== null) kept.set(v, { text, parts: partsOf(v) });
  return v;
}

/** the canonical JSON of `v`; throws on a number that is not a safe integer, and on a value that is not JSON: an
 *  array with a hole, an object that is not plain (its prototype is neither `Object.prototype` nor null: a Date, a
 *  Map, a class instance), and any other type. An object's field whose value is `undefined` is left out (an absent
 *  optional field), as JSON.stringify does. */
export function canonical(v: unknown): string {
  if (v === null) return "null";
  switch (typeof v) {
    case "boolean": return v ? "true" : "false";
    case "string": return JSON.stringify(v);
    case "number":
      if (!Number.isSafeInteger(v)) throw new TypeError(`canonical JSON: ${v} is not a safe integer`);
      return String(v === 0 ? 0 : v); // -0 is 0
    case "object": {
      const k = kept.get(v);
      if (k && still(v, k.parts, 0) >= 0) return k.text;
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) if (!(i in v)) throw new TypeError(`canonical JSON: an array with a hole at ${i}`);
        return `[${v.map(canonical).join(",")}]`;
      }
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new TypeError(`canonical JSON: an object that is not plain (${proto?.constructor?.name ?? "unknown"})`);
      return `{${Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort()
        .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
    }
    default: throw new TypeError(`canonical JSON: a value of type ${typeof v}`);
  }
}

/** the SHA-256 of the canonical bytes of `v`, in hex */
export const sha256 = (v: unknown): string => crypto.createHash("sha256").update(canonical(v), "utf8").digest("hex");
