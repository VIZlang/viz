// Where `viz check` proves something on a port with a broker (`clientGoesOn`, docs/design/f9-redelivery-proof.md, 4.3): programs whose contract breaks a condition. The search finds no failure on them, and there is
// one. And that a broker only adds runs, on all small contracts that keep the conditions (broker-adds.ts).
//   tsx test/broker-closed.ts                 the programs, and a part of the contracts
//   tsx test/broker-closed.ts --wide [K/N]     every contract with up to four transitions, in twelve settings, and with up to three in nine more (about 20 minutes)
//   tsx test/broker-closed.ts --mutations     each condition left out, two changes of the step function, and a smaller bound of the conversations: each must fail
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { check } from "../src/check/oracle.js";
import { exploreKeyed } from "../src/check/keyed.js";
import { clientGoesOn } from "../src/check/explore.js";
import { DslComponent } from "../src/check/impl.js";
import { Semantics } from "../src/run/step.js";
import { load } from "./broker-corpus.js";
import { contracts, missing, none, text, type Setting, type T } from "./broker-adds.js";
import { type Mutation, eachMutant } from "./mutant.js";

type Check = typeof check;
const D = (msgs: string, proto: string, faults: string, never: string, comp: string): [string, string] => [`type K = opaque
contract D { key k: K message Job ${msgs} message Ack message Nack queue 3 protocol { initial R R ? Job -> W ${proto} } }
contract Adm { message Go queue 1 protocol { initial I I ? Go -> I } }
contract Bell { message Gone queue 1 protocol { initial I I ! Gone -> E } }
service S { provides jobs: D max 1 provides adm: Adm provides bell: Bell ${faults} property p: never ${never} }`, `component C for S { var a: K var n: int[0..2] = 0 ${comp} }`];
const BROKER = "faults { redeliver on jobs, dead_letter 1 on jobs }";
/** The first two have the failure without a broker, and a broker takes nothing away there. The third has it where the client does not wait for the `Fin`: the last contract lets it send its next job there */
const PROGRAMS: { name: string; reason: string; p: (faults: string) => [string, string]; real: [string, string] }[] = [];
const program = (name: string, reason: string, p: (faults: string) => [string, string], real = p("")) => PROGRAMS.push({ name, reason, p, real });
program("the client goes on after a Nack", "port 'jobs', contract 'D': the client can send in the state 'N' ('N ? Yes -> W')", (f) => D("message Yes", "W ! Ack -> E W ! Nack -> N N ? Yes -> W", f, "bell!Gone", "on jobs[k]?Job { send jobs[k]!Nack } on jobs[k]?Yes { send jobs[k]!Ack send bell!Gone } on adm?Go { }"));
program("the client answers what the component sends first", "port 'jobs', contract 'D': the component can send first ('R ! Hi -> S')", (f) => D("message Yes message Hi", "W ! Ack -> E W ! Nack -> R R ! Hi -> S S ? Yes -> W", f, "bell!Gone",
  "on jobs[k]?Job { if n == 0 { n = 1 a = k } send jobs[k]!Ack } on jobs[k]?Yes { send jobs[k]!Ack if n == 2 { n = 0 send bell!Gone } } on adm?Go { if n == 1 { n = 2 send jobs[a]!Hi } }"));
const LATE = "on jobs[k]?Job { if n == 0 { n = 1 a = k } else { n = 2 } send jobs[k]!Ack } on adm?Go { if n == 1 { n = 0 send jobs[a]!Fin } }";
program("the component goes on after the Ack", "port 'jobs', contract 'D': the conversation goes on after the Ack ('W ! Ack -> V')", (f) => D("message Fin", "W ! Ack -> V W ! Nack -> R V ! Fin -> E", f, "jobs~DeadLetter", LATE.replace(" else { n = 2 }", "")),
  D("message Fin", "W ! Ack -> V W ! Nack -> R V ! Fin -> E V ? Job -> X X ! Nack -> R", "", "jobs!Nack", LATE.replace("else { n = 2 } send jobs[k]!Ack", "else { n = 2 } if n == 2 { send jobs[k]!Nack } else { send jobs[k]!Ack }")));

