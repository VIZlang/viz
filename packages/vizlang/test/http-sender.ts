// The sender of `serveHttp` (docs/design/durable-l0.md, L0-F19): it goes on to the next message of a queue only once no try of
// this one can still be taken. What each answer proves; a request that comes late, between two services; the receivers' records;
// the pace, the reports and the operator's word; a peer that is down; what a contract timeout discarded; the close. Each point
// has a mutation that fails its gate.
//   npx tsx test/http-sender.ts [gate]
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import v8 from "node:v8";
import vm from "node:vm";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as HttpT from "../src/runtime/http.js";
import * as httpOf from "../src/runtime/http.js";
import { check } from "../src/check/oracle.js";
import type { Generated, InstanceData, Scheduled } from "../src/runtime/index.js";
import { MemoryStore } from "../src/runtime/store/memory.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { checkNames } from "./names.js";

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
const t0 = Date.now(), only = process.argv[2];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-http-sender-"));
const json = (x: unknown) => JSON.stringify(x);
const must = (ok: boolean, what: string) => { if (!ok) throw new Error(what); };
const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
/** the longest that a gate waits for what should come: far more than a loaded machine takes, and less with a mutation, which is there to
 *  miss it. No case may need a try, an answer or a word to come within a time of its own: where the order counts, an event makes it, and
 *  a `timeout` or a pause that must not end is an hour long */
const PATIENCE = 25_000;
let patience = PATIENCE;
const until = async (done: () => boolean) => { for (const t = performance.now(); !done();) { if (performance.now() - t > patience) return false; await sleep(2); } return true; };
/** whether `p` resolves in that time; then a turn more, in which a loss is told (`onLost`) */
const soon = (p: Promise<unknown>) => Promise.race([p.then(() => new Promise<boolean>((r) => { setImmediate(r, true); })), sleep(patience).then(() => false)]);
/** A case ends in its time, well or not: one that stands still fails, and says which it is */
const later = setTimeout;
const inTime = async (what: () => string, s: number, run: Promise<unknown>) => {
  let t: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([run, new Promise((_ok, no) => { t = later(() => { no(new Error(`${what()}: it does not end in ${s} s`)); }, s * 1000); })]); } finally { clearTimeout(t); }
};
type H = typeof HttpT;
type Opts = Partial<HttpT.HttpOptions>;

let made = 0;
const gen = (svc: string, comp: string) => loadGenerated(load(svc, comp), tmp, `m${++made}`);
const proved = (svc: string, comp: string, what: string) => { const r = check(svc, comp) as { result?: string }; must(r.result === "ok" || r.result === "proved", `the checker does not prove ${what}: ${json(r).slice(0, 200)}`); };
const GO = "contract C { message Go  protocol { initial I  I ? Go -> I } }\n";
// two messages on one queue, and one on another
const pair = await gen(`${GO}contract P { message A  message B  queue 2  protocol { initial I  I ! A -> J  J ! B -> I } }
contract Q { message Z  protocol { initial I  I ! Z -> I } }
service S { provides cli: C  provides out: P  provides by: Q }`, "component X for S { on cli?Go { send out!A  send out!B  send by!Z } }");

type Act = (q: http.IncomingMessage, r: http.ServerResponse) => void;
const say = (status: number, body: unknown = {}, headers: Record<string, string> = {}): Act => (_q, r) => { r.writeHead(status, { "content-type": "application/json", ...headers }).end(json(body)); };
const drop: Act = (q) => { q.socket.destroy(); }, hang: Act = () => {};
/** a peer that gives each message its script, then 200; `got`: the messages in the order they came */
async function peer(script: Record<string, Act[]> = {}, port = 0) {
  const got: string[] = [], at: number[] = [], s = http.createServer((q, r) => {
    q.resume();
    q.on("end", () => { const m = q.url!.split("/").pop()!; got.push(m); at.push(performance.now()); (script[m]?.shift() ?? say(200))(q, r); });
  });
  await new Promise<void>((ok, no) => { s.once("error", no); s.listen(port, "127.0.0.1", ok); });
  const at1 = (s.address() as { port: number }).port;
  return { got, at, script, port: at1, url: `http://127.0.0.1:${at1}`, close: () => new Promise<void>((ok) => { s.closeAllConnections(); s.close(() => { ok(); }); }) };
}
/** the address of a peer that is down. Its port is none that a system gives to a connection by itself (from 32768 or 49152 on), which one
 *  of another program could have by the time a peer listens there */
async function nobody(): Promise<{ port: number; url: string }> {
  for (let k = 0; ; k++) {
    try { const p = await peer({}, 20_000 + Math.floor(Math.random() * 10_000)); await p.close(); return p; } catch (e) { if (k === 20) throw e; }
  }
}
/** `pair` before a peer with `script` for A; what the peer got of A and B, in letters, what was lost and what was told */
async function sends(h: H, a: Act[], opts: Opts, f: (x: { s: HttpT.HttpRuntime; p: Awaited<ReturnType<typeof peer>>; lost: string[]; told: string[]; ab: () => string }) => Promise<void>, peers?: Record<string, string>, onTold?: (t: string, s: HttpT.HttpRuntime) => void) {
  const p = await peer({ A: [...a] }), lost: string[] = [], told: string[] = [];
  const s: HttpT.HttpRuntime = await h.serveHttp(pair, { onNotice: (t) => { told.push(t); onTold?.(t, s); } }, { peers: peers ?? { out: p.url, by: p.url }, retryDelay: 1, onLost: (o, why) => { lost.push(`${o.msg}: ${why}`); }, ...opts });
  const all = async () => { try { s.runtime.receive("e", "cli", "Go", []); await f({ s, p, lost, told, ab: () => p.got.filter((m) => m !== "Z").join("") }); } finally { await s.close(); await p.close(); } };
  await inTime(() => `a case with the options ${json(opts)}: the peer got ${p.got.join("")}; lost ${json(lost)}; told ${json(told)}`, 60, all());
}

const REJ = { outcome: "rejected", state: "J" }, REPLAY = { "idempotent-replayed": "true" }, KEY = { outcome: "rejected", code: "runtime.instance_key_taken" };
/** What each answer proves of a message: `saw`, the tries of A, then B; `lost`, why A is told lost (none: it is not) */
async function answers(h: H) {
  let away = 0;
  const elsewhere = http.createServer((q, r) => { away++; q.resume(); r.writeHead(200).end("{}"); });
  await new Promise<void>((ok) => { elsewhere.listen(0, "127.0.0.1", ok); });
  const to = { location: `http://127.0.0.1:${(elsewhere.address() as { port: number }).port}/` };
  const cases: [what: string, script: Act[], saw: string | RegExp, lost?: RegExp, opts?: Opts][] = [
    ["a 429 from something in between, after a try with no answer", [drop, say(429), say(200)], "AAAB"],
    ["a 502, and refusals that do not change", [say(502), say(401), say(403), say(404), say(413), say(200)], "AAAAAAB"],
    ["a time that ran out, then a 403", [hang, say(403), say(200)], /^AAA+B$/, undefined, { timeout: 500 }], // (a try whose answer is late, on a slow machine, is made again)
    ["an answer cut in its body, then a 403", [(_q, r) => { r.writeHead(200, { "content-length": "9" }); r.write("{"); setTimeout(() => { r.destroy(); }, 5); }, say(403), say(200)], "AAAB"],
    ["a 403 at the first try", [say(403)], "AB", /^A: HTTP 403$/],
    ["a name whose key is another instance's", [say(409, KEY)], "AB", /^A: HTTP 409 runtime\.instance_key_taken: /],
    ["a contract of another version", [say(409, { outcome: "rejected", code: "runtime.contract_mismatch" })], "AB", /^A: HTTP 409 runtime\.contract_mismatch$/],
    ["a rejection and a refusal of the protocol", [say(409, REJ)], "AB"],
    ["an opening refused", [say(429, { outcome: "refused" })], "AB"],
    ["a rejection after a try with no answer, then from the record", [drop, say(409, REJ), say(409, REJ, REPLAY)], "AAAB"],
    ["a refusal from the record", [drop, say(429, { outcome: "refused" }, REPLAY)], "AAB"],
    ["a 403 that says it is replayed", [drop, say(403, {}, REPLAY), say(200)], "AAAB"],
    ["an id on record with no answer", [drop, say(500, { outcome: "error", code: "runtime.recorded_not_run" })], "AAB"],
    ["an id on record of nobody known, then a 403", [say(409, { outcome: "unknown", code: "runtime.received_before" }), say(403), say(200)], "AAAB"],
    ["answers that may change", [say(408), say(425), say(429), say(503, { outcome: "refused" }), say(500, { outcome: "violation" }), say(200)], "AAAAAAB"],
    ["attempts, each answered as not taken", [say(429), say(500, { outcome: "violation" }), say(200)], "AAB", /^A: HTTP 500$/, { attempts: 2 }],
    ["attempts, one with no answer", [say(429), say(502), say(429), say(409, KEY), say(200)], "AAAAAB", undefined, { attempts: 2 }],
    ["attempts, a step that threw", [say(500, { outcome: "error" }), say(429), say(429), say(200)], "AAAAB", undefined, { attempts: 2 }],
    ["a redirect", [say(307, {}, to)], "AB", /^A: HTTP 307$/],
    ["a permanent redirect", [say(308, {}, to)], "AB", /^A: HTTP 308$/],
    ...[300, 301, 302, 303, 304].map((n): [string, Act[], string] => [`a ${n}, which a receiver that took it may give, then a 403`, [say(n, {}, to), say(403), say(200)], "AAAB"]),
    ["a redirect after a try with no answer", [drop, say(302, {}, to), say(200)], "AAAB"],
  ];
  try {
    await Promise.all(cases.map(([what, script, saw, lost, opts]) => sends(h, script, opts ?? {}, async (x) => {
      const done = await until(() => x.ab().endsWith("B"));
      must(done && (typeof saw === "string" ? x.ab() === saw : saw.test(x.ab())) && (lost ? x.lost.length === 1 && lost.test(x.lost[0]) : !x.lost.length), `${what}: the peer got ${x.ab()}, ${saw} expected; lost ${json(x.lost)}`);
      await x.s.idle();
      must(!x.s.runtime.snapshot("e").in_flight.out.length, `${what}: a message is still in flight`);
    })));
    must(away === 0, `a redirect is followed ${away} times`);
  } finally { elsewhere.closeAllConnections(); elsewhere.close(); }
}

const LATE = `type K = opaque
contract Adm { message Do(k: K)  queue 1  protocol { initial I  I ? Do -> I } }
contract Cli { key k: K  message X  message A  message N  message B  message Y  message M  queue 3
  protocol { initial I  I ? X -> S  S ? A -> S2  S2 ? N -> T  S ? N -> T  T ! Y -> P  P ? B -> W  W ! M -> V  V ? A -> E } }\n`;
const CLIENT = `component D for C { var once: bool = false  var st: map K -> { s: int[1..1] } max 1  on adm?Do(k) { if not once and size(st) < 1 { once = true  st[k] = { s: 1 }  send cli[k]!X  send cli[k]!A  send cli[k]!N } }
  on cli[k]?Y { send cli[k]!B }  on cli[k]?M { remove st[k]  send cli[k]!A } }`;
const SERVER = `component T for S { var st: map K -> { s: int[1..3] } max 1  on adm?Do(k) { }  on cli[k]?X { st[k] = { s: 1 } }  on cli[k]?N { send cli[k]!Y }  on cli[k]?B { st[k] = { s: 3 }  send cli[k]!M }
  on cli[k]?A { if k in st { if st[k].s == 3 { remove st[k] } } } }`;
