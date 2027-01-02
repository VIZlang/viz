/** Where a copy of a client's message may come (docs/design/durable-proof.md 4.7, Lemma CP): the one rule that the durable
 *  runtime's monitor and the trace's W4 read. */
import { isFinal } from "../lang/typecheck.js";
import type { Semantics } from "../run/step.js";

/** a message of a queue to the component, and how many were taken for the first time on that queue since: see `behind` */
export type Near = [id: string, later: number][];

/** Behind how many later messages of its queue a run of the model can have a copy, on port `i`, which the component provides and
 *  whose queue keeps its order. The copy was made while the message was in the queue, so with at most `queue` - 1 later ones
 *  (rule 7); one more stood in no place of it for each message that was lost and came by a copy. Where the two ends take turns
 *  the client sends again only after an answer: each later message needs a copy of its own. With `forgot`, a message that was answered
 *  before the one of the copy may count too, when a copy of it comes: as many more as the queue has other places (Lemma CP3) */
export function copyReach(sem: Pick<Semantics, "ports" | "faults" | "kind">, i: number, forgot = false): number {
  const { queue } = sem.ports[i].contract;
  const all = (kind: "dup" | "loss") => sem.faults.reduce((n, f) => n + (f.kind === kind && f.ports.includes(i) ? (f.n === "any" ? Infinity : f.n) : 0), 0);
  const others = Math.max(0, all("dup") - 1), lost = all("loss") + (forgot ? queue - 1 : 0), most = queue - 1 + (queue > 1 ? Math.min(lost, others) : 0);
  return takeTurns(sem, i) ? Math.min(most, others) : most;
}
/** whether the last `horizon` messages of port `i` can all be others than one of which a copy may still come: on a keyed port they may be of
 *  other conversations; on another they can only where they are no more than a copy can come behind (Lemma CP3) */
export const mayForget = (sem: Pick<Semantics, "ports" | "faults" | "kind">, i: number, horizon: number): boolean => sem.kind[i] === "keyed" || horizon <= copyReach(sem, i, true);
/** whether the two ends of the contract of port `i` take turns: no state lets both send, and after a message of one end only the
 *  other may send. A conversation that ends may start again */
export function takeTurns(sem: Pick<Semantics, "ports" | "kind">, i: number): boolean {
  const c = sem.ports[i].contract;
  if (c.timeouts?.size) return false; // (after a timeout the client may send again with no answer)
  const sends = (s: string) => new Set([...(c.trans.get(sem.kind[i] !== "plain" && isFinal(c, s) ? c.initial : s)?.keys() ?? [])].map((dm) => dm[0]));
  return [...c.trans].every(([s, on]) => sends(s).size < 2 && [...on].every(([dm, to]) => !sends(to).has(dm[0])));
}
/** `near` once `id` was taken for the first time: those of which a copy may still come. One that was turned away before (`anew`)
 *  was sent before those taken since, so it is not behind them */
export const behind = (near: Near, id: string, reach: number, anew: boolean): Near =>
  [...near.map(([x, n]): [string, number] => [x, anew ? n : n + 1]).filter(([, n]) => n <= reach), [id, 0]];

/** Of how many of the newest `dedup` records of a conversation that lives a copy can still come to port `i`, in any run of the
 *  model: `queue` + `dup` - 1 + `reorder`, each budget the sum of those that cover the port. 0 where there is no `dup` budget, so no copy;
 *  Infinity under `order none`, where a copy can wait behind any number of messages */
export function recordsWithCopies(sem: Pick<Semantics, "ports" | "faults">, i: number): number {
  const { queue, orderNone } = sem.ports[i].contract;
  const all = (kind: "dup" | "reorder") => sem.faults.reduce((n, f) => n + (f.kind === kind && f.ports.includes(i) ? Number(f.n) : 0), 0);
  const dup = all("dup");
  return !dup ? 0 : orderNone ? Infinity : queue + dup - 1 + all("reorder");
}
