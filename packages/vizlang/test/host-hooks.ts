// A function of the host never ends the process, and one that is only told of a step changes nothing of it: each function that the
// options of the two runtimes and of the two adapters have (their list is read from the types, so that a new one fails here until it is
// played), throwing, rejecting, or giving a promise that cannot be read, in every way to run a program. And what the caller of a step sees when a
// hook throws after the step was taken.
//
//   npx tsx test/host-hooks.ts              the hooks
//   npx tsx test/host-hooks.ts --mutations  the mutations: each must be found
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { load, loadGenerated } from "../../../test/conformance/harness.js";

const VIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** the ways to run a program: the runtime, the durable one, the adapters, and the adapters for a host that tells its callers apart */
const MODES = ["Runtime", "DurableRuntime", "serveHttp", "serveHttp, authenticated", "serveDurable", "serveDurable, authenticated"] as const;
type Mode = typeof MODES[number];
const HTTP: Mode[] = ["serveHttp", "serveHttp, authenticated", "serveDurable", "serveDurable, authenticated"], ALL: Mode[] = [...MODES];
const DURABLE: Mode[] = ["DurableRuntime", "serveDurable", "serveDurable, authenticated"], AUTH: Mode[] = ["serveHttp, authenticated", "serveDurable, authenticated"];
/** the functions of a host. `told`: only told of what is done, so that one that throws changes nothing of the step (else the step asks it
 *  for something, and its error is the step's, which is refused); `about`: what the line of a rejection names; `at`: where it is called */
const HOOKS: Record<string, { at: Mode[]; told?: true; about?: RegExp }> = {
  onViolation: { at: ALL, told: true, about: /on a refusal of 'e': property of 'few'/ },
  onBreach: { at: ALL, told: true, about: /on a breach of 'e': timer 't' is \d+ ms past its deadline/ },
  onOccurrences: { at: ["Runtime", "serveHttp", "serveHttp, authenticated"], told: true, about: /on '[ew]'/ },
  schedule: { at: ALL, told: true, about: /on timer 't' of '[ew]'/ },
  unschedule: { at: ALL, told: true, about: /on timer 't' of '[ew]'/ },
  output: { at: ["Runtime"], told: true, about: /on the message '[^']+' of '[ew]'/ },
  onNotice: { at: ["DurableRuntime", ...HTTP], told: true, about: /on the notice: ./ },
  transport: { at: ["DurableRuntime"], told: true, about: /on the messages '[^']+' of '[ew]'/ },
  onUnknown: { at: DURABLE, told: true, about: /on the messages '[^']+' of '[ew]'/ },
  onDeferred: { at: DURABLE, told: true, about: /on the messages '[^']+' of '[ew]'/ },
  onOwed: { at: DURABLE, told: true, about: /on '[ew]'/ },
  onStoreBreach: { at: DURABLE, told: true, about: /on 'z'/ },
  clock: { at: ALL }, externals: { at: ALL }, counters: { at: ALL }, fresh: { at: ALL }, instanceKey: { at: ALL },
  copies: { at: DURABLE }, outside: { at: DURABLE }, binds: { at: ["DurableRuntime"] },
  // (in process a line for each step, before anything of it; of the durable runtime, what makes the file of an export: `exports` plays it)
  trace: { at: ["Runtime", "serveHttp", "serveHttp, authenticated"], about: /on a line, or the file, of the trace$/ },
  // (of a port with a broker: `brokers` plays them)
  onBroken: { at: [] }, onNoted: { at: [] },
  // (a test's own: one that throws ends the run at that point, by design)
  hook: { at: DURABLE }, observe: { at: DURABLE },
  // (their callers hear them, with what they were to be given: `own`)
  onLost: { at: [] }, onError: { at: [] }, onRequestError: { at: [] }, authenticate: { at: [] },
};
/** those that are told of a step: over HTTP the error of one names it, and what it was called about */
const AT_STEP = ["onViolation", "onBreach", "schedule", "unschedule"];
/** every option of the runtimes and of the adapters that is a function, or a record of functions, by the types */
function hooksOfTheTypes(): string[] {
  const file = (f: string) => path.join(VIZ, "src", "runtime", f), files = [file("index.ts"), file("durable/index.ts"), file("http.ts"), file("http-frontend.ts")];
  const program = ts.createProgram(files, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, strict: true, noEmit: true, skipLibCheck: true, types: ["node"] });
  const checker = program.getTypeChecker(), found = new Set<string>(), want = new Set(["RuntimeOptions", "DurableOptions", "HttpOptions", "DurableHttpOptions", "FrontendOptions"]);
  const called = (t: ts.Type): boolean => (t.isUnion() ? t.types.some(called) : t.getCallSignatures().length > 0 || !!(t.getStringIndexType() && called(t.getStringIndexType()!)));
  for (const f of files) for (const s of program.getSourceFile(f)!.statements) {
    if (!ts.isInterfaceDeclaration(s) || !want.delete(s.name.text)) continue;
    for (const p of checker.getTypeAtLocation(s.name).getProperties()) if (called(checker.getTypeOfSymbolAtLocation(p, s))) found.add(p.name);
  }
  if (want.size) throw new Error(`no interface ${[...want].join(", ")}`);
  return [...found].sort();
}

/** the ways a function of the host fails */
const DOWN = "the host is down";
/** a source of the values of `new` that gives none twice: a step that gets one that its instance holds is refused (`runtime.new_not_fresh`) */
const values = (): (() => string) => { let n = 0; return () => `#f${++n}`; };
const odd = { get message() { throw new Error("no"); }, toString() { throw new Error("no"); }, get stack() { throw new Error("no"); } };
let one: Promise<never> | undefined;
const FAILS: Record<string, () => unknown> = {
  throws: () => { throw new Error(DOWN); },
  rejects: () => Promise.reject(new Error(DOWN)),
  "rejects, one promise for all its calls,": () => (one ??= Promise.reject(new Error(DOWN))),
  "rejects with what cannot be written": () => Promise.reject(odd as unknown as Error),
  "gives a promise that cannot be read": () => ({ get then() { throw new Error(DOWN); } }),
};

const TYPES = "type Id = opaque\ntype L = timeline\n";
const PROGRAM: [string, string] = [`${TYPES}contract C { key c: Id  message Go  message Arm  message Off  message Bad  protocol { initial I  I ? Go -> I  I ? Arm -> I  I ? Off -> I  I ? Bad -> I } }
contract B { message Out  queue 100  protocol { initial I  I ? Out -> I } }
service S { provides u: C  requires b: B  external ok(): bool  faults { loss any on b }  time { timer lag 10ms }  property few: at_most 1 u?Bad }`,
"component X for S per id: Id { var n: int[0..1000] = 0  var k: Id  var h: L  timer t  on u?Go { n = n + 1  if ok() { send b!Out } }  on u?Arm { n = n + 1  k = new  h = now(L)  start t after 20ms }  on u?Off { cancel t }  on u?Bad { }  on t { n = n + 1 } }"];
/** a program with none of what an adapter needs a hook for: a timer that asks, and two messages of one step */
const SMALL: [string, string] = [`contract C { message Go  message Arm  message Two  protocol { initial I  I ? Go -> I  I ? Arm -> I  I ? Two -> I } }
contract B { message Out  queue 100  protocol { initial I  I ? Out -> I } }
service S { provides u: C  requires b: B  external ok(): bool  time { timer lag 1000ms } }`,
"component X for S { var n: int[0..1000] = 0  timer t  on u?Go { n = n + 1 }  on u?Arm { n = n + 1  start t after 20ms }  on u?Two { send b!Out  send b!Out }  on t { if ok() { n = n + 1 } } }"];

/** a response owed within a bound: a step that finds it late tells `onViolation`, and goes on */
const OWED: [string, string] = [`contract C { message Ask  message Ping  message Ans  protocol { initial I  I ? Ask -> W  W ? Ping -> W  W ! Ans -> I } }
service S { provides u: C  time { timer lag 10ms }  property answered: after u?Ask respond u!Ans within 100ms }`, "component X for S { var n: int[0..1000] = 0  on u?Ask { }  on u?Ping { n = n + 1 } }"];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** a turn of the event loop: what was set for one before this has run */
const turn = () => new Promise<void>((r) => { setImmediate(r); });
const until = async (f: () => boolean, ms = 30_000) => { for (const end = Date.now() + ms; !f() && Date.now() < end;) await wait(5); };
const post = (url: string, target: string, id?: string): Promise<{ status: number; body: string }> => new Promise((ok) => {
  const q = http.request(`${url}${target}`, { method: "POST", agent: false, headers: { "content-type": "application/json", ...(id !== undefined ? { "message-id": id } : {}) } }, (r) => { let all = ""; r.on("data", (x) => { all += x; }); r.on("end", () => ok({ status: r.statusCode!, body: all })); });
  q.on("error", (e) => ok({ status: 0, body: String(e) })); q.setTimeout(60_000, () => { q.destroy(); }); q.end("{}");
});
/** what leaves a function of the host unheard: it would end the process */
const fell: string[] = [];
const lines: string[] = [];
const textOf = (e: Any): string => { try { return [String(e?.message ?? e), ...(e?.hookError !== undefined ? [textOf(e.hookError)] : []), ...(e?.hostError !== undefined ? [textOf(e.hostError)] : [])].join(", with "); } catch { return "what cannot be written"; } };
type Mod = { R: typeof import("../src/runtime/index.js"); D: typeof import("../src/runtime/durable/index.js"); H: typeof import("../src/runtime/http-store.js"); M: typeof import("../src/runtime/store/memory.js"); src: string };
/** a peer that answers as `how` says, request by request, and then 200 */
async function peerOf(how: (n: number) => number): Promise<{ url: string; n: () => number; close: () => void }> {
  let n = 0;
  const s = http.createServer((q, r) => { q.resume(); q.on("end", () => { const a = how(++n); if (!a) q.socket.destroy(); else r.writeHead(a, { "content-type": "application/json", ...(a === 503 ? { "retry-after": "0", "viz-store": "peer", "viz-generation": "1" } : {}) }).end(a === 503 ? "{\"outcome\":\"deferred\"}" : "{}"); }); });
  await new Promise<void>((ok) => { s.listen(0, "127.0.0.1", ok); });
  return { url: `http://127.0.0.1:${(s.address() as net.AddressInfo).port}`, n: () => n, close: () => { s.close(); s.closeAllConnections(); } };
}

interface Seen { answers: string[]; n: string; called: number; told: string[]; lines: string[]; served: boolean }
/** `to`, with every property of each of `from`, a getter as a getter */
const withAll = (to: Any, ...from: Any[]): Any => { for (const x of from) Object.defineProperties(to, Object.getOwnPropertyDescriptors(x)); return to; };
/** plays the program in the way `mode`, with the function `hook` of the host failing by `fail`; with `read`, it fails as the option is read, once the host runs */
async function play(mod: Mod, g: Any, mode: Mode, hook: string | null, fail: () => unknown, read = false): Promise<Seen> {
  const durable = DURABLE.includes(mode), served = HTTP.includes(mode), told: string[] = [], answers: string[] = [], line0 = lines.length;
  let now = 1000, called = 0, on = !read, k = 0;
  const host: Any = {
    clock: () => now, fresh: () => `#f${++k}`, instanceKey: (e: string) => `#${e}`, counters: { L: () => 5 }, externals: { ok: () => true },
    schedule: () => {}, unschedule: () => {}, onViolation: () => {}, onBreach: () => {}, onOccurrences: () => {}, onNotice: () => {},
    ...(durable ? { copies: () => false, outside: () => true, onUnknown: () => {}, onOwed: () => {}, onStoreBreach: () => {}, onDeferred: (_x: string, _h: Any, release: () => void) => { release(); }, hook: () => {}, observe: () => {} } : { trace: () => {} }),
  };
  if (durable) delete host.onOccurrences;
  if (mode === "Runtime") host.output = () => {};
  let handed = 0;
  if (mode === "DurableRuntime") Object.assign(host, { binds: () => false, transport: (h: Any) => { handed++; h.done((["taken", "lost", "unknown", "deferred"] as const)[handed - 1] ?? "taken"); } });
  const failing = (f: (...a: Any[]) => unknown) => function (this: unknown, ...a: Any[]): unknown { const r = f.apply(this, a); if (!on) return r; called++; return fail(); };
  if (hook !== null) {
    if (hook === "externals") host.externals = { ok: failing(host.externals.ok) };
    else if (hook === "counters") host.counters = { L: failing(host.counters.L) };
    else if (host[hook] && read) { const f = host[hook]; Object.defineProperty(host, hook, { enumerable: true, configurable: true, get: () => { if (!on) return f; called++; return fail(); } }); }
    else if (host[hook]) host[hook] = failing(host[hook]);
  }
  // a store with a run before, whose message is in flight; that fails once; and that gives back an older instance (what the
  // entry read first, after its own commit). Each fault is met by the
  // message meant for it alone, in its own entry (`receive`, which reads the store before it returns): an entry of the adapter's own, a
  // wake or an answer of the peer, comes before or after that message as the machine has it, and one that met the fault first would
  // take it away. (Both orders are right ones of the runtime: the entry that meets a fault is the one that fails)
  const store = new mod.M.MemoryStore();
  if (durable) { const before = new mod.D.DurableRuntime(g, { store, generation: 1, clock: () => 1000, counters: { L: () => 5 }, externals: { ok: () => true }, instanceKey: (e) => `#${e}`, onNotice: () => {}, transport: () => {} }); before.start(); before.receive("w", "u", "Go", [], { id: "0", key: "#w" }); }
  let cut = false, stale = false, old: unknown, within = false;
  const shaky = new Proxy(store, { get: (o, key) => { const f = Reflect.get(o, key) as unknown; return key === "read" ? (x: string) => { if (cut && within && x === "e") { cut = false; throw new Error("EIO"); } return x === "z" && within && stale ? (old ??= o.read(x)) : o.read(x); } : typeof f === "function" ? (f as (...a: unknown[]) => unknown).bind(o) : f; } });
  const peer = served ? await peerOf((n) => (n <= 4 ? 0 : n === 5 ? 503 : 200)) : null;
  const o: Any = { peers: { b: peer?.url }, retryDelay: 5, onLost: () => {}, onError: (e: unknown) => { told.push(textOf(e)); }, onRequestError: (e: unknown) => { told.push(textOf(e)); }, ...(AUTH.includes(mode) ? { authenticate: () => "me" } : {}) };
  let rt: Any, send: (x: string, m: string, id: string) => Promise<string>, close: () => Promise<void> | void = () => {};
  const guard = (f: () => void) => { try { f(); } catch (e) { told.push(textOf(e)); } };
  try {
    if (mode === "Runtime") {
      rt = new mod.R.Runtime(g, host);
      send = (x, m, id) => { let d: Any; try { d = rt.receive(x, "u", m, [], { id, key: `#${x}` }); } catch (e) { told.push(textOf(e)); d = rt.takenDespite(x, e) ?? { outcome: "violation" }; } return Promise.resolve(d.outcome !== "violation" ? d.outcome : "refused"); };
    } else if (mode === "DurableRuntime") {
      rt = new mod.D.DurableRuntime(g, withAll({ store: shaky, generation: 2 }, host));
      guard(() => rt.start());
      send = async (x, m, id) => { let d: Any; guard(() => rt.receive(x, "u", m, [], { id, key: `#${x}`, retry: true, ack: (a: Any) => { d = a; } })); await turn(); guard(() => rt.wake(x)); return d && d.outcome !== "violation" ? d.outcome : "refused"; };
    } else {
      const s: Any = durable ? await mod.H.serveDurable(g, withAll({ store: shaky, generation: 2, peerAuth: "none" }, host, o)) : await mod.H.serveHttp(g, host, o);
      rt = s.runtime; close = () => Promise.race([s.close().catch(() => {}), wait(1000)]) as Promise<void>;
      // (each is sent again under its id, as a client does that has seen no answer)
      send = async (x, m, id) => { const a = await post(s.url, `/v0/${x}/u/${m}`, id), b = await post(s.url, `/v0/${x}/u/${m}`, id); return a.status === 200 && b.status === 200 ? JSON.parse(a.body).outcome : a.status >= 500 ? "refused" : `${a.status}, then ${b.status}`; };
    }
    if (durable) { const receive = rt.receive; rt.receive = function (this: unknown, ...a: Any[]) { within = true; try { return receive.apply(this, a); } finally { within = false; } }; }
    on = true;
    const say = async (x: string, m: string, id: string) => { answers.push(`${m} ${await send(x, m, id)}`); };
    await say("e", "Go", "1"); await say("e", "Arm", "2"); now = 9000; await say("e", "Go", "3"); await say("e", "Off", "4");
    await say("e", "Bad", "5"); await say("e", "Bad", "6"); await say("e", "Go", "7"); await say("e", "Go", "8");
    if (durable) {
      cut = true; await say("e", "Go", "9"); if (cut) answers.push("the fault was met by no message"); cut = false;
      await say("w", "Go", "1"); await say("w", "Go", "2");
      await say("z", "Go", "1"); stale = true; await say("z", "Go", "2"); await say("z", "Go", "3");
    }
    // (those that the answers of the peer call: the first is waited for, and then, for a while, the peer's answers to the other messages)
    if (peer && hook && ["onNotice", "onUnknown", "onDeferred", "copies"].includes(hook)) { await until(() => called > 0); await until(() => peer.n() >= (durable ? 11 : 9), 1500); }
    on = false;
    const last = await send("y", "Go", "99");
    const n = JSON.stringify(rt.snapshot("e")?.variables?.n);
    await wait(5);
    return { answers, n, called, told, lines: lines.slice(line0), served: last === "received" };
  } finally { on = false; await close(); peer?.close(); }
}