const clientOf = (f: string) => `${LATE}service C { requires cli: Cli max 1  provides adm: Adm${f} }`, serverOf = (f: string) => `${LATE}service S { provides cli: Cli max 1  provides adm: Adm${f} }`;
const LOSS = "  faults { loss 1 on cli }";
for (const f of ["", LOSS]) { proved(clientOf(f), CLIENT, "the client of the late request"); proved(serverOf(f), SERVER, "the server of the late request"); }
const lates = await Promise.all(["", LOSS].map(async (f) => [await gen(clientOf(f), CLIENT), await gen(serverOf(f), SERVER)] as const));

/** The first request of A is held on its way, and the next ones get a 429 from something in between, while M cannot come: the
 *  old A may come only before N. Then every message comes, and both ends reach the end. */
async function late(h: H) {
  // (what a proxy passes on has a connection of its own, here and in `implied`: a kept one may be closed as idle just as it is taken)
  await Promise.all(lates.flatMap(([gc, gs], loss) => (["serveHttp", "serveDurable"] as const).map(async (how) => {
    const urls = { c: "", s: "" }, log: string[] = [], lost: string[] = [], proxies: http.Server[] = [];
    let held: (() => void) | undefined, limits = 0, open = false;
    const proxy = async (to: "c" | "s") => {
      const p = http.createServer((q, r) => {
        const xs: Buffer[] = [], m = q.url!.split("/").pop()!;
        q.on("data", (x: Buffer) => xs.push(x));
        q.on("end", () => {
          const go = () => {
            const o = http.request(urls[to] + q.url, { method: "POST", headers: q.headers, agent: false }, (a) => { const ys: Buffer[] = []; a.on("data", (y: Buffer) => ys.push(y)); a.on("end", () => { log.push(m); r.writeHead(a.statusCode!, a.headers); r.end(Buffer.concat(ys)); }); });
            o.on("error", () => r.destroy());
            o.end(Buffer.concat(xs));
          };
          if (m === "M" && !open) { q.socket.destroy(); return; }
          if (m === "A" && !held) { held = go; r.destroy(); return; }
          if (m === "A" && !open && limits < 6) { limits++; r.writeHead(429, { "content-type": "text/plain" }).end("slow down"); return; }
          go();
        });
      });
      proxies.push(p);
      await new Promise<void>((ok) => { p.listen(0, "127.0.0.1", ok); });
      return `http://127.0.0.1:${(p.address() as { port: number }).port}`;
    };
    const C = await h.serveHttp(gc, { onNotice: () => {} }, { peers: { cli: await proxy("s") }, attempts: 3, retryDelay: 2, onLost: (o) => { lost.push(o.msg); } });
    const peers = { cli: await proxy("c") }, S = how === "serveHttp" ? await h.serveHttp(gs, { onNotice: () => {} }, { peers, retryDelay: 2 })
      : await h.serveDurable(gs, { store: new MemoryStore(), generation: 1, peerAuth: "none", peers, retryDelay: 2, onBreach: () => {}, onNotice: () => {} });
    urls.c = C.url; urls.s = S.url;
    const at = (x: { runtime: { snapshot(e: string): { protocol: Record<string, string>; in_flight: Record<string, string[]> } } }) => { const v = x.runtime.snapshot("e"); return `${v.protocol["cli[#a]"] ?? "-"} ${v.in_flight["cli[#a]"]?.length ?? 0}`; };
    const what = `over ${how}, ${loss ? "with a loss budget" : "without a budget"}`;
    try {
      C.runtime.receive("e", "adm", "Do", ["#a"], { id: "g" });
      must(await until(() => at(S) === "V 1" && log.includes("B")), `${what}: the server does not send M: it is at ${at(S)}, got ${log.join()}`);
      must(limits === 6 && [...new Set(log)].join() === "X,A,N,Y,B" && !lost.length, `${what}: ${limits} tries of A turned away on the way, then ${log.join()}; given up: ${lost.join() || "none"}`);
      held!();
      { const n = log.length; await until(() => log.length > n); }
      must(at(S) === "V 1", `${what}: the old A settles M, which was never handed over: the server is at ${at(S)}`);
      open = true;
      must(await until(() => log.filter((m) => m === "A").length === 3) && log.includes("M"), `${what}: the client waits for M for ever (${log.join()})`);
    } finally { await C.close(); await S.close(); for (const p of proxies) { p.closeAllConnections(); p.close(); } }
  })));
}

// a receiver that takes one opening, rejects a second message, and refuses an opening past max; at either end
const KEYED = (n: string) => `type K = opaque\ncontract Adm { message Do(k: K)  queue 1  protocol { initial I  I ? Do -> I } }\ncontract Cli { key k: K  message ${n}  message Z  queue 1  protocol { initial I  I ? ${n} -> S  S ! Z -> I } }\n`;
const taker = await gen(`${KEYED("X")}service S { provides cli: Cli max 1  provides adm: Adm }`, "component T for S { var st: map K -> { s: int[1..1] } max 1  on adm?Do(k) { }  on cli[k]?X { if size(st) < 1 { st[k] = { s: 1 } } } }");
const asker = await gen(`${KEYED("X").replace("I ? X", "I ! X").replace("S ! Z", "S ? Z")}service S { requires cli: Cli max 1  provides adm: Adm }`, "component T for S { on adm?Do(k) { }  on cli[k]?X { } }");
const many = await gen(`${KEYED("X").replace("message Z  ", "").replace("I ? X -> S  S ! Z -> I", "I ? X -> I")}service S { requires cli: Cli max 9  provides adm: Adm }`, "component T for S { on adm?Do(k) { send cli[k]!X } }");
const manyBack = await gen(`${KEYED("X").replace("message Z  ", "").replace("I ? X -> S  S ! Z -> I", "I ! X -> I")}service S { provides cli: Cli max 9  provides adm: Adm }`, "component T for S { on adm?Do(k) { send cli[k]!X } }");
/** A VIZ receiver that took, rejected or refused a message whose answer was lost says so from its record at the next tries, on a
 *  port it provides and on one it requires: the sender is done with it, and nothing is lost */
async function records(h: H) {
  for (const how of ["serveHttp", "serveDurable"] as const) for (const [what, receiver, sender, keys] of [["provides", taker, many, ["#a", "#a", "#b"]], ["requires", asker, manyBack, ["#a", "#a"]]] as [string, Generated, Generated, string[]][]) {
    const S = how === "serveHttp" ? await h.serveHttp(receiver, {}, { peers: {} }) : await h.serveDurable(receiver, { store: new MemoryStore(), generation: 1, peerAuth: "none", peers: {}, onNotice: () => {}, onBreach: () => {} });
    const saw: string[] = [], tries = new Map<string, number>(), lost: string[] = [];
    const p = http.createServer((q, r) => {
      q.resume();
      q.on("end", async () => {
        const id = String(q.headers["message-id"]), n = (tries.get(id) ?? 0) + 1;
        tries.set(id, n);
        const a = await fetch(S.url + q.url, { method: "POST", headers: { "content-type": "application/json", "message-id": id, "idempotency-key": id, "conversation-key": String(q.headers["conversation-key"]) }, body: "{}" }).catch(() => undefined), text = await a?.text();
        // (a kept connection that the receiver closed as idle just then: the sender tries again)
        if (!a || text === undefined) { tries.set(id, n - 1); r.destroy(); return; }
        saw.push(`${(JSON.parse(text) as { outcome: string }).outcome}${n > 1 ? "" : "!"}`);
        if (n === 1) { r.destroy(); return; }
        r.writeHead(a.status, Object.fromEntries(a.headers)).end(text);
      });
    });
    await new Promise<void>((ok) => { p.listen(0, "127.0.0.1", ok); });
    const C = await h.serveHttp(sender, {}, { peers: { cli: `http://127.0.0.1:${(p.address() as { port: number }).port}` }, retryDelay: 1, onLost: (_o, why) => { lost.push(why); } });
    try {
      for (const [i, k] of keys.entries()) {
        C.runtime.receive("e", "adm", "Do", [k], { id: `g${i}` });
        must(await soon(C.idle()), `${how}, a port it ${what}: a message whose answer was lost is never settled (${saw.join()})`);
      }
      must([...tries.values()].every((n) => n === 2) && !lost.length && saw[0] === "received!" && saw.includes("rejected!") && (keys.length < 3 || saw.includes("refused!")), `${how}, a port it ${what}: ${saw.join()}; lost ${json(lost)}`);
    } finally { await C.close(); await S.close(); p.closeAllConnections(); p.close(); }
  }
}

/** The waits grow to their bound, and hold no process; the host is told after three tries, and again; the queue holds what the
 *  contract says, and the next step is refused; another queue goes on; the close ends it all, and says that a try may be taken */
