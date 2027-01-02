// What the runtime keeps of a port whose broker redelivers (docs/design/f9-redelivery-proof.md, section 9): which delivery the
// message that the broker holds came with, which delivery each answer is about, and the messages that are over.
// Internal, but for the types: no export path of the package reaches this module.
import crypto from "node:crypto";
import type { Conv } from "../run/step.js";
import type { Value } from "../lang/typecheck.js";

/** What names a delivery (9.2): the message's id, the broker's identity of the enqueue, and the broker's count of its sends. `e`: the runtime's
 *  own number of the message, one for each that it took as new (none: from before it had them, or a message that was over). `rec`: the broker's
 *  receipt of this one delivery, which its answer gives back */
export interface Named { id?: string; enq?: string; d: number; e?: number; rec?: string }
/** What the first delivery with a count was answered, for a retry of the request (L2) */
export interface First { outcome: string; reason?: string; state?: string }
/** 9.4, L3, where the runtime sees the queue whole: the states of the contract that the broker can be in, once it took all that the component sent since it sent the message
 *  (`now`), and if it took the first `Ack` of the message (`after`), whatever it took of the rest. None: it is not known */
export interface Placed { now?: string[]; after?: string[] }
/** The message that the broker holds for a conversation (`rd` of the state), as the broker names it. `d`: the count of its last
 *  delivery (none: the message is from before the ledger, and its next delivery says it); `s`: an answer to that delivery has settled; `c`:
 *  what the message is (`contentOf`); `late`: it came first with a later send than the first, so it may be one that ran before and was forgotten; `was`: a
 *  message with its id was over before; `own`: a step that took a delivery of it sent its `Ack` (1; 2: and a message with its id was over before, so a
 *  report has to name the enqueue), and `on`: that delivery. With a `loss` on the port it is the last delivery, until its `Ack` is counted as lost; `no`: the last delivery, whose `Nack` the broker refused, and `nack`: that `Nack`, by what the transport calls it; `came`: the greatest count of a send
 *  that came and was not run, since the message was over at the broker; `out`: the broker did not know a `Nack` before the last one, so it does not have the message: the `Ack`s that can be why, by what the transport calls them;
 *  `gaps`: the counts below the greatest that have not come and that nothing has counted as lost, where such a send may still come (`Runtime.sendsPass`): the last `dup` of them at most;
 *  `upto`: what was on its way to the broker when the step of the last delivery ended, all of which the broker has passed once it sends the message again (9.4, "The room") */
export interface Kept extends Placed { upto?: string[]; id?: string; enq?: string; e?: number; d?: number; s?: 1; first?: First; c?: string; late?: 1; was?: 1; own?: 1 | 2; on?: number; no?: number; nack?: string; came?: number; gaps?: Gaps; out?: string[] }
/** Counts of sends, each pair from..to */
export type Gaps = [from: number, to: number][];
/** How a message ended without an `Ack` that settled as taken: given up (`dead`), an `Ack` that the next message or the broker showed to
 *  have counted (`presumed`), another message of its key in its place (`replaced`), or dropped by the broker for another reason (`dropped`) */
export type How = "dead" | "presumed" | "replaced" | "dropped";
/** `d`: the count of its last delivery that came; `c`: what it is (`contentOf`); `q`: its queue, of one that is `presumed` while no other message of
 *  its key has come since: until then, a dead letter of it is in its place; `body`: such a message itself, with
 *  `Placed`, and where `new` has to differ from its fields (`Runtime.keepsFields`); `inferred`: the next message of its key made its dead letter, and its report
 *  has not come yet (1: that message counted the sends that were lost; 2: the report does, as a send may still have been on its way); `came`: the greatest count of a send that came after its end, whether it was run as a copy or not at all; `gaps`: as in `Kept`; `w`: of one whose `Ack` was taken, the `Nack`s of that same delivery whose settlement is still to come, by what the transport calls them, with the queue and the count */
