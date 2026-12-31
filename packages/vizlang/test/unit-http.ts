// A unit over HTTP (`POST /v0/{entity}/{port}`; docs/design/durable-l0.md, L0-F16 and L0-F27): the messages that one step of a durable runtime sends on one queue, given
// to either adapter. serveHttp and serveDurable give the same answers to the same requests, on every kind of port, with and without a host that tells its
// callers apart; a unit whose answer is lost is answered again, and runs once; and nothing changes for a client that is no durable runtime.
//
//   npx tsx test/unit-http.ts   the checks, and then the mutations: each must fail its check
import fs from "node:fs";
import nodeHttp from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import type * as HttpT from "../src/runtime/http-store.js";
import type * as StoreT from "../src/runtime/store/index.js";
import { type Mutation, eachMutant } from "./mutant.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Code { H: typeof HttpT; S: typeof StoreT }
class Fails { readonly bad: string[] = []; said = ""; ok(x: boolean, what: () => string): boolean { if (!x) this.bad.push(what()); return x; } }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-unit-http-"));
const gens = new Map<string, Promise<Any>>();
const program = (name: string, service: string, component: string): Promise<Any> => { if (!gens.has(name)) gens.set(name, loadGenerated(load(service, component), tmp, name)); return gens.get(name)!; };
const json = (x: unknown): string => JSON.stringify(x);
/** `text`, with the ids and the values of `new` that a runtime made written by their order: they have the name of its run, or are made at random */
const named = (text: string): string => { const ids = new Map<string, string>(); return text.replace(/([\w-]+):[0-9a-f]{4,}-[0-9a-f]+:(x?\d+)|#[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id, e?: string) => ids.get(id) ?? (ids.set(id, `${e ?? "new"}#${ids.size}`), ids.get(id)!)); };

// ---------------------------------------------------------------- a server, and raw requests

const HOWS = ["serveHttp", "serveDurable"] as const;
type How = typeof HOWS[number];
interface Answer { status: number; headers: nodeHttp.IncomingHttpHeaders; text: string }
interface Served { url: string; rt: Any; told: string[]; ask(method: string, target: string, headers?: Record<string, string>, body?: string): Promise<Answer>; close(): Promise<void> }
/** the fencing headers of a durable sender */
const VIZ = { "viz-store": "SA", "viz-generation": "1" };
async function served({ H, S }: Code, how: How, g: Any, o: Record<string, unknown> = {}, rt: Record<string, unknown> = {}): Promise<Served> {
  const told: string[] = [];
  const hooks = { clock: () => 1_000, onBreach: (_e: string, b: string[]) => { told.push(...b.map((x) => `breach ${x}`)); }, onViolation: (_e: string, v: Any) => { told.push(`violation ${v.kind as string}`); }, onNotice: (x: string) => { if (!x.startsWith("peerAuth")) told.push(`notice ${named(x)}`); }, onUnknown: () => {}, ...rt };
  const more = { peers: {}, onRequestError: (e: unknown) => { told.push(`error ${String((e as Error)?.message ?? e)}`); }, ...o };
  const s: Any = how === "serveHttp" ? await H.serveHttp(g, hooks as never, more as never) : await H.serveDurable(g, { store: new S.MemoryStore(), generation: 1, peerAuth: "none", ...hooks, ...more } as never);
  const agent = new nodeHttp.Agent({ keepAlive: true });
  return {
    url: s.url, rt: s.runtime, told, close: async () => { agent.destroy(); await s.close(); },
    ask: (method, target, headers = {}, body) => new Promise((resolve, reject) => {
      const r = nodeHttp.request(s.url + target, { method, headers: { ...headers, ...(body !== undefined ? { "content-length": String(Buffer.byteLength(body)) } : {}) }, agent }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (c: Buffer) => parts.push(c));
        res.on("end", () => { resolve({ status: res.statusCode!, headers: res.headers, text: Buffer.concat(parts).toString() }); });
      });
      r.on("error", reject);
      r.end(body);
    }),
  };
}
type M = [message: string, id: string, fields?: object];
const unit = (...ms: M[]): string => json({ messages: ms.map(([message, id, fields = {}]) => ({ message, id, fields })) });
/** what an answer says, but for the fencing headers, which serveDurable alone has */
const said = (a: Answer): string => `${a.status}${a.headers["idempotent-replayed"] === "true" ? " from its record" : ""}${a.headers["retry-after"] !== undefined ? `, again in ${a.headers["retry-after"]} s` : ""}${a.headers.allow !== undefined ? `, allow ${a.headers.allow}` : ""}${a.headers["access-control-allow-origin"] !== undefined ? ", for the page" : ""} ${named(a.text)}`;

// ---------------------------------------------------------------- the same answers

