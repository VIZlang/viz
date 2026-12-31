// serveHttp for a program with reads and senders (item 9, M3-1; docs/design/item9-proof.md 3.3 to 3.5, 3.9 and 6.13): the
// order of the checks (PO14), reads (PO13), CORS (Lemma X), what one caller learns of another (Lemma S) and what a request
// costs (Lemma W). Each check has a mutation that fails here.
//   npx tsx test/frontend-http.ts
import fs from "node:fs";
import nodeHttp from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as http from "../src/runtime/http.js";
import type * as HttpT from "../src/runtime/http.js";
import type { Runtime } from "../src/runtime/index.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { type Mutation, eachMutant } from "./mutant.js";

/** The wait for an answer or an end that a fault keeps from ever coming: far more than a slow machine takes, as no check is of how soon */
const NEVER = 15_000;

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
const t0 = Date.now();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-frontend-http-"));
type H = typeof HttpT;
type Options = Partial<HttpT.HttpOptions> & { runtime?: Record<string, unknown> };
const json = (x: unknown) => JSON.stringify(x);
class Fails extends Error {}
const must = (ok: boolean, what: string) => { if (!ok) throw new Fails(what); };

// ---------------------------------------------------------------- programs

const DESK = `contract Desk {
  message Put(n: int[-3..9])  message Slow(p: Price)  message Take  message Got(n: int[-9..99], from: bool)
  protocol { initial I  I ? Put -> I  I ? Slow -> I  I ? Take -> W  W ! Got -> W }
  read Sum: int[-9..99]
  read Near(n: int[-3..9], b: bool, w: Wait): bool
  read Is(i: Id, d: Day, p: Price, r: Role): bool
}`;
const TYPES = `type Role = enum { A, B }  type Id = opaque  type Price = ordered  type Wait = duration { 1s, 2s }
type Day = date 1d in @2026-01-01 .. @2026-01-09 zone +00:00`;
const SERVICE = `${TYPES}
${DESK}
contract Bank { message Ask  message Ok(n: int[0..9], from: bool)  protocol { initial I  I ? Ask -> W  W ! Ok -> I } }
contract Chat { key c: Id  message Hi(t: Id)  message Yo  protocol { initial I  I ? Hi -> J  J ? Hi -> J  J ! Yo -> J } }
service S {
  provides cli: Desk from Role
  provides chat: Chat dedup from Role max 4
  requires bank: Bank
  external ok(n: int[-3..9]): bool
  allow { cli?Put by A or B  cli?Slow by A  cli?Take by A  cli@Sum by A or B  cli@Near by A  cli@Is by any  chat?Hi by any }
}`;
// Put 9 asks the external; Put of a sum over 99 is a step refused; Take leaves the protocol's first state
const COMP = `component C for S {
  var sum: int[-9..99] = 0  var last: Id  var top: Price
  read Sum = sum
  read Near(n, b, w) = w == 1s and ((b and sum - n <= 1) or (not b and sum - n > 1))
  read Is(i, d, p, r) = last == i and d == @2026-01-02 and not (p < p) and r == B
  on cli?Put(n) from who { if n == 9 and ok(n) { sum = 0 } else { sum = sum + n } }
  on cli?Slow(p) from who { if top == none { top = p } else { if top < p { top = p } } }
  on cli?Take from who { send cli!Got(sum, true) }
  on chat[c]?Hi(t) from who { last = t  send chat[c]!Yo }
  on bank?Ok(n, f) { sum = sum + n }
}`;
const OLD = "contract C { message Go(n: int[0..3])  message Ok  protocol { initial I  I ? Go -> W  W ! Ok -> E } }\nservice S { provides cli: C }";
const OLDCOMP = "component X for S { on cli?Go(n) { send cli!Ok } }";
// no port has `from`: senders are the host's alone. A conversation of chat closes at its reply, and a third one waits for
// the settlement of a reply; bank answers as often as it likes
const OPEN = `type Id = opaque
contract C { message Put(n: int[0..9])  message End  message Open  message Got  protocol { initial I  I ? Put -> I  I ? End -> E  E ? Open -> I  I ! Got -> I }  read N: int[0..99] }
contract D { message Add(n: int[0..9])  protocol { initial I  I ? Add -> I } }
contract K { key c: Id  message Hi  message Yo  protocol { initial I  I ? Hi -> W  W ! Yo -> E } }
contract R { message Ask  message Re(n: int[0..9])  protocol { initial I  I ? Ask -> W  W ! Re -> W } }
service S { provides cli: C  provides two: D dedup  provides chat: K max 1  requires bank: R }`;
const OPENCOMP = `component X for S {
  var n: int[0..99] = 0  read N = n
  on cli?Put(k) { if n < 80 { n = n + k } }  on cli?End { send bank!Ask }  on cli?Open { n = n }  on two?Add(k) { n = n + k }
  on chat[c]?Hi { n = n + 1  send chat[c]!Yo }  on bank?Re(k) { n = n + k }
}`;
// a conversation for each instance: its key is the instance's
const EACH = `type Id = opaque
contract K { key c: Id  message Hi(n: int[0..9])  protocol { initial I  I ? Hi -> I }  read N: int[0..99] }
service S { provides chat: K }`;
const EACHCOMP = "component X for S per id: Id { var n: int[0..99] = 0  read N = n  on chat?Hi(k) { n = n + k } }";
// the same with senders, and a backend whose messages need their conversation's key; and two that the 0.1 handler answers
const OWNED = `type Id = opaque  type Role = enum { A, B }
contract K { key c: Id  message Hi(n: int[0..9])  protocol { initial I  I ? Hi -> I }  read N: int[0..99] }
contract Q { key c: Id  message Ask  message Re  protocol { initial I  I ? Ask -> W  W ! Re -> E } }
service S { provides chat: K from Role  requires desk: Q max 2  allow { chat?Hi by A  chat@N by A } }`;
const OWNEDCOMP = "component X for S per id: Id { var n: int[0..99] = 0  read N = n  on chat?Hi(k) from who { n = n + k }  on desk[c]?Re { n = n + 1 } }";
const EACHOLD = `type Id = opaque
contract K { key c: Id  message Hi  protocol { initial I  I ? Hi -> I } }
service S { provides chat: K }`;
const EACHOLDCOMP = "component X for S per id: Id { var n: int[0..99] = 0  on chat?Hi { n = n + 1 } }";
const TWOOLD = `type Id = opaque
contract P { message Hi  protocol { initial I  I ? Hi -> I } }
contract M { key c: Id  message Hi  protocol { initial I  I ? Hi -> I } }
service S { provides cli: P  provides many: M max 2 }`;
const TWOOLDCOMP = "component X for S { var n: int[0..99] = 0  on cli?Hi { n = n + 1 }  on many[c]?Hi { n = n + 1 } }";
const LINED = `type H = timeline
contract C { message Go  protocol { initial I  I ? Go -> I } }
service S { provides cli: C  time { timer lag 10ms } }`;
const LINEDCOMP = "component X for S { var s: H  on cli?Go { s = now(H) } }";
const TELLS = `contract C { message Go  protocol { initial I  I ? Go -> I } }
contract Q { message Out  queue 3  protocol { initial I  I ? Out -> I } }
service S { provides cli: C  requires bank: Q }`;
const TELLSCOMP = "component X for S { on cli?Go { send bank!Out } }";
const HASHCOMP = "component C for S { var x: bool = false }";
let made = 0;
const gen = (svc: string, comp: string) => loadGenerated(load(svc, comp), tmp, `m${++made}`);
const shop = await gen(SERVICE, COMP), old = await gen(OLD, OLDCOMP), open = await gen(OPEN, OPENCOMP), each = await gen(EACH, EACHCOMP), owned = await gen(OWNED, OWNEDCOMP), eachOld = await gen(EACHOLD, EACHOLDCOMP), twoOld = await gen(TWOOLD, TWOOLDCOMP), lined = await gen(LINED, LINEDCOMP);

// ---------------------------------------------------------------- a server, and raw requests

interface Answer { status: number; headers: nodeHttp.IncomingHttpHeaders; text: string; body: Record<string, unknown> }
/** what a run saw: the requests `authenticate` was asked with, the entries of the runtime, and the host's reports */
interface Log { asked: string[]; entries: string[]; said: unknown[]; where: string[]; breaches: string[]; refused: unknown[] }
interface Served { rt: Runtime; url: string; log: Log; ask(method: string, target: string, headers?: Record<string, string>, body?: string | Buffer): Promise<Answer>; close(): Promise<void> }
const PAGE = "https://shop.example";
const who = (r: HttpT.AuthRequest) => (r.headers.authorization === undefined ? null : r.headers.authorization);

async function served(h: H, g = shop, o: Options = {}): Promise<Served> {
  const log: Log = { asked: [], entries: [], said: [], where: [], breaches: [], refused: [] };
  const { runtime: more, ...opts } = o;
  const auth = "authenticate" in o ? o.authenticate : who;
  const s = await h.serveHttp(g, { externals: { ok: () => { throw new Error("secret of the backend"); } }, onBreach: (_e: string, b: string[]) => { log.breaches.push(...b); }, onViolation: (_e: string, v: unknown) => { log.refused.push(v); }, ...more } as never, {
    peers: {}, cors: { origins: [PAGE], maxAge: 60 }, onRequestError: (e, r) => { log.said.push(e); log.where.push(json(r)); }, ...opts,
    ...(auth ? { authenticate(r) { log.asked.push(`${r.method} ${r.entity} ${r.port} ${r.event}`); return auth.call(opts, r); } } : { authenticate: undefined }),
  });
  for (const k of ["receive", "read", "exportInstance"] as const) {
    const was = s.runtime[k].bind(s.runtime) as (...a: unknown[]) => unknown;
    if (k !== "exportInstance") (s.runtime as unknown as Record<string, unknown>)[k] = (...a: unknown[]) => { log.entries.push(k); return was(...a); };
  }
  // (one connection for a server's requests, one after the other: the ports of a system are not without end)
  const agent = new nodeHttp.Agent({ keepAlive: true });
  return {
    rt: s.runtime, url: s.url, log, close: async () => { agent.destroy(); await s.close(); },
    ask: (method, target, headers = {}, body) => new Promise((resolve, reject) => {
      const r = nodeHttp.request(s.url + target, { method, headers: { ...headers, ...(body !== undefined ? { "content-length": String(Buffer.byteLength(body)) } : {}) }, agent }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (c: Buffer) => parts.push(c));
        res.on("end", () => { const text = Buffer.concat(parts).toString(); let b = {}; try { b = JSON.parse(text) as object; } catch { /* no body */ } resolve({ status: res.statusCode!, headers: res.headers, text, body: b as Answer["body"] }); });
      });
      r.on("error", reject);
      r.end(body);
    }),
  };
}
async function withServer<T>(h: H, o: Options, f: (s: Served) => Promise<T>, g = shop): Promise<T> {
  const s = await served(h, g, o);
  try { return await f(s); } finally { let late!: NodeJS.Timeout; try { await Promise.race([s.close(), new Promise((_r, no) => { late = setTimeout(() => { no(new Error("the close does not end in 15 s")); }, NEVER); })]); } finally { clearTimeout(late); } }
}
const A = { authorization: "A" }, B = { authorization: "B" };
const replayedOf = (a: Answer) => a.headers["idempotent-replayed"] === "true";
const seen = (a: Answer) => `${a.status} ${a.text.slice(0, 200)}`;

// ---------------------------------------------------------------- the gates

/** the start: what a host's options must be, and which programs get the new order */
async function starts(h: H) {
  const fails = async (o: Options, g = shop): Promise<string | null> => { try { await (await served(h, g, o)).close(); return null; } catch (e) { return (e as Error).message; } };
  must((await fails({ authenticate: undefined }))?.includes("authenticate") === true, "a service with senders starts without authenticate");
  for (const o of ["*", "null", "https://shop.example/", "https://Shop.example", "shop.example", "https://shop.example:443", "ftp://shop.example", ""]) must((await fails({ cors: { origins: [o] } })) !== null, `the origin ${json(o)} is taken`);
  for (const o of ["http://localhost:5173", "https://a.example:8443", "http://[::1]:80".replace(":80", ":81")]) must((await fails({ cors: { origins: [o] } })) === null, `the origin ${json(o)} is refused`);
  for (const [g, x] of [[shop, "A"], [old, null], [old, ""]] as const) {
    const s = await h.serveHttp(g, { externals: { ok: () => true } } as never, { peers: {}, authenticate: x as never }).catch(() => null);
    await s?.close();
    must(s === null, `the authenticate ${json(x)}, which is no function, is taken`);
  }
  for (const maxAge of [-1, 1.5]) must((await fails({ cors: { origins: [PAGE], maxAge } })) !== null, `maxAge ${maxAge} is taken`);
  // a program of 0.1 keeps its answers, unless its host asks for one of the options
  const plain: Options = { authenticate: undefined, cors: undefined };
  await withServer(h, plain, async (s) => {
    const a = await s.ask("POST", "/v0/e/cli/Go", { origin: "https://evil.example", "idempotency-key": "k" }, '{"n":1}');
    must(a.status === 200 && json(Object.keys(a.body)) === '["outcome","events","sent"]' && a.headers.vary === undefined && a.headers["cache-control"] === undefined, `a program without the forms is answered ${seen(a)}`);
    const b = await s.ask("POST", "/v0/e/cli/Go", {}, '{"n":1}');
    must(b.status === 409 && b.body.state === "E", `a program without the forms is refused with ${seen(b)}`);
    must((await s.ask("POST", "/v0/e/none/Go")).status === 400, "a program without the forms gets 404 for a port");
  }, old);
  // a retry is known by the entity, the port and the Idempotency-Key, and by the Conversation-Key where the port reads one
  for (const [g, port, keys] of [[eachOld, "chat", [undefined, "#a", "#zz", undefined]], [twoOld, "cli", ["#a", undefined, "#zz"]], [twoOld, "many", ["#a", "#b", "#a"]]] as const) await withServer(h, plain, async (s) => {
    const given = new Set<string>();
    for (const k of keys) {
      const reads = port === "many" ? k! : "", want = given.has(reads), a = await s.ask("POST", `/v0/a/${port}/Hi`, { "idempotency-key": "z", ...(k !== undefined ? { "conversation-key": k } : {}) }, "{}");
      given.add(reads);
      must(a.status === 200 && replayedOf(a) === want, `one Idempotency-Key on ${port} with the Conversation-Key ${k} is ${want ? "another request" : "a retry"}: ${seen(a)}`);
    }
    must(s.rt.snapshot("a").variables.n === given.size, `${given.size} requests on ${port} ran ${String(s.rt.snapshot("a").variables.n)} times`);
  }, g);
  for (const o of [{ ...plain, cors: { origins: [PAGE] } }, { ...plain, authenticate: who }]) await withServer(h, o, async (s) => {
    const a = await s.ask("POST", "/v0/e/cli/Go", { origin: "https://evil.example", ...A }, '{"n":1}');
    must(a.status === 403, `with ${Object.keys(o).filter((k) => o[k as keyof typeof o])}, another origin gets ${seen(a)}`);
  }, old);
}