async function pace(h: H) {
  const real = globalThis.setTimeout, waits: number[] = [], refs: boolean[] = [];
  let watch = true;
  // (the waits of the adapter are told by their length, 3 ms doubled some times, since `fetch` sets
  // timers of its own, one of 3000 ms on Node 22; each is cut to 1 ms)
  globalThis.setTimeout = ((f: () => void, ms?: number, ...a: unknown[]) => {
    const is = watch && Number.isInteger(Math.log2(ms! / 3)) && /pause|held|go/.test(String(f)), t = real(f, is ? 1 : ms, ...a) as unknown as NodeJS.Timeout;
    if (is) { waits.push(ms!); real(() => { refs.push(t.hasRef()); }, 0); }
    return t;
  }) as typeof setTimeout;
  try {
    await sends(h, Array<Act>(200).fill(say(502)), { retryDelay: 3 }, async (x) => {
      must(await until(() => x.p.got.filter((m) => m === "A").length >= 40), `${x.p.got.length} tries`);
      watch = false;
      must(waits.slice(0, 9).join() === "3,6,12,24,48,96,192,384,384", `the waits are ${waits.slice(0, 9).join()}`);
      must(refs.length > 30 && refs.every((r) => !r), "a wait keeps the process alive");
      must((x.told.length === 2 || /after 67 tries/.test(x.told[2])) && /not settled after 3 tries: HTTP 502.*may still be taken.*settleMessage/.test(x.told[0]) && /after 35 tries/.test(x.told[1]), `the host is told ${json(x.told)}`);
      must(x.p.got.includes("Z") && !x.p.got.includes("B") && !x.lost.length, `the peer got ${x.p.got.join("")}; lost ${json(x.lost)}`);
      const d = x.s.runtime.receive("e", "cli", "Go", []);
      must(d.outcome === "violation" && d.violation?.kind === "queue_full", `a step that sends past the queue is ${d.outcome} ${d.violation?.kind ?? ""}`);
      await x.s.close();
      must(x.lost.length === 2 && /^A: the HTTP adapter is closed \(a try/.test(x.lost[0]) && x.lost[1] === "B: the HTTP adapter is closed", `after the close, lost ${json(x.lost)}`);
    });
  } finally { globalThis.setTimeout = real; }
  // a refusal that ends nothing is told at once, and once
  await sends(h, [drop, say(403), say(403), say(403), say(200)], {}, async (x) => {
    must(await until(() => x.ab().endsWith("B")), `the peer got ${x.ab()}`);
    must(x.told.length === 2 && /after 2 tries: HTTP 403\. A try of it may still be taken/.test(x.told[0]) && /after 3 tries/.test(x.told[1]), `a refusal after a try with no answer: the host is told ${json(x.told)}`);
  });
  // one that is deferred on and on is told too, and is not given up
  await sends(h, Array<Act>(4).fill(say(503, { outcome: "deferred", retry_in: 1 })), { attempts: 1 }, async (x) => {
    must(await until(() => x.ab().endsWith("B")) && x.ab() === "AAAAAB" && !x.lost.length, `a message deferred four times: the peer got ${x.ab()}; lost ${json(x.lost)}`);
    must(x.told.length === 1 && /after 3 tries: HTTP 503, deferred\. It is sent again when its receiver asks/.test(x.told[0]), `a message deferred four times: the host is told ${json(x.told)}`);
  });
}

/** The close, while a try is in flight and another message waits behind it: it resolves once both are settled and told, whatever
 *  the answer, or none */
async function closing(h: H) {
  let answer = () => {};
  for (const [what, a, want] of [["a try answered", (_q, r) => { answer = () => { r.writeHead(200).end("{}"); }; }, /^B: the HTTP adapter is closed$/], ["a try with no answer", hang, /^A: the HTTP adapter is closed \(a try[^,]*, or be taken yet\),B: the HTTP adapter is closed$/]] as [string, Act, RegExp][]) {
    const late: string[] = [];
    await sends(h, [a], { timeout: a === hang ? 1000 : 3_600_000, onLost: (o, why) => { late.push(`${o.msg}: ${why}`); } }, async (x) => {
      must(await until(() => x.p.got.includes("A") && x.p.got.includes("Z")), "no try is made");
      const closed = x.s.close();
      if (a !== hang) { await sleep(20); answer(); }
      await closed;
      must(want.test(late.join()), `${what}: when the close resolves, ${json(late)} is told`);
      await sleep(20);
      must(want.test(late.join()) && x.ab() === "A" && !x.s.runtime.snapshot("e").in_flight.out.length, `${what}: after the close, ${json(late)} is told, and the peer got ${x.ab()}`);
    });
  }
}

/** The operator's word ends the tries, in a wait, in a try that hangs, in the notice itself, before the next wait, and while
 *  `peers` is read, before the request */
async function operator(h: H) {
  for (const [as, a] of [["taken", say(502)], ["lost", say(502)], ["taken", hang], ["lost", hang]] as const) await sends(h, [a], { retryDelay: 3_600_000 }, async (x) => {
    must(await until(() => x.p.got.includes("A")), "no try is made");
    await sleep(20);
    const [idA, idB] = x.s.runtime.snapshot("e").in_flight.out;
    for (const [id, how, why, says] of [["x", "taken", "y", /not a message being sent$/], [idB, "taken", "y", /waits behind another/], [idA, "gone", "y", /'taken' or 'lost'/], [idA, "lost", " ", /reason/]] as const) {
      const e = await x.s.settleMessage(id, how as "lost", why).then(() => "nothing", (y: Error) => y.message);
      must(says.test(e), `settleMessage of ${id} as ${how} says ${e}`);
    }
    must(await soon(x.s.settleMessage(idA, as, "seen in its log")), `settleMessage as ${as} does not end the ${a === hang ? "try" : "wait"}`);
    must(await until(() => x.ab() === "AB"), `the peer got ${x.ab()}`);
    must((as === "taken" ? !x.lost.length : json(x.lost) === '["A: settled by the operator: seen in its log"]') && x.told.some((t) => /settled as '(taken|lost)' by the operator: seen in its log/.test(t)), `lost ${json(x.lost)}, told ${json(x.told)}`);
  });
  // a host's `fetch` that throws, and does not reject: the try failed, and the operator's word after it leaves no rejection behind
  const real = globalThis.fetch, loose: string[] = [], note = (e: unknown) => { loose.push(String(e)); };
  process.on("unhandledRejection", note);
  try {
    let threw = 0;
    globalThis.fetch = (() => { threw++; throw new Error("the host's fetch"); }) as typeof fetch;
    await sends(h, [], { retryDelay: 3_600_000 }, async (x) => {
      must(await until(() => threw >= 2), "no try is made");
      await sleep(5);
      globalThis.fetch = real;
      await x.s.settleMessage(x.s.runtime.snapshot("e").in_flight.out[0], "taken", "seen in its log");
      must(await until(() => x.ab() === "B"), `after a fetch that throws, the peer got ${x.ab()}`);
      await sleep(5);
      must(!loose.length, `after a fetch that throws, nobody handles ${loose.join("; ")}`);
    });
  } finally { globalThis.fetch = real; process.off("unhandledRejection", note); }
  // (the pause after the notice would be the second, of 74 ms: it is not begun)
  let asked = false, settled = false;
  const timer = globalThis.setTimeout, waits: (number | undefined)[] = [];
  globalThis.setTimeout = ((f: () => void, ms?: number, ...a: unknown[]) => { waits.push(ms); return timer(f, ms, ...a); }) as typeof setTimeout;
  try {
    await sends(h, [drop, say(403)], { retryDelay: 37 }, async (x) => {
      must(await until(() => settled) && await until(() => x.ab() === "AAB") && waits.includes(37) && !waits.includes(74), `settleMessage in the notice: ${waits.includes(74) ? "the pause after it is waited out" : `settled ${settled}`}; the peer got ${x.ab()}`);
    }, undefined, (t, s) => {
      const id = /^message '([^']+)' .* is not settled/.exec(t)?.[1];
      if (id && !asked) { asked = true; void s.settleMessage(id, "taken", "seen in its log").then(() => { settled = true; }); }
    });
  } finally { globalThis.setTimeout = timer; }
  for (const as of ["taken", "lost"] as const) {
    const p = await peer({ A: [say(502)] });
    let s: HttpT.HttpRuntime | undefined, said = false, ended = false;
    const peers = { by: p.url, get out() {
      if (s && !said) { said = true; void s.settleMessage(s.runtime.snapshot("e").in_flight.out[0], as, "seen in its log").then(() => { ended = true; }); }
      return p.url;
    } };
    try {
      await sends(h, [], { retryDelay: 50 }, async (x) => {
        s = x.s;
        const got = () => p.got.filter((m) => m !== "Z").join("");
        must(await until(() => ended && got().endsWith("B")) && got() === "AB" && x.lost.length === (as === "lost" ? 1 : 0), `settleMessage as ${as} while peers is read: the peer got ${got()}; lost ${json(x.lost)}`);
      }, peers);
    } finally { await p.close(); }
  }
  // at the very first try, while the step that sends the message is still going on
  for (const as of ["taken", "lost"] as const) {
    const p = await peer(), lost: string[] = [];
    let said: Promise<string> | undefined;
    const peers = { by: p.url, get out() { said ??= s.settleMessage(s.runtime.snapshot("e").in_flight.out[0], as, "seen in its log").then(() => `settled, ${s.runtime.snapshot("e").in_flight.out.length} left`, (e: Error) => e.message); return p.url; } };
    const s = await h.serveHttp(pair, { onNotice: () => {} }, { peers, retryDelay: 1, onLost: (o, why) => { lost.push(`${o.msg}: ${why}`); } });
    try {
      s.runtime.receive("e", "cli", "Go", []);
      await s.idle();
      await new Promise((r) => { setImmediate(r); }); // (a loss is told a turn after it)
      must(/^settled/.test(await said!) && p.got.filter((m) => m !== "Z").join("") === "B" && lost.length === (as === "lost" ? 1 : 0), `settleMessage as ${as} at the first try: ${await said}; the peer got ${p.got.join("")}; lost ${json(lost)}`);
    } finally { await s.close(); await p.close(); }
  }
}

/** `serveHttp` knows that a request never left by a channel of Node's own fetch: a Node whose fetch does not tell each connection
 *  that failed there, with the error it throws, fails here by name */
async function channel() {
  const told = new Set<unknown>(), hear = (m: unknown) => { told.add((m as { error?: unknown }).error); };
  subscribe("undici:client:connectError", hear);
  const plain = net.createServer((c) => { c.on("error", () => {}); c.once("data", () => { c.destroy(); }); });
  await new Promise<void>((ok) => { plain.listen(0, "127.0.0.1", ok); });
  const gone = await nobody();
  try {
    for (const [what, url] of [["to a port where nothing listens", gone.url], ["with no TLS", `https://127.0.0.1:${(plain.address() as net.AddressInfo).port}`], ["to a name with two addresses where nothing listens", gone.url.replace("127.0.0.1", "localhost")]]) {
      const e = await fetch(url, { method: "POST", body: "{}", signal: AbortSignal.timeout(20_000) }).then(() => undefined, (x: Error) => x);
      must(e?.cause !== undefined && told.has(e.cause), `the fetch of Node ${process.version} (undici ${process.versions.undici}) does not tell a connection ${what} on the channel undici:client:connectError (${String(e?.cause ?? e)}): serveHttp takes each such try for one that may have left, and \`attempts\` ends no message of a peer that is down`);
    }
  } finally { unsubscribe("undici:client:connectError", hear); plain.close(); }
}

/** A peer that is down, or that makes no connection: nothing left, so `attempts` may end it; without them, the message comes once
 *  the peer is up, here or at a new URL. A URL to which nothing can be sent, and a request that cannot be built, lose the
 *  message at once, by the cause; but one with a try that may come waits for a better URL */
async function down(h: H) {
  const gone = await nobody();
  const peers = { out: gone.url, by: gone.url };
  await sends(h, [], { attempts: 2 }, async (x) => {
    must(await until(() => x.lost.length === 3), `with attempts, a peer that is down: lost ${json(x.lost)}`);
  }, peers);
  await sends(h, [], {}, async (x) => {
    must(await until(() => x.told.length > 0) && !x.lost.length && !/may still be taken/.test(x.told[0]), `a peer that is down: told ${json(x.told)}, lost ${json(x.lost)}`);
    const up = await peer({}, gone.port);
    try { must(await until(() => up.got.length === 3) && up.got.filter((m) => m !== "Z").join("") === "AB" && !x.lost.length, `once the peer is up it gets ${up.got.join("")}`); } finally { await up.close(); }
  }, peers);
  const moves: Record<string, string> = { ...peers };
  await sends(h, [], {}, async (x) => {
    must(await until(() => x.told.length > 0), "a peer that is down is not told");
    moves.out = moves.by = x.p.url;
    must(await until(() => x.p.got.length === 3) && x.ab() === "AB" && !x.lost.length, `a peer that moved gets ${x.p.got.join("")}; lost ${json(x.lost)}`);
  }, moves);
  // no TLS, in three ways: the request never left
  for (const act of [(c) => { c.end("HTTP/1.1 400 x\r\n\r\n"); }, (c) => { c.destroy(); }, (c) => { c.resetAndDestroy(); }] as ((c: net.Socket) => void)[]) {
    const plain = net.createServer((c) => { c.on("error", () => {}); c.once("data", () => { act(c); }); });
    await new Promise<void>((ok) => { plain.listen(0, "127.0.0.1", ok); });
    const url = `https://127.0.0.1:${(plain.address() as net.AddressInfo).port}`;
    try { await sends(h, [], { attempts: 2 }, async (x) => { must(await until(() => x.lost.length === 3), `https to a plain port, with attempts: lost ${json(x.lost)}, told ${json(x.told)}`); }, { out: url, by: url }); } finally { plain.close(); }
  }
  for (const [url, cause] of [["nowhere", /it is no URL$/], ["localhost:9", /does not begin with http/], ["ftp://127.0.0.1/", /does not begin with http/], ["http://me:secret@127.0.0.1:9", /a user or a password$/], ["http://127.0.0.1:6000", /no such port$/]] as const) {
    await sends(h, [], {}, async (x) => {
      must(await until(() => x.lost.length === 3) && x.lost.every((w) => cause.test(w) && !w.includes("secret")) && !x.told.length, `the URL ${url}: lost ${json(x.lost)}, told ${json(x.told)}`);
    }, { out: url, by: url });
    const next: Record<string, string> = {};
    const p = await peer({ A: [(_q, r) => { next.out = url; r.writeHead(502).end(); }] });
    next.out = next.by = p.url;
    try {
      await sends(h, [], {}, async (x) => {
        must(await until(() => x.told.length > 0) && cause.test(x.told[0].split(". A try")[0]) && !x.lost.length, `a try that may come, then the URL ${url}: lost ${json(x.lost)}, told ${json(x.told)}`);
        delete next.out;
        await sleep(20);
        next.out = p.url;
        must(await until(() => p.got.filter((m) => m !== "Z").join("") === "AAB") && !x.lost.length, `a better URL after ${url}: the peer got ${p.got.join("")}; lost ${json(x.lost)}`);
      }, next);
    } finally { await p.close(); }
  }
  const lost: string[] = [], s = await h.serveHttp(many, { onNotice: () => {} }, { peers: { cli: gone.url }, onLost: (_o, why) => { lost.push(why); } });
  try { s.runtime.receive("e", "adm", "Do", ["#\u4e00"], {}); must(await until(() => lost.length === 1), "a key that no header can carry: the message is not lost"); } finally { await s.close(); }
}

