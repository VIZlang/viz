// Item 11, second part (docs/design/item11-encoding.md, sections 4 and 5): the byte code of the states of the search
// (src/check/encode.ts; with time, of their discrete parts, docs/design/item11-timed.md) and the encoder of a state (`stateEncoder`, next to `canonical` in
// src/check/keyed.ts). Notation of the note: K(s) the canonical key, J(s) = JSON.parse(K(s)), T the code of a JSON
// value (`json`), E(s) the encoder's bytes, D the decoder. Checked, on random data with every case JSON treats apart
// (-0, NaN, infinities, undefined properties and slots, functions, integer-like keys, '__proto__', long and
// non-ASCII strings, lone surrogates, integers at 31, 32, 2^31 and 2^53, fractions) and on the states of the corpus
// runs, as found and perturbed:
//   - T writes any value as its JSON round trip: T(x) = T(JSON.parse(JSON.stringify(x)));
//   - D inverts T: D(T(y)) is deep-equal to y, with the same key order, prototypes and text;
//   - E(s) = T(J(s)), JSON.stringify(D(E(s))) = K(s), D(E(s)) deep-equal to J(s), and the count of values E returns
//     is the number of values canonical renames; canonical(D(E(s))).values is #1 … #n (lemma 4.5);
//   - for pairs: T(y1) = T(y2) ⇔ the texts are equal, and S(s1) = S(s2) ⇔ K(s1) = K(s2);
//   - the shared sub-records (docs/design/item11-sharing.md): the record written, S(s), expands to E(s) (X of its
//     4.2) and decodes to J(s); interned in the store, the same id exactly when the same key (a new id, the next
//     one, exactly when a new key), decode(id) is J(s) with the same key order, expand(id) is T(J(s)), and the
//     state written again equals its record; with the hash as it is and with every hash equal.
// Seeded: the same values on every run.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { ExactTable, StateStore, encodingHooks } from "../src/check/encode.js";
import { eachMutant } from "./mutant.js";
import { canonical, exploreKeyed, opaqueName, opaqueNamesCached, stateEncoder } from "../src/check/keyed.js";
import { copyJson, State } from "../src/run/step.js";
import { parse } from "../src/lang/parser.js";
import { buildModel, newForms } from "../src/lang/typecheck.js";
import { ComponentImpl, DslComponent } from "../src/check/impl.js";
import { explore } from "../src/check/explore.js";

let failed = 0, passed = 0;
const line = (ok: boolean, what: string) => { if (ok) passed++; else { failed++; if (failed <= 30) console.log(`  FAIL ${what}`); } };

// mulberry32: the same values on every run
let seed = 0x11e2c;
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];

const NUMBERS = [0, -0, 1, 31, 32, -1, -31, -32, 127, 128, 2 ** 31 - 1, 2 ** 31, -(2 ** 31), -(2 ** 31) - 1, 2 ** 32, 2 ** 53, -(2 ** 53), 2 ** 53 + 2,
  0.5, -0.25, 1 / 3, 1e21, 1e-7, 5e-324, Number.MAX_VALUE, NaN, Infinity, -Infinity];
const STRINGS = ["", "#1", "#3", "#?", "~0", "~1.5", "a", "__proto__", "é", "日本語", "\u{1F600}", "\ud800", " \u0000\"\\", "x".repeat(300), "ü".repeat(70)];
const KEYS = ["v", "ci", "k", "a", "m", "0", "10", "2", "4294967294", "4294967295", "-1", "01", "1.5", "__proto__", "a b", "é", ""];
const leaf = (): unknown => pick<() => unknown>([
  () => pick(NUMBERS), () => Math.floor(rnd() * 2000) - 1000, () => rnd() * 1e6, () => Math.floor(rnd() * 2 ** 40),
  () => pick(STRINGS), () => `s${Math.floor(rnd() * 300)}`, () => true, () => false, () => null, () => undefined, () => () => 1,
])();
const value = (depth: number): unknown => {
  if (depth <= 0 || rnd() < 0.3) return leaf();
  if (rnd() < 0.5) {
    const a = Array.from({ length: Math.floor(rnd() * (rnd() < 0.1 ? 40 : 5)) }, () => value(depth - 1));
    return a;
  }
  const o: Record<string, unknown> = {};
  for (let i = Math.floor(rnd() * 6); i > 0; i--) {
    const k = pick(KEYS);
    // an own '__proto__' is data, as JSON.parse makes it
    Object.defineProperty(o, k, { value: value(depth - 1), writable: true, enumerable: true, configurable: true });
  }
  return o;
};

