// The host side of the logs of a folder (src/runtime/log/host.ts; docs/design/0.4-log.md 2.2, 4.4, 6.1 and 9.1), with the run of the package (src/runtime/log/reader.ts). Each gate
// runs twice: on the reference store, and on the engine, where each start has the files of the one before it and nothing else of it. The components are small ones of this file, which make their steps as the durable runtime does.
//   start     what a start makes and says; a start that is refused leaves the folder as it was, its clock too; one that is killed before each of its frames is brought to its end by the
//             next one; the time in which the store was closed counts before any age is looked at; and a log of which the store may have lost a frame is told, and not changed;
//   outside   appends and reads by chance: page by page a reader gets each message once, in its order, and is told where some have left; what is no message and what is no place;
//   room      a log without room: the answer names who is in the way, and the host is told once, and again when it lasts;
//   left      runs by chance in which messages leave: the numbers that the host is told are those of a book of what each group was given;
//   waits     what the host is told of a step that waits: at a log without room, of the oldest one that waits for it and of no other; and of one that waits long for a place of `max`, with
//             what has the place, or will have it;
//   lag       a group that is behind, by time and by room: told at the limit, at twice as much, and anew after it was done;
//   remove    a group ends in every log, also when that is cut in the middle;
//   turns     the host makes the turns by itself: messages that are refused come again; an error that cuts one is told, and the run goes on; errors again and again end it, and a later run does;
//             and it is killed at a commit by chance: nothing is lost or doubled;
//   clock     a clock that is behind, that goes ahead, and a process that stood still; and what helps against a wrong one.
// Each check of the host is taken out by a mutation, which the gate that its row names has to find (on the reference store; with `--engine`, on the engine).
//   npx tsx test/log-host.ts [--gate NAME] [--find] [--engine]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as real from "../src/runtime/log/host.js";
import * as binding from "../src/runtime/log/bind.js";
import { done } from "../src/runtime/log/rules.js";
import type { Did, Hand, Reader } from "../src/runtime/log/reader.js";
import type { Asks } from "../src/runtime/log/bind.js";
import { prepare } from "../src/runtime/store/rule.js";
import { canonical, newNonce, sizeOf, type Json, type Log, type MemoryStore, type Store } from "../src/runtime/store/index.js";
import { checkNames } from "./names.js";
import { Folder, mail, onDisk, pass, REFUSALS, service, shop, told } from "./log-services.js";

