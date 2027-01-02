// A unit over HTTP (`POST /v0/{entity}/{port}`; docs/design/durable-l0.md, L0-F16 and L0-F27): the messages that one step of a durable runtime sends on one queue, given
// to either adapter. serveHttp and serveDurable give the same answers to the same requests, on every kind of port, with and without a host that tells its
// callers apart; a unit whose answer is lost is answered again, and runs once; and nothing changes for a client that is no durable runtime.
//
//   npx tsx test/unit-http.ts   the checks, and then the mutations: each must fail its check
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import nodeHttp from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import type * as HttpT from "../src/runtime/http-store.js";
import type * as StoreT from "../src/runtime/store/index.js";
import type * as HooksT from "../src/runtime/hooks.js";
import { type Mutation, eachMutant } from "./mutant.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Code { H: typeof HttpT; S: typeof StoreT; K: typeof HooksT }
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
interface Served { url: string; rt: Any; told: string[]; idle(): Promise<void>; ask(method: string, target: string, headers?: Record<string, string>, body?: string): Promise<Answer>; close(o?: { stop?: false }): Promise<void> }
/** the fencing headers of a durable sender */
const VIZ = { "viz-store": "SA", "viz-generation": "1" };
async function served({ H, S }: Code, how: How, g: Any, o: Record<string, unknown> = {}, rt: Record<string, unknown> = {}): Promise<Served> {
  const told: string[] = [];
  const hooks = { clock: () => 1_000, onBreach: (_e: string, b: string[]) => { told.push(...b.map((x) => `breach ${x}`)); }, onViolation: (_e: string, v: Any) => { told.push(`violation ${v.kind as string}`); }, onNotice: (x: string) => { if (!x.startsWith("peerAuth")) told.push(`notice ${named(x)}`); }, onUnknown: () => {} };
  // (a getter of `rt` stays one)
  const withAll = <T extends object>(to: T, from: object): T => Object.defineProperties(to, Object.getOwnPropertyDescriptors(from)) as T;
  withAll(hooks, rt);
  const more = { peers: {}, onRequestError: (e: unknown) => { told.push(`error ${String((e as Error)?.message ?? e)}`); }, ...o };
  const s: Any = how === "serveHttp" ? await H.serveHttp(g, hooks as never, more as never) : await H.serveDurable(g, withAll({ store: new S.MemoryStore(), generation: 1, peerAuth: "none", ...more }, hooks) as never);
  const agent = new nodeHttp.Agent({ keepAlive: true });
  return {
    url: s.url, rt: s.runtime, told, idle: () => s.idle(), close: async (o) => { agent.destroy(); await s.close(o); },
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
        told[how] = s.told.filter((x) => !/^notice a (hand-off|request with the fencing headers)/.test(x)).map((x) => x.replace('id "\\n[', 'id "[').replace(/^(breach message_lost: .*id ")\w+:[0-9a-f]+-[0-9a-f]+:/, "$1")).sort();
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

/** a step that finds a deadline passed beyond its lag, and arms a timer: the host is told of the breach, and asked for the timer, once the step is taken */
const LATE: [string, string] = ["contract G { message Go  protocol { initial I  I ? Go -> I } }\nservice S { provides go: G  time { timer lag 1ms } }", "component X for S { var n: int[0..99] = 0  timer t  on go?Go { n = n + 1  start t after 5ms }  on t { } }"];
/** What throws once a step is taken takes nothing of it back: the answer says what was taken and is kept, so what comes again runs no more, and the host is told what threw */
async function despite(code: Code, f: Fails): Promise<void> {
  const g = await program("late", ...LATE), CUT = "Maximum call stack size exceeded";
  let runs = 0;
  for (const how of HOWS) for (const front of [false, true]) for (const many of [false, true]) for (const what of ["onBreach", "onOccurrences", "the runtime itself"]) {
    // (the durable runtime keeps nothing of a step that its own error cut, and has no onOccurrences)
    if (how === "serveDurable" && what !== "onBreach") continue;
    let now = 0, armed = false;
    const down = () => { if (armed) throw new Error("the host is down"); return undefined; }, host: Record<string, unknown> = { clock: () => now, schedule: () => {}, unschedule: () => {}, onBreach: () => {} };
    if (what !== "the runtime itself") Object.defineProperty(host, what, { get: down, enumerable: true });
    const s = await served(code, how, g, front ? { cors: { origins: [PAGE] } } : {}, host), n = () => s.rt.snapshot("e").variables.n as number;
    const ask = async (...ids: string[]) => { const a = many ? await s.ask("POST", "/v0/e/go", {}, unit(...ids.map((id): M => ["Go", id]))) : await s.ask("POST", "/v0/e/go/Go", { "message-id": ids[0] }, "{}"); return `${a.status}${a.headers["idempotent-replayed"] === "true" ? " from its record" : ""} ${(JSON.parse(a.text) as { outcome: string }).outcome}, n is ${n()}`; };
    try {
      await ask("1", "2");
      now = 1_000; armed = true; s.told.splice(0);
      // (an error of the engine as the runtime gives the host a timer: the step is on the instance by then. The steps of a unit are made on a runtime of its own, which gives nothing)
      const hand = s.rt.hand as (...a: unknown[]) => unknown;
      if (what === "the runtime itself") s.rt.hand = function (this: unknown, ...a: unknown[]) { if (this === s.rt) throw new RangeError(CUT); return hand.apply(this, a); };
      const got = [await ask("3", "4")];
      if (what === "the runtime itself") delete s.rt.hand;
      armed = false;
      got.push(await ask("3", "4"));
      const k = many ? 2 : 1, word = many ? "taken" : "received", want = [`200 ${word}, n is ${2 * k}`, `200 from its record ${word}, n is ${2 * k}`], tells = s.told.filter((x) => x.startsWith("error") && x.includes(what === "the runtime itself" ? CUT : `${what} threw the host is down`)), at = `${how}${front ? " for the pages of an origin" : ""}, ${what} throws once ${many ? "a unit" : "a message"} is taken`;
      runs++;
      f.ok(json(got) === json(want), () => `${at}: ${json(got)}, not ${json(want)}`);
      f.ok(tells.length === 1, () => `${at}: the host is told ${json(s.told)}`);
    } finally { await s.close(); }
  }
  f.said = `${runs} runs`;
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
    done: async () => { await until(() => there.tries() > 0 && flight() === 0); }, close: async () => { await from.close(); await to.close(); await there.close(); await back.close(); } };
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
      const notes = s.from.told.filter((x) => !/^breach message_lost: the [MN] was lost/.test(x));
      f.ok(notes.length === 1 && s.from.told.length === 3 && notes[0].includes("(2 messages, the last 'e#0') is settled lost") && notes[0].includes("413") && s.tries() === 3, () => `${what}: ${s.tries()} tries, and the sender is told ${json(s.from.told)}`);
      if (provides && how === "serveHttp") f.said = notes[0] ?? "";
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
      await until(() => s.told.length > (several ? 2 : 1));
      const notes = s.told.filter((x) => !/^breach message_lost: the [MN] was lost/.test(x)), why = several && status !== 400, what = `${status} to ${several ? "a unit of two messages" : "a message alone"}`;
      f.ok(asked === 3 && notes.length === 1 && s.told.length === (several ? 3 : 2) && notes[0].includes(`is settled lost, no receiver having taken it: the last answer ${status}`) && notes[0].includes("takes one message in each request") === why, () => `${what}: ${asked} requests, and the host is told ${json(s.told)}`);
      if (why) f.said = notes[0] ?? "";
    } finally { await s.close(); peer.closeAllConnections(); await new Promise<void>((go) => { peer.close(() => { go(); }); }); }
  }
}

/** A unit whose second message is on record at its receiver, and not the first: nothing of it runs (`records`), and no later answer says more. Its sender keeps it, hands it no more in its run, whatever wakes it,
 *  and tells its host once how the wait ends. `other`: a 500 that does not say so is no reason to hold the unit */
async function held(code: Code, f: Fails): Promise<void> {
  const { from: mine, to: its } = PAIR(true);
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
      await until(() => asked > 1 && (other ? flight() === 0 : from.told.length > 0));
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

/** A message alone whose `dedup` record has gone at its receiver, a `serveHttp`, before the next try of it (L0-F29): it is not run again. Its sender, which had no answer to the first try, keeps it, hands it no more in its run, and tells its host once.
 *  (A `serveHttp` as the sender has each of its messages settled by this answer: the gate `answers` of http-sender.ts) */
async function lone(code: Code, f: Fails): Promise<void> {
  const c = "contract C { message M(n: int[0..9])  order none  queue 2  protocol { initial I  I ? M -> I } }";
  for (const front of [false, true]) {
    const what = front ? "a host that tells its callers apart" : "a plain host", to = await served(code, "serveHttp", await program("lone-to", `${c}\nservice Q { provides c: C dedup  faults { dup 1 on c } }`, "component Y for Q { var seen: int[0..999] = 0  on c?M(n) { seen = min(seen + 1, 999) } }"), front ? { authenticate: () => "SA" } : {});
    let asked = 0;
    // (the first try is taken, its answer is lost, and 70 messages of others come before the next)
    const peer = await stub(async (n, _ms, _size, _key) => { asked = n; const a = await to.ask("POST", "/v0/e/c/M", { "content-type": "application/json", "message-id": "m" }, '{"n":1}'); if (n > 1) return { status: a.status, body: a.text }; for (let k = 0; k < 70; k++) await to.ask("POST", "/v0/e/c/M", { "content-type": "application/json", "message-id": `o${k}` }, '{"n":2}'); throw new Error("lost"); });
    const from = await served(code, "serveDurable", await program("lone-from", `contract G { message Go  protocol { initial I  I ? Go -> I } }\n${c}\nservice P { provides go: G  requires c: C  faults { dup 1 on c } }`, "component X for P { on go?Go { send c!M(1) } }"), { peers: { c: peer.url }, retryDelay: 5 }, { copies: () => false });
    try {
      await from.ask("POST", "/v0/e/go/Go", { "content-type": "application/json" }, "{}");
      await until(() => from.told.length > 0);
      await pause(150); // (some thirty hand-offs, for a sender that made one after each `retryDelay`)
      const breaches = to.told.filter((t) => /breach a copy of .* not run \(Q10\)/.test(t)).length, unit = /500 runtime\.recorded_not_run.*the unit is (\S+) .*settleUnit/.exec(from.told[0] ?? "")?.[1];
      f.ok(asked === 2 && inFlight(from) === 1 && from.told.length === 1 && unit !== undefined && breaches === 1 && to.rt.snapshot("e").variables.seen === 71, () => `${what}: ${asked} requests, ${inFlight(from)} in flight, the receiver took ${json(to.rt.snapshot("e").variables)} and told ${json(to.told.slice(0, 2))}, and the sender's host is told ${json(from.told.slice(0, 2))}`);
      f.said = from.told[0] ?? "";
    } finally { await from.close(); await to.close(); await peer.close(); }
  }
}

/** a server that the test answers for. `on`: what it answers to its request of a number, whose messages these are, in a body of that size, on that conversation */
interface Reply { status?: number; body: string; headers?: Record<string, string> }
async function stub(on: (n: number, ms: { id: string }[], size: number, key: string) => Reply | Promise<Reply>): Promise<{ url: string; asked: () => number; joined(): Promise<number>; close(): Promise<void> }> {
  let asked = 0, joined = 0, own = 0;
  const server = nodeHttp.createServer((q, w) => { if (q.method === "GET") { w.end(); return; } const parts: Buffer[] = []; q.on("data", (x: Buffer) => parts.push(x)); q.on("end", () => { void (async () => {
    const raw = Buffer.concat(parts), r = await on(++asked, (JSON.parse(raw.toString() || "{}") as { messages?: { id: string }[] }).messages ?? [{ id: String(q.headers["message-id"]) }], raw.length, String(q.headers["conversation-key"]));
    w.writeHead(r.status ?? 200, { "content-type": "application/json", ...r.headers }).end(r.body);
  })().catch(() => { q.socket.destroy(); }); }); });
  server.on("connection", () => { joined++; });
  await new Promise<void>((go) => { server.listen(0, "127.0.0.1", go); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  /** the connections made to it until now: all of them are counted once one made after them, its own, has its answer */
  const made = async (): Promise<number> => { own++; await new Promise<void>((go, no) => { nodeHttp.get(url, { agent: false }, (r) => { r.resume().on("end", go); }).on("error", no); }); return joined - own; };
  return { url, asked: () => asked, joined: made, close: () => new Promise<void>((go) => { server.closeAllConnections(); server.close(() => { go(); }); }) };
}
const pause = (ms: number) => new Promise<void>((go) => { setTimeout(go, ms); });
/** what a test waits for before its next act. (A fixed `pause` is there only to see that nothing more comes: what it stands for is not known to have come on a slow machine. It looks a number of times, so a stall of the machine does not end it) */
const until = async (is: () => boolean): Promise<boolean> => { const t = performance.now(); for (let k = 0; !is() && (k < 300 || performance.now() - t < 5_000); k++) await pause(5); return is(); };
/** whether the sender has read an answer that turned away the unit it has in flight: its hand-off says so (`HandOff.away`), and waits for its next try from then on */
const readAway = (s: Served): boolean => [...(s.rt as { mems: Map<string, { pubs: Map<string, { h?: { away?: unknown } }> }> }).mems.values()].some((m) => [...m.pubs.values()].some((p) => p.h?.away !== undefined));
/** the timers of an hour or more that are armed from now on and keep the process alive: `left`, those neither over nor cleared */
function longTimers(): { left: () => number; end: () => void } {
  const { setTimeout: set, clearTimeout: clear } = globalThis, armed = new Set<NodeJS.Timeout>();
  globalThis.setTimeout = ((go: (...a: unknown[]) => void, ms = 0, ...a: unknown[]) => { const h = set(() => { armed.delete(h); go(...a); }, ms); if (ms >= 3_600_000) armed.add(h); return h; }) as typeof setTimeout;
  globalThis.clearTimeout = ((h?: NodeJS.Timeout) => { armed.delete(h!); clear(h); }) as typeof clearTimeout;
  return { left: () => [...armed].filter((h) => h.hasRef()).length, end: () => { globalThis.setTimeout = set; globalThis.clearTimeout = clear; } };
}
const inFlight = (s: Served): number => Object.values(s.rt.snapshot("e").in_flight as Record<string, string[]>).flat().length;
const tookAll = (ms: { id: string }[]): string => json(ms.length > 1 ? { outcome: "taken", deliveries: ms.map(() => ({ outcome: "received" })) } : { outcome: "received" });

const REFUSED = '{"outcome":"refused","deliveries":[{"outcome":"received"},{"outcome":"violation","violation":{"kind":"property"}}]}', VIOLATED = '{"outcome":"violation","violation":{"kind":"property"}}', NOT_RUN = '{"outcome":"error","code":"runtime.recorded_not_run"}';
/** The words of `serveHttp` have no fencing headers, so anything on the way can say them. They are taken only where `serveHttp` can have said them: on a port on which no VIZ store has answered by then, and in the form that it
 *  gives them. By `runtime.recorded_not_run` a unit is held, of one message too; by "refused", of a unit whose last delivery is a violation, and "violation", of a message alone, it is known that nothing was taken, and the next try is
 *  no copy. Anywhere else such a 500 says nothing, as any other, and the unit is handed again as one that may have come. `peer`: when the answer of a VIZ store to another conversation comes, before the unit or while its request is under way */
async function bare(code: Code, f: Fails): Promise<void> {
  const [service, component] = [`type K = opaque
contract C { key k: K  message M  message N  queue 4  protocol { initial I  I ? M -> P  P ? N -> E } }
contract Adm { message Ask(k: K)  protocol { initial I  I ? Ask -> I } }
service S { requires c: C max 5  provides adm: Adm }`, "component X for S { on adm?Ask(k) { send c[k]!M  send c[k]!N } }"];
  type As = "held" | "not taken" | "unknown";
  const rows: { several: boolean; says: string; as: As; peer?: string; status?: number; headers?: Record<string, string>; what?: string }[] = [
    { several: true, says: NOT_RUN, as: "held" }, { several: false, says: NOT_RUN, as: "held" }, { several: true, says: NOT_RUN, peer: "before", as: "unknown" }, { several: false, says: NOT_RUN, peer: "before", as: "unknown" }, { several: true, says: NOT_RUN, peer: "under way", as: "unknown" },
    { several: true, says: NOT_RUN, headers: { "viz-store": "R" }, what: "half of the fencing headers", as: "unknown" },
    { several: true, says: REFUSED, as: "not taken" }, { several: false, says: VIOLATED, as: "not taken" }, { several: true, says: REFUSED, peer: "before", as: "unknown" }, { several: true, says: REFUSED, peer: "under way", as: "unknown" }, { several: false, says: VIOLATED, peer: "before", as: "unknown" },
    { several: true, says: REFUSED, headers: { "viz-store": "R" }, what: "half of the fencing headers", as: "unknown" }, { several: true, says: REFUSED, status: 502, as: "unknown" }, { several: false, says: VIOLATED, status: 502, as: "unknown" },
    { several: true, says: VIOLATED, as: "unknown" }, { several: false, says: REFUSED, as: "unknown" }, { several: true, says: '{"outcome":"refused"}', as: "unknown" }, { several: true, says: '{"outcome":"refused","deliveries":[{"outcome":"violation"},{"outcome":"received"}]}', as: "unknown" }, { several: true, says: '{"outcome":"error","error":"the step failed"}', as: "unknown" }, { several: false, says: '{"outcome":"error","error":"the step failed"}', as: "unknown" },
  ];
  for (const { several, peer, says, as, status = 500, headers, what: more } of rows) {
    let mine = 0, other = 0, unknown = 0;
    const what = `${several ? "a unit" : "a message alone"}, ${status} ${says}${more ? `, ${more}` : ""}${peer ? `, a VIZ store answers another conversation ${peer === "before" ? "before it" : "while its request is under way"}` : ""}`;
    const ask = (k: string) => s.ask("POST", "/v0/e/adm/Ask", { "content-type": "application/json" }, json({ k }));
    const server = await stub(async (_n, ms, _size, key) => {
      const its = key.includes("#a");
      if (its) mine++; else other++;
      if (!its || mine > 1) return { body: tookAll(ms), headers: { "viz-store": "R", "viz-generation": "1" } };
      if (peer === "under way") { await ask("#b"); await until(() => inFlight(s) === ms.length); }
      return { status, body: says, headers };
    });
    const s = await served(code, "serveDurable", await program(`bare-${String(several)}`, service, several ? component : component.replace("  send c[k]!N", "")), { peers: { c: server.url }, retryDelay: 5 }, { copies: () => false, onUnknown: () => { unknown++; } });
    try {
      if (peer === "before") { await ask("#b"); await until(() => inFlight(s) === 0); }
      await ask("#a");
      await until(() => (as === "held" ? s.told.length > 0 : inFlight(s) === 0));
      await pause(60); // (some ten hand-offs, for a sender that made one after each `retryDelay`)
      const held = s.told.length === 1 && s.told[0].includes("500 runtime.recorded_not_run") && s.told[0].includes("settleUnit");
      f.ok(other === (peer ? 1 : 0) && (as === "held" ? mine === 1 && inFlight(s) === (several ? 2 : 1) && held && unknown === 1 : mine === 2 && inFlight(s) === 0 && !s.told.length && unknown === (as === "unknown" ? 1 : 0)), () => `${what}: ${mine} requests of it and ${other} of the other, ${inFlight(s)} in flight, ${unknown} times unknown, and the host is told ${json(s.told)}; and it is ${as}`);
    } finally { await s.close(); await server.close(); }
  }
  f.said = `${rows.length} answers`;
}

/** A step that a `serveHttp` refuses at each try: its sender takes the word that nothing was taken. No copy is counted, no breach is told and nothing is given up; the waits grow, and the host is told once, at the third try, how to end them.
 *  When the step can be taken, it is, once */
async function refusals(code: Code, f: Fails): Promise<void> {
  const go = "contract G { message Go  protocol { initial I  I ? Go -> I } }", c = "contract C { message M  message N  queue 2  protocol { initial I  I ? M -> X  X ? N -> I } }";
  const sends = (several: boolean) => program(`refusals-from-${String(several)}`, `${go}\n${c}\nservice P { provides go: G  requires c: C }`, `component X for P { on go?Go { send c!M${several ? "  send c!N" : ""} } }`);
  for (const front of [false, true]) for (const several of [true, false]) {
    const fails = several ? "N" : "M", at: number[] = [], what = `${several ? "a unit" : "a message alone"}, ${front ? "a host that tells its callers apart" : "a plain host"}`;
    let unknown = 0;
    const to = await served(code, "serveHttp", await program(`refusals-to-${fails}`, `${c}\ncontract A { message Free  protocol { initial I  I ? Free -> I } }\nservice Q { provides c: C  provides adm: A }`, `component Y for Q { var full: int[0..1] = 1  var ran: int[0..99] = 0  on c?${fails} { full = full + 1  ran = ran + 1 }  on c?${several ? "M" : "N"} { ran = ran + 10 }  on adm?Free { full = 0 } }`), front ? { authenticate: () => "SA" } : {}, { onViolation: () => { at.push(performance.now()); } });
    const from = await served(code, "serveDurable", await sends(several), { peers: { c: to.url }, retryDelay: 10 }, { onUnknown: () => { unknown++; } });
    try {
      await from.ask("POST", "/v0/e/go/Go", { "content-type": "application/json" }, "{}");
      await until(() => at.length >= 5);
      const waits = at.slice(1, 5).map((t, k) => t - at[k]);
      f.ok(at.length >= 5 && waits.every((w, k) => w >= 10 * 2 ** k - 2), () => `${what}: ${at.length} tries, ${waits.map((x) => x.toFixed(0)).join()} ms apart, and each wait is twice the one before`);
      f.ok(unknown === 0 && inFlight(from) === (several ? 2 : 1) && from.told.length === 1 && from.told[0].includes(`500 ${several ? '"refused"' : '"violation"'}`) && from.told[0].includes("settleUnit"), () => `${what}, refused ${at.length} times: ${unknown} times unknown, ${inFlight(from)} in flight, and the host is told ${json(from.told)}`);
      await to.ask("POST", "/v0/e/adm/Free", { "content-type": "application/json" }, "{}");
      await until(() => inFlight(from) === 0);
      f.ok(inFlight(from) === 0 && unknown === 0 && from.told.length === 1 && to.rt.snapshot("e").variables.ran === (several ? 11 : 1), () => `${what}, once the step can be taken: ${inFlight(from)} in flight, the receiver has ${json(to.rt.snapshot("e").variables)}, ${unknown} times unknown, and the host is told ${json(from.told)}`);
      f.said = from.told[0] ?? "";
    } finally { await from.close(); await to.close(); }
  }
  // the notice is at the third refusal, whatever came between
  let told = -1;
  const peer = await stub((n, ms) => { if (n === 4) told = s.told.length; return n > 5 ? { body: tookAll(ms) } : n === 2 ? { status: 503, body: '{"outcome":"deferred","retry_in":0}' } : { status: 500, body: REFUSED }; });
  const s = await served(code, "serveDurable", await sends(true), { peers: { c: peer.url }, retryDelay: 5 });
  try {
    await s.ask("POST", "/v0/e/go/Go", { "content-type": "application/json" }, "{}");
    await until(() => inFlight(s) === 0);
    f.ok(told === 0 && s.told.length === 1 && peer.asked() === 6, () => `refused, deferred, and refused three times more: ${told} notices at the second refusal, ${s.told.length} in the end, ${peer.asked()} requests`);
  } finally { await s.close(); await peer.close(); }
}

/** An answer to a unit that was turned away has, of each message before the one that turned it, the outcome alone, since nothing of it was kept: so it is no longer than the unit, but for what the last delivery says */
async function brief(code: Code, f: Fails): Promise<void> {
  let n = 0;
  const its: [string, string] = ["contract C { message Go(n: int[0..9])  message End  message Bad  message R(n: int[0..9])  queue 9  protocol { initial I  I ? Go -> I  I ! R -> I  I ? End -> E  E ? Bad -> E } }\nservice S { provides cli: C }", "component X for S { var n: int[0..0] = 0  on cli?Go(k) { send cli!R(k)  send cli!R(k) }  on cli?End { }  on cli?Bad { n = n + 1 } }"];
  const full: [string, string] = ["type K = opaque\ncontract C { key k: K  message Open  message More  message Done  queue 4  protocol { initial I  I ? Open -> G  G ? More -> B  B ! Done -> E } }\nservice S { provides cli: C max 1 }", "component P for S { on cli[k]?Open { }  on cli[k]?More { send cli[k]!Done } }"];
  for (const how of HOWS) for (const front of [false, true]) for (const last of ["violation", "deferred"] as const) {
    const silent = await stub(() => new Promise(() => {}));
    const s = await served(code, how, await program(`brief-${last}`, ...(last === "violation" ? its : full)), { ...(front ? { authenticate: () => "SA" } : {}), ...(last === "deferred" ? { peers: { cli: silent.url } } : {}) }), what = `${how}, ${front ? "a host that tells its callers apart" : "a plain host"}, ${last}`;
    const give = async (key: string, ...ms: M[]) => { const body = unit(...ms), a = await s.ask("POST", "/v0/e/cli", { ...VIZ, ...(last === "deferred" ? { "conversation-key": key } : {}), "content-type": "application/json" }, body); return { a, body, ds: (JSON.parse(a.text) as { deliveries: Record<string, unknown>[] }).deliveries }; };
    // (a message is deferred at `max + 1` conversations, not 64 later)
    const { sem } = (how === "serveHttp" ? s.rt : s.rt.inner) as { sem: { cap(i: number): number } }, cap = sem.cap.bind(sem);
    sem.cap = (i) => cap(i) - 64;
    try {
      const first: M[] = last === "violation" ? [["Go", "g", { n: 1 }]] : [["Open", "a"], ["More", "b"]];
      const was = await give("#a", ...first);
      if (last === "deferred") await give("#c", ["Open", "c"], ["More", "d"]);
      // (serveHttp has the first message of the unit on record already: it is one of those before the last, as the others are)
      const again = how === "serveHttp" && last === "violation";
      const { a, body, ds } = await give("#d", ...(last === "violation" ? [...(again ? first : []), ["Go", "1", { n: 2 }], ["Go", "2", { n: 3 }], ["End", "3"], ["Go", "4", { n: 4 }], ["Bad", "5"], ["Go", "6", { n: 1 }]] as M[] : [["More", "1"], ["More", "2"], ["More", "3"], ["More", "4"], ["Open", "5"]] as M[]));
      const end = ds.at(-1)!, before = ds.slice(0, -1), want = last === "violation" ? `${again ? "received+" : ""}received+received+received+rejected` : "rejected+rejected+rejected+rejected";
      n++;
      f.ok(a.status === (last === "violation" ? 500 : 503) && end.outcome === last && before.map((d) => d.outcome).join("+") === want && before.every((d) => json(d) === json({ outcome: d.outcome })), () => `${what}: ${said(a)}`);
      f.ok(last === "deferred" ? front || typeof end.error === "string" : (end.violation as { kind?: string } | undefined)?.kind !== undefined, () => `${what}: the last delivery says ${json(end)}`);
      f.ok(a.text.length <= body.length + json(end).length, () => `${what}: ${a.text.length} bytes answer a unit of ${body.length}, and the last delivery has ${json(end).length}`);
      // one that is taken says all of each, the first time and from its record
      const all = await give("#a", ...first);
      f.ok([was, all].every((x) => x.a.status === 200 && (front || x.ds.every((d) => "events" in d && "sent" in d))) && all.a.headers["idempotent-replayed"] === "true", () => `${what}: a unit that is taken, ${said(was.a)}, and again, ${said(all.a)}`);
    } finally { await silent.close(); await s.close(); }
  }
  f.said = `${n} units`;
}

/** The sender reads an answer up to its `maxBody`, or up to the size of its request and 64 KiB, where that is more: then a deferral is known for one, and a message that was turned away is told, whatever the `maxBody`. Of a larger 200 to a unit
 *  of several messages, which is settled as taken by its status, the host is told that what became of each was not read */
async function read(code: Code, f: Fails): Promise<void> {
  const [service, component] = PAIR(true).from, ROOM = 64 * 1024;
  // `size`, of the answer: from that of the request; `reads`: up to where it is read
  const rows: { what: string; several?: false; maxBody: number; size: (asked: number) => number; late?: true; told: "the rejection" | "that it was not read" | "nothing"; reads?: (asked: number) => number }[] = [
    { what: "a deferral of more than maxBody", maxBody: 700, size: () => 2_000, late: true, told: "nothing" }, { what: "a deferral of the most that is read", maxBody: 700, size: (n) => n + ROOM, late: true, told: "nothing" },
    { what: "a rejection in more than maxBody", maxBody: 700, size: () => 2_000, told: "the rejection" }, { what: "one in the most that is read", maxBody: 700, size: (n) => n + ROOM, told: "the rejection" }, { what: "one in a byte more", maxBody: 700, size: (n) => n + ROOM + 1, told: "that it was not read", reads: (n) => n + ROOM },
    { what: "one in as much as a larger maxBody", maxBody: 100_000, size: () => 100_000, told: "the rejection" }, { what: "one in a byte more than that", maxBody: 100_000, size: () => 100_001, told: "that it was not read", reads: () => 100_000 },
    { what: "the answer to a message alone, larger than what is read", several: false, maxBody: 700, size: (n) => n + ROOM + 1, told: "nothing" }, { what: "the rejection of a message alone in more than maxBody", several: false, maxBody: 60, size: () => 2_000, told: "the rejection" },
  ];
  for (const { what, several = true, maxBody, size, late, told, reads } of rows) {
    let unknown = 0, asked = 0;
    const padded = (body: Record<string, unknown>, n: number) => json({ ...body, pad: "x".repeat(size(n) - json({ ...body, pad: "" }).length) });
    const peer = await stub((n, ms, bytes) => {
      asked = bytes;
      if (late && n < 3) return { status: 503, body: padded({ outcome: "deferred", retry_in: 0, deliveries: [{ outcome: "received" }, { outcome: "deferred" }] }, bytes) };
      return { body: late ? tookAll(ms) : padded(several ? { outcome: "taken", deliveries: [{ outcome: "received" }, { outcome: "rejected", error: "it is late" }] } : { outcome: "rejected", error: "it is late" }, bytes) };
    });
    const s = await served(code, "serveDurable", await program(`read-${String(several)}`, service, several ? component : component.replace("  send c!N", "")), { peers: { c: peer.url }, retryDelay: 5, maxBody }, { onUnknown: () => { unknown++; } });
    try {
      await s.ask("POST", "/v0/e/go/Go", { "content-type": "application/json" }, "{}");
      await until(() => inFlight(s) === 0 && (told === "nothing" || s.told.length > 0));
      await pause(20);
      const is = told === "nothing" ? !s.told.length : s.told.length === 1 && (told === "the rejection" ? /its receiver did not take the message 'e#0'.*it is late/.test(s.told[0]) : s.told[0].includes(`200 of more than ${reads!(asked)} bytes`) && s.told[0].includes("(2 messages, the last 'e#0')"));
      f.ok(is && unknown === 0 && inFlight(s) === 0 && peer.asked() === (late ? 3 : 1), () => `${what}: ${peer.asked()} requests of ${asked} bytes, ${unknown} times unknown, ${inFlight(s)} in flight, and the host is told ${json(s.told).slice(0, 600)}, and not ${told}`);
      if (reads) f.said = s.told[0] ?? "";
    } finally { await s.close(); await peer.close(); }
  }
  // with keys: an answer with none of the fencing headers has nothing to verify, so it settles the unit as without keys, where the port is not bound; one that has them cannot be verified unless it is read whole, and is none
  const mine = generateKeyPairSync("ed25519").privateKey, its = generateKeyPairSync("ed25519").publicKey, big = json({ outcome: "taken", pad: "x".repeat(70_000) });
  for (const [what, ports, headers] of [["on a port declared \"outside\"", { c: "outside" }, {}], ["on a port of which nothing is declared", undefined, {}], ["with the fencing headers of a VIZ receiver", undefined, { "viz-store": "R", "viz-generation": "1", "viz-signature": "x" }]] as [string, object | undefined, Record<string, string>][]) {
    const peer = await stub(() => ({ body: big, headers })), none = "viz-store" in headers;
    const s = await served(code, "serveDurable", await program("read-true", service, component), { peers: { c: peer.url }, retryDelay: 5, maxBody: 700, peerAuth: { key: mine, peers: { R: its }, ...(ports ? { ports } : {}) } }, { copies: () => true });
    try {
      await s.ask("POST", "/v0/e/go/Go", { "content-type": "application/json" }, "{}");
      await until(() => (none ? s.told.length > 1 : inFlight(s) === 0 && s.told.length > 0));
      await pause(20);
      f.ok(none ? inFlight(s) === 2 && peer.asked() > 1 && s.told.filter((x) => x.includes("asserts nothing") && x.includes("so its signature cannot be verified")).length > 1 && !s.told.some((x) => x.includes("is settled")) : inFlight(s) === 0 && peer.asked() === 1 && s.told.length === 1 && s.told[0].includes("is settled as taken, and what became of each message"), () => `with keys, a 200 of more than is read, ${what}: ${peer.asked()} requests, ${inFlight(s)} in flight, and the host is told ${json(s.told.map((x) => x.slice(0, 240)))}`);
    } finally { await s.close(); await peer.close(); }
  }
}

/** That an answer is larger than what is read is told where it settles the unit, and then once: not of one that is no answer, as a stale run of the receiver gave it (R3), nor where the store cuts the settlement; and where the
 *  run ends after the settlement and before it is told, by the next one (Lemma N) */
async function judged(code: Code, f: Fails): Promise<void> {
  const g = await program("judged", "contract C { message M  message N  message X  queue 4  protocol { initial I  I ? M -> P  P ? N -> Q  Q ! X -> I } }\ncontract G { message Go  protocol { initial I  I ? Go -> I } }\nservice V { requires c: C  provides go: G }", "component S for V { on go?Go { send c!M  send c!N }  on c?X { } }");
  // `none`: how many answers to the second unit settle nothing; `cut`: what the store does to their settlement
  for (const { what, none, cut } of [{ what: "the answers of a stale run", none: 3 }, { what: "a store that fails at the settlement", none: 2, cut: "not applied" }, { what: "a store that fails after it", none: 0, cut: "applied" }, { what: "a run that ends after the settlement", none: 0, cut: "the end" }] as { what: string; none: number; cut?: "not applied" | "applied" | "the end" }[]) {
    const store = new code.S.MemoryStore(), own = { commit: store.commit.bind(store), read: store.read.bind(store) }, lines: string[] = [];
    let fails = false, down = false, s: Served;
    store.commit = ((...z: Parameters<typeof own.commit>) => {
      if (!fails) return own.commit(...z);
      fails = false;
      if (cut !== "not applied") own.commit(...z);
      down = cut === "the end";
      throw new Error("EIO: the disk");
    }) as typeof store.commit;
    store.read = ((...z: Parameters<typeof own.read>) => { if (down) throw new Error("EIO: the disk"); return own.read(...z); }) as typeof store.read;
    const R = (generation: number) => ({ "viz-store": "R", "viz-generation": String(generation) }), big = json({ outcome: "taken", pad: "x".repeat(70_000) });
    const peer = await stub((n, ms) => {
      if (n === 1) return { body: tookAll(ms), headers: R(5) };
      fails = !!cut && (cut !== "not applied" || n - 1 <= none);
      return { body: big, headers: R(cut || n - 1 > none ? 5 : 4) };
    });
    // (told: each notice, with what is in flight then)
    const run = (generation: number) => served(code, "serveDurable", g, { store, generation, peers: { c: peer.url }, retryDelay: 5, maxBody: 700, onError: () => {} }, { copies: () => false, onNotice: (x: string) => { if (!x.startsWith("peerAuth")) lines.push(`${down ? "?" : inFlight(s)} in flight: ${named(x)}`); } });
    const error = console.error;
    console.error = () => {};
    s = await run(1);
    try {
      const go = () => s.ask("POST", "/v0/e/go/Go", { "content-type": "application/json" }, "{}");
      await go();
      await until(() => inFlight(s) === 0);
      s.rt.receive("e", "c", "X", [], { id: "x", ack: () => {} });
      await go();
      await until(() => (cut === "the end" ? down : peer.asked() > none + 1 && inFlight(s) === 0));
      await pause(30);
      if (cut === "the end") { const before = lines.length; await s.close(); down = false; f.ok(before === 0, () => `${what}: it told ${json(lines).slice(0, 400)}`); s = await run(2); }
      await until(() => lines.length > 0);
      await pause(30);
      f.ok(lines.length === 1 && lines[0].startsWith("0 in flight") && lines[0].includes("2 messages, the last") && /is settled as taken, and what became of each message .* was not read: the answer is a 200 of more than/.test(lines[0]) && peer.asked() === none + 2, () => `${what}: ${peer.asked()} requests, and the host is told ${json(lines).slice(0, 700)}`);
    } finally { await s.close(); await peer.close(); console.error = error; }
  }
}

/** A later message of the peer settles the unit while its request is under way: the host is told nothing of an answer that comes after it, such as how a wait ends that is none. Where it comes between two tries that were refused, it is told that */
async function over(code: Code, f: Fails): Promise<void> {
  const g = await program("over", "contract C { message M  message N  message X  queue 4  protocol { initial I  I ? M -> P  P ? N -> Q  Q ! X -> I } }\ncontract G { message Go  protocol { initial I  I ? Go -> I } }\nservice V { requires c: C  provides go: G }", "component S for V { on go?Go { send c!M  send c!N }  on c?X { } }");
  const R = { "viz-store": "R", "viz-generation": "1" };
  for (const [what, r] of [["a unit that serveHttp did not run", { status: 500, body: NOT_RUN }], ["a unit that a durable receiver did not run", { status: 500, body: NOT_RUN, headers: R }], ["a unit whose step serveHttp refused", { status: 500, body: REFUSED }], ["an answer of more than is read", { body: json({ outcome: "taken", pad: "x".repeat(70_000) }) }]] as [string, Reply][]) for (const first of [true, false]) {
    const peer = await stub(async (n, ms) => { if (n > 1) return { body: tookAll(ms) }; if (first) { s.rt.receive("e", "c", "X", [], { id: "x", ack: () => {} }); await pause(10); } return r; });
    const s = await served(code, "serveDurable", g, { peers: { c: peer.url }, retryDelay: 5, maxBody: 700 }, { copies: () => false });
    try {
      await s.ask("POST", "/v0/e/go/Go", { "content-type": "application/json" }, "{}");
      // (without that message the host is told of three of them, so there is something to leave out)
      const tells = !first && !what.includes("refused");
      await until(() => peer.asked() > 0 && (tells ? s.told.length > 0 : inFlight(s) === 0));
      await pause(60);
      f.ok(s.told.length === (tells ? 1 : 0) && (!first || (inFlight(s) === 0 && peer.asked() === 1)), () => `${what}${first ? ", settled by the peer's message before it" : ""}: ${peer.asked()} requests, ${inFlight(s)} in flight, and the host is told ${json(s.told).slice(0, 500)}`);
    } finally { await s.close(); await peer.close(); }
  }
  // the message comes while the unit waits for its next try, an hour after the first: each try was turned away, so the peer says two things, and the host is told so. The wait is over with the unit, as it is with the adapter that
  // closes (also with no stop record: the unit is live then, and only the adapter ends its wait): the hand-off ends, with no connection made for a next try, and no timer is left that keeps the process from its end
  for (const [what, r] of [["the last answer 500, its step refused", { status: 500, body: REFUSED }], ["the last answer 503, deferred", { status: 503, body: json({ outcome: "deferred", retry_in: 3_600_000 }) }]] as [string, Reply][]) for (const by of ["the peer's message", "the close of its adapter", "its close with no stop record"]) {
    // (a connection for each try: one that is kept would take a next try unseen)
    const timers = longTimers(), peer = await stub(() => ({ ...r, headers: { connection: "close" } }));
    const s = await served(code, "serveDurable", g, { peers: { c: peer.url }, retryDelay: 3_600_000 }, { copies: () => false });
    let closed = false, ended = false;
    try {
      await s.ask("POST", "/v0/e/go/Go", { "content-type": "application/json" }, "{}");
      const waits = await until(() => readAway(s) && timers.left() === 1), settles = by === "the peer's message";
      if (settles) s.rt.receive("e", "c", "X", [], { id: "x", ack: () => {} }); else { closed = true; await s.close(by.includes("no stop record") ? { stop: false } : {}); }
      void s.idle().then(() => { ended = true; });
      await until(() => ended && timers.left() === 0 && (!settles || s.told.length > 0));
      const joined = await peer.joined(), told = settles ? s.told.length === 1 && s.told[0].includes("did not take 2 of its messages") && s.told[0].includes(what) && inFlight(s) === 0 : s.told.length === 0;
      f.ok(waits && ended && timers.left() === 0 && joined === 1 && peer.asked() === 1 && told, () => `a unit turned away (${what}), whose wait for the next try ${by} ends: ${waits ? "" : "it did not wait; "}its hand-off ${ended ? "is over" : "goes on"}, ${timers.left()} timers are left, ${joined} connections and ${peer.asked()} requests, ${inFlight(s)} in flight, and the host is told ${json(s.told).slice(0, 500)}`);
    } finally { timers.end(); if (!closed) await s.close(); await peer.close(); }
  }
}

// ---------------------------------------------------------------- a port with no URL

const HOMELESS = (loss = ""): [string, string] => [`type K = opaque
contract Cli { key k: K  message Go  message Pass  message Done  message Note  queue 4  protocol { initial I  I ? Go -> I  I ? Pass -> I  I ! Done -> I  I ! Note -> I } }
contract Ask { message Tell(to: K)  message Wait  message Said  protocol { initial I  I ? Tell -> I  I ? Wait -> I  I ! Said -> I } }
service S { provides cli: Cli max 6  provides ask: Ask  time { timer lag 1h }${loss} }`, `component C for S { timer t
  on cli[k]?Go { send cli[k]!Done }  on cli[k]?Pass { send cli[new]!Note }
  on ask?Tell(k) { send cli[k]!Note }  on ask?Wait { start t after 1ms }  on t { send ask!Said } }`];
/** a broker's port with a message of the component that is no answer. No `Ack` goes with it, so it is the one message that the peer refuses */
const LOGS = (loss = ""): [string, string] => [`type K = opaque
contract Deliver { key m: K  message Job  message Ack  message Nack  message Log  queue 4  protocol { initial R  R ? Job -> W  W ! Log -> W  W ! Ack -> D  W ! Nack -> R } }
service S { provides jobs: Deliver max 4  faults { redeliver on jobs${loss} } }`, "component C for S { on jobs[m]?Job { send jobs[m]!Log } }"];
const ASKS: [string, string] = ["contract C { message Go  message Done  protocol { initial I  I ? Go -> I  I ! Done -> I } }\nservice S { provides cli: C  external ok(): bool }", "component X for S { var n: int[0..9] = 0  on cli?Go { if ok() { n = 1 }  send cli!Done } }"];
/** What a message is on a port with no URL (docs/design/item2-proof.md 4.8). The answer to a request has what its step sent on that port, in that conversation, and the peer reads it there: no loss, and none of the port's `loss` is
 *  spent. Any other message of the port reaches nobody. `want`: how each message settles, in order, a loss as `lost`; `loss`: the losses that the port has, and each one past them is a breach. `onLost` hears of every message, as
 *  with no such rule; the durable runtime, whose notice says that no receiver took the message, tells of the losses alone. `mute`: the answers have no events; `program` and `breach`: another program, and the breach of its losses. A target `host` is a call of the host itself, which no answer follows; with `inside`, the host makes one for another
 *  instance while the step of the request runs */
async function homeless(code: Code, f: Fails): Promise<void> {
  const gone = nodeHttp.createServer((q, w) => { q.resume().on("end", () => { w.writeHead(Number(q.url!.split("/")[1]), { "content-type": "application/json" }).end("{}"); }); });
  await new Promise<void>((go) => { gone.listen(0, "127.0.0.1", go); });
  const at = (status: number, port = "cli") => ({ peers: { [port]: `http://127.0.0.1:${(gone.address() as AddressInfo).port}/${status}` } });
  const job: [string, string, string] = ["jobs/Job", "{}", "#k"], FIRST = { "delivery-count": "1" };
  type Ask = [target: string, body: string, key?: string, id?: string];
  const go: Ask = ["cli/Go", "{}", "#k"], tell: Ask = ["ask/Tell", '{"to":"#k"}'];
  const rows: { what: string; asks: Ask[]; want: string[]; loss?: number; mute?: true; opts?: Record<string, unknown>; headers?: Record<string, string>; program?: [string, string]; breach?: string; inside?: true }[] = [
    { what: "the answer has it", asks: [go, go, go], want: ["unknown", "unknown", "unknown"] },
    { what: "the answer has it, and the same request again", asks: [["cli/Go", "{}", "#k", "1"], ["cli/Go", "{}", "#k", "1"]], want: ["unknown"] },
    { what: "the answer to a unit has it", asks: [["cli", unit(["Go", "1"], ["Go", "2"]), "#k"]], want: ["unknown", "unknown"] },
    { what: "the answer has it, and no try is made of any message", asks: [go], want: ["unknown"], opts: { attempts: 0 } },
    { what: "a message of a timer's step, of which no try is made", asks: [["ask/Wait", "{}"]], want: ["lost"], opts: { attempts: 0 } },
    { what: "a message of another conversation", asks: [["cli/Pass", "{}", "#k"]], want: ["lost"] },
    { what: "a message of a request on another port", asks: [tell], want: ["lost"] },
    { what: "a message of a timer's step", asks: [["ask/Wait", "{}"]], want: ["lost"] },
    { what: "a message of a step that the host takes itself", asks: [["host", ""]], want: ["lost"] },
    { what: "the same, within the step of a request", asks: [["cli/Go", "{}"]], want: ["lost", "unknown"], program: ASKS, inside: true },
    { what: "what the answer has spends no loss", asks: [go, go, tell, go, tell], want: ["unknown", "unknown", "lost", "unknown", "lost"], loss: 1 },
    { what: "a host with cors, whose answers have no events", asks: [go], want: ["lost"], mute: true, opts: { cors: { origins: [PAGE] } } },
    { what: "a unit to a host with cors", asks: [["cli", unit(["Go", "1"], ["Go", "2"]), "#k"]], want: ["lost", "lost"], mute: true, opts: { cors: { origins: [PAGE] } } },
    { what: "a durable sender, which reads the outcome alone", asks: [go], want: ["lost"], headers: VIZ },
    { what: "a unit of a durable sender", asks: [["cli", unit(["Go", "1"], ["Go", "2"]), "#k"]], want: ["lost", "lost"], headers: VIZ },
    { what: "a URL whose peer answers 404", asks: [go], want: ["lost"], opts: at(404) },
    { what: "the same, where no try is made", asks: [go], want: ["lost"], opts: { ...at(404), attempts: 0 } },
    { what: "a URL whose peer answers 422, in a port with a loss", asks: [go, go], want: ["lost", "lost"], loss: 1, opts: at(422) },
    { what: "an Ack, which the broker takes by its own request alone", asks: [job], want: ["lost"], headers: FIRST, program: BROKER("redeliver on jobs"), breach: "ack_refused" },
    { what: "a message to a broker that is no answer, and that the answer has", asks: [job], want: ["unknown"], headers: FIRST, program: LOGS() },
    { what: "one that the broker's adapter refuses", asks: [job], want: ["lost"], headers: FIRST, program: LOGS(), opts: at(404, "jobs") },
    { what: "two, in a port with a loss", asks: [job, ["jobs/Job", "{}", "#l"]], want: ["lost", "lost"], loss: 1, headers: FIRST, program: LOGS(", loss 1 on jobs"), opts: at(404, "jobs") },
  ];
  try {
    for (const { what, asks, want, loss = 0, mute, opts, headers, program: own, breach = "message_lost", inside } of rows) for (const how of HOWS) {
      const lines: string[] = [], heard: string[] = [], g = await program(`homeless-${own ? `${breach}${inside ? "-inside" : ""}-` : ""}${loss}`, ...own ?? HOMELESS(loss ? `  faults { loss ${loss} on cli }` : ""));
      let calls = 0;
      const itself = (x: string, ...k: [] | [string]) => { s.rt.receive(x, "cli", "Go", [], { id: `own-${++calls}`, ack: () => {}, ...(k.length ? { key: k[0] } : {}) }); };
      const s: Served = await served(code, how, g, { ...opts, ...(how === "serveHttp" ? { onLost: (m: Any) => { heard.push(m.msg as string); } } : {}) },
        { clock: () => Date.now(), ...(inside ? { externals: { ok: () => { if (!calls) itself("other"); return true; } } } : {}), trace: how === "serveHttp" ? (l: string) => { lines.push(l); } : () => ({ write: (l: string) => { lines.push(l); }, sync: () => {} }) });
      /** how each message settled: an entry of the trace says it of the messages of one settlement */
      const ends = (): string[] => {
        if (how === "serveDurable") s.rt.exportTrace();
        const by = new Map<string, Any>(); for (const l of lines) { const e = JSON.parse(l) as Any; if (e.settles) by.set(`${e.x as string} ${e.v as number}`, e.settles); }
        const all = [...by.values()].flatMap((x) => (x.ids as string[]).map(() => x.how as string));
        // (of two instances, which of them settles first is nobody's word)
        return inside ? all.sort() : all;
      };
      try {
        for (const [k, [target, body, key, id]] of asks.entries()) {
          if (target === "host") { itself("e", "#k"); await until(() => ends().length > k); continue; }
          const a = await s.ask("POST", `/v0/e/${target}`, { "content-type": "application/json", ...(target.includes("/") ? { "message-id": id ?? `q${k}`, "idempotency-key": id ?? `q${k}` } : {}), ...(key ? { "conversation-key": key } : {}), ...headers }, body);
          f.ok(a.status === 200 && (!/^cli(\/Go)?$/.test(target)  || a.text.includes('"dir":"!","msg":"Done"') !== !!mute), () => `${how}, ${what}: the answer is ${said(a).slice(0, 300)}`);
          // (each has settled before the next request)
          const sent = Math.min(want.length, target === "cli" ? want.length : k + 1);
          await until(() => ends().length >= sent && inFlight(s) === 0);
        }
        // (the host is told after the entry of the trace is written)
        if (json(ends()) === json(want)) await until(() => s.told.filter((x) => x.startsWith(`breach ${breach}`)).length >= want.filter((x) => x === "lost").length - loss && (how !== "serveHttp" || heard.length >= want.length));
        const lost = want.filter((x) => x === "lost").length, got = ends(), breaches = s.told.filter((x) => x.startsWith("breach ")).length, notices = s.told.filter((x) => x.includes("is settled lost, no receiver having taken it"));
        f.ok(json(got) === json(want), () => `${how}, ${what}: the messages settle as ${json(got)}, and not ${json(want)}`);
        f.ok(breaches === lost - Math.min(lost, loss) && s.told.filter((x) => x.startsWith(`breach ${breach}`)).length === breaches, () => `${how}, ${what}: ${breaches} breaches of ${lost} losses, where the port has ${loss}: ${json(s.told).slice(0, 400)}`);
        if (how === "serveHttp") f.ok(heard.length === want.length, () => `${how}, ${what}: onLost hears of ${heard.length} messages of ${want.length}`);
        else f.ok((notices.length > 0) === lost > 0 && s.told.length === notices.length + breaches, () => `${how}, ${what}: the host is told ${json(s.told).slice(0, 400)}`);
      } finally { await s.close(); }
    }
  } finally { gone.closeAllConnections(); gone.close(); }
  // (one that is wrong already may never say what comes next)
  if (f.bad.length) return;
  // (a host with no onBreach reads the breach on standard error, where a key, which may be personal data, is left out)
  for (const [what, [service, component], target, more] of [["message_lost", HOMELESS(), "cli/Pass", {}], ["ack_refused", BROKER("redeliver on jobs"), "jobs/Job", { "delivery-count": "1" }]] as const) for (const how of HOWS) for (const key of ["#a@b.example", '#a", id "b")@b.example', "#a\\"]) {
    const lines: string[] = [], real = console.error;
    console.error = (x: unknown) => { lines.push(String(x)); };
    try {
      const s = await served(code, how, await program(`homeless-key-${what}`, service, component), {}, { onBreach: undefined, clock: () => Date.now() });
      try { await s.ask("POST", `/v0/e/${target}`, { "content-type": "application/json", "message-id": "q", "idempotency-key": "q", "conversation-key": key, ...more }, "{}"); await until(() => lines.some((l) => l.includes(what))); } finally { await s.close(); }
    } finally { console.error = real; }
    const its = lines.filter((l) => l.includes(what));
    f.ok(its.length === 1 && /, key \.\.\., id /.test(its[0]) && !/example|#a|[0-9a-f]{8}-[0-9a-f]{4}-/.test(its[0]), () => `${how}, ${what}, of a conversation ${json(key)}, on standard error: ${json(its).slice(0, 400)}`);
  }
  f.said = `${rows.length} cases on each host`;
}

/** The same of an answer that nobody can have. A message that the host gives the same instance while it takes a request, from a hook, is of no request: what its step sends reaches nobody. An adapter that the host closes within the step answers nothing. A store that throws
 *  at the read after the commit has `serveDurable` end the request with no answer: where the request has an id on a port that the component provides, the same one again has the answer from its record, so nobody knows; any other one is a new message, and what the first one sent is lost.
 *  `none`: the request has no answer; `want`: how the message of its step settles; `also`: how the message of the host's own settles */
async function unheard(code: Code, f: Fails): Promise<void> {
  const LAGS: [string, string] = [HOMELESS()[0].replace("lag 1h", "lag 1ms"), HOMELESS()[1]];
  const TURNS: [string, string] = ["contract C { message Ask  message Ans  protocol { initial I  I ? Ask -> W  W ! Ans -> I } }\ncontract Go { message Go  protocol { initial I  I ? Go -> I } }\nservice S { requires up: C  provides go: Go }", "component X for S { on go?Go { send up!Ask }  on up?Ans { send up!Ask } }"];
  const CLI = { "conversation-key": "#k" }, Q = { "message-id": "q", "idempotency-key": "q" };
  const rows: { what: string; on: How[]; program: [string, string]; target: string; headers: Record<string, string>; before?: string; own?: true; closes?: true; cut?: true; none: boolean; want: string; also?: string }[] = [
    { what: "a message of the host to the same instance, from onBreach", on: [...HOWS], program: LAGS, target: "cli/Go", headers: { ...CLI, ...Q }, before: "ask/Wait", own: true, none: false, want: "unknown", also: "lost" },
    { what: "an adapter that the host closes within the step", on: ["serveHttp"], program: ASKS, target: "cli/Go", headers: Q, closes: true, none: true, want: "lost" },
    { what: "no answer, to a request with an id", on: ["serveDurable"], program: HOMELESS(), target: "cli/Go", headers: { ...CLI, ...Q }, cut: true, none: true, want: "unknown" },
    { what: "no answer, to a request with no id", on: ["serveDurable"], program: HOMELESS(), target: "cli/Go", headers: CLI, cut: true, none: true, want: "lost" },
    { what: "an answer, to a request with no id", on: ["serveDurable"], program: HOMELESS(), target: "cli/Go", headers: CLI, none: false, want: "unknown" },
    { what: "no answer, to a message with an id on a port that the component requires", on: ["serveDurable"], program: TURNS, target: "up/Ans", headers: { "message-id": "q" }, before: "go/Go", cut: true, none: true, want: "lost" },
  ];
  for (const { what, on, program: [service, component], target, headers, before, own, closes, cut, none, want, also } of rows) for (const how of on) {
    const lines: string[] = [], kept = new code.S.MemoryStore();
    let now = 1_000, armed = false, made = false, ending: Promise<void> | undefined;
    const store = new Proxy(kept, { get: (t: Any, k) => (typeof t[k] !== "function" ? t[k] : (...a: unknown[]) => {
      if (k === "read" && made) { made = false; throw new Error("the disk is away"); }
      const r = t[k](...a) as unknown;
      if (k === "commit" && armed && cut) { armed = false; made = true; }
      return r;
    }) });
    const s: Served = await served(code, how, await program(`unheard-${service.length}-${component.length}`, service, component), how === "serveDurable" ? { store } : {}, {
      clock: () => now, schedule: () => {}, unschedule: () => {}, onRequestError: () => {}, externals: { ok: () => { if (closes) ending ??= s.close(); return true; } },
      onBreach: (_e: string, b: string[]) => { if (armed && own && b.some((x) => x.includes("past its deadline"))) { armed = false; s.rt.receive("e", "cli", "Go", [], { id: "own", key: "#z", ack: () => {} }); } },
      trace: how === "serveHttp" ? (l: string) => { lines.push(l); } : () => ({ write: (l: string) => { lines.push(l); }, sync: () => {} }) });
    const ends = (): { id: string; how: string }[] => { if (how === "serveDurable" && !ending) s.rt.exportTrace(); const by = new Map<string, Any>(); for (const l of lines) { const e = JSON.parse(l) as Any; if (e.settles) by.set(`${e.x as string} ${e.v as number}`, e.settles); } return [...by.values()].flatMap((x) => (x.ids as string[]).map((id) => ({ id, how: x.how as string }))); };
    const ask = (to: string, more: Record<string, string>) => s.ask("POST", `/v0/e/${to}`, { "content-type": "application/json", ...more }, "{}").catch(() => null);
    const real = console.error;
    console.error = () => {};
    try {
      if (before) { const a = await ask(before, { "message-id": "b", "idempotency-key": "b" }); f.ok(a?.status === 200, () => `${how}, ${what}: the first request has ${a ? said(a).slice(0, 200) : "no answer"}`); }
      await until(() => inFlight(s) === 0);
      const had = ends().length, all = had + (also ? 2 : 1);
      now += 1_000;
      armed = true;
      const a = await ask(target, headers);
      f.ok(none ? a === null : a?.status === 200, () => `${how}, ${what}: the request has ${a ? said(a).slice(0, 200) : "no answer"}`);
      await until(() => ends().length >= all);
      const its = ends().slice(had), ids = a ? (JSON.parse(a.text) as { sent: string[] }).sent : its.map((x) => x.id), got = its.filter((x) => ids.includes(x.id)).map((x) => x.how), other = its.filter((x) => !ids.includes(x.id)).map((x) => x.how);
      f.ok(json([got, other]) === json([[want], also ? [also] : []]), () => `${how}, ${what}: the message of the request settles as ${json(got)}, and not "${want}"${also || other.length ? `, and that of the host as ${json(other)}` : ""}`);
    } finally { console.error = real; await (ending ?? s.close()); }
  }
  // (a message that waits behind another of its queue is handed over once its request has had the answer, and by then the host's `peers` can have no URL for the port)
  let url: string | undefined, goes!: () => void;
  const first = new Promise<void>((go) => { goes = go; }), peer = await stub(async (_n, ms) => { await first; return { body: tookAll(ms) }; }), lines: string[] = [];
  url = peer.url;
  const s = await served(code, "serveDurable", await program(`unheard-${HOMELESS()[0].length}-${HOMELESS()[1].length}`, ...HOMELESS()), { peers: { get cli() { return url; } } }, { trace: () => ({ write: (l: string) => { lines.push(l); }, sync: () => {} }) });
  try {
    for (const k of [1, 2]) { const a = await s.ask("POST", "/v0/e/cli/Go", { "content-type": "application/json", ...CLI }, "{}"); f.ok(a.status === 200, () => `a message that waits behind another: the request ${k} has ${said(a).slice(0, 200)}`); }
    await until(() => peer.asked() === 1);
    url = undefined;
    goes();
    await until(() => inFlight(s) === 0);
    s.rt.exportTrace();
    const by = new Map(lines.map((l) => JSON.parse(l) as Any).filter((e) => e.settles).map((e) => [e.v as number, e.settles.how as string])), got = [...by.values()];
    f.ok(json(got) === json(["taken", "unknown"]), () => `a message that waits behind another, until the port has no URL: the two settle as ${json(got)}`);
  } finally { goes(); await s.close(); await peer.close(); }
  f.said = `${rows.reduce((n, r) => n + r.on.length, 0) + 1} cases`;
}

/** What an adapter writes of a breach has no key, and is made in a time that grows with the text and no faster. A key that has the text before a key again and again may bring it to read the rest from each such place.
 *  What that takes is measured here by a loop which does so, on the same text: some thousand times as long, so the two are told apart on a slow machine too */
async function long({ K }: Code, f: Fails): Promise<void> {
  const again = " (port '0', key a".repeat(6000), of = (key: string, end = ', id "x", delivery 2)') => `lost: the Out was lost (port 'p', key ${key}${end}`;
  const rows: [what: string, text: string, want: string][] = [
    ["a text with no bracket after the key", of(again, ""), of(again, "")], ["one with a bracket", of(again), of("...", ")")], ["a string", of(json(again)), of("...")], ["a string with quotation marks", of(json('"'.repeat(50_000))), of("...")],
    ["a list", of('["#a)",1]'), of("...", ")")], ["a string with the end of a breach in it", of(json(' b", id "x", delivery 2)')), of("...")],
    ["no breach", again, again], ["the text of a host", `a word${again})`, `a word${again})`],
  ];
  let steps = 0;
  const took = (g: () => unknown): number => { const t = performance.now(); g(); return performance.now() - t; };
  const slow = took(() => { const t = rows[0][1]; for (let i = t.indexOf(" ("); i >= 0; i = t.indexOf(" (", i + 1)) for (let k = t.length; k > i && t[k] !== ")"; k--) steps++; });
  for (const [what, text, want] of rows) {
    const got: string[] = [], ms = Math.min(...[1, 2, 3].map(() => took(() => { got.push(K.unkeyed(text)); })));
    f.ok(got.every((x) => x === want), () => `${what}: ${json(got[0]).slice(0, 200)}, and not ${json(want).slice(0, 200)}`);
    f.ok(ms * 20 < slow, () => `${what}, ${text.length} characters: ${ms.toFixed(1)} ms, where a loop that reads it from each place again takes ${slow.toFixed(1)}`);
  }
  f.said = `${rows.length} texts, of up to ${Math.max(...rows.map((r) => r[1].length)).toLocaleString("en")} characters; the loop makes ${Math.round(steps / 1e6)} million steps`;
}

const GATES = { same, clients, records, turned, despite, brief, cut, held, lone, bare, refusals, read, judged, over, large, apart, homeless, unheard, long };
type Gate = keyof typeof GATES;
const WHAT: Record<Gate, string> = {
  same: "serveHttp answers a unit as serveDurable does, tells its host the same and leaves the same", clients: "a client that is no durable runtime is answered as before, to the byte; a durable sender with 200, and from its record",
  records: "a unit that is on record in part: the rest runs, and no message runs again", despite: "what throws once a step is taken: the answer says what was taken, and is kept, and the host is told",
  turned: "the message that turns a unit away is the last one of its answer", cut: "a connection that is cut: the unit is taken once, in its order, and nobody is told of a loss or a copy", large: "a unit larger than its receiver takes is lost whole, and its sender is told",
  lone: "a message alone whose record has gone at a serveHttp: it is handed once more, and the sender's host is told how the wait ends",
  held: "a unit of which its receiver has a later message on record, and not an earlier one: it is handed once, and the sender's host is told how the wait ends",
  bare: "a 500 with no fencing headers and a word of serveHttp: it is taken only where serveHttp can have said it",
  refusals: "a step that serveHttp refuses at each try: no copy is counted, nothing is given up, and the sender's host is told once how the wait ends",
  brief: "a unit that is turned away: of each message before the last the answer has the outcome alone", read: "how much of an answer the sender reads, and what its host is told of a larger one",
  judged: "that an answer was not read is told once it has settled the unit, and once",
  over: "a unit that the peer's message settled first: the host is told nothing of the answer that comes after it; and its wait for a next try is over with it, as with the adapter",
  apart: "a peer that has no path for a unit: the sender's host is told what its answer can mean",
  homeless: "a message on a port with no URL: one that the answer to the request of its step has is no loss, and any other is one",
  unheard: "a message on a port with no URL, in an answer that nobody can have: it is lost, and so is one that the host has the same instance send meanwhile",
  long: "a breach on standard error has no key, and a long one that a peer made takes no longer than its length",
};

// ---------------------------------------------------------------- the mutations

type Mu = Mutation & { by: Gate };
const mu = (by: Gate, file: "http.ts" | "http-frontend.ts" | "index.ts" | "left.ts" | "hooks.ts" | "durable/index.ts", name: string, from: string, to: string, also?: Mutation["also"]): Mu => ({ by, name, file: `runtime/${file}`, from, to, ...(also ? { also } : {}) });
const MUTATIONS: Mu[] = [
  { by: "despite", name: "a unit that was taken has no answer where something throws after it", file: "runtime/http.ts", from: "readBy(reader, { ...key }))), (e) => runtime.unitDespite(entity, e),", to: "readBy(reader, { ...key }))), () => undefined," },
  { by: "despite", name: "nor has a message alone", file: "runtime/http.ts", from: "(e) => runtime.takenDespite(entity, e), (e) => { errors.push(...errorsOf(e)); });", to: "() => undefined, (e) => { errors.push(...errorsOf(e)); });" },
  { by: "despite", name: "the same for a host with cors, of a unit", file: "runtime/http-frontend.ts", from: "(e) => runtime.unitDespite(entity, e), tellAll)", to: "() => undefined, tellAll)" },
  { by: "despite", name: "the same for a host with cors, of a message alone", file: "runtime/http-frontend.ts", from: "(e) => runtime.takenDespite(entity, e), tellAll)", to: "() => undefined, tellAll)" },
  { by: "despite", name: "what threw after a unit was taken is told to nobody", file: "runtime/http.ts", from: "(e) => runtime.unitDespite(entity, e), (e) => { errors.push(...errorsOf(e)); })", to: "(e) => runtime.unitDespite(entity, e), () => {})" },
  { by: "despite", name: "the same, of a host with cors", file: "runtime/http-frontend.ts", from: "if (took === undefined) throw e; tell(e); return took;", to: "if (took === undefined) throw e; return took;" },
  { by: "despite", name: "an onOccurrences that throws as it is read is not named to the host", file: "runtime/http.ts", from: "catch (e) { return () => { throw e; }; } };", to: "finally { void name; } };" },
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
  mu("apart", "http.ts", "a host is not told what a 404 to a unit can mean", "!r.from && several && (r.status === 404 || r.status === 405) ?", "false ?"),
  mu("apart", "http.ts", "a host is told so of a message alone too", "!r.from && several && (r.status === 404", "!r.from && (r.status === 404"),
  mu("apart", "http.ts", "a host is told so of every answer", "several && (r.status === 404 || r.status === 405) ?", "several ?"),
  mu("held", "http.ts", "a unit that serveHttp cannot answer is handed again for ever", "=== RECORDED_NOT_RUN && (r.from || ofServeHttp(r))) {", "=== RECORDED_NOT_RUN && r.from) {"),
  mu("held", "http.ts", "every 500 with no fencing headers holds its unit", "if (r.status === 500 && codeOf(r) === RECORDED_NOT_RUN && (r.from ||", "if (r.status === 500 && (r.bare || codeOf(r) === RECORDED_NOT_RUN) && (r.from ||"),
  mu("lone", "http.ts", "a message alone is not held by the word of serveHttp, and is handed again for ever", "(r.from || ofServeHttp(r))) {", "(r.from || (several && ofServeHttp(r)))) {"),
  mu("bare", "http.ts", "a unit is held by that word on a port on which a VIZ store answers", "(r.from || ofServeHttp(r))) {", "(r.from || r.bare)) {"),
  mu("bare", "http.ts", "the same, where that store has answered since the request left", "r.bare && runtime.peerOn(h.entity, h.queue.port) === undefined;", "r.bare && h.peer === undefined;"),
  mu("bare", "http.ts", "an answer with half of the fencing headers is a serveHttp's", "r.bare && runtime.peerOn(h.entity, h.queue.port) === undefined;", "!r.from && runtime.peerOn(h.entity, h.queue.port) === undefined;"),
  mu("bare", "http.ts", "the refusal of a step is believed on a port on which a VIZ store answers", "textOf(r), several) && ofServeHttp(r);", "textOf(r), several);"),
  mu("bare", "http.ts", "the refusal of a step is no proof: the next try is counted", "const refused = isRefusal(r.status, textOf(r), several) && ofServeHttp(r);", "const refused = false;"),
  mu("bare", "http.ts", "any status with the word of a refusal is one", "  if (status !== 500 || !body) return false;\n  try {\n    const { outcome, deliveries }", "  if (status < 500 || !body) return false;\n  try {\n    const { outcome, deliveries }"),
  mu("bare", "http.ts", "a unit is refused by the word at the top of its answer alone", "return several ? outcome === \"refused\" && deliveries!.at(-1)!.outcome === \"violation\" :", "return several ? outcome === \"refused\" :"),
  mu("bare", "http.ts", "a unit is refused by any message of it that is a violation", "deliveries!.at(-1)!.outcome === \"violation\" :", "deliveries!.some((d) => d.outcome === \"violation\") :"),
  mu("bare", "http.ts", "the word of a message alone is taken for a unit, and that of a unit for a message alone", "return several ? outcome === \"refused\" && deliveries!.at(-1)!.outcome === \"violation\" : outcome === \"violation\";", "return outcome === \"violation\" || (outcome === \"refused\" && deliveries!.at(-1)!.outcome === \"violation\");"),
  mu("bare", "http.ts", "a step that failed is a step that was refused", "deliveries!.at(-1)!.outcome === \"violation\" : outcome === \"violation\";", "deliveries!.at(-1)!.outcome === \"violation\" : outcome === \"violation\" || outcome === \"error\";"),
  mu("refusals", "http.ts", "a unit that is refused is sent again after the same wait each time", "            await pauses.of(ms, h);\n", "            await pauses.of(retryDelay, h);\n"),
  mu("refusals", "http.ts", "its host is not told", "            if (tell !== undefined) notice(tell);\n", ""),
  mu("refusals", "http.ts", "its host is told at each try", "if (++r.n < at || r.told) return", "if (++r.n < at) return"),
  mu("refusals", "http.ts", "its host is told at the second refusal", "const REFUSED_TELL = 3;", "const REFUSED_TELL = 2;"),
  mu("refusals", "http.ts", "it is given up after some tries", "          r = await post(h, base);\n        }\n", "          r = await post(h, base);\n          if (refused && ++k >= attempts) break;\n        }\n"),
  mu("over", "http.ts", "it is not said that serveHttp refused the step at each try", "          turned(refused ? ", "          if (!refused) turned(refused ? "),
  mu("brief", "http-frontend.ts", "serveHttp says all of each message of a unit that is turned away", "bodies.push(a?.turned && d !== a.turned ?", "bodies.push(false ?"),
  mu("brief", "http-frontend.ts", "it says all of one that is on record", "bodies.push(a?.turned && d !== a.turned ?", "bodies.push(a?.turned && d && d !== a.turned ?"),
  mu("brief", "http-frontend.ts", "it says the outcome alone of every unit", "bodies.push(a?.turned && d !== a.turned ?", "bodies.push(!a || d !== a.turned ?"),
  mu("brief", "http-frontend.ts", "serveDurable says all of each message of a unit that is turned away", "(turned && k < ds.length - 1 ?", "(false ?"),
  mu("brief", "http-frontend.ts", "it says the outcome alone of the last one too", "(turned && k < ds.length - 1 ?", "(turned ?"),
  mu("brief", "http.ts", "it says all of each to a host that tells its callers apart", "toldOf(a.deliveries, a.turned !== undefined, t.body)", "toldOf(a.deliveries, false, t.body)"),
  mu("brief", "http.ts", "it says all of each to a host that does not", "toldOf(a.deliveries, a.turned !== undefined, (d, k)", "toldOf(a.deliveries, false, (d, k)"),
  mu("read", "http.ts", "an answer is read up to 'maxBody' alone", "Math.max(maxBody, asked + ANSWER_ROOM)", "maxBody"),
  mu("read", "http.ts", "an answer is read up to the size of the request and 64 KiB alone", "Math.max(maxBody, asked + ANSWER_ROOM)", "asked + ANSWER_ROOM"),
  mu("read", "http.ts", "the size of the request does not count", "Math.max(maxBody, asked + ANSWER_ROOM)", "Math.max(maxBody, ANSWER_ROOM)"),
  mu("read", "http.ts", "an answer as large as may be is not read", "if (size <= cap) chunks.push(c); else chunks.length = 0; });", "if (size < cap) chunks.push(c); else chunks.length = 0; });"),
  mu("read", "http.ts", "the host is not told that an answer was not read", "h.unread = true;", ""),
  mu("read", "http.ts", "it is told so of a message alone", "if (r.unread !== undefined && several) {", "if (r.unread !== undefined) {"),
  mu("read", "http.ts", "with keys, a larger answer with no fencing headers is none", "if (bare) { end({ status, body, ...unread, bare, ...retryAfter }); return; }", "if (bare && body) { end({ status, body, ...unread, bare, ...retryAfter }); return; }"),
  mu("read", "http.ts", "with keys, a larger answer of a VIZ receiver is taken without its signature", "        if (!body) { bad(", "        if (!body) { end({ status, body, ...unread, bare, from, ...retryAfter }); return; }\n        if (!body) { bad("),
  mu("judged", "http.ts", "it is told so before the answer is judged", "h.unread = true;", "if (h.live()) notice(`${where}: its unit (${h.messages.length} messages, the last '${h.messages.at(-1)!.id}') is settled as taken, and what became of each message of it was not read: the answer is a 200 of more than ${r.unread} bytes`);"),
  { by: "judged", name: "it is told that the receiver took none of them", file: "runtime/durable/index.ts", from: "(blind ? { unread: true as const } :", to: "(false ? { unread: true as const } :" },
  mu("over", "http.ts", "it is told so of a unit that was settled before", "h.unread = true;", "notice(`${where}: its unit is settled as taken, by an answer of more than ${r.unread} bytes`);"),
  mu("over", "http.ts", "the host is told that a unit is held which was settled before", "          if (!h.live()) { done(\"unknown\", r.from, undefined, !r.from); return; }\n", ""),
  mu("over", "http.ts", "the same, of a durable receiver", "          if (!h.live()) { done(\"unknown\", r.from, undefined, !r.from); return; }\n", "          if (!h.live() && !r.from) { done(\"unknown\", r.from, undefined, !r.from); return; }\n"),
  mu("over", "http.ts", "the wait after a refusal is not over with its unit", "            await pauses.of(ms, h);\n", "            await pauses.of(ms);\n"),
  mu("over", "http.ts", "nor is the wait after a deferral", "          } else await pauses.of(deferralDelay(r), h);\n", "          } else await pauses.of(deferralDelay(r));\n"),
  mu("over", "http.ts", "a unit that was settled in the wait has its next try", "          if (closed || !h.live()) return;\n          r = await post(h, base);", "          if (closed) return;\n          r = await post(h, base);"),
  mu("over", "http.ts", "an adapter that closed in the wait makes the next try", "          if (closed || !h.live()) return;\n          r = await post(h, base);", "          if (!h.live()) return;\n          r = await post(h, base);"),
  mu("over", "http.ts", "the close of the adapter leaves the wait", "    pauses.cut();\n    for (const h of timers.values())", "    for (const h of timers.values())"),
  mu("over", "http.ts", "it ends the wait and leaves its timer", "clearTimeout(p.h); p.go(); }", "p.go(); }"),
  mu("over", "http.ts", "the settlement of the unit does so", "cut = () => { clearTimeout(p.h); this.held", "cut = () => { this.held"),
  mu("homeless", "index.ts", "no message is known to be in an answer", "if (act.type === \"deliver\" && qk === this.qkey(i, key) && !toBroker && hold.reader) inAnswer.set(o, hold.reader);", ""),
  mu("homeless", "index.ts", "a message of another conversation is taken for one of the answer", "if (act.type === \"deliver\" && qk === this.qkey(i, key) &&", "if (act.type === \"deliver\" && i === j &&"),
  mu("homeless", "index.ts", "so is one on another port", "if (act.type === \"deliver\" && qk === this.qkey(i, key) &&", "if (act.type === \"deliver\" && (i !== j || qk === this.qkey(i, key)) &&"),
  mu("homeless", "index.ts", "so is one of a timer's step", "if (act.type === \"deliver\" && qk === this.qkey(i, key) && !toBroker && hold.reader) inAnswer.set(o, hold.reader);", "if ((act.type !== \"deliver\" || (qk === this.qkey(i, key) && hold.reader)) && !toBroker) inAnswer.set(o, hold.reader ?? {});"),
  mu("homeless", "index.ts", "so is an Ack, which its broker reads nowhere", "&& !toBroker && hold.reader) inAnswer.set(", "&& hold.reader) inAnswer.set("),
  mu("homeless", "index.ts", "so is one of a step that the host takes itself", "&& !toBroker && hold.reader) inAnswer.set(o, hold.reader);", "&& !toBroker) inAnswer.set(o, hold.reader ?? {});"),
  mu("homeless", "index.ts", "no message to a broker is taken for one of the answer", "&& !toBroker && hold.reader) inAnswer.set(", "&& !this.redelivers(j) && hold.reader) inAnswer.set("),
  mu("homeless", "index.ts", "a message to a broker that is no answer counts nowhere", "(!this.redelivers(j) || (q[k].m !== \"Ack\"", "(!this.redelivers(j) || (q[k].m === \"?\""),
  mu("homeless", "index.ts", "a request counts for each instance whose step is taken meanwhile", "    hold.reader = readerOf(opts);", "    const all = this.self() as { asks?: Reader };\n    hold.reader = all.asks = readerOf(opts) ?? all.asks;"),
  mu("homeless", "http.ts", "serveHttp counts each message with no URL as lost", "absent || (homeless && flight.answered", "absent || (false && flight.answered"),
  mu("homeless", "http.ts", "one of which no try is made counts as lost where the answer has it", "if (homeless === undefined && flight.answered) try {", "if (homeless && flight.answered) try {"),
  mu("homeless", "http.ts", "one of which no try is made is taken for one of the answer on a port with a URL too", "try { homeless = peerUrl(opts.peers, o.port) === undefined; } catch { homeless = false; }", "homeless = true;"),
  mu("homeless", "http.ts", "it takes one that its peer refused for one of the answer", "(homeless && flight.answered && end", "(flight.answered && end"),
  mu("homeless", "http.ts", "it takes each message with no URL for one of the answer", "(homeless && flight.answered && end", "(homeless && end"),
  mu("homeless", "http-frontend.ts", "a host with cors is taken for one whose answers have events", "runtime.receive(entity, port, event, values, of)), (e)", "runtime.receive(entity, port, event, values, readBy({}, of))), (e)", [["import { Malformed, TARGET,", "import { readBy } from \"./left.js\";\nimport { Malformed, TARGET,", "runtime/http-frontend.ts"]]),
  mu("homeless", "http.ts", "a durable sender is taken for a client that reads the events", "const reader: Reader | undefined = fromDurable(req.headers) ? undefined : {};", "const reader: Reader | undefined = {};"),
  mu("homeless", "http.ts", "so it is by serveDurable", "const reader: Reader | undefined = sender.from === undefined ? {} : undefined;", "const reader: Reader | undefined = {};"),
  mu("homeless", "http.ts", "serveDurable counts each message with no URL as lost", "if (!base && inAnswer.has(h)) readThere.add(h);", "void readThere;"),
  mu("homeless", "http.ts", "it takes each one for one of the answer", "if (!base && inAnswer.has(h)) readThere.add(h);", "if (!base) readThere.add(h);"),
  mu("homeless", "http.ts", "it takes one that its peer refuses for one of the answer", "if (!base && inAnswer.has(h)) readThere.add(h);", "if (inAnswer.has(h)) readThere.add(h);"),
  mu("homeless", "durable/index.ts", "it says that no receiver took a message that the answer has", "...(told.length && !there ? { lost:", "...(told.length ? { lost:"),
  mu("unheard", "index.ts", "a message that the host gives the same instance while it takes a request counts as one of that request", "    hold.reader = readerOf(opts);", "    const all = this.self() as { asks?: Map<string, Reader | undefined> }, asks = (all.asks ??= new Map<string, Reader | undefined>());\n    hold.reader = readerOf(opts) ?? asks.get(entity);\n    asks.set(entity, hold.reader);"),
  mu("unheard", "http.ts", "serveHttp takes a message for one of an answer that it was closed before", "answered: inAnswer.has(o) && !closed,", "answered: inAnswer.has(o),"),
  mu("unheard", "http.ts", "serveDurable keeps no request in mind that ended with no answer", "if (once && reader && !given) reader.unread = true;", "void once;"),
  mu("unheard", "http.ts", "it says of each request that it ended with no answer", "if (once && reader && !given) reader.unread = true;", "if (once && reader) reader.unread = true;"),
  mu("unheard", "http.ts", "it forgets that a request with an id has its answer from the record later", "if (once && reader && !given) reader.unread = true;", "if (reader && !given) reader.unread = true;"),
  mu("unheard", "http.ts", "it takes a port that the component requires for one whose requests have that", "})), !retry);", "})), id === undefined);"),
  mu("unheard", "durable/index.ts", "the hand-off of a message takes no account of it", "if (reader && !reader.unread) inAnswer.set(h, reader);", "if (reader) inAnswer.set(h, reader);"),
  mu("homeless", "hooks.ts", "standard error has the key of a conversation", "=> keyless(text).replace(", "=> text.replace("),
  mu("long", "hooks.ts", "the key is looked for from each place that looks like one", "=> keyless(text).replace(", `=> text.replace(/^(\\w+: .*? \\(port '\\w+', key )(?:"(?:[^"\\\\]|\\\\.)*"(?=(?:, id "(?:[^"\\\\]|\\\\.)*")?(?:, delivery \\d+)?\\))|.*(?=\\)))/s, "$1...").replace(`),
  mu("long", "hooks.ts", "a key that is no string is left out up to its first bracket", ": text.lastIndexOf(\")\");", ": text.indexOf(\")\", at);"),
  mu("long", "hooks.ts", "a text that ends with the key has a part of it twice", "return end < at ? text : ", "return "),
  mu("homeless", "hooks.ts", "a key with a quotation mark leaves a part of it there", "\"(?:[^\"\\\\]|\\\\.)*\"(?=(?:, id", "\"[^\"]*\"(?=(?:, id"),
  mu("cut", "http-frontend.ts", "the answers of a unit are not kept", "if (d && a!.outcome === \"taken\" && !(broker && noStep(d))) keep(", "if (!d) keep("),
];

const only = process.argv.indexOf("--only") >= 0 ? process.argv[process.argv.indexOf("--only") + 1] : undefined;
let failures = 0, passes = 0;
const line = (ok: boolean, what: string): void => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const run = async (gate: Gate, code: Code): Promise<Fails> => { const f = new Fails(); try { await GATES[gate](code, f); } catch (e) { f.bad.push(`threw ${String((e as Error)?.stack ?? e).slice(0, 400)}`); } return f; };
const t0 = performance.now();
console.log("[a unit over HTTP]");
const source: Code = { H: await import("../src/runtime/http-store.js"), S: await import("../src/runtime/store/index.js"), K: await import("../src/runtime/hooks.js") };
for (const gate of Object.keys(GATES) as Gate[]) {
  if (only && only !== gate) continue;
  const t = performance.now(), f = await run(gate, source);
  line(!f.bad.length, `${WHAT[gate]}${f.bad.length ? ` (${f.bad.length} wrong):\n       ${f.bad.slice(0, 5).join("\n       ").slice(0, 4_000)}` : `${f.said ? `: ${f.said}` : ""} (${((performance.now() - t) / 1000).toFixed(1)} s)`}`);
}
const its = MUTATIONS.filter((m) => !only || m.by === only);
console.log(`[the mutations: each must fail its check (${its.length})]`);
await eachMutant([{ name: "none", file: "runtime/http.ts", from: "export async function serveHttp(", to: "export async function serveHttp(", by: "same" } as Mu, ...its], async (m, _check, loadFile) => {
  const code: Code = { H: await loadFile("runtime/http-store.ts") as never, S: await loadFile("runtime/store/index.ts") as never, K: await loadFile("runtime/hooks.ts") as never };
  // (a copy with nothing changed passes them all: what fails a mutation is the mutation)
  if (m.name === "none") { const bad: string[] = []; for (const g of new Set(its.map((x) => x.by))) bad.push(...(await run(g, code)).bad.map((x) => `${g}: ${x}`)); line(!bad.length, `a copy with nothing changed passes${bad.length ? `, but: ${bad[0].slice(0, 600)}` : ""}`); return; }
  const f = await run((m as Mu).by, code);
  line(f.bad.length > 0, `${m.name}: ${f.bad.length ? `found (${(m as Mu).by}: ${f.bad[0].replace(/\s+/g, " ").slice(0, 200)})` : `NOT FOUND by ${(m as Mu).by}`}`);
}, true, false);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* it is of the system's temporary folder */ }
console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
process.exit(failures ? 1 : 0);
