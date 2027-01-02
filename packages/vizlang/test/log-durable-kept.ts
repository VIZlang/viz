// What a hand-over has to write while the disk is full (test/log-durable.ts; docs/design/durable-proof.md 3.9, docs/design/log-proof.md 6): that the peer has answered, and that a
// copy goes out. Each in a small story, whose host does what the HTTP adapter does: it wakes an instance that is owed 200 ms later, and hands nothing by itself.
import type { Answer, HandOff, Peer } from "../src/runtime/durable/index.js";
import { type DurableKit, DurableWorld } from "./log-durable-world.js";
import { Killed, type Program, type Setting, Wrong } from "./log-reader-world.js";

export interface Kept { name: string; /** it takes some seconds: where mutations are sought, it comes last */ long?: true; run(kit: DurableKit, p: { posts: Program; plain: Program; pair: Program; asks: Program }): void }
const J = JSON.stringify, WAKE = 200, STORE = "7".repeat(32);
export const same = (got: unknown, want: unknown, what: string): void => { if (J(got) !== J(want)) throw new Wrong(`${what}: ${J(got)}, and not ${J(want)}`); };
export const put = (w: DurableWorld, key: string, ...bodies: string[]): void => { for (const b of bodies) w.logs.append("in", [{ log: "in", key: J(`#${key}`), body: ["Entry", `#${b}`] }] as never); };

