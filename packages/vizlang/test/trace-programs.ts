// Small programs for the trace checker's tests (test/trace-check.ts), each of which needs one of its rules, and the changes
// of a trace that the tests make.
import type { TraceEntry, TraceStep } from "../src/trace/form.js";
import { chained } from "./trace-writer.js";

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
    case 6: { const sent = steps.flatMap((x) => x.sent); if (!sent.length) return null; es.splice(at, 0, { ...e, kind: "settlement", steps: undefined, left: undefined, refusal: undefined, counted: undefined, settles: { ids: [some(sent).id], how: some(["taken", "lost", "unknown"] as const) } }); return done("a fate more"); }
    case 7: { const sent = steps.flatMap((x) => x.sent); if (!sent.length) return null; es.splice(at, 0, { ...e, kind: "observation", steps: undefined, left: undefined, refusal: undefined, settles: undefined, counted: [{ id: some(sent).id }] }); return done("a copy counted"); }
    case 8: es.splice(at, 0, structuredClone(e)); return done("an entry twice");
    case 9: if (!st?.sent.length) return null; st.sent.pop(); return done("a message that the entry does not say it sent");
    case 10: if (!e.steps || e.steps.length < 2) return null; es.splice(at, 1, { ...e, kind: "delivery", steps: [e.steps[0]], left: undefined }, { ...e, kind: "delivery", steps: e.steps.slice(1) }); return done("a unit in two entries");
    case 11: { const f = es[at + 1]; if (!e.steps || !f?.steps || e.kind === "dead_letter" || f.kind === "dead_letter") return null; es.splice(at, 2, { ...f, kind: "unit", steps: [...e.steps, ...f.steps], ...(e.left || f.left ? { left: { ids: [...(e.left?.ids ?? []), ...(f.left?.ids ?? [])] } } : {}) }); return done("two entries in one"); }
    default: { const x = some(es), y = some(es); if (!x.steps?.[0].message || !y.steps?.[0].message || x === y) return null; [x.steps[0].message, y.steps[0].message] = [y.steps[0].message, x.steps[0].message]; return done("the messages of two steps exchanged"); }
  }
}
