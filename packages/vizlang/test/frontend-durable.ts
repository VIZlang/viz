// serveDurable for a program with reads and senders (item 9, M3-2; docs/design/item9-proof.md 3.11 and 6.13): the order of the
// checks and what each touches in the store, who a VIZ peer is to `authenticate`, the signed strings, a fencing header from a
// page, the ids of two callers, an id taken before the host told its callers apart, an id used again, and a store that the
// version before reads. The checks that serveHttp shares have their mutations in frontend-http.ts. Each check here has one too.
//   npx tsx test/frontend-durable.ts
import { generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import fs from "node:fs";
import nodeHttp from "node:http";
import os from "node:os";
import path from "node:path";
import * as http from "../src/runtime/http-store.js";
import type * as HttpT from "../src/runtime/http-store.js";
import { Engine, RealFS } from "../src/runtime/store/engine/index.js";
import { internalOf } from "../src/runtime/durable/index.js";
import type { Json, Snapshot, Store, Txn } from "../src/runtime/store/index.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { another, newStore, onEngine } from "./engine-store.js";
import { type Mutation, eachMutant } from "./mutant.js";

/** The wait for an answer or an end that a fault keeps from ever coming: far more than a slow machine takes, as no check is of how soon */
const NEVER = 15_000;

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
const t0 = Date.now();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-frontend-durable-"));
type H = typeof HttpT;
type Options = Partial<HttpT.DurableHttpOptions>;
type Gen = Awaited<ReturnType<typeof loadGenerated>>;
const json = (x: unknown) => JSON.stringify(x);
class Fails extends Error {}
const must = (ok: boolean, what: string) => { if (!ok) throw new Fails(what); };

// ---------------------------------------------------------------- programs

let made = 0;
const gen = (svc: string, comp: string): Promise<Gen> => loadGenerated(load(svc, comp), tmp, `m${++made}`);
const DESK = "contract Desk { message Put(n: int[0..9])  message Big(n: int[0..9])  protocol { initial I  I ? Put -> I  I ? Big -> I }  read Sum: int[0..99] }";
const BANK = "contract Bank { message Ask  message Ok(n: int[0..9])  protocol { initial I  I ? Ask -> I  I ! Ok -> I } }";
const shop = await gen(`type Role = enum { A, B }  ${DESK}  ${BANK}
service S { provides cli: Desk dedup from Role  requires bank: Bank
  allow { cli?Put by A or B  cli?Big by A  cli@Sum by A or B } }`, `component C for S {
  var n: int[0..99] = 0  read Sum = n
  on cli?Put(k) from who { if n < 80 { n = n + k } }  on cli?Big(k) from who { if n < 80 { n = n + k } }
  on bank?Ok(k) { if n < 80 { n = n + k } }
}`);
// no senders: the callers are the host's alone; and a read, for the new order without `authenticate`
const open = await gen(`${DESK}  ${BANK}
service S { provides cli: Desk dedup  requires bank: Bank }`, `component C for S { var n: int[0..99] = 0  read Sum = n
  on cli?Put(k) { if n < 80 { n = n + k } }  on cli?Big(k) { if n < 80 { n = n + k } }  on bank?Ok(k) { if n < 80 { n = n + k } } }`);
const plain = await gen("contract C { message Put(n: int[0..9])  protocol { initial I  I ? Put -> I } }\nservice S { provides cli: C dedup }", "component C for S { var n: int[0..99] = 0  on cli?Put(k) { if n < 80 { n = n + k } } }");
/** a step that arms a timer and sends a message */
const armed = await gen("contract C { message Put(n: int[0..9])  protocol { initial I  I ? Put -> I } }\ncontract B { message Out  queue 9  protocol { initial I  I ? Out -> I } }\nservice S { provides cli: C  requires b: B  time { timer lag 1000ms } }", "component C for S { timer t  on cli?Put(k) { start t after 60000ms  send b!Out }  on t { } }");
const tight = await gen(`${DESK}
service S { provides cli: Desk }`, "component C for S { var n: int[0..99] = 0  read Sum = n  on cli?Put(k) { n = n + 9 + 10 * k }  on cli?Big(k) { n = 0 } }");
const chat = (dedup: string) => gen(`type Id = opaque
contract K { key c: Id  message Hi(n: int[0..9])  protocol { initial I  I ? Hi -> I }  read N: int[0..99] }
service S { provides chat: K max 4 ${dedup} }`, "component X for S { var n: int[0..99] = 0  read N = n  on chat?Hi(k) { if n < 80 { n = n + k } } }");
const ends = (read: string) => gen(`contract C { message Begin  message End  protocol { initial I  I ? Begin -> O  O ? End -> I }${read ? "  read N: int[0..1]" : ""} }\nservice S { provides cli: C }`, `component C for S { ${read} on cli?Begin { }  on cli?End { } }`);
const strict = [await ends("read N = 0 "), await ends("")];
const chats = [await chat(""), await chat("dedup")];
const each = await gen(`type Id = opaque
contract K { key c: Id  message Hi(n: int[0..9])  protocol { initial I  I ? Hi -> I }  read N: int[0..99] }
service S { provides chat: K dedup }`, "component X for S per id: Id { var n: int[0..99] = 0  read N = n  on chat?Hi(k) { if n < 80 { n = n + k } } }");
// a VIZ peer of shop, whose message goes to its port `cli`
const peerOfShop = await gen(`contract G { message Go(n: int[0..9])  protocol { initial I  I ? Go -> I } }
contract T { message Put(n: int[0..9])  protocol { initial I  I ? Put -> I } }
service S { provides go: G dedup  requires cli: T }`, "component C for S { on go?Go(k) { send cli!Put(k) } }");

// ---------------------------------------------------------------- a server, its store and raw requests

/** a store that counts what is asked of it */
class Counted implements Store {
  readonly of = newStore();
  reads = 0; commits = 0;
  read(x: string) { this.reads++; return this.of.read(x); }
  commit(x: string, expect: number, g: number, T: Txn) { this.commits++; return this.of.commit(x, expect, g, T); }
  get look(): Store["look"] { const l = this.of.look; return l && (() => l.call(this.of)); }
  fence(g: number) { return this.of.fence(g); }
  list() { return this.of.list(); }
  outbox(x: string) { return this.of.outbox(x); }
  stop(g: number, notice: Json) { this.of.stop(g, notice); }
  stops() { return this.of.stops(); }
  stopRecord(g: number) { return this.of.stopRecord(g); }
  id() { return this.of.id(); }
}
/** one whose reads of `at` throw the next `fails` times, as a disk does; its look is its reads */
class Flaky extends Counted {
  fails = 0; fences = 0;
  constructor(override readonly of: Store, private readonly at: string) { super(); }
  override get look() { return undefined; }
  override fence(g: number) { this.fences++; return super.fence(g); }
  override read(x: string) { if (x === this.at && this.fails > 0) { this.fails--; throw new Error("EIO"); } return super.read(x); }
}
interface Answer { status: number; headers: nodeHttp.IncomingHttpHeaders; text: string; raw: Buffer; body: Record<string, unknown>; mq: Buffer }
interface Log { asked: HttpT.AuthRequest[]; said: unknown[]; breaches: string[]; notices: string[]; refused: unknown[] }
/** a VIZ peer, or one who pretends to be it */
interface Signer { store: string; key?: KeyObject; generation?: number; as?: (signed: Record<string, string>) => void }
type Ask = (method: string, target: string, headers?: Record<string, string>, body?: string, by?: Signer) => Promise<Answer>;
interface Served { s: HttpT.DurableHttp; store: Counted; log: Log; ask: Ask; sum(entity?: string, as?: string): Promise<unknown>; close(): Promise<void> }
const PAGE = "https://shop.example";
const own = generateKeyPairSync("ed25519"), peer = generateKeyPairSync("ed25519"), other = generateKeyPairSync("ed25519");
const KEYS = { key: own.privateKey, peers: { SQ: peer.publicKey, SR: other.publicKey } };
const who = (r: HttpT.AuthRequest) => r.peer !== undefined ? "A" : r.headers.authorization ?? null;

/** the signed string of a request, written from durable-op6.md 11.2 and item9-proof.md 3.11 apart from the code */
function stringOf(method: string, target: string, h: Record<string, string>, body: string): Buffer {
  const o = (n: string) => (h[n] === undefined ? "-" : `+${h[n]}`);
  return Buffer.from(["viz-request-2", method, target, h["viz-store"], h["viz-generation"], o("viz-fence"), o("viz-fence-store"), o("viz-try"), o("message-id"), o("idempotency-key"), o("conversation-key"),
    ...["viz-contract", "authorization"].filter((n) => h[n] !== undefined).map((n) => `${n}:${h[n]}`), String(Buffer.byteLength(body)), body].join("\n"), "utf8");
}
let gens = 0;
/** the internal options of the runtime of a copy (`aged`), by its http module, and what a test asks of them */
const internals = new Map<H, typeof internalOf>([[http, internalOf]]);
type Aged = { expiry: number; skew: number; capacity: number };
async function served(h: H, g: Gen, o: Options & { aged?: Record<string, Aged> } = {}, store = new Counted()): Promise<Served> {
  const log: Log = { asked: [], said: [], breaches: [], notices: [], refused: [] };
  const { authenticate: auth, aged, ...rest } = o;
  const options = {
    store, generation: ++gens, peers: {}, peerAuth: KEYS, onBreach: (_e: string, b: string[]) => { log.breaches.push(...b); }, onNotice: (t: string) => { log.notices.push(t); }, onViolation: (_e: string, v: unknown) => { log.refused.push(v); },
    onRequestError: (e: unknown) => { log.said.push(e); }, ...rest,
    ...(auth ? { authenticate(r: HttpT.AuthRequest) { log.asked.push(r); return auth.call(o as HttpT.DurableHttpOptions, r); } } : {}),
  };
  if (aged) internals.get(h)!.set(options, { aged } as never);
  const s = await h.serveDurable(g, options as never);
  const agent = new nodeHttp.Agent({ keepAlive: true });
  const ask: Ask = (method, target, headers = {}, body, by) => new Promise((resolve, reject) => {
    const hs: Record<string, string> = { ...headers, ...(by ? { "viz-store": by.store, "viz-generation": String(by.generation ?? 1), ...(by.key ? { "viz-try": randomBytes(16).toString("hex") } : {}) } : {}) };
    const signed = { ...hs };
    by?.as?.(signed);
    const mq = stringOf(method, target, signed, body ?? "");
    if (by?.key) hs["viz-signature"] = sign(null, mq, by.key).toString("base64");
    const r = nodeHttp.request(s.url + target, { method, headers: { ...hs, ...(body !== undefined ? { "content-length": String(Buffer.byteLength(body)) } : {}) }, agent }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => { const raw = Buffer.concat(parts), text = raw.toString(); let b = {}; try { b = JSON.parse(text) as object; } catch { /* no body */ } resolve({ status: res.statusCode!, headers: res.headers, text, raw, mq, body: b as Answer["body"] }); });
    });
    r.on("error", reject);
    r.end(body);
  });
  return { s, store, log, ask, sum: async (e = "e", as = "A") => (await ask("GET", `/v0/${e}/cli/Sum`, { authorization: as })).body.value, close: async () => { agent.destroy(); await s.close({ stop: false } as never); } };
}
async function withServer<T>(h: H, g: Gen, o: Parameters<typeof served>[2], f: (s: Served) => Promise<T>, store?: Counted): Promise<T> {
  const s = await served(h, g, o, store);
  try { return await f(s); } finally { await s.close(); }
}
const A = { authorization: "A" }, B = { authorization: "B" };
const SQ: Signer = { store: "SQ", key: peer.privateKey };
const replayed = (a: Answer) => a.headers["idempotent-replayed"] === "true";
const seen = (a: Answer) => `${a.status} ${a.text.slice(0, 220)}`;
const put = (n: number) => json({ n });
const unit = (...ids: [string, number][]) => json({ messages: ids.map(([id, n]) => ({ message: "Put", id, fields: { n } })) });
/** what is stored of an instance, but for what a read or a refusal may not change */
const stored = (s: Served, e = "e") => { const D = s.store.of.read(e); return json([D.state, [...D.records]]); };
const inputs = (s: Served, e = "e") => [...s.store.of.read(e).records.values()].flatMap((r) => (r.kind === "commit" && r.input ? [r.input] : []));

// ---------------------------------------------------------------- the gates

