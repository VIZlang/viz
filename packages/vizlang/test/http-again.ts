// A message that comes again on a requires port, with its Message-Id (0.1.4). Where its step was not kept (a function of the host
// threw, or the step was refused), the next try is taken, once; where it was, the next try is a copy, also when a function of the
// host threw after it, and also while the step still goes on. And on a provides port, with its Idempotency-Key: no answer of 500 is kept.
//
//   tsx test/http-again.ts     (the runtime, then the runtime with each defect: each must fail)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateTs } from "../src/gen/ts.js";
import { parse } from "../src/lang/parser.js";
import { buildModel } from "../src/lang/typecheck.js";
import type { Generated } from "../src/runtime/index.js";

type Adapter = typeof import("../src/runtime/http.js");
type Runtime = typeof import("../src/runtime/index.js");
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const SERVICE = `type L = timeline
type Key = opaque
contract G { message Go  protocol { initial I  I ? Go -> I } }
contract E { message Bad  protocol { initial I  I ? Bad -> I } }
contract P { message Ask  message Told(n: int[0..9])  queue 1  protocol { initial R  R ? Ask -> R  R ! Told -> R } }
contract Q { message Do(n: int[0..9])  message End  protocol { initial I  I ? Do -> I  I ? End -> E } }
service S { provides go: G  provides q: Q  requires be: P  requires log: E  external ok(): bool  time { timer lag 1s }
  property p: never log!Bad  property r: after go?Go respond be!Ask within 100ms }`;
const COMPONENT = `component X for S {
  var l: L = none
  var c: int[0..9] = 0
  var made: Key = none
  timer T
  on go?Go { }
  on be?Told(x) {
    l = now(L)
    if x == 5 { cancel T } else { start T after 50ms }
    if ok() { }
    if x == 6 { made = new }
    if x == 7 { send log!Bad }
    if x == 8 { send be!Ask  send be!Ask }
    if x == 9 { c = c + 9 }
    c = c + 1
  }
  on q?Do(x) {
    l = now(L)  start T after 50ms
    if ok() { }
    if x == 9 { c = c + 9 }
    c = c + 1
  }
  on q?End { }
  on T { }
}`;

