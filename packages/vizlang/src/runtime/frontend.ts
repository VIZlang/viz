// Item 9 in the runtime (docs/design/item9-proof.md 3.1 and 3.8): what an instance keeps of the exchanges of its
// request/response ports, in one field (`Instance.rr`), and the refusal of the durable runtime, which does not run these forms yet.
import { RuntimeErr } from "../check/impl.js";
import { type RPort, type RService, type Value } from "../lang/typecheck.js";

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

/** A port with `log on` that a runtime without a log cannot serve: one that appends, whose message is to be in the log with the step that sends it; and with `reads`, one that reads too */
export function logPort(service: Pick<RService, "ports" | "broker">, reads: boolean): RPort | undefined {
  const { ports, broker } = service;
  return ports.find((p) => p.append || (reads && !!broker && Object.hasOwn(broker, p.name) && !!broker[p.name].log));
}

/** Until the third part of item 9's M3 is done, the durable runtime keeps no reply on record: it refuses the request clauses alone. And without the logs
 *  of a folder (log/serve.ts), each port with `log on`: what one appends has to be in the commit of its step. `logs`: it has them. */
export function refuseClauses(service: unknown, logs = false): void {
  const s = service as Pick<RService, "ports" | "broker">, log = logPort(s, true), p = s.ports.find(pairsReplies);
  if (log && !logs) throw new RuntimeErr(`port '${log.name}' has 'log on ${log.name}', and serveDurable has no log: serveFolder serves the program, with the logs of its folder. Runtime runs it in process, and hands the host what it appends`, undefined, { code: "runtime.log_unsupported", values: { port: log.name } });
  if (p) throw new RuntimeErr(`port '${p.name}' has request clauses, and the durable runtime does not keep the record of a reply yet; Runtime does, in process`, undefined, { code: "runtime.frontend_forms", values: { port: p.name } });
}