/** the order of 3.4, and what each check may touch: nothing of the store is read before `allow` said yes */
async function order(h: H) {
  let code: unknown;
  try { await (await served(h, shop, {})).close(); } catch (e) { code = (e as Error).message; }
  must(String(code).includes("give serveDurable the option authenticate"), `a program with senders starts without authenticate: ${String(code)}`);
  await withServer(h, shop, { authenticate: who, cors: { origins: [PAGE] } }, async (s) => {
    const a = await s.ask("POST", "/v0/e/cli/Put", { ...A, "message-id": "a" }, put(3));
    must(a.status === 200 && a.text === '{"outcome":"received"}' && a.headers["viz-store"] === s.s.runtime.storeId, `a message is answered ${seen(a)}`);
    const g = await s.ask("GET", "/v0/e/cli/Sum", B);
    must(g.status === 200 && g.body.value === 3 && g.body.read === "Sum" && g.body.version === s.s.runtime.read("e", "cli", "Sum", [], { sender: "A" }).version, `a read gives ${seen(g)}`);
    must(g.headers["viz-store"] === s.s.runtime.storeId && g.headers["viz-generation"] === String(s.s.runtime.g) && g.headers["cache-control"] === "no-store", "a read has not the store and the generation of the run");
    const before = stored(s);
    const bad = { "viz-contract": "0" };
    // each request fails its check and every later one
    for (const [what, status, run] of [
      ["check 1", 404, () => s.ask("POST", "/v0/e/cli/None", { origin: "https://evil.example" }, "{")],
      ["check 1, the method", 405, () => s.ask("GET", "/v0/e/cli/Put", { origin: "https://evil.example" })],
      ["check 2", 403, () => s.ask("POST", "/v0/e/cli/Put", { origin: "https://evil.example", ...bad }, "{")],
      ["check 7 (a), a store that is no peer", 403, () => s.ask("POST", "/v0/e/cli/Put", bad, "{", { store: "SX", key: peer.privateKey })],
      ["check 7 (a), a signature alone", 400, () => s.ask("POST", "/v0/e/cli/Put", { ...bad, "viz-signature": "x" }, put(1))],
      ["check 3", 400, () => s.ask("POST", "/v0/e/cli/Put", bad, put(10))],
      ["check 3 of a unit", 400, () => s.ask("POST", "/v0/e/cli", bad, unit(["u", 1], ["u", 2]))],
      ["check 3, two ids", 400, () => s.ask("POST", "/v0/e/cli/Put", { ...bad, "message-id": "a", "idempotency-key": "b" }, put(1))],
      ["check 4", 409, () => s.ask("POST", "/v0/e/cli/Put", bad, put(1))],
      ["check 5", 401, () => s.ask("POST", "/v0/e/cli/Put", { "message-id": "a" }, put(3))],
      ["check 5 of a read", 401, () => s.ask("GET", "/v0/e/cli/Sum")],
      ["check 6", 403, () => s.ask("POST", "/v0/e/cli/Big", { ...B, "message-id": "a" }, put(3))],
      ["check 6 of a unit, its last message", 403, () => s.ask("POST", "/v0/e/cli", B, json({ messages: [{ message: "Put", id: "u", fields: { n: 1 } }, { message: "Big", id: "v", fields: { n: 1 } }] }))],
    ] as const) {
      s.store.reads = s.store.commits = 0;
      const r = await run();
      must(r.status === status, `${what} gives ${seen(r)}`);
      must(s.store.reads === 0 && s.store.commits === 0, `${what} reads the store ${s.store.reads} times and commits ${s.store.commits}`);
    }
    must(stored(s) === before, "a refused request changes what is stored");
    s.store.commits = 0;
    await s.ask("GET", "/v0/e/cli/Sum", A);
    await s.ask("GET", "/v0/nobody/cli/Sum", A);
    must(s.store.commits === 0 && s.store.list().length === 1, "a read writes");
  });
  // check 6a: the key of the instance is the one on record, whatever the host's option says now; for a name with none, the option's
  const store = new Counted();
  await withServer(h, each, { instanceKey: (e: string) => `#${e}` }, async (s) => { must((await s.ask("POST", "/v0/x/chat/Hi", {}, put(1))).status === 200, "the instance is not made"); }, store);
  await withServer(h, each, { instanceKey: () => "#new" }, async (s) => {
    const of = async (e: string, k: string) => (await s.ask("GET", `/v0/${e}/chat/N`, { "conversation-key": k })).status;
    must(json([await of("x", "#x"), await of("x", "#new"), await of("y", "#new"), await of("y", "#x")]) === "[200,400,200,400]", "the key given is not compared with the instance's own");
  }, store);
}

/** who a VIZ peer is: the string that it signs, and what authenticate is given */
async function peers(h: H) {
  await withServer(h, shop, { authenticate: who, cors: { origins: [PAGE] } }, async (s) => {
    const sent = { "message-id": "m1", "idempotency-key": "m1", "user-agent": "x", "x-viz-secret": "forged" };
    // a hand-off as a VIZ peer sends it, with neither of the two headers
    const a = await s.ask("POST", "/v0/e/cli/Put", sent, put(2), SQ);
    must(a.status === 200 && a.body.outcome === "received", `a hand-off is answered ${seen(a)}`);
    const q = s.log.asked.at(-1)!;
    must(q.peer === "SQ" && q.event === "Put" && q.headers["message-id"] === "m1" && q.headers["x-viz-secret"] === undefined && q.headers["user-agent"] === undefined, `authenticate is given ${json([q.peer, q.event, Object.keys(q.headers)])}`);
    // the answer's signature, over the request's string (11.2)
    const string = http.answerString(a.status, (n) => a.headers[n] as string | undefined, a.mq, a.raw);
    must(verify(null, string, own.publicKey, Buffer.from(String(a.headers["viz-signature"]), "base64")), "the answer is not signed over the request's string");
    // a request with a contract or a credential is another request, whichever way it differs from the one signed (Lemma M)
    const contract = http.contractHash(s.s.runtime.inner.service.portByName.get("cli")!);
    const two = { ...sent, "message-id": "m2", "idempotency-key": "m2", "viz-contract": contract, authorization: "Z" };
    const only = { ...sent, "message-id": "m2", "idempotency-key": "m2" };
    for (const [what, h, as] of [
      ["both headers, signed without them", two, (g) => { delete g.authorization; delete g["viz-contract"]; }],
      ["both headers, signed without its Authorization", two, (g) => { delete g.authorization; }],
      ["both headers, signed without its Viz-Contract", two, (g) => { delete g["viz-contract"]; }],
      ["both headers, signed with another Authorization", two, (g) => { g.authorization = "A"; }],
      ["neither header, signed with an Authorization", only, (g) => { g.authorization = "Z"; }],
      ["an Authorization that is empty, signed without one", { ...only, authorization: "" }, (g) => { delete g.authorization; }],
      ["an Authorization, signed as a Viz-Contract", { ...only, authorization: contract }, (g) => { delete g.authorization; g["viz-contract"] = contract; }],
      ["a Viz-Contract, signed as an Authorization", { ...only, "viz-contract": contract }, (g) => { delete g["viz-contract"]; g.authorization = contract; }],
    ] as [string, Record<string, string>, (g: Record<string, string>) => void][]) {
      const r = await s.ask("POST", "/v0/e/cli/Put", h, put(1), { ...SQ, as });
      must(r.status === 403 && r.body.code === "runtime.peer_unauthenticated", `a request with ${what}, is answered ${seen(r)}`);
    }
    const b = await s.ask("POST", "/v0/e/cli/Put", two, put(1), SQ);
    must(b.status === 200 && s.log.asked.at(-1)!.headers.authorization === "Z", `a request with both headers is answered ${seen(b)}`);
    for (const n of ["viz-contract", "authorization"] as const) {
      const c = await s.ask("POST", "/v0/e/cli/Put", { "message-id": n, [n]: two[n] }, put(0), SQ);
      must(c.status === 200, `a request with ${n} alone is answered ${seen(c)}`);
    }
    // a unit is asked for once, with no event
    const n = s.log.asked.length, u = await s.ask("POST", "/v0/e/cli", {}, unit(["u1", 1], ["u2", 2]), SQ);
    must(u.status === 200 && u.body.outcome === "taken" && json(u.body.deliveries) === '[{"outcome":"received"},{"outcome":"received"}]', `a unit is answered ${seen(u)}`);
    must(s.log.asked.length === n + 1 && s.log.asked[n].event === "" && s.log.asked[n].peer === "SQ" && json(JSON.parse(s.log.asked[n].body.toString())) === unit(["u1", 1], ["u2", 2]), "a unit is not asked for once, with an empty event");
    must((await s.sum()) === 6, "the hand-offs did not each run once");
    // a client is no peer, and its headers are all there
    await s.ask("GET", "/v0/e/cli/Sum", { ...A, "x-more": "1" });
    must(!("peer" in s.log.asked.at(-1)!) && s.log.asked.at(-1)!.headers["x-more"] === "1", "a client's request is told as a peer's, or without its headers");
    // an answer from before the body is read has no fencing header and no signature
    for (const r of [await s.ask("POST", "/v0/e/none/Put", {}, put(1), SQ), await s.ask("POST", "/v0/e/cli/Put", { origin: "https://evil.example" }, put(1))]) must(r.headers["viz-store"] === undefined && r.headers["viz-signature"] === undefined, `an answer before the body is read has fencing headers: ${seen(r)}`);
    // a stale generation is refused, and says only that
    await s.ask("POST", "/v0/e/cli/Put", { "message-id": "g5" }, put(0), { ...SQ, generation: 5 });
    const old = await s.ask("POST", "/v0/e/cli/Put", { "message-id": "g4" }, put(0), { ...SQ, generation: 4 });
    must(old.status === 412 && old.body.outcome === "fenced", `a stale generation is answered ${seen(old)}`);
  });
  await withServer(h, shop, { authenticate: () => "A", peerAuth: "none" }, async (s) => {
    const a = await s.ask("POST", "/v0/e/cli/Put", { "message-id": "m", "x-more": "1" }, put(1), { store: "SQ" });
    must(a.status === 200 && !("peer" in s.log.asked[0]) && s.log.asked[0].headers["x-more"] === "1", "under none, a store that nothing verified is told as the peer");
  });
}

/** a fencing header with an Origin: the answer that keeps a sender's unit, for every program and mode (OI-13 (b)) */
async function pages(h: H) {
  for (const [what, g, o] of [["a program with senders", shop, { authenticate: who, cors: { origins: [PAGE] } }], ["a program of 0.1", plain, {}]] as [string, Gen, Options][]) for (const none of [false, true])
    await withServer(h, g, { ...o, ...(none ? { peerAuth: "none" as const } : {}) }, async (s) => {
      for (const origin of [PAGE, "https://evil.example"]) {
        s.store.reads = 0;
        const r = await s.ask("POST", "/v0/e/cli/Put", { origin, "message-id": "m" }, put(1), none ? { store: "SQ" } : SQ);
        must(r.status === 403 && r.body.code === "runtime.peer_unauthenticated" && s.store.reads === 0 && s.log.asked.length === 0, `${what}, ${none ? "none" : "keys"}: a fencing header from ${origin} is answered ${seen(r)}`);
        must(none || r.headers["viz-signature"] !== undefined, `${what}: the refusal is not signed, so a sender would not know it`);
      }
      must(s.log.notices.some((x) => x.includes("Origin")), `${what}: the operator is not told`);
      const ok = await s.ask("POST", "/v0/e/cli/Put", { "message-id": "m", ...(none ? A : {}) }, put(1), none ? undefined : SQ);
      must(ok.status === 200, `${what}: the same without Origin is answered ${seen(ok)}`);
      // without a fencing header: check 2 where there is one, and as before where there is none
      const page = await s.ask("POST", "/v0/e/cli/Put", { origin: "https://evil.example", "message-id": "p", ...A }, put(1));
      must(g === plain ? page.status === 200 : page.status === 403 && page.body.code === "runtime.origin_refused", `${what}: a page is answered ${seen(page)}`);
      if (g === shop) must((await s.ask("OPTIONS", "/v0/e/cli/Put", { origin: "https://evil.example", "access-control-request-method": "POST", "viz-store": "SQ" })).status === 403, "a preflight of another origin with a fencing header is answered");
    });
}

/** the ids of two callers, and an id used again */
async function callers(h: H) {
  for (const [g, auth] of [[shop, who], [open, who]] as const) await withServer(h, g, { authenticate: auth }, async (s) => {
    const post = (as: Record<string, string>, id: string, n: number, more = {}, m = "Put") => s.ask("POST", `/v0/e/cli/${m}`, { ...as, "idempotency-key": id, ...more }, put(n));
    const a = await post(A, "i", 1), b = await post(B, "i", 1), again = await post(A, "i", 1);
    must(a.status === 200 && b.status === 200 && !replayed(b) && (await s.sum()) === 2, `the second caller's id is the first's: ${seen(b)}`);
    must(replayed(again) && again.text === a.text, `a retry is answered ${seen(again)}`);
    const before = stored(s);
    for (const [what, r] of [["another content", await post(A, "i", 2)], ["another message", await post(A, "i", 1, {}, "Big")]] as const) must(r.status === 409 && r.body.code === "runtime.id_reuse" && r.body.outcome === "rejected", `an id used again with ${what} is answered ${seen(r)}`);
    must(stored(s) === before, "an id used again changes what is stored");
    // of a unit: each message has its own, and a retry of a part is a retry
    must((await s.ask("POST", "/v0/e/cli", {}, unit(["u", 1], ["v", 2]), SQ)).status === 200, "a unit is refused");
    const part = await s.ask("POST", "/v0/e/cli", {}, unit(["v", 2]), SQ), wrong = await s.ask("POST", "/v0/e/cli", {}, unit(["u", 1], ["v", 3]), SQ);
    must(part.status === 200 && replayed(part), `a part of a unit, again, is answered ${seen(part)}`);
    must(wrong.status === 409 && wrong.body.code === "runtime.id_reuse" && !wrong.text.includes("SQ"), `a unit with another content is answered ${seen(wrong)}`);
    must((await s.sum()) === 5, "an id used again runs");
    must(s.log.breaches.length === 0 && s.log.said.length === 0, `the host is told ${json(s.log.breaches)} ${String(s.log.said[0])}`);
  });
  // a store keeps the hashes for the requests of the new order alone: the records of another program are as they were
  await withServer(h, plain, {}, async (s) => {
    await s.ask("POST", "/v0/e/cli/Put", { "message-id": "i" }, put(1));
    const again = await s.ask("POST", "/v0/e/cli/Put", { "message-id": "i" }, put(2));
    must(replayed(again) && json(inputs(s)) === '[{"ids":["i"],"port":"cli"}]', `a program of 0.1 has ${json(inputs(s))} on record, and answers ${seen(again)}`);
  });
}

/** who gives as an id the text of another's pair learns nothing of the other, and is not kept from its own request */
async function apart(h: H) {
  for (const horizon of [64, 1]) await withServer(h, open, { authenticate: who, horizon }, async (s) => {
    const put1 = (as: Record<string, string>, id: string) => s.ask("POST", "/v0/e/cli/Put", { ...as, "message-id": id }, put(1));
    // (with the horizon 1 the pair of B is among the ids seen alone, with no record)
    for (const i of ["7", "8"]) must((await put1(B, i)).status === 200, "the first caller is refused");
    for (const i of ["7", "8", "9"]) {
      const text = json(["B", i]), r = await put1(A, text), n = await s.sum();
      must(r.status === 200 && !replayed(r), `the id ${text}, which is ${i === "9" ? "nobody's" : "the text of another's pair"}, is answered ${seen(r)}`);
      must((await put1(B, "9" + i)).status === 200 && (await s.sum()) === Number(n) + 1, "the other's next request does not run");
    }
    // the form of the record itself comes in no header, and in the body of a unit is refused, whether it is on record or not
    const was = stored(s), got = [];
    for (const i of ["7", "none"]) got.push((await s.ask("POST", "/v0/e/cli", A, unit(["\n" + json(["B", i]), 1]))).status, (await s.ask("POST", "/v0/e/cli", {}, unit(["x", 1], ["\n" + json(["B", i]), 1]), SQ)).status);
    must(got.join() === "400,400,400,400" && stored(s) === was, `the text on record, in a unit's body, is answered ${got.join()}`);
  });
}

