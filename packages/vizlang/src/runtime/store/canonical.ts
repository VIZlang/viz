// The canonical bytes of a record and their SHA-256 (docs/design/durable-proof.md 5.6 and 6.3; decisions Q3, Q4):
// JSON with the keys of every object in sorted order, no spaces, integers only (a state has no float), in UTF-8.
import crypto from "node:crypto";

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** the canonical JSON of `v`; throws on a number that is not a safe integer, and on a value that is not JSON */
export function canonical(v: unknown): string {
  if (v === null) return "null";
  switch (typeof v) {
    case "boolean": return v ? "true" : "false";
    case "string": return JSON.stringify(v);
    case "number":
      if (!Number.isSafeInteger(v)) throw new TypeError(`canonical JSON: ${v} is not a safe integer`);
      return String(v === 0 ? 0 : v); // -0 is 0
    case "object":
      if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
      return `{${Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort()
        .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
    default: throw new TypeError(`canonical JSON: a value of type ${typeof v}`);
  }
}

/** the SHA-256 of the canonical bytes of `v`, in hex */
export const sha256 = (v: unknown): string => crypto.createHash("sha256").update(canonical(v), "utf8").digest("hex");
