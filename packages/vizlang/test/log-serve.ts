// `serveFolder` (src/runtime/log/serve.ts; docs/spec.md, "Components and logs in one folder"): components that are served together from one real folder, over HTTP, with the logs between them.
//   start     what is new is made with `create` alone, and told by its name; a start that is refused, by the binding, by the store or by a component as it would restart, leaves what is on record as it was;
//   half      a start that fails once a component has begun: nothing of it is left running, its run has a stop record, and the next start is as any other;
//   end       the order of the end: the clock, the stop record, the folder; a close as at a crash; an error of the logs, and a component that stops: each is the end of all;
//   places    which component answers at an address, by what the address means and not by how it is written;
//   names     no start depends on a name server: a name is looked up only if its call could close a circle, all of them are waited for together and for two seconds at most, and the host is told of those that are not known;
//   calls     a component that asks another one of the same host is seen, and a circle over that is refused; of an address that comes later, or that nobody can look up, the host is told;
//   after     two programs after each other on one log: the second one has the messages that the first one had, and the group of the first one is removed;
//   hurt      the last message of a log is damaged on the disk, and may have been answered: the host is told at each start, nothing is done on that log, and the rest goes on, until the bytes of it are moved away;
//   told      what a component tells has its name before it, unless it has an `onNotice` of its own; and a folder without a log;
//   kills     a process with both components that is killed at random moments while orders come in: each one is packed once, in the order of its key.
// Each rule of the module is taken out by a mutation, which the gate that its row names has to find.
//   npx tsx test/log-serve.ts [--gate NAME] [--find] [--rounds N]
import { spawn, type ChildProcess } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import type { Generated } from "../src/runtime/index.js";
import { Logs } from "../src/runtime/log/reader.js";
import type { Answers } from "../src/runtime/log/calls.js";
import * as realCalls from "../src/runtime/log/calls.js";
import type { FolderOptions, FolderService } from "../src/runtime/log/serve.js";
import * as realServe from "../src/runtime/log/serve.js";
import { Engine, RealFS } from "../src/runtime/store/engine/index.js";
import { openComponents } from "../src/runtime/store/folder.js";
import { newNonce, type Clock, type Json } from "../src/runtime/store/types.js";
import { checkNames } from "./names.js";

