// The fault-injecting store (docs/design/durable-proof.md 8.2; the faulty store of docs/design/durable-p5.md FM2):
// a store over the reference model that, on command, breaks SA1 or SA2 for a commit. A commit is its operations
// (FM1): W, the register takes S'; I(k), a record is inserted; D(k), a key is deleted. Per commit, a plan says what
// the store does with them:
//   - `honest`: the reference model's commit (with `onApplied`, a hook between its application and its answer, where a
//     fence turns the answer `ok` into `fenced`, durable-op6.md 3.1);
//   - `stale`: a lost update: T applied whole although the version is not `expect`, answered `ok`;
//   - `ops`: the operations listed in `now` applied at once, those in `later` kept pending, to be applied by `land` at
//     any later moment (also after the answer, or after the process crashed), the rest never; answered as `answer`.
//     This gives every strict part of a commit, a commit applied and answered `conflict`, a commit answered `ok` that
//     applies nothing, a commit applied later, and every combination over several commits.
// Of a log, W is the record of its last frame (R), and I and D are its things, each with the value that the commit gives it (L); and the clock (T). They are
// of a commit without an instance too (`change`, `planLog`).
// The faulty store respects SA2g (no operation of a commit of generation g applies while F > g) unless `anyGen`.
// FM3 holds by construction: it applies only operations of commits it was asked for, and changes no record.
import { canonical } from "./canonical.js";
import { planned, type Thing } from "./logs.js";
import { MemoryStore } from "./memory.js";
import { keyOf, type Clock, type CommitResult, type FenceResult, type FrameName, type Identity, type Json, type LogPart, type LogState, type LogTxn, type Position, type RecordKey, type Snapshot, type StateRecord, type StopList, type Store, type StoredRecord, type Txn } from "./types.js";

export type Op = { t: "W"; state: StateRecord } | { t: "I"; rec: StoredRecord } | { t: "D"; key: RecordKey }
  | { t: "R"; log: string; frame: FrameName & { sum: string } } | { t: "L"; log: string; thing: Thing; text?: string } | { t: "T"; clock: Clock };
export const opLabel = (o: Op): string => (o.t === "W" ? `W(${o.state.c})` : o.t === "I" ? `I(${keyOf(o.rec)})` : o.t === "D" ? `D(${o.key})` : o.t === "R" ? `R(${o.log}, ${o.frame.seen}, ${o.frame.c})`
  : o.t === "T" ? `T(${o.clock.now})` : `L(${o.log}, ${canonical({ ...o.thing, value: o.thing.value === null ? "gone" : undefined })})`);
/** the operations of `T`, in a fixed order: W, I(C'), I(O'1..O'n), D(k) for k in K */
export const opsOf = (T: Txn): Op[] =>
  [{ t: "W", state: T.state }, ...[T.commit, ...T.outbox].map((rec): Op => ({ t: "I", rec })), ...T.del.map((key): Op => ({ t: "D", key }))];
/** the operations on the logs of parts that `partOf` made: of each the record of its frame, then its things. `body`: the text of a body that a log has */
export const opsOfLogs = (parts: readonly LogPart[], clock: Clock | undefined, body: (log: string, at: Position) => string): Op[] => [
  ...parts.flatMap((p): Op[] => {
    const { plan, bodies } = planned(p)!, { seen, c, sum } = plan;
    return [{ t: "R", log: p.log, frame: { seen, c, sum } }, ...plan.things.map((thing): Op => ({ t: "L", log: p.log, thing, ...("body" in thing && thing.body !== undefined && { text: typeof thing.body === "number" ? bodies[thing.body]! : body(p.log, thing.body) }) }))];
  }), ...(clock ? [{ t: "T", clock } as const] : [])];

/** a commit submitted to the store; `n` counts the calls from 1 */
export interface Call { n: number; x: string; expect: number; g: number; T: Txn; ops: Op[] }
/** one without an instance */
export interface LogCall { n: number; g: number; T: LogTxn; ops: Op[] }
export type Plan =
  | { kind: "honest" }
  | { kind: "stale" }
  | { kind: "ops"; now: number[]; later?: number[]; answer: "ok" | "conflict" };
export interface PendingOp { id: number; call: number; x: string; g: number; op: Op }

