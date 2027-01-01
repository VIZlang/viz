// Services with ports at logs, and folders with logs, for test/log-bind.ts and for the codes of the binding in test/codes-coverage.ts; and for each refusal of
// the binding (src/runtime/log/bind.ts) a host that gets it, beside one that differs in that alone and is bound.
import { parse } from "../src/lang/parser.js";
import { buildModel, type RService } from "../src/lang/typecheck.js";
import { serviceFromData, serviceToData } from "../src/gen/model.js";
import { Engine } from "../src/runtime/store/engine/index.js";
import { MemoryStore, newNonce, partOf, sizeOf, type Change, type Json, type Log, type LogTxn, type Position } from "../src/runtime/store/index.js";
import type { Asks, Bindable, Has, Plan } from "../src/runtime/log/bind.js";
import { Emu } from "./durable-engine-fs.js";

export type Binding = typeof import("../src/runtime/log/bind.js");

// ---------------------------------------------------------------- services

/** A port at a log. `msgs`: its messages, as they are written; `gaps`: it has `Truncated`; `more`: other messages; `protocol`: in place of the usual one; `most`: of a port that appends, the messages of one step */
export interface AtLog { msgs: string[]; gaps?: true; more?: string; protocol?: string; most?: number }
/** A service that reads by these ports and appends by those, as its module has it. `more`: other ports, with their contracts */
export function service(reads: Record<string, AtLog>, appends: Record<string, AtLog> = {}, types = "", more: { contracts: string; ports: string } = { contracts: "", ports: "" }): RService {
  const name = (m: string) => m.split("(")[0]!.trim(), head = (p: string, { msgs }: AtLog) => `contract At_${p} {\n  key k: Key\n${msgs.map((m) => `  message ${m}`).join("\n")}\n`;
  const text = `type Key = opaque\ntype Body = opaque\n${types}\n${more.contracts}\n${Object.entries(reads).map(([p, c]) => `${head(p, c)}${c.gaps ? "  message Truncated\n" : ""}${c.more ?? ""}  message Ack\n${c.protocol && !c.protocol.includes("! Nack") ? "" : "  message Nack\n"}  protocol {\n    initial Ready\n${c.protocol ?? `${[...c.msgs.map(name), ...(c.gaps ? ["Truncated"] : [])].map((m) => `    Ready ? ${m} -> Working\n`).join("")}    Working ! Ack -> Done\n    Working ! Nack -> Ready`}\n  }\n}`).join("\n")}
${Object.entries(appends).map(([p, c]) => `${head(p, c)}  protocol {\n    initial Open\n${c.msgs.map((m) => `    Open ? ${name(m)} -> Open\n`).join("")}  }\n}`).join("\n")}
service S {
${Object.keys(reads).map((p) => `  provides ${p}: At_${p}\n`).join("")}${Object.keys(appends).map((p) => `  requires ${p}: At_${p}\n`).join("")}${more.ports}
  faults { ${[...Object.keys(reads), ...Object.keys(appends)].map((p) => `log on ${p}`).join(", ")} }
}`;
  const s = buildModel(parse(text, "service.viz"), null).service;
  // (what the module of a component says of its steps)
  for (const p of s.ports) if (Object.hasOwn(appends, p.name)) p.most = appends[p.name]!.most ?? 1;
  return serviceFromData(JSON.parse(JSON.stringify(serviceToData(s))));
}

// ---------------------------------------------------------------- a folder

