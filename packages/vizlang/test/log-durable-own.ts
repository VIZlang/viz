// What only the durable runtime has to do with a log (test/log-durable.ts): each in a small story.
import { type DurableKit, DurableWorld } from "./log-durable-world.js";
import { type Program, type Setting, Wrong } from "./log-reader-world.js";

export interface Own { name: string; run(kit: DurableKit, p: { copy: Program; all: Program; sink: Program; asks: Program }): void }
const J = JSON.stringify;
const same = (got: unknown, want: unknown, what: string): void => { if (J(got) !== J(want)) throw new Wrong(`${what}: ${J(got)}, and not ${J(want)}`); };
const why = (f: () => unknown): string => { try { return J(f()); } catch (e) { return `${(e as Error).constructor.name}: ${(e as Error).message}`; } };
const open = (kit: DurableKit, programs: Program[], o: Setting = {}): DurableWorld => kit.world!(programs, o).open() as DurableWorld;
const put = (w: DurableWorld, key: string, ...bodies: string[]): void => { for (const b of bodies) w.logs.append("in", [{ log: "in", key: J(`#${key}`), body: ["Entry", `#${b}`] }] as never); };
/** turns until nobody has anything to do now, or for so long */
const turns = (w: DurableWorld, ms = 0): void => { for (let n = 0, to = w.now + ms; n < 5_000; n++) { const t = w.logs.turn(); w.mail(); if (t.did) continue; if (t.at === undefined || t.at > to) { w.now = to; return; } w.now = Math.max(w.now, t.at); } throw new Wrong("the turns do not end"); };
const given = (w: DurableWorld): string[] => w.order.map((t) => t.split(" ").slice(2).join(" "));