/** the four that their callers hear themselves: called so too, and told with what they were to be given */
async function own(mod: Mod, small: Any, must: (ok: boolean, what: string) => void): Promise<void> {
  for (const mode of HTTP) for (const [how, fail] of Object.entries(FAILS)) {
    const durable = DURABLE.includes(mode), peer = await peerOf(() => 400), at = lines.length, calls: Record<string, number> = {}, was = fell.length;
    const f = (name: string) => () => { calls[name] = (calls[name] ?? 0) + 1; return fail(); };
    const host: Any = { externals: { ok: () => { throw new Error("the timer's own"); } }, onNotice: () => {}, onBreach: () => {}, onViolation: () => {} };
    const o: Any = { peers: { b: peer.url }, attempts: 1, retryDelay: 5, onError: f("onError"), onLost: f("onLost"), onRequestError: f("onRequestError"), ...(AUTH.includes(mode) ? { authenticate: f("authenticate") } : {}) };
    const open = (more: Any): Promise<Any> => (durable ? mod.H.serveDurable(small, { store: new mod.M.MemoryStore(), generation: 1, peerAuth: "none", ...host, ...o, ...more }) : mod.H.serveHttp(small, host, { ...o, ...more })) as Promise<Any>;
    const s = await open({ authenticate: undefined });
    const a = await post(s.url, "/v0/e/u/Arm", "1"), two = await post(s.url, "/v0/e/u/Two", "2");
    await until(() => !!calls.onError && (durable || calls.onLost >= 2)); await wait(5);
    must(a.status === 200 && two.status === 200, `${mode}: onError and onLost, ${how}: the steps are answered ${a.status}, ${two.status}`);
    const its = lines.slice(at), left = fell.length;
    must(left === was, `${mode}: onError and onLost, ${how}: one ends the process (${fell.slice(was).join("; ")})`);
    must(its.some((l) => /onError (threw|rejected with) .* on: the timer's own/.test(l)), `${mode}: onError ${how}: told by ${JSON.stringify(its)}`);
    if (!durable) must(its.filter((l) => /onLost (threw|rejected with) .* for message '/.test(l)).length === 2, `${mode}: onLost ${how}: told by ${JSON.stringify(its)}`);
    await s.close(); peer.close();
    if (AUTH.includes(mode)) {
      const b = await open({}), r = await post(b.url, "/v0/e/u/Go", "3"), n = lines.length;
      await until(() => lines.length >= n && !!calls.onRequestError); await wait(5);
      must(r.status === 500 && !!calls.authenticate && !!calls.onRequestError, `${mode}: authenticate ${how}: answered ${r.status}`);
      must(fell.length === left, `${mode}: onRequestError and authenticate, ${how}: one ends the process (${fell.slice(left).join("; ")})`);
      must(lines.slice(at).some((l) => /onRequestError (threw|rejected with) .* on: /.test(l)), `${mode}: onRequestError ${how}: told by ${JSON.stringify(lines.slice(at))}`);
      await b.close();
    }
  }
}

/** what the caller of a step sees when a function of the host throws once the step is taken, and what is left of the step's work */
async function taken(mod: Mod, small: Any, must: (ok: boolean, what: string) => void): Promise<void> {
  const down = () => { throw new Error(DOWN); }, thrown = (f: () => unknown): unknown => { try { f(); } catch (e) { return e; } return undefined; };
  // in process: the error, and the delivery of the step beside it; every message is handed out all the same
  const out: string[] = [];
  let bad = true;
  const rt = new mod.R.Runtime(small, { clock: () => 0, externals: { ok: () => { throw new Error("no answer"); } }, output: (m) => { out.push(m.id); if (bad) down(); }, schedule: () => {} });
  const at = lines.length, e = thrown(() => rt.receive("e", "u", "Two", [])), d = rt.takenDespite("e", e);
  must(textOf(e) === DOWN && d?.outcome === "received" && d.sent.length === 2 && d.sent.map((m) => m.id).join() === out.join(), `an output that throws: ${textOf(e)}, the delivery ${JSON.stringify(d)}, handed ${out.join()}`);
  must(lines.slice(at).filter((l) => l.includes(`output threw ${DOWN} on the message '${out[1]}' of 'e'`)).length === 1 && lines.length === at + 1, `the second error of a step is told by ${JSON.stringify(lines.slice(at))}`);
  must(rt.takenDespite("e", new Error(DOWN)) === undefined && rt.takenDespite("f", e) === undefined, "another error, or another instance, has the delivery");
  bad = false;
  rt.receive("e", "u", "Go", []);
  must(rt.takenDespite("e", e) === undefined, "the error of an entry before has the delivery");
  // a timer that `schedule` threw at: due, asked for again by the next step, and fired as that one
  const asked: Any[] = [];
  let up = false;
  const st = new mod.R.Runtime(small, { clock: () => 0, externals: { ok: () => true }, output: () => {}, schedule: (t) => { asked.push(t); if (!up) down(); } });
  const e2 = thrown(() => st.receive("e", "u", "Arm", []));
  must(textOf(e2) === DOWN && st.takenDespite("e", e2)?.outcome === "received" && asked.length === 1, `a schedule that throws: ${textOf(e2)}, asked ${asked.length} times`);
  up = true;
  st.receive("e", "u", "Go", []); st.receive("e", "u", "Go", []);
  must(asked.length === 2 && asked[1].at === asked[0].at && asked[1].generation > asked[0].generation, `the timer is asked for again: ${JSON.stringify(asked)}`);
  // a step that was not taken is none
  let at50 = 0;
  const no = new mod.R.Runtime(small, { clock: () => at50, externals: { ok: () => { throw new Error("no answer"); } }, output: () => {}, schedule: (t) => { asked.push(t); } });
  no.receive("e", "u", "Arm", []);
  at50 = 50;
  const e3 = thrown(() => no.fire("e", "t", asked[asked.length - 1].generation));
  must(textOf(e3) === "no answer" && no.takenDespite("e", e3) === undefined, `a step refused by its external: ${textOf(e3)}`);
  // the breach of a step, whose report throws, beside what the step threw itself: a refusal, and an error of its work once it was taken
  let at5 = 0;
  const both = new mod.R.Runtime(small, { clock: () => at5, externals: { ok: () => { throw new Error("no answer"); } }, output: () => {}, onBreach: () => { throw new Error("no report"); }, schedule: (t) => { asked.push(t); if (at5) down(); } });
  both.receive("e", "u", "Arm", []); both.receive("f", "u", "Arm", []);
  at5 = 5000;
  const e4 = thrown(() => both.fire("e", "t", asked[asked.length - 2].generation)) as Any, e5 = thrown(() => both.receive("f", "u", "Arm", [])) as Any, says = (x: Any) => `${x?.name}, cause ${textOf(x?.cause)}, hookFailed ${String(x?.hookFailed)}, hookError ${textOf(x?.hookError)}`;
  must(says(e4) === "StepError, cause no answer, hookFailed true, hookError no report" && both.takenDespite("e", e4) === undefined, `a step refused after a breach that onBreach throws at: ${says(e4)}`);
  must(says(e5) === `StepError, cause ${DOWN}, hookFailed true, hookError no report` && both.takenDespite("f", e5)?.outcome === "received", `a step whose schedule and onBreach throw: ${says(e5)}`);
  // serveHttp, the host's own schedule throwing: the request is answered by its delivery, the host is told what holds, and is asked again
  for (const authenticate of [undefined, () => "me"]) {
    const told: unknown[] = [], arms: Any[] = [];
    let ready = false;
    const s = await mod.H.serveHttp(small, { clock: () => 0, externals: { ok: () => true }, onNotice: () => {}, schedule: (t) => { arms.push(t); if (!ready) down(); } }, { peers: {}, onRequestError: (x) => { told.push(x); }, ...(authenticate ? { authenticate } : {}) });
    const a = await post(s.url, "/v0/e/u/Arm", "1"), b = await post(s.url, "/v0/e/u/Arm", "1");
    const n = s.runtime.snapshot("e").variables.n, mode = authenticate ? "serveHttp, authenticated" : "serveHttp";
    must(a.status === 200 && b.status === 200 && n === 1, `${mode}: a schedule that throws is answered ${a.status}, its retry ${b.status}, and the step ran ${String(n)} times`);
    must(told.length === 1 && /^schedule threw the host is down on timer 't' of 'e': it is due in the runtime and may be armed by nobody, and the instance's next step asks for it again$/.test(textOf(told[0])) && textOf((told[0] as Error).cause) === DOWN, `${mode}: a schedule that throws is told so: ${told.map(textOf).join("; ")}`);
    ready = true;
    await post(s.url, "/v0/e/u/Go", "2");
    must(arms.length === 2 && arms[1].at === arms[0].at, `${mode}: the timer is asked for again: ${JSON.stringify(arms)}`);
    await s.close();
  }
}

/** a program that opens conversations past the `max` of its port, which the runtime itself tells the host in a notice */
const MAX: [string, string] = [`type K = opaque
contract C { key k: K  message Open  message Done  protocol { initial I  I ? Open -> O  O ! Done -> F } }
service S { provides p: C max 1 }`, "component X for S { on p[k]?Open { send p[k]!Done } }"];

/** what has no request and no timer of the adapter to be told with: a notice of the runtime, and the hooks of a step that the host takes itself,
 *  or that the adapter takes as it wakes an instance: what `schedule` and `unschedule` throw is given to `onError` with their timer, or, for a
 *  host with none, as what the others throw, to standard error */
async function alone(mod: Mod, g: Any, max: Any, must: (ok: boolean, what: string) => void): Promise<void> {
  for (const mode of HTTP) {
    const durable = DURABLE.includes(mode), auth: Any = AUTH.includes(mode) ? { authenticate: () => "me" } : {};
    const serve = (gen: Any, host: Any, o: Any): Promise<Any> => (durable ? mod.H.serveDurable(gen, { store: new mod.M.MemoryStore(), generation: 1, peerAuth: "none", ...host, ...auth, ...o }) : mod.H.serveHttp(gen, host, { ...auth, ...o })) as Promise<Any>;
    let calls = 0;
    // (a peer that never answers: a message to it is not settled, so the conversation counts. The hand-off gives up soon: the
    // requests are all made before this function waits, and `close` waits for the hand-off, by default 10 s)
    const mute = net.createServer((c) => { c.on("error", () => {}); }).unref();
    await new Promise<void>((ok) => { mute.listen(0, "127.0.0.1", ok); });
    const at = lines.length, was = fell.length, s = await serve(max, { clock: () => 0, onNotice: () => { calls++; return Promise.reject(new Error(DOWN)); } }, { peers: { p: `http://127.0.0.1:${(mute.address() as net.AddressInfo).port}` }, timeout: 50, attempts: 1, onLost: () => {}, onUnknown: () => {} });
    for (let i = 0; i < 80 && calls < 2; i++) s.runtime.receive("e", "p", "Open", [], { id: String(i), key: `#${i}` });
    await wait(5);
    const its = lines.slice(at).filter((l) => l.includes(`onNotice rejected with ${DOWN} on the notice: `)).length;
    must(calls > 0 && its === calls && fell.length === was, `${mode}: a notice of the runtime whose onNotice rejects: ${calls} calls are told ${its} times`);
    await s.close(); mute.close();
    for (const has of [true, false]) {
      let now = 1000;
      const told: [string, Any][] = [], given: Any[] = [], l0 = lines.length, down = (t: Any) => { given.push(t); throw new Error(DOWN); };
      const r = await serve(g, { clock: () => now, counters: { L: () => 5 }, externals: { ok: () => false }, instanceKey: (e: string) => `#${e}`, fresh: values(), onNotice: () => {}, onViolation: () => {}, schedule: down, unschedule: down, onBreach: () => { throw new Error(DOWN); } },
        { peers: {}, retryDelay: 5, ...(has ? { onError: (e: unknown, t: Any) => { told.push([textOf(e), t]); } } : {}) });
      const again = durable ? "the next restart asks for it again" : "the instance's next step asks for it again", what = (hook: string) => `${hook} threw ${DOWN} on timer 't' of 'e'${hook === "schedule" ? `: it is due in the runtime and may be armed by nobody, and ${again}` : ""}`;
      const a = r.runtime.receive("e", "u", "Arm", [], { id: "1" }), sync = told.length, b = r.runtime.receive("e", "u", "Off", [], { id: "2" });
      await turn();
      // (over serveHttp the step that cancels it asks for the timer no more)
      const want = [what("schedule"), what("unschedule")], says = has ? told.map(([e]) => e) : lines.slice(l0).map((l) => l.replace("viz runtime: ", ""));
      must(a.outcome === "received" && b.outcome === "received" && sync === 0 && says.join() === want.join() && (!has || told.every(([, t], k) => t === given[k]) && lines.length === l0),
        `${mode}: the host's own step whose schedule throws, ${has ? "with onError" : "with no onError"}: told by ${JSON.stringify(says)}${has ? "" : ", on standard error"}`);
      r.runtime.receive("f", "u", "Arm", [], { id: "3" });
      now = 9000;
      const l1 = lines.length;
      r.runtime.receive("f", "u", "Go", [], { id: "4" });
      await turn();
      must(lines.slice(l1).filter((l) => l.startsWith(`viz runtime: onBreach threw ${DOWN} on a breach of 'f': `)).length === 1, `${mode}: the host's own step whose onBreach throws: told by ${JSON.stringify(lines.slice(l1))}`);
      if (durable) {
        const l2 = lines.length, t2 = told.length, n = given.length;
        r.runtime.owe("f");
        await until(() => given.length > n); await turn();
        const mine = has ? told.slice(t2).map(([e]) => e) : lines.slice(l2);
        must(mine.length > 0 && mine[0] === `${has ? "" : "viz runtime: a wake of 'f': "}${what("schedule").replace("'e'", "'f'")}` && (!has || lines.length === l2), `${mode}: a wake whose schedule throws, ${has ? "with onError" : "with no onError"}: told by ${JSON.stringify(mine)}`);
      }
      await r.close();
    }
  }
}

/** a host whose `onError` steps the instance again while what arms its timer is down: each report comes in a turn of the event loop of its
 *  own, so that timers and requests are served between two of them; and `close` resolves once each error met before it is told */
async function turns(mod: Mod, g: Any, must: (ok: boolean, what: string) => void): Promise<void> {
  for (const mode of HTTP) for (const by of DURABLE.includes(mode) ? ["schedule"] : ["schedule", "clock"]) {
    // (the clock: that of the adapter, as it reads it to arm the timer, after the step has made a fresh value)
    let down = false, calls = 0, again = true, k = 0, now = 1000;
    const value = values(), host: Any = { clock: () => { if (down) throw new Error(DOWN); return now; }, counters: { L: () => 5 }, externals: { ok: () => false }, instanceKey: (e: string) => `#${e}`, fresh: () => { down = by === "clock"; return value(); }, onNotice: () => {}, onBreach: () => {}, onViolation: () => {}, unschedule: () => {},
      ...(by === "schedule" ? { schedule: () => { throw new Error(DOWN); } } : {}) };
    const o: Any = { peers: {}, retryDelay: 60_000, onError: () => { calls++; if (again && calls < 50) arm(); }, ...(AUTH.includes(mode) ? { authenticate: () => "me" } : {}) };
    const open = async (): Promise<Any> => { down = false; return DURABLE.includes(mode) ? await mod.H.serveDurable(g, { store: new mod.M.MemoryStore(), generation: 1, peerAuth: "none", ...host, ...o }) : await mod.H.serveHttp(g, host, o); };
    let s = await open();
    const arm = () => { down = false; now++; s.runtime.receive("e", "u", "Arm", [], { id: String(++k) }); down = false; };
    arm();
    const at: number[] = [calls];
    for (let i = 0; i < 3; i++) { await turn(); at.push(calls); }
    must(at.join() === "0,1,2,3", `${mode}: an onError that steps the instance again while its ${by} is down is called ${at.join(", ")} times by the turns of the event loop`);
    again = false; await s.close();
    for (const where of ["a timer's turn", "a turn of setImmediate"]) {
      s = await open();
      if (where !== "a timer's turn") await turn(); else await wait(1);
      calls = 0; arm();
      await s.close();
      must(calls === 1, `${mode}: a step whose ${by} is down, then close, in ${where}: onError is called ${calls} times when close resolves`);
    }
  }
  // `onLost`: a message on a port with no peer URL is lost at once, and so is the one that a step taken there sends
  for (const mode of ["serveHttp", "serveHttp, authenticated"] as Mode[]) {
    let calls = 0, most = 50, k = 0;
    const s: Any = await mod.H.serveHttp(g, { clock: () => 1000, counters: { L: () => 5 }, externals: { ok: () => true }, instanceKey: (e: string) => `#${e}`, fresh: values(), onNotice: () => {}, onBreach: () => {}, onViolation: () => {} },
      { peers: {}, onLost: () => { if (++calls < most) go(); }, ...(AUTH.includes(mode) ? { authenticate: () => "me" } : {}) } as Any);
    const go = () => { s.runtime.receive("e", "u", "Go", [], { id: String(++k) }); };
    go();
    const at: number[] = [calls];
    for (let i = 0; i < 3; i++) { await turn(); at.push(calls); }
    must(at.join() === "0,1,2,3", `${mode}: an onLost that steps the instance again, whose message is lost again, is called ${at.join(", ")} times by the turns of the event loop`);
    most = calls + 4;
    await s.close();
    must(calls === most && calls === k, `${mode}: close, while onLost sends again what is lost: ${k} messages are lost, and onLost was called ${calls} times when close resolves`);
  }
  // `idle`, `settled` and `settleMessage` resolve once `onLost` was called: what its fallback delivered is in the state that the host then
  // exports, as docs/spec.md has a host take an instance out; and an onLost that awaits them does not wait for itself
  const silent = net.createServer((c) => { c.on("error", () => {}); }).listen(0, "127.0.0.1");
  await new Promise<void>((r) => { silent.once("listening", r); });
  for (const mode of ["serveHttp", "serveHttp, authenticated"] as Mode[]) for (const by of ["idle", "settled", "settleMessage"] as const) {
    let calls = 0, k = 0, within: Promise<unknown> | undefined;
    const host: Any = { clock: () => 1000, counters: { L: () => 5 }, externals: { ok: () => true }, instanceKey: (e: string) => `#${e}`, fresh: values(), onNotice: () => {}, onBreach: () => {}, onViolation: () => {}, schedule: () => { if (by === "idle") throw new Error(DOWN); }, unschedule: () => {} };
    const step = (msg: string): Any => s.runtime.receive("e", "u", msg, [], { id: String(++k) });
    let told = 0;
    const s: Any = await mod.H.serveHttp(g, host, { peers: by === "settleMessage" ? { b: `http://127.0.0.1:${(silent.address() as net.AddressInfo).port}` } : {}, onError: () => { told++; }, ...(AUTH.includes(mode) ? { authenticate: () => "me" } : {}),
      onLost: (o: Any) => { calls++; step("Arm"); within = Promise.all([s.idle(), s.settled(o.id)]); } } as Any);
    const id = step("Go").sent[0].id as string;
    if (by === "settleMessage") await turn();
    await (by === "idle" ? s.idle() : by === "settled" ? s.settled(id) : s.settleMessage(id, "lost", "the operator's word"));
    const at = calls, errors = told, state = s.runtime.exportInstance("e");
    s.runtime.importInstance("e", null);
    for (let i = 0; i < 3; i++) await turn();
    s.runtime.importInstance("e", state);
    const n = s.runtime.snapshot("e").variables.n;
    must(at === 1 && n === 2, `${mode}: a message is lost, then ${by} resolves: onLost was called ${at} times, and once the instance is taken out and put back it has taken ${n} messages of 2`);
    if (by === "idle") must(errors === 1, `${mode}: a fallback whose schedule is down, then idle resolves: onError was called ${errors} times`);
    const ends = await Promise.race([Promise.resolve(within).then(() => true), wait(2000).then(() => false)]);
    must(ends, `${mode}: an onLost that awaits idle and settled of its own message, by ${by}: they never resolve`);
    await s.close();
  }
  silent.close();
  // a step that the host takes while `close` waits, whose schedule throws: `onError` has it when close resolves
  for (const mode of HTTP) {
    let calls = 0, left = 0, lost = 0, k = 0, s: Any;
    const step = (msg: string) => { s.runtime.receive("e", "u", msg, [], { id: String(++k) }); };
    const host: Any = { clock: () => 1000 + k, counters: { L: () => 5 }, externals: { ok: () => true }, instanceKey: (e: string) => `#${e}`, fresh: values(), onNotice: () => {}, onBreach: () => {}, onViolation: () => {}, schedule: () => { throw new Error(DOWN); } };
    const o: Any = { peers: {}, onError: () => { calls++; if (left) { left--; step("Arm"); } }, onLost: () => { lost++; step("Arm"); }, ...(AUTH.includes(mode) ? { authenticate: () => "me" } : {}) };
    s = DURABLE.includes(mode) ? await mod.H.serveDurable(g, { store: new mod.M.MemoryStore(), generation: 1, peerAuth: "none", ...host, ...o }) : await mod.H.serveHttp(g, host, o);
    if (!DURABLE.includes(mode)) {
      step("Go"); await s.close();
      must(lost === 1 && calls === 1, `${mode}: close, while an onLost takes a step whose schedule is down: onLost is called ${lost} times and onError ${calls} when close resolves`);
      s = await mod.H.serveHttp(g, host, o); calls = 0;
    }
    left = 3; step("Arm");
    await s.close({ stop: false }); // (a run that has stopped takes no step)
    must(calls === 4, `${mode}: close, while onError takes a step again whose schedule is down: onError is called ${calls} times of 4 when close resolves`);
  }
  // `ended` of a transport that asks, after an answer whose commit failed, whether its attempt goes on, while the store cannot be read: it wakes
  // the instance, which hands the unit to an attempt that ends so too
  {
    let writes = true, reads = true, ended = 0;
    const store = new Proxy(new mod.M.MemoryStore(), { get: (o, key) => { const f = Reflect.get(o, key) as unknown; return typeof f !== "function" ? f : (...a: unknown[]): unknown => { if (key === "commit" && !writes || key === "read" && !reads) throw new Error("EIO"); return (f as (...a: unknown[]) => unknown).apply(o, a); }; } });
    const rt: Any = new mod.D.DurableRuntime(g, { store, generation: 1, clock: () => 1000, counters: { L: () => 5 }, externals: { ok: () => true }, instanceKey: (e) => `#${e}`, fresh: values(), onNotice: () => {}, onUnknown: () => {}, onOwed: () => {}, transport: (h: Any) => {
      h.ended = () => { if (++ended < 50) rt.wake("e"); };
      queueMicrotask(() => { writes = false; try { h.done("taken"); } catch { /* the store's */ } writes = true; reads = false; h.live(); reads = true; });
    } });
    rt.start(); rt.receive("e", "u", "Go", [], { id: "1", key: "#e" });
    const at: number[] = [ended];
    for (let i = 0; i < 3; i++) { await turn(); at.push(ended); }
    // (the first attempt ends in a microtask, once the first turn is asked for)
    must(at.join() === "0,0,1,2", `DurableRuntime: a hand-off's ended that wakes the instance, whose next attempt ends too, is called ${at.join(", ")} times by the turns of the event loop`);
  }
}

/** programs whose counter `H` goes back at every entry, a breach that has its `onBreach` called whatever becomes of the message */
const ENDS: [string, string] = [`type H = timeline
type Id = opaque
contract U { message Go  message At(t: H[0..1])  message Bad  message Ask  message No  protocol { initial I  I ? Go -> I  I ? At -> I  I ? Bad -> I  I ? Ask -> I  I ? No -> J  J ? Go -> J } }
contract K { key k: Id  message Open  message Done  protocol { initial I  I ? Open -> O  O ! Done -> F } }
contract X { key exchange  message Q  message A  protocol { initial I  I ? Q -> W  W ! A -> F } }
service S { provides u: U  provides p: K max 1  requires x: X  external ok(): bool  property few: at_most 1 u?Bad }`,
"component X for S { var h: H  var n: int[0..1000] = 0  on u?Go { n = n + 1  h = now(H)  send x!Q }  on u?At(t) { n = n + 1 }  on u?Bad { n = n + 1 }  on u?Ask { if ok() { n = n + 1 } }  on u?No { n = n + 1 }  on p[k]?Open { send p[k]!Done }  on x?A { n = n + 1 } }"];
const WORK: [string, string] = [`contract U { message Arm  message Off  protocol { initial I  I ? Arm -> I  I ? Off -> I } }
contract X { message Q  queue 9  protocol { initial I  I ? Q -> I } }
service S { provides u: U  requires x: X  time { timer lag 10ms } }`, "component C for S { timer A  timer B  on u?Arm { start A after 5ms  start B after 6ms  send x!Q }  on u?Off { cancel A  cancel B  send x!Q }  on A { }  on B { } }"];
const DAYS: [string, string] = [`type Day = date 1d in @2027-01-01 .. @2027-01-04 zone +00:00
contract U { message Go  protocol { initial I  I ? Go -> I } }
service S { provides u: U  time { timer lag 10ms } }`, "component X for S { var d: Day  on u?Go { d = now(Day) } }"];
const CLAUSES: [string, string] = [`type Id = opaque
contract E { key fresh k: Id  message Ask  message Yes  message Late  protocol { initial I  I ? Ask -> W  W ! Yes -> E  W ! Late -> E }  request Ask -> Yes within 1h else Late }
service S { provides u: E max 2  time { timer lag 10ms } }`, "component X for S { on u[k]?Ask { send u[k]!Yes } }"];

/** `takenDespite` for each way in which an entry ends whose `onBreach` throws: the delivery of a step that was committed, whatever it says of
 *  the message, and nothing for an entry with no such step */
async function ends(mod: Mod, tmp: string, must: (ok: boolean, what: string) => void): Promise<void> {
  const g = await loadGenerated(load(...ENDS), tmp, "ends"), days = await loadGenerated(load(...DAYS), tmp, "days"), clauses = await loadGenerated(load(...CLAUSES), tmp, "clauses");
  let what = "", on = false, d0: Any;
  const boom = (_x: string, _b: string[], d?: Any) => { if (on) { d0 = d; throw new Error(DOWN); } };
  /** the entry `f` ends as `outcome`, its step `committed` or not */
  const plays = (rt: Any, how: string, outcome: string, committed: boolean, f: () => Any) => {
    what = how; on = true; d0 = undefined;
    const v = rt.version("e");
    let e: unknown, r: Any;
    try { r = f(); } catch (x) { e = x; } finally { on = false; }
    const its = rt.takenDespite("e", e), ran = rt.version("e") !== v;
    must(e !== undefined && textOf(e) === DOWN && d0?.outcome === outcome && ran === committed, `an entry that ends ${what}: ${e === undefined ? `returned ${r?.outcome}` : textOf(e)}, ${String(d0?.outcome)}, ${ran ? "" : "not "}committed`);
    must(committed ? its !== undefined && its === d0 : its === undefined, `takenDespite of an entry that ends ${what}: ${its ? `the delivery of a message ${its.outcome}` : "none"}, its step ${ran ? "" : "not "}committed`);
  };
  let h = 1_000_000;
  const sent: Any[] = [], rt: Any = new mod.R.Runtime(g, { counters: { H: () => (on ? (h -= 10) : h) }, externals: { ok: (() => 7) as Any }, output: (m) => { sent.push(m); }, onBreach: boom });
  const u = (m: string, v: unknown[] = [], o: Any = {}) => () => rt.receive("e", "u", m, v, o);
  u("Go")();
  const key = sent[0].key as string;
  rt.receive("e", "x", "A", [], { id: "a1", key });
  plays(rt, "discarded, a reply of a closed exchange", "discarded", false, () => rt.receive("e", "x", "A", [], { id: "a2", key }));
  // (the step rejects it, as it does an instant outside its window: f6b-proof.md, "A rejected message")
  plays(rt, "rejected in a step, a value outside its window", "rejected", true, u("At", [5]));
  plays(rt, "refused, an external that answers no boolean", "violation", false, u("Ask"));
  u("Bad")();
  plays(rt, "refused, by a property", "violation", false, u("Bad"));
  for (let i = 0; ; i++) if (rt.receive("e", "p", "Open", [], { id: `o${i}`, key: `#${i}` }).outcome === "deferred" || i > 500) break;
  plays(rt, "deferred, too many conversations", "deferred", false, () => rt.receive("e", "p", "Open", [], { id: "o", key: "#o" }));
  plays(rt, "taken", "received", true, u("Go"));
  u("No")();
  plays(rt, "rejected by the protocol, in a step", "rejected", true, u("Bad"));
  let now = Date.UTC(2027, 0, 2);
  const dt: Any = new mod.R.Runtime(days, { clock: () => now, output: () => {}, onBreach: boom });
  dt.receive("e", "u", "Go", []);
  now = Date.UTC(2027, 0, 6);
  plays(dt, "refused, the clock outside the dates", "violation", false, () => dt.receive("e", "u", "Go", []));
  const ct: Any = new mod.R.Runtime(clauses, { clock: () => 0, output: () => {}, schedule: () => {}, onBreach: boom }), ask = (id: string, k: string) => () => ct.receive("e", "u", "Ask", [], { id, key: k });
  ask("1", "#1")();
  plays(ct, "rejected, an id used again", "rejected", false, ask("1", "#2"));
  plays(ct, "rejected, a key used again", "rejected", false, ask("2", "#1"));
  // what is left of the work of a step whose `schedule` or `unschedule` throws: each timer is asked for, or dropped, and the message is handed out
  const work = await loadGenerated(load(...WORK), tmp, "work"), did: string[] = [], down = (hook: string) => () => { did.push(hook); throw new Error(DOWN); };
  const wt: Any = new mod.R.Runtime(work, { clock: () => 0, output: () => { did.push("output"); }, schedule: down("schedule"), unschedule: down("unschedule") });
  for (const [m, hook] of [["Arm", "schedule"], ["Off", "unschedule"]]) {
    did.length = 0;
    let e: unknown;
    try { wt.receive("e", "u", m, []); } catch (x) { e = x; }
    must(textOf(e) === DOWN && wt.takenDespite("e", e)?.outcome === "received" && did.join() === `${hook},${hook},output`, `the work left of a step whose ${hook} throws: ${textOf(e)}, called ${did.join()}`);
  }
}

/** what is written to the options of a runtime, or to a record they hold, goes to the host's own object, where it is read from */
/** the error of a function of the host: its own text, which a host prints, has no control character, of what it was called about or of what it threw; and a line of standard error with it is escaped once, with one word of how */
async function names(mod: Mod, small: Any, must: (ok: boolean, what: string) => void): Promise<void> {
  const K = await import(pathToFileURL(path.join(mod.src, HOOKS_TS)).href) as typeof import("../src/runtime/hooks.js"), odd = "a\u001b[2J\\u0041\"\u202e", NOTE = " (written as in a JSON string:";
  const told = (make: () => string): string => { const at = lines.length; K.line(make); return lines.slice(at).join("\n"); }, count = (l: string) => l.split(NOTE).length - 1, back = (l: string): string => { try { return JSON.parse(`"${l.slice(0, l.indexOf(NOTE))}"`) as string; } catch { return ""; } };
  const inner = new K.HookError("onOwed", [odd], new Error("down"));
  for (const [what, e, raw] of [["what it was called about", new K.HookError("onNotice", [odd], new Error("down")), `onNotice threw down on the notice: ${odd}`], ["what it threw", new K.HookError("onNotice", ["n"], new Error(odd)), `onNotice threw ${odd} on the notice: n`],
    ["both", new K.HookError("onNotice", [odd], new Error(odd)), `onNotice threw ${odd} on the notice: ${odd}`], ["an error of the same kind", new K.HookError("onNotice", [odd], inner), `onNotice threw onOwed threw down on '${odd}' on the notice: ${odd}`]] as [string, Error, string][]) {
    must(!/[\p{Cc}\p{Bidi_Control}]/u.test(e.message) && count(e.message) === 1 && back(e.message) === raw, `a HookError, an odd name in ${what}: its text is ${JSON.stringify(e.message)}`);
    for (const [at, make, whole] of [["its text", () => `viz runtime: ${e.message}`, `viz runtime: ${raw}`], ["it, after an odd name", () => `viz runtime: ${odd}: ${K.say(e)}`, `viz runtime: ${odd}: ${raw}`]] as [string, () => string, string][]) {
      const l = told(make);
      must(count(l) === 1 && back(l) === whole, `a HookError, an odd name in ${what}: a line with ${at} is ${JSON.stringify(l)}`);
    }
  }
  // (with others, in the one error that holds them)
  const { SeveralErrors } = await import(pathToFileURL(path.join(mod.src, "runtime/errors.ts")).href) as typeof import("../src/runtime/errors.js"), all = new SeveralErrors([inner, new Error(odd)]), raw = `onOwed threw down on '${odd}'; ${odd}`;
  must(!/[\p{Cc}\p{Bidi_Control}]/u.test(all.message) && count(all.message) === 1 && back(all.message) === raw, `several errors, a HookError among them: the text is ${JSON.stringify(all.message)}`);
  const l = told(() => `viz runtime: ${odd}: ${K.say(all)}`);
  must(count(l) === 1 && back(l) === `viz runtime: ${odd}: ${raw}`, `several errors, a HookError among them: a line with them is ${JSON.stringify(l)}`);
  // (a text of the host that is written as the runtime writes an escaped one is read as it says of itself, so what is made with it is escaped again: in the error that `onError` is given, and in the line without one)
  const { plain } = await import(pathToFileURL(path.join(mod.src, "runtime/store/plain.ts")).href) as typeof import("../src/runtime/store/plain.js"), text = plain(odd);
  for (const [mode, second] of [["serveHttp", false], ["serveDurable", false], ["serveDurable", true]] as const) for (const hook of [true, false]) {
    const at = lines.length, got: string[] = [], more: Any = { peers: {}, retryDelay: 1, ...(hook ? { onError: (e: Error) => { got.push(e.message); } } : {}) }, host: Any = { externals: { ok: () => { throw text; } }, onNotice: () => {}, onBreach: () => {} };
    const s: Any = mode === "serveHttp" ? await mod.H.serveHttp(small, host, more) : await mod.H.serveDurable(small, { store: new mod.M.MemoryStore(), generation: 1, peerAuth: "none", ...host, ...more });
    if (second) s.runtime.fire = () => { throw Object.assign(new Error("b"), { hostError: text }); };
    await post(s.url, "/v0/e/u/Arm", "1");
    const said = () => (hook ? got : lines.slice(at)).filter((x) => x.includes("[2J"));
    await until(() => said().length > 0, 1000);
    await Promise.race([s.close(), wait(1000)]);
    const it = `${mode}, a text that is written as an escaped one, thrown ${second ? "beside the error of" : "in"} a timer's step`;
    must(said().length > 0 && said().every((x) => !/[\p{Cc}\p{Bidi_Control}]/u.test(x) && count(x) === 1 && back(x).endsWith(`threw ${odd}`)), `${it}: ${hook ? "onError is given" : "the line is"} ${JSON.stringify(said()[0])}`);
  }
  // (and at a browser's entrance)
  const { reportTo } = await import(pathToFileURL(path.join(mod.src, "runtime/http-frontend.ts")).href) as typeof import("../src/runtime/http-frontend.js"), from = lines.length;
  reportTo({} as never, new Error(text), "/", { method: "GET", entity: "e", port: "p", event: "x" });
  must(count(lines.slice(from).join("\n")) === 1 && back(lines[from]!).endsWith(`: ${odd}`), `an escaped text at an entrance for a frontend: the line is ${JSON.stringify(lines[from])}`);
}
async function written(mod: Mod, small: Any, must: (ok: boolean, what: string) => void): Promise<void> {
  for (const mode of ["Runtime", "DurableRuntime"] as Mode[]) {
    const externals: Any = { ok: () => true }, host: Any = { clock: () => 0, externals, onNotice: () => {}, onBreach: () => {} }, asked: string[] = [];
    const rt: Any = mode === "Runtime" ? new mod.R.Runtime(small, { ...host, output: () => {}, externals }) : new mod.D.DurableRuntime(small, { ...host, store: new mod.M.MemoryStore(), generation: 1, transport: () => {} });
    if (mode === "DurableRuntime") rt.start();
    const f = () => { asked.push("f"); return false; }, d = () => { asked.push("d"); return false; };
    rt.opts.externals.ok = f;
    must(externals.ok === f, `${mode}: an external set on the runtime's options is not the host's`);
    const t: Any[] = [];
    rt.opts.schedule = (x: Any) => { t.push(x); };
    rt.receive("e", "u", "Arm", [], mode === "Runtime" ? {} : { ack: () => {} });
    if (t.length) { rt.opts.clock = () => 20; rt.fire("e", "t", t[0].generation); }
    must(asked.join() === "f", `${mode}: an external set on the runtime's options is called ${asked.length} times`);
    Object.defineProperty(rt.opts.externals, "ok", { value: d, configurable: true, writable: true, enumerable: true });
    must(externals.ok === d, `${mode}: an external defined on the runtime's options is not the host's`);
    // (a function read there and put back, there or as another option, is the host's still: what it returns is heard once at each call)
    const rejects = () => Promise.reject(new Error(DOWN)), told = async (what: string, put: () => void) => {
      put();
      const at = lines.length, was = fell.length;
      rt.receive("e", "u", "Arm", [], mode === "Runtime" ? {} : { ack: () => {} }); rt.opts.clock = () => 20 * t.length; rt.fire("e", "t", t.at(-1).generation); await wait(1);
      const n = lines.slice(at).filter((l) => l.includes(`rejected with ${DOWN}`)).length;
      must(n === 1 && fell.length === was, `${mode}: ${what}: a call that rejects is told ${n} times${fell.length > was ? ", and ends the process" : ""}`);
    };
    await told("an external read from the runtime's options and put back, twice", () => { externals.ok = rejects; for (let k = 0; k < 2; k++) rt.opts.externals.ok = rt.opts.externals.ok; });
    await told("a hook that its caller hears, put as an external", () => { rt.opts.onLost = rejects; rt.opts.externals.ok = rt.opts.onLost; });
    must(delete rt.opts.externals.ok && !("ok" in externals), `${mode}: an external deleted on the runtime's options is still the host's`);
    must(delete rt.opts.onBreach && rt.opts.onBreach === undefined, `${mode}: a hook deleted on the runtime's options is still there`);
  }
}

/** errors of a host that throw as they are read: each field, a list of breaches with functions of its own, a proxy that is revoked or answers nothing */
function unreadable(R: Mod["R"]): Record<string, Any> {
  const no = () => { throw new Error("no"); }, own = (o: Any, k: PropertyKey) => Object.defineProperty(o, k, { get: no }), step = (breach: Any, cause?: unknown) => Object.assign(cause === undefined ? new R.StepError([]) : new R.StepError([], cause), { breach });
  const revoked = (o: object) => { const p = Proxy.revocable(o, {}); p.revoke(); return p.proxy; }, deaf = (o: object) => new Proxy(o, Object.fromEntries(Object.getOwnPropertyNames(Reflect).map((k) => [k, no])));
  return {
    ...Object.fromEntries(["message", "stack", "cause", "name"].map((k) => [`an error whose ${k} throws`, own(new Error("plain"), k)])),
    ...Object.fromEntries(["message", "stack", "cause", "name", "breach", "hookError"].map((k) => [`a StepError whose ${k} throws`, own(new R.StepError(["b"], new Error("c")), k)])),
    ...Object.fromEntries(["map", "join", "every", "length", "toJSON", 0, Symbol.iterator].flatMap((k) => [undefined, new Error("c")].map((c) => [`a StepError ${c ? "with" : "without"} a cause, whose breaches throw at ${String(k)}`, step(k === "length" ? new Proxy(["b"], { get: (o, x) => (x === k ? no() : Reflect.get(o, x)) }) : own(["b"], k), c)]))),
    "a StepError whose breaches are revoked": step(revoked([]), new Error("c")), "a StepError whose cause is revoked": step(["b"], revoked(new Error("c"))), "a StepError that is frozen": Object.freeze(new R.StepError(["b"], new Error("c"))),
    "a revoked proxy": revoked(new Error("c")), "a revoked function": revoked(() => {}), "an error that answers nothing": deaf(new Error("c")), "a StepError that answers nothing": deaf(new R.StepError(["b"])),
    "an object whose toString throws": { toString: no, toJSON: no, [Symbol.toPrimitive]: no }, "an error whose message is such an object": Object.assign(new Error(""), { message: { toString: no, toJSON: no } }), "no error": null,
  };
}
/** each of those, thrown or rejected by a function of the host where an adapter or a runtime tells of it: nothing ends the process, what it is about goes on, and it is on standard error where no hook is given it (a StepError of a timer over `serveHttp` in two
 *  lines, its breaches and its cause) */
async function unread(mod: Mod, small: Any, must: (ok: boolean, what: string) => void): Promise<void> {
  for (const [name, e] of Object.entries(unreadable(mod.R))) {
    const boom = () => { throw e; }, rejects = () => Promise.reject(e);
    for (const mode of HTTP) {
      const durable = DURABLE.includes(mode), apart = AUTH.includes(mode);
      for (const [how, hook] of [["no hook", undefined], ["hooks that throw it", boom], ["hooks that reject with it", rejects]] as const) {
        const it = `${mode}, ${name}, ${how}`, was = fell.length, at = lines.length;
        let down = 0, within = false, settling = 0;
        const host: Any = { externals: { ok: () => { if (hook) throw new Error("the timer's own"); throw e; } }, get retention() { if (within && down-- > 0) throw e; return undefined; }, onNotice: hook ?? (() => {}), onBreach: () => {} };
        const o: Any = { peers: {}, retryDelay: 1, ...(hook ? { onError: hook, onLost: hook, onRequestError: hook } : {}), ...(apart ? { authenticate: () => "me" } : {}) };
        const s: Any = durable ? await mod.H.serveDurable(small, { store: new mod.M.MemoryStore(), generation: 1, peerAuth: "none", externals: host.externals, onNotice: host.onNotice, onBreach: host.onBreach, ...o }) : await mod.H.serveHttp(small, host, o);
        if (!durable) { const settle = s.runtime.settle; s.runtime.settle = function (...a: Any[]) { settling++; within = true; try { return settle.apply(this, a); } finally { within = false; } }; }
        const a = await post(s.url, "/v0/e/u/Arm", "1");
        await until(() => lines.slice(at).some((l) => l.includes("timer 't'")), 1000);
        down = 4;
        const b = await post(s.url, "/v0/f/u/Two", "2");
        if (!durable) await until(() => settling >= 6, 1000);
        await wait(3);
        const its = lines.slice(at);
        must(fell.length === was, `${it}: ends the process (${fell.slice(was)[0]})`);
        must(a.status === 200 && b.status === 200, `${it}: the steps are answered ${a.status}, ${b.status}`);
        must(its.filter((l) => l.includes("timer 't'")).length - 1 <= (hook || durable ? 0 : 1) && its.some((l) => l.includes("timer 't'")), `${it}: the timer's error is told by ${JSON.stringify(its)}`);
        if (!durable) {
          must(settling >= 6 && [...s.runtime.instances.get("f").inflight.values()].flat().length === 0, `${it}: a settlement that it cuts is made ${settling} times, and ${[...s.runtime.instances.get("f").inflight.values()].flat().length} messages stay in flight`);
          must(its.some((l) => l.includes("the settlement of message")), `${it}: the settlement is told by ${JSON.stringify(its)}`);
        }
        await Promise.race([s.close(), wait(1000)]);
      }
      // (a request whose step throws it, or whose sender cannot be told, is answered)
      const was = fell.length, at = lines.length, host: Any = { onNotice: () => {}, clock: () => { if (on) throw e; return 1000; }, onBreach: () => {} }, o: Any = { peers: {}, authenticate: () => "me" };
      let on = false;
      const s: Any = durable ? await mod.H.serveDurable(small, { store: new mod.M.MemoryStore(), generation: 1, peerAuth: "none", ...host, ...(apart ? o : { peers: {} }) }) : await mod.H.serveHttp(small, host, apart ? o : { peers: {} });
      on = true; const r = await post(s.url, "/v0/e/u/Go", "1"); on = false;
      const again = await post(s.url, "/v0/e/u/Go", "1");
      must(r.status >= 500 && again.status === 200 && fell.length === was, `${mode}, ${name}, thrown in a request's step: answered ${r.status}, and then ${again.status}${fell.length > was ? ", and ends the process" : ""}`);
      if (apart) must(lines.length > at, `${mode}, ${name}, thrown in a request's step: told to nobody`);
      await Promise.race([s.close(), wait(1000)]);
    }
    // (a `fetch` of the host's own, that fails with it: the message is lost once its tries are over)
    { const was = fell.length, real = globalThis.fetch, lost: string[] = [];
      globalThis.fetch = rejects as never;
      try {
        const s: Any = await mod.H.serveHttp(small, { onNotice: () => {}, externals: { ok: () => true } } as Any, { peers: { b: "http://127.0.0.1:9" }, attempts: 1, retryDelay: 1, onLost: (m: Any) => { lost.push(m.id); }, onError: () => {} });
        s.runtime.receive("e", "u", "Two", [], { id: "1" });
        await wait(10);
        const waits = [...s.runtime.instances.get("e").inflight.values()].flat().length, over = await Promise.race([s.close().then(() => true), wait(1000).then(() => false)]);
        must(over && fell.length === was && waits + lost.length >= 2, `serveHttp, a fetch that fails with ${name}: ${waits} in flight, ${lost.length} lost, ${over ? "" : "and close does not end"}${fell.length > was ? ` and it ends the process (${fell.slice(was)[0]})` : ""}`);
      } finally { globalThis.fetch = real; } }
    // (in process: what a function of the host throws once the step is taken changes nothing of it, and a second one is told)
    for (const mode of ["Runtime", "DurableRuntime"] as Mode[]) for (const [how, f] of [["throws", boom], ["rejects with", rejects]] as const) {
      const was = fell.length, at = lines.length, hooks: Any = { clock: () => 1000, schedule: f, unschedule: f, onNotice: f, onBreach: f };
      let caught = 0;
      const rt: Any = mode === "Runtime" ? new mod.R.Runtime(small, { ...hooks, output: f }) : new mod.D.DurableRuntime(small, { ...hooks, store: new mod.M.MemoryStore(), generation: 1, transport: f, onOwed: f, onUnknown: f });
      let d: Any;
      const take = (m: string, id: string) => { try { rt.receive("e", "u", m, [], { id, ...(mode === "Runtime" ? {} : { ack: (x: Any) => { d = x; } }) }); } catch { caught++; /* its caller has it */ } };
      try { rt.start?.(); } catch { /* the same */ }
      take("Arm", "1"); take("Two", "2"); take("Go", "3");
      await turn();
      must(fell.length === was && rt.snapshot("e").variables.n === 2 && (mode === "Runtime" || d?.outcome === "received"), `${mode}, each function of the host ${how} ${name}: n is ${rt.snapshot("e").variables.n}${fell.length > was ? ", and it ends the process" : ""}`);
      must(lines.length > at || (how === "throws" && caught > 0), `${mode}, each function of the host ${how} ${name}: it is told to nobody`);
    }
  }
}
/** the places of the runtime where the text of an error is made, or a field of one is read, outside what guards it: a function given to `line`, `toStderr`, `made`, `giveNotice` or `sayNotice`, or a `try`. `say` and
 *  `describeThrown` guard themselves; `written`, `saysOf`, `unkeyed` and a list of breaches do not. By the syntax, so that a new place is found, whatever it is called from */
function shapeOf(src: string, sample?: string): string[] {
  const GUARDS = ["line", "toStderr", "made", "giveNotice", "sayNotice"], BARE = ["written", "saysOf"], SAYS = ["say", "written", "saysOf", "failureOf"], ESCAPES = ["plain", "line", "giveNotice", "sayNotice", "notice", "tell", "unusable"], FIELDS = ["message", "stack", "cause", "breach", "name", "errors", "hookError", "hostError", "toString"], out: string[] = [];
  for (const f of ["index.ts", "hooks.ts", "errors.ts", "http.ts", "http-frontend.ts", "durable/index.ts", "http-store.ts", "store/folder.ts"].slice(0, sample === undefined ? undefined : 1)) {
    const text = sample ?? fs.readFileSync(path.join(src, "runtime", f), "utf8"), file = ts.createSourceFile(f, text, ts.ScriptTarget.ES2022, true);
    const bare = (x: ts.Expression): ts.Expression => (ts.isAsExpression(x) || ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x) ? bare(x.expression) : x);
    const called = (x: ts.CallExpression) => (ts.isIdentifier(x.expression) ? x.expression.text : "");
    // (a `try` is no guard of a text: its `catch` may be there for the call that the text is about. Nor is one round a function of what the function does, which may be called once the `try` is over, but for one called there and then)
    const guarded = (n: ts.Node, text: boolean): boolean => {
      for (let x = n; x.parent; x = x.parent) {
        const p = x.parent;
        if (!text && ts.isTryStatement(p) && p.tryBlock === x) return true;
        if (ts.isFunctionDeclaration(x)) return BARE.includes(x.name?.text ?? "");
        if (!ts.isFunctionLike(x)) continue;
        if (ts.isCallExpression(p) && GUARDS.includes(called(p)) && ts.isArrowFunction(x)) return true;
        if (ts.isVariableDeclaration(p) && BARE.includes(p.name.getText())) return true;
        const now = ts.isCallExpression(p) && p.expression.getText() === "JSON.stringify" || ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) && ["map", "filter", "find", "some", "every", "forEach", "flatMap"].includes(p.expression.name.text) && p.arguments[0] === x;
        if (!now && !(ts.isParenthesizedExpression(p) && ts.isCallExpression(p.parent) && p.parent.expression === p)) return false;
      }
      return false;
    };
    // (a value that is asked for a class that the runtime alone throws, whose fields are plain ones, is known where the answer is yes)
    const KNOWN = ["AnswerStop", "StoreBreach", "OtherRules", "Malformed", "BadMessage"];
    /** whether `name` is of such a class where `c` is `yes` */
    const says = (c: ts.Expression, yes: boolean, name: string): boolean => {
      const x = bare(c);
      if (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.ExclamationToken) return says(x.operand, !yes, name);
      if (ts.isBinaryExpression(x)) {
        const and = x.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken, l = says(x.left, yes, name), r = says(x.right, yes, name);
        return and || x.operatorToken.kind === ts.SyntaxKind.BarBarToken ? (and === yes ? l || r : l && r) : false;
      }
      return yes && ts.isCallExpression(x) && called(x) === "isA" && x.arguments[0]?.getText() === name && KNOWN.includes(x.arguments[1]?.getText() ?? "");
    };
    const leaves = (x: ts.Statement | undefined): boolean => !!x && (ts.isReturnStatement(x) || ts.isThrowStatement(x) || ts.isContinueStatement(x) || ts.isBreakStatement(x) || (ts.isBlock(x) && leaves(x.statements[x.statements.length - 1])));
    /** whether the place `n`, inside `top`, is reached only where `name` is of such a class */
    const known = (n: ts.Node, top: ts.Node, name: string): boolean => {
      for (let x = n; x !== top; x = x.parent) {
        const p = x.parent;
        if (ts.isIfStatement(p) && (x === p.thenStatement || x === p.elseStatement) && says(p.expression, x === p.thenStatement, name)) return true;
        if (ts.isConditionalExpression(p) && x !== p.condition && says(p.condition, x === p.whenTrue, name)) return true;
        if (ts.isBinaryExpression(p) && x === p.right && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(p.operatorToken.kind) && says(p.left, p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken, name)) return true;
        if (ts.isBlock(p) && p.statements.slice(0, p.statements.indexOf(x as ts.Statement)).some((s) => ts.isIfStatement(s) && !s.elseStatement && leaves(s.thenStatement) && says(s.expression, false, name))) return true;
      }
      return false;
    };
    /** whether `x` is a value that was thrown, whose class nothing says: a catch clause has it, or a parameter that may be anything */
    const thrown = (x: ts.Expression): boolean => {
      const id = bare(x);
      if (!ts.isIdentifier(id)) return false;
      for (let n: ts.Node = id; n.parent; n = n.parent) {
        const p = n.parent;
        if (ts.isCatchClause(p) && p.variableDeclaration?.name.getText() === id.text) return !known(id, p, id.text);
        if (ts.isFunctionLike(p)) { const a = p.parameters.find((y) => y.name.getText() === id.text); if (a) return a.type?.kind === ts.SyntaxKind.UnknownKeyword && !known(id, p, id.text); }
      }
      return false;
    };
    // (a text that `say` made has lost the escapes of a message of the runtime, and of a host's text in the same form: it goes on only within a call that escapes the whole of it, or in one of these, each use of which is asked the same, or as
    // the `why` of a message, which a hook gets as it is, and `line` escapes)
    const escaped = (n: ts.Node): boolean => {
      for (let x = n; x.parent; x = x.parent) {
        const p = x.parent;
        if (ts.isCallExpression(p) && p.expression !== x && ESCAPES.includes(called(p))) return true;
        if (ts.isFunctionDeclaration(p) && SAYS.includes(p.name?.text ?? "")) return true;
        if (ts.isVariableDeclaration(p) && SAYS.includes(p.name.getText())) return true;
        if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.right === x && p.left.getText() === "why") return true;
      }
      return false;
    };
    const at = (n: ts.Node, text = false) => { if (!guarded(n, text)) out.push(`${f}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1}: ${n.getText().slice(0, 120)}`); };
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && BARE.includes(called(n))) at(n, true);
      if (ts.isCallExpression(n) && (SAYS.includes(called(n)) || (called(n) === "describeThrown" && n.arguments.length > 2)) && !escaped(n)) out.push(`${f}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1}: is not escaped: ${n.getText().slice(0, 120)}`);
      if (ts.isPropertyAccessExpression(n) && FIELDS.includes(n.name.text) && thrown(n.expression)) at(n);
      if (ts.isTemplateSpan(n) && thrown(n.expression)) at(n.expression);
      if (ts.isCallExpression(n) && called(n) === "String" && n.arguments[0] && /^(?:e|x|h|err|error|thrown|cause)$/.test(n.arguments[0].getText()) && thrown(n.arguments[0])) at(n);
      ts.forEachChild(n, visit);
    };
    visit(file);
  }
  return out;
}

