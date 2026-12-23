// D6 (PO9, docs/design/po9-proof.md, section 6): a handler run that needs more than 12 external results is cut, a
// bound of the search, not a runtime_error; viz run and the runtime answer every call; viz check reports the bound
// B of each handler.
//   tsx test/d6.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, runComponent } from "../src/check/oracle.js";
import { Runtime } from "../src/runtime/index.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { compareE4 } from "./differential/compare-e4.js";
import { E2_CUTS, cutBad, cutText, cutsOfE2, generateCuts } from "./differential/generate-cuts.js";
import { eachMutant } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => {
  if (ok) passes++; else failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};
type R = ReturnType<typeof check>;
const show = (r: R) => r.result === "violation" ? `violation ${r.kind}${r.property ? ` of ${r.property}` : ""}` : r.result === "error" ? `error: ${r.errors.map((e) => e.message).join(" | ")}` : r.result === "inconclusive" ? `inconclusive (${r.reason.slice(0, 90)}…)` : r.result;

/** `n` calls in one run of `cli?Go`: if p(1) … if p(n) */
const calls = (n: number, f = "p", same = false) => Array.from({ length: n }, (_, i) => `if ${f}(${same ? 1 : i + 1}) { hits = 1 }`).join("  ");
const svc = (extra: string, ext = "external p(x: int[0..20]): bool", reply = "") => `
contract C {
  message Go
  message Bad
${reply ? "  message Reply\n" : ""}  queue 2
  protocol { initial I  I ? Go -> I  I ? Bad -> ${reply ? "W  W ! Reply -> I" : "I"} }
}
service S {
  provides cli: C
  ${ext}
${extra}}
`;
const comp = (go: string, bad = "", vars = "") => `
component K for S {
  var hits: int[0..1]
${vars}  on cli?Go { ${go} }
  on cli?Bad { ${bad} }
}
`;

console.log("[E2: the cut]");
{
  const r = check(svc(""), comp(calls(13)));
  line(r.result === "inconclusive" && !!r.cut && /cli\?Go/.test(r.cut) && /beyond the 12th/.test(r.cut), `13 calls, nothing else: inconclusive, naming the cut (${show(r)}; cut: ${r.result === "inconclusive" ? r.cut : ""})`);
  const r12 = check(svc(""), comp(calls(12)));
  line(r12.result === "proved", `exactly 12 calls: proved, as in 0.1 (${show(r12)})`);
  const rp = check(svc("  property no_bad: never cli?Bad\n"), comp(calls(13)));
  line(rp.result === "violation" && rp.kind === "property" && rp.property === "no_bad", `13 calls and a property broken elsewhere: that violation (${show(rp)})`);
  const rd = check(svc("", undefined, "reply"), comp(calls(13)));
  line(rd.result === "violation" && rd.kind === "deadlock", `13 calls and a deadlock at a state with no cut: the deadlock (${show(rd)})`);
}

console.log("[E4: the cut]");
{
  const r = check(svc(""), comp(calls(13)), { engine: "bdd" });
  line(r.result === "inconclusive" && r.cut === cutText("p") && (r as { engine?: string }).engine === "bdd", `13 calls: inconclusive, naming the cut (${show(r)})`);
  // a goal that only the cut run could reach is not said to be unreachable
  for (const engine of [undefined, "bdd"] as const) {
    const g = check(svc("  goal answered: reach cli!Reply\n", undefined, "reply"), comp("", `${calls(13)} send cli!Reply`), { engine });
    line(g.result === "inconclusive" && !!g.cut, `13 calls before the message that a goal reaches${engine ? "" : ", in E2"}: the cut, not an unreachable goal (${show(g)})`);
  }
  const r12 = check(svc(""), comp(calls(12)), { engine: "bdd" });
  line(r12.result === "proved", `exactly 12 calls: proved, as in 0.1 (${show(r12)})`);
  const rp = check(svc("  property no_bad: never cli?Bad\n"), comp(calls(13)), { engine: "bdd" });
  line(rp.result === "violation" && rp.property === "no_bad", `13 calls and a property broken elsewhere: that violation (${show(rp)})`);
  const rd = check(svc("", undefined, "reply"), comp(calls(13)), { engine: "bdd" });
  line(rd.result === "violation" && rd.kind === "deadlock", `13 calls and a deadlock at a state with no cut: the deadlock (${show(rd)})`);
}

