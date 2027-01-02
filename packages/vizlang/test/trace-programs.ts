// Small programs for the trace checker's tests (test/trace-check.ts), each of which needs one of its rules, and the changes
// of a trace that the tests make.
import type { TraceEntry, TraceStep } from "../src/trace/form.js";
import { chained, settlement, type Given } from "./trace-writer.js";

const K = "type K = opaque\n";
const JOBS = `${K}contract Deliver { key m: K  message Job  message Ack  message Nack  queue 1  protocol { initial Ready  Ready ? Job -> Working  Working ! Ack -> Ready  Working ! Nack -> Ready } }\n`;
const ADM = "contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }\n";
const CALL = "contract Call { key k: K  message Ask(b: bool)  message Yes  message No  queue 1  protocol { initial I  I ? Ask -> W  W ! Yes -> E  W ! No -> E } }\n";

/** each with why it is here */
export const programs: { name: string; svc: string; comp: string }[] = [
  { name: "two conversations share a port at its max, a loss and a dup",
    svc: `${K}${CALL}service S { provides c: Call max 1  faults { loss 1, dup 1 } }`,
    comp: "component C for S { var n: bool = false  on c[k]?Ask(b) { n = b  if b { send c[k]!Yes } else { send c[k]!No } } }" },
  { name: "openings past max, which a property and a goal count",
    svc: `${K}${CALL}contract Adm { message Go  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } }\nservice S { provides c: Call max 1  provides adm: Adm  property few: at_most 2 c~Refused  goal seen: reach c~Refused, adm!Ok }`,
    comp: "component C for S { var x: K  on c[k]?Ask(b) { if b { send c[k]!Yes } else { x = k } }  on adm?Go { if x != none { send c[x]!No  x = none }  send adm!Ok } }" },
  { name: "a conversation stays open, and the next one waits for its room",
    svc: `${K}${CALL}${ADM}service S { provides c: Call max 1  provides adm: Adm }`,
    comp: "component C for S { var x: K  on c[k]?Ask(b) { if b { send c[k]!Yes } else { x = k } }  on adm?Go { if x != none { send c[x]!No  x = none } } }" },
  { name: "three keys, and two places",
    svc: `${K}${CALL}service S { provides c: Call max 2  faults { dup 1 } }`,
    comp: "component C for S { var n: int[0..2] = 0  on c[k]?Ask(b) { if b { send c[k]!Yes } else { if n < 2 { n = n + 1 }  send c[k]!No } } }" },
  { name: "two ports share a dup, one has a loss",
    svc: "contract A { message P(b: bool)  message Q  queue 2  protocol { initial I  I ? P -> J  J ! Q -> I } }\nservice S { provides a: A  provides z: A  faults { dup 1, loss 1 on a } }",
    comp: "component C for S { var n: bool = false  on a?P(b) { n = b  send a!Q }  on z?P(b) { send z!Q } }" },
  { name: "messages that overtake",
    svc: "contract A { message P(b: bool)  message Q  queue 2  protocol { initial I  I ? P -> I  I ! Q -> I } }\nservice S { provides a: A  faults { reorder 1, dup 1 } }",
    comp: "component C for S { var n: bool = false  on a?P(b) { n = b  if b { send a!Q } } }" },
  { name: "messages in any order",
    svc: "contract A { message P(b: bool)  message Q(b: bool)  queue 2  order none  protocol { initial I  I ? P -> I  I ! Q -> I } }\nservice S { provides a: A  faults { dup 1 } }",
    comp: "component C for S { var n: bool = false  on a?P(b) { n = b  send a!Q(b) } }" },
  { name: "answers from a record",
    svc: "contract A { message P(b: bool)  message Q  message R  queue 1  protocol { initial I  I ? P -> J  J ! Q -> I  J ! R -> I } }\nservice S { provides a: A dedup  faults { dup 1, loss 1 } }",
    comp: "component C for S { var n: bool = false  on a?P(b) { if n { send a!Q } else { send a!R }  n = b } }" },
  { name: "the component asks a peer",
    svc: `${ADM}contract B { message Ask  message Yes(b: bool)  queue 1  protocol { initial I  I ? Ask -> W  W ! Yes -> I } }\nservice S { provides adm: Adm  requires b: B  faults { dup 1 on b, loss 1 on b } }`,
    comp: "component C for S { var n: int[0..2] = 0  var asked: bool = false  on adm?Go { if not asked { asked = true  send b!Ask } }  on b?Yes(x) { asked = false  if x and n < 2 { n = n + 1 } } }" },
  { name: "a broker, and two conversations at its max",
    svc: `${JOBS}service S { provides jobs: Deliver max 1  faults { redeliver on jobs, dup 1 on jobs, loss 1 on jobs } }`,
    comp: "component C for S { var n: bool = false  on jobs[m]?Job { if n { send jobs[m]!Ack } else { send jobs[m]!Nack }  n = not n } }" },
  { name: "a broker with a dead letter",
    svc: `${JOBS}service S { provides jobs: Deliver max 1  faults { redeliver on jobs, dead_letter 2 on jobs, loss 1 on jobs }  property p: never jobs~DeadLetter }`,
    comp: "component C for S { var n: bool = false  on jobs[m]?Job { if n { send jobs[m]!Ack } else { send jobs[m]!Nack }  n = not n } }" },
  { name: "dead letters of two conversations, which break a property",
    svc: `${JOBS}service S { provides jobs: Deliver max 2  faults { redeliver on jobs, dead_letter 1 on jobs, dup 1 on jobs, loss 1 on jobs }  property p: never jobs~DeadLetter }`,
    comp: "component C for S { on jobs[m]?Job { send jobs[m]!Nack } }" },
  { name: "a dead letter, and then a copy of its message",
    svc: `${JOBS}service S { provides jobs: Deliver max 2 dedup  faults { redeliver on jobs, dead_letter 1 on jobs, dup 1 on jobs, loss 1 on jobs } }`,
    comp: "component C for S { var n: bool = false  on jobs[m]?Job { if n { send jobs[m]!Ack } else { send jobs[m]!Nack }  n = not n } }" },
  { name: "a late Ack",
    svc: `${JOBS}${ADM}service S { provides jobs: Deliver max 1  provides adm: Adm  faults { redeliver on jobs, reorder 1 on jobs } }`,
    comp: "component C for S { var x: K  on jobs[m]?Job { if x == none { x = m } else { send jobs[m]!Nack } }  on adm?Go { if x != none { send jobs[x]!Ack  x = none } } }" },
  { name: "a broker and records",
    svc: `${JOBS}${ADM}service S { provides jobs: Deliver max 1 dedup  provides adm: Adm  faults { redeliver on jobs, dup 1 on jobs } }`,
    comp: "component C for S { var x: K  on jobs[m]?Job { x = m }  on adm?Go { if x != none { send jobs[x]!Ack  x = none } } }" },
  { name: "a queue that is full, and a property that breaks",
    svc: `${ADM}contract Bell { message Ring  queue 1  protocol { initial I  I ! Ring -> I } }\nservice S { provides adm: Adm  provides bell: Bell  property p: at_most 2 bell!Ring }`,
    comp: "component C for S { on adm?Go { send bell!Ring } }" },
  { name: "a message for a queue of another conversation",
    svc: `${JOBS}contract Note { key k: K  message N  queue 1  protocol { initial I  I ! N -> E } }\nservice S { provides jobs: Deliver max 1  provides note: Note max 1  faults { redeliver on jobs, loss 1 } }`,
    comp: "component C for S { on jobs[m]?Job { send note[m]!N  send jobs[m]!Ack } }" },
];