/** PO14: with any set of its checks failing, a request gets the answer of the first; before the instance, and before the
 *  host is asked when an earlier check fails */
async function order(h: H) {
  let n = 0;
  await withServer(h, {}, async (s) => {
    const cases: { method: string; good: string; name: string }[] = [{ method: "POST", good: "/v0/e/cli/Slow", name: "a message" }, { method: "GET", good: "/v0/e/cli/Near", name: "a read" }];
    for (const c of cases) for (let bad = 1; bad < 128; bad++) {
      const is = (k: number) => (bad & (1 << k)) !== 0;
      if (is(5) && is(6)) continue; // (one sender: none, or one that is not listed)
      let target = is(0) ? "/v0/e/cli/Nothing" : c.good;
      if (c.method === "GET") target += is(3) ? "?n=1&b=maybe&w=1000" : "?n=1&b=true&w=1000";
      const headers: Record<string, string> = { "idempotency-key": "k", ...(is(2) ? { origin: "https://evil.example" } : { origin: PAGE }), ...(is(4) ? { "viz-contract": "0".repeat(64) } : {}), ...(is(5) ? {} : is(6) ? B : A) };
      const a = await s.ask(is(1) ? "PUT" : c.method, target, headers, c.method === "GET" ? undefined : is(3) ? '{"p":"x"}' : '{"p":1}');
      const first = [0, 1, 2, 3, 4, 5, 6].find(is)!;
      const [status, code] = [[404], [405], [403, "runtime.origin_refused"], [400], [409, "runtime.contract_mismatch"], [401, "runtime.unauthenticated"], [403, "runtime.sender_refused"]][first] as [number, string?];
      must(a.status === status && a.body.code === code, `${c.name} that fails the checks ${[0, 1, 2, 3, 4, 5, 6].filter(is).map((k) => k + 1)} (path, method, origin, shape, contract, sender, allow) gets ${seen(a)}`);
      must(s.log.asked.length === (first >= 5 ? 1 : 0) && !s.log.entries.length, `${c.name} refused with ${status} asks ${s.log.asked.length} times who sends, and enters the runtime ${s.log.entries.length} times`);
      s.log.asked.length = 0;
      must(s.rt.exportInstance("e") === null, `${c.name} refused with ${status} makes the instance`);
      n++;
    }
    must(!s.log.said.length && !s.log.breaches.length, "a refusal is reported to the host");
    // every sender that `allow` leaves out, at every message and read
    for (const [m, t, b] of [["POST", "cli/Slow", '{"p":1}'], ["POST", "cli/Take", "{}"], ["GET", "cli/Near?n=1&b=true&w=1000"]] as const) {
      const a = await s.ask(m, `/v0/e/${t}`, B, b);
      must(a.status === 403 && a.body.code === "runtime.sender_refused" && !s.log.entries.length && !s.log.said.length, `${t} from a sender not listed gets ${seen(a)}`);
    }
    // a refusal is the same whether the instance exists or not
    s.rt.receive("there", "cli", "Put", [1], { sender: "A" });
    for (const [m, t, hs, b] of [["GET", "cli/Nothing", A], ["PUT", "cli/Put", A], ["GET", "cli/Sum", { ...A, origin: "https://evil.example" }], ["POST", "cli/Put", A, "{"], ["GET", "cli/Sum", { ...A, "viz-contract": "no" }], ["GET", "cli/Sum", {}], ["POST", "cli/Slow", B, '{"p":1}']] as [string, string, Record<string, string>, string?][]) {
      const [x, y] = [await s.ask(m, `/v0/there/${t}`, hs, b), await s.ask(m, `/v0/e/${t}`, hs, b)].map((a) => json([a.status, a.text, { ...a.headers, date: "" }]));
      must(x === y, `${m} ${t} is refused with ${x} where the instance exists, and ${y} where it does not`);
    }
    s.log.asked.length = s.log.entries.length = 0;
    for (const [m, t, st, allow] of [["POST", "/v0/e/cli/Got", 404], ["POST", "/v0/e/bank/Ask", 404], ["GET", "/v0/e/cli/Got", 404], ["POST", "/v0/e/none/Put", 404], ["GET", "/v0/e/cli", 405, "POST"], ["GET", "/v0/e/none", 404], ["POST", "/v0/e/none", 404], ["GET", "/v0/e", 404], ["GET", "/", 404], ["GET", "/v0/%ff/cli/Sum", 400], ["GET", "/v0/e/cli/Put", 405, "POST"], ["POST", "/v0/e/cli/Sum", 405, "GET"], ["HEAD", "/v0/e/cli/Sum", 405, "GET"], ["OPTIONS", "/v0/e/cli/Sum", 405, "GET"], ["GET", "/v0/e/constructor/__proto__", 404]] as const) {
      const a = await s.ask(m, t, A);
      must(a.status === st && a.headers.allow === allow, `${m} ${t} gets ${seen(a)}, allow ${a.headers.allow}`);
    }
    must(!s.log.entries.length, "a path that is not there enters the runtime");
    for (const [what, target, headers, body] of [
      ["a value outside its type", "/v0/e/cli/Put", {}, '{"n":10}'], ["a field missing", "/v0/e/cli/Put", {}, "{}"], ["a field more", "/v0/e/cli/Put", {}, '{"n":1,"from":"A"}'], ["no JSON", "/v0/e/cli/Put", {}, "{"], ["a list", "/v0/e/cli/Put", {}, "[1]"],
      ["bytes that are not UTF-8", "/v0/e/chat/Hi", { "conversation-key": "#c" }, Buffer.from([...Buffer.from('{"t":"#'), 0xff, ...Buffer.from('"}')])],
      ["no conversation", "/v0/e/chat/Hi", {}, '{"t":"#t"}'], ["a conversation's key that is not one", "/v0/e/chat/Hi", { "conversation-key": "c" }, '{"t":"#t"}'],
    ] as const) {
      const a = await s.ask("POST", target, { ...A, ...headers }, body);
      must(a.status === 400 && !s.log.asked.length && !s.log.entries.length, `${what} gets ${seen(a)}, after asking who sends or entering the runtime`);
    }
  });
  return { "refusals crossed": n };
}

/** Lemma X, and 3.5: the CORS headers are on every status, for a page allowed alone */
async function cors(h: H) {
  const statuses = new Set<number>();
  await withServer(h, { maxBody: 200, authenticate: (r) => (r.headers.authorization === "throw" ? undefined : who(r)) }, async (s) => {
    const all: [string, string, Record<string, string>, string?][] = [
      ["POST", "/v0/e/cli/Put", A, '{"n":1}'], ["GET", "/v0/e/cli/Sum", A], ["GET", "/no", {}], ["PUT", "/v0/e/cli/Put", {}], ["GET", "/v0/%ff/cli/Sum", {}], ["POST", "/v0/e/cli/Put", A, "{"], ["POST", "/v0/e/cli/Put", A, "x".repeat(300)],
      ["POST", "/v0/e/cli/Put", { ...A, "viz-contract": "no" }, '{"n":1}'], ["GET", "/v0/e/cli/Sum", {}], ["GET", "/v0/e/cli/Near?n=1&b=true&w=1000", B], ["GET", "/v0/e/cli/Sum", { authorization: "throw" }], ["POST", "/v0/e/cli/Put", A, '{"n":9}'],
      ...["#1", "#2", "#3", "#4", "#5", "#6"].map((k) => ["POST", "/v0/e/chat/Hi", { ...A, "conversation-key": k }, '{"t":"#t"}'] as [string, string, Record<string, string>, string]),
    ];
    for (const [m, t, hs, b] of all) for (const origin of [PAGE, undefined, "https://evil.example", "null", `${PAGE}, ${PAGE}`]) {
      const a = await s.ask(m, t, { ...hs, ...(origin ? { origin } : {}) }, b), ok = origin === PAGE;
      if (ok) statuses.add(a.status);
      must(a.headers["access-control-allow-origin"] === (ok ? PAGE : undefined), `${m} ${t} from ${origin}: ${a.status} with ${a.headers["access-control-allow-origin"]}`);
      must((a.headers["access-control-expose-headers"] ?? "").includes("Retry-After") === ok && a.headers["access-control-allow-credentials"] === undefined, `the headers exposed to ${origin} are ${a.headers["access-control-expose-headers"]}`);
      must(a.headers.vary === "Origin" && a.headers["cache-control"] === "no-store", `${a.status} may be kept by a cache: ${json(a.headers)}`);
      if (origin && !ok) must(a.status === 403 || a.status === 404 || a.status === 405 || t.includes("%ff"), `${m} ${t} from ${origin} gets ${seen(a)}`);
    }
    for (const x of [200, 400, 401, 403, 404, 405, 409, 413, 429, 500]) must(statuses.has(x), `no answer ${x} was tried: ${[...statuses]}`);
    s.log.entries.length = s.log.asked.length = 0;
    const pre = { "access-control-request-method": "POST" };
    const p = await s.ask("OPTIONS", "/v0/e/cli/Put", { origin: PAGE, ...pre });
    must(p.status === 204 && p.text === "" && p.headers["access-control-allow-methods"] === "GET, POST" && p.headers["access-control-max-age"] === "60" && p.headers["access-control-allow-origin"] === PAGE, `a preflight gets ${seen(p)} ${json(p.headers)}`);
    for (const x of ["Content-Type", "Idempotency-Key", "Message-Id", "Conversation-Key", "Viz-Contract", "Authorization"]) must(p.headers["access-control-allow-headers"]!.includes(x), `a preflight does not allow ${x}`);
    must(!/viz-(fence|store|signature|generation)/i.test(p.headers["access-control-allow-headers"]!), "a preflight allows a fencing header");
    const q = await s.ask("OPTIONS", "/v0/e/cli/Put", { origin: "https://evil.example", ...pre });
    must(q.status === 403 && q.headers["access-control-allow-methods"] === undefined, `a preflight from another origin gets ${seen(q)}`);
    must((await s.ask("OPTIONS", "/no", { origin: PAGE, ...pre })).status === 404, "a preflight of no path is taken");
    must(!s.log.entries.length && !s.log.asked.length, "a preflight asks who sends, or enters the runtime");
  });
  await withServer(h, { cors: undefined }, async (s) => { must((await s.ask("GET", "/v0/e/cli/Sum", { ...A, origin: PAGE })).status === 403 && (await s.ask("GET", "/v0/e/cli/Sum", A)).status === 200, "without cors, a page is let in, or a client that is no page is not"); });
}

