// The turns and the clock of the reader of a log (docs/design/log-proof.md, RD1, RD5, RD6, RD7), each in a small story that says what has to come, and when.
import type { Generated, RuntimeOptions } from "../src/runtime/index.js";
import { type Kit, type Program, type Setting, type World, Wrong, worldOf } from "./log-reader-world.js";

/** the programs of the stories: `copy`, `all`, `some` and `sink` of the world; `timed`, whose entries have a window; `late`, the same, with its `Ack` once the window is over */
export interface Programs { copy: Program; all: Program; sink: Program; some: Program; timed: Program; late: Program; /** its contract goes on after the `Ack`: it is not closed */ goesOn: Program; /** one port whose entries have one field: an instant, a date, a value of a timeline */ windows: { instant: Generated; date: Generated; timeline: Generated } }
export interface Story { name: string; /** it is of the reader and the small executor alone */ alone?: true; run(kit: Kit, p: Programs): void }
const same = (got: unknown, want: unknown, what: string): void => { const [a, b] = [JSON.stringify(got), JSON.stringify(want)]; if (a !== b) throw new Wrong(`${what}: ${a}, and not ${b}`); };
const HOUR = 3_600_000, MINUTE = 60_000;

const put = (w: World, log: string, key: string, body: string, ...more: unknown[]): boolean => w.logs.append(log, [{ log, key: JSON.stringify(`#${key}`), body: ["Entry", `#${body}`, ...more] }] as never) !== "full";
/** turns until nobody has anything to do now: the clock stands still */
const turns = (w: World, most = 10_000): void => { for (let n = 0; w.logs.turn().did; n++) if (w.mail(), n > most) throw new Wrong("the turns do not end"); };
/** the same, and the clock goes on, until `to` */
const until = (w: World, to: number): void => { for (let n = 0; ; n++) { const t = w.logs.turn(); if (n > 10_000) throw new Wrong("the turns do not end"); w.mail(); if (t.did) continue; const at = t.at === undefined ? Infinity : t.at - ahead(w); if (at > to) { w.now = to; return; } w.now = Math.max(at, w.now + 1); } };
/** how far the time of the store is ahead of the clock of the world: where the clock of the host was put on */
const ahead = (w: World): number => w.logs.time() - w.now;
const open = (kit: Kit, programs: Program[], o: Setting = {}): World => worldOf(kit, programs, o).open();
const count = (w: World): number => w.store.log("in")!.pieces[0]!.records.count;
/** What the disk has room for: everything; what the store keeps some for, and that is each frame that brings no body; of those the ones that change a log, and no clock alone; nothing */
type Disk = "room" | "small" | "removal" | "nothing";
/** the store on a disk that is as `is` says, for what is no step */
function disk(w: World, is: () => Disk): void {
  const change = w.store.change.bind(w.store);
  w.store.change = (g, T) => { const d = is(), body = T.log?.changes.some((c) => c.do === "append" || c.do === "keep"); return d === "room" || (d !== "nothing" && !body && (d === "small" || T.log)) ? change(g, T) : "full"; };
}

/** What the steps of the first component that is served ask of the disk: each try, with its time, and whether it found room. `room` says so, of the instance and of how many bytes its commit writes; what is no step finds room always */
function tries(w: World, room: (x: string, bytes: number) => boolean): { at: number; x: string; ok: boolean; bytes: number }[] {
  const { store } = w.served[0]!, commit = store.commit.bind(store), all: ReturnType<typeof tries> = [];
  let now: { x: string; bytes: number } | undefined;
  store.commit = (x, v, g, T) => { now = { x, bytes: JSON.stringify(T).length }; try { return commit(x, v, g, T); } finally { now = undefined; } };
  w.asks = (f) => { if (!now) return f(); const ok = room(now.x, now.bytes); all.push({ at: w.now, ...now, ok }); return ok ? f() : "full"; };
  return all;
}
/** who tried, in the order of the tries; with `!`: in vain */
const who = (of: ReturnType<typeof tries>): string => of.map(({ x, ok }) => `${x}${ok ? "" : "!"}`).join(" ");