/** A program for each kind of port that a service can have: on each side, with each kind of key, with requests, with records, with what the network and a broker may do, and in order or in none. `takes`: the outcomes that a step
 *  with a message of that port may have (a broker opens no conversation past `max`, so that none is refused). Those that the language refuses are among them: no service has such a port */
export const ports: { name: string; svc: string; comp: string; takes: Outcome[] }[] = ["", "key k: K", "key k: K, per", "key exchange"].flatMap((key) => ["provides", "requires"].flatMap((side) => ["", "request"].flatMap((rr) => ["", "dedup"].flatMap((dedup) => ["", "dup", "redeliver", "redeliver, dup"].flatMap((faults) => ["", "order none"].map((order) => {
  const per = key.endsWith("per"), keyed = key === "key k: K", broker = faults.startsWith("redeliver"), provided = side === "provides", b = broker ? "" : "(b)", at = keyed ? "[x]" : "", over = keyed || key === "key exchange" ? "E" : "I";
  // (the peer has a message more that it may send out of its turn, where the contract can have one)
  const more = !rr && !broker && provided, ways = `I ? P -> J  J ! Ack -> ${broker ? "I" : over}  J ! Nack -> I${more ? "  J ? More -> I" : ""}`;
  const svc = `type K = opaque\ncontract A { ${key.split(",")[0]}  message P(b: bool)  message Ack${b && "(b: bool)"}  message Nack${more ? "  message More" : ""}  queue 2  ${order}  protocol { initial I  ${ways} }${rr ? "  request P -> Ack within 5ms else Nack" : ""} }\n${provided ? "" : ADM}service S { ${side} a: A${key.startsWith("key k") ? " max 1" : ""} ${dedup}${provided ? "" : "  provides adm: Adm"}${faults ? `  faults { ${faults.split(", ").map((f) => (f === "dup" ? "dup 1 on a" : "redeliver on a")).join(", ")} }` : ""}${rr ? "  time { timer lag 0ms }" : ""} }`;
  const comp = provided ? `component C for S${per ? " per i: K" : ""} { var n: bool = false  on a${at}?P(b) { if b { send a${at}!Ack${b} } else { if n { send a${at}!Nack } }  n = b }${more ? `  on a${at}?More { n = not n }` : ""} }`
    : `component C for S${per ? " per i: K" : ""} { var n: bool = false  var g: int[0..2] = 0  on adm?Go { if g < 2 { g = g + 1  send a${keyed ? "[new]" : per ? "[i]" : ""}!P(n) } }  on a${at}?Ack${b} { n = ${b ? "b" : "true"} }  on a${at}?Nack { n = false } }`;
  return { name: [side, key || "no key", rr, dedup, faults, order].filter(Boolean).join(", "), svc, comp, takes: ["received", "rejected", ...(provided ? [] : ["discarded" as const]), ...(provided && (dedup || rr) ? ["replayed" as const] : []), ...(provided && keyed && !broker ? ["refused" as const] : [])] };
}))))));
type Outcome = "received" | "rejected" | "discarded" | "replayed" | "refused";
/** A trace with each message's step as one of another outcome, and with each message again, or the one before it: with its own name, with another or with none, and as another message of its name. What a step of that outcome has beside it is right, or is what the step had: each
 *  with the port, the outcome and its name */