/** `serveDurable`: a schedule that throws is told with the timer that is armed by nobody until the next restart, which asks for it again; and a
 *  refusal is told once, to `onViolation`, or without one to `onRequestError` of a host that tells its callers apart */
async function kept(mod: Mod, g: Any, must: (ok: boolean, what: string) => void): Promise<void> {
  for (const mode of ["serveDurable", "serveDurable, authenticated"] as Mode[]) {
    const store = new mod.M.MemoryStore(), arms: Any[] = [], told: string[] = [];
    let down = true, generation = 0;
    const open = (more: Any): Promise<Any> => mod.H.serveDurable(g, { store, generation: ++generation, peerAuth: "none", peers: {}, clock: () => 0, counters: { L: () => 5 }, externals: { ok: () => false }, instanceKey: (e) => `#${e}`, onNotice: () => {}, onBreach: () => {}, onViolation: () => {}, onRequestError: (e) => { told.push(textOf(e)); },
      schedule: (t) => { arms.push(t); if (down) throw new Error(DOWN); }, ...(AUTH.includes(mode) ? { authenticate: () => "me" } : {}), ...more });
    const at = lines.length, s = await open({}), a = await post(s.url, "/v0/e/u/Arm", "1");
    const says = [...told, ...lines.slice(at)];
    must(a.status === 200 && says.length === 1 && says[0] === `schedule threw ${DOWN} on timer 't' of 'e': it is due in the runtime and may be armed by nobody, and the next restart asks for it again`, `${mode}: a schedule that throws is told so: ${a.status} ${JSON.stringify(says)}`);
    await post(s.url, "/v0/e/u/Go", "2");
    const before = arms.length;
    down = false; await s.close();
    const s2 = await open({});
    must(before === 1 && arms.length === 2 && arms[1].timer === "t" && arms[1].at === arms[0].at, `${mode}: the restart asks for the timer again: ${JSON.stringify(arms)}`);
    await s2.close();
    // (a refusal: thrown at, taken, and with no `onViolation`)
    for (const [what, more, want] of [["that onViolation has", {}, []], ["that onViolation throws at", { onViolation: () => { throw new Error(DOWN); } }, [`onViolation threw ${DOWN} on a refusal of 'v': property of 'few'`]], ["with no onViolation", { onViolation: undefined }, AUTH.includes(mode) ? ["the step was refused: property of 'few'"] : []]] as [string, Any, string[]][]) {
      const s3 = await open(more), was = told.length, l0 = lines.length;
      for (const id of ["3", "4"]) await post(s3.url, "/v0/v/u/Bad", `${what} ${id}`);
      const its = [...told.slice(was), ...lines.slice(l0)], n = generation === 3 ? 1 : 2;
      must(its.join() === Array<string[]>(n).fill(want).flat().join(), `${mode}: a refusal ${what} is told by ${JSON.stringify(its)}`);
      await s3.close();
    }
  }
}

