// Self-test of the 0.1 faults (F8, docs/design/0.1-language.md): `loss … on` (requires ports included), `loss any`,
// `dup … on`, `reorder N` and `order none`; the budgets a proof states; what the typechecker rejects; and out-of-order
// steps in `viz run`. The random programs are in differential/run-faults.ts.
import { check, runComponent as runAny } from "../src/check/oracle.js";
import type { Step } from "../src/check/explore.js";
import { eachMutant } from "./mutant.js";

type R = ReturnType<typeof check>;
let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};
const show = (r: R) =>
  `${r.result}${"kind" in r && r.kind ? "/" + r.kind : ""}${"property" in r && r.property ? "/" + r.property : ""}${"states" in r ? ", " + r.states + " states" : ""}`;
const actions = (r: R) => (r.result === "violation" ? r.steps.map((s) => s.action) : []);
type Run = { result: string; message?: string; steps: Step[] };
const run = (service: string, component: string, trace: unknown[]): Run => {
  const r = runAny(service, component, { trace: trace.map((act) => ({ act })) as never }) as { result: string; message?: string; errors?: { message: string }[]; steps?: Step[] };
  return { result: r.result, message: r.message ?? r.errors?.map((e) => e.message).join("; "), steps: r.steps ?? [] };
};

// ---- a payment that asks a bank, and answers its client once the bank answers
const pay = (faults: string, opts: { idempotent?: boolean; prop?: string } = {}) => `
contract Pay {
  message Charge
  message Ok
  protocol { initial Idle  Idle ? Charge -> Busy  Busy ! Ok -> Idle }
}
contract Bank {
  message Debit
  message Done
${opts.idempotent ? "  idempotent Debit\n" : ""}  protocol { initial Idle  Idle ? Debit -> Wait  Wait ! Done -> Idle }
}
service Payments {
  provides cli: Pay
  requires bank: Bank
  property ${opts.prop ?? "answered: after cli?Charge respond cli!Ok"}
  ${faults}
}
`;
const payImpl = `
component PayImpl for Payments {
  on cli?Charge { send bank!Debit }
  on bank?Done { send cli!Ok }
}
`;

console.log("[loss on a requires port]");
{
  const r0 = check(pay("faults { loss 1 }"), payImpl);
  line(r0.result === "proved", `'loss 1' keeps its 0.x meaning, the provides ports only: the bank's messages arrive (${show(r0)})`);
  const r1 = check(pay("faults { loss 1 on bank }"), payImpl);
  line(r1.result === "violation" && r1.kind === "obligation" && actions(r1).some((a) => /^FAULT: the network loses (Debit|Done) .*'bank'/.test(a)),
    `'loss 1 on bank': a lost request or reply leaves the client unanswered (${show(r1)})`);
  const r2 = check(pay("faults { loss any on cli, bank }"), payImpl);
  line(r2.result === "violation" && r2.kind === "obligation", `'loss any' is finite: the search ends (${show(r2)})`);
  const r3 = check(pay("faults { loss any on cli }", { prop: "once: at_most 1 bank!Debit" }).replace("Busy ! Ok -> Idle", "Busy ! Ok -> End"), payImpl);
  line(r3.result === "proved", `any number of losses on the client's port, and still one debit per payment (${show(r3)})`);
}

console.log("[budgets in the verdict]");
{
  const r = check(pay("faults { loss any on cli, dup 1 on bank, reorder 2 }", { idempotent: true, prop: "once: at_most 1 bank!Debit" }).replace("Busy ! Ok -> Idle", "Busy ! Ok -> End"), payImpl);
  const texts = r.result === "proved" ? (r.faults ?? []).map((f) => f.text) : [];
  line(r.result === "proved" && JSON.stringify(texts) === JSON.stringify(["any number of losses on cli", "at most 1 copy on bank", "at most 2 reorderings on every port"]),
    `a proof states the budgets it holds for (${JSON.stringify(texts)})`);
  line(r.result === "proved" && JSON.stringify(r.faults![0]) === JSON.stringify({ fault: "loss", budget: "any", ports: ["cli"], text: "any number of losses on cli" }),
    "each budget is data too: fault, budget, ports and text");
  const none = check(pay(""), payImpl);
  line(none.result === "proved" && !("faults" in none), "without faults, a proof has no 'faults' key (the 0.x output, byte for byte)");
}