// (nothing but a timeout of the component leaves V: it is no end. The client does not wait for that time, which it cannot see. The last contract lets it send its next job there)
const TIMED = "time { timer lag 0ms } ", WAITS = "W ! Ack -> V W ! Nack -> R V after 1s ? Late -> E", ONCE = "on jobs[k]?Job { if n == 0 { n = 1 send jobs[k]!Ack } else { send jobs[k]!Nack } } on jobs[k]?Late { n = 0 } on adm?Go { }";
program("only a timeout ends the conversation after the Ack", "port 'jobs', contract 'D': the conversation goes on after the Ack ('W ! Ack -> V'), until a timeout ends it ('V after 1000ms ? Late -> E')", (f) => D("message Late", WAITS, TIMED + f, "jobs~DeadLetter", ONCE.replace("if n == 0 { n = 1 send jobs[k]!Ack } else { send jobs[k]!Nack }", "send jobs[k]!Ack")),
  D("message Late", `${WAITS} V ? Job -> X X ! Nack -> R`, TIMED, "jobs!Nack", ONCE));
/** The other places of a timeout: with each, the contract keeps the conditions, and `viz check` proves the program (the last one has a `Nack` that leads to a state which only a timeout leaves) */
const TIMEOUTS = ["W ! Ack -> E W ! Nack -> R W after 1s ? Late -> E", "W ! Ack -> R W ! Nack -> R R after 1s ? Late -> E", "W ! Ack -> E W ! Nack -> N N after 1s ? Late -> E", "W ! Ack -> E W ! Nack -> R W after 1s ! Gone -> E"];
function timeouts(c: Check): string | null {
  for (const proto of TIMEOUTS) for (const brokers of ["reference", "native"] as const) {
    const late = proto.includes("? Late"), r = c(...D(late ? "message Late" : "message Gone", proto, TIMED + BROKER, "bell!Gone", `on jobs[k]?Job { send jobs[k]!Ack } ${late ? "on jobs[k]?Late { }" : ""} on adm?Go { }`), { maxStates: 20000, brokers }) as { result: string; code?: string };
    if (r.result !== "proved") return `${proto} (${brokers}): ${r.result} ${r.code ?? ""}`;
  }
  return null;
}