interface Asked { at: number; x: string; kind: string; ok: boolean }
export class Host {
  /** each commit that a component asked the store for, whether it found room, and when */
  readonly asked: Asked[] = [];
  /** whether the disk has room for it */
  room: (c: { x: string; kind: string }) => boolean = () => true;
  /** what was thrown out of an entry that the host made */
  readonly threw: string[] = [];
  private readonly wakes = new Map<string, { at: number; f: () => void }>();
  constructor(readonly w: DurableWorld) {
    w.away = true;
    let of: string | undefined;
    for (const { store } of w.served) { const commit = store.commit.bind(store); store.commit = (x, v, g, T) => { of = x; try { return commit(x, v, g, T); } finally { of = undefined; } }; }
    w.asks = (f) => { if (of === undefined) return f(); const c = { x: of, kind: w.kinds.get(w.commits - 1)!.kind }, ok = this.room(c); this.asked.push({ at: w.now, ...c, ok }); return ok ? f() : "full"; };
  }
  /** who asked, in order, and of what kind where it is no settlement; with `!`: in vain */
  tries(): string { const all = this.asked.splice(0).map(({ x, kind, ok }) => `${x}${kind === "settlement" ? "" : ` ${kind}`}${ok ? "" : "!"}`); return all.join(", "); }
  /** every hand-over so far, of `x` on the port */
  units(x: string, port = "mail"): HandOff[] { return [...this.w.its.values()].flatMap((i) => i.units.filter((h) => h.entity === x && h.queue.port === port)); }
  unit(x: string, port = "mail"): HandOff { const h = this.units(x, port).at(-1); if (!h) throw new Wrong(`nothing of ${x} was handed over on ${port}`); return h; }
  try<T>(f: () => T): T | undefined { try { return this.w.go(f); } catch (e) { if (e instanceof Killed || e instanceof Wrong) throw e; this.threw.push((e as Error).message); return undefined; } }
  answer(h: HandOff, how: Answer = "taken", from?: Peer): void { this.try(() => { h.done(how, from); }); }
  /** the turns and the wakes of so many ms */
  go(ms = 0): void {
    const { w } = this, to = w.now + ms;
    for (let n = 0; ; n++) {
      if (n > 5_000) throw new Wrong("the turns do not end");
      for (const { dr, owed } of w.its.values()) for (const x of owed) { owed.delete(x); if (!this.wakes.has(x)) this.wakes.set(x, { at: w.now + WAKE, f: () => { dr.wake(x); } }); }
      const due = [...this.wakes].find(([, q]) => q.at <= w.now);
      if (due) { this.wakes.delete(due[0]); this.try(due[1].f); continue; }
      const t = this.try(() => w.logs.turn());
      if (!t || t.did) continue;
      const at = Math.min(t.at ?? Infinity, ...[...this.wakes.values()].map((q) => q.at));
      if (at > to) { w.now = to; return; }
      w.now = Math.max(w.now, at);
    }
  }
  /** the messages of `x` that are in flight, on record */
  open(x: string): number { return this.w.served.reduce((n, s) => n + (s.store.read(x).state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled").length, 0); }
  client(name: string, x: string, port: string, msg: string, values: string[] = [], id = "c1", key?: string): string {
    const o = this.w.client(this.w.served.find((s) => s.name === name)!, x, port, msg, values, { id, ...(key !== undefined && { key }) });
    return o === "room" ? o : o.outcome;
  }
}
export const open = (kit: DurableKit, programs: Program[], o: Setting = {}): { w: DurableWorld; h: Host } => { const w = kit.world!(programs, o).open() as DurableWorld; return { w, h: new Host(w) }; };
/** the peer has answered for each of these, and the disk has no room to say so */
const kept = (kit: DurableKit, programs: Program[], ...xs: string[]): { w: DurableWorld; h: Host } => {
  const its = open(kit, programs), { w, h } = its;
  for (const x of xs) put(w, x, "1");
  h.go(); h.tries(); h.room = () => false;
  for (const x of xs) h.answer(h.unit(x));
  return its;
};

export const stories: Kept[] = [
  { name: "of those whose peer has answered while the disk is full one tries in a second, and no peer has its message again; with room each is settled at once, one after the other, and the next message of its queue goes", run(kit, { posts, plain }) {
    const { w, h } = open(kit, [posts, plain]), from = w.now;
    put(w, "a", "1", "2"); put(w, "b", "1"); put(w, "c", "1"); h.go();
    // (and one of a component that has no log: it is in the same folder, and waits in the same line)
    same(h.client("plain", "p", "adm", "Put", ["#1"]), "received", "a client"); h.go(); h.tries(); h.room = () => false;
    for (const x of ["a", "b", "c"]) h.answer(h.unit(x));
    h.answer(h.unit("p", "fax"));
    same([h.tries(), [...w.its.values()].flatMap((i) => [...i.owed])], ["a!, b!, c!, p!", ["a", "b", "c", "p"]], "each tries as its answer comes, and is owed");
    h.go(10_500);
    same([h.asked.map((t) => t.at - from), h.tries()], [Array.from({ length: 10 }, (_, n) => 1_000 * (n + 1)), Array(10).fill("a!").join(", ")], "no room: who tried, and when");
    same([h.units("a").length, h.units("b").length, h.units("c").length, h.units("p", "fax").length, [...w.its.values()].flatMap((i) => i.unknown).length], [1, 1, 1, 1, 0], "what the peers had, and what the runtime did not know");
    h.room = () => true; h.go(500);
    same([h.asked.map((t) => t.at - from), h.tries()], [[11_000, 11_000, 11_000, 11_000], "a, b, c, p"], "with room");
    same([h.units("a").map((u) => u.messages.map((m) => m.values)), h.units("b").length, h.open("a"), h.open("b"), h.open("c"), h.open("p")], [[[["#1"]], [["#2"]]], 1, 1, 0, 0, 1], "the peers, and what is in flight");
    h.answer(h.unit("a")); h.answer(h.unit("p", "adm")); h.go(5_000);
    same([h.tries(), h.open("a"), h.open("p"), h.threw], ["a, p", 0, 0, []], "and then nobody waits");
    w.away = false; w.end();
  } },
  { name: "an answer that waits for the disk and a step that does are in one line: the smallest first, and then the oldest", run(kit, { posts }) {
    const big = "x".repeat(12_000), { w, h } = open(kit, [posts], { limits: { in: { largest: 20_000 } } });
    put(w, "a", "1"); put(w, "b", "1"); h.go(); h.tries(); h.room = () => false;
    put(w, "m", big); h.go(); h.answer(h.unit("a")); put(w, "n", "1"); h.go(); h.answer(h.unit("b"));
    same(h.tries(), "m log!, a!, b!", "a step that is large, one that came behind it, which is not tried, and two answers");
    h.go(3_000); same(h.tries(), "a!, m log!, a!, m log!, a!, m log!", "no room");
    h.room = ({ x }) => x !== "m"; h.go(1_000); same(h.tries(), "a, n log, b, m log!", "room for what is small");
    h.room = () => true; h.go(1_000); same(h.tries(), "m log", "and for all");
  } },
  { name: "every answer that settles a message is kept, and told as what it is; one that settles nothing has nothing to write", run(kit, { posts }) {
    for (const [how, told] of [["taken", []], ["absent", []], ["lost", ["its unit"]], ["kept", ["its unit"]]] as const) {
      const { w, h } = open(kit, [posts]);
      w.breaches = []; put(w, "a", "1"); h.go(); h.tries(); h.room = () => false; h.answer(h.unit("a"), how); h.go(2_500);
      same([h.tries(), w.notices, w.breaches, h.open("a")], ["a!, a!, a!", [], [], 1], `${how}: without room`);
      h.room = () => true; h.go(1_000);
      same([h.tries(), w.notices.map((n) => n.split(": ")[1]!.slice(0, 8)), h.open("a"), h.units("a").length, w.its.get("posts")!.unknown.length], ["a", told, 0, 1, 0], `${how}: with room`);
      // (the port has no `loss`, so the first message that is lost is a breach)
      same(w.breaches.map((b) => b.split(": ")[1]), told.map(() => "message_lost"), `${how}: what is past the budget`);
    }
    for (const how of ["unknown", "unsent", "deferred"] as const) {
      const { w, h } = open(kit, [posts]);
      put(w, "a", "1"); h.go(); h.tries(); h.room = () => false; h.answer(h.unit("a"), how); put(w, "b", "1"); h.go();
      same([h.tries(), h.open("a")], ["b log!", 1], `${how}: nobody waits before the next step`);
    }
  } },
  { name: "a step that the instance takes meanwhile tries its answer at once, and one that is refused does not", run(kit, { posts }) {
    const { h } = kept(kit, [posts], "a", "b"); h.go(1_500); h.tries();
    same([h.client("posts", "b", "adm", "Put", ["#1"], "c1"), h.tries()], ["room", "b delivery!"], "a step that finds no room");
    h.room = ({ kind }) => kind === "delivery";
    same([h.client("posts", "b", "adm", "Put", ["#1"], "c1"), h.tries(), h.units("b").length], ["received", "b delivery, b!", 1], "one that does, where the answer does not");
    h.go(1_000); same(h.tries(), "a!", "its place is the one that it had");
    h.room = () => true;
    same([h.client("posts", "b", "adm", "Put", ["#2"], "c2"), h.tries(), h.open("b")], ["received", "b delivery, b", 3], "one with room for both");
    h.go(1_000); same([h.tries(), h.units("b").length], ["a", 1], "and it waits no more");
  } },
  { name: "a message that somebody else settles meanwhile waits for the disk no more: its answer is written by nobody, and a step that comes is tried at once. Of a unit that is settled in part the answer is for the rest", run(kit, { posts, plain, pair, asks }) {
    {
      const { w, h } = kept(kit, [posts], "a"); w.breaches = []; h.go(500); h.tries(); h.room = () => true;
      h.try(() => { w.its.get("posts")!.dr.settleUnit("a", { unit: h.unit("a").unit, as: "lost", reason: "seen there", log: () => {} }); });
      same([h.tries(), h.threw, h.open("a")], ["a", [], 0], "the operator"); put(w, "b", "1"); h.go(); same(h.tries(), "b log", "who comes then"); h.go(2_000); same([h.tries(), h.open("b")], ["", 1], "and later");
    }
    {
      const { w, h } = open(kit, [plain, posts]);
      h.client("plain", "a", "adm", "Put", ["#1"]); h.go(); h.answer(h.unit("a", "adm")); h.tries(); h.room = () => false; h.answer(h.unit("a", "fax")); h.go(500); h.tries(); h.room = () => true;
      same([h.client("plain", "a", "fax", "Sent", [], "c2"), h.tries(), h.open("a")], ["received", "a delivery", 0], "the next message of the peer, by whose step it is settled");
      put(w, "b", "1"); h.go(); same(h.tries(), "b log", "who comes then"); h.go(2_000); same(h.tries(), "", "and later");
    }
    {
      const { w, h } = open(kit, [asks]);
      put(w, "a", "1"); h.go(); h.tries(); h.room = () => false; h.answer(h.unit("a", "bank")); h.go(500); h.tries(); h.room = () => true; w.now += 5_000;
      h.try(() => w.timers(w.served[0]!, "a")); same([h.tries(), h.open("a")], ["a timeout", 0], "a timeout of the contract, which ends the conversation");
      put(w, "b", "1"); h.go(); same(h.tries(), "b log", "who comes then"); h.go(2_000); same(h.tries(), "", "and later");
    }
    {
      const { h } = open(kit, [pair, posts]);
      h.client("pair", "a", "adm", "Put", ["#1"]); h.go(); h.answer(h.unit("a", "adm")); h.tries(); h.room = () => false; h.answer(h.unit("a", "fax")); h.go(500); h.tries();
      same([h.unit("a", "fax").messages.length, h.open("a")], [2, 2], "a unit of two messages"); h.room = ({ kind }) => kind === "delivery";
      same([h.client("pair", "a", "fax", "Sent", [], "c2", "#1"), h.tries(), h.open("a")], ["received", "a delivery, a!", 1], "the next message of the peer, which says that it has the first"); h.room = () => true; h.go(1_000);
      same([h.tries(), h.open("a"), h.units("a", "fax").length], ["a", 0, 1], "and its answer, for the second");
    }
  } },
  { name: "each try judges the answer by what is there then: a later one of the same attempt is none, one of a receiver's earlier run, or without its headers on a port that is bound by now, settles nothing, and a run that is over writes nothing", run(kit, { posts, pair }) {
    {
      const { w, h } = kept(kit, [posts], "a"); h.answer(h.unit("a"), "lost"); h.answer(h.unit("a"), "fenced", { store: STORE, generation: 9 }); h.room = () => true; h.go(1_000);
      same([h.tries(), w.notices, h.open("a")], ["a!, a", [], 0], "a later answer");
    }
    {
      const { w, h } = open(kit, [posts]), it = w.its.get("posts")!;
      put(w, "a", "1"); h.go(); same(h.client("posts", "a", "adm", "Put", ["#1"]), "received", "a client"); h.tries(); h.room = () => false;
      h.answer(h.unit("a"), "taken", { store: STORE, generation: 5 }); h.room = () => true; h.answer(h.unit("a", "fax"), "taken", { store: STORE, generation: 7 });
      same(h.tries(), "a!, a", "two messages to one receiver, which has begun anew between the two"); h.go(1_000);
      same([h.tries(), it.unknown.map((u) => u.queue.port), h.units("a").length, h.open("a")], ["", ["mail"], 1, 2], "what its earlier run said is no answer: nothing is written, and the outcome is unknown");
      h.try(() => { it.dr.wake("a"); }); same(h.units("a").length, 2, "so the message is handed over again"); h.answer(h.unit("a"), "taken", { store: STORE, generation: 7 }); same([h.tries(), h.open("a")], ["a", 1], "and settled");
    }
    {
      const { w, h } = open(kit, [pair, posts]), it = w.its.get("pair")!;
      w.binds = true;
      for (const n of [1, 2, 3]) { same(h.client("pair", "a", "adm", "Put", [`#${n}`], `c${n}`), "received", "a client"); h.go(); h.answer(h.unit("a", "adm")); }
      const [one, two, three] = h.units("a", "fax"); h.tries(); h.room = () => false;
      h.answer(one!); h.try(() => { two!.done("lost", undefined, [{ store: STORE, generation: 5 }], false); }); h.room = () => true; h.answer(three!, "taken", { store: STORE, generation: 7 });
      same([h.tries(), h.open("a")], ["a!, a!, a", 4], "three units to one receiver: an answer without headers, one whose earlier try an earlier run turned away, and one that names it"); h.go(3_000);
      same([h.tries(), it.unknown.map((u) => u.queue.conv), h.open("a")], ["", ["#1", "#2"], 4], "the first two say nothing by now");
      same(w.notices.map((n) => / got an answer \(taken\) without verified fencing headers, settled after the port was bound /.test(n)), [true], "what the host was told");
    }
    {
      const { w, h } = kept(kit, [posts], "a"); h.tries(); h.room = () => true;
      if (w.store.fence(++w.g) !== "ok") throw new Wrong("the store is not given to another run");
      h.go(5_000); same([h.tries(), w.told, h.units("a").length, h.open("a")], ["", ["lost"], 1, 1], "another run has the store");
    }
  } },
  { name: "a run that ends while an answer waits loses nothing: the next one hands the message over once more, and where its peer acts on a copy, that is counted first and told", run(kit, { posts }) {
    for (const end of ["stop", "kill"] as const) for (const copies of [false, true]) {
      const { w, h } = kept(kit, [posts], "a"); h.go(1_500);
      if (end === "stop") { for (const { dr } of w.its.values()) dr.stop(); w.logs.stop(); }
      h.room = () => true; w.copies = copies; w.breaches = []; w.open();
      const h2 = new Host(w), what = `${end}, ${copies ? "a peer that acts on copies" : "a peer that does not"}`; h2.go(5_000);
      same([h2.units("a").length, h2.unit("a").again, h2.open("a"), w.breaches.length], [1, true, 1, copies ? 1 : 0], what);
      if (copies && !/ is handed again on 'mail', beyond the port's dup budget /.test(w.breaches[0]!)) throw new Wrong(`what is told: ${w.breaches[0]}`);
      h2.answer(h2.unit("a")); same([h2.open("a"), h2.threw], [0, []], `${what}: and then it is settled`);
    }
  } },
  { name: "what an operator calls for, and a tick, waits in no line: on a full disk the caller is told that nothing was written, and that nobody tries it again; called again with room it is done", run(kit, { posts, asks }) {
    const told = "the disk has no room for a commit on 'a': nothing was written, and nobody tries it again. Make the call again once there is room";
    for (const as of ["taken", "lost"] as const) {
      const { w, h } = open(kit, [posts]); w.breaches = []; const settles = (): void => { h.try(() => { w.its.get("posts")!.dr.settleUnit("a", { unit: h.unit("a").unit, as, reason: "seen there", log: () => {} }); }); };
      put(w, "a", "1"); h.go(); h.tries(); h.room = () => false; settles(); same([h.tries(), h.threw.splice(0), h.open("a"), h.unit("a").live()], ["a!", [told], 1, true], `${as}, with no room: who asked, what the caller is told, what is in flight, and whether its attempt goes on`);
      h.go(3_000); h.room = () => true; h.go(10_000); same([h.tries(), h.open("a"), h.units("a").length], ["", 1, 1], `${as}, and nobody called again`);
      settles(); same([h.tries(), h.threw, h.open("a"), w.breaches.length], ["a", [], 0, as === "lost" ? 1 : 0], `${as}, called again with room`);
    }
    const { w, h } = open(kit, [asks]), ticks = (): void => { h.try(() => { w.its.get("asks")!.dr.tick("a"); }); };
    put(w, "a", "1"); h.go(); h.tries(); h.room = () => false; w.now += 86_400_000;
    ticks(); same([h.tries(), h.threw.splice(0)], ["a observation!", [told]], "a tick, with no room"); h.go(3_000); same(h.tries(), "", "and nobody called again");
    ticks(); same([h.tries(), h.threw], ["a observation!", [told]], "the next tick asks again");
  } },
  { name: "the count of a copy waits in the same line: no wake asks the disk for it, and with room it is counted once, and the message goes once", run(kit, { posts }) {
    const { w, h } = open(kit, [posts]), it = w.its.get("posts")!;
    w.copies = true; w.breaches = []; put(w, "a", "1"); put(w, "b", "1"); h.go(); h.tries(); h.room = () => false;
    for (const x of ["a", "b"]) { h.answer(h.unit(x), "unknown"); h.try(() => { it.dr.wake(x); }); }
    same([h.tries(), h.threw], ["a observation!, b observation!", []], "each is to be handed over again");
    h.go(3_500); same([h.tries(), h.units("a").length, w.breaches], [Array(3).fill("a observation!").join(", "), 1, []], "no room");
    h.room = () => true; h.go(1_000);
    same([h.tries(), h.units("a").length, h.units("b").length, w.breaches.length], ["a observation, b observation", 2, 2, 2], "with room");
    for (const x of ["a", "b"]) h.answer(h.unit(x));
    h.go(3_000); same([h.tries(), h.open("a"), h.open("b"), h.units("a").length], ["a, b", 0, 0, 2], "and it is settled");
    // (a step that is taken writes the count of its instance too, and then that waits no more)
    const counted = (x: string): void => {
      put(w, x, "1"); h.go(); h.answer(h.unit(x), "unknown"); h.tries(); h.room = () => false; h.try(() => { it.dr.wake(x); }); h.go(500); h.room = () => true;
      same([h.client("posts", x, "adm", "Put", ["#1"]), h.tries(), h.units(x).length], ["received", `${x} observation!, ${x} delivery, ${x} observation`, 2], "a step with room");
    };
    counted("c"); h.answer(h.unit("c"), "unknown"); h.go(3_000); same([h.tries(), h.units("c").length], ["", 2], "where its host does not wake it again, nobody hands it over");
    counted("d"); it.unknown.length = 0; h.room = () => { throw new Error("the disk is broken"); }; h.answer(h.unit("d"));
    same([h.threw, it.unknown.map((u) => u.entity), h.tries()], [["the disk is broken"], ["d"], ""], "and an error that is no full disk is one, as its answer comes");
  } },
  { name: "an error of the store that is not a full disk takes its own way, and the next one in the line has its turn at once", run(kit, { posts }) {
    const { w, h } = kept(kit, [posts], "a", "b"), it = w.its.get("posts")!; h.tries();
    h.room = ({ x }) => { if (x === "a") throw new Error("the disk is broken"); return true; };
    h.go(1_000); same([h.tries(), it.unknown.map((u) => u.entity), h.open("b")], ["b", ["a"], 0], "who tried, and of whom it is not known what became");
    same(w.notices.map((n) => n.split(": ").slice(-1)[0]), ["the disk is broken"], "what the host was told");
    h.room = () => true; h.try(() => { it.dr.wake("a"); }); h.answer(h.unit("a")); same([h.units("a").length, h.open("a")], [2, 0], "it is handed over again");
  } },
  { name: "an error of the runtime itself, wherever it cuts an answer that waits for the disk, leaves no message to nobody, and one that was lost is told once if it was counted, and else not", long: true, run(kit, { posts }) {
    class Cut extends RangeError {}
    let armed = false, count = 0, at = Infinity, where = "";
    const undo: (() => void)[] = [];
    for (const [C, name] of [[kit.durable.DurableRuntime, "DurableRuntime"], [kit.runtime.Runtime, "Runtime"], [kit.reader.Logs, "Logs"], [kit.reader.Reader, "Reader"]] as const) {
      const on = C.prototype as unknown as Record<string, unknown>;
      for (const k of Object.getOwnPropertyNames(on)) {
        const d = Object.getOwnPropertyDescriptor(on, k)!, f = d.value as unknown;
        if (k === "constructor" || typeof f !== "function") continue;
        undo.push(() => { Object.defineProperty(on, k, d); });
        on[k] = function (this: unknown, ...a: unknown[]) { if (armed && ++count === at) { where = `${name}.${k}`; throw new Cut("Maximum call stack size exceeded"); } return (f as (...x: unknown[]) => unknown).apply(this, a); };
      }
    }
    /** the error at call `n`, in the try as the answer comes, in the next one, which finds no room either, or in the one that does; and then the host goes on, and has each message that it is asked for handed over again */
    const run = (n: number, which: "first" | "second" | "third", how: "taken" | "lost" = "taken"): number => {
      const { w, h } = open(kit, [posts]), it = w.its.get("posts")!, on = (is: string, f: () => void): void => { if (is !== which) { f(); return; } count = 0; at = n; armed = true; try { f(); } finally { armed = false; } };
      w.breaches = []; put(w, "a", "1"); put(w, "b", "1"); h.go(); h.room = () => false;
      on("first", () => { h.answer(h.unit("a"), how); });
      h.answer(h.unit("b"));
      for (const which of ["second", "third"]) { const to = w.now + 1_000; h.go(999); h.room = () => which === "third"; w.now = to; on(which, () => { h.try(() => w.logs.turn()); }); }
      const calls = count;
      for (let k = 0; k < 4 && h.open("a") + h.open("b"); k++) {
        h.go(5_000);
        for (const u of it.unknown.splice(0)) h.try(() => { it.dr.wake(u.entity); });
        for (const u of [...h.units("a"), ...h.units("b")]) if (u.live()) h.answer(u);
      }
      const had = h.units("a").length, left = h.open("a") + h.open("b");
      if (left || had > 2) throw new Wrong(`cut at call ${n} of the ${which} try, ${where}: ${left} in flight for ever, and the peer had ${had} of one`);
      it.dr.exportTrace();
      const lost = it.lines.filter((l) => (JSON.parse(l) as { losses?: unknown }).losses).length;
      if (lost > 1 || w.breaches.length !== lost || (n === Infinity && lost !== (how === "lost" ? 1 : 0))) throw new Wrong(`cut at call ${n} of the ${which} try, ${where}: ${lost} counted as lost, and the host was told: ${J(w.breaches)}`);
      return calls;
    };
    try {
      for (const [which, how] of [["first", "taken"], ["second", "taken"], ["third", "taken"], ["third", "lost"]] as const) {
        const calls = run(Infinity, which, how);
        if (calls < 60) throw new Wrong(`the ${which} try makes ${calls} calls`);
        for (let n = 1; n <= calls; n++) run(n, which, how);
      }
    } finally { for (const f of undo) f(); }
  } },
];