/** a request: `one`, a message alone; else a unit, or any other body */
interface Asked { what: string; one?: M; unit?: M[]; body?: string; target?: string; method?: string; headers?: Record<string, string>; /** what both answer, in part */ want: string; /** what serveDurable answers, where that is another: a fact of the two adapters that a single message has too */ durable?: string }
interface Case { name: string; program: [string, string]; port: string; opts?: Record<string, unknown>; rt?: Record<string, unknown>; asks: Asked[] }
const PAGE = "https://shop.example", KEY = { "conversation-key": "#k" }, AS = (who: string) => ({ authorization: who });
const KEYED: [string, string] = [`type K = opaque
contract Cli { key k: K  message A(n: int[0..9])  message B  message R  queue 6  protocol { initial I  I ? A -> W  W ? B -> W  W ! R -> W } }
service S { provides cli: Cli max 1 }`, "component C for S { var st: map K -> { n: int[0..9] } max 1  on cli[k]?A(n) { st[k] = { n: n }  send cli[k]!R }  on cli[k]?B { } }"];
const MIXED: [string, string] = [`type Role = enum { A, B }
type K = opaque
contract Desk { message Put(n: int[0..9])  message Big(n: int[0..9])  message End  message Got  protocol { initial I  I ? Put -> I  I ? Big -> I  I ? End -> E  E ? Put -> E  I ! Got -> I }  read Sum: int[0..99] }
contract Chat { key c: K  message Hi  message Yo  protocol { initial I  I ? Hi -> J  J ? Hi -> J  J ! Yo -> J } }
service S { provides cli: Desk from Role  provides chat: Chat from Role max 2  allow { cli?Put by A or B  cli?Big by A  cli?End by A  cli@Sum by A or B  chat?Hi by any } }`,
"component C for S { var sum: int[0..99] = 0  read Sum = sum  on cli?Put(n) from w { sum = sum + n }  on cli?Big(n) from w { sum = sum + n }  on cli?End from w { }  on chat[c]?Hi from w { send chat[c]!Yo } }"];
const BROKER = (faults: string): [string, string] => [`type K = opaque
contract Deliver { key m: K  message Job  message Ack  message Nack  queue 4  protocol { initial R  R ? Job -> W  W ! Ack -> D  W ! Nack -> R } }
service S { provides jobs: Deliver max 2  faults { ${faults} } }`, "component C for S { on jobs[m]?Job { send jobs[m]!Ack } }"];
const LIMITS: [string, string] = ["contract C { message Go  message Bad  message R  queue 1  protocol { initial I  I ? Go -> I  I ? Bad -> I  I ! R -> I } }\nservice S { provides cli: C  external ok(): bool  property few: at_most 0 cli?Bad }", "component X for S { var n: int[0..9] = 0  on cli?Go { if ok() { n = n + 1 } }  on cli?Bad { n = 0 } }"];
/** the forms that are none, on the port `cli` with a message `Put` or `A` */
const forms = (m: string, h: Record<string, string>, f: object): Asked[] => [
  { what: "no message", body: '{"messages":[]}', headers: h, want: "400 " }, { what: "no list", body: "{}", headers: h, want: "400 " }, { what: "a list for its body", body: "[]", headers: h, want: "400 " }, { what: "no JSON", body: "{", headers: h, want: "400 " },
  { what: "an id twice", unit: [[m, "f1", f], [m, "f1", f]], headers: h, want: "400 " }, { what: "a message with no id", body: json({ messages: [{ message: m, fields: f }] }), headers: h, want: "400 " }, { what: "an empty id", unit: [[m, "", f]], headers: h, want: "400 " },
  { what: "a message that is none", unit: [[m, "f1", f], ["None", "f2"]], headers: h, want: "400 " }, { what: "a field that is none", unit: [[m, "f1", f], [m, "f2", { ...f, more: 1 }]], headers: h, want: "400 " }, { what: "a value outside its type", unit: [[m, "f1", f], [m, "f2", { n: 10 }]], headers: h, want: "400 " },
  { what: "another method", method: "PUT", unit: [[m, "f1", f]], headers: h, want: "405, allow POST" }, { what: "a path that cannot be read", target: "/v0/%ff/cli", unit: [[m, "f1", f]], headers: h, want: "400 " },
];
const CASES: Case[] = [
  { name: "a keyed port", program: KEYED, port: "cli", asks: [
    { what: "a unit", unit: [["A", "1", { n: 1 }], ["B", "2"]], headers: KEY, want: '200 {"outcome":"taken","deliveries":[{"outcome":"received"' },
    { what: "the same again", unit: [["A", "1", { n: 1 }], ["B", "2"]], headers: KEY, want: "200 from its record" },
    { what: "a part of it", unit: [["B", "2"]], headers: KEY, want: "200 from its record" },
    { what: "one of it alone", one: ["B", "2"], headers: KEY, want: "200 from its record" },
    { what: "one alone", one: ["B", "4"], headers: KEY, want: '200 {"outcome":"received"' }, { what: "it as a unit", unit: [["B", "4"]], headers: KEY, want: "200 from its record" },
    { what: "an id with another content", unit: [["A", "1", { n: 2 }], ["B", "2"]], headers: KEY, want: "409 ", durable: "200 from its record" }, { what: "a unit after it", unit: [["B", "6"]], headers: KEY, want: '200 {"outcome":"taken"' },
    { what: "a message rejected in the middle", unit: [["B", "7"], ["A", "8", { n: 1 }], ["B", "9"]], headers: KEY, want: '200 {"outcome":"taken","deliveries":[{"outcome":"received"' }, { what: "it again", unit: [["B", "7"], ["A", "8", { n: 1 }], ["B", "9"]], headers: KEY, want: "200 from its record" },
    { what: "the message rejected, alone", one: ["A", "8", { n: 1 }], headers: KEY, want: "200 from its record" },
    { what: "past the port's max", unit: [["A", "10", { n: 1 }], ["B", "11"]], headers: { "conversation-key": "#j" }, want: '200 {"outcome":"taken","deliveries":[{"outcome":"refused"' },
    { what: "no conversation", unit: [["B", "12"]], want: "400 " }, ...forms("A", KEY, { n: 1 }), { what: "a port that is none", target: "/v0/e/none", unit: [["B", "13"]], headers: KEY, want: "400 " },
  ] },
  { name: "a port that the component requires", program: [KEYED[0].replaceAll(/([IW]) ([?!]) ([ABR]) /g, (_x, s: string, d: string, m: string) => `${s} ${d === "?" ? "!" : "?"} ${m} `).replace("provides", "requires"), KEYED[1]], port: "cli", asks: [
    { what: "a unit", unit: [["A", "1", { n: 1 }], ["B", "2"]], headers: KEY, want: '200 {"outcome":"taken","deliveries":[{"outcome":"received"' }, { what: "the same again", unit: [["A", "1", { n: 1 }], ["B", "2"]], headers: KEY, want: "200 from its record" },
    { what: "a message rejected, alone", one: ["A", "3", { n: 1 }], headers: KEY, want: '200 {"outcome":"rejected"' }, { what: "it again", one: ["A", "3", { n: 1 }], headers: KEY, want: "200 from its record" },
  ] },
  { name: "a dedup port", program: [KEYED[0].replace("cli: Cli", "cli: Cli dedup"), KEYED[1]], port: "cli", asks: [
    { what: "a unit", unit: [["A", "1", { n: 1 }], ["B", "2"]], headers: KEY, want: '200 {"outcome":"taken","deliveries":[{"outcome":"received"' }, { what: "the same again", unit: [["A", "1", { n: 1 }], ["B", "2"]], headers: KEY, want: "200 from its record" },
  ] },
  { name: "a port with no name for its conversation", program: LIMITS, port: "cli", rt: { externals: { ok: () => true } }, asks: [
    { what: "a unit", unit: [["Go", "1"], ["Go", "2"]], want: '200 {"outcome":"taken"' }, { what: "one that ends in a violation", unit: [["Go", "3"], ["Bad", "4"]], want: '500 {"outcome":"refused","deliveries":[{"outcome":"received"' }, { what: "its first message, with another", unit: [["Go", "3"], ["Go", "5"]], want: '200 {"outcome":"taken"' },
  ] },
  { name: "a host with no function for a violation", program: ["type K = opaque\ncontract C { message Go  message Bad  protocol { initial I  I ? Go -> I  I ? Bad -> I } }\nservice S { provides cli: C  property few: at_most 0 cli?Bad }", "component X for S { var k: K  var n: int[0..9] = 0  on cli?Go { k = new  n = n + 1 }  on cli?Bad { n = 0 } }"], port: "cli", rt: (() => { let n = 0; return { onViolation: undefined, fresh: () => { if (++n === 2) throw new Error("the host is down"); return `#${n}`; } }; }) as never, asks: [
    { what: "a unit whose second step fails", unit: [["Go", "1"], ["Go", "2"]], want: '500 {"outcome":"refused","deliveries":[{"outcome":"received"' }, { what: "a unit that ends in a violation", unit: [["Go", "3"], ["Bad", "4"]], want: '500 {"outcome":"refused","deliveries":[{"outcome":"received"' }, { what: "one that is taken", unit: [["Go", "3"], ["Go", "4"]], want: '200 {"outcome":"taken"' },
  ] },
  { name: "a port past its bound", program: ["type K = opaque\ncontract Cli { key k: K  message A  message X  queue 2  protocol { initial I  I ? A -> E  I ! X -> E } }\nservice S { provides cli: Cli max 2 }", "component C for S { on cli[k]?A { send cli[new]!X } }"], port: "cli", opts: { peers: "nobody answers" }, asks: [
    { what: "a unit that brings it there", unit: Array.from({ length: 80 }, (_x, k): M => ["A", `a${k}`]), headers: KEY, want: '200 {"outcome":"taken"' }, { what: "a unit after it", unit: [["A", "b1"], ["A", "b2"]], headers: KEY, want: '503, again in 1 s {"outcome":"deferred","deliveries":[{"outcome":"deferred"', durable: '503, again in 1 s {"outcome":"refused","deliveries":[{"outcome":"deferred"' },
    { what: "the first unit again", unit: Array.from({ length: 80 }, (_x, k): M => ["A", `a${k}`]), headers: KEY, want: "200 from its record" },
  ] },
  { name: "a function of the host that throws", program: LIMITS, port: "cli", rt: (() => { let n = 0; return { externals: { ok: () => { if (++n % 2 === 0) throw new Error("the host is down"); return true; } } }; }) as never, asks: [
    { what: "a unit", unit: [["Go", "1"], ["Go", "2"]], want: "500 " }, { what: "its first message", unit: [["Go", "1"]], want: '200 {"outcome":"taken"' },
  ] },
  { name: "a broker that redelivers", program: BROKER("redeliver on jobs"), port: "jobs", asks: [
    { what: "a unit", unit: [["Job", "1"]], headers: KEY, want: '200 {"outcome":"taken"' }, { what: "two of one conversation", unit: [["Job", "2"], ["Job", "3"]], headers: { "conversation-key": "#j" }, want: '200 {"outcome":"taken"' },
  ] },
  { name: "a broker with a dead letter", program: BROKER("redeliver on jobs, dead_letter 2 on jobs"), port: "jobs", asks: [
    { what: "a unit", unit: [["Job", "1"]], headers: KEY, want: "404 " }, { what: "a message alone", one: ["Job", "1"], headers: { ...KEY, "delivery-count": "1" }, want: '200 {"outcome":"received"' },
  ] },
  { name: "a broker with a dead letter, for a host that tells its callers apart", program: BROKER("redeliver on jobs, dead_letter 2 on jobs"), port: "jobs", opts: { authenticate: () => "SA" }, asks: [{ what: "a unit", unit: [["Job", "1"]], headers: KEY, want: "404 " }, { what: "a message alone", one: ["Job", "1"], headers: { ...KEY, "delivery-count": "1" }, want: '200 {"outcome":"received"' }] },
  { name: "a broker that redelivers, for a host that tells its callers apart", program: BROKER("redeliver on jobs"), port: "jobs", opts: { authenticate: () => "SA" }, asks: [{ what: "a unit", unit: [["Job", "1"]], headers: KEY, want: '200 {"outcome":"taken"' }] },
  ...[{}, { authenticate: () => "SA" }].map((opts): Case => ({ name: `an instance whose key is another's${"authenticate" in opts ? ", for a host that tells its callers apart" : ""}`, program: ["type K = opaque\ncontract C { key k: K  message Hi  protocol { initial I  I ? Hi -> I } }\nservice S { provides c: C }", "component X for S per k: K { var n: int[0..9] = 0  on c?Hi { n = n + 1 } }"], port: "c", opts, rt: { instanceKey: () => "#same" }, asks: [
    { what: "a unit to the first", unit: [["Hi", "1"], ["Hi", "2"]], want: '200 {"outcome":"taken"' }, { what: "a message to the second", one: ["Hi", "3"], target: "/v0/f/c/Hi", want: "409 " }, { what: "a unit to the second", unit: [["Hi", "4"], ["Hi", "5"]], target: "/v0/f/c", want: '409 {"outcome":"rejected","code":"runtime.instance_key_taken"' },
    { what: "a unit to the first, once more", unit: [["Hi", "6"], ["Hi", "7"]], want: '200 {"outcome":"taken"' },
  ] })),
  { name: "a port with senders and a read", program: MIXED, port: "cli", opts: { authenticate: (r: HttpT.AuthRequest) => (r.headers.authorization === "none" ? undefined : r.headers.authorization ?? null), cors: { origins: [PAGE] }, maxBody: 600 }, asks: [
    { what: "a unit", unit: [["Put", "1", { n: 1 }], ["Big", "2", { n: 2 }]], headers: AS("A"), want: '200 {"outcome":"taken","deliveries":[{"outcome":"received"},{"outcome":"received"}]}' }, { what: "the same again", unit: [["Put", "1", { n: 1 }], ["Big", "2", { n: 2 }]], headers: AS("A"), want: "200 from its record" },
    { what: "what it left", target: "/v0/e/cli/Sum", method: "GET", headers: AS("B"), want: '200 {"read":"Sum","value":3,"version":2}', durable: '200 {"read":"Sum","value":3,"version":1}' },
    { what: "the same ids of another sender", unit: [["Put", "1", { n: 3 }], ["Put", "2", { n: 3 }]], headers: AS("B"), want: '200 {"outcome":"taken"' }, { what: "an id with another content", unit: [["Put", "1", { n: 4 }]], headers: AS("B"), want: "409 " },
    { what: "a last message that 'allow' does not list for the sender", unit: [["Put", "3", { n: 1 }], ["Big", "4", { n: 2 }]], headers: AS("B"), want: "403 " }, { what: "nobody", unit: [["Put", "3", { n: 1 }]], want: "401 " }, { what: "a sender that is no value", unit: [["Put", "3", { n: 1 }]], headers: AS("C"), want: "500 ", durable: "503, again in 1 s" }, { what: "a host with no answer", unit: [["Put", "3", { n: 1 }]], headers: AS("none"), want: "500 ", durable: "503, again in 1 s" },
    { what: "a client of another contract", unit: [["Put", "3", { n: 1 }]], headers: { ...AS("A"), "viz-contract": "0".repeat(64) }, want: "409 " },
    { what: "another page", unit: [["Put", "3", { n: 1 }]], headers: { ...AS("A"), origin: "https://evil.example" }, want: '403 {"code":"runtime.origin_refused"', durable: '403 {"outcome":"refused","code":"runtime.peer_unauthenticated"' },
    { what: "a body that is too large", unit: Array.from({ length: 20 }, (_x, k): M => ["Put", `large-${k}`, { n: 1 }]), headers: AS("A"), want: "413 " },
    { what: "an id with the text of a record", unit: [["Put", "\n[\"A\",\"1\"]", { n: 1 }]], headers: AS("A"), want: "400 " }, { what: "a read in a unit", unit: [["Sum", "5"]], headers: AS("A"), want: "400 " },
    { what: "an end, and a message that it does not take", unit: [["End", "6"], ["Big", "7", { n: 1 }], ["Put", "8", { n: 1 }]], headers: AS("A"), want: '200 {"outcome":"taken","deliveries":[{"outcome":"received"},{"outcome":"rejected"' }, ...forms("Put", AS("A"), { n: 1 }),
    { what: "a port that is none", target: "/v0/e/none", unit: [["Put", "9", { n: 1 }]], headers: AS("A"), want: "404 " },
  ] },
  { name: "a keyed port with senders", program: MIXED, port: "chat", opts: { authenticate: (r: HttpT.AuthRequest) => r.headers.authorization ?? null }, asks: [
    { what: "a unit", unit: [["Hi", "1"], ["Hi", "2"]], headers: { ...AS("A"), ...KEY }, want: '200 {"outcome":"taken"' }, { what: "a conversation that is no value", unit: [["Hi", "3"]], headers: { ...AS("A"), "conversation-key": "k" }, want: "400 " }, { what: "no conversation", unit: [["Hi", "3"]], headers: AS("A"), want: "400 " },
    { what: "past the port's max", unit: [["Hi", "4"]], headers: { ...AS("A"), "conversation-key": "#x" }, want: '200 {"outcome":"taken"' }, { what: "past it, once more", unit: [["Hi", "5"], ["Hi", "6"]], headers: { ...AS("A"), "conversation-key": "#y" }, want: "200 " },
  ] },
];
async function same(code: Code, f: Fails): Promise<void> {
  let n = 0;
  // (a peer that takes a request and never answers it)
  const silent = nodeHttp.createServer(() => {});
  await new Promise<void>((go) => { silent.listen(0, "127.0.0.1", go); });
  const nobody = { cli: `http://127.0.0.1:${(silent.address() as AddressInfo).port}` };
  for (const [at, c] of CASES.entries()) {
    const g = await program(`same-${at}`, ...c.program), got: Record<string, string[]> = {}, told: Record<string, string[]> = {}, left: Record<string, string> = {}, opts = c.opts?.peers ? { ...c.opts, peers: nobody } : c.opts;
    for (const how of HOWS) {
      const s = await served(code, how, g, opts, typeof c.rt === "function" ? (c.rt as () => Record<string, unknown>)() : c.rt), out: string[] = got[how] = [];
      try {
        for (const a of c.asks) {
          const target = a.target ?? `/v0/e/${c.port}${a.one ? `/${a.one[0]}` : ""}`, h = { "content-type": "application/json", ...VIZ, ...(a.one ? { "message-id": a.one[1], "idempotency-key": a.one[1] } : {}), ...a.headers };
          if (a.method === "GET") { delete (h as Any)["viz-store"]; delete (h as Any)["viz-generation"]; delete (h as Any)["content-type"]; }
          const r = await s.ask(a.method ?? "POST", target, h, a.method === "GET" ? undefined : a.body ?? (a.one ? json(a.one[2] ?? {}) : unit(...a.unit!)));
          out.push(said(r));
        }
        // (with no peer URL what is sent is lost, and serveDurable says so; and it says that a request with an Origin is of no peer. It writes the name of a caller and its id in another form)
        told[how] = s.told.filter((x) => !/^notice a (hand-off|request with the fencing headers)/.test(x)).map((x) => x.replace('id "\\n[', 'id "[')).sort();
        left[how] = json(s.rt.snapshot("e").variables);
      } finally { silent.closeAllConnections(); await s.close(); }
    }
    for (const [k, a] of c.asks.entries()) {
      n++;
      f.ok(got.serveHttp[k].startsWith(a.want), () => `${c.name}, ${a.what}: serveHttp answers ${got.serveHttp[k].slice(0, 300)}, and not ${a.want}`);
      f.ok(a.durable === undefined ? got.serveHttp[k] === got.serveDurable[k] : got.serveDurable[k].startsWith(a.durable), () => `${c.name}, ${a.what}: serveHttp answers ${got.serveHttp[k].slice(0, 400)}\n         and serveDurable ${got.serveDurable[k].slice(0, 400)}`);
    }
    f.ok(left.serveHttp === left.serveDurable, () => `${c.name}: serveHttp leaves ${left.serveHttp}, and serveDurable ${left.serveDurable}`);
    f.ok(json(told.serveHttp) === json(told.serveDurable), () => `${c.name}: serveHttp tells its host ${json(told.serveHttp)}\n         and serveDurable ${json(told.serveDurable)}`);
  }
  silent.close();
  f.said = `${n} requests to each`;
}