const TIMED = `type K = opaque
contract Adm { message Do(k: K)  queue 1  protocol { initial I  I ? Do -> I } }
contract Cli { key k: K  message Q  message R  message Late  queue 1  protocol { initial I  I ? Q -> W  W ! R -> E  W after 5ms ! Late -> E } }
service S { requires cli: Cli max 1  provides adm: Adm  time { timer lag 0ms } }`;
const EARLY = `type K = opaque
contract Adm { message Do(k: K)  queue 1  protocol { initial I  I ? Do -> I } }
contract Two { key k: K  message A  message B  message R  message Late  queue 2  protocol { initial I  I ? A -> W  W ? B -> V  V ! R -> E  V after 60s ! Late -> E } }
service S { requires q: Two max 1  requires p: Two max 1  provides adm: Adm  time { timer lag 60s } }`;
const early = await gen(EARLY, "component T for S { var once: bool = false  on adm?Do(k) { if not once { once = true  send q[k]!A  send q[k]!B  send p[k]!A  send p[k]!B } }  on q[k]?R { }  on q[k]?Late { }  on p[k]?R { }  on p[k]?Late { } }");
const timed = await gen(TIMED, "component T for S { var st: map K -> { s: int[1..1] } max 1  on adm?Do(k) { if size(st) < 1 { st[k] = { s: 1 }  send cli[k]!Q } }  on cli[k]?R { remove st[k] }  on cli[k]?Late { remove st[k] } }");
/** What a contract timeout discarded is not sent again: a peer that is down for many conversations leaves no message behind, and
 *  the next message of its queue waits for the end of its try, not for the pause after it */
async function timeouts(h: H) {
  await discards(h, 1, 6, say(502));
  await discards(h, 20_000, 1, (_q, r) => { setTimeout(() => { r.writeHead(502).end(); }, 100); });
}
async function discards(h: H, retryDelay: number, rounds: number, act: Act) {
  const p = await peer({ Q: Array<Act>(10_000).fill(act) }), alarms: { at: number; f: () => string }[] = [];
  let now = 1000;
  const s: HttpT.HttpRuntime = await h.serveHttp(timed, { clock: () => now, onNotice: () => {}, schedule: (t) => { if ("msg" in t) alarms.push({ at: t.at, f: () => s.runtime.timeout("e", t.port, t.msg, t.generation, t.key).outcome }); }, unschedule: () => {} }, { peers: { cli: p.url }, retryDelay });
  try {
    for (let k = 0; k < rounds; k++) for (const key of ["#same", `#k${k}`]) {
      const d = s.runtime.receive("e", "adm", "Do", [key], {});
      must(d.sent.length === 1, `conversation ${k} of ${key} sends nothing (${d.outcome})`);
      await sleep(5);
      now += 5;
      const t = alarms.pop()!.f();
      must(t === "received", `the timeout is ${t}`);
    }
    must(await soon(s.idle()), "a message that its conversation's timeout discarded is sent on and on");
    const n = p.got.length;
    p.script.Q = [];
    s.runtime.receive("e", "adm", "Do", ["#same"], {});
    must(await until(() => p.got.length === n + 1), "the next conversation's message does not come");
    await s.idle();
    must(s.runtime.snapshot("e").protocol["cli[#same]"] === "W", "the next conversation is not open");
  } finally { await s.close(); await p.close(); }
}

const ASK = `${GO}contract Ask { message Q(n: int[0..3])  message R(n: int[0..3])  protocol { initial I  I ? Q -> W  W ! R -> I } }
contract Two { message A  message B  message R  queue 2  protocol { initial I  I ? A -> S  S ? B -> T  T ! R -> I } }
contract May { message A  message R  protocol { initial I  I ? A -> S  I ! R -> J  S ! R -> S } }\n`;
const ASKER = [`${ASK}service C { requires q: Ask  provides cli: C }`, "component X for C { var n: int[0..3] = 0  on cli?Go { if n == 0 { n = 1  send q!Q(1) } }  on q?R(k) { if n < 3 { n = n + 1  send q!Q(n) } } }"] as const;
const REPLIER = [`${ASK}service S { provides q: Ask }`, "component Y for S { on q?Q(n) { send q!R(n) } }"] as const;
const TWOS = [`${ASK}service C { requires q: Two  provides cli: C }`, "component X for C { var did: bool = false  on cli?Go { if not did { did = true  send q!A  send q!B } }  on q?R { } }"] as const;
const MAYS = [`${ASK}service C { requires q: May  provides cli: C }`, "component X for C { var did: bool = false  on cli?Go { if not did { did = true  send q!A } }  on q?R { } }"] as const;
const AGAIN = [`contract Once { message Q  message R  message Z  message N  queue 4  protocol { initial I  I ? Q -> W  W ! R -> X  X ! Z -> S  S ? N -> I } }
service S { provides q: Once dedup }`, "component Y for S { on q?Q { send q!R  send q!Z }  on q?N { } }"] as const;
const ASKS = [`${GO}contract One { message Q  message R  queue 1  protocol { initial I  I ? Q -> W  W ! R -> I } }\nservice C { requires q: One  provides cli: C }`, "component X for C { on cli?Go { send q!Q }  on q?R { } }"] as const;
const [asking, replier, twos, mays, again, asks] = await Promise.all([ASKER, REPLIER, TWOS, MAYS, AGAIN, ASKS].map(([s, c]) => gen(s, c)));

/** What the peer sends next can say that it took a message whose every answer was lost: the adapter then goes on, at once. Its
 *  late tries are copies to the receiver, which has its id. A message that no try can have brought, and one that the peer's
 *  next message says nothing of, are sent on */
async function implied(h: H) {
  proved(...ASKER, "the client of the lost answers");
  proved(...REPLIER, "the server of the lost answers");
  await Promise.all((["serveHttp", "serveDurable"] as const).flatMap((to) => (["", "hangs", "slow"] as const).map(async (answers) => {
    // each request's first copy is held on its way until the end, while something in between defers it; its second is taken, and no answer
    // comes back; or the first is taken, and its connection stays open with no answer (`hangs`), or gets it a little after the reply
    // (`slow`). The pause after a try and the time of a try are an hour: only the reply ends them (a try, after `retryDelay`)
    const hangs = answers !== "", how = `${to}${hangs ? `, a try whose answer ${answers === "slow" ? "is slow" : "never comes"}` : ""}`;
    const urls = { c: "", s: "" }, held: (() => void)[] = [], taken: string[] = [], lost: string[] = [], seen = new Set<string>();
    let closed = 0;
    const proxy = http.createServer((q, r) => {
      const xs: Buffer[] = [];
      q.on("data", (x: Buffer) => xs.push(x));
      q.on("end", () => {
        const id = String(q.headers["message-id"]), body = Buffer.concat(xs);
        const go = () => { const o = http.request(urls.s + q.url, { method: "POST", headers: q.headers, agent: false }, (a) => { a.resume(); a.on("end", () => { taken.push(`${JSON.parse(String(body)).n}:${a.statusCode}${a.headers["idempotent-replayed"] ? "r" : ""}`); }); }); o.on("error", (e) => { taken.push(String(e)); }); o.end(body); };
        r.on("close", () => { if (!r.writableEnded) closed++; });
        if (answers === "slow") setTimeout(() => { r.end("{}"); }, 100);
        if (hangs) { go(); return; }
        if (seen.has(id)) { go(); r.destroy(); return; }
        seen.add(id);
        held.push(go);
        say(503, { outcome: "deferred", retry_in: 1 })(q, r);
      });
    });
    await new Promise<void>((ok) => { proxy.listen(0, "127.0.0.1", ok); });
    const peers = { get q() { return urls.c; } };
    const s = to === "serveHttp" ? await h.serveHttp(replier, { onNotice: () => {} }, { peers, retryDelay: 1 })
      : await h.serveDurable(replier, { store: new MemoryStore(), generation: 1, peerAuth: "none", peers, retryDelay: 1, onNotice: () => {}, onBreach: () => {} });
    const c = await h.serveHttp(asking, { onNotice: () => {} }, { peers: { q: `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}` }, retryDelay: answers === "hangs" ? 100 : 3_600_000, timeout: 3_600_000, onLost: (o, why) => { lost.push(`${o.msg}: ${why}`); } });
    Object.assign(urls, { c: c.url, s: s.url });
    try {
      c.runtime.receive("e", "cli", "Go", []);
      const n = () => Number(c.runtime.snapshot("e").variables.n);
      must(await until(() => n() === 3 && !c.runtime.snapshot("e").in_flight.q.length), `${how}: the queue waits for an answer to a message that its peer replied to: ${n()} of 3 questions asked`);
      must(await soon(c.idle()) && !lost.length, `${how}: idle does not resolve, or a message is told lost: ${json(lost)}`);
      const was = taken.filter((x) => !x.endsWith("r")).join();
      for (const go of held) go();
      must(await until(() => taken.length >= (hangs ? 3 : 6)) && was === "1:200,2:200,3:200" && taken.filter((x) => !x.endsWith("r")).length === 3 && c.runtime.snapshot("e").variables.n === 3, `${how}: a late try is taken as a new message: ${taken.join()}`);
      if (hangs) must(answers === "slow" ? !closed : await until(() => closed >= 2), `${how}: ${closed} tries were cut`);
    } finally {
      // (the close waits for a try with no answer: its connection breaks then)
      const end = c.close();
      proxy.closeAllConnections();
      await end;
      await s.close();
      proxy.close();
    }
  })));
  const run = async (g: Generated, script: Record<string, Act[]>, retryDelay: number, f: (s: HttpT.HttpRuntime, p: Awaited<ReturnType<typeof peer>>) => Promise<void>) => {
    const p = await peer(script), s = await h.serveHttp(g, { onNotice: () => {} }, { peers: { q: p.url }, retryDelay });
    try { s.runtime.receive("e", "cli", "Go", []); await f(s, p); } finally { await s.close(); await p.close(); }
  };
  const reply = (s: HttpT.HttpRuntime) => { const d = s.runtime.receive("e", "q", "R", []); must(d.outcome === "received", `the reply is ${d.outcome}`); };
  // A may have come, B never left this side, though the reply says that both came
  await run(twos, { A: Array<Act>(1000).fill(drop) }, 20, async (s, p) => {
    must(await until(() => p.got.length > 0), "no try is made");
    await sleep(5);
    reply(s);
    must(await until(() => p.got.includes("B")), `a message that was never sent is taken for one that came: the peer got ${p.got.join("")}`);
  });
  // every try of A was answered as not taken, though the reply says that it came
  await run(twos, { A: Array<Act>(4).fill(say(429)) }, 20, async (s, p) => {
    must(await until(() => p.got.length > 0), "no try is made");
    await sleep(5);
    reply(s);
    must(await until(() => p.got.includes("B")) && p.got.join("") === "AAAAAB", `a message whose every try was turned away is taken for one that came: the peer got ${p.got.join("")}`);
  });
  // R was taken, as N says. The copies of R and Z that a repeated Q brought have the ids of those: R does not wait for its copy
  {
    const p = await peer({ R: Array<Act>(1000).fill(drop) }), s = await h.serveHttp(again, { onNotice: () => {} }, { peers: { q: p.url }, retryDelay: 20 });
    try {
      const saw = [["Q", "q1"], ["Q", "q1"], ["N", "n1"]].map(([m, id]) => s.runtime.receive("e", "q", m, [], { id }).outcome);
      must(saw.join() === "received,replayed,received", `a repeated question is ${saw.join()}`);
      must(await until(() => p.got.includes("Z")), `a message known to be taken waits for a copy with its id: the peer got ${[...new Set(p.got)].join("")}`);
    } finally { await s.close(); await p.close(); }
  }
  // the peer may send this R before it takes A
  await run(mays, { A: [drop, drop, drop] }, 20, async (s, p) => {
    must(await until(() => p.got.length > 0), "no try is made");
    reply(s);
    must(await until(() => p.got.length === 4), `a message that a reply says nothing of is not sent on: the peer got ${p.got.join("")}`);
  });
  // (the requests that the adapter asks of `fetch`, also those that are ended before they leave)
  // `read`: what is called, by the peer's URL, once an answer of it has come whole and is being judged
  const real = globalThis.fetch, asked: string[] = [], read = new Map<string, () => void>();
  globalThis.fetch = (async (...a: Parameters<typeof fetch>) => {
    if (a[0] instanceof Request) asked.push(a[0].url);
    const res = await real(...a), judged = a[0] instanceof Request ? read.get(new URL(a[0].url).origin) : undefined, { headers } = res;
    if (judged) Object.defineProperty(headers, "get", { value: (n: string) => { if (n === "idempotent-replayed") judged(); return Headers.prototype.get.call(headers, n); } });
    return res;
  }) as typeof fetch;
  try { await Promise.all([...ends(h), ...settles(h, asked, read), ...stays(h)]); } finally { globalThis.fetch = real; }
}

