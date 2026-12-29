// The mutants of src/run/step.ts that no rule of frontend-rules.ts catches (sweep-rules.ts), each with its reason. `proof`:
// it is the same step function for every program the rules read, and why (`renames`: but for the names it gives). `open`: the programs of the sweep do not tell,
// or what it changes is not held here (docs/design/item9-proof.md, OI-16).
export const ACCEPTED: ({ proof: string; renames?: true; names: string[] } | { open: string; names: string[] })[] = [
  {
    proof: "what a timer's handler was called with has no port, so no send is into the conversation of its message (`by.i === j` in `sendConv`), as with `null`",
    names: [
      "handle: timer -> false (5)",
    ],
  },
  {
    proof: "the numbers of new names and identities start elsewhere: the loop still skips each one in use, so only a name is another",
    renames: true,
    names: [
      "checkReads: m = 1 -> 1 is 0",
      "checkReads: m = 1 -> 1 is 2",
      "freshId: k = 1 -> 1 is 2",
      "freshId: k = 1 -> 1 is 0",
    ],
  },
  {
    proof: "an identity in a record is found elsewhere too: a record is kept only while the client's last message or a copy in flight has its identity (tidy)",
    names: [
      "freshId: s.dd?.forEach((r) => ids.add(r.id)); -> gone",
    ],
  },
  {
    proof: "without a broker a conversation in which the client may not send its message has a full queue or a used key, and is then kept only while one of its messages is in flight (tidy): the next line then says the same",
    names: [
      "toCome: this.maySend(s, i, c) -> true",
    ],
  },
  {
    proof: "the mark of a late `Ack` is put on the message that a broker keeps (`c.rd`), and only a delivery on a port with a broker sets that; no program here has one. With a broker the condition matters, and sweep-broker.ts runs the mutant: a lost answer that is not late would be one that may still come",
    names: [
      "stepConv: late -> true",
    ],
  },
  {
    proof: "only a broker keeps a message (`rd`), and no program here has one; and no used key is null, so the key null is free",
    names: [
      "freeKey: c.k === k -> true",
      "toCome: this.kind[i] === \"keyed\" -> false",
    ],
  },
  {
    proof: "only a provides port has used keys (RR6), and a keyed one is of a component without instances: no state of it has the key of an instance, and no used key is undefined",
    names: [
      "toCome: this.kind[i] === \"inst\" -> true",
    ],
  },
  {
    proof: "a number or a boolean has no values of its own (Object.values gives none), and null does not get here",
    names: [
      "textsIn: typeof x === \"object\" -> true",
    ],
  },
  {
    proof: "an identity is used once in a state (freshId), so a record with it is of that port and conversation; and a message without one finds no record",
    names: [
      "deliver: p.dedup && head.id !== undefined -> true",
      "deliver: p.dedup -> true",
      "deliver: r.p === i -> true",
      "deliver: r.p === i && r.k === (conv ? conv.k : null) -> true",
      "deliver: r.k === (conv ? conv.k : null) -> true",
    ],
  },
  {
    proof: "a refusal changes nothing on a port that is not a request port, the only kind that gets here: a request always finds its transition (11.1)",
    names: [
      "deliver: refused(); -> gone (3)",
    ],
  },
  {
    proof: "this checks an action that a caller made up (viz run, the runtime). The search asks only for actions that are listed, and the rules hold the list",
    names: [
      "allowed: !p.from -> true",
      "stepConv: a.type === \"env_send\" -> true (2)",
    ],
  },
  {
    proof: "the one conversation of an exchange has the key null, and is found by it as well; and any place below 0 is none",
    names: [
      "convIndex: this.kind[i] === \"exchange\" -> false",
      "convIndex: -1 -> 1 is 2",
    ],
  },
  {
    proof: "a port that has one conversation compares its bound with the number of the others that are open, which is 0; and the one opened is marked open by the next statement",
    names: [
      "max: this.kind[i] === \"keyed\" -> true",
      "max: this.kind[i] === \"keyed\" ? this.ports[i].max! : 1 -> 1 is 2",
      "sendConv: x.o === 1 -> 1 is 2",
      "sendConv: o: 1 -> 1 is 2",
      "sendConv: o: 1 -> 1 is 0",
    ],
  },
  {
    proof: "the statement gives a field the value it has: a plain port has no conversations, and a side with no conversation, or at the first state, is there already",
    names: [
      "tidy: return; -> gone",
      "tidy: this.kind[i] === \"plain\" -> false",
      "tidy: x.o === 1 -> true",
      "tidy: x.ev !== c.initial -> true",
    ],
  },
  {
    proof: "the scratch of 'only if' is read by 'only if' alone, whose monitor is a number that no other form moves",
    names: [
      "constructor: pr.p.k === \"only_if\" -> true",
      "step: this.onlyIf -> true",
    ],
  },
  {
    proof: "a form that does not have the part: only 'precedes each' and 'respond' may bind a value (a type rule), only 'never' and 'at_most' have a scope, only 'precedes' has 'first', the timed forms are told apart before this one, and an answer owed with no bound keeps no instant",
    names: [
      "constructor: p.k === \"precedes\" -> true",
      "constructor: p.each -> true",
      "alarms: pr.p.within === undefined -> false",
      "arrayMonitor: p.k === \"precedes\" -> true",
      "arrayMonitor: (p.k === \"never\" || p.k === \"at_most\") -> true",
      "bindTypes: p.each -> true",
      "bindTypes: p.k === \"precedes\" -> true",
      "judgeTimed: p.k === \"at_most\" -> true",
      "judge: p.k === \"precedes\" -> true (2)",
    ],
  },
  {
    proof: "a property that watches no key has null for it, and no event has the key null",
    names: [
      "observeOne: !!pr.forEach && (m as Value[])[0] === 1 -> true",
      "observeOne: (m as Value[])[0] === 1 -> true",
      "observeOne: m[0] === 1 -> true",
      "observeOne: watching -> true",
    ],
  },
  {
    proof: "without a 'for each' property the loop below finds none; and a value of another kind has a type of another name",
    names: [
      "introduce: (a.type !== \"env_send\" && a.type !== \"read\") || !this.service.properties.some((pr) => p... -> false",
      "introduce: return; -> gone",
      "introduce: !this.service.properties.some((pr) => pr.forEach) -> false",
      "introduce: t.k !== \"opaque\" -> false",
      "introduce: t.k !== \"opaque\" || v === null -> false",
    ],
  },
  {
    proof: "what is not an opaque value adds nothing: the values of a list are its elements, a scalar has none, and a value of an enum is one more new value to a read",
    names: [
      "opaqueIn: x.startsWith(\"#\") -> true",
      "opaqueIn: Array.isArray(x) -> false",
      "opaqueIn: typeof x === \"object\" -> true",
    ],
  },
  {
    proof: "a read never has the name of a message of its contract (a type rule), and is looked for by its name",
    names: [
      "constructor: e.dir === \"@\" -> true",
    ],
  },
  {
    proof: "the empty places come first, in every state: the first one taken away is an empty one while there is one, and the order is kept without sorting",
    names: [
      "judgeTimed: full -> true (2)",
      "judgeTimed: y === null -> false",
      "judgeTimed: y === null ? 1 : 0 -> 1 is 0",
      "judgeTimed: tc.sort((x, y) => (x === null ? -1 : y === null ? 1 : 0)); -> gone",
      "judgeTimed: y === null -> true",
      "judgeTimed: y === null ? 1 : 0 -> 1 is 2",
      "judgeTimed: y === null ? 1 : 0 -> 0 is 1",
    ],
  },
  {
    proof: "an amount without a value is a count, which does not read it; and no number is beyond a bound that is not there, nor is no value beyond one",
    names: [
      "judge: a.x === undefined -> false",
      "judge: a.bound !== undefined -> true",
      "judge: a.bound !== undefined && x !== null -> true",
    ],
  },
  {
    proof: "a field that is not there is the same as one that is undefined; and only a message with a record compares the port of its handler",
    names: [
      "handle: -1 -> 1 is 2",
      "handle: timer -> false",
      "handle: -1 -> 1 is 0",
      "handle: what.key !== undefined -> true",
      "handle: n.ik !== undefined -> true",
    ],
  },
  {
    proof: "an answer is added only by a pure external, and a program with one has a memo in every state",
    names: [
      "handle: done.px -> true",
    ],
  },
  {
    proof: "a message without an instant keeps its values, one by one",
    names: [
      "deliver: this.timed && fields.some((f) => f.type.k === \"time\") -> true",
      "deliver: fields.some((f) => f.type.k === \"time\") -> true",
      "deliver: f.type.k === \"time\" -> true",
      "deliver: timeFields -> true",
    ],
  },
  {
    proof: "a full queue has a message, and with one in flight both answers are yes on the next line",
    names: [
      "toCome: used(s.ci[i]) < p.contract.queue -> true",
      "toCome: used(s.ci[i]) < p.contract.queue -> <=",
    ],
  },
  {
    proof: "a state that owes a reply has two, its reply and the one after 'else' (a type rule)",
    names: [
      "checkState: outs.length > 0 -> 0 is 1",
    ],
  },
  {
    proof: "a cache of the states whose reads were checked: a read is a function of the variables and of the key, so only the time changes",
    names: [
      "checkReads: this.readsDone.has(at) -> false",
      "checkReads: this.readsDone.size >= 100_000 -> 100000 is 100001",
      "checkReads: this.readsDone.size >= 100_000 -> true",
      "checkReads: this.readsDone.size >= 100_000 -> 100000 is 99999",
      "checkReads: this.readsDone.add(at); -> gone",
    ],
  },
  {
    proof: "only a client's side keeps its last message (step 'env_send'), so a port of a backend has none to send again",
    names: [
      "enabled: p.provided -> true",
      "enabledConv: p.provided -> true",
    ],
  },
  {
    proof: "a message is given an identity when it is copied, so no copy is without one, and none is found for a message that has none",
    names: [
      "orphan: m.id === undefined -> false",
      "orphan: return; -> gone (2)",
    ],
  },
  {
    open: "no program has dates, a timeline or an instant given by a caller",
    names: [
      "outOfWindow: k < fields.length -> false",
      "outOfWindow: k = 0 -> 0 is 1",
      "constructor: note(v.type); -> gone",
      "constructor: note(f.type); -> gone",
      "constructor: this.clocks = this.dclocks.length ? new Clocks(this.dclocks) : null; -> gone",
      "invariants: s.dk?.h.forEach((h, i) => { if (h !== null) out.push({ h, b: 0, what: `the unit of ${th... -> gone",
      "enabled: s.tl -> true",
      "enabled: this.dclocks.forEach((c, i) => { if (s.dk!.t[i] < this.clocks!.last[i]) out.push({ type... -> gone",
      "step: this.lsym = n.tl && opts.lines ? opts.lines(n) : null; -> gone",
      "step: n.tl -> true",
      "step: this.lsym = outer.lsym; -> gone",
      "outOfWindow: t.k !== \"date\" -> false",
      "deliver: t = 0 -> 0 is 1",
      "deliver: n.tl -> true",
      "deliver: n.tl && fields.some((f) => f.type.k === \"timeline\") -> true",
    ],
  },
  {
    open: "no program has a timeout of a contract",
    names: [
      "invariants: s.cv?.forEach((cs, i) => cs.forEach((c) => { if (c.te === undefined || c.te === null) r... -> gone",
      "enabled: s.cv?.forEach((cs, i) => cs.forEach((c) => { if (c.te === undefined || c.te === null) r... -> gone",
      "enter: !this.timed -> true",
      "enter: delete c.te; -> gone",
      "tidy: delete x.te; -> gone",
    ],
  },
  {
    open: "no program has an external or a broker",
    names: [
      "handle: idx = 0 -> 0 is 1",
      "handle: cut = false -> false is true",
      "handle: e instanceof NeedChoice -> true",
      "handle: nextCall = 0 -> 0 is 1",
      "handle: nextCall < calls.length -> <=",
      "handle: nextCall < calls.length -> true",
      "freshId: add(c.rd ?? null); -> gone",
    ],
  },
  {
    open: "no program has a run of more than 12 external results: test/collections.ts and test/d6.ts catch both ways (the rebuild of a counterexample past the cut, and the cut)",
    names: [
      "step: this.uncut = !!opts.uncut; -> gone",
      "step: !!opts.uncut -> true",
      "step: !opts.uncut -> false",
    ],
  },
  {
    proof: "`step` sets `uncut` before anything reads it, so its value at the start, and what the step before left, are never read; none of these programs has a host whose answer takes a step inside one",
    names: [
      "Semantics: private uncut = false; -> false is true",
      "step: this.uncut = outer.uncut; -> gone",
    ],
  },
  {
    open: "no program has a memo of 64 answers, from which on what it holds is read from an index",
    names: [
      "pastOf: this.opts.keepMemo -> true",
    ],
  },
  {
    open: "no program has a collection, or a loop whose order is chosen",
    names: [
      "Order: this.list.length > 0 || this.fork -> false",
      "Order: this.list.length > 0 || this.fork || !!this.follow -> false",
      "entryTimersOf: v.type.k === \"map\" -> true",
      "step: this.ord = new Order(a.order ?? [], !!opts.fork, !!opts.everyOrder, opts.follow); -> gone",
      "step: !opts.fork -> true (2)",
      "step: !opts.everyOrder -> true",
      "step: !!opts.fork -> false (2)",
      "step: !!opts.everyOrder -> false",
      "step: this.ord = outer.ord; -> gone",
      "handle: ord && ord.chooses -> false",
      "Order: private k = 0; -> 0 is 1",
      "Order: this.list.length > 0 -> 0 is 1",
      "Order: this.fork -> false",
      "Order: this.list.length > 0 -> >=",
    ],
  },
  {
    open: "no program has 'reorder' or 'order none', without which a copy is always behind its original",
    names: [
      "outOfOrder: this.budget(s, \"reorder\", i) >= 0 -> 0 is 1",
      "take: k > 0 -> 0 is 1",
      "take: m.d -> true",
      "take: m.d -> false",
      "take: o >= 0 -> 0 is 1",
      "enabled: this.unordered(s, i, s.ci[i], s.co[i], {}, out); -> gone",
      "original: m.id === undefined -> true",
    ],
  },
  {
    open: "no program has a 'provides' port without request clauses",
    names: [
      "stepConv: !p.provided -> true (2)",
      "stepPlain: !p.provided -> true (2)",
      "deliver: isRR(p) -> false",
      "deliver: !isRR(p) -> false",
      "handle: j === i -> true",
      "handle: rec && j === i && (this.kind[i] !== \"keyed\" || r.ev.key === rec.conv!.k) -> false",
      "handle: rec -> true",
      "handle: (this.kind[i] !== \"keyed\" || r.ev.key === rec.conv!.k) -> true",
      "handle: r.ev.key === rec.conv!.k -> false",
      "sendPlain: isRR(pj) -> true",
      "sendConv: isRR(pj) -> true",
    ],
  },
  {
    open: "no step runs inside another one, as a host's answer may do",
    names: [
      "step: this.ck = outer.ck; -> gone",
      "step: this.seenC = outer.seenC; -> gone",
      "step: this.passed = outer.passed; -> gone",
    ],
  },
  {
    open: "-0, which only a host gives",
    names: [
      "deliver: y === 0 -> false",
    ],
  },
  {
    open: "the text of a message, not a verdict",
    names: [
      "step: r.k === \"violation\" && r.kind === \"property\" && r.message === undefined -> true",
      "step: r.k === \"violation\" && r.kind === \"property\" -> true",
      "step: r.kind === \"property\" -> true",
      "step: r.k === \"violation\" -> true",
      "step: note -> true",
      "amountText: a.x !== undefined -> true",
      "amountText: a.bound !== undefined -> false",
      "amountText: a.x !== undefined -> false",
    ],
  },
  {
    open: "the resource limit on the arguments of the reads, which no program reaches",
    names: [
      "constructor: t.k === \"opaque\" || t.k === \"ordered\" -> true (3)",
      "constructor: t.k === \"opaque\" || t.k === \"ordered\" -> false (2)",
      "constructor: t.k === \"opaque\" || t.k === \"ordered\" -> true (2)",
      "constructor: this.growing = [...this.reads.values()].map((r) => ({ read: r.name, kinds: r.params.fla... -> gone",
      "constructor: t.k === \"opaque\" -> false (2)",
      "constructor: r.params.reduce((x, { type: t }) => (t.k === \"opaque\" || t.k === \"ordered\" ? x : x * do... -> 1 is 0",
      "constructor: r.params.reduce((x, { type: t }) => (t.k === \"opaque\" || t.k === \"ordered\" ? x : x * do... -> 1 is 2",
      "domainSize: t.hi - t.lo + 1 -> 1 is 0",
      "domainSize: t.hi - t.lo + 1 -> 1 is 2",
      "domainSize: t.hi - t.lo + 1 -> -",
    ],
  },
  {
    open: "how the variables are copied, which test/share.ts and test/clone.ts hold",
    names: [
      "constructor: this.ownVars = isOwnComponent(impl as ComponentImpl); -> gone",
    ],
  },
  {
    open: "no program here has a broker: the gates of sweep-broker.ts catch it",
    names: [
      "sendConv: late && !c.gu -> true",
      "sendConv: late -> true",
      "passesLate: !!c.rd?.l && !c.rd.g && !!c.co.length && !c.co[0].g -> true",
      "passesLate: !!c.rd?.l && !c.rd.g -> true",
      "enabledConv: c.co.forEach((_m, index) => { if (this.timeEnds(i, c.co, index)) out.push({ type: \"lose... -> gone",
      "handle: timer -> true (5)",
      "sendConv: snd.msg === \"Ack\" -> true",
      "awaits: c.o === 0 -> 0 is 1",
      "awaits: c.o === 0 -> true",
      "constructor: this.varTypes = new Map((decl?.vars ?? []).map((v) => [v.name, v.type])); -> gone",
      "deliver: a.late -> true",
      "deliver: f.type.k === \"timeline\" -> true",
      "deliver: lineFields -> true",
      "enabledConv: this.backs(s, i, open.length, values, out); -> gone",
      "enabledConv: this.noPlace(s, i, c) -> true",
      "enabledConv: this.unordered(s, i, this.noPlace(s, i, c) ? [] : c.ci, c.co, this.keyProp(i, c.k), out); -> gone",
      "noPlace: c.o === 0 -> 0 is 1",
      "noPlace: c.o === 0 -> true",
      "sendConv: this.brokerOf(pj.name) && settles(snd.msg) -> true",
      "sendConv: this.brokerOf(pj.name) -> true (2)",
      "settleFirst: !this.opts.brokerSearch -> false",
      "settleFirst: !this.opts.brokerSearch || !searchHooks.first -> false",
      "settleFirst: !this.opts.brokerSearch || !searchHooks.first || this.timed -> false",
      "settleFirst: !this.opts.brokerSearch || !searchHooks.first || this.timed || !this.service.broker -> false",
      "step: r.k === \"ok\" -> true (2)",
      "stepConv: (a.type === \"redeliver\" || a.type === \"resend\") -> true",
      "stepConv: a.type === \"resend\" -> false",
      "stepConv: c.rd && this.brokerOf(p.name) -> true",
      "tidy: x.mv === c.initial -> true",
      "tidy: x.o === 1 && x.mv === c.initial -> true",
      "tidy: x.o === 1 -> 1 is 0 (2)",
      "tidy: x.o === 1 -> 1 is 2 (2)",
    ],
  },
  {
    open: "no program here has a broker, and the gates of sweep-broker.ts do not catch it: BROKER_ACCEPTED has the reason",
    names: [
      "awaits: !!c.rd -> true",
      "awaits: !c.rd -> false",
      "deliver: bk -> true (2)",
      "deliver: conv && this.brokerOf(p.name) -> true",
      "deliver: conv -> true (3)",
      "deliver: conv -> true (9)",
      "deliver: this.brokerOf(p.name) -> true",
      "due: n !== undefined && !!c.rd -> true",
      "due: n !== undefined -> true",
      "enabledConv: cs.some(awaits) -> true",
      "enabledConv: this.brokerOf(port) -> true",
      "ends: !!c.rd -> true",
      "ends: !c.rd -> false",
      "forgetsAt: !!bk -> true",
      "forgetsAt: !bk -> false",
      "room: this.kind[i] !== \"keyed\" -> false",
      "step: this.service.broker -> true",
      "stepConv: !awaits(c) -> false",
      "stepConv: c.rd -> true",
      "tidy: !!bk -> true",
      "tidy: !bk -> false",
      "tidy: bk -> true",
      "tidy: c.k === r.k -> true",
      "tidy: delete x.gu; -> gone",
      "tidy: x.o === 1 -> true (2)",
    ],
  },
  {
    open: "a state without records gets a key `dd` with no value, which no print of a state shows: test/share.ts catches it (\"a step without records writes them all the same\")",
    names: [
      "sendConv: kept !== done.dd -> true (2)",
    ],
  },
  {
    open: "only the runtime gives `passed`: test/peer-worlds.ts catches it (\"keyed, required, 2 1 1, the runtime itself\")",
    names: [
      "step: this.passed = opts.passed; -> gone",
    ],
  },
];