/** PO13 over HTTP: the value of the state between steps, each parameter in its wire form; nothing is made or changed */
async function reads(h: H) {
  let store = "";
  await withServer(h, {}, async (s) => {
    const sum = async (e = "e") => { const a = await s.ask("GET", `/v0/${e}/cli/Sum`, A); must(a.status === 200 && json(Object.keys(a.body)) === '["read","value","version"]' && a.body.read === "Sum", `a read gets ${seen(a)}`); return a; };
    const first = await sum();
    store = String(first.headers["viz-store"]);
    must(first.body.value === 0 && first.body.version === 0 && store.length > 30 && first.headers["viz-generation"] === "1" && s.rt.exportInstance("e") === null, `the first read gives ${first.text}, or makes the instance`);
    for (let n = 1; n <= 3; n++) {
      const put = await s.ask("POST", "/v0/e/cli/Put", A, '{"n":2}');
      must(put.status === 200 && put.headers["viz-store"] === undefined, `a message gets ${seen(put)}, with a store that a VIZ sender would take for a fence`);
      const before = json(s.rt.exportInstance("e")), a = await sum(), b = await sum();
      must(a.body.value === 2 * n && a.body.version === n && a.text === b.text && a.headers["viz-store"] === store && json(s.rt.exportInstance("e")) === before, `after ${n} steps a read gives ${a.text}, then ${b.text}, or changes the instance`);
    }
    must((await sum("other")).body.value === 0, "a read gives another instance's value");
    s.log.asked.length = 0;
    must((await s.ask("POST", "/v0/a%20b/cli/Put", A, '{"n":1}')).status === 200 && s.rt.version("a b") === 1 && (await sum("a%20b")).body.value === 1 && s.log.asked.every((x) => x.includes(" a b ")), `the entity a%20b is not 'a b': asked with ${json(s.log.asked)}`);
    for (const [q, want] of [["n=5&b=true&w=1000", true], ["w=1000&b=true&n=4", false], ["n=-3&b=false&w=1000", true], ["n=5&b=true&w=2000", false],
      ["n=5&b=true", 400], ["n=5&b=true&w=1000&w=1000", 400], ["n=5&n=6&b=true&w=1000", 400], ["n=5&b=true&w=1000&x=1", 400], ["n=05&b=true&w=1000", 400], ["n=-0&b=true&w=1000", 400], ["n=1e0&b=true&w=1000", 400], ["n=&b=true&w=1000", 400], ["n=10&b=true&w=1000", 400], ["n=5&b=1&w=1000", 400], ["n=5&b=true&w=1500", 400], ["n=5&b=true&w=1000&", 400], ["n=%zz&b=true&w=1000", 400], ["", 400]] as const) {
      const a = await s.ask("GET", `/v0/e/cli/Near?${q}`, A);
      must(typeof want === "number" ? a.status === want : a.status === 200 && a.body.value === want, `Near?${q} gets ${seen(a)}`);
    }
    await s.ask("POST", "/v0/e/chat/Hi", { ...A, "conversation-key": "#c" }, '{"t":"#a b+c&d é"}');
    for (const [q, want] of [[`i=${encodeURIComponent("#a b+c&d é")}&d=2026-01-02&p=1.50&r=B`, true], [`i=%23a+b%2Bc%26d+%C3%A9&d=2026-01-02&p=-3&r=B`, true], ["i=%23a&d=2026-01-02&p=1&r=B", false], ["i=a&d=2026-01-02&p=1&r=B", 400], ["i=%23a&d=2026-02-30&p=1&r=B", 400], ["i=%23a&d=2026-01-02&p=one&r=B", 400], ["i=%23a&d=2026-01-02&p=1&r=C", 400], ["i=%23%ff&d=2026-01-02&p=1&r=B", 400]] as const) {
      const a = await s.ask("GET", `/v0/e/cli/Is?${q}`, B);
      must(typeof want === "number" ? a.status === want : a.status === 200 && a.body.value === want, `Is?${q} gets ${seen(a)}`);
    }
    must(String((await s.ask("GET", "/v0/e/cli/Near?n=5&b=true", A)).body.error).includes("needs the parameter 'w'"), "a parameter missing is not named");
    const body = await s.ask("GET", "/v0/e/cli/Sum", A, "{}");
    must(body.status === 400, `a read with a body gets ${seen(body)}`);
  });
  await withServer(h, {}, async (s) => { must((await s.ask("GET", "/v0/e/cli/Sum", A)).headers["viz-store"] !== store, "two runs count their versions in one store"); });
}

/** check 5 and A7: whatever the host answers, only a value of the type runs, and the caller is told nothing of the host */
async function senders(h: H) {
  let answer: () => unknown = () => "A";
  const asked: HttpT.AuthRequest[] = [];
  await withServer(h, { authenticate: (r) => { asked.push(r); return answer() as never; } }, async (s) => {
    const put = (t = "/v0/e/cli/Put", b = '{"n":1}') => s.ask("POST", t, { "x-own": "1" }, b), sum = () => s.ask("GET", "/v0/e/cli/Sum");
    for (const f of [() => "A", () => Promise.resolve("B"), () => ({ then: (ok: (x: string) => void) => ok("A") })]) { answer = f; must((await put()).status === 200 && (await sum()).status === 200, "a sender is refused"); }
    must(asked[0].body.toString() === '{"n":1}' && asked[0].path === "/v0/e/cli/Put" && asked[0].entity === "e" && asked[0].port === "cli" && asked[0].event === "Put" && asked[0].method === "POST" && asked[0].headers["x-own"] === "1" && asked[1].event === "Sum" && asked[1].path === "/v0/e/cli/Sum", `authenticate is asked with ${json(asked[0])}`);
    const before = json(s.rt.exportInstance("e")), secret = "the key of the host";
    s.log.entries.length = 0;
    const cases: [string, () => unknown, number, number, number][] = [
      ["null", () => null, 401, 0, 0], ["a promise of null", () => Promise.resolve(null), 401, 0, 0],
      ["nothing", () => undefined, 500, 1, 0], ["a value outside the type", () => "C", 500, 1, 0], ["a promise of one", () => Promise.resolve("C"), 500, 1, 0], ["an object", () => Promise.resolve({ role: "A" }), 500, 1, 0], ["a list", () => Promise.resolve(["A"]), 500, 1, 0],
      ["a throw", () => { throw new Error(secret); }, 500, 0, 1], ["a rejection", () => Promise.reject(new Error(secret)), 500, 0, 1], ["a rejection with nothing", () => Promise.reject(), 500, 0, 1],
    ];
    for (const [what, f, status, breaches, said] of cases) for (const send of [put, sum]) {
      answer = f; s.log.said.length = s.log.breaches.length = 0;
      const a = await send();
      must(a.status === status && !a.text.includes(secret) && !a.text.includes("sender_form") && a.body.breach === undefined, `${what} from authenticate gives ${seen(a)}`);
      must((status === 401) === (a.headers["www-authenticate"] !== undefined) && (status !== 401 || a.body.code === "runtime.unauthenticated"), `${what} gives ${status} with ${a.headers["www-authenticate"]}`);
      must(s.log.breaches.length === breaches && s.log.said.length === said, `${what} is reported as ${s.log.breaches.length} breaches and ${s.log.said.length} errors`);
    }
    must(!s.log.entries.length && json(s.rt.exportInstance("e")) === before, "a sender that is not established enters the runtime");
    // taken away while the server runs, it leaves no port open
    const host: { peers: object; secret: string; authenticate?: () => unknown } = { peers: {}, secret: "A", authenticate(this: { secret: string }) { return this.secret; } }, t = await h.serveHttp(old, {} as never, host as never);
    try { const own = await fetch(`${t.url}/v0/own/cli/Go`, { method: "POST", body: '{"n":1}' }); must(own.status === 200, `an authenticate that reads its object gets ${own.status}`); delete host.authenticate; const r = await fetch(`${t.url}/v0/e/cli/Go`, { method: "POST", body: '{"n":1}' }); must(r.status === 500, `with authenticate taken away, a request gets ${r.status}`); } finally { await t.close(); }
    // a port without `from`: the value is no sender, and a refusal is one; `undefined` is a host that forgot the port
    s.rt.receive("x", "cli", "Put", [1], { sender: "A" });
    const ok = () => put("/v0/x/bank/Ok", '{"n":1,"from":true}');
    for (const [what, f, status] of [["null", () => null, 401], ["nothing", () => undefined, 500], ["an object", () => Promise.resolve({ id: 1 }), 500], ["a function", () => () => 1, 500], ["no number", () => NaN, 500], ["no end", () => Infinity, 500], ["no end below", () => -Infinity, 500], ["true", () => true, 409], ["a number", () => 7, 409], ["a fraction", () => -0.5, 409]] as const) { answer = f; const a = await ok(); must(a.status === status, `${what} for the backend's port gives ${seen(a)}`); }
    // no answer: given up, and a late one is not taken; the adapter closed meanwhile takes nothing
    const real = globalThis.setTimeout, clear = globalThis.clearTimeout, running = new Set<unknown>();
    let waits = 0;
    globalThis.setTimeout = ((f: () => void, ms?: number, ...a: unknown[]) => { const t = real(f, ms === 10_000 ? 30 : ms, ...a); if (ms === 10_000) { waits++; running.add(t); } return t; }) as never;
    globalThis.clearTimeout = ((t: never) => { running.delete(t); clear(t); }) as never;
    try {
      answer = () => Promise.resolve("A");
      must((await put()).status === 200 && waits === 1 && !running.size, `an answer of authenticate leaves ${running.size} timers of ${waits}`);
      let give!: (x: unknown) => void;
      answer = () => new Promise((r) => { give = r; });
      s.log.entries.length = 0;
      const late = await Promise.race([put(), new Promise<Answer>((r) => { real(() => r({ status: 0, headers: {}, text: "nothing in 15 s", body: {} }), NEVER).unref(); })]);
      give("A");
      await new Promise((r) => real(r, 20));
      must(late.status === 500 && waits > 0 && !s.log.entries.length, `no answer of authenticate gives ${seen(late)}`);
    } finally { globalThis.setTimeout = real; globalThis.clearTimeout = clear; }
    let give!: (x: unknown) => void;
    const waiting = new Promise<void>((there) => { answer = () => new Promise((r) => { give = r; there(); }); });
    const cut = put().then(() => "answered", () => "cut");
    await waiting;
    s.log.entries.length = 0;
    await s.close();
    give("A");
    must(await cut === "cut", "a closed adapter answers");
    await new Promise((r) => setTimeout(r, 20));
    must(!s.log.entries.length, "a sender known after the adapter closed runs its request");
  });
  // the host's own function closes the adapter, and answers at once
  let shut = () => {};
  await withServer(h, { authenticate: () => { shut(); return "A"; } }, async (s) => {
    shut = () => { void s.close(); };
    await s.ask("POST", "/v0/e/cli/Put", {}, '{"n":1}').catch(() => null);
    must(!s.log.entries.length, "a request runs after its authenticate closed the adapter");
  });
}