type Serving = Pick<typeof realServe, "serveFolder"> & Pick<typeof realCalls, "answers" | "Names">;
const real: Serving = { serveFolder: realServe.serveFolder, answers: realCalls.answers, Names: realCalls.Names };
const argOf = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const only = argOf("gate"), FIND = process.argv.includes("--find"), ROUNDS = Number(argOf("rounds") ?? 8), CHILD = argOf("child");
let failures = 0;
const say = (ok: boolean, text: string): void => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${text}`); };
const J = (v: unknown): string => JSON.stringify(v);
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
class Bad extends Error {}
const same = (is: unknown, want: unknown, what: string): void => { if (J(is) !== J(want)) throw new Bad(`${what}: ${J(is)}, not ${J(want)}`); };
const must = (ok: unknown, what: string): void => { if (!ok) throw new Bad(what); };
let patience = 10_000;
const until = async (what: string, f: () => boolean | Promise<boolean>, ms = patience): Promise<void> => { for (const t = Date.now(); Date.now() - t < ms; await wait(10)) if (await f()) return; throw new Bad(`it did not come: ${what}`); };

// ---------------------------------------------------------------- the components

const TYPES = "type OrderId = opaque\ntype Goods = opaque\n";
const SHOP = `contract Shop { key order: OrderId  message Place(goods: Goods)  message Placed  queue 1  protocol { initial Idle  Idle ? Place -> Asked  Asked ! Placed -> Idle } }\n`;
const ENTRIES = `contract Entries { key order: OrderId  message Ordered(goods: Goods)  message Ack  message Nack  queue 1  protocol { initial Ready  Ready ? Ordered -> Working  Working ! Ack -> Ready  Working ! Nack -> Ready } }\n`;
const append = (m: string): string => `contract Append { key order: OrderId  message ${m}  queue 1  protocol { initial Open  Open ? ${m.split("(")[0]!} -> Open } }\n`;
const SOURCES = {
  /** appends each order, and answers then */
  shop: [`${TYPES}${SHOP}${append("Ordered(goods: Goods)")}service S { provides cli: Shop  requires out: Append  faults { log on out } }`,
    `component Counter for S per order: OrderId { on cli?Place(goods) { send out[order]!Ordered(goods)  send cli!Placed } }`],
  /** packs what it reads, and appends what it packed, with its number among those of its key */
  packer: [`${TYPES}${ENTRIES}${append("Packed(goods: Goods, n: int[0..1000])")}service S { provides orders: Entries  requires out: Append  external in_stock(goods: Goods): bool  faults { log on orders, log on out } }`,
    `component Packer for S per order: OrderId { var n: int[0..1000] = 0  on orders?Ordered(goods) { if not in_stock(goods) { send orders!Nack } else if n == 1000 { send orders!Ack } else { n = n + 1  send out[order]!Packed(goods, n)  send orders!Ack } } }`],
  /** counts what it reads */
  tally: [`${TYPES}${ENTRIES}service S { provides orders: Entries  faults { log on orders } }`,
    `component Tally for S per order: OrderId { var n: int[0..1000] = 0  on orders?Ordered(goods) { if n < 1000 { n = n + 1 }  send orders!Ack } }`],
  /** the same as another program */
  tally2: [`${TYPES}${ENTRIES}service S { provides orders: Entries  faults { log on orders } }`,
    `component Tally for S per order: OrderId { var n: int[0..1000] = 0  on orders?Ordered(goods) { if n < 999 { n = n + 1 }  send orders!Ack } }`],
  /** orders again what it reads: it waits for the answer of a shop, and then it is done with the message */
  again: [`${TYPES}${SHOP}${ENTRIES}service S { provides orders: Entries  requires shop: Shop max 2  faults { log on orders } }`,
    `component Again for S per order: OrderId { on orders?Ordered(goods) { send shop[order]!Place(goods) }  on shop?Placed { send orders!Ack } }`],
  /** the shop that appends each order twice: another handler, and the same contracts */
  shop2: [`${TYPES}${SHOP}${append("Ordered(goods: Goods)")}service S { provides cli: Shop  requires out: Append  faults { log on out } }`,
    `component Counter for S per order: OrderId { on cli?Place(goods) { send out[order]!Ordered(goods)  send out[order]!Ordered(goods)  send cli!Placed } }`],
  /** the shop and the one that orders again, without the word `log on` */
  shop0: [`${TYPES}${SHOP}${append("Ordered(goods: Goods)")}service S { provides cli: Shop  requires out: Append max 5 }`,
    `component Counter for S per order: OrderId { on cli?Place(goods) { send out[order]!Ordered(goods)  send cli!Placed } }`],
  again0: [`${TYPES}${SHOP}${ENTRIES}service S { provides orders: Entries  requires shop: Shop max 2 }`,
    `component Again for S per order: OrderId { on orders?Ordered(goods) { send shop[order]!Place(goods) }  on shop?Placed { send orders!Ack } }`],
  /** no log at all */
  alone: [`contract Counter { message Add(k: int[1..3])  message Total(n: int[0..1000])  protocol { initial I  I ? Add -> W  W ! Total -> I } }\nservice S { provides cli: Counter }`,
    `component Alone for S { var n: int[0..1000] = 0  on cli?Add(k) { if n + k > 1000 { send cli!Total(n) } else { n = n + k  send cli!Total(n) } } }`],
} as const;
const tmp = CHILD === undefined ? fs.mkdtempSync(path.join(os.tmpdir(), "viz-log-serve-")) : path.dirname(CHILD);
const modules = new Map<string, Promise<Generated>>();
const of = (name: keyof typeof SOURCES): Promise<Generated> => {
  const [s, c] = SOURCES[name];
  if (!modules.has(name)) modules.set(name, loadGenerated(load(s, c), path.join(tmp, CHILD === undefined ? "gen" : `gen-${process.pid}`), name));
  return modules.get(name)!;
};

// ---------------------------------------------------------------- what the gates share

let dirs = 0;
const fresh = (): string => path.join(tmp, `data-${++dirs}`);
/** what is on record in a folder, and not who has or had it */
const record = (dir: string): Record<string, string> => Object.fromEntries((fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => /^(log|base|body|STOP)-/.test(f)).sort().map((f) => [f, fs.readFileSync(path.join(dir, f)).toString("base64")]));
const stopped = (dir: string): number => Math.max(0, ...fs.readdirSync(dir).flatMap((f) => { const m = /^STOP-(\d+)$/.exec(f); return m ? [Number(m[1])] : []; }));
const last = (dir: string): number => Math.max(0, ...fs.readdirSync(dir).flatMap((f) => { const m = /^LOCK-(\d+)/.exec(f); return m ? [Number(m[1])] : []; }));
/** the clock on record, read as a start reads it, and then the run is given up */
async function clockOf(dir: string, components: Record<string, Generated>): Promise<Clock | null> {
  const h = await openComponents(dir, components);
  try { return h.view(Object.keys(components)[0]!).look!().times!().clock; } finally { h.close(); }
}
type Coded = { code?: string; message: string; coded?: { values?: Record<string, unknown> } };
const caught = async (f: () => Promise<unknown>): Promise<Coded | null> => { try { await f(); return null; } catch (e) { return e as Coded; } };
interface World {
  /** a start on the folder, with what the host is told */
  serve(dir: string, components: FolderOptions["components"], o?: Partial<FolderOptions>): Promise<FolderService & { told: string[] }>;
  /** a start that is refused with this code, or with an error that has these words; what is on record is as it was */
  refused(dir: string, components: FolderOptions["components"], why: string | RegExp, o?: Partial<FolderOptions>): Promise<string>;
  /** who answers at an address, once its names are looked up; and what is said of those of which nobody knows it */
  answers(url: string, all: Parameters<Serving["answers"]>[1]): Promise<Answers & { why?: string[] }>;
}
async function inWorld(S: Serving, gate: (w: World) => Promise<void>): Promise<string | null> {
  const open: FolderService[] = [];
  const serve: World["serve"] = async (dir, components, o = {}) => {
    const told: string[] = [], s = await S.serveFolder({ folder: dir, components, onNotice: (n) => { told.push(n); }, ...o });
    open.push(s);
    return { ...s, told };
  };
  const refused: World["refused"] = async (dir, components, why, o = {}) => {
    const was = record(dir), e = await caught(() => serve(dir, components, o));
    must(e && (typeof why === "string" ? e.code === why : why.test(e.message)), `${J(Object.keys(components))}: ${e ? `${e.code ?? "no code"}: ${e.message}` : "it is served"}, not ${String(why)}`);
    same(record(dir), was, `what is on record after the refusal ${String(why)}`);
    return e!.message;
  };
  const answers: World["answers"] = async (url, all) => {
    const names = new S.Names(), its = S.answers(url, all, names);
    if (!its.names?.length) return its;
    await names.find(its.names);
    const now = S.answers(url, all, names);
    return { ...now, ...(now.names?.length && { why: now.names.map((n) => names.why.get(n)!) }) };
  };
  try { await gate({ serve, refused, answers }); return null; } catch (e) { if (e instanceof Bad) return e.message; return `it throws ${(e as Error).stack ?? String(e)}`; } finally { await Promise.all(open.map((s) => s.close().catch(() => undefined))); }
}
const place = async (url: string, order: string, goods: string, id: string): Promise<number> => (await fetch(`${url}/v0/${encodeURIComponent(order)}/cli/Place`, { method: "POST", headers: { "message-id": id, connection: "close" }, body: J({ goods }) })).status;
const named = (told: readonly string[], name: string): string[] => told.filter((n) => n.startsWith(`${name}: `));
const packed = async (s: FolderService, log = "parcels"): Promise<[Json, Json, Json][]> => (await s.logs[log]!.read()).records.map((r) => [r.key, r.fields.goods!, r.fields.n!]);
const shopOf = async () => ({ generated: await of("shop"), logs: { out: "orders" } });
const packerOf = async (in_stock: () => boolean = () => true) => ({ generated: await of("packer"), logs: { orders: { log: "orders", retryDelay: 50 }, out: "parcels" }, externals: { in_stock } });
const create = true;
/** a port of this machine that is taken, and its number */
const taken = (): Promise<{ port: number; free(): void }> => new Promise((ok) => { const s = net.createServer().listen(0, "127.0.0.1", () => { ok({ port: (s.address() as { port: number }).port, free: () => { s.close(); } }); }); });
/** a peer that answers each request with this status; `got`: what it was sent */
const peerOf = (status: number): Promise<{ url: string; got: string[]; free(): void }> => new Promise((ok) => {
  const got: string[] = [], s = http.createServer((q, a) => { let b = ""; q.on("data", (d: Buffer) => { b += d.toString(); }).on("end", () => { got.push(`${q.url} ${b}`); a.statusCode = status; a.end("{}"); }); });
  s.listen(0, "127.0.0.1", () => { ok({ url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, got, free: () => { s.close(); } }); });
});
const isFree = (port: number): Promise<boolean> => new Promise((ok) => { const s = net.createServer().once("error", () => { ok(false); }).listen(port, "127.0.0.1", () => { s.close(() => { ok(true); }); }); });
/** a name server that does not answer */
const never = new Promise<never>(() => { /* nothing */ });
/** what comes within so many ms; otherwise it is an error, and nobody waits for it any more */
async function within<T>(ms: number, what: string, its: Promise<T>): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([its, new Promise<never>((_, no) => { t = setTimeout(() => { no(new Bad(`${what}: it has not come after ${ms} ms`)); }, ms); })]); } finally { clearTimeout(t); }
}
/** while `f` runs these names have these numbers, or will have them, and no other name has one; and the machine has `own`, or nobody can say what it has */
async function withNames(names: Readonly<Record<string, readonly string[] | Promise<readonly string[]> | undefined>>, f: () => Promise<void>, own?: readonly string[] | null): Promise<void> {
  const was = [dns.lookup, os.networkInterfaces] as const;
  dns.lookup = (async (name: string) => { const its = await names[name]; if (!its) throw new Error(`no such name: ${name}`); return its.map((address) => ({ address, family: net.isIP(address) })); }) as unknown as typeof dns.lookup;
  if (own !== undefined) os.networkInterfaces = (() => { if (!own) throw new Error("the system does not say it"); return { net: own.map((address) => ({ address })) }; }) as unknown as typeof os.networkInterfaces;
  try { await f(); } finally { [dns.lookup, os.networkInterfaces] = was; }
}
/** each turn of the run on the logs throws this, or the next `n` of them. `f` is given the third such error, the one that ends the run */
async function withTurn(error: Error, f: (third: Promise<void>) => Promise<void>, n = Infinity): Promise<void> {
  const was = Logs.prototype.turn;
  let thrown = 0, ended!: () => void;
  const third = new Promise<void>((ok) => { ended = ok; });
  // (who waits for the third one goes on once the turn is over, with all that its error does)
  Logs.prototype.turn = function (this: Logs) { if (n-- > 0) { if (++thrown === 3) ended(); throw error; } return was.call(this); };
  try { await f(third); } finally { Logs.prototype.turn = was; }
}
/** while `f` runs no component listens before this has come: so the start that serves it is not through before either */
async function withListening(once: Promise<void>, f: () => Promise<void>): Promise<void> {
  const servers = http.Server.prototype as { listen?: http.Server["listen"] }, was = http.Server.prototype.listen;
  servers.listen = function (this: http.Server, ...its: unknown[]) { void once.then(() => { (was as (...a: unknown[]) => void).apply(this, its); }); return this; } as http.Server["listen"];
  // (it is one of net.Server, and that of the folder's lock stays as it is)
  try { await f(); } finally { delete servers.listen; }
}

const RUNTIME = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "runtime"), FILES = { serve: path.join(RUNTIME, "log", "serve.ts"), calls: path.join(RUNTIME, "log", "calls.ts"), folder: path.join(RUNTIME, "store", "folder.ts") };
const TEXTS = { serve: "", calls: "", folder: "" }, IMPORTS = { calls: 'from "./calls.js"', folder: 'from "../store/folder.js"' };
for (const k of ["serve", "calls", "folder"] as const) TEXTS[k] = fs.readFileSync(FILES[k], "utf8").replace(/\r\n/g, "\n");
/** `serveFolder` with this text of one of its files, beside the other files of src as they are */
async function mutated(name: string, file: keyof typeof FILES, its: string): Promise<Serving> {
  const write = (to: string, of: keyof typeof FILES, what: string): string => {
    const at = path.join(tmp, `${to}.mts`);
    fs.writeFileSync(at, what.replace(/from "(\.[^"]+)\.js"/g, (_, p: string) => `from ${J(pathToFileURL(path.resolve(path.dirname(FILES[of]), `${p}.ts`)).href)}`));
    return pathToFileURL(at).href;
  };
  const other = file === "serve" ? "" : write(`${name}-${file}`, file, its), serving = file === "serve" ? its : TEXTS.serve.replace(IMPORTS[file], `from ${J(other)}`);
  if (file !== "serve" && serving === TEXTS.serve) throw new Error(`serve.ts does not import ${file} by that name`);
  const { serveFolder } = await import(write(name, "serve", serving)) as typeof realServe;
  const { answers, Names } = file === "calls" ? await import(other) as typeof realCalls : realCalls;
  return { serveFolder, answers, Names };
}
/** the one of an earlier version of vizlang, as far as a folder names it */
let was: Promise<Serving> | undefined;
const earlier = (): Promise<Serving> => (was ??= mutated("earlier", "folder", TEXTS.folder.replace("vizlang: VERSION", 'vizlang: "0.1.99"')));

/** The gates `word` and `upgrade`: the word gained or lost, by a port that reads or one that appends, while an instance owes something there */
async function words({ serve, refused }: World, upgrade: boolean): Promise<void> {
  const [shop, shop0, again, again0] = await Promise.all((["shop", "shop0", "again", "again0"] as const).map(of)), logs = { orders: {} }, before = await earlier();
  interface Case { what: string; had: (url: string) => FolderOptions["components"]; now: (url: string) => FolderOptions["components"]; first: Partial<FolderOptions>; then?: Partial<FolderOptions>; prepare: (s: FolderService) => Promise<void>; goes: (s: FolderService, got: string[]) => Promise<void> }
  const asks = async (s: FolderService): Promise<void> => { same(await place(s.components.a!.url, "k", "#lamp", "1"), 200, "the order"); };
  const answers = async (s: FolderService, got: string[]): Promise<void> => {
    await until("the shop is asked", () => got.includes('/v0/k/shop/Place {"goods":"#lamp"}'));
    const a = await fetch(`${s.components.a!.url}/v0/k/shop/Placed`, { method: "POST", headers: { "message-id": "p1", "conversation-key": "#k", connection: "close" }, body: "{}" });
    must(a.status === 200 && /"msg":"Ack"/.test(await a.text()), "the one that waited for the shop is done");
  };
  const CASES: Case[] = [
    { what: "a port that appends gains the word, and a message waits on its queue", had: (url) => ({ a: { generated: shop0!, peers: { out: url } } }), now: () => ({ a: { generated: shop!, logs: { out: "orders" } } }), first: { create }, then: { create, logs },
      prepare: asks, goes: async (_, got) => { await until("the message that waited is handed on", () => got.includes('/v0/k/out/Ordered {"goods":"#lamp"}')); } },
    { what: "a port that appends loses the word", had: () => ({ a: { generated: shop!, logs: { out: "orders" } } }), now: (url) => ({ a: { generated: shop0!, peers: { out: url } } }), first: { create, logs },
      prepare: asks, goes: async (s) => { same((await s.logs.orders!.read()).records.length, 1, "the log"); } },
    { what: "a port that reads loses the word, and a message is in hand", had: (url) => ({ a: { generated: again!, logs: { orders: "orders" }, peers: { shop: url } } }), now: (url) => ({ a: { generated: again0!, peers: { shop: url } } }), first: { create, logs },
      prepare: async (s) => { await s.logs.orders!.append("Ordered", "#k", { goods: "#lamp" }); await until("the message is in hand", () => s.logs.orders!.report().groups[0]?.held.length === 1); },
      goes: async (s, got) => { await answers(s, got); await until("the message is done", () => s.logs.orders!.report().groups[0]?.left.count === 0); } },
    { what: "a port that reads gains the word, and a client waits for an answer", had: (url) => ({ a: { generated: again0!, peers: { shop: url } } }), now: (url) => ({ a: { generated: again!, logs: { orders: "orders" }, peers: { shop: url } } }), first: { create }, then: { create, logs },
      prepare: async (s) => { same((await fetch(`${s.components.a!.url}/v0/k/orders/Ordered`, { method: "POST", headers: { "message-id": "1", connection: "close" }, body: J({ goods: "#lamp" }) })).status, 200, "the message of a client"); }, goes: answers },
  ];
  const bad: string[] = [];
  for (const c of CASES) {
    const { what } = c, dir = fresh(), deaf = await peerOf(503);
    const first = upgrade ? await before.serveFolder({ folder: dir, components: c.had(deaf.url), onNotice: () => { /* not of this gate */ }, ...c.first }) : await serve(dir, c.had(deaf.url), c.first);
    await c.prepare(first).finally(() => first.close());
    deaf.free();
    const now = c.now(deaf.url), why = "runtime.store_other_program";
    try {
      const id = /\(program ([0-9a-f]+)\), and this is/.exec(await refused(dir, now, why, c.then))?.[1];
      must(id, "the text does not name the program that the folder has");
      await refused(dir, { a: { ...now.a!, replaces: id! } }, why, c.then);
    } catch (e) { if (!(e instanceof Bad)) throw e; bad.push(`${what}: ${e.message}`); continue; }
    // under another name it begins in the same folder, with instances of its own
    const other = await serve(dir, { b: now.a! }, { create, ...c.then });
    same([Object.keys(other.components), named(other.told, "made").length], [["b"], 1], what);
    await other.close();
    // (nothing of the old one is lost: it goes on)
    const peer = await peerOf(200), s = await serve(dir, c.had(peer.url));
    await c.goes(s, peer.got).finally(async () => { await s.close(); peer.free(); });
  }
  must(!bad.length, bad.join("\n       "));
}

/** With `replaces`, another handler goes on from the state of the old one, and may append more in one step: the room that a log has on record is asked again */
async function grows({ serve, refused }: World, upgrade: boolean): Promise<void> {
  const [shop, shop2] = await Promise.all((["shop", "shop2"] as const).map(of)), log = { orders: "orders" }, before = await earlier(), logs = { out: "orders" }, largest = 1000;
  const room = (bytes: number) => ({ logs: { [log.orders]: { largest, room: { bytes, policy: "refuse" as const } } } }), least = async (generated: Generated): Promise<number> => {
    const e = await caught(() => serve(fresh(), { a: { generated, logs } }, { create, ...room(1) }));
    same(e?.code, "runtime.log_too_small", "a room of one byte");
    return e!.coded!.values!.needs as number;
  };
  const [one, two] = [await least(shop!), await least(shop2!)];
  must(two === 2 * one, `a step of two messages needs ${two}, and one of one ${one}`);
  const dir = fresh(), old = { a: { generated: shop!, logs } }, first = upgrade ? await before.serveFolder({ folder: dir, components: old, create, onNotice: () => { /* not of this gate */ }, ...room(one) }) : await serve(dir, old, { create, ...room(one) });
  await place(first.components.a!.url, "k", "#lamp", "1").finally(() => first.close());
  const id = /replaces: \{ "a": "([^"]+)" \}/.exec(await refused(dir, { a: { generated: shop2!, logs } }, "runtime.store_other_program"))?.[1];
  must(id, "the text does not say how the host gives its word");
  const now = { a: { generated: shop2!, logs, replaces: id! } };
  await refused(dir, now, "runtime.log_too_small");
  let s = await serve(dir, old);
  same(await place(s.components.a!.url, "k", "#chair", "2"), 200, "an order at the old program, after the new one was refused");
  await s.close();
  s = await serve(dir, now, room(two));
  same(await place(s.components.a!.url, "k", "#desk", "3"), 200, "an order at the new one, with room for its step");
  same((await s.logs.orders!.read()).records.slice(-2).map((m) => m.fields.goods), ["#desk", "#desk"], "what its step appended");
}

// ---------------------------------------------------------------- the gates

const GATES: Record<string, (w: World) => Promise<void>> = {
  start: async ({ serve, refused }) => {
    const dir = fresh(), shop = await shopOf(), packer = await packerOf(), both = { shop, packer };
    await refused(dir, both, "runtime.store_missing");
    must(!fs.existsSync(dir), "a start without create has made the folder");
    let s = await serve(dir, both, { create });
    same([s.told.length, named(s.told, "made").length], [1, 1], "what the host is told of a new folder: once, each thing by its name");
    must(/Leave create out from the next start on$/.test(s.told[0]!), `what is made is told without a word on the next start: ${s.told[0]}`);
    for (const what of [`the folder ${J(dir)}`, "the log orders", "the log parcels", "the component shop", "the component packer"]) must(named(s.told, "made")[0]!.includes(what), `what is made has no ${what}: ${J(s.told)}`);
    same([await place(s.components.shop!.url, "a", "#lamp", "1"), await place(s.components.shop!.url, "b", "#chair", "2")], [200, 200], "two orders");
    await until("two parcels", async () => (await packed(s)).length === 2);
    await s.close();
    same(await s.ended, { why: "closed" }, "the end");

    // what the binding refuses, by what is on record and by what is asked for; the second component is the one that is refused, so the first one could have begun
    await refused(dir, { ...both, tally: { generated: await of("tally"), logs: { orders: "orders" } } }, "runtime.component_missing");
    await refused(dir, { ...both, packer: { ...packer, logs: { orders: "orders", out: "others" } } }, "runtime.log_missing");
    await refused(dir, { ...both, packer: { ...packer, logs: { orders: "orders" } } }, "runtime.log_unbound");
    await refused(dir, { ...both, packer: { ...packer, logs: { orders: "others", out: "parcels" } } }, "runtime.log_group", { create });
    await refused(dir, both, "runtime.log_needs_truncated", { logs: { orders: { age: 86_400_000 } } });
    // what the store refuses
    await refused(dir, { shop, packer: { generated: await of("shop"), logs: { out: "orders" } } }, "runtime.store_other_program");
    // what is no option, and what a component does not take
    await refused(dir, both, /serveFolder has no option 'log'/, { log: {} } as never);
    await refused(dir, { shop: { ...shop, folder: "x" } as never }, /components\.shop takes no option 'folder'/);
    await refused(dir, {}, /has one at least/);
    await refused(dir, both, /create is true/, { create: 1 as never });
    await refused(dir, both, /restored is true/, { restored: 1 as never });
    await refused(dir, { shop: {} as never }, /components\.shop is \{ generated, \.\.\. \}/);
    await refused(dir, { ...both, packer: { ...packer, generated: { ...packer.generated, version: "0.0.1" } } }, "runtime.module_version");
    await refused(dir, { ...both, packer: { ...packer, instanceKey: (x: string) => x } as never }, /instanceKey/);

    // Another run serves the folder, and no lock tells of it. Where it writes its files anew under a look, that finds that the log changed, and is made again, three times in all (docs/design/durable-op6.md 4.7). Then the start is refused, with what is there as the other run left it, and that one goes on
    const { look } = Engine.prototype, { read } = RealFS.prototype, other = new Engine(new RealFS(dir), { nonce: newNonce() });
    must(other.fence(last(dir) + 1) === "ok", "the other run has the folder");
    let under = 3, looks = 0, reads = 0, left: unknown;
    Engine.prototype.look = function (this: Engine, ...of: Parameters<Engine["look"]>) { looks++; reads = under-- > 0 ? 2 : 0; return look.apply(this, of); };
    // (at its second read, the first one behind the segment that it has in its memory)
    RealFS.prototype.read = function (this: RealFS, name: string) { if (reads && --reads === 0) { for (let i = 0; i < 2; i++) must(other.compact() === "ok", "the other run writes its files anew"); left = record(dir); } return read.call(this, name); };
    try {
      const e = await caught(() => serve(dir, both));
      same([e?.code, e?.coded?.values, looks, record(dir)], ["runtime.store_in_use", { folder: dir }, 3, left], `a start under whose looks another run writes (${e?.message})`);
      must(e!.message.startsWith(`the folder ${J(dir)} is in use: another run writes to it while this start reads it`) && e!.message.includes("Stop it, or start again once it has ended"), `what it is told: ${e!.message}`);
      must(other.compact() === "ok", "the other run goes on");
      under = 2; looks = 0; s = await serve(dir, both); await s.close();
      same([looks, other.compact()], [3, "fenced"], "how often a start looks that goes on, and what the other run finds then");
    } finally { Engine.prototype.look = look; RealFS.prototype.read = read; other.close(); }

    // what a component refuses as it restarts
    s = await serve(dir, { packer, shop: { ...shop, authenticate: () => "#me" } });
    same([await place(s.components.shop!.url, "c", "#lamp", "1"), named(s.told, "made")], [200, []], "an order by somebody with a name");
    await until("a third parcel", async () => (await packed(s)).length === 3);
    await s.close();
    await refused(dir, { packer, shop }, "runtime.callers_unnamed");
    s = await serve(dir, { packer, shop: { ...shop, unnamedCallers: true } });
    same(await packed(s), [["#a", "#lamp", 1], ["#b", "#chair", 1], ["#c", "#lamp", 1]], "the parcels after all that was refused");

    // a limit goes to the log, and what is on record stays without it; and another life of the logs after a restore
    const place0 = (await s.logs.parcels!.read()).next;
    await s.close();
    s = await serve(dir, { packer, shop: { ...shop, unnamedCallers: true } }, { restored: true, logs: { parcels: { room: { bytes: 1 << 24, policy: "refuse" } } } });
    same([named(s.told, "restored").length, named(s.told, "log_limits").length, s.logs.parcels!.report().limits.room?.policy], [1, 1, "refuse"], "a restore, and a limit");
    same((await caught(() => s.logs.parcels!.read(place0)))?.code, "runtime.log_place", "a place from before the restore");
  },

  half: async ({ serve, refused }) => {
    const dir = fresh(), shop = await shopOf(), packer = await packerOf(), at = await taken(), mine = await taken();
    mine.free();
    await until("a free port", () => isFree(mine.port));
    const told: string[] = [], e = await caught(() => serve(dir, { shop: { ...shop, port: mine.port }, packer: { ...packer, port: at.port } }, { create, onNotice: (n) => { told.push(n); } }));
    same((e as { code?: string } | null)?.code, "EADDRINUSE", "a start with a port that is taken");
    must(await isFree(mine.port), "the component that had begun is still served");
    same([stopped(dir), last(dir)], [1, 1], "the stop record of the start that failed");
    at.free();
    // (the components and the logs are there now, so nothing has to be made)
    let s = await serve(dir, { shop, packer });
    same([...s.told], [], "what the next start tells");
    same(await place(s.components.shop!.url, "a", "#lamp", "1"), 200, "an order after the next start");
    await until("a parcel", async () => (await packed(s)).length === 1);
    await s.close();

    // the second one is refused for its program: the first one has not begun
    await refused(dir, { shop, packer: { generated: await of("alone") } }, "runtime.store_other_program");
    s = await serve(dir, { shop, packer });
    same([...s.told], [], "what the start right after that refusal tells");
    await s.close();
    // an error of the logs that ends the run while the components begin: none of them listens before it
    await within(10_000, "a start whose logs fail", withTurn(new Error("a turn that fails"), (third) => withListening(third, () => refusedAs(() => serve(dir, { shop, packer }), /a turn that fails/))));
    same(stopped(dir), last(dir), "the stop record after an error at the start");
    // the same with nobody who waits: either the start hears of it, or the service that it gave, which ends by itself and tells the host
    await withTurn(new Error("a turn that fails"), async () => {
      const told: string[] = [];
      let its: FolderService | undefined;
      const e = await caught(async () => { its = await serve(dir, { shop, packer }, { onNotice: (n) => { told.push(n); } }); }), end = its && await within(10_000, "the end of a service whose logs fail", its.ended);
      must(its ? end?.why === "failed" && end.error.message === "a turn that fails" && told.some((n) => /the service has ended by itself \(failed\): a turn that fails/.test(n)) : e?.message === "a turn that fails", `of logs that fail as the service begins: ${J([e?.message, end, told])}`);
    });
    same(stopped(dir), last(dir), "the stop record after an error right after the start");
    // another run takes the folder between the look of this start and its fence (one that took the owner of the lock for dead)
    let later = false;
    const mine1 = last(dir) + 1, between = { ...packer, get unnamedCallers() {
      if (!later && last(dir) === mine1) { later = true; const e = new Engine(new RealFS(dir), { nonce: newNonce() }); must(e.fence(mine1 + 1) === "ok", "the later run has the folder"); e.close(); }
      return false;
    } }, lost = await caught(() => serve(dir, { shop, packer: between }));
    same([later, lost?.code], [true, "runtime.store_in_use"], `a start that lost the folder before its fence (${lost?.message})`);
    s = await serve(dir, { shop, packer });
    same([[...s.told], await packed(s)], [[], [["#a", "#lamp", 1]]], "the start after both");
  },

  end: async ({ serve }) => {
    const dir = fresh(), shop = await shopOf(), packer = await packerOf(), programs = { shop: shop.generated, packer: packer.generated };
    let s = await serve(dir, { shop, packer }, { create });
    const url = s.components.shop!.url, { orders } = s.logs;
    await place(url, "a", "#lamp", "1");
    must(stopped(dir) === 0, "a stop record of a run that goes on");
    const first = s.close(), second = s.close();
    await Promise.all([first, second]);
    same([stopped(dir), await s.ended], [1, { why: "closed" }], "the end by the host");
    let c = await clockOf(dir, programs);
    must(c && c.now === c.next, `the clock of a store that is closed: ${J(c)}`);
    must(/are not served any more/.test((await caught(() => orders!.append("Ordered", "#z", { goods: "#z" })))?.message ?? ""), "an append after the end");
    same(await caught(() => place(url, "a", "#lamp", "2")) === null, false, "a request after the end");

    // as at a crash: nothing is put on record
    s = await serve(dir, { shop, packer });
    const was = stopped(dir);
    await s.close({ stop: false });
    same([stopped(dir), (await s.ended).why], [was, "closed"], "a close as at a crash");
    c = await clockOf(dir, programs);
    must(c && c.next! > c.now, `the clock after a crash: ${J(c)}`);

    // one component stops: that is the end of all, and the folder and the ports are free
    for (const name of ["shop", "packer"]) {
      s = await serve(dir, { shop, packer });
      const at = Object.values(s.components).map((x) => Number(new URL(x.url).port));
      s.components[name]!.runtime.stop();
      same(await Promise.race([s.ended, wait(5000)]), { why: "closed" }, `the end once ${name} has stopped`);
      same([stopped(dir), await isFree(at[0]!), await isFree(at[1]!)], [last(dir), true, true], `what is left once ${name} has stopped`);
    }

    // an error in a turn of the logs: one is told, and the service goes on; and one in each turn is the end
    s = await serve(dir, { shop, packer });
    await withTurn(new Error("a turn that fails once"), async () => {
      await s.logs.orders!.append("Ordered", "#p", { goods: "#p" });
      await until("the parcel after a turn that failed", async () => (await packed(s)).some(([k]) => k === "#p"));
    }, 1);
    same(named(s.told, "log_turn").map((n) => n.includes("a turn that fails once")), [true], "what the host is told of a turn that failed once");
    await withTurn(new Error("a turn that fails"), async () => {
      await s.logs.orders!.append("Ordered", "#q", { goods: "#q" });
      const e = await Promise.race([s.ended, wait(5000)]) as { why: string; error?: Error } | undefined;
      same([e?.why, e?.error?.message], ["failed", "a turn that fails"], "the end by an error of the logs");
    });
    must(s.told.some((n) => /the service has ended by itself \(failed\): a turn that fails/.test(n)), `what the host is told of it: ${J(s.told)}`);
    s = await serve(dir, { shop, packer });
    await until("the parcel of what was appended", async () => (await packed(s)).some(([k]) => k === "#q"));
  },

  hurt: async ({ serve }) => {
    const dir = fresh(), shop = await shopOf(), packer = await packerOf();
    let s = await serve(dir, { shop, packer }, { create });
    await place(s.components.shop!.url, "a", "#lamp", "1");
    await until("a parcel", async () => (await packed(s)).length === 1);
    await s.close();
    s = await serve(dir, { shop });
    await s.logs.orders!.append("Ordered", "#b", { goods: "#the-last-one" });
    // (as a kill leaves the folder: what the run writes as it ends is not there)
    const file = path.join(dir, fs.readdirSync(dir).filter((f) => /^log-\d+\.viz$/.test(f)).sort().at(-1)!), bytes = fs.readFileSync(file), at = bytes.lastIndexOf("#the-last-one");
    await s.close({ stop: false });
    must(at > 0, "the message is not in the newest file");
    bytes[at + 1]! ^= 1;
    fs.writeFileSync(file, bytes);
    for (let i = 0; i < 2; i++) {
      s = await serve(dir, { shop, packer });
      const its = named(s.told, "log_damaged"), side = fs.readdirSync(dir).filter((f) => f.startsWith("tail-"));
      must(its.length === 1 && side.length === 1 && its[0]!.startsWith("log_damaged: the log orders: ") && its[0]!.includes(side[0]!), `what the host is told of a damaged log: ${J(s.told)}; ${J(side)}`);
      // (its step is not made, and the client has no answer that says it was)
      let status = 0;
      try { status = await place(s.components.shop!.url, "a", "#chair", "2"); } catch { /* the connection was cut */ }
      must(status === 0 || status >= 500, `an order whose log is damaged is answered ${status}`);
      same((await s.logs.parcels!.append("Packed", "#x", { goods: "#x", n: 1 })).outcome, "appended", "the other log");
      same((await packed(s)).filter(([k]) => k === "#b"), [], "what is done with a message that is damaged");
      await s.close();
    }
    for (const f of fs.readdirSync(dir)) if (f.startsWith("tail-")) fs.renameSync(path.join(dir, f), `${dir}-${f}`);
    s = await serve(dir, { shop, packer });
    same([named(s.told, "log_damaged"), await place(s.components.shop!.url, "a", "#chair", "2")], [[], 200], "once the bytes are moved away");
    await until("the parcel of that order", async () => (await packed(s)).some(([, goods]) => goods === "#chair"));
    await s.close();
  },

  places: async ({ answers }) => {
    const own = ["127.0.0.1", "::1", "10.0.0.7", "fd00::7", "fe80::7%net"], names = { "shop.example": ["10.0.0.7"], "other.example": ["192.0.2.1", "2001:db8::1"], "both.example": ["::1", "127.0.0.1"], "late.example": never };
    // (an address; where the shop listens; whether it answers there, "?" where nobody can say)
    const ROWS: [url: string, host: string, is: boolean | "?", port?: number][] = [
      ["http://127.0.0.1:8080", "127.0.0.1", true], ["http://127.0.0.1:8080/", "127.0.0.1", true], ["http://localhost:8080", "127.0.0.1", true], ["http://LocalHost.:8080", "127.0.0.1", true], ["http://shop.localhost:8080", "127.0.0.1", true],
      ["http://0x7f.1:8080", "127.0.0.1", true], ["http://2130706433:8080", "127.0.0.1", true], ["http://[::ffff:127.0.0.1]:8080", "127.0.0.1", true], ["http://0.0.0.0:8080", "127.0.0.1", true], ["http://127.0.0.1:8080", "::ffff:127.0.0.1", true],
      ["http://127.0.0.2:8080", "127.0.0.1", false], ["http://127.0.0.2:8080", "0.0.0.0", true], ["http://[::1]:8080", "127.0.0.1", false], ["http://[::1]:8080", "0.0.0.0", false], ["http://[::1]:8080", "::", true], ["http://127.0.0.1:8080", "::", true], ["http://127.0.0.1:8080", "", true],
      ["http://[::]:8080", "::1", true], ["http://localhost:8080", "::1", true], ["http://[0:0::1]:8080", "0:0:0::1", true], ["http://127.0.0.1:8080", "localhost", true], ["http://127.0.0.1:8080", "LOCALHOST", true],
      ["http://10.0.0.7:8080", "0.0.0.0", true], ["http://10.0.0.7:8080", "127.0.0.1", false], ["http://10.0.0.8:8080", "0.0.0.0", false], ["http://[fd00:0::7]:8080", "::", true], ["http://[fe80::7]:8080", "::", true], ["http://[fd00::8]:8080", "::", false],
      ["http://shop.example:8080", "0.0.0.0", true], ["http://shop.example:8080", "127.0.0.1", false], ["http://shop.example:8080", "shop.example", true], ["http://SHOP.example.:8080", "::", true], ["http://other.example:8080", "::", false], ["http://both.example:8080", "127.0.0.1", true],
      ["http://none.example:8080", "127.0.0.1", "?"], ["http://127.0.0.1:8080", "none.example", "?"], ["http://late.example:8080", "127.0.0.1", "?"], ["http://none.example:8082", "127.0.0.1", false],
      ["http://127.0.0.1", "127.0.0.1", true, 80], ["http://127.0.0.1", "127.0.0.1", false, 443], ["https://127.0.0.1", "127.0.0.1", true, 443], ["http://127.0.0.1:8082", "127.0.0.1", false], ["http://127.0.0.1:0", "127.0.0.1", false, 0], ["127.0.0.1:8080", "127.0.0.1", false], ["", "127.0.0.1", false],
    ];
    await withNames(names, async () => {
      for (const [url, host, is, port = 8080] of ROWS) {
        const r = await within(5000, url, answers(url, [{ name: "other", host, port: port + 1 }, { name: "shop", host, port }]));
        must(is === "?" ? r.at === undefined && J(r.could) === '["shop"]' && (url.includes("late") ? /^late.example had no answer in two seconds$/ : /^no such name: none/).test(r.why?.join() ?? "") : J(r) === J(is ? { at: "shop" } : {}), `${url}, and the shop listens at ${host}, ${port}: ${J(r)}`);
      }
      const two = [{ name: "a", host: "127.0.0.1", port: 8080 }, { name: "b", host: "::1", port: 8080 }];
      same([await answers("http://localhost:8080", two), await answers("http://[::1]:8080", two)], [{ could: ["a", "b"], names: [] }, { at: "b" }], "two components at one port");
    }, own);
    await withNames({}, async () => { same([await answers("http://127.0.0.1:8080", [{ name: "shop", host: "0.0.0.0", port: 8080 }]), await answers("http://10.0.0.7:8080", [{ name: "shop", host: "0.0.0.0", port: 8080 }])], [{ at: "shop" }, {}], "where the system does not say which numbers it has"); }, null);
  },

  names: async ({ serve, refused }) => {
    const ports = await Promise.all([taken(), taken()]);
    for (const p of ports) p.free();
    const [p1, p2] = ports.map((p) => p.port) as [number, number], [shop, its, front] = [{ ...await shopOf(), port: p1 }, await of("again"), await of("again0")], logs = { orders: { room: { bytes: 1 << 24, policy: "refuse" as const } } }, circles = (s: { told: string[] }): string[] => named(s.told, "log_circle");
    /** orders again at the address that `url` gives, and how often it was read */
    const again = (url: () => string | undefined) => { const reads = { n: 0 }; return { reads, c: { generated: its, logs: { orders: "orders" }, retryDelay: 20, peers: { get shop() { reads.n++; return url()!; } } } }; };
    const asked: Record<string, number> = {}, known = (names: Readonly<Record<string, readonly string[] | Promise<readonly string[]>>>) => new Proxy(names, { get: (of, n: string) => { asked[n] = (asked[n] ?? 0) + 1; return of[n]; } });
    const both = async (...all: (() => Promise<void>)[]): Promise<void> => { await Promise.all(all.map((f) => f())); };
    // two names without an answer, whose calls could each close a circle: the start waits for both together, two seconds and no more, and the service runs. The host is told of each
    let answer!: (numbers: string[]) => void;
    await withNames(known({ "one.invalid": new Promise((ok) => { answer = ok; }), "two.invalid": never, "begun.invalid": never, "after.invalid": never }), () => both(async () => {
      const one = again(() => `http://one.invalid:${p1}`), two = again(() => `http://two.invalid:${p1}`);
      const s = await within(3500, "a start while the name server does not answer", serve(fresh(), { shop, one: one.c, two: two.c }, { create, logs }));
      const says = (c: string) => `log_circle: nobody can say where the address of the port shop of ${c} goes, http://${c}.invalid:${p1}: ${c}.invalid had no answer in two seconds. If shop answers there, it can be part of a circle with which a start is refused: `;
      must(circles(s).length === 2 && circles(s)[0]!.startsWith(says("one")) && circles(s)[1]!.startsWith(says("two")), `of names without an answer the host is told ${J(circles(s))}`);
      same(await place(s.components.shop!.url, "k", "#lamp", "1"), 200, "an order at a service whose name server does not answer");
      // (each of them is used again and again, and is not looked up a second time while the first answer is missing)
      const had = [one.reads.n, two.reads.n];
      await until("the addresses are used", () => one.reads.n > had[0]! + 4 && two.reads.n > had[1]! + 4);
      same([asked["one.invalid"], asked["two.invalid"], circles(s).length], [1, 1, 2], "how often each name is looked up, and how often the host is told");
      // (the answer comes: the next use of the address knows it)
      answer(["127.0.0.1"]);
      await until("the answer is heard of", () => circles(s).length === 3);
      must(circles(s)[2]!.startsWith(`log_circle: the address of the port shop of one is http://one.invalid:${p1} now, and shop answers there. A start with it is refused: `) && asked["one.invalid"] === 1, `of an answer that came late the host is told ${circles(s)[2]}, and the name was looked up ${asked["one.invalid"]} times`);
      await s.close();
    }, async () => {
      // an address that comes as the service begins: the start does not wait for its name, and the host is told after it
      let reads = 0, there = false;
      const late = again(() => (++reads > 1 ? `http://begun.invalid:${p2}` : undefined)), later = again(() => (there ? `http://after.invalid:${p2}` : undefined)), l = await within(1500, "a start with an address that came meanwhile", serve(fresh(), { shop: { ...shop, port: p2 }, late: late.c, later: later.c }, { create, logs }));
      same(circles(l), [], "what the host is told of it at once");
      // (and another one a second after it: of this one too nobody says that it had no answer before it had its two seconds)
      await until("the name of the first one is looked up, and nobody has used it", () => asked["begun.invalid"] === 1);
      await wait(1000);
      there = true;
      await l.logs.orders!.append("Ordered", "#k", { goods: "#lamp" });
      await until("the name of the second one is looked up", () => asked["after.invalid"] === 1);
      const from = Date.now();
      await until("the host is told of the second one", () => circles(l).some((x) => x.includes("after.invalid had no answer in two seconds")));
      must(Date.now() - from > 1700 && circles(l).length === 2 && circles(l)[0]!.includes("begun.invalid had no answer in two seconds"), `${Date.now() - from} ms after its name was looked up the host is told ${J(circles(l))}`);
      await l.close();
    }));
    // where the call could close no circle nobody is asked: no log refuses; another port; and a component that none waits for
    for (const k of Object.keys(asked)) delete asked[k];
    await withNames(known({}), async () => {
      for (const [c, port, more] of [[again(() => `http://one.invalid:${p1}`).c, p1, {}], [again(() => `http://one.invalid:${p2}`).c, p1, { logs }], [{ generated: front, peers: { shop: `http://one.invalid:${p1}` } }, p1, { logs }]] as [FolderOptions["components"][string], number, Partial<FolderOptions>][]) {
        const s = await serve(fresh(), { shop: { ...shop, port }, c }, { create, ...more });
        same([asked, circles(s)], [{}, []], "the names that are looked up where there can be no circle, and what the host is told");
        await s.close();
      }
    });
    // (and where a circle is known the start is refused before anybody is asked)
    await withNames(known({ "one.invalid": never }), async () => {
      await refused(fresh(), { shop, known: again(() => `http://127.0.0.1:${p1}`).c, c: again(() => `http://one.invalid:${p1}`).c }, "runtime.log_circle", { create, logs });
      same(asked, {}, "the names that are looked up by a start that is refused anyway");
    });
    // a circle over two names: each call alone closes none. The third one calls into it, and nobody waits for it
    const [n1, n2] = [`http://one.invalid:${p2}`, `http://two.invalid:${p1}`], three = () => ({ a: { ...again(() => n1).c, port: p1 }, b: { ...again(() => n2).c, port: p2 }, c: again(() => n2).c });
    await withNames({}, async () => {
      const s = await serve(fresh(), three(), { create });
      same(circles(s).map((x) => /port shop of (.) goes, (\S+): no such name: (\S+)\. If (.) answers/.exec(x)?.slice(1)), [["a", n1, "one.invalid", "b"], ["b", n2, "two.invalid", "a"]], "what the host is told of a circle over two names");
      await s.close();
    });
    await withNames({ "one.invalid": ["127.0.0.1"], "two.invalid": ["127.0.0.1"] }, async () => { await refused(fresh(), three(), "runtime.log_circle", { create }); });
  },

  calls: async ({ serve, refused }) => {
    const at = await taken();
    at.free();
    const shop = { ...await shopOf(), port: at.port }, its = await of("again"), again = (peer: string) => ({ generated: its, logs: { orders: "orders" }, peers: { shop: peer } });
    const logs = { orders: { room: { bytes: 1 << 24, policy: "refuse" as const } } };
    for (const host of ["127.0.0.1", "localhost", "localhost."]) {
      const why = await refused(fresh(), { shop, again: again(`http://${host}:${at.port}`) }, "runtime.log_circle", { create, logs });
      must(/again waits on its port shop for an answer of shop/.test(why), `the way of the circle: ${why}`);
    }
    await until("the port of the shop", () => isFree(at.port));
    // (the same with a shop somewhere else, and with a log that refuses nothing)
    const circles = (s: { told: string[] }): string[] => named(s.told, "log_circle");
    await withNames({ "there.invalid": ["192.0.2.1"] }, async () => {
      for (const [peer, more] of [[`http://127.0.0.1:${at.port === 1 ? 2 : 1}`, { logs }], [`http://there.invalid:${at.port}`, { logs }], [`http://127.0.0.1:${at.port}`, {}], [`http://none.invalid:${at.port}`, {}]] as [string, Partial<FolderOptions>][]) {
        const s = await serve(fresh(), { shop, again: again(peer) }, { create, ...more });
        same(circles(s), [], `what the host is told of ${peer}`);
        await s.close();
      }
    });
    // an address that comes while the service begins: no circle is served. Nothing of it is left running
    {
      let n = 0;
      const dir = fresh(), late = { ...again(""), get peers(): Record<string, string> { return ++n > 1 ? { shop: `http://127.0.0.1:${at.port}` } : {}; } };
      const e = await caught(() => serve(dir, { shop, again: late }, { create, logs }));
      must(e?.code === "runtime.log_circle", `an address that is there once the service begins: ${e ? e.message : "it is served"}`);
      same([stopped(dir), await isFree(at.port)], [last(dir), true], "the run of a start that is refused once it has begun, and its port");
      await (await serve(dir, { shop, again: again("http://127.0.0.1:1") }, { logs })).close();
    }
    // one that comes later, of a shop whose port nobody knew before: the host is told as it is used, once, and the service goes on
    const ask = (s: FolderService, k: string): Promise<unknown> => s.logs.orders!.append("Ordered", k, { goods: "#lamp" });
    {
      // (the one in front calls the shop too, and nobody waits for it)
      const peers: Record<string, string> = {}, s = await serve(fresh(), { shop: await shopOf(), front: { generated: await of("again0"), peers, retryDelay: 20 }, again: { ...again(""), peers, retryDelay: 20 } }, { create, logs });
      same(circles(s), [], "what the host is told before the address is there");
      peers.shop = s.components.shop!.url;
      const used = (c: string): boolean => s.told.filter((n) => n.startsWith(`${c}: a hand-off of `)).length >= 4;
      // (the shop takes none of them without a key, so they are handed again and again)
      same((await fetch(`${s.components.front!.url}/v0/k/orders/Ordered`, { method: "POST", headers: { "message-id": "1", connection: "close" }, body: J({ goods: "#lamp" }) })).status, 200, "a message for the one in front");
      await until("the one in front used it four times", () => used("front"));
      same(circles(s), [], "what the host is told of an address that closes no circle");
      await ask(s, "#a"); await ask(s, "#b");
      await until("the address was used four times", () => used("again"));
      const [one, ...more] = circles(s);
      must(one?.startsWith(`log_circle: the address of the port shop of again is ${peers.shop} now, and shop answers there. A start with it is refused: `) && one.includes("again waits on its port shop for an answer of shop") && !more.length, `of an address that came later the host is told ${J(circles(s))}`);
      await s.close();
    }
    // one that closes a circle with an address that was there at the start: the new one is told of, and not the other one
    {
      const [p1, p2] = await Promise.all([taken(), taken()]), peers: Record<string, string> = {};
      p1.free(); p2.free();
      const s = await serve(fresh(), { a: { ...again(`http://127.0.0.1:${p2.port}`), port: p1.port, retryDelay: 20 }, b: { ...again(""), peers, port: p2.port, retryDelay: 20 } }, { create });
      peers.shop = `http://127.0.0.1:${p1.port}`;
      await ask(s, "#a");
      await until("the host is told", () => circles(s).length > 0);
      same(circles(s).map((x) => /port shop of (.) is/.exec(x)?.[1]), ["b"], "the addresses that the host is told of");
      await s.close();
    }
    // one of which nobody can say where it goes: by its name at the start; and as soon as it is known
    let asked = 0, is: string[] | undefined;
    const known = { get "shop.invalid"() { asked++; return is!; } }, peer = `http://shop.invalid:${at.port}`;
    await withNames(known, async () => {
      const s = await serve(fresh(), { shop, again: { ...again(peer), retryDelay: 20 } }, { create, logs }), [one, ...more] = circles(s);
      must(one?.startsWith(`log_circle: nobody can say where the address of the port shop of again goes, ${peer}: no such name: shop.invalid. If shop answers there, it can be part of a circle with which a start is refused: `) && !more.length, `of an address that nobody can look up the host is told ${J(circles(s))}`);
      await ask(s, "#a");
      const had = asked;
      await until("it is tried, and looked up again", () => asked > had + 2);
      is = ["127.0.0.1"];
      await until("the name is known, and the host is told", () => circles(s).length === 2);
      must(circles(s)[1]!.includes(`is ${peer} now, and shop answers there`), `once the name is known the host is told ${J(circles(s))}`);
      await s.close();
    });
  },

  after: async ({ serve, refused }) => {
    const dir = fresh(), shop = await shopOf(), orders = { orders: "orders" };
    let s = await serve(dir, { shop, tally: { generated: await of("tally"), logs: orders } }, { create });
    for (const [k, id] of [["a", "1"], ["a", "2"], ["b", "3"]] as const) await place(s.components.shop!.url, k, "#lamp", id);
    const left = () => Object.fromEntries(s.logs.orders!.report().groups.map((g) => [g.name, g.left.count]));
    await until("the first program is done", () => left()["tally.orders"] === 0);
    must((await caught(() => s.remove("tally")))?.message.includes("is served"), "a component that is served was removed");
    await s.close();

    // the same component by another program: by the word of the host alone
    const other = { shop, tally: { generated: await of("tally2"), logs: orders } };
    await refused(dir, other, "runtime.store_other_program");
    const id = /replaces: \{ "tally": ("[^"]+") \}/.exec((await caught(() => serve(dir, other)))!.message)?.[1];
    must(id, "the text does not say how the host gives its word");
    s = await serve(dir, { shop, tally: { ...other.tally, replaces: JSON.parse(id!) as string } });
    await place(s.components.shop!.url, "a", "#chair", "4");
    await until("the second program goes on where the first one was", () => left()["tally.orders"] === 0);
    await s.close();

    // another component, after the first one: it has all messages from the beginning, in a group of its own; and the group of the first one goes
    s = await serve(dir, { shop, packer: { ...await packerOf(), logs: { orders: { log: "orders", from: "beginning" }, out: "parcels" } } }, { create });
    same([named(s.told, "log_unserved").length, named(s.told, "made").map((n) => n.split(". ")[0])], [1, ["made: the log parcels and the component packer"]], "what is told of the one that is not served, and of the new one");
    await until("the new one has read all", async () => (await packed(s)).length === 4);
    same((await packed(s)).filter(([k]) => k === "#a").map(([, g, n]) => [g, n]), [["#lamp", 1], ["#lamp", 2], ["#chair", 3]], "the orders of one key, in their order");
    same([await s.remove("tally"), left()], [[{ log: "orders", group: "tally.orders" }], { "packer.orders": 0 }], "the removal of the first one");
    await s.close();
    await refused(dir, { ...other, packer: { ...await packerOf() } }, "runtime.log_group", { create });
  },

  // A program that gains or loses `log on` is another one, whatever the host says (`replaces`) and whichever version of vizlang wrote the state: what its instances owe on that port, or have in hand, is of the other kind
  word: async (w) => { await words(w, false); await grows(w, false); },
  /** the same after an upgrade: the folder names another version of vizlang, and then the form of a program says nothing */
  upgrade: async (w) => { await words(w, true); await grows(w, true); },

  told: async ({ serve }) => {
    // (no port has a URL here. What `shop` sends its client is in the answer, and is no loss. What `again` sends, in a step on a message of the log, is in no answer: it is lost, which the runtime of the component tells)
    const dir = fresh(), shop = { ...await shopOf(), attempts: 1, retryDelay: 1 }, own: string[] = [], found: string[] = [];
    const again = { generated: await of("again"), logs: { orders: "orders" }, onBreach: (x: string, b: string[]) => { found.push(`${x}: ${b.map((t) => t.split(":")[0]).join()}`); } };
    let s = await serve(dir, { shop, again }, { create });
    await place(s.components.shop!.url, "a", "#lamp", "1");
    await until("the notice of the component", () => s.told.some((n) => /^again: a hand-off of 'a' on 'shop'/.test(n)));
    await s.close();
    same([found, s.told.filter((n) => n.startsWith("shop: "))], [["a: message_lost"], []], "the loss, and what is told of the client's answer");
    const at = s.told.length;
    s = await serve(dir, { shop, again: { ...again, onNotice: (n: string) => { own.push(n); } } });
    await place(s.components.shop!.url, "b", "#lamp", "2");
    await until("the notice at the component's own", () => own.some((n) => /^a hand-off of 'b' on 'shop'/.test(n)));
    must(at > 0 && !s.told.some((n) => /hand-off/.test(n)), `told at both: ${J(s.told)}`);
    await s.close();

    // an answer that has a peer goes there; also one that the host names later
    const got: string[] = [], peer = (await import("node:http")).createServer((q, r) => { got.push(q.url!); q.resume(); q.on("end", () => r.end("{}")); });
    await new Promise<void>((ok) => peer.listen(0, "127.0.0.1", ok));
    const with0 = { ...shop, peers: undefined as Record<string, string> | undefined };
    s = await serve(dir, { shop: with0 as never });
    with0.peers = { cli: `http://127.0.0.1:${(peer.address() as { port: number }).port}` };
    await place(s.components.shop!.url, "c", "#lamp", "3");
    await until("the answer at the peer", () => got.some((u) => /^\/v0\/c\/cli\/Placed/.test(u)));
    await s.close();
    peer.close();

    // a breach goes to standard error with the name of its component, and not there where the component has a hook of its own (a message that is handed again, and no copies are declared)
    const deaf = await peerOf(503), lines: string[] = [], heard: string[] = [], err = process.stderr.write, shops = { generated: await of("shop0"), peers: { out: deaf.url }, retryDelay: 1 };
    process.stderr.write = ((what: unknown) => { lines.push(String(what)); return true; }) as typeof err;
    try {
      const s3 = await serve(fresh(), { one: shops, two: { ...shops, onBreach: (x: string) => { heard.push(x); } } }, { create });
      for (const [c, k] of [["one", "k1"], ["two", "k2"]] as const) await place(s3.components[c]!.url, k, "#lamp", "1");
      await until("both breaches", () => heard.length > 0 && lines.some((l) => l.includes("'k1'")));
      await s3.close();
    } finally { process.stderr.write = err; deaf.free(); }
    same([lines.filter((l) => l.includes("a breach on")).map((l) => l.slice(0, l.indexOf(" (id"))), heard], [["viz runtime: one: a breach on 'k1'"], ["k2"]], "where the breaches are told");

    // a folder without a log
    const s2 = await serve(fresh(), { alone: { generated: await of("alone") } }, { create });
    const r = await fetch(`${s2.components.alone!.url}/v0/x/cli/Add`, { method: "POST", headers: { "message-id": "1", connection: "close" }, body: J({ k: 2 }) });
    same([r.status, Object.keys(s2.logs)], [200, []], "a folder without a log");
  },
};
const refusedAs = async (f: () => Promise<unknown>, why: RegExp): Promise<void> => { const e = await caught(f); must(e && why.test(e.message), `${e?.message ?? "it is served"}, not ${String(why)}`); };