/** The host settles a message itself (`runtime.settle`): no try more is made of it, on a port with a contract timeout and on one with none,
 *  whether a try of it can have come or not, and one that waits for its answer is ended at once: the waits here are of an hour. The word
 *  is of that message, and with `taken` of those before it on its queue, which the peer took first. `onLost` and `onNotice` say nothing */
function settles(h: H, asked: string[], judging: Map<string, () => void>): Promise<void>[] {
  type Case = [when: string, act: Act | undefined, read: number | "answer", wait: number, who: 0 | 1, as: "taken" | "lost", saw: string];
  const HOUR = 3_600_000, cases: Case[] = (["taken", "lost"] as const).flatMap((as): Case[] => [
    ["in a pause", drop, 0, HOUR, 0, as, "AB"],
    ["in a pause after an answer that says it was not taken", say(429), 0, HOUR, 0, as, "AB"],
    ["in a try with no answer", hang, 0, HOUR, 0, as, "AB"],
    ["while the peers are read for its first try", undefined, 1, HOUR, 0, as, "B"],
    ["while the peers are read for its second try", drop, 2, 20, 0, as, "AB"],
    // (nothing is told of it: the host spoke before the adapter had judged the answer)
    ["while a refusal that ends it is judged", say(403), "answer", HOUR, 0, as, "AB"],
  ]);
  // (the second message, while the first is being sent: of the first, `lost` says nothing, so it is sent on)
  cases.push(["while the one before it is in a pause", drop, 0, HOUR, 1, "taken", "A"], ["while the one before it is in a try", hang, 0, HOUR, 1, "taken", "A"], ["while the peers are read for the second try of the one before it", drop, 2, 20, 1, "lost", "AA"]);
  return [twos, early].flatMap((g) => [
    ...cases.map(async ([when, act, read, wait, who, as, saw]) => {
      const how = `${who ? "the second" : "the first"} message settled as ${as} by the host ${when}, ${g === early ? "with a contract timeout" : "with no contract timeout"}`;
      const p = await peer({ A: act ? [act] : [] }), other = await peer(), told: string[] = [];
      let reads = 0, ids: string[] = [];
      const word = () => { ids = Object.entries(s.runtime.snapshot("e").in_flight).find(([k]) => k.startsWith("q"))![1]; s.runtime.settle("e", "q", ids[who], as); };
      const s: HttpT.HttpRuntime = await h.serveHttp(g, { onNotice: (t) => { told.push(t); }, schedule: () => {}, unschedule: () => {} }, { peers: { p: other.url, get q() { if (++reads === read) word(); return p.url; } }, retryDelay: wait, timeout: HOUR, onLost: (o) => { told.push(`${o.msg} is lost`); } });
      let judged = false;
      if (read === "answer") judging.set(p.url, () => { if (!judged) { judged = true; word(); } });
      const all = async () => { try {
        if (g === early) s.runtime.receive("e", "adm", "Do", ["#k"], {}); else s.runtime.receive("e", "cli", "Go", []);
        if (!read) { must(await until(() => p.got.length > 0), `${how}: no try comes to the peer`); await sleep(15); word(); }
        const idle = await soon(s.idle());
        must(idle && p.got.join("") === saw, `${how}: the peer got ${p.got.join("")}, ${saw} expected${idle ? "" : "; idle does not resolve"}`);
        if (read === "answer") must(judged, `${how}: no answer is judged`);
        else if (read) { const n = asked.filter((x) => x.startsWith(`${p.url}/`) && x.endsWith("/A")).length; const w = who ? read : read - 1; must(n === w, `${how}: ${n} requests of the first are made, ${w} expected`); }
        must(!told.length, `${how}: the host is told ${json(told)}`);
        must(!Object.values(s.runtime.snapshot("e").in_flight).flat().length, `${how}: a message is left in flight`);
      } finally { await p.close(); await other.close(); await s.close(); } };
      await inTime(() => `${how}: the peer got ${p.got.join("")}`, 60, all());
    }),
  ]).concat([(async () => {
    // a replay's copy, by its `ref`: the word on the original says nothing of it
    const p = await peer({ R: [drop, drop] }), s = await h.serveHttp(again, { onNotice: () => {} }, { peers: { q: p.url }, retryDelay: HOUR });
    try {
      const [, copy] = ["1", "2"].map(() => s.runtime.receive("e", "q", "Q", [], { id: "q1" }).sent[0]);
      must(await until(() => p.got.length > 0), "a copy settled by the host: no try comes to the peer");
      s.runtime.settle("e", "q", copy.id);
      must(await until(() => p.got.join("") === "RZR"), `a copy whose original the host settled: the peer got ${p.got.join("")}`);
      await sleep(15);
      s.runtime.settle("e", "q", copy.ref!);
      must(await soon(s.idle()), `a copy settled by the host: idle does not resolve; the peer got ${p.got.join("")}`);
    } finally { await p.close(); await s.close(); }
  })()]);
}

/** A message that the runtime took off holds nothing from then on, though no message follows it that would show so: not its queue, and not
 *  `idle`. The handlers here send nothing. In each case the wait is an hour long, or the try has no answer and an hour to get one */
function ends(h: H): Promise<void>[] {
  const HOUR = 3_600_000;
  type S = HttpT.HttpRuntime;
  type P = Awaited<ReturnType<typeof peer>>;
  const after = async (what: string, g: Generated, acts: Act[], opts: Opts, f: (s: S, p: P, sent: string[], alarms: (() => unknown)[]) => unknown, more: (s: S, p: P) => Promise<void> = async () => {}, first: (s: S, p: P) => void = () => {}) => {
    const p = await peer({ A: [...acts], Q: [...acts] }), alarms: (() => unknown)[] = [];
    let now = 0;
    const s: S = await h.serveHttp(g, { clock: () => now, onNotice: () => {}, schedule: (t) => { if ("msg" in t) alarms.push(() => { now = t.at; return s.runtime.timeout("e", t.port, t.msg, t.generation, t.key).outcome; }); }, unschedule: () => {} }, { timeout: HOUR, peers: { q: p.url, cli: p.url }, ...opts });
    const all = async () => { try {
      first(s, p);
      const { sent } = g === timed ? s.runtime.receive("e", "adm", "Do", ["#k"], {}) : s.runtime.receive("e", "cli", "Go", []);
      must(await until(() => p.got.length > 0), `${what}: no try comes to the peer`);
      await sleep(20);
      if (g === timed) must(alarms.pop()!() === "received", `${what}: the timeout is not taken`);
      await f(s, p, sent.map((o) => o.id), alarms);
      await more(s, p).catch((e: unknown) => { throw new Error(`${what}: ${(e as Error).message}`); });
      must(await soon(s.idle()), `${what}: idle does not resolve; the peer got ${p.got.join("")}`);
    } finally { await p.close(); await s.close(); } };
    await inTime(() => `${what}: the peer got ${p.got.join("")}`, 60, all());
  };
  const says = (s: S) => { must(s.runtime.receive("e", "q", "R", []).outcome === "received", "the reply is not received"); };
  const posts = async (s: S) => { must((await fetch(`${s.url}/v0/e/q/R`, { method: "POST", headers: { "message-id": "r" }, body: "{}" })).status === 200, "the reply is not received"); };
  const goesOn = async (_s: S, p: P) => { must(await until(() => p.got.includes("B")), "the message behind it does not go"); };
  let away = 0, answer!: () => void, first!: () => void;
  return [
    ...([[[hang], { retryDelay: 20 }, "a try with no answer"], [[drop], { retryDelay: HOUR }, "a pause"]] as [Act[], Opts, string][]).flatMap(([acts, opts, during]) => [
      after(`a reply that the host gives, in ${during}`, asks, acts, opts, says),
      after(`a reply over HTTP, in ${during}`, asks, acts, opts, posts),
      after(`a reply, with a message behind, in ${during}`, twos, acts, opts, posts, goesOn),
      after(`a settlement by the host, in ${during}`, asks, acts, opts, (s, _p, [q]) => { s.runtime.settle("e", "q", q); }),
      // (nothing goes on: the host said that the peer took the later one, so it took this one first, and each is sent no more. A reply that
      // says so of a message that never left is a peer's word against what the sender knows; this is the host's, as with `settleMessage`)
      after(`a settlement of a later message by the host, in ${during}`, twos, acts, opts, (s, _p, [, b]) => { s.runtime.settle("e", "q", b); }, async (s, p) => { await soon(s.idle()); must(p.got.join("") === "A", `the peer got ${p.got.join("")}`); }),
    ]),
    after("a contract timeout, in a pause", timed, [drop], { retryDelay: HOUR }, () => {}),
    // (what the timeout discarded may still be taken: the peer has its time to answer)
    after("a contract timeout, in a try", timed, [(_q, r) => { r.on("close", () => { if (!r.writableEnded) away++; }); answer = () => { r.end("{}"); }; }], { retryDelay: 1 }, () => {}, async () => { await sleep(150); must(!away, "a try of a message that a contract timeout discarded is cut"); answer(); }),
    // the next conversation's message waits behind that of the first, whose answer is slow, when its own timeout comes: it is not sent
    after("a contract timeout of a message that waits", timed, [(_q, r) => { first = () => { r.end("{}"); }; }], { retryDelay: 1 }, (s, _p, _sent, late) => {
      must(s.runtime.receive("e", "adm", "Do", ["#k"], {}).sent.length === 1, "the next conversation sends nothing");
      must(late.pop()!() === "received", "its timeout is not taken");
      first();
    }, async (s, p) => { await s.idle(); must(p.got.length === 1, `the peer got ${p.got.length} messages`); }),
    // the first message of a step is handed over, and the host settles others of that step while `peers` is read for it: one behind it on
    // its queue, and the first of another queue. Nothing else can take one off then: the runtime refuses it
    ...(["taken", "lost"] as const).map(async (as) => {
      const p = await peer(), refused: string[] = [], lost: string[] = [], what = `messages settled as ${as} before they are handed over`;
      let go: S | undefined;
      const url = () => {
        const s = go;
        go = undefined;
        if (s) {
          const { "q[#k]": q, "p[#k]": o } = s.runtime.snapshot("e").in_flight;
          for (const f of [() => s.runtime.receive("e", "q", "R", [], { key: "#k" }), () => s.runtime.timeout("e", "q", "Late", 1, "#k"), () => { s.runtime.importInstance("e", null); }]) try { f(); refused.push("taken"); } catch { refused.push("refused"); }
          s.runtime.settle("e", "p", o[0], as);
          s.runtime.settle("e", "q", q[1], "lost");
        }
        return p.url;
      };
      const s: S = await h.serveHttp(early, { onNotice: () => {}, schedule: () => {}, unschedule: () => {} }, { peers: { get q() { return url(); }, get p() { return url(); } }, retryDelay: 1, onLost: (o) => { lost.push(o.msg); } });
      try {
        go = s;
        s.runtime.receive("e", "adm", "Do", ["#k"], {});
        must(await soon(s.idle()), `${what}: idle does not resolve`);
        must(refused.join() === "refused,refused,refused", `${what}: a reply, a timeout and an import there are ${refused.join()}`);
        must([...p.got].sort().join("") === "AB" && !lost.length, `${what}: the peer got ${p.got.join("")}; lost ${json(lost)}`);
        must(!Object.values(s.runtime.snapshot("e").in_flight).flat().length, `${what}: a message is left in flight`);
      } finally { await p.close(); await s.close(); }
    }),
    // the reply comes while `peers` is read for the next try, which then has no answer
    (async () => {
      let reads = 0, url = "";
      const s: S[] = [];
      await after("a reply while the peers are read", asks, [drop, hang], { retryDelay: 60, peers: { get q() { if (++reads === 2) says(s[0]); return url; } } }, () => {}, async (_s, p) => { must(await until(() => reads === 2) && p.got.length <= 2, `no second try is made, or a third: the peer got ${p.got.length}`); }, (x, p) => { s.push(x); ({ url } = p); });
    })(),
  ];
}