const sorted = (v: unknown): string => JSON.stringify(v, (_, x: unknown) => (typeof x === "object" && x && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const copy = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
const ID = "5".repeat(32);
/** The engine of VIZ on an emulated folder, in the place of the reference store: one object for all runs of a test, which is as the newest of them has it. Each run has an engine of its own, which knows what the files have, and is told by them alone
 *  that a later one has the folder. After every fifth frame the files are written anew */
class Disk {
  private readonly emu = new Emu();
  private at!: Engine;
  /** a run that serves these components, as `openComponents` begins one */
  run(gen: number, names: readonly string[]): Engine {
    const first = new Engine(this.emu, { nonce: newNonce() }).recorded().parts[0]?.name ?? names[0], program = (name: string): Json => ({ component: name });
    const e = new Engine(this.emu, { nonce: newNonce(), store: ID, ...(first !== undefined && { first, ...(names.includes(first) && { program: program(first) }), parts: names.filter((n) => n !== first).map((name) => ({ name, program: program(name) })) }) });
    for (const s of names.length ? names.map((n) => e.view(n)) : [e]) if (s.fence(gen) !== "ok") throw new Error(`the fence ${gen} is refused`);
    let frames = 0;
    for (const name of ["commit", "change"] as const) {
      const was = (e[name] as (...a: unknown[]) => unknown).bind(e);
      e[name] = ((...a: unknown[]) => { const is = was(...a); if (is === "ok" && ++frames % 5 === 0 && e.compact() !== "ok") throw new Error("the files are not written anew"); return is; }) as never;
    }
    return (this.at = e);
  }
  fence(gen: number) { this.run(gen, []); return "ok"; }
  id() { return this.at.id(); }
  log(name: string) { return this.at.log(name); }
  logs() { return this.at.logs(); }
  times() { return this.at.times(); }
  identity() { return this.at.identity(); }
  body(log: string, at: Position) { return this.at.body(log, at); }
  change(g: number, T: LogTxn) { return this.at.change(g, T); }
  view(component: string) { return this.at.view(component); }
}
let disk = false;
/** the folders that `f` makes are on the engine */
export async function onDisk<T>(f: () => T | Promise<T>): Promise<T> { disk = true; try { return await f(); } finally { disk = false; } }
/** A folder with the reference store, or with the engine (`onDisk`). `start` binds on what is there and commits the frames, as a host does; `frames`: no more than so many of them, and then the process is killed */
export class Folder {
  store = disk ? new Disk() as unknown as MemoryStore : new MemoryStore({ id: ID });
  components: string[] = [];
  now = 1_000_000;
  gen = 0;
  private drawn = 0;
  constructor(readonly B: Binding) { this.begin([]); }
  /** a run that serves these components, and the store as it has it */
  begin(names: readonly string[]): MemoryStore {
    const g = ++this.gen, its: unknown = this.store;
    if (its instanceof Disk) return its.run(g, names) as unknown as MemoryStore;
    this.store.fence(g);
    return this.store;
  }
  draw = (): string => (++this.drawn).toString(16).padStart(32, "0");
  has(): Has { return { folder: "data", store: this.store.id(), components: [...this.components], logs: this.store.logs().map((n) => this.store.log(n)!), now: this.now, closings: [...this.store.times().closings] }; }
  log(name: string): Log { return this.store.log(name)!; }
  /** all that the logs have, as a text, whatever the order of the fields: the engine has them as its files do */
  text(): string { return sorted(this.has().logs.map((l) => [l.name, l.id, l.layouts, l.limits, l.past, l.seen, l.rest, l.pieces.map((p) => [p.start, p.end, [...p.records]]), l.groups.map((g) => ({ ...g, rows: [...g.rows] }))])); }
  frame(log: string, changes: Change[]): void {
    const c = `c${this.gen}-${++this.drawn}`, { part } = partOf(log, this.store.log(log), changes, { gen: this.gen, c }), r = this.store.change(this.gen, { c, clock: { now: this.now, next: this.now + 60_000 }, log: part });
    if (r !== "ok") throw new Error(`a frame of the binding was answered ${r}`);
  }
  start(asks: Asks, frames = Infinity): Plan {
    const plan = this.B.bind(asks, this.has(), this.draw);
    for (const f of plan.frames.slice(0, frames)) this.frame(f.log, f.changes);
    if (frames >= plan.frames.length) for (const c of Object.keys(asks.components)) if (!this.components.includes(c)) this.components.push(c);
    return plan;
  }
  /** a client appends, by the type of the log */
  append(log: string, message: string, key: string, fields: Record<string, unknown>): void {
    const r = this.B.recordFrom(copy(this.log(log).layouts[0]!.type) as never, message, key, fields);
    if ("refused" in r) throw new Error(r.refused);
    this.frame(log, [{ do: "append", key: r.key, size: sizeOf(r.key, r.body), time: this.now, body: r.body }]);
  }
  /** the first record of the log is done for every group: as after the steps on it */
  done(log: string, n: number): void { for (const g of this.log(log).groups) this.frame(log, [{ do: "floor", group: g.id, piece: 0, to: n }]); }
}

// ---------------------------------------------------------------- the refusals

/** `before`: what the folder has (starts, appends); `bad`: refused with `code` and `values`; `good`: the nearest that is bound. `needs`: a word that the text has to have */
export interface Refusal { what: string; code: string; values: Record<string, unknown>; before?: (f: Folder) => void; bad: Asks; good: Asks; /** what the folder of the good one has, where that is the difference */ goodBefore?: (f: Folder) => void; needs?: RegExp }

const at = (service: RService, logs: Bindable["logs"], calls?: Bindable["calls"]): Bindable => ({ service, ...(logs && { logs }), ...(calls && { calls }) });
const ENTRY = "Entry(b: Body)";
/** reads `jobs` */
export const mail = service({ jobs: { msgs: [ENTRY] } }), told = service({ jobs: { msgs: [ENTRY], gaps: true } });
/** appends by `out` */
export const shop = service({}, { out: { msgs: [ENTRY] } });
/** reads `jobs`, and appends by `out` what it has read */
export const pass = service({ jobs: { msgs: [ENTRY], gaps: true } }, { out: { msgs: [ENTRY] } });
const keyed = service({ jobs: { msgs: ["Entry(b: Key)"], gaps: true } }, { out: { msgs: ["Note(n: int[0..3])"] } }), two = service({ jobs: { msgs: [ENTRY] }, other: { msgs: [ENTRY] } });
const half = (to: string) => service({ jobs: { msgs: [ENTRY, "Late(b: Body)"], protocol: `    Ready ? Entry -> Working\n    Ready ? Late -> Working\n    Working ! Ack -> ${to}\n    Working ! Nack -> Ready${to === "Half" ? "\n    Half ? Late -> More\n    More ! Ack -> Done" : ""}` } });
/** After a `Nack` of an `Entry` it is at `to`, which takes the message again. A `Late` has an answer that is none of the two */
const again = (to: string, more = "") => service({ jobs: { msgs: [ENTRY, "Late(b: Body)"], gaps: true, more: "  message Seen\n", protocol: `    Ready ? Entry -> First\n${more}    First ! Nack -> ${to}\n${to === "Again" ? "    Again ? Entry -> Other\n" : ""}    First ! Seen -> Other\n    Other ! Ack -> Done\n    Ready ? Truncated -> Other\n    Ready ? Late -> Long\n    Long ! Seen -> Other` } });
const pair = { shop: at(shop, { out: "orders" }), mail: at(mail, { jobs: "orders" }) }, refuse = (bytes: number) => ({ room: { bytes, policy: "refuse" as const } }), oldest = (bytes: number) => ({ room: { bytes, policy: "oldest" as const } });
const create = true, began = (f: Folder): void => { f.start({ create, components: pair, logs: {} }); };
/** `n` orders, of which the first `done` are done */
const orders = (n: number, done = 0) => (f: Folder): void => { began(f); for (let i = 0; i < n; i++) { f.now += 1000; f.append("orders", "Entry", `#k${i % 3}`, { b: `#order ${i}` }); } if (done) f.done("orders", done); };
const gone = (f: Folder): void => { f.start({ create, components: { shop: pair.shop, mail: at(told, { jobs: "orders" }) }, logs: { orders: { age: 1_000_000 } } }); for (let i = 0; i < 4; i++) f.append("orders", "Entry", "#k", { b: `#${i}` }); const l = [...f.log("orders").pieces[0]!.records][0]!; f.frame("orders", [{ do: "leave", at: l.at, why: "age" }]); };
const removed = (f: Folder): void => { began(f); f.frame("orders", [{ do: "remove", group: f.log("orders").groups[0]!.id }]); };
const small = { largest: 1000 }, v = (component: string | null, port: string | null, log: string, more: Record<string, unknown>) => ({ component, port, log, ...more });

export const REFUSALS: Refusal[] = [
  { what: "a log that the folder has not", code: "runtime.log_missing", values: { folder: "data", log: "orderz" }, before: began, bad: { components: { shop: at(shop, { out: "orderz" }), mail: pair.mail } }, good: { components: pair }, needs: /it has orders/ },
  { what: "limits for a log that the folder has not", code: "runtime.log_missing", values: { folder: "data", log: "orderz" }, before: began, bad: { components: pair, logs: { orderz: {} } }, good: { components: pair, logs: { orders: {} } } },
  { what: "a port that reads a log, and none is named", code: "runtime.log_unbound", values: { component: "mail", port: "jobs" }, bad: { create, components: { shop: pair.shop, mail: at(mail, undefined) } }, good: { create, components: pair } },
  { what: "a port that appends, and no log is named", code: "runtime.log_unbound", values: { component: "shop", port: "out" }, bad: { create, components: { shop: at(shop, {}), mail: pair.mail } }, good: { create, components: pair } },
  { what: "a log for a port without 'log on'", code: "runtime.log_unbound", values: { component: "shop", port: "cli" }, bad: { create, components: { shop: at(service({}, { out: { msgs: [ENTRY] } }, "", { contracts: "contract Echo { message Ping message Pong protocol { initial I I ? Ping -> W W ! Pong -> I } }", ports: "  provides cli: Echo" }), { out: "orders", cli: "orders" }), mail: pair.mail } }, good: { create, components: pair }, needs: /log on cli/ },
  { what: "a new log that nobody is at", code: "runtime.log_type", values: v(null, null, "audit", { message: null, why: /nothing says what it takes/ }), bad: { create, components: pair, logs: { audit: {} } }, good: { create, components: pair, logs: { orders: {} } } },
  { what: "two that append another thing under one name to a new log", code: "runtime.log_type", values: v(null, null, "orders", { message: "Entry", why: /do not agree on Entry/ }), bad: { create, components: { shop: pair.shop, post: at(service({}, { out: { msgs: ["Entry(b: int[0..3])"] } }), { out: "orders" }) } }, good: { create, components: { shop: pair.shop, post: pair.shop } } },
  { what: "a new log that takes what nobody has", code: "runtime.log_type", values: v(null, null, "orders", { message: "Entri", why: /no component that is bound/ }), bad: { create, components: pair, logs: { orders: { takes: ["Entri"] } } }, good: { create, components: pair, logs: { orders: { takes: ["Entry"] } } } },
  { what: "a new log that takes Truncated from others", code: "runtime.log_type", values: v(null, null, "orders", { message: "Truncated", why: /takes no Truncated/ }), bad: { create, components: { mail: at(told, { jobs: "orders" }) }, logs: { orders: { takes: ["Entry", "Truncated"] } } }, good: { create, components: { mail: at(told, { jobs: "orders" }) }, logs: { orders: { takes: ["Entry"] } } } },
  { what: "two readers of a new log with no message in common", code: "runtime.log_type", values: v(null, null, "orders", { message: null, why: /no message in common/ }), bad: { create, components: { mail: pair.mail, post: at(service({ jobs: { msgs: ["Parcel(b: Body)"] } }), { jobs: "orders" }) } }, good: { create, components: { mail: pair.mail, post: at(service({ jobs: { msgs: ["Parcel(b: Body)", ENTRY] } }), { jobs: "orders" }) } } },
  { what: "an append of another name than the log takes", code: "runtime.log_type", values: v("post", "out", "orders", { message: "Put", why: "the log does not take it" }), before: began, bad: { create, components: { ...pair, post: at(service({}, { out: { msgs: ["Put(b: Body)"] } }), { out: "orders" }) } }, good: { create, components: { ...pair, post: pair.shop } } },
  { what: "an append with a field more", code: "runtime.log_type", values: v("post", "out", "orders", { message: "Entry", why: /field n is not there/ }), before: began, bad: { create, components: { ...pair, post: at(service({}, { out: { msgs: ["Entry(b: Body, n: int[0..3])"] } }), { out: "orders" }) } }, good: { create, components: { ...pair, post: pair.shop } } },
  { what: "a reader without a message of the log", code: "runtime.log_type", values: v("mail", "jobs", "orders", { message: "Entry", why: "it has no such message" }), bad: { create, components: { shop: pair.shop, mail: at(service({ jobs: { msgs: ["Parcel(b: Body)"] } }), { jobs: "orders" }) } }, good: { create, components: { shop: pair.shop, mail: at(service({ jobs: { msgs: ["Parcel(b: Body)", ENTRY] } }), { jobs: "orders" }) } } },
  { what: "a contract that goes on after its Ack, where the log can have any of its messages", code: "runtime.log_type", values: v("mail", "jobs", "orders", { message: "Ack", why: "the conversation goes on after the Ack ('Working ! Ack -> Half')" }), bad: { create, components: { mail: at(half("Half"), { jobs: "orders" }) } }, good: { create, components: { mail: at(half("Ready"), { jobs: "orders" }) } }, needs: /End the conversation there: 'Working ! Ack -> Ready' in place of 'Working ! Ack -> Half'/ },
  { what: "a contract that takes the message again in another state than the start", code: "runtime.log_type", values: v("mail", "jobs", "orders", { message: "Entry", why: "the client can send in the state 'Again' ('Again ? Entry -> Other')" }), bad: { create, components: { mail: at(again("Again"), { jobs: "orders" }) } }, good: { create, components: { mail: at(again("Ready"), { jobs: "orders" }) } }, needs: /Write 'First ! Nack -> Ready' in place of 'First ! Nack -> Again', and 'Ready \? Entry -> Other' in place of 'Again \? Entry -> Other'/ },
  { what: "a contract in which the component speaks first", code: "runtime.log_type", values: v("mail", "jobs", "orders", { message: "Seen", why: "the component can send first ('Ready ! Seen -> Other')" }), bad: { create, components: { mail: at(again("Ready", "    Ready ! Seen -> Other\n"), { jobs: "orders" }) } }, good: { create, components: { mail: at(again("Ready"), { jobs: "orders" }) } } },
  { what: "a log that removes by age, and a reader that cannot be told", code: "runtime.log_needs_truncated", values: v("mail", "jobs", "orders", {}), bad: { create, components: pair, logs: { orders: { age: 1000 } } }, good: { create, components: { shop: pair.shop, mail: at(told, { jobs: "orders" }) }, logs: { orders: { age: 1000 } } } },
  { what: "a log that removes the oldest, and a reader that cannot be told", code: "runtime.log_needs_truncated", values: v("mail", "jobs", "orders", {}), bad: { create, components: pair, logs: { orders: { ...small, ...oldest(100_000) } } }, good: { create, components: pair, logs: { orders: { ...small, ...refuse(100_000) } } } },
  { what: "a log that is there and removes, and a new reader that cannot be told", code: "runtime.log_needs_truncated", values: v("post", "jobs", "orders", {}), before: (f) => { f.start({ create, components: { shop: pair.shop }, logs: { orders: { age: 1000 } } }); }, bad: { create, components: { shop: pair.shop, post: pair.mail } }, good: { create, components: { shop: pair.shop, post: at(told, { jobs: "orders" }) } } },
  { what: "room for less than a step appends", code: "runtime.log_too_small", values: { log: "orders", limit: "room", has: 4574, needs: 4575 }, bad: { create, components: { shop: at(service({}, { out: { msgs: [ENTRY], most: 3 } }), { out: "orders" }) }, logs: { orders: { ...small, ...refuse(4574) } } }, good: { create, components: { shop: at(service({}, { out: { msgs: [ENTRY], most: 3 } }), { out: "orders" }) }, logs: { orders: { ...small, ...refuse(4575) } } } },
  { what: "room for less than one message, and nobody appends", code: "runtime.log_too_small", values: { log: "orders", limit: "room", has: 1524, needs: 1525 }, bad: { create, components: { mail: pair.mail }, logs: { orders: { ...small, ...refuse(1524) } } }, good: { create, components: { mail: pair.mail }, logs: { orders: { ...small, ...refuse(1525) } } } },
  { what: "a text that one log can have, and the next one not", code: "runtime.log_too_small", values: { log: "sent", limit: "largest", has: 999, needs: 1000 }, bad: { create, components: { pass: at(pass, { jobs: "orders", out: "sent" }) }, logs: { orders: small, sent: { largest: 999 } } }, good: { create, components: { pass: at(pass, { jobs: "orders", out: "sent" }) }, logs: { orders: small, sent: small } } },
  { what: "a text that one log can have, as the key of the next one", code: "runtime.log_too_small", values: { log: "sent", limit: "key", has: 259, needs: 260 }, bad: { create, components: { keyed: at(keyed, { jobs: "orders", out: "sent" }) }, logs: { orders: { largest: 260 } } }, good: { create, components: { keyed: at(keyed, { jobs: "orders", out: "sent" }) }, logs: { orders: { largest: 259 } } } },
  { what: "a component that waits for room in the log that it reads", code: "runtime.log_circle", values: { path: ["pass", "log orders", "pass"] }, bad: { create, components: { pass: at(pass, { jobs: "orders", out: "orders" }) }, logs: { orders: { ...small, ...refuse(9000) } } }, good: { create, components: { pass: at(pass, { jobs: "orders", out: "orders" }) }, logs: { orders: { ...small, ...oldest(9000) } } } },
  { what: "two that each read what the other one appends", code: "runtime.log_circle", values: { path: ["there", "log one", "back", "log two", "there"] }, bad: { create, components: { there: at(pass, { jobs: "two", out: "one" }), back: at(pass, { jobs: "one", out: "two" }) }, logs: { one: { ...small, ...refuse(9000) }, two: { ...small, ...refuse(9000) } } }, good: { create, components: { there: at(pass, { jobs: "two", out: "one" }), back: at(pass, { jobs: "one", out: "two" }) }, logs: { one: { ...small, ...refuse(9000) }, two: small } } },
  { what: "one that waits for room, and the one that makes it for an answer of the first", code: "runtime.log_circle", values: { path: ["shop", "log orders", "mail", "shop"] }, bad: { create, components: { shop: pair.shop, mail: at(mail, { jobs: "orders" }, { ask: "shop" }) }, logs: { orders: { ...small, ...refuse(9000) } } }, good: { create, components: { shop: pair.shop, mail: at(mail, { jobs: "orders" }, { ask: "shop" }) }, logs: { orders: small } } },
  { what: "a component whose group was removed", code: "runtime.log_group", values: v("mail", "jobs", "orders", { why: "removed" }), before: removed, bad: { components: pair }, good: { create, components: { shop: pair.shop, mail2: pair.mail } }, needs: /another name/ },
  { what: "the same, at another log", code: "runtime.log_group", values: v("mail", "jobs", "others", { why: "removed" }), before: removed, bad: { create, components: { shop: pair.shop, mail: at(mail, { jobs: "others" }) } }, good: { create, components: { shop: pair.shop, mail2: at(mail, { jobs: "others" }) } } },
  { what: "two ports of a component at one log", code: "runtime.log_group", values: v("both", "jobs", "orders", { why: "port" }), bad: { create, components: { both: at(two, { jobs: "orders", other: "orders" }) } }, good: { create, components: { both: at(two, { jobs: "orders", other: "others" }) } } },
  { what: "the logs of two ports are changed for each other", code: "runtime.log_group", values: v("both", "jobs", "others", { why: "log" }), before: (f) => { f.start({ create, components: { both: at(two, { jobs: "orders", other: "others" }) } }); }, bad: { components: { both: at(two, { jobs: "others", other: "orders" }) } }, good: { components: { both: at(two, { jobs: "orders", other: "others" }) } } },
  { what: "a program whose port has another name", code: "runtime.log_group", values: v("mail", "post", "orders", { why: "port" }), before: began, bad: { components: { shop: pair.shop, mail: at(service({ post: { msgs: [ENTRY] } }), { post: "orders" }) } }, good: { components: pair } },
  { what: "a port that goes over to another log", code: "runtime.log_group", values: v("mail", "jobs", "others", { why: "log" }), before: began, bad: { create, components: { shop: pair.shop, mail: at(mail, { jobs: "others" }) } }, good: { create, components: { shop: pair.shop, mail: pair.mail, mail2: at(mail, { jobs: "others" }) } } },
  { what: "a program without Truncated, where its group has it", code: "runtime.log_group", values: v("mail", "jobs", "orders", { why: "terms" }), before: (f) => { f.start({ create, components: { mail: at(told, { jobs: "orders" }) } }); }, bad: { components: { mail: pair.mail } }, good: { components: { mail: at(told, { jobs: "orders" }) } } },
  { what: "another place than the group began at", code: "runtime.log_group", values: v("mail", "jobs", "orders", { why: "place" }), before: (f) => { f.start({ create, components: { mail: at(mail, { jobs: { log: "orders", from: "end" } }) } }); }, bad: { components: { mail: at(mail, { jobs: { log: "orders", from: "left" } }) } }, good: { components: { mail: at(mail, { jobs: { log: "orders", from: "end" } }) } } },
  { what: "a new reader of a log that had messages, and nobody says where it begins", code: "runtime.log_group", values: v("audit", "jobs", "orders", { why: "from" }), before: orders(3), bad: { create, components: { ...pair, audit: at(mail, { jobs: "orders" }) } }, good: { create, components: { ...pair, audit: at(mail, { jobs: { log: "orders", from: "beginning" } }) } }, needs: /"beginning" \} takes it all/ },
  { what: "the beginning, of which a part has left", code: "runtime.log_group", values: v("audit", "jobs", "orders", { why: "gone" }), before: gone, bad: { create, components: { audit: at(told, { jobs: { log: "orders", from: "beginning" } }) } }, good: { create, components: { audit: at(told, { jobs: { log: "orders", from: "left" } }) } } },
  { what: "a program that has the port of a group no more", code: "runtime.log_group", values: v("both", "other", "others", { why: "unread" }), before: (f) => { f.start({ create, components: { both: at(two, { jobs: "orders", other: "others" }) } }); }, bad: { components: { both: pair.mail } }, good: { components: { both: at(two, { jobs: "orders", other: "others" }) } } },
  { what: "an age that is over for most of what is not done", code: "runtime.log_limits", values: { log: "orders", why: "loses", loses: 7 }, before: (f) => { f.start({ create, components: { mail: at(told, { jobs: "orders" }), shop: pair.shop } }); for (let i = 0; i < 12; i++) { f.now += 1000; f.append("orders", "Entry", "#k", { b: `#${i}` }); } f.done("orders", 2); }, bad: { components: { mail: at(told, { jobs: "orders" }), shop: pair.shop }, logs: { orders: { age: 3000 } } }, good: { components: { mail: at(told, { jobs: "orders" }), shop: pair.shop }, logs: { orders: { age: 3000, loses: 7 } } }, needs: /7 of the 10 messages.*logs\.orders\.loses: 7/ },
  { what: "a shorter longest text", code: "runtime.log_limits", values: { log: "orders", why: "largest", loses: null }, before: (f) => { f.start({ create, components: pair, logs: { orders: { largest: 2000 } } }); }, bad: { components: pair, logs: { orders: { largest: 1999 } } }, good: { components: pair, logs: { orders: { largest: 2001 } } } },
  { what: "a log that no longer takes what it took", code: "runtime.log_limits", values: { log: "orders", why: "takes", loses: null }, before: (f) => { f.start({ create, components: { mail: at(service({ jobs: { msgs: [ENTRY, "Parcel(b: Body)"] } }), { jobs: "orders" }) } }); }, bad: { components: { mail: at(service({ jobs: { msgs: [ENTRY, "Parcel(b: Body)"] } }), { jobs: "orders" }) }, logs: { orders: { takes: ["Entry"] } } }, good: { components: { mail: at(service({ jobs: { msgs: [ENTRY, "Parcel(b: Body)"] } }), { jobs: "orders" }) }, logs: { orders: { takes: ["Parcel", "Entry"] } } } },
  { what: "an age, and a group on record that cannot be told, and that nobody serves now", code: "runtime.log_limits", values: { log: "orders", why: /mail\.jobs has no Truncated/, loses: null }, before: began, bad: { components: { shop: pair.shop }, logs: { orders: { age: 1000 } } }, good: { components: { shop: pair.shop }, logs: { orders: { age: 1000 } } }, goodBefore: (f) => { f.start({ create, components: { shop: pair.shop, mail: at(told, { jobs: "orders" }) } }); } },
  { what: "a log that takes a message more", code: "runtime.log_form", values: { form: "type_growth" }, before: began, bad: { components: pair, logs: { orders: { takes: ["Entry", "Parcel"] } } }, good: { components: pair, logs: { orders: { takes: ["Entry"] } } } },
  ...([["by", "by_piece", { jobs: { log: "orders", by: "piece" } }], ["store", "other_store", { jobs: { log: "orders", store: "elsewhere" } }]] as const).map(([o, form, logs]): Refusal => ({ what: `a port with the option ${o}`, code: "runtime.log_form", values: { form }, bad: { create, components: { mail: at(mail, logs as Bindable["logs"]) } }, good: { create, components: { mail: pair.mail } } })),
  ...([["pieces", 4, "layouts"], ["share", 0.25, "share"], ["drop", 1000, "lag_drop"], ["compact", true, "compaction"], ["again", true, "made_again"]] as const).map(([o, x, form]): Refusal => ({ what: `a log with the option ${o}`, code: "runtime.log_form", values: { form }, bad: { create, components: pair, logs: { orders: { [o]: x } } }, good: { create, components: pair, logs: { orders: {} } } })),
];