console.log("[copies: absorbed by the provider ('idempotent') or not]");
{
  // a copy of Debit reaches the bank after it answered: without 'idempotent' the bank takes it as a new request
  const trace = [
    { type: "env_send", port: "cli", msg: "Charge", values: [] },
    { type: "deliver", port: "cli" },
    { type: "dup", port: "bank", queue: "from_component", index: 0 },
    { type: "env_receive", port: "bank" },
    { type: "env_send", port: "bank", msg: "Done", values: [] },
    { type: "env_receive", port: "bank" },
  ];
  const a = run(pay("faults { dup 1 on bank }"), payImpl, trace);
  line(a.result === "stopped" && a.steps[6]?.action === "provider of 'bank' receives Debit",
    `without 'idempotent', the bank takes the copy as a second Debit (${a.steps[6]?.action ?? a.message})`);
  const b = run(pay("faults { dup 1 on bank }", { idempotent: true }), payImpl, trace);
  line(b.result === "stopped" && /^provider of 'bank' discards the copy of Debit/.test(b.steps[6]?.action ?? ""), `with 'idempotent Debit', it discards the copy (${b.steps[6]?.action ?? b.message})`);
  const c = run(pay("faults { dup 1 on bank }"), payImpl, [{ type: "env_send", port: "cli", msg: "Charge", values: [] }, { type: "dup", port: "cli", queue: "to_component", index: 0 }]);
  line(c.result === "error" && /not enabled/.test(c.message ?? ""), `'dup 1 on bank': the client's port gets no copy (${c.message})`);
  const r = check(pay("faults { dup 1 on bank }", { prop: "one: at_most 1 cli!Ok" }).replace("Busy ! Ok -> Idle", "Busy ! Ok -> End"), payImpl);
  line(r.result === "proved", `the component's protocol gate rejects the bank's second Done, so the client is answered once (${show(r)})`);
}

console.log("[reordering]");
{
  // the client puts two values, then gets one back: the three messages may all be in flight
  const svc = (faults: string, order = "") => `
type T = opaque
contract C {
  message First(v: T)
  message Second(v: T)
  message Get
  message Val(v: T)
${order}  queue 3
  protocol { initial S0  S0 ? First -> S1  S1 ? Second -> S2  S2 ? Get -> W  W ! Val -> S0 }
}
service S {
  provides cli: C
  property last: cli?Second(x) precedes each cli!Val(x)
  ${faults}
}
`;
  const comp = `
component W for S {
  var cur: T
  on cli?First(v) { cur = v }
  on cli?Second(v) { cur = v }
  on cli?Get { send cli!Val(cur) }
}
`;
  const sends = [
    { type: "env_send", port: "cli", msg: "First", values: ["#1"] },
    { type: "env_send", port: "cli", msg: "Second", values: ["#2"] },
    { type: "env_send", port: "cli", msg: "Get", values: [] },
  ];
  const a = run(svc("faults { reorder 1 }"), comp, [...sends, { type: "deliver", port: "cli", index: 1 }]);
  line(a.result === "stopped" && a.steps[4]?.action === "runtime rejects cli?Second(v=\"#2\"): outside the protocol in state 'S0' (explicit error to the sender) (FAULT: the network reorders: 1 older message still in flight)",
    `viz run: Second delivered before First, a reorder fault, rejected by the protocol gate (${a.steps[4]?.action ?? a.message})`);
  const b = run(svc("faults { reorder 1 }"), comp, [...sends, { type: "deliver", port: "cli", index: 1 }, { type: "deliver", port: "cli", index: 1 }]);
  line(b.result === "error" && /step 5: .* is not enabled/.test(b.message ?? ""), `a second out-of-order step needs a second fault (${b.message})`);
  const c = run(svc("", "  order none\n"), comp, [...sends, { type: "deliver", port: "cli", index: 2 }, { type: "deliver", port: "cli", index: 1 }]);
  line(c.result === "stopped" && /\(out of order, 2 older messages still in flight; 'order none'\)$/.test(c.steps[4]?.action ?? ""),
    `under 'order none', any message may come next, with no budget (${c.steps[5]?.action ?? c.message})`);
  const d = run(svc(""), comp, [...sends, { type: "deliver", port: "cli", index: 1 }]);
  line(d.result === "error" && /step 4: .* is not enabled/.test(d.message ?? ""), `without either, the queue is FIFO (${d.message})`);
  // here the client waits for the answer before it sends again, so each sequence that the gate accepts is one it could have sent
  // in order, and it is proved with reordering too (where that is not so: test/reorder.ts)
  for (const [what, s] of [["reorder 2", svc("faults { reorder 2 }")], ["order none", svc("", "  order none\n")]] as const) {
    const r = check(s, comp), f = check(svc(""), comp);
    line(r.result === f.result && r.result === "proved", `${what}: the same verdict as in order (${show(r)}; in order ${show(f)})`);
  }
}