export interface Over extends Placed { how: How | "ack"; d: number; first?: First; c?: string; q?: string; body?: { m: string; a: (Value | null)[] }; inferred?: 1 | 2; e?: number; own?: 1 | 2; came?: number; gaps?: Gaps; w?: { q: string; d: number; ids: string[] } }
/** The end `how` of the message that was held. (Its `gaps` only where a later send or a report can still count them) */
export const endOf = (k: Kept, how: Over["how"], d: number): Over => ({ how, d, ...(k.first ? { first: k.first } : {}), ...(k.c !== undefined ? { c: k.c } : {}), ...(k.e !== undefined ? { e: k.e } : {}), ...(k.own ? { own: k.own } : {}), ...(k.came !== undefined ? { came: k.came } : {}), ...(k.gaps && (how === "presumed" || how === "dead") ? { gaps: k.gaps } : {}) });
/** The counts that have not come, once the send `d` did: of `gaps`, and of those after `last`, the greatest that had come */
export const gapsPast = (gaps: Gaps | undefined, last: number, d: number): Gaps =>
  (d > last ? [...(gaps ?? []), [last + 1, d - 1]] as Gaps : (gaps ?? []).flatMap(([a, b]): Gaps => (d < a || d > b ? [[a, b]] : [[a, d - 1], [d + 1, b]]))).filter(([a, b]) => a <= b);
/** Of the counts `gaps` that have not come, once the broker made `last` sends: how many are `lost` for certain, and those that can still be on their way. While one is, each send after it needs a `dup`, and
 *  the port has `dup` of them (9.4, "A hole") */
export const lostOf = (gaps: Gaps, last: number, dup: number): { lost: number; gaps: Gaps } => {
  const from = last - dup;
  return { lost: gaps.reduce((n, [a, b]) => n + Math.max(0, Math.min(b + 1, from) - a), 0), gaps: gaps.map(([a, b]): [number, number] => [Math.max(a, from), b]).filter(([a, b]) => a <= b) };
};
/** How many of the `N` sends of the message `x`, which the broker gave up, did not come. (Each gap by itself first: no sum is more than `N` then, so each is exact) */
export const notCome = (x: { d?: number; came?: number; gaps?: Gaps }, N: number): number => (x.gaps ?? []).reduce((n, [a, b]) => n + (b - a + 1), Math.max(0, N - Math.max(x.d ?? 0, x.came ?? 0)));
/** Whether a report is to come that counts the sends of the message `x`, which is over: of one that is `presumed`, or whose dead letter was inferred where the next message did not count them */
export const toReport = (x: Over): boolean => x.how === "presumed" || x.inferred === 2;
/** A `Nack` that settled as lost while an `Ack` of its message was before it: what the transport calls it, and the delivery that it is about */
export type Behind = [id: string, d: number];
/** An answer on its way: the delivery that it answers. `off`: the queue that it left before it settled, at a contract timeout or since a later
 *  message of the peer, or a later answer that settled, says that the peer has passed it. `h`: it settled as `unknown`, and waits for the word of another (L5). `had`: a later one was refused, or a later `Nack` taken, so it did not end the message. `in`: the
 *  step that took the delivery sent it, so a proof assumes that it comes in time (`answer_in_time`) */
export interface Answered extends Named { ack: boolean; off?: string; h?: 1; had?: 1; in?: 1; /** an `Ack` that its step sent after the `Nack` of the last delivery: a broker that took that one has the `Ack` as a stale one */ aft?: 1; /** of an `Ack` of a later step, in order: the `Nack`s behind it that settled as lost */ lb?: Behind[]; /** an `Ack` that was counted as lost before it had a word, and the delivery that showed it, by its count (0: the report) */ sp?: number }

export interface Ledger {
  /** by queue: the message that the broker holds */
  kept: Map<string, Kept>;
  /** by queue: the delivery that the component took last, which its next answer is about */
  work: Map<string, Named>;
  /** by the identity that the transport settles them by */
  ans: Map<string, Answered>;
  /** the messages that are over, by port, id, enqueue and content: with an `Ack` that settled as taken, and in another way */
  done: Map<string, Over>;
  dead: Map<string, Over>;
  /** the breaches told, by their identity (PO11) */
  told: Set<string>;
  /** the conversations that nothing but the broker is in (9.3), by queue: no step on another key reads them */
  rest: Map<string, Conv>;
  /** by queue: the messages on their way that the broker has passed, by what it sent or reported since: they take no room (9.4, "The room") */
  past: Map<string, string[]>;
  /** the number of the instance's last step, for the places (9.7) */
  at: number;
  /** the last number that a message got (`Named.e`) */
  seq: number;
  /** the instance is from before the ledger: a report of a message that is not known may be of a dead letter told then (9.9) */
  from?: 0;
}
export interface LedgerData {
  ledger: 1; kept: [string, Kept][]; work: [string, Named][]; ans: [string, Answered][]; done: [string, Over][]; dead: [string, Over][];
  told: string[]; rest: [string, Conv][]; past?: [string, string[]][]; at: number; seq?: number; from?: 0;
}
/** Each port of an instance keeps this many messages of each of the two kinds that are over; the oldest goes */
export const OVER_KEEP = 256;
/** An instance keeps the identities of this many breaches of its brokers */
export const TOLD_KEEP = 256;

