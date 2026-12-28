// A step that an error of the runtime itself cuts while it writes the instance (docs/design/f9-redelivery-proof.md 9.4, "A step that is cut"): a part of test/broker-units.ts.
// The error is thrown at each internal call in turn, once, in the step of a broker's second delivery, in the one of a timer, in a settlement and in the operator's own; then the host goes on: the same delivery again, and another message.
// Whatever the call was, everything that the second delivery makes is handed over, and nothing stays stuck.
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import type * as DurT from "../src/runtime/durable/index.js";
import type { CrossMod } from "./broker-cross.js";

const SVC = "type K = opaque contract D { key m: K message Job message More message Ack message Nack queue 2 protocol { initial R R ? Job -> W W ! More -> W W ! Ack -> E W ! Nack -> R } } contract O { message Out queue 9 protocol { initial I I ? Out -> I } } service S { provides a: D max 1 requires o: O external ok(): bool time { timer lag 1ms } faults { redeliver on a, dead_letter 2 on a } }";
const COMP = "component C for S per m: K { timer T on a?Job { send o!Out send a!More if ok() { send a!Ack } else { send a!Nack } start T after 5ms } on T { send o!Out } }";
type Cutting = "delivery" | "timer" | "settlement" | "operator";
class Cut extends RangeError {}

export async function brokerTorn(mod: CrossMod, tmp: string, every: number): Promise<{ bad: string | null; runs: number }> {
  const gen = await loadGenerated(load(SVC, COMP), tmp, "torn") as never;
  let armed = false, count = 0, at = 0, where = "";
  // each function of the two runtimes counts its calls while a step is armed
  const undo: (() => void)[] = [];
  for (const [C, name] of [[mod.D.DurableRuntime, "DurableRuntime"], [mod.R.Runtime, "Runtime"]] as const) {
    const on = C.prototype as unknown as Record<string, unknown>;
    for (const k of Object.getOwnPropertyNames(on)) {
      const d = Object.getOwnPropertyDescriptor(on, k)!, f = d.value as unknown;
      if (k === "constructor" || typeof f !== "function") continue;
      undo.push(() => { Object.defineProperty(on, k, d); });
      on[k] = function (this: unknown, ...a: unknown[]) { if (armed && ++count === at) { where = `${name}.${k}`; throw new Cut("Maximum call stack size exceeded"); } return (f as (...x: unknown[]) => unknown).apply(this, a); };
    }
  }
  /** the error at call `n` of the step `cut`: how many calls the step makes, and what is wrong after it */
  const run = (n: number, cut: Cutting): { calls: number; bad: string | null } => {
    count = 0; at = n; where = "";
    let now = 1_000, ok = false;
    const hs: DurT.HandOff[] = [], timers: Parameters<NonNullable<DurT.DurableOptions["schedule"]>>[0][] = [], had: string[] = [], refused: string[] = [];
    const rt = new mod.D.DurableRuntime(gen, { store: new mod.S.MemoryStore(), generation: 1, outside: () => true, copies: () => false, onUnknown: () => {}, externals: { ok: () => ok }, clock: () => now, schedule: (t: (typeof timers)[number]) => { timers.push(t); },
      unschedule: () => {}, onBreach: () => {}, onNotice: () => {}, onViolation: (_e: string, v: { kind: string }) => { refused.push(v.kind); }, onError: () => {}, transport: (h: DurT.HandOff) => { hs.push(h); } } as never);
    // (the host sees each error, and goes on)
    const quiet = (f: () => void) => { try { f(); } catch { /* told, and not the end of it */ } };
    const named = (m: DurT.HandOff["messages"][number]) => `${m.port}!${m.msg}${m.answers?.receipt ? ` ${m.answers.receipt}` : ""}`;
    const flush = () => { for (let h = hs.shift(), k = 0; h && k < 60; h = hs.shift(), k++) { const x = h; quiet(() => { x.done("taken"); }); for (const m of x.messages) had.push(named(m)); } };
    const job = (id: string, delivery: number) => rt.receive("#k", "a", "Job", [], { id, key: "#k", delivery, receipt: `${id}.${delivery}`, retry: true } as never);
    const step = (is: Cutting, f: () => void) => { armed = is === cut; quiet(f); armed = false; };
    rt.start();
    job("j", 1); flush(); ok = true;
    step("delivery", () => { job("j", 2); });
    // (the message at the head of the queue settles, by the answer of its receiver or by the operator's word: one that is cut is handed again)
    if (cut === "settlement") { const h = hs.shift()!; let done = false; step(cut, () => { h.done("taken"); done = true; }); for (const m of h.messages) if (done) had.push(named(m)); }
    if (cut === "operator") { const h = hs[0]; let done = false; step(cut, () => { rt.settleUnit("#k", { unit: h.unit, as: "taken", reason: "seen there", log: () => {} }); done = true; }); if (done) { hs.shift(); for (const m of h.messages) had.push(named(m)); } }
    now = 1_005;
    const fire = () => { const t = timers.at(-1); if (t && "timer" in t) rt.fire("#k", t.timer, t.generation, t.key); };
    step("timer", fire);
    const calls = count;
    // (the host fires again what it could not: a timer that has fired is discarded)
    quiet(fire);
    for (let k = 0; k < 4; k++) { quiet(() => { rt.wake("#k"); }); quiet(() => { rt.tick("#k"); }); flush(); }
    quiet(() => { job("j", 2); }); flush();
    now = 2_000;
    let next = "threw";
    quiet(() => { next = job("l", 1).outcome; });
    for (let k = 0; k < 4; k++) { quiet(() => { rt.wake("#k"); }); flush(); }
    const outs = had.filter((x) => x === "o!Out").length, is = next !== "received" ? `the next message is ${next}` : refused.length ? `the host is told ${refused.join()}` : !had.includes("a!Ack j.2") ? "the Ack of the second delivery is never handed over" : outs < 4 ? `${outs} messages of 4 are handed over on the other port` : null;
    return { calls, bad: is && `a step cut at call ${n} of its ${cut}, ${where}: ${is}` };
  };
  let runs = 0;
  try {
    for (const cut of ["delivery", "timer", "settlement", "operator"] as const) {
      const whole = run(Infinity, cut);
      if (whole.bad || whole.calls < 100) return { bad: whole.bad ?? `the ${cut} makes ${whole.calls} calls`, runs };
      for (let n = 1; n <= whole.calls; n += every) { runs++; const { bad } = run(n, cut); if (bad) return { bad, runs }; }
    }
  } finally { for (const f of undo) f(); }
  return { bad: null, runs };
}