console.log("[E4: a cut is of one action at one state, as in E2]");
{
  // which states are cut depends on the value received
  const s = svc("  property no_reply: never cli!Reply\n", undefined, "reply").replace("message Bad\n", "message Bad(v: int[0..9])\n");
  const c = (cut: string, send: string) => comp("").replace("on cli?Bad {  }", `on cli?Bad(v) { if v > 3 { ${cut} } else { ${send} } }`);
  for (const [name, cp, want] of [
    ["the values above 3 cut, the others break the property", c(calls(13), "send cli!Reply"), "violation property of no_reply"],
    ["the values up to 3 cut, the others break the property", c("send cli!Reply", calls(13)), "violation property of no_reply"],
    // E2 lists the result false first, so the run with true is listed in the second program only
    ["false needs 13 results, true breaks the property", c(`if p(0) { send cli!Reply } else { ${calls(13)} }`, calls(13)), "inconclusive"],
    ["true needs 13 results, false breaks the property", c(`if p(0) { ${calls(13)} } else { send cli!Reply }`, calls(13)), "violation property of no_reply"],
  ]) {
    const [r2, r4] = [check(s, cp), check(s, cp, { engine: "bdd" })];
    line(show(r2).startsWith(want) && show(r4).startsWith(want), `${name}: ${want} in both (E2 ${show(r2)}; E4 ${show(r4)})`);
  }
  const n = new Map<string, number>();
  let bad: string | null = null, goals = 0;
  await eachMutant([E2_CUTS], (_m, told) => {
    for (let seed = 1; seed <= 300 && !bad; seed++) {
      const g = generateCuts(seed, false), { e2, cuts } = cutsOfE2(told, g.service, g.component);
      const why = cutBad(compareE4(g.service, g.component, e2), e2, cuts);
      if (why) bad = `random program ${seed}: ${why}`;
      n.set(e2.result, (n.get(e2.result) ?? 0) + 1);
      if (e2.result === "inconclusive" && g.service.includes("goal ")) goals++;
    }
  });
  const of = (k: string) => n.get(k) ?? 0;
  line(!bad && of("violation") > 50 && of("inconclusive") > 50 && of("proved") > 10 && goals > 20, bad ?? `300 random programs with runs of more than 12 results: ${of("violation")} violations, ${of("inconclusive")} cuts (${goals} with a goal) and ${of("proved")} proofs, the same in E2 and E4`);
}

console.log("[the keyed checker: the cut, and the memo of a pure external]");
{
  const pure = "external pure p(x: int[0..20]): bool";
  const r = check(svc("", pure), comp(calls(13, "p")));
  line(r.result === "inconclusive" && !!r.cut, `13 distinct calls to a pure external: cut (${show(r)})`);
  const same = check(svc("", pure), comp(calls(13, "p", true)));
  line(same.result === "proved", `13 calls with the same arguments: the memo answers 12, not cut, proved (${show(same)})`);
  const rp = check(svc("  property no_bad: never cli?Bad\n", pure), comp(calls(13, "p")));
  line(rp.result === "violation" && rp.property === "no_bad", `13 distinct calls and a property broken elsewhere: that violation (${show(rp)})`);
}