export const newLedger = (): Ledger => ({ kept: new Map(), work: new Map(), ans: new Map(), done: new Map(), dead: new Map(), told: new Set(), rest: new Map(), past: new Map(), at: 0, seq: 0 });
export const ledgerData = (l: Ledger): LedgerData => ({ ledger: 1, kept: [...l.kept], work: [...l.work], ans: [...l.ans], done: [...l.done], dead: [...l.dead], told: [...l.told], rest: [...l.rest], ...(l.past.size ? { past: [...l.past] } : {}), at: l.at, seq: l.seq, ...(l.from !== undefined ? { from: l.from } : {}) });
export const ledgerOf = (d: LedgerData): Ledger => ({ kept: new Map(d.kept), work: new Map(d.work), ans: new Map(d.ans), done: new Map(d.done), dead: new Map(d.dead), told: new Set(d.told), rest: new Map(d.rest), past: new Map(d.past ?? []), at: d.at, seq: d.seq ?? 0, ...(d.from !== undefined ? { from: d.from } : {}) });

/** What a message is, for the ledger to tell when its broker uses one id for two: its queue (the port and the key), its name and its fields */
export const contentOf = (qk: string, msg: string, fields: readonly unknown[]): string => crypto.createHash("sha256").update(JSON.stringify([qk, msg, fields])).digest("base64").slice(0, 22);

const overKey = (i: number, id: string, enq?: string, c?: string) => `${i}|${JSON.stringify([id, enq ?? null, c ?? null])}`;
/** The messages `id` of port `i` among those that are over, the last one first: with their enqueue and the message, which is `c` or not known to be another.
 *  (A broker can use one id for two messages, which it is told of: each has its own place here) */
function* namedSo(those: Map<string, Over>, i: number, id: string, c?: string): Generator<[key: string, enq: string | undefined, x: Over]> {
  const from = `${i}|[${JSON.stringify(id)},`;
  for (const [k, x] of [...those].reverse()) if (k.startsWith(from) && (c === undefined || x.c === undefined || x.c === c)) yield [k, (JSON.parse(k.slice(k.indexOf("|") + 1)) as (string | null)[])[1] ?? undefined, x];
}
/** The message `id` of port `i` among those that are over: with the same enqueue, where both have one, and the same content `c` */
export function overOf(those: Map<string, Over>, i: number, id: string, enq?: string, c?: string): Over | undefined {
  const all = [...namedSo(those, i, id, c)];
  return (enq === undefined ? all[0] : all.find(([, e]) => e === enq) ?? all.find(([, e]) => e === undefined))?.[2];
}
/** Whether that is the same enqueue of it, and known to be */
export const sameEnqueue = (those: Map<string, Over>, i: number, id: string, enq?: string, c?: string): boolean => enq !== undefined && [...namedSo(those, i, id, c)].some(([, e]) => e === enq);
/** The number (`Named.e`) of the message with the id `id` of port `i` that came last, of those that the ledger has */
export const lastOf = (l: Ledger, i: number, id: string): number => Math.max(0, ...[...l.kept].filter(([k, x]) => k.startsWith(`${i}|`) && x.id === id).map(([, x]) => x.e ?? 0), ...[l.done, l.dead].flatMap((those) => [...namedSo(those, i, id)].map(([, , x]) => x.e ?? 0)));
/** Whether the ledger has the id `id` of port `i` for another message than `c` */
export const anothers = (l: Ledger, i: number, id: string, c: string): boolean => [...l.kept].some(([k, x]) => k.startsWith(`${i}|`) && x.id === id && x.c !== undefined && x.c !== c)
  || [l.done, l.dead].some((those) => [...namedSo(those, i, id)].some(([, , x]) => x.c !== undefined && x.c !== c));