/** Lemma S: what a caller is told of others, and of the host */
async function apart(h: H) {
  await withServer(h, {}, async (s) => {
    const put = (as: Record<string, string>, n: number, key: string, e = "e") => s.ask("POST", `/v0/${e}/cli/Put`, { ...as, "idempotency-key": key }, json({ n }));
    const sum = async (e = "e") => (await s.ask("GET", `/v0/${e}/cli/Sum`, A)).body.value;
    const a = await put(A, 1, "k"), again = await put(A, 1, "k");
    must(a.text === '{"outcome":"received"}' && a.headers["idempotent-replayed"] === undefined && again.text === a.text && again.headers["idempotent-replayed"] === "true" && await sum() === 1, `a retry gets ${seen(again)}, and the sum is ${String(await sum())}`);
    const other = await put(B, 1, "k");
    must(other.status === 200 && other.headers["idempotent-replayed"] === undefined && await sum() === 2, `another sender with the same key gets ${seen(other)}, as a retry`);
    const reused = await put(A, 2, "k");
    must(reused.status === 409 && reused.body.code === "runtime.id_reuse" && await sum() === 2, `a key used for another request gets ${seen(reused)}`);
    const slow = await s.ask("POST", "/v0/e/cli/Slow", { ...A, "idempotency-key": "k" }, '{"p":1}');
    must(slow.status === 409, `a key used for another message gets ${seen(slow)}`);
    must((await put(A, 1, "k", "e2")).headers["idempotent-replayed"] === undefined && await sum("e2") === 1, "a key is one with another instance's");
    // a sender that lost its right gets its refusal, not the response kept
    const kept = await s.ask("POST", "/v0/e/cli/Slow", { ...A, "idempotency-key": "s" }, '{"p":1}'), out = await s.ask("POST", "/v0/e/cli/Slow", { ...B, "idempotency-key": "s" }, '{"p":1}');
    must(kept.status === 200 && out.status === 403 && out.headers["idempotent-replayed"] === undefined, `a sender that may not send gets ${seen(out)}`);
    // dedup: an id is one sender's
    const hi = (as: Record<string, string>) => s.ask("POST", "/v0/d/chat/Hi", { ...as, "message-id": "m", "conversation-key": "#c" }, '{"t":"#t"}');
    const [h1, h2, h3] = [await hi(A), await hi(A), await hi(B)];
    must(h1.body.outcome === "received" && h2.body.outcome === "replayed" && h3.body.outcome === "received", `one id from A, A and B gets ${h1.text}, ${h2.text}, ${h3.text}`);
    must(h1.text === '{"outcome":"received"}', `the answer to a message is ${h1.text}`);
    // a state that A made is not told to B
    await s.ask("POST", "/v0/e/cli/Take", A);
    const shut = await put(B, 1, "z");
    must(shut.status === 409 && shut.text === '{"outcome":"rejected","reason":"protocol"}', `a request out of the protocol gets ${seen(shut)}`);
    // the host's error, and the text of a violation, are the host's
    const ext = await put(A, 9, "x", "f");
    must(ext.status === 500 && !ext.text.includes("secret") && s.log.said.some((e) => String(e).includes("secret")) && s.log.where.at(-1) === '{"method":"POST","entity":"f","port":"cli","event":"Put"}', `a step whose external throws gets ${seen(ext)}, and the host is told ${s.log.said.map(String)} of ${s.log.where.at(-1)}`);
    must((await put(A, 9, "x", "f")).headers["idempotent-replayed"] === undefined, "the answer of a step that failed is kept");
    for (let i = 0; i < 12; i++) await put(A, 8, `v${i}`, "g");
    const v = await put(A, 8, "v", "g");
    must(v.status === 500 && json(Object.keys(v.body)) === '["outcome","violation"]' && json(Object.keys(v.body.violation as object).sort()) === '["code","kind"]' && s.log.refused.length === 1, `a refused step gets ${seen(v)}`);
    must((await put(A, 8, "v", "g")).headers["idempotent-replayed"] === undefined, "the answer of a refused step is kept");
  });
  // without the hooks, the host is told by onRequestError, and without it by standard error
  await withServer(h, { runtime: { onBreach: undefined, onViolation: undefined }, authenticate: (r) => (r.headers.authorization === "C" ? "C" : "A") }, async (s) => {
    const a = await s.ask("GET", "/v0/e/cli/Sum", { authorization: "C" });
    must(a.status === 500 && s.log.said.length > 0 && !a.text.includes("sender_form"), `without onBreach, a sender outside the type gives ${seen(a)}, and ${s.log.said.length} reports`);
    s.log.said.length = 0;
    for (let i = 0; i < 13; i++) await s.ask("POST", "/v0/g/cli/Put", {}, '{"n":8}');
    must(s.log.said.length === 1 && /runtime_error/.test(String(s.log.said[0])), `without onViolation, the refused step is told as ${s.log.said.map(String)}`);
  });
  // a breach that a step found and passed, as one that stopped it
  let at = 100;
  await withServer(h, { runtime: { onBreach: undefined, counters: { H: () => at } }, authenticate: undefined }, async (s) => {
    await s.ask("POST", "/v0/e/cli/Go"); at = 97;
    const a = await s.ask("POST", "/v0/e/cli/Go");
    must(a.status === 200 && a.text === '{"outcome":"received"}' && s.log.said.length === 1 && /moved back by 3/.test(String(s.log.said[0])), `without onBreach, a step that finds a breach gives ${seen(a)}, and the host is told ${s.log.said.map(String)}`);
  }, lined);
  // a hook that takes itself away had the breach, which is told once; and what a hook throws is told too
  let told = 0;
  const C = { authorization: "C" };
  await withServer(h, { runtime: { onBreach(this: { onBreach?: unknown }) { told++; delete this.onBreach; } }, authenticate: () => "C" }, async (s) => {
    must((await s.ask("GET", "/v0/e/cli/Sum", C)).status === 500 && told === 1 && !s.log.said.length, `a breach told to its hook is told again: ${s.log.said.map(String)}`);
  });
  await withServer(h, { runtime: { onBreach: () => { throw new Error("hook of the host"); } }, authenticate: () => "C" }, async (s) => {
    const a = await s.ask("GET", "/v0/e/cli/Sum", C);
    must(a.status === 500 && !a.text.includes("hook") && s.log.said.length === 1 && String(s.log.said[0]).includes("hook of the host"), `an onBreach that throws gives ${seen(a)}, and ${s.log.said.map(String)}`);
  });
  const real = console.error, lines: string[] = [];
  console.error = (...x: unknown[]) => { lines.push(x.join(" ")); };
  try {
    await withServer(h, { onRequestError: undefined, authenticate: () => { throw new Error("no\ndatabase"); } }, async (s) => { await s.ask("GET", "/v0/e%0Afaked/cli/Sum"); });
    await withServer(h, { onRequestError: () => { throw new Error("hook"); }, authenticate: () => { throw new Error("lost"); } }, async (s) => { must((await s.ask("GET", "/v0/e/cli/Sum")).status === 500, "a report that throws takes the answer"); });
    await withServer(h, { onRequestError: (() => Promise.reject(new Error("later"))) as never, authenticate: () => { throw new Error("lost"); } }, async (s) => { must((await s.ask("GET", "/v0/e/cli/Sum")).status === 500, "a report that rejects takes the answer"); await new Promise((r) => setTimeout(r, 10)); });
    const object = { told: 0, onRequestError(this: { told?: number }) { this.told!++; } }, down = () => { throw new Error("lost"); };
    const s = await h.serveHttp(shop, { externals: { ok: () => true } } as never, Object.assign(object, { peers: {}, authenticate: down }) as never);
    try { must((await fetch(`${s.url}/v0/e/cli/Sum`)).status === 500 && object.told === 1, `a report that reads its object is told ${object.told} times`); } finally { await s.close(); }
    const t = await h.serveHttp(shop, { externals: { ok: () => true } } as never, { peers: {}, authenticate: down, get onRequestError(): never { throw new Error("unread"); } });
    // (its error would else be one that nothing catches)
    let loose = 0;
    const note = () => { loose++; };
    process.once("uncaughtException", note);
    try { const a = await fetch(`${t.url}/v0/e/cli/Sum`, { signal: AbortSignal.timeout(NEVER) }).then((r) => r.status, () => 0); must(a === 500 && !loose, `a report that cannot be read gives ${a}, and ${loose} errors that nothing catches`); } finally { process.off("uncaughtException", note); await t.close(); }
  } finally { console.error = real; }
  must(lines.length === 4 && lines[3].includes("unread") && lines[0].includes("database") && lines[0].includes("%0A") && lines[1].includes("hook") && lines[2].includes("later"), `standard error has ${json(lines)}`);
}