console.log("[the keyed checker: the counterexample's replay across a cut]");
{
  // the search sorts the set (2, 5) and takes 2 first: no external call, then the forbidden send. The replay keeps
  // the insertion order (5, 2): 5 first makes 13 calls, a cut, and the run the search took must still be listed
  const sv = `
contract C {
  message Hi(v: int[2..5])
  message Lo(v: int[2..5])
  message Go
  message Out
  queue 2
  protocol { initial I  I ? Hi -> J  J ? Lo -> K  K ? Go -> K  K ! Out -> K }
}
service S {
  provides cli: C
  external p(x: int[0..20]): bool
  property no_out: never cli!Out
}
`;
  const cp = `
component K for S {
  var s: set int[2..5] max 2
  var seen: bool
  var first: int[0..5]
  var hits: int[0..1]
  on cli?Hi(v) { if v == 5 { add v to s } }
  on cli?Lo(v) { if v == 2 { add v to s } }
  on cli?Go {
    seen = false
    for x in s { if not seen { first = x  seen = true } }
    if size(s) == 2 { if first == 5 { ${calls(13)} }  send cli!Out }
  }
}
`;
  const r = check(sv, cp);
  line(r.result === "violation" && r.property === "no_out", `the property is broken, and its trace replays (${show(r)})`);
  // with a budget below the runs the replay lists past the cut: a resource limit, not an internal error
  const small = check(sv, cp, { maxStates: 100 });
  line(small.result === "inconclusive" && /found a violation \(property of no_out\)/.test(small.reason) && /resource limit/.test(small.reason), `a budget of 100: inconclusive, naming the violation found (${show(small)})`);
}

console.log("[the keyed checker: the replay does not list every run of an unrelated cut action]");
{
  // timers A then B are due at once. A runs a loop over 13 entries with a call each, which does not commute: 13!
  // orders times 2^12 results, every run cut. B breaks the property. The replay prunes A as the search did
  const sv = `
contract C {
  message Fill
  message Out
  queue 2
  protocol { initial I  I ? Fill -> J  J ! Out -> J }
}
service S {
  provides cli: C
  external p(x: int[0..20]): bool
  time { timer lag 10ms }
  property no_out: never cli!Out
}
`;
  const cp = `
component K for S {
  timer A
  timer B
  var s: set int[0..20] max 13
  var hits: int[0..1]
  on cli?Fill { ${Array.from({ length: 13 }, (_, i) => `add ${i + 1} to s`).join("  ")}  start A after 0ms  start B after 0ms }
  on A { for x in s { if p(x) { hits = 1 } } }
  on B { send cli!Out }
}
`;
  const t0 = Date.now();
  const r = check(sv, cp);
  line(r.result === "violation" && r.property === "no_out" && Date.now() - t0 < 60_000, `the violation of B, with its trace, in ~${Date.now() - t0} ms (${show(r)})`);
}

console.log("[viz run: every call answered, no cap]");
{
  const trace = { trace: [{ act: { type: "env_send", port: "cli", msg: "Go", values: [] }, externals: [] }, { act: { type: "deliver", port: "cli" }, externals: Array.from({ length: 13 }, () => ({ result: true })) }] };
  const r = runComponent(svc(""), comp(calls(13)), trace as never) as { result: string; reason?: string; needs?: unknown; steps?: { externals?: unknown[] }[] };
  const last = r.steps?.[r.steps.length - 1] as { externals?: unknown[] } | undefined;
  line(r.result === "stopped" && r.reason === "end of trace" && (last?.externals?.length ?? 0) === 13, `a run with 13 calls: runs to the end of its trace, with its 13 results (${r.result}: ${r.reason}, ${last?.externals?.length ?? 0} results)`);
}