export class FaultyStore implements Store {
  readonly inner: MemoryStore;
  /** the plan for each commit (default: honest) */
  plan: (c: Call) => Plan = () => ({ kind: "honest" });
  planLog: (c: LogCall) => Plan = () => ({ kind: "honest" });
  /** called between an honest commit's application and its answer */
  onApplied?: (c: Call) => void;
  /** SA2g broken: an operation of a commit of generation g may apply while F > g */
  anyGen = false;
  /** the operations of faulty commits not applied yet */
  pending: PendingOp[] = [];
  /** the number of faulty commits */
  faults = 0;
  private calls = 0;
  private ids = 0;

  constructor(inner: MemoryStore = new MemoryStore()) { this.inner = inner; }

  fence(h: number): FenceResult {
    const r = this.inner.fence(h);
    if (!this.anyGen) this.pending = this.pending.filter((p) => p.g >= this.inner.generation());
    return r;
  }
  read(x: string): Snapshot { return this.inner.read(x); }
  list(): string[] { return this.inner.list(); }
  outbox(x: string) { return this.inner.outbox(x); }
  stop(g: number, notice: Json): void { this.inner.stop(g, notice); }
  stops(): StopList { return this.inner.stops(); }
  stopRecord(g: number): Json | undefined { return this.inner.stopRecord(g); }
  id(): string { return this.inner.id(); }
  log(name: string): LogState | undefined { return this.inner.log(name); }
  logs(): string[] { return this.inner.logs(); }
  body(log: string, at: Position): Json | undefined { return this.inner.body(log, at); }
  times() { return this.inner.times(); }
  identity(): Identity { return this.inner.identity(); }
  private opsOn(parts: readonly LogPart[] | undefined, clock: Clock | undefined): Op[] { return opsOfLogs(parts ?? [], clock, (log, at) => this.inner.place(log, at)!.place as string); }

  commit(x: string, expect: number, g: number, T: Txn): CommitResult {
    const on = this.opsOn(T.logs, T.clock), call: Call = { n: ++this.calls, x, expect, g, T, ops: [...opsOf(T), ...on] };
    const p = this.plan(call);
    if (p.kind === "honest") {
      const r = this.inner.commit(x, expect, g, T);
      if (r !== "ok" || !this.onApplied) return r;
      this.onApplied(call);
      return this.inner.generation() === g ? "ok" : "fenced";
    }
    // (so T is read twice, for the `ops` a plan sees and for this copy, by design: only the copy is applied)
    // T encoded whole before any operation applies (a T that is not JSON throws and changes nothing; once encoded, no
    // operation throws, so `stale` applies whole), and its operations taken from that copy: a later change of the
    // caller's T changes no operation, applied now or kept for `land`
    const { logs: _, clock: __, ...own } = T;
    return this.part(p, x, g, call.n, [...opsOf(JSON.parse(canonical(own)) as Txn), ...on]);
  }
  change(g: number, T: LogTxn): CommitResult {
    const ops = this.opsOn(T.log && [T.log], T.clock), n = ++this.calls, p = this.planLog({ n, g, T, ops });
    return p.kind === "honest" ? this.inner.change(g, T) : this.part(p, "", g, n, ops);
  }
  /** a commit that is not honest: all of it or a part, whatever the store has */
  private part(p: Exclude<Plan, { kind: "honest" }>, x: string, g: number, call: number, ops: Op[]): CommitResult {
    this.faults++;
    if (!this.allowed(g)) return p.kind === "stale" ? "ok" : p.answer; // SA2g: nothing of it applies
    if (p.kind === "stale") { for (const o of ops) this.apply(x, o); return "ok"; }
    for (const i of p.now) this.apply(x, ops[i]);
    for (const i of p.later ?? []) this.pending.push({ id: ++this.ids, call, x, g, op: ops[i] });
    return p.answer;
  }

  /** applies the pending operation `id` now; under SA2g one of a fenced generation is dropped instead */
  land(id: number): boolean {
    const i = this.pending.findIndex((p) => p.id === id);
    if (i < 0) throw new Error(`no pending operation ${id}`);
    const [p] = this.pending.splice(i, 1);
    if (!this.allowed(p.g)) return false;
    this.apply(p.x, p.op);
    return true;
  }

  private allowed(g: number): boolean { return this.anyGen || g >= this.inner.generation(); }
  private apply(x: string, o: Op): void {
    if (o.t === "R") this.inner.made(o.log).register(o.frame);
    else if (o.t === "L") this.inner.made(o.log).set(o.thing, o.text);
    else if (o.t === "T") this.inner.clockAt(o.clock);
    else if (o.t === "W") this.inner.write(x, o.state);
    else if (o.t === "I") { if (!this.inner.has(x, keyOf(o.rec))) this.inner.insert(x, o.rec); }
    else this.inner.remove(x, o.key);
  }
}