/** The same keys in the same order, at every depth (isDeepStrictEqual ignores the order). */
const sameOrder = (x: unknown, y: unknown): boolean => {
  if (Array.isArray(x)) return Array.isArray(y) && x.length === y.length && x.every((e, i) => sameOrder(e, y[i]));
  if (x && typeof x === "object") {
    if (!y || typeof y !== "object" || Array.isArray(y)) return false;
    const a = Object.keys(x), b = Object.keys(y);
    return a.length === b.length && a.every((k, i) => k === b[i] && sameOrder((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k]));
  }
  return true;
};
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const T = (st: StateStore, x: unknown): Uint8Array => { st.begin(); st.json(x); return st.written(); };
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---- T and D on random JSON values
{
  const st = new StateStore();
  for (let i = 0; i < 20000; i++) {
    const x = rnd() < 0.2 ? leaf() : value(6);
    const t = JSON.stringify(x);
    if (t === undefined) continue;
    const y = JSON.parse(t) as unknown;
    const ty = T(st, y);
    line(eq(T(st, x), ty), `random value ${i}: T(x) = T(JSON.parse(JSON.stringify(x))): ${t.slice(0, 200)}`);
    const d = st.decodeBytes(ty);
    line(JSON.stringify(d) === t && isDeepStrictEqual(d, y) && sameOrder(d, y), `random value ${i}: D(T(y)) is y: ${t.slice(0, 200)}`);
  }
  // each number reads back as the number JSON gives
  for (const n of NUMBERS) {
    const d = st.decodeBytes(T(st, n));
    const want = JSON.parse(JSON.stringify(n)) as unknown;
    line(Object.is(d, want), `the number ${String(Object.is(n, -0) ? "-0" : n)} reads back as ${JSON.stringify(want)}`);
  }
  // an own '__proto__' key, at any depth
  for (const text of ['{"__proto__":true}', '{"v":{"__proto__":{"x":1},"y":2}}', '{"a":[{"__proto__":[1,2]}]}', '{"__proto__":null,"b":1}']) {
    const d = st.decodeBytes(T(st, JSON.parse(text)));
    line(JSON.stringify(d) === text && Object.getPrototypeOf(d) === Object.prototype, `own __proto__ decoded as data: ${text}`);
  }
  // pairs from a small domain, so that many are equal: equal codes exactly when equal texts
  const small = (depth: number): unknown => (depth <= 0 || rnd() < 0.4 ? pick([0, -0, 1, 32, 0.5, NaN, null, undefined, "a", "#1", true])
    : rnd() < 0.5 ? Array.from({ length: Math.floor(rnd() * 3) }, () => small(depth - 1))
      : Object.fromEntries(Array.from({ length: Math.floor(rnd() * 3) }, () => [pick(["a", "b", "0", "1"]), small(depth - 1)])));
  const byText = new Map<string, string>(), byCode = new Map<string, string>();
  let pairs = true;
  for (let i = 0; i < 20000; i++) {
    const x = small(3);
    const t = JSON.stringify(x);
    if (t === undefined) continue;
    const c = hex(T(st, x));
    if ((byText.get(t) ?? c) !== c || (byCode.get(c) ?? t) !== t) { pairs = false; line(false, `pairs: ${t} and ${byCode.get(c) ?? byText.get(t)}`); }
    byText.set(t, c);
    byCode.set(c, t);
  }
  line(pairs && byText.size > 100, `pairs of values: ${byText.size} distinct texts, as many distinct codes (${byCode.size})`);
}

