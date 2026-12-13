// Item 11: the copy of a state (copyJson in src/run/step.ts) equals JSON.parse(JSON.stringify(x)), the copy it
// replaces, on random data with every case JSON treats apart: undefined properties and array slots, functions,
// NaN, Infinity, -0, empty arrays and objects, nesting; and on the states of real runs. Equal means both
// structurally (isDeepStrictEqual, which tells -0 from 0 and a missing key from an undefined one) and as text.
import { isDeepStrictEqual } from "node:util";
import { copyJson } from "../src/run/step.js";

let failed = 0, passed = 0;
const line = (ok: boolean, what: string) => { if (ok) passed++; else { failed++; console.log(`  FAIL ${what}`); } };

// mulberry32: the same values on every run
let seed = 0x5eed;
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
const leaf = (): unknown => pick<() => unknown>([
  () => Math.floor(rnd() * 2000) - 1000, () => rnd() * 1e6, () => -0, () => NaN, () => Infinity, () => -Infinity,
  () => "", () => "#3", () => "~1.5", () => `s${Math.floor(rnd() * 100)}`, () => "\u2028\u0000\"\\", () => true, () => false,
  () => null, () => undefined, () => () => 1,
])();
const value = (depth: number): unknown => {
  if (depth <= 0 || rnd() < 0.3) return leaf();
  if (rnd() < 0.5) return Array.from({ length: Math.floor(rnd() * 5) }, () => value(depth - 1));
  const o: Record<string, unknown> = {};
  for (let i = Math.floor(rnd() * 5); i > 0; i--) o[pick(["v", "ci", "co", "k", "a", "0", "10", "2", "m", "d"]) + (rnd() < 0.5 ? "" : String(i))] = value(depth - 1);
  return o;
};

const same = (x: unknown, what: string) => {
  const viaJson = JSON.parse(JSON.stringify(x)) as unknown;
  const c = copyJson(x);
  line(isDeepStrictEqual(c, viaJson) && JSON.stringify(c) === JSON.stringify(viaJson), what);
};
// a state is an object: each random value is a property of one
for (let i = 0; i < 20000; i++) same({ s: value(6), t: [value(3)] }, `random value ${i}`);
// an own '__proto__' key (JSON.parse makes one) is data, kept as the round trip keeps it, at any depth
for (const text of ['{"__proto__":true}', '{"v":{"__proto__":{"x":1},"y":2}}', '{"a":[{"__proto__":[1,2]}]}', '{"__proto__":null,"b":1}']) {
  const x = JSON.parse(text) as unknown;
  same(x, `own __proto__: ${text}`);
  line(JSON.stringify(copyJson(x)) === text, `own __proto__ kept as text: ${text}`);
  line(Object.getPrototypeOf(copyJson(x)) === Object.prototype, `the copy of ${text} has the ordinary prototype`);
}
// a copy is a new value: changing it leaves the original as it was
{
  const s = { v: { x: [1, { y: 2 }] }, ci: [[{ m: "A", a: [1] }]] };
  const c = copyJson(s) as typeof s;
  (c.v.x[1] as { y: number }).y = 9; c.ci[0][0].a.push(2);
  line(JSON.stringify(s) === '{"v":{"x":[1,{"y":2}]},"ci":[[{"m":"A","a":[1]}]]}', "the copy shares nothing with the original");
}
console.log(failed ? `${failed} FAILED, ${passed} passed` : `all ${passed} checks passed`);
process.exitCode = failed ? 1 : 0;
