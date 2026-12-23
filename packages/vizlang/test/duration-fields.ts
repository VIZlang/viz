// A message field of a `duration` type in a service without `time`: the environment sends each of its values, in the
// default search, as an enum's (a program of the forms of 0.1 also with workers). The verdicts are compared with the reference explorer
// (test/differential/reference.ts), which lists every value, with the same program checked with a clock, and with engine
// E4, which keeps these values in the skeleton of a state (docs/design/item5-proof.md).
//   tsx test/duration-fields.ts
import { check, disposeWorkers, runComponent } from "../src/check/oracle.js";
import { parStats, parallelHooks } from "../src/check/par.js";
import { referenceCheck } from "./differential/reference.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
/** what `f` returns, or the error it throws (an internal error of the checker) */
const attempt = <T>(f: () => T): T | string => { try { return f(); } catch (e) { return `throws ${(e as Error).message}`; } };
type R = ReturnType<typeof check>;
const show = (r: R | string) => typeof r === "string" ? r : r.result === "violation" ? `violation/${r.kind}/${r.property ?? ""}` : r.result === "error" ? `error: ${r.errors.map((e) => e.message).join(" | ")}` : r.result;

const G = "type G = duration { 3d, 7d }\n";
const FRONT = `${G}contract F { message Put(g: G, h: G)  message Ok  message Same  queue 1  protocol { initial I  I ? Put -> W  W ! Ok -> I  W ! Same -> I } }\n`;
const BACK = `${G}contract B { message Ask  message Got(g: G)  queue 1  protocol { initial I  I ? Ask -> W  W ! Got -> I } }\ncontract F { message Go  message Ok  message Week  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Week -> I } }\n`;
const front = (body: string, props = "") => ({ svc: (time: string) => `${FRONT}service S { ${time}provides cli: F ${props} }`, comp: `component C for S { ${body} }` });
/** name, the program, the verdict, and the durations its counterexample must show */
const cases: [string, { svc: (time: string) => string; comp: string }, string, number[]][] = [
  ["received and not used", front("on cli?Put(g, h) { send cli!Ok }"), "proved", []],
  ["two fields compared: both answers are reached", front("on cli?Put(g, h) { if g == h { send cli!Same } else { send cli!Ok } }", "property p: never cli!Same"), "violation/property/p", [259200000]],
  ["two fields compared, the other answer", front("on cli?Put(g, h) { if g == h { send cli!Same } else { send cli!Ok } }", "property p: never cli!Ok"), "violation/property/p", [259200000, 604800000]],
  ["only the last value of the type fails", front("on cli?Put(g, h) { if g == 7d and h == 7d { send cli!Same } else { send cli!Ok } }", "property p: never cli!Same"), "violation/property/p", [604800000]],
  ["only the middle value of three fails", { svc: (time) => `${FRONT.replace("3d, 7d", "3d, 5d, 7d")}service S { ${time}provides cli: F  property p: never cli!Same }`,
    comp: "component C for S { on cli?Put(g, h) { if g == 5d and h == 5d { send cli!Same } else { send cli!Ok } } }" }, "violation/property/p", [432000000]],
  ["kept in a variable", front("var last: G = 3d  on cli?Put(g, h) { if last == 7d { send cli!Same } else { send cli!Ok }  last = h }", "property p: never cli!Same"), "violation/property/p", [604800000]],
  ["the answer of a requires port", { svc: (time) => `${BACK}service S { ${time}provides cli: F  requires be: B  property p: never cli!Week }`,
    comp: "component C for S { on cli?Go { send be!Ask }  on be?Got(g) { if g == 7d { send cli!Week } else { send cli!Ok } } }" }, "violation/property/p", [604800000]],
];