/** ids taken before the host gave `authenticate`: not run again, and nothing of the first is told */
async function upgraded(h: H) {
  const store = new Counted(), post = (s: Served, as: Record<string, string>, id: string, n: number, by?: Signer) => s.ask("POST", "/v0/e/cli/Put", { ...as, "message-id": id }, put(n), by);
  const spoof = "\n" + json(["A", "spoof"]);
  await withServer(h, open, {}, async (s) => {
    must((await post(s, {}, "c", 1)).status === 200 && (await post(s, {}, "h", 2, SQ)).status === 200 && (await s.ask("POST", "/v0/e/cli", {}, unit(["u", 1], ["v", 1]), SQ)).status === 200, "the requests of before are refused");
    must((await s.ask("POST", "/v0/e/bank/Ok", { "message-id": "k" }, put(1))).status === 200, "the backend's message is refused");
    // without authenticate a retry is answered as it is today, and compared
    must(replayed(await post(s, {}, "c", 1)) && (await post(s, {}, "c", 2)).status === 409, "a retry without authenticate is not answered from its record");
  }, store);
  await withServer(h, open, { authenticate: who }, async (s) => {
    const n = await s.sum(), before = stored(s);
    for (const [what, r] of [["a client's id", await post(s, A, "c", 1)], ["with another content", await post(s, B, "c", 5)], ["a hand-off's id, from a client", await post(s, A, "h", 2)], ["one of a unit's", await post(s, A, "v", 1)], ["a hand-off's id, from another store", await post(s, {}, "h", 2, { store: "SR", key: other.privateKey })],
      ["a backend's id", await s.ask("POST", "/v0/e/bank/Ok", { ...A, "message-id": "k" }, put(1))]] as const)
      must(r.status === 409 && r.body.code === "runtime.received_before" && json(Object.keys(r.body)) === '["outcome","code","error"]' && r.body.outcome === "unknown" && !replayed(r), `${what}, received before, is answered ${seen(r)}`);
    must(stored(s) === before && (await s.sum()) === n, "an id received before runs, or changes what is stored");
    // the store that handed a unit is on its record, and its signature says who asks
    for (const r of [await post(s, {}, "h", 2, SQ), await s.ask("POST", "/v0/e/cli", {}, unit(["u", 1], ["v", 1]), SQ), await s.ask("POST", "/v0/e/cli", {}, unit(["v", 1]), SQ)]) must(r.status === 200 && replayed(r), `a unit taken before, from the store that handed it, is answered ${seen(r)}`);
    must((await s.sum()) === n && s.log.breaches.length === 0, `a unit taken before runs again: ${json(s.log.breaches)}`);
    must((await post(s, A, "new", 1)).status === 200 && (await s.sum()) === Number(n) + 1, "a new id does not run");
  }, store);
  // a sender of before chose the text of a pair as the id of a message of its unit: it is nobody's now
  const old = new Counted();
  await withServer(h, plain, {}, async (s) => { must((await s.ask("POST", "/v0/e/cli", {}, unit([spoof, 1]), SQ)).status === 200, "the id of a pair's text is refused"); }, old);
  await withServer(h, plain, { authenticate: who }, async (s) => { const r = await post(s, A, "spoof", 1); must(r.status === 409 && r.body.code === "runtime.received_before", `a request whose pair somebody took as an id is answered ${seen(r)}`); }, old);
  // past the horizon of the response index: still not run, a unit of a VIZ peer as Q10's finding
  const far = new Counted();
  await withServer(h, open, { horizon: 1 }, async (s) => { for (const i of ["a", "b"]) must((await post(s, {}, i, 1, SQ)).status === 200, "a hand-off is refused"); }, far);
  await withServer(h, open, { horizon: 1, authenticate: who }, async (s) => {
    const c = await post(s, A, "a", 1), p = await post(s, {}, "a", 1, SQ);
    must(c.status === 409 && c.body.code === "runtime.received_before", `an id seen before, whose commit left the index, is answered ${seen(c)}`);
    must(p.status === 500 && p.body.code === "runtime.recorded_not_run" && s.log.breaches.length === 1 && s.log.said.length === 0, `a unit whose commit left the index is answered ${seen(p)}, with ${json(s.log.breaches)} and ${s.log.said.length} errors`);
    must((await s.sum()) === 2, "an id past the horizon runs");
  }, far);
  // the same with the text of a pair: nobody can say whose it is, so it does not run, and the finding does not call it a retry of A's
  const gone = new Counted();
  await withServer(h, plain, { horizon: 1 }, async (s) => { for (const i of [spoof, "b"]) must((await s.ask("POST", "/v0/e/cli", {}, unit([i, 1]), SQ)).status === 200, "a hand-off is refused"); }, gone);
  await withServer(h, plain, { horizon: 1, authenticate: who }, async (s) => {
    const was = await s.sum(), r = await post(s, A, "spoof", 1), b = json(s.log.breaches);
    must(r.status === 500 && r.body.code === "runtime.recorded_not_run" && (await s.sum()) === was, `a pair's text that is only seen is answered ${seen(r)}`);
    must(s.log.breaches.length === 1 && b.includes("by its sender, or before the senders were told apart") && !b.includes("a retry of"), `a pair's text that is only seen is reported as ${b}`);
    must((await post(s, B, "spoof", 1)).status === 200, "the same id of another sender does not run");
  }, gone);
}

/** a start that does not name the callers of a store whose ids are by caller (3.13, Lemma N) */
async function unnamed(h: H) {
  const post = (s: Served, id: string | undefined, as: Record<string, string> = {}, e = "e") => s.ask("POST", `/v0/${e}/cli/Put`, { ...as, ...(id !== undefined ? { "message-id": id } : {}) }, put(1));
  const has = (s: Counted, e: string) => (s.of.read(e).state!.payload as { callers?: unknown }).callers;
  /** the error of a start without authenticate, or null; what it ran, if anything, is closed */
  const start = async (store: Counted, o: Options = {}, g = open, v = h): Promise<{ code?: string; coded?: { values: unknown }; message: string } | null> => { try { await (await served(v, g, o, store)).close(); return null; } catch (e) { return e as never; } };
  const refused = async (store: Counted, entity: string, instances: number, what: string) => { const e = await start(store); must(e?.code === "runtime.callers_unnamed" && json(e.coded?.values) === json({ entity, instances }), `${what}: the start gives ${e ? `${e.message} ${json(e.coded?.values)}` : "no error"}`); };
  const store = new Counted();
  await withServer(h, open, { authenticate: who }, async (s) => {
    must((await post(s, undefined, A)).status === 200 && has(store, "e") === undefined, "a request without an id marks its instance");
    for (const [id, as, e] of [["c", A, "e"], [undefined, A, "e"], ["c", B, "f"]] as const) must((await post(s, id, as, e)).status === 200 && has(store, e) === true, `after ${id ?? "a request without an id"} on ${e}, its instance is not marked`);
    const before = json([stored(s), stored(s, "f")]);
    store.commits = 0;
    await refused(store, "e", 2, "beside the run that serves");
    must(json([stored(s), stored(s, "f")]) === before && store.commits === 0, "a start refused writes to the store");
    must((await post(s, "d", A)).status === 200, "a start refused stops the run that serves");
    // a look that throws is made again, and what the start is refused by is one look, whole
    for (const fails of [1, 2]) {
      const sore = new Flaky(store.of, "f"), was = json([stored(s), stored(s, "f")]);
      sore.fails = fails;
      await refused(sore, "e", 2, `with a look that throws ${fails} times`);
      must(sore.fences === 0 && json([stored(s), stored(s, "f")]) === was && (await post(s, `l${fails}`, A)).status === 200 && !s.s.runtime.isStopped, `a start refused, whose look threw ${fails} times, ends the run that serves`);
    }
    // and three times at most: then the look after the fence finds them, and counts them all
    const down = new Flaky(store.of, "f");
    down.fails = 3;
    await refused(down, "e", 2, "with three looks that throw");
    must(down.fences === 1 && down.fails === 0, `a start whose look throws makes ${3 - down.fails} looks, and ${down.fences} fences`);
  }, store);
  // a commit between the look and the fence
  const race = new (class extends Counted {
    fenced = false;
    override get look() { return undefined; } // (its look is its `read`)
    override fence(g: number) { this.fenced = true; return super.fence(g); }
    override read(x: string) { const D = super.read(x); if (this.fenced || !D.state) return D; const { callers: _, ...payload } = D.state.payload as Record<string, never>; return { ...D, state: { ...D.state, payload } }; }
  })();
  race.fenced = true;
  await withServer(h, open, { authenticate: who }, async (s) => { await post(s, "c", A); }, race);
  race.fenced = false; race.commits = 0;
  await refused(race, "e", 1, "with an instance marked before the fence alone");
  must(race.fenced && race.commits === 0, "the start did not reach its fence, or wrote after it");
  // (its stop record is written, so that a later run waits for nothing of it)
  const last = race.stops();
  must(last.stopped.includes(last.fenced.at(-1)!), `a start refused after its fence leaves no stop record: ${json(last)}`);
  // the option goes on, says so at each start, and leaves the mark; it is nothing to a host that names its callers
  for (const n of [1, 2]) await withServer(h, open, { unnamedCallers: true }, async (s) => {
    const told = s.log.notices.filter((x) => x.includes("by caller"));
    must(told.length === 1 && told[0].includes("2 instances") && told[0].includes("'e'"), `with unnamedCallers the host is told ${json(s.log.notices)}`);
    const was = Number(await s.sum());
    must((await post(s, "c")).status === 409 && (await s.sum()) === was, `a retry at the start ${n} with unnamedCallers is taken, or runs`);
  }, store);
  await refused(store, "e", 2, "after a start with the option");
  for (const o of [{ authenticate: who }, { authenticate: who, unnamedCallers: true }]) await withServer(h, open, o, async (s) => { must(replayed(await post(s, "d", A)) && !s.log.notices.some((x) => x.includes("by caller")), `a start that names its callers says ${json(s.log.notices)}`); }, store);
  must((await start(new Counted(), { unnamedCallers: "yes" as never }))?.message.includes("unnamedCallers") === true, "an option that is no boolean is taken");
  // a host that never names its callers, with a client's id that is the text of a pair
  const plainly = new Counted();
  await withServer(h, open, {}, async (s) => { must((await post(s, json(["A", "c"]))).status === 200 && has(plainly, "e") === undefined, "a client marks an instance by its id"); }, plainly);
  must(await start(plainly) === null, "a store whose host never named its callers is refused");
  // a store of a host's that is read only once it is fenced, and has no look: the look after the fence decides
  const late = new (class extends Counted {
    begun = false;
    override get look() { return undefined; }
    override fence(g: number) { this.begun = true; return super.fence(g); }
    override list() { if (!this.begun) throw new Error("fence it first"); return super.list(); }
  })();
  for (const [o, code] of [[{}, null], [{ authenticate: who }, null], [{}, "runtime.callers_unnamed"]] as const) {
    late.begun = false;
    const e = await start(late, o);
    must((e?.code ?? e?.message ?? null) === code, `a start on a store that is read only once it is fenced gives ${e?.message}`);
    if (o.authenticate) await withServer(h, open, o, async (s) => { must((await post(s, "c", A)).status === 200, "a message is refused on such a store"); }, late);
  }
  // VIZ's engine on files, opened by each start
  const dir = fs.mkdtempSync(path.join(tmp, "engine-"));
  let engines = 0;
  const opened = async (o: Options): Promise<string | undefined> => {
    const e = new Engine(new RealFS(dir), { nonce: `e${++engines}` });
    try { await withServer(h, open, o, async (s) => { must((await post(s, `c${engines}`, A)).status === 200, "a message is refused on the engine"); }, e as unknown as Counted); return undefined; } catch (x) { if (x instanceof Fails) throw x; return (x as { code?: string }).code ?? String(x); } finally { try { (e as Partial<Store> & { close?(): void }).close?.(); } catch { /* closed */ } }
  };
  const starts = [];
  for (const o of [{}, { authenticate: who }, {}, { unnamedCallers: true }, { authenticate: who }]) starts.push(await opened(o));
  must(json(starts) === json([null, null, "runtime.callers_unnamed", null, null]), `the starts on the engine give ${json(starts)}`);
  // beside a run that serves: the refused start changes no file, and the run goes on
  const serving = new Engine(new RealFS(dir), { nonce: "serving" });
  try { await withServer(h, open, { authenticate: who }, async (s) => {
    // (a name deleted while the run holds its file open is still listed on Windows, and cannot be read: a temporary one)
    const files = () => json(fs.readdirSync(dir).filter((n) => !n.startsWith("tmp-")).sort().map((n) => [n, fs.readFileSync(path.join(dir, n)).toString("base64")])), was = files();
    must(await opened({}) === "runtime.callers_unnamed" && files() === was, "a start refused on the engine beside a run that serves writes to its directory");
    must((await post(s, "after", A)).status === 200 && !s.s.runtime.isStopped, "a start refused on the engine ends the run that serves");
  }, serving as unknown as Counted); } finally { serving.close(); }
  // a version before writes to one instance, and then to the other (Lemma N)
  const old = (await beforeOf()) ?? h;
  if (old !== h) {
    await withServer(old, open, {}, async (s) => { must((await post(s, "o")).status === 200, "the version before does not go on with the store"); }, store);
    must(has(store, "e") === undefined && has(store, "f") === true, "the version before keeps the mark");
    await refused(store, "f", 1, "after the version before");
    await withServer(old, open, {}, async (s) => { await post(s, "o", {}, "f"); }, store);
    must(await start(store) === null, "a store with no mark left is refused");
  }
}