export function* outcomes(entries: readonly TraceEntry[]): Generator<{ port: string; to: Outcome; what: string; entries: TraceEntry[] }> {
  const all = entries.flatMap((e, k) => (e.steps ?? []).map((st, s) => ({ k, s, st }))), same = (a: TraceStep, b: TraceStep): boolean => a.act.type === "deliver" && b.act.type === "deliver" && a.act.port === b.act.port && a.act.key === b.act.key && a.message!.id === b.message!.id;
  /** the answers that the first step of the message sent, as a record gives them again */
  const again = (st: TraceStep): TraceStep["sent"] => (all.find((x) => x.st.outcome === "received" && same(x.st, st))?.st.sent ?? []).filter((m) => m.port === (st.act as { port: string }).port).map((m, n) => ({ ...structuredClone(m), copy: true as const, ref: `${m.id}~again.${n}` }));
  for (const [n, { k, s, st }] of all.entries()) if (st.act.type === "deliver") for (const to of ["received", "rejected", "discarded", "replayed", "refused"] as const) {
    const { port } = st.act, as = (x: TraceStep): TraceStep => { const { reason: _r, ...y } = structuredClone(x); return { ...y, outcome: to, ...(to === "rejected" ? { reason: "protocol" } : {}) }; };
    // (no entry settles or counts what the step sent and now does not send)
    const gone = new Set(st.sent.map((m) => m.ref ?? m.id)), { replies: _p, ...bare } = st, put = (x: TraceStep): TraceEntry[] => {
      const es = structuredClone(entries) as TraceEntry[]; es[k].steps![s] = as(x);
      for (const e of x.sent.some((m) => gone.has(m.ref ?? m.id)) ? [] : es) { if (e.settles) e.settles.ids = e.settles.ids.filter((id) => !gone.has(id)); if (e.counted) e.counted = e.counted.filter((m) => !gone.has(m.id)); }
      return chained(es.filter((e) => e.settles?.ids.length !== 0 && e.counted?.length !== 0));
    };
    const quiet: TraceStep = { ...bare, events: [], externals: [], sent: [], after: all[n - 1]?.st.after ?? st.after };
    if (to !== st.outcome) {
      yield { port, to, what: `${st.outcome} before, and the rest as it was`, entries: put(st) };
      yield { port, to, what: `${st.outcome} before, and nothing changes`, entries: put(quiet) };
      if (again(st).length) yield { port, to, what: `${st.outcome} before, and the answers again`, entries: put({ ...quiet, sent: again(st) }) };
    }
    if (s < entries[k].steps!.length - 1 || entries[k].refusal) continue;
    for (const [which, of] of [["the message", st], ["the one before it", all[n - 1]?.st]] as const) if (of?.act.type === "deliver") for (const [name, id] of [["its name", of.message!.id], ["another name", "m77"], ["no name", undefined], ["its name, with other values", of.message!.id]] as const) {
      const other = name.endsWith("values"), turned = (v: NonNullable<TraceStep["message"]>["values"][number]) => (typeof v === "boolean" ? !v : v);
      if (other && !of.message!.values.some((v) => turned(v) !== v)) continue;
      const { id: _i, ...words } = of.message!, { now, lines } = st, step: TraceStep = { act: of.act, message: { ...words, ...(other ? { values: words.values.map(turned) } : {}), ...(id !== undefined ? { id } : {}) }, ...(now !== undefined ? { now } : {}), ...(lines ? { lines } : {}), outcome: to, events: [], externals: [], sent: [], after: st.after };
      const more = (x: TraceStep): TraceEntry[] => { const es = structuredClone(entries) as TraceEntry[], { form, x: one, v, c, g } = es[k]; es.splice(k + 1, 0, { form, x: one, v, c, g, kind: "delivery", steps: [as(x)] } as TraceEntry); return chained(es); };
      yield { port: of.act.port, to, what: `${which} again, by ${name}`, entries: more(step) };
      if (again(of).length) yield { port: of.act.port, to, what: `${which} again, by ${name}, and its answers`, entries: more({ ...step, sent: again(of) }) };
      if (name === "its name") yield { port: of.act.port, to, what: `${which} again, with its events`, entries: more({ ...step, events: structuredClone(of.events) }) };
    }
  }
}

