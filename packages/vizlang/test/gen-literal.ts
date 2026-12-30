// The generator writes values into the generated code through `js`: JSON with `<`, `>`, U+2028 and U+2029
// escaped. This checks that the literal it writes, read back as JavaScript, is the same value, and that none of
// those characters is left raw.
import assert from "node:assert/strict";
import { js } from "../src/gen/ts.js";

const RAW = /[<>\u2028\u2029]/;
const read = (code: string): unknown => new Function(`return (${code});`)();
let n = 0;
const same = (v: unknown, what: string) => {
  const code = js(v);
  assert.ok(!RAW.test(code), `${what}: a raw unsafe character in ${code}`);
  assert.deepEqual(read(code), v, `${what}: ${code} does not read back as the value`);
  n++;
};

// fixed cases
for (const s of ["", "a", "</script>", "<!--", "a/b", "1 > 0", "\u2028", "\u2029", "x\u2028y\u2029z", "\"quote\"", "back\\slash",
  "tab\tnew\nline", "\u0000", "é ü 漢字 😀", "line 12", "2027-01-31"]) same(s, JSON.stringify(s));
same({ name: "</script>", type: { k: "enum", values: ["<a>", "b/c"] } }, "a nested object");
same([1, -2, 0, 1e21, true, false, null, "<", [">", ["/"]]], "an array");
same({ "<key>": "v", "a/b": { "\u2028": 1 } }, "unsafe keys");

// a deterministic sample of strings over a pool rich in the escaped characters
// (`Math.imul`: the product is past 2^53, where a number is rounded, and the rounded generator soon repeats some 10,000 values for ever)
// (the low bits of such a generator repeat soon: they are left out)
let seed = 7;
const rnd = (k: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % k; };
const pool = ["<", ">", "/", "\u2028", "\u2029", "\\", "\"", "a", " ", "\n", "é", "😀", "u", "0"];
const STRINGS = 2000, seen = new Set<string>();
let draws = 0;
while (seen.size < STRINGS) {
  assert.ok(++draws <= 4 * STRINGS, `${draws - 1} draws gave ${seen.size} different strings`);
  let s = "";
  const len = rnd(12);
  for (let j = 0; j < len; j++) s += pool[rnd(pool.length)];
  if (seen.has(s)) continue;
  seen.add(s);
  same(s, `sample ${draws}`);
  same({ [s]: [s, { s }] }, `sample ${draws} as a key`);
}
console.log(`gen literals: ${n} values read back the same (${seen.size} different strings of ${draws} drawn, each also as a key), none with a raw unsafe character`);