// ---------------------------------------------------------------- a process that is killed

/** the process: both components on the folder, and no port of its own, whose number it prints once it listens */
async function child(dir: string): Promise<void> {
  // (what is not in stock for now comes again: there are messages in hand at any moment)
  let n = 0;
  const s = await real.serveFolder({ folder: dir, create, logs: { orders: {}, parcels: {} }, components: { shop: await shopOf(), packer: await packerOf(() => ++n % 3 !== 0) }, onNotice: () => { /* many */ } });
  console.log(`at ${s.components.shop!.url}`);
  process.on("message", (m) => { if (m === "close") void s.close().then(() => process.exit(0)); });
}
async function kills(rounds: number): Promise<string | null> {
  const dir = fresh(), seed = Number(argOf("seed") ?? Date.now() % 1e6), keys = ["a", "b", "c", "d"], want = new Map<string, string[]>(keys.map((k) => [k, []]));
  let x = seed + 1, sent = 0, url = "", p: ChildProcess | undefined, runs = 0, answered = 0;
  const rnd = (n: number): number => { x = (x * 48271) % 2147483647; return x % n; };
  const start = async (): Promise<void> => {
    runs++;
    const c = p = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), "--child", dir], { stdio: ["ignore", "pipe", "inherit", "ipc"] });
    url = await new Promise<string>((ok, no) => { let out = ""; c.stdout!.on("data", (d: Buffer) => { out += String(d); const m = /at (\S+)/.exec(out); if (m) ok(m[1]!); }); c.once("exit", (code) => { no(new Error(`the process ended (${code}): ${out}`)); }); });
  };
  const gone = (c: ChildProcess): Promise<void> => new Promise((ok) => { if (c.exitCode !== null || c.signalCode !== null) ok(); else c.once("exit", () => { ok(); }); });
  try {
    await start();
    // one client for each key: its next order once the last one was answered, and the same again, by its id, for as long as it was not
    let over = false;
    const clients = keys.map(async (k) => {
      for (let i = 0; !over; i++) {
        const goods = `#${k}${i}`;
        want.get(k)!.push(goods);
        for (;;) { sent++; try { if (await place(url, k, goods, `${k}-${i}`) === 200) { answered++; break; } } catch { /* the process is gone */ } await wait(20); }
      }
    });
    for (let r = 0; r < rounds; r++) {
      await wait(50 + rnd(700));
      const c = p!;
      c.kill("SIGKILL");
      await gone(c);
      await start();
    }
    await wait(300);
    over = true;
    await Promise.all(clients);
    await wait(500);
    const c = p!;
    c.send("close");
    await gone(c);
    // both logs, from another process: this one
    const s = await real.serveFolder({ folder: dir, components: { shop: await shopOf(), packer: await packerOf() }, onNotice: () => { /* many */ } });
    try {
      await until("the packer is done", () => s.logs.orders!.report().groups[0]!.left.count === 0);
      const all = async (log: string) => { const out: { key: Json; fields: Record<string, Json> }[] = []; for (let from: string | undefined; ; ) { const r = await s.logs[log]!.read(from); out.push(...r.records); if (r.end) return out; from = r.next; } };
      const orders = await all("orders"), parcels = await all("parcels");
      for (const k of keys) {
        const goods = want.get(k)!, mine = (l: typeof orders) => l.filter((m) => m.key === `#${k}`);
        if (J(mine(orders).map((m) => m.fields.goods)) !== J(goods)) return `seed ${seed}: the orders of ${k} are ${J(mine(orders).map((m) => m.fields.goods)).slice(0, 300)}, and ${goods.length} were answered`;
        if (J(mine(parcels).map((m) => [m.fields.goods, m.fields.n])) !== J(goods.map((g, i) => [g, i + 1]))) return `seed ${seed}: the parcels of ${k} are ${J(mine(parcels).map((m) => [m.fields.goods, m.fields.n])).slice(0, 300)}`;
      }
      console.log(`     ${runs} processes, ${rounds} killed; ${sent} requests for ${orders.length} orders (${answered} answered); ${parcels.length} parcels`);
      return null;
    } finally { await s.close(); }
  } finally { p?.kill("SIGKILL"); }
}