/** A change of a trace that a fault of a runtime, or of its disk, could make, and its name; null where the trace has no place for it */
export function change(entries: readonly TraceEntry[], rnd: (n: number) => number): [string, TraceEntry[]] | null {
  const es = structuredClone(entries) as TraceEntry[], at = rnd(es.length), e = es[at], steps = es.flatMap((x) => x.steps ?? []), some = <T>(xs: readonly T[]): T => xs[rnd(xs.length)];
  const done = (name: string): [string, TraceEntry[]] => [name, chained(es)];
  const st: TraceStep | undefined = e?.steps?.[rnd(e.steps.length)];
  switch (rnd(13)) {
    case 0: es.splice(at, 1); return done("an entry left out");
    case 1: if (at + 1 >= es.length) return null; [es[at], es[at + 1]] = [es[at + 1], es[at]]; return done("two entries exchanged");
    case 2: { const v = st?.after?.v as Record<string, unknown> | undefined, k = v && some(Object.keys(v)); if (!v || !k || typeof v[k] !== "boolean") return null; v[k] = !v[k]; return done("another state after a step"); }
    case 3: if (!st?.message) return null; st.message.id = "m99"; return done("a message of another name");
    case 4: if (!st?.message || steps.length < 2) return null; { const o = some(steps).message; if (!o || o.id === st.message.id) return null; st.message.id = o.id; } return done("the name of another message");
    case 5: if (!e.settles) return null; e.settles.how = some((["taken", "lost", "unknown"] as const).filter((h) => h !== e.settles!.how)); return done("another fate");
    case 6: { const sent = steps.flatMap((x) => x.sent); if (!sent.length) return null; es.splice(at, 0, settlement(es, some(sent).id, some(["taken", "lost", "unknown"] as const))); return done("a fate more"); }
    case 7: { const sent = steps.flatMap((x) => x.sent); if (!sent.length) return null; es.splice(at, 0, { ...e, kind: "observation", steps: undefined, left: undefined, refusal: undefined, settles: undefined, counted: [{ id: some(sent).id }] }); return done("a copy counted"); }
    case 8: es.splice(at, 0, structuredClone(e)); return done("an entry twice");
    case 9: if (!st?.sent.length) return null; st.sent.pop(); return done("a message that the entry does not say it sent");
    case 10: if (!e.steps || e.steps.length < 2) return null; es.splice(at, 1, { ...e, kind: "delivery", steps: [e.steps[0]], left: undefined }, { ...e, kind: "delivery", steps: e.steps.slice(1) }); return done("a unit in two entries");
    case 11: { const f = es[at + 1]; if (!e.steps || !f?.steps || e.kind === "dead_letter" || f.kind === "dead_letter") return null; es.splice(at, 2, { ...f, kind: "unit", steps: [...e.steps, ...f.steps], ...(e.left || f.left ? { left: { ids: [...(e.left?.ids ?? []), ...(f.left?.ids ?? [])] } } : {}) }); return done("two entries in one"); }
    default: { const x = some(es), y = some(es); if (!x.steps?.[0].message || !y.steps?.[0].message || x === y) return null; [x.steps[0].message, y.steps[0].message] = [y.steps[0].message, x.steps[0].message]; return done("the messages of two steps exchanged"); }
  }
}