type Hosting = typeof real;
type Host = InstanceType<Hosting["Host"]>;
const argOf = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const only = argOf("gate"), FIND = process.argv.includes("--find"), ENGINE = process.argv.includes("--engine");
let failures = 0;
const say = (ok: boolean, text: string): void => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${text}`); };
const J = (v: unknown): string => JSON.stringify(v);
const numbers = (seed: number) => { let x = (seed * 2654435761 + 12345) >>> 0; return (n: number): number => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; }; };
const HOUR = 3_600_000, MIN = 60_000, create = true;
type Coded = { coded?: { code?: string; values?: Record<string, unknown> }; message: string };
const caught = async (f: () => unknown): Promise<Coded | null> => { try { await f(); return null; } catch (e) { return e as Coded; } };
const codeOf = (e: Coded | null): string => (e === null ? "no error" : e.coded?.code ?? e.message);

// ---------------------------------------------------------------- a run of a host

class Killed extends Error {}
/** the store of a process that is killed before its commit number `n`, whichever component makes it */
function killedAt(store: MemoryStore, n: number, count = { k: 0 }): MemoryStore {
  const own: Partial<Store> = { view: (name) => killedAt(store.view(name) as MemoryStore, n, count) };
  for (const name of ["commit", "change"] as const) own[name] = ((...a: unknown[]) => { if (++count.k > n) throw new Killed(`before commit ${n + 1}`); return (store[name] as (...b: unknown[]) => unknown)(...a); }) as never;
  return new Proxy(store, { get: (_, p) => (Object.hasOwn(own, p) ? own[p as "commit"] : typeof store[p as "id"] === "function" ? (store[p as "id"] as () => unknown).bind(store) : store[p as "id"]) });
}
/** the same store, but for what is its own here, and for each component too */
function butFor(store: MemoryStore, own: Partial<Store>): MemoryStore {
  return new Proxy(store, { get: (_, p) => (Object.hasOwn(own, p) ? own[p as "commit"] : p === "view" ? (name: string) => butFor(store.view(name) as MemoryStore, own) : typeof store[p as "id"] === "function" ? (store[p as "id"] as () => unknown).bind(store) : store[p as "id"]) });
}
interface Run { h: Host; notices: string[]; over: { why: string; error?: unknown }[]; store: MemoryStore }
/** a start on the folder. `kill`: before which commit; `own`: the clocks of the machine, and not that of the folder; `as`: the store as this run has it */
function start(H: Hosting, f: Folder, asks: Asks, { kill = Infinity, own = false, as = (s) => s }: { kill?: number; own?: boolean; as?: (s: MemoryStore) => MemoryStore } = {}): Run {
  const notices: string[] = [], over: Run["over"] = [], its = as(f.begin(Object.keys(asks.components))), store = kill === Infinity ? its : killedAt(its, kill);
  const h = new H.Host({ folder: "data", store, generation: f.gen, had: [...f.components], asks, onNotice: (n) => notices.push(n), over: (e) => over.push(e), ...(!own && { now: () => f.now }) });
  for (const c of Object.keys(asks.components)) if (!f.components.includes(c)) f.components.push(c);
  return { h, notices, over, store };
}
/** all turns that there are to make now */
const drain = (h: Host): void => { for (let i = 0; i < 10_000; i++) if (!h.run.turn().did) return; throw new Error("the turns do not end"); };
/** time goes by while the process runs (a jump of it is a time in which it stood still) */
const passes = (f: Folder, h: Host, ms: number): void => { for (let left = ms; left > 0; left -= MIN / 2) { f.now += Math.min(left, MIN / 2); drain(h); } };
const look = (h: Host): void => { (h as unknown as { look(): void }).look(); };
const named = (notices: readonly string[], name: string): string[] => notices.filter((n) => n.startsWith(`${name}: `));
const until = async (what: string, f: () => boolean): Promise<void> => { for (const t = Date.now(); Date.now() - t < 5000; ) { if (f()) return; await new Promise((ok) => setTimeout(ok, 5)); } throw new Error(`it did not come: ${what}`); };

/** what a component does with a message: it is done with it; it refuses it; it goes on working; its step breaks a property; a function of its host throws; the store is broken. `sends`: what it appends in that step */
type Act = "ack" | "nack" | "open" | "breaks" | "throws" | "error" | { sends: [port: string, body: string][] };
/** A component with one instance for each key, that makes its steps as the durable runtime does around one: the instance is read, the log names the message, the log's part is asked, and all is one commit. `got`: what it was done with. `max`: it has one instance
 *  for all keys, which works on so many messages at a time */
class Worker {
  readonly reader: Reader;
  readonly got: { log: string; key: string; at: number; mark: boolean }[] = [];
  private n = 0;
  private readonly nonce = newNonce();
  private readonly met = new Set<string>();
  /** the keys whose message it is at work on, where it has one instance */
  private readonly open = new Set<string>();
  constructor(readonly h: Host, readonly name: string, readonly gen: number, readonly act: (m: Hand) => Act, private readonly max?: number) {
    this.reader = h.run.serve({ ...h.served(name), of: h.store.view!(name).component, instance: (_port, key) => (max === undefined ? String(key).slice(1) : "one"), step: (x, port, key) => this.step(x, port, key) as never });
  }
  private step(x: string, port: string, key: unknown): unknown {
    const { h, reader } = this, hand = reader.hand(port, key as never);
    if (!hand) return "none";
    if (this.open.size === this.max) return { outcome: "deferred", reason: "place", events: [], sent: [] };
    const act = this.act(hand), k = canonical(hand.key as Json);
    if (act === "throws") return "refused";
    if (act === "breaks") return { outcome: "violation", events: [], sent: [] };
    if (act === "error") throw new Error("the store is broken");
    const as = act === "nack" ? "again" as const : act === "open" ? "open" as const : "ack" as const, left = this.max === undefined ? 1 : this.max - this.open.size - (as === "open" ? 1 : 0);
    if (!this.commit(x, k, { ends: [{ port, key: k, as, read: hand.read }], places: new Map([[port, left]]), sends: typeof act === "object" ? act.sends : [] }, reader.who(x, port, key as never))) return "room";
    if (as === "open") this.open.add(k); else if (as === "ack") this.got.push({ log: hand.log, key: k, at: hand.read.at[3], mark: !!hand.read.mark });
    return { outcome: "delivered", events: [], sent: [] };
  }
  /** it is done with what it was at work on, in a step on something else */
  ends(port: string, key: string): void { const k = canonical(key); this.open.delete(k); this.commit("one", k, { ends: [{ port, key: k, as: "ack" }], places: new Map([[port, this.max! - this.open.size]]), sends: [] }); }
  /** a step on a message that came by a port, which appends: whether there was room */
  asked(key: string, port: string, body: string): boolean { return this.commit(key.slice(1), canonical(key), { ends: [], places: new Map(), sends: [[port, body]] }); }
  /** the commit of a step; false: there is no room, and nothing has changed */
  private commit(x: string, k: string, { sends, ...of }: Pick<Did, "ends" | "places"> & { sends: [port: string, body: string][] }, who?: string): boolean {
    const { h, reader } = this, appends = h.served(this.name), store = h.store.view ? h.store.view(this.name) : h.store, D = store.read(x), v = (D.state?.v ?? 0) + 1, c = `${this.nonce}.${++this.n}`;
    const did: Did = { ...of, rest: [], appends: sends.map(([p, b]) => { const body = appends.body(p, "Entry", [b]); return { log: appends.appends.get(p)!, key: k, size: sizeOf(k, body), body }; }) };
    const part = reader.part(x, v, c, did, who);
    if (part === "full") return false;
    if ("stale" in part) throw new Error(part.stale.join("; "));
    const T = prepare({ read: D, c, g: this.gen, payload: [x, v], step: "receive", index: new Set(), acked: new Set(), firstOfRun: !this.met.has(x), ...(part.logs && { logs: part.logs }), clock: part.clock });
    this.met.add(x);
    const r = reader.commit(T, did, who, () => store.commit(x, v - 1, this.gen, T)), bad = reader.after(x, r, part, did, store.read(x));
    if (r === "full") return false;
    if (r !== "ok" || bad.length) throw new Error(`a step was answered ${r}: ${bad.join("; ")}`);
    return true;
  }
}

const A = (out: string) => ({ service: shop, logs: { out } }), R = (log: string, more: object = {}) => ({ service: mail, logs: { jobs: { log, ...more } } }), T = (jobs: string) => ({ service: told, logs: { jobs } }), P = (jobs: string, out: string) => ({ service: pass, logs: { jobs, out } });
const entries = (log: Log) => [...log.pieces[0]!.records];
/** what there is to see of the logs, without what is drawn anew for each folder */
const shown = (f: Folder): string => f.store.logs().map((n) => { const l = f.log(n); return J([n, l.limits, l.past.length, l.pieces.map((p) => [p.start, p.end, [...p.records].map(({ at, key, size, time }) => [at, key, size, time])]), l.groups.map((g) => [g.name, g.began, g.floors, [...g.rows]])]); }).join("\n");

// ---------------------------------------------------------------- the start

async function starts(H: Hosting): Promise<string | null> {
  // each refusal of the binding, by a host
  for (const r of REFUSALS) {
    const f = new Folder(binding);
    r.before?.(f);
    const was = f.text(), clock = J(f.store.times()), e = await caught(() => start(H, f, r.bad));
    if (codeOf(e) !== r.code) return `${r.what}: ${codeOf(e)}, and not ${r.code}`;
    if (f.text() !== was || J(f.store.times()) !== clock) return `${r.what}: the folder is not as it was`;
  }
  const asks: Asks = { create, components: { shop: A("orders"), pass: P("orders", "sent") }, logs: { orders: { age: HOUR }, sent: {} } };
  {
    const f = new Folder(binding), { h, notices } = start(H, f, asks);
    if (Object.keys(h.logs).join() !== "orders,sent" || [...h.bound.keys()].join() !== "shop,pass") return `a first start has ${Object.keys(h.logs).join()} and ${[...h.bound.keys()].join()}`;
    const want = 'made: the folder "data", the log orders, the log sent, the component shop and the component pass.';
    if (notices.length !== 1 || !notices[0]!.startsWith(want)) return `a first start tells ${J(notices)}, and not ${want}`;
    if (f.store.times().clock?.now !== f.now || f.store.times().clock!.next !== f.now + MIN) return `after a start the clock on record is ${J(f.store.times().clock)}`;
    h.close();
    f.now += HOUR;
    const second = start(H, f, { ...asks, create: false });
    if (second.notices.length) return `a start that changes nothing tells ${J(second.notices)}`;
    if (f.store.times().clock!.now !== f.now || J(f.store.times().closings) !== J([{ shut: f.now - HOUR, open: f.now }])) return `a start that changes nothing has put on record ${J(f.store.times())}`;
    second.h.close();
  }
  // killed before each frame, and made again
  const later: Asks = { create, restored: true, components: { shop: A("orders"), pass: P("orders", "sent"), audit: { service: told, logs: { jobs: { log: "orders", from: "left" } } } }, logs: { orders: { age: 2 * HOUR }, sent: { age: HOUR }, more: { takes: ["Entry"] } } };
  later.components = { ...later.components, last: { service: shop, logs: { out: "more" } } } as Asks["components"];
  const made = async (kill: number, kill2: number): Promise<{ f: Folder; cuts: number }> => {
    const f = new Folder(binding);
    let cuts = 0;
    for (const [asks, k] of [[{ ...later, restored: false, components: { shop: A("orders"), pass: P("orders", "sent") }, logs: { orders: { age: HOUR }, sent: {} } }, kill], [later, kill2]] as [Asks, number][]) {
      const e = await caught(() => { const { h } = start(H, f, asks, { kill: k }); h.close(); });
      if (e && !(e instanceof Killed)) throw e;
      if (e) { cuts++; start(H, f, { ...asks, restored: false }).h.close(); }
      if (asks !== later) for (let i = 0; i < 3; i++) f.append("orders", "Entry", "#k", { b: `#${i}` });
    }
    return { f, cuts };
  };
  const whole = shown((await made(Infinity, Infinity)).f);
  let cuts = 0;
  for (let k = 0; k < 7; k++) for (const [a, b] of [[k, Infinity], [Infinity, k], [k, k]] as const) { const r = await made(a, b); cuts += r.cuts; if (shown(r.f) !== whole) return `a start that is killed before its frames ${a} and ${b} and made again gives\n${shown(r.f)}\nand not\n${whole}`; }
  if (cuts < 15) return `only ${cuts} starts were killed`;
  // the time in which the store was closed: what had time left has some
  for (const how of ["the same age", "an age that is new"] as const) {
    const f = new Folder(binding), of = (age?: number): Asks => ({ create, components: { shop: A("orders"), mail: T("orders") }, logs: { orders: age === undefined ? {} : { age } } });
    const one = start(H, f, of(how === "the same age" ? HOUR : undefined));
    for (let i = 0; i < 4; i++) await one.h.logs.orders!.append("Entry", "#k", { b: `#${i}` });
    f.now += HOUR / 2;
    one.h.close();
    f.now += 10 * HOUR;
    const e = await caught(() => { const { h } = start(H, f, of(HOUR)); drain(h); if (entries(f.log("orders")).length !== 4) throw new Error("all left at the opening"); passes(f, h, 14 * MIN); if (entries(f.log("orders")).length !== 4) throw new Error("all left before 15 minutes"); passes(f, h, 2 * MIN); if (entries(f.log("orders")).length) throw new Error("nothing left after 15 minutes"); h.close(); });
    if (e) return `${how}, and a store that was closed for 10 hours with 30 minutes left: ${codeOf(e)}`;
  }
  {
    // a log of which the store may have lost a frame: the host is told at each start, and by whom it is known; the other logs go on; and a start that would change it is refused, and changes nothing
    const f = new Folder(binding), why = "its last frame is damaged: move the file away", as = (s: MemoryStore) => butFor(s, { doubted: () => [{ log: "orders", why }] });
    start(H, f, asks).h.close();
    for (let i = 0; i < 2; i++) {
      const { h, notices } = start(H, f, { ...asks, create: false }, { as }), e = await caught(() => h.logs.orders!.append("Entry", "#k", { b: "#" }));
      if (notices.length !== 1 || !notices[0]!.startsWith(`log_damaged: the log orders: ${why}. `)) return `a log that the store doubts: the host is told ${J(notices)}`;
      if (!/^nothing is done on the log orders/.test(e?.message ?? "")) return `an append to a log that the store doubts: ${codeOf(e)}`;
      const shutTo = await caught(() => h.logs.orders!.read()), page = await h.logs.orders!.read(undefined, { damaged: true }), fine = await h.logs.sent!.read(undefined, { damaged: true });
      if (shutTo?.message !== `${e!.message}. A read with damaged: true gives what is there`) return `a read of a log that the store doubts: ${shutTo?.message}`;
      if (page.damaged !== why || page.records.length || !page.end || "damaged" in fine || "damaged" in (await h.logs.sent!.read())) return `a read that says damaged: true: ${J(page)}, and of a log that is well: ${J(fine)}`;
      const past = await caught(() => h.logs.orders!.read(`${f.log("orders").id}:3`, { damaged: true }));
      if (codeOf(past) !== "runtime.log_place" || past!.coded!.values!.why !== "end" || /restored/.test(past!.message) || !past!.message.includes(`ends at ${f.log("orders").id}:0, before the place`) || !past!.message.includes(why)) return `a place after the end of a log that is damaged: ${codeOf(past)} ${past?.message}`;
      if (h.logs.orders!.report().damaged !== why || "damaged" in h.logs.sent!.report()) return `the reports of the two: ${J([h.logs.orders!.report(), h.logs.sent!.report()])}`;
      if ((await h.logs.sent!.append("Entry", "#k", { b: "#" })).outcome !== "appended") return "another log of the folder takes nothing";
      h.close();
    }
    const was = f.text(), clock = J(f.store.times()), wider = (log: string): Asks => ({ ...asks, create: false, logs: { ...asks.logs, [log]: { age: 5 * HOUR } } }), no = await caught(() => start(H, f, wider("orders"), { as }));
    if (codeOf(no) !== "runtime.store_damaged" || !no!.message.includes(why) || f.text() !== was || J(f.store.times()) !== clock) return `other limits for a log that the store doubts: ${codeOf(no)}: ${no?.message}`;
    const other = start(H, f, wider("sent"), { as });
    if (f.log("sent").limits.age !== 5 * HOUR) return "the limits of another log are not changed";
    other.h.close();
  }
  {
    // the same as the run goes on, and a read is the first to ask: nobody gets a page that lacks a message for a whole one
    let part = false;
    const f = new Folder(binding), as = (s: MemoryStore) => butFor(s, { log: ((name: string) => { const l = s.log(name); return l && name === "orders" && part ? (Object.assign(Object.create(l) as typeof l, { found: () => "0".repeat(64) })) : l; }) as never }), { h } = start(H, f, asks, { as });
    await h.logs.orders!.append("Entry", "#k", { b: "#" });
    const whole = await h.logs.orders!.read();
    part = true;
    const e = await caught(() => h.logs.orders!.read());
    if (whole.records.length !== 1 || !/^nothing is done on the log orders in this run: its check found: L1.*A read with damaged: true gives what is there$/.test(e?.message ?? "")) return `a read that finds a log that lost a part: ${J(whole)}, ${e?.message}`;
    h.close();
  }
  {
    // A store that did a part of a frame: the sum of a log is not the one on record. The opening asks it of every log, before it changes one, and a run before it computes the next frame on one, also an append from outside
    let part = true;
    const f = new Folder(binding), as = (s: MemoryStore) => butFor(s, { log: ((name: string) => { const l = s.log(name); return l && name === "orders" && part ? (Object.assign(Object.create(l) as typeof l, { found: () => "0".repeat(64) })) : l; }) as never });
    start(H, f, asks).h.close();
    const was = f.text(), clock = J(f.store.times()), wider: Asks = { ...asks, create: false, logs: { ...asks.logs, orders: { age: 5 * HOUR } } }, no = await caught(() => start(H, f, wider, { as }));
    if (codeOf(no) !== "runtime.store_damaged" || !no!.message.includes("its check found: L1: what the log orders has") || f.text() !== was || J(f.store.times()) !== clock) return `other limits for a log whose check finds something: ${codeOf(no)}: ${no?.message}`;
    const append = (h: Host, log: string) => caught(() => h.logs[log]!.append("Entry", "#k", { b: "#" })), shut = /^nothing is done on the log orders in this run: its check found: L1/, one = start(H, f, { ...asks, create: false }, { as });
    if (one.notices.length !== 1 || !one.notices[0]!.startsWith("log_damaged: the log orders: its check found: L1")) return `a log whose check finds something: the host is told ${J(one.notices)}`;
    if (!shut.test((await append(one.h, "orders"))?.message ?? "") || (await append(one.h, "sent")) !== null) return "the log whose check finds something takes an append, or another one does not";
    one.h.close(); part = false;
    const two = start(H, f, { ...asks, create: false }, { as }), before = await append(two.h, "orders");
    part = true;
    const after = [await append(two.h, "orders"), (part = false, await append(two.h, "orders"))];
    const left = await two.h.logs.orders!.read(undefined, { damaged: true }), ended = two.h.logs.orders!.report();
    if (left.records.length !== 1 || !left.damaged?.startsWith("its check found: L1") || ended.damaged !== left.damaged) return `what is there of a log whose check found something: ${J(left)}, ${J(ended.damaged)}`;
    if (before !== null || !after.every((e) => shut.test(e?.message ?? "")) || (await append(two.h, "sent")) !== null) return `a check that finds something as the run goes on: ${J([before, ...after].map((e) => e?.message))}`;
    two.h.close();
  }
  {
    // the disk is full, and nothing is to be changed: the start goes on without its first frame, and the time is on record with the first frame that finds room
    let room = false;
    const f = new Folder(binding), as = (s: MemoryStore) => butFor(s, { change: ((...a: Parameters<MemoryStore["change"]>) => (room ? s.change(...a) : "full")) as never });
    start(H, f, asks).h.close();
    f.now += HOUR;
    const clock = J(f.store.times()), { h } = start(H, f, { ...asks, create: false }, { as }), put = async () => (await h.logs.orders!.append("Entry", "#k", { b: "#" })).outcome, got = [await put(), J(f.store.times()) === clock];
    room = true; f.now += 2000;
    if (J([...got, await put(), f.store.times().clock!.now]) !== J(["full", true, "appended", f.now])) return `a start on a full disk: ${J(got)}, ${J(f.store.times())}`;
    h.close();
  }
  // other limits for two logs, and room for the first frame alone, or for none: the start is refused, names the log, and changes nothing of it; the next start, with room, goes on with what is left
  for (const had of [0, 1]) {
    let left = had;
    const f = new Folder(binding), as = (s: MemoryStore) => butFor(s, { change: ((...a: Parameters<MemoryStore["change"]>) => (left-- > 0 ? s.change(...a) : "full")) as never }), other: Asks = { ...asks, create: false, logs: { orders: { age: 2 * HOUR }, sent: { age: 3 * HOUR } } }, ages = () => J(["orders", "sent"].map((n) => f.log(n).limits.age ?? 0));
    start(H, f, asks).h.close();
    const e = await caught(() => start(H, f, other, { as })), is = ages();
    if (codeOf(e) !== "runtime.store_unusable" || e!.coded!.values!.why !== "the disk is full" || !new RegExp(`its disk has no room for what this start writes of the log ${had ? "sent" : "orders"}, which takes \\d+ KB\\. Nothing that was there is lost, and the next start goes on with it$`).test(e!.message) || is !== J([(1 + had) * HOUR, 0])) return `other limits on a disk with room for ${had} of 2 frames: ${e?.message ?? "the start is made"}; ${is}`;
    start(H, f, other).h.close();
    if (ages() !== J([2 * HOUR, 3 * HOUR])) return `the next start, with room, leaves the limits ${ages()}`;
  }
  // (the disk is full, and no log at all: what it needs is said)
  const g = new Folder(binding), full = new Proxy(g.store, { get: (s, p) => (p === "change" ? () => "full" : typeof s[p as "id"] === "function" ? s[p as "id"].bind(s) : s[p as "id"]) }), no = await caught(() => new H.Host({ folder: "data", store: full, generation: g.gen, had: [], asks, now: () => g.now }));
  if (codeOf(no) !== "runtime.store_unusable" || !/of the log \w+, which takes \d+ KB\. /.test(no!.message)) return `a start on a full disk: ${codeOf(no)}: ${no?.message}`;
  const none = start(H, new Folder(binding), { create, components: { free: { service: service({}, {}, "", { contracts: "contract Ping {\n  message Hi\n  protocol {\n    initial I\n    I ? Hi -> I\n  }\n}", ports: "  provides cli: Ping" }) } } });
  none.h.close();
  return null;
}