/** What the runtime does wrong, a line for each case, or null. */
async function wrong(H: Adapter, R: Runtime, generated: Generated): Promise<string | null> {
  const real = console.error;
  console.error = () => {};
  try {
    const none = () => {}, fail = (e: unknown) => () => { throw e; };
    type Host = { ok: () => boolean; fresh: () => string; clock: () => number; counter: () => number; onBreach: () => void; onViolation: () => void; schedule: () => void; unschedule: () => void };
    /** what a case does: `taken`, whether its step is kept; `x`, the message's field; `told`, whether the late response that a copy tells later is told already */
    type Case = { what: string; taken: boolean; x?: number; told?: boolean; before?: (h: Host, s: Awaited<ReturnType<Adapter["serveHttp"]>>) => Promise<unknown> | void; set: (h: Host, s: Awaited<ReturnType<Adapter["serveHttp"]>>) => void };
    const down = new Error("down"), again = (s: Awaited<ReturnType<Adapter["serveHttp"]>>) => s.runtime.receive("e", "be", "Told", [0], { id: "t1" });
    let inner: string[] = [];
    const cases: Case[] = [
      { what: "an external that throws", taken: false, set: (h) => { h.ok = fail(down); } },
      { what: "an external that throws a BadMessage", taken: false, set: (h) => { h.ok = fail(new R.BadMessage("down")); } },
      { what: "an external that throws a RuntimeError", taken: false, set: (h) => { h.ok = fail(new R.RuntimeError("down")); } },
      { what: "an external that gives no boolean", taken: false, set: (h) => { h.ok = () => 1 as unknown as boolean; } },
      { what: "a `fresh` that throws", taken: false, x: 6, set: (h) => { h.fresh = fail(down); } },
      { what: "a `fresh` that throws null", taken: false, x: 6, set: (h) => { h.fresh = fail(null); } },
      { what: "a clock that throws", taken: false, set: (h) => { h.clock = fail(down); } },
      { what: "a clock that goes back", taken: false, set: (h) => { h.clock = () => 1; } },
      { what: "a counter that throws", taken: false, set: (h) => { h.counter = fail(down); } },
      { what: "a property violated", taken: false, x: 7, set: none },
      { what: "a full queue", taken: false, x: 8, set: none },
      { what: "a value out of its range", taken: false, x: 9, set: none },
      { what: "a refused step whose `onViolation` throws", taken: false, x: 9, set: (h) => { h.onViolation = fail(down); } },
      { what: "a refused step whose `onBreach` throws", taken: false, x: 9, set: (h) => { h.counter = () => 1; h.onBreach = fail(down); } },
      { what: "an `onViolation` that throws for a late response, before the step", taken: false, told: true, before: late, set: (h) => { h.clock = () => 1500; h.onViolation = fail(down); } },
      { what: "nothing", taken: true, set: none },
      { what: "an `onBreach` that throws after the step", taken: true, set: (h) => { h.counter = () => 1; h.onBreach = fail(down); } },
      { what: "a `schedule` that throws after the step", taken: true, set: (h) => { h.clock = () => 1010; h.schedule = fail(down); } },
      { what: "an `unschedule` that throws after the step", taken: true, x: 5, set: (h) => { h.unschedule = fail(down); } },
      // the message comes again while its step goes on: that is a copy, whatever becomes of the step
      { what: "an external that delivers the message again", taken: true, set: (h, s) => { h.ok = () => { inner.push(again(s).outcome); return true; }; } },
      { what: "an external that delivers the message again, and throws", taken: false, set: (h, s) => { h.ok = () => { inner.push(again(s).outcome); throw down; }; } },
      // (the step function cannot be entered again from a `fresh` in a program with time: the step around it fails, so the next try is taken)
      { what: "a `fresh` that delivers the message again", taken: false, x: 6, set: (h, s) => { h.fresh = () => { inner.push(again(s).outcome); return "#f"; }; } },
      { what: "a `fresh` that delivers the message again, and throws", taken: false, x: 6, set: (h, s) => { h.fresh = () => { inner.push(again(s).outcome); throw down; }; } },
      { what: "an external that delivers another message, and throws", taken: false, told: true, set: (h, s) => { h.ok = () => { h.ok = () => true; s.runtime.receive("e", "go", "Go", []); throw down; }; } },
      { what: "a `schedule` that delivers the message again", taken: true, set: (h, s) => { h.clock = () => 1010; h.schedule = () => { h.schedule = none; inner.push(again(s).outcome); }; } },
    ];
    function late(_h: Host, s: Awaited<ReturnType<Adapter["serveHttp"]>>) { s.runtime.receive("e", "go", "Go", []); }
    const played = async ({ what, taken, told, x = 0, before, set }: Case): Promise<string | null> => {
      const h = {} as Host, calm = () => { Object.assign(h, { ok: () => true, fresh: () => "#f", clock: () => 1000, counter: () => 5, onBreach: none, onViolation: none, schedule: none, unschedule: none }); };
      calm();
      inner = [];
      const server = await H.serveHttp(generated, {
        externals: { ok: () => h.ok() }, fresh: () => h.fresh(), clock: () => h.clock(), counters: { L: () => h.counter() },
        onBreach: () => h.onBreach(), onViolation: () => h.onViolation(), schedule: () => h.schedule(), unschedule: () => h.unschedule(),
      }, { peers: {} });
      const c = () => server.runtime.snapshot("e").variables.c as number;
      const post = async (n: number) => {
        const r = await fetch(`${server.url}/v0/e/be/Told`, { method: "POST", body: `{"n":${n}}`, headers: { "message-id": "t1" }, signal: AbortSignal.timeout(5000) });
        return ((await r.json()) as { outcome: string }).outcome;
      };
      await before?.(h, server);
      if (before === undefined) server.runtime.receive("e", "be", "Told", [0], { id: "t0" });
      const at = c();
      set(h, server);
      const first = await post(x);
      calm();
      h.clock = () => 2000;
      if (what.includes("throws after the step") && first !== "error" || what.includes("the message again") && inner.length !== 1) return `${what}: it was not called: ${first}`;
      if (inner.some((o) => o !== "discarded") || c() !== at + (taken ? 1 : 0)) return `${what}: the first try is answered ${first}, ${c() - at} taken, and inside it ${JSON.stringify(inner)}`;
      // (a copy whose own step is not kept: the message is still known)
      const second = await post(0), then = c();
      if (second !== (taken ? "discarded" : "received") || then !== at + 1) return `${what}: the second try is answered ${second}, ${then - at} taken`;
      server.runtime.receive("e", "go", "Go", []);
      h.clock = () => 4000;
      h.onViolation = fail(down);
      const third = await post(0), copy = told ? "discarded" : "error"; // (a late response is told once)
      calm();
      h.clock = () => 5000;
      const fourth = await post(0), all = c(), other = server.runtime.receive("e", "be", "Told", [0], { id: "t0" }).outcome;
      if (third !== copy || fourth !== "discarded" || all !== at + 1) return `${what}: a copy whose step throws is answered ${third}, the next ${fourth}, ${all - at} taken`;
      if (before === undefined && other !== "discarded") return `${what}: another message, known before, is ${other}`;
      await server.close();
      return null;
    };
    const all: string[] = [];
    for (const c of cases) { const w = await played(c); if (w) all.push(w); }
    return all.length ? all.join("\n     ") : null;
  } finally { console.error = real; }
}

