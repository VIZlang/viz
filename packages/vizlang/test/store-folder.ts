// `serveDurable({ folder })` (docs/design/durable-folder.md): the state of a service in a folder, as a host of the package has it.
//
//   npx tsx test/store-folder.ts               the gates on the sources, then the package itself: packed, installed offline in a folder
//                                              of its own, with a generated module and a TypeScript host that is killed (npm run build first)
//   npx tsx test/store-folder.ts --mutations [NAME]   each rule undone, or those of one gate: its gate must fail
//   npx tsx test/store-folder.ts --gate NAME   one gate
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import type { Generated } from "../src/runtime/index.js";
import type { Store } from "../src/runtime/store/types.js";

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), ROOT = path.resolve(PKG, "../..");
interface Code {
  http: typeof import("../src/runtime/http-store.js"); folder: typeof import("../src/runtime/store/folder.js"); engine: typeof import("../src/runtime/store/engine/index.js"); at: (file: string) => string; edits: Edit[];
}
const SERVICE = `contract Counter { message Add(k: int[1..3])  message Total(n: int[0..1000])  protocol { initial I  I ? Add -> W  W ! Total -> I } }
service S { provides cli: Counter }`;
const component = (o: { vars?: string; more?: string; name?: string } = {}) => `component ${o.name ?? "Count"} for S { var n: int[0..1000] = 0  ${o.vars ?? ""}  on cli?Add(k) { if n + k > 1000 { send cli!Total(n) } else { n = n + k${o.more ?? ""}  send cli!Total(n) } } }`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-folder-"));
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
async function until(f: () => boolean, what: string, ms = 20000): Promise<void> { for (const t = Date.now(); !f(); await wait(10)) if (Date.now() - t > ms) throw new Error(what); }
class Fail extends Error {}
function must(ok: unknown, what: string): asserts ok { if (!ok) throw new Fail(what); }
const same = (a: unknown, b: unknown, what: string) => { must(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)}, not ${JSON.stringify(b)}`); };

let made = 0;
const fresh = (): string => path.join(tmp, `store-${++made}`);
const modules = new Map<string, Generated>();
async function built(service: string, src: string): Promise<Generated> {
  const key = service + src;
  if (!modules.has(key)) modules.set(key, await loadGenerated(load(service, src), path.join(tmp, "gen"), `m${modules.size}`));
  return modules.get(key)!;
}
const program = (o: Parameters<typeof component>[0] = {}): Promise<Generated> => built(SERVICE, component(o));
const peer = http.createServer((q, r) => { q.resume(); q.on("end", () => { r.end("{}"); }); });
const urlOf = (s: http.Server) => `http://127.0.0.1:${(s.address() as { port: number }).port}`;

type Reply = { status: number; replayed: boolean; total: unknown };
async function add(url: string, entity: string, id: string, k = 1): Promise<Reply> {
  const r = await fetch(`${url}/v0/${entity}/cli/Add`, { method: "POST", headers: { "message-id": id, connection: "close" }, body: JSON.stringify({ k }) }), b = await r.json() as { events?: unknown[] };
  return { status: r.status, replayed: r.headers.get("idempotent-replayed") === "true", total: /Total[^0-9]*(\d+)/.exec(JSON.stringify(b.events ?? null))?.[1] };
}
const got = (total: number, replayed = false): Reply => ({ status: 200, replayed, total: String(total) });

/** Whether this system tells a process from another one of its number: Windows by a pipe, Linux by /proc. macOS does not, so an owner that lives is not known to there */
const TELLS = process.platform === "win32" || (process.platform === "linux" && fs.existsSync("/proc/self/stat"));
/** macOS, played on any system: a lock with the pid of its owner alone */
const NO_LIFE: Edit[] = [{ from: "if (process.platform === \"win32\") {", to: "if (!process.platform) {" }, { from: "const proc = procOf(process.pid)?.id;", to: "const proc = undefined as string | undefined;" }];
/** whether a folder holds a file that a run makes once it has fenced */
const holds = (d: string): boolean => { try { return fs.readdirSync(d).some((n) => /^(log|BASE|STOP|RUN|tail)-/.test(n)); } catch { return false; } };
/** what a gate works with: `serve` starts a run (with `create` where the folder holds no store, if the gate does not say), and what is still open at its end is closed */
interface World {
  code: Code;
  serve(folder: string, o?: Record<string, unknown>, g?: Generated): ReturnType<Code["http"]["serveDurable"]> extends Promise<unknown> ? Promise<import("../src/runtime/http.js").DurableHttp> : never;
  refused(folder: string, code: string, o?: Record<string, unknown>, g?: Generated): Promise<Record<string, unknown>>;
  notices: string[];
  /** the code gives a lock nothing but the pid of its owner (`NO_LIFE`): what depends on it alone is played */
  unowned: boolean;
}
const files = (d: string) => Object.fromEntries(fs.readdirSync(d).filter((n) => !n.startsWith("LOCK-")).sort().map((n) => [n, fs.readFileSync(path.join(d, n)).toString("base64")]));
const last = (d: string) => fs.readdirSync(d).filter((n) => /^log-/.test(n)).sort().at(-1)!;
/** `fs` with one function replaced, for the time of `f` */
async function patched<K extends keyof typeof fs, T>(name: K, by: (real: (typeof fs)[K]) => (typeof fs)[K], f: () => Promise<T>): Promise<T> {
  const real = fs[name];
  (fs as Record<string, unknown>)[name] = by(real);
  try { return await f(); } finally { (fs as Record<string, unknown>)[name] = real; }
}

/** what a start says of the folder of a killed run whose log is `b`: its code, or how many instances are quarantined */
async function saysOf(w: World, g: Awaited<ReturnType<typeof program>>, name: string, b: Buffer, more: Record<string, string> = {}): Promise<unknown> {
  const at = fresh();
  fs.mkdirSync(at);
  for (const [n, text] of Object.entries({ "RUN-1": "", ...more })) fs.writeFileSync(path.join(at, n), text);
  fs.writeFileSync(path.join(at, name), b);
  const was = files(at), h = await w.code.folder.openFolder(at, g);
  try { h.store.look!(); return [h.store.fence(h.generation), h.store.quarantined!().length]; } catch (e) { same(files(at), was, "a folder that is refused"); return ((x) => (x as { code?: string }).code ?? String(x))(h.refusal(e)); } finally { h.close(); }
}

/** Names of instances made by a client to stop the service, for a frame that held them as they are (magic, type, two lengths in binary, the name, its
 *  SHA-256 in binary): the first holds a header whose hash holds, the second a whole frame. A search of a minute or two makes one whose hash is UTF-8 */
const MADE_NAMES: [string, string][] = [
  ["a header", "aVIZF\u0002\u0000\u0000\u0000\u0001\u0000\fxa0phkplhdaa\u03c6U(7S:\u0148\u000fN\u001d6/)\f}\\\u0013y\u0012 \u2956YRz\u0019A\u0014H"],
  ["a whole frame", "aVIZF\u0002\u0000\u0000\u0000\u000e\u0000\fxb0maffckfaa'ZO\u0005c\u00a7c\u0017o\u001bj\ud8d6\udfa91]lpe\u000f\u000fG\u000b~I\u01ccI)X\"xb0boiikncaa\"rW)QR~/&ci.Y\u001c}\u001b\u001e)\u0018\"`XzK\u0017\u000fb>\u0005F/#Z"],
];