console.log("[what the typechecker rejects]");
{
  const base = (faults: string, order = "") => `
contract C {
  message M
  message R
${order}  protocol { initial S  S ? M -> T  T ! R -> S }
}
service Svc {
  provides p: C
  requires q: C
  ${faults}
}
`;
  const comp = `
component Impl for Svc {
  on p?M { send p!R }
  on q?R { }
}
`;
  const cases: [string, string, string][] = [
    ["a port that does not exist", base("faults { loss 1 on nope }"), "there is no port 'nope'"],
    ["two loss budgets on one port", base("faults { loss 1, loss any on p }"), "port 'p' has two 'loss' budgets"],
    ["a port named twice", base("faults { dup 1 on p, p }"), "port 'p' is named twice"],
    ["reorder on an 'order none' contract", base("faults { reorder 1 on q }", "  order none\n"), "already possible"],
    ["'dup any' (copies of distinct messages accumulate)", base("faults { dup any }"), "expected an integer"],
    ["'order' twice", base("", "  order none\n  order fifo\n"), "declares 'order' twice"],
  ];
  for (const [what, s, frag] of cases) {
    const r = check(s, comp);
    const msg = r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : r.result;
    line(r.result === "error" && msg.includes(frag), `rejected: ${what} (${msg.slice(0, 110)})`);
  }
  const ok = check(base("faults { loss 1 on q, dup 1 on p, reorder 1 on p }"), comp);
  line(ok.result !== "error", `accepted: one budget of each kind per port (${show(ok)})`);
  const zero = check(base("faults { loss 1, loss 0 }"), comp);
  line(zero.result === "proved" && !("faults" in zero), `'loss 1, loss 0': the last one counts, as in 0.x (${show(zero)})`);

  // a negative budget: refused in every form that takes a number (a budget below 0 was never used up: any number of faults)
  const negative: [string, string][] = [
    ["loss -1", "type.negative_fault_budget"], ["loss -1 on q", "type.negative_fault_budget"], ["loss -9007199254740991", "type.negative_fault_budget"],
    ["dup -1", "type.negative_fault_budget"], ["dup -2 on p, q", "type.negative_fault_budget"],
    ["loss -1, loss 1", "type.negative_fault_budget"], ["loss 1, dup -1", "type.negative_fault_budget"],
    // the words of these three start a fault only before a number: the error is the parser's
    ["reorder -1", "syntax.expected_fault"], ["reorder -1 on q", "syntax.expected_fault"], ["dead_letter -1 on p", "syntax.expected_fault"],
    ["dead_letter 0 on p", "type.dead_letter_below_one"],
  ];
  const codeOf = (c: typeof check, f: string) => {
    try { const r = c(base(`faults { ${f} }`), comp, { maxStates: 5000 }); return r.result === "error" ? r.errors[0].code : show(r); }
    catch (e) { return (e as Error).message; } // a negative budget also made the replay of the counterexample fail
  };
  for (const [f, code] of negative) line(codeOf(check, f) === code, `rejected: 'faults { ${f} }' (${codeOf(check, f)})`);
  const minus = check(base("faults { loss -0, dup -0 on p }"), comp);
  line(minus.result === "proved" && !("faults" in minus), `'loss -0' is 'loss 0' (${show(minus)})`);
  const from = "if (typeof f.n === \"number\" && f.n < 0)";
  await eachMutant([
    { name: "a negative budget accepted", file: "lang/typecheck.ts", from, to: "if (false)" },
    { name: "only -1 accepted", file: "lang/typecheck.ts", from, to: "if (typeof f.n === \"number\" && f.n < -1)" },
    { name: "only named ports checked", file: "lang/typecheck.ts", from, to: "if (typeof f.n === \"number\" && f.n < 0 && f.on)" },
    { name: "loss only", file: "lang/typecheck.ts", from, to: "if (typeof f.n === \"number\" && f.n < 0 && f.kind === \"loss\")" },
    { name: "0 refused", file: "lang/typecheck.ts", from, to: "if (typeof f.n === \"number\" && f.n <= 0)" },
  ], (m, mutated) => {
    const caught = negative.filter(([f, code]) => codeOf(mutated, f) !== code).map(([f]) => f);
    if (mutated(base("faults { loss 0 }"), comp).result !== "proved") caught.push("loss 0");
    line(caught.length > 0, `mutation "${m.name}": fails ${caught.length ? caught.join("; ") : "nothing"}`);
  });
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