// ---------------------------------------------------------------- a client that is no durable runtime

const REQUIRED: [string, string] = CASES[1].program;
/** requests with a message that is turned away, by who sends them: `h`, their headers. A request is of a durable runtime with `Viz-Store` and `Viz-Generation`, both of their form, and a `Message-Id` */
const TURNED: { name: string; program: [string, string]; opts?: Record<string, unknown>; asks: [target: string, headers: Record<string, string>, body: string][] }[] = [
  { name: "plain", program: KEYED, asks: [["cli/A", { ...KEY, "message-id": "1" }, '{"n":1}'], ["cli/A", { ...KEY, "message-id": "2" }, '{"n":1}'], ["cli/A", { ...KEY, "message-id": "2" }, '{"n":1}'], ["cli/A", { "conversation-key": "#j", "message-id": "3" }, '{"n":1}'], ["cli/A", { ...KEY, "idempotency-key": "i" }, '{"n":1}'], ["cli/A", { ...KEY, "idempotency-key": "i" }, '{"n":1}'], ["cli/A", { ...KEY, "idempotency-key": "i" }, '{"n":2}'], ["cli/A", KEY, '{"n":1}']] },
  { name: "requires", program: REQUIRED, asks: [["cli/A", { ...KEY, "message-id": "1" }, '{"n":1}'], ["cli/A", { ...KEY, "message-id": "2" }, '{"n":1}'], ["cli/A", { ...KEY, "message-id": "2" }, '{"n":1}']] },
  { name: "front", program: MIXED, opts: CASES.find((c) => c.name.startsWith("a port with senders"))!.opts, asks: [["cli/End", { ...AS("A"), "message-id": "1" }, "{}"], ["cli/Big", { ...AS("A"), "message-id": "2" }, '{"n":1}'], ["cli/Big", { ...AS("A"), "message-id": "2" }, '{"n":1}'], ["cli/Big", { ...AS("A"), "idempotency-key": "i" }, '{"n":1}'], ["cli/Big", { ...AS("A"), "idempotency-key": "i" }, '{"n":1}'],
    ...["#a", "#b", "#c"].map((k): [string, Record<string, string>, string] => ["chat/Hi", { ...AS("A"), "conversation-key": k, "message-id": k }, "{}"])] },
];
/** each answer to them, to the byte but for its date and the ids that the runtime made */
async function turnedAway(code: Code, more: Record<string, string>): Promise<string[]> {
  const out: string[] = [];
  for (const t of TURNED) {
    const s = await served(code, "serveHttp", await program(`turned-${t.name}`, ...t.program), t.opts);
    try { for (const [target, h, body] of t.asks) out.push(`${t.name}: ${await raw(s.url, `/v0/e/${target}`, { ...h, ...more }, body)}`); } finally { await s.close(); }
  }
  return out;
}
/** the bytes of an answer */
const raw = (url: string, target: string, headers: Record<string, string>, body: string): Promise<string> => new Promise((resolve, reject) => {
  const { hostname, port } = new URL(url), s = net.connect(Number(port), hostname), parts: Buffer[] = [];
  s.on("data", (x) => parts.push(x)).on("error", reject).on("close", () => { resolve(named(Buffer.concat(parts).toString().replace(/\r\nDate: [^\r]*/, "").replaceAll("\r\n", "|"))); });
  s.write([`POST ${target} HTTP/1.1`, "Host: x", "Connection: close", "Content-Type: application/json", `Content-Length: ${Buffer.byteLength(body)}`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), "", body].join("\r\n"));
});
/** What such a client was answered before serveHttp knew a durable sender: a message that was rejected is answered 409, and one past the port's `max` 429, and neither is kept but under an `Idempotency-Key`. The list was written by the version before (docs/design/durable-l0.md, L0-F16) */
const BEFORE: string[] = [
  "plain: HTTP/1.1 200 OK|content-type: application/json|content-length: 178|Connection: close||{\"outcome\":\"received\",\"events\":[{\"port\":\"cli\",\"dir\":\"?\",\"msg\":\"A\",\"values\":[1],\"key\":\"#k\"},{\"port\":\"cli\",\"dir\":\"!\",\"msg\":\"R\",\"values\":[],\"key\":\"#k\"}],\"sent\":[\"e#0\"]}",
  "plain: HTTP/1.1 409 Conflict|content-type: application/json|content-length: 109|Connection: close||{\"outcome\":\"rejected\",\"events\":[],\"sent\":[],\"state\":\"W\",\"error\":\"cli?A is outside the protocol in state 'W'\"}",
  "plain: HTTP/1.1 409 Conflict|content-type: application/json|content-length: 109|Connection: close||{\"outcome\":\"rejected\",\"events\":[],\"sent\":[],\"state\":\"W\",\"error\":\"cli?A is outside the protocol in state 'W'\"}",
  "plain: HTTP/1.1 429 Too Many Requests|content-type: application/json|content-length: 106|Connection: close||{\"outcome\":\"refused\",\"events\":[{\"port\":\"cli\",\"dir\":\"~\",\"msg\":\"Refused\",\"values\":[],\"key\":\"#j\"}],\"sent\":[]}",
  "plain: HTTP/1.1 409 Conflict|content-type: application/json|content-length: 109|Connection: close||{\"outcome\":\"rejected\",\"events\":[],\"sent\":[],\"state\":\"W\",\"error\":\"cli?A is outside the protocol in state 'W'\"}",
  "plain: HTTP/1.1 409 Conflict|content-type: application/json|idempotent-replayed: true|content-length: 109|Connection: close||{\"outcome\":\"rejected\",\"events\":[],\"sent\":[],\"state\":\"W\",\"error\":\"cli?A is outside the protocol in state 'W'\"}",
  "plain: HTTP/1.1 409 Conflict|content-type: application/json|content-length: 96|Connection: close||{\"outcome\":\"rejected\",\"code\":\"runtime.id_reuse\",\"error\":\"Idempotency-Key names another request\"}",
  "plain: HTTP/1.1 409 Conflict|content-type: application/json|content-length: 109|Connection: close||{\"outcome\":\"rejected\",\"events\":[],\"sent\":[],\"state\":\"W\",\"error\":\"cli?A is outside the protocol in state 'W'\"}",
  "requires: HTTP/1.1 200 OK|content-type: application/json|content-length: 178|Connection: close||{\"outcome\":\"received\",\"events\":[{\"port\":\"cli\",\"dir\":\"?\",\"msg\":\"A\",\"values\":[1],\"key\":\"#k\"},{\"port\":\"cli\",\"dir\":\"!\",\"msg\":\"R\",\"values\":[],\"key\":\"#k\"}],\"sent\":[\"e#0\"]}",
  "requires: HTTP/1.1 409 Conflict|content-type: application/json|content-length: 109|Connection: close||{\"outcome\":\"rejected\",\"events\":[],\"sent\":[],\"state\":\"W\",\"error\":\"cli?A is outside the protocol in state 'W'\"}",
  "requires: HTTP/1.1 200 OK|content-type: application/json|content-length: 45|Connection: close||{\"outcome\":\"discarded\",\"events\":[],\"sent\":[]}",
  "front: HTTP/1.1 200 OK|cache-control: no-store|vary: Origin|content-type: application/json|content-length: 22|Connection: close||{\"outcome\":\"received\"}",
  "front: HTTP/1.1 409 Conflict|cache-control: no-store|vary: Origin|content-type: application/json|content-length: 42|Connection: close||{\"outcome\":\"rejected\",\"reason\":\"protocol\"}",
  "front: HTTP/1.1 409 Conflict|cache-control: no-store|vary: Origin|content-type: application/json|content-length: 42|Connection: close||{\"outcome\":\"rejected\",\"reason\":\"protocol\"}",
  "front: HTTP/1.1 409 Conflict|cache-control: no-store|vary: Origin|content-type: application/json|content-length: 42|Connection: close||{\"outcome\":\"rejected\",\"reason\":\"protocol\"}",
  "front: HTTP/1.1 409 Conflict|cache-control: no-store|vary: Origin|content-type: application/json|idempotent-replayed: true|content-length: 42|Connection: close||{\"outcome\":\"rejected\",\"reason\":\"protocol\"}",
  "front: HTTP/1.1 200 OK|cache-control: no-store|vary: Origin|content-type: application/json|content-length: 22|Connection: close||{\"outcome\":\"received\"}",
  "front: HTTP/1.1 200 OK|cache-control: no-store|vary: Origin|content-type: application/json|content-length: 22|Connection: close||{\"outcome\":\"received\"}",
  "front: HTTP/1.1 429 Too Many Requests|cache-control: no-store|vary: Origin|content-type: application/json|content-length: 21|Connection: close||{\"outcome\":\"refused\"}",
];
async function clients(code: Code, f: Fails): Promise<void> {
  let n = 0;
  for (const more of [{}, { "viz-store": "SA" }, { "viz-generation": "1" }, { "viz-store": "SA", "viz-generation": "0" }, { "viz-store": "", "viz-generation": "1" }, { "viz-store": "SA", "viz-generation": "one" }] as Record<string, string>[]) {
    const got = await turnedAway(code, more);
    n += got.length;
    for (const [k, x] of got.entries()) f.ok(x === BEFORE[k], () => `with ${json(more)}, ${x}; and before, ${BEFORE[k]}`);
    f.ok(got.length === BEFORE.length, () => `${got.length} answers, and ${BEFORE.length} on the list`);
  }
  // a durable sender with the same requests, each under a name that it has: 200 with the same body, and from its record the second time
  const viz = await turnedAway(code, VIZ), body = (x: string) => x.slice(x.indexOf("||") + 2), its = TURNED.flatMap((t) => t.asks.map(([, h]) => ({ name: t.name, id: h["message-id"] })));
  let turned = 0;
  for (const [k, x] of viz.entries()) {
    if (its[k].id === undefined) { f.ok(x === BEFORE[k], () => `a durable sender with no Message-Id: ${x}; and before, ${BEFORE[k]}`); continue; }
    const at = its.findIndex((y) => y.name === its[k].name && y.id === its[k].id), again = at < k, was = / (409|429) /.test(BEFORE[k]);
    if (was) turned++;
    f.ok(x.includes(" 200 OK|") && body(x) === body(BEFORE[at]) && x.includes("idempotent-replayed: true") === again, () => `a durable sender: ${x}; a client was answered ${BEFORE[k]}`);
  }
  f.ok(turned === 7, () => `${turned} messages of a durable sender are turned away`);
  f.said = `${n} answers of a client are those of before, and ${turned} of a durable sender are 200 where a client's are 409 or 429`;
}