/** The work of this process till now, in ms: what a cost is measured in, since a machine that stands still does no work */
const worked = () => { const { user, system } = process.cpuUsage(); return (user + system) / 1000; };
/** Lemma W: a request costs its size, and one refused leaves nothing */
async function bounded(h: H) {
  const times: Record<string, number> = {};
  await withServer(h, {}, async (s) => {
    const timed = async (what: string, status: number, f: () => Promise<Answer>) => {
      const t = worked(), a = await f();
      times[what] = Math.round(worked() - t);
      must(a.status === status && a.text.length < 1000 && times[what] < 3000, `${what}: ${a.status} after ${times[what]} ms of work, ${a.text.length} bytes: ${a.text.slice(0, 100)}`);
    };
    const mb = 1_000_000, post = (t: string, b: string, more = {}) => () => s.ask("POST", `/v0/e/cli/${t}`, { ...A, ...more }, b);
    // (first of a size at which quadratic time is seconds, not minutes)
    // (in quadratic time, 30,000 took about a second on the CI, which passed, and the million below 20 minutes; 60,000 take four)
    await timed("a decimal with many zeros", 200, post("Slow", `{"p":"1.${"0".repeat(60_000)}"}`));
    must(times["a decimal with many zeros"] < 1000, `a decimal with many zeros takes ${times["a decimal with many zeros"]} ms`);
    await timed("a decimal with a million zeros", 200, post("Slow", `{"p":"1.${"0".repeat(mb)}"}`));
    await timed("a decimal with a million nines", 200, post("Slow", `{"p":"1.${"9".repeat(mb)}"}`));
    await timed("the same again, compared", 200, post("Slow", `{"p":"1.${"9".repeat(mb)}"}`));
    await timed("a value that is not a decimal", 400, post("Slow", `{"p":"1.${"9".repeat(mb)}x"}`));
    await timed("lists in lists", 400, post("Put", `{"n":${"[".repeat(mb / 2)}${"]".repeat(mb / 2)}}`));
    await timed("a long name of a field", 400, post("Put", `{"${"a".repeat(mb)}":1}`));
    await timed("many fields", 400, post("Put", `{"n":1,${Array.from({ length: 80_000 }, (_x, i) => `"a${i}":1`).join()}}`));
    await timed("spaces", 200, post("Take", " ".repeat(mb)));
    await timed("a long number", 400, post("Put", `{"n":${"9".repeat(mb)}}`));
    await timed("many parameters", 400, () => s.ask("GET", `/v0/e/cli/Near?${"n=1&".repeat(3000)}`, A));
    await timed("a body over the cap", 413, post("Put", "x".repeat(2 * mb)));
    s.log.entries.length = 0;
    for (let i = 0; i < 50; i++) { await s.ask("GET", `/v0/r${i}/cli/Sum`, A); await s.ask("POST", `/v0/r${i}/cli/Slow`, B, '{"p":1}'); }
    must(Array.from({ length: 50 }, (_x, i) => s.rt.exportInstance(`r${i}`)).every((x) => x === null) && !s.log.entries.includes("receive"), "reads and refused messages make instances");
    // a body without an end, refused before it is read: the connection is closed
    const pre = `OPTIONS /v0/e/cli/Put HTTP/1.1\r\nOrigin: ${PAGE}\r\nAccess-Control-Request-Method: POST\r\n`, chunked = "Transfer-Encoding: chunked\r\n", long = "Content-Length: 1000000000\r\n";
    for (const [what, head] of [["a refused body without an end", `POST /no HTTP/1.1\r\n${chunked}`], ["a refused body over the cap", `POST /no HTTP/1.1\r\n${long}`], ["a preflight's body without an end", pre + chunked], ["a preflight's body over the cap", pre + long]]) {
     const ends = await new Promise<string>((resolve) => {
      const c = net.connect(Number(new URL(s.url).port), "127.0.0.1", () => { c.write(`${head}Host: x\r\n\r\n`); });
      // (200 turns, and not a time: one stall of the machine is one of them)
      let turns = 0;
      const more = setInterval(() => { if (!c.destroyed) c.write("3\r\nabc\r\n"); if (++turns > 200) done("still open"); }, 5);
      const done = (x: string) => { clearInterval(more); c.destroy(); resolve(x); };
      c.on("error", () => done("closed")); c.on("close", () => done("closed")); c.resume();
    });
     must(ends === "closed", `the connection of ${what} is ${ends}`);
    }
  });
  return times;
}
/** Lemma S and 3.9, 4 and 6: a port without `from`. Who sends is what `authenticate` says, and without it the port's callers are one */
async function others(h: H) {
  const as = (name: string, key: string) => ({ authorization: name, "idempotency-key": key });
  const replayed = replayedOf;
  const held: nodeHttp.ServerResponse[] = [];
  let hold = true;
  const peer = nodeHttp.createServer((_q, r) => { if (hold) held.push(r); else r.end(); });
  await new Promise<void>((r) => { peer.listen(0, "127.0.0.1", () => r()); });
  try {
    await withServer(h, { peers: { chat: `http://127.0.0.1:${(peer.address() as net.AddressInfo).port}` } }, async (s) => {
      const post = (t: string, hs: Record<string, string>, b = "{}") => s.ask("POST", `/v0/e/${t}`, hs, b);
      const n = async (e = "e") => (await s.ask("GET", `/v0/${e}/cli/N`, A)).body.value;
      const ana = await post("cli/Put", as("#ana", "k"), '{"n":1}'), again = await post("cli/Put", as("#ana", "k"), '{"n":1}'), bob = await post("cli/Put", as("#bob", "k"), '{"n":1}');
      must(ana.status === 200 && !replayed(ana) && replayed(again) && again.text === ana.text && !replayed(bob) && await n() === 2, `one key from ana, ana and bob gets ${seen(ana)}, ${seen(again)}, ${seen(bob)}, and N is ${String(await n())}`);
      const eve = await post("cli/Put", as("#eve", "k"), '{"n":2}');
      must(eve.status === 200 && await n() === 4, `a key that others used is told to eve: ${seen(eve)}`);
      const add = (name: string) => post("two/Add", { authorization: name, "message-id": "m" }, '{"n":1}');
      const [a1, a2, b1] = [await add("#ana"), await add("#ana"), await add("#bob")];
      must(a1.body.outcome === "received" && a2.body.outcome === "replayed" && b1.body.outcome === "received" && await n() === 6, `one id from ana, ana and bob gets ${a1.text}, ${a2.text}, ${b1.text}`);
      // the contract of each port is its own
      for (const [port, m, b] of [["cli", "Put", '{"n":0}'], ["two", "Add", '{"n":0}']]) for (const p of s.rt.service.ports.filter((x) => x.name !== "bank")) {
        const a = await post(`${port}/${m}`, { ...A, "viz-contract": h.contractHash(p) }, b);
        must(a.status === (p.name === port ? 200 : 409), `${port} with the contract of ${p.name} gets ${seen(a)}`);
      }
      // a rejection is an answer: its retry gets it, wherever the protocol is by then
      await post("cli/End", A);
      const no = await post("cli/Put", as("A", "r"), '{"n":5}');
      await post("cli/Open", A);
      const still = await post("cli/Put", as("A", "r"), '{"n":5}');
      must(no.status === 409 && replayed(still) && still.text === no.text && await n() === 6, `a request refused by the protocol gets ${seen(no)}, and its retry ${seen(still)}`);
      // a backend's port: a copy is the runtime's to discard, by its Message-Id, and Idempotency-Key is not read
      const re = (hs: Record<string, string>) => post("bank/Re", { ...A, ...hs }, '{"n":1}');
      await re({ "message-id": "x" }); const copy = await re({ "message-id": "x" });
      must(await n() === 7, `a copy of a backend's message is taken: ${seen(copy)}, and N is ${String(await n())}`);
      const bobs = await re({ "message-id": "x", authorization: "#bob" });
      must(bobs.body.outcome === "received" && await n() === 8, `another's message with the id of one before gets ${seen(bobs)}`);
      const [r1, r2] = [await re({ "idempotency-key": "i" }), await re({ "idempotency-key": "i" })];
      must(!replayed(r1) && !replayed(r2) && await n() === 10, `two messages of a backend with one Idempotency-Key get ${seen(r1)} and ${seen(r2)}`);
      // one key on two ports is two requests; and on a port that reads no Conversation-Key one, whatever is given
      const [p1, p2, p3] = [await post("cli/Put", as("A", "z"), '{"n":1}'), await post("two/Add", as("A", "z"), '{"n":1}'), await post("cli/Put", { ...as("A", "z"), "conversation-key": "#q" }, '{"n":1}')];
      must(!replayed(p1) && p2.status === 200 && !replayed(p2) && replayed(p3) && await n() === 12, `one key on two ports, and with a Conversation-Key, gets ${seen(p1)}, ${seen(p2)}, ${seen(p3)}`);
      // one key on two conversations is two requests; with 66 whose reply is not settled (max + 1 and 64 more) the next one waits, and its 503 is not kept
      const hi = (c: string, k: string) => s.ask("POST", "/v0/c/chat/Hi", { ...as("A", k), origin: PAGE, "conversation-key": c }, "{}");
      const [h1, h2] = [await hi("#1", "a"), await hi("#2", "a")];
      must(h1.status === 200 && h2.status === 200 && !replayed(h2) && await n("c") === 2, `one key on two conversations gets ${seen(h1)} and ${seen(h2)}`);
      for (let c = 3; c <= 66; c++) { const more = await hi(`#${c}`, "a"); must(more.status === 200, `conversation ${c} gets ${seen(more)}`); }
      const wait = await hi("#67", "b");
      must(wait.status === 503 && wait.text === '{"outcome":"deferred"}' && wait.headers["retry-after"] === "1" && wait.headers["access-control-allow-origin"] === PAGE, `an opening that must wait gets ${seen(wait)}, retry-after ${wait.headers["retry-after"]}`);
      hold = false; held.forEach((r) => r.end());
      for (let i = 0; i < 200 && s.rt.exportInstance("c")!.inflight.some(([, ids]) => ids.length); i++) await new Promise((r) => setTimeout(r, 5));
      const then = await hi("#67", "b");
      must(then.status === 200 && !replayed(then) && await n("c") === 67, `the same opening, once a reply settled, gets ${seen(then)}`);
    }, open);
  } finally { hold = false; held.forEach((r) => r.end()); peer.closeAllConnections(); peer.close(); }
  // callers whose values have one text, or are nothing in a test of truth, are callers apart; and a caller and an id are no text joined
  await withServer(h, { authenticate: (r) => JSON.parse(r.headers.authorization!) as never }, async (s) => {
    const post = async (t: string, who: unknown, hs: Record<string, string>) => s.ask("POST", `/v0/e/${t}`, { authorization: json(who), ...hs }, '{"n":1}');
    const callers = [1, "1", true, "true", 0, "0", false, "false", ""];
    for (const again of [false, true]) for (const c of callers) {
      const [a, b] = [await post("cli/Put", c, { "idempotency-key": "k" }), await post("two/Add", c, { "message-id": "m" })];
      must(replayed(a) === again && b.body.outcome === (again ? "replayed" : "received"), `the caller ${json(c)}${again ? " again" : ""} gets ${seen(a)}, replayed ${replayed(a)}, and ${seen(b)}`);
    }
    for (const [c, id] of [["a", "bc"], ["ab", "c"]]) must((await post("two/Add", c, { "message-id": id })).body.outcome === "received", `the id ${id} of ${c} is another's`);
    must((await s.ask("GET", "/v0/e/cli/N", { authorization: "1" })).body.value === 2 * callers.length + 2, "a request of one of them is lost");
  }, open);
  // without authenticate: with a read alone, and with `cors` alone, every caller is one
  for (const cors of [undefined, { origins: [PAGE] }]) await withServer(h, { authenticate: undefined, cors }, async (s) => {
    const put = () => s.ask("POST", "/v0/e/cli/Put", as("#any", "k"), '{"n":1}'), a = await put(), b = await put(), c = await s.ask("GET", "/v0/e/cli/N");
    must(a.status === 200 && replayed(b) && c.status === 200 && c.body.value === 1, `without authenticate, a message gets ${seen(a)}, its retry ${seen(b)}, a read ${seen(c)}`);
    const add = () => s.ask("POST", "/v0/e/two/Add", { "message-id": "m" }, '{"n":1}'), [d, e] = [await add(), await add()];
    must(d.body.outcome === "received" && e.body.outcome === "replayed", `without authenticate, one Message-Id twice gets ${seen(d)} and ${seen(e)}`);
    await s.ask("POST", "/v0/e/cli/End", {}, "{}");
    for (let i = 0; i < 2; i++) await s.ask("POST", "/v0/e/bank/Re", { "message-id": "r" }, '{"n":1}');
    must((await s.ask("GET", "/v0/e/cli/N")).body.value === 3, "without authenticate, a copy of a backend's message is taken");
  }, open);
  // a port keyed by the instance: the key is the entity's, not the caller's to give, and one that is another's is refused
  await withServer(h, {}, async (s) => {
    const hi = (hs: Record<string, string> = {}, e = "a") => s.ask("POST", `/v0/${e}/chat/Hi`, { ...A, ...hs }, '{"n":1}');
    const [a, b, c, d] = [await hi({ "idempotency-key": "k" }), await hi({ "idempotency-key": "k", "conversation-key": "#a" }), await hi({ "conversation-key": "#a" }), await hi({ "conversation-key": "#b" }, "%23b")];
    must(a.status === 200 && replayed(b) && c.status === 200 && d.status === 200 && s.rt.version("a") === 2, `a message to the instance's own conversation gets ${seen(a)}, its retry with the key ${seen(b)}, another with it ${seen(c)}, ${seen(d)}`);
    s.log.entries.length = 0;
    for (const e of ["a", "new"]) for (const k of ["#other", "a", "#"]) { const x = await hi({ "conversation-key": k, "idempotency-key": "k" }, e); must(x.status === 400 && !s.log.entries.length, `the key ${k} on the instance ${e} gets ${seen(x)}`); }
    must((await hi({ "conversation-key": "#other" })).status === 400 && !s.log.entries.length, "another conversation's key is taken in a request with no Idempotency-Key");
    // the same rule for a read
    const get = (k: string | undefined, e: string) => s.ask("GET", `/v0/${e}/chat/N`, { ...A, ...(k !== undefined ? { "conversation-key": k } : {}) });
    for (const e of ["a", "new"]) for (const k of ["#other", "a", "#"]) { const x = await get(k, e); must(x.status === 400 && x.body.value === undefined && !s.log.entries.length, `a read of ${e} with the key ${k} gets ${seen(x)}`); }
    for (const [e, k, want] of [["a", "#a", 2], ["a", undefined, 2], ["new", "#new", 0]] as const) must((await get(k, e)).body.value === want, `a read of ${e} with the key ${k} is refused`);
    must(s.rt.exportInstance("new") === null, "a key refused makes the instance");
  }, each);
  await withServer(h, { runtime: { instanceKey: () => { throw new Error("the host's keys"); } } }, async (s) => {
    const x = await s.ask("POST", "/v0/a/chat/Hi", { ...A, "conversation-key": "#a" }, '{"n":1}');
    must(x.status === 500 && !x.text.includes("keys") && s.log.said.length === 1, `an instanceKey that throws gives ${seen(x)}`);
  }, each);
  // its place: who is not known, or not allowed, gets one answer for the right key and a wrong one, and the host is not asked
  // for it; the refusal does not say the key; and an instance keeps the key that it was made with
  let ik = "#secret1", asked = 0;
  await withServer(h, { runtime: { instanceKey: () => { asked++; return ik; } } }, async (s) => {
    const go = (k: string | undefined, hs: Record<string, string>, read: boolean) => s.ask(read ? "GET" : "POST", `/v0/a/chat/${read ? "N" : "Hi"}`, { ...hs, ...(k !== undefined ? { "conversation-key": k } : {}) }, read ? undefined : '{"n":1}');
    must((await go(undefined, A, false)).status === 200, "a message without the key is refused");
    asked = 0;
    for (const read of [false, true]) for (const [hs, status] of [[{}, 401], [B, 403]] as const) {
      const [x, y] = [await go("#secret1", hs, read), await go("#secret3", hs, read)];
      must(x.status === status && y.status === status && x.text === y.text && !asked, `the right key and a wrong one get ${seen(x)} and ${seen(y)}, and the host is asked ${asked} times`);
    }
    ik = "#secret2";
    for (const read of [false, true]) {
      const [x, y] = [await go("#secret1", A, read), await go("#secret2", A, read)];
      must(x.status === 200 && y.status === 400 && !y.text.includes("#secret"), `the instance's key gets ${seen(x)}, and the one of the moment ${seen(y)}`);
    }
    // a backend's message without its conversation's key is malformed: nobody is asked who sends it
    s.log.asked.length = 0;
    const re = await s.ask("POST", "/v0/a/desk/Re", A, "{}");
    must(re.status === 400 && !s.log.asked.length && !s.log.said.length, `a backend's message without its key gets ${seen(re)}`);
  }, owned);
}
/** Lemma W: the last 1,024 responses of a sender are kept, which another's do not push out, on a port without `from` too */
async function kept(h: H) {
  await withServer(h, {}, async (s) => {
    const put = (as: Record<string, string>, k: string) => s.ask("POST", "/v0/k/cli/Put", { ...as, "idempotency-key": k }, '{"n":0}');
    await put(A, "first"); await put(B, "b");
    for (let i = 0; i < 1023; i++) await put(A, `k${i}`);
    must((await put(A, "first")).headers["idempotent-replayed"] === "true", "a response of the last 1,024 is gone");
    await put(A, "one more");
    must((await put(B, "b")).headers["idempotent-replayed"] === "true", "a sender's requests push out another's");
    must((await put(A, "first")).headers["idempotent-replayed"] === undefined, "the responses kept grow without a bound");
  }, open);
}
/** the same bound where a port has senders and where nobody is asked who calls, on a copy that keeps `BOUND` responses (1,024 for
 *  each would take longer than all else) */
const BOUND = 4;
async function bounds(h: H) {
  for (const [what, g, o] of [["with from", shop, {}], ["without authenticate", open, { authenticate: undefined }]] as [string, typeof shop, Options][]) await withServer(h, o, async (s) => {
    const put = async (as: Record<string, string>, k: string) => replayedOf(await s.ask("POST", "/v0/k/cli/Put", { ...as, "idempotency-key": k }, '{"n":0}'));
    if (g === shop) await put(B, "b");
    await put(A, "first");
    for (let i = 1; i < BOUND; i++) await put(A, `k${i}`);
    must(await put(A, "first"), `${what}, a response of the last ${BOUND} is gone`);
    await put(A, "one more");
    must(g !== shop || await put(B, "b"), `${what}, a sender's requests push out another's`);
    must(!await put(A, "first"), `${what}, the responses kept grow without a bound`);
  }, g);
}

/** a timer waits at most 2^31 - 1 ms, and fires at once when given more: what serveHttp sends to a peer with longer options */
async function waits(h: H) {
  const real = globalThis.setTimeout, long: NodeJS.Timeout[] = [];
  // (what is left of them is dropped at the end, for the process to end)
  globalThis.setTimeout = ((f: () => void, ms?: number, ...a: unknown[]) => { const t = real(f, ms, ...a) as unknown as NodeJS.Timeout; if (ms! > 1e6) long.push(t); return t; }) as typeof setTimeout;
  try {
    for (const ms of [2 ** 31, 2 ** 32, 1e12]) for (const [what, options, status] of [["retryDelay", { retryDelay: ms }, 500], ["timeout", { timeout: ms, attempts: 1 }, 200]] as const) {
      let n = 0, cut = 0;
      const lost: string[] = [];
      const peer = nodeHttp.createServer((q, r) => { n++; r.on("close", () => { if (!r.writableFinished) cut++; }); q.resume(); real(() => { r.writeHead(status); r.end("{}"); }, 30); });
      await new Promise<void>((r) => peer.listen(0, "127.0.0.1", r));
      try {
        await withServer(h, { peers: { bank: `http://127.0.0.1:${(peer.address() as net.AddressInfo).port}` }, ...options, onLost: (_o: unknown, why: string) => { lost.push(why); } } as never, async (s) => {
          await s.ask("POST", "/v0/e/cli/End", { authorization: "A" }, "{}");
          for (let i = 0; i < 100 && !n && !lost.length; i++) await new Promise((r) => real(r, 5));
          await new Promise((r) => real(r, 80));
          must(n === 1 && !cut && !lost.length, `a ${what} of ${ms} ms: ${n} requests in 80 ms, ${cut} of them cut, 1 expected, and lost ${json(lost)}`);
        }, open);
      } finally { peer.closeAllConnections(); peer.close(); }
    }
    // a close while messages wait for their next try: the waits end, no try is made, and each message is told lost, once and in the
    // order of its queue, before the promise of close resolves
    let n = 0;
    const lost: string[] = [], ids: string[] = [], tells = await gen(TELLS, TELLSCOMP), of = globalThis.clearTimeout, before = long.length;
    let cleared = 0;
    globalThis.clearTimeout = ((t: NodeJS.Timeout) => { if (long.includes(t)) cleared++; of(t); }) as typeof clearTimeout;
    const peer = nodeHttp.createServer((q, r) => { n++; q.resume(); r.writeHead(500); r.end("{}"); });
    await new Promise<void>((r) => peer.listen(0, "127.0.0.1", r));
    try {
      const s = await h.serveHttp(tells, {}, { peers: { bank: `http://127.0.0.1:${(peer.address() as net.AddressInfo).port}` }, retryDelay: 3_600_000, onLost: (o, why) => { lost.push(`${o.id} ${why}`); } });
      for (const e of ["e", "e", "f"]) ids.push(s.runtime.receive(e, "cli", "Go", []).sent[0].id);
      for (let i = 0; i < 200 && long.length < before + 2; i++) await new Promise((r) => real(r, 5));
      must(long.length === before + 2 && !lost.length, `${long.length - before} messages wait for their next try, 2 expected`);
      must(await Promise.race([s.close().then(() => true), new Promise<boolean>((r) => real(() => { r(false); }, 1000))]), "a close while messages wait for their next try does not end");
      must(n === 2 && cleared === 2, `after close, ${n} tries, 2 expected, and ${2 - cleared} waits that hold the process`);
      const told = ids.map((id) => lost.filter((x) => x.startsWith(`${id} the HTTP adapter is closed`)).length);
      must(json(told) === "[1,1,1]" && lost.length === 3 && lost.findIndex((x) => x.startsWith(ids[0])) < lost.findIndex((x) => x.startsWith(ids[1])), `once close resolves, the messages told lost are ${json(lost)}`);
      must(["e", "f"].every((e) => s.runtime.exportInstance(e)!.inflight.every(([, xs]) => !xs.length)), "a message told lost is in flight");
    } finally { globalThis.clearTimeout = of; peer.closeAllConnections(); peer.close(); }
    // a try in flight at the close, that fails after it: no wait is armed, and its message and the next of its queue are told lost
    let held: nodeHttp.ServerResponse | undefined;
    const slow = nodeHttp.createServer((q, r) => { q.resume(); held = r; }), told: string[] = [], waiting = long.length;
    await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
    try {
      const s = await h.serveHttp(tells, {}, { peers: { bank: `http://127.0.0.1:${(slow.address() as net.AddressInfo).port}` }, retryDelay: 3_600_000, onLost: (_o, why) => { told.push(why); } });
      for (let k = 0; k < 2; k++) s.runtime.receive("e", "cli", "Go", []);
      for (let i = 0; i < 200 && !held; i++) await new Promise((r) => real(r, 5));
      await Promise.race([s.close(), new Promise((r) => real(r, 1000))]);
      must(held !== undefined, "no try is made");
      held!.writeHead(500).end("{}");
      for (let i = 0; i < 200 && told.length < 2 && long.length === waiting; i++) await new Promise((r) => real(r, 5));
      must(long.length === waiting && told.length === 2, `a try that fails after the close arms ${long.length - waiting} waits, and ${told.length} messages are told lost, 2 expected`);
    } finally { slow.closeAllConnections(); slow.close(); }
  } finally { globalThis.setTimeout = real; for (const t of long) clearTimeout(t); }
}