/** the faults of the host, and a run that is over */
async function faults(h: H) {
  let down = true;
  const no = () => new Error("secret of the host");
  // (one that never answers is waited for 10 s, here 30 ms)
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((f: () => void, ms?: number, ...a: unknown[]) => real(f, ms === 10_000 ? 30 : ms, ...a)) as never;
  try { for (const fails of [() => { throw no(); }, () => Promise.reject(no()), () => new Promise(() => {})]) await withServer(h, shop, { authenticate: (r) => { if (down) return fails() as never; return who(r); } }, async (s) => {
    down = true;
    const soon = async (a: Promise<Answer>, what: string) => { let t: ReturnType<typeof real>; const r = await Promise.race([a, new Promise<null>((f) => { t = real(() => { f(null); }, NEVER); })]); clearTimeout(t!); if (!r) { a.catch(() => { /* cut by the close */ }); throw new Fails(`${what} has no answer in 15 s from a host whose authenticate gives none`); } return r; };
    const c = await soon(s.ask("POST", "/v0/e/cli/Put", { ...A, "message-id": "c" }, put(1)), "a client"), p = await soon(s.ask("POST", "/v0/e/cli/Put", { "message-id": "p" }, put(1), SQ), "a VIZ peer");
    must(c.status === 500 && p.status === 503 && p.headers["retry-after"] === "1" && p.headers["viz-signature"] !== undefined && !(c.text + p.text).includes("secret"), `a host that cannot say who sends gives a client ${seen(c)} and a VIZ peer ${seen(p)}`);
    must(s.log.said.length === 2 && s.store.reads === 0, `the host is told ${s.log.said.length} errors, and the store is read ${s.store.reads} times`);
    down = false;
    must((await s.ask("POST", "/v0/e/cli/Put", { "message-id": "p" }, put(1), SQ)).status === 200, "the hand-off, again, is refused");
  }); } finally { globalThis.setTimeout = real; }
  // a sender outside the port's type: the breach, once, and the same two answers
  await withServer(h, shop, { authenticate: () => "C" }, async (s) => {
    const c = await s.ask("POST", "/v0/e/cli/Put", { "message-id": "c" }, put(1)), p = await s.ask("POST", "/v0/e/cli/Put", { "message-id": "p" }, put(1), SQ);
    must(c.status === 500 && p.status === 503 && s.log.breaches.length === 2 && s.log.said.length === 0, `a sender outside its type gives ${c.status}, ${p.status}, ${s.log.breaches.length} breaches and ${s.log.said.length} errors`);
  });
  // a start of a generation below the store's is refused by its fence, and the run that serves goes on
  const above = new Counted();
  await withServer(h, shop, { authenticate: who }, async (s) => {
    must((await s.ask("POST", "/v0/e/cli/Put", { ...A, "message-id": "c" }, put(1))).status === 200, "a message is refused");
    let why = "";
    try { await (await served(h, shop, { authenticate: who, generation: 1 } as Options, above)).close(); } catch (e) { why = (e as Error).message; }
    must(why.includes("fenced"), `a start of a lower generation gives ${why || "no error"}`);
    must((await s.ask("POST", "/v0/e/cli/Put", { ...A, "message-id": "d" }, put(1))).status === 200 && above.list().length === 1, "a start of a lower generation ends the run that serves");
  }, above);
  // the run fenced while the host was asked: no answer, and nothing taken
  const store = new Counted();
  let go!: (s: string) => void;
  await withServer(h, shop, { authenticate: () => new Promise((r) => { go = r; }) }, async (s) => {
    const first = Promise.race([s.ask("POST", "/v0/e/cli/Put", { "message-id": "c" }, put(1)).then(seen, () => "closed"), new Promise((r) => { setTimeout(() => r("nothing in 15 s"), NEVER).unref(); })]);
    while (!go) await new Promise((r) => setTimeout(r, 5));
    store.fence(1000 + gens); s.s.runtime.stop();
    go("A");
    must((await first) === "closed" && store.list().length === 0, `a run that is over answers ${await first}`);
  }, store);
}

/** a store with the hashes, or with ids by caller, in a version that knows neither, and in this one after it (3.11, 8) */
async function versions(h: H) {
  const before = (await beforeOf()) ?? h, cors = { cors: { origins: [PAGE] } }, post = (s: Served, id: string, n: number, as = {}) => s.ask("POST", "/v0/e/cli/Put", { ...as, "message-id": id }, put(n));
  const n = (s: Served) => (s.s.runtime.payload("e") as { inst?: { state: { v: { n?: unknown } } } } | null)?.inst?.state.v.n;
  const store = new Counted();
  await withServer(h, plain, cors, async (s) => { await post(s, "a", 1); must(inputs(s)[0].content?.length === 1, "the record has no hash"); }, store);
  await withServer(before, plain, {}, async (s) => { must(replayed(await post(s, "a", 1)) && replayed(await post(s, "a", 2)) && (await post(s, "b", 2)).status === 200 && n(s) === 3, "the version before does not go on with the store"); must(inputs(s).some((i) => i.content === undefined), "the version before writes the field"); }, store);
  await withServer(h, plain, cors, async (s) => { must((await post(s, "a", 2)).status === 409 && replayed(await post(s, "b", 9)) && n(s) === 3, "this version does not go on with the store of the version before"); }, store);
  // an id under a caller: the version before does not find it, and runs its retry (its code is what it is: the changelog says so); this one runs none after it
  const named = new Counted();
  await withServer(h, plain, { authenticate: who }, async (s) => { for (const i of ["i", "j"]) must((await post(s, i, 1, A)).status === 200, "a message is refused"); }, named);
  await withServer(before, plain, {}, async (s) => { const r = await post(s, "i", 1); if (before !== h) must(r.status === 200 && !replayed(r) && n(s) === 3, `the version before, which takes a retry of an id under a caller for a new one, answers ${seen(r)}`); }, named);
  if (before !== h) for (const o of [{}, { authenticate: who }]) await withServer(h, plain, o, async (s) => {
    const i = await post(s, "i", 1, A), j = await post(s, "j", 1, A);
    must(replayed(i) && (o.authenticate ? replayed(j) : j.status === 409) && n(s) === 3, `after the version before, the two ids are answered ${seen(i)} and ${seen(j)}`);
  }, named);
}
let beforeOf: () => Promise<H | undefined> = async () => undefined;

/** a VIZ peer whose message goes to a program with senders: taken once, and kept while the host cannot say who it is */
async function handOff(h: H) {
  const lost: unknown[] = [];
  let down = 2;
  const at = new Counted(), sender = new Counted();
  const to = await served(h, shop, { peerAuth: { key: own.privateKey, peers: { [sender.id()]: peer.publicKey } }, authenticate: (r) => { if (down-- > 0) throw new Error("down"); return r.peer === sender.id() ? "A" : null; } }, at);
  try {
    const from = await served(h, peerOfShop, { peers: { cli: to.s.url }, peerAuth: { key: peer.privateKey, peers: { [at.id()]: own.publicKey } }, attempts: 1, retryDelay: 5, onLost: (_e: string, m: unknown) => { lost.push(m); } } as never, sender);
    try {
      must((await from.ask("POST", "/v0/e/go/Go", { "message-id": "g" }, put(4))).status === 200, "the sender refuses its message");
      for (let i = 0; i < 400 && inputs(to).length === 0; i++) await new Promise((r) => setTimeout(r, 10));
      must(json(to.s.runtime.read("e", "cli", "Sum", [], { sender: "A" }).value) === "4" && lost.length === 0, `the hand-off is not taken, or lost: ${lost.length}, ${to.log.asked.length} asked`);
      // taken once, and settled at the sender: it is not handed again
      const unsettled = () => sender.outbox("e").filter((e) => e.status === "unsettled").length;
      for (let i = 0; i < 400 && unsettled(); i++) await new Promise((r) => setTimeout(r, 10));
      must(unsettled() === 0 && to.log.asked.length === 3 && inputs(to).length === 1, `a unit taken is handed again: ${to.log.asked.length} hand-offs, 2 of them while the host was down, and ${unsettled()} in flight`);
      must(to.log.asked.every((r) => r.peer === sender.id() && r.headers.authorization === undefined), "the hand-off is not known by its signature");
    } finally { await from.close(); }
  } finally { await to.close(); }
}

/** a store as a later version uses it: its commits give a payload the member `needs`, and it reads one with it when it `knows` the names */
class Later extends Counted {
  needs: unknown = undefined; knows = true;
  /** the same store, for a version that knows no such name */
  static old(s: Later): Later { const o = new Later(); Object.assign(o, { of: s.of, knows: false }); return o; }
  private known(D: Snapshot): Snapshot { if (!this.knows || !D.state) return D; const { needs: _, ...payload } = D.state.payload as Record<string, Json>; return { ...D, state: { ...D.state, payload } }; }
  override read(x: string) { return this.known(super.read(x)); }
  override get look(): Store["look"] { const l = super.look; return l && (() => { const at = l(); return { id: () => at.id(), list: () => at.list(), read: (x) => this.known(at.read(x)) }; }); }
  override commit(x: string, expect: number, g: number, T: Txn) { return super.commit(x, expect, g, this.needs === undefined ? T : { ...T, state: { ...T.state, payload: { ...(T.state.payload as object), needs: this.needs } as Json } }); }
}
/** item9-proof.md 3.14: a payload that names a member this version does not know */
async function needs(h: H) {
  const go = (s: Served, id: string, e = "e", n = 4) => s.ask("POST", `/v0/${encodeURIComponent(e)}/go/Go`, { "message-id": id }, put(n));
  const hit = (s: Served, id: string, n = 1, e = "e") => s.ask("POST", `/v0/${e}/cli/Put`, { ...A, "message-id": id }, put(n));
  type Refusal = { code?: string; coded?: { values: unknown }; message: string } | null;
  const start = async (store: Counted, g: Gen, o: Options = {}): Promise<Refusal> => { try { await (await served(h, g, o, store)).close(); return null; } catch (e) { return e as never; } };
  /** all that the store holds, its fences too */
  const whole = (s: Counted, ...xs: string[]) => json([xs.map((x) => { const D = s.of.read(x); return [D.state, [...D.records]]; }), s.of.stops()]);
  const unsettled = (s: Counted, e = "e") => s.of.read(e).records.size && s.of.outbox(e).filter((x) => x.status === "unsettled").length;
  const until = async (f: () => unknown) => { for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); };
  const refused = async (store: Later, g: Gen, want: unknown, what: string, o: Options = {}, entity = "e"): Promise<string> => {
    const e = await start(store, g, o);
    must(e?.code === "runtime.stored_needs" && json(e.coded?.values) === json({ entity, needs: want }), `${what}: the start gives ${e ? `${e.message.slice(0, 300)} ${json(e.coded?.values)?.slice(0, 200)}` : "no error"}`);
    return e!.message;
  };

  // two instances with a payload of a later version, one with a unit in flight to the other
  const at = new Later(), from = new Later();
  at.needs = from.needs = ["limits"];
  let port = 0;
  await withServer(h, open, { authenticate: who }, async (s) => {
    port = Number(new URL(s.s.url).port);
    must((await hit(s, "r")).status === 200, "a later version does not take a message");
    // beside the run that serves: every start is refused before its fence, and nothing changes
    for (const [what, o] of [["without authenticate", {}], ["with authenticate", { authenticate: who }], ["with unnamedCallers", { unnamedCallers: true }]] as [string, Options][]) {
      const was = whole(at, "e"), old = Later.old(at);
      await refused(old, open, ["limits"], what, o);
      must(whole(at, "e") === was && old.commits === 0, `${what}, a start refused changes the store`);
    }
    must((await hit(s, "s")).status === 200 && !s.s.runtime.isStopped, "a start refused ends the run that serves");
  }, at);
  // beside an instance that needs nothing, before it and after it; also when the look throws once
  const two = new Later();
  await withServer(h, open, { authenticate: who }, async (s) => {
    must((await hit(s, "r")).status === 200, "a message is refused");
    two.needs = ["limits"];
    must((await hit(s, "r", 1, "b")).status === 200, "a later version does not take a message");
    two.needs = undefined;
    must((await hit(s, "r", 1, "a")).status === 200 && json([...two.list()].sort()) === '["a","b","e"]', "a message is refused");
    for (const fails of [0, 1]) {
      const was = whole(two, "a", "b", "e"), old = new Flaky(two.of, "b");
      old.fails = fails;
      const e = await start(old, open);
      must(e?.code === "runtime.stored_needs" && json(e.coded?.values) === '{"entity":"b","needs":["limits"]}', `beside instances that need nothing: the start gives ${e?.message ?? "no error"}`);
      must(whole(two, "a", "b", "e") === was && old.fences === 0 && old.commits === 0, `beside instances that need nothing, a start refused${fails ? ", whose look threw once," : ""} changes the store`);
    }
    must((await hit(s, "s")).status === 200 && !s.s.runtime.isStopped, "beside instances that need nothing, a start refused ends the run that serves");
  }, two);
  const lost: unknown[] = [], to = { peers: { cli: `http://127.0.0.1:${port}` }, peerAuth: "none", attempts: 1, retryDelay: 5, onLost: (_e: string, m: unknown) => { lost.push(m); } } as Options;
  await withServer(h, peerOfShop, to, async (s) => {
    must((await go(s, "g")).status === 200, "the sender refuses its message");
    const was = whole(at, "e");
    await refused(Later.old(at), open, ["limits"], "with a unit on its way");
    await new Promise((r) => setTimeout(r, 50));
    must(whole(at, "e") === was && unsettled(from) === 1 && !lost.length, `a unit for an instance that is refused is lost: ${unsettled(from)} in flight, ${lost.length} lost`);
  }, from);
  const mine = whole(from, "e");
  await refused(Later.old(from), peerOfShop, ["limits"], "with a unit in its outbox", to);
  must(whole(from, "e") === mine, "a start refused changes the outbox");
  // the version that knows the name again: the unit is handed and taken, once
  await withServer(h, open, { authenticate: () => "A", peerAuth: "none", port } as Options, async (s) => {
    await withServer(h, peerOfShop, to, async () => { await until(() => unsettled(from) === 0); }, from);
    must(unsettled(from) === 0 && !lost.length && await s.sum() === 6, `the unit is not taken once by the version that knows the name: the sum is ${json(await s.sum())}, ${unsettled(from)} in flight`);
  }, at);

  // a store with no look that is read only once it is fenced: refused after the fence, with nothing written but the stop record
  const late = new (class extends Later {
    begun = false;
    override get look() { return undefined; }
    override fence(g: number) { this.begun = true; return super.fence(g); }
    override list() { if (!this.begun) throw new Error("fence it first"); return super.list(); }
  })();
  Object.assign(late, { of: from.of, knows: false });
  const kept = () => { const D = from.of.read("e"); return json([D.state, [...D.records]]); }, held = kept();
  await refused(late, peerOfShop, ["limits"], "after its fence", to);
  const ends = late.stops();
  must(kept() === held && late.commits === 0, "a start refused after its fence changes the instance");
  must(ends.stopped.includes(ends.fenced.at(-1)!), `a start refused after its fence leaves no stop record: ${json(ends)}`);

  // what `needs` may be, and what the host is told of it
  const one = async (needs: unknown, entity = "e"): Promise<Later> => { const s = new Later(); s.needs = needs; await withServer(h, peerOfShop, to, async (r) => { must((await go(r, "g", entity)).status === 200, "a message is refused"); }, s); return Later.old(s); };
  for (const [is, want] of [[["constructor", "inst"], ["constructor"]], [["a", "callers", "b", "a"], ["a", "b"]],
    // (a field that is no member of the payload is named by its path: no part of it is taken for the member of that name)
    [["outbox.fence", "commit.lost", "mon.limits", "inst", "fence"], ["outbox.fence", "commit.lost", "mon.limits"]], [["fence."], ["fence."]], [[".fence"], [".fence"]], [null, null], ["callers", null], [["callers", 1], null], [{ callers: true }, null], [[["inst"]], null], [true, null]] as [unknown, unknown][]) {
    const said = await refused(await one(is), peerOfShop, want, `needs ${json(is)}`);
    must(want ? said.includes('"' + (want as string[])[0] + '"') : said.includes("no list of names"), `needs ${json(is)}: ${said}`);
  }
  const odd = "a\u0007\u009b\u2028\u202eb\n", said = await refused(await one([odd], odd), peerOfShop, [odd], "with control characters", {}, odd);
  must(!/[\p{C}\p{Zl}\p{Zp}]/u.test(said) && said.includes("\\u0007\\u009b\\u2028\\u202eb\\n"), `a control character is not escaped: ${json(said)}`);
  const many = Array.from({ length: 1000 }, (_, k) => `${k}`.repeat(300)), long = await refused(await one(many), peerOfShop, many, "with many names");
  must(long.length < 2000 && long.includes("1000"), `the message has ${long.length} characters`);
  for (const is of [[], ["callers"], ["inst", "index", "breaches", "lost"]]) {
    const s = await one(is);
    await withServer(h, peerOfShop, to, async (r) => {
      must((await go(r, "g")).headers["idempotent-replayed"] === "true" && (await go(r, "h")).status === 200, `needs ${json(is)}, all of them known, is not served`);
      must(!("needs" in (s.of.read("e").state!.payload as object)), "this version writes the member");
    }, s);
  }

  // a record that is no payload at all is the check's to find: it quarantines its instance, and the others are served
  const broken = new (class extends Counted {
    broken = false;
    override read(x: string) { const D = super.read(x); return this.broken && x === "e" && D.state ? { ...D, state: { ...D.state, c: "none.1", payload: null as Json } } : D; }
    override get look() { return undefined; }
  })();
  await withServer(h, open, {}, async (s) => { for (const e of ["e", "f"]) must((await s.ask("POST", `/v0/${e}/cli/Put`, {}, put(1))).status === 200, "a message is refused"); }, broken);
  broken.broken = true;
  await withServer(h, open, {}, async (s) => { must(s.s.runtime.quarantined("e") && !s.s.runtime.quarantined("f") && (await s.ask("POST", "/v0/f/cli/Put", {}, put(1))).status === 200, "a record that is no payload stops the service of the others"); }, broken).catch((e) => { if (e instanceof Fails) throw e; must(false, `a record that is no payload stops the start: ${String(e)}`); });

  // a later version fences this one while it serves: the run is over, and does not speak of the payload
  const both = new Later();
  await withServer(h, open, { authenticate: who }, async (s) => {
    must((await hit(s, "a")).status === 200, "a message is refused");
    const next = new Later(), other = another(both.of);
    Object.assign(next, { of: other, needs: ["limits"] });
    await withServer(h, open, { authenticate: who }, async (t) => { must((await hit(t, "b")).status === 200, "the later version does not serve"); }, next);
    const codes = [() => s.s.runtime.payload("e"), () => s.s.runtime.snapshot("e")].map((f) => { try { f(); return null; } catch (e) { return (e as { code?: string }).code; } });
    // (on the reference store the two runs read one store; on VIZ's engine a fenced run has the index of its own time, whose payload needs nothing)
    must(json(codes) === (other === both.of ? '["runtime.stored_needs","runtime.stored_needs"]' : "[null,null]"), `the state of a payload that needs more is given, or its own is not: ${json(codes)}`);
    must(other === both.of || !("needs" in (both.of.read("e").state!.payload as object)) && "needs" in (other.read("e").state!.payload as object), "on the engine the fenced run reads the later one's index");
    const r = await hit(s, "c").then(seen, () => "closed");
    must(r === "closed" && s.s.runtime.isStopped && !s.log.said.length, `a run fenced by a later version answers ${r}, and says ${json(s.log.said.map(String))}`);
  }, Object.assign(both, { knows: false }));
  // and one whose hand-off is answered after that: what it reads for the answer, before any check, says no more than that it is over
  const mail = new Later();
  let asked: nodeHttp.ServerResponse | null = null;
  const receiver = nodeHttp.createServer((q, r) => { q.resume(); asked = r; });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  try {
    await withServer(h, peerOfShop, { ...to, peers: { cli: `http://127.0.0.1:${(receiver.address() as { port: number }).port}` } }, async (s) => {
      must((await go(s, "a")).status === 200, "a message is refused");
      await until(() => asked);
      const next = new Later(), other = another(mail.of);
      Object.assign(next, { of: other, needs: ["limits"] });
      await withServer(h, peerOfShop, to, async (t) => { must((await go(t, "b")).status === 200, "the later version does not serve"); }, next);
      const said: string[] = [], console_ = console.error;
      console.error = (...x) => { said.push(x.map(String).join(" ")); };
      try {
        asked!.writeHead(503, { "viz-store": "SR", "viz-generation": "1", "retry-after": "60" }); asked!.end('{"outcome":"deferred"}');
        // (on VIZ's engine the run reads its own index, finds nothing to do for the answer, and learns that it is over at its next check)
        await until(() => s.s.runtime.isStopped || said.length || other !== mail.of);
        await new Promise((r) => setTimeout(r, 30));
        if (other !== mail.of) must(await go(s, "c").then(seen, () => "closed") === "closed", "a run fenced by a later version, on the engine, answers its next message");
      } finally { console.error = console_; }
      must(s.s.runtime.isStopped && ![...said, ...s.log.notices].some((x) => x.includes("does not know")), `an answer read beside a payload of a later version ${s.s.runtime.isStopped ? "ends the run" : "does not end the run"}, and says ${json([...said, ...s.log.notices])}`);
    }, Object.assign(mail, { knows: false }));
  } finally { receiver.closeAllConnections(); receiver.close(); }
}