/** A message whose instance the host took out, or put another state in the place of, is sent on, and in its order: that says nothing of
 *  what the peer has. The peer takes no request until it is `up`: it breaks each ("in a pause"), or refuses it with a 429, or gives
 *  no answer for 100 ms and then breaks it ("in a try with no answer"). Where a try more would change the outcome, the pause is an hour,
 *  and a request with no answer is held until `cut` */
function stays(h: H): Promise<void>[] {
  type S = HttpT.HttpRuntime;
  type X = { s: S; got: string[]; up: () => void; id: string; before: InstanceData; late: (entity?: string) => void; next: () => void; cut: () => void; away: () => number };
  const HOUR = 3_600_000;
  const one = async (what: string, g: Generated, breaks: boolean | "refuses", wait: number, saw: RegExp, f: (x: X) => unknown) => {
    const got: string[] = [];
    let up = false, away = 0;
    const held: http.ServerResponse[] = [], p = http.createServer((q, r) => { q.resume(); q.on("end", () => { got.push(up ? q.url!.split("/").pop()! : "-"); if (up) { r.end("{}"); return; } if (breaks === "refuses") { r.writeHead(429).end("{}"); return; } if (breaks) { r.destroy(); return; } r.on("close", () => { away++; }); if (wait === HOUR) held.push(r); else setTimeout(() => { r.destroy(); }, 100); }); });
    await new Promise<void>((ok) => { p.listen(0, "127.0.0.1", ok); });
    const cut = () => { up = true; for (const r of held.splice(0)) r.destroy(); };
    const url = `http://127.0.0.1:${(p.address() as net.AddressInfo).port}`, lost: string[] = [], how = `${what}, ${breaks === "refuses" ? "in a pause after a refusal" : breaks ? "in a pause" : "in a try with no answer"}`;
    const alarms: Scheduled[] = [];
    let now = 0;
    const s = await h.serveHttp(g, { clock: () => now, onNotice: () => {}, schedule: (t) => { alarms.push(t); }, unschedule: () => {} }, { peers: { q: url, cli: url }, retryDelay: wait, timeout: HOUR, onLost: (o) => { lost.push(o.msg); } });
    // the contract timeout of the conversation comes, and the next conversation begins (on `timed`)
    const late = (entity = "e") => { const t = alarms.pop()!; now = t.at; must("msg" in t && s.runtime.timeout(entity, t.port, t.msg, t.generation, t.key).outcome === "received", `${how}: the timeout is not taken`); };
    const next = () => { must(s.runtime.receive("e", "adm", "Do", ["#k"], {}).sent.length === 1, `${how}: nothing is sent`); };
    const all = async () => { try {
      if (g === timed) next();
      else {
        s.runtime.receive("e", "q", "R", []); // (rejected: it makes the instance, with nothing sent)
        must(s.runtime.exportInstance("e") !== null, "a rejection makes no instance");
      }
      const before = s.runtime.exportInstance("e")!;
      const id = g === timed ? Object.values(s.runtime.snapshot("e").in_flight).flat()[0] : s.runtime.receive("e", "cli", "Go", []).sent[0].id;
      must(await until(() => got.length > 0), `${how}: no try comes to the peer`);
      if (breaks) await sleep(15);
      await f({ s, got, up: () => { up = true; }, id, before, late, next, cut, away: () => away });
      up = true;
      must(await soon(s.idle()), `${how}: idle does not resolve; the peer got ${got.join("")}`);
      must(saw.test(got.join("")) && !lost.length, `${how}: the peer got ${got.join("")}; lost ${json(lost)}`);
      must(!Object.values(s.runtime.snapshot("e").in_flight).flat().length, `${how}: a message is left in flight`);
    } finally { p.closeAllConnections(); p.close(); await s.close(); } };
    await inTime(() => `${how}: the peer got ${got.join("")}`, 60, all());
  };
  const out = (gap: number) => async ({ s }: Pick<X, "s">) => { const d = s.runtime.exportInstance("e"); s.runtime.importInstance("e", null); if (gap) await sleep(gap); s.runtime.importInstance("e", d); };
  return [
    // the host's word, which an older state takes back; then the peer's reply, or the contract timeout. That is another reason, with rules of
    // its own: a message of which no try can have come is sent on, and a try of one that a timeout discarded is not cut
    one("the state from before a settlement by the host, then a reply", asks, "refuses", 100, /^-+Q$/, ({ s, id }) => {
      const d = s.runtime.exportInstance("e");
      s.runtime.settle("e", "q", id, "lost");
      s.runtime.importInstance("e", d);
      must(s.runtime.receive("e", "q", "R", []).outcome === "received", "the reply is not received");
    }),
    one("the state from before a settlement by the host, then a contract timeout", timed, false, HOUR, /^-Q$/, async ({ s, id, late, next, cut, away }) => {
      const d = s.runtime.exportInstance("e");
      s.runtime.settle("e", "cli", id, "lost");
      s.runtime.importInstance("e", d);
      await sleep(5);
      late();
      next();
      await sleep(100);
      must(!away(), "a try of a message that a contract timeout discarded is cut");
      cut();
    }),
  ].concat([true, false].flatMap((breaks) => [
    ...[0, 20, 250].flatMap((gap) => [
      one(`an instance taken out, and back after ${gap} ms`, asks, breaks, 100, /^-+Q$/, out(gap)),
      one(`an instance taken out, and back after ${gap} ms, with a message behind`, twos, breaks, 100, /^-+AB$/, out(gap)),
    ]),
    one("an instance taken out for good", asks, breaks, 100, /^-+Q$/, ({ s }) => { s.runtime.importInstance("e", null); }),
    one("an instance taken out for good, on a port with a contract timeout", timed, breaks, 100, /^-+Q$/, ({ s }) => { s.runtime.importInstance("e", null); }),
    one("an instance taken out for good, and the operator's word", twos, breaks, HOUR, /^-B$/, async ({ s, up, id }) => { s.runtime.importInstance("e", null); up(); await s.settleMessage(id, "taken", "seen in its log"); }),
    one("the state from before the message", asks, breaks, 100, /^-+Q$/, ({ s, before }) => { s.runtime.importInstance("e", before); }),
    // (a state in which the reply did not come has the message in flight again, and waits for it)
    one("the state from before the reply", asks, breaks, 100, /^-+Q$/, ({ s }) => { const d = s.runtime.exportInstance("e"); s.runtime.receive("e", "q", "R", []); s.runtime.importInstance("e", d); }),
    // what a contract timeout discarded is in flight again in the state from before it. Taken out after that, it is as one that no timeout
    // discarded, whether the state came back before the adapter looked or after, and whether the message was being sent or waited
    one("the state from before a contract timeout, taken out later", timed, breaks, 100, /^-+Q$/, async ({ s, late }) => {
      const d = s.runtime.exportInstance("e");
      late();
      s.runtime.importInstance("e", d);
      await sleep(20);
      await out(250)({ s });
    }),
    ...(breaks ? [] : [one("the state from before a contract timeout of a message that waits, put back later", timed, breaks, HOUR, /^-Q$/, async ({ s, late, next, cut }) => {
      late();
      next();
      const d = s.runtime.exportInstance("e");
      late();
      await sleep(5);
      s.runtime.importInstance("e", d);
      await sleep(5);
      await out(20)({ s });
      cut();
    })]),
    one("the state from before a contract timeout, given to another entity", timed, breaks, HOUR, /^-$/, ({ s, late, cut }) => { const d = s.runtime.exportInstance("e"); late(); s.runtime.importInstance("f", d); cut(); }),
    // the same of the host's own word, which holds again once a state without the message is put in place
    one("the state from before a settlement by the host", asks, breaks, 100, /^-+Q$/, ({ s, id }) => { const d = s.runtime.exportInstance("e"); s.runtime.settle("e", "q", id, "lost"); s.runtime.importInstance("e", d); }),
    one("the state from before a settlement by the host, then the one after it", asks, breaks, HOUR, /^-$/, async ({ s, id }) => {
      const d = s.runtime.exportInstance("e");
      s.runtime.settle("e", "q", id, "lost");
      const after = s.runtime.exportInstance("e");
      s.runtime.importInstance("e", d);
      await sleep(5);
      s.runtime.importInstance("e", after);
    }),
    // that state, then the one after the timeout again: the timeout counts, and the next conversation's message is the first to go
    one("the state from before a contract timeout, then the one after it", timed, breaks, HOUR, /^-Q$/, async ({ s, late, next, cut }) => {
      const d = s.runtime.exportInstance("e");
      late();
      const after = s.runtime.exportInstance("e");
      s.runtime.importInstance("e", d);
      await sleep(5);
      s.runtime.importInstance("e", after);
      next();
      cut();
    }),
    one("the state from before a contract timeout, then the one after it given to another entity", timed, breaks, 100, /^-+Q$/, ({ s, late }) => {
      const d = s.runtime.exportInstance("e");
      late();
      const after = s.runtime.exportInstance("e");
      s.runtime.importInstance("e", d);
      s.runtime.importInstance("f", after);
    }),
    // a state given to another entity too: what comes to that one says nothing of the message of this one
    ...([["a settlement", asks, ({ s, id }) => { s.runtime.settle("f", "q", id); }],
      ["a reply", asks, ({ s }) => { must(s.runtime.receive("f", "q", "R", []).outcome === "received", "the reply is not received"); }],
      ["a contract timeout", timed, ({ late }) => { late("f"); }]] as [string, Generated, (x: X) => void][]).map(([what, g, f]) =>
      one(`${what} of another entity with the same state`, g, breaks, 100, /^-+Q$/, (x) => { x.s.runtime.importInstance("f", x.s.runtime.exportInstance("e")); f(x); must(!Object.values(x.s.runtime.snapshot("f").in_flight).flat().length, "the other's is still in flight"); })),
    // (no code of a host runs there: the step is made to throw between what it takes off and the state that it keeps)
    one("a reply whose step throws before its state is kept", asks, breaks, 100, /^-+Q$/, ({ s }) => {
      const r = s.runtime as unknown as Record<string, unknown>;
      r.openedPast = () => { throw new Error("thrown here"); };
      try { s.runtime.receive("e", "q", "R", []); must(false, "the step does not throw"); } catch (e) { must((e as Error).message.includes("thrown here"), (e as Error).message); } finally { delete r.openedPast; }
    }),
  ]));
}