/** 2.5: the hash is of what a client relies on, and of nothing else */
async function contracts(h: H) {
  const hash = (svc: string) => { const p = load(`${svc}\nservice S { requires cli: Desk }`, HASHCOMP).service.ports[0]; return h.contractHash(p); };
  const T = `${TYPES}\n${DESK}`, base = hash(T);
  must(/^[0-9a-f]{64}$/.test(base), `the hash is ${base}`);
  const same: [string, string, string][] = [["a type's name", "Wait", "Pause"], ["the order of the messages", "message Put(n: int[-3..9])  message Slow(p: Price)", "message Slow(p: Price)  message Put(n: int[-3..9])"]];
  const differ: [string, string, string][] = [
    ["a message's name", "Put", "Add"], ["a field's name", "Slow(p:", "Slow(q:"], ["a field's type", "int[-3..9])  message", "int[-3..8])  message"], ["a direction", "I ? Slow -> I", "I ! Slow -> I"], ["a transition", "I ? Slow -> I", "I ? Slow -> W"], ["the initial state", "initial I", "initial W"],
    ["a read's name", "read Sum", "read Total"], ["a read's type", "read Sum: int[-9..99]", "read Sum: int[-9..98]"], ["a read's parameter", "Near(n:", "Near(m:"], ["an enum's values", "enum { A, B }", "enum { A, B, C }"], ["a range of dates", "2026-01-09", "2026-01-10"], ["the durations", "1s, 2s", "1s, 3s"], ["the queue", "message Put", "queue 3  message Put"],
  ];
  const put = (a: string, b: string) => { const x = T.replaceAll(a, b); must(x !== T, `'${a}' is not in the program`); return hash(x); };
  // the forms that Desk has not: a contract with them, and each of them taken out or changed
  const FORMS: [string, [string, string, string][]][] = [
    ["key k: Id  idempotent Go  order none  message Go  message Ok  protocol { initial I  I ? Go -> W  W ! Ok -> E  W after 5s ! Ok -> F }", [["the key", "key k: Id", "key exchange"], ["a timeout", "after 5s ! Ok -> F", ""], ["a timeout's instant", "5s", "6s"], ["a timeout's state", "Ok -> F", "Ok -> E"], ["idempotent", "idempotent Go", ""], ["order none", "order none", ""]]],
    ["message Go  message Ok  message No  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! No -> I }  request Go -> Ok within 1s else No", [["the request clauses", "request Go -> Ok within 1s else No", ""], ["the time of a reply", "1s", "2s"], ["the reply at its end", "Ok within 1s else No", "No within 1s else Ok"]]],
    ["key fresh k: Id  message Go  message Ok  message No  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! No -> I }  request Go -> Ok within 1s else No", [["a fresh key", "fresh ", ""]]],
    ["key k: Id  message Go  message Ok  protocol { initial I  I ? Go -> W  W ! Ok -> E }", [["whether there is a key", "key k: Id", ""]]],
    ["key exchange  message Go  message Ok  protocol { initial I  I ? Go -> W  W ! Ok -> E }", [["key exchange", "key exchange", ""]]],
  ];
  const of = (text: string, name = "X") => h.contractHash(load(`${TYPES}\ncontract ${name} { ${text} }\nservice S { ${text.includes("request ") ? "provides" : "requires"} p: ${name}${/key (fresh )?k:/.test(text) ? " max 2" : ""} time { timer lag 10ms } }`, HASHCOMP).service.ports[0]);
  for (const [text, changes] of FORMS) {
    const whole = of(text);
    must(of(text, "Y") === whole, "the hash depends on the contract's name");
    for (const [what, a, b] of changes) { must(text.includes(a), `'${a}' is not in the contract`); must(of(text.replace(a, b).replace("W  }", "}")) !== whole, `the hash does not depend on ${what}`); }
  }
  // a named zone is its name on the wire: its rules are the release's, and may differ between two ends
  const zoned = load("contract Z { message Go(d: Day)  protocol { initial I  I ? Go -> I } }\ntype Day = date 1d in @2027-03-27 .. @2027-03-29 zone Europe/Paris\nservice S { tz 2026f  provides p: Z }", HASHCOMP).service.ports[0];
  const day = zoned.contract.messages.get("Go")!.fields[0].type as { zone?: { name: string } }, before = h.contractHash(zoned);
  must(day.zone?.name === "Europe/Paris", "the zone is not in the type");
  day.zone = Object.assign({}, day.zone, { rules: "of another release" });
  must(h.contractHash(zoned) === before, "the hash depends on a zone's rules");
  day.zone = Object.assign({}, day.zone, { name: "Europe/Rome" });
  must(h.contractHash(zoned) !== before, "the hash does not depend on a zone's name");
  for (const [what, a, b] of same) must(put(a, b) === base, `the hash depends on ${what}`);
  for (const [what, a, b] of differ) must(put(a, b) !== base, `the hash does not depend on ${what}`);
  await withServer(h, {}, async (s) => {
    // the sender a service adds is not the contract's
    must((await s.ask("GET", "/v0/e/cli/Sum", { ...A, "viz-contract": base })).status === 200, "the contract's own hash is refused on a port with senders");
    must((await s.ask("GET", "/v0/e/cli/Sum", { ...A, "viz-contract": base.toUpperCase() })).status === 409, "another text is taken for the hash");
  });
}

type Gate = "starts" | "order" | "cors" | "reads" | "senders" | "apart" | "others" | "bounded" | "kept" | "bounds" | "contracts" | "waits";
const SAYS: Record<Gate, string> = {
  starts: "the options are checked at the start, and a program without the forms keeps its answers",
  order: "G9-4, PO14: every request gets the answer of the first check it fails, before the host is asked and the instance is read",
  cors: "G9-7, Lemma X: the CORS headers are on every status for a page allowed, and another page or a preflight causes nothing",
  reads: "G9-3, PO13: a read gives the state between steps and its version, and changes nothing",
  senders: "check 5, A7: only a sender of the port's type runs, whatever authenticate does",
  apart: "Lemma S: a caller is told nothing of another's request, nor of the host's errors",
  others: "Lemma S on a port without from: each caller that authenticate tells apart has its own ids and responses",
  bounded: "Lemma W: a request costs its size, and one refused leaves nothing",
  kept: "Lemma W: the responses kept have a bound, for each sender",
  bounds: "the same with senders, and without authenticate",
  waits: "a retryDelay and a timeout over the longest timer: the next try does not follow at once, and no try is cut short; close ends the waits, and each message is told lost before it resolves",
  contracts: "the contract's hash is of what a client relies on",
};
const GATES: Record<Gate, (h: H) => Promise<unknown>> = { starts, order, cors, reads, senders, apart, others, bounded, kept, bounds, contracts, waits };
// a mutant of the adapter's three files is these three, beside the others in one copy of the source (a copy for each takes
// longer than its gate); one of another file is a copy of its own
const edited = (text: string, m: Mutation) => [[m.from, m.to] as [string, string], ...(m.also ?? [])].reduce((t, [a, b]) => { if (t.split(a).length !== 2) throw new Error(`mutation ${m.name}: the text to replace occurs ${t.split(a).length - 1} times`); return t.replace(a, () => b); }, text);
const copy = path.join(tmp, "src");
fs.cpSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src"), copy, { recursive: true });
const SMALL: [string, string] = ["const KEPT = 1024;", `const KEPT = ${BOUND};`];
/** the adapter of the copy, its three files with the edits that `edit` makes, under the name `as` */
const adapterOf = async (as: string, edit: (text: string, f: string) => string): Promise<H> => {
  const text = (f: string) => edit(fs.readFileSync(path.join(copy, f), "utf8").replace(/\r\n/g, "\n"), f);
  fs.writeFileSync(path.join(copy, "runtime", `wire-${as}.ts`), text("runtime/wire.ts"));
  fs.writeFileSync(path.join(copy, "runtime", `http-frontend-${as}.ts`), text("runtime/http-frontend.ts").replaceAll("./wire.js", `./wire-${as}.js`));
  fs.writeFileSync(path.join(copy, "runtime", `http-${as}.ts`), text("runtime/http.ts").replaceAll("./http-frontend.js", `./http-frontend-${as}.js`));
  return (await import(pathToFileURL(path.join(copy, "runtime", `http-${as}.ts`)).href)) as H;
};
const small = await adapterOf("small", (x, f) => (f === "runtime/http-frontend.ts" ? x.replace(...SMALL) : x));
console.log("[the gates]");
for (const [name, f] of Object.entries(GATES) as [Gate, (h: H) => Promise<unknown>][]) {
  const t = Date.now();
  try { const did = await f(name === "bounds" ? small : http) as object | undefined; line(true, `${SAYS[name]} (${Date.now() - t} ms)`); if (did) console.log(`        ${json(did)}`); } catch (e) { line(false, `${name}: ${(e as Error).stack?.split("\n").slice(0, e instanceof Fails ? 1 : 4).join(" ")}`); }
}

// ---------------------------------------------------------------- the mutations