/** an adapter's step that finds a response late, whose report throws, is taken; and the functions that are given with a call, not as options */
async function rest(mod: Mod, small: Any, owed: Any, must: (ok: boolean, what: string) => void): Promise<void> {
  for (const mode of HTTP) {
    let now = 1000;
    const told: string[] = [], at = lines.length, host: Any = { clock: () => now, onBreach: () => {}, onNotice: () => {}, onViolation: () => { throw new Error(DOWN); } };
    const o: Any = { peers: {}, onRequestError: (e: unknown) => { told.push(textOf(e)); }, ...(AUTH.includes(mode) ? { authenticate: () => "me" } : {}) };
    const s: Any = DURABLE.includes(mode) ? await mod.H.serveDurable(owed, { store: new mod.M.MemoryStore(), generation: 1, peerAuth: "none", ...host, ...o }) : await mod.H.serveHttp(owed, host, o);
    await post(s.url, "/v0/e/u/Ask", "1"); now = 2000;
    const a = await post(s.url, "/v0/e/u/Ping", "2"), says = [...told, ...lines.slice(at)];
    must(a.status === 200 && s.runtime.snapshot("e").variables.n === 1, `${mode}: a step that finds a response late, whose onViolation throws, is answered ${a.status} ${a.body}`);
    must(says.length === 1 && says[0].includes(`onViolation threw ${DOWN} on a refusal of 'e': property of 'answered'`), `${mode}: the onViolation of a late response is told by ${JSON.stringify(says)}`);
    await s.close();
  }
  for (const [what, f] of [
    ["ack", () => { const d = new mod.D.DurableRuntime(small, { store: new mod.M.MemoryStore(), generation: 1, clock: () => 0, externals: { ok: () => true }, onNotice: () => {}, transport: () => {} }); d.start(); d.receive("e", "u", "Go", [], { ack: (() => Promise.reject(new Error(DOWN))) as Any }); }],
    ["log", () => { const st = new mod.M.MemoryStore(); st.fence(1); mod.D.operatorStop(st, [1], { reason: "it is gone", log: (() => Promise.reject(new Error(DOWN))) as Any }); }],
  ] as [string, () => void][]) {
    const at = lines.length, was = fell.length;
    f(); await wait(5);
    must(fell.length === was && lines.slice(at).some((l) => l.includes(`${what} rejected with ${DOWN}`)), `${what} that rejects: ${fell.length > was ? "ends the process" : `told by ${JSON.stringify(lines.slice(at))}`}`);
  }
}

/** a port of a broker: a message whose `Nack` waits is out of time after 1 s, the counter `H` goes back when a scene says so, a breach at any entry */
const BROKER = (props = "", more = ""): [string, string] => [`type K = opaque
type B = opaque
type H = timeline
contract Deliver { key m: K  message Job(b: B)  message Ack  message Nack  message Late  queue 2  protocol { initial R  R ? Job -> W  W ! Ack -> D  W ! Nack -> P  P ? Job -> W  P after 1s ? Late -> G } }
service S { provides jobs: Deliver max 2  external ack(m: K): bool  external nack(m: K): bool
  faults { redeliver on jobs, dead_letter 1 on jobs${more} }
  time { timer lag 50ms }
  ${props} }`, "component X for S { var h: H  var n: int[0..1000] = 0  on jobs[m]?Job(b) { n = n + 1  h = now(H)  if ack(m) { send jobs[m]!Ack } else { if nack(m) { send jobs[m]!Nack } } }  on jobs[m]?Late { } }"];

/** a port with a broker: its reports, its settlements and its notices call the host's functions too, and an error of one changes nothing of
 *  them. A report is a fact, which cannot be asked for again: what is thrown before anything of it is kept leaves it to be told again, whole,
 *  and what is thrown after changes nothing. Each error is told once */