// ---- E on the states of the corpus runs
const root = fileURLToPath(new URL("../../../", import.meta.url));
const dirs = ["examples", "test/conformance/cases", "test/exactness"].flatMap((d) => fs.readdirSync(path.join(root, d)).sort().map((x) => path.join(root, d, x)));
let programs = 0, states = 0;
/** One check of E against K on state `s`; `seen` holds the pairs of the program and the ids of its store. With
 *  sharing (docs/design/item11-sharing.md), `written()` is the stored form S(s): its expansion X(S(s)) is E(s). */
type Seen = { byKey: Map<string, string>; byCode: Map<string, string>; ids: Map<string, number> };
const checkState = (st: StateStore, enc: (s: State) => number, s: State, colls: ReadonlySet<string>, ow: number, what: string, seen: Seen) => {
  let K: { key: string; values: string[] };
  try { K = canonical(s, colls, ow); } catch { return; } // a perturbation canonical does not take
  states++;
  st.begin();
  const n = enc(s);
  const e = st.written();
  // the table of states: the same id exactly when the same key, a new id (the next one) exactly when a new key
  const id = st.intern(n, -1, 0);
  const known = seen.ids.get(K.key);
  line(known === undefined ? st.added && id === seen.ids.size : !st.added && id === known, `${what}: the store's id ${id} (added: ${st.added}) for a key ${known === undefined ? "not seen before" : `of id ${known}`}`);
  if (known === undefined) seen.ids.set(K.key, id);
  const j = JSON.parse(K.key) as unknown;
  const dId = st.decode(id);
  line(JSON.stringify(dId) === K.key && isDeepStrictEqual(dId, j) && sameOrder(dId, j), `${what}: decode(id) is J(s): ${K.key.slice(0, 300)}`);
  const xId = st.expand(id);
  st.begin();
  enc(s);
  line(st.equals(id), `${what}: the state written again equals its stored record`);
  const t = T(st, j);
  line(eq(st.expandRecord(e), t) && eq(xId, t), `${what}: E(s) = X(S(s)) = T(J(s)): ${K.key.slice(0, 300)}`);
  const d = st.decodeRecord(e);
  line(JSON.stringify(d) === K.key && isDeepStrictEqual(d, j) && sameOrder(d, j), `${what}: D(S(s)) is J(s): ${K.key.slice(0, 300)}`);
  line(n === K.values.length, `${what}: E names ${n} values, canonical ${K.values.length}`);
  const again = canonical(d as State, colls, ow).values;
  line(again.length === n && again.every((v, i) => v === `#${i + 1}`), `${what}: lemma 4.5, the values of D(E(s)) are #1 … #${n}: ${again.join(" ")}`);
  const c = hex(e);
  const k0 = seen.byCode.get(c), c0 = seen.byKey.get(K.key);
  line((k0 ?? K.key) === K.key && (c0 ?? c) === c, `${what}: S(s1) = S(s2) exactly when K(s1) = K(s2)`);
  seen.byCode.set(c, K.key);
  seen.byKey.set(K.key, c);
};
/** A copy of `s` with a random change JSON or the canonical form treats apart. */
const perturb = (s: State, colls: ReadonlySet<string>): State => {
  const c = copyJson(s) as State;
  const vs = c.v as Record<string, unknown>;
  const names = Object.keys(vs);
  for (let i = 1 + Math.floor(rnd() * 3); i > 0; i--) {
    const k = names.length ? pick(names) : "x";
    switch (Math.floor(rnd() * 10)) {
      case 0: if (!colls.has(k)) vs[k] = pick([-0, NaN, Infinity, 2 ** 31, 2 ** 53, 0.5, 32, 31, undefined, "日本", "x".repeat(200), "#99", "#1"]); break;
      // the entries of a collection in another order, or a record with odd keys
      case 1: if (colls.has(k) && Array.isArray(vs[k])) (vs[k] as unknown[]).reverse(); break;
      case 2: if (colls.has(k) && Array.isArray(vs[k])) {
        for (const e of vs[k] as unknown[]) {
          if (Array.isArray(e) && e[1] && typeof e[1] === "object") {
            const r = e[1] as Record<string, unknown>;
            Object.defineProperty(r, pick(["__proto__", "0", "10", "é"]), { value: pick([-0, "#1", "#77", undefined, null, 2 ** 31]), writable: true, enumerable: true, configurable: true });
          }
        }
      } break;
      // an own variable '__proto__', as a host's own component may make one (the language refuses the name):
      // canonical keeps it as data (design 3.6), so it is in the key, and lemma 4.5 holds with an opaque value too
      case 3: Object.defineProperty(vs, "__proto__", { value: pick([1, "x", null, "#5", "#1"]), writable: true, enumerable: true, configurable: true }); break;
      case 4: if (c.ci.length && c.ci[0].length) c.ci[0][0] = { ...c.ci[0][0], a: [...c.ci[0][0].a, undefined as never, -0, "#42"] }; break;
      case 5: c.mon = c.mon.map((m) => (typeof m === "number" ? (rnd() < 0.5 ? -0 : m) : [...m].reverse())); break;
      case 6: if (c.cv) for (const cs of c.cv) for (const cv of cs) { if (rnd() < 0.5) cv.te = undefined; else cv.nk = pick([0, 3, -0]); } break;
      case 7: c.fb = c.fb.map((x) => (rnd() < 0.5 ? -0 : x)); break;
      case 8: if (c.last.length) c.last[0] = c.last[0] ? { ...c.last[0], id: pick([1, 7, 2 ** 31]), d: 1 } : null; break;
      // the used keys of 'key fresh' (item 9), in any order: most states found have none
      case 9: c.uk = c.mv.map(() => [...canonical(s, colls).values].filter(() => rnd() < 0.5).sort(() => rnd() - 0.5)); break;
    }
  }
  return c;
};
for (const d of dirs) {
  const sf = path.join(d, "service.viz"), cf = path.join(d, "component.viz");
  if (!fs.existsSync(sf) || !fs.existsSync(cf)) continue;
  const model = buildModel(parse(fs.readFileSync(sf, "utf8"), "service"), parse(fs.readFileSync(cf, "utf8"), "component"));
  if (!model.component || !newForms(model.service, model.component)) continue;
  const found: { s: State; colls: ReadonlySet<string>; ow: number }[] = [];
  encodingHooks.observe = (s, colls, ow) => { if (found.length < 4000) found.push({ s: copyJson(s) as State, colls, ow }); };
  // the search that collects the states: a failure of it is a failed check, and the states it met are checked anyway
  try { exploreKeyed(model.service, new DslComponent(model.component!, model.service), { maxStates: 1000 }); }
  catch (e) { line(false, `${path.basename(d)}: the search collecting the states: ${(e as Error).message}`); }
  finally { encodingHooks.observe = undefined; }
  // (with time, the states observed are the discrete parts)
  if (!found.length) { line(false, `${path.basename(d)}: the search shows no state`); continue; }
  programs++;
  const name = path.basename(d);
  // the same states and changes, with the hash as it is and forced to a constant (every look-up of every table then
  // compares bytes with every record of that table)
  const changed = Array.from({ length: 1000 }, () => { const f = pick(found); return { f, s: perturb(f.s, f.colls) }; });
  for (const constantHash of [false, true]) {
    encodingHooks.constantHash = constantHash;
    const st = new StateStore();
    encodingHooks.constantHash = false;
    const enc = stateEncoder(st, found[0].colls, found[0].ow);
    const seen: Seen = { byKey: new Map(), byCode: new Map(), ids: new Map() };
    const hashed = constantHash ? ", constant hash" : "";
    const guarded = (s: State, f: (typeof found)[number], what: string) => {
      try { checkState(st, enc, s, f.colls, f.ow, what, seen); } catch (e) { line(false, `${what}: ${(e as Error).message}`); }
    };
    found.forEach((f, i) => guarded(f.s, f, `${name}${hashed} state ${i}`));
    changed.forEach((c, i) => guarded(c.s, c.f, `${name}${hashed} perturbed ${i}`));
    console.log(`  ok   ${name}${hashed}: ${found.length} states found, ${seen.byKey.size} distinct keys, ${st.size} stored`);
  }
}
line(programs >= 40, `${programs} programs of the search, ${states} states checked`);