/** Another message has come on the queue `qk`: a dead letter of one that was presumed there has no place any more */
export function passed(l: Ledger, qk: string): void {
  for (const [k, { q, now: _n, after: _a, body: _b, ...x }] of l.dead) if (q === qk) l.dead.set(k, x);
}
/** The message is over (it is among the others no more) */
export function isOver(l: Ledger, i: number, id: string, enq: string | undefined, x: Over): void {
  notOver(l, i, id, enq, x.c);
  const those = x.how === "ack" ? l.done : l.dead;
  those.set(overKey(i, id, enq, x.c), x);
  let n = 0;
  for (const o of those.keys()) if (o.startsWith(`${i}|`)) n++;
  if (n > OVER_KEEP) for (const o of those.keys()) if (o.startsWith(`${i}|`)) { those.delete(o); break; }
}
/** The message `id` is new again: it is over no more */
export function notOver(l: Ledger, i: number, id: string, enq?: string, c?: string): void {
  for (const those of [l.done, l.dead]) for (const [k, e] of [...namedSo(those, i, id, c)]) if (e === enq) those.delete(k);
}

/** What the adapter says of a report (9.5) */
export type Reason = "limit" | "expired" | "purged" | "rejected";
export const REASONS: readonly string[] = ["limit", "expired", "purged", "rejected"];
/** The free places of a broker's port, and the number of the step that they are after: the pair with the greatest `at` counts */
export interface Places { places: number; at: number }

// ---- the same over HTTP (9.2, 9.5, 9.7), for both adapters

/** What a delivery's headers say of it: `Delivery-Count`, from 1, `Enqueue-Id` and `Delivery-Receipt`. It throws for a count that is none */
export function sendOf(h: Record<string, string | string[] | undefined>): { delivery?: number; enqueued?: string; receipt?: string } {
  const n = h["delivery-count"], e = h["enqueue-id"], r = h["delivery-receipt"];
  if (n !== undefined && !(typeof n === "string" && /^[1-9]\d{0,14}$/.test(n))) throw new Error("Delivery-Count is the broker's count of its sends of the message, a whole number from 1");
  return { ...(n !== undefined ? { delivery: Number(n) } : {}), ...(typeof e === "string" ? { enqueued: e } : {}), ...(typeof r === "string" ? { receipt: r } : {}) };
}
/** The free places as a header, of an answer to a delivery or a report and of a message to the broker */
export const placesHeader = (p: Places | undefined): Record<string, string> => (p ? { places: `${p.places}; at=${p.at}` } : {});
/** The headers of an `Ack` or a `Nack` to a broker: the delivery that it answers. `own`: the message's id as its adapter gave it */
export const answersHeaders = (o: { answers?: { id?: string; enqueued?: string; receipt?: string; delivery: number; stale: boolean }; places?: Places }, own: (id: string) => string): Record<string, string> => ({
  ...(o.answers ? {
    ...(o.answers.id !== undefined ? { "answers-id": own(o.answers.id) } : {}), ...(o.answers.enqueued !== undefined ? { "answers-enqueue": o.answers.enqueued } : {}), ...(o.answers.receipt !== undefined ? { "answers-receipt": o.answers.receipt } : {}),
    "answers-delivery": String(o.answers.delivery), "answers-stale": String(o.answers.stale),
  } : {}), ...placesHeader(o.places) });
/** Whether the broker's answer to an `Ack` or a `Nack` says that it does not have the message any more: a 2xx with `{"outcome":"unknown"}` */
export function isAbsent(status: number, body: string | undefined): boolean {
  if (status < 200 || status >= 300 || !body) return false;
  try { return (JSON.parse(body) as { outcome?: unknown } | null)?.outcome === "unknown"; } catch { return false; }
}
/** Whether a delivery on the port of a broker made no step: its answer is none to keep on record */
export const noStep = (d: { outcome: string; replayed?: true }): boolean => d.outcome === "ignored" || d.outcome === "refused" || d.replayed === true;