/** The class of a mutant that the gates of sweep-broker.ts do not stop (there) */
export type Class = "no effect" | "cost" | "loss" | "other";
/** The mutants of src/run/step.ts that no gate of sweep-broker.ts stops, each with its class and its reason */
export const BROKER_ACCEPTED: { class: Class; why: string; names: string[]; /** no proof covers it whole */ proof?: "tested, not proved" }[] = [
  {
    class: "no effect", why: "a record of the id of a job is a record of that job, and so of its key: a new id is one that no message and no record of any port has (`freshId`)",
    names: [
      "withAck: r.k === k -> true",
      "withAck: r.p === p && r.k === k -> true",
    ],
  },
  {
    class: "no effect", why: "a state without records gets a key `dd` with no value, which no print of a state shows; test/share.ts catches it (\"a step without records writes them all the same\")",
    names: [
      "sendConv: kept !== done.dd -> true (2)",
    ],
  },
  {
    class: "no effect", why: "an answer that has no `id` is copied once more, and is the same",
    names: [
      "gone: m.id !== undefined -> true",
    ],
  },
  {
    class: "cost", why: "the broker takes the stale first message past a late `Ack` at the cost of a `reorder`: a stale message settles nothing and leaves the mark when it is taken as it comes, so this only spends the budget",
    names: [
      "passesLate: !c.co[0].g -> true",
    ],
  },
  {
    class: "no effect", why: "`awaits`, `due` and `ends` ask of a conversation out of the component whether the broker keeps a message of it: one with nothing on its way, and no such message, is not in a state (tidy), and only a kept message has a count `nk`, where `dead_letter N` has N from 1",
    names: [
      "awaits: !!c.rd -> true",
      "awaits: !c.rd -> false",
      "due: n !== undefined && !!c.rd -> true",
      "due: n !== undefined -> true",
      "ends: !!c.rd -> true",
      "ends: !c.rd -> false",
    ],
  },
  {
    class: "no effect", why: "only a port with a broker keeps a message (`rd`), and only a keyed port or one of instances, whose messages have a conversation, has a broker",
    names: [
      "deliver: conv && this.brokerOf(p.name) -> true",
      "deliver: conv -> true (3)",
      "deliver: this.brokerOf(p.name) -> true",
      "deliver: conv -> true (9)",
      "deliver: bk -> true (2)",
      "enabledConv: this.brokerOf(port) -> true",
      "tidy: !!bk -> true",
      "tidy: !bk -> false",
    ],
  },
  {
    class: "no effect", why: "an answer to a message that the broker no longer keeps has the mark `g` (`gone`), and the line before has returned for it",
    names: [
      "stepConv: c.rd -> true",
    ],
  },
  {
    class: "no effect", why: "a shorter way to the same: without a waiting conversation the filter keeps them all, without a broker `kinds` forgets nothing, and a conversation that the component is out of has nothing left to end",
    names: [
      "enabledConv: cs.some(awaits) -> true",
      "step: this.service.broker -> true",
      "tidy: x.o === 1 -> true (2)",
    ],
  },
  {
    class: "no effect", why: "an identity is used once in a state (freshId), so a record with it is of that conversation",
    names: [
      "tidy: c.k === r.k -> true",
    ],
  },
  {
    class: "no effect", why: "only the runtime gives `passed`: test/peer-worlds.ts catches it (\"keyed, required, 2 1 1, the runtime itself\")",
    names: [
      "step: this.passed = opts.passed; -> gone",
    ],
  },
  {
    class: "no effect", why: "no program of the gates has a run of more than 12 external results: test/collections.ts and test/d6.ts catch both ways; and `step` sets `uncut` before anything reads it",
    names: [
      "Semantics: private uncut = false; -> false is true",
      "step: this.uncut = !!opts.uncut; -> gone",
      "step: !!opts.uncut -> true",
      "step: !opts.uncut -> false",
      "step: this.uncut = outer.uncut; -> gone",
    ],
  },
  {
    class: "no effect", why: "what is put back is read by a step that another one runs inside, and here none does: no gate has a host whose answer takes a step, and the runtime takes none in `letter`",
    names: [
      "step: this.passed = outer.passed; -> gone",
      "letter: this.ck = outer.ck; -> gone",
      "letter: this.seenC = outer.seenC; -> gone",
    ],
  },
  {
    class: "no effect", why: "more is made than is read: only 'only if' reads the scratch, only a service with time reads the clock, and no property has the name undefined",
    names: [
      "letter: this.onlyIf -> true",
      "letter: this.timed -> true",
      "letter: violated.length -> true",
    ],
  },
  {
    class: "no effect", why: "not held here: an `env_send` beyond the bound is an error of who asks for it, since no search offers it",
    names: [
      "stepConv: !awaits(c) -> false",
    ],
  },
  {
    class: "other", why: "the mark `gu` is read only while the component is in the conversation, and each way in writes it again (`deliver`, `sendConv`): only the form of the state is another",
    names: [
      "tidy: delete x.gu; -> gone",
      "tidy: delete x.gu; -> gone (2)",
      "gone: c.o === 1 -> true",
    ],
  },
  {
    class: "other", why: "with no `dup` left nothing sends `last` again, on any port: only the form of the state is another",
    names: [
      "tidy: bk -> true",
    ],
  },
  {
    class: "cost", why: "a port of instances has one conversation for each: the bound of Lemma C, which is not less than one, is another number of the same",
    names: [
      "room: this.kind[i] !== \"keyed\" -> false",
    ],
  },
  {
    class: "cost", why: "more returns, of messages that a port with no broker forgot: none is forgotten there, and a counterexample with one is not a run of `viz run`, which the search looks at (`retrace`)",
    names: [
      "forgetsAt: !!bk -> true",
      "forgetsAt: !bk -> false",
    ],
  },
  {
    class: "loss", why: "the second of two messages with one text, on a port with a broker. No run is known that has another end without it, and there is no proof that there is none (docs/design/reorder-takes.md, after Lemma R2), so it is listed: test/broker-ledger.ts holds that it is (`seconds`)",
    names: [
      "apart: j === 1 -> 1 is 0",
      "apart: j === 1 -> 1 is 2",
      "apart: (j === 1 && head) -> false",
      "unordered: !this.brokerOf(port) -> true",
      "unordered: !!this.brokerOf(port) -> false",
    ],
  },
  {
    class: "loss", why: "the rule of a queue without order, where the order counts: test/reorder.ts catches it (`the rule until 0.1.2`)",
    names: [
      "unordered: this.ports[i].contract.orderNone -> true",
    ],
  },
  {
    class: "loss", why: "no program of this sweep needs a take from the third place on a port with a broker: test/share.ts holds which takes `apart` lists, and test/reorder.ts what they are needed for on other ports",
    names: [
      "apart: text !== (was ?? JSON.stringify(qu[j - 1])) -> false",
    ],
  },
  {
    class: "no effect", why: "which text a message is compared with, and whether index 1 is listed on a port with no broker: held by test/share.ts, which compares the takes that `apart` leaves out with the queues that they leave",
    names: [
      "apart: j - 1 -> 1 is 0",
      "apart: j - 1 -> +",
      "apart: j - 1 -> 1 is 2",
      "apart: was = text; -> gone",
      "apart: head -> true",
    ],
  },
  {
    class: "cost", why: "a take listed whose queue is that of the take before it, or index 0 once more: test/share.ts holds that neither is",
    names: [
      "apart: j = 1 -> 1 is 0",
      "apart: j === 1 -> true",
      "unordered: this.ports[i].contract.orderNone -> false",
      "apart: (j === 1 && head) || text !== (was ?? JSON.stringify(qu[j - 1])) -> true",
    ],
  },
  {
    class: "loss", why: "the same step under another number: `from` is only asked whether it is there, and whether it is below 0",
    names: [
      "enabledConv: -1 -> 1 is 2",
      "backs: -1 -> 1 is 2",
    ],
  },
  {
    class: "loss", why: "the hook is of the tests, and is always on in the product: with it on this is the same, and with it off the search that takes nothing first is compared with itself",
    names: [
      "settleFirst: !searchHooks.first -> false",
    ],
  },
  {
    class: "loss", why: "one answer alone is on its way when it is taken first, with nothing on the way to the component: there is no other to change places with, so Lemma T holds with `order none` too",
    names: [
      "settleFirst: p.contract.orderNone -> false",
    ],
  },
  {
    class: "loss", why: "not held: the guard of Lemma T for a service with time. No program here has another result, or lacks a run, without it, and there is no proof that it is not needed",
    names: [
      "settleFirst: this.timed -> false",
    ],
  },
  {
    class: "loss", why: "not held: a late copy of a message forgotten whole. No run of 800 random programs with a `dup` lacks one: a new message, or one sent again, is seen to do the same. That it always is has no proof",
    names: [
      "backs: !isDeliver(p) -> false",
      "backs: n !== undefined -> true",
      "backs: n === undefined -> false",
      "backs: start: true -> true is false",
    ],
  },
  {
    class: "loss", why: "not held: a name that only places of another type have is not given to a key that returns (Lemma U gives it a new one). No run of the programs here lacks it",
    names: [
      "unwatched: !s.wk?.[i].includes(v) -> false",
    ],
  },
  {
    class: "loss", why: "the moves of a timeline, which are no rule of a broker: test/timeline-zones.ts catches it (\"back 6 max 1 catches the program that assumes growth\", and the same with 1)",
    names: [
      "enabled: out.push({ type: \"move\", line: l.name, delta: d }); -> gone",
      "enabled: s.tl!.r[i] > 0 -> false",
      "enabled: d >= 1 -> 1 is 2",
      "enabled: d >= 1 -> >",
      "enabled: out.push({ type: \"move\", line: l.name, delta: -d }); -> gone",
      "enabled: s.tl!.r[i] > 0 -> 0 is 1",
      "enabled: d >= 1 && d <= l.R -> false",
      "enabled: d <= l.R -> <",
    ],
  },
  {
    class: "loss", why: "the days of a zone, which are no rule of a broker: test/date-clock.ts catches it (\"the formula with end - begin and end - now(Day) swapped is caught\")",
    names: [
      "enabled: this.dclocks.forEach((c, i) => { if (s.dk!.t[i] < this.clocks!.last[i]) out.push({ type... -> gone",
      "enabled: s.dk!.t[i] < this.clocks!.last[i] -> false",
      "enabled: out.push({ type: \"tick\", date: c.name }); -> gone",
    ],
  },
  {
    class: "loss", why: "the search takes a move forward by any amount, whatever the number says: only what `viz run --seed` lists is another",
    names: [
      "enabled: [1] -> 1 is 2",
      "enabled: [1] -> 1 is 0",
    ],
  },
  {
    class: "cost", why: "more returns (each has the mark `from`): a violation or a goal that needs one is given only when a run of `viz run` has it, and the second search, which forgets nothing, decides otherwise (Lemma R; Lemma U for a name of another type). Whether a state is quiet is not read from this list of actions (`toCome`)",
    names: [
      "enabledConv: this.hasKey(s, i, k) -> true",
      "backs: n === undefined || (x as { nk: number }).nk <= n -> true",
      "backs: !isDeliver(p) || (n !== undefined && (x as { nk: number }).nk > n) -> true",
      "backs: (x as { nk: number }).nk > n -> >=",
      "backs: (x as { nk: number }).nk > n -> true",
      "unwatched: (!s.wk?.[i].includes(v) || this.hasKey(s, i, v)) -> true",
      "unwatched: present.has(v as string) -> true",
      "hasKey: t.k === \"opaque\" && t.name === (key as { name: string }).name -> true",
      "hasKey: t.name === (key as { name: string }).name -> true",
      "hasKey: !!m && m.a.some((v, x) => v === k && mine(this.ports[j].contract.messages.get(m.m)!.fie... -> true",
      "hasKey: m.a.some((v, x) => v === k && mine(this.ports[j].contract.messages.get(m.m)!.fields[x].... -> true",
      "hasKey: mine(this.ports[j].contract.messages.get(m.m)!.fields[x].type) -> true",
      "hasKey: v === k && mine(this.ports[j].contract.messages.get(m.m)!.fields[x].type) -> true",
      "hasKey: v === k -> true",
      "hasKey: (typeof v !== \"string\" || mine(this.varTypes.get(name) ?? key)) -> true",
      "hasKey: Object.entries(s.v).some(([name, v]) => has(v) && (typeof v !== \"string\" || mine(this.v... -> true",
      "hasKey: has(v) && (typeof v !== \"string\" || mine(this.varTypes.get(name) ?? key)) -> true",
      "hasKey: has(v) -> true",
      "hasKey: (c.k === k && mine(this.ports[j].contract.key?.type ?? key)) || [...c.ci, ...c.co, c.la... -> true",
      "hasKey: c.k === k -> true",
      "hasKey: mine(this.ports[j].contract.key?.type ?? key) -> true",
      "hasKey: s.cv!.some((cs, j) => cs.some((c) => (c.k === k && mine(this.ports[j].contract.key?.typ... -> true",
      "hasKey: [s.ci, s.co].some((qs) => qs.some((q, j) => q.some((m) => inMsg(j, m)))) || s.last.some... -> true",
      "recalls: (seen.get(id) ?? 0) + 1 -> 1 is 2",
      "recalls: seen.get(id) ?? 0 -> 0 is 1",
      "recalls: n === undefined -> false",
      "recalls: return; -> gone (2)",
      "recalls: seen.delete(id); -> gone",
      "recalls: n > searchHooks.many -> >=",
    ],
  },
  {
    class: "cost", why: "a larger bound of the conversations in progress: Lemma C says that its own is enough, and with none the runs are those of the broker too. (`c.last` is there only while a `dup` is left, so `room` alone says the same as `room && dup`)",
    names: [
      "room: f.kind === \"dup\" && f.ports.includes(i) ? Number(f.n) : 0 -> 0 is 1",
      "room: f.ports.includes(i) -> true",
      "recalls: open < this.room(i) -> <=",
      "recalls: open < this.room(i) -> true",
      "recalls: (room || this.spent(p.name, c)) -> true",
    ],
  },
  {
    class: "cost", why: "one step more, which `viz run` has too: an answer to a message that the broker no longer keeps may be lost, and to take it changes nothing either (Lemma T)",
    names: [
      "settleFirst: c.rd && !c.co[0].g -> true",
    ],
  },
  {
    class: "loss", why: "the last message of a port gives its name to nothing but a copy of it (`resend`), which takes no place. Nothing was sent on the port after it, so the copy could be made just after the message, with the same `dup`, and would stand at the same place of the queue: in that run the name is in the queue, and the key comes back",
    names: [
      "hasKey: s.last.some((m, j) => inMsg(j, m)) -> false",
    ],
  },
  {
    class: "no effect", why: "the first round of the loop runs with any number below 0",
    names: [
      "answersCross: -1 -> 1 is 2",
    ],
  },
  {
    class: "other", why: "a mark (`d`, `g`, `l`, `gu`) is there or not: each place that asks for it asks that alone, and never its number",
    names: [
      "stepConv: qu.at(-1)!.g = 1 -> 1 is 2",
      "stepConv: c.ci.at(-1)!.g = 1 -> 1 is 2",
      "deliver: conv!.co.at(-1)!.g = 1 -> 1 is 2",
      "deliver: conv.gu = 1 -> 1 is 2",
      "sendConv: c.gu = 1 -> 1 is 2",
      "sendConv: 1 as const -> 1 is 2",
      "sendConv: 1 as const -> 1 is 2 (2)",
      "gone: g: 1 -> 1 is 2 (2)",
      "take: d: 1 -> 1 is 2",
      "copyOf: d: 1 -> 1 is 2",
      "gone: c.gu = 1 -> 1 is 2",
    ],
  },
  {
    class: "other", why: "a mark (`d`, `g`, `l`, `gu`) is there or not: each place that asks for it asks that alone, and never its number. The number is in the text of the state alone, so the search may look at one state twice",
    names: [
      "recall: 1 as const -> 1 is 2",
    ],
  },
  {
    class: "no effect", why: "`c.last` is there for each waiting message of the port or for none: each send of the peer writes it, and `tidy` takes it from all of them with the last `dup`",
    names: [
      "kindText: !!c.last -> false",
      "kindText: !!c.last -> true",
      "kindText: !c.last -> false",
      "kindText: !c.last -> true",
    ],
  },
  {
    class: "no effect", why: "with `dead_letter` each waiting message has its count, and without it none has",
    names: [
      "kindText: c.nk ?? 0 -> 0 is 1",
    ],
  },
  {
    class: "no effect", why: "an id is of one message in the whole state (`freshId`), so it finds the record alone, and a record is a list of answers, which no number is equal to",
    names: [
      "kindText: r.k === null -> true",
      "kindText: r.p === i -> true",
      "kindText: r.p === i && r.k === null -> true",
      "kindText: s.dd?.find((r) => r.p === i && r.k === null && r.id === c.rd!.id)?.r.map((m) => m.m) ?? 0 -> 0 is 1",
      "recall: r.k === null -> true",
      "recall: r.p === i -> true",
      "recall: r.p === i && r.k === null -> true",
    ],
  },
  {
    class: "no effect", proof: "tested, not proved", why: "the text of a kind says less of the `dedup` record, so messages alike but for it are counted as one kind: no program was found whose result it changes. Lemma D of docs/design/f9-redelivery-proof.md proves it for a port without `dup`; with one it is open (J10 there)",
    names: [
      "kindText: r.id === c.rd!.id -> true",
      "kindText: r.p === i && r.k === null && r.id === c.rd!.id -> false",
      "kindText: r.p === i && r.k === null && r.id === c.rd!.id -> true",
    ],
  },
  {
    class: "no effect", why: "no port of a contract with `order none` is in a `reorder` budget (the typechecker), so there is none to spend",
    names: [
      "take: !this.ports[i].contract.orderNone -> true",
    ],
  },
  {
    class: "no effect", why: "a message that is no copy finds no other with its id that is none",
    names: [
      "take: m.d -> true",
    ],
  },
  {
    class: "no effect", why: "`c.last` is there only while a `dup` is left (`tidy`), and a message with no way to come back has none to list",
    names: [
      "recalls: this.budget(s, \"dup\", i) >= 0 -> true",
      "recalls: dup -> true",
      "recalls: !types.length -> false",
      "recalls: return; -> gone (3)",
    ],
  },
  {
    class: "no effect", why: "the next lines write the same: the count of a `redeliver` is at most `N`, no number is over a count that is not there, and `tidy` takes the component out of a conversation that is at its start",
    names: [
      "recall: type === \"resend\" && nk !== undefined -> true",
      "recall: type === \"resend\" -> true",
      "recall: nk !== undefined -> true",
      "recall: o: 0 -> 0 is 1",
    ],
  },
  {
    class: "no effect", why: "the line after it writes `c.o = 1` for a conversation just made too",
    names: [
      "sendConv: o: 1 -> 1 is 0",
      "sendConv: o: 1 -> 1 is 2",
    ],
  },
  {
    class: "no effect", why: "only `>= 0` is asked of the place that is not there, and a queue has no copy of a message without an id",
    names: [
      "original: -1 -> 1 is 2",
    ],
  },
  {
    class: "other", why: "the names of forgotten messages, which only the replay of a counterexample asks for (`noteForgotten`), are then in the state of the search too: a larger search with the same steps",
    names: [
      "recall: this.opts.noteForgotten -> true",
    ],
  },
  {
    class: "other", why: "a late copy of a message forgotten whole, whose dead letter nobody sees (R1). The mark `g` says that the broker takes no answer to it any more: without it an Ack ends what had no delivery left, and with it on each copy the message may only come again, which is a return and is checked (Lemma R)",
    names: [
      "recall: type === \"resend\" && nk !== undefined && nk > this.brokerOf(p.name)!.deadLetter! -> true",
      "recall: type === \"resend\" && nk !== undefined && nk > this.brokerOf(p.name)!.deadLetter! -> false",
      "recall: nk > this.brokerOf(p.name)!.deadLetter! -> true",
      "recall: nk > this.brokerOf(p.name)!.deadLetter! -> >=",
      "recall: 1 as const -> 1 is 0",
    ],
  },
  {
    class: "other", why: "the message has a new id and its record has the same one, or an id on a port without `dedup`, where a queue has only copies of a message that waited and nothing asks for the id: another name in the state",
    names: [
      "recall: more -> true",
      "recall: f.rd!.id !== undefined -> true",
    ],
  },
  {
    class: "other", why: "without a `dup` there is no last message, and what stands there then is read by nothing and taken out by `tidy`",
    names: [
      "recall: f.last && whole(f.last) -> true",
      "recall: f.last -> true",
      "gone: c.last && !c.last.g -> true",
    ],
  },
  {
    class: "other", why: "the record without a key has no message, and `tidy` takes it out at the end of the step: it is there only in the state of a violation",
    names: [
      "recall: more || r !== rec -> true",
    ],
  },
  {
    class: "cost", why: "the search offers no key `none`. `viz run` does, and would list each opening of a keyed port twice: test/broker-ledger.ts has the list of a run",
    names: [
      "enabledConv: v !== null -> true",
    ],
  },
  {
    class: "cost", why: "a move back that the budget does not have is offered and then refused (`move`), so the search goes nowhere with it; `viz run --seed` stops on it, and test/timeline.ts catches it",
    names: [
      "enabled: s.tl!.r[i] > 0 -> true",
      "enabled: s.tl!.r[i] > 0 -> >=",
    ],
  },
  {
    class: "other", why: "where the peer's side is when a late copy comes. While the broker holds the message, the peer sends nothing from either place (`maySend`), and the end of the message puts its side at the start. After an `Ack` of the copy, a side that was where the message left it goes on in the conversation, which it does after a new message of the key too, and the sends of that message have no event; a side at the start has only an opening, which the component takes or rejects as from the other side",
    names: [
      "recall: start -> false",
    ],
  },
  {
    class: "no effect", why: "what has the mark `g` gets the same mark again, and a copy of a message without an id has an id that is not there, as before",
    names: [
      "gone: !m.g -> true",
      "gone: !c.last.g -> true",
      "copyOf: m.id === undefined -> false",
    ],
  },
  {
    class: "other", why: "the memo of a pure external: held by test/externals.ts (shown with `initial: state.px = []; -> gone` and the last line of `handle` that writes the memo)",
    names: [
      "initial: state.px = []; -> gone",
      "initial: this.pure.size -> false",
      "handle: added.push({ n: name, a: [...args], r }); -> gone",
      "handle: pure && !index -> false",
      "handle: index = new Map(); -> gone",
      "handle: !index.has(k) -> false",
      "handle: !past -> false",
      "handle: index.set(k, m.r); -> gone",
      "handle: pure -> false (2)",
      "handle: hit !== undefined -> false",
      "handle: pure -> false (4)",
      "handle: remember(name, args, r); -> gone (2)",
      "handle: done.px && added.length -> false",
      "handle: done.px = this.opts.keepMemo ? Past.extend(memo, added) : memo.concat(added); -> gone",
      "tidy: s.px?.length && !this.opts.keepMemo -> false",
      "tidy: this.forget(s); -> gone",
      "forget: delete s.px; -> gone",
      "forget: m.a[k] === null || present.has(m.a[k] as string) -> false",
      "forget: m.a[k] === null || present.has(m.a[k] as string) -> true",
      "forget: present.has(m.a[k] as string) -> false",
      "forget: !s.px!.includes(m) -> false",
      "forget: !s.px!.includes(m) -> true",
      "handle: pure -> false",
    ],
  },
  {
    class: "other", why: "the calls of externals that a step tells: held by test/externals.ts (shown with `handle: idx < externals.length -> false`, which a program of the ledger stops too)",
    names: [
      "handle: calls.push({ name, args: [...args], result: hit, memo: true }); -> gone",
      "handle: memo: true -> true is false",
    ],
  },
  {
    class: "other", why: "the choices of a step (a `for each`, the order of a collection): held by test/collections.ts (shown with a mutant of `step`, one of `handle`)",
    names: [
      "step: !!opts.fork -> false (2)",
      "step: !opts.fork -> true (2)",
      "step: this.ord = new Order(a.order ?? [], !!opts.fork, !!opts.everyOrder, opts.follow); -> gone",
      "handle: ord && ord.chooses -> false",
      "Order: private k = 0; -> 0 is 1",
      "Order: this.fork -> false",
      "Order: this.list.length > 0 || this.fork -> false",
      "Order: this.list.length > 0 || this.fork || !!this.follow -> false",
      "next: this.fork -> false (2)",
    ],
  },
  {
    class: "other", why: "the clocks and the date clocks: held by test/date-clock.ts and test/zones.ts (shown with `initial: e - ms -> +` and `step: a.type !== \"tick\" -> true`; the text of a refusal has a mutation of its own in test/zones.ts)",
    names: [
      "initial: () => 0 -> 0 is 1 (2)",
      "initial: this.timed -> true",
      "initial: -1 -> 1 is 2 (2)",
      "step: a.type !== \"tick\" -> true",
      "step: over >= 0 -> true",
    ],
  },
  {
    class: "other", why: "what `viz run` throws for an action that cannot happen: held by test/codes-coverage.ts",
    names: [
      "step: e instanceof Disabled -> true",
    ],
  },
  {
    class: "other", why: "a message with an instant or a value of a timeline: held by test/timeline.ts and test/time.ts (shown with `deliver: n.tl && … -> false` and `deliver: o > w.hi -> >=`)",
    names: [
      "deliver: a.late && lineFields && !isRR(p) -> false",
      "deliver: t = 0 -> 0 is 1",
      "deliver: f.type.k === \"timeline\" -> false (2)",
      "deliver: n.tl && fields.some((f) => f.type.k === \"timeline\") -> false",
      "deliver: t = 0 -> 0 is 1 (2)",
      "deliver: args = fields.map((f, k) => { if (f.type.k !== \"timeline\") return args[k]; const w = f.... -> gone",
      "deliver: f.type.k !== \"timeline\" -> true",
      "deliver: o > w.hi -> >=",
      "deliver: h + o -> -",
    ],
  },
  {
    class: "other", why: "the events of a dead letter that breaks a property: held by test/brokers.ts (shown with `events is []`)",
    names: [
      "stepConv: { k: \"violation\", kind: \"property\", property: vd, state: n, events: [dead] } -> events is []",
      "stepConv: { k: \"violation\", kind: \"property\", property: vd, state: n, events: [dead] } -> with attempted",
    ],
  },
  {
    class: "other", why: "which messages are kinds, their order, and the empty list of keys: the same runs from another number of states, held by the counts of test/brokers-native.ts (shown with three of them)",
    names: [
      "kinds: !cs!.some((c) => awaits(c) && c.k !== null) -> false",
      "kinds: awaits(c) && c.k !== null -> true",
      "kinds: awaits(c) -> true",
      "kinds: c.k !== null -> true",
      "kinds: !awaits(c) -> false",
      "kinds: -1 -> 1 is 0",
      "kinds: texts.get(a)! < texts.get(b)! -> <=",
      "kinds: texts.get(a)! < texts.get(b)! -> false",
      "kinds: texts.get(a)! < texts.get(b)! -> true",
      "tidy: left.some((ks) => ks.length) -> true",
    ],
  },
  {
    class: "other", why: "the names of forgotten messages, which only the replay of a counterexample asks for (`noteForgotten`): another list in the state of the search, with the same steps",
    names: [
      "kinds: this.note(s, [c.k, ...c.rd!.a]); -> gone",
      "kinds: this.opts.noteForgotten -> false",
      "kinds: this.opts.noteForgotten -> true",
      "forget: this.note(s, px.filter((m) => !s.px!.includes(m)).flatMap((m) => m.a)); -> gone",
      "forget: this.opts.noteForgotten -> false",
      "forget: this.opts.noteForgotten -> true",
      "note: v.slice(1) -> 1 is 0",
      "note: v.slice(1) -> 1 is 2",
      "note: own.length -> true",
    ],
  },
  {
    class: "other", why: "a count, a mark or a list whose value nothing asks for: `due` asks only whether `nk` is over N; with no `dedup` the list of records stays empty; with no `dup` left nothing sends `last` again; `max` of a port that is not keyed is compared with other conversations of the port, and it has none",
    names: [
      "max: this.kind[i] === \"keyed\" -> true",
      "max: this.kind[i] === \"keyed\" ? this.ports[i].max! : 1 -> 1 is 2",
      "initial: this.dedup -> true",
      "stepConv: nk! + 1 -> 1 is 2",
      "tidy: bk && this.opts.brokerSearch && this.budget(s, \"dup\", i) < 0 -> false",
      "tidy: x.last = null; -> gone",
    ],
  },
  {
    class: "no effect", why: "a late `Ack` is lost for free (rule 9): `spend` takes nothing for any number under 0",
    names: ["stepConv: -1 -> 1 is 2"],
  },
  {
    class: "no effect", why: "no program here has a stale answer alone on its way while the broker keeps a newer message and a `loss` is left: that takes a new message that was lost. The search would then also lose the stale one, which changes no more than taking it (Lemma T)",
    names: ["settleFirst: c.rd -> true", "settleFirst: !c.co[0].g -> true"],
  },
  {
    class: "no effect", why: "no program here has a waiting message kept without its key while the bound of the conversations is reached and one more place is asked for: the action would only be one more",
    names: ["recalls: room -> true", "recalls: room && dup -> true"],
  },
  {
    class: "other", why: "the names in the arguments of a pure external, by which its memo is forgotten: held by test/externals.ts, whose search then has no end",
    names: [
      "constructor: t.k === \"opaque\" -> false",
      "constructor: t.k === \"opaque\" || t.k === \"ordered\" -> false",
    ],
  },
  {
    class: "no effect", why: "no program here asks a pure external of an ordered value",
    names: [
      "constructor: t.k === \"ordered\" -> false",
    ],
  },
  {
    class: "cost", why: "also the reads of the other ports that have one of the same name are made: a read changes no state, and no property here is of two such reads",
    names: [
      "constructor: e.port === p.name -> true",
    ],
  },
  {
    class: "other", why: "a timeout that is the component's to send is armed too: held by test/two-services.ts",
    names: [
      "constructor: x.dm[0] === Semantics.peerSendDir(p) -> true",
    ],
  },
  {
    class: "loss", why: "the dead letters of a port with a key count as seen when a property names those of one key only, or those of another port, or any event of the port: more dead letters count as seen, so fewer messages are forgotten whole: `kinds` keeps each with its count, and `backs`, which has the returns of the ones forgotten, has none to give back. Rule 2 allows that always: the search is larger, and misses nothing (the message is in the state as its kind, R3, and comes back from there; no case of R3 in Lemma S asks that its dead letter is seen). The returns that a state lacks here are those of a message that the state of this search still has, or of none: `backs` offers them from the first state on",
    names: [
      "deadSeen: (x as EventRef).key === undefined -> true",
      "deadSeen: (x as EventRef).port === port -> true",
      "deadSeen: (x as EventRef).msg === \"DeadLetter\" -> true",
    ],
  },
  {
    class: "no effect", why: "`newTexts` has two ways to the same indexes, by the values and by the texts, and test/share.ts compares it with a set of texts: with these a message, or a whole queue, goes by its texts where the values would do, or a loop goes one past the end, where both have nothing. The rest asks for what no message of a state has: a value in a value, a number that is not finite, a text and a list in one field",
    names: [
      "plainPrim: (typeof y === \"number\" && Number.isFinite(y)) -> false",
      "plainPrim: Number.isFinite(y) -> true",
      "plainPrim: typeof y === \"boolean\" -> false",
      "plainPrim: typeof y === \"number\" -> true",
      "plainPrim: typeof y === \"string\" -> false",
      "plainPrim: y === null -> false",
      "plainValue: !Array.isArray(v) -> true",
      "plainValue: !plainPrim(v[j]) -> false",
      "plainValue: !plainPrim(v[j]) -> true",
      "plainValue: j < v.length -> <=",
      "plainValue: j < v.length -> false",
      "plainValue: j < v.length -> true",
      "plainValue: j = 0 -> 0 is 1",
      "plainValue: return false; -> false is true",
      "plainValue: return true; -> true is false",
      "newTexts: n < 2 -> 2 is 1",
      "newTexts: n < 2 -> false",
      "newTexts: return; -> gone",
      "newTexts: n > NEW_TEXTS_PAIRWISE -> true",
      "newTexts: i < n -> false",
      "newTexts: i = 0 -> 0 is 1",
      "newTexts: keys[i] = plainKeys(qu[i]); -> gone",
      "newTexts: !ki || !kj -> true",
      "newTexts: k < ki.length -> <=",
      "samePlain: !aa -> false",
      "samePlain: j < x.length -> <=",
      "plainPrim: y === null || typeof y === \"string\" -> false",
      "plainPrim: y === null || typeof y === \"string\" || typeof y === \"boolean\" -> false",
      "plainPrim: y === null || typeof y === \"string\" || typeof y === \"boolean\" || (typeof y === \"number\"... -> false",
      "plainKeys: !plainValue((x as unknown as Record<string, unknown>)[k]) -> true",
    ],
  },
  {
    class: "no effect", why: "a shorter way to the same: a list is an object too, whose values are its elements, and a number or a boolean has none",
    names: [
      "opaqueIn: Array.isArray(x) -> false",
      "opaqueIn: typeof x === \"object\" -> true",
      "textsIn: typeof x === \"object\" -> true",
    ],
  },
  {
    class: "no effect", why: "a form of a property that does not have the part: only `precedes each` and `respond` may bind a value (a type rule), only `never` and `at_most` have a scope, and only `precedes` is asked for `each`; and only `only if` reads its scratch",
    names: [
      "constructor: p.each -> true",
      "constructor: p.k === \"precedes\" -> true",
      "constructor: pr.p.k === \"only_if\" -> true",
      "arrayMonitor: (p.k === \"never\" || p.k === \"at_most\") -> true",
      "arrayMonitor: p.k === \"precedes\" -> true",
      "step: this.onlyIf -> true",
    ],
  },
  {
    class: "no effect", why: "only a service with time has a field of an instant, a timer, a timeout or a property with a time (type rules), and only a service with a timeline has a value of one, for which there is a counter: without them there is nothing to list, to judge or to replace, and a clock that is made is read by nothing",
    names: [
      "enabled: s.tl -> true",
      "enabled: this.timed -> true",
      "step: this.timed -> true",
      "step: n.tl -> true",
      "deliver: f.type.k === \"time\" -> true",
      "deliver: fields.some((f) => f.type.k === \"time\") -> true",
      "deliver: this.timed && fields.some((f) => f.type.k === \"time\") -> true",
      "deliver: this.timed -> true",
      "deliver: timeFields -> true",
      "deliver: f.type.k === \"timeline\" -> true (2)",
      "deliver: fields.some((f) => f.type.k === \"timeline\") -> true",
      "deliver: n.tl && fields.some((f) => f.type.k === \"timeline\") -> true",
      "deliver: n.tl -> true",
      "toCome: this.timed -> true",
      "observeOne: this.timed -> true",
      "observeOne: this.timed -> true (2)",
    ],
  },
  {
    class: "no effect", why: "a second time the same: `tidy` leaves nothing for itself to do, so it may run once more",
    names: [
      "step: this.kinds(r.state) -> true",
      "kinds: any = false -> false is true",
    ],
  },
  {
    class: "no effect", why: "without a broker no port has one, and the loop passes over each of them",
    names: [
      "settleFirst: !this.service.broker -> false",
    ],
  },
  {
    class: "no effect", why: "only a property's list of events or one of its parts is asked, which is never null",
    names: [
      "deadSeen: !!x -> true",
      "deadSeen: !x -> false",
    ],
  },
  {
    class: "no effect", why: "the messages that wait: one that does not wait has a key, which its own conversation names, so it is kept by the second half of the test too; one without its key was noted, emptied and given its record before, and is so once more; and the null key is no name and is taken out of `wk` by `tidy`",
    names: [
      "kinds: !awaits(c) -> false (2)",
      "kinds: c.k !== null -> true (2)",
      "kinds: c.k !== null -> true (3)",
      "kinds: c.k === null -> false",
      "kinds: c.k !== null -> true (4)",
    ],
  },
  {
    class: "no effect", why: "an identity is used once in a state (`freshId`), and a conversation has one record at most of the message that it keeps: each part of the test finds the record alone",
    names: [
      "kinds: r.id === c.rd!.id -> true",
      "kinds: r.p === i -> true",
      "kinds: r.k === c.k -> true",
      "kinds: r.p === i && r.k === c.k -> true",
      "deliver: r.k === (conv ? conv.k : null) -> true",
      "deliver: r.p === i && r.k === (conv ? conv.k : null) -> true",
    ],
  },
  {
    class: "no effect", why: "the sort asks only whether a result is below 0, and for equal texts the messages are equal",
    names: [
      "kinds: -1 -> 1 is 2",
      "kinds: texts.get(a)! > texts.get(b)! -> >=",
      "kinds: texts.get(a)! > texts.get(b)! -> false",
      "kinds: texts.get(a)! > texts.get(b)! -> true",
      "kinds: texts.get(a)! > texts.get(b)! ? 1 : 0 -> 0 is 1",
      "kinds: texts.get(a)! > texts.get(b)! ? 1 : 0 -> 1 is 0",
      "kinds: texts.get(a)! > texts.get(b)! ? 1 : 0 -> 1 is 2",
    ],
  },
  {
    class: "no effect", why: "a shorter way to the same: a loop over no way has no step, `undefined` is above and below no number, and the first of a list of one or none is left out",
    names: [
      "backs: n ?? 0 -> 0 is 1",
      "backs: n !== undefined -> true (2)",
      "backs: !ways.length -> false",
      "backs: return; -> gone (2)",
    ],
  },
  {
    class: "no effect", why: "no port here with a broker has an `allow`, which alone reads the name of the message",
    names: [
      "backs: dm.slice(1) -> 1 is 2 (2)",
      "backs: dm.slice(1) -> 1 is 0 (2)",
    ],
  },
  {
    class: "no effect", why: "the monitor of a `for each` is a list, and while it watches nothing its key is null, which no key is",
    names: [
      "unwatched: Array.isArray(m) -> true",
      "unwatched: m[0] === 1 -> true",
      "observeOne: m[0] === 1 -> true",
      "observeOne: watching -> true",
    ],
  },
  {
    class: "no effect", why: "a refusal changes nothing on a port that is not a request port, the only kind that gets here: a request always finds its transition (docs/design/item9-proof.md, 11.1)",
    names: [
      "deliver: refused(); -> gone (3)",
    ],
  },
  {
    class: "no effect", why: "these check an action that a caller made up; the search asks only for actions that are listed, and `words` of test/broker-gates.ts holds that each of the list is a step",
    names: [
      "stepConv: a.type === \"env_send\" -> true (2)",
      "stepConv: !to -> false",
    ],
  },
  {
    class: "no effect", why: "a field that is not there is the same as one that is undefined; and only a message with a record compares the port of its handler",
    names: [
      "handle: -1 -> 1 is 0",
      "handle: -1 -> 1 is 2",
      "handle: timer -> false",
      "handle: n.ik !== undefined -> true",
      "handle: what.key !== undefined -> true",
      "body: m.id === undefined -> false",
    ],
  },
  {
    class: "no effect", why: "a broker is looked for by a name of a port, and no port has the name of what every object has",
    names: [
      "brokerOf: Object.hasOwn(b, port) -> true",
    ],
  },
  {
    class: "no effect", why: "`due`, `spent` and `ends` ask of one count: no number is at least `undefined`, only a kept message has a count, and one whose last `Nack` was taken (`due`) had its last delivery (`spent`), so with nothing on its way `ends` says yes by its second half; with something on its way `toCome` says yes by itself",
    names: [
      "spent: n !== undefined -> true",
      "due: !!c.rd -> true",
      "due: !c.rd -> false",
      "ends: this.due(p, c) -> false",
      "lastEnd: this.brokerOf(p.name) -> true",
    ],
  },
  {
    class: "no effect", why: "the statement gives a field the value it has: a plain port has no conversations, and a side with no conversation, or at the first state, is there already",
    names: [
      "tidy: return; -> gone",
      "tidy: this.kind[i] === \"plain\" -> false",
      "tidy: x.o === 1 -> true",
      "tidy: x.ev !== c.initial -> true",
    ],
  },
  {
    class: "no effect", why: "an identity in a record is found elsewhere too: a record is kept only while a message that the client or the broker still has, or a copy in flight, has its identity (`tidy`)",
    names: [
      "freshId: s.dd?.forEach((r) => ids.add(r.id)); -> gone",
    ],
  },
  {
    class: "no effect", why: "without a `for each` property the loop below finds none; and a value of another kind has a type of another name",
    names: [
      "introduce: !this.service.properties.some((pr) => pr.forEach) -> false",
      "introduce: (a.type !== \"env_send\" && a.type !== \"read\") || !this.service.properties.some((pr) => p... -> false",
      "introduce: return; -> gone",
      "introduce: t.k !== \"opaque\" -> false",
      "introduce: t.k !== \"opaque\" || v === null -> false",
    ],
  },
  {
    class: "no effect", why: "what is still to come: a message that waits has nothing on its way, and its peer sends nothing (`maySend`); a full queue has a message, and with one in flight both answers are yes",
    names: [
      "toCome: !awaits(c) -> true",
      "toCome: used(s.ci[i]) < p.contract.queue -> <=",
      "toCome: used(s.ci[i]) < p.contract.queue -> true",
    ],
  },
  {
    class: "no effect", why: "a conversation that the component is out of is kept only while a message is on its way, and then something is still to come, or while a broker has its message, and there the peer may speak first",
    names: [
      "checkState: c.o === 1 -> true",
    ],
  },
  {
    class: "no effect", why: "only a client's side keeps its last message (`env_send`), so a port of a backend has none to send again",
    names: [
      "enabled: p.provided -> true",
    ],
  },
  {
    class: "no effect", why: "past the end of its list a choice is not counted by anything",
    names: [
      "next: this.k++; -> gone",
    ],
  },
  {
    class: "no effect", why: "nothing of src reads it: `isFault` is asked by the tests alone, and there by one gate (`coming`), which would only look at more",
    names: [
      "isFault: a.type === \"lose\" -> false",
      "isFault: a.type === \"lose\" || a.type === \"dup\" -> false",
      "isFault: a.type === \"dup\" -> false",
    ],
  },
  {
    class: "no effect", why: "the calls of externals, their memo and the events of their outcomes, of which no program here asks enough (the same call twice in a step, a memo in `viz run`, a property of an outcome): held by test/externals.ts (each shown)",
    names: [
      "handle: index!.set(memoKey(name, args), r); -> gone",
      "handle: pure && !index -> true",
      "handle: callAt.push(at ?? 0); -> gone",
      "handle: callAt.push(at ?? 0); -> gone (2)",
      "handle: pure -> false (3)",
      "handle: remember(name, args, r); -> gone",
      "handle: callAt.push(at ?? 0); -> gone (3)",
      "handle: nextCall = 0 -> 0 is 1",
      "handle: callAt[nextCall] <= upTo -> <",
      "handle: nextCall < calls.length && callAt[nextCall] <= upTo -> false",
      "handle: vp -> true",
    ],
  },
  {
    class: "no effect", why: "an answer of -0, which only a host gives: held by test/share.ts (each shown)",
    names: [
      "handle: (r0 as unknown) === 0 -> 0 is 1",
      "handle: (r0 as unknown) === 0 -> 0 is 1 (2)",
    ],
  },
  {
    class: "no effect", why: "the same by another way: an index is made and asked for an external that is not pure, and has no answer of it; no answer added leaves the memo as it was; past the last call there is no place to compare; and nothing reads the field `late` of an event",
    names: [
      "handle: pure -> true",
      "handle: pure -> true (2)",
      "handle: added.length -> true",
      "handle: done.px -> true",
      "handle: nextCall < calls.length -> <=",
      "handle: nextCall < calls.length -> true",
      "handle: { port: c.name, dir: \"is\", msg: String(c.result), values: c.args } -> with late",
    ],
  },
  {
    class: "no effect", why: "a long list that a run keeps is read from its index, and a short one whole: the same answers and names, and only the time is another",
    names: [
      "handle: this.opts.keepMemo -> false",
      "handle: this.opts.keepMemo -> true",
      "tidy: !this.opts.keepMemo -> true",
      "pastOf: s.px.length >= Past.LONG -> true",
      "pastOf: this.opts.keepMemo -> true",
      "note: s.fg.length >= Past.LONG -> true",
      "extend: list.length >= Past.LONG -> true",
    ],
  },
  {
    class: "no effect", why: "a -0 in a message, which only a caller gives",
    names: [
      "deliver: y === 0 -> false",
    ],
  },
  {
    class: "no effect", why: "a timeout of a contract, which no program here waits for: held by test/time.ts, and the timer that is taken away by test/two-services.ts (each shown)",
    names: [
      "constructor: x.dm[0] -> 0 is 1",
      "enabled: s.cv?.forEach((cs, i) => cs.forEach((c) => { if (c.te === undefined || c.te === null) r... -> gone",
      "enter: !this.timed -> true",
      "enter: delete c.te; -> gone",
    ],
  },
  {
    class: "no effect", why: "without time no conversation has a timeout to take away",
    names: [
      "enter: !this.timed -> false",
      "enter: return; -> gone",
    ],
  },
  {
    class: "no effect", why: "a date of a message and the range of a date clock: held by test/date-clock.ts and test/zones.ts (each shown)",
    names: [
      "initial: ms >= 0 -> 0 is 1",
      "step: over < 0 -> true",
      "deliver: k: \"ok\" -> \"disabled\" (6)",
      "deliver: outcome: \"rejected\" -> \"refused\" (3)",
      "deliver: this.outOfWindow(n, i, m) -> false",
      "deliver: { k: \"ok\", state: n, events: [], outcome: \"rejected\" } -> no outcome (3)",
    ],
  },
  {
    class: "no effect", why: "the date clocks start together, so the first and the second say the same; and of those whose range has ended the first is number 0 or a later one, where the text names the clock whose unit ends: with one clock it is the same",
    names: [
      "step: dk.t[0] -> 0 is 1",
      "step: over < 0 -> 0 is 1",
      "step: over < 0 -> <=",
    ],
  },
  {
    class: "no effect", why: "a request with a date out of its window: a broker's port has no requests, and no program here has one with a date on another port",
    names: [
      "deliver: refused(); -> gone (2)",
    ],
  },
  {
    class: "no effect", why: "a timeline that only the component's own list has: held by test/timeline.ts (each shown)",
    names: [
      "constructor: !seen.has(l.name) -> false",
      "constructor: seen.set(l.name, l); -> gone",
    ],
  },
  {
    class: "no effect", why: "a timeline is noted from the component's list, its variables and the fields: the same one again, and each timeline here is in two of them",
    names: [
      "constructor: !seen.has(t.name) -> true",
      "constructor: note(v.type); -> gone",
      "constructor: note(f.type); -> gone",
    ],
  },
  {
    class: "no effect", why: "a service without `time` that is timed has date clocks, and no broker's program here has one",
    names: [
      "constructor: service.time?.lag ?? 0 -> 0 is 1",
    ],
  },
  {
    class: "no effect", why: "the arguments of a read that grow: held by test/frontend.ts (each shown)",
    names: [
      "constructor: r.params.reduce((x, { type: t }) => (t.k === \"opaque\" || t.k === \"ordered\" ? x : x * do... -> 1 is 0",
      "constructor: r.params.reduce((x, { type: t }) => (t.k === \"opaque\" || t.k === \"ordered\" ? x : x * do... -> 1 is 2",
    ],
  },
  {
    class: "no effect", why: "a read never has the name of a message of its contract (a type rule), and is looked for by its name",
    names: [
      "constructor: e.dir === \"@\" -> true",
    ],
  },
  {
    class: "no effect", why: "the components copy or share their variables with the same values: only the time is another (test/share.ts)",
    names: [
      "constructor: this.ownVars = isOwnComponent(impl as ComponentImpl); -> gone",
    ],
  },
  {
    class: "no effect", why: "no program here has a loop that has an order to choose; and with none to choose, the first of those left is the order of the collection",
    names: [
      "step: !!opts.everyOrder -> true",
      "step: !opts.everyOrder -> false",
      "handle: ord && ord.chooses -> true",
      "handle: ord.chooses -> true",
      "Order: !this.follow -> false",
      "Order: this.list.length > 0 -> >=",
      "Order: this.list.length > 0 || this.fork || !!this.follow -> true",
    ],
  },
  {
    class: "no effect", why: "what is put back is read by a step that another one runs inside, and here none does: no gate has a host whose answer takes a step",
    names: [
      "step: this.ck = outer.ck; -> gone",
      "step: this.lsym = outer.lsym; -> gone",
      "step: this.ord = outer.ord; -> gone",
      "step: this.seenC = outer.seenC; -> gone",
    ],
  },
  {
    class: "no effect", why: "the text of an amount beyond its bound is asked for each result, and there is none for a result that is not such a violation",
    names: [
      "step: r.k === \"violation\" && r.kind === \"property\" && r.message === undefined -> true",
      "step: r.k === \"violation\" && r.kind === \"property\" -> true",
      "step: r.k === \"violation\" -> true",
      "step: r.kind === \"property\" -> true",
      "step: note -> true",
    ],
  },
  {
    class: "no effect", why: "`idempotent` is of what a provider takes: no component here sends such a message on a `provides` port, and a broker's port has none (docs/design/f9-redelivery-proof.md)",
    names: [
      "stepPlain: !p.provided -> true",
      "stepConv: !p.provided -> true",
    ],
  },
  {
    class: "no effect", why: "the ends are asked for after the last step of a run to a state where nothing is still to come but the ends of messages that the search forgot, and each of these waits: the second half of the test finds it",
    names: [
      "lastEnd: this.due(p.name, x) -> false",
    ],
  },
  {
    class: "no effect", why: "no message here that has no place in the component has another one behind it on a port with `order none` or a `reorder`, where it could be taken first",
    names: [
      "enabledConv: this.noPlace(s, i, c) -> false",
    ],
  },
  {
    class: "no effect", why: "the moves of a timeline back that `viz run` lists when nobody says which: by 1, and by all that is left. The list is for the reader, each move of it in range is a step, and the search has moves of its own, of 1 or more",
    names: [
      "enabled: [1, l.R] -> 1 is 0",
      "enabled: [1, l.R] -> 1 is 2",
      "enabled: d >= 1 -> 1 is 0",
    ],
  },
  {
    class: "no effect", why: "a conversation that is over is in a state with no way out, so with no timeout, and entering it took the timer away; and no contract here has a timeout where a conversation starts",
    names: [
      "tidy: delete x.te; -> gone",
      "tidy: delete x.te; -> gone (2)",
    ],
  },
  {
    class: "no effect", why: "a value of a timeline beyond 2^53 - 1, from which no program here is near: held by test/timeline.ts (each a mutation there)",
    names: [
      "deliver: BigInt(h) + BigInt(o) -> -",
      "deliver: BigInt(h) + BigInt(o) -> - (2)",
    ],
  },
  {
    class: "no effect", why: "what a timer's handler was called with has no port, so no send is into the conversation of its message (`by.i === j` in `sendConv`), as with `null`",
    names: [
      "handle: timer -> false (5)",
    ],
  },
  {
    class: "loss", why: "the moves of a timeline: no program here has a result that needs one. Held by test/timeline.ts (shown)",
    names: [
      "enabled: s.tl -> false",
      "enabled: this.lines.forEach((l, i) => { for (const d of this.opts.moves?.forward ?? [1]) out.pus... -> gone",
    ],
  },
];

/** The names that stand twice in one list: only the last reason would be read. (One name in both lists is right: each is what one sweep has to say of it.) */
export const twice = (list: readonly { names: string[] }[]): string[] => list.flatMap((x) => x.names).filter((n, i, all) => all.indexOf(n) !== i);