// ---------------------------------------------------------------- what is on record

/** a port that takes what comes, on which each message of its kind makes a step; `ran`: the ids that a step took, in their order */
const COUNTS = (requires: boolean): [string, string] => [`type K = opaque
contract C { key k: K  message Go  message M  message N  queue 3  protocol { initial I  I ${requires ? "?" : "!"} Go -> I  I ${requires ? "!" : "?"} M -> I  I ${requires ? "!" : "?"} N -> I } }
service S { ${requires ? "requires" : "provides"} c: C max 9 }`, "component X for S { var n: int[0..99999] = 0  on c[k]?M { n = n + 1 }  on c[k]?N { n = n + 1 } }"];
async function counted(code: Code, requires: boolean, front: boolean): Promise<Served & { ran: string[]; give(...ms: M[]): Promise<string>; fill(n: number): Promise<void> }> {
  const s = await served(code, "serveHttp", await program(`counts-${String(requires)}`, ...COUNTS(requires)), front ? { authenticate: () => "SA" } : {}), ran: string[] = [], { rt } = s;
  const one = rt.receive.bind(rt), many = rt.receiveUnit.bind(rt), takes = (id: string, d: Any) => { if (d.outcome === "received") ran.push(id.startsWith("[") ? (JSON.parse(id) as string[])[1] : id); return d; };
  rt.receive = (e: string, p: string, m: string, v: unknown[], o: Any) => takes(o.id, one(e, p, m, v, o));
  rt.receiveUnit = (e: string, p: string, ms: Any[], o: Any) => { const a = many(e, p, ms, o); a.deliveries.forEach((d: Any, k: number) => takes(ms[k].id, d)); return a; };
  let other = 0;
  const ask = (ms: M[]) => s.ask("POST", "/v0/e/c", { ...VIZ, ...KEY, "content-type": "application/json" }, unit(...ms));
  return { ...s, ran, give: async (...ms) => { const a = await ask(ms), b = JSON.parse(a.text) as { outcome: string; code?: string; deliveries?: { outcome: string }[] }; return `${a.status}${a.headers["idempotent-replayed"] === "true" ? " from its record" : ""} ${b.code ?? b.outcome}${b.deliveries ? `: ${b.deliveries.map((d) => d.outcome).join("+")}` : ""}`; },
    // (the answers of others, on the same port: by units as long as may be, and then one by one)
    fill: async (n) => { while (n > 0) { const k = n > 64 ? 64 : 1; const a = await ask(Array.from({ length: k }, (): M => ["M", `o${++other}`])); if (a.status !== 200) throw new Error(said(a)); n -= k; } ran.splice(0, ran.length, ...ran.filter((x) => !x.startsWith("o"))); } };
}
const TAKEN = (n: number, rec = false): string => `200${rec ? " from its record" : ""} taken: ${Array.from({ length: n }, () => "received").join("+")}`;
/** A unit of which a part is on record: the rest runs, once, in its order; and no message runs again while any answer of its unit is kept */
async function records(code: Code, f: Fails): Promise<void> {
  const NOT_RUN = "500 runtime.recorded_not_run";
  for (const requires of [false, true]) for (const front of [false, true]) {
    // (`front`: a host that tells its callers apart. Without one, an answer on a port that is provided is under the Idempotency-Key of a durable sender, and none of those is dropped)
    const at = `${requires ? "a requires port" : "a provides port"}${front ? ", with authenticate" : ""}`, drops = requires || front;
    { const s = await counted(code, requires, front);
      try {
        const got = [await s.give(["M", "1"]), await s.give(["M", "1"], ["N", "2"], ["N", "3"]), await s.give(["N", "3"], ["M", "4"]), await s.give(["M", "1"], ["N", "2"], ["N", "3"], ["M", "4"])];
        f.ok(json(got) === json([TAKEN(1), TAKEN(3), TAKEN(2), TAKEN(4, true)]) && s.ran.join() === "1,2,3,4", () => `${at}: units partly on record: ${json(got)}, and ${s.ran.join()} ran`);
        // an id with another content: nothing of the unit runs
        const other = await s.give(["M", "5"], ["N", "1"], ["M", "6"]);
        f.ok(other === "409 runtime.id_reuse" && s.ran.join() === "1,2,3,4", () => `${at}: an id with another content: ${other}, and ${s.ran.join()} ran`);
        // (one that is on record comes before one that is not, or nothing runs on a port that it provides: that one was taken before it, as its sender keeps the order)
        const hole = await s.give(["M", "7"], ["M", "4"], ["M", "8"]);
        f.ok(requires ? hole === TAKEN(3) && s.ran.join() === "1,2,3,4,7,8" : hole === NOT_RUN && s.ran.join() === "1,2,3,4", () => `${at}: a message with no record before one that has one: ${hole}, and ${s.ran.join()} ran`);
      } finally { await s.close(); } }
    // the answers of a unit are dropped together, once 1,024 others came after them: for each part of it that comes again, all or nothing of it is on record
    { const s = await counted(code, requires, front);
      try {
        const U: M[] = [["M", "a"], ["N", "b"], ["M", "c"]];
        await s.give(...U);
        await s.fill(1_023);
        const kept = [await s.give(U[2]), await s.give(...U), await s.give(U[0])];
        f.ok(json(kept) === json([TAKEN(1, true), TAKEN(3, true), TAKEN(1, true)]) && s.ran.join() === "a,b,c", () => `${at}: after 1,023 others, a unit again: ${json(kept)}, and ${s.ran.join()} ran`);
        await s.fill(1);
        const gone = [await s.give(U[2]), await s.give(...U)], want = !drops ? [TAKEN(1, true), TAKEN(3, true), "a,b,c"] : requires ? ["200 taken: discarded", "200 taken: discarded+discarded+discarded", "a,b,c"] : [TAKEN(1), NOT_RUN, "a,b,c,c"];
        // (by then the port has no record of it: a requires port knows the ids, and one that it provides runs it as new, as it does a message alone: the bound of 1,024 is in the documents)
        f.ok(json([...gone, s.ran.join()]) === json(want), () => `${at}: after 1,024 others: ${json(gone)}, and ${s.ran.join()} ran`);
      } finally { await s.close(); } }
    // a message that came alone before its unit, whose answer is dropped before those of the rest: the unit again runs nothing twice
    { const s = await counted(code, requires, front);
      try {
        await s.give(["M", "a"]);
        await s.fill(700);
        const first = await s.give(["M", "a"], ["N", "b"]);
        await s.fill(700);
        const then = await s.give(["M", "a"], ["N", "b"]), more = await s.give(["M", "a"], ["N", "b"], ["M", "z"]), rest = await s.give(["N", "b"]);
        f.ok(json([first, then, more, rest, s.ran.join()]) === json(!drops ? [TAKEN(2), TAKEN(2, true), TAKEN(3), TAKEN(1, true), "a,b,z"] : requires ? [TAKEN(2), "200 taken: discarded+received", "200 taken: discarded+received+received", TAKEN(1, true), "a,b,z"] : [TAKEN(2), NOT_RUN, NOT_RUN, TAKEN(1, true), "a,b"]), () => `${at}: a message whose answer was dropped, before one on record: ${json([first, then, more, rest])}, and ${s.ran.join()} ran`);
        f.ok(new Set(s.ran).size === s.ran.length, () => `${at}: ${s.ran.join()} ran`);
      } finally { await s.close(); } }
  }
}

