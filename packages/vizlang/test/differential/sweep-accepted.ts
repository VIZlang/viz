// The mutants of src/run/step.ts that no rule of frontend-rules.ts catches (sweep-rules.ts), each with its reason. `proof`:
// it is the same step function for every program the rules read, and why (`renames`: but for the names it gives). `open`: the programs of the sweep do not tell,
// or what it changes is not held here (docs/design/item9-proof.md, OI-16).
export const ACCEPTED: ({ proof: string; renames?: true; names: string[] } | { open: string; names: string[] })[] = [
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
      "observe: return; -> gone",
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
      "observe: !!pr.forEach && (m as Value[])[0] === 1 -> true",
      "observe: (m as Value[])[0] === 1 -> true",
      "observe: m[0] === 1 -> true",
      "observe: watching -> true",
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
      "enabledConv: this.brokerOf(port)?.redeliver -> true",
      "deliver: conv -> true (8)",
      "handle: idx = 0 -> 0 is 1",
      "handle: cut = false -> false is true",
      "handle: e instanceof NeedChoice -> true",
      "handle: nextCall = 0 -> 0 is 1",
      "handle: nextCall < calls.length -> <=",
      "handle: nextCall < calls.length -> true",
      "brokerReply: !bk -> false",
      "freshId: add(c.rd ?? null); -> gone",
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
      "enabledConv: this.unordered(s, i, c.ci, c.co, this.keyProp(i, c.k), out); -> gone",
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
];

/** The class of a mutant that the gates of sweep-broker.ts do not stop (there) */
export type Class = "no effect" | "cost" | "loss" | "other";
/** The mutants of src/run/step.ts that no gate of sweep-broker.ts stops, each with its class and its reason */
export const BROKER_ACCEPTED: { class: Class; why: string; names: string[] }[] = [];