console.log("[the runtime: every call answered once, no cap]");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-d6-"));
  const g = await loadGenerated(load(svc(""), comp(calls(13))), dir, "d6");
  const asked: number[] = [];
  const rt = new Runtime(g, { externals: { p: (x: unknown) => { asked.push(x as number); return x === 13; } } });
  const d = rt.receive("e", "cli", "Go", []);
  line(d.outcome === "received" && JSON.stringify(asked) === JSON.stringify(Array.from({ length: 13 }, (_, i) => i + 1)),
    `a handler with 13 calls: delivered, and the adapter asked once per call, in order (${d.outcome}, ${asked.length} calls)`);
  const thrower = new Runtime(g, { externals: { p: () => { throw new Error("adapter down"); } } });
  let err: unknown;
  try { thrower.receive("e", "cli", "Go", []); } catch (e) { err = e; }
  line(err instanceof Error && err.message === "adapter down", `an adapter that throws: its error leaves the step unchanged, as before (${err instanceof Error ? err.message : String(err)})`);
  const none = new Runtime(g, {});
  const dn = none.receive("e", "cli", "Go", []);
  line(dn.outcome === "violation" && dn.violation?.kind === "runtime_error" && /no implementation of the external predicate 'p'/.test(dn.violation.message ?? ""),
    `no adapter for the call: a runtime_error, as before (${dn.violation?.message})`);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("[the runtime: an adapter that delivers to another entity inside a call]");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-d6-"));
  const ts = `
contract Front {
  message Go
  message Beat
  protocol { initial I  I ? Go -> I  I ? Beat -> I }
}
service S {
  provides cli: Front
  external p(x: int[0..1]): bool
  time { timer lag 10ms }
}
`;
  const tc = `
component K for S {
  timer T
  var hits: int[0..1]
  on cli?Go { if p(1) { hits = 1 }  start T after 100ms }
  on cli?Beat { }
  on T { }
}
`;
  const g = await loadGenerated(load(ts, tc), dir, "d6t");
  const due: unknown[] = [];
  let inner: unknown;
  const rt: Runtime = new Runtime(g, { clock: () => 0, schedule: (t) => { due.push(t); }, externals: { p: () => { inner = rt.receive("other", "cli", "Beat", []).outcome; return true; } } });
  let err: unknown;
  let d: unknown;
  try { d = rt.receive("e", "cli", "Go", []).outcome; } catch (e) { err = e; }
  line(err === undefined && d === "received" && inner === "received" && due.length === 1, `the outer step keeps its clock and starts its timer (${err instanceof Error ? err.message : `${String(d)}, inner ${String(inner)}, ${due.length} timer`})`);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("[the bound B]");
{
  const r = check(svc(""), comp(calls(13)));
  const b = r.result !== "error" ? r.external_call_bound : undefined;
  line(JSON.stringify(b) === JSON.stringify({ "cli?Go": 13 }), `13 call sites: B is 13 (${JSON.stringify(b)})`);
  const loop = comp("for x in m { if p(x) { hits = 1 } }  if p(0) { hits = 0 } else { if p(1) { hits = 1 }  if p(2) { hits = 1 } }", "", "  var m: set int[0..20] max 5\n");
  const rl = check(svc(""), loop);
  const bl = rl.result !== "error" ? rl.external_call_bound : rl.errors.map((e) => e.message).join();
  line(JSON.stringify(bl) === JSON.stringify({ "cli?Go": 5 + 1 + 2 }), `a for over a set of max 5, and an if with 1 and 2 calls in its branches: B is 5 + 1 + 2 (${JSON.stringify(bl)})`);
  const big = check(svc(""), comp("for x in m { for y in m { if p(x) { hits = 1 } } }", "", "  var m: set int[0..20] max 9007199254740991\n"));
  const bb = big.result !== "error" ? big.external_call_bound : big.errors.map((e) => e.message).join();
  const want = (9007199254740991n * 9007199254740991n).toString();
  line(JSON.stringify(bb) === JSON.stringify({ "cli?Go": want }), `two nested loops over a set of max 2^53 - 1: B is exact, as a decimal string (${JSON.stringify(bb)})`);
  const none = check(svc(""), comp("hits = 1"));
  line(none.result !== "error" && none.external_call_bound === undefined, "no external call: no bound reported");
}

console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
if (failures) process.exit(1);