// ---- a host's own component: values JSON writes another way (the review of the change). Its states are stored as
// T(J(s)), canonical's own text read back, and the values present come from canonical; the self-check compares every
// decision with the text keys. The encoder above sees the programs of the language only: their states hold JSON values.
// Without time, and with a timer, whose states are a text and a zone.
for (const timed of [false, true]) {
  const svc = `type Id = opaque
contract C { message A(i: Id)  message B  protocol { initial S  S ? A -> T  T ! B -> S } }
service X { provides p: C${timed ? "  time { timer lag 1ms }" : ""} }`;
  const comp = `component W for X { var seen: set Id max 2  var x: bool${timed ? "  timer w  on w { }" : ""}  on p?A(i) { if size(seen) < 2 { add i to seen }${timed ? "  start w after 2ms" : ""}  send p!B } }`;
  const model = buildModel(parse(svc, "service"), parse(comp, "component"));
  line(!!model.component && newForms(model.service, model.component), "the host program is one of the 0.1 search");
  const dsl = new DslComponent(model.component!, model.service);
  const hostOf = (x: () => unknown, after?: () => unknown): ComponentImpl => ({
    variables: () => dsl.variables(), declaration: () => dsl.declaration(), init: () => ({ ...dsl.init(), x: x() }),
    hasHandler: (p, m) => dsl.hasHandler(p, m),
    run: (v, p, m, a, c, ctx) => { const r = dsl.run(v, p, m, a, c, ctx); return after ? { ...r, vars: { ...r.vars, x: after() } } : r; },
  });
  // an object whose text has its integer keys in the order given (JSON.parse reads them back in ascending order)
  const ordered = (keys: string[]) => new Proxy({ 1: 0, 2: 0 } as Record<string, number>, { ownKeys: () => keys });
  class Point { constructor(public x: number) {} }
  const cases: [string, () => unknown][] = [
    // a toJSON to an opaque name: canonical leaves it as it is, and the decoded state has it as a value present
    ["a toJSON to '#1'", () => ({ toJSON: () => "#1" })],
    // a toJSON that reads its key: called by canonical's text, with the key 'x'
    ["a toJSON of its key", () => ({ toJSON: (k: string) => (k === "x" ? 1 : 2) })],
    ["a toJSON to nothing", () => ({ toJSON: () => undefined })],
    ["a Date", () => new Date(0)],
    ["a boxed string", () => new String("ab")],
    ["a class", () => new Point(1)],
    ["nested", () => ({ a: [new Date(0), { toJSON: (k: string) => k }], b: { toJSON: () => "#2" } })],
  ];
  const before = process.env.VIZ_SELFCHECK_ENCODING;
  class Sub extends DslComponent { override init() { return { ...super.init(), x: new Boolean(false) }; } }
  const impls: [string, () => ComponentImpl][] = [
    ...cases.map(([what, x]): [string, () => ComponentImpl] => [what, () => hostOf(x)]),
    // a toJSON with a side effect: each state is written from one call, and the self-check reuses that text
    ["a toJSON with a side effect", () => { let calls = 0; return hostOf(() => ({ toJSON: () => ++calls })); }],
    // two texts that differ only in the order of their integer keys are two states, as with the text keys
    ["integer keys in another order", () => hostOf(() => ordered(["1", "2"]), () => ordered(["2", "1"]))],
    // a subclass of the language's component is a host's component
    ["a subclass of DslComponent", () => new Sub(model.component!, model.service)],
    // an adapter with the language's prototype and its own methods: the interpreter did not construct it
    ["an adapter with DslComponent.prototype", () => Object.assign(Object.create(DslComponent.prototype) as ComponentImpl, hostOf(() => new Date(0)))],
    // the language's component with its init replaced on the instance
    ["a DslComponent whose init was replaced", () => { const d = new DslComponent(model.component!, model.service); const i = d.init.bind(d); d.init = () => ({ ...i(), x: new Boolean(true) }); return d; }],
  ];
  for (const [what, mk] of impls) {
    try {
      process.env.VIZ_SELFCHECK_ENCODING = "1";
      const a = exploreKeyed(model.service, mk(), { maxStates: 1000 });
      delete process.env.VIZ_SELFCHECK_ENCODING;
      const b = exploreKeyed(model.service, mk(), { maxStates: 1000 });
      line(JSON.stringify(a) === JSON.stringify(b), `host component${timed ? " with time" : ""}, ${what}: the self-check passes, the same result without it (${a.result}, ${"states" in a ? a.states : ""} states)`);
    } catch (e) { line(false, `host component${timed ? " with time" : ""}, ${what}: ${(e as Error).message}`); }
  }
  if (before === undefined) delete process.env.VIZ_SELFCHECK_ENCODING; else process.env.VIZ_SELFCHECK_ENCODING = before;
}