// ---------------------------------------------------------------- from outside

async function outside(H: Hosting): Promise<string | null> {
  const pick = numbers(3), met = { before: 0, between: 0, after: 0, full: 0, named: 0 };
  for (let run = 0; run < 40; run++) {
    // what leaves does so by age; or for room, and from any place: the key k0 does not go on, and what is done of the others leaves
    const f = new Folder(binding), aged = run % 2 === 0, { h } = start(H, f, { create, components: { shop: A("orders"), mail: aged ? T("orders") : { service: mail, logs: { jobs: { log: "orders", retryDelay: HOUR } } } }, logs: { orders: aged ? { age: HOUR } : { largest: 300, room: { bytes: 1500, policy: "refuse" } } } }), log = h.logs.orders!;
    const book: { at: string; key: Json; message: string; fields: Record<string, Json>; time: number }[] = [], id = f.log("orders").id, offset = (place: string): number => Number(place.slice(id.length + 1));
    if (!aged) new Worker(h, "mail", f.gen, (m) => (m.key === "#k0" ? "nack" : "ack"));
    // one that reads on from `next` each time: what it has got, and what it was told of
    let on: string | undefined, got = 0, left = 0;
    const page = async (from: string | undefined, most?: number): Promise<string | Awaited<ReturnType<typeof log.read>>> => {
      const r = await log.read(from, most === undefined ? {} : { most }), begin = from === undefined ? 0 : offset(from), there = entries(f.log("orders")).filter((e) => e.at[3] >= begin), its = there.slice(0, r.records.length), end = f.log("orders").pieces[0]!.end, last = its.at(-1)?.at[3];
      const size = its.reduce((a, e) => a + e.size, 0), more = there[its.length];
      if (most !== undefined && its.length > 1 && size > most) return `a read of at most ${most} bytes gives ${size}`;
      if (more && (!its.length || most === undefined || size + more.size <= most)) return `a read from ${begin} ends before it is full: ${J(r)}`;
      const gaps = its.map((e, i) => e.at[3] - (i ? its[i - 1]!.at[3] + 1 : begin)), next = more ? last! + 1 : end;
      const want = { records: its.map((e, i) => ({ ...book[e.at[3]]!, ...(gaps[i] && { gone: gaps[i] }) })), next: `${id}:${next}`, end: !more, gone: next - begin - its.length };
      if (J(r) !== J(want)) return `a read from ${begin} gives ${J(r)}, and not ${J(want)}`;
      if (gaps[0]) met.before++;
      if (gaps.slice(1).some((n) => n)) met.between++;
      if (!more && end > (last ?? begin - 1) + 1) met.after++;
      if (more) met.full++;
      return r;
    };
    for (let i = 0; i < 60; i++) {
      const k = pick(10), most = pick(2) ? undefined : 1 + pick(1500);
      if (k < 5) {
        const key = `#k${pick(3)}`, b = `#${"b".repeat(pick(60))}`, r = await log.append("Entry", key, { b });
        if (r.outcome === "appended") book.push({ at: r.at, key, message: "Entry", fields: { b }, time: f.now }); else if (aged) return `an append to a log with an age was answered ${J(r)}`;
        if (!aged) drain(h);
      } else if (k < 6) passes(f, h, pick(90) * MIN); else if (k < 8) {
        const r = await page(on, most);
        if (typeof r === "string") return r;
        on = r.next; got += r.records.length; left += r.gone;
        if (got + left !== offset(on)) return `one that reads on from the place it was given has ${got} messages, was told of ${left} that have left, and is at ${on}`;
      } else {
        // from the beginning; from the place of any message, also of one that has left; and from each place that the report names: what is there is given
        const r = await page(pick(3) ? book[pick(book.length)]?.at : undefined, most), { first, stalled } = log.report().groups[0]!;
        if (typeof r === "string") return r;
        for (const { at } of [...(first ? [first] : []), ...stalled]) { const one = await page(at, 1); if (typeof one === "string") return one; if (one.records[0]?.at !== at) return `the report names the message at ${at}, and a read from there gives ${J(one)}`; met.named++; }
      }
    }
    h.close();
  }
  if (Object.values(met).some((n) => n < 20)) return `what is to be told came too seldom: ${J(met)}`;
  // what is no message, and no place
  const f = new Folder(binding), { h } = start(H, f, { create, components: { shop: A("orders"), mail: R("orders"), post: A("other") }, logs: { orders: { largest: 20 } } }), { orders, other } = h.logs as Record<string, NonNullable<Host["logs"][string]>>;
  const NO: [string, unknown, unknown, RegExp][] = [["Put", "#k", { b: "#" }, /takes Entry\(b: Body\), and no Put/], ["Truncated", "#k", {}, /only the log itself/], ["Entry", "#k", {}, /field 'b' of Entry is missing/], ["Entry", "#k", { b: 5 }, /'b'/], ["Entry", "#k", { b: `#${"b".repeat(20)}` }, /text of 23 bytes/], ["Entry", "k", { b: "#" }, /key/], ["Entry", "#k", undefined, /field 'b' of Entry is missing/]];
  for (const [m, k, fields, want] of NO) { const e = await caught(() => orders!.append(m, k as Json, fields as never)); if (codeOf(e) !== "runtime.log_record" || !want.test(e!.message) || e!.coded!.values!.message !== m || e!.coded!.values!.log !== "orders") return `an append of ${m} ${J(k)} ${J(fields)}: ${codeOf(e)} ${e?.message ?? ""}`; }
  if (f.log("orders").pieces[0]!.end !== 0) return "an append that was refused is in the log";
  const odd = "a\u001b[2J\u202e", raw = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/;
  for (const [what, ask, value] of [["a message", () => orders!.append(odd, "#k", {}), "message"], ["a field", () => orders!.append("Entry", "#k", { b: "#", [odd]: 1 }), ""], ["a place", () => orders!.read(odd), "place"], ["a size", () => orders!.read(undefined, { most: odd as never }), ""], ["a component", () => h.remove(odd), ""]] as const) {
    const e = await caught(ask);
    if (!e || raw.test(e.message) || !e.message.includes("\\u001b") || (value && e.coded!.values![value] !== odd)) return `${what} with a character that acts on a terminal: ${J(e?.message)}, ${J(e?.coded?.values)}`;
  }
  const at = ((await orders!.append("Entry", "#k", { b: "#1" })) as { at: string }).at, id = f.log("orders").id;
  if (at !== `${id}:0`) return `the first message is at ${at}`;
  const placed = async (l: typeof orders, p: unknown): Promise<string> => { const e = await caught(() => l!.read(p as string)); return e?.coded ? `${e.coded.code} ${String(e.coded.values!.why)}` : codeOf(e); };
  for (const [l, p, want] of [[orders, at, "no error"], [orders, `${id}:1`, "no error"], [orders, `${id}:2`, "runtime.log_place end"], [other, at, "runtime.log_place life"], [orders, "0", "runtime.log_place form"], [orders, 5, "runtime.log_place form"], [orders, `${id}:-1`, "runtime.log_place form"], [orders, `${id}:01`, "runtime.log_place form"], [orders, `${id}:1 `, "runtime.log_place form"]] as const) { const is = await placed(l, p); if (is !== want) return `a read from ${J(p)}: ${is}, and not ${want}`; }
  for (const most of [0, -1, 1.5, "9"]) if (!((await caught(() => orders!.read(at, { most: most as number }))) as unknown instanceof TypeError)) return `a read of at most ${J(most)} bytes is taken`;
  h.close();
  for (const what of [() => orders!.append("Entry", "#k", { b: "#" }), () => orders!.read(), () => orders!.report(), () => h.remove("mail")]) { const e = await caught(what); if (!/not served any more: the service was closed/.test(e?.message ?? "")) return `after the end: ${codeOf(e)}`; }
  const again = start(H, f, { restored: true, components: { shop: A("orders"), mail: R("orders"), post: A("other") } });
  if (await placed(again.h.logs.orders, at) !== "runtime.log_place life") return `a place from before a restore: ${await placed(again.h.logs.orders, at)}`;
  again.h.close();
  return null;
}

// ---------------------------------------------------------------- no room, and the report

async function room(H: Hosting): Promise<string | null> {
  const f = new Folder(binding), size = sizeOf('"#k0"', ["Entry", "#0"]), { h, notices } = start(H, f, { create, components: { shop: A("orders"), mail: R("orders") }, logs: { orders: { room: { bytes: 3 * size + 500, policy: "refuse" }, largest: 20 } } }), log = h.logs.orders!, limit = f.log("orders").limits.room!.bytes;
  const put = (k: number) => log.append("Entry", `#k${k}`, { b: "#0" });
  let n = 0;
  while ((await put(n)).outcome === "appended") n++;
  const r = await put(n), id = f.log("orders").id;
  if (J(r) !== J({ outcome: "full", free: limit - n * size, group: "mail.jobs", key: "#k0" })) return `an append to a log without room is answered ${J(r)}`;
  const full = (): string[] => named(notices, "log_full");
  if (full().length !== 1 || !full()[0]!.includes(`of ${size} bytes, and of its ${limit} there can be ${limit - n * size} free. In the way is mail.jobs, which has not done the message ${id}:0`)) return `the host is told ${J(full())}`;
  f.now += MIN - 1; await put(n); if (full().length !== 1) return "the host is told again before a minute";
  f.now += 1; await put(n); if (full().length !== 2 || !full()[1]!.includes("has no room for 60 seconds now")) return `after a minute without room the host has ${J(full())}`;
  f.now += MIN - 1; await put(n); if (full().length !== 2) return "the host is told again before it has lasted twice as long";
  f.now += 1; await put(n); if (full().length !== 3 || !full()[2]!.includes("has no room for 2 minutes now")) return `after two minutes without room the host has ${J(full())}`;
  const w = new Worker(h, "mail", f.gen, () => "ack"), fill = async (k: number): Promise<void> => { while ((await put(k)).outcome === "appended"); };
  drain(h);
  if (w.got.length !== n || (await put(n)).outcome !== "appended") return `after all was done an append is ${J(await put(n))}`;
  // a reader that is slower than who appends: again and again there is room for a moment, and nobody is without it for a minute. That is one want of room, and not a new one each time
  for (let m = 0; m < 20; m++) { await fill(0); f.now += MIN / 4; drain(h); await put(0); }
  if (full().length !== 4 || !full()[3]!.includes("has no room again and again for 4 minutes now")) return `a log that for 5 minutes is full and has room in turns: the host is told ${J(full().slice(3))}`;
  // (there is room since just now. It is over when that was a minute ago, and not before)
  f.now += MIN / 2; await put(0); f.now += MIN / 2 - 1; await fill(0);
  if (full().length !== 4) return `there was room for a minute but a moment, and the host is told ${J(full().slice(4))}`;
  drain(h); look(h); f.now += MIN; await fill(0);
  if (full().length !== 5 || /again|now:/.test(full()[4]!.slice(0, 60))) return `there was room for a minute, and then none: the host is told ${J(full().slice(4))}`;
  drain(h); await put(n); await put(0); f.now += MIN;
  const held: Worker["act"] = (m) => (m.key === "#k0" ? "nack" : "open");
  (w as { act: Worker["act"] }).act = held;
  drain(h);
  await fill(0);
  if (full().length !== 6) return `where there is no room anew the host is told ${J(full().slice(5))}`;
  // the report: what is in the log, what is open, in whose hand, and what does not go on
  drain(h);
  const l = f.log("orders"), at = entries(l).find((e) => e.key === '"#k0"')!, rep = log.report(), left = entries(l).filter((e) => !done(l.groups[0]!, e)), sum = (es: readonly { size: number }[]) => ({ count: es.length, bytes: es.reduce((a, e) => a + e.size, 0) });
  const want = {
    name: "orders", id, limits: { room: { bytes: limit, policy: "refuse" }, largest: 20 }, takes: ["Entry"], start: l.pieces[0]!.start, end: l.pieces[0]!.end, records: sum(entries(l)), kept: { count: 0, bytes: 0 }, waits: { count: 0 },
    groups: [{ name: "mail.jobs", component: "mail", began: { place: "beginning", gone: 0 }, left: sum(left), first: { at: `${id}:${left[0]!.at[3]}`, key: JSON.parse(left[0]!.key) as Json, time: left[0]!.time }, marks: 0, held: [`k${n}`, "k0"], kept: { count: 0, bytes: 0 }, stalled: [{ at: `${id}:${at.at[3]}`, key: "#k0", why: "again", times: 1, since: f.now }], waits: [] }],
  };
  if (J(rep) !== J(want)) return `the report is\n${J(rep)}\nand not\n${J(want)}`;
  h.close();
  // nobody reads the log: nothing leaves it
  const g = new Folder(binding), alone = start(H, g, { create, components: { shop: A("orders") }, logs: { orders: { room: { bytes: 600, policy: "refuse" }, largest: 20 } } });
  let out = await alone.h.logs.orders!.append("Entry", "#k", { b: "#0" });
  while (out.outcome === "appended") out = await alone.h.logs.orders!.append("Entry", "#k", { b: "#0" });
  if (Object.keys(out).join() !== "outcome,free" || !/No group reads it/.test(named(alone.notices, "log_full")[0] ?? "")) return `a log that nobody reads is full: ${J(out)}, ${J(alone.notices)}`;
  alone.h.close();
  // a step of a component waits, and what comes after it waits behind it
  const e = new Folder(binding), small = sizeOf('"#k"', ["Entry", "#"]), two = start(H, e, { create, components: { pass: P("orders", "sent"), mail: R("sent") }, logs: { orders: { largest: 200 }, sent: { largest: 200, room: { bytes: 4 * small, policy: "refuse" } } } });
  new Worker(two.h, "pass", e.gen, (m) => ({ sends: [["out", m.values[0] as string]] }));
  await two.h.logs.orders!.append("Entry", "#a", { b: "#" });
  await two.h.logs.orders!.append("Entry", "#b", { b: `#${"b".repeat(190)}` });
  await two.h.logs.orders!.append("Entry", "#c", { b: `#${"c".repeat(190)}` });
  drain(two.h);
  const told2 = named(two.notices, "log_full"), behind = await two.h.logs.sent!.append("Entry", "#d", { b: "#" });
  if (told2.length !== 1 || !/: a step of pass waits for 4\d\d bytes, .* In the way is mail\.jobs/.test(told2[0]!)) return `a step that waits for room is told so: ${J(told2)}`;
  if (behind.outcome !== "full" || behind.free < small || behind.group !== undefined) return `an append behind a step that waits is answered ${J(behind)}`;
  // (it waits on, and nobody else asks: the host is told of that too)
  for (const [ms, n, how] of [[MIN - 1, 1, ""], [1, 2, "for 60 seconds"], [MIN - 1, 2, ""], [1, 3, "for 2 minutes"]] as const) {
    e.now += ms; look(two.h);
    const all = named(two.notices, "log_full");
    if (all.length !== n || !all.at(-1)!.includes(how) || !all.at(-1)!.includes(": a step of pass waits for 4")) return `a step that waits on for ${how || "less than that"}: the host is told ${J(all)}`;
  }
  // and the report: whose step waits, for what, and since when
  await two.h.logs.orders!.append("Entry", "#e", { b: "#" });
  drain(two.h);
  const ahead = two.h.logs.orders!.report(), there = two.h.logs.sent!.report(), ids = e.log("orders").id;
  if (J(ahead.groups[0]!.waits) !== J([["#c", 2, 2 * MIN], ["#e", 3, 0]].map(([key, n, ms]) => ({ at: `${ids}:${n}`, key, for: "room", since: e.now - (ms as number) })))) return `the steps that wait for room are in the report as ${J(ahead.groups[0]!.waits)}`;
  if (J([ahead.waits, there.waits, there.groups[0]!.waits]) !== J([{ count: 0 }, { count: 2, since: e.now - 2 * MIN }, []])) return `and the two logs say ${J([ahead.waits, there.waits, there.groups[0]!.waits])}`;
  two.h.close();
  return null;
}