/** a port that the component requires, on which the step of M is refused */
const TURNS: [string, string] = ["contract C { message M  message N  queue 3  protocol { initial I  I ! M -> I  I ! N -> I } }\nservice S { requires c: C }", "component X for S { var n: int[0..1] = 1  on c?M { n = n + 1 }  on c?N { } }"];
/** The message that turns a unit away is the last one that its answer has, whatever is on record of those after it */
async function turned(code: Code, f: Fails): Promise<void> {
  for (const front of [false, true]) {
    const s = await served(code, "serveHttp", await program("turns", ...TURNS), front ? { authenticate: () => "SA" } : {}), got: string[] = [];
    try {
      for (const ms of [[["N", "1"]], [["M", "2"], ["N", "1"]], [["N", "1"], ["M", "2"]], [["N", "1"], ["N", "3"]]] as M[][]) { const a = await s.ask("POST", "/v0/e/c", { ...VIZ, "content-type": "application/json" }, unit(...ms)), b = JSON.parse(a.text) as { outcome: string; deliveries: { outcome: string }[] }; got.push(`${a.status} ${b.outcome}: ${b.deliveries.map((d) => d.outcome).join("+")}`); }
      f.ok(json(got) === json([TAKEN(1), "500 refused: violation", "500 refused: received+violation", TAKEN(2)]), () => `${front ? "a host that tells its callers apart" : "a plain host"}: a message, a unit whose first message is turned away before it, one whose last is, and one that is taken: ${json(got)}`);
    } finally { await s.close(); }
  }
}

