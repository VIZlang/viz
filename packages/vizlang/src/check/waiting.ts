// A run for a trace of the search in which a broker delivers again a message that the search kept without its key
// (docs/design/f9-redelivery-proof.md, "What the search forgets"): which of the messages sent before it is, found by trying
// each with `viz run`, which forgets nothing.
import type { RService, RType, Value } from "../lang/typecheck.js";
import { type RunOptions, type RunResult, run } from "../run/run.js";
import type { Step } from "../check/explore.js";
import type { Action } from "../run/step.js";
import type { ComponentImpl } from "./impl.js";

type Item = { act?: Action; externals?: unknown };
type Back = Omit<Extract<Action, { type: "redeliver" }>, "type"> & { type: "redeliver" | "resend" | "env_send"; watch?: boolean[]; start?: true; marked?: true };
/** Whether the action is a return: of a message that the search kept without its key, or forgot; or a new message with the key of one that it forgot */
export const comesBack = (a: unknown): a is Back => !!a && (a as Back).from !== undefined;

/** The most runs tried for one trace */
const TRIES = 200;
/** The most violations of a search, or states with a goal, for which a run is looked for */
export const MISSES = 20;

/** The run that `trace` stands for, if `want` accepts it: each message that comes back is one sent before, the latest that fits. The
 *  names of the two are then one name in the whole trace. Null when no choice gives such a run. */
export function realRun(service: RService, impl: ComponentImpl, trace: readonly unknown[], opts: RunOptions, want: (r: RunResult) => boolean): { steps: Step[]; named: (text: string) => string } | null {
  let left = TRIES;
  const go = (list: Item[], named: (text: string) => string): ReturnType<typeof realRun> => {
    const at = list.findIndex((x) => comesBack(x.act));
    if (at < 0) { if (left-- <= 0) return null; const r = run(service, impl, { ...opts, trace: list }); return want(r) ? { steps: r.steps!, named } : null; }
    const b = list[at].act as Back, contract = service.portByName.get(b.port)!.contract;
    for (let j = at - 1; j >= 0 && left > 0; j--) {
      const sent = list[j].act;
      if (sent?.type !== "env_send" || sent.port !== b.port || sent.msg !== b.msg) continue;
      const types = contract.messages.get(sent.msg)!.fields.map((f) => f.type);
      const next = unified(list, j, at, types);
      left--;
      const r = run(service, impl, { ...opts, ends: false, atEnd: undefined, trace: next.list.slice(0, at + 1) });
      if (r.result === "error" || (r.result === "violation" && at + 1 < next.list.length)) continue;
      const got = go(next.list, (x) => next.named(named(x)));
      if (got) return got;
    }
    // a message forgotten whole may also be one that was not sent before
    const { key, msg, values, watch } = b;
    if (b.from! >= 0 || b.type === "resend") return null; // (a late copy is one of a message sent before)
    const send: Item = { ...list[at], act: { type: "env_send", port: b.port, key: key!, msg: msg!, values: values!, ...(watch ? { watch } : {}) } };
    const plain = go([...list.slice(0, at), send, ...list.slice(at + 1)], named);
    if (plain) return plain;
    // or the broker still has the message of that key, and gives it up first: nobody sees that end, so the search has no step for it
    const freed = [...list.slice(0, at), { act: { type: "redeliver", port: b.port, key: key! } as Action }, send, ...list.slice(at + 1)];
    if (left-- <= 0) return null;
    const r = run(service, impl, { ...opts, ends: false, atEnd: undefined, trace: freed.slice(0, at + 2) });
    return r.result === "error" || (r.result === "violation" && at + 2 < freed.length) ? null : go(freed, named);
  };
  return go(trace.filter((x) => (x as Item).act) as Item[], (x) => x);
}

/** `list` with the message that comes back at `at` the one sent at `j`, which has its fields then */
function unified(list: Item[], j: number, at: number, types: RType[]): { list: Item[]; named: (text: string) => string } {
  const { from: _f, values, msg: _g, more: _m, nk: _n, watch: _w, start: _s, marked: _l, ...back } = list[at].act as Back, bare = { ...back, type: back.type === "resend" ? "resend" as const : "redeliver" as const }, sent = list[j].act as Extract<Action, { type: "env_send" }>;
  const as = new Map<Value, Value>(), of = (v: Value): Value => { let x = v; while (as.has(x)) x = as.get(x)!; return x; };
  const same = (x: Value, y: Value): void => { const a = of(x), b = of(y); if (a !== b) as.set(b, a); };
  same(sent.key!, bare.key!);
  const own = [...sent.values];
  for (const [k, t] of types.entries()) {
    if (t.k === "opaque") same(own[k], values![k]);
    else own[k] = values![k];
  }
  const name = (a: Action): Action => ({
    ...a, ...(a.key !== undefined ? { key: of(a.key) } : {}), ...("values" in a && a.values ? { values: a.values.map((v) => (typeof v === "string" && v[0] === "#" ? of(v) : v)) } : {}),
  }) as Action;
  return { named: (x) => x.replace(/#\d+/g, (v) => String(of(v))), list: list.map((x, k) => ({ ...x, act: name(k === at ? (bare as Action) : k === j ? { ...sent, values: own } : x.act!) })) };
}
