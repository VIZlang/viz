// PO9, Q2 (docs/design/po9-proof.md, section 7): the linear internals. A handler works on each map and set as an
// insertion-ordered Map and converts it back to the list the state keeps; a `for` in the normal order walks forward;
// the memo of the pure externals is indexed. Each must give what the list form gave:
//   - the run form against the list operations, on random sequences of every operation (the same results, the same
//     list after each sequence, the same errors);
//   - an explicit loop order still picks among the entries not visited yet: `order: [1, 0]` over A, B, C visits B, A, C;
//   - a step runs its handler once, whatever its number of calls;
//   - a pure external answers from the memo for arguments it saw, in this step or an earlier one.
//   - a memo long enough to be shared between states and looked up in an index (step.ts, `Past`) answers as a short one:
//     no step changes the state it started from, and an answer of any step before is found, with a mutation of each.
//   tsx test/linear.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MapValue, SetValue, Value } from "../src/lang/typecheck.js";
import { RuntimeErr, collFromRun, collHas, collKeys, collRemove, collSize, collToRun, entryIf, entryOf, mapPut, setAdd } from "../src/check/impl.js";
import { runComponent } from "../src/check/oracle.js";
import { parse } from "../src/lang/parser.js";
import { buildModel } from "../src/lang/typecheck.js";
import { DslComponent } from "../src/check/impl.js";
import { Semantics, State, entryTimersOf } from "../src/run/step.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => {
  if (ok) passes++; else failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};

console.log("[the run form against the list form, on random sequences]");
{
  // mulberry32, with a fixed seed, so the test is the same on every run: 32-bit integer arithmetic (Math.imul), so no
  // bit is lost to rounding, and the high bits pick the value
  let seed = 12345;
  const rnd = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
  const outcome = (f: () => unknown): string => { try { return JSON.stringify(f() ?? null); } catch (e) { return e instanceof RuntimeErr ? `error: ${e.message}` : `throw: ${String(e)}`; } };
  let same = 0, differ = 0, first = "";
  // what the sequences reached: maps and sets alike, collections of 3 entries or more, a removal between two entries
  let maps = 0, sets = 0, big = 0, middle = 0;
  for (let trial = 0; trial < 2000; trial++) {
    const map = trial % 2 === 0;
    if (map) maps++; else sets++;
    const max = 1 + rnd(6);
    let list: MapValue | SetValue = [];
    // a start of up to max entries, in an arbitrary order
    for (let i = 0, n = rnd(max + 1); i < n; i++) {
      const k = rnd(8);
      if (map) mapPut(list as MapValue, k, { f: rnd(3) }, "c", max, "line 1"); else setAdd(list as SetValue, k, "c", max, "line 1");
    }
    const run = collToRun(list, map);
    const log: string[] = [], runLog: string[] = [];
    for (let op = 0; op < 12; op++) {
      const k = rnd(8), v = rnd(3), which = rnd(map ? 7 : 5);
      const both = (f: (c: never) => unknown) => { log.push(outcome(() => f(list as never))); runLog.push(outcome(() => f(run as never))); };
      if (which === 0) both((c) => collHas(c, k, map));
      else if (which === 1) both((c) => collSize(c));
      else if (which === 2) both((c) => collKeys(c, map));
      else if (which === 3) {
        const keys = collKeys(list, map);
        if (keys.length >= 3) big++;
        const at = keys.indexOf(k);
        if (at > 0 && at < keys.length - 1) middle++;
        log.push(outcome(() => { list = collRemove(list, k, map) as MapValue | SetValue; return null; })); runLog.push(outcome(() => { collRemove(run, k, map); return null; }));
      }
      else if (which === 4) both((c) => map ? mapPut(c, k, { f: v }, "c", max, "line 2") : setAdd(c, k, "c", max, "line 2"));
      else if (which === 5) both((c) => { const e = entryOf(c, k, "c", "line 3"); e.f = v; return e; });
      else both((c) => entryIf(c, k) ?? "absent");
    }
    const a = JSON.stringify([log, list]), b = JSON.stringify([runLog, collFromRun(run, map)]);
    if (a === b) same++; else { differ++; first ||= `${a}\n    ${b}`; }
  }
  line(maps === 1000 && sets === 1000 && big > 100 && middle > 100, `the sequences cover maps and sets alike (${maps}, ${sets}), removals in collections of 3 entries or more (${big}) and removals between two entries (${middle})`);
  line(differ === 0, `2,000 sequences of 12 operations on a map or a set: the same results, errors and final list (${same} same, ${differ} differ)${first ? `\n    ${first}` : ""}`);
  // the state's lists are not touched by a run
  const kept: MapValue = [[1, { f: 0 }]];
  const r = collToRun(kept, true);
  entryOf(r, 1, "c", "line 1").f = 2;
  line(JSON.stringify(kept) === JSON.stringify([[1, { f: 0 }]]), "a run works on its own copy of the entries");
}