/** The work of this process till now, in ms: what a cost is measured in, since a machine that stands still does no work */
const worked = () => { const { user, system } = process.cpuUsage(); return (user + system) / 1000; };
/** Lemma W: the checks of a unit cost its size (its step is the runtime's, and costs more: 6.13) */
async function bounded(h: H) {
  await withServer(h, open, { authenticate: who }, async (s) => {
    const big = unit(...Array.from({ length: 6000 }, (_, i) => [`id${i}`, 0] as [string, number]));
    const t = worked();
    const a = await s.ask("POST", "/v0/e/cli", {}, big.replace('"n":0', '"n":10'), SQ);
    const ms = Math.round(worked() - t);
    must(a.status === 400 && ms < 2000 && s.store.reads === 0, `a unit of 6000 messages, the first of another form, is answered ${seen(a)} for ${ms} ms of work`);
  });
  // a unit that passes every check of its body, refused by the next: a cost of the square takes many times as long
  await withServer(h, open, { authenticate: who, maxBody: 2 ** 23 }, async (s) => {
    const t = worked(), b = await s.ask("POST", "/v0/e/cli", { "viz-contract": "0" }, unit(...Array.from({ length: 20_000 }, (_, i) => [`id${i}`, 0] as [string, number])), SQ);
    const ms = Math.round(worked() - t);
    must(b.status === 409 && b.body.code === "runtime.contract_mismatch" && ms < 2500, `a unit of 20000 messages, well formed, is answered ${seen(b)} for ${ms} ms of work`);
  });
}

/** a peer URL with a user and a password: Node adds an Authorization from it, and what the sender signs is what it sends (Lemma M) */
async function credentials(h: H) {
  for (const [what, g, none] of [["a program of 0.1", plain, false], ["a program with senders", shop, false], ["a program with senders, none", shop, true]] as const) {
    const at = new Counted(), sender = new Counted(), auths: unknown[] = [], sees = new Set<unknown>();
    const to = await served(h, g, { ...(none ? { peerAuth: "none" as const } : { peerAuth: { key: own.privateKey, peers: { [sender.id()]: peer.publicKey } } }), ...(g === shop ? { authenticate: (r: HttpT.AuthRequest) => { auths.push(r.headers.authorization); return "A"; } } : {}) }, at);
    to.s.server.on("request", (r: nodeHttp.IncomingMessage) => { sees.add(r.headers.authorization); });
    try {
      const from = await served(h, peerOfShop, { peers: { cli: to.s.url.replace("http://", "http://us%40er:s%3Aecret@") }, peerAuth: none ? "none" : { key: peer.privateKey, peers: { [at.id()]: own.publicKey } }, attempts: 1, retryDelay: 5 } as never, sender);
      try {
        for (const id of ["g1", "g2"]) await from.ask("POST", "/v0/e/go/Go", { "message-id": id }, put(3));
        for (let i = 0; i < 200 && inputs(to).length < 2; i++) await new Promise((r) => setTimeout(r, 10));
        const basic = `Basic ${Buffer.from("us@er:s:ecret").toString("base64")}`;
        must(inputs(to).length === 2, `${what}: of two units to a peer URL with credentials, ${inputs(to).length} are taken: ${json(to.log.notices.filter((x) => x.includes("refused")))}`);
        must(json([...sees]) === json([basic]) && auths.every((x) => x === basic), `${what}: the receiver sees ${json([...sees])}, and authenticate ${json(auths)}`);
        must(![...from.log.notices, ...to.log.notices].some((x) => x.includes("ecret") || x.includes(basic)), `${what}: a notice has the password`);
      } finally { await from.close(); }
    } finally { await to.close(); }
  }
}

/** a store that a later run fences right after the next commit is applied, as when the run ends there: its caller gets no answer */
class Cut extends Counted {
  cut = 0;
  override commit(...a: Parameters<Store["commit"]>) { const r = super.commit(...a); if (!this.cut) return r; this.cut = 0; super.fence(++gens); return "fenced"; }
}
/** the host gives `authenticate`, stops giving it, and gives it again (3.11, 7; Lemma S): what each start took runs once, whoever asks after it */
async function withdrawn(h: H) {
  const post = (s: Served, id: string, as: Record<string, string> = {}, n = 1, by?: Signer) => s.ask("POST", "/v0/e/cli/Put", { ...as, "message-id": id }, put(n), by);
  const SR: Signer = { store: "SR", key: other.privateKey };
  const sumOf = (s: Served) => (s.s.runtime.payload("e") as { inst?: { state: { v: { n?: unknown } } } } | null)?.inst?.state.v.n ?? 0;
  const before409 = (r: Answer, what: string) => must(r.status === 409 && r.body.code === "runtime.received_before" && json(Object.keys(r.body)) === '["outcome","code","error"]' && !replayed(r), `${what} is answered ${seen(r)}`);
  for (const g of [open, plain]) {
    const store = new Cut(), whats = ["never given", "given", "withdrawn", "given again"];
    for (let now = 0; now < 4; now++) {
      const names = now % 2 === 1;
      await withServer(h, g, names ? { authenticate: who } : { unnamedCallers: true }, async (s) => {
        const total = now ? sumOf(s) : 0;
        for (let was = 0; was < now; was++) {
          const what = `(${g === open ? "a read" : "0.1"}) taken when ${whats[was]}, asked when ${whats[now]}`;
          for (const [r, u] of [[await post(s, `h${was}`, {}, 1, SQ), "a hand-off"], [await s.ask("POST", "/v0/e/cli", {}, unit([`u${was}`, 1], [`v${was}`, 1]), SQ), "a unit"], [await s.ask("POST", "/v0/e/cli", {}, unit([`v${was}`, 1]), SQ), "a part of a unit"]] as const)
            must(r.status === 200 && replayed(r) && r.text.includes("received"), `${u} ${what} is answered ${seen(r)}`);
          const c = await post(s, `c${was}`, A);
          if (was % 2 === now % 2) must(c.status === 200 && replayed(c), `a client's id ${what} is answered ${seen(c)}`); else before409(c, `a client's id ${what}`);
          if (was % 2 !== now % 2) {
            before409(await post(s, `h${was}`, {}, 1, SR), `another store's id ${what}`);
            before409(await post(s, `c${was}`, B, 5), `a client's id with another content ${what}`);
            before409(await s.ask("POST", "/v0/e/cli", A, unit([`c${was}`, 1])), `a client's id in a unit ${what}`);
          }
          if (names || was % 2 === 1) { const r = await post(s, `h${was}`, {}, 7, SQ); if (g === open || was % 2 === 1) must(r.status === 409 && r.body.code === "runtime.id_reuse", `a hand-off with another content ${what} is answered ${seen(r)}`); }
        }
        if (now === 2) {
          // the text of a caller's id, in the body of a unit: nobody's to give
          const r = await s.ask("POST", "/v0/e/cli", {}, unit(["\n" + json(["A", "c1"]), 1]));
          if (g === open) must(r.status === 400, `the text of a caller's id is answered ${seen(r)}`); else before409(r, "the text of a caller's id");
        }
        must(sumOf(s) === total, `a retry when ${whats[now]} runs: ${sumOf(s)}, ${total} before`);
        must(s.log.breaches.length === 0 && s.log.said.length === 0, `the host is told ${json(s.log.breaches)} ${String(s.log.said[0])}`);
        const told = s.log.notices.filter((x) => x.includes("reported once in this run") && x.includes("runtime.received_before")).length;
        must(told === (now === 2 ? 1 : 0), `when ${whats[now]}, the operator is told ${told} times that a retry was refused`);
      }, store);
      // what is taken under this configuration, each by a run that ends right after the commit
      for (const f of [(s: Served) => post(s, `c${now}`, A), (s: Served) => post(s, `h${now}`, {}, 1, SQ), (s: Served) => s.ask("POST", "/v0/e/cli", {}, unit([`u${now}`, 1], [`v${now}`, 1]), SQ)])
        await withServer(h, g, names ? { authenticate: who } : { unnamedCallers: true }, async (s) => { store.cut = 1; must(await f(s).then(() => false, () => true) && store.cut === 0, `a request when ${whats[now]} is answered by a run that is over`); }, store);
    }
    const s = await served(h, g, { authenticate: who }, store);
    try { must(sumOf(s) === 16, `sixteen messages of four starts give ${sumOf(s)}`); } finally { await s.close(); }
  }
  // a hand-off that was rejected is on record as one that was received (L0-F16): its store, which asks again after the host
  // changed, gets the same outcome, and is not refused; the component's state would take the message by then
  for (const g of strict) for (const first of [true, false]) {
    const kept = new Counted(), host = (names: boolean) => (names ? { authenticate: who } : { unnamedCallers: true });
    const all = (s: Served) => [["a hand-off", () => s.ask("POST", "/v0/e/cli/End", { "message-id": "h" }, "{}", SQ)], ["a unit", () => s.ask("POST", "/v0/e/cli", {}, json({ messages: [{ message: "End", id: "u" }, { message: "End", id: "v" }] }), SQ)]] as const;
    await withServer(h, g, host(first), async (s) => {
      for (const [what, ask] of all(s)) { const a = await ask(); must(a.status === 200 && !replayed(a) && a.text.includes("rejected"), `${what} that the state rejects is answered ${seen(a)}`); }
      must((await s.ask("POST", "/v0/e/cli/Begin", { "message-id": "b" }, "{}", SQ)).status === 200, "Begin is refused");
    }, kept);
    await withServer(h, g, host(!first), async (s) => {
      for (const [what, ask] of all(s)) { const a = await ask(); must(a.status === 200 && replayed(a) && a.text.includes("rejected") && !a.text.includes("received"), `${what} rejected when the host ${first ? "gave" : "did not give"} \`authenticate\`, asked again after that changed, is answered ${seen(a)}`); }
    }, kept);
  }
  // an id that is only among the ids seen, and one on a port that the component requires
  const far = new Counted();
  await withServer(h, open, { horizon: 1, authenticate: who }, async (s) => { for (const i of ["a", "b"]) must((await post(s, i, {}, 1, SQ)).status === 200, "a hand-off is refused"); must((await s.ask("POST", "/v0/e/bank/Ok", { ...A, "message-id": "k" }, put(1))).status === 200, "the backend's message is refused"); }, far);
  await withServer(h, open, { horizon: 1, unnamedCallers: true }, async (s) => {
    before409(await post(s, "a"), "an id seen under a caller, whose commit left the index,");
    before409(await s.ask("POST", "/v0/e/bank/Ok", { "message-id": "k" }, put(1)), "a backend's id under a caller");
    const p = await post(s, "a", {}, 1, SQ);
    must(p.status === 500 && p.body.code === "runtime.recorded_not_run" && s.log.breaches.length === 1, `a unit whose commit left the index is answered ${seen(p)}, with ${json(s.log.breaches)}`);
    must(sumOf(s) === 3 && (await post(s, "new")).status === 200 && sumOf(s) === 4, "an id past the horizon runs, or a new one does not");
  }, far);
  // ids that hold what the text on record is made of
  const odd = new Counted(), ids = ['x,', ',"m', '"', '","', "\\", 'm"]', "\u00e9"];
  await withServer(h, open, { authenticate: who }, async (s) => { for (const i of ids) must((await s.ask("POST", "/v0/e/cli", {}, unit([i, 1]), SQ)).status === 200, "a unit is refused"); }, odd);
  await withServer(h, open, { unnamedCallers: true }, async (s) => {
    for (const i of ids) { const r = await s.ask("POST", "/v0/e/cli", {}, unit([i, 1]), SQ); must(r.status === 200 && replayed(r), `the id ${i} is answered ${seen(r)}`); }
    for (const i of ["m", ",", "x"]) { const r = await s.ask("POST", "/v0/e/cli", {}, unit([i, 0]), SQ); must(r.status === 200 && !replayed(r), `the id ${i}, which is part of another, is answered ${seen(r)}`); }
  }, odd);
}