// ---- a large opaque name in a host's state (PR 81 review): the replay of a counterexample takes its fresh values
// after the largest name present, #1000000001 here; the names past the bound of the table of `opaqueName` are
// written each time, so the table stays bounded and the counterexample comes back
{
  const svc = `type Id = opaque
contract C { message A(i: Id)  message B  protocol { initial S  S ? A -> T  T ! B -> S } }
service X { provides p: C }`;
  const comp = `component W for X { var seen: set Id max 1  on p?A(i) { add i to seen  send p!B } }`;
  const model = buildModel(parse(svc, "service"), parse(comp, "component"));
  const dsl = new DslComponent(model.component!, model.service);
  const host: ComponentImpl = {
    variables: () => dsl.variables(), declaration: () => dsl.declaration(), init: () => ({ ...dsl.init(), seen: ["#1000000000"] }),
    hasHandler: (p, m) => dsl.hasHandler(p, m), run: (v, p, m, a, c, ctx) => dsl.run(v, p, m, a, c, ctx),
  };
  line(opaqueName(1_000_000_001) === "#1000000001" && opaqueName(7) === "#7" && opaqueName(4095) === "#4095" && opaqueName(4096) === "#4096", "opaqueName writes #k on both sides of its table's bound");
  try {
    const r = exploreKeyed(model.service, host, {});
    const text = JSON.stringify(r);
    line(r.result === "violation" && text.includes("#1000000000") && opaqueNamesCached() <= 4096,
      `a host's state with the name #1000000000: ${r.result}, the counterexample replayed, the table of names holds ${opaqueNamesCached()}`);
  } catch (e) { line(false, `a host's state with the name #1000000000: ${(e as Error).message}`); }
}

