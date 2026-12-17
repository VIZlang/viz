// CHECK (docs/design/durable-proof.md 3.4): the test of one instance's records, K0 to K5, and K6 of
// docs/design/durable-op6.md R2. A check passes, reports a store breach that names the effects (5.5), or is fenced: the
// store's generation is above the executor's, and the executor stops as if it crashed, with no breach.
import { canonical, sha256, type Json } from "./canonical.js";
import { commitKey, parseKey, type CommitId, type LiveEntry, type RecordKey, type Snapshot } from "./types.js";

/** What the executor remembers of `x` since its last passing check (5.5), all lost at a crash. */
export interface Memory {
  /** the outbox entries it handed */
  handed?: ReadonlySet<RecordKey>;
  /** acked(x): the commit records whose input it acknowledged (first or again) */
  acked?: ReadonlySet<RecordKey>;
  /** its effects, in order: the keys of the records they acted on */
  effects?: readonly RecordKey[];
}

export interface CheckOptions {
  /** the executor's generation (K6) */
  g: number;
  /** K0: the commit id the executor expects of the register (null: the empty store); none (undefined) after a
   *  restart, which skips K0 */
  expect?: CommitId | null;
  memory?: Memory;
}

export type OutboxNaming = "settled" | "handed" | "may have been handed" | "never handed";
export type InputNaming = "acknowledged" | "may have been acknowledged" | "extra";
/** What a breach names (5.5): every outbox entry and every commit record with an input present in the read, each with
 *  its status; every key of `live` that is missing, with what `live` holds of it; the extra keys; and the executor's
 *  effects since its last passing check. */
export interface Named {
  outbox: { key: RecordKey; status: OutboxNaming; extra: boolean }[];
  inputs: { key: RecordKey; ids: string[]; response: Json; status: InputNaming }[];
  missing: LiveEntry[];
  extra: RecordKey[];
  effects: RecordKey[];
}

export type CheckResult =
  | { verdict: "pass"; c: CommitId | null }
  | { verdict: "fenced"; F: number; g: number; effects: RecordKey[] } // the notice of R2: the effects from memory
  | { verdict: "breach"; failed: string[]; named: Named };

/** CHECK(x, D): K6, then K0 to K5 */
export function check(D: Snapshot, o: CheckOptions): CheckResult {
  if (D.F > o.g) return { verdict: "fenced", F: D.F, g: o.g, effects: [...(o.memory?.effects ?? [])] };
  const failed: string[] = [];
  if (D.F < o.g) failed.push(`K6: the store's generation ${D.F} is below the executor's ${o.g} (the store lost the fence)`);
  const S = D.state;
  if (o.expect !== undefined && (S?.c ?? null) !== o.expect)
    failed.push(`K0: the register's commit is ${S?.c ?? "none"}, the executor expects ${o.expect ?? "none"}`);
  const live = S?.man.live ?? [];
  const byKey = new Map(live.map((e) => [e.key, e]));
  if (!S) {
    if (D.records.size) failed.push(`K1: no state record, and ${D.records.size} record(s)`);
  } else {
    if (S.man.v !== S.v || S.man.c !== S.c) failed.push(`K4: the manifest names version ${S.man.v} of ${S.man.c}, the state record is ${S.v} of ${S.c}`);
    if (!byKey.has(commitKey(S.v, S.c))) failed.push(`K4: live lacks the commit record ${commitKey(S.v, S.c)}`);
    for (const e of live) if (parseKey(e.key).v > S.v) failed.push(`K4: ${e.key} in live has a version above ${S.v}`);
    const outs = live.filter((e) => e.kind === "outbox" && parseKey(e.key).c === S.c).sort((a, b) => parseKey(a.key).j - parseKey(b.key).j);
    if (outs.length !== S.man.n) failed.push(`K5: ${outs.length} outbox entries of ${S.c} in live, the manifest says ${S.man.n}`);
    else if (outs.every((e) => D.records.has(e.key)) && sha256(outs.map((e) => D.records.get(e.key))) !== S.man.hout)
      failed.push(`K5: the outbox entries of ${S.c} do not hash to hout`);
  }
  const missing = live.filter((e) => !D.records.has(e.key));
  const extra = [...D.records.keys()].filter((k) => !byKey.has(k)).sort();
  if (missing.length) failed.push(`K2: missing ${missing.map((e) => e.key).join(", ")}`);
  if (extra.length) failed.push(`K2: extra ${extra.join(", ")}`);
  for (const e of live) {
    const r = D.records.get(e.key);
    if (r && sha256(r) !== e.hash) failed.push(`K3: ${e.key} does not hash to its hash in live`);
  }
  if (!failed.length) return { verdict: "pass", c: S?.c ?? null };
  return { verdict: "breach", failed, named: name(D, byKey, missing, extra, o.memory ?? {}) };
}

function name(D: Snapshot, live: Map<RecordKey, LiveEntry>, missing: LiveEntry[], extra: RecordKey[], mem: Memory): Named {
  const present = [...D.records].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  // the head unit of each queue: the unsettled entries in live of the oldest commit that has one (3.5). 5.5 names it
  // `may have been handed` at a restart; the check does not know whether a restart came since, so it names it so at
  // every check, unless the executor's memory says it handed it (a superset: it never names a handed unit `never`)
  const head = new Map<string, CommitId>(), headV = new Map<string, number>();
  for (const [k, r] of present) {
    const e = live.get(k);
    if (r.kind !== "outbox" || e?.kind !== "outbox" || e.status !== "unsettled") continue;
    const q = canonical(r.queue);
    if (!headV.has(q) || r.v < headV.get(q)!) { headV.set(q, r.v); head.set(q, r.c); }
  }
  const named: Named = { outbox: [], inputs: [], missing, extra, effects: [...(mem.effects ?? [])] };
  for (const [k, r] of present) {
    const e = live.get(k);
    if (r.kind === "outbox") {
      const status: OutboxNaming = e?.kind === "outbox" && e.status === "settled" ? "settled" : mem.handed?.has(k) ? "handed"
        : !e || head.get(canonical(r.queue)) === r.c ? "may have been handed" : "never handed";
      named.outbox.push({ key: k, status, extra: !e });
    } else if (r.input) {
      const status: InputNaming = !e ? "extra"
        : (e.kind === "commit" && e.input?.status === "acknowledged") || mem.acked?.has(k) ? "acknowledged" : "may have been acknowledged";
      named.inputs.push({ key: k, ids: r.input.ids, response: r.response, status });
    }
  }
  return named;
}

/** every key a breach names: the records present that served an effect, and the missing keys of live */
export const namedKeys = (n: Named): Set<RecordKey> =>
  new Set([...n.outbox.map((o) => o.key), ...n.inputs.map((i) => i.key), ...n.missing.map((e) => e.key)]);