/** A try ends when it should, whatever a collection took of what `fetch` keeps: by its time, by the peer's reply, by the operator's
 *  word, and before a close. The sender is warm, as one that has run for a while, and each request ends too: its peer sees the
 *  connection close. That a turn keeps its request is caught whether the engine has compiled the sender or not, as nothing else does.
 *  Each round has a peer of its own: the one before cut its connections, and a `fetch` just after may still take one of those. A try
 *  that fails all the same while the sender warms up fails the round at once; one whose time ran out, on a slow machine, is made again
 *  after `PAUSE`, longer than the round looks at a try */
async function collected(h: H) {
  v8.setFlagsFromString("--expose_gc");
  const gc = vm.runInNewContext("gc") as () => void, N = 5, PAUSE = 3000;
  let mode: "" | "no answer" | "half an answer" = "", closed = 0, n = 0;
  const wrong: string[] = [], want = (ok: boolean, what: string) => { if (!ok) wrong.push(what); if (patience < PATIENCE) must(!wrong.length, wrong[0]); };
  const tries = new Map<string, number>(), listens = async () => { const p = http.createServer((q, r) => {
    q.resume();
    q.on("end", () => {
      if (!mode) { r.end("{}"); return; }
      const e = q.url!.split("/")[2];
      tries.set(e, (tries.get(e) ?? 0) + 1);
      r.on("close", () => { closed++; });
      if (mode === "half an answer") { r.writeHead(200, { "content-length": "10" }); r.write("{"); }
    });
  });
  await new Promise<void>((ok) => { p.listen(0, "127.0.0.1", ok); }); return p; };
  const loose: unknown[] = [], hear = (e: unknown) => { loose.push(e); };
  process.on("unhandledRejection", hear);
  // (a `fetch` that hears of no abort at all: its request goes on, so the try counts as one that may be taken)
  const real = globalThis.fetch;
  globalThis.fetch = (async (r: Request) => real(r.url, { method: r.method, headers: r.headers, body: await r.text() })) as typeof fetch;
  try {
    await sends(h, [hang, say(403), say(200)], { timeout: 300 }, async (x) => { const ok = await until(() => /^AAA+B$/.test(x.ab())) && !x.lost.length; if (!ok) await x.p.close(); must(ok, `a fetch that hears of no abort: the peer got ${x.ab()}; lost ${json(x.lost)}`); });
  } finally { globalThis.fetch = real; }
  try {
    for (const how of ["no answer", "half an answer"] as const) for (const end of ["time", "reply", "word", "close"] as const) await inTime(() => `${how}, ended by ${end}, after ${n} replies in all`, 90, (async () => {
      const p = await listens(), url = `http://127.0.0.1:${(p.address() as net.AddressInfo).port}`;
      const s = await h.serveHttp(asks, { onNotice: () => {} }, { peers: { q: url }, retryDelay: end === "reply" ? 20 : PAUSE, timeout: end === "time" || end === "close" ? 600 : 3_600_000 });
      const all = Array.from({ length: N }, (_x, k) => `e${k}`), go = (e: string) => s.runtime.receive(e, "cli", "Go", []).sent[0].id, reply = (e: string) => { s.runtime.receive(e, "q", "R", [], { id: `r${++n}` }); };
      let ended = false, broke!: (e: Error) => void;
      const broken = new Promise<never>((_ok, no) => { broke = no; }), fails = (m: unknown) => { const { request: r, error: e } = m as { request: { origin: unknown }; error: Error }; if (String(r.origin) === url && e.name !== "TimeoutError") broke(new Error(`${how}, ended by ${end}: a try fails while the sender warms up: ${String(e)}`)); };
      try {
        mode = "";
        subscribe("undici:request:error", fails);
        try { for (let k = 0; k < 160; k++) { all.forEach(go); await Promise.race([s.idle(), broken]); all.forEach(reply); } } finally { unsubscribe("undici:request:error", fails); }
        mode = how; tries.clear(); closed = 0;
        const ids = all.map(go);
        must(await until(() => tries.size === N), `${end}: no try is made`);
        await sleep(20);
        for (let k = 0; k < 5; k++) { gc(); await sleep(2); }
        const what = `${how}, ended by ${end === "word" ? "settleMessage" : `the ${end}`}, after a collection`;
        if (end === "reply") { for (const e of all) { reply(e); go(e); } want(await until(() => [...tries.values()].every((x) => x === 2)), `${what}: ${[...tries.values()].filter((x) => x === 1).length} of ${N} queues wait`); }
        if (end === "word") want(await soon(Promise.all(ids.map((id) => s.settleMessage(id, "taken", "seen in its log")))), `${what}: it does not resolve`);
        if (end === "time" || end === "word" || end === "reply") want(await until(() => closed >= N), `${what}: ${N - closed} of ${N} requests go on`);
        else want(await soon(s.close()), `${what}: close does not resolve`);
        ended = true;
      } finally { p.closeAllConnections(); p.close(); if (ended) await Promise.race([s.close(), sleep(1500)]); }
    })());
    await sleep(20);
    must(!wrong.length, wrong.join("; "));
    must(!loose.length, `a try that was ended leaves a rejection: ${String(loose[0])}`);
  } finally { process.off("unhandledRejection", hear); }
}

const GATES: Record<string, (h: H) => Promise<void>> = { channel, collected, implied, answers, late, records, pace, closing, operator, down, timeouts };
const SAYS: Record<string, string> = {
  collected: "a try ends by its time, its peer's reply, the operator's word and before a close, whatever a collection took",
  implied: "a message whose answers are all lost, and which its peer's next message shows taken: the queue goes on at once, and a late try is a copy",
  channel: "Node's own fetch tells each connection that was never made on the channel that serveHttp reads",
  answers: "each answer, after a try with no answer and without one: the next message goes only once no try of this one can be taken",
  late: "a request held on its way comes before the next message or not at all, with a loss budget and without, over both receivers",
  records: "a VIZ receiver says from its record what it did with a message whose answer was lost, taken, rejected or refused, at both ends",
  pace: "waits that double to 128 times the first and hold no process; the host is told after three tries, again after 32, and of a refusal at once; the queue's bound; the close",
  closing: "the close resolves once the message in flight and those behind it are settled, and told where they are lost",
  operator: "settleMessage ends a wait and a try, and is heard while `peers` is read, as taken and as lost, with a reason, for the message being sent alone",
  down: "a peer that is down, moves, or has no TLS: the message waits for it, or is given up after `attempts`; URLs that cannot be used",
  timeouts: "what a contract timeout discarded is not sent again, and leaves nothing behind",
};
for (const [name, f] of Object.entries(GATES)) {
  if (only && only !== name) continue;
  let why = "";
  try { await inTime(() => `the gate ${name}`, 300, f(httpOf)); } catch (e) { why = (e as Error).message; }
  line(!why, `${SAYS[name]}${why ? `: ${why}` : ""}`);
}

