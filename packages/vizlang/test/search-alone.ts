// `check` for the tests of the search over brokers, also on contracts on which `viz check` proves nothing (docs/design/f9-redelivery-proof.md, 4.3). Each call first asks what a user is told, with the rule
// on. Where that is `inconclusive` with `limit.broker_client_side`, the search alone must say `proved`, and that is the answer here; every other answer, a `violation` above all, is the user's own.
// The judge of the contract is written apart from `clientGoesOn`. This module is of the tests: test/broker-closed.ts shows that nothing outside them reaches the switch.
import { check as asUser } from "../src/check/oracle.js";
import { parse } from "../src/lang/parser.js";
import { searchHooks } from "../src/run/step.js";

searchHooks.closed = false;
export const CODE = "limit.broker_client_side";
/** The two columns, for the programs whose answer to a user is not that of the search */
export const met = { asked: 0, proved: 0, notProved: new Map<string, string>() };
export const key = (svc: string, comp: string): string => `${svc}\n---\n${comp}`;
/** Whether each contract of a port with a broker keeps the three conditions of docs/spec.md ("Where a proof is possible"), read from the text of the service, and not from what the type checker makes of it. Of all the transitions that the contract
 *  declares, a timeout is one (`S after D ? M -> F`). It is no send: the runtime of the side that receives it makes the message. But it leaves its state, so that state is no end: an end is a state that no transition leaves */
export function keeps(svc: string): boolean {
  const { decls } = parse(svc, "service"), service = decls.find((d) => d.kind === "service")!, on = new Set((service.broker ?? []).flatMap((b) => b.on.map((p) => p.name)));
  return service.ports.filter((p) => on.has(p.name)).every((p) => {
    const c = decls.find((d) => d.kind === "contract" && d.name === p.contract); if (c?.kind !== "contract") throw new Error(`no contract ${p.contract}`);
    const l = c.transitions, sends = l.filter((t) => t.after === undefined), ends = (st: string) => !l.some((t) => t.from === st);
    return sends.every((t) => (t.dir === "?") === (t.from === c.initial)) && sends.every((t) => t.dir !== "!" || t.msg !== "Ack" || t.to === c.initial || ends(t.to));
  });
}
export const check: typeof asUser = (svc, comp, opts) => {
  const told = (closed: boolean) => { const was = searchHooks.closed; searchHooks.closed = closed; try { return asUser(svc, comp, opts); } finally { searchHooks.closed = was; } };
  const user = told(true) as { result: string; code?: string }, no = user.result === "inconclusive" && user.code === CODE; met.asked++;
  if (user.result !== "proved" && !no) return user as ReturnType<typeof asUser>;
  if (keeps(svc) === no) throw new Error(`viz check says ${no ? `inconclusive (${CODE})` : "proved"} on a contract that ${no ? "keeps" : "does not keep"} the three conditions`);
  if (!no) { met.proved++; return user as ReturnType<typeof asUser>; }
  const stats = (opts as { stats?: Record<string, unknown> } | undefined)?.stats; if (stats) for (const k of Object.keys(stats)) delete stats[k];
  const alone = told(false); if (alone.result !== "proved") throw new Error(`the search alone says ${alone.result} where viz check says inconclusive (${CODE})`);
  met.notProved.set(key(svc, comp), user.code!); return alone;
};