// ---------------------------------------------------------------- what waits

const both = service({ jobs: { msgs: ["Entry(b: Body)"], gaps: true } }, { out: { msgs: ["Entry(b: Body)"] }, tries: { msgs: ["Entry(b: Body)"] } });
async function waits(H: Hosting): Promise<string | null> {
  const LAG = 10 * MIN, few = { largest: 300, room: { bytes: 900, policy: "refuse" as const } }, of = (b: string, n: number): string => `#${b.repeat(n)}`, bytes = (key: string, b: string): number => sizeOf(`"${key}"`, ["Entry", b]);
  /** `both` reads `orders`, as one instance that works on `max` messages at a time, and appends to `sent` and to `other`. Each of these has a reader that does nothing until `reads` has the name of its log */
  const begin = (max: number, act: (key: string) => Act, { age, as }: { age?: number; as?: (s: MemoryStore) => MemoryStore } = {}) => {
    const f = new Folder(binding), { h, notices } = start(H, f, { create, components: { both: { service: both, logs: { jobs: "orders", out: "sent", tries: "other" } }, mail: R("sent", { stalledAfter: 1e6 }), post: R("other", { stalledAfter: 1e6 }) }, logs: { orders: { largest: 200, lag: LAG, ...(age !== undefined && { age }) }, sent: few, other: few } }, { ...(as && { as }) }), reads = new Set<string>(), heard = { n: 0 };
    const w = new Worker(h, "both", f.gen, (m) => act(String(m.key)), max);
    for (const [c, log] of [["mail", "sent"], ["post", "other"]] as const) new Worker(h, c, f.gen, () => (reads.has(log) ? "ack" : "nack"));
    return {
      f, h, w, reads, notices,
      put: async (...keys: string[]): Promise<void> => { for (const k of keys) { await h.logs.orders!.append("Entry", `#${k}`, { b: "#" }); drain(h); } },
      /** from outside, until there is no room for one more: what the host is told of that one does not count */
      fill: async (log: string): Promise<void> => { while ((await h.logs[log]!.append("Entry", "#z", { b: of("z", 20) })).outcome === "appended"); heard.n = notices.length; },
      /** time goes by, and the host looks; what it is told then, by these names */
      later: (ms: number, ...names: string[]): string[] => { f.now += ms; drain(h); look(h); drain(h); const its = notices.slice(heard.n); heard.n = notices.length; return its.filter((n) => names.includes(n.split(":")[0]!)); },
      /** the message `n` of `orders` */
      at: (n: number): string => `${f.log("orders").id}:${n}`,
    };
  };
  const one = (its: readonly string[], ...has: string[]): boolean => its.length === 1 && has.every((t) => its[0]!.includes(t));
  {
    // two that wait for the same log: the one that has waited longest is named, with what it asks for
    const s = begin(1, (key) => ({ sends: [["out", of(key[1]!, key === "#a" ? 190 : 120)]] }));
    await s.fill("sent");
    await s.put("a", "b");
    const told = s.later(MIN, "log_full");
    if (!one(told, `: a step of both waits for ${bytes("#a", of("a", 190))} bytes`)) return `two wait for room in a log, and the host is told ${J(told)}`;
    s.reads.add("sent"); s.f.now += 2000; drain(s.h); s.reads.delete("sent");
    if (s.h.logs.sent!.report().waits.count) return "there is room for both";
    s.h.close();
  }
  {
    // the one that came first asks for more at its next try, and the log for which the second one waits is a part of it: then it is the first one there
    let more = false;
    const s = begin(1, (key) => ({ sends: key === "#a" ? [["tries", of("a", 190)], ...(more ? [["out", of("a", 150)] as [string, string]] : [])] : [["out", of("b", 120)]] }));
    await s.fill("other"); await s.fill("sent");
    await s.put("a", "b");
    let told = s.later(MIN, "log_full");
    if (told.length !== 2 || !told.some((t) => t.includes(`the log other has no room`) && t.includes(`: a step of both waits for ${bytes("#a", of("a", 190))} bytes`)) || !told.some((t) => t.includes(`the log sent has no room`) && t.includes(`: a step of both waits for ${bytes("#b", of("b", 120))} bytes`))) return `each of two waits for a log of its own, and the host is told ${J(told)}`;
    more = true;
    s.reads.add("other"); s.f.now += 2000; drain(s.h); s.reads.delete("other"); await s.fill("other");
    told = s.later(2 * MIN, "log_full").filter((t) => t.includes("the log sent"));
    if (!one(told, `: a step of both waits for ${bytes("#a", of("a", 150))} bytes`)) return `the older one waits for the same log by now, and the host is told ${J(told)}`;
    s.h.close();
  }
  {
    // one that found no room, and at its next try needs a place and no room: it waits for no log. And it waits long, since an older step will need the place
    let keeps = false;
    const s = begin(1, (key) => (key === "#a" ? { sends: [["tries", of("a", 190)]] } : keeps ? "open" : { sends: [["out", of("b", 190)]] }));
    await s.fill("other"); await s.fill("sent");
    await s.put("a", "b");
    let told = s.later(MIN, "log_full", "log_stalled");
    if (told.length !== 2 || !told.some((t) => t.includes("the log sent has no room") && t.includes(": a step of both waits for"))) return `one that waits for room: the host is told ${J(told)}`;
    keeps = true;
    s.reads.add("sent"); s.f.now += 2000; drain(s.h); s.reads.delete("sent");
    const is = s.h.logs.orders!.report().groups[0]!.waits.map((x) => [x.key, x.for]);
    if (J(is) !== J([["#a", "room"], ["#b", "place"]])) return `the report has ${J(is)}`;
    await s.fill("sent");
    told = s.later(5 * MIN, "log_full", "log_stalled").filter((t) => !t.includes("the log other"));
    if (told.length) return `one that waits for a place and for no log: the host is told ${J(told)}`;
    // (it has waited for six minutes and two seconds, for the one and then for the other)
    told = s.later(LAG - 6 * MIN - 2001, "log_stalled");
    if (told.length) return `before its lag the host is told ${J(told)}`;
    told = s.later(1, "log_stalled");
    if (!one(told, `: both.jobs does not go on with the message ${s.at(1)} of the log orders: it has waited 10 minutes for a place`, `kept for the message ${s.at(0)},`, "waits for room in the log other.") || told[0]!.includes("#b")) return `one that has waited for a place for as long as the lag: the host is told ${J(told)}`;
    await s.put("c");
    told = s.later(LAG - 1, "log_stalled");
    if (told.length) return `and then, before that is twice as long, ${J(told)}`;
    told = s.later(1, "log_stalled");
    if (!one(told, `the message ${s.at(1)} `, "has waited 20 minutes")) return `after twice as long the host is told ${J(told)}`;
    // the older one has its room, and `b` the place. Now `c` waits for that, which nobody keeps
    s.reads.add("other"); s.f.now += 2000; drain(s.h); s.reads.delete("other");
    const then = s.h.logs.orders!.report().groups[0]!.waits.map((x) => [x.key, x.for]);
    if (J(then) !== J([["#c", "place"]])) return `and then the report has ${J(then)}`;
    // (somebody has waited all the time, so it is the same want of a place: told again when it is twice as long as it was told last)
    told = [...s.later(0, "log_stalled"), ...s.later(2 * LAG, "log_stalled")];
    if (told.length) return `another one waits by now, and the host is told ${J(told)}`;
    told = s.later(LAG, "log_stalled");
    if (!one(told, `the message ${s.at(2)} `, "has waited 40 minutes for a place", "has a message in hand at each of them")) return `one that waits for a place that another one has: the host is told ${J(told)}`;
    // nobody waits any more: the next time it is told from the start
    s.w.ends("jobs", "#b");
    s.later(0);
    await s.put("d");
    told = s.later(LAG, "log_stalled");
    if (!one(told, `the message ${s.at(3)} `, "has waited 10 minutes")) return `where the next one waits as long as the lag the host is told ${J(told)}`;
    s.h.close();
  }
  {
    // two older ones that wait for room, each in another log: the next place is for the first of them
    const s = begin(2, (key) => (key === "#c" ? "open" : { sends: [[key === "#a" ? "tries" : "out", of(key[1]!, 190)]] }));
    await s.fill("other"); await s.fill("sent");
    await s.put("a", "b", "c");
    const told = s.later(LAG, "log_stalled");
    if (!one(told, `the message ${s.at(2)} `, `kept for the message ${s.at(0)},`, "waits for room in the log other.")) return `two places, and two older steps that need one: the host is told ${J(told)}`;
    s.h.close();
  }
  {
    // the older one waits for the disk, which answers so for a while: no log is named
    let full = false;
    const s = begin(1, (key) => (key === "#a" ? { sends: [["tries", of("a", 190)]] } : "open"), { as: (store) => butFor(store, { commit: (...a) => (full ? "full" : store.commit(...a)) }) });
    full = true;
    await s.put("a", "b");
    const is = s.h.logs.orders!.report().groups[0]!.waits.map((x) => [x.key, x.for]);
    if (J(is) !== J([["#a", "room"], ["#b", "place"]])) return `on a full disk the report has ${J(is)}`;
    const told = s.later(LAG, "log_stalled", "log_full");
    if (!one(told, `the message ${s.at(1)} `, `kept for the message ${s.at(0)}, which came to wait before it, and still waits for room. `)) return `the older one waits for the disk, and the host is told ${J(told)}`;
    s.h.close();
  }
  {
    // both messages leave by age as they wait: what waits then is the marker of each, which needs the same
    const s = begin(1, (key) => (key === "#a" ? { sends: [["tries", of("a", 190)]] } : "open"), { age: LAG / 2 });
    await s.fill("other");
    await s.put("a", "b");
    for (let n = 1; n < 20; n++) { const told = s.later(MIN / 2, "log_stalled"); if (told.length) return `before its lag the host is told ${J(told)}`; }
    const told = s.later(MIN / 2, "log_stalled"), marker = (n: number): string => `the Truncated that stands for the missing messages of its key up to ${s.at(n)}`;
    if (!one(told, `does not go on with ${marker(1)} of the log orders`, `kept for ${marker(0)}, which`)) return `both have left as they waited, and the host is told ${J(told)}`;
    s.h.close();
  }
  {
    // a step on a message that came by a port: it does not wait, and the host is told what was refused
    const s = begin(1, () => "ack");
    await s.fill("other");
    while (s.w.asked("#x", "out", of("x", 20)));
    const told = named(s.notices, "log_full");
    if (told.length !== 2 || !told[0]!.includes(": an append from outside was refused, of ") || !told[1]!.includes(`: a step on a message that came by a port was refused, of ${bytes("#x", of("x", 20))} bytes`)) return `a step on a request that finds no room: the host is told ${J(told)}`;
    if (s.h.logs.sent!.report().waits.count) return "a step on a request waits";
    s.h.close();
  }
  return null;
}