const svc = `
contract C {
  message Fill
  message Go
  message Out(v: int[0..9])
  queue 3
  protocol { initial I  I ? Fill -> I  I ? Go -> I  I ! Out -> I }
}
service S {
  provides cli: C
  external p(x: int[0..1000]): bool
  external pure q(x: int[0..1000]): bool
}
`;

console.log("[loop orders]");
{
  const comp = `
component K for S {
  var s: set int[0..9] max 3
  on cli?Fill { add 3 to s  add 1 to s  add 2 to s }
  on cli?Go { for x in s { send cli!Out(x) } }
}
`;
  const trace = (order?: number[]) => ({ trace: [
    { act: { type: "env_send", port: "cli", msg: "Fill", values: [] } }, { act: { type: "deliver", port: "cli" } },
    { act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "deliver", port: "cli", ...(order ? { order } : {}) } },
  ] });
  const sent = (order?: number[]) => {
    const r = runComponent(svc, comp, trace(order) as never) as { steps?: { in_flight?: unknown }[] };
    const last = r.steps?.[r.steps.length - 1] as { in_flight?: { from_component?: { cli?: { values: number[] }[] } } } | undefined;
    return JSON.stringify(last?.in_flight ?? null);
  };
  const plain = sent(), chosen = sent([1, 0]);
  line(/3.*1.*2/.test(plain), `the normal order is the insertion order: 3, 1, 2 (${plain})`);
  line(/1.*3.*2/.test(chosen), `order [1, 0] over 3, 1, 2 visits 1, 3, 2 (${chosen})`);
}

console.log("[one handler run per step; the memo]");
{
  const comp = `
component K for S {
  var s: set int[0..1000] max 200
  var hits: int[0..200]
  on cli?Fill { }
  on cli?Go { for x in s { if p(x) { hits = 1 } }  for x in s { if q(x) { hits = 0 } }  if q(7) { hits = 2 } }
}
`;
  const model = buildModel(parse(svc, "service"), parse(comp, "component"));
  const dsl = new DslComponent(model.component!, model.service);
  let runs = 0;
  const counted = Object.assign(Object.create(Object.getPrototypeOf(dsl)), dsl, { run: (...a: unknown[]) => { runs++; return (dsl.run as (...x: unknown[]) => unknown).apply(dsl, a); } });
  const sem = new Semantics(model.service, counted, { timers: [], entryTimers: entryTimersOf(dsl.variables()), keepMemo: true });
  const s0 = (sem.initial() as { state: State }).state;
  s0.v.s = Array.from({ length: 200 }, (_, i) => i) as never;
  const sent = sem.step(s0, { type: "env_send", port: "cli", msg: "Go", values: [] });
  if (sent.k !== "ok") throw new Error(sent.k);
  const asked: string[] = [];
  const r = sem.step(sent.state, { type: "deliver", port: "cli" }, (name, a) => { asked.push(`${name}(${a[0]})`); return (a[0] as number) % 2 === 0; });
  line(r.k === "ok" && runs === 1, `a handler with 400 distinct calls: 1 run of the handler (${runs})`);
  const memoHits = r.k === "ok" ? (r.calls ?? []).filter((c) => c.memo).length : -1;
  line(asked.length === 400 && memoHits === 1, `400 answers asked, and q(7) answered from the memo of this step (${asked.length} asked, ${memoHits} from the memo)`);
  // a second step: every q is in the memo the state keeps
  if (r.k === "ok") {
    const again = sem.step(r.state, { type: "env_send", port: "cli", msg: "Go", values: [] });
    if (again.k !== "ok") throw new Error(again.k);
    asked.length = 0;
    const r2 = sem.step(again.state, { type: "deliver", port: "cli" }, (name, a) => { asked.push(`${name}(${a[0]})`); return true; });
    const fromMemo = r2.k === "ok" ? (r2.calls ?? []).filter((c) => c.memo).length : -1;
    line(r2.k === "ok" && asked.every((x) => x.startsWith("p(")) && fromMemo === 201, `the next step: every q from the memo of the state, none asked (${fromMemo} from the memo, ${asked.filter((x) => x.startsWith("q(")).length} q asked)`);
    const qs = (r2.k === "ok" ? r2.calls ?? [] : []).filter((c) => c.name === "q");
    line(qs.every((c) => c.result === ((c.args[0] as number) % 2 === 0)), "each memo answer is the result the first step got");
  }
}