/** an id used again for another request, wherever it is on record: nothing runs, is discarded, or is reported (3.11, 8) */
async function reuse(h: H) {
  const again = (r: Answer, what: string) => must(r.status === 409 && r.body.code === "runtime.id_reuse" && r.body.outcome === "rejected" && !replayed(r), `an id used again ${what} is answered ${seen(r)}`);
  for (const auth of [who, undefined]) await withServer(h, open, auth ? { authenticate: auth } : {}, async (s) => {
    const ok = (id: string, n: number) => s.ask("POST", "/v0/e/bank/Ok", { ...A, "message-id": id }, put(n));
    must((await ok("m", 1)).status === 200 && (await s.ask("POST", "/v0/e/cli/Put", { ...A, "message-id": "p" }, put(1))).status === 200, "a new id is refused");
    const before = stored(s);
    again(await ok("m", 5), "on a port that the component requires");
    again(await s.ask("POST", "/v0/e/bank", A, json({ messages: [{ message: "Ok", id: "m", fields: { n: 5 } }] })), "there, as a unit,");
    again(await s.ask("POST", "/v0/e/cli", A, unit(["p", 5], ["q", 5])), "beside a new one");
    again(await s.ask("POST", "/v0/e/cli", A, unit(["q", 5], ["p", 5])), "after a new one");
    must(stored(s) === before && s.log.breaches.length === 0, `an id used again changes what is stored, or is a breach: ${json(s.log.breaches)}`);
    const copy = await ok("m", 1);
    must(copy.status === 200 && copy.body.outcome === "discarded" && (await s.sum()) === 2, `a copy of a backend's message is answered ${seen(copy)}`);
    must((await s.ask("POST", "/v0/e/cli/Put", { ...A, "message-id": "q" }, put(3))).status === 200, "the id beside a refused one is not new");
  });
  for (const g of chats) await withServer(h, g, { authenticate: who }, async (s) => {
    const hi = (k: string, id: string, n: number, as = A) => s.ask("POST", "/v0/e/chat/Hi", { ...as, "message-id": id, "conversation-key": k }, put(n));
    must((await hi("#a", "m", 1)).status === 200, "a new id is refused");
    const before = stored(s);
    again(await hi("#b", "m", 5), "in another conversation, with another content,"); again(await hi("#b", "m", 1), "in another conversation");
    must(stored(s) === before && s.log.breaches.length === 0, `an id used again in another conversation changes what is stored, or is a breach: ${json(s.log.breaches)}`);
    must(replayed(await hi("#a", "m", 1)) && (await hi("#b", "m", 1, B)).status === 200, "a retry, or the id of another caller, is refused");
  });
}

/** an id received before, in another conversation, on a port with `dedup` and one without (3.11, 7) */
async function elsewhere(h: H) {
  for (const g of chats) for (const horizon of [64, 1]) {
    const store = new Counted(), hi = (s: Served, k: string, id: string, as: Record<string, string> = {}) => s.ask("POST", "/v0/e/chat/Hi", { ...as, "message-id": id, "conversation-key": k }, put(1));
    await withServer(h, g, { horizon }, async (s) => { for (const [k, i] of [["#a", "m"], ["#a", "x"], ["#c", "y"]]) must((await hi(s, k, i)).status === 200, "a new id is refused"); }, store);
    await withServer(h, g, { horizon, authenticate: who }, async (s) => { for (const k of ["#a", "#b"]) { const r = await hi(s, k, "m", A); must(r.status === 409 && r.body.code === "runtime.received_before", `an id received before in #a, now in ${k}, is answered ${seen(r)}`); } must((await hi(s, "#a", "n", A)).status === 200 && (await hi(s, "#c", "z", A)).status === 200, "a new id is refused"); }, store);
    await withServer(h, g, { horizon, unnamedCallers: true }, async (s) => { for (const k of ["#a", "#b"]) { const r = await hi(s, k, "n"); must(r.status === 409 && r.body.code === "runtime.received_before", `an id received under a caller in #a, now in ${k}, is answered ${seen(r)}`); } }, store);
  }
}

/** what a caller is told of the runtime's own errors in the order of item 9, and what the host is (3.9, 3; 3.11, 1) */
async function answers(h: H) {
  const at = "/v0/e/cli/Put", mid = (id: string, as: Record<string, string> = A) => ({ ...as, "message-id": id });
  // retention by age: a unit over the capacity, and a deferral with its wait, for each shape of a request
  await withServer(h, open, { authenticate: who, aged: { cli: { expiry: 60_000, skew: 5_000, capacity: 1 } } }, async (s) => {
    const over = await s.ask("POST", "/v0/e/cli", {}, unit(["u1", 1], ["u2", 1]), SQ);
    must(over.status === 422 && over.body.outcome === "refused" && over.body.code === "runtime.unit_over_capacity", `a unit over the capacity is answered ${seen(over)}`);
    must((await s.ask("POST", at, mid("a"), put(1))).status === 200, "the first message is refused");
    for (const [what, r] of [["a message", await s.ask("POST", at, mid("b"), put(1))], ["a hand-off", await s.ask("POST", at, mid("c", {}), put(1), SQ)], ["a unit", await s.ask("POST", "/v0/e/cli", {}, unit(["d", 1]), SQ)]] as const)
      must(r.status === 503 && r.body.outcome !== "received" && Number(r.body.retry_in) > 50_000 && Math.abs(Number(r.headers["retry-after"]) - Number(r.body.retry_in) / 1000) <= 1, `${what} deferred by retention is answered ${seen(r)}, Retry-After ${String(r.headers["retry-after"])}`);
    must(s.log.said.length === 0, `a deferral is told as an error: ${String(s.log.said[0])}`);
  });
  // a store breach: a constant, and the host's own error of its report
  const store = new Counted();
  await withServer(h, open, { authenticate: who, onStoreBreach: () => { throw new Error("the pager is down"); } } as never, async (s) => {
    must((await s.ask("POST", at, mid("a"), put(1))).status === 200, "a message is refused");
    const read = store.read.bind(store);
    store.read = (x) => { const D = read(x); return D.state ? { ...D, state: { ...D.state, v: D.state.v + 7 } } : D; };
    for (const n of [1, 2]) { const r = await s.ask("POST", at, mid("b"), put(1)); must(r.status === 500 && json(r.body) === '{"outcome":"error","error":"the instance is quarantined after a store breach"}', `a request ${n} on an instance with a store breach is answered ${seen(r)}`); }
    must(s.log.said.length === 3 && s.log.said.filter((e) => String(e).includes("the pager is down")).length === 1, `the host is told ${s.log.said.map(String).join("; ")}`);
  }, store);
  // a finding whose report throws: the refusal, and the host's error beside it
  await withServer(h, open, { authenticate: who, horizon: 1, onBreach: () => { throw new Error("the breach sink is down"); } } as never, async (s) => {
    for (const i of ["a", "b"]) await s.ask("POST", at, mid(i), put(1));
    const r = await s.ask("POST", at, mid("a"), put(1));
    must(r.status === 500 && json(r.body) === '{"outcome":"error","code":"runtime.recorded_not_run","error":"the id is on record, and no answer to this request is"}', `a finding is answered ${seen(r)}`);
    must(s.log.said.length === 1 && String(s.log.said[0]).includes("the breach sink is down"), `beside a refusal the host is told ${s.log.said.map(String).join("; ") || "nothing"}`);
  });
  // a refused step (a violation), with no onViolation
  await withServer(h, tight, { authenticate: who, onViolation: undefined }, async (s) => {
    must((await s.ask("POST", at, mid("u"), put(9))).status === 200, "a message is refused");
    const r = await s.ask("POST", at, mid("v"), put(9));
    must(r.status === 500 && r.body.outcome === "violation" && s.log.said.length === 1, `a violation is answered ${seen(r)}, and the host is told ${s.log.said.map(String).join("; ") || "nothing"}`);
  });
  // a run that a later one fenced meanwhile: no answer; and the host's own error is told all the same (3.9 of durable-proof.md)
  for (const throws of [false, true]) {
    const at2 = new Counted();
    await withServer(h, open, { authenticate: who, onBreach: () => { at2.fence(++gens); throw new Error("the breach sink is down"); } } as never, async (s) => {
      // (a copy of a backend's message is answered, then told to onBreach, during which the run ends)
      if (!throws) at2.fence(++gens); else must((await s.ask("POST", "/v0/e/bank/Ok", mid("x"), put(1))).status === 200, "the backend's message is refused");
      const r = await Promise.race([s.ask("POST", throws ? "/v0/e/bank/Ok" : at, mid("x"), put(1)).then(seen, () => "closed"), new Promise((f) => { setTimeout(() => f("nothing in 15 s"), NEVER).unref(); })]);
      must(s.s.runtime.isStopped && (throws || r === "closed"), `a run fenced meanwhile answers ${String(r)}`);
      must(s.log.said.length === (throws ? 1 : 0) && (!throws || (/^HookError: onBreach threw the breach sink is down on a breach of 'e': a copy of /.test(String(s.log.said[0])) && String((s.log.said[0] as Error).cause) === "Error: the breach sink is down")), `a run fenced meanwhile tells the host ${json(s.log.said.map(String))}`);
    }, at2);
  }
  // the same with an error that no hook threw: the clock's, as the adapter arms the timer of the step, which is taken; the run ends in it
  const at3 = new Counted(), commit = at3.commit.bind(at3);
  let ends = false;
  at3.commit = (x, expect, g, T) => { const r = commit(x, expect, g, T); ends = x === "e" && at3.commits === 1; return r; };
  await withServer(h, armed, { authenticate: who, clock: () => { if (ends) { ends = false; at3.fence(++gens); throw new Error("the clock is down"); } return 1000; } } as never, async (s) => {
    const r = await Promise.race([s.ask("POST", at, mid("x"), put(1)).then(seen, () => "closed"), new Promise((f) => { setTimeout(() => f("nothing in 15 s"), NEVER).unref(); })]);
    must(s.s.runtime.isStopped && r !== "nothing in 15 s", `a run fenced as a timer is armed answers ${String(r)}`);
    must(json(s.log.said.map(String)) === '["Error: the clock is down"]', `a run fenced as a timer is armed tells the host ${json(s.log.said.map(String))}`);
  }, at3);
}