// ---------------------------------------------------------------- what left

async function left(H: Hosting): Promise<string | null> {
  const pick = numbers(11), parse = (n: string) => /^log_removed: (\d+) messages? of the log orders left (by age|to make room|by age and to make room|to make room and by age), and (\w+\.jobs) had not done (it|them)\. /.exec(n);
  let all = 0, why = new Set<string>();
  for (let run = 0; run < 20; run++) {
    const f = new Folder(binding), { h, notices } = start(H, f, { create, components: { shop: A("orders"), one: T("orders"), two: T("orders"), loop: P("orders", "orders") }, logs: { orders: { age: HOUR, largest: 1000, room: { bytes: run % 2 ? 3000 : 90_000, policy: "oldest" } } } }), lazy = pick(3);
    let k = 0;
    const acts = (n: number): Act => (["ack", "ack", "nack", "open"] as const)[pick(n)]!, workers = ["one", "two"].map((c, i) => new Worker(h, c, f.gen, () => { if (pick(10) === 0) f.now += pick(45) * 1000; return acts(i ? 2 + lazy : 4); })), lost = new Map<string, number>();
    // (what it does with a message, and what has to leave for what it appends then, are one frame)
    workers.push(new Worker(h, "loop", f.gen, () => (pick(3) ? "ack" : { sends: [["out", `#${k++}${"x".repeat(pick(2) * 900)}`]] })));
    let was = entries(f.log("orders"));
    /** what is gone since the last look, by the book of each component */
    const book = (): void => {
      const log = f.log("orders"), is = new Set(entries(log).map((e) => e.at[3]));
      for (const e of was) if (!is.has(e.at[3])) for (const w of workers) {
        const name = `${w.name}.jobs`, h = log.groups.find((g) => g.name === name)!.rows.get(e.key)?.h;
        if (w.got.some((x) => !x.mark && x.at === e.at[3]) || h?.at[3] === e.at[3]) continue;
        lost.set(name, (lost.get(name) ?? 0) + 1);
        all++;
        // (the first time it is told at once)
        if (lost.get(name) === 1 && !named(notices, "log_removed").some((n) => parse(n)?.[3] === name)) throw new Error(`a message that ${name} has not done left, and the host is not told at once`);
      }
      was = entries(log);
    };
    for (let i = 0; i < 60; i++) {
      const r = pick(10);
      if (r < 6) for (let n = r, key = `#k${pick(4)}`; n >= 0; n--) { await h.logs.orders!.append("Entry", pick(3) ? key : `#k${pick(4)}`, { b: `#${k++}` }); book(); } else if (r < 7) for (let t = pick(60); t > 0; t--) { f.now += MIN / 2; while (h.run.turn().did) book(); }
      for (let t = pick(4); t > 0; t--) { h.run.turn(); book(); }
    }
    h.close();
    book();
    const is = new Map<string, number>();
    for (const n of named(notices, "log_removed")) { const m = parse(n); if (!m) return `the host is told ${n}`; is.set(m[3]!, (is.get(m[3]!) ?? 0) + Number(m[1])); m[2]!.split(" and ").forEach((w) => why.add(w)); }
    if (J([...is].sort()) !== J([...lost].sort())) return `in run ${run} the host is told that ${J([...is])} left that were not done, and by the book it was ${J([...lost])}`;
  }
  return all > 200 && why.size === 2 ? null : `only ${all} messages left that were not done, ${[...why].join(", ")}`;
}

// ---------------------------------------------------------------- behind

async function lag(H: Hosting): Promise<string | null> {
  for (const [o, ms, more] of [[{}, HOUR, ""], [{ lag: 10 * MIN }, 10 * MIN, ""], [{ age: HOUR }, 48 * MIN, "; done or not, a message leaves after 60 minutes"], [{ age: 100 * HOUR }, HOUR, "; done or not, a message leaves after 4 days"]] as const) {
    const f = new Folder(binding), { h, notices } = start(H, f, { create, components: { shop: A("orders"), mail: T("orders") }, logs: { orders: o } }), is = (): number => named(notices, "log_lag").length, put = () => h.logs.orders!.append("Entry", "#k", { b: "#" });
    await put();
    for (const [wait, n] of [[ms - 1, 0], [1, 1], [0, 1], [ms - 1, 1], ...(ms * 2 < ("age" in o ? o.age : Infinity) ? [[1, 2], [2 * ms - 1, 2], [1, 3]] : [])] as const) { f.now += wait; look(h); if (is() !== n) return `a log of ${J(o)}: ${f.now} after the append, in steps of its lag, the host is told ${is()} times, and not ${n}`; }
    const first = named(notices, "log_lag")[0]!, want = `log_lag: mail.jobs is ${ms === HOUR ? "60" : ms / MIN} minutes behind in the log orders. The first message that it has not done is ${f.log("orders").id}:0${more}`;
    if (first !== want) return `the host is told ${first}, and not ${want}`;
    const had = is();
    new Worker(h, "mail", f.gen, () => "ack");
    drain(h); look(h);
    await put();
    f.now += ms; look(h);
    if (is() !== had + 1) return `the message was done, and the next one is as old: the host was told ${had} times, and then ${is()}`;
    h.close();
  }
  // by room: with its first message not done for long, and room taken by what is done, and by what is not
  const f = new Folder(binding), size = sizeOf('"#k"', ["Entry", "#00"]), { h, notices } = start(H, f, { create, components: { shop: A("orders"), mail: T("orders") }, logs: { orders: { largest: 20, room: { bytes: 10 * size, policy: "oldest" } } } }), put = async (n: number) => { for (let i = 0; i < n; i++) await h.logs.orders!.append("Entry", "#k", { b: "#00" }); look(h); }, is = () => named(notices, "log_lag");
  let acks = 0;
  const w = new Worker(h, "mail", f.gen, () => (acks-- > 0 ? "ack" : "open"));
  await put(1); drain(h);
  acks = 5; for (let i = 0; i < 5; i++) await h.logs.orders!.append("Entry", "#j", { b: "#00" });
  drain(h);
  await put(3); if (is().length) return `9 of 10 places are taken, 5 by what is done, and the host is told ${J(is())}`;
  await put(5); if (is().length !== 1 || !is()[0]!.includes("what mail.jobs has not done takes 80% of the room of the log orders. Where there is none left, the first messages leave, done or not")) return `8 of 10 places are taken by what is not done: ${J(is())}`;
  await put(1); if (is().length !== 1) return "the host is told again with one more";
  void w;
  h.close();
  return null;
}

// ---------------------------------------------------------------- a group ends

async function removes(H: Hosting): Promise<string | null> {
  const both = service({ jobs: { msgs: ["Entry(b: Body)"] }, other: { msgs: ["Entry(b: Body)"] } }), logs: Asks["logs"] = { orders: { largest: 20, room: { bytes: 800, policy: "refuse" } } };
  const first: Asks = { create, logs, components: { shop: A("orders"), post: A("parcels"), mail: { service: both, logs: { jobs: "orders", other: "parcels" } }, stay: R("orders") } }, without: Asks = { logs, components: { shop: A("orders"), post: A("parcels"), stay: R("orders") } };
  const groups = (f: Folder): string => f.store.logs().map((n) => `${n}: ${f.log(n).groups.map((g) => g.name).join()}`).join("; ");
  for (let kill = 0; kill <= 2; kill++) {
    const f = new Folder(binding), one = start(H, f, first);
    while ((await one.h.logs.orders!.append("Entry", "#k", { b: "#" })).outcome === "appended");
    for (const [c, want] of [["mail", /mail is served. Start without it/], ["male", /no log has a group of male$/]] as const) { const e = await caught(() => one.h.remove(c)); if (!want.test(e?.message ?? "")) return `remove(${c}): ${codeOf(e)}`; }
    one.h.close();
    const two = start(H, f, without, { kill: 1 + kill });
    if (named(two.notices, "log_unserved").length !== 2) return `a start without a component that has two groups tells ${J(two.notices)}`;
    const no = await caught(() => two.h.remove("male"));
    if (!/group of male. Not served, and with a group: mail$/.test(no?.message ?? "")) return `remove(male): ${codeOf(no)}`;
    const e = await caught(async () => { const r = await two.h.remove("mail"); if (J(r) !== J([{ log: "orders", group: "mail.jobs" }, { log: "parcels", group: "mail.other" }])) throw new Error(`it has removed ${J(r)}`); });
    if (kill < 2 ? !(e instanceof Killed) : e) return `a removal, killed before its frame ${kill + 1}: ${codeOf(e)}`;
    await caught(() => { two.h.close(); });
    const is = groups(f), want = ["orders: mail.jobs,stay.jobs; parcels: mail.other", "orders: stay.jobs; parcels: mail.other", "orders: stay.jobs; parcels: "][kill]!;
    if (is !== want) return `after a removal that was killed before its frame ${kill + 1}: ${is}`;
    const three = start(H, f, without), end = kill === 0 ? want : "orders: stay.jobs; parcels: ";
    if (groups(f) !== end) return `the start after it gives ${groups(f)}, and not ${end}`;
    three.h.close();
    const back = await caught(() => start(H, f, first));
    if (codeOf(back) !== (kill === 0 ? "no error" : "runtime.log_group")) return `the component that was removed comes back: ${codeOf(back)}`;
  }
  {
    // (one of its logs is not to be changed: none is)
    const f = new Folder(binding);
    start(H, f, first).h.close();
    const { h } = start(H, f, without, { as: (s) => butFor(s, { doubted: () => [{ log: "parcels", why: "it is damaged" }] }) }), was = groups(f), e = await caught(() => h.remove("mail"));
    if (!/^nothing is done on the log parcels/.test(e?.message ?? "") || groups(f) !== was) return `a removal from a log that the store doubts: ${codeOf(e)}; ${groups(f)}`;
    h.close();
  }
  // the disk has no room for its first frame, or for its second: that is no removal, and the one who asks is told. What has ended has, and a second call ends the rest
  for (const had of [0, 1]) {
    const f = new Folder(binding);
    start(H, f, first).h.close();
    let left = Infinity;
    const { h } = start(H, f, without, { as: (s) => butFor(s, { change: (g, x) => (left-- > 0 ? s.change(g, x) : "full") }) });
    left = had;
    const e = await caught(() => h.remove("mail")), is = groups(f), want = ["orders: mail.jobs,stay.jobs; parcels: mail.other", "orders: stay.jobs; parcels: mail.other"][had]!;
    if (codeOf(e) !== "runtime.store_unusable" || e!.coded!.values!.why !== "the disk is full" || !e!.message.includes(had ? "of the group mail.other of the log parcels. Ended are mail.jobs of orders. Make room" : "of the group mail.jobs of the log orders, and nothing is changed. Make room") || is !== want) return `a removal on a disk without room for its frame ${had + 1}: ${e?.message ?? "it is done"}; ${is}`;
    left = Infinity;
    const r = await h.remove("mail"), all = [{ log: "orders", group: "mail.jobs" }, { log: "parcels", group: "mail.other" }];
    if (J(r) !== J(all.slice(had)) || groups(f) !== "orders: stay.jobs; parcels: ") return `the removal once more, with room: ${J(r)}; ${groups(f)}`;
    // (and the end of the run: the time of it is on record, or who ends it is told that it is not)
    left = had;
    const end = await caught(async () => { h.close(); }), { clock } = f.store.times();
    if ((end === null) !== (had === 1) || (had === 0 && !/the disk has no room for it\. So the next start takes/.test(end!.message)) || (clock!.next === clock!.now) !== (had === 1)) return `the end of a run on a disk ${had ? "with" : "without"} room: ${codeOf(end)}, and on record is ${J(clock)}`;
  }
  {
    // (a disk that is full from the start of a run to its end: the last clock on record is that of the end before, and this one is not it)
    const f = new Folder(binding);
    start(H, f, first).h.close();
    f.now += 60_000;
    const was = f.store.times().clock!, { h } = start(H, f, without, { as: (s) => butFor(s, { change: () => "full" }) });
    f.now += 60_000;
    const end = await caught(async () => { h.close(); });
    if (was.next !== was.now || !/the disk has no room for it\. So the next start takes the folder to have been closed since the last time on record, 2 minutes ago/.test(end?.message ?? "")) return `the end of a run whose disk was full all the time: ${end?.message ?? "no error"}`;
  }
  {
    // (the end of a run that a later one has cut off, and that hears of it only then: the folder is the later one's, and its disk is not full)
    const f = new Folder(binding);
    start(H, f, first).h.close();
    let later = false;
    const { h, over } = start(H, f, without, { as: (s) => butFor(s, { change: (g, x) => (later ? "fenced" : s.change(g, x)) }) });
    later = true;
    const end = await caught(async () => { h.close(); });
    if (end || over.length !== 1) return `the end of a run that a later one has cut off: ${end?.message ?? "no error"}, and the host is told ${J(over)}`;
  }
  return null;
}

