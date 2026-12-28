// The messages of a queue that may be taken out of order (`newTexts` of src/run/step.ts), against the plain rule: for test/share.ts and for the
// sweep of a broker's rules (test/differential/sweep-broker.ts).
import { type Msg, NEW_TEXTS_PAIRWISE, apart, newTexts } from "../src/run/step.js";

// item 11 (docs/design/item11-target.md, 2.2): `newTexts` lists the indexes a set of the texts seen so far lists, on
// random queues of messages built as the semantics builds them and as a host's component may fill them: the same
// names and values often (so that texts repeat), keys in other orders, undefined and missing keys, -0, NaN,
// infinities, nested arrays and objects, a Date, a toJSON. Short queues take the comparison pair by pair; queues
// about the bound `NEW_TEXTS_PAIRWISE` (both sides of it) and longer ones the set of texts.
export function textsOfQueues(count: number): { queues: number; longQueues: number; wrong: number; firstWrong: string; wrongApart: number } {
  let seed = 0x7e475;
  const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
  const vals: unknown[] = ["#1", "#2", "x", "", 0, -0, 1, 2.5, true, false, null, undefined, NaN, Infinity, [1], [], { a: 1 }, new Date(0), { toJSON: () => "#1" }];
  const arg = () => (rnd() < 0.8 ? pick(vals.slice(0, 11)) : pick(vals));
  const msg = (): Msg => {
    const m: Record<string, unknown> = {};
    const keys = rnd() < 0.85 ? ["m", "a", "d", "id"] : pick([["a", "m", "d", "id"], ["m", "id", "a", "d"], ["m", "a"], ["id", "m", "a"]]);
    for (const k of keys) {
      if (k === "m") m.m = pick(["A", "B"]);
      else if (k === "a") m.a = Array.from({ length: Math.floor(rnd() * 3) }, arg);
      else if (k === "d") { if (rnd() < 0.3) m.d = 1; else if (rnd() < 0.1) m.d = undefined; }
      else if (rnd() < 0.3) m.id = pick([1, 2, -0, 0]); else if (rnd() < 0.05) m.id = undefined;
    }
    return m as unknown as Msg;
  };
  let queues = 0, wrong = 0, wrongApart = 0, firstWrong = "";
  const B = NEW_TEXTS_PAIRWISE, lengths = [B - 1, B, B + 1, B + 2, 2 * B];
  let longQueues = 0;
  for (let i = 0; i < count; i++) {
    const long = i >= 20000;
    const qu = Array.from({ length: long ? lengths[i % lengths.length] : Math.floor(rnd() * 6) }, msg);
    if (qu.length > B) longQueues++;
    const want: number[] = [];
    if (qu.length) {
      const seen = new Set([JSON.stringify(qu[0])]);
      for (let k = 1; k < qu.length; k++) { const t = JSON.stringify(qu[k]); if (!seen.has(t)) { seen.add(t); want.push(k); } }
    }
    const got: number[] = [];
    newTexts(qu, (k) => got.push(k));
    queues++;
    // `apart`, of a queue in order: an index left out is one whose take leaves the queue that the take before it leaves, and no other is
    // left out; with `head`, index 1 is there too
    const texts = qu.map((m) => JSON.stringify(m)), left = (k: number) => JSON.stringify(texts.filter((_t, j) => j !== k));
    const all = texts.map((_t, k) => k).slice(1), one: number[] = [], two: number[] = [];
    apart(qu, false, (k) => one.push(k));
    apart(qu, true, (k) => two.push(k));
    if (JSON.stringify(one) !== JSON.stringify(all.filter((k) => left(k) !== left(k - 1))) || JSON.stringify(two) !== JSON.stringify(all.filter((k) => k === 1 || left(k) !== left(k - 1)))) wrongApart++;
    if (JSON.stringify(got) !== JSON.stringify(want)) { wrong++; firstWrong ||= `${JSON.stringify(qu)}: ${JSON.stringify(got)} for ${JSON.stringify(want)}`; }
  }
  return { queues, longQueues, wrong, firstWrong, wrongApart };
}