/** What the adapter does wrong with an Idempotency-Key on a provides port, or null. */
async function keyed(H: Adapter, R: Runtime, generated: Generated): Promise<string | null> {
  const real = console.error;
  console.error = () => {};
  try {
    for (const [what, e] of [["an error", new Error("down")], ["a BadMessage", new R.BadMessage("down")], ["a RuntimeError", new R.RuntimeError("down")]] as [string, Error][]) for (const where of ["ok", "schedule", "onBreach"]) {
      let down = "", told = 0, now = 1000, counter = 5;
      const host = (at: string) => { if (down === at) { down = ""; throw e; } };
      const server = await H.serveHttp(generated, {
        externals: { ok: () => { host("ok"); return true; } }, clock: () => now, counters: { L: () => counter },
        onBreach: () => { host("onBreach"); }, onViolation: () => { told++; }, schedule: () => { host("schedule"); }, unschedule: () => {},
      }, { peers: {} });
      const post = async (key: string, n = 0, msg = "Do") => {
        const r = await fetch(`${server.url}/v0/e/q/${msg}`, { method: "POST", body: msg === "Do" ? `{"n":${n}}` : "{}", headers: { "idempotency-key": key }, signal: AbortSignal.timeout(5000) });
        return `${r.status} ${((await r.json()) as { outcome: string }).outcome}${r.headers.get("idempotent-replayed") ? " replayed" : ""}`;
      };
      const c = () => server.runtime.snapshot("e").variables.c as number;
      const is = (step: string, got: string[], want: string[], taken: number) => (got.join() === want.join() && c() === taken ? null : `${what} from ${where}: ${step} is answered ${got.join(", ")}, ${c()} taken`);
      const refused = `500 ${where === "ok" && what === "a RuntimeError" ? "violation" : "error"}`, kept = where === "ok" ? 0 : 1;
      let w = is("a message", [await post("a"), await post("a")], ["200 received", "200 received replayed"], 1);
      // (after a step that was kept, a second message: the port has no `dedup`)
      now = 1010; counter = where === "onBreach" ? 1 : 5; down = where;
      const first = await post("b"); counter = 9;
      w ??= is("a step that fails, and the next tries", [first, await post("b"), await post("b")], [refused, "200 received", "200 received replayed"], 2 + kept);
      now = 1020; counter = where === "onBreach" ? 1 : 9; down = where;
      const both = Promise.all([post("d"), post("d")]).then((x) => x.sort());
      const got = await both; counter = 9;
      w ??= is("two at the same time, of which one fails", got, ["200 received", refused], 3 + 2 * kept);
      w ??= is("two at the same time", (await Promise.all([post("f"), post("f")])).sort(), ["200 received", "200 received replayed"], 4 + 2 * kept);
      if (c() < 5) await post("g");
      if (w) return w;
      const full = c(); told = 0;
      w = is("a message refused each time", [await post("h", 9), await post("h", 9), await post("h", 9)], ["500 violation", "500 violation", "500 violation"], full);
      if (told !== 3) w ??= `a message refused each time is told ${told} times`;
      w ??= is("the end", [await post("i", 0, "End"), await post("j"), await post("j"), await post("h")], ["200 received", "409 rejected", "409 rejected replayed", "409 rejected"], full);
      if (w) return w;
      await server.close();
    }
    return null;
  } finally { console.error = real; }
}

