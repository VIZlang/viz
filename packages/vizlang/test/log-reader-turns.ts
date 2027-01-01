// The turns and the clock of the reader of a log (docs/design/log-proof.md, RD1, RD5, RD6, RD7), each in a small story that says what has to come, and when.
import type { Generated, RuntimeOptions } from "../src/runtime/index.js";
import { type Kit, type Program, type Setting, type World, Wrong, worldOf } from "./log-reader-world.js";

/** the programs of the stories: `copy`, `all` and `sink` of the world; `timed`, whose entries have a window; `late`, the same, with its `Ack` once the window is over */
export interface Programs { copy: Program; all: Program; sink: Program; timed: Program; late: Program; /** its contract goes on after the `Ack`: it is not closed */ goesOn: Program; /** one port whose entries have one field: an instant, a date, a value of a timeline */ windows: { instant: Generated; date: Generated; timeline: Generated } }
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