async function brokers(mod: Mod, tmp: string, must: (ok: boolean, what: string) => void): Promise<void> {
  const g = await loadGenerated(load(...BROKER()), tmp, "broker"), never = await loadGenerated(load(...BROKER("property no_dead: never jobs~DeadLetter")), tmp, "never");
  // (where every send of a new enqueue may be lost, a second report may be of one, and is a notice)
  const lossy = await loadGenerated(load(...BROKER("property no_dead: never jobs~DeadLetter", ", loss 9 on jobs")), tmp, "lossy");
  const down = (): never => { throw new Error(DOWN); };
  /** in process: `bad` names the functions that throw from then on */
  const open = (gen: Any, more: Any = {}) => {
    const bad = new Set<string>(), out: Any[] = [], calls: Record<string, number> = {};
    const f = (name: string, r: unknown = undefined) => () => { calls[name] = (calls[name] ?? 0) + 1; if (bad.has(name)) throw new Error(`${name} is down`); return r; };
    const host: Any = { clock: f("clock", 0), counters: { H: () => 5 }, externals: { ack: f("ack", false), nack: f("nack", true) }, output: (m: Any) => { out.push(m); }, schedule: f("schedule"), unschedule: f("unschedule"), onBreach: f("onBreach"), onViolation: f("onViolation"), onNotice: f("onNotice"), ...more };
    const rt: Any = new mod.R.Runtime(gen, host);
    let e: Any;
    const did = (run: () => Any): string => { e = undefined; try { const d = run(); return `${String(d?.outcome)}${d?.reason ? ` ${d.reason}` : ""}`; } catch (x) { e = x; return `threw ${textOf(x)}`; } };
    const job = (id: string, o: Any = {}) => did(() => rt.receive("e", "jobs", "Job", ["#b"], { id, key: "#k", delivery: 1, ...o }));
    const dead = (id: string, o: Any = {}) => did(() => rt.deadLetter("e", "jobs", "Job", ["#b"], { id, key: "#k", ...o }));
    const settle = (how = "taken") => did(() => { const [m] = out.splice(0, 1); rt.settle("e", "jobs", m.ref ?? m.id, how); return { outcome: how }; });
    return { rt, bad, calls, out, job, dead, settle, half: () => rt.halfMade("e", e), taken: () => { const d = rt.takenDespite("e", e); return d ? `${d.outcome}, ${d.events.length} events${d.inferred ? ", and a dead letter before it" : ""}` : "none"; } };
  };
  const is = (what: string, got: unknown, want: unknown) => { must(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); };
  {
    // the event breaks a property, and is a fact: both errors are told, the first thrown and the second on standard error
    const x = open(never);
    x.bad.add("schedule"); x.job("1");
    x.bad.add("onViolation");
    const at = lines.length;
    is("a report whose schedule and onViolation throw", [x.dead("1"), x.taken(), lines.slice(at)], ["threw schedule is down", "dead_letter, 1 events", ["viz runtime: onViolation threw onViolation is down on a refusal of 'e': property of 'no_dead'"]]);
    x.bad.clear();
    is("the same report again", [x.dead("1"), x.taken(), x.calls.onViolation], ["ignored told", "none", 1]);
  }
  {
    const x = open(never);
    x.job("1"); x.settle(); x.bad.add("onViolation");
    is("a delivery that says the message before it was given up, whose onViolation throws", [x.job("2"), x.taken()], ["threw onViolation is down", "received, 2 events, and a dead letter before it"]);
    x.bad.clear();
    is("the report of that message", [x.dead("1"), x.calls.onNotice, x.calls.onViolation], ["ignored told", undefined, 1]);
  }
  {
    // the dead letter is made, and the step after it is not taken
    const x = open(g);
    x.bad.add("schedule"); x.job("1"); x.settle(); x.bad.add("ack");
    const at = lines.length;
    is("a delivery that says the message before it was given up, whose own step throws", [x.job("2"), x.taken(), lines.slice(at)], ["threw ack is down", "none", ["viz runtime: schedule threw schedule is down on timeout 'Late' of 'jobs' of 'e'"]]);
    x.bad.clear();
    is("the same delivery again", x.job("2"), "received");
  }
  // (the broker's word on a message is a step too, that writes no more once its timers are handed out: an error there comes with its step done)
  {
    const x = open(g);
    x.bad.add("schedule"); x.job("1"); x.settle();
    x.rt.hand = () => { throw new RangeError("Maximum call stack size exceeded"); };
    is("a report of a dead letter whose timer an error of the engine cuts", [x.dead("1"), x.half()], ["threw Maximum call stack size exceeded", true]);
  }
  // (the same, where the dead letter's own work is cut by an error of the engine: the durable runtime, which has not got all of it then, is told to keep none of it)
  for (const engine of [false, true]) {
    const x = open(g);
    x.bad.add("schedule"); x.job("1"); x.settle(); x.bad.add("ack");
    if (engine) x.rt.hand = () => { throw new RangeError("Maximum call stack size exceeded"); };
    is(`a dead letter whose timer ${engine ? "an error of the engine" : "the host's schedule"} cuts, and then the delivery's own step throws`, [x.job("2"), x.half()], ["threw ack is down", engine]);
  }
  for (const held of [false, true]) {
    const x = open(g);
    if (held) x.job("1"); else x.job("0", { key: "#z" });
    x.bad.add("clock");
    is(`a report of a message ${held ? "that is held" : "that never came"} whose clock throws`, [x.dead("1"), x.taken()], ["threw clock is down", "none"]);
    x.bad.clear();
    is(`the same report again, of a message ${held ? "that is held" : "that never came"}`, x.dead("1"), "dead_letter");
  }
  {
    // the entries that a breach comes with, and `onBreach` throws at: the delivery only for one that moved the conversation
    let h = 1_000_000, back = false;
    const x = open(g, { counters: { H: () => (back ? (h -= 10) : h) } });
    x.job("1"); back = true; x.bad.add("onBreach");
    is("a delivery answered as before, whose onBreach throws", [x.job("1"), x.taken(), x.rt.snapshot("e").variables.n], ["threw onBreach is down", "none", 1]);
    is("a message that ended in another way, whose onBreach throws", [x.dead("1", { reason: "expired" }), x.taken(), x.dead("1", { reason: "expired" })], ["threw onBreach is down", "ended, 0 events", "ignored told"]);
    is("the same of a message that never came", [x.dead("9", { reason: "expired" }), x.taken(), x.dead("9", { reason: "expired" })], ["threw onBreach is down", "none", "ignored told"]);
  }
  for (const how of ["lost", "unknown"]) {
    let h = 1_000_000;
    const x = open(g, { externals: { ack: () => true, nack: () => false }, counters: { H: () => h } });
    x.job("1"); x.bad.add("onBreach");
    is(`a settlement as ${how} is taken, whatever onBreach throws`, [x.settle(how), x.taken(), x.calls.onBreach ?? 0], how === "lost" ? ["threw onBreach is down", "none", 1] : [how, "none", 0]);
    x.bad.clear(); h++;
    is(`the message whose Ack settled as ${how} comes again`, x.job("1", { delivery: how === "lost" ? 2 : 1 }), how === "lost" ? "received" : "ignored acknowledged");
  }
  // a notice, whose onNotice throws or rejects: each is on standard error with its error, once, and no restart tells it again
  for (const [how, fail] of [["threw", down], ["rejected with", () => Promise.reject(new Error(DOWN))]] as [string, () => unknown][]) for (const durable of [false, true]) {
    let calls = 0, generation = 0;
    const store = new mod.M.MemoryStore(), host: Any = { clock: () => 0, counters: { H: () => 5 }, externals: { ack: () => false, nack: () => true }, onNotice: () => { calls++; return fail(); }, onBreach: () => {}, onViolation: () => {}, schedule: () => {}, unschedule: () => {} };
    const make = (): Any => { if (!durable) return new mod.R.Runtime(lossy, { ...host, output: () => {} }); const r = new mod.D.DurableRuntime(lossy, { ...host, store, generation: ++generation, transport: () => {} }); r.start(); return r; };
    let rt = make();
    const at = lines.length, dead = (id: string) => { try { return rt.deadLetter("e", "jobs", "Job", ["#b"], { id, key: "#k" }).outcome; } catch (e) { return `threw ${(e as Error).message}`; } };
    const got = [dead("1"), dead("1"), dead("1"), dead("2")];
    if (durable) rt = make();
    await wait(0);
    const its = lines.slice(at).filter((l) => l.includes(`onNotice ${how} ${DOWN} on the notice: 'e': dead_letter_again: `));
    is(`${durable ? "DurableRuntime" : "Runtime"}: a notice whose onNotice ${how === "threw" ? "throws" : "rejects"}`, [got, calls, its.length, lines.length - at], [["dead_letter", "ignored", "ignored", "dead_letter"], 2, 2, 2]);
  }
  {
    // with no `onNotice`: a client chooses the name of the instance and the id, and no control character of them reaches the terminal
    for (const durable of [false, true]) {
      const host: Any = { clock: () => 0, counters: { H: () => 5 }, externals: { ack: () => false, nack: () => true }, schedule: () => {}, unschedule: () => {}, onBreach: () => {}, ...(durable ? { store: new mod.M.MemoryStore(), generation: 1, transport: () => {} } : { output: () => {} }) };
      const rt: Any = durable ? new mod.D.DurableRuntime(lossy, host) : new mod.R.Runtime(lossy, host);
      if (durable) rt.start();
      const at = lines.length;
      for (let i = 0; i < 2; i++) rt.deadLetter("e\u001b[2J", "jobs", "Job", ["#b"], { id: "1", key: "#k" });
      is(`${durable ? "DurableRuntime" : "Runtime"}: a notice on standard error`, [lines.slice(at).filter((l) => l.includes("dead_letter_again")).length, lines.slice(at).some((l) => l.includes("\u001b"))], [1, false]);
    }
  }
  {
    // the durable runtime: `ack` has the delivery, the error is thrown at the end, and the violation is told no more
    const store = new mod.M.MemoryStore(), acks: string[] = [];
    let calls = 0;
    const make = (generation: number): Any => { const r: Any = new mod.D.DurableRuntime(never, { store, generation, clock: () => 0, counters: { H: () => 5 }, externals: { ack: () => false, nack: () => true }, onViolation: () => { calls++; down(); }, onBreach: () => {}, onNotice: () => {}, schedule: () => {}, unschedule: () => {}, transport: () => {} }); r.start(); return r; };
    const rt = make(1), report = (id: string) => { try { return rt.deadLetter("e", "jobs", "Job", ["#b"], { id, key: "#k", ack: (d: Any) => { acks.push(d.outcome); } }).outcome; } catch (e) { return `threw ${textOf(e)}`; } };
    is("DurableRuntime: a report whose onViolation throws", [report("1"), [...acks], report("1"), calls], [`threw ${DOWN}`, ["dead_letter"], "ignored", 1]);
    // (what onViolation would throw here is one more call)
    for (const move of [() => rt.receive("e", "jobs", "Job", ["#b"], { id: "2", key: "#k", delivery: 1 }), () => make(2)]) try { move(); } catch { /* counted */ }
    is("DurableRuntime: the violation of a report that onViolation threw at, in the next run", calls, 1);
    // (a run that ends before the next commit of the instance leaves it in the store: told at least once)
    try { make(3).deadLetter("f", "jobs", "Job", ["#b"], { id: "1", key: "#k" }); } catch { /* its onViolation */ }
    const before = calls;
    try { make(4); } catch { /* the same */ }
    is("DurableRuntime: the violation of a report whose run ended before another commit, in the next run", [before, calls], [2, 3]);
  }
  // the four ways to serve: the broker's adapter has its answer, the host each error once, with the request it is of
  for (const mode of HTTP) {
    const durable = DURABLE.includes(mode), told: string[] = [], calls: Record<string, number> = {};
    const f = (name: string) => () => { calls[name] = (calls[name] ?? 0) + 1; down(); };
    let ack = false;
    // (the broker answers the `Nack` once the delivery has come again: settled before, it makes that one a notice)
    let free = (): void => {};
    const gate = new Promise<void>((ok) => { free = ok; });
    const answers: string[] = [], peer = http.createServer((q, r) => { answers.push(String(q.url)); q.resume(); q.on("end", async () => { await gate; r.writeHead(String(q.url).endsWith("/Ack") ? 410 : 200, { "content-type": "application/json" }).end("{\"outcome\":\"unknown\"}"); }); });
    await new Promise<void>((ok) => { peer.listen(0, "127.0.0.1", ok); });
    const host: Any = { clock: () => 0, counters: { H: () => 5 }, externals: { ack: () => ack, nack: () => !ack }, onViolation: f("onViolation"), onBreach: f("onBreach"), onNotice: f("onNotice"), schedule: f("schedule"), unschedule: () => {} };
    const o: Any = { peers: { jobs: `http://127.0.0.1:${(peer.address() as net.AddressInfo).port}` }, attempts: 1, retryDelay: 5, onError: () => {}, onLost: () => {}, onRequestError: (e: unknown, r: Any) => { told.push(`${textOf(e)} [${String(r?.port)}/${String(r?.event)}]`); }, ...(AUTH.includes(mode) ? { authenticate: () => "me" } : {}) };
    const serve = (gen: Any): Promise<Any> => (durable ? mod.H.serveDurable(gen, { store: new mod.M.MemoryStore(), generation: 1, peerAuth: "none", ...host, ...o }) : mod.H.serveHttp(gen, host, o)) as Promise<Any>;
    let s = await serve(never);
    const ask = async (what: string, id: string, h: Record<string, string> = {}): Promise<string> => { const r = await fetch(`${s.url}/v0/e/jobs/${what}`, { method: what === "~places" ? "GET" : "POST", ...(what === "~places" ? {} : { body: "{\"b\":\"#b\"}" }), headers: { "content-type": "application/json", "message-id": id, "idempotency-key": id, "conversation-key": "#k", ...h } }), b = await r.json() as Any; return `${r.status} ${what === "~places" ? typeof b.places : String(b.outcome)}${b.reason ? ` ${b.reason}` : ""}`; };
    const since = () => { const x = [told.splice(0), lines.splice(at)]; return x; };
    const at = lines.length, fenced = { "delivery-count": "1", ...(durable ? { "viz-store": "s", "viz-generation": "1" } : {}) }, DL = "Job/~DeadLetter", threw = (hook: string, on: string) => `${hook} threw ${DOWN} ${on}`;
    const late = `on timeout 'Late' of 'jobs' of 'e': it is due in the runtime and may be armed by nobody, and ${durable ? "the next restart" : "the instance's next step"} asks for it again`;
    is(`${mode}: a delivery${durable ? " of a VIZ peer, a unit of one," : ""} whose schedule throws`, [await ask("Job", "1", fenced), since()], ["200 received", [[`${threw("schedule", late)} [jobs/Job]`], []]]);
    is(`${mode}: the same delivery again`, [await ask("Job", "1", fenced), since(), s.runtime.snapshot("e").variables.n], ["200 received", [[], []], 1]);
    free();
    await until(() => answers.length > 0); await wait(20);
    is(`${mode}: the places`, [await ask("~places", ""), since()], ["200 number", [[], []]]);
    // (over serveHttp the step of the report asks for the timer again)
    is(`${mode}: a report whose onViolation throws`, [await ask(DL, "1"), since()], ["200 dead_letter", [[...(durable ? [] : [`${threw("schedule", late)} [jobs/Job]`]), `${threw("onViolation", "on a refusal of 'e': property of 'no_dead'")} [jobs/Job]`], []]]);
    // (it is told: it can be one of a new enqueue whose steps failed)
    is(`${mode}: the same report again`, [await ask(DL, "1"), since().map((l) => l.map((x: string) => x.replace(/(dead_letter_again).*/s, "$1")))], ["200 ignored told", [[], [`viz runtime: ${threw("onNotice", "on the notice: 'e': dead_letter_again")}`]]]);
    is(`${mode}: a report of a message that expired, whose onBreach throws`, [await ask(DL, "3", { reason: "expired" }), since().flat().map((l) => l.replace(/message_dropped.*(\[jobs)/s, "message_dropped $1"))], ["200 ended", [`${threw("onBreach", "on a breach of 'e': message_dropped")} [jobs/Job]`]]);
    // an Ack that the broker refuses: the settlement has no request, and its breach is told on standard error with its error
    ack = true; calls.onBreach = 0;
    is(`${mode}: a delivery that is acknowledged`, await ask("Job", "4", { "delivery-count": "1", "conversation-key": "#a" }), "200 received");
    told.splice(0); // (its schedule's)
    await until(() => !!calls.onBreach, 5000); await wait(5);
    is(`${mode}: a settlement whose onBreach throws`, [calls.onBreach, told.splice(0), lines.splice(at).filter((l) => l.includes(threw("onBreach", "on a breach of 'e': ack_refused"))).length], [1, [], 1]);
    is(`${mode}: the next delivery`, await ask("Job", "4", { "delivery-count": "2", "conversation-key": "#a" }), "200 received");
    await s.close();
    s = await serve(lossy);
    await ask(DL, "1"); since();
    is(`${mode}: a second report, whose notice's onNotice throws`, [await ask(DL, "1"), told.splice(0), lines.splice(at).map((l) => l.replace(/(dead_letter_again).*/s, "$1"))], ["200 ignored told", [], [`viz runtime: ${threw("onNotice", "on the notice: 'e': dead_letter_again")}`]]);
    is(`${mode}: and once more, which is told too`, [await ask(DL, "1"), since().map((l) => l.map((x: string) => x.replace(/(dead_letter_again).*/s, "$1")))], ["200 ignored told", [[], [`viz runtime: ${threw("onNotice", "on the notice: 'e': dead_letter_again")}`]]]);
    await s.close(); peer.close(); peer.closeAllConnections();
  }
  // the two that the durable runtime takes for itself, of a host that gives them
  for (const mode of ["Runtime", "serveHttp"]) for (const [how, fail, read] of [...Object.entries(FAILS), ["throws as it is read", FAILS.throws, true]] as [string, () => unknown, true?][]) {
    const at = lines.length, was = fell.length, told: string[] = [], got: string[] = [];
    let calls = 0, breaches = 0;
    const host: Any = { clock: () => 0, counters: { H: () => 5 }, externals: { ack: () => false, nack: () => true }, output: () => {}, schedule: () => {}, unschedule: () => {}, onBroken: () => { calls++; return fail(); }, onNoted: () => { calls++; return fail(); }, onViolation: () => { told.push("onViolation"); }, onNotice: () => { told.push("onNotice"); }, onBreach: () => { breaches++; } };
    if (read) for (const x of ["onBroken", "onNoted"]) Object.defineProperty(host, x, { get: () => { calls++; return fail(); } });
    const s: Any = mode === "Runtime" ? null : await mod.H.serveHttp(lossy, host, { peers: {}, onRequestError: (e: unknown) => { told.push(textOf(e)); } }), rt: Any = s?.runtime ?? new mod.R.Runtime(lossy, host);
    const dead = async () => {
      if (s) { const r = await fetch(`${s.url}/v0/e/jobs/Job/~DeadLetter`, { method: "POST", body: "{\"b\":\"#b\"}", headers: { "message-id": "1", "conversation-key": "#k" } }); got.push(String((await r.json() as Any).outcome)); return; }
      try { got.push(rt.deadLetter("e", "jobs", "Job", ["#b"], { id: "1", key: "#k" }).outcome); } catch (e) { told.push(`onBroken threw ${textOf(e)} on a refusal of 'e': property of 'no_dead'`); got.push(rt.takenDespite("e", e)?.outcome); }
    };
    await dead(); await dead(); await wait(5);
    const its = [...told, ...lines.slice(at)];
    is(`${mode}: onBroken and onNoted, ${how}`, [got, calls, its.length, its.some((l) => l.includes("onBroken") && l.includes("on a refusal of 'e': property of 'no_dead'")), its.some((l) => l.includes("onNoted") && l.includes("on the notice of 'e': dead_letter_again")), fell.length - was, breaches], [["dead_letter", "ignored"], 2, 2, true, true, 0, 0]);
    await s?.close();
  }
}

/** What a settlement finds is in the answer of no step: here a broker refuses the `Ack` of the step that took its delivery. The host has the breach, once: by `onBreach`, or else on standard error under both adapters, and as what `settle` returns
 *  where it settles a message itself */
async function settled(mod: Mod, tmp: string, must: (ok: boolean, what: string) => void): Promise<void> {
  const g = await loadGenerated(load(`type K = opaque
contract D { key m: K  message Job  message Ack  message Nack  queue 1  protocol { initial R  R ? Job -> W  W ! Ack -> E  W ! Nack -> R } }
service S { provides jobs: D max 1  faults { redeliver on jobs, dead_letter 3 on jobs } }`, "component C for S { on jobs[m]?Job { send jobs[m]!Ack } }"), tmp, "settled"), broker = await peerOf(() => 410);
  const its = (l: string[]) => l.filter((x) => x.includes("ack_refused: ")).length, headers = { "content-type": "application/json", "message-id": "1", "conversation-key": "#k", "delivery-count": "1" };
  const out: Any[] = [], rt: Any = new mod.R.Runtime(g, { output: (m: Any) => { out.push(m); }, clock: () => 0 });
  rt.receive("e", "jobs", "Job", [], { id: "1", key: "#k", delivery: 1 });
  const first = rt.settle("e", "jobs", out[0].id, "lost"), second = rt.settle("e", "jobs", out[0].id, "lost");
  must(its(first?.breach ?? []) === 1 && !second?.breach, `Runtime: an Ack that is settled as lost, twice: settle gives ${JSON.stringify([first, second])}`);
  try {
    for (const mode of ["serveHttp", "serveDurable"]) for (const hook of [true, false]) {
      const told: string[] = [], at = lines.length, o = hook ? { onBreach: (_x: string, b: string[]) => { told.push(...b); } } : {}, net = { peers: { jobs: broker.url }, onNotice: () => {} };
      const s: Any = mode === "serveHttp" ? await mod.H.serveHttp(g, o, { ...net, onLost: () => {} }) : await mod.H.serveDurable(g, { store: new mod.M.MemoryStore(), generation: 1, peerAuth: "none", ...net, ...o } as Any);
      const answer = await (await fetch(`${s.url}/v0/e/jobs/Job`, { method: "POST", headers, body: "{}" })).json() as Any;
      // (the one is done with the message when `idle` is over, and the other keeps it, and tells what its commit has)
      if (mode === "serveHttp") await s.idle(); else await until(() => its(told) + its(lines.slice(at)) > 0);
      await s.close();
      const heard = [its(told), its(lines.slice(at))];
      must(answer.outcome === "received" && !answer.breach && heard.join() === (hook ? "1,0" : "0,1"), `${mode}: an Ack that the broker refuses, for a host with ${hook ? "an" : "no"} onBreach: the answer is ${JSON.stringify(answer)}, and the breach is told ${heard[0]} times by the hook and ${heard[1]} on standard error`);
    }
  } finally { broker.close(); }
}

/** A hook that is a getter of the host may give another thing at each read. So each notice, and each violation, of every layer reads its hook once, and does what that read says:
 *  the host has the text, or standard error has it, with what the read threw if it threw */
async function reads(mod: Mod, tmp: string, small: Any, must: (ok: boolean, what: string) => void): Promise<void> {
  const never = await loadGenerated(load(...BROKER("property no_dead: never jobs~DeadLetter")), tmp, "never"), lossy = await loadGenerated(load(...BROKER("property no_dead: never jobs~DeadLetter", ", loss 9 on jobs")), tmp, "lossy"), owed = await loadGenerated(load(...OWED), tmp, "owed");
  type Gives = "throws" | "takes" | "none";
  for (const [first, then] of [["throws", "none"], ["takes", "none"], ["none", "takes"]] as [Gives, Gives][]) {
    /** `of`, whose `name` gives `first` at its first read from `arm` on, and `then` at each later one */
    const host = (of: Any, name = "onNotice") => {
      let n = -1;
      const got: string[] = [], x: Any = { clock: () => 0, counters: { H: () => 5 }, externals: { ack: () => false, nack: () => true, ok: () => true }, schedule: () => {}, unschedule: () => {}, onBreach: () => {}, ...of };
      const take = (...a: Any[]) => { got.push(name === "onNotice" ? String(a[0]) : `broke the property '${a[1]?.property}'`); };
      Object.defineProperty(x, name, { enumerable: true, configurable: true, get: () => { const how = n < 0 ? "takes" : n++ === 0 ? first : then; if (how === "throws") throw new Error(DOWN); return how === "takes" ? take : undefined; } });
      return { x, arm: () => { got.length = 0; n = 0; }, got };
    };
    /** what became of the one text with `of` in it, since the line `at` */
    const its = (at: number, got: string[], of: string): string => {
      const said = lines.slice(at).filter((l) => l.includes(of)), had = got.filter((l) => l.includes(of));
      return [...had.map(() => "takes"), ...said.map((l) => (l.includes(DOWN) ? "throws" : "none"))].join() || "nobody";
    };
    const is = (where: string, had: string) => { must(had === first, `${where}, whose hook ${first === "none" ? "is not there" : first} at the first read, and ${then === "none" ? "is not there" : then} at the next: the text is told by ${had}, not ${first}`); };
    // (the caller has what onViolation threw)
    const called = (of: string, f: () => void) => { try { f(); } catch (e) { lines.push(`${of}: ${textOf(e)}`); } }, dead = (rt: Any) => { called("broke the property 'no_dead'", () => { rt.deadLetter("e", "jobs", "Job", ["#b"], { id: "1", key: "#k" }); }); };
    for (const durable of [false, true]) for (const [what, gen, hook, of, twice] of [["a notice of a dead letter", lossy, "onNotice", "dead_letter_again", true], ["what a dead letter broke, with no onViolation", never, "onNotice", "broke the property 'no_dead'", false], ["what a dead letter broke", never, "onViolation", "broke the property 'no_dead'", false]] as [string, Any, string, string, boolean][]) {
      const h = host({ ...(twice ? { onViolation: () => {} } : hook === "onViolation" ? { onNotice: undefined } : {}), ...(durable ? { store: new mod.M.MemoryStore(), generation: 1, transport: () => {} } : { output: () => {} }) }, hook);
      const rt: Any = durable ? new mod.D.DurableRuntime(gen, h.x) : new mod.R.Runtime(gen, h.x);
      if (durable) rt.start();
      if (twice) dead(rt);
      const at = lines.length;
      h.arm(); dead(rt);
      is(`${durable ? "DurableRuntime" : "Runtime"}: ${what}`, its(at, h.got, of));
    }
    // (a response that a unit finds late. With no hook it is told to no one, and is asked for again at the next step)
    if (first !== "none") for (const durable of [false, true]) {
      let now = 0;
      const h = host({ clock: () => now, ...(durable ? { store: new mod.M.MemoryStore(), generation: 1, transport: () => {} } : { output: () => {} }) }, "onViolation"), rt: Any = durable ? new mod.D.DurableRuntime(owed, h.x) : new mod.R.Runtime(owed, h.x);
      if (durable) rt.start();
      rt.receive("e", "u", "Ask", [], { id: "1" });
      const at = lines.length, of = "broke the property 'answered'";
      now = 1000; h.arm();
      called(of, () => { rt.receiveUnit("e", "u", ["2", "3"].map((id) => ({ msg: "Ping", values: [], id }))); });
      is(`${durable ? "DurableRuntime" : "Runtime"}: a response that a unit finds late`, its(at, h.got, of));
    }
    const peer = await peerOf(() => 0);
    {
      // (the operator settles a message that its peer does not answer)
      const h = host({}), s: Any = await mod.H.serveHttp(small, h.x, { peers: { b: peer.url }, retryDelay: 1000, onLost: () => {} });
      await post(s.url, "/v0/e/u/Two", "1");
      const id = s.runtime.snapshot("e").in_flight.b[0], at = lines.length;
      h.arm();
      try { await s.settleMessage(id, "taken", "the peer has it"); } catch (e) { must(false, `serveHttp: a notice of the adapter: ${textOf(e)}`); }
      is("serveHttp: a notice of the adapter", its(at, h.got, "by the operator: the peer has it"));
      await s.close();
    }
    for (const folder of [false, true]) {
      const h = host({ peers: { b: peer.url }, peerAuth: "none", ...(folder ? { folder: path.join(fs.mkdtempSync(path.join(tmp, "reads-")), "data"), create: true } : { store: new mod.M.MemoryStore(), generation: 1 }) }), at = lines.length;
      h.arm();
      const s: Any = await mod.H.serveDurable(small, h.x);
      is(`serveDurable${folder ? " on a folder" : ""}: a notice of the start`, its(at, h.got, folder ? "a new store is made in" : "peerAuth is \"none\""));
      await s.close();
    }
    peer.close();
  }
}

/** an export of the trace whose sink fails, as it is made, at a line or as it is synced: its caller is told, no step is changed, and the next export has every line that the file lacks */
async function exports(mod: Mod, small: Any, must: (ok: boolean, what: string) => void): Promise<void> {
  for (const at of ["its making", "a line", "its sync"]) for (const [how, fail] of Object.entries(FAILS)) {
    const was = fell.length, line0 = lines.length, file: string[] = [], it = `exportTrace, ${at} ${how}`;
    let on = true, made = 0, asked = 0, synced = 0;
    const down = (here: string) => { if (!on || at !== here || (here === "a line" && ++asked < 3)) return undefined; on = false; return fail(); };
    const rt: Any = new mod.D.DurableRuntime(small, { store: new mod.M.MemoryStore(), generation: 1, clock: () => 0, externals: { ok: () => true }, onNotice: () => {}, transport: () => {},
      trace: (): Any => { made++; return down("its making") ?? { write: (l: string) => { const r = down("a line"); if (!r) file.push(l); return r; }, sync: () => { const r = down("its sync"); if (!r) synced = file.length; return r; }, cut: () => { file.length = synced; } }; } });
    rt.start();
    const d = rt.receive("e", "u", "Go", [], { id: "1" }), d2 = rt.receive("e", "u", "Go", [], { id: "2" });
    let e: unknown, n = -1;
    try { rt.exportTrace(); } catch (x) { e = x; }
    try { n = rt.exportTrace().entries; } catch (x) { must(false, `${it}: the next one throws ${textOf(x)}`); }
    await wait(1);
    const vs = file.slice(1).map((l) => (JSON.parse(l) as { v?: number }).v);
    must(fell.length === was, `${it}: ends the process (${fell.slice(was)[0]})`);
    must(d.outcome === "received" && d2.outcome === "received" && rt.receive("e", "u", "Go", [], { id: "3" }).outcome === "received", `${it}: a step is changed`);
    must(e !== undefined && (how === "throws" ? textOf(e) === DOWN : /the trace's sink gave a promise/.test(textOf(e))), `${it}: its caller gets ${textOf(e)}`);
    must(n === 2 && made === (at === "its making" ? 2 : 1) && vs.join() === "1,2", `${it}: the next one appends ${n} entries to the file made ${made} times, which has the versions ${vs.join()}`);
    must(how === "throws" || lines.slice(line0).filter((l) => l.includes(" trace rejected with ")).length === 1, `${it}: told by ${JSON.stringify(lines.slice(line0))}`);
  }
}
/** a host in plain JavaScript may give, for a hook, what is no function: each place that calls it says so by the name of the hook, and not by that of a variable of its own. What says that there is none (false, say) is given back as it is */
async function named(mod: Mod, g: Any, small: Any, must: (ok: boolean, what: string) => void): Promise<void> {
  const K = await import(pathToFileURL(path.join(mod.src, HOOKS_TS)).href) as typeof import("../src/runtime/hooks.js"), none = [undefined, null, false, 0, ""];
  for (const v of none) must(Object.is((K.calledSafely({ onNotice: v }) as Any).onNotice, v), `an onNotice that is ${JSON.stringify(v)} is not given back as it is`);
  must((K.calledSafely({ fresh: "model" }) as Any).fresh === "model", "the word of 'fresh' is not given back as it is");
  const says = (of: string, name: string, texts: string[]) => {
    const its = [...new Set(texts.flatMap((l) => [...l.matchAll(/(\S+) is not a function/g)].map((m) => m[1])))];
    must(its.join() === name, `${of}: ${name} is no function: it is told ${its.length ? `that ${its.join(", ")} is none` : `by ${JSON.stringify(texts.slice(0, 3))}`}`);
  };
  // (`fresh` may be a word; `serveDurable` reads `onNotice` as it starts, and a runtime its `trace`, as it is made; and the durable runtime asks no `outside` here)
  for (const name of Object.keys(HOOKS)) for (const mode of HOOKS[name].at.filter((m) => !AUTH.includes(m))) {
    if (["externals", "counters", "fresh", "trace"].includes(name) || (name === "onNotice" && mode === "serveDurable") || (name === "outside" && mode === "DurableRuntime")) continue;
    const r = await play(mod, g, mode, name, () => "no function", true);
    says(mode, name, [...r.told, ...r.lines]);
  }
  const thrown = (f: () => unknown): string[] => { try { f(); } catch (e) { return [textOf(e), textOf((e as Any)?.cause)]; } return []; }, host = { clock: () => 0, instanceKey: (e: string) => `#${e}`, output: () => {}, schedule: () => {} };
  for (const [name, its] of [["externals.ok", { externals: { ok: "no function" }, counters: { L: () => 5 } }], ["counters.L", { externals: { ok: () => true }, counters: { L: "no function" } }], ["trace", { externals: { ok: () => true }, counters: { L: () => 5 }, trace: "no function" }]] as [string, Any][])
    says("Runtime", name, thrown(() => new mod.R.Runtime(g, { ...host, ...its }).receive("e", "u", "Go", [], { id: "1", key: "#e" })));
  for (const mode of ["serveHttp", "serveDurable"]) for (const name of ["onNotice", "onError", "onRequestError", "onLost"]) {
    if (name === (mode === "serveDurable" ? "onLost" : "onNotice")) continue; // (the one has no `onLost`, and the other is played above)
    const at = lines.length, told = () => lines.slice(at).filter((l) => l.includes(name)), its: Any = { externals: { ok: () => { throw new Error("the timer's own"); } }, onNotice: () => {}, onBreach: () => {} }, o: Any = { peers: {}, onLost: () => {}, onError: () => {}, onRequestError: () => {}, ...(name === "onRequestError" ? { authenticate: () => { throw new Error("nobody"); } } : {}) };
    (name in its ? its : o)[name] = "no function";
    const s: Any = mode === "serveHttp" ? await mod.H.serveHttp(small, its, o) : await mod.H.serveDurable(small, { store: new mod.M.MemoryStore(), generation: 1, peerAuth: "none", ...its, ...o });
    await post(s.url, "/v0/e/u/Arm", "1"); await post(s.url, "/v0/e/u/Two", "2");
    await until(() => told().length > 0);
    await Promise.race([s.close(), wait(1000)]);
    says(mode, name, told());
  }
}

/** everything; gives what is wrong. `modes`, `hooks`: those to play, for a mutation */
async function all(mod: Mod, tmp: string, modes: Mode[] = ALL, hooks: string[] = Object.keys(HOOKS), parts = ["own", "taken", "kept", "ends", "written", "alone", "turns", "rest", "brokers", "settled", "unread", "names", "reads", "exports", "named", "shape"]): Promise<string[]> {
  const wrong: string[] = [], must = (ok: boolean, what: string) => { if (!ok) wrong.push(what); };
  const g = await loadGenerated(load(...PROGRAM), tmp, "hooks"), small = await loadGenerated(load(...SMALL), tmp, "small");
  for (const mode of modes) {
    const durable = DURABLE.includes(mode), good = await play(mod, g, mode, null, () => undefined);
    // (over HTTP, the message that finds the store's older instance after its commit gets no answer, and its retry a 500)
    const steps = ["Go received", "Arm received", "Go received", "Off received", "Bad received", "Bad refused", "Go received", "Go received",
      ...(DURABLE.includes(mode) ? ["Go refused", ...Array<string>(3).fill("Go received"), HTTP.includes(mode) ? "Go 0, then 500" : "Go refused", "Go refused"] : [])];
    must(good.served && good.answers.join() === steps.join(), `${mode}: the program itself gives ${good.answers.join()}`);
    for (const name of hooks) {
      const { at, told, about } = HOOKS[name];
      if (!at.includes(mode)) continue;
      for (const [how, fail] of Object.entries(FAILS)) {
        const throwing = how === "throws";
        if (throwing && !told) continue;
        const was = fell.length, r = await play(mod, g, mode, name, fail), it = `${mode}: ${name} ${how}`;
        must(fell.length === was, `${it}: ends the process (${fell.slice(was)[0]})`);
        must(r.called > 0, `${it}: it is never called`);
        must(r.served, `${it}: the next request is not served`);
        if (told) must(r.answers.join() === good.answers.join() && r.n === good.n, `${it}: the steps are changed: ${r.answers.join()} (n = ${r.n}), not ${good.answers.join()} (${good.n})`);
        // (the sink of a trace says by returning that its line is durable, and one that gives a promise has not: no step is made)
        if (name === "trace") must(r.answers.every((a) => a.endsWith(" refused")), `${it}: a step is made: ${r.answers.join()}`);
        const line = r.lines.find((l) => l.includes(name) && l.includes(" rejected with "));
        if (!throwing) must(!!line && (how.includes("written") || line.includes(DOWN)) && (!about || about.test(line)), `${it}: told by ${JSON.stringify(line ?? r.lines.slice(0, 3))}`);
        else {
          const says = [...r.told, ...r.lines].filter((l) => l.includes(DOWN));
          must(says.length > 0, `${it}: told to nobody`);
          // (what a hand-off's functions throw, and a store breach's, is told with the hand-off, or the breach)
          if (HTTP.includes(mode) && (!durable || AT_STEP.includes(name))) must(says.some((l) => l.includes(`${name} threw ${DOWN}`) && about!.test(l)), `${it}: told by ${JSON.stringify(says[0])}`);
        }
        const its = throwing ? 0 : r.lines.filter((l) => l.includes(` ${name} rejected with `) || l.includes(` ${name}.`)).length;
        must(throwing || its === r.called, `${it}: ${r.called} calls are told ${its} times`);
      }
      // (a getter that throws. `serveDurable` reads `onNotice` once, as it starts)
      if (told && !(durable && HTTP.includes(mode) && name === "onNotice")) {
        const r = await play(mod, g, mode, name, FAILS.throws, true), it = `${mode}: ${name} throws as it is read`, says = [...r.told, ...r.lines].filter((l) => l.includes(DOWN));
        must(r.called > 0, `${it}: it is never read`);
        must(r.served, `${it}: the next request is not served`);
        must(r.answers.join() === good.answers.join() && r.n === good.n, `${it}: the steps are changed: ${r.answers.join()} (n = ${r.n}), not ${good.answers.join()} (${good.n})`);
        must(says.length > 0, `${it}: told to nobody`);
        if (mode.startsWith("serveHttp")) must(says.some((l) => l.includes(`${name} threw ${DOWN}`) && about!.test(l)), `${it}: told by ${JSON.stringify(says[0])}`);
      }
    }
  }
  if (parts.includes("own")) await own(mod, small, must);
  if (parts.includes("taken")) await taken(mod, small, must);
  if (parts.includes("kept")) await kept(mod, g, must);
  if (parts.includes("ends")) await ends(mod, tmp, must);
  if (parts.includes("written")) await written(mod, small, must);
  if (parts.includes("alone")) await alone(mod, g, await loadGenerated(load(...MAX), tmp, "max"), must);
  if (parts.includes("turns")) await turns(mod, g, must);
  if (parts.includes("rest")) await rest(mod, small, await loadGenerated(load(...OWED), tmp, "owed"), must);
  if (parts.includes("brokers")) await brokers(mod, tmp, must);
  if (parts.includes("settled")) await settled(mod, tmp, must);
  if (parts.includes("unread")) await unread(mod, small, must);
  if (parts.includes("names")) await names(mod, small, must);
  if (parts.includes("reads")) await reads(mod, tmp, small, must);
  if (parts.includes("exports")) await exports(mod, small, must);
  if (parts.includes("named")) await named(mod, g, small, must);
  if (parts.includes("shape")) {
    for (const at of shapeOf(mod.src)) must(false, `the text of an error is made outside the guard: ${at}`);
    // (what it must find, and what it must not)
    for (const [n, code] of [
      [1, "function f(e: unknown) { try { setTimeout(() => { use((e as Error).message); }, 0); } catch { return; } }"], [0, "function f(e: unknown) { try { use((e as Error).message); } catch { return; } }"],
      [0, "function f(e: unknown) { try { [1].map(() => use((e as Error).message)); } catch { return; } }"], [1, "function f(e: unknown) { try { return () => (e as Error).message; } catch { return; } }"],
      [1, "try { go(); } catch (e) { if (isA(e, StoreBreach)) return; use((e as Error).message); }"], [0, "try { go(); } catch (e) { if (!isA(e, StoreBreach)) return; use((e as Error).message); }"],
      [0, "try { go(); } catch (e) { if (isA(e, StoreBreach)) use(e.message); }"], [1, "try { go(); } catch (e) { if (isA(e, StoreBreach)) go(); else use((e as Error).message); }"],
      [1, "try { go(); } catch (e) { if (isA(e, StoreBreach) || other) use((e as Error).message); }"], [0, "try { go(); } catch (e) { if (!isA(e, Malformed) && !isA(e, BadMessage)) throw e; use(e.message); }"],
      [1, "try { go(); } catch (e) { use(isA(e, StoreBreach) ? 1 : (e as Error).message); }"], [2, "function f(e: unknown) { const text = written(e); line(() => text); }"], [0, "function f(e: unknown) { line(() => written(e)); }"],
      [1, "function f(e: unknown) { const err = new Error(`threw ${say(e)}`); }"], [0, "function f(e: unknown) { const err = new Error(plain(`threw ${say(e)}`)); }"], [1, "function f(e: unknown) { toStderr(() => say(e)); }"], [0, "function f(e: unknown) { line(() => `threw ${say(e)}`); }"],
      [0, "function f(es: unknown[]) { giveNotice(host, () => es.map((e) => say(e)).join()); }"], [1, "function f(e: unknown) { const text = say(e); line(() => text); }"], [1, "function failureOf(e: unknown) { return say(e); } function f(e: unknown) { throw new Error(failureOf(e)); }"], [0, "function f(e: unknown) { why = `it failed: ${say(e)}`; }"],
      [1, "function f(e: unknown) { const message = describeThrown(e, undefined, true); }"], [0, "const say = (e: unknown) => describeThrown(e, undefined, true);"],
    ] as [number, string][]) must(shapeOf(mod.src, code).length === n, `the gate of the guards finds ${shapeOf(mod.src, code).length} places, not ${n}, in: ${code}`);
  }
  return wrong;
}

/** `fails`: words of the failure that it must cause first, and that the code without it does not have */
interface Mutation { name: string; fails: string; file: string; from: string; to: string; modes?: Mode[]; hooks?: string[]; parts?: string[] }
const HOOKS_TS = "runtime/hooks.ts", HTTP_TS = "runtime/http.ts", INDEX = "runtime/index.ts", DUR = "runtime/durable/index.ts", TRACE = "runtime/trace.ts";
const HEAR = "if (!told) hear(r, rejected(String(k), args)); return r;";
const MUTATIONS: Mutation[] = [
  { name: "serveHttp tells nobody of a breach that a settlement finds, where the host has no onBreach", fails: "serveHttp: an Ack that the broker refuses, for a host with no onBreach", file: HTTP_TS, from: "          tellFound(o.entity, breach);\n", to: "", modes: [], parts: ["settled"] },
  { name: "serveHttp tells it on standard error too where the host has an onBreach", fails: "serveHttp: an Ack that the broker refuses, for a host with an onBreach", file: HTTP_TS, from: "if (breach?.length && !told.has(breach)) breachToStderr(entity, breach);", to: "if (breach?.length) breachToStderr(entity, breach);", modes: [], parts: ["settled"] },
  { name: "settle does not return what it found", fails: "Runtime: an Ack that is settled as lost, twice", file: INDEX, from: "this.redelivers(this.port(port))) return this.attempt<{ breach?: string[] }>(", to: "this.redelivers(this.port(port))) void this.attempt<{ breach?: string[] }>(", modes: [], parts: ["settled"] },
  { name: "the durable runtime keeps a report whose timers it has not got", fails: "a report of a dead letter whose timer an error of the engine cuts", file: INDEX, from: "half = !!h.half || h.done !== undefined,", to: "half = !!h.half,", modes: [], parts: ["brokers"] },
  { name: "a hook that is no function is told by the name of a variable", fails: "onViolation is no function: it is told that", file: HOOKS_TS, from: "return its && CALLED.has(k) ? noFunction(String(k)) : its;", to: "return its;", modes: [], parts: ["named"] },
  { name: "so is an external, or a counter, that is none", fails: "externals.ok is no function: it is told that", file: HOOKS_TS, from: "return f && noFunction(`${option}.${String(k)}`);", to: "return f;", modes: [], parts: ["named"] },
  { name: "what says that there is no hook (null, false) is a hook that is no function", fails: "an onNotice that is null is not given back as it is", file: HOOKS_TS, from: "return its && CALLED.has(k) ?", to: "return its !== undefined && CALLED.has(k) ?", modes: [], parts: ["named"] },
  { name: "the durable runtime keeps a dead letter whose timers it has not got", fails: "a dead letter whose timer an error of the engine cuts", file: INDEX, from: "if (ownError(m.e)) hold.half = true;", to: "", modes: [], parts: ["brokers"] },
  { name: "the error of a hook escapes a part of its text", fails: "an odd name in what it threw: its text is", file: HOOKS_TS, from: "plain(`${hook} threw ${say(cause)} ${aboutOf(hook, args)}${then}`)", to: "`${hook} threw ${say(cause)} ${plain(aboutOf(hook, args))}${then}`", modes: [], parts: ["names"] },
  { name: "several errors escape a part of their text", fails: "several errors, a HookError among them: the text is", file: "runtime/errors.ts", from: "plain(errors.map((e) => say(e, room)).join(\"; \"))", to: "errors.map((e) => say(e, room)).join(\"; \")", modes: [], parts: ["names"] },
  { name: "what a timer's step threw is given to onError as it is", fails: "serveHttp, a text that is written as an escaped one, thrown in a timer's step", file: HTTP_TS, from: "new Error(plain(`the step threw ${say(e, room)}`))", to: "new Error(`the step threw ${say(e, room)}`)", modes: [], parts: ["names"] },
  { name: "what a callback threw beside a timer's step is given to onError as it is", fails: "thrown beside the error of a timer's step", file: HTTP_TS, from: "new Error(plain(`a callback of the host threw ${say(x, room)}`))", to: "new Error(`a callback of the host threw ${say(x, room)}`)", modes: [], parts: ["names"] },
  { name: "an escaped text is escaped again at an entrance for a frontend", fails: "an escaped text at an entrance for a frontend", file: "runtime/http-frontend.ts", from: "describeThrown(x, undefined, true)", to: "describeThrown(x)", modes: [], parts: ["names"] },
  { name: "a text of a thrown value is made outside what escapes it", fails: "is not escaped: say(e)", file: HTTP_TS, from: "const text = plain(say(e)), key", to: "const text = say(e), key", modes: [], parts: ["shape"] },
  { name: "several errors are escaped again in the line that tells them", fails: "several errors, a HookError among them: the text is", file: "runtime/errors.ts", from: "say(e, room)", to: "String((e as Error).message)", modes: [], parts: ["names"] },
  { name: "the error of a hook is escaped again in the line that tells it", fails: "a line with it, after an odd name", file: HOOKS_TS, from: "describeThrown(x, room, true)", to: "describeThrown(x, room)", modes: [], parts: ["names"] },
  { name: "a diagnostic is a text made before its call", fails: "made outside the guard: http.ts", file: HTTP_TS, from: "if (!tell) { line(() => `${where}: ${written(err, room)}`); return; }", to: "if (!tell) { const text = `${where}: ${written(err, room)}`; line(() => text); return; }", modes: [], parts: ["shape"] },
  { name: "the message of a host's error is read with no guard", fails: "made outside the guard: http.ts", file: HTTP_TS, from: "over = true; why = say(e); }", to: "over = true; why = (e as Error).message; }", modes: [], parts: ["shape"] },
  { name: "the adapter makes an error of the host's own list of breaches", fails: "ends the process", file: HTTP_TS, from: "report(new StepError(textsOf(breach) ?? []));", to: "report(new StepError(breach));", modes: [], parts: ["unread"] },
  { name: "so is why a fetch failed", fails: "a fetch that fails with", file: HTTP_TS, from: "unmade.has(heldBy(e, \"cause\") as object);", to: "unmade.has((e as { cause?: unknown }).cause as object);", modes: [], parts: ["unread"] },
  { name: "the promise of a hook is not heard", fails: "onBreach rejects: ends the process", file: HOOKS_TS, from: HEAR, to: "return r;", modes: ["serveHttp"], hooks: ["onBreach"] },
  { name: "the promise of a function that an option holds is not heard", fails: "externals rejects: ends the process", file: HOOKS_TS, from: "if (!told) hear(r, rejected(`${option}.${String(k)}`, [])); return r;", to: "return r;", modes: ["Runtime"], hooks: ["externals"] },
  { name: "a rejection is heard, and told to nobody", fails: "onBreach rejects: told by []", file: HOOKS_TS, from: HEAR, to: "hear(r, () => {}); return r;", modes: ["Runtime"], hooks: ["onBreach"] },
  { name: "a rejection does not say what it was about", fails: "schedule rejects: told by \"viz runtime: schedule rejected with the host is down\"", file: HOOKS_TS, from: "rejected with ${say(e)} ${aboutOf(name, args)}`", to: "rejected with ${say(e)}`", modes: ["Runtime"], hooks: ["schedule"] },
  { name: "the promise of a trace's sink is taken for a line that is written", fails: "Runtime: trace rejects: a step is made", file: TRACE, from: "  if (!promise) return;\n", to: "  return;\n", modes: ["Runtime"], hooks: ["trace"] },
  { name: "the promise of an export's sink is not heard", fails: "exportTrace, a line rejects: ends the process", file: TRACE, from: "if (unheard) hear(answer,", to: "if (false) hear(answer,", modes: [], parts: ["exports"] },
  { name: "a rejection of a trace's sink has the line, with the message", fails: "Runtime: trace rejects: told by", file: HOOKS_TS, from: "      case \"trace\": return \"on a line, or the file, of the trace\";\n", to: "", modes: ["Runtime"], hooks: ["trace"] },
  { name: "a file whose header failed is made again", fails: "exportTrace, a line throws: the next one appends", file: DUR, from: "const sink = this.sink ??= sinkOf(", to: "const sink = this.sink = sinkOf(", modes: [], parts: ["exports"] },
  { name: "a promise that cannot be read is told to nobody", fails: "told by []", file: HOOKS_TS, from: "  } catch (e) { failed(e); }\n}", to: "  } catch { /* gone */ }\n}", modes: ["Runtime"], hooks: ["onViolation"] },
  { name: "a rejection is told by each layer", fails: "calls are told", file: HOOKS_TS, from: "const told = OWN.has(k) || heard.has(its),", to: "const told = OWN.has(k),", modes: ["serveDurable"], hooks: ["fresh"] },
  { name: "a rejection of the functions that an option holds is told by each layer", fails: "calls are told", file: HOOKS_TS, from: "  if (heard.has(given)) return given;\n", to: "  const heard = new WeakSet<object>();\n", modes: ["serveHttp"], hooks: ["externals"] },
  { name: "a promise that a hook gives again is told once", fails: "externals rejects, one promise for all its calls,: 4 calls are told 1 times", file: HOOKS_TS, from: "  if (r === null || (typeof r !== \"object\" && typeof r !== \"function\")) return;\n", to: "  if (r === null || (typeof r !== \"object\" && typeof r !== \"function\")) return;\n  const seen = ((globalThis as { seen?: WeakSet<object> }).seen ??= new WeakSet());\n  if (seen.has(r)) return;\n  seen.add(r);\n", modes: ["Runtime"], hooks: ["externals"] },
  { name: "the error of onBreach is not beside the step's", fails: "a step refused after a breach that onBreach throws at: ", file: INDEX, from: "if (!err.hookFailed) { err.hookFailed = true; err.hookError = h; }", to: "void h;", modes: [], parts: ["taken"] },
  { name: "the error of onBreach is not beside that of the step's work", fails: "a step whose schedule and onBreach throw: ", file: INDEX, from: "      if (hook) { err.hookFailed = true; err.hookError = hook.e; }", to: "", modes: [], parts: ["taken"] },
  { name: "onBreach of serveDurable is told as it throws", fails: "onBreach throws: told by", file: HTTP_TS, from: "{ after(\"onBreach\", [x, breach], () => { (opts.onBreach ?? breachToStderr).call(opts, x, breach, d, id); }); }", to: "{ (opts.onBreach ?? breachToStderr).call(opts, x, breach, d, id); }", modes: ["serveDurable"], hooks: ["onBreach"] },
  { name: "schedule of serveDurable is told as it throws", fails: "schedule throws: told by", file: HTTP_TS, from: "after(\"schedule\", [t], () => { try { arms.call(opts, t); } catch (e) { runtime.notTaken(t); throw e; } }, UNARMED_KEPT)", to: "arms.call(opts, t)", modes: ["serveDurable"], hooks: ["schedule"] },
  { name: "unschedule of serveDurable is told as it throws", fails: "unschedule throws: told by", file: HTTP_TS, from: "after(\"unschedule\", [t], () => { drops.call(opts, t); })", to: "drops.call(opts, t)", modes: ["serveDurable"], hooks: ["unschedule"] },
  { name: "serveDurable does not say that a timer is armed by nobody", fails: "a schedule that throws is told so", file: HTTP_TS, from: "runtime.notTaken(t); throw e; } }, UNARMED_KEPT)", to: "runtime.notTaken(t); throw e; } })", modes: [], parts: ["kept"] },
  { name: "the errors of a request's hooks go to standard error", fails: "a schedule that throws is told so", file: HTTP_TS, from: "try { its = within(errors, entry); } finally {", to: "try { its = entry(); } finally {", modes: [], parts: ["kept"] },
  { name: "a refusal is judged by the copy that ack is given", fails: "a refusal that onViolation has is told by", file: HTTP_TS, from: "if (fresh && its) for (const d of \"deliveries\" in its ? its.deliveries : [its]) t.met(d);", to: "if (fresh && its) for (const d of \"deliveries\" in its ? its.deliveries : [its]) t.met(structuredClone(d));", modes: [], parts: ["kept"] },
  { name: "a refusal that no onViolation has is told to nobody", fails: "a refusal with no onViolation is told by []", file: HTTP_TS, from: "      if (fresh && its) for (const d of", to: "      if (!fresh && its) for (const d of", modes: [], parts: ["kept"] },
  { name: "the runtime calls the host's options as they are", fails: "output rejects: ends the process", file: INDEX, from: "this.opts = calledSafely(opts);", to: "this.opts = opts;", modes: ["Runtime"], hooks: ["output"] },
  { name: "the durable runtime calls the host's options as they are", fails: "rejects: ends the process", file: DUR, from: "this.opts = calledSafely(opts);", to: "this.opts = opts;", modes: ["DurableRuntime"], hooks: ["onUnknown"] },
  { name: "serveHttp calls the host's options as they are", fails: "onBreach rejects: ends the process", file: HTTP_TS, from: "  rt = calledSafely(rt);\n", to: "", modes: ["serveHttp"], hooks: ["onBreach"] },
  { name: "serveDurable calls the host's options as they are", fails: "onBreach rejects: ends the process", file: HTTP_TS, from: "  const internal = internalOf.get(opts) ?? {};\n  opts = calledSafely(opts);\n", to: "  const internal = internalOf.get(opts) ?? {};\n", modes: ["serveDurable"], hooks: ["onBreach"] },
  { name: "what a hook throws is thrown by the step of serveHttp, and is not named", fails: "onBreach throws: told by", file: HTTP_TS, from: "      const err = new HookError(hook, args, e, then);\n", to: "      if (hook) throw e;\n      const err = new HookError(hook, args, e, then);\n", modes: ["serveHttp"], hooks: ["onBreach"] },
  { name: "what a hook throws in a request is told to nobody", fails: "onBreach throws: told to nobody", file: HTTP_TS, from: "      tellErrors();\n      tellRefused(", to: "      tellRefused(", modes: ["serveHttp"], hooks: ["onBreach"] },
  { name: "the same, for a host that tells its callers apart", fails: "onBreach throws: told to nobody", file: "runtime/http-frontend.ts", from: "finally { errors.forEach(report); }", to: "finally { errors.length = 0; }", modes: ["serveHttp, authenticated"], hooks: ["onBreach"] },
  { name: "a notice that throws is told to nobody", fails: "onNotice throws: told to nobody", file: HOOKS_TS, from: "if (tell) { tell.call(host, text); return; }\n  } catch (e) { line(", to: "if (tell) { tell.call(host, text); return; }\n  } catch (e) { void (", modes: ["serveDurable"], hooks: ["onNotice"] },
  { name: "an onOwed that throws is told to nobody", fails: "onOwed throws: told to nobody", file: DUR, from: "      line(() => `viz runtime: ${new HookError(\"onOwed\", [entity], e).message}`);\n", to: "      void e;\n", modes: ["DurableRuntime"], hooks: ["onOwed"] },
  { name: "a schedule that throws cuts the step's work", fails: "the work left of a step whose schedule throws", file: INDEX, from: "met.push({ hook: \"schedule\", args: [t], e }); }\n    }\n    for (const t of drops)", to: "throw e; }\n    }\n    for (const t of drops)", modes: [], parts: ["ends"] },
  { name: "a timer that schedule threw at is not asked for again", fails: "the timer is asked for again: ", file: INDEX, from: "try { call(); } catch (e) { this.unarmed(t); throw e; }", to: "try { call(); } catch (e) { throw e; }", modes: [], parts: ["taken"] },
  { name: "serveHttp does not say that a timer is armed by nobody", fails: "the timer is asked for again: ", file: HTTP_TS, from: "runtime.unarmed(t); throw e;", to: "throw e;", modes: [], parts: ["taken"] },
  { name: "a timer that schedule threw at is asked for at every step", fails: "the timer is asked for again: ", file: INDEX, from: "inst.unasked!.delete(name); ", to: "", modes: [], parts: ["taken"] },
  { name: "an output that throws keeps the messages after it", fails: "an output that throws: ", file: INDEX, from: "met.push({ hook: \"output\", args: [o], e }); }\n    }\n    hold.p = null;\n    return d;", to: "met.push({ hook: \"output\", args: [o], e }); break; }\n    }\n    hold.p = null;\n    return d;", modes: [], parts: ["taken"] },
  { name: "an unschedule that throws cuts the step's work", fails: "the work left of a step whose unschedule throws", file: INDEX, from: "for (const t of drops) try { this.opts.unschedule?.(t); } catch (e) { met.push({ hook: \"unschedule\", args: [t], e }); }", to: "for (const t of drops) try { this.opts.unschedule?.(t); } catch (e) { throw e; }", modes: [], parts: ["ends"] },
  { name: "the caller is not told that the step was taken", fails: "the delivery undefined", file: INDEX, from: "    if (d && hold.met) hold.taken = { e, d };\n", to: "", modes: [], parts: ["taken"] },
  { name: "any error has the delivery of the last step", fails: "another error, or another instance, has the delivery", file: INDEX, from: "return t && Object.is(t.e, e) ? t : undefined;", to: "return t;", modes: [], parts: ["taken"] },
  { name: "the second error of a step is told to nobody", fails: "the second error of a step is told by []", file: INDEX, from: "for (const m of met.slice(1)) if (!work || m !== hook) line(", to: "for (const m of met.slice(1)) if (!work || m !== hook) void (", modes: [], parts: ["taken"] },
  { name: "what onViolation throws is the answer of serveDurable", fails: "whose onViolation throws, is answered 500", file: HTTP_TS, from: "  const { guarded, within, during } = hookGuard(opts, apart, (e) => ended(e) || isA(e, StoreBreach));", to: "  const { guarded, within, during } = hookGuard(opts, apart, () => true);", modes: [], parts: ["rest"] },
  { name: "a notice of the runtime over serveHttp is heard by two layers", fails: "a notice of the runtime whose onNotice rejects: ", file: HTTP_TS, from: "{ if (tell) tell.call(rt, text); else line(() => `viz runtime: ${text}`); }; }", to: "(tell ? tell.call(rt, text) : line(() => `viz runtime: ${text}`)); }", modes: [], parts: ["alone"] },
  { name: "what schedule throws at the host's own step is not given to onError", fails: "the host's own step whose schedule throws, with onError: told by []", file: HTTP_TS, from: "else if ((hook === \"schedule\" || hook === \"unschedule\") && heldBy(opts, \"onError\"))", to: "else if (!hook)", modes: [], parts: ["alone"] },
  { name: "the same is given to onError within the step", fails: "the host's own step whose schedule throws, with onError: told by", file: HTTP_TS, from: "apart.soon(() => { reportOf(opts, args[0] as Scheduled, err); });", to: "reportOf(opts, args[0] as Scheduled, err);", modes: [], parts: ["alone"] },
  { name: "what schedule throws is given to onError with no turn between", fails: "steps the instance again while its schedule is down is called 0, 50, 50, 50 times", file: HTTP_TS, from: "apart.soon(() => { reportOf(opts, args[0] as Scheduled, err); });", to: "queueMicrotask(() => { reportOf(opts, args[0] as Scheduled, err); });", modes: [], parts: ["turns"] },
  { name: "so is what the clock throws as a timer is armed", fails: "steps the instance again while its clock is down is called 0, 50, 50, 50 times", file: HTTP_TS, from: "apart.soon(() => { reportOf(opts, t, e); });", to: "queueMicrotask(() => { reportOf(opts, t, e); });", modes: [], parts: ["turns"] },
  { name: "what the clock throws as a timer is armed is told to nobody after close", fails: "a step whose clock is down, then close, in a timer's turn: onError is called 0 times", file: HTTP_TS, from: "apart.soon(() => { reportOf(opts, t, e); });", to: "apart.soon(() => { if (!closed) reportOf(opts, t, e); });", modes: [], parts: ["turns"] },
  { name: "close of serveDurable does not wait for the reports", fails: "serveDurable: a step whose schedule is down, then close, in a", file: HTTP_TS, from: "server.close(() => { void apart.over().then(resolve); });", to: "server.close(() => { resolve(); });", modes: [], parts: ["turns"] },
  { name: "onLost is called with no turn between", fails: "whose message is lost again, is called 0, 50, 50, 50 times", file: HTTP_TS, from: "    apart.soon(() => {\n      const n", to: "    queueMicrotask(() => {\n      const n", modes: [], parts: ["turns"] },
  { name: "close does not wait for the losses to be told", fails: "close, while onLost sends again what is lost: ", file: HTTP_TS, from: "    apart.soon(() => {\n      const n =", to: "    setImmediate(() => {\n      const n =", modes: [], parts: ["turns"] },
  { name: "idle does not wait for the losses to be told", fails: "a message is lost, then idle resolves: onLost was called 0 times", file: HTTP_TS, from: "    idle,\n    async settled", to: "    async idle() { while (pending.size) await Promise.allSettled([...pending.values()].flat()); },\n    async settled", modes: [], parts: ["turns"] },
  { name: "settled does not wait for the loss to be told", fails: "a message is lost, then settled resolves: onLost was called 0 times", file: HTTP_TS, from: "await Promise.all(pending.get(id) ?? []); await lossTold(id);", to: "await Promise.all(pending.get(id) ?? []);", modes: [], parts: ["turns"] },
  { name: "nor does settleMessage", fails: "a message is lost, then settleMessage resolves: onLost was called 0 times", file: HTTP_TS, from: "      await pending.get(id)?.[0];\n      await lossTold(id);", to: "      await pending.get(id)?.[0];", modes: [], parts: ["turns"] },
  { name: "settled waits for the onLost that awaits it", fails: "an onLost that awaits idle and settled of its own message, by idle: they never resolve", file: HTTP_TS, from: "else untold.delete(o.id);", to: "else setTimeout(() => { untold.delete(o.id); }, 4000);", modes: [], parts: ["turns"] },
  { name: "close of serveHttp does not wait for what is reported meanwhile", fails: "serveHttp: close, while an onLost takes a step whose schedule is down", file: HTTP_TS, from: "      await idle();\n    },", to: "      do { await Promise.allSettled([...pending.values()].flat()); await aTurn(); } while (pending.size || untold.size);\n    },", modes: [], parts: ["turns"] },
  { name: "nor does that of serveDurable", fails: "serveDurable: close, while onError takes a step again", file: HTTP_TS, from: "server.close(() => { void apart.over().then(resolve); });", to: "server.close(() => { setImmediate(resolve); });", modes: [], parts: ["turns"] },
  { name: "ended is called with no turn between", fails: "whose next attempt ends too, is called 0, 50, 50, 50 times", file: DUR, from: "if (h?.ended) setImmediate(() => {", to: "if (h?.ended) queueMicrotask(() => {", modes: [], parts: ["turns"] },
  { name: "a function of a record that is put back is heard once more", fails: "put back, twice: a call that rejects is told 3 times", file: HOOKS_TS, from: "if (!told) hear(r, rejected(`${option}.", to: "hear(r, rejected(`${option}.", modes: [], parts: ["written"] },
  { name: "a function that its caller hears counts as heard elsewhere", fails: "put as an external: a call that rejects is told 0 times", file: HOOKS_TS, from: "if (!OWN.has(k) || heard.has(its)) heard.add(call);", to: "heard.add(call);", modes: [], parts: ["written"] },
  { name: "what a hook throws at a wake does not name the wake", fails: "a wake whose schedule throws, with no onError: told by", file: HTTP_TS, from: "line(() => `viz runtime: ${at}${say(err)}`);", to: "line(() => `viz runtime: ${say(err)}`);", modes: [], parts: ["alone"] },
  { name: "an entry with no step has a delivery", fails: "takenDespite of an entry that ends discarded, a reply of a closed exchange: the delivery", file: INDEX, from: "if (d && hold.met) hold.taken", to: "if (d) hold.taken", modes: [], parts: ["ends"] },
  { name: "a step that rejects its message has no delivery", fails: "takenDespite of an entry that ends rejected", file: INDEX, from: "if (d && hold.met) hold.taken", to: "if (d?.outcome === \"received\") hold.taken", modes: [], parts: ["ends"] },
  { name: "what is set on a record of the options is lost", fails: "an external set on the runtime's options is not the host's", file: HOOKS_TS, from: "    has: (_o, k) => k in given,\n    ...writtenTo(given),\n", to: "    has: (_o, k) => k in given,\n", modes: [], parts: ["written"] },
  { name: "what is deleted of the options stays", fails: "is still the host's", file: HOOKS_TS, from: "deleteProperty: (_o, k) => Reflect.deleteProperty(to, k),", to: "", modes: [], parts: ["written"] },
  { name: "an ack that rejects ends the process", fails: "ack that rejects: ends the process", file: DUR, from: "{ hear(ack.call(o, a, replayed), rejected(\"ack\", [])); }", to: "{ ack.call(o, a, replayed); }", modes: [], parts: ["rest"] },
  { name: "the operator's log that rejects ends the process", fails: "log that rejects: ends the process", file: DUR, from: "    hear(o.log(`OL:", to: "    ((_r: unknown, _f: unknown) => {})(o.log(`OL:", modes: [], parts: ["rest"] },
  { name: "onLost that rejects ends the process", fails: "onError and onLost, rejects: one ends the process", file: HTTP_TS, from: "hear(opts.onLost?.(o, why), (h) =>", to: "((_r: unknown, _f: (h: unknown) => void) => {})(opts.onLost?.(o, why), (h) =>", modes: [], parts: ["own"] },
  { name: "onRequestError that rejects ends the process", fails: "onRequestError and authenticate, rejects: one ends the process", file: "runtime/http-frontend.ts", from: "hear(tell.call(opts, e, where), (x) =>", to: "((_r: unknown, _f: (x: unknown) => void) => {})(tell.call(opts, e, where), (x) =>", modes: [], parts: ["own"] },
  { name: "a timer that a report's step asks for, and schedule throws at, is told to nobody", fails: "a report whose schedule and onViolation throw", file: INDEX, from: "    if (of) hold.ended = { inferred: out, of };\n    this.arms(entity, inst, armed, (hold.met ??= []));", to: "    if (of) hold.ended = { inferred: out, of };\n    this.arms(entity, inst, armed, []);\n    hold.met ??= [];", modes: [], parts: ["brokers"] },
  { name: "what onViolation throws cuts the report of what it is told of", fails: "a report whose schedule and onViolation throw", file: INDEX, from: "catch (e) { met.push({ hook, args: [entity, v, d], e }); return; }", to: "finally { void d; }", modes: [], parts: ["brokers"] },
  { name: "a step forgets the errors of the dead letter before it", fails: "a delivery that says the message before it was given up, whose onViolation throws", file: INDEX, from: "const met: Met[] = (hold.met ??= []);\n    if (att)", to: "const met: Met[] = (hold.met = []);\n    if (att)", modes: [], parts: ["brokers"] },
  { name: "the errors of a dead letter whose delivery's own step throws are told to nobody", fails: "a delivery that says the message before it was given up, whose own step throws", file: INDEX, from: "hold.half = true;\n          line(", to: "hold.half = true;\n          void (", modes: [], parts: ["brokers"] },
  { name: "a report changes the ledger before the clock is read, and nothing puts it back", fails: "the same report again, of a message that never came", file: INDEX, from: "    const s = this.asOf(entity, inst, null, fresh);\n    if (!was && rd) this.note(", to: "    hold.undo = undefined; isOver(L, i, id, enq, { how: \"dead\", d: N!, c: what });\n    const s = this.asOf(entity, inst, null, fresh);\n    if (!was && rd) this.note(", modes: [], parts: ["brokers"] },
  { name: "an onNoted that throws cuts the entry", fails: "Runtime: onBroken and onNoted, throws", file: INDEX, from: "catch (e) { line(() => `viz runtime: ${new HookError(\"onNoted\"", to: "catch (e) { if (text) throw e; line(() => `viz runtime: ${new HookError(\"onNoted\"", modes: [], parts: ["brokers"] },
  { name: "a hook of serveHttp that throws as it is read is not named", fails: "onBreach throws as it is read: told by", file: HTTP_TS, from: "{ try { return rt[name]; } catch (e) { return () => { throw e; }; } };", to: "rt[name];", modes: ["serveHttp"], hooks: ["onBreach"] },
  { name: "an onOccurrences of serveHttp that throws as it is read is not named", fails: "onOccurrences throws as it is read: told by", file: HTTP_TS, from: "const tell = hookOf(\"onOccurrences\");", to: "const tell = rt.onOccurrences;", modes: ["serveHttp"], hooks: ["onOccurrences"] },
  { name: "an onViolation of serveHttp that throws as it is read is the answer", fails: "onViolation throws as it is read: ", file: HTTP_TS, from: "told.by(rt, hookOf(\"onViolation\"))", to: "told.by(rt, rt.onViolation)", modes: ["serveHttp, authenticated"], hooks: ["onViolation"] },
  { name: "an onBroken of serveHttp that throws as it is read is not named", fails: "serveHttp: onBroken and onNoted, throws as it is read", file: HTTP_TS, from: "const tell = hookOf(\"onBroken\");", to: "const tell = rt.onBroken;", modes: [], parts: ["brokers"] },
  { name: "what an onNotice throws as it is read is told to nobody", fails: "onNotice throws as it is read: told to nobody", file: HOOKS_TS, from: "const tell = host.onNotice;", to: "const tell = heldBy(host, \"onNotice\") as typeof host.onNotice;", modes: ["serveHttp"], hooks: ["onNotice"] },
  { name: "a notice asks whether there is a hook, and then reads it", fails: "Runtime: a notice of a dead letter, whose hook throws at the first read, and is not there at the next: the text is told by nobody", file: HOOKS_TS, from: "=> { giveNotice(host, its, (text) => { line(() => `viz runtime: ${text}`); }); };", to: "=> { let has = true; try { has = !!host.onNotice; } catch { /* it is there */ } if (has) giveNotice(host, its); else giveNotice({}, its, (text) => { line(() => `viz runtime: ${text}`); }); };", modes: [], parts: ["reads"] },
  { name: "the adapter of a store asks whether there is a hook, and then reads it", fails: "serveDurable: a notice of the start, whose hook throws at the first read, and is not there at the next: the text is told by nobody", file: HTTP_TS, from: "    giveNotice(opts, more !== undefined ? `${text}\\n${more}` : text, () =>", to: "    let has = true;\n    try { has = !!opts.onNotice; } catch { /* it is there */ }\n    giveNotice(has ? opts : {}, more !== undefined ? `${text}\\n${more}` : text, has ? undefined : () =>", modes: [], parts: ["reads"] },
  { name: "a notice is given by a second read of its hook", fails: "Runtime: a notice of a dead letter, whose hook takes at the first read, and is not there at the next: the text is told by none", file: HOOKS_TS, from: "if (tell) { tell.call(host, text); return; }", to: "if (tell) { host.onNotice!(text); return; }", modes: [], parts: ["reads"] },
  { name: "what a stored dead letter broke is given by a second read of its hook", fails: "DurableRuntime: what a dead letter broke, whose hook takes at the first read, and is not there at the next: the text is told by none", file: DUR, from: "if (tell) tell.call(this.opts, x, v, d, b.id);", to: "if (tell) this.opts.onViolation!(x, v, d, b.id);", modes: [], parts: ["reads"] },
  { name: "a unit gives a late response by a second read of its hook", fails: "Runtime: a response that a unit finds late, whose hook takes at the first read, and is not there at the next: the text is told by nobody", file: INDEX, from: "tells(\"onViolation\", [x, v, d], () => { tell.call(host, x, v, d); }, v);", to: "tells(\"onViolation\", [x, v, d], () => { host.onViolation?.(x, v, d); }, v);", modes: [], parts: ["reads"] },
  { name: "an onNoted that throws as it is read cuts the entry", fails: "Runtime: onBroken and onNoted, throws as it is read", file: INDEX, from: "    try {\n      const tell = this.opts.onNoted;\n", to: "    const tell = this.opts.onNoted;\n    try {\n", modes: [], parts: ["brokers"] },
  { name: "what onBroken throws is the answer of serveHttp", fails: "serveHttp: onBroken and onNoted, throws", file: HTTP_TS, from: "guarded(\"onBroken\", [entity, v, d], () => { tell.call(rt, entity, v, d); });", to: "tell.call(rt, entity, v, d);", modes: [], parts: ["brokers"] },
  { name: "a notice of the runtime is written as it is", fails: "Runtime: a notice on standard error", file: INDEX, from: "sayNotice(this.opts, `'${entity}': ${text}`);", to: "giveNotice(this.opts, `'${entity}': ${text}`, (its) => { console.error(`viz runtime: ${its}`); });", modes: [], parts: ["brokers"] },
  { name: "a notice of the durable runtime is written as it is", fails: "DurableRuntime: a notice on standard error", file: DUR, from: "{ sayNotice(this.opts, text); }", to: "{ giveNotice(this.opts, text, (its) => { console.error(`viz runtime: ${its}`); }); }", modes: [], parts: ["brokers"] },
  { name: "a stored notice that onNotice throws at cuts the entry", fails: "DurableRuntime: a notice whose onNotice throws", file: DUR, from: "private says(text: string): void { sayNotice(this.opts, text); }", to: "private says(text: string): void { if (this.opts.onNotice) this.opts.onNotice(text); else line(() => `viz runtime: ${text}`); }", modes: [], parts: ["brokers"] },
  { name: "a stored notice is told again by each entry", fails: "DurableRuntime: a notice whose onNotice throws", file: DUR, from: "{ m.reported.add(b.id); this.tellKept(x, b); }", to: "{ this.tellKept(x, b); }", modes: [], parts: ["brokers"] },
  { name: "serveHttp tells the errors of a report's hooks without their request", fails: "serveHttp: a report whose onViolation throws", file: HTTP_TS, from: "d = stepOf(() => within(errors, () => (report ? runtime.deadLetter(", to: "d = report ? runtime.deadLetter(entity, port, msg, values, { ...of, ...reasonOf(req.headers) } as ReportNamed) : stepOf(() => within(errors, () => (report ? runtime.deadLetter(", modes: [], parts: ["brokers"] },
  { name: "serveDurable tells the errors of a report's hooks without their request", fails: "serveDurable: a report whose onViolation throws", file: HTTP_TS, from: "enter(() => runtime.deadLetter(", to: "((f: () => unknown) => { f(); })(() => runtime.deadLetter(", modes: [], parts: ["brokers"] },
  { name: "the unit of one of a VIZ peer has no count of the broker's", fails: "serveDurable: a delivery of a VIZ peer, a unit of one, whose schedule throws", file: HTTP_TS, from: "[{ msg, values, id, ...send }]", to: "[{ msg, values, id }]", modes: [], parts: ["brokers"] },
  { name: "the same, for a host that tells its callers apart", fails: "serveDurable, authenticated: a delivery of a VIZ peer, a unit of one, whose schedule throws", file: HTTP_TS, from: "id: ids[k], ...t.send }))", to: "id: ids[k] }))", modes: [], parts: ["brokers"] },
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-host-hooks-")), t0 = Date.now(), i = process.argv.indexOf("--mutations"), real = console.error;
process.on("unhandledRejection", (e) => { fell.push(textOf(e)); }); process.on("uncaughtException", (e) => { fell.push(textOf(e)); });
console.error = (...x: unknown[]) => { lines.push(x.join(" ")); };
const from = async (src: string): Promise<Mod> => { const of = (f: string) => import(pathToFileURL(path.join(src, "runtime", f)).href); return { R: await of("index.ts"), D: await of("durable/index.ts"), H: await of("http-store.ts"), M: await of("store/memory.ts"), src }; };
/** what is wrong; a scene that throws is wrong too (the handlers above would take its error, and the program would end as if all had passed) */
const whole = async (...x: Parameters<typeof all>): Promise<string[]> => { try { return await all(...x); } catch (e) { return [`a scene threw ${e instanceof Error ? e.stack : String(e)}`]; } };
let failed = 0, ended = false;
process.on("exit", () => { if (!ended) { console.error = real; console.log("host-hooks: FAIL: it ended before its last scene"); process.exitCode = 1; } });
if (i < 0) {
  const its = hooksOfTheTypes(), listed = Object.keys(HOOKS).sort();
  const wrong = its.join() === listed.join() ? [] : [`the options that are functions, by the types: ${its.filter((h) => !listed.includes(h)).join(", ") || "none"} not played here, and ${listed.filter((h) => !its.includes(h)).join(", ") || "none"} played and not there`];
  wrong.push(...await whole(await from(path.join(VIZ, "src")), tmp));
  for (const w of wrong) console.log(`  FAIL ${w}`);
  failed = wrong.length;
  if (!failed) console.log(`  ok   each of the ${its.length} functions of a host, in each way to run a program: none ends the process, each error is told, and the steps are as they were`);
} else { const clean = new Map<string, string[]>(); for (const [n, mu] of MUTATIONS.entries()) {
  if (process.argv[i + 1] && !mu.name.includes(process.argv[i + 1])) continue;
  const dir = path.join(tmp, `m${n}`), file = path.join(dir, mu.file);
  fs.cpSync(path.join(VIZ, "src"), dir, { recursive: true });
  const text = fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  if (text.split(mu.from).length !== 2) { failed++; console.log(`  FAIL mutation '${mu.name}': its text occurs ${text.split(mu.from).length - 1} times in ${mu.file}`); continue; }
  fs.writeFileSync(file, text.replace(mu.from, () => mu.to));
  // (the code with no mutation first, once for each set of plays: what it fails itself shows nothing of a mutation)
  const plays = [mu.modes, mu.hooks ?? [], mu.parts ?? []] as const, key = JSON.stringify(plays), its = clean.get(key) ?? await whole(await from(path.join(VIZ, "src")), tmp, ...plays), wrong = its.length ? [] : await whole(await from(dir), tmp, ...plays), meant = !!wrong[0]?.includes(mu.fails);
  clean.set(key, its);
  if (!meant) failed++;
  console.log(meant ? `  ok   mutation '${mu.name}': ${wrong[0].slice(0, 260)}` : `  FAIL mutation '${mu.name}' ${its.length ? `cannot be shown: the code without it fails: ${its[0]}` : wrong.length ? `fails, but not as it must ("${mu.fails}"): ${wrong[0].slice(0, 260)}` : "is not noticed"}`);
} }
console.error = real;
console.log(`host-hooks: ${failed ? `${failed} failed` : "all passed"} (${Date.now() - t0} ms)`);
fs.rmSync(tmp, { recursive: true, force: true });
ended = true;
process.exit(failed ? 1 : 0);