/** Programs with a deadline for an answer that nothing in them makes, so that the peer's word may come after it. In the second a property refuses the step that the word starts, and in the third one
 *  refuses a step that comes within a unit after the one that opened the deadline */
const lateC = (more: string, q: number, ways: string) => `contract C { message Ask${more}  message Done  message No  queue ${q}  protocol { initial I  I ? Ask -> W  W ! Done -> I  W ! No -> I${ways} } }\ncontract B { message Q  message R(b: bool)  queue 1  protocol { initial I  I ? Q -> W  W ! R -> I } }\n`;
const lateS = (more: string) => `service S { provides cli: C  requires b: B  time { timer lag 0ms }  property answered: after cli?Ask respond cli!Done or cli!No within 5ms${more} }`;
const lateK = (more: string) => `component K for S { on cli?Ask { send b!Q }${more}  on b?R(b) { if b { send cli!Done } else { send cli!No } } }`;
export const late = [
  { name: "an answer that is late", svc: lateC("", 1, "") + lateS(""), comp: lateK("") },
  { name: "an answer that is late, and a step that is refused", svc: lateC("", 1, "") + lateS("  property never_no: never cli!No"), comp: lateK("") },
  { name: "an answer that is late within a unit that is refused", svc: lateC("  message More", 2, "  W ? More -> W") + lateS("  property never_more: never cli?More"), comp: lateK("  on cli?More { }") },
];
/** the same trace, with `ms` more at each instant of its steps from step `s` of entry `k` on, where the first of them is the last one that is checked */
export function later(entries: readonly TraceEntry[], k: number, ms: number, s = 0): TraceEntry[] {
  const es = structuredClone(entries) as TraceEntry[];
  for (const [n, e] of es.entries()) for (const [j, st] of [...(e.steps ?? []), ...(e.refusal?.steps ?? [])].entries()) if (n > k || (n === k && j >= s)) { st.now! += ms; if (st.after) (st.after as { now: number }).now += ms; }
  return chained(es);
}
/** A handler that asks an external, and then has no room for what it counts: the step is refused, with what it asked */
export const asksFirst = { name: "a handler that asks, and then fails",
  svc: "contract A { message P  queue 1  protocol { initial I  I ? P -> I } }\nservice S { provides a: A  external more(n: int[0..1]): bool }",
  comp: "component K for S { var n: int[0..1] = 0  on a?P { if more(n) { n = n + 1 } } }" };