export const own: Own[] = [
  { name: "a step that a property refuses is tried again after a while; the host hears it once, and the other keys go on", run(kit, { copy }) {
    const w = open(kit, [copy]);
    w.away = true; // (the queue of the mail has room for four)
    put(w, "a", "0", "1", "2", "3", "4", "5"); put(w, "b", "0"); turns(w, 10_000);
    same(given(w), ["a 0", "b 6", "a 1", "a 2", "a 3"], "what was given");
    same([w.notices, w.told], [["a step of 'a' on a message of the log of 'jobs': the step was refused: queue_full"], ["stalled jobs \"#a\" 4 refused 1"]], "what the host was told");
    w.away = false; w.quiet(); w.end();
    same(given(w).slice(5), ["a 4", "a 5"], "and then it goes on");
  } },
  { name: "a function of the host that throws: nothing of the step is kept, the host hears it once for each reason, and the message comes again", run(kit, { copy }) {
    const w = open(kit, [copy]), answer = w.answer.bind(w);
    let no: string | undefined = "the bank is closed";
    w.answer = (name, b) => { if (name === "pay" && no !== undefined) throw new Error(no); return answer(name, b); };
    put(w, "a", "0"); turns(w, 5_000);
    same([given(w), [...w.kinds.values()].map((k) => k.kind)], [[], ["observation"]], "what was given, and the commits");
    no = "the bank is on strike"; turns(w, 5_000);
    same(w.notices.map((n) => n.split("': ")[1]), ["the bank is closed", "the bank is on strike"], "what the host was told");
    no = undefined; turns(w, 5_000); same(given(w), ["a 0"], "and then it is given"); w.end();
  } },
  { name: "RD6: the step of a timer, and that of a timeout of a contract, that found no room are made once there is some", run(kit, { copy, asks }) {
    for (const [p, body, last] of [[copy, "w", [["Entry", "#w"], ["Gap"]]], [asks, "0", [["Gap"]]]] as const) {
      const w = open(kit, [p], { limits: { out: { largest: 300, room: { bytes: 600, policy: "refuse" } } } }), s = w.served[0]!;
      w.holds("out", "h1"); for (const b of ["0", "1"]) w.logs.append("out", [{ log: "out", key: '"#z"', body: ["Entry", `#${b}`] }] as never);
      put(w, "a", body); turns(w); w.now += 5_000;
      same([w.timers(s, "a"), w.timers(s, "a")], [true, false], `${p.name}: one timer is due`); turns(w, 5_000);
      same(w.ever.get("out")!.length, 2, `${p.name}: without room`);
      w.frees("out", "h1", 2); turns(w);
      same(w.ever.get("out")!.slice(2).map((e) => e.body), last, `${p.name}: and with it`); w.end();
    }
  } },
  { name: "C4: a commit whose frame is not in the log is a breach: nothing more is done on the instance, nor on the log, and what touches neither goes on", run(kit, { copy, sink }) {
    const w = open(kit, [copy, sink], { limits: {} }), s = w.served[0]!, commit = s.store.commit;
    w.breach = (x, why) => { w.told.push(`breach ${x}: ${why[0]?.split(":")[0]}`); };
    put(w, "a", "0"); put(w, "b", "0"); turns(w); w.told.length = 0;
    s.store.commit = (x, v, g, T) => { s.store.commit = commit; const { logs: _, ...rest } = T; return s.store.commit(x, v, g, rest); };
    w.lies = true; put(w, "a", "n1"); put(w, "b", "2"); turns(w, 5_000); w.lies = false;
    same([w.told.length, w.notices], [1, []], `what the host was told: ${J(w.told)}`);
    const n = w.order.length; turns(w, 10_000);
    same([why(() => { put(w, "b", "1"); }).split(":")[0], w.order.length], ["LogShut", n], "the log takes nothing, and gives nothing more");
    same(why(() => w.client(s, "a", "adm", "Put", ["#0"], { id: "1" })).split(":")[0], "Quarantined", "the instance takes nothing");
    same((w.client(s, "c", "adm", "Put", ["#0"], { id: "2" }) as { outcome: string }).outcome, "received", "another instance, whose step is on another log");
    turns(w);
  } },
  { name: "a log of which the store may have lost a frame gives nothing and takes nothing, whatever asks, and the rest goes on", run(kit, { copy, sink }) {
    const lost = (log: string) => (s: object): void => { (s as { doubted: unknown }).doubted = () => [{ log, why: "its last frame is damaged" }]; }, shut = "nothing is done on the log out in this run: its last frame is damaged";
    let w = open(kit, [copy, sink], { store: lost("in") }), s = w.served[0]!;
    same(why(() => { put(w, "a", "0"); }), "LogShut: nothing is done on the log in in this run: its last frame is damaged", "an append from outside");
    same((w.client(s, "a", "adm", "Put", ["#0"], { id: "1" }) as { outcome: string }).outcome, "received", "a client, whose step does not touch it"); turns(w);
    same(given(w), ["a 0"], "what was given, by the other log");
    w = open(kit, [copy, sink], { store: lost("out") }); s = w.served[0]!;
    put(w, "a", "0", "1"); put(w, "b", "n1"); const before = w.commits; turns(w, 5_000);
    same(given(w), ["b 2", "b 2 again"].slice(0, 1), "the step that appends to neither goes on, and those that do are not made");
    same([w.notices, w.commits > before], [[`a step of 'a' on a message of the log of 'jobs': ${shut}`, `a step of 'b' on a message of the log of 'jobs': ${shut}`], true], "what the host was told");
    same(why(() => w.client(s, "a", "adm", "Put", ["#0"], { id: "1" })), `LogShut: ${shut}`, "a client, whose step would append to it");
  } },
  { name: "OL-18: a text that no log has room for is refused where it comes in, and nothing of it is kept", run(kit, { copy }) {
    const w = open(kit, [copy], { texts: new Map([["Body", 12], ["MsgKey", 8]]) }), s = w.served[0]!, before = w.commits, ask = (x: string, b: string): string => why(() => w.client(s, x, "adm", "Put", [b], { id: `${x}${b}` }));
    same(ask("a", `#${"x".repeat(10)}`), "BadMessage: field 'b' is a text of 13 bytes, and there is room for 12", "a body that is a byte too long");
    same(ask("a", "#\u00e9\u00e9\u00e9\u00e9\u00e9"), "BadMessage: field 'b' is a text of 13 bytes, and there is room for 12", "one whose letters take two bytes");
    same(ask("a", "#\ud800"), "BadMessage: field 'b' is a text with half of a surrogate pair, which is no Unicode text", "one that is no text");
    same(ask("abcdef", "#1"), "BadMessage: the name of the instance is a text of 9 bytes, and there is room for 8", "a name that is a byte too long");
    same([w.commits - before, s.store.list()], [0, []], "what the store has of them");
    same(JSON.parse(ask("abcde", `#${"x".repeat(9)}`)).outcome, "received", "what has just room");
  } },
  { name: "OI: the instance that has the key on record has its messages, whatever its name, also in the next run", run(kit, { copy }) {
    const w = open(kit, [copy]);
    w.named.set("a", "#a");
    w.client(w.served[0]!, "#a", "adm", "Put", ["#0"], { id: "1" }); put(w, "a", "0"); turns(w); w.stop(); w.open(); put(w, "a", "1"); turns(w);
    same([given(w), w.served[0]!.store.list(), w.notices], [["a 0", "a 1"], ["#a"], []], "what was given, and the instances");
  } },
  { name: "a later run has the store: the logs hear it, and nothing more is done", run(kit, { copy }) {
    const w = open(kit, [copy]);
    put(w, "a", "0"); w.store.fence(99); turns(w, 10_000);
    same([w.order, w.told], [[], ["lost"]], "what was done, and told");
  } },
  { name: "an entry of the trace says from where in the log its message is where it is of the kind `log`, and nowhere else", run(kit, { copy }) {
    const w = open(kit, [copy]);
    put(w, "a", "0"); turns(w); w.client(w.served[0]!, "a", "adm", "Put", ["#1"], { id: "1" }); turns(w); w.end();
    const lines = w.lines("copy"), at = (of: boolean): number => lines.findIndex((l) => (JSON.parse(l) as { kind?: string }).kind === "log" === of && l.includes('"kind"')), its = (JSON.parse(lines[at(true)]!) as { log: unknown }).log;
    same([at(true) > 0, at(false) > 0, w.formed("copy", lines)], [true, true, "ok"], "the trace as it is");
    for (const [of, log, says] of [[true, undefined, /kind log.*not say from where/], [false, its, /kind .*says from where/]] as const) {
      const other = lines.map((l, i) => (i === at(of) ? J({ ...JSON.parse(l) as object, log }) : l));
      same(says.test(w.formed("copy", other)), true, `${of ? "without" : "with"} the place: ${w.formed("copy", other)}`);
    }
  } },
  { name: "a program with a log has to be given one; and no name of the host's own for its instances", run(kit, { copy }) {
    const store = (): never => { const s = new kit.store.MemoryStore(); s.fence(1); return s.view("copy") as never; };
    same(why(() => new kit.durable.DurableRuntime(copy.generated, { store: store(), generation: 1 })).includes("has 'log on jobs', and serveDurable has no log: serveFolder serves the program"), true, "without the logs");
    same(why(() => new kit.durable.DurableRuntime(copy.generated, { store: store(), generation: 1, instanceKey: (x) => `#${x}` }, { logs: { run: null as never, served: { reads: new Map([["jobs", null as never]]) } as never } })),
      "TypeError: instanceKey: the port 'jobs' reads a log, and there the key of a message is the name of its instance. Leave 'instanceKey' out, or take 'log' from that port", "with instanceKey");
  } },
];
