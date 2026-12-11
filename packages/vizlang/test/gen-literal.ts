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
let seed = 7;
const rnd = (k: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
const pool = ["<", ">", "/", "\u2028", "\u2029", "\\", "\"", "a", " ", "\n", "é", "😀", "u", "0"];
for (let i = 0; i < 2000; i++) {
  let s = "";
  const len = rnd(12);
  for (let j = 0; j < len; j++) s += pool[rnd(pool.length)];
  same(s, `sample ${i}`);
  same({ [s]: [s, { s }] }, `sample ${i} as a key`);
}
console.log(`gen literals: ${n} values read back the same, none with a raw unsafe character`);