const F = "runtime/http-frontend.ts" as const, HTTP = "runtime/http.ts" as const, W = "runtime/wire.ts" as const, RT = "runtime/index.ts" as const;
const MUTANTS: (Mutation & { gate: Gate | null })[] = [
  { gate: null, name: "none", file: F, from: "const KEPT = 1024;", to: "const KEPT = 1024; // the control" },
  { gate: "starts", name: "a service with senders starts without authenticate", file: F, from: "if (from && !opts.authenticate) throw", to: "if (false) throw" },
  { gate: "starts", name: "an origin is not checked", file: F, from: "if (!is || is !== o) throw", to: "if (false) throw" },
  { gate: "starts", name: "an origin of another scheme", file: F, from: "if (/^https?:$/.test(u.protocol)) is = u.origin;", to: "is = u.origin;" },
  { gate: "starts", name: "maxAge is not checked", file: F, from: "if (cors.maxAge !== undefined && (", to: "if (false && (" },
  { gate: "starts", name: "the new order for every program", file: F, from: "if (!frontendPort(service) && !opts.authenticate && !opts.cors) return null;", to: "" },
  { gate: "starts", name: "cors is not read on a program without the forms", file: F, from: "&& !opts.authenticate && !opts.cors) return null;", to: "&& !opts.authenticate) return null;" },
  { gate: "starts", name: "authenticate is not asked on a program without the forms", file: F, from: "&& !opts.authenticate && !opts.cors) return null;", to: "&& !opts.cors) return null;" },
  { gate: "order", name: "check 1: a name the component sends", file: W, from: ".filter((m) => compDir(p, m.name) === \"?\")", to: "" },
  { gate: "order", name: "check 1: any method", file: F, from: "if (req.method !== method && !preflight) {", to: "if (false) {" },
  { gate: "order", name: "check 1: a method without allow", file: F, from: "}, { allow: method }); return; }", to: "}); return; }" },
  { gate: "order", name: "check 1: a path that does not decode", file: F, from: "[m[1], m[2], m[3]].map(decodeURIComponent);", to: "[m[1], m[2], m[3]].map((x) => decodeURIComponent(x.replace(/%ff/g, \"\")));" },
  { gate: "order", name: "check 2: any origin", file: F, from: "if (origin !== undefined && !listed && !(wire?.fenced && !preflight)) {", to: "if (false) {" },
  { gate: "order", name: "check 3: the values of a message are not checked", file: W, from: "const values = checked(fields, fields.map((f) => o[f.name]));", to: "const values = fields.map((f) => o[f.name]) as Value[];" },
  { gate: "order", name: "check 3: the arguments of a read are not checked", file: W, from: "return checked(params, params.map(", to: "return ((_p: unknown, v: unknown[]) => v as Value[])(params, params.map(" },
  { gate: "order", name: "check 3: bytes that are not UTF-8", file: W, from: "{ fatal: true, ignoreBOM: true }", to: "{ ignoreBOM: true }" },
  { gate: "order", name: "check 3: a conversation's key is not asked", file: F, from: "if (its.conversation === \"message\" && (", to: "if (false && (" },
  { gate: "order", name: "check 4: the client's contract is not compared", file: F, from: "if (contract !== undefined && contract !== its.hash) {", to: "if (false) {" },
  { gate: "order", name: "check 4 after check 5", file: F, from: "      // check 4: the contract the client was made for\n", to: "      if (opts.authenticate && header(\"authorization\") === undefined) { void opts.authenticate({ method, path: url, headers: peer?.headers ?? req.headers, body: raw, entity, port, event }); }\n" },
  { gate: "order", name: "check 5: null is let in", file: F, from: "if (sender === null) {", to: "if (false) {" },
  { gate: "order", name: "check 6: allow is not checked by the adapter", file: F, from: " : [event]) on.authorize(entity, port, ev, sender);", to: " : [event]) void ev;" },
  { gate: "apart", name: "check 6: a message is asked of allow as a read", file: RT, from: "p, `${read ? \"@\" : \"?\"}${event}`, sender);", to: "p, `@${event}`, sender);" },
  { gate: "cors", name: "an answer without the origin", file: F, from: "    if (listed) { res.setHeader(\"access-control-allow-origin\", origin); res", to: "    if (listed) { if (p0) res.setHeader(\"access-control-allow-origin\", origin); res", also: [["    if (listed) { if (p0)", "    const p0 = !(req.url ?? \"\").startsWith(\"/no\");\n    if (listed) { if (p0)"]] },
  { gate: "cors", name: "the origin of any page is echoed", file: F, from: "listed = origin !== undefined && origins.has(origin);", to: "listed = origin !== undefined;" },
  { gate: "cors", name: "the headers of the answer are not exposed", file: F, from: "res.setHeader(\"access-control-expose-headers\", ANSWER_HEADERS); }", to: "}" },
  { gate: "cors", name: "a cache may keep an answer", file: F, from: "    res.setHeader(\"cache-control\", \"no-store\");\n", to: "" },
  { gate: "cors", name: "a cache gives one origin's answer to another", file: F, from: "    res.setHeader(\"vary\", \"Origin\");\n", to: "" },
  { gate: "cors", name: "a preflight goes on to the message", file: F, from: "    if (preflight) {", to: "    if (false) {" },
  { gate: "cors", name: "a preflight from any page", file: F, from: "if (origin !== undefined && !listed && !(wire?.fenced && !preflight)) {", to: "if (origin !== undefined && !listed && !preflight && !(wire?.fenced && !preflight)) {" },
  { gate: "cors", name: "maxAge is not told", file: F, from: "maxAge !== undefined ? { \"access", to: "false ? { \"access" },
  { gate: "cors", name: "a preflight allows a fencing header", file: F, from: "Viz-Contract, Authorization\"", to: "Viz-Contract, Authorization, Viz-Fence\"" },
  { gate: "reads", name: "a read of one entity for every name", file: F, from: "value = on.read(entity, port", to: "value = on.read(\"e\", port" },
  { gate: "reads", name: "a version that does not move", file: RT, from: "    inst.steps = (inst.steps ?? 0) + 1;\n", to: "" },
  { gate: "reads", name: "one store for every run", file: F, from: "const store = randomUUID();", to: "const store = \"0\".repeat(36);" },
  { gate: "reads", name: "a message's answer has a store", file: F, from: "{ ...(d.outcome === \"deferred\" ? { \"retry-after\": \"1\" } : {}), ", to: "{ \"viz-store\": store, " },
  { gate: "reads", name: "a parameter given twice", file: W, from: "if (given.has(k)) throw", to: "if (false) throw" },
  { gate: "reads", name: "a parameter that is not there", file: W, from: "if (!params.some((p) => p.name === k)) throw", to: "if (false) throw" },
  { gate: "reads", name: "a parameter missing", file: W, from: "if (v === undefined) throw new Malformed", to: "if (false) throw new Malformed" },
  { gate: "reads", name: "any text of a number", file: W, from: "INTEGER.test(v)", to: "v !== \"\"" },
  { gate: "reads", name: "a plus is a plus", file: W, from: "s.replace(/\\+/g, \" \")", to: "s" },
  { gate: "reads", name: "a query that does not decode", file: W, from: "catch { throw new Malformed(\"the query", to: "catch { k = \"n\"; v = \"5\"; } if (false) { throw new Malformed(\"the query" },
  { gate: "reads", name: "a read with a body", file: F, from: "readBody(req, read || places ? 0 : maxBody,", to: "readBody(req, maxBody," },
  { gate: "senders", name: "nothing on a port without senders", file: F, from: "if (!p.from && typeof sender !== \"string\" && typeof sender !== \"boolean\" && !Number.isFinite(sender)) {", to: "if (false) {" },
  { gate: "senders", name: "authenticate is not asked on a port without senders", file: F, from: "if (!asks) { run(undefined)", to: "if (!asks || !p.from) { run(undefined)" },
  { gate: "senders", name: "authenticate is waited for ever", file: F, from: "setTimeout(() => no(new Error(`authenticate gave no answer in ${AUTH_WAIT} ms`)), AUTH_WAIT)", to: "setTimeout(() => {}, AUTH_WAIT)" },
  { gate: "senders", name: "a sender known after the close runs", file: F, from: ".then((s) => { still(() => { known(s); }); }", to: ".then((s) => { known(s); }" },
  { gate: "senders", name: "the host's error is told to the caller", file: F, from: "const unknown = (e: unknown) => { failed(e, \"the sender could not be established\", unsaid); };", to: "const unknown = (e: unknown) => { failed(e, String(e)); };" },
  { gate: "senders", name: "an error of authenticate is not reported", file: F, from: "const unknown = (e: unknown) => { failed(e, \"the sender could not be established\", unsaid); };", to: "const unknown = (_e: unknown) => { answer(500, {}); };" },
  { gate: "senders", name: "a throw of authenticate is a refusal", file: F, from: "event, ...(peer?.store !== undefined ? { peer: peer.store } : {}) }); } catch (e) { unknown(e); return; }", to: "event, ...(peer?.store !== undefined ? { peer: peer.store } : {}) }); } catch { known(null); return; }" },
  { gate: "apart", name: "the responses are kept without the sender", file: F, from: "JSON.stringify([entity, port, ...by])", to: "JSON.stringify([entity, port])" },
  { gate: "apart", name: "the responses are kept without the entity", file: F, from: "JSON.stringify([entity, port, ...", to: "JSON.stringify([port, ..." },
  { gate: "apart", name: "a response kept is given before allow", file: F, from: "        // check 6: `allow`, before any response kept, and before the instance\n", to: "        const early = kept(JSON.stringify([entity, port, \"A\"]), { idem, retry }, runtime.needsKey(port) ? key ?? null : null, contentOf(runtime, port, null, { msg: event, values })).was;\n        if (early && sender === \"B\" && event === \"Slow\") { answer(early.status, early.body, early.headers); return; }\n" },
  { gate: "apart", name: "a key names any request", file: F, from: "was && was.h !== h ?", to: "was && !h ?" },
  { gate: "apart", name: "a key names a content of any message", file: F, from: "rt.asksOf(port, m.msg, m.values, by)", to: "rt.asksOf(port, m.msg, m.values, by).replace(JSON.stringify(m.msg), \"0\")" },
  { gate: "apart", name: "an id is every sender's", file: F, from: " : asks ? JSON.stringify([...by, id]) : id;", to: " : id;" },
  { gate: "apart", name: "the answer has the step's events", file: F, from: "{ outcome: d.outcome, ...(d.reason", to: "{ outcome: d.outcome, events: d.events, ...(d.reason" },
  { gate: "apart", name: "the answer has the protocol's state", file: F, from: "{ outcome: d.outcome, ...(d.reason", to: "{ outcome: d.outcome, ...(d.state ? { state: d.state } : {}), ...(d.reason" },
  { gate: "apart", name: "the violation's own text", file: HTTP, from: "violation: peerViolation, told:", to: "violation: (v) => v, told:" },
  { gate: "apart", name: "a step's error is told to the caller", file: F, from: "if (!unfit(e) && !other(e)) fault(e, \"the step failed\");\n", to: "if (!unfit(e) && !other(e)) fault(e, String((e as Error).cause ?? e));\n" },
  { gate: "apart", name: "a step that was refused is kept", file: F, from: "d.outcome === \"violation\" || ", to: "" },
  { gate: "apart", name: "the host is not told of a breach", file: F, from: "if (breach && !told(breach)) report(new StepError(textsOf(breach) ?? []));", to: "" },
  { gate: "apart", name: "a breach is told again when its hook takes itself away", file: F, from: "if (breach && !told(breach))", to: "if (breach && !runtime.opts.onBreach)" },
  { gate: "apart", name: "the host is not told what its hook threw", file: F, from: "finally { errors.forEach(report); }", to: "finally { errors.length = 0; }" },
  { gate: "apart", name: "the report is called apart from its object", file: F, from: "tell.call(opts, e, where)", to: "tell(e, where)" },
  { gate: "apart", name: "a report that cannot be read", file: F, from: "  try {\n    const tell = opts.onRequestError;\n", to: "      const tell = opts.onRequestError;\n      try {\n" },
  { gate: "senders", name: "authenticate taken away opens the port", file: F, from: "if (!asks) { run(undefined)", to: "if (!opts.authenticate) { run(undefined)" },
  { gate: "apart", name: "the host is not told of a refused step", file: F, from: "if (d.violation && !told(d.violation)) report", to: "if (false && d.violation) report" },
  { gate: "apart", name: "a report that rejects", file: F, from: "hear(tell.call(opts, e, where), (x) => { line(() => `${name}: onRequestError rejected with ${say(x)} on: ${say(e)}`); });", to: "hear(tell.call(opts, e, where), () => {});" },
  { gate: "bounded", name: "a decimal in quadratic time", file: "lang/ordered.ts", from: "  return canonical(v);\n}\n\n/** An ordered value as", to: "  return text(parse(v));\n}\n\n/** An ordered value as" },
  { gate: "bounded", name: "an error's text is not cut", file: F, from: "answer(400, { error: clip(e.message) })", to: "answer(400, { error: (e as Error).message })" },
  { gate: "bounded", name: "a body of any size", file: F, from: "readBody(req, read || places ? 0 : maxBody,", to: "readBody(req, read ? 0 : Infinity," },
  { gate: "bounded", name: "a refused body is waited for", file: F, from: "long ? { ...headers, connection: \"close\" } : headers", to: "headers" },
  { gate: "kept", name: "the bound of the responses is another", file: F, from: "const KEPT = 1024;", to: "const KEPT = 1025;" },
  { gate: "bounds", name: "the responses kept have no bound", file: F, from: "if (free || of.size - x.unit.n < KEPT) break;", to: "break;" },
  { gate: "bounds", name: "one bound for every sender", file: F, from: "for (const [first, x] of of) { if (free || of.size - x.unit.n < KEPT) break; x.unit.n--; of.delete(first); }", to: "if ([...to.values()].reduce((n, x) => n + x.size, 0) > KEPT) to.delete([...to.keys()].find((k) => k !== place) ?? place);" },
  { gate: "bounds", name: "no bound on a port with from", file: F, from: "const kept = keptAnswers(false);", to: "const free = keptAnswers(true), bound = keptAnswers(false), kept: typeof bound = (place, ...x) => (service.portByName.get((JSON.parse(place) as string[])[1])!.from ? free : bound)(place, ...x);" },
  { gate: "bounds", name: "no bound without authenticate", file: F, from: "const kept = keptAnswers(false);", to: "const kept = keptAnswers(!opts.authenticate);" },
  { gate: "senders", name: "a number without end is a caller", file: F, from: "&& !Number.isFinite(sender)) {", to: "&& (typeof sender !== \"number\" || Number.isNaN(sender))) {" },
  { gate: "senders", name: "no number is a caller", file: F, from: " && !Number.isFinite(sender)) {", to: ") {" },
  { gate: "starts", name: "0.1: the Conversation-Key makes another request where none is read", file: HTTP, from: "runtime.needsKey(port) && typeof ckey === \"string\" ? ckey : null", to: "typeof ckey === \"string\" ? ckey : null" },
  { gate: "starts", name: "0.1: one Idempotency-Key in all conversations", file: HTTP, from: "runtime.needsKey(port) && typeof ckey === \"string\" ? ckey : null", to: "null" },
  { gate: "others", name: "callers are told apart by their texts", file: F, from: "const by = asks ? [sender!] : [];", to: "const by = asks ? [String(sender)] : [];" },
  { gate: "others", name: "a caller that is false is none", file: F, from: "const by = asks ? [sender!] : [];", to: "const by = asks && sender ? [sender] : [];" },
  { gate: "others", name: "a caller and an id joined", file: F, from: " : asks ? JSON.stringify([...by, id]) : id;", to: " : asks ? `${String(sender)}${id}` : id;" },
  { gate: "others", name: "an id is by sender on a provides port alone", file: F, from: " : asks ? JSON", to: " : asks && p.provided ? JSON" },
  { gate: "others", name: "an id is dropped without authenticate", file: F, from: "...who, ...(named !== undefined ? {", to: "...who, ...(named !== undefined && asks ? {" },
  { gate: "others", name: "the responses are kept without the port", file: F, from: "JSON.stringify([entity, port, ...by])", to: "JSON.stringify([entity, ...by])" },
  { gate: "others", name: "the instance's key is asked before authenticate", file: F, from: "      // check 5: who sends; nothing", to: "      if (key !== undefined) { let o: Value; try { o = runtime.ownConversation(entity, port); } catch (e) { failed(e, \"no key\"); return; } if (o !== null && key !== o) { answer(400, {}); return; } }\n      // check 5: who sends; nothing" },
  { gate: "others", name: "the instance's key is asked before allow", file: F, from: "        const who = p.from ? { sender } : {}, on = wire ?? runtime;\n", to: "        const who = p.from ? { sender } : {}, on = wire ?? runtime;\n        if (key !== undefined) { let o: Value; try { o = runtime.ownConversation(entity, port); } catch (e) { failed(e, \"no key\"); return; } if (o !== null && key !== o) { answer(400, {}); return; } }\n" },
  { gate: "others", name: "the key is compared with the host's of the moment", file: RT, from: "    if (had !== undefined) return had;\n    const was", to: "    const was" },
  { gate: "others", name: "the refusal says the instance's key", file: F, from: "Conversation-Key is its key, or is not given` }", to: "Conversation-Key is ${String(own)}, or is not given` }" },
  { gate: "others", name: "a wrong key is refused with an Idempotency-Key alone", file: F, from: "if (own !== null && key !== own) {", to: "if (own !== null && key !== own && (read || idem !== undefined)) {" },
  { gate: "others", name: "a read with another conversation's key is answered", file: F, from: "if (own !== null && key !== own) {", to: "if (!read && own !== null && key !== own) {" },
  { gate: "others", name: "a backend's message without its key is not malformed", file: F, from: "if (its.conversation === \"message\" && (", to: "if (p.provided && its.conversation === \"message\" && (" },
  { gate: "contracts", name: "the hash leaves out a key that is not fresh", file: F, from: "...(key ? { key:", to: "...(key?.fresh ? { key:" },
  { gate: "starts", name: "authenticate may be anything", file: F, from: "if (opts.authenticate !== undefined && typeof opts.authenticate !== \"function\") throw", to: "if (false) throw" },
  { gate: "starts", name: "authenticate may be null on a program without the forms", file: F, from: "if (opts.authenticate !== undefined && typeof", to: "if (opts.authenticate && typeof" },
  { gate: "order", name: "check 6: Take is not asked of allow", file: F, from: "        if (p.from) {\n          let ev = event;", to: "        if (p.from && event !== \"Take\") {\n          let ev = event;" },
  { gate: "order", name: "a refusal tells whether the instance exists", file: F, from: "    if (req.method !== method && !preflight) {", to: "    if (runtime.version(entity)) res.setHeader(\"x-instance\", \"exists\");\n    if (req.method !== method && !preflight) {" },
  { gate: "order", name: "a refused sender learns whether the instance exists", file: F, from: "      const known = (sender: Value | undefined) => {\n", to: "      const known = (sender: Value | undefined) => {\n        if (runtime.version(entity)) res.setHeader(\"x-instance\", \"exists\");\n" },
  { gate: "reads", name: "the entity is not decoded", file: F, from: "[m[1], m[2], m[3]].map(decodeURIComponent);", to: "[m[1], ...[m[2], m[3]].map(decodeURIComponent)];" },
  { gate: "senders", name: "authenticate gets a part of the headers", file: F, from: "headers: peer?.headers ?? req.headers, body: raw", to: "headers: { authorization: req.headers.authorization }, body: raw" },
  { gate: "senders", name: "authenticate is called apart from its object", file: F, from: "asked = opts.authenticate!({", to: "asked = (0, opts.authenticate!)({" },
  { gate: "senders", name: "the timer of authenticate is left", file: F, from: ".finally(() => clearTimeout(timer))", to: ".finally(() => void timer)" },
  { gate: "senders", name: "a sender given at once by an authenticate that closes the adapter runs", file: F, from: "{ still(() => { known(asked as Value | undefined); }); return; }", to: "{ known(asked as Value | undefined); return; }" },
  { gate: "senders", name: "any value for a port without senders", file: F, from: "if (!p.from && typeof sender !== \"string\" && typeof sender !== \"boolean\" && !Number.isFinite(sender)) {", to: "if (!p.from && sender === undefined) {" },
  { gate: "apart", name: "the host is not told of a breach of a step taken", file: F, from: "if (d.breach?.length && !told(d.breach)) report(new StepError(d.breach));", to: "" },
  { gate: "apart", name: "the report does not say which request", file: F, from: "tell.call(opts, e, where)", to: "tell.call(opts, e, { method: \"\", entity: \"\", port: \"\", event: \"\" })" },
  { gate: "others", name: "the responses are kept by sender on a port with from alone", file: F, from: "const by = asks ? [sender!] : [];", to: "const by = p.from ? [sender] : [];" },
  { gate: "others", name: "an id is by sender on a port with from alone", file: F, from: " : asks ? JSON", to: " : p.from ? JSON" },
  { gate: "others", name: "Message-Id is dropped on a port without from", file: F, from: "...who, ...(named !== undefined ? {", to: "...who, ...(named !== undefined && p.from ? {" },
  { gate: "others", name: "Idempotency-Key is read on a requires port", file: F, from: "idem = provided ? of(\"idempotency-key\") : undefined", to: "idem = of(\"idempotency-key\")" },
  { gate: "others", name: "a key is one in all conversations", file: F, from: "hash([retry, conv])", to: "hash([retry])" },
  { gate: "others", name: "a deferral is kept", file: F, from: "d.outcome === \"deferred\" || ", to: "" },
  { gate: "others", name: "a deferral without Retry-After", file: F, from: "d.outcome === \"deferred\" ? { \"retry-after\": \"1\" } : {}", to: "{}" },
  { gate: "others", name: "a rejection is not kept", file: F, from: "d.outcome === \"deferred\" || ", to: "d.outcome === \"deferred\" || d.outcome === \"rejected\" || " },
  { gate: "others", name: "without authenticate, no request is answered", file: F, from: "if (!asks) { run(undefined); return; }", to: "if (!asks) { answer(500, {}); return; }" },
  { gate: "others", name: "one contract for every port", file: F, from: "contract !== its.hash", to: "contract !== table.values().next().value!.hash" },
  { gate: "others", name: "a port keyed by the instance needs a key", file: F, from: "if (its.conversation === \"message\" && (", to: "if (p.contract.key && !p.contract.exchange && (" },
  { gate: "others", name: "another conversation's key is ignored", file: F, from: "if (own !== null && key !== own) {", to: "if (false) {" },
  { gate: "others", name: "the instance's own key makes another request of a retry", file: F, from: "runtime.needsKey(port) ? key ?? null : null", to: "key ?? null" },
  { gate: "others", name: "the error of instanceKey is told to the caller", file: F, from: "try { own = on.ownConversation(entity, port); } catch (e) { if (refusal(e)) return; failed(e, \"the instance's key could not be established\"); return; }", to: "try { own = on.ownConversation(entity, port); } catch (e) { if (refusal(e)) return; failed(e, String(e)); return; }" },
  { gate: "bounded", name: "a preflight's body is waited for", file: F, from: "...(long ? { connection: \"close\" } : {}), \"access", to: "\"access" },
  { gate: "bounded", name: "a refused body over the cap is waited for", file: F, from: " || Number(req.headers[\"content-length\"] ?? 0) > maxBody;", to: ";" },
  { gate: "contracts", name: "the hash leaves out the key", file: F, from: "...(key ? { key: { type: type(key.type), fresh: key.fresh === true } } : {}),", to: "...(key ? {} : {})," },
  { gate: "contracts", name: "the hash leaves out a fresh key", file: F, from: ", fresh: key.fresh === true }", to: " }" },
  { gate: "contracts", name: "the hash leaves out timeouts", file: F, from: "const { name: _name, messages, key, reads, ...rest } = p.contract;", to: "const { name: _name, messages, key, reads, timeouts: _x, ...rest } = p.contract;" },
  { gate: "contracts", name: "the hash leaves out requests", file: F, from: "const { name: _name, messages, key, reads, ...rest } = p.contract;", to: "const { name: _name, messages, key, reads, requests: _x, ...rest } = p.contract;" },
  { gate: "contracts", name: "the hash leaves out idempotent", file: F, from: "const { name: _name, messages, key, reads, ...rest } = p.contract;", to: "const { name: _name, messages, key, reads, idempotent: _x, ...rest } = p.contract;" },
  { gate: "contracts", name: "the hash leaves out orderNone", file: F, from: "const { name: _name, messages, key, reads, ...rest } = p.contract;", to: "const { name: _name, messages, key, reads, orderNone: _x, ...rest } = p.contract;" },
  { gate: "contracts", name: "the hash leaves out exchange", file: F, from: "const { name: _name, messages, key, reads, ...rest } = p.contract;", to: "const { name: _name, messages, key, reads, exchange: _x, ...rest } = p.contract;" },
  { gate: "contracts", name: "the hash has the contract's name", file: F, from: "const { name: _name, messages, key, reads, ...rest } = p.contract;", to: "const { messages, key, reads, ...rest } = p.contract;" },
  { gate: "contracts", name: "the hash has a zone's rules", file: F, from: "rest.zone ? { ...rest, zone: rest.zone.name } : rest", to: "rest" },
  { gate: "contracts", name: "the hash has the names of the types", file: F, from: "const { name: _name, ...rest } = t as", to: "const rest = t as" },
  { gate: "contracts", name: "the hash has the sender", file: F, from: "fields(wireFields(p, m))", to: "fields(m.fields)" },
  { gate: "contracts", name: "the hash leaves out the reads", file: F, from: "...(reads ? { reads:", to: "...(false ? { reads:" , also: [["Object.fromEntries(reads.map(", "Object.fromEntries((reads ?? []).map("]] },
  { gate: "waits", name: "the wait before a try over the longest timer", file: HTTP, from: "go(); }, Math.min(MAX_WAIT, left)), go };", to: "go(); }, left), go };" },
  { gate: "waits", name: "close leaves the waits for a next try", file: HTTP, from: "closed = true; pauses.cut(); for", to: "closed = true; for" },
  { gate: "waits", name: "a try that fails after the close is waited for", file: HTTP, from: "for (let left = ms; !this.ended && !over; left", to: "for (let left = ms; !over; left" },
  { gate: "waits", name: "close drops the messages that wait", file: HTTP, from: "{ clearTimeout(p.h); p.go(); }", to: "clearTimeout(p.h);" },
  { gate: "waits", name: "close resolves before the messages are told", file: HTTP, from: "      await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });\n", to: "      server.close();\n      return;\n" },
  { gate: "waits", name: "a try cut at once by a timeout over the longest timer", file: HTTP, from: "Math.min(timeout, MAX_WAIT)", to: "timeout" },
];
console.log("[the mutations: each must fail its gate]");
let run = 0;
const play = async (m: (typeof MUTANTS)[number], h: H) => {
  const bad = async (g: Gate): Promise<string | null> => { try { await GATES[g](h); return null; } catch (e) { return (e as Error).message; } };
  run++;
  if (m.gate === null) {
    const fails: string[] = [];
    // (`bounds` ran on a copy already: the one that keeps few)
    for (const g of (Object.keys(GATES) as Gate[]).filter((x) => x !== "bounds")) { const b = await bad(g); if (b !== null) fails.push(`${g}: ${b}`); }
    line(!fails.length, `the control, a copy with no mutation, ${fails.length ? `fails ${fails.join("; ").slice(0, 400)}` : "passes every gate"}`);
    return;
  }
  const b = await bad(m.gate);
  line(b !== null, `the mutation '${m.name}' ${b !== null ? "fails" : "passes"} the gate ${m.gate}${b ? `: ${b.slice(0, 150)}` : ""}`);
};
const own = (m: Mutation) => m.file === F || m.file === HTTP || m.file === W;
for (const [i, m] of MUTANTS.entries()) {
  if (!own(m)) continue;
  await play(m, await adapterOf(`m${i}`, (x, f) => { const y = m.gate === "bounds" && f === F ? x.replace(...SMALL) : x; return m.file === f ? edited(y, m) : y; }));
}
await eachMutant(MUTANTS.filter((m) => !own(m)), async (m, _check, loadFile) => { await play(m as (typeof MUTANTS)[number], (await loadFile(HTTP)) as H); }, false, false);
line(run === MUTANTS.length, `${run} copies played`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${failures ? `${failures} FAILED, ${passes} ok` : `all ${passes} ok`} in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exitCode = failures ? 1 : 0;