export const stories: Story[] = [
  { name: "RD5: each key has its turn after the others, whatever is in the log before it", run(kit, { copy }) {
    const w = open(kit, [copy]);
    for (let n = 0; n < 5; n++) put(w, "in", "a", `${n}`);
    for (const k of ["b", "c", "d"]) put(w, "in", k, "0");
    turns(w);
    same(w.order.map((t) => t.split(" ")[2]), ["a", "b", "c", "d", "a", "a", "a", "a"], "the keys, in the order of their turns");
  } },
  { name: "RD5: a message that is refused again and again keeps nobody from going on, and the host hears of it", run(kit, { copy }) {
    const w = open(kit, [copy], { again: 2_000, stall: { times: 3, ms: MINUTE } });
    w.always.add("#bad");
    put(w, "in", "a", "bad"); put(w, "in", "a", "1");
    for (let n = 0; n < 4; n++) put(w, "in", "b", `${n}`);
    turns(w);
    same(w.order, ["copy jobs a 0", "copy jobs b 2", "copy jobs b 3", "copy jobs b 4", "copy jobs b 5"], "the hand-overs");
    const from = w.now;
    until(w, from + 9_999);
    same(w.order.slice(5), ["copy jobs a 0 again", "copy jobs a 0 again", "copy jobs a 0 again", "copy jobs a 0 again"], "one in each 2 s");
    same(w.told, ["stalled jobs \"#a\" 0 again 3"], "what the host was told: once");
    w.always.clear(); until(w, from + 20_000);
    same(w.order.slice(9), ["copy jobs a 0 again", "copy jobs a 1"], "then it goes on, in the order of the key");
    w.end();
  } },
  { name: "RD1: the keys that find no place wait in their order, and one that comes later waits behind them", run(kit, { all }) {
    const w = open(kit, [all]), s = w.served[0]!;
    for (const k of ["a", "b", "c", "d", "e"]) put(w, "in", k, "w");
    turns(w);
    same(w.order.map((t) => t.split(" ")[2]), ["a", "b"], "the two that have a place");
    put(w, "in", "f", "1"); turns(w);
    same(w.order.length, 2, "a key that comes later gets no place before them");
    w.client(s, w.one, "adm", "Go", []); turns(w);
    same(w.order.slice(2).map((t) => t.split(" ")[2]), ["c", "d"], "the next two");
    put(w, "in", "g", "1"); // (its turn is before that of those that wait, and there is a place by then)
    w.client(s, w.one, "adm", "Go", []); turns(w);
    same(w.order.slice(4).map((t) => t.split(" ")[2]), ["e", "f", "g"], "and the others, the last one behind them");
    w.client(s, w.one, "adm", "Go", []); turns(w); w.end();
  } },
  { name: "RD1: a value that is in no window yet waits for it, and one whose window is over becomes a marker", run(kit, { timed }) {
    const w = open(kit, [timed]), from = w.now;
    put(w, "in", "a", "1", from + 30 * MINUTE); put(w, "in", "a", "2", from + 3 * HOUR); put(w, "in", "a", "3", from + 3 * HOUR); put(w, "in", "b", "4", from - 1); put(w, "in", "b", "5", from + HOUR);
    turns(w);
    same(w.order, ["timed jobs a 0", "timed jobs b 3 gap", "timed jobs b 4"], "what is given at once");
    until(w, from + 2 * HOUR - 1);
    same(w.order.length, 3, "nothing more a moment before the window of the next one");
    until(w, from + 2 * HOUR);
    same(w.order.slice(3), ["timed jobs a 1", "timed jobs a 2"], "and then the two whose window it is");
    w.end();
  } },
  { name: "RD5: the marker that stands for a message does not wait for the window of it, and what is behind it goes on", run(kit, { timed }) {
    const w = open(kit, [timed], { limits: { in: { age: HOUR } }, stall: { times: 3, ms: MINUTE } }), from = w.now;
    put(w, "in", "a", "1", from + 10 * HOUR); until(w, from + HOUR - 1); put(w, "in", "a", "2", from + 90 * MINUTE); turns(w);
    same([w.order, w.told, w.logs.stalled().length], [[], ["stalled jobs \"#a\" 0 window 1"], 1], "while the first one waits");
    w.now = from + HOUR;
    for (let n = 0; w.store.log("in")!.pieces[0]!.records.get(0); n++) { w.logs.turn(); if (n > 100) throw new Wrong("it does not leave"); }
    same(w.logs.stalled(), [], "what stands still when it has left by age");
    turns(w); same(w.order, ["timed jobs a 0 gap", "timed jobs a 1"], "what is given then, at once"); w.end();
  } },
  { name: "RD5: a marker that was refused, and has gone on since, is another one: it is given at once", run(kit, { timed }) {
    const w = open(kit, [timed], { limits: { in: { age: HOUR } }, again: 10 * HOUR }), from = w.now, c = w.served[0]!.r.c as { step: (...a: never[]) => unknown }, { step } = c;
    put(w, "in", "a", "1", from + 20 * HOUR); until(w, from + 30 * MINUTE); put(w, "in", "a", "2", from + 20 * HOUR);
    let n = 0;
    until(w, from + HOUR - 1); c.step = (...a) => (n++ ? step(...a) : "refused"); until(w, from + 90 * MINUTE - 1);
    same([n, w.order, count(w)], [1, [], 1], "the first marker");
    until(w, from + 90 * MINUTE); same(w.order, ["timed jobs a 1 gap"], "the second one"); w.end();
  } },
  { name: "R3: while the component has a message nobody gives it again, also past the end of its window, so its `Ack` is the last word; and a hand-over that was refused leaves on record what was there", run(kit, { late, copy }) {
    const w = open(kit, [late]), from = w.now, s = w.served[0]!;
    put(w, "in", "a", "1", from + 30 * MINUTE); put(w, "in", "a", "2", from + 3 * HOUR);
    until(w, from + 2 * HOUR - 1);
    same([w.order, w.told], [["late jobs a 0"], []], "a message that the component works on for longer than its window");
    w.now = from + 2 * HOUR; same(w.timers(s, "a"), true, "the timer that sends the `Ack`"); turns(w);
    same(w.order, ["late jobs a 0", "late jobs a 1"], "and the next one, after the `Ack` of the first");
    w.now += 2 * HOUR; w.timers(s, "a"); turns(w); w.end();
    // (the first answer is a `Nack`; at the second hand-over a function of the host throws)
    const v = open(kit, [copy]), row = (): string => JSON.stringify(v.store.log("in")!.groups[0]!.rows.get(JSON.stringify("#a"))), host = v as unknown as { answer(name: "pay" | "slow", b: string): boolean }, answer = host.answer.bind(v);
    let asked = 0;
    put(v, "in", "a", "n"); turns(v);
    const was = row();
    host.answer = () => { asked++; throw new Error("the bank is closed"); };
    v.now += 2_000;
    try { turns(v); } catch (e) { same((e as Error).message, "the bank is closed", "what cuts the turn"); }
    same([asked, row(), v.order], [1, was, ["copy jobs a 0"]], "a hand-over of which nothing is kept");
    host.answer = answer;
    v.now += 2_000; turns(v);
    same(v.order, ["copy jobs a 0", "copy jobs a 0 again"], "it comes again after it"); v.end();
  } },
  { name: "RD6: a step without room is made when there is some, the one that has waited longest first, at every log that it needs", run(kit, { copy }) {
    const w = open(kit, [copy], { limits: { out: { largest: 300, room: { bytes: 600, policy: "refuse" } }, tries: { largest: 300, room: { bytes: 600, policy: "refuse" } } } });
    // (a group at each of the two holds what is there)
    w.holds("out", "h1"); w.holds("tries", "h2");
    put(w, "out", "z", "0"); put(w, "out", "z", "1"); put(w, "tries", "z", "0"); put(w, "tries", "z", "1");
    put(w, "in", "a", "1"); put(w, "in", "b", "n1"); put(w, "in", "c", "2"); put(w, "in", "d", "n2");
    turns(w);
    same(w.order, [], "nothing is made");
    w.frees("out", "h1", 1); turns(w);
    same(w.order, ["copy jobs a 0"], "room for one at the one log: the oldest that waits there, and no other");
    w.frees("tries", "h2", 2); turns(w);
    same(w.order.slice(1), ["copy jobs b 1", "copy jobs d 3"], "room for two at the other one: both that wait there, in their order");
    w.frees("out", "h1", 2); turns(w);
    same(w.order.slice(3), ["copy jobs c 2"], "and the last one");
  } },
  { name: "RD6: a small step does not pass a large one that waits for the same log", run(kit, { copy }) {
    const w = open(kit, [copy], { limits: { out: { largest: 300, room: { bytes: 600, policy: "refuse" } } } }), s = w.served[0]!;
    w.holds("out", "h1"); put(w, "in", "a", "w"); turns(w);
    put(w, "out", "z", "0"); put(w, "out", "z", "1");
    w.now += 5_000; w.timers(s, "a"); // (two records)
    put(w, "in", "b", "1"); turns(w);
    same(w.order, ["copy jobs a 0"], "both wait");
    w.frees("out", "h1", 1); turns(w);
    same([w.order.length, w.ever.get("out")!.length], [1, 2], "room for the small one: nothing is made");
    w.frees("out", "h1", 1); turns(w);
    same([w.order.length, w.ever.get("out")!.length], [1, 4], "room for the large one, and no more");
    w.frees("out", "h1", 1); turns(w);
    same(w.order.slice(1), ["copy jobs b 1"], "and then the small one");
  } },
  { name: "RD6, O5: a key whose step waits for room keeps nobody from going on who needs none, and one that would keep the place that it will need goes behind it", run(kit, { some }) {
    const w = open(kit, [some], { limits: { out: { largest: 300, room: { bytes: 600, policy: "refuse" } } } }), s = w.served[0]!, given = (): string => w.order.splice(0).map((t) => t.split(" ")[2]).join(" ");
    w.holds("out", "h1"); put(w, "out", "z", "0"); put(w, "out", "z", "1");
    put(w, "in", "a", "1"); put(w, "in", "b", "n1"); put(w, "in", "b", "n2"); put(w, "in", "c", "w1"); put(w, "in", "d", "w2"); put(w, "in", "e", "n3"); put(w, "in", "f", "2"); put(w, "in", "g", "n4"); turns(w);
    same(given(), "b c e g b", "`a` and `f` wait for room, and `d` for a place beside the one that `c` has and the one that `a` will need");
    same((w.client(s, w.one, "adm", "Go", []) as { outcome: string }).outcome, "received", "the client ends `c`"); turns(w);
    same(given(), "d", "there is a place beside that of `a`");
    put(w, "in", "h", "wn3"); put(w, "in", "i", "n5"); turns(w);
    same([given(), put(w, "tries", "z", "0")], ["i", true], "`h` waits as `d` did, and for no log: the one that it appends to has room, also for others");
    w.frees("out", "h1", 1); turns(w);
    same(given(), "a", "room for one: the oldest. `f` needs the place that is left");
    w.frees("out", "h1", 1); turns(w);
    same(given(), "f h", "room for the next one, and then there is a place to keep");
    w.client(s, w.one, "adm", "Go", []); turns(w); w.end();
  } },
  { name: "RD5: a marker waits neither for the room that the step on its message needed, nor for a place to keep", run(kit, { some }) {
    const w = open(kit, [some], { limits: { in: { age: HOUR }, out: { largest: 300, room: { bytes: 600, policy: "refuse" } } } }), from = w.now;
    w.holds("out", "h1"); put(w, "out", "z", "0"); put(w, "out", "z", "1");
    put(w, "in", "a", "1"); put(w, "in", "b", "w1"); put(w, "in", "c", "w2"); put(w, "in", "c", "n1"); until(w, from + HOUR - 1);
    same(w.order, ["some jobs b 1"], "`a` waits for room, and `c` for a place"); until(w, from + HOUR);
    same(w.order.slice(1).sort(), ["some jobs a 0 gap", "some jobs c 3 gap"], "what is given when they have left by age");
    w.client(w.served[0]!, w.one, "adm", "Go", []); turns(w); w.end();
  } },
  { name: "a report: what waits, for what, and since when, as what it is now", run(kit, { some, copy }) {
    const w = open(kit, [some], { limits: { in: { age: HOUR }, out: { largest: 300, room: { bytes: 600, policy: "refuse" } } } }), from = w.now, all = (): unknown[] => w.logs.delayed().map((d) => [d.key, d.at[3], d.for, d.since - from, ...(d.mark ? ["gap"] : []), ...(d.older ? [`for ${d.older.at[3]}, at ${d.older.logs.join()}`] : [])]), go = (): void => { w.client(w.served[0]!, w.one, "adm", "Go", []); turns(w); };
    w.holds("out", "h1"); put(w, "out", "z", "0"); put(w, "out", "z", "1");
    put(w, "in", "a", "w1"); put(w, "in", "b", "w2"); until(w, from + 1); same(all(), [], "two have the two places, and nothing waits");
    put(w, "in", "c", "1"); until(w, from + 2); put(w, "in", "d", "w3"); until(w, from + 3); put(w, "in", "e", "w4"); until(w, from + 4);
    same([all(), w.logs.queued("out")], [[['"#c"', 2, "place", 1], ['"#d"', 3, "place", 2], ['"#e"', 4, "place", 3]], { count: 0 }], "no place is free");
    go(); put(w, "in", "f", "1"); until(w, from + 5);
    same([all(), w.logs.queued("out"), w.logs.queued("in")], [[['"#c"', 2, "room", 1], ['"#e"', 4, "place", 3, "for 2, at out"], ['"#f"', 5, "room", 4]], { count: 2, since: from + 1 }, { count: 0 }], "both places are free again: `d` has one, and the other is for `c` when it has room. Each waits since it first had to");
    until(w, from + HOUR + 10);
    same([w.order.slice(3), all()], [["some jobs c 2 gap", "some jobs e 4"], [['"#f"', 5, "place", 4, "gap"]]], "`c` has left by age, so it needs no place for long, and `e` has it; then `f` has left: its marker needs no room, and waits for a place");
    put(w, "in", "g", "1"); until(w, from + 2 * HOUR + 20);
    same(all(), [['"#f"', 5, "place", 4, "gap"], ['"#g"', 6, "place", HOUR + 10, "gap"]], "and one that left while it waited for a place waits since then");
    go(); w.end();
    const two = open(kit, [some, copy], { limits: { out: { largest: 300, room: { bytes: 600, policy: "refuse" } } } }), t = two.now;
    two.holds("out", "h1"); put(two, "out", "z", "0"); put(two, "out", "z", "1");
    ["w1", "w2", "1", "2"].forEach((body, n) => { put(two, "in", "abcd"[n]!, body); until(two, t + n + 1); });
    same(two.logs.delayed().map((d) => [d.key, d.for, d.since - t]), [['"#c"', "room", 2], ['"#c"', "place", 2], ['"#d"', "room", 3], ['"#d"', "place", 3]], "of two that read the log, the one that has waited longest is first");
    // a step that is made waits no more, also where it ends with a Nack: it notes that in the one log, comes again, and then finds no room in the other one
    const three = open(kit, [copy], { again: 2_000, limits: { out: { largest: 300, room: { bytes: 600, policy: "refuse" } }, tries: { largest: 300, room: { bytes: 600, policy: "refuse" } } } }), u = three.now, waits = (): unknown[] => three.logs.delayed().map((d) => [d.key, d.for, d.since - u]);
    for (const log of ["out", "tries"]) { three.holds(log, "h1"); put(three, log, "z", "0"); put(three, log, "z", "1"); }
    put(three, "in", "a", "n"); until(three, u + 1_000); same([waits(), three.logs.queued("tries")], [[['"#a"', "room", 0]], { count: 1, since: u }], "its Nack needs room");
    three.frees("tries", "h1", 1); until(three, u + 1_500); same([three.order, waits()], [["copy jobs a 0"], []], "it has some");
    until(three, u + 5_000); same(waits(), [['"#a"', "room", 3_000]], "it came again, and waits since then");
  } },
  { name: "RD6: a client gets no place before a step that waits, is told so, and has none itself", run(kit, { copy }) {
    const w = open(kit, [copy], { limits: { out: { largest: 300, room: { bytes: 600, policy: "refuse" } } } }), s = w.served[0]!;
    w.holds("out", "h1"); put(w, "out", "z", "0"); put(w, "out", "z", "1");
    same(w.client(s, "x", "adm", "Put", ["#0"]), "room", "a client without room");
    put(w, "in", "a", "1"); turns(w);
    w.frees("out", "h1", 1);
    same(w.client(s, "x", "adm", "Put", ["#0"]), "room", "a client while a step waits that has room now");
    turns(w); same(w.order, ["copy jobs a 0"], "the step");
    w.frees("out", "h1", 2);
    same((w.client(s, "x", "adm", "Put", ["#0"]) as { outcome: string }).outcome, "received", "the client when nobody waits");
  } },
  { name: "RD6: a record from outside that waits for room is there once when there is some, and whoever sent it hears of it once, whatever call of the reader throws meanwhile", run(kit, { copy }) {
    for (let k = 0, calls = 1; k <= calls; k++) {
      const o: Setting = { limits: { out: { largest: 300, room: { bytes: 600, policy: "refuse" } } }, tripAt: Infinity }, w = open(kit, [copy], o), heard: number[] = [];
      w.holds("out", "h1"); put(w, "out", "z", "0"); put(w, "out", "z", "1");
      same(w.logs.append("out", [{ log: "out", key: '"#y"', body: ["Entry", "#2"] }] as never, (at) => { heard.push(...at.map((p) => p[3])); }), "full", "no room for it");
      w.frees("out", "h1", 2);
      const from = w.calls;
      if (k) o.tripAt = from + k - 1;
      turns(w); w.now += 10_000; turns(w);
      same([w.ever.get("out")!.map((e) => e.key), heard], [['"#z"', '"#z"', '"#y"'], [2]], k ? `the call ${k} of ${calls} throws` : "no call throws");
      if (!k) calls = w.calls - from;
      if (calls < 10) throw new Wrong(`${calls} calls`);
    }
  } },
  { name: "R1: a message that the component has had, and that the log has removed since, by age or for room, comes again from the next run with its body, or is ended there", run(kit, { copy }) {
    // (`n`: refused the first time, so that it comes again; `w`: in the hand of the component until its timer)
    for (const body of ["n", "w"]) for (const age of [true, false]) for (const stops of [true, false]) {
      const w = open(kit, [copy], { again: 60_000, limits: { in: age ? { age: 3_000 } : { largest: 300, room: { bytes: 600, policy: "oldest" } } } }), its = `${body}, ${age ? "by age" : "for room"}, ${stops ? "stopped" : "killed"}`;
      put(w, "in", "a", body); put(w, "in", "a", "1"); turns(w);
      same(w.order, ["copy jobs a 0"], `${its}: what it has had`);
      if (age) until(w, w.now + 4_000); else for (let n = 0; n < 4; n++) put(w, "in", "b", "1");
      same([0, 1].map((n) => w.store.log("in")!.pieces[0]!.records.get(n)), [undefined, undefined], `${its}: what the log has of it`);
      if (stops) w.stop();
      w.open(); w.now += 60_000; until(w, w.now);
      if (body === "w") { w.timers(w.served[0]!, "a"); turns(w); }
      same(w.order.filter((o) => o.includes(" a ")).slice(1), [...(body === "n" ? ["copy jobs a 0 again"] : []), "copy jobs a 1 gap"], `${its}: what the next run gives`);
      same(w.ever.get("out")!.filter((e) => e.key === '"#a"').map((e) => e.body), [["Entry", `#${body}`], ["Gap"], ...(body === "w" ? [["Gap"]] : [])], `${its}: what comes of it`);
    }
  } },
  { name: "RD7: what had 30 minutes left is there after ten hours in which the store was closed", run(kit, { copy }) {
    const w = open(kit, [copy], { limits: { in: { age: HOUR } } });
    w.off = true; put(w, "in", "a", "1"); until(w, w.now + 30 * MINUTE); w.stop();
    w.off = false; w.now += 10 * HOUR; w.open(); turns(w);
    same(w.order, ["copy jobs a 0"], "the record, and no marker");
    w.end();
  } },
  { name: "RD7: and it has 15 minutes more, no longer", run(kit, { copy }) {
    const w = open(kit, [copy], { limits: { in: { age: HOUR } } });
    w.off = true; put(w, "in", "a", "1"); until(w, w.now + 30 * MINUTE); w.stop();
    w.now += 10 * HOUR; const at = w.now; w.open();
    until(w, at + 15 * MINUTE - 1); same(w.store.log("in")!.pieces[0]!.records.count, 1, "a moment before");
    until(w, at + 15 * MINUTE + 1); same(w.store.log("in")!.pieces[0]!.records.count, 0, "and then");
  } },
  { name: "1.4: a run that slept, and one whose clock was put on, take that for a closing; a clock that is set back changes nothing", run(kit, { copy }) {
    for (const [what, sleeps, skews] of [["slept", 10 * HOUR, 0], ["put on", 0, 10 * HOUR]] as const) {
      let skew = 0;
      const w = open(kit, [copy], { limits: { in: { age: HOUR } }, skew: () => skew });
      w.off = true; put(w, "in", "a", "1"); until(w, w.now + 30 * MINUTE);
      w.now += sleeps; skew = skews; turns(w);
      same(w.store.log("in")!.pieces[0]!.records.count, 1, `${what}: the record is there`);
      // (a process that stood still cannot say since when: it takes the time until which the clock on record goes. One whose clock was put on can)
      const [, length, lasted] = (w.told[0] ?? "").split(" ").map(Number);
      same([w.told.length, lasted, sleeps ? length! > 9 * HOUR && length! <= sleeps : length], [1, sleeps && length, sleeps ? true : skews], `${what}: the host is told how long, and how much of it has passed`);
      const at = w.now; until(w, at + 15 * MINUTE + 1);
      same(w.store.log("in")!.pieces[0]!.records.count, 0, `${what}: after 15 minutes more it has left`);
    }
    let back = 0;
    const w = open(kit, [copy], { limits: { in: { age: HOUR } }, skew: () => back }), from = w.now;
    w.off = true; put(w, "in", "a", "1"); until(w, from + 30 * MINUTE); back = -5 * HOUR; turns(w);
    until(w, from + HOUR - 1); same(w.store.log("in")!.pieces[0]!.records.count, 1, "set back: a moment before the age");
    until(w, from + HOUR); same([w.store.log("in")!.pieces[0]!.records.count, w.told], [0, []], "set back: at the age, and nobody is told");
  } },
  { name: "RD7: on a full disk nothing leaves that had time left when the store was closed, and what it had is not lost once there is room", run(kit, { copy }) {
    for (const [what, sleeps, skews] of [["slept", 10 * HOUR, 0], ["put on", 0, 10 * HOUR]] as const) for (const full of ["small", "removal", "nothing"] as const) {
      let skew = 0, is: Disk = "room";
      const w = open(kit, [copy], { limits: { in: { age: HOUR } }, skew: () => skew }), its = `${what}, room for ${full}`;
      disk(w, () => is);
      w.off = true; put(w, "in", "a", "1"); until(w, w.now + 30 * MINUTE);
      is = full; w.now += sleeps; skew = skews;
      let at = w.now;
      until(w, at + 15 * MINUTE - 1); same(count(w), 1, `${its}: the record after 15 minutes, less a moment`);
      if (full !== "small") { until(w, at + HOUR); same([count(w), w.told], [1, []], `${its}: and after an hour`); is = "room"; at = w.now; until(w, at + 15 * MINUTE - 1); same(count(w), 1, `${its}: 15 minutes after there was room, less a moment`); }
      until(w, at + 15 * MINUTE + 2_000); same(count(w), 0, `${its}: and then`);
      const [, length, lasted] = (w.told[0] ?? "").split(" ").map(Number);
      same([w.told.length, length! - lasted! > 9 * HOUR === !sleeps, length! > 9 * HOUR && length! <= 10 * HOUR], [1, true, true], `${its}: what the host is told, and the time in which the run was there and the disk full is no part of it: ${w.told.join("; ")}`);
    }
  } },
  { name: "1.4: while the disk is full the run is there: no time of it is a closing, and what is over by age makes room. But a run that stood still meanwhile says so", run(kit, { copy }) {
    for (const full of ["small", "removal", "nothing"] as const) for (const sleeps of [false, true]) {
      let is: Disk = "room";
      const w = open(kit, [copy], { limits: { in: { age: HOUR } } }), from = w.now, its = `room for ${full}`;
      disk(w, () => is);
      w.off = true; put(w, "in", "a", "1"); until(w, from + 10 * MINUTE); is = full; until(w, from + (sleeps ? 30 * MINUTE : HOUR - 1));
      same([count(w), w.told], [1, []], `${its}: before the age`);
      if (sleeps) { w.now = from + 10 * HOUR; is = "room"; turns(w); same([count(w), w.told.length, Number((w.told[0] ?? "").split(" ")[1]) > 8.7 * HOUR], [1, 1, true], `${its}: nine hours later: ${w.told.join("; ")}`); continue; }
      until(w, from + HOUR + 2_000); if (full === "nothing") { same(count(w), 1, `${its}: at the age`); is = "room"; until(w, w.now + 2_000); }
      same(count(w), 0, `${its}: at the age, once a frame stands`);
      is = "room"; put(w, "in", "a", "2"); until(w, w.now + 5 * MINUTE); same(w.told, [], `${its}: what the host is told`);
    }
    // (an age of two seconds has a beat of half a second, and a full disk is asked once in a second)
    let is: Disk = "room";
    const w = open(kit, [copy], { limits: { in: { age: 2_000 } } });
    disk(w, () => is);
    w.off = true; put(w, "in", "a", "0"); put(w, "in", "a", "1"); is = "nothing"; until(w, w.now + 10_000); is = "room"; until(w, w.now + 2_000);
    same([count(w), w.told], [0, []], "a short age, when there is room again");
  } },
  { name: "RD7: who sends again and again what a full disk has no room for does not put off what makes room, and makes the disk be asked no more often for that", run(kit, { copy }) {
    for (const every of [1_500, 900, 300, 40]) for (const logs of [["in"], ["in", "out"]]) {
      let is: Disk = "room", asked = 0;
      const w = open(kit, [copy], { limits: Object.fromEntries(logs.map((log) => [log, { age: MINUTE }])) }), from = w.now, its = `one each ${every} ms, ${logs.length} logs`, left = (): number => logs.reduce((n, log) => n + w.store.log(log)!.pieces[0]!.records.count, 0);
      disk(w, () => is);
      const change = w.store.change;
      w.store.change = (g, T) => { if (!T.log?.changes.some((c) => c.do === "append")) asked++; return change(g, T); };
      /** until then a message comes each `every` ms, and is refused */
      const sends = (to: number): void => { while (w.now + every <= to) { until(w, w.now + every); same(put(w, "in", "b", "1"), false, `${its}: a message while the disk is full`); } until(w, to); };
      w.off = true;
      for (const log of logs) for (const k of ["a", "b", "c"]) put(w, log, k, "0");
      until(w, from + MINUTE - 5_000); is = "nothing"; asked = 0; sends(from + MINUTE - 1);
      const before = asked, had = left();
      asked = 0; sends(from + MINUTE + 20_000);
      // (once a second: the clock alone, and what is over by age in each log)
      const most = 21 * (1 + logs.length);
      same([had >= 3 * logs.length, left() === had, asked >= 20 && asked <= most, before <= 6], [true, true, true, true], `${its}: with no room for anything nothing leaves, and the disk is asked at least once a second, and no more than ${most} times in 20 s: ${asked}, and ${before} before`);
      is = "small"; sends(w.now + 1_500);
      same([left(), w.told], [0, []], `${its}: a second and a half after there is room for what makes room; and no time of it is a closing`);
    }
    // (the same for steps: each of five keys has one that waits, and they are tried again one after the other)
    let is: Disk = "room", step = false, steps = 0, asked = 0;
    const w = open(kit, [copy], { limits: { in: { age: MINUTE } } }), from = w.now;
    disk(w, () => is);
    const { change } = w.store, { store } = w.served[0]!, commit = store.commit.bind(store);
    w.store.change = (g, T) => { asked++; return change(g, T); };
    store.commit = (...of) => { step = true; try { return commit(...of); } finally { step = false; } };
    w.asks = (f) => { if (!step || is === "room") return f(); steps++; return "full"; };
    for (const k of ["a", "b", "c"]) put(w, "in", k, "0");
    until(w, from + MINUTE - 5_000);
    for (let n = 0; n < 5; n++) { is = "room"; put(w, "in", `k${n}`, "1"); is = "nothing"; until(w, w.now + 200); }
    until(w, from + MINUTE - 1); asked = steps = 0; until(w, from + MINUTE + 20_000);
    same([count(w), asked >= 20 && asked <= 42, steps >= 20], [8, true, true], `steps: with no room for anything: the disk is asked ${asked} times in 20 s for what makes room, and ${steps} times for a step`);
    is = "small"; until(w, w.now + 1_500); same([count(w), w.told], [5, []], "steps: a second and a half after there is room for what makes room");
    is = "room"; until(w, w.now + 1_500); same([w.store.log("out")!.pieces[0]!.records.count, w.told], [8, []], "steps: and once there is room for all");
  } },
  { name: "RD6: of the steps that wait for the disk one tries in a second; once it finds room the others follow at once, in their order, and where that ends the next second begins with the one that it ended at", run(kit, { copy }) {
    const w = open(kit, [copy]), keys = ["a", "b", "c", "d", "e", "f"], from = w.now;
    let left = 0;
    const all = tries(w, () => left-- > 0);
    // (a message that waits for its timer: its step appends nothing, so no log holds one of them back)
    for (const k of keys.slice(0, 5)) put(w, "in", k, "w");
    until(w, from + 10_500);
    same([who(all), all.map((t) => t.at - from)], [Array(11).fill("a!").join(" "), Array.from({ length: 11 }, (_, n) => 1_000 * n)], "no room: who tried, and when");
    // (one that comes now does not go before those that ask for the same, though there is room by now)
    all.length = 0; left = 2; put(w, "in", "f", "w"); until(w, from + 10_999); same(who(all), "", "one that comes while there is room, between two tries");
    until(w, from + 11_999); same([who(all), all.map((t) => t.at - from)], ["a b c!", [11_000, 11_000, 11_000]], "room for two");
    all.length = 0; left = 100; until(w, from + 12_000); same(who(all), "c d e f", "room for all");
    all.length = 0; put(w, "in", "g", "w"); turns(w); same(who(all), "g", "and then nobody waits behind another one");
  } },
  { name: "RD6: of the steps that wait for the disk the smallest tries before the oldest, so it does not wait for room that it does not need; and none goes before an older one that asks for no more", run(kit, { copy }) {
    const big = `w${"x".repeat(12_000)}`, mid = `w${"x".repeat(5_000)}`, w = open(kit, [copy], { limits: { in: { largest: 20_000 } } }), from = w.now;
    let most = 0, not = "";
    const all = tries(w, (x, n) => n <= most && x !== not), at = (ms: number): string => { all.length = 0; until(w, from + ms); return who(all); };
    for (const [k, b] of [["a", big], ["b", mid], ["c", "w"], ["d", "w"], ["e", big], ["f", mid]] as const) put(w, "in", k, b);
    same(at(0), "a!", "the first one, and none of those that come behind it");
    same([at(1_000), at(2_000), at(5_000)], ["c! a!", "c! a!", "c! a! c! a! c! a!"], "no room: twice in a second");
    const [small, large] = [all[0]!.bytes, all[1]!.bytes];
    most = small + 500; same(at(6_000), "c d b! a!", "room for the small ones");
    most = large - 500; same(at(7_000), "b f a!", "and for those of a middle size");
    // (what a step asks for is known from its last try. Nothing but the order rests on it: where the smallest has no room all the same, the others still have their tries)
    put(w, "in", "g", "w"); most = large + 500; not = "g"; same(at(8_000), "g! a e g!", "the smallest finds none, and the oldest does");
    not = ""; same(at(9_000), "g", "and then it does");
  } },
  { name: "RD6: however many come that ask for less, the oldest of the steps that wait for the disk has its try", run(kit, { copy }) {
    const w = open(kit, [copy], { limits: { in: { largest: 20_000 } } }), from = w.now;
    let room = false;
    const all = tries(w, () => room);
    put(w, "in", "a", `w${"x".repeat(12_000)}`); for (let n = 0; n < 50; n++) put(w, "in", `k${n}`, "w");
    until(w, from + 3_500); room = true; all.length = 0;
    // (each step takes 10 ms, and for each that is made one more comes)
    for (let n = 0, had = 0; w.now < from + 6_000; n++) {
      const t = w.logs.turn();
      if (all.length > had) { had = all.length; w.now += 10; put(w, "in", `n${had}`, "w"); } else if (!t.did) w.now++;
      if (n > 10_000) throw new Wrong("the turns do not end");
    }
    const n = all.findIndex((t) => t.x === "a"), t = all[n]!;
    same([n > 50, t.at <= from + 5_100], [true, true], `it was made as number ${n}, after ${t.at - from - 4_000} ms of the round`);
  } },
  { name: "RD6: a timer that is due, and a message of another port, do not wait behind the steps that wait for the disk, and do not put them off", run(kit, { copy }) {
    const w = open(kit, [copy], { limits: {} }), s = w.served[0]!, from = w.now;
    let room = true;
    const all = tries(w, () => room), client = (x: string): unknown => { const r = w.client(s, x, "adm", "Put", ["#1"]); return typeof r === "object" ? r.outcome : r; };
    put(w, "in", "t", "w"); put(w, "in", "u", "w"); turns(w); room = false; all.length = 0;
    w.now += 1_000; put(w, "in", "a", "w"); put(w, "in", "b", "w"); until(w, from + 5_500);
    same(who(all), "a! a! a! a! a!", "two messages, and no room"); all.length = 0;
    same([client("c"), who(all)], ["room", "c!"], "a client is told at once"); all.length = 0;
    for (let n = 0; n < 10; n++) { until(w, w.now + 300); client("c"); }
    same([all.length, all.filter((t) => t.x === "a").map((t) => t.at - from), who(all.filter((t) => t.x === "b"))], [13, [6_000, 7_000, 8_000], ""], "and each second has its try, whatever clients ask for"); all.length = 0;
    room = true; same([client("c"), w.timers(s, "t"), who(all)], ["received", true, "c t"], "with room, before the next try: a client, and a timer"); all.length = 0;
    room = false; same([w.timers(s, "u"), who(all)], [true, "u!"], "the other timer finds none: it tries at once, and then it waits behind them"); all.length = 0;
    // (the durable runtime has a commit of its own for what the client was told)
    const waited = (): string => who(all.filter((t) => t.x !== "c"));
    room = true; until(w, from + 8_999); same(waited(), "", "nobody before it is time"); until(w, from + 9_000); same(waited(), "a b u", "and then they, in their order");
  } },
  { name: "a full disk is asked once in a second for the markers of messages whose window is over, however many keys need one; and with room each has its own", run(kit, { timed }) {
    const w = open(kit, [timed], { limits: {} }), keys = ["a", "b", "c", "d", "e", "f"], { change } = w.store;
    for (const k of keys) put(w, "in", k, "1", w.now + 1_000);
    let room = false, asked = 0;
    w.store.change = (g, T) => { if (room) return change.call(w.store, g, T); asked++; return "full"; };
    w.now += 10 * HOUR;
    const from = w.now, marks = (): number => [...w.store.log("in")!.groups[0]!.rows.values()].filter((r) => r.m ?? r.h?.mark).length;
    until(w, from + 9_999); same([asked, marks()], [10, 0], "no room: how often it is asked in ten seconds, and how many markers there are");
    room = true; w.order.length = 0; until(w, from + 11_000); same(w.order.map((t) => t.split(" ").slice(2).join(" ")).sort(), keys.map((k, n) => `${k} ${n} gap`), "with room: what was given within a second");
  } },
  { alone: true, name: "RD6: a step that waits for the disk tries once in a second, also where its try ends before its own commit, at another one that the disk has no room for", run(kit, { copy }) {
    const w = open(kit, [copy]), from = w.now, all: number[] = [], again = (): void => { all.push(w.now - from); w.logs.noDisk(); w.logs.waits("x", again); };
    w.logs.write({}, "x", true, () => "full"); w.logs.noDisk(); w.logs.waits("x", again);
    until(w, from + 3_500); same(all, [1_000, 2_000, 3_000], "when it tried");
  } },
  { alone: true, name: "RD6: a step whose try at the disk is cut by an error gives its turn to the next one, and comes back to its place a second later", run(kit, { copy }) {
    const w = open(kit, [copy]), from = w.now;
    let cut = false;
    const all = tries(w, () => { if (cut) { cut = false; throw new Error("cut"); } return false; });
    for (const k of ["a", "b", "c"]) put(w, "in", k, "w");
    until(w, from + 999); w.now++; cut = true;
    let said = ""; try { w.logs.turn(); w.logs.turn(); w.logs.turn(); w.logs.turn(); } catch (e) { said = (e as Error).message; }
    all.length = 0; until(w, from + 3_999);
    same([said, who(all), all.map((t) => t.at - from)], ["cut", "b! a! a!", [1_000, 2_000, 3_000]], "who tried from then on, and when");
  } },
  { name: "1.4: the clock that is in the frame of a record is to come again before a quarter of its age is over, also where nothing had waited before", run(kit, { copy }) {
    for (const log of ["in", "out"] as const) {
      const w = open(kit, [copy], { limits: { [log]: { age: 20_000 } } }), has = (): number => w.store.log(log)!.pieces[0]!.records.count;
      w.off = true; if (log === "in") put(w, "in", "a", "1"); else w.client(w.served[0]!, "a", "adm", "Put", ["#1"]);
      w.now += 30_000; w.open(); // (killed, and nobody was there for 25 seconds of these)
      const at = w.now; until(w, at + 15_000 - 1); same(has(), 1, `${log}: what it had left`); until(w, at + 15_000); same(has(), 0, `${log}: and then`);
    }
  } },
  { name: "1.4: a time in which the store was not open is on record also where it falls into the start, or is followed by the stop", run(kit, { copy }) {
    for (const [what, sleeps, skews] of [["slept", 10 * HOUR, 0], ["put on", 0, 10 * HOUR]] as const) for (const stops of [false, true]) {
      let skew = 0;
      const w = open(kit, [copy], { limits: { in: { age: HOUR } }, skew: () => skew }), its = `${what}, ${stops ? "then stopped" : "as it started"}`;
      w.off = true; put(w, "in", "a", "1"); until(w, w.now + 30 * MINUTE);
      // (the host has put the time on record before it makes the run on the logs)
      if (!stops) { w.stop(); w.open(); w.store.change(w.g, { c: w.id(), clock: { now: w.now, next: w.now + MINUTE } }); }
      w.now += sleeps; skew = skews;
      if (stops) { w.stop(); w.open(); }
      const at = w.now; until(w, at + 15 * MINUTE - 1); same(count(w), 1, `${its}: 15 minutes later, less a moment`);
      until(w, at + 15 * MINUTE + 1); same(count(w), 0, `${its}: and then`);
      const [, length, lasted] = (w.told[0] ?? "").split(" ").map(Number);
      same([w.told.length, length === undefined || length > 9 * HOUR, !lasted === !(stops && sleeps)], [stops || skews ? 1 : 0, true, true], `${its}: what the host is told: ${w.told.join("; ")}`);
    }
  } },
  { name: "a frame that the store refuses, though nobody else writes there, ends the run: whoever asked for it hears it, and so does the host", run(kit, { copy }) {
    for (const turn of [false, true]) {
      const w = open(kit, [copy], { limits: { in: { age: HOUR } } }), text = "a frame of the log in was refused, and nobody else writes there", hears = (f: () => unknown): unknown => { try { return f(); } catch (e) { return (e as Error).message; } };
      w.off = true; put(w, "in", "a", "1"); until(w, w.now + HOUR - 1);
      const change = w.store.change.bind(w.store);
      w.store.change = (g, T) => (T.log ? "conflict" : change(g, T));
      if (turn) { w.now += MINUTE; let said: unknown; for (let n = 0; n < 9 && typeof said !== "string"; n++) said = hears(() => w.logs.turn()); same(said, text, "the turn"); } else { same(hears(() => put(w, "in", "a", "2")), text, "the append"); same(hears(() => w.logs.turn()), text, "the next turn"); }
      same([w.logs.ended, hears(() => w.logs.turn())], [true, { did: false }], "and then nothing is done");
    }
  } },
  { name: "the floor goes as far as a frame may take it, and on in turns of its own", run(kit, { sink }) {
    const w = open(kit, [sink]), on = (): number => w.store.log("out")!.groups[0]!.floors[0]!;
    w.logs.append("out", [{ log: "out", key: '"#a"', body: ["Entry", "#0"] }] as never);
    for (let n = 0; n < 7; n++) w.logs.append("out", Array.from({ length: 100 }, (_, i) => ({ log: "out", key: `"#b${i % 10}"`, body: ["Entry", `#${n}`] })) as never);
    const line = (w.served[0]!.r as unknown as { lines: { ready: Set<string> }[] }).lines[0]!; line.ready.delete('"#a"'); // (the first one is late)
    turns(w); same(on(), 0, "the floor while the first one is open");
    line.ready.add('"#a"'); w.logs.turn();
    if (on() === 0 || on() > 257) throw new Wrong(`one frame takes the floor to ${on()}`);
    turns(w); same([on(), w.store.log("out")!.groups[0]!.rows.size], [701, 0], "the floor, and the rows, at the end");
  } },
  { name: "a step of a group that is removed while it runs: what it did for the group is dropped, and the rest of it goes on", run(kit, { copy, sink }) {
    const w = open(kit, [copy, sink]);
    put(w, "in", "a", "w"); put(w, "in", "a", "1"); turns(w);
    w.removes("in", "g-copy-jobs"); w.now += 5_000;
    const s = w.served[0]!, was = s.r.lines.length; w.timers(s, "a");
    same([w.ever.get("out")!.length, was], [2, 1], "the appends of the step are there");
    turns(w); same(w.order.filter((t) => t.startsWith("copy")), ["copy jobs a 0"], "and the group is given nothing more");
  } },
  { alone: true, name: "G2: why only a closed contract is served: where one goes on after the `Ack`, the log has the next message while the conversation is still open", run(kit, { goesOn }) {
    const w = open(kit, [goesOn]);
    put(w, "in", "a", "1"); put(w, "in", "a", "2");
    let why = "";
    try { turns(w); } catch (e) { why = (e as Error).message; }
    // (the binding refuses such a contract, so no run comes here. If one did: the model has no such step, so it is an error, and nothing of it is kept)
    same([why, w.order, w.store.log("in")!.groups[0]!.floors], ["env_send jobs Entry is not enabled", ["open jobs a 0"], [1]], "the second message");
  } },
  { alone: true, name: "the trace of a step from a log is the durable runtime's: one without a store keeps none, and says so", run(kit, { copy }) {
    const opts = { trace: () => {} };
    kit.native.nativeOf.add(opts);
    let why = "";
    try { new kit.runtime.Runtime(copy.generated, opts); } catch (e) { why = (e as Error).message; }
    same(why, "internal error: the trace of a port that reads a log of the store is the durable runtime's", "the refusal");
  } },
  { alone: true, name: "a client sends nothing to a port that reads a log", run(kit, { copy }) {
    const w = open(kit, [copy]);
    let why = "";
    try { w.served[0]!.rt.receive("a", "jobs", "Entry", ["#1"], { id: "1" }); } catch (e) { why = (e as Error).message; }
    same(why, "port 'jobs' reads a log: a client appends to the log, and the component gets the message from there", "the refusal");
  } },
  { name: "a step that ends what another instance has is not committed, and told", run(kit, { copy }) {
    const w = open(kit, [copy]), s = w.served[0]!, seen = (): number => w.store.log("in")!.seen;
    put(w, "in", "a", "w"); turns(w);
    const n = seen(), part = s.r.part("b", 1, "c", { ends: [{ port: "jobs", key: '"#a"', as: "ack" }], appends: [], rest: [], places: new Map() });
    if (part === "full" || !("stale" in part)) throw new Wrong(`the answer is ${JSON.stringify(part)}`);
    same([part.stale, seen()], [["b ends the record 0.0.0.0 of the key \"#a\" for the group Map.jobs of the log in, and another instance has done it by now, or has it in hand"], n], "what the host is told");
  } },
  { alone: true, name: "RD1: the windows of an instant, a date and a timeline, each at its edges", run(kit, p) { windows(kit, p.windows); } },
];