// ---------------------------------------------------------------- the turns

async function turns(H: Hosting): Promise<string | null> {
  const asks = (more: object = {}): Asks => ({ create, components: { shop: A("orders"), pass: { service: pass, logs: { jobs: { log: "orders", retryDelay: 15, ...more }, out: "sent" } } }, logs: { orders: { age: 24 * HOUR } } }); // (with an age there is always a turn that waits for its time: the clock is put on record)
  const sent = (f: Folder): [string, string][] => entries(f.log("sent")).map((e) => [e.key, (f.store.body("sent", e.at) as string[])[1]!]);
  const inOrder = (f: Folder, n: number): string | null => { const by = new Map<string, string[]>(); for (const [k, b] of sent(f)) by.set(k, [...(by.get(k) ?? []), b]); for (let k = 0; k < 3; k++) { const want = [...Array(n).keys()].filter((i) => i % 3 === k).map((i) => `#${i}`); if (J(by.get(`"#k${k}"`) ?? []) !== J(want)) return `of the key k${k} the log has ${J(by.get(`"#k${k}"`))}, and not ${J(want)}`; } return null; };
  {
    // by itself: each message in a step, those that are refused again after their wait, and the host is told of one that does not go on
    const f = new Folder(binding), { h, notices, over } = start(H, f, asks(), { own: true }), tries = new Map<string, number>(), pick = numbers(5);
    let free = false;
    new Worker(h, "pass", f.gen, (m) => { const b = m.values[0] as string, n = (tries.get(b) ?? 0) + 1; tries.set(b, n); return b === "#4" && !free ? "nack" : pick(4) ? { sends: [["out", b]] } : "nack"; });
    for (let i = 0; i < 30; i++) await h.logs.orders!.append("Entry", `#k${i % 3}`, { b: `#${i}` });
    await until("the messages of two keys", () => sent(f).length >= 21 && (tries.get("#4") ?? 0) >= 5);
    const at = f.log("orders").pieces[0]!.records.get(4)!, told = named(notices, "log_stalled").filter((n) => n.includes(`${f.log("orders").id}:4 `)), is = h.logs.orders!.report().groups[0]!.stalled.find((s) => s.at.endsWith(":4"));
    if (told.length !== 1 || !/pass\.jobs does not go on with the message .* of the log orders: it was ended without an Ack each time\. It was given 3 times so far/.test(told[0]!) || told[0]!.includes("k1")) return `a message that is refused each time: the host is told ${J(told)}`;
    if (!is || is.why !== "again" || is.times < 5 || is.key !== JSON.parse(at.key) || sent(f).length > 22) return `and the report has ${J(is)}`;
    free = true;
    await until("all messages", () => sent(f).length === 30);
    const bad = inOrder(f, 30);
    if (bad || over.length) return bad ?? `the run has ended: ${J(over)}`;
    await new Promise((ok) => setTimeout(ok, 50));
    await h.logs.orders!.append("Entry", "#late", { b: "#late" });
    await until("a message that is appended while the run has nothing to do", () => sent(f).length === 31);
    h.close();
    await new Promise((ok) => setTimeout(ok, 30));
  }
  for (const [act, why] of [["breaks", /its step broke a property or threw, or its body cannot be read/], ["throws", /its step broke a property or threw, or its body cannot be read/]] as const) {
    const f = new Folder(binding), { h, notices } = start(H, f, asks({ stalledAfter: 9 }), { own: true });
    new Worker(h, "pass", f.gen, () => act);
    await h.logs.orders!.append("Entry", "#k", { b: "#" });
    await until(`a step that ${act}`, () => named(notices, "log_stalled").length > 0);
    await new Promise((ok) => setTimeout(ok, 60));
    if (named(notices, "log_stalled").length !== 1 || !why.test(named(notices, "log_stalled")[0]!) || h.logs.orders!.report().groups[0]!.stalled[0]!.times < 2) return `a step that ${act}: ${J(notices)}, ${J(h.logs.orders!.report().groups)}`;
    h.close();
  }
  {
    // a message that is refused each time, and then the marker that stands for those that left meanwhile: the host is told of each, as what it is
    const f = new Folder(binding), { h, notices } = start(H, f, { ...asks({ stalledAfter: 2 }), logs: { orders: { largest: 300, room: { bytes: 900, policy: "oldest" } } } });
    let free = false;
    new Worker(h, "pass", f.gen, (m) => (free && !m.read.mark ? "ack" : "nack"));
    const put = async (b: string): Promise<void> => { await h.logs.orders!.append("Entry", "#k", { b }); passes(f, h, MIN); };
    await put("#0");
    const at = h.logs.orders!.report().groups[0]!.first!.at;
    for (let i = 1; i < 9 && !h.logs.orders!.report().groups[0]!.marks; i++) await put(`#${i}`);
    free = true; // (the first one is kept until its Ack, though the log has it no more, and nothing of its key comes before)
    passes(f, h, MIN);
    const [one, two, ...more] = named(notices, "log_stalled");
    if (!one?.includes(` does not go on with the message ${at} of the log orders: it was ended without an Ack each time.`)) return `of a message that is refused each time the host is told ${J(one)}`;
    const { groups: [g] } = h.logs.orders!.report();
    if (more.length || !two?.includes(` does not go on with the Truncated that stands for the missing messages of its key up to ${g!.stalled[0]?.at} of the log orders: it was ended without an Ack each time.`)) return `and of the marker for those that left: ${J(two)}, ${J(more)}, ${J(g)}`;
    if (g!.stalled.length !== 1 || g!.stalled[0]!.mark !== true) return `the report has the marker as ${J(g!.stalled)}`;
    h.close();
  }
  {
    // what a run does after its frame is cut, once: the frame is there, so the append has its answer; the host is told; and the message is given, though nobody has said that there is something to do
    const f = new Folder(binding), a = asks();
    let armed = false, cut = false;
    const { h, notices, over } = start(H, f, { ...a, logs: { orders: { ...a.logs!.orders, lag: 4000 } } }, { own: true, as: (s) => butFor(s, {
      change: (g, T) => { const r = s.change(g, T); if (armed && r === "ok") { armed = false; cut = true; } return r; },
      log: (name) => { if (cut) { cut = false; throw new Error("no room for this call"); } return s.log(name); },
    }) });
    new Worker(h, "pass", f.gen, (m) => ({ sends: [["out", m.values[0] as string]] }));
    await new Promise((ok) => setTimeout(ok, 30));
    armed = true;
    const e = await caught(() => h.logs.orders!.append("Entry", "#k0", { b: "#0" }));
    if (e || armed || cut) return `an append whose frame is on record: ${codeOf(e)}, ${J([armed, cut])}`;
    await until("a message whose frame was cut short", () => sent(f).length === 1);
    if (over.length || named(notices, "log_turn").length !== 1 || !named(notices, "log_turn")[0]!.includes("no room for this call")) return `after a frame that was cut short the host is told ${J(notices)}, ${J(over)}`;
    h.close();
  }
  {
    // a step that throws twice within a minute, and later twice again: each time it is told, and the turns go on
    const f = new Folder(binding), { h, notices, over } = start(H, f, asks());
    let errors = 0;
    new Worker(h, "pass", f.gen, (m) => (errors-- > 0 ? "error" : { sends: [["out", m.values[0] as string]] }));
    for (const n of [1, 2, 3]) {
      errors = 2;
      await h.logs.orders!.append("Entry", "#k0", { b: `#${n}` });
      // (a step that threw is made again after its wait)
      await until(`the message ${n} after two errors`, () => { f.now += 5; return over.length > 0 || sent(f).length === n; });
      if (over.length || named(notices, "log_turn").length !== 2 * n) return `two errors, a minute after the last ones: ${J(over)}, ${J(notices)}`;
      f.now += MIN;
    }
    h.close();
  }
  {
    // an error of each turn ends the run, and the next one goes on
    const f = new Folder(binding), { h, notices, over } = start(H, f, asks(), { own: true });
    new Worker(h, "pass", f.gen, () => "error");
    await h.logs.orders!.append("Entry", "#k0", { b: "#0" });
    await until("the end of a run with an error", () => over.length > 0);
    const e = await caught(() => h.logs.orders!.read());
    if (over[0]!.why !== "failed" || !/the store is broken/.test(String(over[0]!.error)) || !/not served any more: an error ended it/.test(e?.message ?? "")|| named(notices, "log_turn").length !== 2) return `an error of each turn: ${J(over)}, ${J(notices)}, and then ${codeOf(e)}`;
    const next = start(H, f, asks(), { own: true });
    new Worker(next.h, "pass", f.gen, (m) => ({ sends: [["out", m.values[0] as string]] }));
    await until("the message after the error", () => sent(f).length === 1);
    // a later run has the folder
    f.begin([]);
    const lost = await caught(() => next.h.logs.orders!.append("Entry", "#k", { b: "#1" })), then = await caught(() => next.h.logs.orders!.append("Entry", "#k", { b: "#1" }));
    if (!/whether the message is there is not known: another run has the folder now/.test(lost?.message ?? "") || !/not served any more: another run has the folder now/.test(then?.message ?? "") || J(next.over) !== J([{ why: "fenced" }])) return `a later run has the folder: ${codeOf(lost)}; ${codeOf(then)}; ${J(next.over)}`;
    next.h.close();
  }
  // killed at a commit by chance, again and again: each message is in the next log once, in the order of its key
  const pick = numbers(17);
  let kills = 0;
  for (let run = 0; run < 30; run++) {
    const f = new Folder(binding);
    for (let n = 0, going = true; going; ) {
      const e = await caught(async () => {
        const { h, over, store } = start(H, f, asks(), { kill: n < 12 ? 2 + pick(14) : Infinity }), nack = numbers(run * 31 + f.gen);
        void store;
        try {
          new Worker(h, "pass", f.gen, (m) => (nack(5) ? { sends: [["out", m.values[0] as string]] } : "nack"));
          const end = (): void => { if (over.length) throw (over[0] as { error: unknown }).error; };
          // (an append that was answered is counted at once: a run that is killed in a later turn has it)
          while (n < 12) { await h.logs.orders!.append("Entry", `#k${n % 3}`, { b: `#${n}` }); n++; end(); if (pick(2)) { await new Promise((ok) => setImmediate(ok)); end(); } }
          for (let i = 0; i < 200 && sent(f).length < 12; i++) { f.now += 20; drain(h); end(); }
          h.close();
          going = false;
        } finally { await caught(() => { h.close(); }); }
      });
      if (e && !(e instanceof Killed)) return `run ${run}: ${String((e as unknown as Error).stack)}`;
      if (e) kills++;
    }
    const bad = inOrder(f, 12);
    if (bad) return `run ${run}, killed at commits by chance: ${bad}`;
  }
  return kills > 30 ? null : `only ${kills} kills`;
}