const M = (gate: string, name: string, from: string, to: string, of = "http.ts") => ({ gate, name, from, to, of });
const MUTANTS = [
  M("late", "a message is given up after its tries, whatever became of them", "while (open || failed < attempts) {", "while (failed < attempts) {"),
  M("late", "a refusal of anyone ends a message with a try that may come", "if (proves === \"never\" && !open) break;", "if (proves === \"never\" || proves === \"later\") { end = \"taken\"; break; }"),
  M("answers", "a try with no answer leaves no mark", "          open ||= proves === \"nothing\";\n", ""),
  M("answers", "a connection that broke leaves no mark", "if (!neverLeft(e)) open = true;", "if (e === undefined) open = true;"),
  M("answers", "a final refusal ends a message with a try that may come", "if (proves === \"never\" && !open) break;", "if (proves === \"never\") break;"),
  M("answers", "a rejection with no record ends a message with a try that may come", "(proves === \"turned\" && !open)", "proves === \"turned\""),
  M("answers", "the record of a rejection is not read", "replayed && (outcome", "false && (outcome"),
  M("answers", "any answer that says it is replayed is a record", "replayed && (outcome === \"rejected\" || outcome === \"refused\")", "replayed"),
  M("answers", "an id on record with no answer proves nothing", " || code === RECORDED_NOT_RUN) return", ") return"),
  M("answers", "an id on record of nobody known is a refusal", "  if (outcome === \"unknown\") return \"nothing\";\n", ""),
  M("answers", "a 429 of something in between is final", "status === 408 || status === 425 || status === 429 ?", "status === 408 || status === 425 ?"),
  M("answers", "a rejection with a code is the protocol's", "if (code === undefined && (status", "if (true && (status"),
  M("answers", "a step that threw proves that nothing was taken", "return outcome === \"violation\" || outcome === \"refused\" ?", "return outcome !== undefined ?"),
  M("answers", "a refused step proves nothing", "return outcome === \"violation\" || outcome === \"refused\" ?", "return outcome === \"refused\" ?"),
  M("answers", "a redirect is followed", "redirect: \"manual\"", "redirect: \"follow\""),
  M("answers", "a message refused is not told lost", "    if (end === \"lost\") lost(o, why);\n", ""),
  M("records", "the record of a rejection is not read, between two services", "replayed && (outcome", "false && (outcome"),
  M("pace", "the waits do not grow", "* 2 ** Math.min(failed, LONGER);", "* 1;"),
  M("pace", "the waits grow with no bound", "* 2 ** Math.min(failed, LONGER);", "* 2 ** failed;"),
  M("pace", "a wait keeps the process alive", "if (this.free) p.h.unref();", ""),
  M("pace", "the host is told of nothing", "tries === TELL_AFTER || (told", "false || (told"),
  M("pace", "the host is told once", "(told && tries - told >= TELL_EVERY)", "false"),
  M("pace", "a refusal is told late", "(over && !refused) || tries", "tries"),
  M("pace", "a refusal is told at each try", "        refused ||= over;\n", ""),
  M("pace", "a close does not say that a try may be taken", "${open ? \" (a try", "${!open ? \" (a try"),
  M("closing", "the close waits for no try", "do { await idle(); await new Promise((r) => { setImmediate(r); }); } while (pending.size || untold);", "await new Promise((r) => { setImmediate(r); });"),
  M("operator", "the operator's word does not end a wait", "      turn.cut.abort();\n      turn.ended?.();\n", "      turn.cut.abort();\n"),
  M("operator", "the operator's word does not end a try", "      turn.cut.abort();\n", ""),
  M("operator", "the operator's word while peers is read is not heard", "      if (turn.word) break;\n      if (settledBy(flight))", "      if (settledBy(flight))"),
  M("collected", "nobody keeps the request of a try", "const { res, text } = await answerTo(turn.req, turn.cut.signal);", "const said = answerTo(turn.req, turn.cut.signal); turn.req = undefined; const { res, text } = await said;"),
  M("collected", "a try ends only when its fetch does", ", ended]);", "]);"),
  M("operator", "a fetch that throws leaves a rejection behind", "[asked(req)", "[fetch(req)"),
  M("implied", "a message that its peer replied to waits for an answer", "(open && o.ref === undefined)", "false"),
  M("implied", "a message that no try can have brought is taken for one that came", "(open && o.ref === undefined)", "(o.ref === undefined)"),
  M("implied", "a message that a reply says nothing of is not sent on", "(f.left && !f.back && (lapses(o) || (open && o.ref === undefined)));", "(lapses(o) || (open && o.ref === undefined));"),
  M("implied", "a message whose instance is taken out is taken for one that came", "|| (f.left && !f.back && (lapses(o)", "|| ((f.left || !runtime.exportInstance(o.entity)) && !f.back && (lapses(o)"),
  M("implied", "a message that an older state has in flight again is not sent on", "        if (flight?.entity !== entity || !flight.left) continue;\n", "        continue;\n"),
  M("implied", "a message that waits, and that an older state has in flight again, is not sent on", "|| !flight.left) continue;", "|| !flight.left || !flight.look) continue;"),
  M("implied", "what a timeout discarded is sent on though a newer state lacks it", "if (!ids.has(flight.id)) {", "if (false) {"),
  M("implied", "a newer state that lacks a message ends no pause", "{ notAgain(flight); lookAt(flight); }", "{ notAgain(flight); }"),
  M("implied", "a state of another entity that lacks a message ends it", "of again.get(entity) ?? [])", "of [...again.values()].flatMap((those) => [...those]))"),
  M("implied", "what is told of another entity's message is taken for this one's", "if (flight?.entity !== entity) continue;", "if (!flight) continue;"),
  M("implied", "an instance taken out is taken for a state that lacks its messages", "    if (!d) { this.instances", "    if (!d) { this.left?.put(entity, new Set()); this.instances", "index.ts"),
  M("implied", "a state that is put in place does not tell what it has in flight", "    this.left?.put(entity, new Set([...inst.inflight.values()].flat()));\n", "", "index.ts"),
  M("implied", "a state given to another entity is taken for the message's own", "if (flight?.entity !== entity || !flight.left)", "if (!flight?.left)"),
  M("implied", "a message known to be taken waits for a copy with its id", "f.left && !f.back && (lapses(o)", "f.left && !f.back && !Object.values(runtime.snapshot(o.entity).in_flight).some((ids) => ids.includes(o.id)) && (lapses(o)"),
  M("implied", "a try that hangs keeps the queue, though its peer replied", "setTimeout(() => turn.cut.abort(), Math.min(Math.max", "setTimeout(() => {}, Math.min(Math.max"),
  M("implied", "a try is cut as soon as its peer replied, before a slow answer", "cutting ??= setTimeout(() => turn.cut.abort(), Math.min(Math.max(1, retryDelay), MAX_WAIT)).unref();", "turn.cut.abort();"),
  M("implied", "the adapter does not hear of what left flight", "  leftOf.set(given, {", "  const unheard: typeof leftOf = new WeakMap();\n  unheard.set(given, {"),
  M("implied", "a reply is not told to the adapter", "if (ids) gone = [...peer.cut]", "if (ids) [...peer.cut]", "index.ts"),
  M("implied", "a reply is told before the state of its step is kept", "if (ids) gone = [...peer.cut].reverse().flatMap((k) => ids.splice(k, 1));", "if (ids) this.left?.off(entity, (gone = [...peer.cut].reverse().flatMap((k) => ids.splice(k, 1))), false);", "index.ts"),
  M("implied", "a contract timeout is not told to the adapter", "      gone = inst.inflight.get(qk) ?? [];\n", "", "index.ts"),
  M("implied", "what is told of a message that waits behind another is not kept", "      flights.set(flight.id, flight);\n", "      if (!waiting) flights.set(flight.id, flight);\n"),
  M("implied", "a settlement by the host is not told to the adapter", "      inst.state = s;\n      this.left?.off(entity, gone, true);\n", "      inst.state = s;\n", "index.ts"),
  M("implied", "a settlement tells of the message that it names alone", "gone.push(...ids.splice(x, 1)); }", "const [id1] = ids.splice(x, 1); if (x === k) gone.push(id1); }", "index.ts"),
  M("implied", "an instance taken out is told to the adapter", "    if (!d) { this.instances", "    if (!d) { this.left?.off(entity, [...(this.instances.get(entity)?.inflight.values() ?? [])].flat(), false); this.instances", "index.ts"),
  M("implied", "what was settled before it was handed over is not known", "left: offEarly.has(o) ? \"settled\" : undefined };", "left: undefined };"),
  M("implied", "the first of a queue is sent, though it was settled before it was handed over", "        queues.set(q, []);\n", "        queues.set(q, []);\n        flight.left = undefined;\n"),
  M("implied", "what the host settled is taken for what its peer's message shows", "this.left?.off(entity, gone, true);", "this.left?.off(entity, gone, false);", "index.ts"),
  M("implied", "a try of what the host settled goes on for a while", "      if (settledBy(flight)) turn.cut.abort();\n      else if", "      if"),
  M("implied", "a try goes out though the host settled its message while the peers were read", "      if (settledBy(flight)) { end = \"gone\"; break; }\n", ""),
  M("implied", "a message that the host settled as lost ends those before it", "const earlier = how === \"taken\" && !q[k]?.d", "const earlier = !q[k]?.d", "index.ts"),
  M("implied", "the host's word holds though an older state has the message in flight again", "f.left === \"settled\" && !f.back;", "f.left === \"settled\";"),
  M("implied", "the host's word is forgotten once an older state had the message in flight", "        flight.back = true;\n", "        flight.back = true;\n        flight.left = \"shown\";\n"),
  M("implied", "the host's word that an older state took back counts at the next reply", "else if (flight.back || !flight.left) flight.left", "else if (!flight.left) flight.left"),
  M("implied", "a message that the host settled is told lost when a refusal had come", "if (end === \"lost\" && !turn.word && settledBy(flight)) end = \"gone\";", ""),
  M("implied", "a look is made while the adapter's own turn goes on", "if (flight.look) queueMicrotask(() => { flight.look?.(); });", "flight.look?.();"),
  M("implied", "a try of what a contract timeout discarded is cut", "if (flying && !lapses(o)) cutting", "if (flying) cutting"),
  M("operator", "the operator's word at the first try finds no send", "      if (!pending.has(id)) await Promise.resolve();\n      await pending.get(id)?.[0];\n", "      const [run] = pending.get(id)!;\n      await run;\n"),
  M("operator", "a message settled as taken is lost", "({ as: end, why } = turn.word)", "({ why } = turn.word)"),
  M("operator", "a message that waits is settled as the first", "if (!turn || turn.word) throw", "if (false) throw"),
  M("down", "a peer that is down may have taken the message", "if (!neverLeft(e)) open = true;", "open = true;"),
  M("down", "a message is given up after three tries by itself", "opts.attempts ?? Infinity", "opts.attempts ?? 3"),
  M("answers", "every redirect says that the request was not taken", "  if (vagueRedirect(status)) return \"nothing\";\n", ""),
  M("answers", "no redirect says that the request was not taken", "status < 400 && status !== 307 && status !== 308;", "status < 400;"),
  M("pace", "a deferral is not told", "|| tries === TELL_AFTER ||", "|| failed === TELL_AFTER ||"),
  M("operator", "the operator's word in the notice waits out the pause", "wait !== undefined && !turn.word", "wait !== undefined"),
  M("down", "a request that cannot be built is tried for ever", "catch (e) { over = true; why = (e as Error).message; }", "catch (e) { why = (e as Error).message; }"),
  M("down", "the peer's URL is read once", "try { base = peerUrl(opts.peers, o.port); }", "try { base = (turn as { url?: string }).url ??= peerUrl(opts.peers, o.port); }"),
  M("down", "a URL that cannot be used is not told by its cause", "base === undefined ? undefined : unfitUrl(base)", "undefined as string | undefined"),
  M("down", "a port that fetch refuses may have taken the message", "if (badPort(e)) {", "if (false) {"),
  M("down", "a URL that cannot be used loses a message with a try that may come", "if (over && !open) break;", "if (over) break;"),
  M("down", "a connection with no TLS may have taken the message", "typeof error === \"object\") unmade", "typeof error === \"object\" && \"syscall\" in error) unmade"),
  M("timeouts", "the pause after a try outlives the message", "if (needless(o, flight, open)) { wait = undefined; continue; }", ""),
  M("timeouts", "what a timeout discarded is sent on", "if (needless(o, flight, open)) { end = \"gone\"; break; }", ""),
];
if (!only) {
  console.log("[the mutations: each must fail its gate]");
  patience = 1500;
  // (a mutant is a copy of the adapter alone, on the runtime of the sources, or on a copy of that: it loads at once)
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/runtime"), read = (f: string) => fs.readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n"), texts: Record<string, string> = { "http.ts": read("http.ts"), "index.ts": read("index.ts") };
  // (each import of the sources by its path; of the runtime, one of a mutant)
  const at = (text: string, runtime?: string) => text.replace(/ from "(\.[^"]*)\.js";/g, (_x, p: string) => ` from ${json(pathToFileURL(runtime && p === "./index" ? runtime : path.join(dir, `${p}.ts`)).href)};`);
  for (const [i, { gate, name, from, to, of }] of MUTANTS.entries()) {
    const was = texts[of], n = was.split(from).length - 1;
    if (n !== 1) { line(false, `mutation ${name}: the text to replace occurs ${n} times`); continue; }
    const text = was.replace(from, () => to), file = path.join(tmp, `mutant${i}.ts`);
    checkNames(name, `runtime/${of}`, was, text);
    const inner = of === "http.ts" ? undefined : path.join(tmp, `runtime${i}.ts`);
    if (inner) fs.writeFileSync(inner, at(text));
    fs.writeFileSync(file, at(inner ? texts["http.ts"] : text, inner));
    const mod = (await import(pathToFileURL(file).href)) as H;
    let why: string | null = null;
    try { await inTime(() => `the gate ${gate}`, 300, GATES[gate](mod)); } catch (e) { why = (e as Error).message; }
    // (a gate that only does not end says nothing of the mutation)
    line(why !== null && !why.startsWith(`the gate ${gate}: it does not end`), `the mutation '${name}' ${why !== null ? "fails" : "passes"} the gate ${gate}${why ? `: ${why.slice(0, 150)}` : ""}`);
  }
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${failures ? `${failures} FAILED, ${passes} ok` : `all ${passes} ok`} in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(failures ? 1 : 0);
