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
service S { provides u: C  requires b: B  external ok(): bool  time { timer lag 10ms }  property few: at_most 1 u?Bad }`,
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
type Mod = { R: typeof import("../src/runtime/index.js"); D: typeof import("../src/runtime/durable/index.js"); H: typeof import("../src/runtime/http.js"); M: typeof import("../src/runtime/store/memory.js") };
/** a peer that answers as `how` says, request by request, and then 200 */
async function peerOf(how: (n: number) => number): Promise<{ url: string; n: () => number; close: () => void }> {
  let n = 0;
  const s = http.createServer((q, r) => { q.resume(); q.on("end", () => { const a = how(++n); if (!a) q.socket.destroy(); else r.writeHead(a, { "content-type": "application/json", ...(a === 503 ? { "retry-after": "0", "viz-store": "peer", "viz-generation": "1" } : {}) }).end(a === 503 ? "{\"outcome\":\"deferred\"}" : "{}"); }); });
  await new Promise<void>((ok) => { s.listen(0, "127.0.0.1", ok); });
  return { url: `http://127.0.0.1:${(s.address() as net.AddressInfo).port}`, n: () => n, close: () => { s.close(); s.closeAllConnections(); } };
}

interface Seen { answers: string[]; n: string; called: number; told: string[]; lines: string[]; served: boolean }
/** plays the program in the way `mode`, with the function `hook` of the host failing by `fail` */
async function play(mod: Mod, g: Any, mode: Mode, hook: string | null, fail: () => unknown): Promise<Seen> {
  const durable = DURABLE.includes(mode), served = HTTP.includes(mode), told: string[] = [], answers: string[] = [], line0 = lines.length;
  let now = 1000, called = 0, on = true, k = 0;
  const host: Any = {
    clock: () => now, fresh: () => `#f${++k}`, instanceKey: (e: string) => `#${e}`, counters: { L: () => 5 }, externals: { ok: () => true },
    schedule: () => {}, unschedule: () => {}, onViolation: () => {}, onBreach: () => {}, onOccurrences: () => {}, onNotice: () => {},
    ...(durable ? { copies: () => false, outside: () => true, onUnknown: () => {}, onOwed: () => {}, onStoreBreach: () => {}, onDeferred: (_x: string, _h: Any, release: () => void) => { release(); }, hook: () => {}, observe: () => {} } : {}),
  };
  if (durable) delete host.onOccurrences;
  if (mode === "Runtime") host.output = () => {};
  let handed = 0;
  if (mode === "DurableRuntime") Object.assign(host, { binds: () => false, transport: (h: Any) => { handed++; h.done((["taken", "lost", "unknown", "deferred"] as const)[handed - 1] ?? "taken"); } });
  const failing = (f: (...a: Any[]) => unknown) => function (this: unknown, ...a: Any[]): unknown { const r = f.apply(this, a); if (!on) return r; called++; return fail(); };
  if (hook !== null) {
    if (hook === "externals") host.externals = { ok: failing(host.externals.ok) };
    else if (hook === "counters") host.counters = { L: failing(host.counters.L) };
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
      rt = new mod.D.DurableRuntime(g, { store: shaky, generation: 2, ...host });
      guard(() => rt.start());
      send = async (x, m, id) => { let d: Any; guard(() => rt.receive(x, "u", m, [], { id, key: `#${x}`, retry: true, ack: (a: Any) => { d = a; } })); await turn(); guard(() => rt.wake(x)); return d && d.outcome !== "violation" ? d.outcome : "refused"; };
    } else {
      const s: Any = durable ? await mod.H.serveDurable(g, { store: shaky, generation: 2, peerAuth: "none", ...host, ...o }) : await mod.H.serveHttp(g, host, o);
      rt = s.runtime; close = () => Promise.race([s.close().catch(() => {}), wait(1000)]) as Promise<void>;
      // (each is sent again under its id, as a client does that has seen no answer)
      send = async (x, m, id) => { const a = await post(s.url, `/v0/${x}/u/${m}`, id), b = await post(s.url, `/v0/${x}/u/${m}`, id); return a.status === 200 && b.status === 200 ? JSON.parse(a.body).outcome : a.status >= 500 ? "refused" : `${a.status}, then ${b.status}`; };
    }
    if (durable) { const receive = rt.receive; rt.receive = function (this: unknown, ...a: Any[]) { within = true; try { return receive.apply(this, a); } finally { within = false; } }; }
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
      const r = await serve(g, { clock: () => now, counters: { L: () => 5 }, externals: { ok: () => false }, instanceKey: (e: string) => `#${e}`, fresh: () => "#f", onNotice: () => {}, onViolation: () => {}, schedule: down, unschedule: down, onBreach: () => { throw new Error(DOWN); } },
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
    const host: Any = { clock: () => { if (down) throw new Error(DOWN); return now; }, counters: { L: () => 5 }, externals: { ok: () => false }, instanceKey: (e: string) => `#${e}`, fresh: () => { down = by === "clock"; return "#f"; }, onNotice: () => {}, onBreach: () => {}, onViolation: () => {}, unschedule: () => {},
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
    const s: Any = await mod.H.serveHttp(g, { clock: () => 1000, counters: { L: () => 5 }, externals: { ok: () => true }, instanceKey: (e: string) => `#${e}`, fresh: () => "#f", onNotice: () => {}, onBreach: () => {}, onViolation: () => {} },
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
    const host: Any = { clock: () => 1000, counters: { L: () => 5 }, externals: { ok: () => true }, instanceKey: (e: string) => `#${e}`, fresh: () => "#f", onNotice: () => {}, onBreach: () => {}, onViolation: () => {}, schedule: () => { if (by === "idle") throw new Error(DOWN); }, unschedule: () => {} };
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
    const host: Any = { clock: () => 1000 + k, counters: { L: () => 5 }, externals: { ok: () => true }, instanceKey: (e: string) => `#${e}`, fresh: () => "#f", onNotice: () => {}, onBreach: () => {}, onViolation: () => {}, schedule: () => { throw new Error(DOWN); } };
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
    const rt: Any = new mod.D.DurableRuntime(g, { store, generation: 1, clock: () => 1000, counters: { L: () => 5 }, externals: { ok: () => true }, instanceKey: (e) => `#${e}`, fresh: () => "#f", onNotice: () => {}, onUnknown: () => {}, onOwed: () => {}, transport: (h: Any) => {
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
  plays(rt, "rejected, a value outside its window", "rejected", false, u("At", [5]));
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
}

/** what is written to the options of a runtime, or to a record they hold, goes to the host's own object, where it is read from */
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

/** everything; gives what is wrong. `modes`, `hooks`: those to play, for a mutation */
async function all(mod: Mod, tmp: string, modes: Mode[] = ALL, hooks: string[] = Object.keys(HOOKS), parts = ["own", "taken", "kept", "ends", "written", "alone", "turns", "rest"]): Promise<string[]> {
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
  return wrong;
}

/** `fails`: words of the failure that it must cause first, and that the code without it does not have */
interface Mutation { name: string; fails: string; file: string; from: string; to: string; modes?: Mode[]; hooks?: string[]; parts?: string[] }
const HOOKS_TS = "runtime/hooks.ts", HTTP_TS = "runtime/http.ts", INDEX = "runtime/index.ts", DUR = "runtime/durable/index.ts";
const HEAR = "if (!told) hear(r, rejected(String(k), args)); return r;";
const MUTATIONS: Mutation[] = [
  { name: "the promise of a hook is not heard", fails: "onBreach rejects: ends the process", file: HOOKS_TS, from: HEAR, to: "return r;", modes: ["serveHttp"], hooks: ["onBreach"] },
  { name: "the promise of a function that an option holds is not heard", fails: "externals rejects: ends the process", file: HOOKS_TS, from: "if (!told) hear(r, rejected(`${option}.${String(k)}`, [])); return r;", to: "return r;", modes: ["Runtime"], hooks: ["externals"] },
  { name: "a rejection is heard, and told to nobody", fails: "onBreach rejects: told by []", file: HOOKS_TS, from: HEAR, to: "hear(r, () => {}); return r;", modes: ["Runtime"], hooks: ["onBreach"] },
  { name: "a rejection does not say what it was about", fails: "schedule rejects: told by \"viz runtime: schedule rejected with the host is down\"", file: HOOKS_TS, from: "rejected with ${say(e)} ${aboutOf(name, args)}`", to: "rejected with ${say(e)}`", modes: ["Runtime"], hooks: ["schedule"] },
  { name: "a promise that cannot be read is told to nobody", fails: "told by []", file: HOOKS_TS, from: "  } catch (e) { failed(e); }\n}", to: "  } catch { /* gone */ }\n}", modes: ["Runtime"], hooks: ["onViolation"] },
  { name: "a rejection is told by each layer", fails: "calls are told", file: HOOKS_TS, from: "const told = OWN.has(k) || heard.has(its),", to: "const told = OWN.has(k),", modes: ["serveDurable"], hooks: ["fresh"] },
  { name: "a rejection of the functions that an option holds is told by each layer", fails: "calls are told", file: HOOKS_TS, from: "  if (heard.has(given)) return given;\n", to: "  const heard = new WeakSet<object>();\n", modes: ["serveHttp"], hooks: ["externals"] },
  { name: "a promise that a hook gives again is told once", fails: "externals rejects, one promise for all its calls,: 4 calls are told 1 times", file: HOOKS_TS, from: "  if (r === null || (typeof r !== \"object\" && typeof r !== \"function\")) return;\n", to: "  if (r === null || (typeof r !== \"object\" && typeof r !== \"function\")) return;\n  const seen = ((globalThis as { seen?: WeakSet<object> }).seen ??= new WeakSet());\n  if (seen.has(r)) return;\n  seen.add(r);\n", modes: ["Runtime"], hooks: ["externals"] },
  { name: "the error of onBreach is not beside the step's", fails: "a step refused after a breach that onBreach throws at: ", file: INDEX, from: "if (!err.hookFailed) { err.hookFailed = true; err.hookError = h; }", to: "void h;", modes: [], parts: ["taken"] },
  { name: "the error of onBreach is not beside that of the step's work", fails: "a step whose schedule and onBreach throw: ", file: INDEX, from: "if (hook) { err.hookFailed = true; err.hookError = hook.e; }", to: "", modes: [], parts: ["taken"] },
  { name: "onBreach of serveDurable is told as it throws", fails: "onBreach throws: told by", file: HTTP_TS, from: "{ after(\"onBreach\", [x, breach], () => { (opts.onBreach ?? breachToStderr).call(opts, x, breach, d, id); }); }", to: "{ (opts.onBreach ?? breachToStderr).call(opts, x, breach, d, id); }", modes: ["serveDurable"], hooks: ["onBreach"] },
  { name: "schedule of serveDurable is told as it throws", fails: "schedule throws: told by", file: HTTP_TS, from: "after(\"schedule\", [t], () => { arms.call(opts, t); }, UNARMED_KEPT)", to: "arms.call(opts, t)", modes: ["serveDurable"], hooks: ["schedule"] },
  { name: "unschedule of serveDurable is told as it throws", fails: "unschedule throws: told by", file: HTTP_TS, from: "after(\"unschedule\", [t], () => { drops.call(opts, t); })", to: "drops.call(opts, t)", modes: ["serveDurable"], hooks: ["unschedule"] },
  { name: "serveDurable does not say that a timer is armed by nobody", fails: "a schedule that throws is told so", file: HTTP_TS, from: "arms.call(opts, t); }, UNARMED_KEPT)", to: "arms.call(opts, t); })", modes: [], parts: ["kept"] },
  { name: "the errors of a request's hooks go to standard error", fails: "a schedule that throws is told so", file: HTTP_TS, from: "try { within(errors, entry); } finally { for", to: "try { entry(); } finally { for", modes: [], parts: ["kept"] },
  { name: "a refusal is judged by the copy that ack is given", fails: "a refusal that onViolation has is told by", file: HTTP_TS, from: "if (fresh && its) for (const d of \"deliveries\" in its ? its.deliveries : [its]) t.met(d);", to: "if (fresh && its) for (const d of \"deliveries\" in its ? its.deliveries : [its]) t.met(structuredClone(d));", modes: [], parts: ["kept"] },
  { name: "a refusal that no onViolation has is told to nobody", fails: "a refusal with no onViolation is told by []", file: HTTP_TS, from: "      if (fresh && its) for (const d of", to: "      if (!fresh && its) for (const d of", modes: [], parts: ["kept"] },
  { name: "the runtime calls the host's options as they are", fails: "output rejects: ends the process", file: INDEX, from: "this.opts = calledSafely(opts);", to: "this.opts = opts;", modes: ["Runtime"], hooks: ["output"] },
  { name: "the durable runtime calls the host's options as they are", fails: "rejects: ends the process", file: DUR, from: "this.opts = calledSafely(opts);", to: "this.opts = opts;", modes: ["DurableRuntime"], hooks: ["onUnknown"] },
  { name: "serveHttp calls the host's options as they are", fails: "onBreach rejects: ends the process", file: HTTP_TS, from: "  rt = calledSafely(rt);\n", to: "", modes: ["serveHttp"], hooks: ["onBreach"] },
  { name: "serveDurable calls the host's options as they are", fails: "onBreach rejects: ends the process", file: HTTP_TS, from: "  const internal = internalOf.get(opts) ?? {};\n  opts = calledSafely(opts);\n", to: "  const internal = internalOf.get(opts) ?? {};\n", modes: ["serveDurable"], hooks: ["onBreach"] },
  { name: "what a hook throws is the answer of serveHttp", fails: "onBreach throws: the steps are changed", file: HTTP_TS, from: "      const err = new HookError(hook, args, e, then);\n", to: "      if (hook) throw e;\n      const err = new HookError(hook, args, e, then);\n", modes: ["serveHttp"], hooks: ["onBreach"] },
  { name: "what a hook throws in a request is told to nobody", fails: "onBreach throws: told to nobody", file: HTTP_TS, from: "      report();\n      const status = statusOf(d);", to: "      const status = statusOf(d);", modes: ["serveHttp"], hooks: ["onBreach"] },
  { name: "the same, for a host that tells its callers apart", fails: "onBreach throws: told to nobody", file: "runtime/http-frontend.ts", from: "finally { errors.forEach(report); }", to: "finally { errors.length = 0; }", modes: ["serveHttp, authenticated"], hooks: ["onBreach"] },
  { name: "a notice that throws is told to nobody", fails: "onNotice throws: told to nobody", file: HOOKS_TS, from: "host.onNotice?.(text); } catch (e) { line(", to: "host.onNotice?.(text); } catch (e) { void (", modes: ["serveDurable"], hooks: ["onNotice"] },
  { name: "an onOwed that throws is told to nobody", fails: "onOwed throws: told to nobody", file: DUR, from: "      line(`viz runtime: ${new HookError(\"onOwed\", [entity], e).message}`);\n", to: "      void e;\n", modes: ["DurableRuntime"], hooks: ["onOwed"] },
  { name: "a schedule that throws cuts the step's work", fails: "a schedule that throws: ", file: INDEX, from: "this.unarmed(t); met.push({ hook: \"schedule\", args: [t], e }); }", to: "throw e; }", modes: [], parts: ["taken"] },
  { name: "a timer that schedule threw at is not asked for again", fails: "the timer is asked for again: ", file: INDEX, from: "this.unarmed(t); met", to: "met", modes: [], parts: ["taken"] },
  { name: "serveHttp does not say that a timer is armed by nobody", fails: "the timer is asked for again: ", file: HTTP_TS, from: "runtime.unarmed(t); throw e;", to: "throw e;", modes: [], parts: ["taken"] },
  { name: "a timer that schedule threw at is asked for at every step", fails: "the timer is asked for again: ", file: INDEX, from: "      inst.unasked?.delete(name);\n      try {", to: "      try {", modes: [], parts: ["taken"] },
  { name: "an output that throws keeps the messages after it", fails: "an output that throws: ", file: INDEX, from: "met.push({ hook: \"output\", args: [o], e }); }", to: "met.push({ hook: \"output\", args: [o], e }); break; }", modes: [], parts: ["taken"] },
  { name: "an unschedule that throws cuts the step's work", fails: "unschedule throws: the steps are changed", file: INDEX, from: "met.push({ hook: \"unschedule\", args: [t], e }); }", to: "throw e; }", modes: ["Runtime"], hooks: ["unschedule"], parts: [] },
  { name: "the caller is not told that the step was taken", fails: "the delivery undefined", file: INDEX, from: "    if (d && hold.met) hold.taken = { e, d };\n", to: "", modes: [], parts: ["taken"] },
  { name: "any error has the delivery of the last step", fails: "another error, or another instance, has the delivery", file: INDEX, from: "return t && Object.is(t.e, e) ? t.d : undefined;", to: "return t ? t.d : undefined;", modes: [], parts: ["taken"] },
  { name: "the second error of a step is told to nobody", fails: "the second error of a step is told by []", file: INDEX, from: "for (const m of met.slice(1)) if (!work || m !== hook) line(", to: "for (const m of met.slice(1)) if (!work || m !== hook) void (", modes: [], parts: ["taken"] },
  { name: "what onViolation throws is the answer of serveDurable", fails: "whose onViolation throws, is answered 500", file: HTTP_TS, from: "  const { guarded, within, during } = hookGuard(opts, apart, (e) => isA(e, RunStopped) || isA(e, StoreBreach));", to: "  const { guarded, within, during } = hookGuard(opts, apart, () => true);", modes: [], parts: ["rest"] },
  { name: "a notice of the runtime over serveHttp is heard by two layers", fails: "a notice of the runtime whose onNotice rejects: ", file: HTTP_TS, from: "{ if (tell) tell.call(rt, text); else line(`viz runtime: ${text}`); }; }", to: "(tell ? tell.call(rt, text) : line(`viz runtime: ${text}`)); }", modes: [], parts: ["alone"] },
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
  { name: "what a hook throws at a wake does not name the wake", fails: "a wake whose schedule throws, with no onError: told by", file: HTTP_TS, from: "line(`viz runtime: ${at}${err.message}`);", to: "line(`viz runtime: ${err.message}`);", modes: [], parts: ["alone"] },
  { name: "an entry with no step has a delivery", fails: "takenDespite of an entry that ends discarded, a reply of a closed exchange: the delivery", file: INDEX, from: "if (d && hold.met) hold.taken", to: "if (d) hold.taken", modes: [], parts: ["ends"] },
  { name: "a step that rejects its message has no delivery", fails: "takenDespite of an entry that ends rejected by the protocol, in a step: none", file: INDEX, from: "if (d && hold.met) hold.taken", to: "if (d?.outcome === \"received\") hold.taken", modes: [], parts: ["ends"] },
  { name: "what is set on a record of the options is lost", fails: "an external set on the runtime's options is not the host's", file: HOOKS_TS, from: "    has: (_o, k) => k in given,\n    ...writtenTo(given),\n", to: "    has: (_o, k) => k in given,\n", modes: [], parts: ["written"] },
  { name: "what is deleted of the options stays", fails: "is still the host's", file: HOOKS_TS, from: "deleteProperty: (_o, k) => Reflect.deleteProperty(to, k),", to: "", modes: [], parts: ["written"] },
  { name: "an ack that rejects ends the process", fails: "ack that rejects: ends the process", file: DUR, from: "{ hear(ack.call(o, a, replayed), rejected(\"ack\", [])); }", to: "{ ack.call(o, a, replayed); }", modes: [], parts: ["rest"] },
  { name: "the operator's log that rejects ends the process", fails: "log that rejects: ends the process", file: DUR, from: "    hear(o.log(`OL:", to: "    ((_r: unknown, _f: unknown) => {})(o.log(`OL:", modes: [], parts: ["rest"] },
  { name: "onLost that rejects ends the process", fails: "onError and onLost, rejects: one ends the process", file: HTTP_TS, from: "hear(opts.onLost?.(o, why), (h) =>", to: "((_r: unknown, _f: (h: unknown) => void) => {})(opts.onLost?.(o, why), (h) =>", modes: [], parts: ["own"] },
  { name: "onRequestError that rejects ends the process", fails: "onRequestError and authenticate, rejects: one ends the process", file: "runtime/http-frontend.ts", from: "hear(tell.call(opts, e, where), (x) =>", to: "((_r: unknown, _f: (x: unknown) => void) => {})(tell.call(opts, e, where), (x) =>", modes: [], parts: ["own"] },
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-host-hooks-")), t0 = Date.now(), i = process.argv.indexOf("--mutations"), real = console.error;
process.on("unhandledRejection", (e) => { fell.push(textOf(e)); }); process.on("uncaughtException", (e) => { fell.push(textOf(e)); });
console.error = (...x: unknown[]) => { lines.push(x.join(" ")); };
const from = async (src: string): Promise<Mod> => { const of = (f: string) => import(pathToFileURL(path.join(src, "runtime", f)).href); return { R: await of("index.ts"), D: await of("durable/index.ts"), H: await of("http.ts"), M: await of("store/memory.ts") }; };
// (a part that throws has failed: the handlers above would leave it waiting for ever)
const played = (...a: Parameters<typeof all>) => all(...a).catch((e: unknown) => [`the test threw ${textOf(e)}`]);
let failed = 0;
if (i < 0) {
  const its = hooksOfTheTypes(), listed = Object.keys(HOOKS).sort();
  const wrong = its.join() === listed.join() ? [] : [`the options that are functions, by the types: ${its.filter((h) => !listed.includes(h)).join(", ") || "none"} not played here, and ${listed.filter((h) => !its.includes(h)).join(", ") || "none"} played and not there`];
  wrong.push(...await played(await from(path.join(VIZ, "src")), tmp));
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
  const plays = [mu.modes, mu.hooks ?? [], mu.parts ?? []] as const, key = JSON.stringify(plays), its = clean.get(key) ?? await played(await from(path.join(VIZ, "src")), tmp, ...plays), wrong = its.length ? [] : await played(await from(dir), tmp, ...plays), meant = !!wrong[0]?.includes(mu.fails);
  clean.set(key, its);
  if (!meant) failed++;
  console.log(meant ? `  ok   mutation '${mu.name}': ${wrong[0].slice(0, 260)}` : `  FAIL mutation '${mu.name}' ${its.length ? `cannot be shown: the code without it fails: ${its[0]}` : wrong.length ? `fails, but not as it must ("${mu.fails}"): ${wrong[0].slice(0, 260)}` : "is not noticed"}`);
} }
console.error = real;
console.log(`host-hooks: ${failed ? `${failed} failed` : "all passed"} (${Date.now() - t0} ms)`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