type Gate = "reuse" | "elsewhere" | "answers" | "credentials" | "withdrawn" | "order" | "peers" | "pages" | "callers" | "apart" | "upgraded" | "faults" | "versions" | "handOff" | "bounded" | "unnamed" | "needs";
const SAYS: Record<Gate, string> = {
  reuse: "an id used again for another request is refused on every port, in every conversation and beside other ids, with no breach",
  elsewhere: "an id received before does not run in another conversation, with `dedup` or without",
  answers: "the runtime's own errors have their answers, and what came with one is told to the host",
  credentials: "a peer URL with a user and a password: the string signed has the Authorization that is sent",
  withdrawn: "what is taken before the host gives `authenticate`, while it does, after it stops and when it gives it again runs once, with a crash between",
  order: "PO14: the first check that fails answers, and none before `allow` reads the store; a read writes nothing; the instance's key is the one on record",
  peers: "a VIZ peer is known by its signature: the string that it signs, and what authenticate is given",
  unnamed: "a start that does not name the callers of a store whose ids are by caller is refused before it changes anything, unless the host says to go on",
  needs: "a payload that names a member this version does not know is refused at the start with a run that serves going on, its messages kept, and is never rewritten",
  pages: "a fencing header with an Origin is refused as not taken yet, in every program and mode",
  callers: "each caller has its own ids, and an id used again for another request does not run",
  apart: "the text of another caller's pair, given as an id, is one more id: nothing of the other is told, and nobody is refused for it",
  upgraded: "an id received before the callers were told apart does not run again, and tells nothing but to the store that handed it",
  faults: "a host that cannot say who sends loses no unit, and a run that is over answers nothing",
  versions: "a store with the hashes is read by a version that knows none, and by this one after it; after its second run of an id under a caller there is no third",
  handOff: "a VIZ peer's message is taken once by a program with senders",
  bounded: "Lemma W: the checks of a unit cost its size",
};
const GATES: Record<Gate, (h: H) => Promise<void>> = { reuse, elsewhere, answers, credentials, withdrawn, order, peers, pages, callers, apart, upgraded, faults, versions, handOff, bounded, unnamed, needs };

// ---------------------------------------------------------------- the mutations

const F = "runtime/http-frontend.ts" as const, HTTP = "runtime/http.ts" as const, DUR = "runtime/durable/index.ts" as const, W = "runtime/wire.ts" as const;
type Mutant = Mutation & { gate: Gate | "none" | "before" };
const WRITES = '...(inp.content ? { content: inp.content } : {})';
const MUTANTS: Mutant[] = [
  // a version before the ids by caller, for `versions` and `unnamed`: this one, but that it writes, reads and compares neither the hashes, the pairs nor the mark (the version
  // before refuses a program with a read, so on `open` nothing of its own could be played)
  { gate: "before", name: "a version that knows none of the optional members", file: DUR, from: `, ${WRITES} }`, to: " }", also: [["if (inp?.content) this.used(x, D, P, inp);", ""], ["if (had && inp.callers && !had.content) throw", "if (false as boolean) throw"], [", ...(o.before ? { before: o.before } : {}) });", " });"],
    [", ...(P.callers || o.callers ? { callers: true } : {})", ""], ["      if (marked(D)) byCaller.push(x);\n", ""], ["if (marked(D)) named.push(x);", ""]] },
  { gate: "none", name: "none", file: F, from: "const AUTH_WAIT = 10_000;", to: "const AUTH_WAIT = 10_000; // the control" },
  { gate: "order", name: "the signature is looked at after the body", file: F, from: "      const peer = wire?.peer(raw);\n      if (wire && !peer) return;\n", to: "      if (wire) { try { JSON.parse(raw.toString() || \"{}\"); } catch { answer(400, {}); return; } }\n      const peer = wire?.peer(raw);\n      if (wire && !peer) return;\n" },
  { gate: "order", name: "two ids of one request are taken", file: F, from: "if (id !== undefined && idem !== undefined && id !== idem) throw", to: "if (false) throw" },
  { gate: "order", name: "a unit's equal ids are taken", file: W, from: "if (new Set(msgs.map((m) => m.id)).size !== msgs.length) throw", to: "if (false) throw" },
  { gate: "order", name: "allow is asked for a unit's first message alone", file: F, from: "new Set(msgs.map((x) => x.msg))", to: "[msgs[0].msg]" },
  { gate: "order", name: "a unit's form is not checked before who sends it", file: W, from: "const values = checked(fields, fields.map((f) => o[f.name]));", to: "const values = fields.map((f) => o[f.name]) as Value[];", also: [["if (new Set(msgs.map((m) => m.id)).size !== msgs.length) throw", "if (false) throw"]] },
  { gate: "order", name: "a read says the store of serveHttp", file: F, from: "wire ? {} : { \"viz-store\"", to: "false ? {} : { \"viz-store\"" },
  { gate: "order", name: "the instance's key is the option's, not the record's", file: DUR, from: "this.payloadOf(D).inst?.state.ik ?? this.inner.ownConversation(x, port)", to: "(void D, this.inner.ownConversation(x, port))" },
  { gate: "peers", name: "the string holds neither header", file: HTTP, from: "...more, String(body.length)]", to: "String(body.length)]" },
  { gate: "peers", name: "the string leaves the credential out", file: HTTP, from: "const SIGNED_MORE = [\"viz-contract\", \"authorization\"];", to: "const SIGNED_MORE = [\"viz-contract\"];" },
  { gate: "peers", name: "the string does not say which header a line is", file: HTTP, from: "[`${n}:${v}`]", to: "[`:${v}`]" },
  { gate: "peers", name: "an empty header is as an absent one", file: HTTP, from: "return v === undefined ? [] : [", to: "return !v ? [] : [" },
  { gate: "peers", name: "a header of the two always has a line", file: HTTP, from: "return v === undefined ? [] : [`${n}:${v}`];", to: "return [`${n}:${v ?? \"\"}`];" },
  { gate: "peers", name: "authenticate is given the headers that nobody signed", file: HTTP, from: "headers: Object.fromEntries(Object.entries(req.headers).filter(([k]) => SIGNED.includes(k)))", to: "headers: req.headers" },
  { gate: "peers", name: "authenticate is not told the peer", file: F, from: "...(peer?.store !== undefined ? { peer: peer.store } : {})", to: "" },
  { gate: "peers", name: "a store that nothing verified is told as the peer", file: HTTP, from: "if (sender.from === undefined || auth.mode !== \"keys\") return { sender, headers: req.headers };", to: "if (sender.from === undefined || auth.mode !== \"keys\") return { sender, headers: req.headers, ...(sender.from !== undefined ? { store: sender.from } : {}) };" },
  { gate: "peers", name: "a stale generation is a fault", file: HTTP, from: "    if (isA(e, StaleGeneration)) return { status: 412,", to: "    if (isA(e, StaleGeneration)) return { status: 500," },
  { gate: "pages", name: "a page may send fencing headers", file: HTTP, from: "} else if (req.headers.origin !== undefined) {", to: "} else if (false) {" },
  { gate: "pages", name: "a page with fencing headers is refused under keys alone", file: HTTP, from: "} else if (req.headers.origin !== undefined) {", to: "} else if (req.headers.origin !== undefined && auth.mode !== \"none\") {" },
  { gate: "pages", name: "check 2 answers a hand-off", file: F, from: "&& !(wire?.fenced && !preflight)) {", to: ") {" },
  { gate: "pages", name: "a preflight with a fencing header passes check 2", file: F, from: "&& !(wire?.fenced && !preflight)) {", to: "&& !wire?.fenced) {" },
  { gate: "callers", name: "the callers share their ids", file: HTTP, from: "const ids = by ? bare.map(", to: "const ids = false ? bare.map(", also: [["([...by, id])", "([...by!, id])"]] },
  { gate: "callers", name: "an id used again is answered with the first's", file: DUR, from: "if (inp?.content) this.used(x, D, P, inp);", to: "" },
  { gate: "callers", name: "the hash leaves the message out", file: HTTP, from: "contentOf(runtime.inner, port, by ?? null, m)", to: "JSON.stringify([by ?? null, m.values])" },
  { gate: "callers", name: "a unit's hashes are compared by their place", file: DUR, from: "mine.get(id) === had.content![k])", to: "inp.content![k] === had.content![k])" },
  { gate: "callers", name: "an id used again is a fault", file: HTTP, from: "    if (isA(e, IdReuse)) return", to: "    if (false) return" },
  { gate: "apart", name: "the pair on record is a text that a caller can give", file: HTTP, from: "`\\n${JSON.stringify([...by, id])}`", to: "JSON.stringify([...by, id])" },
  { gate: "apart", name: "an id in the form of a pair is taken", file: F, from: "if (msgs.some((x) => x.id?.startsWith(\"\\n\"))) throw", to: "if (false) throw" },
  { gate: "upgraded", name: "an id received before runs", file: HTTP, from: "const k = named ? at.get(text) :", to: "const k = named ? undefined :" },
  { gate: "upgraded", name: "an id received before is looked for in the index alone", file: DUR, from: "if (inp?.before && !fromIndex && !found) {", to: "if (false as boolean && inp?.before) {" },
  { gate: "upgraded", name: "the first response is given to whoever asks", file: DUR, from: "inp.from === undefined ? undefined : all.find((e) => of(e)?.input?.from === inp.from), r", to: "all[0] as IndexEntry | undefined, r" },
  { gate: "upgraded", name: "the first response is given to every store", file: DUR, from: "all.find((e) => of(e)?.input?.from === inp.from), r", to: "all.find((e) => of(e)?.input?.from !== undefined), r" },
  { gate: "upgraded", name: "a unit's own store is refused", file: DUR, from: "    if (!own || !a ||", to: "    if (true as boolean || !own || !a ||" },
  { gate: "upgraded", name: "a pair's text that is only seen runs", file: DUR, from: "else if (!ag && inp.ids.some((_id, k) => this.seenOn(P, inp, k)) && (", to: "else if (!ag && !inp.callers && inp.ids.some((_id, k) => this.seenOn(P, inp, k)) && (" },
  { gate: "upgraded", name: "a pair's text that is only seen is called a retry", file: DUR, from: "\"horizon\", inp.callers\n", to: "\"horizon\", false\n" },
  { gate: "upgraded", name: "an id that is a pair's text is the pair's", file: DUR, from: "    if (had && inp.callers && !had.content) throw", to: "    if (false as boolean) throw" },
  { gate: "versions", name: "a retry without authenticate is refused", file: HTTP, from: "...(named && bare.length ? { callers: true } : {})", to: "...(bare.length ? { callers: true } : {})" },
  { gate: "versions", name: "a record without a hash is another request's", file: DUR, from: "      if (!had?.content) continue;", to: "      if (!had) continue;", also: [["mine.get(id) === had.content![k])", "mine.get(id) === had.content?.[k])"]] },
  { gate: "upgraded", name: "a unit past the horizon is refused as a client's", file: DUR, from: "if (was.size && inp.from === undefined) throw", to: "if (was.size) throw" },
  { gate: "faults", name: "a host that never answers is a 500 to a VIZ peer", file: F, from: "(e: unknown) => { still(() => { unknown(e); }); }", to: "(e: unknown) => { still(() => { if (String(e).includes(\"gave no answer\")) answer(500, {}); else unknown(e); }); }" },
  { gate: "faults", name: "a host that never answers is waited for ever", file: F, from: "setTimeout(() => no(new Error(`authenticate gave no answer in ${AUTH_WAIT} ms`)), AUTH_WAIT)", to: "setTimeout(() => {}, AUTH_WAIT)" },
  { gate: "faults", name: "a host that cannot say is a 500 to a VIZ peer", file: F, from: "= fenced ? [503,", to: "= false ? [503," },
  { gate: "faults", name: "a sender outside its type is a 500 to a VIZ peer", file: F, from: "fault(e, \"the sender could not be established\", false, unsaid);", to: "fault(e, \"the sender could not be established\", false);" },
  { gate: "faults", name: "a breach of a sender is taken for an id on record", file: HTTP, from: "if (runtime.recordedNotRun(e, entity)) return", to: "if (isA(e, StepError)) return" },
  { gate: "faults", name: "a run that is over keeps the connection", file: F, from: "else if (wire) req.socket.destroy(); };", to: "};" },
  { gate: "handOff", name: "a unit is lost when the host cannot say", file: F, from: "= fenced ? [503,", to: "= false ? [503," },
  { gate: "handOff", name: "the sender signs another string", file: HTTP, from: "const head = [\"viz-request-2\",", to: "const head = [\"viz-request-3\" + String(Math.random())," },
  { gate: "reuse", name: "an id used again is looked for in its conversation alone", file: DUR, from: "const same = canonical(e.conv) === canonical(inp.conv);", to: "const same = true; if (canonical(e.conv) !== canonical(inp.conv)) continue;" },
  { gate: "reuse", name: "the same content in another conversation is a copy", file: DUR, from: "!(same && mine.get(id)", to: "!((same || true) && mine.get(id)" },
  { gate: "reuse", name: "an id used again on a port that the component requires is its step's to discard", file: DUR, from: "if (inp?.content) this.used(", to: "if (inp?.content && inp.retry) this.used(" },
  { gate: "reuse", name: "an id used again beside a new one is a finding", file: DUR, from: "if (inp?.content) this.used(", to: "if (inp?.content && inp.ids.length === 1) this.used(" },
  { gate: "elsewhere", name: "an id received before is looked for in its conversation alone", file: DUR, from: "...entriesOf(P.index, port).flatMap((e) => e.ids)]);", to: "]);", also: [["(P.inst?.seen[pi] ?? []).map(([s]) => s), ...(own(P.mon.seen, port) ?? [])", "(P.inst?.seen[pi] ?? []).map(([s]) => s)"]] },
  { gate: "elsewhere", name: "an id received before on a port without dedup is new once its record is gone", file: DUR, from: "(P.inst?.seen[pi] ?? []).map(([s]) => s), ...(own(P.mon.seen, port) ?? [])", to: "(P.inst?.seen[pi] ?? []).map(([s]) => s)" },
  { gate: "answers", name: "a unit over the capacity is a fault", file: HTTP, from: "    if (isA(e, OverCapacity)) return { status: 422,", to: "    if (false) return { status: 422," },
  { gate: "answers", name: "a deferral of a message does not say its wait", file: F, from: "...(d.reason === \"retention\" ? { retry_in: d.retryIn } : {}), ", to: "" },
  { gate: "answers", name: "a deferral of a unit does not say its wait", file: HTTP, from: "outcome: a.outcome, ...(late?.reason === \"retention\" ? { retry_in: late.retryIn } : {}),", to: "outcome: a.outcome," },
  { gate: "answers", name: "a deferral has no Retry-After", file: HTTP, from: "({ ...(d ? retryAfterOf(d) : {}),", to: "({" },
  { gate: "answers", name: "a store breach is a fault like another", file: HTTP, from: "    if (runtime.isOwn(cause, entity) && (isA(cause, StoreBreach) || isA(cause, Quarantined))) return { status: 500,", to: "    if (false) return { status: 500," },
  { gate: "answers", name: "a request on an instance quarantined before is a fault like another", file: HTTP, from: "(isA(cause, StoreBreach) || isA(cause, Quarantined))) return", to: "isA(cause, StoreBreach)) return" },
  { gate: "answers", name: "the error of the report of a store breach is told to nobody", file: HTTP, from: "|| heldBy(cause, \"hookFailed\") === true };", to: "};" },
  { gate: "answers", name: "the errors that came with a refusal are told to nobody", file: F, from: "if (k ? !(over && isA(x, RunStopped)) : !over && r.own) report(x);", to: "if (!k && !over && r.own) report(x);" },
  { gate: "answers", name: "the errors that came with the end of the run are told to nobody", file: F, from: "if (k ? !(over && isA(x, RunStopped)) : !over && r.own) report(x);", to: "if (!over && (k || r.own)) report(x);" },
  { gate: "answers", name: "the end of the run is told as an error", file: F, from: "if (k ? !(over && isA(x, RunStopped)) : !over && r.own) report(x);", to: "if (k || over || r.own) report(x);" },
  { gate: "answers", name: "a refused step is told to nobody", file: F, from: "          if (d.violation && !told(d.violation)) report(refused(d.violation));\n", to: "" },
  { gate: "answers", name: "a run that ended is a fault", file: HTTP, from: "    if (isA(e, RunStopped)) return \"stopped\";\n", to: "" },
  { gate: "faults", name: "a host whose promise is rejected is a 500 to a VIZ peer", file: F, from: "(e: unknown) => { still(() => { unknown(e); }); }).catch(safe(", to: "(e: unknown) => { still(() => { failed(e, \"the sender could not be established\"); }); }).catch(safe(" },
  { gate: "handOff", name: "a unit that is taken is told as not taken", file: HTTP, from: "fresh = !replayed;\n          ack(status,", to: "fresh = !replayed;\n          ack(replayed ? status : 503," },
  // (four times over: once takes about as long as the gate allows, on a fast machine)
  { gate: "bounded", name: "a unit's messages are compared with each other", file: W, from: "  return msgs;\n}", to: "  let z = 0; for (let k = 0; k < 4; k++) for (const a of msgs) for (const b of msgs) if (a.id + b.id === \"q\") z++;\n  return z ? [] : msgs;\n}" },
  { gate: "credentials", name: "the string signed is of the headers given to Node", file: HTTP, from: "requestString(req.method, req.path, headerOf(req.getHeaders()), bytes)", to: "requestString(req.method, req.path, headerOf(headers), bytes)" },
  { gate: "credentials", name: "the credentials are not sent", file: HTTP, from: "      if (auth.key) headers[\"viz-try\"] = newTry();\n", to: "      if (auth.key) headers[\"viz-try\"] = newTry();\n      url.username = url.password = \"\";\n" },
  { gate: "withdrawn", name: "an id under a caller is a new one", file: HTTP, from: ": text.startsWith(\"\\n\") ? at.get(", to: ": false ? at.get(" },
  { gate: "withdrawn", name: "a program of 0.1 takes a client's id under a caller for a new one", file: HTTP, from: "...sender, ...beforeOf(runtime.inner, port, [{ msg, values, ...(id !== undefined ? { id } : {}) }], false),", to: "...sender," },
  { gate: "withdrawn", name: "a program of 0.1 takes a hand-off's id under a caller for a new one", file: HTTP, from: "...sender, ...beforeOf(runtime.inner, port, [{ msg, values, id }], false),", to: "...sender," },
  { gate: "withdrawn", name: "a program of 0.1 takes a unit's ids under a caller for new ones", file: HTTP, from: "...sender, ...beforeOf(runtime.inner, port, msgs, false),", to: "...sender," },
  { gate: "withdrawn", name: "a message that was rejected is not on record for the store that handed it", file: DUR, from: "if (!own || !a || !(inp.callers", to: "if (!own || !a || !taken(a) || !(inp.callers" },
  { gate: "withdrawn", name: "the first response is given to every store", file: DUR, from: "all.find((e) => of(e)?.input?.from === inp.from), r", to: "all.find((e) => of(e)?.input?.from !== undefined), r" },
  { gate: "withdrawn", name: "an id under a caller is looked for in the index alone", file: DUR, from: "if (inp?.before && !fromIndex && !found) {", to: "if (false as boolean && inp?.before) {" },
  { gate: "withdrawn", name: "another content of a hand-off is told as received", file: DUR, from: "kept !== was.content()) throw", to: "false as boolean) throw" },
  { gate: "withdrawn", name: "the text of a caller's id gives its record", file: DUR, from: "    if (had?.content && !inp.content && inp.before && inp.ids", to: "    if (false as boolean && inp.ids" },
  { gate: "withdrawn", name: "the operator is not told that a retry was refused", file: HTTP, from: "  let toldOfRetry = named;", to: "  let toldOfRetry = true;" },
  { gate: "withdrawn", name: "the operator is told at each retry", file: HTTP, from: "    toldOfRetry = true;\n", to: "" },
  { gate: "withdrawn", name: "an id that ends with a comma is not found", file: HTTP, from: "text.lastIndexOf(\",\\\"\", text.length - 4)", to: "text.lastIndexOf(\",\\\"\")" },
  { gate: "withdrawn", name: "an id that ends as another is that one", file: HTTP, from: "at.get(text.slice(text.lastIndexOf(\",\\\"\", text.length - 4) + 1, -1))", to: "[...at].find(([q]) => text.endsWith(`${q.slice(1)}]`))?.[1]" },
  { gate: "unnamed", name: "a start is refused after its fence alone", file: DUR, from: "if (marked(D)) named.push(x);", to: "" },
  { gate: "unnamed", name: "a store that is read only once it is fenced starts no run", file: DUR, from: "} catch { /* another look, or the one after the fence */ }", to: "} finally { /* thrown */ }" },
  { gate: "unnamed", name: "a look that throws is not made again", file: DUR, from: "const LOOKS = 3;", to: "const LOOKS = 1;" },
  { gate: "unnamed", name: "a look that throws is made again and again", file: DUR, from: "const LOOKS = 3;", to: "const LOOKS = 9;" },
  { gate: "unnamed", name: "what a look that threw had found is kept", file: DUR, from: "    for (let k = 0; k < LOOKS; k++) try {\n      const at = this.store.look?.() ?? this.store, named: string[] = [];", to: "    const named: string[] = [];\n    for (let k = 0; k < LOOKS; k++) try {\n      const at = this.store.look?.() ?? this.store;" },
  { gate: "unnamed", name: "a start is refused by what a look had found when it threw", file: DUR, from: "    for (let k = 0; k < LOOKS; k++) try {\n      const at = this.store.look?.() ?? this.store, named: string[] = [];", to: "    let named: string[] = [];\n    for (let k = 0; k < LOOKS; k++) try {\n      named = [];\n      const at = this.store.look?.() ?? this.store;", also: [["    return { refused: null, named: [] };\n", "    return { refused: null, named };\n"]] },
  { gate: "unnamed", name: "the engine's look is not asked", file: DUR, from: "this.store.look?.() ?? this.store,", to: "this.store," },
  { gate: "unnamed", name: "a start looks before its fence alone", file: DUR, from: "    try { this.unnamed(byCaller, false); } catch", to: "    try { /* no look */ } catch" },
  { gate: "unnamed", name: "the mark leaves with the next commit", file: DUR, from: "...(P.callers || o.callers ? {", to: "...(o.callers ? {" },
  { gate: "unnamed", name: "any id marks its instance", file: DUR, from: "callers: inp.callers === true }", to: "callers: inp.ids.length > 0 }" },
  { gate: "unnamed", name: "any request marks its instance", file: DUR, from: "callers: inp.callers === true }", to: "callers: true }" },
  { gate: "unnamed", name: "the host is not told that it goes on", file: DUR, from: "    this.unnamed(byCaller, true);\n", to: "" },
  { gate: "unnamed", name: "the option is not heard", file: HTTP, from: "unnamedCallers: named ? undefined : goOn,", to: "unnamedCallers: named ? undefined : false," },
  { gate: "unnamed", name: "a start with authenticate is refused", file: HTTP, from: "unnamedCallers: named ? undefined : goOn,", to: "unnamedCallers: goOn," },
  { gate: "unnamed", name: "a start does not say that it does not name its callers", file: HTTP, from: "unnamedCallers: named ? undefined : goOn,", to: "unnamedCallers: undefined," },
  { gate: "needs", name: "a payload is refused after the fence alone", file: DUR, from: "    if (refused) throw refused;\n    this.unnamed(named, false);", to: "    this.unnamed(named, false);" },
  { gate: "needs", name: "a payload is refused before the fence alone", file: DUR, from: "      if (needs) { this.stopRun(", to: "      if (false as boolean) { this.stopRun(" },
  { gate: "needs", name: "a start refused after its fence leaves no stop record", file: DUR, from: "this.stopRun(\"the store has a payload that this version cannot read\"); ", to: "" },
  { gate: "needs", name: "the look is only of a start that names no callers", file: DUR, from: "        if (refused) return { refused, named };\n", to: "        if (refused && this.opts.unnamedCallers !== undefined) return { refused, named };\n" },
  { gate: "needs", name: "a payload is refused by the look when its instance is the last", file: DUR, from: "        if (refused) return { refused, named };\n", to: "        if (refused && x === at.list().at(-1)) return { refused, named };\n" },
  { gate: "needs", name: "a payload is refused by the look when its instance is the first", file: DUR, from: "        if (refused) return { refused, named };\n", to: "        if (refused && x === at.list()[0]) return { refused, named };\n" },
  { gate: "needs", name: "a needs that is no list is passed over", file: DUR, from: "needs.every((n) => typeof n === \"string\")) return null;", to: "needs.every((n) => typeof n === \"string\")) return undefined;" },
  { gate: "needs", name: "the names in needs are not looked at one by one", file: DUR, from: "if (!Array.isArray(needs) || !needs.every((n) => typeof n === \"string\")) return null;", to: "if (!Array.isArray(needs)) return null;" },
  { gate: "needs", name: "a record that is no payload stops the start", file: DUR, from: "if (!p || !Object.hasOwn(p, \"needs\"))", to: "if (!Object.hasOwn(p, \"needs\"))" },
  { gate: "needs", name: "a name of JavaScript's own objects is known", file: DUR, from: "!Object.hasOwn(MEMBERS, n)", to: "!(n in MEMBERS)" },
  { gate: "needs", name: "a path is known by its last part", file: DUR, from: "!Object.hasOwn(MEMBERS, n)", to: "!Object.hasOwn(MEMBERS, n.split(\".\").at(-1)!)" },
  { gate: "needs", name: "a path is known by its first part", file: DUR, from: "!Object.hasOwn(MEMBERS, n)", to: "!Object.hasOwn(MEMBERS, n.split(\".\")[0]!)" },
  { gate: "needs", name: "a member known is refused", file: DUR, from: ".filter((n) => !Object.hasOwn(MEMBERS, n));", to: ";" },
  { gate: "needs", name: "a name is told twice", file: DUR, from: "[...new Set(needs as string[])]", to: "[...(needs as string[])]" },
  { gate: "needs", name: "the control characters of a name are told as they are", file: DUR, from: ".replace(/[\\p{C}\\p{Zl}\\p{Zp}]/gu, ", to: ".replace(/[\\u0000-\\u001f]/g, " },
  { gate: "needs", name: "every name is told whole", file: DUR, from: "JSON.stringify(s.length > 60 ? `${s.slice(0, 60)}...` : s)", to: "JSON.stringify(s)" },
  { gate: "needs", name: "all the names are told", file: DUR, from: "needs.slice(0, 8).map(quoted)", to: "needs.map(quoted)" },
  { gate: "needs", name: "this version writes the member", file: DUR, from: ", ...(P.callers || o.callers ? { callers: true } : {})", to: ", ...(P.callers || o.callers ? { callers: true } : {}), needs: []" },
  { gate: "needs", name: "a run that a later version fenced tells what the payload needs", file: DUR, from: "if (!isA(e, StoredNeeds) || D.F <= this.g) throw e;", to: "if (D.F > 0) throw e;" },
  { gate: "needs", name: "the state of a payload that needs more is given", file: DUR, from: "  if (refused) throw refused;\n  const p", to: "  const p" },
  { gate: "bounded", name: "a unit reads the store before its form", file: F, from: "          if (u) msgs = unitOf(", to: "          if (u) wire!.read(entity, port, \"Sum\", []);\n          if (u) msgs = unitOf(" },
];