const MUTATIONS: [string, string, string, string?][] = [
  ["an answer of 500 is kept for its key", "if (slot && status < 500) replies.set(", "if (slot) replies.set(", "http.ts"],
  ["only an answer of 200 is kept for its key", "if (slot && status < 500) replies.set(", "if (slot && status < 400) replies.set(", "http.ts"],
  ["the id stays though the step was not kept", "finally { if (!arriving.kept) (added as Map<string, number> | null)?.delete(opts.id!); }", "finally { }"],
  ["the id is taken out though the step was kept", "if (!arriving.kept) (added", "(added"],
  ["the step is said to be kept once the host was called after it", "    if (m) m.kept = true;\n    this.prune(inst);\n    this.reschedule(entity, inst, act);\n", "    this.prune(inst);\n    this.reschedule(entity, inst, act);\n    if (m) m.kept = true;\n"],
  ["a copy whose step is not kept takes out the entry of the message", "if (!p.provided && !seen.has(opts.id)) added = seen;", "if (!p.provided) added = seen;"],
  ["the id is known only after the step", "    try {\n      return this.apply(entity, inst, s, act, now, arriving, before, lineBreach, outside);\n    } finally {", "    (added as Map<string, number> | null)?.delete(opts.id!);\n    try {\n      return this.apply(entity, inst, s, act, now, arriving, before, lineBreach, outside);\n    } finally { if (arriving.kept) (added as Map<string, number> | null)?.set(opts.id!, 0);"],
  ["every id of the port is taken out", "?.delete(opts.id!)", "?.clear()"],
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-again-"));
let bad = 0;
try {
  /** the adapter and the runtime of the sources at `src`, and the program generated for them */
  const of = async (src: string, name: string): Promise<[Adapter, Runtime, Generated]> => {
    const m = buildModel(parse(SERVICE, "service"), parse(COMPONENT, "component"));
    const file = path.join(tmp, `${name}.ts`), at = (f: string) => pathToFileURL(path.join(src, "runtime", f)).href;
    fs.writeFileSync(file, generateTs(m.service, m.component!, { runtime: at("index.ts"), sources: { service: SERVICE, component: COMPONENT } }));
    const { generated } = (await import(pathToFileURL(file).href)) as { generated: Generated };
    return [(await import(at("http.ts"))) as Adapter, (await import(at("index.ts"))) as Runtime, generated];
  };
  const its = await of(SRC, "again"), says = [await wrong(...its), await keyed(...its)].filter(Boolean).join("\nFAIL ");
  if (says) { bad++; console.error(`FAIL ${says}`); } else console.log("ok   a message whose step was not kept is taken when it comes again, and one whose step was kept is a copy; no answer of 500 is kept for a key");
  for (const [k, [name, from, to, its = "index.ts"]] of MUTATIONS.entries()) {
    const dir = path.join(tmp, `m${k}`), file = path.join(dir, "runtime", its);
    fs.cpSync(SRC, dir, { recursive: true });
    const text = fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    if (text.split(from).length !== 2) throw new Error(`mutation "${name}": the text to replace does not occur once`);
    fs.writeFileSync(file, text.replace(from, () => to));
    const it = await of(dir, `a${k}`), got = its === "http.ts" ? await keyed(...it) : await wrong(...it);
    if (got) console.log(`ok   caught: ${name} (${got.split("\n")[0]})`); else { bad++; console.error(`FAIL not caught: ${name}`); }
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
process.exit(bad ? 1 : 0);