// ---------------------------------------------------------------- a connection that is cut

/** what goes between two services: each request, by its number, comes to its receiver or not, and its answer whole, half or not at all; the connection is cut then */
type Cut = "passes" | "before it comes" | "before its answer" | "within its answer";
async function between(to: () => string, cuts: Cut[]): Promise<{ url: string; tries: () => number; close(): Promise<void> }> {
  let n = 0;
  const socks = new Set<net.Socket>();
  const p = net.createServer((from) => {
    socks.add(from); from.on("error", () => {}).on("close", () => socks.delete(from));
    let head = Buffer.alloc(0);
    from.on("data", (x: Buffer) => {
      head = Buffer.concat([head, x]);
      const end = head.indexOf("\r\n\r\n"), length = Number(/content-length: (\d+)/i.exec(head.toString())?.[1] ?? 0);
      if (end < 0 || head.length < end + 4 + length) return;
      const asked = head, how = cuts[n++] ?? "passes", u = new URL(to());
      head = Buffer.alloc(0);
      if (how === "before it comes") { from.destroy(); return; }
      const on = net.connect(Number(u.port), u.hostname), parts: Buffer[] = [];
      on.on("error", () => from.destroy()).on("data", (y) => parts.push(y)).on("close", () => {
        const all = Buffer.concat(parts);
        if (how === "before its answer") from.destroy(); else if (how === "within its answer") from.write(all.subarray(0, all.length - 5), () => from.destroy()); else from.end(all);
      });
      on.write(asked.toString().replace(/connection: keep-alive/i, "Connection: close"));
    });
  });
  await new Promise<void>((go) => { p.listen(0, "127.0.0.1", go); });
  return { url: `http://127.0.0.1:${(p.address() as AddressInfo).port}`, tries: () => n, close: () => new Promise((go) => { for (const x of socks) x.destroy(); p.close(() => { go(); }); }) };
}
/** two services, of which the one that sends a unit is durable: `provides`: to a port that its receiver provides, or to one that it requires (then it answers a message) */
const PAIR = (provides: boolean): { from: [string, string]; to: [string, string] } => {
  const go = "contract G { message Go  protocol { initial I  I ? Go -> I } }";
  const c = provides ? "contract C { message M  message N  queue 2  protocol { initial I  I ? M -> X  X ? N -> I } }" : "contract C { message Ask  message M  message N  queue 2  protocol { initial I  I ? Ask -> W  W ! M -> X  X ! N -> I } }";
  const takes = "var seen: int[0..99] = 0  on c?M { seen = seen * 3 + 1 }  on c?N { seen = seen * 3 + 2 }";
  return provides ? { from: [`${go}\n${c}\nservice P { provides go: G  requires c: C }`, "component X for P { on go?Go { send c!M  send c!N } }"], to: [`${c}\nservice Q { provides c: C }`, `component Y for Q { ${takes} }`] }
    : { from: [`${c}\nservice P { provides c: C }`, "component X for P { on c?Ask { send c!M  send c!N } }"], to: [`${go}\n${c}\nservice Q { provides go: G  requires c: C }`, `component Y for Q { on go?Go { send c!Ask }  ${takes} }`] };
};
interface Ends { from: Served; to: Served; tries: () => number; go(): Promise<Answer>; flight: () => number; done(): Promise<void>; close(): Promise<void> }
async function ends(code: Code, provides: boolean, how: How, cuts: Cut[], o: Record<string, unknown> = {}): Promise<Ends> {
  const p = PAIR(provides), k = String(provides);
  let to: Served, from: Served;
  const there = await between(() => to.url, cuts), back = await between(() => from.url, []);
  from = await served(code, "serveDurable", await program(`pair-from-${k}`, ...p.from), { peers: { c: there.url }, retryDelay: 15 }, { copies: () => false });
  to = await served(code, how, await program(`pair-to-${k}`, ...p.to), { peers: provides ? {} : { c: back.url }, retryDelay: 15, ...o });
  const flight = () => Object.values(from.rt.snapshot("e").in_flight as Record<string, string[]>).flat().length;
  return { from, to, tries: there.tries, flight, go: () => (provides ? from : to).ask("POST", "/v0/e/go/Go", { "content-type": "application/json" }, "{}"),
    done: async () => { for (let k = 0; k < 400 && (!there.tries() || flight() > 0); k++) await new Promise((w) => { setTimeout(w, 10); }); }, close: async () => { await from.close(); await to.close(); await there.close(); await back.close(); } };
}
async function cut(code: Code, f: Fails): Promise<void> {
  let n = 0;
  const three: Cut[] = ["before its answer", "within its answer", "before its answer"];
  for (const provides of [true, false]) for (const cuts of [[], ["before it comes"], ["before its answer"], ["within its answer"], ["before it comes", "before its answer", "before it comes", "within its answer"], three] as Cut[][]) for (const how of HOWS) {
    const s = await ends(code, provides, how, cuts), what = `${how}, a port that the receiver ${provides ? "provides" : "requires"}, cut ${cuts.join(", ") || "never"}`;
    try {
      n++;
      const first = await s.go();
      await s.done();
      f.ok(first.status === 200 && s.tries() === cuts.length + 1 && s.flight() === 0, () => `${what}: ${said(first)}; ${s.tries()} tries, ${s.flight()} in flight`);
      f.ok(s.to.rt.snapshot("e").variables.seen === 5, () => `${what}: the receiver has ${json(s.to.rt.snapshot("e").variables)}: each message once, M first, is 5`);
      const told = s.from.told.filter((x) => !(cuts.length > 2 && x.includes("is not settled after 3 tries")));
      f.ok(!told.length && !s.to.told.length, () => `${what}: told ${json(told)}, and by the receiver ${json(s.to.told)}`);
    } finally { await s.close(); }
  }
  f.said = `${n} pairs of services`;
}
/** A unit that is larger than what its receiver takes is not taken in part, and its sender is told of each message that is lost with it */
async function large(code: Code, f: Fails): Promise<void> {
  for (const provides of [true, false]) for (const how of HOWS) {
    const s = await ends(code, provides, how, [], { maxBody: 60 }), what = `${how}, a port that the receiver ${provides ? "provides" : "requires"}`;
    try {
      await s.go();
      await s.done();
      f.ok(s.flight() === 0 && s.to.rt.snapshot("e").variables.seen === 0, () => `${what}: ${s.flight()} in flight, and the receiver has ${json(s.to.rt.snapshot("e").variables)}`);
      f.ok(s.from.told.length === 1 && s.from.told[0].includes("(2 messages, the last 'e#0') is settled lost") && s.from.told[0].includes("413") && s.tries() === 3, () => `${what}: ${s.tries()} tries, and the sender is told ${json(s.from.told)}`);
      if (provides && how === "serveHttp") f.said = s.from.told[0] ?? "";
    } finally { await s.close(); }
  }
}

/** A peer that takes one message in each request, and has no path for a unit: the sender's host is told what its answer can mean, and only of a unit of several messages */
async function apart(code: Code, f: Fails): Promise<void> {
  for (const status of [404, 405, 400]) for (const several of [true, false]) {
    let asked = 0;
    const peer = nodeHttp.createServer((q, w) => { q.resume(); q.on("end", () => { asked++; w.writeHead(status === 404 && !several ? 404 : /^\/v0\/[^/]+\/[^/]+\/[^/]+$/.test(q.url ?? "") && several ? 200 : status).end(); }); });
    await new Promise<void>((go) => { peer.listen(0, "127.0.0.1", go); });
    const [service, component] = PAIR(true).from;
    const s = await served(code, "serveDurable", await program(`apart-${String(several)}`, service, several ? component : component.replace("  send c!N", "")), { peers: { c: `http://127.0.0.1:${(peer.address() as AddressInfo).port}` }, retryDelay: 5 });
    try {
      await s.ask("POST", "/v0/e/go/Go", { "content-type": "application/json" }, "{}");
      for (let k = 0; k < 400 && !s.told.length; k++) await new Promise((w) => { setTimeout(w, 10); });
      const why = several && status !== 400, what = `${status} to ${several ? "a unit of two messages" : "a message alone"}`;
      f.ok(asked === 3 && s.told.length === 1 && s.told[0].includes(`is settled lost, no receiver having taken it: the last answer ${status}`) && s.told[0].includes("takes one message in each request") === why, () => `${what}: ${asked} requests, and the host is told ${json(s.told)}`);
      if (why) f.said = s.told[0] ?? "";
    } finally { await s.close(); peer.closeAllConnections(); await new Promise<void>((go) => { peer.close(() => { go(); }); }); }
  }
}