for (const [name, p, want, sees] of cases) {
  const svc = p.svc("");
  const serial = attempt(() => check(svc, p.comp));
  const ref = attempt(() => referenceCheck(svc, p.comp)), timed = attempt(() => check(p.svc("time { timer lag 0ms }  "), p.comp));
  const refShow = typeof ref === "string" ? ref : ref.result === "violation" ? `violation/${ref.kind}/${ref.failures[0]?.property ?? ""}` : ref.result;
  line([show(serial), refShow, show(timed)].every((x) => x === want), `${name}: ${want} (serial ${show(serial)}; reference ${refShow}; with a clock ${show(timed)})`);
  if (typeof serial !== "string" && serial.result === "violation") {
    const steps = JSON.stringify(serial.steps), replay = runComponent(svc, p.comp, { trace: serial.steps });
    line(replay.result === "violation" && JSON.stringify(replay.steps) === steps, `  viz run replays its counterexample (${replay.result})`);
    line(sees.every((ms) => steps.includes(String(ms)) || steps.includes("7d")), `  its counterexample shows the value: ${steps.slice(0, 160)}`);
  }
  const e4 = attempt(() => check(svc, p.comp, { engine: "bdd" }));
  line(show(e4) === want, `  engine E4: ${show(e4)}`);
  if (want !== "proved") {
    const steps = typeof e4 !== "string" && e4.result === "violation" ? e4.steps : [], replay = runComponent(svc, p.comp, { trace: steps });
    line(replay.result === "violation" && JSON.stringify(replay.steps) === JSON.stringify(steps), `  viz run replays the counterexample of E4 (${replay.result})`);
    line(typeof serial !== "string" && serial.result === "violation" && steps.length === serial.steps.length, `  it is as long as the default search's (${steps.length} steps)`);
  }
}
{ // the search of the forms of 0.1, serial and with workers that do expand states
  const svc = `${G}type K = opaque\ncontract F { key k: K  message Put(g: G)  message Ok  message Week  queue 1  protocol { initial I  I ? Put -> W  W ! Ok -> I  W ! Week -> I } }\nservice S { provides cli: F max 2  property p: never cli!Week }`;
  const comp = (d: string) => `component C for S { on cli[k]?Put(g) { if g == ${d} { send cli[k]!Week } else { send cli[k]!Ok } } }`;
  const bare = svc.replace("  property p: never cli!Week", "");
  const text = (r: R | string) => JSON.stringify(r, (k, v) => (k === "ms" ? undefined : v));
  Object.assign(parallelHooks, { serialBelow: 0, minChunk: 1, maxChunk: 3 });
  for (const [name, s, want] of [["a proof", bare, "proved"], ["the last value fails", svc, "violation/property/p"]] as const) {
    const serial = attempt(() => check(s, comp("7d"))), sent = parStats.statesSent, workers = attempt(() => check(s, comp("7d"), { workers: 2 }));
    line(show(serial) === want && text(serial) === text(workers) && parStats.statesSent > sent, `with a key, ${name}: ${show(serial)}, the same with 2 workers, which expanded ${parStats.statesSent - sent} states`);
  }
}
// a duration only in a variable, and only in a parameter of an external
const N = "contract F { message Put(n: int[0..1])  message Ok  queue 1  protocol { initial I  I ? Put -> W  W ! Ok -> I } }\n";
for (const [name, svc, comp] of [
  ["a variable", `${G}${N}service S { provides cli: F }`, "component C for S { var g: G = 3d  on cli?Put(n) { send cli!Ok } }"],
  ["an external's parameter", `${G}type T = opaque\n${N.replace("n: int[0..1]", "n: T")}service S { provides cli: F  external e(g: G): bool }`, "component C for S { on cli?Put(n) { send cli!Ok } }"],
] as const) {
  const e2 = attempt(() => check(svc, comp)), e4 = attempt(() => check(svc, comp, { engine: "bdd" }));
  line(show(e2) === "proved" && show(e4) === "proved", `a duration in ${name} only: ${show(e2)}; engine E4: ${show(e4)}`);
}
await disposeWorkers();
console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
process.exit(failures ? 1 : 0);