const SETTINGS: Partial<Setting>[] = [{ limit: 1 }, { limit: 0 }, { limit: 1, queue: 1 }, { limit: 1, faults: "loss 1 on jobs" }, { limit: 2, dedup: true }];
/** The settings of `--wide`, with the most transitions of a contract */
const WIDE: [number, Partial<Setting>][] = [
  ...([{ limit: 1 }, { limit: 0 }, { limit: 1, queue: 1 }, { limit: 0, queue: 1 }, { limit: 2 }, { limit: 1, order: "order none" }, { limit: 1, queue: 1, order: "order none" }, { limit: 0, queue: 1, order: "order none" }, { limit: 1, faults: "loss 1 on jobs" },
    { limit: 2, queue: 1, faults: "loss 1 on jobs" }, { limit: 1, dedup: true }, { limit: 0, dedup: true }] as Partial<Setting>[]).map((x): [number, Partial<Setting>] => [4, x]),
  ...([{ limit: 0, order: "order none" }, ...[1, 0].flatMap((limit) => [{ limit, queue: 1, faults: "dup 1 on jobs" }, { limit, faults: "reorder 1 on jobs" }, { limit, queue: 1, keys: 2 }, { limit, queue: 1, keys: 2, max: 2 }])] as Partial<Setting>[]).map((x): [number, Partial<Setting>] => [3, x]),
];
/** The second condition alone: no program is known that is `proved` wrongly without it, but a run is missing there */
function first(goesOn: typeof clientGoesOn, Sem: typeof Semantics): string | null {
  const ts = contracts(4).find((t) => text(t) === "R ? Job -> A  R ! Part -> A  A ! Ack -> E  A ! Nack -> R")!, met = none();
  const port = load("a contract", `type K = opaque\ncontract D { key k: K message Job message Part message Ack message Nack queue 1 protocol { initial R ${text(ts)} } }\nservice S { provides jobs: D max 1 faults { redeliver on jobs } }`, "component C for S { on jobs[k]?Job { } }").service.ports[0];
  if (goesOn(port) !== "the component can send first ('R ! Part -> A')") return `the component speaks first: ${goesOn(port) ?? "said to be closed"}`;
  const l = missing(ts, { queue: 1, order: "", faults: "", limit: 1, keys: 1, max: 1 }, met, 1500, Sem); return l.length ? null : "the component speaks first: no run is missing, so the contract says nothing of the condition";
}
/** On the contract whose client goes on where only a timeout leaves the state after the `Ack`, the runs alone show nothing: with and without a broker the client of the model waits there. The check of Lemma P in every state (`unlike`) is what sees it. With `looks` false that check is not made */
function sees(looks: boolean): string | null {
  const ts: T[] = [["R", "?", "Job", "A"], ["A", "!", "Ack", "B"], ["B", "after 1s ?", "Late", "E"]], at = SETTINGS.filter((x) => !x.limit).map((x) => missing(ts, { queue: 2, order: "", faults: "", limit: 0, keys: 1, max: 1, ...x }, none(), Infinity, Semantics, looks));
  if (at.some((l) => l.some((m) => !m.step.startsWith("Lemma P")))) return "a run is missing on the contract that only a timeout ends, so the check of Lemma P is not alone there";
  return at.every((l) => l.length === 1) ? null : "nothing sees that the client goes on where only a timeout leaves the state after the Ack";
}
function programs(c: Check): string | null {
  for (const { name, reason, p, real } of PROGRAMS) for (const brokers of ["reference", "native"] as const) {
    const [svc, comp] = p(BROKER), r = c(svc, comp, { maxStates: 20000, brokers }) as { result: string; code?: string; reason?: string };
    if (r.result !== "inconclusive" || r.code !== "limit.broker_client_side" || !r.reason?.includes(reason)) return `${name} (${brokers}): ${r.result} ${r.code ?? ""} ${r.reason ?? ""}`;
    const { service, component } = load(name, svc, comp), s = exploreKeyed(service, new DslComponent(component, service), { maxStates: 20000 });
    if (s.result !== "proved") return `${name}: the search alone gives ${s.result}, so the program says nothing of the condition`;
    const w = c(real[0], real[1], { maxStates: 20000 }); if (w.result !== "violation" || w.kind !== "property") return `${name}: the failure is not there without the broker: ${w.result}`;
  }
  return null;
}
/** The contracts with the three properties, by number: every `step`-th of those with four transitions, and all with fewer */
function closed(goesOn: typeof clientGoesOn, step: number, Sem: typeof Semantics, met = none(), count = { n: 0, timed: 0 }, settings = SETTINGS.map((x): [number, Partial<Setting>] => [4, x]), part = 1, parts = 1): string | null {
  for (const [most, x] of settings) for (const timed of [false, true]) for (const [i, ts] of contracts(most, timed).entries()) {
    if (i % parts !== part - 1 || (ts.length === 4 && i % (timed && step > 1 ? step + 1 : step)) || (x.limit && !ts.some((t) => t[2] === "Nack"))) continue;
    const s: Setting = { queue: 2, order: "", faults: "", limit: 0, keys: 1, max: 1, ...x }, names = [...new Set([...ts.map((t) => t[2]), "Ack"])];
    let port; try { port = load("a contract", `type K = opaque\ncontract D { key k: K ${names.map((m) => `message ${m}`).join(" ")} queue 1 protocol { initial R ${text(ts)} } }\nservice S { provides jobs: D max 1 ${timed ? "time { timer lag 0ms }" : ""} faults { redeliver on jobs } }`, `component C for S { on jobs[k]?Job { } ${names.includes("Yes") ? "on jobs[k]?Yes { }" : ""} ${names.includes("Late") ? "on jobs[k]?Late { }" : ""} }`).service.ports[0]; } catch { continue; } // (a contract that no port with a broker may have)
    if (goesOn(port)) continue;
    const m = missing(ts, s, met, Infinity, Sem, true); count.n++; if (timed) count.timed++; if (m.length) return `${text(ts)} | ${JSON.stringify(x)}: with a broker no run has ${[...m[0].run, m[0].step].join(", ")}`;
  }
  return null;
}