console.log("[a long memo]");
{
  const model = buildModel(parse(svc.replace("message Go\n", "message Go(x: int[0..1000])\n"), "service"), parse("component K for S {\n  var b: bool\n  on cli?Go(x) { b = q(x) }\n}\n", "component"));
  /** null, or what is wrong: 80 steps ask about a value each, then steps from that state ask again about each, and twice
   *  about another */
  const wrong = (M: { Semantics: typeof Semantics }): string | null => {
    const dsl = new DslComponent(model.component!, model.service);
    const sem = new M.Semantics(model.service, dsl, { timers: [], entryTimers: [], keepMemo: true });
    let asked = 0;
    const go = (s: State, x: number, answer: boolean): State => {
      const a = sem.step(s, { type: "env_send", port: "cli", msg: "Go", values: [x] });
      const r = a.k === "ok" ? sem.step(a.state, { type: "deliver", port: "cli" }, () => { asked++; return answer; }) : a;
      if (r.k !== "ok") throw new Error(r.k);
      return r.state;
    };
    let s = (sem.initial() as { state: State }).state;
    for (let i = 0; i < 80; i++) s = go(s, i, i % 3 === 0);
    const before = JSON.stringify(s);
    if (asked !== 80 || s.px?.length !== 80) return `80 values: ${asked} asked, ${s.px?.length} kept`;
    // (first the values again: the index is the one that the 80 steps made)
    asked = 0;
    for (let i = 0; i < 80; i++) if (go(s, i, i % 3 !== 0).v.b !== (i % 3 === 0)) return `the answer to value ${i} is not the first one`;
    if (asked) return `${asked} values asked about again`;
    for (const answer of [true, false]) {
      asked = 0;
      const t = go(s, 500, answer);
      if (JSON.stringify(s) !== before) return "a step changed the state it started from";
      if (asked !== 1 || t.v.b !== answer || t.px?.length !== 81) return `a new value: ${asked} asked, the answer ${t.v.b} for ${answer}, ${t.px?.length} kept`;
    }
    return null;
  };
  const why = wrong({ Semantics });
  line(!why, `80 answers kept one by one: ${why ?? "each found again, and no state changed by a later step"}`);
  const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src"), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-linear-"));
  try {
    for (const { name, file, from, to } of [
      { name: "the index does not take what a step adds", file: "run/step.ts", from: "Past.of.set(next, p.add(more));", to: "const had = new Map(p.index); p.add(more); (p as { index: Map<string, boolean> }).index = had; Past.of.set(next, p);" },
      { name: "a step adds to the long list in place", file: "run/step.ts", from: "const next = list.concat(more);", to: "if (list.length >= Past.LONG) { const p = Past.at(list); (list as T[]).push(...more); p.add(more); return list as T[]; }\n    const next = list.concat(more);" },
    ]) {
      const root = path.join(tmp, name.replaceAll(" ", "-"));
      fs.cpSync(src, root, { recursive: true });
      const text = fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
      if (text.split(from).length !== 2) throw new Error(`mutation '${name}': the text to replace occurs ${text.split(from).length - 1} times in ${file}`);
      fs.writeFileSync(path.join(root, file), text.replace(from, () => to));
      const r = wrong(await import(pathToFileURL(path.join(root, file)).href) as { Semantics: typeof Semantics });
      line(!!r, `mutation '${name}': ${r ?? "SURVIVES"}`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
if (failures) process.exit(1);