/** the same trace, of a broker that gives each enqueue an identity of its own: the deliveries have it, and the answers to them */
export function enqueued(entries: readonly TraceEntry[]): TraceEntry[] {
  const es = structuredClone(entries) as TraceEntry[];
  for (const e of es) for (const st of [...(e.steps ?? []), ...(e.refusal?.steps ?? [])]) for (const m of [st.message?.delivery !== undefined ? st.message : undefined, ...st.sent.map((x) => x.answers)]) if (m?.id !== undefined) m.enqueued = `of ${m.id}`;
  return chained(es);
}

/** a run of a late `Ack` with a `Nack` behind it, which the runtime made once and no run of the model explains: the broker takes an `Ack` of j0 and sends j1, while an answer to
 *  a later delivery of j0 is on its way */
export const BEHIND = {
  name: "a Nack behind a late Ack",
  svc: `type K = opaque
contract Deliver { key m: K  message Job(b: int[0..1])  message Ack  message Nack  queue 2  protocol { initial R  R ? Job -> W  W ! Ack -> R  W ! Nack -> R } }
contract Ctl { key m: K  message Go  queue 1  protocol { initial I  I ? Go -> I } }
contract Alarm { key m: K  message Bad  queue 1  protocol { initial I  I ! Bad -> E } }
service S { provides jobs: Deliver max 1  provides ctl: Ctl max 1  provides alarm: Alarm max 1  faults { redeliver on jobs }  property same: never alarm!Bad }`,
  comp: `component C for S per m: K {
  var n: int[0..5] = 0  var last: int[0..1] = 0
  on jobs?Job(b) {
    if n == 0 { n = 1 } else if n == 2 { n = 3  send jobs!Nack } else if n == 3 { n = 4  last = b  send jobs!Nack }
    else if n == 4 { n = 5  if b != last { send alarm!Bad }  send jobs!Ack } else { send jobs!Ack }
  }
  on ctl?Go { if n == 1 { n = 2  send jobs!Ack } } }`,
};
export const job = (id: string, b: number): Given => ({ port: "jobs", msg: "Job", values: [b], id });
export const BEFORE_J1: Given[] = [job("j0", 0), { port: "ctl", msg: "Go", values: [], id: "g1" }, job("j0", 0), job("j0", 0), job("j1", 1)];
/** two `Nack`s that each pass an `Ack` whose time was over before j0 came again, and then it is taken: where `reorder` of them may */
export const nacks = (reorder: number) => ({ ...BEHIND, name: `Nacks that pass a late Ack, ${reorder}`, svc: BEHIND.svc.replace("redeliver on jobs", `redeliver on jobs, reorder ${reorder} on jobs`), comp: "component C for S per m: K { var n: int[0..2] = 0  on jobs?Job(b) { if n == 0 { n = 1 } else { send jobs!Nack } }  on ctl?Go { if n == 1 { n = 2  send jobs!Ack } } }" });
export const PASSES: Given[] = [job("j0", 0), BEFORE_J1[1], job("j0", 0), job("j0", 0), job("j0", 0), job("j1", 1)];
/** the late `Ack` of j0 is the only way to its end, before which j1 has no room */
export const LATE_ACK: Given[] = [job("j0", 0), BEFORE_J1[1], job("j0", 0), job("j1", 1)];