/** `take` beside what the contract says: whether the value is in the window at a time, by a rule of this test. Where it is not, "over" has to mean that no later time takes it, and `in` is the first one that does */
function windows(kit: Kit, g: Programs["windows"]): void {
  const DAY = 24 * HOUR, start = Date.UTC(2026, 0, 1), noon = start + 10 * DAY + 12 * HOUR;
  let now = noon, height = 100;
  const opts: RuntimeOptions = { clock: () => now, counters: { H: () => height }, fresh: "model" };
  kit.native.nativeOf.add(opts);
  const ask = (of: Generated, v: unknown, held = false): ReturnType<InstanceType<Kit["runtime"]["Runtime"]>["take"]> => { const rt = new kit.runtime.Runtime(of, opts); return rt.take("x", "jobs", "#k", { msg: "Entry", values: [v], ...(held && { held: true as const }) }); };
  const says = (of: Generated, v: unknown, what: string, want: "in" | "over" | number): void => {
    const o = ask(of, v), got = o.outcome === "received" ? "in" : o.outcome !== "deferred" || o.reason !== "window" ? o.outcome : o.over ? "over" : o.in ?? 0;
    same(got, want, what);
    if (typeof got === "number" && got > 0) { const at = now; now = at + got - 1; same(ask(of, v).outcome, "deferred", `${what}: a moment before`); now = at + got; same(ask(of, v).outcome, "received", `${what}: and then`); now = at; }
  };
  for (const d of [0, 1, HOUR - 1, HOUR]) says(g.instant, now + d, `an instant ${d} ms from now, of a window of an hour`, "in");
  says(g.instant, now - 1, "an instant that is over", "over"); says(g.instant, now + HOUR + 1, "an instant that is a moment too far", 1); says(g.instant, now + 5 * HOUR, "an instant that is far", 4 * HOUR);
  const day = (n: number): string => `2026-01-${String(11 + n).padStart(2, "0")}`;
  for (const at of [noon, start + 10 * DAY, start + 11 * DAY - 1]) {
    now = at;
    for (const n of [0, 1]) says(g.date, day(n), `the date ${n} days from today, of a window of two days, at ${at - start}`, "in");
    says(g.date, day(-1), `yesterday, at ${at - start}`, "over"); says(g.date, day(2), `the day after tomorrow, at ${at - start}`, start + 11 * DAY - at);
  }
  now = noon;
  for (const n of [0, 3]) says(g.timeline, height + n, `the height ${n} above, of a window of 3`, "in");
  says(g.timeline, height + 4, "a height that is not there yet", 0); says(g.timeline, height - 1, "a height that the one move back can reach", 0); says(g.timeline, height - 3, "a height that it can not", "over");
  height = 101; says(g.timeline, 104, "the height when the timeline has come there", "in");
}