// ---------------------------------------------------------------- the clock

async function clock(H: Hosting): Promise<string | null> {
  const of = (age?: number): Asks => ({ create, components: { shop: A("orders"), mail: T("orders") }, logs: { orders: age === undefined ? {} : { age } } }), put = (h: Host) => h.logs.orders!.append("Entry", "#k", { b: "#" });
  // behind at a start
  for (const [back, n] of [[MIN, 0], [3 * HOUR, 1]] as const) {
    const f = new Folder(binding), one = start(H, f, of());
    await put(one.h); one.h.close();
    f.now -= back;
    const two = start(H, f, of()), is = named(two.notices, "log_clock"), r = await put(two.h);
    if (is.length !== n || (n && !is[0]!.includes("is 3 hours behind the last time that is on record"))) return `a clock that is ${back} ms behind: ${J(is)}`;
    if (r.outcome !== "appended" || entries(f.log("orders"))[1]!.time < entries(f.log("orders"))[0]!.time) return "the time of a log goes back";
    two.h.close();
  }
  // the process stood still: a closing
  const f = new Folder(binding), one = start(H, f, of(HOUR));
  await put(one.h);
  f.now += 10 * HOUR;
  drain(one.h);
  const still = named(one.notices, "log_clock");
  if (still.length !== 1 || !/this process stood still for 10 hours\. .* up to 15 minutes more, and then it leaves$/.test(still[0]!) || entries(f.log("orders")).length !== 1) return `a process that stood still: ${J(still)}, and ${entries(f.log("orders")).length} messages`;
  one.h.close();
  // the clock of the machine goes ahead. Set right again, and with a new start: that alone does not help, since no time of the store goes back; a start without the age does
  const now = Date.now;
  let ahead = 0;
  Date.now = () => now() + ahead;
  try {
    for (const age of [HOUR, undefined]) {
      ahead = 0;
      const g = new Folder(binding), run = start(H, g, of(HOUR), { own: true });
      await put(run.h);
      ahead = 10 * HOUR;
      drain(run.h);
      const is = named(run.notices, "log_clock");
      if (is.length !== 1 || !/the clock of this machine went 10 hours ahead/.test(is[0]!) || !/without an age/.test(is[0]!)) return `a clock that goes ahead: ${J(is)}`;
      if (entries(g.log("orders")).length !== 1) return "the clock goes ahead, and a message leaves before the host can act";
      run.h.close();
      ahead = 0;
      g.now = now();
      const next = start(H, g, of(age));
      passes(g, next.h, 20 * MIN);
      const left = entries(g.log("orders")).length;
      if (left !== (age === undefined ? 1 : 0)) return `the clock was set right, and the next start has ${age === undefined ? "no age" : "the same age"}: ${left} messages are there after 20 minutes`;
      next.h.close();
    }
  } finally { Date.now = now; }
  return null;
}

// ---------------------------------------------------------------- the gates, and the mutations