const MUTATIONS: Mutation[] = [
  { name: "the bound of the conversations, less one", file: "run/step.ts", from: "this.max(i) + (isDeliver(p) ? 0 : 1));", to: "this.max(i));" },
  { name: "the bound of the conversations is one", file: "run/step.ts", from: "    return searchHooks.room ?? this.faults.reduce(", to: "    return 1 + 0 * this.faults.reduce(" },
  { name: "the client may send later", file: "check/explore.ts", from: 'if (dm[0] === "?" && st !== initial)', to: 'if (dm === "" && st !== initial)' },
  { name: "the component may send first", file: "check/explore.ts", from: 'if (dm[0] === "!" && st === initial)', to: 'if (dm === "" && st === initial)' },
  { name: "a state that only a timeout leaves counts as an end", file: "check/explore.ts", from: "&& !isFinal(p.contract, to))", to: "&& trans.get(to)!.size)" },
  { name: "a timeout anywhere breaks the conditions", file: "check/explore.ts", from: "  const { trans, timeouts, initial } = p.contract;\n  for (const [st, m] of trans) for", to: "  const { trans, timeouts, initial } = p.contract;\n  if (timeouts?.size) return \"a timeout\";\n  for (const [st, m] of trans) for" },
  { name: "the conversation may go on after the Ack", file: "check/explore.ts", from: 'if (dm === "!Ack" && to !== initial', to: 'if (dm === "" && to !== initial' },
  { name: "a message that was given up leaves the client where it was", file: "run/step.ts", from: "    gone(c);\n    c.ev = this.ports[j].contract.initial;\n    return dead;", to: "    gone(c);\n    return dead;" },
  { name: "the last answer to a message that is over counts", file: "run/step.ts", from: "  if (c.o === 1) c.gu = 1;\n};", to: "};" },
];