// ---- nothing of a host's component is inspected: a Proxy adapter that refuses every reflection still gets a verdict (with
// time here; its states are kept as canonical's texts)
{
  const ex = path.join(root, "examples", "charge-timeout");
  const model = buildModel(parse(fs.readFileSync(path.join(ex, "service.viz"), "utf8"), "service"), parse(fs.readFileSync(path.join(ex, "component.viz"), "utf8"), "component"));
  const dsl = new DslComponent(model.component!, model.service);
  const methods: ComponentImpl = {
    variables: () => dsl.variables(), declaration: () => dsl.declaration(), init: () => dsl.init(),
    hasHandler: (p, m) => dsl.hasHandler(p, m), run: (v, p, m, a, c, ctx) => dsl.run(v, p, m, a, c, ctx),
  };
  const refuse = () => { throw new Error("no reflection"); };
  const proxy = new Proxy(methods, { getPrototypeOf: refuse, getOwnPropertyDescriptor: refuse, has: refuse, ownKeys: refuse });
  try {
    const a = exploreKeyed(model.service, proxy, {}), b = exploreKeyed(model.service, dsl, {});
    line(JSON.stringify(a) === JSON.stringify(b), `with time, a Proxy adapter that refuses reflection: the same result as the component (${a.result})`);
  } catch (e) { line(false, `with time, a Proxy adapter that refuses reflection: ${(e as Error).message}`); }
}
// the 0.1 search's trace of a host's own component whose state has an own '__proto__' (the language refuses the
// name): every step lists it as a variable, as data, and the variables object keeps Object.prototype
{
  const svc = `contract C { message A  message B  queue 1  protocol { initial S  S ? A -> T  T ! B -> S } }
service X { provides p: C }`;
  const model = buildModel(parse(svc, "service"), parse(`component W for X { var n: int[0..3]  on p?A { send p!B  send p!B } }`, "component"));
  const dsl = new DslComponent(model.component!, model.service);
  const withProto = (v: Record<string, unknown>) => {
    const o = { ...v };
    Object.defineProperty(o, "__proto__", { value: { y: 1 }, writable: true, enumerable: true, configurable: true });
    return o;
  };
  const host: ComponentImpl = {
    variables: () => dsl.variables(), declaration: () => dsl.declaration(), init: () => withProto(dsl.init()) as ReturnType<ComponentImpl["init"]>,
    hasHandler: (p, m) => dsl.hasHandler(p, m), run: (v, p, m, a, c, ctx) => dsl.run(v, p, m, a, c, ctx),
  };
  const r = explore(model.service, host, {}) as { result: string; steps?: { variables: Record<string, unknown> }[] };
  const steps = r.steps ?? [];
  line(r.result === "violation" && steps.length > 0, `a host with an own '__proto__': the 0.1 search finds the violation (${r.result}, ${steps.length} steps)`);
  line(steps.every((s) => Object.getPrototypeOf(s.variables) === Object.prototype && Object.prototype.hasOwnProperty.call(s.variables, "__proto__") && JSON.stringify(s.variables) === '{"n":0,"__proto__":{"y":1}}'),
    `a host with an own '__proto__': every step of the trace lists it as data (${steps.map((s) => JSON.stringify(s.variables)).join(" ")})`);
}
{
  // A table keeps a string's place as chunk * 2^20 + offset in one number: every offset must stay below 2^20. An
  // empty string after a chunk of exactly 2^20 bytes, or after a string longer than a chunk (which has a chunk of
  // its own), opens a new chunk instead of taking the offset 2^20 or more.
  const C = 1 << 20;
  const cases: [string, Uint8Array[]][] = [
    ["a full chunk", [new Uint8Array([1, 2, 3]), new Uint8Array(C).fill(7), new Uint8Array(0)]],
    ["a string longer than a chunk", [new Uint8Array([4]), new Uint8Array(C + 5).fill(8), new Uint8Array(0)]],
    ["small strings, then a full chunk", [new Uint8Array(4096).fill(1), new Uint8Array(C - 4096).fill(2), new Uint8Array(C).fill(3), new Uint8Array(0)]],
  ];
  for (const [what, strings] of cases) {
    const t = new ExactTable(false);
    const ids = strings.map((x) => t.intern(x, 0, x.length));
    const same = strings.every((x, k) => {
      const id = ids[k], c = t.chunk(id), a = t.start(id);
      return c instanceof Uint8Array && t.length(id) === x.length && a + x.length <= c.length && a < C && x.every((y, j) => c[a + j] === y);
    });
    line(same && new Set(ids).size === strings.length && strings.every((x, k) => t.intern(x, 0, x.length) === ids[k]),
      `an exact table after ${what}: every string is read back from its own chunk, and found again under its id`);
  }
}
{
  // Past the first page of the columns (2^16 entries), which the programs above do not reach, and at the escape of a
  // column of small numbers: an entry of a byte is the number below 255, else 255 and the number in a map.
  const PAGE = 1 << 16;
  interface Column { get(i: number): number; set(i: number, v: number): void }
  type Classes = { ExactTable: typeof ExactTable; StateStore: typeof StateStore };
  /** what is wrong with the columns and the table of a copy of encode.ts */
  const wrong = (E: Classes): string[] => {
    const bad: string[] = [];
    const t = new E.ExactTable(false) as unknown as Record<string, Column>, st = new E.StateStore() as unknown as Record<string, Column>;
    // each column of a table and of a state store, with the numbers of the search around its escape
    const columns: [string, Column, number][] = [["posOf", t.posOf, 2 ** 32 - 1], ["hashOf", t.hashOf, 2 ** 32 - 1], ["lenOf", t.lenOf, 255], ["nOf", st.nOf, 255], ["parentOf", st.parentOf, 2 ** 31 - 2], ["howOf", st.howOf, 65535]];
    for (const [name, c, edge] of columns) {
      // the three numbers around the edge at every place around a page's end, and numbers of the id elsewhere
      const near = (i: number) => (i + 3) % PAGE < 6;
      const v = (i: number) => near(i) || i % 977 === 0 ? edge - 1 + (name === "posOf" || name === "hashOf" ? i % 2 : i % 3) : (i ^ (i >>> 8)) % 251;
      const n = 2 * PAGE + 3;
      for (let i = 0; i < n; i++) {
        c.set(i, v(i));
        if (near(i) && (c.get(i) !== v(i) || c.get(0) !== v(0))) bad.push(`${name}: entry ${i} or 0, just after entry ${i} is set`);
      }
      const lost = Array.from({ length: n }, (_, i) => i).filter((i) => c.get(i) !== v(i));
      if (lost.length) bad.push(`${name}: ${lost.length} entries read back wrong, the first ${lost[0]}`);
    }
    // a table: the record of id k is k in four bytes, padded to 254, 255 or 256 bytes near the page's end and now and then
    const record = (k: number) => {
      const b = new Uint8Array(k % 1000 < 3 || Math.abs(k - PAGE) < 5 ? 254 + (k % 3) : 4);
      new DataView(b.buffer).setUint32(0, k);
      return b;
    };
    const table = new E.ExactTable(false);
    /** every record found again under its id, not stored twice, and read back */
    const holds = (when: string) => {
      const n = table.size;
      for (let k = 0; k < n; k++) {
        const b = record(k), id = table.intern(b, 0, b.length);
        if (id !== k || table.added || table.length(k) !== b.length || Buffer.compare(table.record(k), b) !== 0) { bad.push(`the table ${when}: record ${k} of ${b.length} bytes is found as ${id}${table.added ? ", stored again" : ""}`); return; }
      }
    };
    const fill = (n: number) => { while (table.size < n) { const k = table.size, b = record(k); if (table.intern(b, 0, b.length) !== k || !table.added) { bad.push(`the table: new record ${k} is not given the next id`); return; } } };
    for (const n of [PAGE - 1, PAGE, PAGE + 1]) { fill(n); holds(`of ${n} records`); }
    // taken back across the end of the page, as a worker's copy does
    table.checkpoint();
    fill(PAGE + 40);
    table.rollback();
    if (table.size !== PAGE + 1) bad.push(`after a rollback: ${table.size} records`);
    fill(PAGE + 40);
    holds("after a rollback");
    return bad;
  };
  const bad = wrong({ ExactTable, StateStore });
  line(!bad.length, `the columns up to 2 * 2^16 + 3 entries and a table around 2^16 records, with records of 254 to 256 bytes: ${bad.join("; ")}`);
  await eachMutant([
    { name: "the second page of 32-bit numbers is the first", file: "check/encode.ts", from: "this.pages.push(new Uint32Array(PAGE))", to: "this.pages.push(this.pages[0])" },
    { name: "the second page of bytes is the first", file: "check/encode.ts", from: "this.pages.push(new Uint8Array(PAGE))", to: "this.pages.push(this.pages[0])" },
    { name: "the second page of the other columns is the first", file: "check/encode.ts", from: "this.pages.push(this.make(PAGE))", to: "this.pages.push(this.pages[0])" },
    { name: "a length of 255 not kept", file: "check/encode.ts", from: "if (v >= 255) this.big.set(i, v);", to: "if (v > 255) this.big.set(i, v);" },
    { name: "a length of 255 written as a length", file: "check/encode.ts", from: "return x < 255 ? x : this.big.get(i)!;", to: "return x <= 255 ? x : this.big.get(i)!;" },
  ], async (m, _check, load) => {
    const found = wrong((await load("check/encode.ts")) as Classes);
    line(found.length > 0, `mutation "${m.name}": not caught`);
    console.log(`  ${found.length ? "ok  " : "FAIL"} mutation "${m.name}": ${found[0] ?? "nothing fails"}`);
  });
}
console.log(failed ? `${failed} FAILED, ${passed} passed` : `all ${passed} checks passed`);
process.exitCode = failed ? 1 : 0;
