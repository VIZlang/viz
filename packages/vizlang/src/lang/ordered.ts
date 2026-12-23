// Ordered values (F6): values from an infinite total order, compared and never computed with. Inside the checker,
// the interpreter and the runtime an ordered value is a string "~" followed by a decimal number in canonical form
// ("~3", "~-0.25", "~18446744073709551616"): equal values are equal strings, and `compare` orders them exactly. In
// traces and on the wire a value is a JSON number or a string of a decimal number, without "~".

/** A decimal as an integer and a power of ten: n · 10^-scale. */
interface Dec { n: bigint; scale: number }

const DECIMAL = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;

function parse(s: string): Dec {
  const t = s.startsWith("~") ? s.slice(1) : s;
  const [i, f = ""] = t.split(".");
  return { n: BigInt(i + f), scale: f.length };
}
function text(d: Dec): string {
  let { n, scale } = d;
  while (scale > 0 && n % 10n === 0n) { n /= 10n; scale--; }
  const neg = n < 0n;
  let digits = (neg ? -n : n).toString();
  if (scale > 0) {
    digits = digits.padStart(scale + 1, "0");
    digits = `${digits.slice(0, digits.length - scale)}.${digits.slice(digits.length - scale)}`;
  }
  return `~${neg ? "-" : ""}${digits}`;
}
function align(a: Dec, b: Dec): [bigint, bigint, number] {
  const s = Math.max(a.scale, b.scale);
  return [a.n * 10n ** BigInt(s - a.scale), b.n * 10n ** BigInt(s - b.scale), s];
}

/** Whether `v` is an ordered value inside the checker or the runtime: "~" and a canonical decimal. */
export function isOrdered(v: unknown): v is string {
  return typeof v === "string" && v.startsWith("~") && DECIMAL.test(v.slice(1)) && text(parse(v)) === v;
}

/** The ordered value of a trace or wire value (a finite JSON number, or a string of a decimal number), or null. */
export function ordOf(v: unknown): string | null {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    // the shortest decimal that reads back as v; exponents written out
    const s = String(v);
    if (/e/i.test(s)) {
      const [m, e] = s.split(/e/i);
      const d = parse(m.replace("+", ""));
      const k = Number(e);
      return text(k >= 0 ? { n: d.n * 10n ** BigInt(k), scale: d.scale } : { n: d.n, scale: d.scale - k });
    }
    return text(parse(s === "-0" ? "0" : s));
  }
  if (typeof v !== "string" || !DECIMAL.test(v.replace(/^-0(\.0+)?$/, "0"))) return null;
  return text(parse(v));
}

/** An ordered value as a trace or the wire writes it: a number when it reads back exactly, else a string. */
export function ordOut(v: string): number | string {
  const s = v.slice(1);
  const x = Number(s);
  return Number.isFinite(x) && ordOf(x) === v ? x : s;
}

/** The order of two ordered values: negative, 0 or positive. */
export function compare(a: string, b: string): number {
  const [x, y] = align(parse(a), parse(b));
  return x < y ? -1 : x > y ? 1 : 0;
}

/** `w` distinct values in each gap of the sorted values `present`, in order: below all, between each two neighbours,
 *  above all. With nothing present, `w` values. Together with `present` they give every order pattern that `w` new
 *  values can take against the present ones. None is in `avoid` (without the `~`), if there is a name to avoid: a gap
 *  has values without end, and the pattern is the same. */
export function gaps(present: string[], w: number, avoid: readonly string[] = []): string[][] {
  if (avoid.length) {
    const taken = new Set(avoid.map((v) => `~${v}`)), plain = gaps(present, w);
    if (!plain.flat().some((v) => taken.has(v))) return plain;
    return gaps(present, w + avoid.length).map((g) => g.filter((v) => !taken.has(v)).slice(0, w));
  }
  if (!present.length) return [Array.from({ length: w }, (_x, j) => `~${j}`)];
  const out: string[][] = [];
  const ds = present.map(parse);
  out.push(Array.from({ length: w }, (_x, j) => text({ n: ds[0].n - BigInt(w - j) * 10n ** BigInt(ds[0].scale), scale: ds[0].scale })));
  // between two neighbours: steps of (b - a) / 10^k, with 10^k > w, so that the values are exact decimals
  let k = 1;
  while (10 ** k <= w) k++;
  for (let i = 0; i + 1 < ds.length; i++) {
    const [a, b, s] = align(ds[i], ds[i + 1]);
    const scale = s + k;
    const base = a * 10n ** BigInt(k), step = b - a;
    out.push(Array.from({ length: w }, (_x, j) => text({ n: base + step * BigInt(j + 1), scale })));
  }
  const last = ds[ds.length - 1];
  out.push(Array.from({ length: w }, (_x, j) => text({ n: last.n + BigInt(j + 1) * 10n ** BigInt(last.scale), scale: last.scale })));
  return out;
}

/** The ordered values in a JSON value, sorted and without repeats. */
export function orderedIn(x: unknown, out: Set<string> = new Set()): string[] {
  const walk = (y: unknown) => {
    if (typeof y === "string") { if (y.startsWith("~")) out.add(y); }
    else if (Array.isArray(y)) y.forEach(walk);
    else if (y && typeof y === "object") Object.values(y).forEach(walk);
  };
  walk(x);
  return [...out].sort(compare);
}

/** A value as an error message shows it; never throws (a bigint, a cycle or a symbol has no JSON form) */
export function shownValue(v: unknown): string {
  try {
    const j = JSON.stringify(v);
    if (j !== undefined) return j;
  } catch { /* below */ }
  return typeof v === "bigint" ? `${v}n` : `a ${typeof v}`;
}