// ---------------------------------------------------------------- the mutations

/** `file`: that of the folder, and not this module */
const MUTATIONS: { name: string; gate: string; what: string; from: string; to: string; file?: "folder" | "calls"; }[] = [
  { name: "upgrade-replaced", gate: "upgrade", file: "folder", what: "after an upgrade the word of the host is enough for another contract", from: "const other = differs(was.form ?? {}, is.form ?? {}),", to: "const other = was.vizlang === is.vizlang && differs(was.form ?? {}, is.form ?? {})," },
  { name: "word-replaced", gate: "word", file: "folder", what: "the word of the host is enough for another contract", from: "if (!other && replaces === was.id) return;", to: "if (replaces === was.id) return;" },
  { name: "looks-bare", gate: "start", file: "folder", what: "who starts beside a run that writes is given an error without a code", from: "if (e instanceof LogChanged) return inUse(", to: "if (e instanceof LogChanged && !e) return inUse(" },
  { name: "looks-once", gate: "start", what: "a start gives up at the first look whose log changed", from: "const LOOKS = 3;", to: "const LOOKS = 1;" },
  { name: "looks-on", gate: "start", what: "a start looks again and again", from: "const LOOKS = 3;", to: "const LOOKS = 9;" },
  { name: "made-twice", gate: "start", file: "folder", what: "a new folder is told by the store and by the host", from: "if (fresh && !second) notices.push(", to: "if (fresh) notices.push(" },
  { name: "breach-unnamed", gate: "told", what: "a breach on standard error does not say of which component it is", from: "breachToStderr(x, breach, d, id, n);", to: "breachToStderr(x, breach, d, id);" },
  { name: "breach-not-its-own", gate: "told", what: "a component's own onBreach is not called", from: "...(c.onBreach === undefined && {", to: "...({" },
  { name: "options-any", gate: "start", what: "an option that is none is taken", from: "if (!OPTIONS.includes(k)) no(", to: "if (false) no(" },
  { name: "options-folder", gate: "start", what: "an option of the folder is taken from a component", from: "for (const k of OF_FOLDER) if (", to: "for (const k of OF_FOLDER) if (false && " },
  { name: "options-words", gate: "start", what: "create and restored are whatever they are", from: `if (o[k] !== undefined && typeof o[k] !== "boolean") no(`, to: "if (false) no(" },
  { name: "options-none", gate: "start", what: "a folder is served without a component", from: " || !Object.keys(o.components).length) no(", to: ") no(" },
  { name: "bind-late", gate: "start", what: "the binding is asked after the fence alone", from: "const { bound, circle } = planOf(of1, looks.get(names[0]!)! as Required<Look>, Date.now());", to: `const { bound, circle } = planOf({ ...of1, asks: { ...asks, create: true, logs: {}, components: Object.fromEntries(Object.entries(asks.components).map(([n, c]) => [n, { ...c, service: { ...c.service, ports: [] } as never, logs: {} }])) } }, { ...looks.get(names[0]!)!, id: () => "x", logs: () => [], log: () => undefined, times: () => ({ clock: null, closings: [], least: 0 }) } as never, Date.now());` },
  { name: "restarts-late", gate: "start", what: "a component refuses only once the others have begun", from: "    for (const n of names) restarts(", to: "    for (const n of names.slice(0, 0)) restarts(" },
  { name: "create-not", gate: "start", what: "create is not given to the binding", from: "    create, restored, ...(o.logs", to: "    create: true, restored, ...(o.logs" },
  { name: "restored-not", gate: "start", what: "restored is not heard", from: "    create, restored, ...(o.logs", to: "    create, restored: false, ...(o.logs" },
  { name: "limits-not", gate: "start", what: "the limits are not given to the binding", from: "...(o.logs && { logs: o.logs }),", to: "" },
  { name: "had-all", gate: "start", what: "what is made is not told", from: "had = held.components.filter((c) => !held.made.components.includes(c));", to: "had = held.components;" },
  { name: "half-open", gate: "half", what: "a component that had begun goes on after a start that failed", from: "const all = [...served.values()].map((s) => s.close());", to: "const all: Promise<void>[] = [];" },
  { name: "half-record", gate: "half", what: "a start that failed leaves no stop record", from: `held.abandon("the start failed");`, to: "held.close();" },
  { name: "half-fenced", gate: "half", what: "a fence that is refused is not heard", from: `if (held.fence() !== "ok") throw`, to: "if (held.fence() === undefined) throw" },
  { name: "half-early", gate: "half", what: "what ends the run as it starts is not heard", from: "if (early) throw", to: "if (false) throw" },
  { name: "half-late", gate: "half", what: "what ends the run right after the start is not heard", from: "  end = finish;\n", to: "" },
  { name: "end-clock", gate: "end", what: "the clock is not put on record at the end", from: "try { logs.close(c); } catch", to: "try { logs.close({ stop: false }); } catch" },
  { name: "end-crash", gate: "end", what: "a close as at a crash puts the clock on record", from: "try { logs.close(c); } catch", to: "try { logs.close(); } catch" },
  { name: "end-half", gate: "end", what: "one adapter is not closed", from: "await Promise.all([...served.values()].map((s) => s.close(c)));\n  } }", to: "await Promise.all([...served.values()].slice(1).map((s) => s.close(c)));\n  } }" },
  { name: "end-one", gate: "end", what: "the others go on once a component has stopped", from: "reason === CLEAN_STOP) setImmediate(", to: "reason === null) setImmediate(" },
  { name: "end-turn", gate: "end", what: "an error of the logs does not end the service", from: `if (e.why === "failed") end(`, to: `if (e.why !== "failed") end(` },
  { name: "calls-none", gate: "names", what: "the binding is not told who asks whom", from: "calls: calls.known[n]! }])),", to: "calls: {} }]))," },
  { name: "calls-begun", gate: "calls", what: "an address that comes while the service begins is not looked at", from: "    if (round) throw round;\n", to: "" },
  { name: "calls-ports", gate: "calls", what: "the ports are those of the options, and not those at which the components listen", from: "Number(/:(\\d+)$/.exec(served.get(n)!.url)![1])", to: "of(n).port ?? 0" },
  { name: "calls-later", gate: "calls", what: "an address that comes later is not looked at", from: "    calls.from((text) => { if (!closing) tell(() => text); });\n", to: "" },
  { name: "calls-read", gate: "calls", what: "the runtime reads the peers, and nobody looks at what it reads", from: "return calls.read(n, c.peers ?? {});", to: "return c.peers ?? {};" },
  { name: "calls-open", gate: "calls", what: "the host is not told of an address that nobody can look up", file: "calls", from: "if (!why.includes(undefined)) say(", to: "if (false) say(" },
  { name: "calls-each", gate: "calls", what: "the host is told of it at each use", file: "calls", from: "if (!this.said.has(is)) {", to: "{" },
  { name: "calls-shared", gate: "calls", what: "two components with the same object of peers are taken for one", file: "calls", from: "const over = this.over[component]!;", to: "const over = Object.values(this.over)[0]!;" },
  { name: "calls-by", gate: "calls", what: "of a new address the host is told of the circle of another one", file: "calls", from: "this.circle!(this.known, [its.component, its.port])", to: "this.circle!(this.known)" },
  { name: "calls-old", gate: "calls", what: "an address that was there is told of with the new one that closes the circle", file: "calls", from: "late: this.tell !== undefined,", to: "late: true," },
  { name: "calls-again", gate: "calls", what: "an address that nobody can look up is not looked at again", file: "calls", from: "(same && (!had.could || this.asking))", to: "same" },
  { name: "names-closed", gate: "names", what: "a start that a name refuses has changed the folder", from: "    if (closed) throw closed;\n", to: "" },
  { name: "names-long", gate: "names", what: "a start waits longer for a name", file: "calls", from: "setTimeout(ok, PATIENCE)", to: "setTimeout(ok, 3 * PATIENCE)" },
  { name: "names-ever", gate: "names", what: "a start waits for a name until it has an answer", file: "calls", from: "?? this.ask(n))), late]);", to: "?? this.ask(n)))]);" },
  { name: "names-each", gate: "names", what: "a start waits for one name after the other", file: "calls", from: "await this.names.find(names);", to: "for (const n of names) await this.names.find([n]);" },
  { name: "names-twice", gate: "names", what: "a name without an answer is looked up once more at each use", file: "calls", from: "this.asked.get(n) ?? this.ask(n)", to: "this.ask(n)" },
  { name: "names-early", gate: "names", what: "it is said of a name that it had no answer while it is waited for", file: "calls", from: "    await Promise.race([", to: "    for (const n of names) if (!this.why.has(n)) this.why.set(n, `${n} had no answer in two seconds`);\n    await Promise.race([" },
  { name: "names-all", gate: "names", what: "names are looked up where no circle can be", file: "calls", from: "if (!names.length) return;", to: "for (const c of this.all.values()) names.push(...c.names ?? []);\n    if (!names.length) return;" },
  { name: "names-begun", gate: "names", what: "nobody looks up the name of an address that came as the service began", file: "calls", from: "!this.names.why.has(n)))) void this.news();", to: "!this.names.why.has(n)))) { /* nothing */ }" },
  { name: "names-one", gate: "names", what: "a circle over two names is not seen", file: "calls", from: "if (c.could) of[c.component]![c.port] = c.could;", to: "if (c.could && !Object.values(of).some((o) => Object.keys(o).length)) of[c.component]![c.port] = c.could;" },
  { name: "names-by", gate: "names", what: "a call that is part of no circle is told of for that of others", file: "calls", from: "this.circle!(of, [its.component, its.port])", to: "this.circle!(of)" },
  { name: "places-system", gate: "places", what: "a system that does not give its numbers refuses a start", file: "calls", from: "catch { return []; }", to: "catch (e) { throw e; }" },
  { name: "places-port", gate: "places", what: "a component answers at every port", file: "calls", from: "l.port !== 0 && l.port === at", to: "l.port !== 0" },
  { name: "places-no-port", gate: "places", what: "a component whose port nobody knows is at the port 0", file: "calls", from: "l.port !== 0 && l.port === at", to: "l.port === at" },
  { name: "places-http", gate: "places", what: "an address without a port has none", file: "calls", from: "(protocol === \"https:\" ? 443 : 80)", to: "(protocol === \"https:\" ? 443 : 0)" },
  { name: "places-https", gate: "places", what: "the port of https is that of http", file: "calls", from: "(protocol === \"https:\" ? 443 : 80)", to: "80" },
  { name: "places-case", gate: "places", what: "a name is another one in other letters", file: "calls", from: "host.toLowerCase().replace", to: "host.replace" },
  { name: "places-dot", gate: "places", what: "a name with the dot at its end is another one", file: "calls", from: ".replace(/\\.$/, \"\")", to: "" },
  { name: "places-localhost", gate: "places", what: "a name below localhost is looked up", file: "calls", from: " || name.endsWith(\".localhost\")", to: "" },
  { name: "places-six", gate: "places", what: "localhost is the number of IPv4 alone", file: "calls", from: "[\"127.0.0.1\", \"::1\"] :", to: "[\"127.0.0.1\"] :" },
  { name: "places-within", gate: "places", what: "a number of IPv4 within IPv6 is another one", file: "calls", from: "return four ? four.slice(1)", to: "return four && !at ? four.slice(1)" },
  { name: "places-form", gate: "places", what: "a number of IPv6 is compared as it is written", file: "calls", from: "new URL(`http://[${h}]`).hostname.slice(1, -1)", to: "h" },
  { name: "places-zone", gate: "places", what: "a number with the name of its network is another one", file: "calls", from: ".replace(/%.*$/, \"\")", to: "" },
  { name: "places-any", gate: "places", what: "a call to 0.0.0.0 goes nowhere", file: "calls", from: "n === \"0.0.0.0\" ? [\"127.0.0.1\"] : n ===", to: "n ===" },
  { name: "places-any-six", gate: "places", what: "a call to :: goes nowhere", file: "calls", from: "n === \"::\" ? [\"::1\"] : [n]", to: "[n]" },
  { name: "places-all", gate: "places", what: "who listens at every number listens at those of other machines", file: "calls", from: "(any || net.isIPv4(x)) && isHere(x)", to: "any || net.isIPv4(x)" },
  { name: "places-four", gate: "places", what: "who listens at every number of IPv4 listens at those of IPv6", file: "calls", from: "(any || net.isIPv4(x)) && isHere(x)", to: "isHere(x)" },
  { name: "places-own", gate: "places", what: "the machine has the numbers of its loopback alone", file: "calls", from: " || own().includes(n)", to: "" },
  { name: "places-loop", gate: "places", what: "the loopback has one number", file: "calls", from: "n.startsWith(\"127.\") || ", to: "" },
  { name: "places-two", gate: "places", what: "of two components that can answer the first one is taken", file: "calls", from: "who.length > 1 ?", to: "who.length > 2 ?" },
  { name: "places-late", gate: "places", what: "why nobody knows a name is not said", file: "calls", from: "this.why.set(name, (e as Error).message);", to: "void e;" },
  { name: "replaces-not", gate: "after", what: "the word of the host for another program is not given on", from: "{ create, replaces }, undefined,", to: "{ create }, undefined," },
  { name: "told-name", gate: "told", what: "a notice of a component does not say whose it is", from: "tell(() => `${n}: ${text}`);", to: "tell(() => text);" },
  { name: "told-own", gate: "told", what: "a component's own hook is not heard", from: "...(c.onNotice === undefined && {", to: "...({" },
  { name: "peers-once", gate: "told", what: "the peers are those of the start", from: "get peers() { return calls.read(n, c.peers ?? {}); },", to: "peers: calls.read(n, c.peers ?? {})," },
  { name: "logs-none", gate: "told", what: "a folder without a log is given a clock", from: "if (host.store.logs().length) internalOf", to: "internalOf" },
];