/** the errors whose constructor escapes their text */
const ESCAPES = new Set(["BadMessage", "EngineError", "RunStopped", "Malformed"]);
/** what the errors of each file of the runtime hold as it is: of the program, of the host's options, or a number */
const UNCHOSEN: Record<string, string[]> = {
  "durable/index.ts": ["quoted(entity)", "needs.slice(0, 8).map(quoted).join(\", \")", "needs.length", "String(g)", "name", "min", "String(v)", "port", "k", "[...this.logs.served.reads.keys()][0]", "AGED_MAX", "a.expiry + a.skew", "not", "not === this.g ? \"this run, which has not ended\" : \"above this run's\"", "t", "String(as)"],
  "errors.ts": ["CHAIN"],
  "frontend.ts": ["p.name", "log.name"],
  "hooks.ts": ["hook"],
  "http-frontend.ts": ["p.name", "log.name", "JSON.stringify(o)", "JSON.stringify(is)", "String(cors.maxAge)", "from.name", "who", "AUTH_WAIT"],
  "http.ts": ["String(maxBody)", "now", "String(as)", "violation.kind", "violation.property", "violation.code", "describeThrown(e)", "Object.prototype.toString.call(pa)", "extra", "what", "type", "port", "JSON.stringify(v)", "k", "JSON.stringify(runtime.storeId)", "untravelled(runtime.storeId)"],
  "index.ts": ["v", "VERSION", "zone", "why", "name", "x", "op", "timer", "type", "fp.name", "shownValue(sender!)", "p.name", "ev", "l.name", "reading[i]", "o[i]", "x.name", "a", "(x.type as { name: string }).name", "t", "s.now", "now", "r.k", "rec.r.length", "ids.length", "e.msg", "fresh"],
  "store/canonical.ts": ["u", "i", "proto?.constructor?.name ?? \"unknown\"", "typeof u"],
  "store/engine/engine.ts": ["h"],
  "store/engine/frame.ts": ["len", "0xffffffff", "MAX_INSTANCE_BYTES"],
  "store/engine/fs.ts": ["code", "what"],
  "store/faulty.ts": ["id"],
  "store/folder.ts": ["what", "what === CHANGED ? \", and no later run is there that did it\" : \"\"", "more", "met", "its.g", "its.ended ? \"had\" : \"has\"", "its.ended ? \", and has ended\" : \"\""],
  "store/logs.ts": ["what", "v === null ? \"null\" : typeof v", "v", "c.size", "sizeIn(c.key, text)", "least", "now", "this.clock?.now ?? 0", "shut", "a.time"],
  "store/memory.ts": ["typeof c", "what", "v === null ? \"null\" : typeof v", "v", "k === null ? \"null\" : typeof k", "g", "typeof gen === \"number\" ? gen : typeof gen"],
  "store/rule.ts": ["k"],
  "store/types.ts": ["typeof x", "MAX_INSTANCE_BYTES", "k"],
  // (a file that the host named, and the name of its own store)
  "trace.ts": ["this.file", "JSON.stringify(store)"],
  "wire.ts": ["what"],
};
/** the folder `dir` as a kill leaves it: without the lock, so that no start waits for its owner */
const killedCopy = (dir: string): string => { const to = fresh(); fs.cpSync(dir, to, { recursive: true, filter: (f) => !/[\\/](LOCK|tmp)-[^\\/]*$/.test(f) }); return to; };
const GATES: Record<string, (w: World) => Promise<void>> = {
  /** docs/design/log-store.md 7: several components of one folder, each with its own instances, program and stop, and the logs that they share */
  components: async (w) => {
    const { openComponents, programOf, probe, COMPACT, PAUSE } = w.code.folder, E = w.code.engine, L = await import(w.code.at("store/index.ts")) as typeof import("../src/runtime/store/index.js");
    const shop = await program(), mail = await program({ name: "Mail" }), mail2 = await program({ name: "Mail", more: " + 1 - 1" }), both = { shop, mail }, told: string[] = [];
    type Run = Awaited<ReturnType<typeof openComponents>>;
    const opened: Run[] = [], open = async (dir: string, programs: Record<string, Generated>, o: Parameters<typeof openComponents>[2] = {}): Promise<Run> => { const h = await openComponents(dir, programs, o, undefined, (t) => { told.push(t); }); opened.push(h); return h; };
    const served: { close(): Promise<void> }[] = [], serve = async (h: Run, name: string, g: Generated) => { const s = await w.code.http.serveDurable(g, { store: h.view(name), generation: h.generation, peers: { cli: urlOf(peer) }, onNotice: (n: string) => { told.push(n); } }); served.push(s); return s; };
    /** what the start is refused with, which leaves the folder as it was; also one that a component is refused by as it begins */
    const no = async (dir: string, programs: Record<string, Generated>, code: string, o: Parameters<typeof openComponents>[2] = {}): Promise<{ message: string; values: Record<string, unknown> }> => {
      const was = files(dir);
      let e: unknown, h: Run | undefined;
      try { h = await open(dir, programs, o); for (const name of Object.keys(programs)) h.view(name).look!(); } catch (x) { e = h ? h.refusal(x) : x; }
      h?.abandon("refused");
      same([(e as { code?: unknown } | undefined)?.code, files(dir)], [code, was], `${Object.keys(programs).join()} on ${path.basename(dir)}: ${String((e as Error | undefined)?.message)}`);
      return { message: (e as Error).message, values: (e as { coded: { values: Record<string, unknown> } }).coded.values };
    };
    const end = (h: Run) => { same(h.close(), [], "the errors of an end"); }, over = async (h: Run) => (await Promise.race([h.over, wait(3000).then(() => undefined)]))?.why;
    try {
      // a folder that serveDurable made, with a run that was killed: its component is the first one, by its own name, and its instances are where they were
      const alone = fresh(), s = await w.serve(alone);
      same([await add(s.url, "x", "1"), await add(s.url, "x", "2"), await add(s.url, "y", "1", 3)], [got(1), got(2), got(3)], "the service alone");
      const dir = killedCopy(alone), was = files(dir), log1 = was["log-000001.viz"]!;
      await no(dir, { mail }, "runtime.store_other_program", { create: true });
      const lack = await no(dir, { mail, count: shop }, "runtime.component_missing");
      same([lack.values, /has no component mail; it has count\. If it is new, give create: true, for this start alone/.test(lack.message)], [{ folder: path.resolve(dir), component: "mail" }, true], "what is said of a component that it has not");
      const a = await open(dir, both, { create: true });
      same([a.components, a.made, a.generation > 1], [["shop", "mail"], { folder: false, components: ["mail"] }, true], "the first start with a second component");
      const a1 = await serve(a, "shop", shop), a2 = await serve(a, "mail", mail);
      same([await add(a1.url, "x", "1"), await add(a1.url, "y", "1", 3), await add(a1.url, "x", "3"), await add(a2.url, "x", "1", 2)], [got(1, true), got(3, true), got(3), got(2)], "what the first one answered is there, and the second one begins anew");
      must(fs.readFileSync(path.join(dir, "log-000001.viz")).toString("base64") === log1, "the log of the service alone was written anew");
      let busy: unknown;
      try { await open(dir, both); } catch (e) { busy = (e as { code?: string }).code; }
      same([busy, a.ending()], ["runtime.store_in_use", undefined], "a second start on it");
      await w.refused(dir, "runtime.store_shared");
      // (the runtime gives no clock yet, so its steps are of a store without a log; the logs come with the second folder below)
      const g = a.generation;
      let n = 0;
      const change = (h: Run, changes: import("../src/runtime/store/index.js").Change[]) => { const v = h.view("shop"), c = `c${++n}.1`, t = { now: v.times!().least + 1, next: v.times!().least + 1000 }; return v.change!(h.generation, { c, clock: t, log: L.partOf("L", v.log!("L"), changes.map((x) => (x.do === "append" ? { ...x, time: t.now } : x)), { gen: h.generation, c }).part }); };
      const put = (body: string) => ({ do: "append" as const, key: "k", size: L.sizeOf("k", body), time: 0, body });


      // one component stops by itself: the other goes on, and the stop record comes with its stop
      await a2.close();
      same([await add(a1.url, "x", "4"), fs.existsSync(path.join(dir, `STOP-${g}`)), a.ending()], [got(4), false, undefined], "one goes on when the other has stopped");
      await a1.close();
      same([fs.existsSync(path.join(dir, `STOP-${g}`)), await over(a)], [true, "closed"], "both have stopped"); end(a);
      // from then on the folder is of both: a start needs no word, and one of a component alone is refused, by either way in
      must(/several components \(shop, mail\)/.test(String((await w.refused(dir, "runtime.store_shared")).components && `several components (${(await w.refused(dir, "runtime.store_shared")).components as string})`)), "the components that the refusal names");
      const changed = await no(dir, { mail: mail2 }, "runtime.store_other_program"), id = programOf(mail).id;
      must(changed.message.includes(`give replaces: { "mail": "${id}" }`) && changed.message.includes("component Mail"), `what is said of a component that changed: ${changed.message}`);
      await no(dir, { shop, mail: mail2 }, "runtime.store_other_program"); await no(dir, { shop, mail: mail2 }, "runtime.store_other_program", { replaces: { shop: id } });
      const b = await open(dir, { mail: mail2 }, { replaces: { mail: id } });
      same([b.components, b.made], [["shop", "mail"], { folder: false, components: [] }], "a start with one of them");
      told.length = 0;
      const b2 = await serve(b, "mail", mail2);
      same([await add(b2.url, "x", "1", 2), await add(b2.url, "x", "2"), told.filter((t) => t.includes(`give it replaces: { "mail": "${programOf(mail2).id}" }`)).length], [got(2, true), got(3), 1], "the changed component goes on, and says so once");
      let other: unknown;
      try { b.view("shop"); } catch (e) { other = (e as Error).message; }
      same(other, "this run does not serve the component shop", "the one that was not given");
      await b2.close(); end(b);
      const c = await open(dir, { shop, mail: mail2, more: await program({ name: "More" }) }, { create: true });
      same(c.made, { folder: false, components: ["more"] }, "a third one");
      const c1 = await serve(c, "shop", shop);
      same([await add(c1.url, "x", "4"), await add(c1.url, "x", "5")], [got(4, true), got(5)], "the first one again, whose program is its own");
      // one that ends by an error of its own, and one whose run is over by the word of a peer
      const c2 = c.view("mail"), c3 = c.view("more"); c2.look!(); c3.look!();
      same([c2.fence(c.generation), c3.fence(c.generation)], ["ok", "ok"], "the others begin");
      c2.stop(c.generation, { reason: "an error of its own" });
      same([await add(c1.url, "x", "6"), c.ending()], [got(6), undefined], "an error of one component");
      c3.stop(c.generation, { reason: "a later run is there (R3)" });
      same([await over(c), (c.ending() as { error?: { code?: string } }).error?.code], ["fenced", "runtime.store_taken_unknown"], "a peer that has heard of a later run");
      await c1.close(); end(c);
      // the last commit of one is damaged: its instance alone is stopped, and the other component serves the one of the same name
      const d = await open(dir, { shop, mail: mail2 }), d1 = await serve(d, "shop", shop), d2 = await serve(d, "mail", mail2);
      same(await add(d2.url, "x", "3"), got(4), "the last step"); await d2.idle(); await wait(50);
      const hurt = killedCopy(dir), file = path.join(hurt, last(hurt)), bytes = fs.readFileSync(file), f = E.scan(bytes).frames.filter((x) => x.x === "x").at(-1)!;
      bytes[f.end - 50]! ^= 1; fs.writeFileSync(file, bytes.subarray(0, f.end));
      await d1.close(); await d2.close(); end(d);
      const q = await open(hurt, { shop, mail: mail2 }), q1 = await serve(q, "shop", shop), q2 = await serve(q, "mail", mail2);
      same([q.view("shop").quarantined!().map((x) => x.x), q.view("mail").quarantined!().map((x) => x.x), await add(q1.url, "x", "7"), (await add(q2.url, "x", "3")).status === 200, await add(q2.url, "z", "1")], [[], ["x"], got(7), false, got(1)], "one instance of one component is stopped");
      await q1.close(); await q2.close(); end(q);

      // the host fences for all of them, before its own work on the logs; then each begins as if it were alone
      const early = fresh(), step = (h: Run, name: string, v: number) => { const s = h.view(name); return s.commit("x", v, h.generation, L.prepare({ read: s.read("x"), c: `s${++n}.1`, g: h.generation, payload: { v }, step: "in", index: new Set(), acked: new Set(), firstOfRun: false })); };
      const record = (h: Run) => fs.existsSync(path.join(early, `STOP-${h.generation}`)), stop = (h: Run, name: string) => { h.view(name).stop(h.generation, { reason: L.CLEAN_STOP }); };
      const h1 = await open(early, both, { create: true });
      same([h1.fence(), h1.fence(), h1.view("shop").logs!(), h1.view("shop").look!().list(), h1.view("shop").fence(h1.generation), h1.view("shop").fence(h1.generation), step(h1, "shop", 0)], ["ok", "ok", [], [], "ok", "fenced", "ok"], "the host's fence, and the start of the first one");
      // (it stops before the other has begun: the run goes on, and has no stop record)
      stop(h1, "shop");
      same([record(h1), h1.ending(), h1.view("shop").fence(h1.generation), h1.view("mail").look!().list(), h1.view("mail").fence(h1.generation), step(h1, "mail", 0)], [false, undefined, "fenced", [], "ok", "ok"], "one that stops before the other has begun");
      stop(h1, "mail");
      same([record(h1), await over(h1)], [true, "closed"], "the end of both"); end(h1);
      // a program that is another one is refused before anything is written, by the host's fence as by a look
      const was2 = files(early), h2 = await open(early, { shop, mail: mail2 });
      let refusal: unknown;
      try { h2.fence(); } catch (e) { refusal = h2.refusal(e); }
      h2.abandon("refused");
      same([(refusal as { code?: unknown } | undefined)?.code, files(early)], ["runtime.store_other_program", was2], "another program, at the host's fence");
      // given up before any of them has begun, and where the first one failed as it began: each has its stop record, and the next start goes on from what is there
      const h3 = await open(early, both); h3.fence(); stop(h3, "mail");
      same(h3.view("mail").fence(h3.generation), "fenced", "one that was stopped before it began"); h3.abandon("the host gave it up");
      const h4 = await open(early, both); h4.fence(); h4.view("shop").fence(h4.generation); h4.view("shop").stop(h4.generation, { reason: "it failed as it began" });
      same([record(h3), record(h4)], [true, false], "the stop records of two runs that were given up"); h4.abandon("the first one failed");
      same(record(h4), true, "once the host has given it up");
      // (closed alone, as a run that was killed: no record, and nothing is lost)
      const h5 = await open(early, both); h5.fence(); end(h5);
      const h6 = await open(early, { shop });
      same([record(h5), h6.fence(), h6.view("shop").look!().list(), h6.view("shop").fence(h6.generation), h6.view("shop").stops().stopped, step(h6, "shop", 1)], [false, "ok", ["x"], "ok", [h1, h3, h4].map((h) => h.generation), "ok"], "the next start, with one of them");
      // (it is given alone, and the look after the fence reads no file)
      const h6s = h6.view("shop"); await patched("openSync", () => (() => { throw new Error("a file is read"); }) as never, async () => { same(h6s.look!().list(), ["x"], "a look after the host's fence"); });
      stop(h6, "shop"); end(h6);

      // a new folder; the disk fills, and has room again: each is told once, and what a killed run kept of the disk goes before anything is written
      const floor = COMPACT.floor, pause = PAUSE.ms, sizes = { ...E.SIZES };
      try {
        Object.assign(E.SIZES, { room: 5000, portion: 3000 });
        const disk = fresh(), one = await open(disk, both, { create: true });
        same([one.made, one.components, one.notices], [{ folder: true, components: ["shop", "mail"] }, ["shop", "mail"], []], "a new folder, which its host tells");
        PAUSE.ms = 0; for (const name of ["shop", "mail"]) one.view(name).look!(); PAUSE.ms = pause;
        same(told.filter((t) => t.includes("reading the store")), [], "a start without a record is not told");
        for (const name of ["shop", "mail"]) same(one.view(name).fence(one.generation), "ok", "a fence");
        same(change(one, [{ do: "make", id: "i", layouts: [{ pieces: 1, type: null }], limits: { age: 1000, room: { bytes: 1e6, policy: "oldest" }, largest: 4000 } }]), "ok", "a log");
        const reserve = path.join(disk, `ROOM-${one.generation}`);
        must(fs.existsSync(reserve), "a store that has a log has a reserve");
        same([change(one, [put("hello")]), ...["shop", "mail"].map((name) => [one.view(name).logs!(), one.view(name).body!("L", [0, 0, 0, 0])])], ["ok", [["L"], "hello"], [["L"], "hello"]], "a log is of each component");
        const at = one.view("shop").look!(), times = one.view("mail").times!();
        same([at.id(), at.times!(), at.logs!(), times.clock !== null], [one.view("mail").id(), times, ["L"], true], "a look after the host's fence, at the store and the times of its logs");
        told.length = 0;
        // (the disk has room for what the reserve gave, and for no more)
        await patched("writeSync", (real) => ((fd: number, data: Uint8Array, ...rest: unknown[]) => {
          if (fd > 2 && (fs.existsSync(reserve) || data.length > 2000)) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" });
          return (real as (...x: unknown[]) => number)(fd, data, ...rest);
        }) as typeof fs.writeSync, async () => { same([change(one, [put("a")]), change(one, [put("b")]), told.filter((t) => t.includes("the disk of the store is full")).length, told.length, fs.existsSync(reserve)], ["full", "full", 1, 1, false], "a full disk"); });
        same([change(one, [put("c")]), change(one, [put("d")]), told.slice(1).map((t) => t.includes("there is room again")), fs.existsSync(reserve)], ["ok", "ok", [true], true], "a disk that has room again");
        // after a compaction the bodies are written again, in turns of their own
        COMPACT.floor = 1; PAUSE.ms = 0; told.length = 0;
        for (let k = 0; k < 12; k++) same(change(one, [put("x".repeat(900)), ...(k > 2 ? [{ do: "leave" as const, at: [0, 0, 0, k - 2] as [number, number, number, number], why: "room" as const }] : [])]), "ok", "a step");
        await wait(200);
        COMPACT.floor = floor; PAUSE.ms = pause;
        // (each pause is long enough here)
        same(told.map((t) => /^writing the files of the store anew took \d+\.\d s, .*: \d+ now in L\. .*An age or a room/.test(t)), [true], "a pause is told, with what makes it");
        // (the file that they were in goes with the next frame)
        same(change(one, [put("last")]), "ok", "one step more");
        const bodies = fs.readdirSync(disk).filter((x) => /^body-/.test(x)).reduce((k, x) => k + fs.statSync(path.join(disk, x)).size, 0);
        same([bodies < 16_000, one.view("mail").body!("L", [0, 0, 0, 14])], [true, "x".repeat(900)], `the files of the bodies (${bodies} bytes, for 5 bodies of 900)`);
        // (it would be told again at twice the records, and not at each of the compactions that come before)
        const anew = new Set<string>();
        COMPACT.floor = 1; PAUSE.ms = 0;
        for (const k of [0, 10, 11, 12]) {
          same(change(one, [put("y".repeat(900)), { do: "leave", at: [0, 0, 0, k], why: "room" }]), "ok", "a step");
          await wait(50);
          for (const x of fs.readdirSync(disk)) if (x.startsWith("BASE-")) anew.add(x);
        }
        COMPACT.floor = floor; PAUSE.ms = pause;
        same([anew.size > 1, told.length], [true, 1], "a pause is told once");
        const dead = killedCopy(disk), pid = spawnSync(process.execPath, ["-e", ""]).pid, top = one.generation;
        fs.writeFileSync(path.join(dead, `LOCK-${top}`), JSON.stringify({ pid, nonce: "n", start: 1 }));
        for (const name of ["shop", "mail"]) one.view(name).stop(one.generation, { reason: L.CLEAN_STOP });
        end(one);
        must(fs.existsSync(path.join(dead, `ROOM-${top}`)), "a killed run leaves its reserve");
        told.length = 0;
        const two = await open(dead, both);
        same(fs.existsSync(path.join(dead, `ROOM-${top}`)), false, "the reserve of a run that was killed, before the next one writes");
        two.view("shop").look!();
        same(told, [], "a start that is short");
        PAUSE.ms = 0; two.view("shop").look!(); two.view("mail").look!(); PAUSE.ms = pause;
        same(told.map((t) => t.startsWith("reading the store took ")), [true], "a start that is long");
        two.abandon("not served");
        // (and a record that made a log, damaged: no instance and no log is of it, so nothing is stopped; it is told by the start that finds it, and then it is over)
        const torn = fresh(), three = await open(torn, both, { create: true }), of: [string, unknown[]][] = [];
        for (const name of ["shop", "mail"]) { three.view(name).look!(); same(three.view(name).fence(three.generation), "ok", "a fence"); }
        const make = { do: "make" as const, id: "i", layouts: [{ pieces: 1, type: null }], limits: { age: 1000, room: { bytes: 1e6, policy: "oldest" as const }, largest: 4000 } };
        same(change(three, [make]), "ok", "a log");
        const from = killedCopy(torn), last = fs.readdirSync(from).filter((x) => x.startsWith("log-")).sort().at(-1)!, bytes = fs.readFileSync(path.join(from, last)); end(three);
        bytes[E.scan(bytes).frames.at(-1)!.end - 50]! ^= 1; fs.writeFileSync(path.join(from, last), bytes);
        for (const name of ["the first start", "the next one"]) {
          told.length = 0;
          const h = await open(from, both); for (const c of ["shop", "mail"]) { h.view(c).look!(); same(h.view(c).fence(h.generation), "ok", "a fence"); }
          if (!of.length) same(change(h, [make]), "ok", "the log is made again");
          of.push([name, [[...h.notices, ...told].filter((t) => /the last record of the file log-\d+\.viz of the store is damaged .*it changed no instance, and no log that was there before it/.test(t)).length, h.view("shop").doubted!().length, h.view("shop").quarantined!().length, fs.readdirSync(from).filter((x) => x.startsWith("tail-")).length]]); h.abandon("over"); end(h);
        }
        same(of, [["the first start", [1, 0, 0, 0]], ["the next one", [0, 0, 0, 0]]], "what is told of a damaged record that made a log");
      } finally { COMPACT.floor = floor; PAUSE.ms = pause; Object.assign(E.SIZES, sizes); }

      // A disk that fills, and a run that is killed there: the next start goes on, what leaves the logs makes room in it as before, and then there is a message again. Only one that has not the room for its first records is refused, with how much they take
      const low = fresh(), used = (d: string): number => [...new Map(fs.readdirSync(d).flatMap((n) => { try { const s = fs.statSync(path.join(d, n), { bigint: true }); return [[s.ino, Number(s.size)] as const]; /* (as a number two files have one) */ } catch { return []; /* a name that Windows is about to delete */ } })).values()].reduce((a, b) => a + b, 0), take = { ...E.SIZES };
      let most = Infinity, on = low; const { full, again: anewAfter } = COMPACT;
      try {
        Object.assign(E.SIZES, { room: 8000, portion: 3000 });
        await patched("writeSync", (real) => ((fd: number, data: Uint8Array, at = 0, len = data.length, ...rest: unknown[]) => {
          const write = (k: number) => (real as (...x: unknown[]) => number)(fd, data, at, k, ...rest), free = fd > 2 ? Math.max(0, most - used(on)) : Infinity;
          if (Number(len) <= free) return write(Number(len));
          if (free) write(free);
          throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" });
        }) as typeof fs.writeSync, async () => {
          const one = await open(low, both, { create: true }), begin = (h: Run): void => { for (const name of ["shop", "mail"]) { h.view(name).look!(); same(h.view(name).fence(h.generation), "ok", "a fence"); } };
          begin(one);
          const big = () => put("x".repeat(900)), leave = (k: number) => ({ do: "leave" as const, at: [0, 0, 0, k] as [number, number, number, number], why: "age" as const });
          same(change(one, [{ do: "make", id: "i", layouts: [{ pieces: 1, type: null }], limits: { age: 1000, room: { bytes: 1e6, policy: "oldest" }, largest: 4000 } }]), "ok", "a log");
          for (let k = 0; k < 12; k++) same(change(one, [big()]), "ok", "an append");
          // (written anew, so that the log itself is short: what there is to gain is the files of the bodies)
          COMPACT.floor = 1; same(change(one, [big()]), "ok", "an append"); await wait(50); COMPACT.floor = floor;
          most = used(low) + 300;
          same([change(one, [big()]), change(one, [leave(0)])], ["full", "ok"], "a full disk");
          on = killedCopy(low); one.abandon("killed"); one.close();
          most = used(on) + 400;
          // (not even its first records)
          const was = files(on); let no: unknown;
          const less = await open(on, both).then((h) => { try { begin(h); } catch (e) { no = h.refusal(e); } h.abandon("refused"); h.close(); }, (e: unknown) => { no = e; });
          same([less, (no as { code?: string } | undefined)?.code, /A start needs about (\d+) KB of room on the disk\./.exec(String((no as Error | undefined)?.message))?.[1]], [undefined, "runtime.store_unusable", String(64 + Math.ceil(2 * JSON.stringify([programOf(shop), programOf(mail)]).length / 1024))], `a start with 400 bytes: ${String(no)}`);
          same(Object.entries(was).filter(([n, b]) => files(on)[n] !== b && !/^(ROOM|tmp)-/.test(n)).map(([n]) => n), [], "the files that it changed");
          most = used(on) + 8000;
          const two = await open(on, both); begin(two); COMPACT.full = 10_000;
          const first = change(two, [big()]), then = change(two, Array.from({ length: 12 }, (_, k) => leave(k + 1)));
          await wait(50);
          same([first, then], ["full", "ok"], "the next run on the full disk");
          same([change(two, [big()]), two.view("shop").log!("L")!.pieces[0]!.records.count, used(on) < most], ["ok", 1, true], "a message once what has left made room");
          two.abandon("over"); two.close();

          // The files are written anew again only when something was added since. Here the first frame of a segment has the programs of both components, and is longer than the snapshot and than what makes a compaction due, and the disk has room for
          // the snapshot and not for the reserve
          const Made = E.Engine.prototype, real = Made.compact, limits = { age: 1000, room: { bytes: 1e6, policy: "oldest" as const }, largest: 4000 };
          const size = (n: string) => fs.statSync(path.join(on, n)).size, last = (re: RegExp) => fs.readdirSync(on).filter((n) => re.test(n)).sort().at(-1) ?? "";
          const filled = async (records: number, free: number, before: (h: Run) => void | Promise<void> = () => { /* nothing */ }, more = 300): Promise<Run> => {
            on = fresh(); most = Infinity;
            const h = await open(on, both, { create: true }); begin(h);
            same(change(h, [{ do: "make", id: "i", layouts: [{ pieces: 1, type: null }], limits }]), "ok", "a log");
            for (let k = 0; k < records; k += 50) same(change(h, Array.from({ length: Math.min(50, records - k) }, () => put("x".repeat(90)))), "ok", "appends");
            await before(h);
            most = used(on) + more; same(change(h, [put("y".repeat(3900))]), "full", "the disk is full"); most = used(on) + free;
            return h;
          };
          let tries = 0, tends = 0, not = false, slow = 0;
          const { tend, sizes } = Made;
          /** each step that makes room has a turn of its own: so many of these, however long they take */
          const after = async (turns = 30): Promise<void> => { for (let i = 0; i < turns; i++) await new Promise((ok) => setImmediate(ok)); };
          let its: InstanceType<typeof E.Engine> | undefined;
          Made.sizes = function (this: InstanceType<typeof E.Engine>) { its = this; return sizes.call(this); };
          Made.compact = function (this: InstanceType<typeof E.Engine>) { tries++; for (const from = performance.now(); performance.now() - from < slow;); if (!not) return real.call(this); (this as unknown as { need: number }).need = 9000; return "later"; };
          Made.tend = function (this: InstanceType<typeof E.Engine>) { tends++; return tend.call(this); };
          try {
            E.SIZES.room = 200_000; COMPACT.full = 500;
            const three = await filled(12, 100_000);
            same(change(three, Array.from({ length: 12 }, (_, k) => leave(k))), "ok", "all leave");
            await wait(50);
            const first = tries;
            must(size(last(/^log-/)) > Math.max(COMPACT.full, size(last(/^BASE-/))) && !last(/^ROOM-/), `the case is not the one: ${fs.readdirSync(on).join()}`);
            await wait(100);
            same([first, tries], [1, 1], "how often the files are written anew while nothing is added");
            three.abandon("over"); three.close();
            // and one that is not made, since it would win nothing or finds no room: not again by the time alone, and not before a part of what it cost was added
            const four = await filled(120, 60_000), was = used(on);
            tries = 0;
            for (let k = 0; k < 60; k++) { same(change(four, [{ do: "limits", limits: { ...limits, age: 1001 + k } }]), "ok", "what is small"); await after(3); }
            const then = tries, added = used(on) - was, { need } = its!.sizes();
            await wait(100);
            must(!last(/^BASE-/) && then > 1 && tries === then && (then - 1) * need <= 4 * added, `${then} compactions are tried while ${added} bytes are added, of the ${need} that one takes, and ${tries - then} while none are`);
            // (nor by what is answered: there is nothing to be won)
            for (let k = 0; k < 9; k++) { same(change(four, [put("w")]), "full", "an append on the full disk"); await after(3); }
            same(tries, then, "how often it is tried in nine answers");
            four.abandon("over"); four.close();

            // What is of no use when the disk becomes full goes in the turns after that answer, or after a start, without any other message: all that is in the log, or all but one short body in a file, or what there was room for of a long message
            const all = (h: Run, from: number, to: number): void => { same(change(h, Array.from({ length: to - from }, (_, k) => leave(k + from))), "ok", "they leave"); }, free = (): number => most - used(on);
            E.SIZES.room = 8000; E.SIZES.least = COMPACT.full = 500;
            const dead = (h: Run): void => { all(h, 0, 60); };
            for (const [what, before, again] of [["all that is in the log", dead, false], ["all but one body in a file", (h: Run) => { all(h, 1, 60); }, false], ["the same, met by a start", (h: Run) => { all(h, 1, 60); }, true]] as [string, (h: Run) => void, boolean][]) {
              let h = await filled(60, 8000, before);
              if (again) { on = killedCopy(on); h.abandon("killed"); h.close(); most = used(on) + 9000; h = await open(on, both); begin(h); }
              const had = free();
              await after();
              must(free() > had + 4000, `${what}: ${free() - had} bytes are given back: ${fs.readdirSync(on).join()}`);
              same([change(h, [put("w")]), h.view("shop").log!("L")!.pieces[0]!.records.count], ["ok", before === dead ? 1 : 2], `${what}: a message after that`);
              h.abandon("over"); h.close();
            }
            const five = await filled(5, 3000, undefined, 3000);
            most = used(on) + 8600;
            same([change(five, [put("w")]), size(last(/^body-/)) < 3000], ["ok", true], "a message after one that was longer than what was free");
            // (one that is longer than what is free beside the reserve asks for what is of no use too)
            most = Infinity; for (let i = 0; i < 50; i++) same(change(five, [put("x".repeat(90))]), "ok", "an append"); for (let i = 0; i < 55; i += 11) all(five, i, i + 11);
            most = used(on) + 2500;
            const long = [change(five, [put("y".repeat(3900))])]; await after(); long.push(change(five, [put("y".repeat(3900))]));
            same(long, ["full", "ok"], "a long message, and the same once what is of no use has gone");
            five.abandon("over"); five.close();

            // Where there is no room for what makes room, it is tried again once the answers have cost as much as it takes, and not by the time alone; where there is none to be won, never
            told.length = 0;
            /** what the host is told of such a step: how often, and how much is of no use, how much it takes, how much the reserve has, and after how much it is done on a disk that has room, all in KB */
            const missing = (): (number | string)[] => { const its = told.filter((t) => t.includes("are of no more use, and stay")); return [its.length, ...(/^about (\d+) KB .* takes (\d+) KB at once, and on a full disk it has (\d+) KB for it\. It is done by itself once (\d+) KB more /.exec(its.at(-1) ?? "")?.slice(1) ?? [])].map(Number); };
            const six = await filled(60, 300, dead), again = async (k: number): Promise<number> => { E.SIZES.room = 1000; tries = 0; for (let i = 0; i < k; i++) { same(change(six, [put("w")]), "full", "an append on the full disk"); await after(5); } return tries; };
            await after(); tries = 0; await after(); await wait(50);
            const rest = tries, some = await again(30);
            must(!last(/^BASE-/) && rest === 0 && some >= 2 && some <= 10, `${rest} tries at rest, and ${some} in 30 answers`);
            const [times, dust, takes, has, later] = missing() as number[], gone = Math.ceil(fs.readdirSync(on).filter((n) => /^log-/.test(n)).reduce((n, x) => n + size(x), 0) / 1024);
            must(times === 1 && dust! > gone - 3 && dust! <= gone && takes! > has! && has === 1 && later === Math.ceil(COMPACT.floor / 1024), `what is told of the room that is missing: ${missing().join()}; ${gone} KB of files, and ${told.join(" | ")}`);
            E.SIZES.room = 100_000; most = used(on) + 6000;
            let k = 0; for (; k < 9 && !last(/^BASE-/); k++) { change(six, [put("w")]); await after(); }
            must(k <= 2, `with room for it, it is made after ${k} answers`);
            // (and told once more when it is so again)
            most = Infinity; E.SIZES.room = 1000; const at = six.view("shop").log!("L")!.pieces[0]!, to = at.start + at.records.count; for (let i = 0; i < 2; i++) same(change(six, Array.from({ length: 50 }, () => put("x".repeat(90)))), "ok", "appends");
            same(change(six, Array.from({ length: 50 }, (_, i) => leave(to + i))), "ok", "they leave"); same(change(six, Array.from({ length: 50 }, (_, i) => leave(to + 50 + i))), "ok", "they leave");
            most = used(on) + 300; same(change(six, [put("y".repeat(3900))]), "full", "the disk is full"); most = used(on) + 300;
            for (let i = 0; i < 9; i++) { change(six, [put("w")]); await after(5); }
            same(missing()[0], 2, `how often it is told: ${told.join(" | ")}`);
            six.abandon("over"); six.close();
            const seven = await filled(20, 300);
            E.SIZES.room = 1000;
            await after(); tries = 0;
            for (let i = 0; i < 30; i++) { same(change(seven, [put("w")]), "full", "an append on the full disk"); await after(5); }
            same(tries, 0, "how often it is tried where nothing is of no use");
            seven.abandon("over"); seven.close();

            // What was of use when nothing could be won, and is not any more: seen at once. And where there is no room for the frame that lets it go: not tried by the time alone, and once there is, after as many answers as cost that much
            E.SIZES.room = 20_000; COMPACT.full = 1200;
            const eight = await filled(12, 3000, (h) => {
              const anew = (): void => { same(real.call(its!), "ok", "the files are written anew"); };
              anew(); for (const n of [3900, 3800]) { same(change(h, [put("y".repeat(n))]), "ok", "an append"); anew(); } not = true;
            }), body = (k: number): string => path.join(on, E.bodyName(k)), [, second, third] = fs.readdirSync(on).filter((n) => n.startsWith("body-")).map((n) => Number(/\d+/.exec(n)![0])), least = E.SIZES.least;
            await after(); must(tries > 0 && third !== undefined && fs.existsSync(body(second!)) && eight.view("shop").log!("L")!.pieces[0]!.records.count === 14, `the case is not the one: ${fs.readdirSync(on).join()}`);
            COMPACT.full = E.SIZES.least = 20_000;
            same(change(eight, [leave(12)]), "ok", "one leaves"); await after();
            same(fs.existsSync(body(second!)), false, "the file of a body that has left");
            most = used(on) + 900; E.SIZES.room = 1000;
            same(change(eight, [leave(13)]), "ok", "the other one leaves"); await after(); tends = 0; await after(); await wait(50);
            same([tends, fs.existsSync(body(third!))], [0, true], "with no room for a frame, at rest");
            most = used(on) + 900; same(change(eight, [put("w")]), "full", "an append"); most = used(on) + 999;
            await after(); E.SIZES.room = 1100; most = used(on) + 1090;
            for (k = 0; k < 9 && fs.existsSync(body(third!)); k++) { same(change(eight, [put("w")]), "full", "an append"); await after(); }
            must(k > 0 && k <= 2, `with room for it, the file goes after ${k} answers`);
            E.SIZES.least = least; not = false; eight.abandon("over"); eight.close();

            // Something else deletes a file of the log while the disk is full, as one may who looks for room: no start reads the log without it. The step that would cut a torn frame off it finds that, and the files are written anew at once, also where that wins no room. Where there is none for it the host is
            // told how much it takes, and it is made once there is, also when no message comes: it is tried again by the time, a tenth of which it takes at the most
            E.SIZES.room = 8000; COMPACT.full = COMPACT.floor; COMPACT.again = 10;
            const File = E.RealFS.prototype, { cut, readAt, link } = File, busy = (): never => { throw Object.assign(new Error("EBUSY: resource busy or locked, open"), { code: "EBUSY" }); }, until = async (is: () => boolean): Promise<void> => { for (let i = 0; i < 400 && !is(); i++) await wait(25); }, log = (): string[] => fs.readdirSync(on).filter((n) => /^log-/.test(n)).sort(), lost = (): string[] => told.filter((t) => t.includes("deleted by something else"));
            /** what the next start has of it: how many records, and how many of these with a body */
            const next = async (): Promise<unknown> => {
              const from = on; on = killedCopy(from); most = Infinity;
              try { const n = await open(on, both); begin(n); const at = n.view("shop").log!("L")!.pieces[0]!.records, all = [...at.from(0)].map((r) => n.view("shop").body!("L", r.at as [number, number, number, number])); n.abandon("over"); n.close(); return [at.count, all.filter((b) => typeof b === "string").length]; }
              catch (e) { return (e as Error).message; } finally { on = from; }
            };
            for (const [what, free, also] of [["with room", 60_000, false], ["with no room", 300, false], ["with its second name", 60_000, true]] as [string, number, boolean][]) {
              told.length = 0;
              File.cut = busy;
              let h: Run;
              try { h = await filled(20, free); } finally { File.cut = cut; }
              const [first] = log(); fs.unlinkSync(path.join(on, first!)); if (also) fs.unlinkSync(path.join(on, first!.replace("log", "body")));
              tries = 0; await after();
              const name = new RegExp(`^the file ${first!.replace(".", "\\.")} of the store was deleted by something else while the service ran, and no start could take the folder without it\\.`);
              if (free < 1000) {
                E.SIZES.room = 2000; slow = 20; const from = performance.now(), most2 = (): number => 3 + (performance.now() - from) / (9 * slow);
                for (let i = 0; i < 30; i++) { same(change(h, [put("w")]), "full", "an append on the full disk"); await after(5); }
                const then = tries, may = most2(); await until(() => tries > then + 1); must(tries > then + 1 && tries <= most2() && then <= may, `${what}: ${then} tries in 30 answers, and ${tries} with the time after them`);
                const kb = Number(/it takes (\d+) KB\. Make that room, outside the folder/.exec(lost()[0] ?? "")?.[1]);
                must(lost().length === 1 && name.test(lost()[0]!) && kb > 1 && kb < 9 && told.length === 2, `${what}: ${tries} tries, and ${told.join(" | ")}`);
                must(/^damage: .* are not contiguous/.test(String(await next())), `${what}: a start before that`);
                slow = 0; E.SIZES.room = 8000; most = used(on) + 40_000; await until(() => lost().length > 1); await after();
              }
              must(!!last(/^BASE-/) && !log().includes(first!) && name.test(lost().at(-1) ?? "") && lost().at(-1)!.includes("has written its files anew from that"), `${what}: ${fs.readdirSync(on).join()}: ${told.join(" | ")}`);
              const count = h.view("shop").log!("L")!.pieces[0]!.records.count;
              same([lost().length, lost().at(-1)!.includes("the texts of 20 messages"), told.some((t) => t.includes("there is room again") && t.includes("anew"))], [free < 1000 ? 2 : 1, also, false], `${what}: what is told: ${told.join(" | ")}`);
              const done = tries; same(change(h, [put("w")]), "ok", "a message after that"); await after();
              same(tries, done, `${what}: how often the files are written anew after that`);
              const has = await next(); if (also) must(/^damage: body-\d+\.viz is gone: 20 records/.test(String(has)), `${what}: the next start: ${has}`); else same(has, [count + 1, count + 1], `${what}: the next start`);
              h.abandon("over"); h.close();
            }
            /** a run with two files of the log that have bodies and the rest of a torn frame, and the open one after them, on a full disk; the names of the two */
            const both2 = async (free: number): Promise<[h: Run, first: string, second: string]> => {
              File.cut = busy; E.SIZES.room = 8000; told.length = 0;
              try { const h = await filled(20, 60_000); same(change(h, Array.from({ length: 10 }, () => put("x".repeat(900)))), "ok", "appends"); most = used(on) + 300; same(change(h, [put("y".repeat(3900))]), "full", "the disk is full"); most = used(on) + free; const [first, second, ...rest] = log(); must(rest.length === 1, `the case is not the one: ${log().join()}`); return [h, first!, second!]; }
              finally { File.cut = cut; }
            }, second2 = (name: string): string => name.replace("log-", "body-"), deleted = (name: string): void => { fs.unlinkSync(path.join(on, name)); }, there = (name: string): boolean => { try { fs.closeSync(fs.openSync(path.join(on, name), "r")); return true; } catch { return false; } };
            /** the files are written anew as on a disk that has room */
            const anew = async (h: Run): Promise<void> => { const { floor } = COMPACT; most = Infinity; COMPACT.floor = 1; tries = 0; for (let i = 0; i < 9 && !tries; i++) { same(change(h, [put("x".repeat(900))]), "ok", "a message"); await after(); } COMPACT.floor = floor; must(tries > 0, "the files are not written anew"); };
            // The second name of a file with bodies is gone, and its first one is there: it is made again before that one goes, also where the run has read from the file, and has it open; so what the host is told of the other file is true. Where no name is left, the host is told what is lost, once
            {
              const [h, first, second] = await both2(60_000), L = h.view("shop"), records = [...L.log!("L")!.pieces[0]!.records.from(0)]; for (const r of records) L.body!("L", r.at as [number, number, number, number]);
              deleted(first); deleted(second2(second)); await after();
              same([lost().length, lost()[0]?.includes("no start needs what was deleted"), log().includes(second), there(second2(second)), there(second2(first)), await next()], [1, true, false, true, true, [30, 30]], `a file of the log, and the second name of another one: ${told.join(" | ")}: ${fs.readdirSync(on).join()}`);
              deleted(second2(second)); told.length = 0; await anew(h); await anew(h);
              same([told.filter((t) => t.startsWith(`the texts of 10 messages that are in the logs were in ${second2(second)}, which something else deleted while the service ran: they are lost, and no start takes the folder without that file.`)).length, told.length], [1, 1], `both names of a file: ${told.join(" | ")}`);
              must(/^damage: body-\d+\.viz is gone: 10 records/.test(String(await next())), "the next start without it");
              h.abandon("over"); h.close();
            }
            // Such a name that is on its way out, as Windows has it while another program has the file open: the first name stays, with those after it, and the host is told why, once; then the second one is made again
            {
              const [h, first, second] = await both2(60_000), its = second2(second), no = (name: string): void => { if (name === its) throw Object.assign(new Error(`EPERM: operation not permitted, open '${its}'`), { code: "EPERM" }); };
              File.readAt = function (name, ...rest) { no(name); return readAt.call(this, name, ...rest); }; File.link = function (from, to) { no(to); link.call(this, from, to); };
              try {
                deleted(first); await after(); const was = log(); await anew(h);
                const of = told.filter((t) => t.startsWith(`the file ${its} of the store, in which the texts of messages are, could not be read (EPERM:`) && t.includes(`So ${second}, the other name of that file, is not deleted`));
                same([lost().length, lost()[0]?.includes("no start needs what was deleted"), of.length, was.includes(second), log().includes(second)], [1, false, 1, true, true], `a name on its way out: ${told.join(" | ")}: ${fs.readdirSync(on).join()}`);
              } finally { Object.assign(File, { readAt, link }); }
              deleted(its); told.length = 0; await anew(h);
              const { count } = h.view("shop").log!("L")!.pieces[0]!.records;
              same([log().includes(second), told, await next()], [false, [], [count, count]], `and once it has gone: ${fs.readdirSync(on).join()}`);
              deleted(its); await anew(h); same([told.length, told[0]?.startsWith(`the texts of 10 messages that are in the logs were in ${its}, which something else deleted`)], [1, true], `and once no name is left: ${told.join(" | ")}`);
              h.abandon("over"); h.close();
            }
            // A second file goes while there is no room to make up for the first one: the host is told of both, and both are made up for
            {
              const [h, first, second] = await both2(300);
              File.cut = function (name, len) { if (name === second || name === second2(second)) busy(); cut.call(this, name, len); }; E.SIZES.room = 2000;
              try { deleted(first); await after(); } finally { File.cut = cut; }
              const one = lost().length; deleted(second); change(h, [put("y".repeat(3900))]); await after();
              same([one, lost().length, lost()[1]?.startsWith(`the files ${first}, ${second} of the store were deleted by something else`), lost()[1]?.includes("Make that room")], [1, 2, true, true], `a second file: ${told.join(" | ")}`);
              most = used(on) + 40_000; await until(() => lost().length > 2); await after();
              same([lost().length, lost()[2]?.includes(`${first}, ${second}`), lost()[2]?.includes("has written its files anew"), await next()], [3, true, true, [30, 30]], `and once there is room: ${told.join(" | ")}`);
              h.abandon("over"); h.close();
            }
            // The service stops while there was no room: it is tried once more, and the host is told if nobody makes up for the file any more. Then a copy of its second name will do
            COMPACT.again = 1e6;
            for (const some of [true, false]) {
              const [h, first] = await both2(300); E.SIZES.room = 2000;
              deleted(first); await after(); same([lost().length, lost()[0]?.includes("Make that room")], [1, true], `before the stop: ${told.join(" | ")}`);
              if (some) most = used(on) + 40_000;
              h.abandon("a clean stop"); h.close();
              const of = told.filter((t) => t.startsWith(`the service stops, and its files could not be written anew, which makes up for ${first}: no start takes the folder without that file.`)).length, is = await next();
              same([lost().length, of], some ? [2, 0] : [1, 1], `a stop with ${some ? "" : "no "}room: ${told.join(" | ")}`);
              if (some) same(is, [30, 30], "the start after it"); else { must(/^damage: .* are not contiguous/.test(String(is)), `the start after it: ${is}`); fs.copyFileSync(path.join(on, second2(first)), path.join(on, first)); same(await next(), [30, 30], "with a copy of its second name"); }
            }
            {
              const [h, first] = await both2(300); E.SIZES.room = 2000;
              deleted(first); await after(); most = Infinity; fs.copyFileSync(path.join(on, log().at(-1)!), path.join(on, E.segName(Number(/\d+/.exec(log().at(-1)!)![0]) + 1))); told.length = 0;
              h.abandon("a clean stop"); h.close(); same(told, [], "what is told at the stop of a run that finds a later file there, whose run may have deleted the other one");
            }
            COMPACT.again = anewAfter;
            // A compaction that found no room waits until more was sent. One that makes up for a file does not wait with it: the host is told at once
            told.length = tries = 0; E.SIZES.room = 2000; COMPACT.full = 500;
            const nine = await filled(60, 300); await after();
            const waits = tries; for (let i = 0; i < 3; i++) { same(change(nine, [put("w")]), "full", "an append on the full disk"); await after(5); }
            must(waits > 0 && tries === waits && !its!.sizes().spare && lost().length === 0, `the case is not the one: ${tries} tries, ${waits} of them before: ${told.join(" | ")}`);
            const torn = log().at(-1)!; most = used(on) + 2900;
            File.cut = () => { throw Object.assign(new Error("EBUSY: resource busy or locked, open"), { code: "EBUSY" }); };
            try { same(change(nine, [put("y".repeat(1500))]), "full", "a message of which a part is written"); } finally { File.cut = cut; }
            must(log().at(-1) !== torn, `the case is not the one: ${fs.readdirSync(on).join()}`);
            fs.unlinkSync(path.join(on, torn)); most = used(on); await after();
            same([lost().length, tries, lost()[0]?.includes(`the file ${torn} of the store was deleted`)], [1, waits + 1, true], `found while the next try waits: ${told.join(" | ")}`);
            nine.abandon("over"); nine.close();
          } finally { Object.assign(Made, { compact: real, tend, sizes }); }
        });
      } finally { Object.assign(E.SIZES, take); Object.assign(COMPACT, { full, floor, again: anewAfter }); }

      // a file system on which a file cannot be read by its second name once the first is gone, or that makes none: refused at the start, and not at the first append
      const bare = fresh(); fs.mkdirSync(bare);
      const real = new E.RealFS(bare), count = (k: number) => Object.assign(Object.create(real) as typeof real, { fstat: (fd: number) => ({ ...real.fstat(fd), nlink: k }) });
      same([probe(real, "n", true), probe(real, "n"), /second one once the first is gone/.test(probe(count(1), "n", true) ?? "")], [null, null, true], "the trial of a second name");
      const gone = Object.assign(Object.create(real) as typeof real, { readAt: () => Buffer.alloc(3) });
      must(/second one once the first is gone/.test(probe(gone, "n", true) ?? "") && probe(gone, "n") === null, "one that reads as another file");
      same(fs.readdirSync(bare), [], "what a trial leaves");
      for (const create of [true, false]) await patched("linkSync", () => (() => { throw Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM", syscall: "link" }); }) as typeof fs.linkSync, async () => {
        const at = create ? bare : dir, e = await no(at, both, "runtime.store_unusable", { create });
        must(e.message.includes("its file system makes no hard link"), `what is said of a file system without links: ${e.message}`);
      });
      await patched("fstatSync", (f) => ((fd: number, ...rest: unknown[]) => { const st = (f as (...x: unknown[]) => fs.Stats)(fd, ...rest); if (st.nlink === 2) st.nlink = 1; return st; }) as typeof fs.fstatSync, async () => { await no(bare, both, "runtime.store_unusable", { create: true }); });
      let none: unknown;
      try { await open(bare, {}, { create: true }); } catch (e) { none = e instanceof TypeError; }
      same(none, true, "no component");
    } finally { for (const s of served) await Promise.race([s.close().catch(() => {}), wait(500)]); for (const h of opened) h.close(); }
  },
  /** 6.3, 6.5: a client names the instances, and no name makes a file read otherwise: a store killed in the middle of the commit of any is served */
  names: async (w) => {
    const { scan, encodeFrame, frameOf, laterAppend, validAfter, FT } = w.code.engine, name = "log-000001.viz", g = await program();
    // (of the format as it is too: its header, and its whole frame, are text, which needs no search)
    const inner = encodeFrame(FT.COMMIT, "b", 1).toString("latin1"), head = inner.slice(0, -44);
    const made: [string, string][] = [...MADE_NAMES, ["this format's header", `a${head}`], ["this format's frame", `a${inner}`], ["the end of a header", "a.b.".repeat(20)], ["bytes of every kind", "\u0000\u0001\u001b[2J\u007f\u009b\u202e\u00e9\ud83d\udca1"], ["the longest", "\u00ff".repeat(128)]];
    for (const [what, id] of made) {
      const dir = fresh(), s = await w.serve(dir), e = encodeURIComponent(id);
      same([await add(s.url, "x", "1"), await add(s.url, e, "1"), await add(s.url, e, "2")], [got(1), got(1), got(2)], `an instance named by ${what}`);
      await s.idle(); await wait(20);
      const log = fs.readFileSync(path.join(dir, name)), { frames, bad } = scan(log), k = frames.findIndex((f) => f.type === FT.COMMIT && f.x === id);
      must(k > 0, `the log has no commit of an instance named by ${what}`);
      const f = frames[k]!, from = frames[k - 1]!.end;
      same([bad, frames.filter((x) => x.x === id).length >= 2], [log.length, true], `the log of ${what}`);
      const step = Math.max(1, Math.floor((f.end - from) / 40));
      for (let n = 1; from + n < f.end; n += n < 420 ? 7 : step) same(await saysOf(w, g, name, log.subarray(0, from + n)), ["ok", 0], `a kill at ${n} of ${f.end - from} bytes of the commit of ${what}`);
      const hurt = Buffer.from(log.subarray(0, f.end));
      hurt[f.end - 50]! ^= 1;
      same(await saysOf(w, g, name, hurt), ["ok", 1], `the last commit damaged, of ${what}`);
      // each sector of it lost
      for (let a = from; a < f.end; a = (Math.floor(a / 512) + 1) * 512) { const b = Buffer.from(log.subarray(0, f.end)); b.fill(0, a, Math.min(f.end, (Math.floor(a / 512) + 1) * 512)); same(((r) => Array.isArray(r) && r[0])(await saysOf(w, g, name, b)), "ok", `the sector at ${a} lost, of ${what}`); }
      // no byte that a client chose is one that a header begins with: a control character is in the header alone, at its type
      const odd = [...log.subarray(f.start, f.end).entries()].filter(([, b]) => b < 0x20);
      same(odd, [[4, FT.COMMIT]], `the control characters of the frame of ${what}`);
      await s.close();
      const again = await w.serve(dir);
      same(await add(again.url, e, "2"), got(2, true), `a second run of ${what}`);
    }
    // the second line: whatever is within the length that a header declares is that frame's, also if it reads as a frame
    const holds = frameOf(FT.COMMIT, "a", [`"${inner}${inner}"`]), cut = holds.subarray(0, holds.length - 3), flip = Buffer.from(holds);
    flip[holds.length - 50]! ^= 1;
    same([cut, flip].flatMap((b) => [laterAppend(b), validAfter(b, 0)]), [-1, false, -1, false], "a frame that holds two, cut and damaged");
    // (behind it, or where its header is lost, it is another's)
    const lost = Buffer.concat([Buffer.alloc(512), encodeFrame(FT.COMMIT, "b", 1)]), part = lost.subarray(0, lost.length - 3), more = Buffer.concat([flip, encodeFrame(FT.COMMIT, "b", 1)]);
    same([validAfter(more, 0), laterAppend(more), validAfter(lost, 0), laterAppend(part)], [true, holds.length, true, 512], "a frame behind it");
  },
  /** closed and opened again: the state, the answers, the generation; and the end in its order, from a working folder that changes */
  reopen: async (w) => {
    const at = process.cwd(), dir = fresh();
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    let a;
    try { process.chdir(path.dirname(dir)); a = await w.serve(path.basename(dir)); } finally { process.chdir(at); }
    must(w.notices.some((n) => n.includes("a new store is made")), "a new store is not told");
    same([await add(a.url, "e", "1"), await add(a.url, "e", "2", 3), await add(a.url, "e", "2", 3)], [got(1), got(4), got(4, true)], "the first run");
    let released = 0;
    const early: string[] = [];
    await patched("openSync", (real) => ((f: string, ...rest: unknown[]) => {
      if (String(f).endsWith(".released")) {
        released++;
        if (!fs.existsSync(path.join(dir, "STOP-1"))) early.push("the stop record");
        const { frames } = w.code.engine.scan(fs.readFileSync(path.join(dir, last(dir))));
        if (frames.at(-1)?.type !== w.code.engine.FT.CLOSE) early.push("the end of the log");
      }
      return (real as (...a: unknown[]) => number)(f, ...rest);
    }) as typeof fs.openSync, async () => { await Promise.all([a.close(), a.close()]); });
    same([released, early], [1, []], "the releases of the lock, and what each came before");
    same(await a.ended, { why: "closed" }, "the end of the first run");
    w.notices.length = 0;
    const b = await w.serve(dir);
    same(w.notices, [], "the notices of a second start");
    same(b.runtime.g, 2, "the generation of the second run");
    same([await add(b.url, "e", "1"), await add(b.url, "e", "2", 3), await add(b.url, "e", "3")], [got(1, true), got(4, true), got(5)], "the second run");
    same((b.runtime.snapshot("e") as unknown as { variables: { n: number } }).variables.n, 5, "the state read");
  },
  /** an error of the engine's own (a full stack, say) at each call that the store makes in one commit, before the call and after it, and at some of those of a compaction, a stop and a fence: whatever was answered, by that run or
   *  by one that begins on the folder as a kill leaves it, is there once, with its answer; and no instance is taken for damaged */
  cut: async (w) => {
    const g = await program(), dir0 = fresh(), probe = await w.code.folder.openFolder(dir0, g, { create: true }), Watched = Object.getPrototypeOf(probe.store) as object, E = w.code.engine, M = (await import(w.code.at("store/memory.ts")) as { MemoryStore: { prototype: object } }).MemoryStore.prototype, { floor } = w.code.folder.COMPACT;
    probe.abandon("the start failed");
    // (the store of the folder, the engine, its files, its index, and what these are made of)
    const all: [string, object, string[]?][] = [["Watched", Watched], ["Engine", E.Engine.prototype], ["HeldFolder", w.code.folder.HeldFolder.prototype], ["RealFS", E.RealFS.prototype], ["MemoryStore", M], ["Map", Map.prototype, ["get", "set", "delete", "has"]], ["Set", Set.prototype, ["add", "has"]], ["JSON", JSON, ["stringify", "parse"]]];
    let entry = "commit", armed = false, within = false, count = 0, at = 0, after = false, where = "", io = false, loose = false, only = false, hand = false;
    const twice: unknown[] = [];
    /** the files that the store opened, and did not close (in no set: its calls are cut too) */
    const left: Record<number, true> = {}, back: (() => void)[] = [];
    const cutting = (name: string, f: (...a: unknown[]) => unknown) => function (this: unknown, ...a: unknown[]): unknown {
      const f0 = (its: unknown, a: unknown[]): unknown => { const r = Reflect.apply(f, its, a); if (name === "RealFS.openAppend") left[r as number] = true; if (name === "RealFS.close") delete left[a[0] as number]; return r; };
      if (name === "RealFS.close" && !left[a[0] as number]) twice[twice.length] = a[0];
      if (!armed || (!within && name !== `Watched.${entry}`)) return f0(this, a);
      const first = !within, held = hand, was = io;
      hand ||= name === "Engine.goesOn";
      const hit = (!only || hand) && ++count === at;
      io ||= /\.(openAppend|close)$/.test(name);
      if (hit) loose = io;
      within = true;
      if (hit) { where = name; armed = false; if (!after) { within = false; io = was; hand = held; throw new RangeError("Maximum call stack size exceeded"); } }
      try { const r = f0(this, a); if (hit) throw new RangeError("Maximum call stack size exceeded"); return r; } finally { io = was; hand = held; if (first) armed = within = false; }
    };
    for (const [name, on, only] of all) for (const k of only ?? Object.getOwnPropertyNames(on)) {
      const d = Object.getOwnPropertyDescriptor(on, k)!;
      if (k === "constructor" || (typeof d.value !== "function" && !d.get)) continue;
      back.push(() => { Object.defineProperty(on, k, d); });
      Object.defineProperty(on, k, d.get ? { ...d, get: cutting(`${name}.${k}`, d.get) as () => unknown } : { ...d, value: cutting(`${name}.${k}`, d.value as () => unknown) });
    }
    try {
      let ended = 0, goes = 0;
      // (until a commit has no such call)
      // (`its`: of a compaction each call as the run goes on in the next segment, where one open file takes the place of another)
      for (const [of, by, its] of [["commit", 1], ["compact", 3], ["compact", 1, true], ["stop", 3], ["fence", 9]] as [string, number, true?][]) for (const late of [false, true]) for (let n = 1, on = true; on; n += by) {
        const dir = fresh(), breaches: string[] = [], bad = (what: string): string => `an error ${late ? "after" : "before"} the call ${n} of a ${of}, ${where}: ${what}`, more = { onStoreBreach: (x: string) => { breaches.push(x); } };
        entry = of; only = !!its; w.code.folder.COMPACT.floor = of === "compact" ? 1 : floor;
        const s = await w.serve(dir, more), answered = new Map<string, string | undefined>();
        const send = async (to: string, id: string): Promise<Reply | null> => { let r: Reply; try { r = await add(to, "e", id); } catch { return null; } if (r.status !== 200) return null; if (answered.has(id)) same([r.total, r.replayed], [answered.get(id), true], bad(`the answer of ${id}, sent again`)); answered.set(id, String(r.total)); return r; };
        await send(s.url, "a");
        const arm = () => { [count, at, after, where, armed] = [0, n, late, "", true]; loose = false; };
        if (of === "commit" || of === "compact") arm();
        await send(s.url, "b"); if (of === "compact") await wait(10);
        armed = within = false;
        // the same message again, a next one, and a kill
        await send(s.url, "b"); await send(s.url, "c");
        const killed = fresh();
        fs.cpSync(dir, killed, { recursive: true, filter: (f) => !/[\\/](LOCK|tmp)-[^\\/]*$/.test(f) });
        let how = "";
        void s.ended.then((e) => { how = e.why; });
        await wait(1);
        if (how) ended++; else goes++;
        if (of === "stop") arm();
        await s.close();
        for (const d of of === "commit" ? [killed, dir] : [dir]) {
          // (a start that such an error ends is started again)
          if (of === "fence" && d === dir) { arm(); try { await (await w.serve(d, more)).close(); } catch { /* it is refused */ } }
          armed = within = false;
          const was = new Map(answered);
          let t;
          try { t = await w.serve(d, more); } catch (e) { throw new Fail(bad(`the next start on ${d === dir ? "the folder" : "a copy as a kill leaves it"} is refused: ${(e as Error).message.slice(0, 400)}`)); }
          for (const id of ["a", "b", "c"]) must(await send(t.url, id), bad(`${id} has no answer in the next run`));
          same((await send(t.url, "z"))?.total, "4", bad("the count of a, b, c and one more"));
          await t.close();
          answered.clear(); for (const [k, v] of was) answered.set(k, v);
        }
        // (where the opening itself is cut, or the closing, the engine cannot close it)
        if (!loose) same(Object.keys(left), [], bad("the files left open"));
        same(twice, [], bad("the files closed twice"));
        for (const fd of Object.keys(left)) { fs.closeSync(Number(fd)); delete left[Number(fd)]; }
        for (const d of [killed, dir]) fs.rmSync(d, { recursive: true, force: true });
        if (!where) { on = false; must(count > (its ? 3 : of === "stop" ? 10 : 60), `a ${of} makes ${count} calls`); }
        // (between the end of one of these and its caller nothing is called, so no error comes there by itself. One that did would say of a commit that stands that it does not: the
        // runtime then finds a commit that it does not know, and takes no step on the instance until the next start)
        if (!(late && ["Engine.guard", "Engine.commit", "Watched.on", "Watched.commit"].includes(where))) same(breaches, [], bad("the instances taken for damaged"));
      }
      must(ended > 5 && goes > 5, `${ended} runs ended, and ${goes} went on`);
    } finally { armed = false; w.code.folder.COMPACT.floor = floor; for (const f of back.reverse()) f(); }
  },
  /** a folder that is served is refused, whoever asks, and its run goes on; one of another process that lives too */
  busy: async (w) => {
    const dir = fresh(), a = await w.serve(dir);
    const v = await w.refused(dir, "runtime.store_in_use");
    same([v.pid, v.generation], [process.pid, 1], "who serves it");
    same(await add(a.url, "e", "1"), got(1), "the run that serves");
    // (two starts at once: one has it)
    const two = fresh(), both = await Promise.allSettled([w.serve(two), w.serve(two)]);
    same(both.filter((x) => x.status === "fulfilled").length, 1, "the starts that have the folder, of two at once");
  },
  /** a start that fails leaves the folder free, and a stop record of its run */
  failed: async (w) => {
    const dir = fresh();
    let threw: unknown;
    try { await w.serve(dir, { port: (peer.address() as { port: number }).port }); } catch (e) { threw = e; }
    same((threw as { code?: unknown }).code, "EADDRINUSE", "the error of a port in use");
    must(fs.existsSync(path.join(dir, "STOP-1")), "a start that failed has no stop record");
    same(await add((await w.serve(dir)).url, "e", "1"), got(1), "the next run");
  },
  /** D-EVO-1: another program is refused by name, before anything is written */
  /** what the record of a program says of its contract: the same texts for ever, every form of the language in them, and nothing of the data that they leave out */
  form: async (w) => {
    const F = await import(w.code.at("store/form.ts")) as typeof import("../src/runtime/store/form.js"), programs = fs.readFileSync(new URL("store-form.txt", import.meta.url), "utf8").replaceAll("\r\n", "\n").split(/^=== service\n/m).slice(1);
    const lines = (f: object) => Object.entries(f).flatMap(([kind, things]) => ((things as unknown[]).length ? (things as unknown[]).map((t) => `${kind} ${JSON.stringify(t)}`) : [`${kind}, of which the program has nothing`])), wrong: string[] = [], met = new Set<string>(), left = new Set<string>();
    for (const p of programs) {
      const [service, src, golden] = p.split(/^=== (?:component|form)\n/m) as [string, string, string], g = await built(service, src), data = (): Generated => JSON.parse(JSON.stringify(g)) as Generated, was = F.formOf(g);
      const wrote = golden.trimEnd().split("\n"), has = lines(was), k = has.findIndex((l, i) => l !== wrote[i]);
      if (k >= 0 || has.length !== wrote.length) wrong.push(`the record says another text than test/store-form.txt has, so a folder that was made with that one is refused now: a change there takes another format of the record, and a reader of this one. ${k < 0 ? "A line is missing" : `It is\n${has[k]!}\nand was\n${wrote[k] ?? "(nothing)"}`}`);
      for (const kind of Object.keys(was)) met.add(kind);
      // every value of the module's data that is another one, and every list in another order, is another record, and the two differ in words; `left`: those that are not
      const c = ["name", "variables", "per", "timers", "clocks", "lines"], other = (at: (string | number)[], f: (v: unknown) => unknown): void => {
        const y = data() as unknown as Record<string, unknown>, last = at.at(-1)!;
        let o = y;
        for (const x of at.slice(0, -1)) o = o[x] as Record<string, unknown>;
        const had = o[last];
        o[last] = f(had);
        let is: ReturnType<typeof F.formOf>;
        try { is = F.formOf(y as unknown as Generated); } catch { return; /* data of no program, which it did read */ }
        if (JSON.stringify(is) === JSON.stringify(was)) { if (typeof had !== "string" || !had.includes("#")) left.add(at.map((x) => (typeof x === "number" ? "*" : x)).join(".")); }
        else must(F.differs(was, is) !== null && F.differs(is, was) !== null, `no words for another ${at.join(".")}`);
      };
      const walk = (v: unknown, at: (string | number)[]): void => {
        if (v === null || typeof v !== "object") { other(at, (x) => (typeof x === "number" ? x + 1 : typeof x === "boolean" ? !x : `${String(x)}Other`)); return; }
        if (typeof (v as { k?: unknown }).k === "string") met.add((v as { k: string }).k);
        if (Array.isArray(v) && v.length > 1 && JSON.stringify(v) !== JSON.stringify([...v].reverse()) && at.at(-2) !== "$map") other(at, (x) => [...(x as unknown[])].reverse());
        for (const x of Object.keys(v)) walk((v as Record<string, unknown>)[x], [...at, Array.isArray(v) ? Number(x) : x]);
      };
      walk(g.service, ["service"]);
      for (const x of c) if ((g.component as unknown as Record<string, unknown>)[x] !== undefined) walk((g.component as unknown as Record<string, unknown>)[x], ["component", x]);
    }
    // what they leave out: what is there twice (the key of a message, the list of the directions, the two old budgets, that a log sends again), how a budget and a sender are written, the number of a type that has no name, what the handlers
    // make of a port (`most`), and the release of the zones, of which each instance has the rules
    const OUT = /^service\.(ports\.\*\.contract\.(messages\.\$map\.\*\.\*|msgDir\.\$map)|broker\.orders\.redeliver|faults\.(loss|dup|list\.\*\.named)|ports\.\*\.most|properties\.\*\.p\.[a-e]\.\*\.from\.name|tz\..*)$|\.zone\.(release|sha256)$/;
    same([...left].filter((x) => !OUT.test(x)), [], "the data of a module that its record leaves out");
    must(!wrong.length, wrong[0]!);
    const code = fs.readFileSync(fileURLToPath(w.code.at("store/form.ts")), "utf8"), kinds = [...code.matchAll(/case "(\w+)"/g)].map((m) => m[1]!), all = [...code.slice(code.indexOf("const KINDS"), code.indexOf("} as const")).matchAll(/(\w+): "/g)].map((m) => m[1]!);
    same([kinds.length, all.length], [25, 13], "the forms and the kinds that store/form.ts has");
    same([...kinds, ...all].filter((x) => !met.has(x)), [], "the forms of the language that no program of test/store-form.txt has");
    // a kind that a record lacks is one that the program had none of, and one that only the record has is of a later version
    const { timers, ...none } = F.formOf(await built(...(programs[0]!.split(/^=== (?:component|form)\n/m).slice(0, 2) as [string, string])));
    same([F.differs(none, none), F.differs(none, { ...none, timers }), F.differs({ ...none, leases: [["long", []]] } as typeof none, none)], [null, "the timer slow is new", "the leases long is not there any more"], "a record without a kind, and one with a kind that this version does not know");
  },
  program: async (w) => {
    const dir = fresh(), old = await program(), code = await program({ more: "  n = n" }), shape = await program({ vars: "var m: int[0..3] = 0" });
    const a = await w.serve(dir, {}, old);
    await add(a.url, "e", "1");
    await a.close();
    const was = files(dir), s = await w.refused(dir, "runtime.store_other_program", {}, shape);
    await w.refused(dir, "runtime.store_other_program", { replaces: s.stored }, shape);
    await w.refused(dir, "runtime.store_other_program", {}, await program({ name: "Other" }));
    const v = await w.refused(dir, "runtime.store_other_program", {}, code);
    same([v.stored, v.component], [s.stored, "Count"], "the program on record");
    await w.refused(dir, "runtime.store_other_program", { replaces: v.given }, code);
    same(files(dir), was, "the folder after the refusals");
    const b = await w.serve(dir, { replaces: v.stored }, code);
    same([await add(b.url, "e", "1"), await add(b.url, "e", "2")], [got(1, true), got(2)], "the program that goes on");
    await b.close();
    await (await w.serve(dir, {}, code)).close();
    await w.refused(dir, "runtime.store_other_program", {}, old);
    // a start that goes on from it and fails leaves the folder to the program that was there
    const one = fresh(), first = await w.serve(one, {}, old);
    await add(first.url, "e", "1"); await first.idle(); await wait(50);
    await first.close();
    let threw: unknown;
    try { await w.serve(one, { replaces: s.stored, port: (peer.address() as { port: number }).port }, code); } catch (e) { threw = e; }
    same((threw as { code?: unknown }).code, "EADDRINUSE", "a start that goes on from a program, and fails");
    await (await w.serve(one, {}, old)).close();
    // and so does one that serves and takes no step (killed there too: nothing else is written); its first step makes the state its own, and tells it
    await (await w.serve(one, { replaces: s.stored }, code)).close({ stop: false });
    await (await w.serve(one, {}, old)).close();
    w.notices.length = 0;
    const its = await w.serve(one, { replaces: s.stored }, code);
    same(w.notices.filter((n) => n.includes("goes on from")), [], "what is told before a step");
    await add(its.url, "e", "2"); await add(its.url, "e", "3");
    same(w.notices.filter((n) => n.includes("goes on from")).length, 1, "the notices that the state is of another program now");
    // (a host that takes a step as it is told)
    const two = fresh(), o1 = await w.serve(two, {}, old);
    await add(o1.url, "e", "1"); await o1.idle(); await wait(50); await o1.close();
    const told: string[] = [], nests = await w.serve(two, { replaces: s.stored, onNotice: (n: string) => { told.push(n); if (told.length < 5 && n.includes("goes on from")) nests.runtime.receive("other", "cli", "Add", [1], { id: `n${told.length}` }); } }, code);
    await add(nests.url, "e", "2");
    same(told.filter((n) => n.includes("goes on from")).length, 1, "the same notices, to a host that takes a step as it is told");
    // (and where a full stack cuts the call that tells it, the next step does)
    const three = fresh(), o2 = await w.serve(three, {}, old), heard: string[] = [];
    await add(o2.url, "e", "1"); await o2.idle(); await wait(50); await o2.close();
    const cuts = await w.serve(three, { replaces: s.stored, onNotice: (n: string) => { heard.push(n); } }, code), st = (cuts.runtime as unknown as { store: { tell(n: string): void } }).store, { tell } = st;
    let cut = 0;
    st.tell = () => { cut++; st.tell = tell; throw new RangeError("Maximum call stack size exceeded"); };
    for (const n of ["2", "3", "4"]) await add(cuts.url, "e", n);
    same([cut, heard.filter((n) => n.includes("goes on from")).length], [1, 1], "the calls that a full stack cut, and the same notices then");
    await its.close();
    const id = w.code.folder.programOf(code).id;
    same((await w.refused(one, "runtime.store_other_program", {}, old)).stored, id, "the program on record then");
    same(await add((await w.serve(one, { replaces: id }, old)).url, "e", "1"), got(1, true), "and the way back");
    // `replaces` stands for the handlers alone: every other program is refused with the first thing in which the two differ, after an upgrade (a store whose record says 0.1.99) as on one version
    const before = await codeOf([...w.code.edits, { from: "vizlang: VERSION", to: 'vizlang: "0.1.99"' }]), L = await import(w.code.at("store/index.ts")) as typeof import("../src/runtime/store/index.js");
    /** a start of `g` that takes a step: what it is refused with, or the id of its program. `name`: of its component in a folder that may have several */
    const steps = async (by: Code, its: string, g: Generated, replaces?: string, name?: string): Promise<string> => {
      const several = name === undefined ? null : await by.folder.openComponents(its, { [name]: g }, { create: true, replaces: { [name]: replaces! } });
      const h = several ?? await by.folder.openFolder(its, g, { create: true, ...(replaces !== undefined && { replaces }) }), n = h.generation, store = several ? several.view(name!) : (h as Awaited<ReturnType<Code["folder"]["openFolder"]>>).store;
      try {
        store.look!();
        same(store.fence(n), "ok", "a fence");
        const D = store.read("x");
        same(store.commit("x", D.state?.v ?? 0, n, L.prepare({ read: D, c: `n${n}.1`, g: n, payload: {}, step: "in", index: new Set(), acked: new Set(), firstOfRun: true })), "ok", "a step");
        store.stop(n, { reason: L.CLEAN_STOP }); h.close();
        return by.folder.programOf(g).id;
      } catch (x) { const e = h.refusal(x) as { code?: string; message: string }; h.abandon("refused"); return e.code ? `${e.code}: ${e.message}` : e.message; }
    };
    const C = "contract C { message Add(k: int[1..3])  message Total(n: int[0..1000])  protocol { initial I  I ? Add -> W  W ! Total -> I } }", D = "contract D { message Ask  message Say  protocol { initial I  I ? Ask -> W  W ! Say -> I } }";
    const S = (has: string, more = ""): string => `type K = opaque\ntype Key = opaque\ntype Day = date 1d in @2027-01-01 .. @2027-01-10 zone +00:00\ntype H = timeline\n${C}\n${D}\n${more}\nservice S { ${has} }`;
    const X = (has = "", adds = "n = n + k", vars = "var n: int[0..1000] = 0"): string => `component X for S { ${vars}  ${has}  on cli?Add(k) { if n + k <= 3 { ${adds} } send cli!Total(n) } }`, TIMED = "provides cli: C  time { timer lag 10ms }";
    const J = (o = ""): string => `contract J { key m: K  message Job  message Ack  message Nack  queue 1  ${o}  protocol { initial R  R ? Job -> W  W ! Ack -> R  W ! Nack -> R } }\ncontract O { key m: K  message Put  queue 3  protocol { initial I  I ? Put -> I } }`;
    const jobs = (faults = "", max = " max 3", o = ""): string => S(`provides jobs: J${max}  requires out: O max 5  ${faults && `faults { ${faults} }`}`, J(o)), W = (sends = 1): string => `component X for S { on jobs[m]?Job { ${"send out[m]!Put  ".repeat(sends)}send jobs[m]!Ack } }`;
    const PER = (type: string): [string, string] => [S("provides cli: E", `contract E { key m: ${type}  message Add(k: int[1..3])  message Total(n: int[0..1000])  protocol { initial I  I ? Add -> W  W ! Total -> I } }`), X().replace("for S", `for S per m: ${type}`)];
    const both = "on cli?Add(k) { send cli!Total(n) }  on adm?Ask { send adm!Say }", pair = (has: string): [string, string] => [S(has), `component X for S { var n: int[0..1000] = 0  ${both} }`], timers = (has: string, k = "slow"): [string, string] => [S(TIMED), X(`${has}  ${has.split("  ").map((t) => `on ${t.slice(6)} { n = 0 }`).join("  ")}`, `n = n + k  start ${k} after 1s`)];
    const P1 = "property two: at_most 2 cli!Total", P2 = "property one: at_most 9 cli?Add", plain: [string, string] = [S("provides cli: C"), X()], props = (has: string): [string, string] => [S(`provides cli: C  ${has}`), X()], bounds = (text: string): [string, string] => [plain[0], text];
    const TABLE: [before: [string, string], after: [string, string], says: string | null][] = [
      [plain, [S("provides cli: C dedup"), X()], "The port cli has 'dedup', and had not"],
      [[S("provides cli: C dedup"), X()], plain, "The port cli had 'dedup', and has not any more"],
      [[jobs(), W()], [jobs("redeliver on jobs"), W()], "The port jobs has 'redeliver', and had not"],
      [[jobs("redeliver on jobs"), W()], [jobs(), W()], "The port jobs had 'redeliver', and has not any more"],
      [[jobs("redeliver on jobs, dead_letter 5 on jobs"), W()], [jobs("redeliver on jobs, dead_letter 2 on jobs"), W()], "The port jobs had 'dead_letter 5', and has 'dead_letter 2'"],
      [[jobs("redeliver on jobs"), W()], [jobs("redeliver on jobs, dead_letter 3 on jobs"), W()], "The port jobs has 'dead_letter 3', and had not"],
      [[jobs(), W()], [jobs("log on jobs"), W()], "The port jobs has 'log', and had not"],
      [[jobs(), W()], [jobs("log on out"), W()], "The port out has 'log', and had not"],
      [[jobs("log on jobs, log on out"), W()], [jobs("log on jobs"), W()], "The port out had 'log', and has not any more"],
      [[jobs("log on jobs"), W()], [jobs("redeliver on jobs"), W()], "The port jobs had 'log', and has not any more"],
      [[jobs(), W()], [jobs("", " max 2"), W()], "The port jobs had 'max 3', and has 'max 2'"],
      [[jobs(), W()], [jobs("", " max 3", "order none"), W()], "The port jobs has 'order none', and had not"],
      [PER("K"), plain, "The key of 'per' m is not there any more"],
      [plain, PER("K"), "The key of 'per' m is new"],
      [PER("K"), PER("Key"), "The key of 'per' m was 'opaque K', and is 'opaque Key'"],
      [pair("provides cli: C  provides adm: D"), pair("provides adm: D  provides cli: C"), "The ports cli and adm are in another order"],
      [plain, pair("provides adm: D  provides cli: C"), "The port adm is new"],
      [plain, [plain[0].replace("Add -> W  W ! Total", "Add -> V  V ! Total"), plain[1]], "The port cli had 'I ?Add -> W', and has 'I ?Add -> V'"],
      [timers("timer fast  timer slow"), timers("timer slow  timer fast"), "The timers fast and slow are in another order"],
      [timers("timer slow"), timers("timer fast  timer slow"), "The timer fast is new"],
      [timers("timer slow"), [S(TIMED.replace("10ms", "20ms")), timers("timer slow")[1]], "The timer lag was '10ms', and is '20ms'"],
      [props(`${P1}  ${P2}`), props(`${P2}  ${P1}`), "The properties two and one are in another order"],
      [props(P2), props(`${P1}  ${P2}`), "The property two is new"],
      [props(P1), props(P1.replace("2", "3")), "The property two was 'at_most 2 cli!Total', and is 'at_most 3 cli!Total'"],
      [props("goal a: reach cli?Add, cli!Total"), props("goal a: reach cli!Total"), "The goal a was 'cli?Add then cli!Total', and is 'cli!Total'"],
      [props("faults { loss 1 on cli }"), props("faults { loss 2 on cli }"), "The fault budget loss on cli was '1', and is '2'"],
      [props("external ok(k: int[1..3]): bool"), props("external pure ok(k: int[1..3]): bool"), "The external predicate ok is 'pure', and was not"],
      [plain, bounds(X("", "m = m + k", "var m: int[0..1000] = 0").replaceAll("n + k <=", "m + k <=").replace("Total(n)", "Total(m)")), "The variable n is not there any more, and m is new"],
      [plain, bounds(X("", "n = n + k", "var n: int[0..3] = 0")), "The variable n was 'int[0..1000]', and is 'int[0..3]'"],
      [plain, bounds(plain[1].replace("component X", "component Y")), "The component X is not there any more, and Y is new"],
      // (the state has the clock of each date that a handler reads, in their order, and each timeline that a variable has: a handler that reads that one changes no state)
      [[S(TIMED), X("", "n = n + k", "var n: int[0..1000] = 0  var d: Day")], [S(TIMED), X("", "n = n + k  d = now(Day)", "var n: int[0..1000] = 0  var d: Day")], "A handler uses 'now(Day)', or a timer at such a date, for the first time, so the state has a clock for it"],
      [[S(TIMED), X("", "n = n + k  d = now(Day)", "var n: int[0..1000] = 0  var d: Day")], [S(TIMED), X("", "n = n + k", "var n: int[0..1000] = 0  var d: Day")], "No handler uses 'now(Day)', or a timer at such a date, any more, and the state has a clock for it"],
      [[S(TIMED), X("", "n = n + k", "var n: int[0..1000] = 0  var h: H")], [S(TIMED), X("", "n = n + k  h = now(H)", "var n: int[0..1000] = 0  var h: H")], null],
      // the handlers: what one does, one that was not there, the value that a variable begins with, and one more send to a log (which the data of the port counts)
      [[pair("provides cli: C  provides adm: D")[0], X()], pair("provides cli: C  provides adm: D"), null],
      [plain, bounds(X("", "n = n + 1")), null],
      [plain, bounds(X("", "n = n + k", "var n: int[0..1000] = 2")), null],
      [[jobs("log on out"), W()], [jobs("log on out"), W(2)], null],
    ];
    for (const [i, [from, to, says]] of TABLE.entries()) for (const [what, by] of [["after an upgrade", before], ["on one version", w.code]] as const) {
      const its = fresh(), was = await built(...from), g = await built(...to), id = await steps(by, its, was), at = `row ${i}, ${what}`;
      if (says === null) { same(await steps(w.code, its, g, id), w.code.folder.programOf(g).id, `${at}: a program with other handlers, with replaces`); continue; }
      for (const [which, text] of [["one component", await steps(w.code, its, g, id)], ...(was.component.name === g.component.name ? [["several", await steps(w.code, its, g, id, was.component.name)] as const] : [])] as const) must(text.startsWith("runtime.store_other_program: ") && text.includes(`). ${says}: that state is none of this program's. `) && text.includes("(or, with serveFolder, another name in this one, where the logs stay), once the other has finished what it owes"), `${at}, a folder of ${which}: not '${says}' but ${text}`);
      if (i % 9 === 0) await w.refused(its, "runtime.store_other_program", { replaces: id }, g);
    }
    // two starts that do not see each other: the old program looks, the new one steps, and then the old one fences
    const at = fresh(), blind = async () => false, zero = await w.serve(at, {}, old), stored = (e: unknown) => [(e as { code?: unknown } | undefined)?.code, (e as { coded?: { values?: { stored?: unknown } } } | undefined)?.coded?.values?.stored];
    await add(zero.url, "e", "1"); await zero.idle(); await wait(50); await zero.close();
    const run = (h: Awaited<ReturnType<Code["folder"]["openFolder"]>>, g: Generated) => w.code.http.serveDurable(g, { store: h.store, generation: h.generation, peers: { cli: urlOf(peer) }, onNotice: () => {} });
    const B = await w.code.folder.openFolder(at, code, { replaces: s.stored as string }, blind), A = await w.code.folder.openFolder(at, old, {}, blind);
    A.store.look!();
    const b2 = await run(B, code);
    same(await add(b2.url, "e", "2"), got(2), "the new program");
    let e2: unknown;
    A.store.look = undefined;
    try { await (await run(A, old)).close(); } catch (x) { e2 = A.refusal(x); }
    A.abandon("refused"); await b2.close(); B.close();
    same(stored(e2), ["runtime.store_other_program", id], "an old program that looked before the new one's step, and fenced after it");
    await w.refused(at, "runtime.store_other_program", {}, old);
    same(await add((await w.serve(at, {}, code)).url, "e", "2"), got(2, true), "the new program again");
    // the program goes with the state: into a snapshot that no commit follows, and with a last commit that is damaged and may have been answered
    const snap = fresh(), c = await w.serve(snap, {}, old);
    await add(c.url, "e", "1"); await c.close();
    const e = new w.code.engine.Engine(new w.code.engine.RealFS(snap), { nonce: "n", program: w.code.folder.programOf(code) as never });
    same([e.fence(2), e.compact(), fs.existsSync(path.join(snap, "BASE-000002"))], ["ok", "ok", true], "a compaction by a run of another program that takes no step");
    e.mark(); e.close();
    const { scan, FT } = w.code.engine, commits = (d: string) => scan(fs.readFileSync(path.join(d, last(d)))).frames.filter((f) => f.type === FT.COMMIT);
    same(commits(snap).length, 0, "the commits after the snapshot");
    same((await w.refused(snap, "runtime.store_other_program", {}, code)).stored, s.stored, "a store whose log is a snapshot");
    const live = fresh(), torn = fresh();
    const c1 = await w.serve(live, {}, old); await add(c1.url, "e", "1"); await c1.idle(); await wait(50); await c1.close();
    const c2 = await w.serve(live, { replaces: s.stored }, code); await add(c2.url, "e", "2");
    fs.mkdirSync(torn);
    for (const x of fs.readdirSync(live)) if (!/^(tmp|LOCK)-/.test(x)) fs.copyFileSync(path.join(live, x), path.join(torn, x));
    const f = commits(torn)[0]!, bytes = fs.readFileSync(path.join(torn, last(torn))).subarray(0, f.end);
    bytes[f.end - 50] ^= 1;
    fs.writeFileSync(path.join(torn, last(torn)), bytes);
    same((await w.refused(torn, "runtime.store_other_program", {}, old)).stored, id, "a store whose last commit may have been the new program's");
    await (await w.serve(torn, {}, code)).close();
    same((await w.refused(torn, "runtime.store_other_program", {}, old)).stored, id, "the same, once the commit is in a side file");
    for (const x of fs.readdirSync(torn)) if (x.startsWith("tail-")) fs.rmSync(path.join(torn, x));
    await (await w.serve(torn, {}, old)).close();
    // a space in a text is of the program; the end of a line is not
    const of = (text: string) => w.code.folder.programOf({ ...old, component: { ...old.component, handlers: { h: { toString: () => text } } } } as unknown as Generated).id;
    must(of('x.send("a b")') !== of('x.send("ab")') && of("a;\r\nb") === of("a;\nb"), "two handlers that send other texts have one id, or one of two checkouts has two");
  },
  /** a damaged store is refused, and no start writes a segment to it */
  damaged: async (w) => {
    const dir = fresh(), a = await w.serve(dir);
    await add(a.url, "e", "1"); await add(a.url, "e", "2");
    await a.close();
    const file = path.join(dir, last(dir)), b = fs.readFileSync(file);
    b[b.indexOf("e", 300)] ^= 1; // (in a commit that others follow)
    fs.writeFileSync(file, b);
    const was = files(dir);
    for (let i = 0; i < 3; i++) must(String((await w.refused(dir, "runtime.store_damaged")).why).includes(path.basename(file)), "the damage is not placed");
    same(files(dir), was, "the folder after three starts");
    // a run that was killed says not where its log ended: one that ends within a frame is told, as a kill while it wrote leaves it too
    const cutOff = fresh(), k = await w.serve(cutOff);
    await add(k.url, "e", "1"); await k.idle(); await wait(50);
    await k.close({ stop: false });
    w.notices.length = 0;
    await (await w.serve(cutOff)).close({ stop: false });
    same(w.notices.filter((n) => n.includes("within a record")), [], "what is told of a log that is whole");
    const cutAt = path.join(cutOff, last(cutOff));
    fs.writeFileSync(cutAt, fs.readFileSync(cutAt).subarray(0, -1));
    await (await w.serve(cutOff)).close();
    same(w.notices.filter((n) => n.includes("within a record") && n.includes(path.basename(cutAt))).length, 1, "the notices of a log that ends within a frame");
    // a lock file that cannot be read: the store is sound, so nobody is sent to a copy. Without that one file it is served
    const locked = fresh(), l = await w.serve(locked);
    await add(l.url, "e", "1"); await l.close();
    fs.writeFileSync(path.join(locked, "LOCK-1"), "{");
    fs.rmSync(path.join(locked, "LOCK-1.released"));
    for (const what of ["{", "", "null", "12", "[]", "{}", '{"pid":0,"nonce":"y"}', '{"pid":-1,"nonce":"y"}', '{"pid":"7","nonce":"y"}', `{"pid":${process.pid}}`, `{"pid":${process.pid},"nonce":""}`, `{"pid":${process.pid},"nonce":"y","proc":3}`]) {
      fs.writeFileSync(path.join(locked, "LOCK-1"), what);
      let text = "";
      try { await w.serve(locked); } catch (e) { text = String((e as Error).message); }
      must(text.includes("delete LOCK-1") && !text.includes("copy"), `a lock file with ${what} gives ${text}`);
      await w.refused(locked, "runtime.store_damaged");
    }
    fs.rmSync(path.join(locked, "LOCK-1"));
    same(await add((await w.serve(locked)).url, "e", "1"), got(1, true), "the store without its lock file");
    // (the log is gone, and records of its runs are there; with none, it is as a first start that was killed: told, not refused)
    const gone = fresh(), away = (re: RegExp) => { for (const n of fs.readdirSync(gone)) if (re.test(n)) fs.rmSync(path.join(gone, n)); };
    await (await w.serve(gone)).close();
    away(/^log-/);
    const left = files(gone);
    await w.refused(gone, "runtime.store_damaged");
    same(files(gone), left, "the folder without its log, after a start");
    away(/^(STOP|RUN|LOCK)-/);
    w.notices.length = 0;
    await (await w.serve(gone)).close();
    must(w.notices.some((n) => n.includes("a new store is made")), "a store begun again is not told");
    // the newest file of the log cut after a clean stop, at the end of a frame too: its stop record says where it ended
    const { scan, FT } = w.code.engine, whole = fresh(), c = await w.serve(whole);
    await add(c.url, "e", "1"); await add(c.url, "e", "2"); await c.idle(); await wait(50);
    await c.close();
    const log = fs.readFileSync(path.join(whole, "log-000001.viz")), { frames } = scan(log), ends = frames.at(-1)!, stopped = frames.at(-2)!.end;
    same(ends.type, FT.CLOSE, "the last frame of a clean stop");
    for (const to of [log.length - 1, ends.start, stopped, stopped - 1, frames.at(-2)!.start, log.length >> 1, frames[0]!.end]) {
      const cut = fresh();
      fs.cpSync(whole, cut, { recursive: true });
      fs.writeFileSync(path.join(cut, "log-000001.viz"), log.subarray(0, to));
      if (to >= stopped) {
        w.notices.length = 0;
        same(await add((await w.serve(cut)).url, "e", "2"), got(2, true), `a log cut at ${to}, where no commit is lost`);
        same(w.notices.filter((n) => n.includes("within a record")), [], `what is told of a log cut at ${to}`);
      }
      else {
        const left = files(cut);
        must(String((await w.refused(cut, "runtime.store_damaged")).why).includes("STOP-1"), `a log cut at ${to}`);
        same(files(cut), left, "the folder after it");
        // (a stop record that is damaged, or of another store, says nothing: it refuses no store)
        const stop = path.join(cut, "STOP-1"), its = JSON.parse(fs.readFileSync(stop, "utf8"));
        fs.writeFileSync(stop, JSON.stringify({ ...its, end: { ...its.end, size: its.end.size + 1 } }));
        await (await w.serve(cut)).close();
      }
    }
  },
  /** Q12: an instance whose last commit is damaged takes no step until the operator has the side file away; the others go on */
  torn: async (w) => {
    const live = fresh(), a = await w.serve(live), dir = fresh();
    await add(a.url, "other", "1"); await add(a.url, "e", "1"); await a.idle(); await wait(50);
    const n = fs.statSync(path.join(live, last(live))).size;
    await add(a.url, "e", "2");
    fs.mkdirSync(dir); // (as a crash leaves it; on Windows the names of temporary files stay while one is open)
    for (const x of fs.readdirSync(live)) if (!x.startsWith("tmp-")) fs.copyFileSync(path.join(live, x), path.join(dir, x));
    const file = path.join(dir, last(dir)), { frames } = w.code.engine.scan(fs.readFileSync(file)), f = frames.find((x) => x.start >= n && x.type === w.code.engine.FT.COMMIT)!;
    const bytes = fs.readFileSync(file).subarray(0, f.end);
    bytes[f.end - 50] ^= 1;
    fs.writeFileSync(file, bytes);
    fs.rmSync(path.join(dir, "LOCK-1"));
    const told: string[] = [], b = await w.serve(dir, { onStoreBreach: (x: string, r: { failed: string[] }) => { told.push(x, ...r.failed); } });
    must(told[0] === "e" && /tail-1-\d+\.viz/.test(told[1] ?? ""), `the operator is told ${JSON.stringify(told)}`);
    same([(await add(b.url, "e", "3")).status, await add(b.url, "other", "2")], [500, got(2)], "a step on it, and on another");
    await b.close();
    for (const x of fs.readdirSync(dir)) if (x.startsWith("tail-")) fs.rmSync(path.join(dir, x));
    const c = await w.serve(dir);
    same(await add(c.url, "e", "3"), got(2), "once the file is away");
    await c.close();
    // (with a side file and no segment after its own, the newest file is gone, whatever else is)
    for (const x of fs.readdirSync(dir)) if (/^(RUN|STOP|LOCK)-|^log-00000[23]/.test(x)) fs.rmSync(path.join(dir, x));
    fs.writeFileSync(path.join(dir, `tail-1-${f.start}.viz`), bytes.subarray(f.start));
    must(String((await w.refused(dir, "runtime.store_damaged")).why).includes("side file"), "a side file whose next segment is gone");
    // the same with a stop record, which says where the log ended: a run whose disk failed, and a clean stop that was killed before its CLOSE frame.
    // The damaged frame is there, so that one instance is out and the others go on; a log that ends before its end is refused still
    for (const how of ["failed", "closed"]) {
      const at = fresh(), s = await w.serve(at), { scan, FT } = w.code.engine;
      await add(s.url, "other", "1"); await add(s.url, "e", "1"); await s.idle(); await wait(50);
      if (how === "closed") await s.close(); else await patched("writeSync", (real) => { let failed = false; return ((...a: unknown[]) => { if (failed) return (real as (...a: unknown[]) => number)(...a); failed = true; throw Object.assign(new Error("EIO: i/o error, write"), { code: "EIO", syscall: "write" }); }) as typeof fs.writeSync; }, async () => {
        await add(s.url, "e", "2").catch(() => null);
        await Promise.race([s.ended, wait(3000)]);
      });
      const name = path.join(at, last(at)), log = fs.readFileSync(name), end = scan(log).frames.filter((x) => x.type === FT.COMMIT).at(-1)!, x0 = end.x;
      must(fs.existsSync(path.join(at, "STOP-1")), `no stop record of a run that ${how}`);
      const hurt = Buffer.from(log.subarray(0, end.end));
      hurt[end.end - 50] ^= 1;
      const cut = fresh();
      fs.cpSync(at, cut, { recursive: true });
      fs.writeFileSync(path.join(cut, last(cut)), hurt.subarray(0, -1));
      await w.refused(cut, "runtime.store_damaged");
      fs.writeFileSync(name, hurt);
      const sound = x0 === "e" ? "other" : "e";
      for (const turn of ["first", "second"]) {
        const b = await w.serve(at, { onStoreBreach: () => {} });
        same([(await add(b.url, x0, "9")).status, (await add(b.url, sound, "1")).status], [500, 200], `${how}: a step on the damaged instance and on another, at the ${turn} start`);
        await b.close();
      }
      for (const n of fs.readdirSync(at)) if (n.startsWith("tail-")) fs.rmSync(path.join(at, n));
      const c = await w.serve(at);
      same((await add(c.url, x0, "9")).status, 200, `${how}: once the side file is away`);
      await c.close();
    }
  },
  /** 6.5: bytes behind a damaged frame were written once it was durable, so no kill leaves them: refused. Every folder that a kill leaves is served */
  behind: async (w) => {
    const dir = fresh(), s = await w.serve(dir), { scan, FT } = w.code.engine, name = "log-000001.viz", g = await program();
    // the premise, with several requests under way at once: nothing is appended to the log while what was appended before is not durable
    let open = 0, early = 0, writes = 0;
    const isLog = (fd: number) => fs.fstatSync(fd, { bigint: true }).ino === fs.statSync(path.join(dir, name), { bigint: true }).ino;
    await patched("fdatasyncSync", (real) => ((fd: number) => { real(fd); if (isLog(fd)) open = 0; }) as typeof fs.fdatasyncSync, () => patched("writeSync", (real) => ((fd: number, ...a: unknown[]) => {
      if (isLog(fd)) { writes++; early += open; open = 1; }
      return (real as (...a: unknown[]) => number)(fd, ...a);
    }) as typeof fs.writeSync, async () => { for (let i = 0; i < 3; i++) await Promise.all(["a", "b", "c", "d"].map((e) => add(s.url, e, `${i}`))); await s.idle(); }));
    same([writes > 12, early], [true, 0], "the appends to the log, and those made before the last one was durable");
    const log = fs.readFileSync(path.join(dir, name)), { frames } = scan(log), starts = frames.map((f, k) => (k ? frames[k - 1]!.end : 0));
    const says = (b: Buffer, more: Record<string, string> = {}) => saysOf(w, g, name, b, more);
    // a kill, or a loss of power, in the middle of an append: any of its sectors lost, or cut short anywhere
    let honest = 0;
    for (let k = 1; k < frames.length; k++) {
      const from = starts[k]!, to = frames[k]!.end, whole = log.subarray(0, to), cuts = [from + 1, (from + to) >> 1, to - 1], sectors: [number, number][] = [];
      for (let a = from; a < to; a = (Math.floor(a / 512) + 1) * 512) sectors.push([a, Math.min(to, (Math.floor(a / 512) + 1) * 512)]);
      const lost = [...sectors.map((x) => [x]), sectors, sectors.slice(1), sectors.slice(0, -1)].filter((x) => x.length).map((x) => { const b = Buffer.from(whole); for (const [a, z] of x) b.fill(0, a, z); return b; });
      for (const b of [...cuts.map((n) => whole.subarray(0, n)), ...lost]) {
        const r = await says(b);
        must(Array.isArray(r) && r[0] === "ok" && r[1] <= 1, `a kill in the append ${k} (${from} to ${to}) gives ${JSON.stringify(r)}`);
        honest++;
      }
    }
    must(honest > 100, `${honest} folders of killed runs`);
    // a commit damaged after it was durable: alone at the end, its instance is quarantined; with anything behind it, answered steps may be gone with it
    const commits = frames.filter((f) => f.type === FT.COMMIT), f = commits.at(-3)!, next = commits.at(-2)!, hurt = Buffer.from(log);
    hurt[f.end - 50] ^= 1;
    same(await says(hurt.subarray(0, f.end)), ["ok", 1], "the last commit, damaged");
    const zeros = Buffer.from(log), both = Buffer.from(hurt), headless = Buffer.from(hurt);
    zeros.fill(0, (f.start + f.end) >> 1);
    both[next.end - 50] ^= 1;
    headless.fill(0, starts[frames.indexOf(f)]!, f.end); headless[next.end - 50] ^= 1;
    for (const [what, b] of [["a part of the next append", hurt.subarray(0, (next.start + next.end) >> 1)], ["one byte", hurt.subarray(0, f.end + 1)], ["zeros to the end", zeros], ["another damaged commit", both.subarray(0, next.end)], ["another damaged commit, its own bytes all zero", headless.subarray(0, next.end)]] as const)
      same(await says(b), "runtime.store_damaged", `a damaged commit with ${what} behind it`);
    // Lemma MK in full: where the first header is lost, a mark is of a later append, whatever is left of its header; and none is where a filler ends (its own, cut)
    const { encodeFrame, placed, laterAppend } = w.code.engine, one = encodeFrame(FT.COMMIT, "b", 1), none = Buffer.alloc(710), marks: [number, number][] = [], own: string[] = [];
    for (let n = 1; n < one.length; n++) marks.push([n, laterAppend(Buffer.concat([none, one.subarray(0, n)]), 512)]);
    same(marks.filter(([n, r]) => r !== (n < 5 ? -1 : 710)), [], "a later append behind zeros, by how much of it is there");
    for (const room of [5, 30, 58]) for (const zero of [false, true]) { const p = placed(512 - room, one); if (zero) p.fill(0, 0, room); for (let n = 1; n < p.length; n++) if (laterAppend(p.subarray(0, n), 512 - room) !== -1) own.push(`${n} bytes after ${room}${zero ? " zeros" : ""}`); }
    same(own, [], "a first append, cut, that is taken for a later one");
    const roomy = Buffer.concat([Buffer.alloc(100), one]);
    same([20, 58].map((n) => laterAppend(roomy.subarray(0, 100 + n), 412)), [100, 100], "a header, cut within its hash, behind zeros that it had room in");
    // (the whole folder: the last commit all zeros, and five bytes of the next)
    const gone = Buffer.from(log.subarray(0, f.end + 5));
    gone.fill(0, starts[frames.indexOf(f)]!, f.end); gone.write("VIZ1\u0002", f.end, "latin1");
    same(await says(gone), "runtime.store_damaged", "a commit all zeros, and five bytes of the next");
    // (a stop record that says that nothing answered is behind: the end of a clean stop that was cut)
    await s.close();
    const all = fs.readFileSync(path.join(dir, name)), last0 = scan(all).frames.filter((x) => x.type === FT.COMMIT).at(-1)!, end = Buffer.from(all.subarray(0, last0.end + 9));
    end[last0.end - 50] ^= 1;
    same(await says(end, { "STOP-1": fs.readFileSync(path.join(dir, "STOP-1"), "utf8") }), ["ok", 1], "the last commit damaged, and a cut CLOSE frame");
    const closed = Buffer.from(all);
    closed[last0.end - 50] ^= 1;
    same(await says(closed, { "STOP-1": fs.readFileSync(path.join(dir, "STOP-1"), "utf8") }), "runtime.store_damaged", "the last commit damaged, and a whole CLOSE frame");
  },
  /** a client names the instances and its messages: no error that a host is thrown has a control character of them (a command prints it), and `values` has the name as it is */
  said: async (w) => {
    const odd = "a\u001b[2J\u009b1m\u202e\nviz: fake", raw = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u, dir = fresh(), hurt = fresh(), g = await program(), s = await w.serve(dir), e = encodeURIComponent(odd);
    const thrown = async (what: string, f: () => unknown): Promise<Error & { coded?: { values?: Record<string, unknown> } }> => {
      let x: unknown;
      try { await f(); } catch (y) { x = y; }
      must(x instanceof Error, `${what} throws nothing`);
      // (and in a report, which is escaped as a whole, it is escaped once: alone, among others, and in the error of a step)
      const K = await import(w.code.at("hooks.ts")) as typeof import("../src/runtime/hooks.js"), { SeveralErrors } = await import(w.code.at("errors.ts")) as typeof import("../src/runtime/errors.js"), { StepError } = await import(w.code.at("index.ts")) as typeof import("../src/runtime/index.js");
      for (const [how, y] of [["", x], [" among others", new SeveralErrors([x, new Error(odd)])], [" in a StepError", new StepError(["b"], x)], [" of a hook", new K.HookError("onOwed", ["e"], x)]] as const) {
        const line = K.plain(`viz runtime: ${odd}: ${K.say(y)}`);
        must(line.split("written as in a JSON").length === 2 && !line.includes("\\\\u001b"), `${what}${how}: a line with it is ${JSON.stringify(line)}`);
      }
      must(!raw.test(x.message) && x.message.includes("a\\u001b[2J\\u009b1m\\u202e\\u000aviz: fake"), `${what} says ${JSON.stringify(x.message)}`);
      return x;
    };
    same(await add(s.url, e, "1"), got(1), "an instance with an odd name");
    await s.idle();
    await thrown("settleUnit", () => s.runtime.settleUnit(odd, { unit: "none", as: "taken", reason: "r", log: () => {} }));
    // (an error of the disk, whose text a host reads as one of a store's)
    await thrown("an error of the disk at a start", () => patched("mkdirSync", () => (() => { throw Object.assign(new Error(`EIO: i/o error, ${odd}`), { code: "EIO", syscall: "mkdir" }); }) as never, () => w.serve(path.join(fresh(), "new"), { create: true })));
    // quarantined at the start: its last commit is damaged
    const name = "log-000001.viz", log = fs.readFileSync(path.join(dir, name)), f = w.code.engine.scan(log).frames.filter((x) => x.type === w.code.engine.FT.COMMIT).at(-1)!, b = Buffer.from(log.subarray(0, f.end));
    b[f.end - 50] ^= 1;
    fs.mkdirSync(hurt); fs.writeFileSync(path.join(hurt, "RUN-1"), ""); fs.writeFileSync(path.join(hurt, name), b);
    const q = await w.serve(hurt);
    await thrown("a tick of a quarantined instance", () => q.runtime.tick(odd));
    const D = await import(w.code.at("durable/index.ts")) as typeof import("../src/runtime/durable/index.js"), R = await import(w.code.at("index.ts")) as typeof import("../src/runtime/index.js"), M = await import(w.code.at("store/memory.ts")) as typeof import("../src/runtime/store/memory.js");
    for (const [what, x] of [["IdReuse", () => new D.IdReuse("e", "p", odd)], ["ReceivedBefore", () => new D.ReceivedBefore(odd, "p", "i")], ["StaleGeneration", () => new D.StaleGeneration(odd, "s", 1, 2)], ["OverCapacity", () => new D.OverCapacity(odd, "p", 2, 1)], ["RunStopped", () => new D.RunStopped(`a commit on '${odd}'`)],
      ["StoreBreach", () => new D.StoreBreach(odd, { verdict: "breach", failed: ["K1"] } as never)], ["StepError", () => new R.StepError([`a breach of '${odd}'`])], ["StepError, of a text that was thrown", () => new R.StepError([], odd)]] as [string, () => Error][]) await thrown(what, () => { throw x(); });
    same((await thrown("CallersUnnamed", () => { throw new D.CallersUnnamed(odd, 1); })).coded?.values?.entity, odd, "the name in the values of a coded error");
    // in process: a message that the port has not, an entry within an entry, and the runs that ended
    const rt = new R.Runtime(g, { onBreach: () => {}, output: (m: { entity: string }) => { again = () => rt.tick(m.entity); } } as never);
    let again: (() => unknown) | undefined;
    rt.receive("first", "cli", "Add", [1], { id: "1" });
    must(again, "no message was sent");
    same((await thrown("a second name of a key", () => { throw new R.InstanceKeyTaken(rt, odd, "#k"); })).coded?.values?.entity, odd, "the name in the values of InstanceKeyTaken");
    await thrown("a message that the port has not", () => rt.receive("first", "cli", odd, [1], { id: "2" }));
    const store = new M.MemoryStore(), rec = { kind: "commit", v: 1, c: "n.1" };
    store.insert(odd, rec as never);
    await thrown("a record that is there", () => store.insert(odd, rec as never));
    // (a value that a client sent, shown as JSON shows it: a key that a map has not, a sender)
    const { shownValue } = await import(w.code.at("../lang/ordered.ts")) as typeof import("../src/lang/ordered.js");
    must(!raw.test(shownValue(odd)) && JSON.parse(shownValue(odd)) === odd, `a value is shown as ${shownValue(odd)}`);
    for (const [what, f] of [["a port that is not", () => rt.receive("first", odd, "Add", [1], { id: "2" })], ["a read that the port has not", () => rt.read("first", "cli", odd)], ["the arguments of such a read", () => rt.readArguments("cli", odd, [])]] as [string, () => unknown][])
      must(await thrown(what, f) instanceof R.BadMessage, what);
    // (the table of the wire says the same as the runtime of a date that is none, with nothing for the constructor to escape; and of a name that a request gives)
    const W = await import(w.code.at("wire.ts")) as typeof import("../src/runtime/wire.js"), { parseUnit, parseLocal } = await import(w.code.at("../lang/dates.ts")) as typeof import("../src/lang/dates.js");
    for (const [what, x] of [["parseLocal", parseLocal(odd)], ["parseUnit", parseUnit(odd, {} as never, "d")]] as const) must(typeof x === "string" && !raw.test(x) && x.includes(JSON.stringify("a\u001b[2J").slice(0, -1)), `${what} says ${JSON.stringify(x)}`);
    await thrown("a field that the message has not", () => W.valuesOf("Add", [], { [odd]: 1 }));
    await thrown("a parameter that the read has not", () => W.argumentsOf("Total", [], `${e}=1`));
    // every other one, by the source: in the text of an error, what is neither escaped nor of a class whose constructor escapes its text is one of these, which no client chooses
    const from = path.dirname(fileURLToPath(w.code.at("index.ts"))), bare: string[] = [];
    for (const n of (fs.readdirSync(from, { recursive: true }) as string[]).map((x) => x.replaceAll("\\", "/")).filter((x) => x.endsWith(".ts"))) {
      const its = ts.createSourceFile(n, fs.readFileSync(path.join(from, n), "utf8"), ts.ScriptTarget.Latest, true);
      const go = (x: ts.Node, inside: boolean): void => {
        const of = ts.isNewExpression(x) || ts.isCallExpression(x) ? x.expression.getText() : "";
        if (/^(plain|quoted|shownValue)$/.test(of) || (ts.isNewExpression(x) && ESCAPES.has(of))) return;
        const text = ts.isTemplateSpan(x) ? (x as ts.TemplateSpan).expression.getText() : "";
        if (inside && text && !text.includes("`") && !UNCHOSEN[n]?.includes(text)) bare.push(`${n}:${its.getLineAndCharacterOfPosition(x.getStart()).line + 1}: ${text}`);
        ts.forEachChild(x, (c) => go(c, inside || of === "super" || (ts.isNewExpression(x) && /(Error|Err|Rules|Back|Quarantined)$/.test(of))));
      };
      go(its, false);
    }
    same(bare, [], "the errors with a name as it is");
  },
  /** the format of the files: what a later version of vizlang wrote is told as that, whatever its files are after their first four bytes, and nothing is written there */
  format: async (w) => {
    const E = w.code.engine, whole = fresh(), a = await w.serve(whole);
    for (let i = 0; i < 3; i++) await add(a.url, "e", `${i}`);
    await a.idle();
    const killed = fresh(), every = (d: string) => Object.fromEntries(fs.readdirSync(d).sort().map((n) => [n, fs.readFileSync(path.join(d, n)).toString("base64")]));
    fs.cpSync(whole, killed, { recursive: true, filter: (f) => !/[\\/](LOCK|tmp)-[^\\/]*$/.test(f) });
    const log = fs.readFileSync(path.join(killed, "log-000001.viz"));
    same(log.subarray(0, 4).toString("latin1"), "VIZ1", "how a log begins");
    const later = Buffer.concat([Buffer.from("VIZ2"), Buffer.from([0, 255, 10]), Buffer.from("another form altogether")]);
    /** the start on the folder of the killed run with these files written into it (null: deleted) */
    const start = async (what: string, want: string, more: Record<string, Buffer | null>): Promise<Record<string, unknown>> => {
      const d = fresh();
      fs.cpSync(killed, d, { recursive: true });
      for (const [n, b] of Object.entries(more)) if (b) fs.writeFileSync(path.join(d, n), b); else fs.rmSync(path.join(d, n));
      // (and what a run that ended left there, which a start on a store of its own takes away)
      for (const n of ["LOCK-1", "LOCK-1.released", "tmp-1-n-x"]) if (!more[n]) fs.writeFileSync(path.join(d, n), n === "LOCK-1" ? '{"pid":1,"nonce":"n","start":0}' : "");
      const was = every(d);
      let v: Record<string, unknown>;
      try { v = await w.refused(d, want); } catch (e) { throw e instanceof Fail ? new Fail(`${what}: ${e.message}`) : e; }
      if (want === "runtime.store_format") same(every(d), was, `the folder, its lock files too, of ${what}`);
      return v;
    };
    // a later version that went on from this one's store, killed or stopped; one whose store is its own; one that wrote it anew
    for (const [what, more] of [["a later run after this one's", { "log-000002.viz": later }], ["the first log", { "log-000001.viz": later }], ["a snapshot, and the log after it", { "log-000001.viz": null, "BASE-000001": later, "log-000002.viz": later }], ["a snapshot alone", { "log-000001.viz": null, "BASE-000001": later }],
      ["a lock that this version cannot read", { "log-000002.viz": later, "LOCK-2": Buffer.from("another form") }]] as [string, Record<string, Buffer | null>][]) {
      const v = await start(what, "runtime.store_format", more);
      same([v.stored, v.known], ["2", "1"], `the formats of ${what}`);
    }
    const old = Buffer.concat([Buffer.from("VIZF"), log.subarray(4, log.indexOf(".") + 1)]);
    same((await start("a form that was never published", "runtime.store_format", { "log-000001.viz": Buffer.concat([old, Buffer.from(crypto.createHash("sha256").update(old).digest("base64url")), log.subarray(old.length + 43)]) })).stored, "F", "its format");
    same((await start("a later record of the program", "runtime.store_format", { "log-000001.viz": E.encodeFrame(E.FT.SEG, "", { g: 1, nonce: "n", store: "s", program: { format: 2 } }) })).stored, "1.2", "its format");
    // damage of the number is damage, and so is anything else at the start
    for (const [i, c] of [[3, "2"], [3, "0"], [3, "z"], [3, "\u0000"], [0, "W"]] as const) { const b = Buffer.from(log); b[i] = c.charCodeAt(0); await start(`the byte ${i} damaged`, "runtime.store_damaged", { "log-000001.viz": b }); }
    let text = "";
    fs.writeFileSync(path.join(killed, "log-000002.viz"), later);
    try { await w.serve(killed); } catch (e) { text = (e as Error).message; }
    must(/a later version/.test(text) && /no file of it was changed/.test(text) && !/damaged|can be served/.test(text) && /older copy/.test(text), `what is said of a later format: ${text}`);
    // the engine alone says so too, and a run of this version that a later one takes the folder from ends, and writes nothing to its file
    let kind: unknown;
    try { new E.Engine(new E.RealFS(killed), { nonce: "n" }).fence(9); } catch (e) { kind = (e as { kind?: unknown }).kind; }
    same([kind, fs.readdirSync(killed).filter((n) => /^(log|tmp)-/.test(n))], ["format", ["log-000001.viz", "log-000002.viz"]], "the engine's fence");
    fs.writeFileSync(path.join(whole, "log-000002.viz"), later);
    const r = await add(a.url, "e", "9").catch(() => null); // (the run ends, and its server with it)
    must(r?.status !== 200, "a step is answered once a later version has the folder");
    const how = await a.ended;
    same([how.why, (how.error as { code?: string } | undefined)?.code, how.error?.message, fs.readFileSync(path.join(whole, "log-000002.viz")).equals(later)], ["fenced", "runtime.store_taken", "a later version of vizlang has the folder", true], "the run of this version");
  },
  /** a run of this version that is held still while a later one takes the folder leaves names there: they are no harm to the later one (durable-proof.md 6.3) */
  heldover: async (w) => {
    // the later version: this one, whose files say 2
    const from = path.dirname(fileURLToPath(w.code.at("index.ts"))), root = path.join(tmp, `later-${++copies}`), code = path.join(root, "store"), E = w.code.engine;
    // (the store, and the rules of a log, of which it asks one)
    for (const d of ["store", "log"]) fs.cpSync(path.join(from, d), path.join(root, d), { recursive: true });
    const its = path.join(code, "engine", "frame.ts"), text = fs.readFileSync(its, "utf8");
    must(text.split('FORMAT = "1"').length === 2, "the number of the format");
    fs.writeFileSync(its, text.replace('FORMAT = "1"', 'FORMAT = "2"'));
    const L = await import(pathToFileURL(path.join(code, "engine", "index.ts")).href) as typeof E;
    const put = (e: InstanceType<typeof E.Engine>, v: number, want = "ok") => { same(e.commit("a", v, e.generation(), { state: { v: v + 1, c: `n.${v + 1}`, payload: v }, commit: { kind: "commit", v: v + 1, c: `n.${v + 1}`, gen: e.generation(), step: "timer", input: null, response: null, trace: null, hprev: null, hstate: "h" }, outbox: [], del: [] } as never), want, "a commit"); };
    // a store of the later version, two runs and a compaction on: BASE-3 and log-4, or, before the compaction, no snapshot
    const theirs = fresh(); fs.mkdirSync(theirs);
    for (const g of [1, 2, 3]) { const e = new L.Engine(new L.RealFS(theirs), { nonce: `l${g}` }); same(e.fence(g), "ok", "a fence"); put(e, g - 1); if (g === 3) { same(e.compact(), "ok", "a compaction"); put(e, 3); } else e.close(); }
    const files = fs.readdirSync(theirs).filter((n) => !n.startsWith("tmp-")).sort(); // (its last segment has a second name while it runs)
    same(files, ["BASE-000003", "log-000004.viz"], "the later version's files");
    for (const at of ["log-000002.viz", "RUN-2", "BASE-000002"]) {
      const dir = fresh(); fs.mkdirSync(dir);
      const one = new E.Engine(new E.RealFS(dir), { nonce: "one" }); one.fence(1); put(one, 0); one.close();
      const real = new E.RealFS(dir);
      let taken = 0;
      const take = (name: string) => { if (name !== at || taken++) return; for (const n of fs.readdirSync(dir)) if (/^(log|BASE|RUN|STOP)-/.test(n)) fs.rmSync(path.join(dir, n)); for (const n of files) fs.copyFileSync(path.join(theirs, n), path.join(dir, n)); };
      const two = new E.Engine(Object.assign(Object.create(real) as typeof real, { create: (n: string, b: Uint8Array) => { take(n); real.create(n, b); }, link: (a: string, b: string) => { take(b); real.link(a, b); } }), { nonce: "two" });
      try { if (two.fence(2) === "ok") { two.mark(); put(two, 1, taken ? "fenced" : "ok"); if (!taken) { two.compact(); put(two, 2, "fenced"); } } } catch (e) { must((e as { kind?: unknown }).kind === "format", `held at ${at}: ${String(e)}`); }
      same(taken, 1, `the run is held at ${at}`);
      try { two.stop(2, { why: "fenced" }); } catch { /* (the run is over) */ }
      const left = fs.readdirSync(dir).filter((n) => !files.includes(n));
      must(left.includes(at), `what the run left when held at ${at}: ${left.join(" ")}`);
      for (const n of files) must(fs.readFileSync(path.join(dir, n)).equals(fs.readFileSync(path.join(theirs, n))), `${n} is changed by a run held at ${at}`);
      // this version still tells the folder; the later one goes on from its own state, with what is left there
      let kind: unknown;
      try { new E.Engine(new E.RealFS(dir), { nonce: "x" }).recorded(); } catch (e) { kind = (e as { kind?: unknown }).kind; }
      same(kind, "format", `a start of this version, ${left.join(" ")} left`);
      const next = new L.Engine(new L.RealFS(dir), { nonce: "l4" });
      same([next.lost(), next.last(), next.fence(4), next.version("a")], [null, 3, "ok", 4], `the later version's next run, ${left.join(" ")} left`);
      put(next, 4);
      same(next.compact(), "ok", "its compaction");
      next.close();
    }
  },
  /** no store is made unless the host says so: a folder that is missing, or that holds none, is refused, and stays as it is; with `create` it begins there, and nowhere else */
  first: async (w) => {
    const none = fresh(), g = await program(), start = async (folder: unknown, o: Record<string, unknown> = {}, bare = false) => {
      try { const s = await w.serve(folder as string, { create: undefined, ...o }); await s.close(); return "serves"; } catch (e) { return bare ? e : (e as { code?: string }).code ?? String(e); }
    };
    const every = (d: string) => (fs.existsSync(d) ? fs.readdirSync(d).sort().map((n) => [n, fs.statSync(path.join(d, n)).isFile() ? fs.readFileSync(path.join(d, n)).toString("base64") : ""]) : null);
    const both = async (what: string, d: string, without: string, by: string, o: Record<string, unknown> = {}) => {
      const was = every(d);
      for (const create of [undefined, false]) { same(await start(d, { ...o, create }), without, `${what}, create: ${create}`); if (without === "runtime.store_missing") same(every(d), was, `${what}, after a start with create: ${create}`); }
      same(await start(d, { ...o, create: true }), by, `${what}, with create`);
    };
    // a folder that is not there, its parent neither; an empty one; and what a new disk or an editor leaves
    const e = await start(none, {}, true) as Error & { coded: { values: unknown } };
    same([e.coded.values, fs.existsSync(none)], [{ folder: none }, false], "what the refusal of a missing folder names, and makes");
    for (const x of [JSON.stringify(none), "does not exist", "not mounted", "path may be wrong", "create: true", "first start"]) must(e.message.includes(x), `the refusal of a missing folder does not say '${x}': ${e.message}`);
    await both("a folder that is not there", none, "runtime.store_missing", "serves");
    await both("a store", none, "serves", "serves");
    const deep = path.join(fresh(), "data");
    await both("a folder whose parent is not there", deep, "runtime.store_missing", "runtime.store_unusable");
    same(fs.existsSync(path.dirname(deep)), false, "the parent, after them");
    const folder = (names: Record<string, string>): string => { const d = fresh(); fs.mkdirSync(d); for (const [n, text] of Object.entries(names)) fs.writeFileSync(path.join(d, n), text); return d; };
    await both("an empty folder", folder({}), "runtime.store_missing", "serves");
    const disk = folder({ ".keep": "" });
    fs.mkdirSync(path.join(disk, "lost+found"));
    await both("a new disk", disk, "runtime.store_missing", "serves");
    // the root of a volume: the system refuses to make it with an error of its own (EPERM, on Windows), whether a store is there or not; and it has folders there
    const root = folder({ ".keep": "" }), denied = async (d: string, how: (made: typeof fs.mkdirSync) => void = () => {}): Promise<unknown> => patched("mkdirSync", (real) => (() => { how(real); throw Object.assign(new Error("EPERM: operation not permitted, mkdir"), { code: "EPERM", syscall: "mkdir" }); }) as unknown as typeof fs.mkdirSync, () => start(d, { create: true }));
    for (const n of ["System Volume Information", "$RECYCLE.BIN"]) fs.mkdirSync(path.join(root, n));
    same(await start(root), "runtime.store_missing", "the root of a volume, without create");
    for (const what of ["no store", "a store"]) same(await denied(root), "serves", `the root of a volume, with ${what}`);
    same(await start(root), "serves", "the root of a volume, its store without create");
    const no = fresh();
    same([await denied(no), fs.existsSync(no)], ["runtime.store_unusable", false], "a folder that cannot be made");
    // another start makes the folder between the look and the making: it is there, by whatever error (EEXIST is the system's own)
    const by = fresh(), by2 = fresh();
    same(await denied(by, (real) => { real(by); }), "serves", "a folder that another start has made, and EPERM");
    let made1 = 0;
    same([await patched("mkdirSync", (real) => ((d: string) => { made1++; real(d); real(d); }) as typeof fs.mkdirSync, () => start(by2, { create: true })), made1], ["serves", 1], "a folder that another start has made, and EEXIST");
    // (as the system spells them, and only where they are folders)
    const spelt = folder({}), text = folder({ "$RECYCLE.BIN": "" });
    for (const n of ["$Recycle.Bin", "SYSTEM VOLUME INFORMATION"]) fs.mkdirSync(path.join(spelt, n));
    same([await start(spelt), await start(text), await start(text, { create: true })], ["runtime.store_missing", "runtime.store_unusable", "runtime.store_unusable"], "the folders of the system in another case, and a file of such a name");
    // what a first start leaves that ended before it had its store; and one that lives, and has none yet
    const dead = spawnSync(process.execPath, ["-e", ""]).pid, lock = JSON.stringify({ pid: dead, nonce: "n", start: 1 });
    for (const names of [{ "tmp-0-n-0-a": "viz" }, { "LOCK-1.n.tmp": lock }, { "LOCK-1": lock, "tmp-1-n-log-000001.viz": "VI" }, { "LOCK-3": lock, "LOCK-3.released": "" }] as Record<string, string>[]) {
      const d = folder(names);
      if (names["LOCK-1"] ?? names["LOCK-3"]) must(/lock file/.test((await start(d, {}, true) as Error).message), "a folder with a lock file and no store is told as any");
      await both(`the remains ${Object.keys(names).join(" ")}`, d, "runtime.store_missing", "serves");
    }
    const live = fresh(), one = await w.code.folder.openFolder(live, g, { create: true });
    try { await both("a first start that lives, and has no store yet", live, "runtime.store_in_use", "runtime.store_in_use"); } finally { one.close(); }
    await both("the same, once it has ended without one", live, "runtime.store_missing", "serves");
    // the more exact refusal, with and without `create`: files of others, a file, a lock that nobody can read, a store without its log, damage, another format, another program
    const file = fresh(), its = fresh(), a = await w.serve(its);
    fs.writeFileSync(file, "x");
    await add(a.url, "e", "1"); await a.idle(); await wait(50); await a.close();
    const log = fs.readFileSync(path.join(its, "log-000001.viz")), cut = Buffer.from(log);
    cut[300] ^= 1;
    for (const [what, d, code] of [["files of others", folder({ "notes.txt": "x" }), "unusable"], ["files of others beside what a first start leaves", folder({ "notes.txt": "x", "LOCK-1": lock }), "unusable"], ["a file", file, "unusable"], ["a lock that cannot be read, and no store", folder({ "LOCK-1": "{" }), "damaged"],
      ["the mark of a run, and no log", folder({ "RUN-1": "" }), "damaged"], ["a stop record, and no log", folder({ "STOP-1": "{}" }), "damaged"], ["a side file, and no log", folder({ "tail-1-9.viz": "x" }), "damaged"], ["damage", folder({ "RUN-1": "", "log-000001.viz": cut.toString("latin1") }), "damaged"], ["another format", folder({ "log-000001.viz": "VIZ2 and more" }), "format"]] as const)
      if (what === "damage") { fs.writeFileSync(path.join(d, "log-000001.viz"), cut); await both(what, d, `runtime.store_${code}`, `runtime.store_${code}`); } else if (what === "a file") for (const create of [undefined, true]) same(await start(d, { create }), "runtime.store_unusable", what); else await both(what, d, `runtime.store_${code}`, `runtime.store_${code}`);
    for (const create of [undefined, true]) same((await w.refused(its, "runtime.store_other_program", { create }, await program({ name: "Other" }))).component, "Count", "another program");
    // a store that is there is the one that is opened, whatever `create` says, and nothing is told of a new one
    w.notices.length = 0;
    for (const create of [true, false, undefined]) { const s = await w.serve(its, { create }); same(await add(s.url, "e", "1"), got(1, true), `an answered step, create: ${create}`); await s.close(); }
    same(w.notices.filter((n) => n.includes("new store")), [], "what is told of a store that is there");
    // the files gone between the look and the lock, or between the lock and the fence: no second store is begun, with `create` either; nor in another folder that has come to its path
    const away = (d: string) => { for (const n of fs.readdirSync(d)) if (!n.startsWith("LOCK-")) fs.rmSync(path.join(d, n)); };
    for (const create of [undefined, true]) {
      const d = fresh();
      fs.cpSync(its, d, { recursive: true });
      let once = 0;
      const got = await patched("linkSync", (real) => ((f: string, to: string) => { if (/^LOCK-\d+$/.test(path.basename(to)) && !once++) away(d); real(f, to); }) as typeof fs.linkSync, () => start(d, { create }));
      same([once, got, holds(d)], [1, "runtime.store_missing", false], `the files gone before the lock, create: ${create}`);
      const l = fresh();
      fs.cpSync(its, l, { recursive: true });
      const h = await w.code.folder.openFolder(l, g, { create });
      h.store.look!();
      away(l);
      let x: unknown;
      try { h.store.fence(h.generation); } catch (y) { x = h.refusal(y); }
      h.abandon("the start failed");
      same([(x as { code?: unknown } | undefined)?.code, holds(l)], ["runtime.store_missing", false], `the files gone before the fence, create: ${create}`);
      const m = fresh();
      fs.cpSync(its, m, { recursive: true });
      const moves = async () => { let n = 0; return patched("linkSync", (real) => ((f: string, to: string) => { if (/^LOCK-\d+$/.test(path.basename(to)) && !n++) { fs.renameSync(m, `${m}-moved`); fs.mkdirSync(m); } real(f, to); }) as typeof fs.linkSync, () => start(m, { create })); };
      // (on Linux the names are looked up in the folder that is held, so the lock is made there; the start ends all the same)
      same([await moves(), fs.readdirSync(m)], ["runtime.store_moved", []], `another folder at the path, create: ${create}`);
    }
    // two first starts at once make one store
    const two = fresh(), at = await Promise.allSettled([w.serve(two, { create: true }), w.serve(two, { create: true })]);
    same([at.filter((x) => x.status === "fulfilled").length, fs.readdirSync(two).filter((n) => n.startsWith("log-")).length], [1, 1], "two first starts at once");
    // what is not of the form is refused by a text, before anything is made
    const made = fresh(), H = await import(w.code.at("http.ts")) as { serveDurable(g: unknown, o?: unknown): Promise<unknown> }, S = await import(w.code.at("store/memory.ts")) as { MemoryStore: new () => unknown };
    for (const [o, says] of [[undefined, "folder"], [null, "folder"], [{ peers: {} }, "folder"], [{ folder: "", peers: {} }, "folder"], [{ folder: made, create: "yes" }, "create"], [{ folder: made, create: 1 }, "create"], [{ folder: made, create: null }, "create"], [{ store: new S.MemoryStore(), generation: 1, peers: {} }, "'store'"],
      [{ generation: 1, peers: {} }, "'generation'"], [{ folder: made, create: true, store: new S.MemoryStore(), peers: {} }, "'store'"], [{ folder: made, create: true, generation: 2, peers: {} }, "'generation'"]] as [unknown, string][]) {
      let x: unknown;
      try { await ((await H.serveDurable(g, o)) as { close(): Promise<void> }).close(); } catch (y) { x = y; }
      must(x instanceof TypeError && x.message.includes(says) && x.message.includes("folder") === (says !== "create"), `${JSON.stringify(o)} gives ${String(x)}`);
    }
    same(fs.existsSync(made), false, "the folder, after options that are not of the form");
  },
  /** folders that can hold no store */
  unusable: async (w) => {
    const file = fresh(), other = fresh(), later = fresh();
    fs.writeFileSync(file, "x");
    await w.refused(file, "runtime.store_unusable");
    await w.refused(path.join(fresh(), "deeper"), "runtime.store_unusable");
    fs.mkdirSync(other); fs.writeFileSync(path.join(other, ".keep"), ""); fs.writeFileSync(path.join(other, "notes.txt"), "");
    await w.refused(other, "runtime.store_unusable");
    same(fs.readdirSync(other).sort(), [".keep", "notes.txt"], "a folder of other files");
    fs.rmSync(path.join(other, "notes.txt"));
    await (await w.serve(other)).close();
    fs.mkdirSync(later); fs.writeFileSync(path.join(later, "log-000001.viz"), w.code.engine.encodeFrame(w.code.engine.FT.SEG, "", { g: 1, nonce: "n", store: "s" }));
    await w.refused(later, "runtime.store_unusable");
    for (const o of [{ folder: "" }, { folder: 3 }, { store: {} }, { generation: 1 }, { replaces: 1 }]) {
      let e: unknown;
      try { await w.serve(fresh(), o); } catch (x) { e = x; }
      must(e instanceof TypeError, `${JSON.stringify(o)} gives ${String(e)}`);
    }
    // (a run that fences meanwhile deletes the files of the trial: on Windows such a name gives EPERM until it is gone, which says nothing of the folder)
    for (const name of ["openSync", "linkSync"] as const) {
      let once = 0;
      await patched(name, (real) => ((f: string, ...rest: unknown[]) => {
        if (path.basename(f).startsWith("tmp-0-") && rest[0] !== "wx" && !once++) throw Object.assign(new Error(`EPERM: operation not permitted, '${path.basename(f)}'`), { code: "EPERM", syscall: "open" });
        return (real as unknown as (...a: unknown[]) => unknown)(f, ...rest);
      }) as never, async () => { await (await w.serve(fresh())).close(); });
      same(once > 0, true, `a trial whose ${name} is refused once`);
    }
    // a file system that lacks what the store needs
    const real = () => { const d = fresh(); fs.mkdirSync(d); return new w.code.engine.RealFS(d); };
    same(w.code.folder.probe(real(), "p"), null, "this file system");
    for (const [what, over] of [["no hard link", { link() { throw Object.assign(new Error("x"), { code: "EPERM" }); } }], ["a name that is taken", { link() { /* made */ } }], ["its last name", { fstat: () => ({ size: 3, nlink: 1 }) }]] as const) {
      const fsys = real(), its = Object.assign(Object.create(fsys) as typeof fsys, over);
      if (what === "a name that is taken") Object.assign(its, { unlink: (n: string) => { if (n.endsWith("-a")) fsys.unlink(n); } });
      must(w.code.folder.probe(its, "p")?.includes(what), `a file system with ${what} is taken`);
    }
  },
  /** 6.6: the log is compacted as it grows, so the folder has a size of what is alive */
  compact: async (w) => {
    const dir = fresh(), before = w.code.folder.COMPACT.floor;
    w.code.folder.COMPACT.floor = 30_000;
    try {
      const a = await w.serve(dir, { horizon: 2 });
      let most = 0;
      for (let i = 1; i <= 150; i++) { same(await add(a.url, "e", `m${i}`), got(i), "a step"); most = Math.max(most, fs.readdirSync(dir).reduce((n, f) => { try { return n + fs.statSync(path.join(dir, f)).size; } catch { return n; } }, 0)); }
      must(most < 150_000 && fs.readdirSync(dir).some((n) => n.startsWith("BASE-")), `the folder grew to ${most} bytes`);
      must(Number(/\d+/.exec(last(dir))![0]) < 100, `${last(dir)}: a snapshot at almost every step`);
      await a.close();
      const b = await w.serve(dir);
      same([await add(b.url, "e", "m150"), await add(b.url, "e", "n")], [got(150, true), got(151)], "after compactions");
    } finally { w.code.folder.COMPACT.floor = before; }
  },
  /** a path that comes to name another folder, which has a store of the same program: that one is not touched */
  moved: async (w) => {
    const before = w.code.folder.COMPACT.floor, A = fresh(), B = fresh(), J = fresh();
    const b = await w.serve(B);
    for (let i = 1; i <= 5; i++) await add(b.url, "e", `b${i}`);
    await b.close();
    const was = files(B);
    w.code.folder.COMPACT.floor = 20_000;
    try {
      fs.mkdirSync(A); fs.symlinkSync(A, J, "junction");
      const a = await w.serve(J, { horizon: 2 });
      await add(a.url, "e", "a1");
      if (process.platform === "win32") fs.rmdirSync(J); else fs.unlinkSync(J);
      fs.symlinkSync(B, J, "junction");
      for (let i = 2; i <= 60; i++) same(await add(a.url, "e", `a${i}`), got(i), "a step once the link is of another folder");
      must(fs.readdirSync(A).some((n) => n.startsWith("BASE-")), "nothing was compacted");
      await a.close();
      same(files(B), was, "the folder that the link names now");
      const again = await w.serve(A);
      same(await add(again.url, "e", "a60"), got(60, true), "the folder that was served");
      // the folder itself is another: the run ends, by its code
      const real = fs.statSync, c = await w.serve(B);
      await add(c.url, "e", "b6");
      let error: unknown;
      await patched("statSync", () => ((f: string, o?: { bigint?: boolean }) => { const s = real(f, o as never) as unknown as fs.BigIntStats; return o?.bigint ? Object.assign(s, { ino: s.ino + 1n }) : s; }) as unknown as typeof fs.statSync, async () => {
        await add(c.url, "e", "b7").catch(() => null);
        error = (await Promise.race([c.ended, wait(3000)]) as { error?: unknown } | undefined)?.error;
      });
      same((error as { code?: unknown } | undefined)?.code, "runtime.store_moved", "how a run whose folder is another ends");
      // seen by whatever the runtime asks of the store, not by a commit alone: the run is over from then on, though the path names its folder again
      for (const [what, ask] of [["stops", (s) => { s.stops(); }], ["stopRecord", (s) => { s.stopRecord(1); }], ["read", (s) => { s.read("e"); }], ["stop", (s) => { s.stop(77, {}); }]] as [string, (s: Store) => void][]) for (const next of [true, false]) {
        const at = fresh(), h = await w.serve(at);
        await add(h.url, "e", "1"); await h.idle();
        let thrown: unknown, later: unknown;
        const { store } = h.runtime as unknown as { store: Store };
        let away = true;
        await patched("statSync", () => ((f: string, o?: { bigint?: boolean }) => { const s = real(f, o as never) as unknown as fs.BigIntStats; return o?.bigint && away ? Object.assign(s, { ino: s.ino + 1n }) : s; }) as unknown as typeof fs.statSync, async () => {
          try { ask(store); } catch (e) { thrown = (e as { code?: string }).code; }
          // (at once, before the end of the run has its turn)
          away = false;
          if (next) try { h.runtime.receive("e", "cli", "Add", [1], { id: "2" }); later = "answered"; } catch (e) { later = (e as { code?: string }).code; }
        });
        same([thrown, later, ((await Promise.race([h.ended, wait(3000)])) as { error?: { code?: unknown } } | undefined)?.error?.code], ["runtime.store_moved", next ? "runtime.store_moved" : undefined, "runtime.store_moved"], `the folder is another as ${what} asks: what it throws, a message after it${next ? "" : " (none)"}, the end`);
      }
      // moved away while it is served: Windows refuses it; elsewhere the run ends, and the folder that is put there is not touched
      const D = fresh(), d = await w.serve(D);
      await add(d.url, "e", "d1");
      let refused: unknown;
      try { fs.renameSync(D, `${D}-old`); } catch (e) { refused = e; }
      if (process.platform === "win32") must(refused, "Windows moves a folder that is served"); else {
        fs.cpSync(A, D, { recursive: true });
        const there = files(D);
        await add(d.url, "e", "d2").catch(() => null);
        same((await Promise.race([d.ended, wait(3000)]) as { error?: { code?: unknown } } | undefined)?.error?.code, "runtime.store_moved", "how a run whose folder was moved ends");
        same(files(D), there, "the folder that was put in its place");
        if (process.platform === "linux") same([await add((await w.serve(`${D}-old`)).url, "e", "d1"), fs.existsSync(path.join(`${D}-old`, "STOP-1"))], [got(1, true), true], "the folder that was moved");
      }
      if (process.platform === "win32") fs.rmdirSync(J); else fs.unlinkSync(J);
      // each operation by itself, with a path that names another folder now
      fs.symlinkSync(A, J, "junction");
      const its = w.code.folder.HeldFolder.open(J, () => new Error("another")), seen = files(B);
      if (process.platform === "win32") fs.rmdirSync(J); else fs.unlinkSync(J);
      fs.symlinkSync(B, J, "junction");
      const log = last(B), said: string[] = [];
      for (const f of [() => { its.create("tmp-9-x", Buffer.from("x")); }, () => { its.link(log, "BASE-000009"); }, () => { its.unlink(log); }]) try { f(); said.push("done"); } catch (e) { said.push((e as Error).message); }
      same([said[0], files(B)], ["another", seen], "the operations on a path that names another folder");
      its.shut();
    } finally { w.code.folder.COMPACT.floor = before; }
  },
  /** what bounds the size of the folder, and what does not: a compaction takes a turn of its own, so steps with no turn between them grow the log past the size that makes it due; the turn after them brings it back */
  grows: async (w) => {
    const before = w.code.folder.COMPACT.floor, dir = fresh(), size = () => fs.readdirSync(dir).reduce((a, n) => { try { return a + fs.statSync(path.join(dir, n)).size; } catch { return a; } }, 0); // (Windows lists a name that was deleted while its file is open)
    w.code.folder.COMPACT.floor = 20_000;
    try {
      const s = await w.serve(dir, { horizon: 2 }), sizes: number[] = [];
      for (let i = 1; i <= 300; i++) { s.runtime.receive("e", "cli", "Add", [1], { id: `m${i}` }); sizes.push(size()); }
      await until(() => size() < sizes.at(-1)! / 10, `the folder has ${size()} bytes once there was a turn`, 5000);
      must(sizes.at(-1)! > 100_000 && sizes.every((n, i) => !i || n > sizes[i - 1]), `300 steps in one turn leave ${sizes.at(-1)} bytes: is the log bounded within a turn now? Then docs/spec.md, "The size", has to say so`);
      same(await add(s.url, "e", "m300"), got(300, true), "the last of them, sent again");
    } finally { w.code.folder.COMPACT.floor = before; }
  },
  /** no room for a compaction: told, tried again as the log grows, and the service goes on; what a run left takes no room at the next start */
  room: async (w) => {
    const before = w.code.folder.COMPACT.floor;
    w.code.folder.COMPACT.floor = 100_000;
    try {
      for (const which of [/BASE-/, /log-/]) {
        const dir = fresh(), a = await w.serve(dir, { horizon: 2 }), fds = new Set<number>();
        let full = true, tries = 0;
        await patched("openSync", (real) => ((f: string, ...rest: unknown[]) => { const fd = (real as (...a: unknown[]) => number)(f, ...rest); fds.delete(fd); if (/^tmp-/.test(path.basename(f)) && which.test(path.basename(f)) && rest[0] === "wx") fds.add(fd); return fd; }) as typeof fs.openSync,
          () => patched("writeSync", (real) => ((fd: number, b: Uint8Array, at = 0, n = b.length, ...rest: unknown[]) => {
            if (full && fds.has(fd)) { tries++; (real as (...a: unknown[]) => number)(fd, b, at, Number(n) >> 1); throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" }); }
            return (real as (...a: unknown[]) => number)(fd, b, at, n, ...rest);
          }) as typeof fs.writeSync, async () => {
            for (let i = 1; i <= 90; i++) same(await add(a.url, "e", `m${i}`), got(i), `a step with no room for ${which}`);
            must(tries >= 2 && tries <= 40, `a compaction with no room is tried ${tries} times in 90 steps`);
            same(w.notices.filter((n) => n.includes("written anew")).length, 1, "the notices of it");
            same(fs.readdirSync(dir).filter((n) => /^tmp-|^BASE-/.test(n) && fs.existsSync(path.join(dir, n))), [], "what it leaves");
            full = false;
            for (let i = 91; i <= 150; i++) same(await add(a.url, "e", `m${i}`), got(i), "a step once there is room");
          }));
        must(fs.readdirSync(dir).some((n) => n.startsWith("BASE-")) && w.notices.some((n) => n.includes("there is room again")), "it is not made once there is room");
        await a.close();
        same(await add((await w.serve(dir)).url, "e", "m150"), got(150, true), "the next run");
        w.notices.length = 0;
      }
      // a start on a disk that a file of a killed run fills
      const dir = fresh();
      await (await w.serve(dir)).close();
      const big = path.join(dir, "tmp-1-0123-BASE-000001");
      fs.writeFileSync(big, "x");
      await patched("writeSync", (real) => ((...a: unknown[]) => { if (fs.existsSync(big)) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" }); return (real as (...a: unknown[]) => number)(...a); }) as typeof fs.writeSync, async () => { await w.serve(dir); });
    } finally { w.code.folder.COMPACT.floor = before; }
  },
  /** a file that another program holds open (Windows) is not deleted: told, tried again, and never read as a part of the log */
  held: async (w) => {
    const before = w.code.folder.COMPACT.floor, dir = fresh();
    w.code.folder.COMPACT.floor = 20_000;
    let hold: RegExp | null = null;
    const names = () => fs.readdirSync(dir).filter((n) => /^log-/.test(n)).map((n) => Number(/\d+/.exec(n)![0]));
    try {
      await patched("unlinkSync", (real) => ((f: string) => { if (hold?.test(path.basename(f)) && fs.existsSync(f)) throw Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${path.basename(f)}'`), { code: "EBUSY", syscall: "unlink" }); real(f); }) as typeof fs.unlinkSync, async () => {
        const a = await w.serve(dir, { horizon: 2 });
        hold = /^log-000002/;
        let i = 0;
        const go = async (s: typeof a, to: number) => { while (i < to) { i++; same(await add(s.url, "e", `m${i}`), got(i), "a step while a file is held"); } };
        await go(a, 120);
        const n = names();
        must(n[0] === 2 && n.length >= 3 && n.every((k, j) => k === 2 + j), `while log-000002 is held the folder has ${n.join()}`);
        const told = w.notices.filter((x) => x.includes("log-000002")).map((x) => Number(/(\d+) in all/.exec(x)?.[1]));
        same(told, Array.from({ length: Math.floor(Math.log2(n.length - 1)) + 1 }, (_, k) => 2 ** k), `what is told of a file that is held, with ${n.length - 1} files kept`);
        must(told.length > 1, "nothing is told as they grow");
        await a.close();
        const b = await w.serve(dir, { horizon: 2 });
        same(await add(b.url, "e", "m120"), got(120, true), "a start while it is held");
        hold = null;
        await go(b, 200);
        must(names()[0]! > 4, `once it is let go the folder has ${names().join()}`);
        hold = /./;
        w.notices.length = 0;
        await go(b, 260);
        const base = /BASE-\d+/.exec(w.notices.find((x) => x.includes("the file BASE-")) ?? "")?.[0];
        same(w.notices.filter((x) => x.includes(`the file ${base} `)).length, 1, "the notices of a snapshot that is held");
        await b.close();
        same(await add((await w.serve(dir, { horizon: 2 })).url, "e", "m260"), got(260, true), "a start while every file is held");
        hold = null;
      });
      // a segment whose temporary name is held has a name still when the segment's own is gone: its run is fenced all the same
      const one = fresh();
      fs.mkdirSync(one);
      const { Engine, RealFS } = w.code.engine, real = new RealFS(one), low = Object.assign(Object.create(real) as typeof real, { unlink: (n: string) => { if (n.startsWith("tmp-1-")) throw Object.assign(new Error("held"), { code: "EBUSY" }); real.unlink(n); } });
      const e1 = new Engine(low, { nonce: "a" }), e2 = new Engine(low, { nonce: "b" });
      same([e1.fence(1), e1.current(), e2.fence(2), e2.compact(), e2.compact(), e1.current()], ["ok", true, "ok", "ok", "ok", false], "a run whose segment has its temporary name left, and a later one that compacts");
      e1.close(); e2.close();
    } finally { w.code.folder.COMPACT.floor = before; }
  },
  /** a run killed after any operation on its files leaves a folder that starts; without its newest segment that folder is refused, unless
   *  the segment had no commit */
  kills: async (w) => {
    const before = w.code.folder.COMPACT.floor, dir = fresh(), g = await program(), dead = spawnSync(process.execPath, ["-e", ""]).pid, taken = new Map<string, string>();
    w.code.folder.COMPACT.floor = 6000;
    /** the folder as it is now, its lock of a process that has ended */
    const take = () => {
      if (!fs.existsSync(dir)) return;
      const all: [string, Buffer][] = [];
      for (const n of fs.readdirSync(dir)) try { all.push([n, fs.readFileSync(path.join(dir, n))]); } catch { /* a name that Windows is about to delete */ }
      const key = all.map(([n, b]) => `${n}:${b.length}`).join();
      if (taken.has(key)) return;
      const to = fresh();
      taken.set(key, to);
      fs.mkdirSync(to);
      for (const [n, b] of all) fs.writeFileSync(path.join(to, n), /^LOCK-\d+$/.test(n) ? JSON.stringify({ ...JSON.parse(b.toString()), pid: dead }) : b);
    };
    const after = <K extends "linkSync" | "unlinkSync" | "writeSync" | "openSync">(name: K, f: () => Promise<void>): Promise<void> => {
      let inside = false;
      return patched(name, (real) => ((...a: unknown[]) => { const r = (real as unknown as (...a: unknown[]) => unknown)(...a); if (!inside && taking) { inside = true; taking = false; try { take(); } finally { inside = false; taking = true; } } return r; }) as unknown as (typeof fs)[K], f);
    };
    let taking = true;
    try {
      await after("linkSync", () => after("unlinkSync", () => after("writeSync", () => after("openSync", async () => {
        let i = 0;
        const run = async (n: number, o: { stop?: boolean }, f?: (s: import("../src/runtime/http.js").DurableHttp) => void) => { const s = await w.serve(dir, { horizon: 2 }); f?.(s); for (; n > 0; n--) await add(s.url, "e", `m${i += 1}`); await s.idle(); await s.close(o); };
        await run(3, { stop: false });
        await run(2, {}, (s) => { s.runtime.stopRuns([1], { reason: "killed", log: () => {} }); });
        await run(12, { stop: false });
        await run(0, { stop: false });
        await run(9, {}, (s) => { s.runtime.stopRuns([3, 4], { reason: "killed", log: () => {} }); });
      }))));
    } finally { taking = false; w.code.folder.COMPACT.floor = before; }
    let refused = 0, empty = 0, before1 = 0;
    for (const at of taken.values()) {
      const open = async (d: string, create = false) => { try { const h = await w.code.folder.openFolder(d, g, { create }); const ok = h.store.fence(h.generation); h.close(); return ok; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
      const cut = fresh(), segs = fs.readdirSync(at).filter((n) => /^log-/.test(n)), names = fs.readdirSync(at).join(" ");
      if (segs.length) {
        const newest = segs.sort().at(-1)!, commits = w.code.engine.scan(fs.readFileSync(path.join(at, newest))).frames.filter((f) => f.type === w.code.engine.FT.COMMIT).length;
        fs.cpSync(at, cut, { recursive: true });
        fs.rmSync(path.join(cut, newest));
        const other = fresh(), was = files(cut), made = holds(cut);
        fs.cpSync(cut, other, { recursive: true });
        // (without `create` no store is ever begun: not beside the names of one, and not where nothing says that there was one)
        const plain = await open(other), r = await open(cut, true);
        same(plain, r === "ok" && !Object.keys(was).some((n) => /^(log|BASE)-/.test(n)) ? "runtime.store_missing" : r, `without ${newest}, and without create: ${names}`);
        if (!made) same(files(other), was, "a folder without a store, after a start without create");
        if (r === "runtime.store_damaged") refused++; else { must(!commits, `without ${newest}, which has ${commits} commits, a folder is taken (${r}): ${names}`); empty++; }
      }
      // a first start that was killed before it had its store: refused without `create`, with nothing made there, and begun with it; from then on, as any
      if (!holds(at)) { const was = fs.readdirSync(at).sort(); before1++; same([await open(at), fs.readdirSync(at).sort()], ["runtime.store_missing", was], `a first start that was killed, without create: ${names}`); same(await open(at, true), "ok", `the same with create: ${names}`); }
      same(await open(at), "ok", `a folder of a run that was killed: ${names}`);
      same(await open(at, true), "ok", `the same with create: ${names}`);
    }
    must(before1 > 5, `${before1} folders of a first start before its store`);
    must(taken.size > 150 && refused > 100 && empty > 0, `${taken.size} folders, ${refused} refused without their newest segment, ${empty} not`);
  },
  /** an error of the file system at any operation of a start is refused by a code of the store */
  faults: async (w) => {
    const from = fresh(), a = await w.serve(from), names = ["openSync", "writeSync", "fsyncSync", "fdatasyncSync", "linkSync", "unlinkSync", "readdirSync", "readSync", "statSync", "fstatSync", "closeSync"] as const;
    await add(a.url, "e", "1");
    await a.close();
    let n = 0, at = 0, hit = "", refused = 0;
    const all = (k: number, f: () => Promise<void>): Promise<void> => (k === names.length ? f() : patched(names[k]!, (real) => ((...x: unknown[]) => {
      if (at && ++n === at) { hit = names[k]!; if (hit === "closeSync") (real as unknown as (...x: unknown[]) => unknown)(...x); throw Object.assign(new Error(`EIO: i/o error, ${hit}`), { code: "EIO", syscall: hit }); }
      return (real as unknown as (...x: unknown[]) => unknown)(...x);
    }) as never, () => all(k + 1, f)));
    for (let k = 1; ; k++) {
      const dir = fresh();
      fs.cpSync(from, dir, { recursive: true });
      hit = "";
      let e: unknown;
      await all(0, async () => { n = 0; at = k; try { const s = await w.serve(dir); at = 0; await s.close(); } catch (x) { e = x; } at = 0; });
      if (!hit) break;
      if (e === undefined) continue;
      refused++;
      must(/^runtime\.store_(unusable|damaged)$/.test(String((e as { code?: unknown }).code)), `an error at operation ${k} (${hit}) of a start: ${String((e as Error).stack).slice(0, 300)}`);
    }
    must(refused > 40, `${refused} starts refused`);
  },
  /** the lock files deleted by hand: the next generation is above those of the log all the same */
  locks: async (w) => {
    const dir = fresh();
    for (let i = 0; i < 3; i++) await (await w.serve(dir)).close();
    for (const n of fs.readdirSync(dir)) if (n.startsWith("LOCK-")) fs.rmSync(path.join(dir, n));
    same((await w.serve(dir)).runtime.g, 4, "the generation after the lock files are gone");
    // an error at each operation of a start after its lock has its name: the lock is given back, so the process may start again
    for (let n = 1, on = true; on; n++) {
      const at = fresh();
      let k = 0, armed = false, code: unknown;
      const cut = (real: unknown) => ((...a: unknown[]) => { if (armed && ++k === n) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO", syscall: "x" }); return (real as (...a: unknown[]) => unknown)(...a); }) as never;
      await patched("linkSync", (real) => ((a: string, b: string) => { real(a, b); if (/^LOCK-\d+$/.test(path.basename(b))) armed = true; }) as typeof fs.linkSync, () => patched("readdirSync", cut, () => patched("unlinkSync", cut, () => patched("openSync", cut, () => patched("statSync", cut, async () => {
        const files = w.code.folder.HeldFolder.open((fs.mkdirSync(at), fs.realpathSync(at)), () => new Error("another"));
        try { w.code.engine.acquire(files, { pid: process.pid, nonce: "a".repeat(32), alive: () => true }); } catch (e) { code = (e as { code?: string }).code; } finally { armed = false; files.shut(); }
      })))));
      if (code === undefined) { on = false; must(n > 3, `a lock is taken with ${n} operations after its name`); break; }
      const again = w.code.engine.acquire(new w.code.engine.RealFS(at), { pid: process.pid, nonce: "b".repeat(32), alive: () => true });
      same([code, again.ok], ["EIO", true], `the operation ${n} after the lock has its name fails: its error, and the next start of the process`);
    }
    // a release mark whose lock a loss of power took away says nothing of the next lock
    const marked = fresh(); fs.mkdirSync(marked); fs.writeFileSync(path.join(marked, "LOCK-1.released"), "");
    const real = new w.code.engine.RealFS(marked), one = w.code.engine.acquire(real, { pid: process.pid, nonce: "c".repeat(32), alive: () => true });
    same([one.ok, w.code.engine.acquire(real, { pid: process.pid, nonce: "d".repeat(32), alive: () => true }).ok], [true, false], "a start beside a mark with no lock, and another while the first one lives");
    // the lock of a start that has not fenced yet is deleted by hand: another start has the same generation, and serves. What the first one leaves
    // as it is refused says nothing of that run: no stop record, and no release mark, which would let a third one in
    const two = fresh(), g = await program();
    await (await w.serve(two)).close();
    const A = await w.code.folder.openFolder(two, g, { create: true });
    fs.rmSync(path.join(two, "LOCK-2"));
    const B = await w.serve(two);
    same([A.generation, B.runtime.g], [2, 2], "the generations of both");
    let e: unknown;
    try { await (await w.code.http.serveDurable(g, { store: A.store, generation: 2, peers: {}, onNotice: () => {} })).close(); } catch (x) { e = A.refusal(x); }
    A.abandon("refused");
    same([(e as { code?: unknown } | undefined)?.code, fs.readdirSync(two).filter((n) => n === "STOP-2" || n === "LOCK-2.released")], ["runtime.store_in_use", []], "the first start, and what it leaves");
    await w.refused(two, "runtime.store_in_use");
    same(await add(B.url, "e", "1"), got(1), "the run that serves");
    await B.close();
    must(["STOP-2", "LOCK-2.released"].every((n) => fs.existsSync(path.join(two, n))), "the run that served leaves no stop record, or no release mark");
  },
  /** a run that another one fences (its owner judged dead while it lives) ends by itself: its port and its files are free, and it says so */
  fenced: async (w) => {
    const dir = fresh(), a = await w.serve(dir);
    await add(a.url, "e", "1");
    const taker = await w.code.folder.openFolder(dir, await program(), {}, async () => false);
    same(taker.store.fence(taker.generation), "ok", "the fence of the later run");
    const answer = await add(a.url, "e", "2").catch(() => null);
    same(answer, null, "an answer of a fenced run");
    same((await Promise.race([a.ended, wait(3000)]) as { why?: string } | undefined)?.why, "fenced", "how a fenced run ends");
    must(!a.server.listening && w.notices.some((n) => n.includes("ended by itself (fenced)")), "a fenced run keeps its port, or does not say that it ended");
    await a.close();
    taker.close();
  },
  /** a host that starts again as it is told that the service has ended by itself has the folder and the port free */
  again: async (w) => {
    for (const how of ["the disk", "a close whose stop record is not written"]) {
      const dir = fresh();
      let next: Promise<Awaited<ReturnType<World["serve"]>> | Error> | undefined, port = 0, free: boolean[] = [];
      const a = await w.serve(dir, { onNotice: (n: string) => { if (!n.includes("ended by itself")) return; free = [fs.existsSync(path.join(dir, "LOCK-1.released")), a.server.listening]; next = w.serve(dir, { port }).catch((e: unknown) => e as Error); } });
      port = Number(new URL(a.url).port);
      same(await add(a.url, "e", "1"), got(1), "a step");
      await a.idle();
      let cut = 0;
      const eio = (what: string) => { cut++; throw Object.assign(new Error(`EIO: i/o error, ${what}`), { code: "EIO", syscall: what }); };
      if (how === "the disk") await patched("fdatasyncSync", (real) => ((fd: number) => { if (!cut) eio("fdatasync"); real(fd); }) as typeof fs.fdatasyncSync, async () => { await add(a.url, "e", "2").catch(() => null); await a.ended; });
      else await patched("openSync", (real) => ((...x: unknown[]) => { if (!cut && /^tmp-.*STOP-/.test(path.basename(String(x[0])))) eio("open"); return (real as (...x: unknown[]) => unknown)(...x); }) as never, () => a.close());
      const b = await next;
      // (a start asks for the lock some turns later, so it alone does not show the order)
      same(free, [true, false], `${how}: as it is told, whether the lock is released, and whether the port is taken`);
      must(cut === 1 && b && !(b instanceof Error), `${how}: a start in the notice of the end: ${b instanceof Error ? b.message : cut ? "no notice" : "nothing failed"}`);
      same(await add((b as { url: string }).url, "e", "1"), got(1, true), `${how}: what was answered, from that start`);
    }
    // an adapter that does not close, for a connection that the host has upgraded: the folder is free and the host is told all the same, a second later, and `ended` waits for the connection
    for (const how of ["the disk", "the disk, after a close that keeps the run", "a close"]) {
      const dir = fresh(), told: string[] = [], a = await w.serve(dir, { onNotice: (n: string) => { if (n.includes("ended by itself")) told.push(n); } }), at = Number(new URL(a.url).port), log: string[] = [];
      let its: net.Socket | undefined;
      a.server.on("upgrade", (_q, s) => { its = s as net.Socket; its.on("error", () => { /* gone */ }); its.write("HTTP/1.1 101 x\r\nupgrade: x\r\nconnection: upgrade\r\n\r\n"); });
      same(await add(a.url, "e", "1"), got(1), "a step");
      await a.idle(); await wait(20);
      const c = net.connect(at, "127.0.0.1").on("error", () => { /* gone */ });
      c.write("GET / HTTP/1.1\r\nhost: x\r\nupgrade: x\r\nconnection: upgrade\r\n\r\n");
      for (let k = 0; !its && k < 200; k++) await wait(10);
      void a.ended.then((e) => { log.push(e.why); });
      const free = () => fs.existsSync(path.join(dir, "LOCK-1.released"));
      if (how !== "the disk") void a.close({ stop: how === "a close" });
      if (how.includes("keeps")) { await wait(1500); same([free(), told.length], [false, 0], `${how}: whether the lock of a run that goes on is released, and the notices`); }
      if (how !== "a close") await patched("fdatasyncSync", () => (() => { throw Object.assign(new Error("EIO: i/o error, fdatasync"), { code: "EIO", syscall: "fdatasync" }); }) as typeof fs.fdatasyncSync, async () => { try { a.runtime.receive("e", "cli", "Add", [1], { id: "2" }); } catch { /* told by the notice */ } });
      for (let k = 0; !free() && k < 300; k++) await wait(10);
      await wait(100);
      same([free(), told.length, told.every((n) => n.includes("not closed yet")), log], [true, how === "a close" ? 0 : 1, true, []], `${how}, with a connection open: whether the lock is released, the notices, whether they say so, and the ends`);
      same(await add((await w.serve(dir)).url, "e", "1"), got(1, true), `${how}, with a connection open: a start on the folder`);
      its!.destroy(); c.destroy();
      await Promise.race([a.ended, wait(3000)]);
      same([log, told.length], [[how === "a close" ? "closed" : "failed"], how === "a close" ? 0 : 1], `${how}: the end once the connection is gone, and the notices`);
    }
  },
  /** What a host still holds of a service that has ended reaches no folder: neither its own, which a later run may have, nor that of another service of the process (on Linux a folder is reached by the number of an open file, which the next one that is
   *  opened may get) */
  after: async (w) => {
    const dirs = [fresh(), fresh()], [A, B] = dirs as [string, string];
    for (const d of dirs) { const s = await w.serve(d); await add(s.url, "e", "1"); await s.close({ stop: false }); }
    const a = await w.serve(A), disk = (a.runtime as unknown as { store: { engine: { fs: Record<string, (...x: unknown[]) => unknown> } } }).store.engine.fs, log: string[] = [];
    await a.close({ stop: false });
    const names = (d: string) => fs.readdirSync(d).filter((n) => !n.startsWith("tmp-")).sort(), was = names(A), b = await w.serve(B), its = names(B);
    const refused = (what: string, f: () => unknown) => {
      let e: unknown;
      try { f(); } catch (x) { e = x; }
      must(e instanceof Error && /has ended.*the service that runs there now/.test(e.message), `${what} of a service that has ended: ${e instanceof Error ? e.message : "it is done"}`);
      same([names(A), names(B), log], [was, its, []], `the two folders after ${what}, and what was logged`);
    };
    refused("stopRuns", () => a.runtime.stopRuns([1], { reason: "r", log: (x) => { log.push(x); } }));
    refused("stop", () => { a.runtime.stop(); });
    // (and by itself, whatever the engine above it lets through)
    for (const [n, ...x] of [["list"], ["read", "RUN-2"], ["exists", "RUN-2"], ["create", "STOP-9", Buffer.from("x")], ["link", "RUN-2", "STOP-9"], ["unlink", "RUN-2"], ["openAppend", "RUN-2"], ["append", -1, Buffer.from("x")], ["fdatasync", -1], ["fstat", -1], ["close", -1], ["syncDir"], ["syncEntry"], ["sameDevice"], ["remove"], ["rename", "RUN-2", "STOP-9"]] as [string, ...unknown[]][]) refused(`the operation ${n}`, () => disk[n]!(...x));
    same([await add(b.url, "e", "1"), b.runtime.stopRuns([1], { reason: "r", log: () => {} }).written], [got(1, true), [1]], "the service that runs");
  },
  /** a compaction that finds a later run ends this one too, though no message comes any more */
  idle: async (w) => {
    const dir = fresh(), a = await w.serve(dir);
    same(await add(a.url, "e", "1"), got(1), "a step");
    await a.idle();
    const taker = await w.code.folder.openFolder(dir, await program(), {}, async () => false);
    same(taker.store.fence(taker.generation), "ok", "the fence of the later run");
    // (as the turn of a compaction that is due does it)
    (a.runtime as unknown as { store: { compact(): void } }).store.compact();
    same((await Promise.race([a.ended, wait(3000)]) as { why?: string } | undefined)?.why, "fenced", "how a run ends whose compaction was fenced");
    must(!a.server.listening, "a run whose compaction was fenced keeps its port");
    taker.close();
  },
  /** FS3, one level up: the entry of a new folder is durable once the folder that it is in was synced. A loss of power before that takes the store away whole, with what it answered.
   *  (The emulated file system of durable-engine.ts has one directory; here that of the folder is followed by the calls of node:fs. Windows syncs no directory) */
  parent: async (w) => {
    if (process.platform === "win32") return;
    /** the entries of the folders that are made here, by their paths: whether each is durable; and the calls that an error comes to */
    const durable = new Map<string, boolean>(), dirs = new Map<number, string>();
    let fails: { call: string; code: string; first?: () => void } | undefined, before: boolean | undefined;
    const fail = (call: string, at: string) => { if (fails?.call === call && [...durable.keys()].some((d) => path.dirname(d) === at)) { fails.first?.(); throw Object.assign(new Error(`${fails.code}: ${call} '${at}'`), { code: fails.code, syscall: call }); } };
    const under = <T>(f: () => Promise<T>): Promise<T> =>
      patched("mkdirSync", (real) => ((f: string, ...o: unknown[]) => { const r = (real as (...a: unknown[]) => unknown)(f, ...o); durable.set(String(f), false); return r; }) as typeof fs.mkdirSync,
        () => patched("openSync", (real) => ((f: string, ...o: unknown[]) => { fail("open", String(f)); const fd = (real as (...a: unknown[]) => number)(f, ...o); dirs.set(fd, String(f)); return fd; }) as typeof fs.openSync,
          () => patched("linkSync", (real) => ((a: string, b: string) => { if (/^log-/.test(path.basename(b))) before ??= [...durable.values()].every(Boolean); real(a, b); }) as typeof fs.linkSync,
            () => patched("fsyncSync", (real) => ((fd: number) => { fail("fsync", dirs.get(fd)!); real(fd); for (const d of durable.keys()) if (path.dirname(d) === dirs.get(fd)) durable.set(d, true); }) as typeof fs.fsyncSync, f))));
    const start = async (d: string): Promise<unknown> => { try { const s = await w.serve(d, { create: true }); return (await add(s.url, "e", "1")).total; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
    // made by the start; and by another before it, which ended (or by the host)
    for (const there of [false, true]) {
      const d = fresh(), at = fs.realpathSync(path.dirname(d));
      durable.clear(); before = undefined;
      const r = await under(() => { if (there) fs.mkdirSync(d); return start(d); });
      if (!durable.get(d)) fs.renameSync(d, `${d}-lost`); // (the loss of power)
      same([at, r, fs.existsSync(d), before], [path.dirname(d), "1", true, true], `a store whose folder ${there ? "was there" : "the start made"}, after a loss of power: its parent, the answer, whether it is there, whether it was so before the first file of its log`);
    }
    // a parent that cannot be synced: no new folder is left there, and none is served; one that may not be read, over a folder that was there, is told
    for (const [call, code, there, want] of [["open", "EACCES", false, "runtime.store_unusable"], ["fsync", "EIO", false, "runtime.store_unusable"], ["open", "EACCES", true, "1"], ["fsync", "EIO", true, "runtime.store_unusable"],
      ["fsync", "EINVAL", false, "runtime.store_unusable"], ["fsync", "EINVAL", true, "1"], ["fsync", "ENOTSUP", false, "runtime.store_unusable"], ["fsync", "ENOTSUP", true, "1"]] as [string, string, boolean, string][]) {
      const d = fresh(), told = w.notices.length;
      durable.clear();
      const r = await under(() => { if (there) fs.mkdirSync(d); durable.set(d, false); fails = { call, code }; return start(d).finally(() => { fails = undefined; }); });
      same([r, fs.existsSync(d), w.notices.slice(told).filter((n) => n.includes("loss of power")).length], [want, there, want === "1" ? 1 : 0], `${code} at ${call} of the parent of a folder ${there ? "that was there" : "that the start made"}: the start, whether the folder is there, the notices`);
    }
    // a volume of its own, by its device: what its parent answers says nothing of it
    for (const [call, code] of [["fsync", "EINVAL"], ["open", "EACCES"], ["fsync", "EIO"]]) {
      const d = fresh(), told = w.notices.length;
      durable.clear();
      const r = await under(() => patched("statSync", (real) => ((f: string, o?: { bigint?: boolean }) => { const s = real(f, o as never) as unknown as fs.BigIntStats; return o?.bigint && f === path.dirname(d) ? Object.assign(s, { dev: s.dev + 1n }) : s; }) as unknown as typeof fs.statSync,
        () => { fs.mkdirSync(d); fails = { call, code }; return start(d).finally(() => { fails = undefined; }); }));
      same([r, w.notices.slice(told).filter((n) => n.includes("loss of power")).length], ["1", 0], `${code} at ${call} of the parent of a volume: the start, the notices`);
    }
    // the folder that this start made is another's now, as it is to be taken away again: that one stays
    const d = fresh();
    durable.clear();
    const r = await under(() => { durable.set(d, false); fails = { call: "open", code: "EACCES", first: () => { fs.renameSync(d, `${d}-made`); fs.mkdirSync(d); } }; return start(d).finally(() => { fails = undefined; }); });
    same([r, fs.existsSync(d)], ["runtime.store_moved", true], "a folder that was swapped before it was taken away: the start, whether the other is there");
  },
  /** every way that a run ends: what `ended` says is true of each */
  ends: async (w) => {
    const eio = (what: string): Error => Object.assign(new Error(`EIO: i/o error, ${what}`), { code: "EIO", syscall: what }), was = console.error, said: string[] = [];
    type S = Awaited<ReturnType<World["serve"]>>;
    const inner = (s: S) => s.runtime as unknown as { store: { compact(): void; stop(): void }; stopRun(why: string): void; endAll(): void }, step = (s: S) => add(s.url, "e", "2").catch(() => null), quiet = (f: () => void) => { try { f(); } catch { /* told by `ended` */ } };
    const later = async (dir: string) => { const t = await w.code.folder.openFolder(dir, await program(), {}, async () => false); same(t.store.fence(t.generation), "ok", "the fence of a later run"); return () => { t.close(); }; };
    const its = w.code.folder.programOf(await program()) as never;
    // (and one of the engine alone, which begins between two calls of this one)
    const rival = (dir: string) => { const o = new w.code.engine.Engine(new w.code.engine.RealFS(dir), { nonce: "e".repeat(32), program: its }); same(o.fence(o.last() + 1), "ok", "the fence of a rival"); return o; };
    /** `f` with `at` called once, or each time (`all`), as the `n`-th list of the folder was read, and is not yet used */
    const listed = (n: number, at: () => void, f: () => unknown, all = false) => { let k = 0, within = false; return patched("readdirSync", (real) => ((...a: unknown[]) => { const r = (real as (...a: unknown[]) => unknown)(...a); if (!within && (++k === n || (all && k > n))) { within = true; try { at(); } finally { within = false; } } return r; }) as never, async () => { await f(); }); };
    const full = () => new RangeError("Maximum call stack size exceeded");
    const gone = (dir: string) => { for (const n of fs.readdirSync(dir)) if (/^(log|BASE|RUN|STOP|tmp)-/.test(n)) try { fs.unlinkSync(path.join(dir, n)); } catch { /* (Windows: deleted already, and its file open) */ } };
    /** `f` with an error at the calls of `name` whose first argument, or the file that it is the number of, is one of `which` */
    const failing = (name: "fdatasyncSync" | "openSync", e: Error, f: () => unknown, which = /./) => patched(name, (real) => ((...a: unknown[]) => { if (name === "fdatasyncSync" || which.test(path.basename(String(a[0])))) throw e; return (real as (...a: unknown[]) => unknown)(...a); }) as never, async () => { await f(); });
    const STOP = /^tmp-.*STOP-/;
    const TAKEN = "runtime.store_taken", ENDED = "runtime.store_taken_ended", UNKNOWN = "runtime.store_taken_unknown", R3 = "a receiver of 'e' on 'cli' refused generation 1 (R3)";
    /** the disk gives no list and takes no write, while a step is tried, one that was answered is sent again, and then `f` goes on */
    const dead = (s: S, f?: () => unknown) => patched("readdirSync", () => (() => { throw eio("scandir"); }) as never, () => failing("fdatasyncSync", eio("fdatasync"), async () => {
      await step(s);
      must((await add(s.url, "e", "1").catch(() => null))?.status !== 200, "a request is answered while it is asked who has the folder");
      await f?.();
    }));
    /** `f` with no room on the stack as the store puts off to a later turn: at each such call, or from the `from`-th to the `to`-th */
    const noTurn = async (f: () => unknown, from = 1, to = Infinity) => {
      let calls = 0;
      const was = [globalThis.setImmediate, globalThis.setTimeout], g = globalThis as unknown as Record<string, unknown>;
      ["setImmediate", "setTimeout"].forEach((n, k) => { g[n] = Object.assign((...a: unknown[]) => { if (/store[\\/]folder\./.test(new Error().stack ?? "") && ++calls >= from && calls <= to) throw full(); return (was[k] as (...a: unknown[]) => unknown)(...a); }, was[k]); });
      try { await f(); } finally { [g.setImmediate, g.setTimeout] = was; }
    };
    /** a run of generation 2 that has ended */
    const was2 = (dir: string) => { const o = rival(dir); o.stop(2, { reason: "a clean stop" }); o.close(); };
    /** a run that has its lock, and has not fenced yet */
    const locked = async (dir: string) => { const t = await w.code.folder.openFolder(dir, await program(), {}, async () => false); return () => { t.close(); }; };
    /** a lock whose owner says nothing by which its life would be known */
    const lock3 = (dir: string, released = false) => { const at = path.join(dir, "LOCK-3"); fs.writeFileSync(at, JSON.stringify({ pid: process.pid, nonce: "ab", start: 1 })); if (released) fs.writeFileSync(`${at}.released`, ""); return () => { fs.rmSync(at); }; };
    const over = (s: S) => Promise.race([s.ended, wait(10000)]);
    const uncaught: unknown[] = [], hear = (e: unknown) => { uncaught.push(e); };
    // (an owner that lives is known to by what the system tells of it)
    const known = TELLS && !w.unowned, LIVES = known ? TAKEN : UNKNOWN, tells = (g: number, more: string) => new RegExp(`^a later run has taken the lock of the folder \\(generation ${g}\\)${known ? "" : ", and whether it goes on is not known"}; ${more}`);
    const ways: [name: string, why: string, code: string | undefined, says: RegExp, end: (s: S, dir: string) => unknown][] = [
      ["close", "closed", undefined, /^$/, (s) => s.close()],
      ["close, its stop record not written", "failed", undefined, /^the run was stopped by its host, and its stop record could not be written: EIO/, (s) => failing("openSync", eio("open"), () => s.close(), STOP)],
      ["close with no stop record asked for", "closed", undefined, /^$/, (s) => s.close({ stop: false })],
      ["close, its CLOSE not written", "closed", undefined, /^$/, (s) => failing("fdatasyncSync", eio("fdatasync"), () => s.close())],
      ["a stop by the host", "closed", undefined, /^$/, (s) => { s.runtime.stop(); }],
      ["a stop by the host, its record not written", "failed", undefined, /stop record.*EIO/, (s) => failing("openSync", eio("open"), async () => { quiet(() => { s.runtime.stop(); }); await wait(20); }, STOP)],
      ["a later run, found by a commit", "fenced", TAKEN, /^a later run has the folder \(generation 2\)$/, async (s, dir) => { const t = await later(dir); await step(s); return t; }],
      ["a later run, found by a compaction", "fenced", TAKEN, /^a later run has the folder \(generation 2\)$/, async (s, dir) => { const t = await later(dir); inner(s).store.compact(); return t; }],
      ["a later run, and no stop record", "fenced", TAKEN, /^a later run has the folder.*stop record.*EIO/, async (s, dir) => { const t = await later(dir); await failing("openSync", eio("open"), () => step(s), STOP); return t; }],
      ...[1, 2, 3, 4, 5].map((n): (typeof ways)[number] => [`a later run that compacts after the list ${n}`, "fenced", TAKEN, /^a later run has the folder \(generation 2\)$/, async (s, dir) => { const o = rival(dir); await listed(n, () => { o.compact(); }, () => step(s)); return () => { o.close(); }; }]),
      ["a later run that compacts at each list", "fenced", UNKNOWN, /not known/, async (s, dir) => { const o = rival(dir); await listed(1, () => { o.compact(); }, async () => { await step(s); await Promise.race([s.ended, wait(10000)]); }, true); return () => { o.close(); }; }],
      ["a later run, and the disk as it is looked for", "fenced", TAKEN, /^a later run has the folder \(generation 2\).*: EIO/, async (s, dir) => { const o = rival(dir); let k = 0; await patched("statSync", (real) => ((f: string, ...a: unknown[]) => { if (/log-0*2\.viz$/.test(f) && !k++) throw eio("stat"); return (real as (...a: unknown[]) => unknown)(f, ...a); }) as never, async () => { await step(s); }); return () => { o.close(); }; }],
      ["a later run, and an own error as it is looked for", "fenced", TAKEN, /^a later run has the folder \(generation 2\).*: Maximum/, async (s, dir) => { const o = rival(dir); let k = 0; await patched("statSync", (real) => ((f: string, ...a: unknown[]) => { if (/log-0*2\.viz$/.test(f) && !k++) throw full(); return (real as (...a: unknown[]) => unknown)(f, ...a); }) as never, async () => { await step(s); }); return () => { o.close(); }; }],
      ["a later run that deletes the file of a compaction", "fenced", TAKEN, /^a later run has the folder \(generation 2\).*: EPERM/, async (s, dir) => { let o: ReturnType<typeof rival> | undefined; await patched("linkSync", (real) => ((a: string, b: string) => { if (/BASE-/.test(b) && !o) { o = rival(dir); throw Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM", syscall: "link" }); } real(a, b); }) as typeof fs.linkSync, async () => { quiet(() => { inner(s).store.compact(); }); }); return () => { o!.close(); }; }],
      ["a stop by the host, its record not written, after a later run", "fenced", TAKEN, /^a later run has the folder \(generation 2\).*stop record.*EIO/, async (s, dir) => { const o = rival(dir); await failing("openSync", eio("open"), () => { quiet(() => { s.runtime.stop(); }); }, STOP); return () => { o.close(); }; }],
      ["the disk, whole", "fenced", UNKNOWN, /^the files of the store failed.*not known.*EIO/, (s) => dead(s, () => Promise.race([s.ended, wait(10000)]))],
      ["the disk, whole, and a stop by the host as it is asked who has the folder", "failed", undefined, /^the files of the store failed: EIO/, (s) => dead(s, () => { s.runtime.stop(); })],
      ["the disk, whole, and a stop as it is asked, its record not written", "failed", undefined, /^the files of the store failed; its stop record could not be written: EIO/, (s) => dead(s, () => failing("openSync", eio("open"), () => { quiet(() => { s.runtime.stop(); }); }, STOP))],
      ["the disk, whole, and close as it is asked who has the folder", "fenced", UNKNOWN, /^the files of the store failed.*not known.*EIO/, (s) => dead(s, () => s.close())],
      ["the disk, whole, for a moment", "failed", undefined, /^the files of the store failed: EIO/, (s) => dead(s)],
      ["the disk, whole, for a moment, after a later run", "fenced", TAKEN, /^a later run has the folder \(generation 2\); the files of the store failed: EIO/, async (s, dir) => { const o = rival(dir); await patched("statSync", () => (() => { throw eio("stat"); }) as never, () => dead(s)); return () => { o.close(); }; }],
      ["an own error, and no room to ask who has the folder, now or later", "failed", undefined, /^an error of the runtime's own stopped the store: Maximum/, async (s) => { await noTurn(() => patched("readdirSync", () => (() => { throw full(); }) as never, () => failing("fdatasyncSync", full(), () => step(s)))); await step(s); }],
      ["an own error, no room to ask who has the folder, and then a close", "failed", undefined, /^an error of the runtime's own stopped the store: Maximum/, async (s) => { await noTurn(() => patched("readdirSync", () => (() => { throw full(); }) as never, () => failing("fdatasyncSync", full(), () => step(s)))); await s.close(); }],
      ["a later run, and no room for a later turn", "fenced", TAKEN, /^a later run has the folder \(generation 2\)$/, async (s, dir) => { const o = rival(dir); await noTurn(() => step(s)); await step(s); return () => { o.close(); }; }],
      ["an own error, and one more as it is asked who has the folder", "failed", undefined, /^an error of the runtime's own stopped the store: Maximum/, (s) => { let k = 0; return patched("readdirSync", (real) => ((...a: unknown[]) => { if (!k++) throw full(); return (real as (...a: unknown[]) => unknown)(...a); }) as never, () => failing("fdatasyncSync", full(), () => step(s))); }],
      ["a peer's word, and an own error as the hand-offs end", "fenced", UNKNOWN, /^the run stopped: a receiver/, (s) => { inner(s).endAll = () => { throw full(); }; quiet(() => { inner(s).stopRun(R3); }); }],
      ["a later run, and an own error in place of the stop", "fenced", TAKEN, /^a later run has the folder \(generation 2\)$/, async (s, dir) => { const o = rival(dir), of = inner(s).store as { stop?(): void }; of.stop = () => { delete of.stop; throw full(); }; await step(s); return () => { o.close(); }; }],
      ["a later run that has ended", "fenced", ENDED, /^a later run had the folder \(generation 2\), and has ended$/, async (s, dir) => { const o = rival(dir); o.stop(2, { reason: "a clean stop" }); o.close(); await step(s); }],
      ["a peer's word", "fenced", UNKNOWN, /^the run stopped: a receiver of 'e' on 'cli' refused generation 1 \(R3\); no later run is in the folder/, (s) => { inner(s).stopRun(R3); }],
      ["a peer's word, and a later run", "fenced", TAKEN, /^a later run has the folder \(generation 2\); the run stopped: a receiver/, (s, dir) => { const o = rival(dir); inner(s).stopRun(R3); return () => { o.close(); }; }],
      ["a peer's word, and a later run that has ended", "fenced", ENDED, /^a later run had the folder \(generation 2\), and has ended; the run stopped: a receiver/, (s, dir) => { const o = rival(dir); o.stop(2, { reason: "a clean stop" }); o.close(); inner(s).stopRun(R3); }],
      // (after the first list; one that begins after the last is a start after the answer)
      ["a run after the one that has ended, which fences as it is asked", "fenced", TAKEN, /^a later run has the folder \(generation 3\); the run stopped/, async (s, dir) => { was2(dir); let o: ReturnType<typeof rival> | undefined; await listed(1, () => { o = rival(dir); }, () => { inner(s).stopRun(R3); }); return () => { o!.close(); }; }],
      ["a run after the one that has ended, which has its lock and lives", "fenced", LIVES, tells(3, "the run stopped"), async (s, dir) => { was2(dir); const end = await locked(dir); inner(s).stopRun(R3); await over(s); return end; }],
      ["a run after the one that has ended, which has its lock and is not known to live", "fenced", UNKNOWN, /^a later run has taken the lock of the folder \(generation 3\), and whether it goes on is not known; the run stopped/, async (s, dir) => { was2(dir); const end = lock3(dir); inner(s).stopRun(R3); await over(s); return end; }],
      ["a run after the one that has ended, which has released its lock", "fenced", ENDED, /^a later run had the folder \(generation 2\), and has ended; the run stopped/, (s, dir) => { was2(dir); lock3(dir, true); inner(s).stopRun(R3); }],
      ["the disk at a commit, and a later run that has its lock and lives", "fenced", LIVES, tells(2, "the files of the store failed: EIO"), async (s, dir) => { const end = await locked(dir); await failing("fdatasyncSync", eio("fdatasync"), () => step(s)); await over(s); return end; }],
      ["the disk, whole, for a moment, and an own error as it is to be asked again", "failed", undefined, /^the files of the store failed: EIO/, (s) => noTurn(async () => { await dead(s); await over(s); }, 2, 2)],
      ["the disk, whole, and an own error each time that it is to be asked again", "fenced", UNKNOWN, /^the files of the store failed; whether.*not known.*EIO/, (s) => noTurn(() => dead(s, () => over(s)), 2)],
      ["a peer's word, the disk for a moment, and an own error as it is to be asked", "fenced", UNKNOWN, /^the run stopped: a receiver.*no later run is in the folder/, (s) => noTurn(async () => { await patched("readdirSync", () => (() => { throw eio("scandir"); }) as never, async () => { inner(s).stopRun(R3); }); await over(s); }, 1, 1)],
      ["a peer's word, the disk, and no room for a later turn", "fenced", UNKNOWN, /^the run stopped: a receiver.*could not be read whole/, (s) => noTurn(() => patched("readdirSync", () => (() => { throw eio("scandir"); }) as never, async () => { inner(s).stopRun(R3); }))],
      ["its files deleted, found by a commit", "failed", undefined, /^the newest file of the log was deleted or changed.*no later run/, async (s, dir) => { gone(dir); await step(s); }],
      ["its files deleted, found by a compaction", "failed", undefined, /^the newest file of the log was deleted or changed.*no later run/, (s, dir) => { gone(dir); inner(s).store.compact(); }],
      ["the disk at a commit", "failed", undefined, /^the files of the store failed: EIO/, (s) => failing("fdatasyncSync", eio("fdatasync"), () => step(s))],
      ["the disk at a compaction", "failed", undefined, /^the files of the store failed: EIO/, (s) => failing("openSync", eio("open"), () => { quiet(() => { inner(s).store.compact(); }); }, /BASE-/)],
      ["an error of the runtime's own at a commit", "failed", undefined, /^an error of the runtime's own stopped the store: Maximum/, (s) => failing("fdatasyncSync", new RangeError("Maximum call stack size exceeded"), () => step(s))],
      ["the folder moved", "failed", "runtime.store_moved", /is not where it was/, (s) => patched("statSync", (real) => ((f: string, o?: { bigint?: boolean }) => { const x = real(f, o as never) as unknown as fs.BigIntStats; return o?.bigint ? Object.assign(x, { ino: x.ino + 1n }) : x; }) as unknown as typeof fs.statSync, async () => { await step(s); await wait(20); })],
    ];
    console.error = (...x: unknown[]) => { said.push(x.join(" ")); };
    process.on("uncaughtException", hear);
    try {
      for (const [name, why, code, says, end] of ways.filter(([n]) => !w.unowned || n.includes("its lock and"))) {
        const dir = fresh(), s = await w.serve(dir), at = said.length, told = w.notices.length;
        same(await add(s.url, "e", "1"), got(1), "a step");
        await s.idle(); await wait(5);
        const after = await end(s, dir) as (() => void) | undefined, how = await Promise.race([s.ended, wait(10000)]) as { why?: string; error?: Error & { code?: string; coded?: { values?: unknown } } } | undefined;
        const text = how?.error ? `${how.error.message}${how.error.cause === undefined ? "" : `: ${(how.error.cause as Error).message}`}` : "";
        must(how?.why === why && says.test(text), `${name}: ended says ${how?.why}, ${JSON.stringify(text)}`);
        same([how?.error?.code, how?.error?.coded?.values], [code, code === undefined ? undefined : { folder: dir, ...(code === TAKEN || code === ENDED ? { generation: says.source.includes("generation 3") ? 3 : 2 } : {}) }], `${name}: the code, and its values`);
        same([s.server.listening, w.notices.slice(told).filter((n) => n.includes("ended by itself")).length], [false, why === "closed" ? 0 : 1], `${name}: whether it serves still, and the notices of an end by itself`);
        same(uncaught.map(String), [], `${name}: the errors that nobody caught`);
        if (name.startsWith("close, ")) must(said.slice(at).some((l) => l.includes("EIO")), `${name}: the error is told nowhere`);
        if (typeof after === "function") after();
        // what was answered is there, but where the files were deleted: that is refused, not begun anew
        const next = await (async () => { try { const n = await w.serve(dir); return await add(n.url, "e", "1"); } catch (e) { return (e as { code?: string }).code; } })();
        // (a lock in a folder that is not at its path cannot be released there but on Linux: Windows tells that its owner is gone, and where nothing does it is held while this process lives)
        same(next, name.startsWith("its files deleted") ? "runtime.store_damaged" : name === "the folder moved" && !TELLS ? "runtime.store_in_use" : got(1, true), `${name}: the next start`);
      }
    } finally { console.error = was; process.off("uncaughtException", hear); }
  },
  /** the same two where a lock has the pid of its owner alone, as on macOS: no owner is known to live, so whether a later run goes on is not known */
  unowned: async (w) => {
    const code = await codeOf([...w.code.edits, ...NO_LIFE]);
    for (const g of ["ends", "endings"]) { const why = await play(code, g, true); must(!why, `${g}: ${why}`); }
  },
  /** The ways to end as a table of states: what ended the run, who has the folder, whether its files can be read, and what came next; each combination is made, and `ended` is what `wanted` says of it, a rule of a few lines */
  endings: async (w) => {
    const BY = ["close", "a stop", "a stop not written", "a peer", "the disk", "an own error", "a commit fenced", "its files deleted", "close not written", "an own error cut", "its folder moved"] as const;
    const HAS = ["nobody", "a run", "a run that ended", "a lock that lives", "a lock", "a later version"] as const, LISTS = ["read", "read later", "not read"] as const, THEN = ["nothing", "close at once", "close later", "a peer", "a stop"] as const, FINDS = ["", "list", "read", "exists", "create", "link", "syncDir"] as const;
    /** `finds`: the folder is another from the first such call on, which finds it */
    type Row = { finds: (typeof FINDS)[number]; by: (typeof BY)[number]; has: (typeof HAS)[number]; lists: (typeof LISTS)[number]; then: (typeof THEN)[number] };
    const RUNS = new Set<Row["has"]>(["a run", "a run that ended", "a later version"]);
    /** those that cannot be: a commit is fenced by a run alone; a run whose files were deleted has none there; once the runtime has stopped no peer is heard, and no second stop; and an asking that a full stack cut goes on by a close alone */
    const can = ({ by, has, lists, then, finds }: Row) => (!finds || (["close", "a stop", "the disk"].includes(by) && ["nobody", "a run", "a lock that lives"].includes(has) && lists === "read" && then !== "a peer" && then !== "a stop" && (by === "the disk" || then === "nothing"))) && (by !== "a commit fenced" || RUNS.has(has)) && (by !== "its files deleted" || !RUNS.has(has))
      && ((then !== "a peer" && then !== "a stop") || by === "the disk" || by === "an own error") && ((by !== "close" && by !== "close not written") || then === "nothing") && (by !== "an own error cut" || then === "close at once" || then === "close later");
    const wanted = ({ by, has, lists, then }: Row, found: boolean): string => {
      // the files are asked where they are: another folder at the path says nothing of this one
      if (by === "its folder moved" || found) return "failed moved";
      // the host ended it, and what it asked for was done; what it did not find out it cannot tell
      if (by === "close" || by === "a stop") return "closed";
      // the end is known at once where the files are read, but for the life of the owner of a lock, which is asked in a later turn; close waits for neither
      const now = then === "close at once" || by === "close not written", waits = now || then === "close later";
      if (lists === "not read" || (lists === "read later" && waits)) return "fenced unknown";
      if (has === "a later version") return "fenced taken";
      if (has === "a run") return "fenced taken 2";
      if (has === "a run that ended") return "fenced ended 2";
      if (has === "a lock that lives" && (w.unowned || !TELLS)) return "fenced unknown"; // (nothing tells that its owner lives)
      if (has === "a lock that lives") return by === "close not written" ? "fenced unknown or fenced taken 2" : now ? "fenced unknown" : "fenced taken 2"; // (what a close waits for may leave the owner its time)
      if (has === "a lock") return "fenced unknown";
      // nobody is there: a peer that knows of one is believed, if it was heard before the end was known
      return by === "a peer" || (then === "a peer" && lists === "read later") ? "fenced unknown" : "failed";
    };
    const its = w.code.folder.programOf(await program()) as never, R3 = "a receiver of 'e' on 'cli' refused generation 1 (R3)", wrong: string[] = [], finders = new Set<string>();
    const SHORT: Record<string, string> = { "runtime.store_taken": "taken", "runtime.store_taken_ended": "ended", "runtime.store_taken_unknown": "unknown", "runtime.store_moved": "moved" };
    const one = async (row: Row): Promise<void> => {
      const dir = fresh(), told: string[] = [], s = await w.serve(dir, { onNotice: (n: string) => { told.push(n); } }), after: (() => void)[] = [], quiet = (f: () => void) => { try { f(); } catch { /* told by `ended` */ } };
      const rt = s.runtime as unknown as { stopRun(why: string): void; store: { ended: boolean; again(...a: unknown[]): void; owners: Map<number, boolean | undefined>; engine: { fs: Record<string, unknown> } } }, disk = rt.store.engine.fs, eio = () => { throw Object.assign(new Error("EIO: i/o error"), { code: "EIO", syscall: "read" }); };
      const send = (id: string) => { quiet(() => { s.runtime.receive("e", "cli", "Add", [1], { id }); }); };
      send("1"); await s.idle(); await wait(20);
      if (row.has === "a run" || row.has === "a run that ended") {
        const o = new w.code.engine.Engine(new w.code.engine.RealFS(dir), { nonce: "e".repeat(32), program: its });
        same(o.fence(2), "ok", "the fence of a later run");
        if (row.has === "a run") after.push(() => { o.close(); }); else { o.stop(2, { reason: "a clean stop" }); o.close(); }
      } else if (row.has === "a lock that lives") { const t = await w.code.folder.openFolder(dir, await program(), {}, async () => false); after.push(() => { t.close(); }); }
      else if (row.has === "a lock") fs.writeFileSync(path.join(dir, "LOCK-2"), JSON.stringify({ pid: process.pid, nonce: "ab", start: 1 }));
      else if (row.has === "a later version") fs.writeFileSync(path.join(dir, "log-000002.viz"), "VIZ2, and what a later version writes");
      if (row.by === "its files deleted") for (const n of fs.readdirSync(dir)) if (/^(log|RUN)-/.test(n)) fs.unlinkSync(path.join(dir, n));
      if (row.lists !== "read") disk.list = eio;
      if (row.lists === "read later") setTimeout(() => { delete disk.list; }, 500);
      let found = false;
      if (row.finds) { const { finds } = row, real = disk[finds] as (...a: unknown[]) => unknown; disk[finds] = (...a: unknown[]) => { disk.id = "another"; found ||= !rt.store.ended; return real.apply(disk, a); }; }
      if (row.by === "close not written") disk.create = eio;
      if (row.by === "its folder moved") disk.id = "another";
      if (row.by === "an own error cut") rt.store.again = () => { throw new RangeError("Maximum call stack size exceeded"); };
      if (row.by === "close" || row.by === "close not written") void s.close();
      else if (row.by === "a stop") quiet(() => { s.runtime.stop(); });
      else if (row.by === "a stop not written") { disk.create = eio; quiet(() => { s.runtime.stop(); }); }
      else if (row.by === "a peer") quiet(() => { rt.stopRun(R3); });
      else { if (row.by === "the disk") disk.fdatasync = eio; if (row.by === "an own error" || row.by === "an own error cut") disk.fdatasync = () => { throw new RangeError("Maximum call stack size exceeded"); }; send("2"); }
      if (row.by === "an own error cut") delete (rt.store as { again?: unknown }).again;
      if (row.then === "close at once") void s.close();
      // (the life of the lock's owner is asked through a pipe, which answers when it does: "later" is after that, and "at once" is before it)
      else if (row.then === "close later" && row.has === "a lock that lives" && row.lists === "read") void (async () => { for (let k = 0; !rt.store.ended && rt.store.owners.get(2) === undefined && k < 1500; k++) await wait(10); await s.close(); })();
      else if (row.then === "close later") setTimeout(() => { void s.close(); }, 350);
      else if (row.then === "a peer") quiet(() => { rt.stopRun(R3); });
      else if (row.then === "a stop") quiet(() => { s.runtime.stop(); });
      // (15 s and 300 looks: a machine that stands still at each turn has few turns in 15 s, and the files are asked again in six)
      let over = false;
      void s.ended.then(() => { over = true; });
      for (let from = Date.now(), looks = 0; !over && (Date.now() - from < 15000 || looks < 300); looks++) await wait(10);
      const e = (over ? await s.ended : undefined) as { why?: string; error?: Error & { code?: string; coded?: { values?: { generation?: number } } } } | undefined;
      const is = [e?.why ?? "NOT ENDED", ...(e?.error?.code ? [SHORT[e.error.code] ?? e.error.code] : []), ...(e?.error?.coded?.values?.generation ? [e.error.coded.values.generation] : [])].join(" "), at = `${row.by}${row.finds && `; another folder found by ${row.finds}`}; ${row.has}; ${row.lists}; then ${row.then}`;
      if (!wanted(row, found).split(" or ").includes(is)) wrong.push(`${at}: ${is}, not ${wanted(row, found)}`);
      if (found) finders.add(row.finds);
      if (e?.why !== "closed" && (row.by === "a peer" || (row.then === "a peer" && row.lists !== "read")) && !e?.error?.message.includes("(R3)")) wrong.push(`${at}: the peer's word is not told: ${e?.error?.message}`);
      await wait(20);
      const n = told.filter((x) => x.includes("ended by itself")).length;
      if (s.server.listening || n !== (e?.why === "closed" ? 0 : 1)) wrong.push(`${at}: it serves: ${s.server.listening}; ${n} notices of the end`);
      delete disk.list;
      for (const f of after) f();
    };
    const rows = BY.flatMap((by) => HAS.flatMap((has) => LISTS.flatMap((lists) => THEN.flatMap((then) => FINDS.map((finds): Row => ({ by, has, lists, then, finds })))))).filter(can).filter((r) => !w.unowned || (r.has === "a lock that lives" && !r.finds));
    must(rows.length === (w.unowned ? 87 : 612), `${rows.length} combinations`);
    for (let k = 0; k < rows.length; k += 20) await Promise.all(rows.slice(k, k + 20).map(one));
    if (!w.unowned) same([...finders].sort(), FINDS.slice(1).sort(), "the calls that found another folder at the path");
    must(!wrong.length, `${wrong.length} of the ${rows.length} combinations end otherwise: ${wrong.join(" | ")}`);
  },
  /** 6.4: an error of the disk ends the run; the next one has all that was answered */
  disk: async (w) => {
    const dir = fresh(), a = await w.serve(dir);
    await add(a.url, "e", "1");
    await a.idle(); await wait(50);
    const r = await patched("fdatasyncSync", () => (() => { throw Object.assign(new Error("ENOSPC: no space left"), { code: "ENOSPC", syscall: "fdatasync" }); }) as typeof fs.fdatasyncSync, async () => {
      const r = await add(a.url, "e", "2").catch(() => null);
      return [r?.status === 200, (await Promise.race([a.ended, wait(3000)]) as { why?: string } | undefined)?.why];
    });
    same(r, [false, "failed"], "a commit that the disk did not take, and the end of the run");
    must(!a.server.listening, "a run whose disk failed keeps its port");
    same(await add((await w.serve(dir)).url, "e", "1"), got(1, true), "the next run");
    // a commit that is cut, the disk being full: the run says in its stop record where the last one that it answered ends, so the next start is
    // not in doubt. With no room for that record either it is told, and nothing that is told leads to an older copy, which has fewer steps
    for (const room of [true, false]) {
      const at = fresh(), b = await w.serve(at);
      await add(b.url, "e", "1"); await add(b.url, "e", "2"); await b.idle(); await wait(50);
      let cut = 0;
      await patched("writeSync", (real) => ((fd: number, d: Uint8Array, off = 0, n = d.length, ...rest: unknown[]) => {
        const write = real as (...a: unknown[]) => number;
        if (cut && room) return write(fd, d, off, n, ...rest);
        if (!cut++) write(fd, d, off, Number(n) >> 1, ...rest);
        throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" });
      }) as typeof fs.writeSync, async () => {
        same((await add(b.url, "e", "3").catch(() => null))?.status === 200, false, "a commit that was cut is answered");
        same((await Promise.race([b.ended, wait(3000)]) as { why?: string } | undefined)?.why, "failed", "the end of its run");
      });
      same([cut > 0, fs.existsSync(path.join(at, "STOP-1"))], [true, room], "what the failed run leaves");
      w.notices.length = 0;
      const c = await w.serve(at), told = w.notices.filter((n) => n.includes("within a record"));
      same([await add(c.url, "e", "2"), await add(c.url, "e", "3")], [got(2, true), got(3)], "the run after it");
      same(told.length, room ? 0 : 1, `the notices of a log whose last write was cut, with ${room ? "" : "no "}room for the stop record`);
      must(told.every((n) => n.includes("a disk that was full") && n.includes("nothing is lost") && !n.includes("put back")), `the notice is ${told.join()}`);
    }
  },
  /** a file of 2 GiB and more is read and written in parts that Node takes, whatever each call gives: no such file is made, the calls are asked */
  parts: async (w) => {
    type Call = (fd: number, b: Uint8Array, at: number, n: number, pos?: number | null) => number;
    const dir = fresh();
    fs.mkdirSync(dir);
    const its = new w.code.engine.RealFS(dir), calls = <T>(by: (real: Call) => Call, f: () => T): Promise<T> =>
      patched("readSync", (r) => by(r as unknown as Call) as unknown as typeof r, () => patched("writeSync", (r) => by(r as unknown as Call) as unknown as typeof r, async () => f()));
    // a real file, with calls that take 7 bytes at most: each part is in its place
    for (const size of [0, 1, 6, 7, 8, 14, 15, 1000]) {
      const all = Buffer.from(Array.from({ length: size }, (_, i) => (i * 31 + (i >> 8)) & 255));
      const back = await calls((real) => (fd, b, at, n, pos) => real(fd, b, at, Math.min(n, 7), pos), () => { its.create(`f${size}`, all); return its.read(`f${size}`); });
      must(fs.readFileSync(path.join(dir, `f${size}`)).equals(all), `a file of ${size} bytes written in parts of 7 is another`);
      must(all.equals(back), `a file of ${size} bytes read in parts of 7 is another`);
    }
    // sizes that no memory is taken for: a buffer that has a length alone, and calls that refuse what Node refuses
    for (const size of [2 ** 31 - 1, 2 ** 31, 2 ** 31 + 5, 2 ** 32 + 1]) {
      const whole = { length: size, subarray: (a: number, b: number) => ({ length: b - a }) } as unknown as Buffer;
      let next = 0;
      const take = (): Call => (_fd, _b, at, n, pos) => {
        must(n < 2 ** 31, `one call for ${n} bytes, of a file of ${size}`);
        must(at === next && (pos === undefined || pos === null || pos === at), `a part at ${at} (${pos}), after ${next} bytes`);
        next += n;
        return n;
      };
      await calls(take, () => { its.append(-1, whole); });
      same(next, size, "the bytes written");
      next = 0;
      const alloc = Buffer.allocUnsafe;
      const back = await patched("fstatSync", () => (() => ({ size })) as unknown as typeof fs.fstatSync, () => calls(take, () => {
        Buffer.allocUnsafe = () => whole as ReturnType<typeof alloc>;
        try { return its.read("f7"); } finally { Buffer.allocUnsafe = alloc; }
      }));
      same([next, back.length], [size, size], "the bytes read");
    }
  },
  /** who holds a lock: a pid that another process has now is not its owner */
  owner: async (w) => {
    const { lives, procOf } = w.code.folder, dead = spawnSync(process.execPath, ["-e", ""]).pid;
    same(await lives({ pid: dead, nonce: "x", start: 0 }), false, "a process that ended");
    same(await lives({ pid: process.pid, nonce: "x", start: 0 }), true, "a lock with a pid alone");
    if (process.platform === "win32") same(await lives({ pid: process.pid, nonce: `none-${process.pid}`, start: 0, pipe: true }), false, "a pid that another process has now (Windows)");
    if (process.platform === "linux") {
      const now = procOf(process.pid)!;
      same([await lives({ pid: process.pid, nonce: "x", start: 0, proc: now.id }), await lives({ pid: process.pid, nonce: "x", start: 0, proc: `${now.id}0` })], [true, false], "a pid that another process has now (Linux)");
    }
    const read = (state: string) => (f: string) => (f.endsWith("boot_id") ? "b\n" : `7 (a) b (c)) ${state} ${[...Array(18).keys()].join(" ")} 4242 1 2`);
    same([procOf(7, read("S")), procOf(7, read("Z")), procOf(7, () => { throw new Error("no"); })], [{ id: "b:4242", gone: false }, { id: "b:4242", gone: true }, undefined], "what Linux says of a process");
  },
  /** OL: the stop record of a run that was killed, by the operator, on the run that serves; and on a full disk: who calls is told which are written, and that the call is to be made again */
  operator: async (w) => {
    const dir = fresh(), a = await w.serve(dir);
    await add(a.url, "e", "1");
    await a.close({ stop: false });
    must(!fs.existsSync(path.join(dir, "STOP-1")), "a stop record of a run that ended as at a crash");
    const b = await w.serve(dir), said: string[] = [], o = { reason: "killed", log: (l: string) => { said.push(l); } };
    let e: unknown;
    try { b.runtime.stopRuns([1, 2], o); } catch (x) { e = x; }
    must(e && !fs.existsSync(path.join(dir, "STOP-1")), "the stop record of the run that serves is written");
    same([b.runtime.stopRuns([1], o), said.length], [{ written: [1], already: [] }, 1], "the operator's stop record");
    await b.close({ stop: false });
    for (let g = 3; g < 6; g++) await (await w.serve(dir)).close({ stop: false });
    const c = await w.serve(dir), there = (): string => [2, 3, 4, 5].filter((g) => fs.existsSync(path.join(dir, `STOP-${g}`))).join(), stops = (...of: number[]): unknown => { try { return c.runtime.stopRuns(of, o); } catch (x) { return (x as Error).message; } };
    const full = (f: unknown): never => { throw Object.assign(new Error(`ENOSPC: no space left on device, '${path.basename(String(f))}'`), { code: "ENOSPC", syscall: "open" }); };
    const no = (g: number, more = ""): string => `operatorStop: the disk has no room for the stop record of run ${g}, and it is not written${more}. Nobody tries it again. Make room on the disk, and call it again: it goes on with what is left`;
    await patched("openSync", (real) => ((f: string, ...rest: unknown[]) => (/-STOP-[24]$/.test(String(f)) ? full(f) : (real as (...a: unknown[]) => number)(f, ...rest))) as typeof fs.openSync, async () => {
      same([stops(2), there()], [no(2), ""], "a full disk");
      same([stops(3, 4), there()], [no(4, ". Written are those of run 3"), "3"], "a disk that is full at the second one");
    });
    same([await add(c.url, "e", "2"), there()], [got(2), "3"], "the service goes on, and nobody tries it again");
    same([stops(2, 3, 4), there()], [{ written: [2, 4], already: [3] }, "2,3,4"], "called again with room");
    // (an error once the record has its name: what it says is not that there is none)
    await patched("linkSync", (real) => ((a: string, b: string) => { real(a, b); if (/STOP-5$/.test(b)) full(b); }) as typeof fs.linkSync, async () => { same([stops(5), there()], ["ENOSPC: no space left on device, 'STOP-5'", "2,3,4,5"], "a full disk behind the record"); });
  },
  /** the trace of a run in files (docs/design/item2-proof.md, 2.3): whatever step of the file system a run is killed after, or in the middle of, the files and the store have together each thing that a client was answered, and
   *  the next run puts what no file has into a file of its own */
  trace: async (w) => {
    const { traceFile, traceFiles } = await import(w.code.at("index.ts")) as typeof import("../src/runtime/index.js"), { wellFormed } = await import(w.code.at("trace.ts")) as typeof import("../src/runtime/trace.js");
    const { Runtime } = await import(w.code.at("index.ts")) as typeof import("../src/runtime/index.js"), g = await program(), sem = new Runtime(g).sem, dead = spawnSync(process.execPath, ["-e", ""]).pid;
    type Entry = import("../src/runtime/index.js").TraceEntry;
    /** the files of `dir`, each as its lines: the last one is what stands after the last line's end */
    const filesOf = (dir: string): string[][] => fs.readdirSync(dir).sort().map((n) => fs.readFileSync(path.join(dir, n), "utf8").split("\n"));
    /** what is wrong with the trace in `dir` of the store of `s`, once all is exported: each of `ids` is in it, as the message of a step */
    const wrong = (s: { runtime: import("../src/runtime/durable/index.js").DurableRuntime }, dir: string, ids: string[]): string | null => {
      const st = (s.runtime as unknown as { store: Store }).store, t = wellFormed(filesOf(dir), { sem, heads: new Map(st.list().map((x) => [x, st.read(x).state])) });
      if (!t.ok) return `${t.rule} on '${t.x}' v${t.v}: ${t.why}`;
      const has = new Set([...t.entries.values()].flat().flatMap((e: Entry) => (e.steps ?? []).map((y) => y.message?.id))), no = ids.filter((id) => !has.has(id));
      return no.length ? `no entry of ${no.join()}` : null;
    };
    // killed after each step of the file system, and in the middle of each line of the trace
    {
      const data = fresh(), traces = fresh(), answered: string[] = [], taken = new Map<string, { data: string; traces: string; ids: string[] }>(), ours = new Set<number>();
      fs.mkdirSync(traces);
      let taking = false, half = 0;
      const take = () => {
        if (!taking) return;
        taking = false;
        try {
          const all = [data, traces].map((d) => (fs.existsSync(d) ? fs.readdirSync(d).flatMap((n): [string, Buffer][] => { try { return [[n, fs.readFileSync(path.join(d, n))]]; } catch { return []; } }) : []));
          const key = all.map((its) => its.map(([n, b]) => `${n}:${b.length}`).join()).join("|");
          if (taken.has(key) || !holds(data)) return;
          const to = { data: fresh(), traces: fresh(), ids: [...answered] };
          taken.set(key, to);
          for (const [d, its] of [[to.data, all[0]!], [to.traces, all[1]!]] as const) { fs.mkdirSync(d); for (const [n, b] of its) fs.writeFileSync(path.join(d, n), /^LOCK-\d+$/.test(n) ? JSON.stringify({ ...JSON.parse(b.toString()), pid: dead }) : b); }
        } finally { taking = true; }
      };
      const after = <K extends "linkSync" | "fsyncSync" | "openSync">(name: K, f: () => Promise<void>): Promise<void> => patched(name, (real) => ((...a: unknown[]) => { const r = (real as unknown as (...a: unknown[]) => unknown)(...a); if (name === "openSync") { if (String(a[0]).endsWith(".viztrace")) ours.add(r as number); else ours.delete(r as number); } take(); return r; }) as unknown as (typeof fs)[K], f);
      await after("linkSync", () => after("fsyncSync", () => after("openSync", () => patched("writeSync", (real) => ((...a: [fd: number, b: Buffer, at: number, len: number, pos: number]) => {
        // (a line of the trace is written in two parts, as a file system may)
        const mine = taking && ours.has(a[0]) && a[3] > 1;
        if (mine) { half++; a[3] >>= 1; }
        const n = real(...a);
        take();
        return n;
      }) as never, async () => {
        let i = 0;
        for (const [runs, stop] of [[["add", "add", "export", "add", "export", "add"], false], [["add", "export", "add"], true], [["add", "export", "export"], false]] as const) {
          const s = await w.serve(data, { trace: traceFiles(traces) });
          taking = true;
          for (const what of runs) if (what === "export") s.runtime.exportTrace(); else { const id = `m${i += 1}`; same((await add(s.url, i % 3 ? "e" : "f", id)).status, 200, `the answer of ${id}`); answered.push(id); }
          await s.idle();
          await s.close({ stop });
          taking = false;
        }
      }))));
      must(taken.size > 60 && half > 12 && answered.length === 7, `${taken.size} runs that were killed, ${half} lines in two parts, and ${answered.length} answers`);
      for (const at of taken.values()) {
        const names = fs.readdirSync(at.traces).map((n) => `${n.replace(/^.*\.(\d+\.viztrace)$/, "$1")} (${fs.statSync(path.join(at.traces, n)).size})`).join(", "), s = await w.serve(at.data, { trace: traceFiles(at.traces) });
        s.runtime.exportTrace();
        same(wrong(s, at.traces, at.ids), null, `the trace of a run that was killed with the files ${names || "(none)"}, and ${at.ids.length} answers, once the next run has exported`);
        await s.close();
      }
    }
    // a disk that is full in the middle of a line, or fails at its sync: the export says so, the file is as it was, the service goes on, and the next export has what this one had not
    const EIO = (what: string) => Object.assign(new Error(`${what}: i/o error`), { code: what });
    for (const [what, over] of [["a line that is cut by a full disk", 0], ["a sync that fails", 1], ["a line that is cut, and cannot be taken off", 2]] as const) {
      const traces = fresh(), data = fresh(), s = await w.serve(data, { trace: traceFiles(traces) }), ids = ["1", "2", "3"];
      await add(s.url, "e", "1");
      let e: unknown;
      const no = (() => { try { s.runtime.exportTrace(); return null; } catch (x) { return (x as { code?: string }).code; } })();
      fs.mkdirSync(traces);
      same([no, s.runtime.exportTrace().entries > 0], ["ENOENT", true], "an export into a folder that is not there, and once it is");
      const file = path.join(traces, fs.readdirSync(traces)[0]!), was = fs.readFileSync(file, "utf8");
      await add(s.url, "e", "2");
      let hit = 0;
      const broken = (name: "writeSync" | "fsyncSync" | "ftruncateSync", f: () => Promise<void>) => patched(name, (real) => ((fd: number, b: Buffer, at: number, len: number, pos: number) => {
        hit++;
        if (name === "writeSync") (real as typeof fs.writeSync)(fd, b, at, len >> 1, pos);
        throw EIO(name === "writeSync" ? "ENOSPC" : "EIO");
      }) as never, f);
      const fails = async () => { try { s.runtime.exportTrace(); } catch (x) { e = x; } };
      await (over === 1 ? broken("fsyncSync", fails) : over === 2 ? broken("writeSync", () => broken("ftruncateSync", fails)) : broken("writeSync", fails));
      const text = fs.readFileSync(file, "utf8");
      must((e as { code?: string } | undefined)?.code === (over === 1 ? "EIO" : "ENOSPC") && hit > 0, `${what}: the export throws ${String(e)}`);
      must(over === 2 ? text.length > was.length && text.startsWith(was) : text === was, `${what}: the file has ${text.length} characters, and had ${was.length}`);
      same((await add(s.url, "e", "3")).status, 200, `${what}: the service goes on`);
      let again: unknown;
      try { s.runtime.exportTrace(); } catch (x) { again = x; }
      if (over === 2) {
        must(/takes no more lines: an earlier one failed/.test(String(again)) && fs.readFileSync(file, "utf8") === text, `${what}: the file takes no line more (${String(again)})`);
        await s.close();
        const next = await w.serve(data, { trace: traceFiles(traces) });
        next.runtime.exportTrace();
        same([fs.readdirSync(traces).length, wrong(next, traces, ids)], [2, null], `${what}: the next run`);
        await next.close();
      } else same([again, wrong(s, traces, ids)], [undefined, null], `${what}: the next export`);
      await s.close();
    }
    // what no export has is in the store: a run that could write no file, one with no trace, and one after them
    {
      const data = fresh(), traces = fresh();
      fs.mkdirSync(traces);
      const one = await w.serve(data, { trace: () => ({ write: () => { throw EIO("ENOSPC"); }, sync: () => {} }) });
      await add(one.url, "e", "1"); await add(one.url, "e", "2");
      let e: unknown;
      try { one.runtime.exportTrace(); } catch (x) { e = x; }
      await add(one.url, "e", "3");
      await one.close();
      const two = await w.serve(data, { trace: traceFiles(traces) });
      const n = two.runtime.exportTrace().entries;
      same([(e as { code?: string }).code, n > 3, wrong(two, traces, ["1", "2", "3"])], ["ENOSPC", true, null], `a run whose file took no line, and the next one, which exports ${n} entries`);
      await two.close();
      const names = fs.readdirSync(traces), three = await w.serve(data, { trace: traceFiles(traces) });
      three.runtime.exportTrace();
      same([names.length, fs.readdirSync(traces).sort().map((f) => f.replace(/^[0-9a-f]+/, "S"))], [1, ["S.1.viztrace", "S.2.viztrace"]], "a file for each run, by the store's id and a number");
      await three.close();
      const e2 = (() => { try { traceFiles(traces)("../up"); return null; } catch (x) { return String(x); } })();
      must(/a store id that is no file name/.test(String(e2)), `a store id that is no file name: ${e2}`);
    }
    // in process: each line is written and synced before the step has any effect, and a line that the disk does not take refuses its step
    {
      const file = `${fresh()}.viztrace`, out: string[] = [], order: string[] = [];
      let full = false, syncs = 0;
      await patched("fsyncSync", (real) => ((fd: number) => { syncs++; order.push("sync"); real(fd); }) as never, () => patched("writeSync", (real) => ((fd: number, b: Buffer, at: number, len: number, pos: number) => { if (full) { real(fd, b, at, len >> 1, pos); throw EIO("ENOSPC"); } order.push("line"); return real(fd, b, at, len, pos); }) as never, async () => {
        const rt = new Runtime(g, { trace: traceFile(file), output: (o) => { order.push("out"); out.push(o.id); } });
        const go = (id: string) => { try { return rt.receive("e", "cli", "Add", [1], { id }).outcome; } catch (x) { return (x as { code?: string }).code; } };
        const first = go("1"), n = fs.readFileSync(file, "utf8").length;
        for (const id of out.splice(0)) rt.settle("e", "cli", id);
        full = true;
        const second = go("2"), now = fs.readFileSync(file, "utf8").length, state = rt.snapshot("e")!.variables.n;
        full = false;
        same([first, second, state, go("2"), rt.snapshot("e")!.variables.n, now > n], ["received", "ENOSPC", 1, "received", 2, true], "a step whose line the disk does not take, and the same message again");
      }));
      same(order.slice(-3), ["line", "sync", "out"], `each line is synced before the message is handed out (${order.join()})`);
      const t = wellFormed(fs.readFileSync(file, "utf8").split("\n").slice(0, -1), { sem });
      must(t.ok && syncs > 3, `the file of a run in process, after a full disk: ${t.ok ? `${syncs} syncs` : `${t.rule}: ${t.why}`}`);
      const e = (() => { try { traceFile(file); return null; } catch (x) { return (x as { code?: string }).code; } })();
      same(e, "EEXIST", "a file that is there");
    }
    // the trace's files that are open: none once the run has ended, or the host has closed the one of a run in process, which takes no line after that. And none where the folder's own sync fails: no file is left, so the next try makes it
    {
      const data = fresh(), traces = fresh(), file = path.join(traces, "one.viztrace"), folder = `${fresh()}.folder`, open = new Map<number, string>(), saw: unknown[] = [];
      fs.mkdirSync(traces);
      fs.writeFileSync(folder, "");
      const tries = <T>(f: () => T): T | string => { try { return f(); } catch (x) { return (x as { code?: string }).code ?? String(x).replace(/^.*(takes no more lines: it was closed)$/, "$1"); } };
      // (a folder is synced where the system can. So that each system plays this, the code is told that it is on such a one, and another file stands for the folder, which not every system opens)
      const on = process.platform, synced = <T>(f: () => T): T => { Object.defineProperty(process, "platform", { value: "linux" }); try { return f(); } finally { Object.defineProperty(process, "platform", { value: on }); } };
      await patched("openSync", (real) => ((f: string, flags: string) => { const fd = f === traces ? real(folder, "r+") : real(f, flags); if (f === traces || f.endsWith(".viztrace")) open.set(fd, path.basename(f)); return fd; }) as never, () => patched("closeSync", (real) => ((fd: number) => { open.delete(fd); real(fd); }) as never, async () => {
        for (const how of ["close", "stop"] as const) {
          const s = await w.serve(data, { trace: traceFiles(traces) });
          await add(s.url, "e", how);
          synced(() => s.runtime.exportTrace());
          const was = open.size;
          if (how === "stop") s.runtime.stop();
          await s.close();
          saw.push(was, open.size);
        }
        same(saw.splice(0), [1, 0, 1, 0], "the trace's files that are open in a run that has exported, and once it has ended");
        const to = synced(() => traceFile(file)), rt = new Runtime(g, { trace: to, output: () => {} }), go = (id: string) => tries(() => rt.receive("e", "cli", "Add", [1], { id }).outcome);
        saw.push(go("1"), open.size);
        to.close();
        saw.push(open.size);
        // (another file may have the number of the one that is closed)
        const size = fs.statSync(file).size, other = path.join(traces, "other"), fd = fs.openSync(other, "wx");
        to.close();
        saw.push(go("2"), rt.snapshot("e")!.variables.n, fs.statSync(file).size - size, fs.statSync(other).size, tries(() => { fs.closeSync(fd); return "open"; }));
        same(saw.splice(0), ["received", 1, 0, "takes no more lines: it was closed", 1, 0, 0, "open"], "a run in process whose file the host closes");
        for (const make of [() => { traceFile(path.join(traces, "two.viztrace")).close(); }, () => { (traceFiles(traces)("S") as { close(): void }).close(); }]) {
          let bad = true;
          await patched("fsyncSync", (real) => ((n: number) => { if (bad) { bad = false; throw EIO("EIO"); } real(n); }) as never, async () => { synced(() => { saw.push(tries(make), open.size, tries(make), open.size); }); });
        }
        same([...saw, fs.readdirSync(traces).filter((n) => /^(two|S)/.test(n)).sort().join()], ["EIO", 0, undefined, 0, "EIO", 0, undefined, 0, "S.1.viztrace,two.viztrace"], "a file whose folder could not be synced, and the next try");
      }));
    }
  },
};

// ---------------------------------------------------------------------------------------------------------------------
type Edit = { file?: string; from: string; to: string };
const MUTATIONS: { name: string; gate: string; edits: Edit[] }[] = [
  { name: "the folder is found again by its name at each use", gate: "reopen", edits: [{ from: "const folder = path.resolve(given)", to: "const folder = given" }, { from: "const real = fs.realpathSync.native(folder);", to: "const real = folder;" }] },
  { name: "the lock is released before the engine is closed", gate: "reopen", edits: [{ from: "closing.pop()!()", to: "(closing.length > 2 ? closing.splice(2, 1)[0]! : closing.pop()!)()" }] },
  { name: "a second start in one process", gate: "busy", edits: [{ from: "export async function lives(o: Owner, known = false): Promise<boolean> {", to: "export async function lives(o: Owner, known = false): Promise<boolean> {\n  if (o.pid === process.pid) return false;" }] },
  { name: "a start that fails keeps the folder", gate: "failed", edits: [{ file: "http.ts", from: 'held.abandon("the start failed"); throw its;', to: "throw its;" }] },
  { name: "a start that fails leaves no stop record", gate: "failed", edits: [{ from: "if (engine.generation() === g) closing.push", to: "if (engine.generation() < 0) closing.push" }] },
  { name: "the handlers are no part of a program", gate: "program", edits: [{ from: "id: sha256([shape, code])", to: "id: sha256([shape])" }] },
  { name: "'replaces' takes any program", gate: "program", edits: [{ from: "if (!other && replaces", to: "if (replaces" }] },
  { name: "'replaces' names no program", gate: "program", edits: [{ from: "replaces === was.id) return;", to: "replaces !== undefined) return;" }] },
  { name: "after an upgrade 'replaces' takes a program with other contracts", gate: "program", edits: [{ from: "const other = differs(", to: "const other = was.vizlang !== is.vizlang ? null : differs(" }] },
  { name: "'replaces' refuses a program with one handler more", gate: "program", edits: [{ from: "is.form ?? {}), values", to: "is.form ?? {}) ?? (was.shape !== is.shape ? \"the shape is another one\" : null), values" }] },
  { name: "things in another order are the same", gate: "program", edits: [{ file: "store/form.ts", from: "had.findIndex((x, i) => x !== has[i])", to: "had.findIndex(() => false)" }] },
  { name: "what a port has besides its contract is not compared", gate: "program", edits: [{ file: "store/form.ts", from: "if (before.length === now.length && before.every(", to: "if (kind === \"ports\" || before.length === now.length && before.every(" }] },
  { name: "the record writes a type in another way", gate: "form", edits: [{ file: "store/form.ts", from: "return `int[${t.lo}..${t.hi}]`", to: "return `int[${t.lo}, ${t.hi}]`" }] },
  { name: "the record says what a port does not have", gate: "form", edits: [{ file: "store/form.ts", from: "...(c.orderNone ? [\"order none\"] : [])", to: "...(c.orderNone ? [\"order none\"] : [\"order fifo\"])" }] },
  { name: "the record has the kinds of which the program has nothing", gate: "form", edits: [{ file: "store/form.ts", from: ".filter(([, things]) => things.length)", to: ".filter(() => true)" }] },
  { name: "the record leaves out the timeouts of a contract", gate: "form", edits: [{ file: "store/form.ts", from: "...(c.timeouts?.get(from) ?? []).map((t) => `${from} after ${t.d}ms ${t.dm} -> ${t.to}`)", to: "" }] },
  { name: "the record has the release of a zone", gate: "form", edits: [{ file: "store/form.ts", from: "zone ${(t.zone as unknown as ZoneRef).name}`", to: "zone ${(t.zone as unknown as ZoneRef).name} ${(t.zone as unknown as ZoneRef).release}`" }] },
  { name: "a kind that a record lacks is not compared", gate: "form", edits: [{ file: "store/form.ts", from: "const a = was[kind] ?? [], b", to: "const a = was[kind] ?? is[kind] ?? [], b" }] },
  { name: "a kind that only the record has is not compared", gate: "form", edits: [{ file: "store/form.ts", from: "new Set([...Object.keys(KINDS), ...Object.keys(was)])", to: "new Set(Object.keys(KINDS))" }] },
  { name: "a program is not asked for again after the fence", gate: "program", edits: [{ from: "if (r === \"ok\") { this.known(); this.begun = true; this.hosted = !!all; }", to: "if (r === \"ok\") this.begun = true;" }] },
  { name: "a store is of the program that fenced it last", gate: "program", edits: [{ file: "store/engine/engine.ts", from: "log.segs.find((s) => s.n === stepped.get(n))", to: "log.segs.filter((s) => s.n !== created).at(-1)" }] },
  { name: "a snapshot does not say whose state it is", gate: "program", edits: [{ file: "store/engine/engine.ts", from: "...(first ? { program: first } : {}), ", to: "" }] },
  { name: "a commit that may be lost is of no program", gate: "program", edits: [{ file: "store/engine/engine.ts", from: "stepped.set(n, Math.max(stepped.get(n) ?? 0, Number(TAIL_RE.exec(name)![1])));", to: "void n;" }] },
  { name: "a program that goes on says nothing", gate: "program", edits: [{ from: "try { this.tell(goesOn); }", to: "try { /* nothing */ }" }] },
  { name: "a notice that a full stack cuts is lost", gate: "program", edits: [{ from: "catch (e) { this.goesOn.set(of!, goesOn); throw e; }", to: "catch (e) { throw e; }" }] },
  { name: "a damaged store is fenced at each start", gate: "damaged", edits: [{ from: "    if (this.met) throw this.met;\n", to: "" }] },
  { name: "a store that names no program is taken", gate: "unusable", edits: [{ from: "if (program !== undefined) readable", to: "if (program) readable" }] },
  { name: "a log that was cut after a clean stop is taken", gate: "damaged", edits: [{ file: "store/engine/engine.ts", from: "if (end && there < end.size)", to: "if (!end && end)" }] },
  { name: "a log that ends within a frame is not told", gate: "damaged", edits: [{ from: "for (const { file, bytes } of this.engine.report.torn)", to: "for (const { file, bytes } of this.engine.report.torn.slice(0, 0))" }] },
  { name: "a log whose run said where it ended is told as cut", gate: "damaged", edits: [{ file: "store/engine/engine.ts", from: "if (!end) torn.push", to: "torn.push" }] },
  { name: "bytes behind a damaged frame are no matter", gate: "behind", edits: [{ file: "store/engine/frame.ts", from: "if (own >= 0) return own < b.length ? own : -1;", to: "if (own >= 0) return -1;" }] },
  { name: "a valid frame behind a damaged one is no matter", gate: "behind", edits: [{ file: "store/engine/engine.ts", from: "if (validAfter(s.buf, s.bad)) throw damage(", to: "if (false) throw damage(" }] },
  { name: "a header behind one that is lost is no matter", gate: "behind", edits: [{ file: "store/engine/frame.ts", from: "if (i !== its && TYPES.has(b[i + 4])) return i;", to: "" }] },
  { name: "the header after a lost filler is another append's", gate: "behind", edits: [{ file: "store/engine/frame.ts", from: "if (p > 0 && H <= p) return p;", to: "if (p > 0) return p;" }] },
  { name: "a header behind zeros that are no filler is the first one's", gate: "names", edits: [{ file: "store/engine/frame.ts", from: "if (p > 0 && H <= p) return p;", to: "" }] },
  { name: "the name of an instance stands in a frame as it is", gate: "names", edits: [{ file: "store/engine/frame.ts", from: "Buffer.from(x, \"utf8\").toString(\"base64url\")", to: "x" }, { file: "store/engine/frame.ts", from: "Buffer.from(name.toString(\"latin1\"), \"base64url\").toString(\"utf8\")", to: "name.toString(\"utf8\")" }, { file: "store/engine/frame.ts", from: "${nameOf(x)}.`, \"latin1\")", to: "${nameOf(x)}.`, \"utf8\")" }, { file: "store/engine/frame.ts", from: "(c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39) || c === 0x2d || c === 0x5f", to: "c !== END" }] },
  { name: "a hash stands in a frame as its 32 bytes", gate: "names", edits: [{ file: "store/engine/frame.ts", from: "Buffer.from(h.digest(\"base64url\"), \"latin1\")", to: "h.digest()" }, { file: "store/engine/frame.ts", from: "const HASH = 43;", to: "const HASH = 32;" }] },
  { name: "a whole frame is looked for within the first one", gate: "names", edits: [{ file: "store/engine/frame.ts", from: "headers(b, own < 0 ? 1 : own)", to: "headers(b, 1)" }] },
  { name: "a later header is looked for within the first frame", gate: "names", edits: [{ file: "store/engine/frame.ts", from: "if (own >= 0) return own < b.length ? own : -1;", to: "if (own >= 0 && own < b.length) return own;" }] },
  { name: "a name in an error is as it is", gate: "said", edits: [{ file: "store/plain.ts", from: "if (!odd.test(line)) return line;", to: "if (line) return line;" }] },
  { name: "the refusal of a unit has the names as they are", gate: "said", edits: [{ file: "durable/index.ts", from: "new Error(plain(`settleUnit: ${unit} is not", to: "new Error(String(`settleUnit: ${unit} is not" }] },
  { name: "a quarantined instance is named as it is", gate: "said", edits: [{ file: "durable/index.ts", from: "new Quarantined(plain(`", to: "new Quarantined(String(`" }] },
  { name: "the values of an error have no name as it is", gate: "said", edits: [{ file: "durable/index.ts", from: "{ code: \"runtime.callers_unnamed\", values: { entity,", to: "{ code: \"runtime.callers_unnamed\", values: { entity: plain(entity)," }] },
  { name: "a later format is damage", gate: "format", edits: [{ file: "store/engine/engine.ts", from: "if (f !== null) throw new EngineError(\"format\"", to: "if (false) throw new EngineError(\"format\"" }] },
  { name: "a damaged number is another format", gate: "format", edits: [{ file: "store/engine/frame.ts", from: "return a.kind === \"short\" || a.kind === \"bad-header\" ? its[3]! : null;", to: "return its[3]!;" }] },
  { name: "a snapshot of a later format is met once the lock is taken", gate: "format", edits: [{ file: "store/engine/engine.ts", from: "its = n > M ? this.segHead(n) : M > 0 ? this.readBase(M) : null;", to: "its = n > M ? this.segHead(n) : null;" }] },
  { name: "a later format is told as damage", gate: "format", edits: [{ file: "store/folder.ts", from: "(e.kind === \"format\" ?", to: "(e.kind !== e.kind ?" }] },
  { name: "a mark is of a later append only when its header holds", gate: "behind", edits: [{ file: "store/engine/frame.ts", from: "if (i !== its && TYPES.has(b[i + 4])) return i;", to: "if (i !== its && [\"frame\", \"cut\", \"bad-hash\"].includes(at(b, i).kind)) return i;" }] },
  { name: "the first append's own mark is another's", gate: "behind", edits: [{ file: "store/engine/frame.ts", from: "if (i !== its && TYPES.has(b[i + 4])) return i;", to: "if (TYPES.has(b[i + 4])) return i;" }] },
  { name: "a header that is cut says nothing of its length", gate: "behind", edits: [{ file: "store/engine/frame.ts", from: "a.kind !== \"bad-header\" && rest", to: "a.kind !== \"bad-header\" && a.kind !== \"short\" && rest" }] },
  { name: "the names of a port and of a read are as they are", gate: "said", edits: [{ file: "index.ts", from: "{ constructor(message: string) { super(plain(message)); } }", to: "{}" }] },
  { name: "an error of the settlement at an adapter has the id as it is", gate: "said", edits: [{ file: "http.ts", from: "new Error(plain(`settleMessage: '${id}'", to: "new Error(String(`settleMessage: '${id}'" }] },
  { name: "a value is shown with the controls that JSON leaves", gate: "said", edits: [{ file: "../lang/ordered.ts", from: "\\x7f-\\x9f\\p{Zl}", to: "\\p{Zl}" }] },
  { name: "a segment below the snapshot is read", gate: "heldover", edits: [{ file: "store/engine/engine.ts", from: "nums(names, SEG_RE).filter((k) => k > M);", to: "nums(names, SEG_RE);" }] },
  { name: "a mark of an earlier run is one of a lost file", gate: "heldover", edits: [{ file: "store/engine/engine.ts", from: "if (top(names, re) > last) return", to: "if (top(names, re) >= 2) return" }] },
  { name: "a date that is none is shown as it is", gate: "said", edits: [{ file: "../lang/dates.ts", from: "`${shownValue(text)} is not a date: write", to: "`'${text}' is not a date: write" }] },
  { name: "the names of a malformed request are as they are", gate: "said", edits: [{ file: "wire.ts", from: "{ constructor(message: string) { super(plain(message)); } }", to: "{}" }] },
  ...(process.platform === "win32" ? [] : [
  { name: "the entry of a new folder is not made durable", gate: "parent", edits: [{ from: "if (!had) { const told = rooted(", to: "if (had) { const told = rooted(" }] },
  { name: "the entry of a folder that was there is taken for durable", gate: "parent", edits: [{ from: "if (!had) { const told = rooted(", to: "if (made) { const told = rooted(" }] },
  { name: "a folder whose entry could not be made durable stays", gate: "parent", edits: [{ from: "if (made) try { files.remove(); }", to: "if (made) try { void files; }" }] },
  { name: "a new folder whose entry is not known to be durable is served", gate: "parent", edits: [{ from: "if (made) throw unusable(folder, `${why}, and", to: "if (made && !why) throw unusable(folder, `${why}, and" }] },
  { name: "a disk that fails at the entry of the folder is only told", gate: "parent", edits: [{ from: "if (!closed && !UNSYNCED.has(code)) throw e;", to: "" }] },
  { name: "a volume is refused for what its parent answers", gate: "parent", edits: [{ from: "if (!made && !files.sameDevice()) return null;", to: "" }] },
  { name: "a file system that syncs no folder is a disk that fails", gate: "parent", edits: [{ from: "if (!closed && !UNSYNCED.has(code)) throw e;", to: "if (!closed) throw e;" }] },
  { name: "a folder that is another's now is taken away", gate: "parent", edits: [{ from: "remove(): void { this.change(() => { fs.rmdirSync(this.real); }); }", to: "remove(): void { fs.rmdirSync(this.real); }" }] }]),
  { name: "files that were deleted are a later run", gate: "ends", edits: [{ from: "return [\"failed\", new Error(plain(`${what}${what", to: "return [\"fenced\", new Error(plain(`${what}${what" }] },
  { name: "the log is read once, whatever goes meanwhile", gate: "ends", edits: [{ file: "store/engine/engine.ts", from: "if (!gens || gens[0] === undefined) continue;", to: "if (!gens || gens[0] === undefined) return null;" }] },
  { name: "a log that cannot be read whole has no later run", gate: "ends", edits: [{ from: "return [\"fenced\", coded(\"runtime.store_taken_unknown\", `${what}${more}; whether", to: "return [\"failed\", coded(\"runtime.store_taken_unknown\", `${what}${more}; whether" }] },
  { name: "a failure is told without a look for a later run", gate: "ends", edits: [{ from: "      const its = this.engine.heir();\n", to: "      const its = cause === undefined ? this.engine.heir() : null;\n" }] },
  { name: "a full stack hides who has the folder", gate: "ends", edits: [{ from: "if (!last) return null;", to: "if (!last && !ownError(e)) return null;" }] },
  { name: "a close hides an end that the store knows", gate: "endings", edits: [{ file: "ends.ts", from: "finish(held.ending(), o)", to: "finish({ why: \"closed\" }, o)" }] },
  { name: "a close asks who has the folder once it has stopped the run", gate: "endings", edits: [{ file: "ends.ts", from: "finish(held.ending(), o)", to: "finish(undefined, o)" }] },
  { name: "a close hides an end that comes as it closes", gate: "ends", edits: [{ file: "ends.ts", from: "how ?? held.ending() ??", to: "how ??" }] },
  { name: "an end by itself has no notice", gate: "ends", edits: [{ file: "ends.ts", from: "    told(last, open);\n", to: "" }] },
  { name: "an end that comes as the host closes has no notice", gate: "ends", edits: [{ file: "ends.ts", from: "    told(last, open);\n", to: "    if (how) told(last, open);\n" }] },
  { name: "a service that has ended writes into its folder", gate: "after", edits: [{ from: "if (this.over) throw ended(this.real);", to: "" }, { from: "  private on<T>(f: () => T): T {\n    if (this.closed) throw ended(this.folder);\n", to: "  private on<T>(f: () => T): T {\n" }, { file: "store/engine/engine.ts", from: "open(): void { if (this.closed)", to: "open(): void { if (this.closed && this.g < 0)" }] },
  { name: "the files of a folder that was given back can be reached", gate: "after", edits: [{ from: "if (this.over) throw ended(this.real);", to: "" }] },
  { name: "a stop of a service that has ended is said to be of a closed engine", gate: "after", edits: [{ from: "    if (this.closed) throw ended(this.folder);\n    const reason", to: "    const reason" }] },
  { name: "the end is told before the folder is free", gate: "again", edits: [{ file: "ends.ts", from: "    for (const e of held.close())", to: "    told(last, open);\n    for (const e of held.close())" }, { file: "ends.ts", from: "    told(last, open);\n    return last;", to: "    return last;" }] },
  { name: "the folder and the notice wait for a connection that the host has upgraded", gate: "again", edits: [{ file: "ends.ts", from: "    if (!last) late ??=", to: "    if (last) late ??=" }] },
  { name: "a run that goes on as its adapter closes loses its folder", gate: "again", edits: [{ file: "ends.ts", from: "if (how || o?.stop !== false) soon(how);", to: "soon(how);" }] },
  { name: "a close hides an error whose asking a full stack cut", gate: "endings", edits: [{ from: "(beaten || !none ?", to: "(beaten ?" }] },
  { name: "a close hides an end that is asked for", gate: "endings", edits: [{ from: "const its = this.asking ?? (", to: "const its = (" }] },
  { name: "a peer's word that comes as it is asked is dropped", gate: "endings", edits: [{ from: "this.asking.peer ||= peer; ", to: "" }] },
  { name: "the error of a step has a text that was thrown as it is", gate: "said", edits: [{ file: "index.ts", from: "describeThrown(cause) : plain(`the step threw ${describeThrown(cause)}`));", to: "describeThrown(cause) : `the step threw ${describeThrown(cause)}`);" }] },
  { name: "the refusal of a folder has its text as it is", gate: "said", edits: [{ from: "new RuntimeError(plain(`the folder ${JSON.stringify(folder)} ${text}`)", to: "new RuntimeError(String(`the folder ${JSON.stringify(folder)} ${text}`)" }] },
  { name: "a host that takes a step as it is told that the program goes on is told again", gate: "program", edits: [{ from: "if (goesOn) { this.goesOn.delete(of!); try { this.tell(goesOn); }", to: "if (goesOn) { try { this.tell(goesOn); this.goesOn.delete(of!); }" }] },
  { name: "an error of the runtime is escaped again in a report", gate: "said", edits: [{ file: "index.ts", from: "whole ? bare(textOf(v, room)) : textOf(v, room)", to: "textOf(v, room)" }] },
  { name: "a disk that is good again a moment later is not asked", gate: "ends", edits: [{ from: "if (!last) return null;", to: "if (!last && ownError(e)) return null;" }] },
  { name: "an owner whose pid alone is known is known to live", gate: "unowned", edits: [{ from: "return o.pipe ? answers(o.nonce) : !known;", to: "return o.pipe ? answers(o.nonce) : true;" }] },
  { name: "it is asked once more, and at once", gate: "ends", edits: [{ from: "const AGAIN = [0, 50, 100, 200, 400, 800];", to: "const AGAIN = [0];" }] },
  { name: "it is asked for ever", gate: "ends", edits: [{ from: "k + 1 === AGAIN.length", to: "k < 0" }] },
  { name: "a later turn that was refused is waited for", gate: "ends", edits: [{ from: "    this.timer = setTimeout(", to: "    this.asking = its;\n    this.timer = setTimeout(" }] },
  { name: "a stop as it is asked hides what stopped the run", gate: "ends", edits: [{ from: "else if (this.asking || this.engine.beaten)", to: "else if (this.engine.beaten)" }] },
  { name: "a stop as it is asked hides that its record could not be written", gate: "ends", edits: [{ from: "this.asking.more += more; ", to: "" }] },
  { name: "a peer's word is not known from an end of this run's own", gate: "ends", edits: [{ from: "this.stopped(why, e, more, peer);", to: "this.stopped(why, e, more);" }] },
  { name: "the code of a later run that has ended is that of one that serves", gate: "ends", edits: [{ from: "its.ended ? \"runtime.store_taken_ended\" : \"runtime.store_taken\"", to: "\"runtime.store_taken\"" }] },
  { name: "the code of what is not known is that of a later run", gate: "ends", edits: [{ from: "coded(\"runtime.store_taken_unknown\", `${what}${more}; whether", to: "coded(\"runtime.store_taken\", `${what}${more}; whether" }] },
  { name: "the code of a peer's word is that of a later run in the folder", gate: "ends", edits: [{ from: "coded(\"runtime.store_taken_unknown\", `${what}${more}; no later", to: "coded(\"runtime.store_taken\", `${what}${more}; no later" }] },
  { name: "a run of a later version has no code", gate: "format", edits: [{ from: "coded(\"runtime.store_taken\", `a later version of vizlang has the folder${met}`, { folder: this.folder }, cause)", to: "new Error(`a later version of vizlang has the folder${met}`)" }] },
  { name: "an own error as the hand-offs end leaves the store unstopped", gate: "ends", edits: [{ file: "durable/index.ts", from: "} finally { try { this.store.stop(this.g, { reason, nonce: this.nonce, effects }); } finally { this.closeTrace(); } }", to: "} finally { /* nothing */ }\n    this.store.stop(this.g, { reason, nonce: this.nonce, effects });" }] },
  { name: "the end of a fenced run hangs on its stop", gate: "ends", edits: [{ from: "if (this.engine.beaten && !this.ended) setImmediate(", to: "if (!this.g) setImmediate(" }, { from: "the run ends all the same)\n    if (r === \"fenced\") setImmediate(", to: "the run ends all the same)\n    if (!this.g) setImmediate(" }] },
  { name: "a later run that has ended is told as one that serves", gate: "ends", edits: [{ file: "store/engine/engine.ts", from: "ended: g > 0, lock }", to: "ended: false, lock }" }] },
  { name: "that a later run has ended is said by the first list", gate: "ends", edits: [{ file: "store/engine/engine.ts", from: "if (g && !names.includes(`STOP-${g}`)) return { g, ended: false, lock: 0 };", to: "if (g) return { g, ended: names.includes(`STOP-${g}`), lock: 0 };" }] },
  { name: "a run that has its lock alone is not seen", gate: "ends", edits: [{ file: "store/engine/engine.ts", from: "lock = its > (g || this.g) &&", to: "lock = its < 0 &&" }] },
  { name: "a run that has its lock alone is seen only after one that has ended", gate: "ends", edits: [{ file: "store/engine/engine.ts", from: "return g || lock ?", to: "return g ?" }] },
  { name: "a lock that is released is one of a run", gate: "ends", edits: [{ file: "store/engine/engine.ts", from: "!names.includes(`LOCK-${its}.released`)", to: "!names.includes(\"\")" }] },
  { name: "an owner that cannot be told from another process is known to live", gate: "ends", edits: [{ from: "lives(ownerOf(files.read(`LOCK-${n}`)), true)", to: "lives(ownerOf(files.read(`LOCK-${n}`)))" }] },
  { name: "an owner that lives is told as not known", gate: "ends", edits: [{ from: "if (is) return [", to: "if (is && !its) return [" }] },
  { name: "nobody waits for the answer of an owner", gate: "ends", edits: [{ from: "if (is === undefined && !last) return null;", to: "" }] },
  { name: "an own error as it is asked again is nobody's", gate: "ends", edits: [{ from: "} catch { this.anew(its, k + 1); }", to: "} finally { /* nothing */ }" }] },
  { name: "an own error as a stopped run is asked for ends nothing", gate: "ends", edits: [{ from: "if (!this.last) throw e; this.anew(its, 0);", to: "throw e;" }] },
  { name: "after an own error it is asked in this turn alone", gate: "ends", edits: [{ from: "if (k < AGAIN.length) try {", to: "if (k < 0) try {" }] },
  { name: "after an own error it is asked in a later turn or not at all", gate: "ends", edits: [{ from: "try { const now = this.answer(its, true); if (now) this.over(...now); } catch { /* see above */ }", to: "" }] },
  { name: "a later version is a damage", gate: "format", edits: [{ from: "if (e instanceof EngineError && e.kind === \"format\") return", to: "if (!e) return" }] },
  { name: "a stop by the host is a later run", gate: "ends", edits: [{ from: "else if (reason !== CLEAN_STOP) this.stopped(", to: "else if (reason) this.stopped(" }] },
  { name: "a stop record that could not be written is no end of its own", gate: "ends", edits: [{ from: "else if (!wrote) this.stopped(", to: "else if (!wrote && !reason) this.stopped(" }] },
  { name: "a later run hides that the stop record could not be written", gate: "ends", edits: [{ from: "this.stopped(CHANGED, e, `${peer ? `; ${why}` : \"\"}${more}`, peer);", to: "this.beaten();" }] },
  { name: "an error of the runtime's own is one of the files", gate: "ends", edits: [{ from: "(ownError(e) ? ", to: "(!e ? " }] },
  { name: "a question of the runtime that finds another folder ends nothing", gate: "moved", edits: [{ from: "stops() { return this.on(() => this.engine.stops()); }", to: "stops() { return this.engine.stops(); }" }] },
  { name: "a name that another folder has not is taken for not there", gate: "moved", edits: [{ from: "catch (e) { this.same(); throw e; } this.same(); return v;", to: "catch (e) { throw e; } this.same(); return v;" }] },
  { name: "a folder that was seen to be another is forgotten", gate: "moved", edits: [{ from: "if (lost) { this.over(\"failed\", lost); throw lost; }", to: "" }] },
  { name: "a compaction that a later run fenced ends nothing", gate: "idle", edits: [{ from: "\n    if (r === \"fenced\") this.beaten();\n", to: "\n" }] },
  { name: "a start that fails after its lock keeps it", gate: "locks", edits: [{ file: "store/engine/lock.ts", from: "try { release(fs, g, o.nonce); }", to: "try { /* kept */ }" }] },
  { name: "a mark with no lock is of the next lock", gate: "locks", edits: [{ file: "store/engine/lock.ts", from: "(n.endsWith(\".released\") ? leftover(n) : 0)", to: "0 * n.length" }] },
  { name: "the index of a commit that is on the disk is made outside the panic", gate: "cut", edits: [{ file: "store/engine/engine.ts", from: "      this.idx.apply(x, t); // step 6\n", to: "" }, { file: "store/engine/engine.ts", from: "    return ok ? \"ok\" : \"fenced\";", to: "    if (ok) this.idx.apply(x, t);\n    return ok ? \"ok\" : \"fenced\";" }] },
  // (the texts of an object are several calls of `JSON.stringify` in a row, and the gate has an error at each third call of a compaction. A number makes none)
  { name: "the segment of a compaction is this run's before its size", gate: "cut", edits: [{ file: "store/engine/engine.ts", from: "this.made = -1; this.n++; this.size = this.acked = size;", to: "this.made = -1; this.n++; this.size = this.acked = encodeFrame(FT.SEG, \"\", { g: this.g, nonce: this.o.nonce, store: this.storeId }).length > 0 ? size : 0;" }] },
  { name: "a compaction that stops leaves its segment open", gate: "cut", edits: [{ file: "store/engine/engine.ts", from: "try { this.shut(\"made\"); } finally { this.shut(\"old\"); }", to: "this.shut(\"old\");" }] },
  { name: "an error once the next segment is the run's own leaves the one before it open", gate: "cut", edits: [{ file: "store/engine/engine.ts", from: "try { this.shut(\"made\"); } finally { this.shut(\"old\"); }", to: "this.shut(\"made\");" }] },
  { name: "an error after a commit that stands is that of the commit", gate: "cut", edits: [{ from: "if (r === \"ok\" || r === \"full\") try { this.after(r, of); } catch { /* the next commit asks again */ }", to: "if (r === \"ok\" || r === \"full\") this.after(r, of);" }] },
  { name: "the folders of the system are known by their case", gate: "first", edits: [{ from: "SYSTEMS.has(x.toLowerCase())", to: "[\"lost+found\", \"System Volume Information\", \"$RECYCLE.BIN\"].includes(x)" }] },
  { name: "a file with the name of a folder of the system is none of others", gate: "first", edits: [{ from: "SYSTEMS.has(x.toLowerCase()) && isFolder(x)", to: "SYSTEMS.has(x.toLowerCase())" }] },
  { name: "a missing folder is made without create", gate: "first", edits: [{ file: "store/folder.ts", from: "if (!create) throw missing(folder);", to: "" }] },
  { name: "a folder that is there is made all the same", gate: "first", edits: [{ from: "if (!its) {", to: "if (!its || create) {" }, { from: "its = there();\n      if (!its) throw", to: "throw" }] },
  { name: "a folder that another start has just made is not found", gate: "first", edits: [{ from: "its = there();\n      if (!its) throw", to: "throw" }] },
  { name: "the folders of the system at the root of a volume are files of others", gate: "first", edits: [{ from: "SYSTEMS.has(x.toLowerCase())", to: 'x === "lost+found"' }] },
  { name: "a folder that holds no store begins one without create", gate: "first", edits: [{ file: "store/folder.ts", from: "if (!had && !create) {", to: "if (false) {" }] },
  { name: "a first start that lives is told as no store", gate: "first", edits: [{ file: "store/folder.ts", from: "if (owner) throw inUse(", to: "if (false) throw inUse(" }] },
  { name: "a store whose files went before the lock begins anew", gate: "first", edits: [{ file: "store/folder.ts", from: "if (!hasLog(files) && (had || !create)) throw", to: "if (false) throw" }] },
  { name: "a store whose files went before the fence begins anew", gate: "first", edits: [{ file: "store/folder.ts", from: "if (gone) throw (this.met = gone);", to: "" }] },
  { name: "files of others beside no store are told as none", gate: "first", edits: [{ file: "store/folder.ts", from: "const had = stored(folder, files.list());", to: "let had = false; try { had = stored(folder, files.list()); } catch (e) { if (create) throw e; }" }] },
  { name: "a lock file and no store is told as any", gate: "first", edits: [{ file: "store/folder.ts", from: "const locks = files.list().some((n) => n.startsWith(\"LOCK-\"));", to: "const locks = false;" }] },
  { name: "create is anything that is true", gate: "first", edits: [{ file: "http.ts", from: "if (create !== undefined && typeof create !== \"boolean\")", to: "if (false)" }] },
  { name: "a store and a generation of the host are passed over", gate: "first", edits: [{ file: "http.ts", from: "for (const k of [\"store\", \"generation\"])", to: "for (const k of [] as string[])" }] },
  { name: "a store of the host is taken", gate: "first", edits: [{ file: "http.ts", from: "if (ownStore.has(opts))", to: "if (ownStore.has(opts) || (opts as { store?: unknown }).store !== undefined)" }] },
  { name: "a stop record does not say what is behind", gate: "behind", edits: [{ file: "store/engine/engine.ts", from: "const after = end ? -1 :", to: "const after =" }] },
  { name: "a damaged last frame is not there", gate: "torn", edits: [{ file: "store/engine/engine.ts", from: "there = s.bad + t.end;", to: "" }] },
  { name: "the end of a log is asked for again once it is sealed", gate: "torn", edits: [{ file: "store/engine/engine.ts", from: "    // the seals: every segment it read and found unsealed is made", to: "    for (const s of log.segs) if (s.n !== created && (ended(s)?.size ?? 0) > valid.get(s.n)!) if (!toSeal.includes(s)) throw damage(segName(s.n));\n    // the seals: every segment it read and found unsealed is made" }] },
  { name: "a lock is taken as it is", gate: "damaged", edits: [{ file: "store/engine/lock.ts", from: "if (!valid) throw", to: "if (!valid && !o) throw" }] },
  { name: "a release mark by one that does not hold the lock", gate: "locks", edits: [{ file: "store/engine/lock.ts", from: "if (!mine) return;", to: "" }] },
  { name: "a stop record for the generation of another run", gate: "locks", edits: [{ file: "store/engine/engine.ts", from: "if (this.g === 0 && this.another(g)) return;", to: "" }] },
  { name: "a run whose disk failed does not say where its log ended", gate: "disk", edits: [{ file: "store/engine/engine.ts", from: "ours = g === this.g && this.F === g;", to: "ours = g === this.g && this.F === g && !this.broken;" }] },
  { name: "a run says that its log ended with what it did not answer", gate: "disk", edits: [{ file: "store/engine/engine.ts", from: "this.end(this.storeId, g, this.n, this.acked)", to: "this.end(this.storeId, g, this.n, this.acked + 1)" }] },
  { name: "a full disk is no cause of a log that is cut", gate: "disk", edits: [{ from: ", or a disk that was full or failed: then", to: ": then" }] },
  { name: "a lock file that cannot be read is a damaged store", gate: "damaged", edits: [{ from: "if (e instanceof SyntaxError) throw unlocked(folder,", to: "if (e instanceof SyntaxError) throw damaged(folder," }] },
  { name: "a damaged stop record refuses a store", gate: "damaged", edits: [{ file: "store/engine/engine.ts", from: "return was?.hash === this.end(store, g, n as number, size as number).hash ?", to: "return was?.hash ?" }] },
  { name: "a store whose log is gone begins again", gate: "damaged", edits: [{ from: "if (lost) throw", to: "if (lost === \"\") throw" }] },
  { name: "a store begun again in silence", gate: "damaged", edits: [{ from: "if (fresh && !second) notices.push(", to: "if (false) notices.push(" }] },
  { name: "a commit that may be lost is no matter", gate: "torn", edits: [{ from: "return this.engine.quarantined(of); }", to: "return []; }" }] },
  { name: "the runtime does not ask for them", gate: "torn", edits: [{ file: "durable/index.ts", from: "this.store.quarantined?.() ?? []", to: "[] as { x: string; why: string }[]" }] },
  { name: "a store among other files", gate: "unusable", edits: [{ from: "if (other !== undefined) throw", to: "if (other === \"\") throw" }] },
  { name: "a store of a later version is read", gate: "format", edits: [{ from: "if (is.format !== 1)", to: "if (!is.format)" }] },
  { name: "a link that is not exclusive", gate: "unusable", edits: [{ from: "if (twice) return", to: "if (!twice && twice) return" }] },
  { name: "a trial that another run disturbs says that the folder is no good", gate: "unusable", edits: [{ from: 'if (!["ENOENT", "EPERM"].includes(codeOf(e) ?? "") || k === 8)', to: 'if (codeOf(e) !== "ENOENT" || k === 8)' }] },
  { name: "one link that is refused says that there are none", gate: "unusable", edits: [{ from: "if (k < 2 && why?.includes(NO_LINK)) continue;", to: "" }] },
  { name: "a link count that says nothing", gate: "unusable", edits: [{ from: "nlink === 0 ? null", to: "nlink >= 0 ? null" }] },
  { name: "no compaction", gate: "compact", edits: [{ from: 'if (now || (!missing.size && log > Math.max(this.floor, base, full ? 0 : this.wait))) this.soon();', to: 'if (log < 0) this.soon();' }] },
  { name: "the log after a compaction counts as before it", gate: "compact", edits: [{ file: "store/engine/engine.ts", from: "this.files.set(this.n, made(size));", to: "this.files.set(this.n, made(size, { added: [...this.files.values()].reduce((n, b) => n + b.added, 0) }));" }] },
  { name: "the generation is the lock's alone", gate: "locks", edits: [{ from: "above: reader.last()", to: "above: 0" }] },
  { name: "a fenced run goes on in silence", gate: "fenced", edits: [{ from: 'else if (this.asking || this.engine.beaten) this.stopped(CHANGED, e, `${peer ? `; ${why}` : ""}${more}`, peer);', to: 'else if (this.engine.beaten) void this.beaten;' }, { from: 'private beaten(): void { this.stopped(CHANGED); }', to: 'private beaten(): void { /* nothing */ }' }] },
  { name: "a run whose disk failed goes on", gate: "disk", edits: [{ from: 'else if (its !== undefined && its !== null) this.stopped(', to: 'else if (!this) this.stopped(' }] },
  { name: "a link is followed again at each use", gate: "moved", edits: [{ from: "const real = fs.realpathSync.native(folder);", to: "const real = folder;" }, { from: "if (idOf(this.real) === this.id) return;", to: "if (this.real) return;" }] },
  { name: "a folder that is another is not seen", gate: "moved", edits: [{ from: "if (idOf(this.real) === this.id) return;", to: "if (this.real) return;" }] },
  { name: "a name is changed in a folder that nobody looked at", gate: "moved", edits: [{ from: "this.told(() => { this.same(); return f(); })", to: "this.told(() => f())" }] },
  { name: "no room for a compaction ends the run", gate: "room", edits: [{ file: "store/engine/engine.ts", from: "if (this.linked || !noRoom(e)) throw e;\n        this.drop(tmp);", to: "throw e;" }] },
  { name: "a compaction that found no room is tried at each step", gate: "room", edits: [{ from: "if (this.engine.full) this.idles(more); else this.wait = more;", to: "void more;" }] },
  { name: "the part of a file that found no room stays", gate: "room", edits: [{ file: "store/engine/fs.ts", from: "if (!made) try", to: "if (made && !made) try" }, { file: "store/engine/engine.ts", from: "        this.drop(tmp);\n        this.twin", to: "        this.twin" }] },
  { name: "what a killed run left stays until the fence", gate: "room", edits: [{ from: "    await sweep(files, alive);\n", to: "" }] },
  { name: "a file that is held ends the run", gate: "held", edits: [{ file: "store/engine/fs.ts", from: '["EBUSY", "EACCES"].includes', to: '["held"].includes' }] },
  { name: "the segments after one that is held are deleted", gate: "held", edits: [{ file: "store/engine/engine.ts", from: "covered.findIndex((k) => this.only.has(k) || !this.drop(segName(k)));", to: "covered.map((k) => this.only.has(k) || !this.drop(segName(k))).indexOf(true);" }] },
  { name: "a temporary name that is left counts as the segment's", gate: "held", edits: [{ file: "store/engine/engine.ts", from: "st.nlink < this.links", to: "st.nlink < 1" }] },
  { name: "a file that is held is not told", gate: "held", edits: [{ from: "const first = !this.named.has(name),", to: "const first = false," }] },
  { name: "a run leaves no mark that it fenced", gate: "kills", edits: [{ from: 'if (r === "ok") this.on(() => { this.engine.mark(); });', to: "" }] },
  { name: "the mark is made before the fence", gate: "kills", edits: [{ from: "    const r = this.on(() => (all ? this.engine.fenceFor(h, all) : this.engine.fence(h, of)));\n", to: "    fs.writeFileSync(path.join((this.engine as unknown as { fs: RealFS }).fs.dir, `RUN-${h}`), \"\");\n    const r = this.on(() => (all ? this.engine.fenceFor(h, all) : this.engine.fence(h, of)));\n    fs.rmSync(path.join((this.engine as unknown as { fs: RealFS }).fs.dir, `RUN-${h}`));\n" }] },
  { name: "a snapshot whose next segment is gone is the whole store", gate: "kills", edits: [{ file: "store/engine/engine.ts", from: "if (M > 0 && n <= M) return", to: "if (M < 0) return" }] },
  { name: "a side file says nothing of the log", gate: "torn", edits: [{ file: "store/engine/engine.ts", from: "if (K > 0 && K >= n) return", to: "if (K < 0) return" }] },
  { name: "a file that is held is told each time", gate: "held", edits: [{ from: "const first = !this.named.has(name),", to: "const first = true," }] },
  { name: "the files that one keeps are told once", gate: "held", edits: [{ from: "        this.more = 2 * kept;\n", to: "        this.more = Infinity;\n" }] },
  { name: "the files that one keeps are told at each compaction", gate: "held", edits: [{ from: "        this.more = 2 * kept;\n", to: "" }] },
  { name: "the spaces of a handler are no part of it", gate: "program", edits: [{ from: 'String(f).replaceAll("\\r\\n", "\\n")', to: 'String(f).replace(/\\s+/g, "")' }] },
  { name: "an error of the disk late in a start has no code", gate: "faults", edits: [{ from: "if (of) return of instanceof RuntimeError ? of : ofDisk(folder, of, kb);", to: "" }] },
  { name: "a file is read by one call of Node", gate: "parts", edits: [{ file: "store/engine/fs.ts", from: '    const fd = fs.openSync(this.p(name), "r");\n    try {\n      const all', to: '    if (name) return fs.readFileSync(this.p(name));\n    const fd = fs.openSync(this.p(name), "r");\n    try {\n      const all' }] },
  { name: "a part is of more than Node takes", gate: "parts", edits: [{ file: "store/engine/fs.ts", from: "const PART = 2 ** 30;", to: "const PART = 2 ** 31;" }] },
  { name: "each part is read from the start of the file", gate: "parts", edits: [{ file: "store/engine/fs.ts", from: "Math.min(PART, all.length - off), off);", to: "Math.min(PART, all.length - off), 0);" }] },
  { name: "a file is read by its first part alone", gate: "parts", edits: [{ file: "store/engine/fs.ts", from: "for (let n = 1; n > 0 && off < all.length; off += n)", to: "for (let n = 1; n > 0 && off === 0 && all.length > 0; off += n)" }] },
  { name: "a file is written by one call", gate: "parts", edits: [{ file: "store/engine/fs.ts", from: "Math.min(PART, data.length - off)", to: "data.length - off" }] },
  { name: "a run that ended by itself keeps its port", gate: "disk", edits: [{ file: "ends.ts", from: "const done = its.close(o);", to: 'const done = how?.why === "failed" ? undefined : its.close(o);' }] },
  ...(process.platform === "win32" ? [{ name: "a pid is its process for ever (Windows)", gate: "owner", edits: [{ from: "return o.pipe ? answers(o.nonce) : !known;", to: "return true;" }] }] : []),
  ...(process.platform === "linux" ? [{ name: "a pid is its process for ever (Linux)", gate: "owner", edits: [{ from: "now.id === o.proc && !now.gone", to: "!now.gone" }] },
    { name: "a folder that the look at a lock finds to be another is told as a lock not known to live (Linux)", gate: "endings", edits: [{ from: "this.end(lost ? {", to: "this.end(lost && !this.g ? {" }] }] : []),
  { name: "a process that ended and is not reaped lives", gate: "owner", edits: [{ from: 'gone: f[0] === "Z" || f[0] === "X"', to: "gone: false" }] },
  { name: "a folder of several components is served as one", gate: "components", edits: [{ from: "if (recorded.length) throw shared(", to: "if (!folder) throw shared(" }] },
  { name: "a component that the folder has not is begun in silence", gate: "components", edits: [{ from: "if (has.length && more.length && !create) throw", to: "if (!folder) throw" }] },
  { name: "what a start makes is not said", gate: "components", edits: [{ from: "first), ...more.filter((name) => name !== first)], made: more,", to: "first), ...more.filter((name) => name !== first)], made: [],"}] },
  { name: "a service that was alone is another component than the one of its name", gate: "components", edits: [{ from: "has = [one[0]];", to: "has = [];" }] },
  { name: "a component that is none of those given is passed over", gate: "components", edits: [{ from: "if (!one) throw refused(", to: "if (!one) return { served: [], options: {}, components: [], made: [] }; if (!folder) throw refused(" }] },
  { name: "the program of the first component alone is asked for", gate: "components", edits: [{ from: "for (const [name, check] of this.checks)", to: "for (const [name, check] of [...this.checks].filter(([k]) => k === undefined))" }] },
  { name: "the way to go on is not said for a component", gate: "components", edits: [{ from: "give: (id) => `{ ${JSON.stringify(name)}: ${JSON.stringify(id)} }`", to: "give: (id) => JSON.stringify(id)" }] },
  { name: "'replaces' is of every component", gate: "components", edits: [{ from: "Object.hasOwn(replaces, name) ? replaces[name] : undefined", to: "Object.values(replaces)[0]" }] },
  { name: "a component that stops ends the run", gate: "components", edits: [{ from: "if (this.engine.serving().some((c) => c !== of) && !reason.endsWith(REFUSED)) {", to: "if (!this.g) {" }] },
  { name: "the word of a peer is of one component", gate: "components", edits: [{ from: "some((c) => c !== of) && !reason.endsWith(REFUSED)) {", to: "some((c) => c !== of)) {" }] },
  { name: "the host's fence is the start of the first component", gate: "components", edits: [{ file: "store/engine/engine.ts", from: "this.served.set(of, null); this.early.add(of); }", to: "this.served.set(of, null); }" }] },
  { name: "the stop record waits for those alone that have begun", gate: "components", edits: [{ file: "store/engine/engine.ts", from: "if (r === \"ok\") for (const of of all) { this.served.set(of, null); this.early.add(of); }", to: "if (r === \"ok\") this.served.clear();" }] },
  { name: "a component begins after its stop", gate: "components", edits: [{ file: "store/engine/engine.ts", from: "      this.early.delete(of);\n", to: "" }] },
  { name: "the host's fence asks for no program", gate: "components", edits: [{ from: "if (all && !this.looked) this.look(all[0]);", to: "" }] },
  { name: "a second fence of the host is the start of a component", gate: "components", edits: [{ from: "if (this.begun) return all ? \"ok\" : this.on(", to: "if (this.begun) return this.on(" }] },
  { name: "a look after the host's fence has no times", gate: "components", edits: [{ from: "logs: () => this.logs(), times: () => this.times() };", to: "logs: () => this.logs() };" }] },
  { name: "a look after the host's fence says another store", gate: "components", edits: [{ from: "return { id: () => this.id(), list:", to: "return { id: () => \"\", list:" }] },
  { name: "a new folder of several components is told by the store", gate: "components", edits: [{ from: "if (fresh && !second) notices.push(", to: "if (fresh) notices.push(" }] },
  { name: "a look after the host's fence reads the whole log", gate: "components", edits: [{ from: "(this.checks.size > 1 || this.hosted)) return", to: "this.checks.size > 1) return" }] },
  { name: "each component that begins fences the store", gate: "components", edits: [{ from: "if (this.begun) return all ? \"ok\" : this.on(() => this.engine.fence(h, of));", to: "" }] },
  { name: "the damaged commit of one component stops all", gate: "components", edits: [{ from: "return this.engine.quarantined(of); }", to: "return [undefined, \"mail\"].flatMap((c) => this.engine.quarantined(c)); }" }] },
  { name: "a second name is not tried", gate: "components", edits: [{ from: "const why = probe(files, nonce, second);", to: "const why = probe(files, nonce);" }] },
  { name: "the room that a killed run kept stays until the fence", gate: "components", edits: [{ from: "/^(?:tmp-(?=\\d+-)|ROOM-(?=\\d+$))(\\d+)/", to: "/^(?:tmp-(?=\\d+-))(\\d+)/" }] },
  { name: "a damaged record of nothing that was there is not told", gate: "components", edits: [{ from: "of this.engine.report.empty)", to: "of this.engine.report.empty.slice(0, 0))" }] },
  { name: "the room that a start needs is not said", gate: "components", edits: [{ from: "[\"ENOSPC\", \"EDQUOT\"].includes(codeOf(e) ?? \"\")", to: "!codeOf(e)" }] },
  { name: "the room that a start needs is said without its programs", gate: "components", edits: [{ from: "    kb = LEAST + Math.ceil(", to: "    void Math.ceil(" }] },
  { name: "on a full disk the files wait for as much as on another", gate: "components", edits: [{ from: "this.engine.full ? COMPACT.full : COMPACT.floor", to: "COMPACT.floor" }] },
  { name: "the files of bodies that are of no use count for nothing", gate: "components", edits: [{ file: "store/engine/engine.ts", from: "k <= this.covered && b.named && !b.count ? b.size + b.rest : 0", to: "0" }] },
  { name: "on a full disk the files are written anew again and again, with nothing added", gate: "components", edits: [{ file: "store/engine/engine.ts", from: "this.files.set(this.n, made(size));", to: "this.files.set(this.n, made(size, { added: size }));" }] },
  { name: "what a compaction cost that was not made says nothing of the next try", gate: "components", edits: [{ from: "Math.max(this.floor, base, need) / 4", to: "Math.max(this.floor, base) / 4" }] },
  { name: "an answer that the disk is full asks for nothing that makes room", gate: "components", edits: [{ from: "if (r === \"full\") { this.grown(); return; }", to: "if (r === \"full\") return;" }] },
  { name: "a start on a full disk asks for nothing that makes room", gate: "components", edits: [{ from: " if (r === \"ok\" && this.engine.full) this.grown();", to: "" }] },
  { name: "a long message that finds no room beside the reserve asks for nothing", gate: "components", edits: [{ file: "store/engine/engine.ts", from: "{ this.cramped = true; return \"full\"; } this.long = Infinity;", to: "return \"full\"; this.long = Infinity;" }] },
  { name: "what found no room is tried again at each answer", gate: "components", edits: [{ from: "full && !tight && this.engine.vain < this.idle &&", to: "full && !tight && this.idle < 0 &&" }] },
  { name: "what found no room is never tried again", gate: "components", edits: [{ from: "this.idle = lack ? vain + lack : Infinity;", to: "this.idle = Infinity;" }] },
  { name: "the room that a step misses is not told", gate: "components", edits: [{ from: "if (lack <= SIZES.room || this.short) return;", to: "if (lack || !lack) return;" }] },
  { name: "the room that a step misses is told each time", gate: "components", edits: [{ from: "if (lack <= SIZES.room || this.short) return;", to: "if (lack <= SIZES.room) return;" }] },
  { name: "room that a step misses is told where the reserve has as much", gate: "components", edits: [{ from: "if (lack <= SIZES.room || this.short) return;", to: "if (!lack || this.short) return;" }] },
  { name: "a file of the log that is gone is not noticed", gate: "components", edits: [{ file: "store/engine/engine.ts", from: "if (name === segName(n) && n !== this.n) this.missing", to: "if (n < 0) this.missing" }] },
  { name: "a file of the log that is gone is made up for where that gives room back alone", gate: "components", edits: [{ file: "store/engine/engine.ts", from: "this.cramped && !this.missing.size ? this.toMove", to: "this.cramped ? this.toMove" }] },
  { name: "it is missing for ever", gate: "components", edits: [{ file: "store/engine/engine.ts", from: " this.missing.clear();", to: "" }] },
  { name: "the texts that are lost with it are not told", gate: "components", edits: [{ from: "${gone.size ? `. But ${texts}", to: "${gone.size < 0 ? `. But ${texts}" }] },
  { name: "a file of the log that is gone is made up for when the next try is due", gate: "components", edits: [{ from: "now = missing.size > 0 && this.owes !== [...missing].join(\", \");", to: "now = false;" }] },
  { name: "what makes up for it is not tried again", gate: "components", edits: [{ from: "      this.anyway(performance.now() - from);\n", to: "" }] },
  { name: "what makes up for it is told at each try", gate: "components", edits: [{ from: "if (need !== undefined && this.owes === names) return;", to: "" }] },
  { name: "a second file that goes meanwhile is not told", gate: "components", edits: [{ from: "if (need !== undefined && this.owes === names) return;", to: "if (need !== undefined && this.owes) return;" }] },
  { name: "what makes up for a file is tried at each message", gate: "components", edits: [{ from: "now = missing.size > 0 && this.owes !== [...missing].join(\", \");", to: "now = missing.size > 0;" }] },
  { name: "what makes up for a file takes all the time", gate: "components", edits: [{ from: "Math.max(COMPACT.again, 9 * took)", to: "COMPACT.again" }] },
  { name: "a stop leaves a file that is gone to nobody", gate: "components", edits: [{ from: "    this.owed();\n", to: "" }] },
  { name: "and does not say so", gate: "components", edits: [{ from: "if (names.length && !this.engine.beaten) this.tell(", to: "if (!names) this.tell(" }] },
  { name: "a run that is fenced says that nobody made up for it", gate: "components", edits: [{ from: "if (names.length && !this.engine.beaten) this.tell(", to: "if (names.length) this.tell(" }] },
  { name: "the first name goes while the run has the file open, of which the second one is gone", gate: "components", edits: [{ file: "store/engine/engine.ts", from: "    this.fs.release(); // (one that is open still would be read without its name)\n", to: "" }] },
  { name: "texts that are lost are told with a file of the log alone", gate: "components", edits: [{ from: "if (missing.length || this.engine.gone.size) this.lacking(missing);", to: "if (missing.length) this.lacking(missing);" }] },
  { name: "texts that are lost are told each time", gate: "components", edits: [{ from: "if (!all) this.tell(", to: "this.tell(" }] },
  { name: "a file of bodies that cannot be opened is not told", gate: "components", edits: [{ from: "for (const [n, e] of this.engine.only) if (!this.named.has(bodyName(n))) {", to: "for (const [n, e] of this.engine.only) if (!n) {" }] },
  { name: "it is told each time", gate: "components", edits: [{ from: "      this.named.add(bodyName(n));\n", to: "" }] },
  { name: "no start needs what was deleted, where that is not known", gate: "components", edits: [{ from: "gone.size || this.engine.only.size ?", to: "gone.size ?" }] },
  { name: "the room that a step misses is told once for ever", gate: "components", edits: [{ from: "this.wait = this.idle = 0; this.short = false;", to: "this.wait = this.idle = 0;" }] },
  { name: "what there is not to be won is tried again at the next answer", gate: "components", edits: [{ from: "this.idle = lack ? vain + lack : Infinity;", to: "this.idle = vain + lack;" }] },
  { name: "what comes to be of no use later is not seen", gate: "components", edits: [{ from: "&& (this.had || !spare)) return;", to: ") return;" }] },
  { name: "a step that found no room is tried at once, for ever", gate: "components", edits: [{ from: "this.grown(r === \"later\");", to: "this.grown();" }] },
  { name: "a pause is told at each compaction", gate: "components", edits: [{ from: "|| all < 2 * this.slow) return;", to: ") return;" }] },
  { name: "a short pause is told", gate: "components", edits: [{ from: "if (ms < PAUSE.ms || !all", to: "if (!all" }] },
  { name: "a start without a record is told", gate: "components", edits: [{ from: "|| !all || all < 2", to: "|| all < 2" }] },
  { name: "a long start is not told", gate: "components", edits: [{ from: "      this.paused(at, from, \"reading the store\");\n", to: "" }] },
  { name: "a full disk is not told", gate: "components", edits: [{ from: "if (now === this.full) return;", to: "if (now || now === this.full) return;" }] },
  { name: "a full disk is told at each step", gate: "components", edits: [{ from: "if (now === this.full) return;", to: "if (!now && now === this.full) return;" }] },
  { name: "the bodies are not written again", gate: "components", edits: [{ from: "    if (r === \"ok\") this.tend();\n", to: "" }] },
  { name: "the bodies are written again by one frame", gate: "components", edits: [{ from: "if (r === \"more\") this.tend();", to: "if (r === \"more\") return;" }] },
  { name: "a stop record that the disk has no room for is taken for written", gate: "operator", edits: [{ file: "durable/index.ts", from: "      if (![\"ENOSPC\", \"EDQUOT\"].includes((e as", to: "      if (have) continue;\n      if (![\"ENOSPC\", \"EDQUOT\"].includes((e as" }] },
  { name: "who writes stop records on a full disk is not told which are written", gate: "operator", edits: [{ file: "durable/index.ts", from: "${written.length ? `. Written are", to: "${written.length < 0 ? `. Written are" }] },
  { name: "a stop record that is there is told as not written", gate: "operator", edits: [{ file: "durable/index.ts", from: " || store.stops().stopped.includes(g)) throw e;", to: ") throw e;" }] },
  { name: "the operator ends the run that serves", gate: "operator", edits: [{ file: "durable/index.ts", from: "generations.find((g) => g >= this.g)", to: "generations.find((g) => g > this.g)" }] },
  { name: "a line of the trace is not synced", gate: "trace", edits: [{ file: "trace.ts", from: "sync(): void { this.sure(() => { fs.fsyncSync(this.fd); }); this.synced = this.end; }", to: "sync(): void { this.synced = this.end; }" }] },
  { name: "a line that a full disk cut stays in the file of the trace", gate: "trace", edits: [{ file: "trace.ts", from: "try { fs.ftruncateSync(this.fd, this.synced); } catch { this.broken = e ?? new Error(\"unknown\"); }", to: "" }] },
  { name: "a file of the trace takes lines after one that could not be taken off", gate: "trace", edits: [{ file: "trace.ts", from: "catch { this.broken = e ?? new Error(\"unknown\"); }", to: "catch { /* nothing */ }" }] },
  { name: "a line whose file failed is not written again", gate: "trace", edits: [{ file: "durable/index.ts", from: "        sink.write(canonical(entryOf(x, r)));\n", to: "        m.exported.add(commitKey(r.v, r.c));\n        sink.write(canonical(entryOf(x, r)));\n" }] },
  { name: "a run goes on with the trace's file of the one before", gate: "trace", edits: [{ file: "trace.ts", from: "try { fd = fs.openSync(file, \"wx\"); }", to: "try { fd = fs.openSync(file, \"a\"); }" }] },
  { name: "a run in process writes over the trace that is there", gate: "trace", edits: [{ file: "trace.ts", from: "fs.openSync(file, \"wx\"), file);", to: "fs.openSync(file, \"w\"), file);" }] },
  { name: "a line of a run in process is not synced before its step", gate: "trace", edits: [{ file: "trace.ts", from: "Object.assign((line: string) => { to.write(line); to.sync(); }", to: "Object.assign((line: string) => { to.write(line); }" }] },
  { name: "the trace's file stays open after the run", gate: "trace", edits: [{ file: "trace.ts", from: "close: () => { hear(to.close?.(), rejected(\"trace\", [])); }", to: "close: () => {}" }] },
  { name: "a file of the trace that is closed is closed again, by a number that another has", gate: "trace", edits: [{ file: "trace.ts", from: "if (this.closed) return; this.closed = true;", to: "this.closed = true;" }] },
  { name: "a file of the trace takes lines after it was closed, by a number that another has", gate: "trace", edits: [{ file: "trace.ts", from: "    if (this.closed) throw new Error(", to: "    if (this.closed && this.broken) throw new Error(" }] },
  { name: "a file whose folder could not be synced stays open", gate: "trace", edits: [{ file: "trace.ts", from: "[() => { fs.closeSync(fd); }, () =>", to: "[() =>" }] },
  { name: "a file whose folder could not be synced stays there", gate: "trace", edits: [{ file: "trace.ts", from: ", () => { fs.unlinkSync(file); }]", to: "]" }] },
  { name: "any text is the id of a store in the name of a file", gate: "trace", edits: [{ file: "trace.ts", from: "if (!/^[A-Za-z0-9_-]+$/.test(store)) throw", to: "if (!store) throw" }] },
];
let copies = 0;
async function codeOf(edits: Edit[]): Promise<Code> {
  const src = path.join(PKG, "src"), dir = edits.length ? path.join(tmp, `code-${++copies}`, "src") : src;
  if (edits.length) {
    fs.cpSync(src, dir, { recursive: true });
    fs.copyFileSync(path.join(PKG, "package.json"), path.join(dir, "..", "package.json"));
    for (const d of ["tz", "std"]) fs.cpSync(path.join(PKG, d), path.join(dir, "..", d), { recursive: true });
    for (const e of edits) {
      const file = path.join(dir, "runtime", e.file ?? "store/folder.ts"), text = fs.readFileSync(file, "utf8");
      if (text.split(e.from).length !== 2) throw new Error(`the text to replace, '${e.from}', occurs ${text.split(e.from).length - 1} times`);
      fs.writeFileSync(file, text.replace(e.from, () => e.to));
    }
  }
  const at = (f: string) => import(pathToFileURL(path.join(dir, "runtime", f)).href);
  return { edits, http: await at("http-store.ts") as Code["http"], folder: await at("store/folder.ts") as Code["folder"], engine: await at("store/engine/index.ts") as Code["engine"], at: (f) => pathToFileURL(path.join(dir, "runtime", f)).href };
}
async function play(code: Code, gate: string, unowned = false): Promise<string | null> {
  const open: import("../src/runtime/http.js").DurableHttp[] = [], notices: string[] = [];
  const w: World = {
    code, notices, unowned,
    serve: (async (folder: string, o: Record<string, unknown> = {}, g?: Generated) => {
      const s = await code.http.serveDurable(g ?? await program(), { folder, ...(typeof folder === "string" && !holds(folder) ? { create: true } : {}), peers: { cli: urlOf(peer) }, onNotice: (n: string) => { notices.push(n); }, onStoreBreach: () => {}, ...o } as never) as unknown as import("../src/runtime/http.js").DurableHttp;
      open.push(s);
      return s;
    }) as World["serve"],
    refused: async (folder, want, o = {}, g) => {
      let e: unknown;
      try { await w.serve(folder, o, g); } catch (x) { e = x; }
      same((e as { code?: unknown } | undefined)?.code, want, `the start on ${path.basename(folder)}${e === undefined ? "" : ` (${String((e as Error).message)})`}`);
      const values = (e as { coded: { values: Record<string, unknown> } }).coded.values;
      same(values.folder, path.resolve(folder), "the folder that the error names");
      return values;
    },
  };
  // (what the runs write is of errors that the gates make)
  const said = console.error;
  console.error = () => {};
  try { await GATES[gate]!(w); return null; } catch (e) { if (e instanceof Fail) return e.message; return `threw ${String((e as Error)?.stack ?? e)}`; } finally {
    for (const s of open) await Promise.race([s.close().catch(() => {}), wait(2000)]);
    console.error = said;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
/** what `vizlang/runtime/http` gives, but for its types */
const NAMES = ["KEY_TAKEN_ANSWER", "MAX_BODY", "PEER_UNAUTHENTICATED", "RECORDED_NOT_RUN", "RefusedStep", "UNIT_OVER_CAPACITY", "answerString", "breachToStderr", "contractHash", "keyTaken", "peerViolation", "requestString", "scheduledName", "serveDurable", "serveFolder", "serveHttp"];
/** the package, as a user has it */
async function installed(): Promise<string | null> {
  const newest = (d: string): number => fs.readdirSync(d, { withFileTypes: true }).reduce((m, e) => Math.max(m, e.isDirectory() ? newest(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).mtimeMs), 0);
  if (!fs.existsSync(path.join(PKG, "dist", "runtime", "store", "folder.js")) || newest(path.join(PKG, "src")) > newest(path.join(PKG, "dist"))) return "the build is older than the sources: run npm run build first";
  const app = path.join(tmp, "app"), kids: ChildProcess[] = [];
  fs.mkdirSync(app);
  const cmd = (what: string, exe: string, args: string[], cwd = app, shell = false) => { const r = spawnSync(exe, args, { cwd, encoding: "utf8", shell }); if (r.status !== 0) throw new Fail(`${what}: ${r.stdout}${r.stderr}${String(r.error ?? "")}`); return r.stdout; };
  const npm = (what: string, args: string[], cwd = app) => (process.platform === "win32" ? cmd(what, "npm.cmd", args.map((a) => `"${a}"`), cwd, true) : cmd(what, "npm", args, cwd));
  try {
    const tgz = path.join(tmp, (JSON.parse(npm("npm pack", ["pack", "--json", "--pack-destination", tmp], PKG)) as { filename: string }[])[0]!.filename);
    fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ name: "app", private: true, type: "module" }));
    npm("npm install", ["install", "--offline", "--no-audit", "--no-fund", tgz]);
    fs.writeFileSync(path.join(app, "service.viz"), SERVICE); fs.writeFileSync(path.join(app, "component.viz"), component());
    cmd("viz gen", process.execPath, ["node_modules/vizlang/dist/cli.js", "gen", "--out", "counter.ts", "service.viz", "component.viz"]);
    // the host of the documentation; and one that does not end its process, so that what the service left open keeps it there, and is told: 100 looks of its
    // own after the signal, some 2 s, and not a time, since a machine that stands still takes one look
    const host = `import { serveDurable } from "vizlang/runtime/http";
import { generated } from "./counter.js";

const service = await serveDurable(generated, {
  folder: "data",
  create: process.argv.includes("--create"), // for the first start alone: node server.js --create
  peers: { cli: process.argv[2]! },
});
console.log(service.url);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void service.close(); });
const { why, error } = await service.ended; // "closed", or it ended by itself: "failed" or "fenced"
const free = why === "failed" || (error as { code?: string } | undefined)?.code === "runtime.store_taken_ended";
process.exit(why === "closed" ? 0 : free ? 1 : 2); // 1: start it again. 2: do not, another process may have the folder
`;
    fs.writeFileSync(path.join(app, "server.ts"), host);
    fs.writeFileSync(path.join(app, "left.ts"), host.replace("process.exit(", "process.exitCode = (").replace("const { why, error }", 'process.once("SIGTERM", () => { let looks = 0; setInterval(() => { if (++looks === 100) console.error(`still open: ${process.getActiveResourcesInfo().join(", ")}`); }, 20).unref(); });\nconst { why, error }'));
    fs.writeFileSync(path.join(app, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, outDir: "out", rootDir: ".", types: ["node"], typeRoots: [path.join(ROOT, "node_modules", "@types")] }, files: ["server.ts", "left.ts", "types.ts"] }));
    // the types that a host sees: a folder, and neither a store nor a generation; and the names that the package gives
    fs.writeFileSync(path.join(app, "types.ts"), `import { serveDurable, type DurableHttp, type DurableHttpOptions } from "vizlang/runtime/http";
import { generated } from "./counter.js";
type Has<K extends string> = K extends keyof DurableHttpOptions ? 1 : 0;
export const has: [Has<"folder">, Has<"create">, Has<"replaces">, Has<"peers">, Has<"store">, Has<"generation">, Has<"hook">, Has<"observe">] = [1, 1, 1, 1, 0, 0, 0, 0];
export const first: DurableHttpOptions = { folder: "data", create: true, peers: {} };
export const run = (): Promise<DurableHttp> => serveDurable(generated, { folder: "data", peers: {} });
// @ts-expect-error a folder is needed
export const a = () => serveDurable(generated, { peers: {} });
// @ts-expect-error create is a boolean
export const b = () => serveDurable(generated, { folder: "data", create: "yes", peers: {} });
// @ts-expect-error the store is the folder's
export const c = () => serveDurable(generated, { folder: "data", store: {}, peers: {} });
// @ts-expect-error the generation is the folder's
export const d = () => serveDurable(generated, { folder: "data", generation: 1, peers: {} });
`);
    fs.writeFileSync(path.join(app, "names.mjs"), 'const names = Object.keys(await import("vizlang/runtime/http")).sort(); let own = "exported"; try { await import("vizlang/runtime/http-store"); } catch (e) { own = e.code; } console.log(JSON.stringify([names, own]));\n');
    const [names, own] = JSON.parse(cmd("the names of the package", process.execPath, ["names.mjs"])) as [string[], string];
    same(own, "ERR_PACKAGE_PATH_NOT_EXPORTED", "the form of the tests");
    same(names, NAMES, "the names of vizlang/runtime/http");
    cmd("tsc", process.execPath, [path.join(ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", "."]);
    fs.writeFileSync(path.join(app, "out", "package.json"), '{"type":"module"}');
    // (Windows has no signal to send: a line on the input, which is then let go of, raises it in the process)
    fs.writeFileSync(path.join(app, "out", "signal.js"), 'process.stdin.once("data", () => { process.stdin.destroy(); process.emit("SIGTERM"); });\nawait import(process.argv[3]);\n');
    const run = async (file = "./server.js", to = urlOf(peer), more: string[] = []): Promise<{ url: string; out: () => string; err: () => string; kid: ChildProcess; ended: Promise<number | null> }> => {
      const kid = spawn(process.execPath, process.platform === "win32" ? ["out/signal.js", to, file, ...more] : [`out/${file}`, to, ...more], { cwd: app, stdio: ["pipe", "pipe", "pipe"] });
      kids.push(kid);
      let out = "", err = "";
      kid.stdout!.on("data", (b) => { out += b; }); kid.stderr!.on("data", (b) => { err += b; });
      const ended = new Promise<number | null>((ok) => kid.on("close", ok));
      let over = false;
      void ended.then(() => { over = true; });
      await until(() => out.includes("\n") || over, "the service did not start");
      return { url: out.trim(), out: () => out, err: () => err, kid, ended };
    };
    /** asks it to end, as a user does: its exit code, once it is gone */
    const stop = async (s: Awaited<ReturnType<typeof run>>, what: string) => {
      const from = Date.now();
      if (process.platform === "win32") s.kid.stdin!.write("end\n"); else s.kid.kill("SIGTERM");
      // (60 s: for one that never ends. An end that waits for something is seen by `left.ts`, however slow the machine is)
      const code = await Promise.race([s.ended, wait(60_000).then(() => "still there after 60 s")]);
      same(code, 0, `the end of a process that was asked to, ${what} (${s.err()})`);
      return Date.now() - from;
    };
    const kill = async (s: Awaited<ReturnType<typeof run>>) => { s.kid.kill("SIGKILL"); await s.ended; };

    // the first start: refused as it is written for the others, with nothing made; then with --create
    const early = await run();
    must(early.url === "" && await early.ended !== 0 && early.err().includes("runtime.store_missing") && !fs.existsSync(path.join(app, "data")), `a first start without create: ${early.url} ${early.err()}`);
    const a = await run("./server.js", urlOf(peer), ["--create"]);
    must(a.url, `the service did not start: ${a.err()}`);
    same(await add(a.url, "e", "1", 2), got(2), "the first message");
    const second = await run();
    must(second.url === "" && await second.ended !== 0 && second.err().includes("runtime.store_in_use"), `a second process on the folder: ${second.url} ${second.err()}`);
    same(await add(a.url, "e", "2"), got(3), "the first process goes on");
    await kill(a);
    // killed again and again, under requests: what was answered is there, and nothing is taken twice
    let answered: { id: string; total: string }[] = [], n = 3, s = await run();
    must(s.url, `the service did not start after it was killed: ${s.err()}`);
    same([await add(s.url, "e", "1", 2), await add(s.url, "e", "2")], [got(2, true), got(3, true)], "the retries after a kill");
    for (let round = 0; round < 6; round++) {
      const from = answered.length;
      let going = true;
      const load = (async () => { for (let i = 0; going; i++) { const id = `r${round}-${i}`, r = await add(s.url, "e", id).catch(() => null); if (!r) return id; same([r.status, r.replayed], [200, false], id); answered.push({ id, total: String(r.total) }); } return null; })();
      await until(() => answered.length > from + 3 + round, "the service is slow");
      await kill(s); going = false;
      const lost = await load;
      s = await run();
      must(s.url, `the service did not start after it was killed: ${s.err()}`);
      // (the one with no answer may have been taken, or not: its retry says so, and is taken once)
      if (lost) { const r = await add(s.url, "e", lost); answered.push({ id: lost, total: String(r.total) }); }
      for (const x of answered.slice(from)) same(await add(s.url, "e", x.id), got(Number(x.total), true), `the retry of ${x.id}`);
    }
    for (const x of answered) must(Number(x.total) === ++n, `${x.id} was taken as ${x.total}, not ${n}`);
    await stop(s, "the host of the documentation");
    const z = await run();
    same([await add(z.url, "e", answered.at(-1)!.id), await add(z.url, "e", "z")], [got(n, true), got(n + 1)], "after a clean end");
    await kill(z);
    // the end waits for no one: a peer that does not answer, or is not there, and clients that hold a connection, have sent nothing on one, or half a request
    let asked = 0;
    const mute = http.createServer((q) => { q.resume(); asked++; }), agent = new http.Agent({ keepAlive: true }), sockets: net.Socket[] = [], took: number[] = [];
    await new Promise<void>((ok) => { mute.listen(0, "127.0.0.1", ok); });
    try {
      for (const [what, to] of [["its peer does not answer", urlOf(mute)], ["its peer is not there", "http://127.0.0.1:1"]] as const) {
        const l = await run("./left.js", to), was = asked, port = Number(new URL(l.url).port);
        must(l.url, `the service did not start: ${l.err()}`);
        await new Promise<void>((ok, no) => { http.get(`${l.url}/none`, { agent }, (r) => { r.resume(); r.on("end", ok); }).on("error", no); });
        for (const text of ["", "POST /v0/e/cli/Add HTTP/1.1\r\nhost: x\r\nmessage-id: half\r\ncontent-length: 7\r\n\r\n{"]) {
          const c = net.connect(port, "127.0.0.1").on("error", () => { /* cut off */ });
          sockets.push(c);
          await new Promise<void>((ok) => { c.on("connect", () => { if (text) c.write(text, () => { ok(); }); else ok(); }); });
        }
        same((await add(l.url, "e", `left ${what}`)).status, 200, `a message, ${what}`);
        if (to === urlOf(mute)) await until(() => asked > was, "the peer is not asked");
        await wait(100);
        took.push(await stop(l, what));
        must(!l.err().includes("still open"), `the end took ${took.at(-1)} ms, ${what}: ${l.err()}`);
      }
    } finally { agent.destroy(); for (const c of sockets) c.destroy(); mute.closeAllConnections(); mute.close(); }
    console.log(`       (${answered.length} messages over 6 kills, each taken once; asked to end while it sends and is asked: gone in ${took.join(" and ")} ms)`);
    return null;
  } catch (e) { return e instanceof Fail ? e.message : String((e as Error)?.stack ?? e); } finally { for (const k of kids) k.kill("SIGKILL"); await wait(200); }
}

const args = process.argv.slice(2), mutate = args[0] === "--mutations", only = args[0] === "--gate" || mutate ? args[1] : undefined;
if (args.length && (args.length > 2 || (!mutate && !only) || (only !== undefined && !(only === "package" && !mutate) && !GATES[only]))) throw new Error(`the options: --mutations (with the name of a gate, or none), or --gate ${[...Object.keys(GATES), "package"].join(" | ")}`);
let failures = 0;
const line = (ok: boolean, text: string) => { if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${text}`); };
try {
  await new Promise<void>((ok) => { peer.listen(0, "127.0.0.1", ok); });
  if (mutate) for (const m of MUTATIONS.filter((m) => !only || m.gate === only)) { const why = await play(await codeOf(m.edits), m.gate); line(why !== null, `mutation '${m.name}': ${why?.split("\n")[0]!.slice(0, 200) ?? "its gate passes"}`); }
  else {
    const code = await codeOf([]);
    for (const g of Object.keys(GATES)) if (!only || only === g) { const why = await play(code, g); line(!why, `gate ${g}${why ? `: ${why}` : ""}`); }
    if (!only || only === "package") { const why = await installed(); line(!why, `the package${why ? `: ${why}` : ", packed and installed"}`); }
  }
} finally {
  peer.closeAllConnections(); peer.close();
  // (a run that a mutation leaves open keeps a file open, whose name Windows gives up as this process ends)
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {
    spawn(process.execPath, ["-e", "setTimeout(() => fs.rmSync(process.argv[1], { recursive: true, force: true, maxRetries: 9, retryDelay: 500 }), 2000)", tmp], { detached: true, stdio: "ignore" }).unref();
  }
}
console.log(failures ? `\n${failures} FAILED` : mutate ? "\nevery mutation fails its gate" : "\na service keeps its state in a folder");
process.exit(failures ? 1 : 0);