/** The switch that the tests of the search use (search-alone.ts) is not for a user: no option, no variable that the sources read, and no export of the package reaches it */
async function unreachable(): Promise<string | null> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), src = path.join(root, "src"), files = (fs.readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).map((f) => f.replace(/\\/g, "/"));
  const vars = new Set<string>(); let reads = 0;
  for (const f of files) {
    const t = fs.readFileSync(path.join(src, f), "utf8"); for (const m of t.matchAll(/process\.env\??\.(\w+)/g)) vars.add(m[1]);
    if (/process\.env\??\.?\[|env\s*\}\s*=\s*process/.test(t)) return `src/${f} reads a variable that this test does not see`;
    for (const l of t.split("\n")) if (/searchHooks\b/.test(l) && !/^\s*(import|\*|\/\/)/.test(l)) { if (/searchHooks\s*(\.\w+\s*=[^=]|\[)|Object\.assign\(\s*searchHooks|=\s*searchHooks\b\s*[;,)]/.test(l)) return `src/${f} can change the switch: ${l.trim().slice(0, 100)}`; if (l.includes("searchHooks.closed")) reads++; }
  }
  if (reads !== 1) return `the switch is read in ${reads} places, not 1`;
  const { searchHooks } = await import("../src/run/step.js"), pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { exports: Record<string, string | { default: string }> };
  for (const [name, x] of Object.entries(pkg.exports)) if (typeof x === "object") { const m = (await import(pathToFileURL(path.join(root, x.default.replace("./dist/", "src/").replace(/\.js$/, ".ts"))).href)) as Record<string, unknown>; for (const [k, v] of Object.entries(m)) if (k === "searchHooks" || v === searchHooks) return `the package exports it from ${name}`; }
    else if (!x.endsWith(".json")) return `the export ${name} is not looked at`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-closed-")), tsx = createRequire(import.meta.url).resolve("tsx/cli");
  try {
    const [svc, comp] = PROGRAMS[0].p(BROKER), at = ["service.viz", "component.viz"].map((f, i) => { const p = path.join(dir, f); fs.writeFileSync(p, [svc, comp][i]); return p; });
    const run = (more: string[], env: Record<string, string>) => { const r = spawnSync(process.execPath, [tsx, path.join(src, "cli.ts"), "check", at[0], at[1], ...more], { encoding: "utf8", env: { ...process.env, ...env } }); return { code: r.status, out: r.stdout + r.stderr }; };
    for (const [what, env] of [["as it is", {}], ...["0", "1", "false"].map((v) => [`the variables ${[...vars].join(", ")} = ${v}`, Object.fromEntries([...vars, "VIZ_CLOSED"].map((k) => [k, v]))])] as [string, Record<string, string>][]) { const r = run([], env); if (r.code !== 3 || !r.out.includes("limit.broker_client_side") || r.out.includes('"proved"')) return `the command, ${what}: ${r.code} ${r.out.slice(0, 200)}`; }
    for (const o of [["--closed", "false"], ["--no-closed"], ["--closed=false"]]) { const r = run(o, {}); if (r.code !== 2 || !r.out.includes("usage.unknown_option")) return `the command takes ${o.join(" ")}: ${r.out.slice(0, 200)}`; }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  return null;
}

/** Two programs with a closed contract that a smaller bound of the conversations proves wrongly: with a `dup` the bound is 3 and a bound of 1 does, 2 does not; where a stale `Nack` fills the queue of the next job it is 2, and one less does */
const BOUND: [string, string, string][] = [
  ["a job is given up while another one is handled, with a dup", `type K = opaque
contract D { key k: K message Job message Ack message Nack queue 1 protocol { initial R R ? Job -> W W ! Nack -> R W ! Ack -> E } }
contract Bell { message B queue 1 protocol { initial I I ! B -> E } }
service S { provides jobs: D max 1 provides bell: Bell property p: after bell!B never jobs~DeadLetter faults { redeliver on jobs, dead_letter 2 on jobs, dup 1 on jobs } }`,
    "component C for S { var a: K var n: int[0..5] = 0 on jobs[k]?Job { if n == 0 { n = 1 a = k send jobs[k]!Nack } else { if n == 1 and k != a { n = 2 } else { if n == 2 and k == a { n = 3 } else { if n == 3 and k != a { n = 4 send bell!B } else { n = 5 } } } send jobs[k]!Ack } } }"],
  ["a stale Nack fills the queue of the next job", `type K = opaque
contract D { key k: K message Job message Part message Ack message Nack queue 1 protocol { initial R R ? Job -> W W ! Nack -> R W ! Part -> P P ! Ack -> E } }
contract Adm { message Go queue 1 protocol { initial I I ? Go -> I } }
service S { provides jobs: D max 1 provides adm: Adm faults { redeliver on jobs, dead_letter 2 on jobs } }`,
    "component C for S { var a: K var n: int[0..5] = 0 on jobs[k]?Job { if n == 0 { n = 1 a = k } else { if n == 2 and k == a { n = 3 send jobs[k]!Nack } else { if n == 3 and k != a { n = 4 send jobs[k]!Nack } else { if n == 4 and k == a { n = 5 send jobs[k]!Part send jobs[k]!Ack } else { send jobs[k]!Nack } } } } } on adm?Go { if n == 1 { n = 2 send jobs[a]!Nack } } }"],
];
function bound(c: Check, at = 0): string | null {
  for (const [name, svc, comp] of BOUND.slice(at)) for (const brokers of ["reference", "native"] as const) { const r = c(svc, comp, { maxStates: 60_000, brokers }); if (r.result !== "violation") return `${name} (${brokers}): ${r.result}`; }
  return null;
}

const argv = process.argv.slice(2); let failures = 0;
const [part, parts] = (argv.find((x) => /^\d+\/\d+$/.test(x)) ?? "1/1").split("/").map(Number);
if (argv.includes("--mutations")) { const w = sees(false); if (!w) failures++; console.log(`  ${w ? "ok  " : "FAIL"} mutation "the enumeration does not check Lemma P": ${w ?? "nothing fails"}`); }
if (argv.includes("--mutations")) await eachMutant(MUTATIONS, async (m, c, load) => {
  const goesOn = ((await load("check/explore.ts")) as { clientGoesOn: typeof clientGoesOn }).clientGoesOn;
  const why = (m.name === "the component may send first" ? first(goesOn, Semantics) : m.name.startsWith("the bound") ? bound(c, m.name.endsWith("less one") ? 1 : 0) : null) ?? (m.file === "check/explore.ts" ? timeouts(c) ?? programs(c) : null) ?? closed(goesOn, 40, ((await load("run/step.ts")) as { Semantics: typeof Semantics }).Semantics);
  // (the enumeration has to find this one by itself too)
  const also = m.name.startsWith("a state that only a timeout") ? closed(goesOn, 40, Semantics) ?? "nothing" : "", bad = !why || also === "nothing";
  if (bad) failures++; console.log(`  ${bad ? "FAIL" : "ok  "} mutation "${m.name}": ${why ?? "nothing fails"}${also ? `; by the enumeration: ${also}` : ""}`);
});
else {
  const why = programs(check); if (why) failures++; console.log(`  ${why ? "FAIL " + why : `ok   ${PROGRAMS.length} programs, whose contract breaks a condition`}`);
  const held = timeouts(check); if (held) failures++; console.log(`  ${held ? "FAIL " + held : `ok   ${TIMEOUTS.length} contracts with a timeout elsewhere, proved`}`);
  const blind = sees(true); if (blind) failures++; console.log(`  ${blind ? "FAIL " + blind : "ok   the check of Lemma P sees a client that goes on where only a timeout leaves the state after the Ack, and no missing run shows it"}`);
  const reach = await unreachable(); if (reach) failures++; console.log(`  ${reach ? "FAIL " + reach : "ok   the switch of the tests of the search: no option, variable or export reaches it"}`);
  const low = bound(check); if (low) failures++; console.log(`  ${low ? "FAIL " + low : "ok   the programs that a smaller bound of the conversations proves wrongly"}`);
  const one = first(clientGoesOn, Semantics); if (one) failures++; console.log(`  ${one ? "FAIL " + one : "ok   a contract that breaks the second condition alone, and a run that is missing there"}`);
  const wide = argv.includes("--wide"), met = none(), count = { n: 0, timed: 0 }, not = closed(clientGoesOn, wide ? 1 : 12, Semantics, met, count, wide ? WIDE : undefined, part, parts); if (not) failures++; console.log(`  ${not ? "FAIL " + not : `ok   a broker only adds runs: ${count.n} contracts and settings (${count.timed} with a timeout), ${met.pairs} pairs; left out by docs/spec.md: ${met.kept} sends beside a message that the broker keeps, ${met.ends} full queues by a last answer, ${met.waits} sends past one that is on its way, ${met.refused} refusals for want of a place, ${met.starts} timeouts of the initial state`}`);
}
if (failures) { console.error(`${failures} failures`); process.exit(1); }
