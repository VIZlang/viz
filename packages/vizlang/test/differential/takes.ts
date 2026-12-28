// The out-of-order takes of a state, listed again without `Semantics.enabled`. That function leaves out those it holds to lead to
// nothing new (docs/design/reorder-takes.md), and a reference explorer that takes its actions from it leaves out the same ones: so the
// false `proved` that its old rule gave was seen by none of them.
import { Action, Msg, Semantics, State } from "../../src/run/step.js";

/** The actions `acts` that `sem.enabled` gave in `s`, with every message of a queue that may be taken before older ones: each index from 1. */
export function everyTake(sem: Semantics, s: State, acts: Action[]): Action[] {
  const out = acts.filter((a) => !((a.type === "deliver" || a.type === "env_receive") && a.index !== undefined));
  sem.ports.forEach((p, i) => {
    if (!p.contract.orderNone && !sem.faults.some((f, x) => f.kind === "reorder" && f.ports.includes(i) && s.fb[x] !== 0)) return;
    const pair = (ci: Msg[], co: Msg[], key: { key?: string }) => {
      for (let index = 1; index < co.length; index++) out.push({ type: "env_receive", port: p.name, ...key, index } as Action);
      for (let index = 1; index < ci.length; index++) {
        const a = { type: "deliver", port: p.name, ...key, index } as Action, m = ci[index];
        out.push(a);
        // an instant or a timeline value may come outside its window (`late`). A copy on a `requires` port is discarded, and has none, but where
        // it comes before its original: it is the message then. `Semantics.enabled` leaves that one out (Lemma R5 there), and this does not
        const discarded = m.d && !p.provided && !ci.some((x) => !x.d && x.id === m.id);
        if (!discarded && p.contract.messages.get(m.m)!.fields.some((f) => (sem.timed && f.type.k === "time") || f.type.k === "timeline")) out.push({ ...a, late: true } as Action);
      }
    };
    if (sem.kind[i] === "plain") pair(s.ci[i], s.co[i], {});
    else for (const c of s.cv![i]) pair(c.ci, c.co, sem.kind[i] === "keyed" ? { key: c.k as string } : {});
  });
  return out;
}
