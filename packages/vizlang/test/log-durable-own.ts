// What only the durable runtime has to do with a log (test/log-durable.ts): each in a small story.
import { Host } from "./log-durable-kept.js";
import { type DurableKit, DurableWorld } from "./log-durable-world.js";
import { type Program, type Setting, Wrong } from "./log-reader-world.js";

export interface Own { name: string; run(kit: DurableKit, p: { copy: Program; all: Program; sink: Program; asks: Program; names: Program }): void }
const J = JSON.stringify;
const same = (got: unknown, want: unknown, what: string): void => { if (J(got) !== J(want)) throw new Wrong(`${what}: ${J(got)}, and not ${J(want)}`); };
const why = (f: () => unknown): string => { try { return J(f()); } catch (e) { return `${(e as Error).constructor.name}: ${(e as Error).message}`; } };
const open = (kit: DurableKit, programs: Program[], o: Setting = {}): DurableWorld => kit.world!(programs, o).open() as DurableWorld;
const put = (w: DurableWorld, key: string, ...bodies: string[]): void => { for (const b of bodies) w.logs.append("in", [{ log: "in", key: J(`#${key}`), body: ["Entry", `#${b}`] }] as never); };
/** turns until nobody has anything to do now, or for so long */
const turns = (w: DurableWorld, ms = 0): void => { for (let n = 0, to = w.now + ms; n < 5_000; n++) { const t = w.logs.turn(); w.mail(); if (t.did) continue; if (t.at === undefined || t.at > to) { w.now = to; return; } w.now = Math.max(w.now, t.at); } throw new Wrong("the turns do not end"); };
/** a run whose host gives the values of `new`: so many of the next ones are `wrong`, or an error where that is `throws`, and each other one is a new name */
const naming = (kit: DurableKit, names: Program): { w: DurableWorld; h: Host; its: { wrong: string; next: number }; out(): string[] } => {
  const w = kit.world!([names], {}) as DurableWorld, its = { wrong: "", next: 0 };
  let n = 0;
  w.blind = true; w.gives = () => { if (its.next-- <= 0) return `#name-${++n}`; if (its.wrong === "throws") throw new Error("no name is left"); return its.wrong; }; w.open();
  return { w, h: new Host(w), its, out: () => [...w.store.log("out")!.pieces[0]!.records.from(0)].map((e) => `${(JSON.parse(e.key) as string).slice(1)} ${(w.store.body("out", e.at) as string[])[1]}`) };
};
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
  { name: "each part of what an entry of the trace says of a log is read: where it is damaged the line is refused, and a place that no run can have is too", run(kit, { copy }) {
    const w = open(kit, [copy], { limits: { in: { age: 10_000 } } }), s = w.served[0]!;
    put(w, "b", "0"); put(w, "a", "0", "n1", "w"); turns(w, 5_000); put(w, "a", "2", "3"); turns(w, 12_000); w.timers(s, "a"); turns(w); put(w, "a", "4"); turns(w); w.end();
    type Its = { kind?: string; x: string; log: { port: string; log: string; at: number[]; held?: unknown; mark?: unknown }; steps?: { act: object; message: object }[] };
    const lines = w.lines("copy"), its = lines.flatMap((l, i) => ((JSON.parse(l) as Its).kind === "log" ? [i] : [])), at = (n: number): Its => JSON.parse(lines[its[n]!]!) as Its;
    const first = its.findIndex((i) => (JSON.parse(lines[i]!) as Its).x === "a"), other = its.findIndex((i) => (JSON.parse(lines[i]!) as Its).x === "b");
    same(its.slice(first, first + 6).map((_, n) => { const { log } = at(first + n); return `${log.at.join(".")}${log.held ? " held" : ""}${log.mark ? " mark" : ""}`; }), ["0.0.0.1", "0.0.0.2", "0.0.0.2 held", "0.0.0.3", "0.0.0.5 mark", "0.0.0.6"], "the places of the key");
    /** what is said of the trace whose entries `n` of a log are changed by `f` */
    const says = (f: (e: Its, n: number) => void, service = copy.service): string => { const k = new Map(its.map((i, n) => [i, n])); return why(() => w.formed("copy", lines.map((l, i) => { const n = k.get(i), e = JSON.parse(l) as Its; if (n !== undefined) f(e, n); return J(e); }), service)).replace(/^"|"$/g, ""); };
    same(says(() => {}), "ok", "the trace as it is");
    // what does not have the form of its place is refused by the name of the field, whatever stands there
    const odd: string[] = [], form = /^form .*an entry whose 'log' is not what form 1 has there: the line is damaged$/;
    for (let n = first; n < first + 6; n++) for (const p of [[], ["port"], ["log"], ["at"], ...[0, 1, 2, 3].map((k) => ["at", String(k)]), ["held"], ["mark"]]) for (const put of [null, {}, [], [null], 7, 1.5, "z", undefined]) {
      const name = p.join("."), its = at(n).log as Record<string, unknown>;
      if (put === undefined && (name === "held" || name === "mark") && its[name] === undefined) continue;
      const got = says((e, k) => { if (k !== n) return; let o = e as unknown as Record<string, unknown>; const all = ["log", ...p]; for (const q of all.slice(0, -1)) o = o[q] as Record<string, unknown>; if (put === undefined) delete o[all.at(-1)!]; else o[all.at(-1)!] = put; });
      const fits = put === "z" ? name === "port" || name === "log" : put === 7 ? p.length === 2 : put === undefined && (name === "held" || name === "mark");
      if (!(put === undefined && !name ? /^form .*not say from where/ : fits ? /^(form|W4) .*(reads none|is not that of|reads the log|last one of its key)/ : form).test(got)) odd.push(`${n - first} ${name} = ${J(put)}: ${got}`);
    }
    // (after the last one of its key nothing comes that could say that it is not there)
    same(odd, ["5 at.0 = 7: ok", "5 at.1 = 7: ok", "5 at.3 = 7: ok"], "what is not refused so");
    for (const [what, log] of [["three numbers", { at: [0, 0, 0] }], ["five", { at: [0, 0, 0, 1, 0] }], ["one below 0", { at: [0, 0, 0, -1] }], ["a hold that is none", { held: false }], ["a mark that is none", { mark: false }]] as const)
      same(form.test(says((e, n) => { if (n === first) Object.assign(e.log, log); })), true, what);
    // what has its form, and says what no run does
    const step = "form a V: the step is not that of a message from the log of 'jobs': the line is damaged", none = (port: string): string => `form a V: a message from a log on the port '${port}', which reads none: the line is damaged`;
    for (const [what, n, f, is] of [
      ["the port is one to which it appends", 0, (e) => { e.log.port = "out"; }, none("out")],
      ["the step is on another port", 0, (e) => { Object.assign(e.steps![0]!.act, { port: "adm" }); }, step],
      ["the step is that of a timer", 0, (e) => { e.steps![0]!.act = { type: "timer", timer: "later", port: "jobs" }; }, step],
      ["there are two steps", 0, (e) => { e.steps!.push(e.steps![0]!); }, step],
      ["there is none", 0, (e) => { e.steps = []; }, step],
      ["a message is a mark", 0, (e) => { e.log.mark = true; }, step.replace("a message", "a mark")],
      ["a mark is a message", 4, (e) => { delete e.log.mark; }, step],
      ["the first one is given again", 0, (e) => { e.log.held = true; }, "W4 a V: the message 0.0.0.1 of the log 'in' given again on 'jobs', where the last one of its key was none"],
      ["the next one is given again", 3, (e) => { e.log.held = true; }, "W4 a V: the message 0.0.0.3 of the log 'in' given again on 'jobs', where the last one of its key was 0.0.0.2"],
      ["one is given twice with no hold", 2, (e) => { delete e.log.held; }, "W4 a V: the message 0.0.0.2 of the log 'in' given on 'jobs', where the last one of its key was 0.0.0.2"],
      ["one is given after a later one", 3, (e) => { e.log.at[3] = 0; }, "W4 a V: the message 0.0.0.0 of the log 'in' given on 'jobs', where the last one of its key was 0.0.0.2"],
      ["one of its layout is in another piece", 5, (e) => { e.log.at[2] = 1; }, "W4 a V: the message 0.0.1.6 of the log 'in' given on 'jobs', where the last one of its key was 0.0.0.5"],
    ] as [string, number, (e: Its) => void, string][]) same(says((e, k) => { if (k === first + n) f(e); }).replace(/^(\w+ a) \d+:/, "$1 V:"), is, what);
    same(/^W4 [ab] \d+: a message of the log '(in|z)' on 'jobs', which reads the log '(in|z)'$/.test(says((e, n) => { if (n === other) e.log.log = "z"; })), true, "another instance has its messages from another log");
    same(/^form a \d+: a message from a log on the port 'adm', which reads none/.test(says((e, n) => { if (n === first) e.log.port = "adm"; }, { ...copy.service, broker: { ...copy.service.broker, adm: { redeliver: true } } } as never)), true, "a port whose broker is no log");
    // a log that is made again counts from 0 in its next life, and so does a new layout, where the key may have another piece
    for (const begin of [[1, 0, 0], [0, 1, 3]]) same(says((e, n) => { if (n > first + 2) e.log.at = [...begin, n - first - 3]; }), "ok", `from ${begin.join(".")}.0 on`);
  } },
  { name: "an export that stops at its limit between two steps on a log, and a file that fails at one: each step is in the trace, and the trace is right", run(kit, { copy }) {
    const has = (w: DurableWorld): string => w.lines("copy").map((l) => { try { const e = JSON.parse(l) as { kind?: string; log?: { at: number[] } }; return e.log ? String(e.log.at[3]) : e.kind ? "" : "new"; } catch { return "half"; } }).filter(Boolean).join(" "), its = (w: DurableWorld): DurableWorld["its"] extends Map<string, infer I> ? I : never => w.its.get("copy")!;
    {
      const w = open(kit, [copy]), got: unknown[] = [], exports = (most: number): void => { const { entries, more } = its(w).dr.exportTrace(most); got.push([entries, more]); };
      w.away = true; put(w, "a", "0", "1", "2"); turns(w); exports(1); exports(1); put(w, "a", "3"); turns(w); exports(1); w.stop(); w.open(); exports(2);
      // (the next run has it that the first two are in a file, from the commit after them)
      same([got, has(w)], [[[1, true], [1, true], [1, true], [2, false]], "new 0 1 2 new 2 3"], "what each export had"); w.away = false; w.quiet(); w.end();
    }
    for (const how of ["it is cut", "it is not", "the cut fails"]) for (const at of ["a line", "the sync"]) {
      const w = kit.world!([copy]) as DurableWorld, exports = (): string => why(() => its(w).dr.exportTrace().entries).replace(/^Error: (the trace's file takes no more lines|the disk is full).*$/, "$1");
      let n = 0;
      w.file = (lines) => {
        let synced = lines.length, late = false;
        const no = (): never => { throw new Error("the disk is full"); };
        return {
          write: (l) => { if (l.includes('"kind":"log"') && ++n === 2) { if (at === "a line") { lines.push(l.slice(0, 40)); no(); } late = true; } lines.push(l); },
          sync: () => { if (late) { late = false; no(); } synced = lines.length; }, ...(how !== "it is not" && { cut: () => { if (how !== "it is cut") no(); lines.length = synced; } }),
        };
      };
      w.open(); put(w, "a", "0", "1"); turns(w); const got = [exports(), exports()]; put(w, "a", "2"); turns(w); got.push(exports()); w.stop(); w.open(); got.push(exports());
      const no = "the trace's file takes no more lines", cut = how === "it is cut";
      same([got, has(w)], cut ? [["the disk is full", "4", "2", "2"], "new 0 1 2 new 2"] : [["the disk is full", no, no, "6"], `new 0 ${at === "a line" ? "half" : "1"} new 0 1 2`], `the file fails at ${at}, and ${how}`); w.end();
    }
  } },
  { name: "a step on a message of a log that the host's `fresh` has refused, by a value that the instance holds or by none that is opaque, leaves nothing: its message comes again after the pause of its port, with the next value, what is behind it of its key waits, and the other keys go on", run(kit, { names }) {
    for (const [wrong, code] of [["#0", "new_not_fresh"], ["none", "not_opaque"]] as const) {
      const { w, h, its, out } = naming(kit, names), { dr } = w.its.get("names")!, told = `a step of 'a' on a message of the log of 'jobs': the step was refused: runtime_error [runtime.${code}]`;
      put(w, "a", "0"); h.go(); its.wrong = wrong; its.next = 1; put(w, "a", "1", "2"); h.go(); put(w, "b", "0"); h.go(1_500);
      same([out(), w.notices], [["a #name-1", "b #name-2"], [told]], `${code}, once: before the pause is over`); h.go(1_000);
      same([out().slice(2), w.notices.length, w.logs.stalled()], [["a #name-3", "a #name-4"], 1, []], `${code}, once: after it`);
      if (wrong !== "none") its.wrong = "#2"; its.next = Infinity; put(w, "a", "3", "4"); h.go(9_000); const [s, ...more] = w.logs.stalled();
      same([out().length, w.notices.length, s?.why, s?.times, more], [4, 2, "refused", 5, []], `${code}, for good`); its.next = 0; h.go(2_000);
      same([out().slice(4), w.logs.stalled(), h.threw], [["a #name-5", "a #name-6"], [], []], `${code}, and then a new one`);
      dr.exportTrace(); same(w.formed("names", w.lines("names")), "ok", "the trace");
    }
  } },
  { name: "RD6: the step of a timer, and that of a timeout of a contract, that waited for room and is refused then: its host has it again where he would fire it again, for a value of `fresh` that the instance holds and for an error of the clock; for another reason he has it at the next start", run(kit, { names }) {
    for (const [body, what] of [["w", "later"], ["n", "Unknown"]] as const) for (const [why, at] of [["", ""], ["#", "runtime_error [runtime.new_not_fresh]"], ["none", "runtime_error [runtime.not_opaque]"], ["throws", "runtime_error"], ["clock", "the clock is gone"]] as const) {
      const { w, h, its, out } = naming(kit, names), s = w.served[0]!, armed = (): string[] => [...w.its.get("names")!.timers.values()].map((t) => ("timer" in t ? t.timer : t.msg));
      put(w, "a", body); h.go(); w.now += 5_000; h.room = () => false;
      same([armed(), h.try(() => w.timers(s, "a")), armed(), out()], [[what], true, [], []], `${what}: it is fired, and there is no room for what it makes with the first name`);
      its.wrong = why === "#" ? `#${body}` : why; its.next = why && why !== "clock" ? 1 : 0; h.room = () => true; if (why === "clock") w.noClock = 1; h.go(1_500);
      const again = why === "#" || why === "clock";
      same([out(), armed(), w.notices.map((n) => n.split(": ").at(-1)), h.threw], [why ? [] : ["a #name-2"], again ? [what] : [], why ? [at] : [], []], `${what}, ${why || "a new name"}: once there is room`);
      if (!why) continue;
      if (!again) { for (const { dr } of w.its.values()) dr.stop(); w.logs.stop(); w.open(); }
      same([armed(), h.try(() => w.timers(s, "a")), out()], [[what], true, ["a #name-2"]], `${what}, ${why}: ${again ? "its host fires it again" : "the next start"}`);
    }
  } },
  { name: "a unit that is refused with no line: one that found no room in a log, and in process one whose line the file does not take", run(kit, { copy }) {
    const w = open(kit, [copy], { limits: { out: { largest: 300, room: { bytes: 600, policy: "refuse" } } } }), { dr } = w.its.get("copy")!;
    w.blind = true; w.holds("out", "h1"); w.logs.append("out", [{ log: "out", key: '"#z"', body: ["Entry", "#z"] }] as never);
    const unit = (): string => why(() => w.go(() => dr.receiveUnit("a", "adm", ["#0", "#1"].map((b) => ({ msg: "Put", values: [b], id: b }))).outcome)), kinds = (lines: string[]): (string | undefined)[] => lines.map((l) => (JSON.parse(l) as { kind?: string }).kind);
    put(w, "a", "w"); turns(w); const before = w.commits, first = unit();
    same([first, w.commits - before], ['"refused"', 0], "a unit of two, and there is room for one"); w.frees("out", "h1", 1);
    same(unit(), '"taken"', "and then for both"); turns(w); dr.exportTrace();
    same([kinds(w.lines("copy")), w.formed("copy", w.lines("copy"))], [[undefined, "log", "unit", "settlement"], "ok"], "the trace");
    // (in process each message is the host's: what `log on` says is that the broker gives it again)
    const lines: string[] = [], told: string[] = [];
    let at: string | undefined;
    const rt = new kit.runtime.Runtime(copy.generated, { externals: { pay: () => true, slow: () => false }, output: () => {}, onNotice: () => {}, onBreach: () => {}, onViolation: (_x, v) => { told.push(v.kind); }, trace: (l) => { if (at && l.includes(`"kind":"${at}"`)) { at = undefined; throw new Error("the disk is full"); } lines.push(l); } });
    const give = (id: string): string => why(() => rt.receive("a", "jobs", "Entry", ["#0"], { id, delivery: 1 }).outcome), five = (): string => why(() => rt.receiveUnit("a", "jobs", [0, 1, 2, 3, 4].map((k) => ({ msg: "Entry", values: [`#${k}`], id: `u${k}`, delivery: 1 }))).outcome);
    same([give("1"), (at = "delivery", give("2")), give("2"), (at = "refusal", five()), told.length, five(), told], ['"received"', "Error: the disk is full", '"received"', "StepError: the disk is full", 0, '"refused"', ["queue_full"]], "in process");
    // (the attempt that has no line told of a breach: the next line comes after it. No store has the instances of this trace)
    same([kinds(lines), open(kit, [copy]).formed("copy", lines)], [[undefined, "delivery", "delivery", "observation", "refusal"], "ok"], "the trace in process");
  } },
  { name: "a program with a log has to be given one; and no name of the host's own for its instances", run(kit, { copy }) {
    const store = (): never => { const s = new kit.store.MemoryStore(); s.fence(1); return s.view("copy") as never; };
    same(why(() => new kit.durable.DurableRuntime(copy.generated, { store: store(), generation: 1 })).includes("has 'log on jobs', and serveDurable has no log: serveFolder serves the program"), true, "without the logs");
    same(why(() => new kit.durable.DurableRuntime(copy.generated, { store: store(), generation: 1, instanceKey: (x) => `#${x}` }, { logs: { run: null as never, served: { reads: new Map([["jobs", null as never]]) } as never } })),
      "TypeError: instanceKey: the port 'jobs' reads a log, and there the key of a message is the name of its instance. Leave 'instanceKey' out, or take 'log' from that port", "with instanceKey");
  } },
];