console.log("[the gates, and the mutations: each must fail its gate]");
const bad = async (g: Gate, h: H): Promise<string | null> => { try { await GATES[g](h); return null; } catch (e) { return e instanceof Fails ? e.message : String((e as Error).stack).split("\n").slice(0, 4).join(" "); } };
let run = 0;
if (process.argv[2] && !process.argv[2].startsWith("--") && !(process.argv[2] in GATES)) { console.error(`no gate '${process.argv[2]}': ${Object.keys(GATES).join(", ")}`); process.exit(2); }
const only = process.argv[2] as Gate | undefined, quick = process.argv.includes("--no-mutants");
await eachMutant(MUTANTS.filter((m) => m.gate === "before" || (!quick && (!only || only.startsWith("--") || m.gate === only))), async (raw, _c, loadFile) => {
  const m = raw as Mutant, h = (await loadFile("runtime/http-store.ts")) as H;
  internals.set(h, ((await loadFile(DUR)) as { internalOf: typeof internalOf }).internalOf);
  run++;
  if (m.gate === "before") {
    beforeOf = async () => h;
    for (const g of Object.keys(GATES) as Gate[]) for (const on of ["", ", on VIZ's engine"]) {
      if (only && !only.startsWith("--") && g !== only) continue;
      const t = Date.now(), b = await (on ? onEngine(() => bad(g, http)) : bad(g, http));
      line(b === null, `${SAYS[g]}${on} (${Date.now() - t} ms)${b ? `: ${g}: ${b}` : ""}`);
    }
    return;
  }
  if (m.gate === "none") {
    const fails: string[] = [];
    for (const g of Object.keys(GATES) as Gate[]) { const b = await bad(g, h); if (b !== null) fails.push(`${g}: ${b}`); }
    line(!fails.length, `the control, a copy with no mutation, ${fails.length ? `fails ${fails.join("; ").slice(0, 400)}` : "passes every gate"}`);
    return;
  }
  const b = await bad(m.gate, h);
  line(b !== null, `the mutation '${m.name}' ${b !== null ? "fails" : "passes"} the gate ${m.gate}${b ? `: ${b.slice(0, 170)}` : ""}`);
}, false, false);
line(run > 0, `${run} copies played`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${failures ? `${failures} FAILED, ${passes} ok` : `all ${passes} ok`} in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exitCode = failures ? 1 : 0;