/** A unit whose second message is on record at its receiver, and not the first: nothing of it runs (`records`), and no later answer says more. Its sender keeps it, hands it no more in its run, whatever wakes it,
 *  and tells its host once how the wait ends. `other`: a 500 that does not say so is no reason to hold the unit */
async function held(code: Code, f: Fails): Promise<void> {
  const { from: mine, to: its } = PAIR(true), pause = (ms: number) => new Promise<void>((go) => { setTimeout(go, ms); });
  for (const front of [false, true]) for (const other of [false, true]) {
    const to = await served(code, "serveHttp", await program("held-to", ...its), front ? { authenticate: () => "SA" } : {}), what = `${front ? "a host that tells its callers apart" : "a plain host"}${other ? ", another 500 first" : ""}`;
    let asked = 0;
    // (the first try brings its receiver the second message alone, and gets no answer; or it gets a 500 of another server, and its receiver nothing)
    const peer = nodeHttp.createServer((q, w) => { const parts: Buffer[] = []; q.on("data", (x: Buffer) => parts.push(x)); q.on("end", () => { void (async () => {
      const text = Buffer.concat(parts).toString(), first = asked++ === 0;
      if (first && other) { w.writeHead(500, { "content-type": "application/json" }).end('{"outcome":"error","error":"no"}'); return; }
      const a = await to.ask("POST", q.url!, { "content-type": "application/json", "viz-store": String(q.headers["viz-store"]), "viz-generation": String(q.headers["viz-generation"]) }, first ? json({ messages: (JSON.parse(text) as { messages: unknown[] }).messages.slice(1) }) : text);
      if (first) q.socket.destroy(); else w.writeHead(a.status, { "content-type": "application/json" }).end(a.text);
    })().catch(() => { q.socket.destroy(); }); }); }); // (a sender that hands on and on has a request under way when the two are closed)
    await new Promise<void>((go) => { peer.listen(0, "127.0.0.1", go); });
    const from = await served(code, "serveDurable", await program("held-from", ...mine), { peers: { c: `http://127.0.0.1:${(peer.address() as AddressInfo).port}` }, retryDelay: 5 }, { copies: () => false });
    const flight = () => Object.values(from.rt.snapshot("e").in_flight as Record<string, string[]>).flat().length;
    try {
      await from.ask("POST", "/v0/e/go/Go", { "content-type": "application/json" }, "{}");
      for (let k = 0; k < 400 && asked < 2; k++) await pause(10);
      await pause(150); // (some thirty hand-offs, for a sender that made one after each `retryDelay`)
      from.rt.wake("e");
      await pause(30);
      if (other) { f.ok(asked === 2 && flight() === 0 && !from.told.length && to.rt.snapshot("e").variables.seen === 5, () => `${what}: ${asked} requests, ${flight()} in flight, the receiver has ${json(to.rt.snapshot("e").variables)}, and the host is told ${json(from.told)}`); continue; }
      const unit = /500 runtime\.recorded_not_run.*the unit is (\S+) \(its messages: .*settleUnit/.exec(from.told[0] ?? "")?.[1];
      f.ok(asked === 2 && flight() === 2 && from.told.length === 1 && unit !== undefined && to.rt.snapshot("e").variables.seen === 0, () => `${what}: ${asked} requests, ${flight()} in flight, the receiver has ${json(to.rt.snapshot("e").variables)}, and the host is told ${json(from.told.slice(0, 3))}`);
      if (unit !== undefined) from.rt.settleUnit("e", { unit, as: "taken", reason: "a test", log: () => {} });
      f.ok(flight() === 0, () => `${what}: ${flight()} in flight once the operator settled ${String(unit)}`);
      f.said = from.told[0] ?? "";
    } finally { await from.close(); await to.close(); peer.closeAllConnections(); await new Promise<void>((go) => { peer.close(() => { go(); }); }); }
  }
}

/** The word of `serveHttp` has no fencing headers, so anything on the way can say it. A unit is held by it only where `serveHttp` can have said it: one of several messages, on a port on which no VIZ store has
 *  answered by then. Anywhere else such a 500 says nothing, as any other, and the unit is handed again. `peer`: when the answer of a VIZ store to another conversation comes, before the unit or while its request is under way */
async function bare(code: Code, f: Fails): Promise<void> {
  const [service, component] = [`type K = opaque
contract C { key k: K  message M  message N  queue 4  protocol { initial I  I ? M -> P  P ? N -> E } }
contract Adm { message Ask(k: K)  protocol { initial I  I ? Ask -> I } }
service S { requires c: C max 5  provides adm: Adm }`, "component X for S { on adm?Ask(k) { send c[k]!M  send c[k]!N } }"];
  for (const { several, peer, holds } of [{ several: true, holds: true }, { several: false, holds: false }, { several: true, peer: "before", holds: false }, { several: true, peer: "under way", holds: false }]) {
    let asked = 0, other = 0;
    const what = `${several ? "a unit" : "a message alone"}${peer ? `, a VIZ store answers another conversation ${peer === "before" ? "before it" : "while its request is under way"}` : ""}`;
    const until = async (is: () => boolean) => { for (let k = 0; k < 400 && !is(); k++) await new Promise((w) => { setTimeout(w, 5); }); return is(); };
    const flight = () => Object.values(s.rt.snapshot("e").in_flight as Record<string, string[]>).flat().length, ask = (k: string) => s.ask("POST", "/v0/e/adm/Ask", { "content-type": "application/json" }, json({ k }));
    const server = nodeHttp.createServer((q, w) => { const parts: Buffer[] = []; q.on("data", (x: Buffer) => parts.push(x)); q.on("end", () => { void (async () => {
      const its = String(q.headers["conversation-key"]).includes("#a"), ms = (JSON.parse(Buffer.concat(parts).toString() || "{}") as { messages?: unknown[] }).messages, mine = several ? 2 : 1;
      if (its) asked++; else other++;
      if (its && asked === 1) {
        if (peer === "under way") { await ask("#b"); await until(() => flight() === mine); }
        w.writeHead(500, { "content-type": "application/json" }).end('{"outcome":"error","code":"runtime.recorded_not_run"}');
        return;
      }
      w.writeHead(200, { "content-type": "application/json", "viz-store": "R", "viz-generation": "1" }).end(json(ms ? { outcome: "taken", deliveries: ms.map(() => ({ outcome: "received" })) } : { outcome: "received" }));
    })().catch(() => { q.socket.destroy(); }); }); });
    await new Promise<void>((go) => { server.listen(0, "127.0.0.1", go); });
    const s = await served(code, "serveDurable", await program(`bare-${String(several)}`, service, several ? component : component.replace("  send c[k]!N", "")), { peers: { c: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }, retryDelay: 5 }, { copies: () => false });
    try {
      if (peer === "before") { await ask("#b"); await until(() => flight() === 0); }
      await ask("#a");
      await until(() => (holds ? s.told.length > 0 : flight() === 0));
      await new Promise((w) => { setTimeout(w, 60); }); // (some ten hand-offs, for a sender that made one after each `retryDelay`)
      const held = s.told.length === 1 && s.told[0].includes("500 runtime.recorded_not_run") && s.told[0].includes("settleUnit");
      f.ok(other >= (peer ? 1 : 0) && (holds ? asked === 1 && flight() === 2 && held : asked === 2 && flight() === 0 && !s.told.length), () => `${what}: ${asked} requests of it and ${other} of the other, ${flight()} in flight, and the host is told ${json(s.told)}`);
    } finally { await s.close(); server.closeAllConnections(); await new Promise<void>((go) => { server.close(() => { go(); }); }); }
  }
}

const GATES = { same, clients, records, turned, cut, held, bare, large, apart };
type Gate = keyof typeof GATES;
const WHAT: Record<Gate, string> = {
  same: "serveHttp answers a unit as serveDurable does, tells its host the same and leaves the same", clients: "a client that is no durable runtime is answered as before, to the byte; a durable sender with 200, and from its record",
  records: "a unit that is on record in part: the rest runs, and no message runs again", turned: "the message that turns a unit away is the last one of its answer", cut: "a connection that is cut: the unit is taken once, in its order, and nobody is told of a loss or a copy", large: "a unit larger than its receiver takes is lost whole, and its sender is told",
  held: "a unit of which its receiver has a later message on record, and not an earlier one: it is handed once, and the sender's host is told how the wait ends",
  bare: "a 500 with no fencing headers and the word of serveHttp: a unit is held by it only where serveHttp can have said it",
  apart: "a peer that has no path for a unit: the sender's host is told what its answer can mean",
};

// ---------------------------------------------------------------- the mutations

type Mu = Mutation & { by: Gate };
const mu = (by: Gate, file: "http.ts" | "http-frontend.ts" | "index.ts", name: string, from: string, to: string): Mu => ({ by, name, file: `runtime/${file}`, from, to });
const MUTATIONS: Mu[] = [
  mu("same", "http.ts", "serveHttp has no route for a unit", "m = single ?? UNIT_PATH.exec(path);", "m = single;"),
  mu("same", "http.ts", "a unit on a port with 'dead_letter' is taken", "      if (!single && runtime.service.broker?.[port]?.deadLetter !== undefined) { reply(404, noUnits(port)); return; }\n", ""),
  mu("same", "http-frontend.ts", "the same, for a host that tells its callers apart", "u ? !broker?.letters :", "u ? true :"),
  mu("same", "http-frontend.ts", "a unit that is deferred says that it is refused", "late ? \"deferred\" : a?.turned", "a?.turned"),
  mu("same", "http-frontend.ts", "the answers of a unit that is refused are kept", "if (d && a!.outcome === \"taken\" &&", "if (d &&"),
  mu("same", "http.ts", "a host with no 'onViolation' does not hear of a unit that is refused", "        for (const d of a.met) tellRefused(opts, told, d, path, { method: \"POST\", entity, port, event: msg });\n", ""),
  mu("same", "http.ts", "two messages of a unit have one id", "  if (new Set(msgs.map((x) => x.id)).size !== msgs.length) throw new BadMessage(\"the messages of a unit have different ids\");\n", ""),
  mu("same", "index.ts", "the refusal of an instance key names the runtime of the unit", "view.self = () => this;", ""),
  mu("clients", "http-frontend.ts", "every client is a durable sender", "=> typeof h[\"viz-store\"] === \"string\" && h[\"viz-store\"] !== \"\" &&", "=> true || typeof h[\"viz-store\"] === \"string\" && h[\"viz-store\"] !== \"\" &&"),
  mu("clients", "http-frontend.ts", "a generation of any form is a durable sender's", "/^[1-9][0-9]*$/.test(h[\"viz-generation\"])", "h[\"viz-generation\"] !== \"-\""),
  mu("clients", "http.ts", "a message of a durable sender that is turned away is answered as a client's", "reply(durable && (status === 409 || status === 429) ? 200 : status, body", "reply(status, body"),
  mu("clients", "http-frontend.ts", "the same, for a host that tells its callers apart", "answer(durable && (status === 409 || status === 429) ? 200 : status, bodyOf(d)", "answer(status, bodyOf(d)"),
  mu("clients", "http-frontend.ts", "the answer of a message that is turned away on a port that the component requires is not kept", "{ retry: id, always: true }", "{ retry: id }"),
  mu("records", "http-frontend.ts", "each answer of a unit is dropped by itself", "const had = of.get(slot)?.unit ?? unit;", "const had: KeptUnit = { n: 0 };"),
  mu("records", "http-frontend.ts", "a message with no record runs before one that has one", "  if (provided && !broker && rest.length && its.slice(its.indexOf(rest[0])).some((x) => x.was)) return { status: 500, body: UNIT_NOT_RUN, headers: {}, met: [] };\n", ""),
  mu("records", "http-frontend.ts", "an id with another content is no reason to refuse a unit", "  if (its.some((x) => x.was?.other)) return { status: 409, body: UNIT_REUSE, headers: {}, met: [] };\n", ""),
  mu("records", "http-frontend.ts", "a unit that is on record in part runs whole", "return { m: { msg, values, id }, was: again ? undefined : was, keep };", "return { m: { msg, values, id }, was: again || (was && !was.other && !u.msgs.every((x) => kept(place, unitNames(x.id, provided), conv, x.content, unit).was)) ? undefined : was, keep };"),
  mu("turned", "http-frontend.ts", "what is on record after the message that turned the unit away is told too", "    if (d && d === a!.turned) break;", ""),
  mu("large", "http.ts", "a body over the limit is read all the same", "readBody(req, maxBody, safe, () => { reply(413", "readBody(req, Infinity, safe, () => { reply(413"),
  mu("apart", "http.ts", "a host is not told what a 404 to a unit can mean", "!r.from && h.messages.length > 1 && (r.status === 404 || r.status === 405) ?", "false ?"),
  mu("apart", "http.ts", "a host is told so of a message alone too", "!r.from && h.messages.length > 1 && (r.status === 404", "!r.from && (r.status === 404"),
  mu("apart", "http.ts", "a host is told so of every answer", "h.messages.length > 1 && (r.status === 404 || r.status === 405) ?", "h.messages.length > 1 ?"),
  mu("held", "http.ts", "a unit that serveHttp cannot answer is handed again for ever", "=== RECORDED_NOT_RUN && (r.from || (h.messages.length > 1 && runtime.peerOn(h.entity, h.queue.port) === undefined))) {", "=== RECORDED_NOT_RUN && r.from) {"),
  mu("held", "http.ts", "every 500 with no fencing headers holds its unit", "if (r.status === 500 && codeOf(r) === RECORDED_NOT_RUN && (r.from ||", "if (r.status === 500 && (r.bare || codeOf(r) === RECORDED_NOT_RUN) && (r.from ||"),
  mu("bare", "http.ts", "a message alone is held by the word of serveHttp, which never says it of one", "(r.from || (h.messages.length > 1 && runtime.peerOn(", "(r.from || (runtime.peerOn("),
  mu("bare", "http.ts", "a unit is held by that word on a port on which a VIZ store answers", "(h.messages.length > 1 && runtime.peerOn(h.entity, h.queue.port) === undefined))) {", "h.messages.length > 1)) {"),
  mu("bare", "http.ts", "the same, where that store has answered since the request left", "runtime.peerOn(h.entity, h.queue.port) === undefined))) {", "h.peer === undefined))) {"),
  mu("cut", "http-frontend.ts", "the answers of a unit are not kept", "if (d && a!.outcome === \"taken\" && !(broker && noStep(d))) keep(", "if (!d) keep("),
];

const only = process.argv.indexOf("--only") >= 0 ? process.argv[process.argv.indexOf("--only") + 1] : undefined;
let failures = 0, passes = 0;
const line = (ok: boolean, what: string): void => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const run = async (gate: Gate, code: Code): Promise<Fails> => { const f = new Fails(); try { await GATES[gate](code, f); } catch (e) { f.bad.push(`threw ${String((e as Error)?.stack ?? e).slice(0, 400)}`); } return f; };
const t0 = performance.now();
console.log("[a unit over HTTP]");
const source: Code = { H: await import("../src/runtime/http-store.js"), S: await import("../src/runtime/store/index.js") };
for (const gate of Object.keys(GATES) as Gate[]) {
  if (only && only !== gate) continue;
  const t = performance.now(), f = await run(gate, source);
  line(!f.bad.length, `${WHAT[gate]}${f.bad.length ? ` (${f.bad.length} wrong):\n       ${f.bad.slice(0, 5).join("\n       ").slice(0, 4_000)}` : `${f.said ? `: ${f.said}` : ""} (${((performance.now() - t) / 1000).toFixed(1)} s)`}`);
}
const its = MUTATIONS.filter((m) => !only || m.by === only);
console.log(`[the mutations: each must fail its check (${its.length})]`);
await eachMutant([{ name: "none", file: "runtime/http.ts", from: "export async function serveHttp(", to: "export async function serveHttp(", by: "same" } as Mu, ...its], async (m, _check, loadFile) => {
  const code: Code = { H: await loadFile("runtime/http-store.ts") as never, S: await loadFile("runtime/store/index.ts") as never };
  // (a copy with nothing changed passes them all: what fails a mutation is the mutation)
  if (m.name === "none") { const bad: string[] = []; for (const g of new Set(its.map((x) => x.by))) bad.push(...(await run(g, code)).bad.map((x) => `${g}: ${x}`)); line(!bad.length, `a copy with nothing changed passes${bad.length ? `, but: ${bad[0].slice(0, 600)}` : ""}`); return; }
  const f = await run((m as Mu).by, code);
  line(f.bad.length > 0, `${m.name}: ${f.bad.length ? `found (${(m as Mu).by}: ${f.bad[0].replace(/\s+/g, " ").slice(0, 200)})` : `NOT FOUND by ${(m as Mu).by}`}`);
}, true, false);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* it is of the system's temporary folder */ }
console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
process.exit(failures ? 1 : 0);
