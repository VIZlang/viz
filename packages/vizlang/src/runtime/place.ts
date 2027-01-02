/** How far behind its message a copy of it can come, for what the runtimes keep to answer it (docs/design/durable-l0.md, Lemma D2).
 *  Internal: no export path of the package reaches this module. */
import type { Semantics } from "../run/step.js";

/** Of how many of the newest `dedup` records of a conversation that lives a copy can still come to port `i`, in any run of the
 *  model: `queue` + `dup` - 1 + `reorder`, each budget the sum of those that cover the port. 0 where there is no `dup` budget, so no copy;
 *  Infinity under `order none`, where a copy can wait behind any number of messages */
export function recordsWithCopies(sem: Pick<Semantics, "ports" | "faults">, i: number): number {
  const { queue, orderNone } = sem.ports[i].contract;
  const all = (kind: "dup" | "reorder") => sem.faults.reduce((n, f) => n + (f.kind === kind && f.ports.includes(i) ? Number(f.n) : 0), 0);
  const dup = all("dup");
  return !dup ? 0 : orderNone ? Infinity : queue + dup - 1 + all("reorder");
}