// ---- what no step of the model gives: an error of the host's own, a copy past the budget, and an instant outside the range of the dates

/** the entry at `n`, from 0, as that of a step which was refused */
export const refused = (n: number, violation: { kind: string }, events: number) => (es: TraceEntry[]): TraceEntry[] => es.map((e, k) => {
  if (k !== n) return e;
  const { steps, refusal: no, ...x } = e, { after: _a, ...s } = (steps ?? no!.steps)[0];
  return { ...x, kind: "refusal", refusal: { steps: [{ ...s, outcome: "violation", events: s.events.slice(0, events), sent: [], violation }], violation } } as TraceEntry;
});
export const PAIR = { name: "two ports and one copy", svc: "contract A { message P  queue 2  protocol { initial I  I ? P -> I } }\nservice S { provides a: A  provides z: A  faults { dup 1 }  property once: at_most 1 a?P }", comp: "component C for S { on a?P { }  on z?P { } }" };
/** The same, where a copy of a message on `a` is past what the network may make */
export const ONCE = { ...PAIR, name: "a port without a copy, and one with one", svc: PAIR.svc.replace("dup 1", "dup 1 on z") };
export const TOKENS = { name: "tokens", svc: "type T = opaque\ncontract A { message Ask  message Give(t: T)  protocol { initial I  I ? Ask -> W  W ! Give -> I } }\nservice S { provides c: A }", comp: "component C for S { on c?Ask { send c!Give(new) } }" };
export const DATED = { name: "a day of January", svc: "type D = date 1d in @2026-01-01 .. @2026-01-31 zone +00:00\ncontract A { message P  queue 1  protocol { initial I  I ? P -> I } }\nservice S { provides a: A }", comp: "component C for S { var d: D  on a?P { d = now(D) } }" };
export const DUE = { name: "a request in January", svc: DATED.svc.replace(/contract A .*/, "contract A { message P  message Ok  message Late  queue 1  protocol { initial I  I ? P -> J  J ! Ok -> I  J ! Late -> I }  request P -> Ok within 1h else Late }").replace("a: A }", "a: A  time { timer lag 0ms } }"), comp: "component C for S { var d: D  on a?P { d = now(D)  send a!Ok } }" };
export const DAY = 86_400_000, DAY3 = Date.UTC(2026, 0, 3);
/** the entry of a step of either on that day, and of one that is refused at an instant outside the range */
export function dated(p: { name: string }): TraceEntry {
  const due = p === DUE, e = { act: { type: "deliver", port: "a" }, message: { msg: "P", values: [], id: "m1" }, outcome: "received", events: ["P", ...(due ? ["Ok"] : [])].map((msg, k) => ({ dir: k ? "!" : "?", port: "a", msg, values: [] })), externals: [], now: DAY3, sent: [], ...(due ? { replies: [{ port: "a", msg: "Ok", id: "o1", request: "m1" }] } : {}) };
  return { form: 1, x: "one", v: 0, c: "", g: 0, hprev: null, hstate: "", kind: "delivery", steps: [{ ...e, after: { v: { d: 2 }, mv: ["I"], mon: due ? [[0]] : [], goal: [], now: DAY3, tm: [], tc: due ? [[null]] : [], dk: { t: [2], h: [DAY3 + DAY], ta: [] }, ...(due ? { dd: [{ p: 0, k: null, id: 1, r: [] }] } : {}) } } as TraceStep] };
}
export function outside(at: number): TraceEntry {
  const { after: _, ...st } = dated(DATED).steps![0], violation = { kind: "outside_date_range", message: "the step is outside the range of D", host: true as const }, { steps: _s, ...e } = dated(DATED);
  return { ...e, kind: "refusal", refusal: { steps: [{ ...st, now: at, message: { msg: "P", values: [], id: "m2" }, outcome: "violation", violation }], violation } };
}
