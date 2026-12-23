// Item 9 in the runtime (docs/design/item9-proof.md 3.1 and 3.8): what an instance keeps of the exchanges of its
// request/response ports, in one field (`Instance.rr`), and the refusal of the durable runtime, which does not run these forms yet.
import { RuntimeErr } from "../check/impl.js";
import { frontendPort, type RPort, type Value } from "../lang/typecheck.js";

/** The reply to a request: its message, its id, and its fields by name in wire form */
export interface Reply { message: string; id: string; fields: Record<string, Value> }
/** A reply a step sent, with the port, the conversation (on a keyed port) and the id of the request it answers */
export interface SentReply { port: string; key?: Value; request: string; reply: Reply }
/** What a request the gate refused was answered (`ref`). `code`: `runtime.key_reuse`, an opening with a used key */
export interface Refusal { outcome: "rejected" | "refused"; reason?: "protocol" | "late" | "window"; state?: string; code?: "runtime.key_reuse" }

/** The record of one request id of a request/response port. `k`: its conversation (null on a port without a key); `h`:
 *  the request's content, as text; then what became of it: nothing yet (`pend`), its `reply` (`rep`), or the refusal
 *  (`ref`). `reused`: the breach that the id came again as another request is reported (A6's ledger) */
export interface Exchange { k: Value | null; h: string; reply?: Reply; ref?: Refusal; reused?: true }
/** The exchanges of an instance: `x`, by port and request id (`exchangeKey`); `pend`, the id of the request each queue
 *  (`qkey`) has no reply to yet; `end`, A9's ledger: the requests (`port?Msg`) refused at the end of the range of dates,
 *  while the stretch of refusals lasts; `taken`, for `key fresh`: the conversations (`port|key`) of the requests on record
 *  that were taken, made from `x` when first asked for */
export interface Exchanges { x: Map<string, Exchange>; pend: Map<string, string>; end: string[]; taken?: Set<string> }
export interface ExchangesData { x: [string, Exchange][]; pend: [string, string][]; end: string[] }

export const exchangeKey = (port: number, id: string) => `${port}|${id}`;
/** Whether a request on record was taken in a conversation of key `k` of port `port` (null on a `per` component's) */
export function wasTaken(e: Exchanges, port: number, k: Value | null): boolean {
  e.taken ??= new Set([...e.x].flatMap(([id, x]) => (x.ref ? [] : [`${id.slice(0, id.indexOf("|"))}|${x.k}`])));
  return e.taken.has(`${port}|${k}`);
}
export const noExchanges = (): Exchanges => ({ x: new Map(), pend: new Map(), end: [] });
export const exchangesData = (e: Exchanges): ExchangesData => ({ x: [...e.x], pend: [...e.pend], end: e.end });
export const exchangesOf = (d: ExchangesData): Exchanges => ({ x: new Map(d.x), pend: new Map(d.pend), end: [...d.end] });

/** Whether a reply of the port is owed to the component's client: a `provides` port with request clauses. */
export const pairsReplies = (p: RPort): boolean => p.provided && !!p.contract.requests;

/** Until the second part of item 9's M3 is done, `serveDurable` serves no program with request clauses, reads or senders: `who` refuses it. */
export function refuseForms(service: unknown, who: string): void {
  const p = frontendPort(service as { ports: RPort[] });
  if (p) throw new RuntimeErr(`port '${p.name}' has request clauses, reads or senders, and ${who} does not run their rules yet; Runtime does, in process`, undefined, { code: "runtime.frontend_forms", values: { port: p.name } });
}
/** Until its third part is done, the durable runtime keeps no reply on record: it refuses the request clauses alone. */
export function refuseClauses(service: unknown): void {
  const p = (service as { ports: RPort[] }).ports.find(pairsReplies);
  if (p) throw new RuntimeErr(`port '${p.name}' has request clauses, and the durable runtime does not keep the record of a reply yet; Runtime does, in process`, undefined, { code: "runtime.frontend_forms", values: { port: p.name } });
}