const GATES: Record<string, (H: Hosting) => Promise<string | null>> = { start: starts, outside, room, waits, left, lag, remove: removes, turns, clock };
/** `reader`: the text is one of reader.ts, which the host runs on */
interface Mutation { name: string; gate: string; what: string; from: string; to: string; reader?: true }
const MUTATIONS: Mutation[] = [
  { name: "start-clock", gate: "start", what: "a start that changes nothing does not put the clock on record", from: "if (!plan.frames.length && names().length) this.frame(now);", to: "" },
  { name: "start-closing", gate: "start", what: "the binding does not know of the time in which the store was closed", from: "closings: clock ? opened(closings, clock, now) : []", to: "closings" },
  { name: "start-untold", gate: "start", what: "what a start made is not told", from: "for (const text of plan.notices) this.tell(text);", to: "" },
  { name: "start-one-frame", gate: "start", what: "the changes of a start are of its first log alone", from: "for (const f of plan.frames) this.frame(", to: "for (const f of plan.frames.slice(0, 1)) this.frame(" },
  { name: "start-beat", gate: "start", what: "the clock is on record for a minute, whatever ages there are", from: "next: now + beat(ages)", to: "next: now + 2 * MINUTE" },
  { name: "start-unchecked", gate: "start", what: "an opening asks no log what its check finds", from: "const doubted = doubts(this.store);", to: "const doubted = this.store.doubted?.() ?? [];" },
  { name: "start-unchecked-run", gate: "start", what: "the host and its run take the word of the store for it, and ask no check", from: "?? found(checkLog(log, store.log(log)))", to: "", reader: true },
  { name: "append-unchecked", gate: "start", what: "an append from outside is computed from a log that no check has passed", from: "return this.shut.get(log) ?? this.wrong(log); }", to: "return this.shut.get(log); }", reader: true },
  { name: "append-checked-once", gate: "start", what: "a log whose check has found something is used again when it finds nothing", from: "if (why !== undefined) this.shut.set(log, why); return why; }", to: "return why; }", reader: true },
  { name: "start-full-clock", gate: "start", what: "a start that has nothing to change is refused on a full disk", from: "    if (r === \"full\" && name === undefined) return;\n", to: "" },
  { name: "start-full", gate: "start", what: "a full disk at a start is another run", from: "if (r === \"full\") throw refused(", to: "if (false) throw refused(" },
  { name: "place-life", gate: "outside", what: "a place of another life of the log is read", from: "if (id !== log.id) throw no(", to: "if (false) throw no(" },
  { name: "place-form", gate: "outside", what: "a place with a zero in front is one", from: "(0|[1-9][0-9]{0,14})$/", to: "([0-9]{1,15})$/" },
  { name: "place-end", gate: "outside", what: "a place after the end is the end", from: "if (\"end\" in r) throw refused(", to: "if (\"end\" in r) return { records: [], next: placeAt(log, end), end: true }; if (false) throw refused(" },
  { name: "read-gone", gate: "outside", what: "a page does not say that messages have left", from: "gone: r.to - begin - records.length", to: "gone: 0" },
  { name: "read-gone-where", gate: "outside", what: "a message does not say that the ones before it have left", from: "...(gone && { gone })", to: "" },
  { name: "read-gone-after", gate: "outside", what: "what has left after the last message is not told", from: "gone: r.to - begin - records.length", to: "gone: records.reduce((n, m) => n + (m.gone ?? 0), 0)" },
  { name: "read-gone-first", gate: "outside", what: "the first message of a page says how many have left since the start of the log", from: "let next = begin;", to: "let next = 0;" },
  { name: "read-start", gate: "outside", what: "a first read says nothing of what has left before its first message", from: "from === undefined ? 0 : ", to: "from === undefined ? log.pieces[0]!.records[Symbol.iterator]().next().value?.at[3] ?? log.pieces[0]!.end : " },
  { name: "read-end-damaged", gate: "start", what: "a place after the end of a damaged log is taken for one of an older copy", from: "throw refused(\"runtime.log_place\", damaged ? ", to: "throw refused(\"runtime.log_place\", false ? " },
  { name: "read-more", gate: "outside", what: "a read says that there is nothing more", from: "next: placeAt(log, r.to), end: r.to === end, gone", to: "next: placeAt(log, r.to), end: true, gone" },
  { name: "read-shut", gate: "start", what: "a log on which nothing is done is read as any other", from: "if (damaged && !anyway) throw", to: "if (damaged && most < 0) throw" },
  { name: "read-shut-untold", gate: "start", what: "a read of what is there says nothing of the damage", from: "records.length, ...damaged };", to: "records.length };" },
  { name: "report-shut", gate: "start", what: "the report says nothing of the damage", from: "...(why !== undefined && { damaged: why }),", to: "" },
  { name: "read-most", gate: "outside", what: "a read of no bytes", from: "if (!(Number.isSafeInteger(most) && most > 0)) throw", to: "if (false) throw" },
  { name: "most-plain", gate: "outside", what: "a text that the caller gave is in an error as it is", from: "throw new TypeError(plain(`read: most is a whole number of bytes above 0, not ${String(most)}`));", to: "throw new TypeError(`read: most is a whole number of bytes above 0, not ${String(most)}`);" },
  { name: "append-any", gate: "outside", what: "what is refused has another code", from: "throw refused(\"runtime.log_record\"", to: "throw refused(\"runtime.log_type\"" },
  { name: "ended-used", gate: "outside", what: "the logs are used after the end", from: "private live(): void { if (this.ended !== undefined) throw", to: "private live(): void { if (false) throw" },
  { name: "full-way", gate: "room", what: "the key in the way is not said", from: "...(way !== undefined && { key: valueOf(way) })", to: "" },
  { name: "full-again", gate: "room", what: "the host is told of each append that is refused", from: "if (its.told !== undefined && lasted < Math.max(MINUTE, 2 * its.told)) return;", to: "" },
  { name: "full-minute", gate: "room", what: "the host is told each minute that there is no room", from: "lasted < Math.max(MINUTE, 2 * its.told)", to: "lasted < its.told + MINUTE" },
  { name: "full-once", gate: "room", what: "a log that has room again is not told of anew", from: "if (!its || (its.free !== undefined && now - its.free >= FREE))", to: "if (!its)" },
  { name: "full-each", gate: "room", what: "each append that finds room ends the want of it", from: "if (none) none.free ??= now;", to: "if (none) this.full.delete(log);" },
  { name: "full-half", gate: "room", what: "half a minute with room ends the want of it", from: "const FREE = MINUTE;", to: "const FREE = MINUTE / 2;" },
  { name: "full-from", gate: "room", what: "a log has room from the last append on that found it, and not from the first", from: "if (none) none.free ??= now;", to: "if (none) none.free = now;" },
  { name: "full-unseen", gate: "room", what: "what the readers have done makes room only when somebody appends", from: "if (!f) its.free ??= now; else if (waits)", to: "if (f && waits)" },
  { name: "full-waits", gate: "room", what: "of a step that waits on the host is not told again", from: "if (!f) its.free ??= now; else if (waits) this.noRoom(f, waits.who);", to: "if (!f) its.free ??= now;" },
  { name: "full-other", gate: "room", what: "it is not said that there was room in between", from: "its.again = true;", to: "" },
  { name: "full-since", gate: "room", what: "how long there was no room is counted from the last time", from: "const lasted = now - its.since;", to: "const lasted = 0 * its.since;" },
  { name: "full-who", gate: "room", what: "a step that waits is taken for an append from outside", from: "who?.startsWith(\"[\")", to: "false" },
  { name: "waits-port", gate: "waits", what: "a step on a message that came by a port is taken for an append from outside", from: "who === undefined ? \"a step", to: "who === \"\" ? \"a step" },
  { name: "waits-last", gate: "waits", what: "of the steps that wait for a log the last one is named", from: "for (const [who, { logs, appends }] of this.waiting)", to: "for (const [who, { logs, appends }] of [...this.waiting].reverse())", reader: true },
  { name: "waits-any", gate: "waits", what: "a step that waits for another log is named", from: "if (logs.includes(log)) return { who, asked", to: "if (logs.length) return { who, asked", reader: true },
  { name: "waits-asked", gate: "waits", what: "what a step asks for in one log is what it asks for in all of them", from: "(a.log === log ? n + a.size : n)", to: "n + a.size", reader: true },
  { name: "waits-place", gate: "waits", what: "a step that waits for a place, and for no log, is named at a log", from: "if (logs.includes(log)) return { who, asked: ", to: "if (logs.includes(log) || !logs.length) return { who, asked: !logs.length ? 300 : ", reader: true },
  { name: "place-untold", gate: "waits", what: "nobody hears of a message that waits for a place", from: "    this.noPlace(now);\n", to: "" },
  { name: "place-lag", gate: "waits", what: "a message that waits for a place is told of after a minute", from: "now - s.since, this.lagOf(log))", to: "now - s.since, MINUTE)" },
  { name: "place-last", gate: "waits", what: "of those that wait for a place the last one is named", from: "d.for === \"place\" && d.since < (by.get(d.places)?.since ?? Infinity)", to: "d.for === \"place\"", reader: true },
  { name: "place-room", gate: "waits", what: "a step that waits for room is told of as one that waits for a place", from: "if (d.for === \"place\" && d.since <", to: "if (d.since <", reader: true },
  { name: "place-forgotten", gate: "waits", what: "a place for which nobody waits any more is not forgotten", from: "if (what.startsWith(\"place \") && !long.has(what.slice(6))) this.told.delete(what);", to: "if (what === \"\") this.told.delete(what);" },
  { name: "place-older", gate: "waits", what: "it is not said that the next place is kept for an older step", from: "{ for: \"place\", ...(older && { older }) }", to: "{ for: \"place\" }", reader: true },
  { name: "place-older-last", gate: "waits", what: "the next place is kept for the last one of the older steps", from: "if (free === undefined && !older) rooms.set(", to: "if (free === undefined) rooms.set(", reader: true },
  { name: "place-older-disk", gate: "waits", what: "one that waits for the disk waits for a log", from: "logs: (older.disk ?? older.from) === undefined ? older.logs : [] }", to: "logs: older.logs }", reader: true },
  { name: "place-older-mark", gate: "waits", what: "the older one is the message, also where that has left", from: "return n && { at: n.at, ...(n.mark && { mark: true }) }; };", to: "return n && { at: n.at }; };", reader: true },
  { name: "full-open", gate: "room", what: "where an older step waits nothing is free", from: "log.limits.room.bytes - log.pieces[0]!.records.bytes : Infinity", to: "0 : Infinity" },
  { name: "report-held", gate: "room", what: "the report does not say who has a message in hand", from: "flatMap(({ h }) => (h ? [h.by] : []))", to: "flatMap(() => [])" },
  { name: "report-stalled", gate: "room", what: "the report has what stands still in every group", from: "all.filter((s) => s.log === log.name && groupName(s.component ?? \"\", s.port) === group);", to: "[...all];" },
  { name: "report-marker", gate: "turns", what: "the report has the marker that does not go on as the message at its place", from: "...(s.mark && { mark: s.mark })", to: "" },
  { name: "report-waits", gate: "room", what: "the report has the steps that wait, but for the first", from: "waits = this.run.delayed();", to: "waits = this.run.delayed().slice(1);" },
  { name: "report-queued", gate: "room", what: "a log does not say who waits to append to it", from: "waits: this.run.queued(log.name)", to: "waits: { count: 0 }" },
  { name: "lost-done", gate: "left", what: "a message that was done counts as lost", from: " && !done(g, e) && r.h", to: " && r.h" },
  { name: "lost-held", gate: "left", what: "a message that is in hand counts as lost", from: " && r.h?.at[3] !== at[3]; }).length;", to: "; }).length;" },
  { name: "lost-acked", gate: "left", what: "a message that the frame itself ends, and lets leave, counts as lost", from: " && !(r.c && !before(r.c, at))", to: "" },
  { name: "lost-unmarked", gate: "left", what: "what leaves and has no marker counts as lost", from: "!!r?.m && !before(r.m, at) && !(r.c", to: "!(r?.c" },
  { name: "lost-last", gate: "left", what: "what left in the last minute is not told at the end", from: "    clearInterval(this.watch);\n    this.flush(true);", to: "    clearInterval(this.watch);" },
  { name: "lost-late", gate: "left", what: "the first message that is lost is told after a minute", from: "if (lost.length) this.flush(false);", to: "" },
  { name: "lost-often", gate: "left", what: "what is told is counted again", from: "Object.assign(its, { n: 0, why: new Set<string>(), told: now });", to: "Object.assign(its, { told: now });" },
  { name: "lag-often", gate: "lag", what: "a group that is behind is told of at each look", from: "if (had !== undefined && is < 2 * had) return false;", to: "" },
  { name: "lag-forever", gate: "lag", what: "once told, never again", from: "if (is < limit) { this.told.delete(what); return false; }", to: "if (is < limit) return false;" },
  { name: "lag-room-done", gate: "lag", what: "what is done takes the room of a group", from: "if (!done(g, x)) open += x.size;", to: "open += x.size;" },
  { name: "lag-option", gate: "lag", what: "the lag of the host is not heard", from: "lagOf(this.o.asks.logs?.[name], limits)", to: "lagOf(undefined, limits)" },
  { name: "remove-served", gate: "remove", what: "a component that is served is removed", from: "if (this.bound.has(component)) throw", to: "if (false) throw" },
  { name: "remove-none", gate: "remove", what: "a removal of nobody is done", from: "if (!its.length) throw", to: "if (false) throw" },
  { name: "remove-one", gate: "remove", what: "a group ends in one log", from: "of its.entries()) {", to: "of its.slice(0, 1).entries()) {" },
  { name: "remove-full", gate: "remove", what: "a removal that the disk has no room for is answered as one that is done", from: "if (!ended) throw", to: "if (false) throw" },
  { name: "remove-silent", gate: "remove", what: "it is not said which groups have ended before the disk was full", from: "${n ? `. Ended are", to: "${n < 0 ? `. Ended are" },
  { name: "stop-fenced", gate: "remove", what: "the end of a run that a later one has cut off is one on a full disk", from: "if (this.ended === undefined && clock", to: "if (clock" },
  { name: "stop-before", gate: "remove", what: "the end of a run that the disk had no room for is taken for on record, since that of the run before is", from: " || clock.now < now)) throw", to: ")) throw" },
  { name: "stop-full", gate: "remove", what: "the end of a run that the disk has no room for is answered as one on record", from: "(clock.next !== clock.now || clock.now < now)", to: "clock.next < clock.now" },
  { name: "turn-wake", gate: "turns", what: "nobody says that there is something to do", from: "wake: () => { this.go(0); }", to: "wake: () => { /* nothing */ }" },
  { name: "turn-time", gate: "turns", what: "what has a time is not waited for", from: "else if (r.at !== undefined) this.go(r.at);", to: "" },
  { name: "turn-sooner", gate: "turns", what: "a turn that is due keeps to the time of a later one", from: "(this.turn && this.turn.at <= at)", to: "this.turn" },
  { name: "turn-error", gate: "turns", what: "after each error the turns go on", from: "this.run.ended || cuts.n >= CUTS", to: "this.run.ended" },
  { name: "turn-one-error", gate: "turns", what: "one error of a turn ends the run", from: "this.run.ended || cuts.n >= CUTS", to: "this.run.ended || cuts.n >= 1" },
  { name: "turn-all-errors", gate: "turns", what: "errors that are far apart count together", from: "now - cuts.at < MINUTE ? cuts.n + 1 : 1", to: "cuts.n + 1" },
  { name: "turn-untold", gate: "turns", what: "the end by an error is not told to the host", from: " this.o.over?.({ why: \"failed\", error }); return; }", to: " void error; return; }" },
  { name: "turn-cut-untold", gate: "turns", what: "a turn that is cut is not told to the host", from: "    this.tell(`log_turn: ", to: "    if (!error) this.tell(`log_turn: " },
  { name: "turn-cut-asleep", gate: "turns", what: "after a frame that was cut short nobody looks for what is to be done", from: "  private look(): void {\n    this.go(0);\n", to: "  private look(): void {\n    if (!this.run.time()) this.go(0);\n" },
  { name: "start-damaged", gate: "start", what: "the host is not told of a log that the store doubts", from: "for (const { log, why } of doubted) this.tell(", to: "for (const { log, why } of doubted.slice(0, 0)) this.tell(" },
  { name: "start-damaged-changed", gate: "start", what: "a start changes a log that the store doubts", from: "if (plan.frames.some((f) => f.log === log)) throw", to: "if (!plan.frames) throw" },
  { name: "start-damaged-any", gate: "start", what: "a start that changes another log is refused", from: "if (plan.frames.some((f) => f.log === log)) throw", to: "if (plan.frames.length) throw" },
  { name: "remove-half", gate: "remove", what: "a removal that one log refuses is half made", from: "    this.run.open(its.map(({ log }) => log));\n", to: "" },
  { name: "turn-lost", gate: "turns", what: "a later run is not told to the host", from: " o.over?.({ why: \"fenced\" }); }", to: " }" },
  { name: "append-lost", gate: "turns", what: "an append that a later run cut off is a log without room", from: "if (is !== undefined) throw new Error(", to: "if (false) throw new Error(" },
  { name: "stalled-untold", gate: "turns", what: "a message that does not go on is not told of", from: "stalled: (s) => { this.stalls(s); }", to: "stalled: () => { /* nothing */ }" },
  { name: "stalled-marker", gate: "turns", what: "the marker that does not go on is taken for the message at its place, which is not there", from: "return mark ? `the ${TRUNCATED}", to: "return !at ? `the ${TRUNCATED}" },
  { name: "served-order", gate: "turns", what: "the values of a message are not given", from: "values: fields(port, m.message).map((f) => m.fields[f])", to: "values: []" },
  { name: "clock-behind", gate: "clock", what: "a clock that is behind is not told of", from: "if (least - own > MINUTE) this.tell(", to: "if (false) this.tell(" },
  { name: "clock-any", gate: "clock", what: "a clock that is a little behind is told of", from: "if (least - own > MINUTE) this.tell(", to: "if (least > own) this.tell(" },
  { name: "clock-untold", gate: "clock", what: "a clock that goes ahead is not told of", from: "shut: (s) => { this.shut(s); }", to: "shut: () => { /* nothing */ }" },
  { name: "clock-stood", gate: "clock", what: "a process that stood still is a clock that was set", from: "set = lasted * 2 < gap", to: "set = true" },
];

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "runtime", "log", "host.ts"), text = fs.readFileSync(src, "utf8").replace(/\r\n/g, "\n");
const readerText = fs.readFileSync(path.join(path.dirname(src), "reader.ts"), "utf8").replace(/\r\n/g, "\n");
/** the host with this text, beside the other files of src as they are */
async function mutated(dir: string, name: string, its: string, reader?: string): Promise<Hosting> {
  const write = (as: string, t: string, own?: string): string => {
    const file = path.join(dir, `${as}.mts`);
    fs.writeFileSync(file, t.replace(/from "(\.[^"]+)\.js"/g, (_, p: string) => `from ${JSON.stringify(own !== undefined && p === "./reader" ? own : pathToFileURL(path.resolve(path.dirname(src), `${p}.ts`)).href)}`));
    return pathToFileURL(file).href;
  };
  return await import(write(name, its, reader === undefined ? undefined : write(`${name}-reader`, reader))) as Hosting;
}
const t0 = Date.now();
for (const [name, gate] of Object.entries(GATES)) {
  if (only && name !== only) continue;
  for (const engine of [false, true]) {
    const t = Date.now(), bad = await (engine ? onDisk(() => gate(real)) : gate(real));
    say(!bad, `${name}${engine ? ", on the engine" : ""}${bad ? `: ${bad}` : ""} (${Date.now() - t} ms)`);
  }
}
if (!failures) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-log-host-")), t = Date.now(), mine = MUTATIONS.filter((m) => !only || m.gate === only);
  let found = 0;
  try {
    for (const m of mine) {
      const of = m.reader ? readerText : text, n = of.split(m.from).length - 1;
      if (n !== 1) { say(false, `mutation ${m.name}: the text to replace occurs ${n} times`); continue; }
      const its = of.replace(m.from, () => m.to);
      checkNames(m.name, m.reader ? "reader.ts" : "host.ts", of, its);
      const H = await (m.reader ? mutated(dir, m.name, text, its) : mutated(dir, m.name, its)), by: [string, string][] = [];
      for (const g of FIND ? Object.keys(GATES) : [m.gate]) { try { const bad = await (ENGINE ? onDisk(() => GATES[g]!(H)) : GATES[g]!(H)); if (bad) by.push([g, bad]); } catch (e) { by.push([g, `it throws: ${String(e)}`]); } }
      if (FIND) console.log(`${m.name}: ${by.map(([g, bad]) => `${g} (${bad.slice(0, 140)})`).join("; ") || "NOT FOUND"}`);
      if (by.some(([g]) => g === m.gate)) found++; else say(false, `mutation ${m.name}: the gate ${m.gate} does not find it`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  say(found === mine.length, `${found} of ${mine.length} mutations are found, ${Date.now() - t} ms`);
}
console.log(`${failures ? `${failures} failures` : "all as they should"}, ${Date.now() - t0} ms`);
process.exit(failures ? 1 : 0);