if (CHILD !== undefined) await child(CHILD);
else {
  const t0 = Date.now();
  try {
    const red = new Set<string>();
    for (const [name, gate] of Object.entries(GATES)) {
      if (only && name !== only) continue;
      const t = Date.now(), bad = await inWorld(real, gate);
      if (bad) red.add(name);
      say(!bad, `${name}${bad ? `: ${bad}` : ""} (${Date.now() - t} ms)`);
    }
    if (!only || only === "kills") { const t = Date.now(), bad = await kills(ROUNDS); say(!bad, `kills${bad ? `: ${bad}` : ""} (${Date.now() - t} ms)`); }
    // (those of a gate that is red say nothing)
    {
      const t = Date.now(), mine = MUTATIONS.filter((m) => (!only || m.gate === only) && !red.has(m.gate));
      let found = 0;
      patience = 3000;
      for (const m of mine) {
        const file = m.file ?? "serve", text = TEXTS[file], n = text.split(m.from).length - 1;
        if (n !== 1) { say(false, `mutation ${m.name}: the text to replace occurs ${n} times`); continue; }
        const its = text.replace(m.from, () => m.to);
        checkNames(m.name, `${file}.ts`, text, its);
        const S = await mutated(m.name, file, its), by: [string, string][] = [];
        for (const g of FIND ? Object.keys(GATES) : [m.gate]) { const bad = await inWorld(S, GATES[g]!); if (bad) by.push([g, bad]); }
        if (FIND) console.log(`${m.name}: ${by.map(([g, bad]) => `${g} (${bad.slice(0, 200)})`).join("; ") || "NOT FOUND"}`);
        if (by.some(([g]) => g === m.gate)) found++; else say(false, `mutation ${m.name}: the gate ${m.gate} does not find it`);
      }
      say(found === mine.length, `${found} of ${mine.length} mutations are found, ${Date.now() - t} ms`);
    }
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* a file is still open */ } }
  console.log(`${failures ? `${failures} failures` : "all as they should"}, ${Date.now() - t0} ms`);
  process.exit(failures ? 1 : 0);
}
