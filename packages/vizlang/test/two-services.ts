// Two VIZ services on the two ends of one contract (docs/design/durable-l0.md, 6.7; L0-F9, L0-F12 to L0-F14, L0-F16, L0-F17, L0-F23):
// each is the peer of the other, and either may defer what the other sends. A walk tells each service, through a port of its
// own, what to send, and moves what is on its way in any order that keeps each queue: a message reaches the other end,
// its settlement comes at once or later, a time passes. What a contract timeout discarded has no order any more: it comes
// at any time, after newer messages too, or never. Then everything that is on its way comes. Five claims:
//   - no wait without end: every message on its way is taken, rejected or refused once all the others are;
//   - no loss: a message leaves the messages in flight of its service only once it reached the other one (or a contract
//     timeout of its own service ended the conversation it was sent in);
//   - a message that arrives is never a violation;
//   - nothing waits that need not: the number of deferrals is the recorded one;
//   - a unit is its messages (L0-F16): the walk of the durable runtime, which takes the messages of one step in one commit,
//     is step by step the walk of the runtime in memory given the same messages one after the other; and so is that of the runtime in
//     memory given each unit as one (`Runtime.receiveUnit`).
// The walks are over the runtime in memory, the durable runtime, a pair with one end on each, both ways round, and, fewer, over serveHttp and
// serveDurable, and a pair with one end on each, where the network between the two holds each request, and each answer, until the walk lets it go.
//   tsx test/two-services.ts [--seeds N]   (N programs in place of the usual number, each on both runtimes)
//   tsx test/two-services.ts --seed K      (one program alone, with its text and what happened)
//   tsx test/two-services.ts --mutations   (the runtime with rules of 6.7 undone: each must fail)
import fs from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import type { Warned } from "../src/check/explore.js";
import { check } from "../src/check/oracle.js";
import type { Outbound, Scheduled } from "../src/runtime/index.js";
import type { HandOff } from "../src/runtime/durable/index.js";
import { MemoryStore } from "../src/runtime/store/memory.js";

const argv = process.argv.slice(2), MUTATE = argv[0] === "--mutations", one = argv[0] === "--seed" ? Number(argv[1]) : 0, many = argv[0] === "--seeds" ? Number(argv[1]) : 0;
if (argv.length > (MUTATE ? 1 : 2) || (argv.length && !MUTATE && !(Number.isSafeInteger(one || many) && (one || many) > 0))) {
  console.error("usage: tsx test/two-services.ts [--seeds N | --seed K | --mutations]");
  process.exit(2);
}
const SEEDS = many || 90, UNITS = Math.ceil(SEEDS / 2), WALKS = 16, DURABLE = 4, MIXED = 2, STEPS = 40, OVER_HTTP = 6;
/** the messages, and units, that the walks have deferred, all in all: four times in each way to run it that the walk "a unit
 *  rejected in part, and deferred" is played. No other walk has one: nothing waits that need not */
const DEFERRED = 40;

const rng = (seed: number) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

/** the two ends: 0 provides the port `cli`, 1 requires it. `told`: per end, the messages its port `adm` may tell. `fills`: its
 *  ports hold back an opening at `max + 1` entries, and not 64 later */
interface Program { name: string; fills?: true; ends: readonly [readonly [string, string], readonly [string, string]]; told: readonly [readonly string[], readonly string[]]; keyed: boolean; keys: number; exchange?: true }
interface Code { serveHttp: typeof import("../src/runtime/http-store.js").serveHttp; serveDurable: typeof import("../src/runtime/http-store.js").serveDurable; Runtime: typeof import("../src/runtime/index.js").Runtime; DurableRuntime: typeof import("../src/runtime/durable/index.js").DurableRuntime }

// ---------------------------------------------------------------------------------------------------------------------
// The programs

const C = ["A", "B", "C"], S = ["X", "Y"];
/** A contract and two components that follow it: each sends what its state allows when it is told to, and takes what its
 *  contract gives. Every third keyed one has a contract timeout, which tells the other end nothing: at the end that provides,
 *  or, where `again`, at the end that requires, which opens the key again as it fires. With
 *  `units`, a step sends as many messages as its own moves allow one after the other, up to three: a unit. */
function program(seed: number, units = false): Program | null {
  const r = rng(seed), int = (n: number) => Math.floor(r() * n), keyed = seed % 4 !== 0, valued = int(3) === 0, dedup = int(4) === 0, n = 4 + int(3), queue = 1 + int(3), keys = keyed && int(2) ? 3 : 2;
  const all: [number, string, number][] = [];
  for (let f = 0; f < n - (keyed ? 1 : 0); f++) for (const m of [...C, ...S]) if (r() < (C.includes(m) ? 0.45 : f ? 0.35 : keyed ? 0 : 0.3)) all.push([f, m, keyed ? 1 + int(n - 1) : int(n)]);
  if (!all.some((x) => !x[0] && C.includes(x[1]))) all.push([0, "A", 1]);
  const live = new Set([0]);
  for (const x of live) for (const y of all) if (y[0] === x) live.add(y[2]);
  const mv = all.filter((x) => live.has(x[0])), used = [...C, ...S].filter((m) => mv.some((x) => x[1] === m));
  if (!used.some((m) => S.includes(m))) return null;
  const fin = (s: number) => keyed && !mv.some((x) => x[0] === s), last = [...live].find(fin), f = (m: string) => (m === "C" && valued ? "(v: K)" : "");
  const waits = seed % 3 === 0 && last !== undefined ? [...live].find((s) => s && !fin(s)) : undefined;
  const again = waits !== undefined && seed % 2 === 0, opening = mv.find((x) => !x[0] && C.includes(x[1]))!;
  const comp = (mine: string[]) => {
    const at = keyed ? "st[k].s" : "st", port = keyed ? "cli[k]" : "cli", send = (m: string) => (mine.includes(m) ? `send ${port}!${m}${f(m) ? "(new)" : ""}` : "");
    // (the moves of a step that begins with `x`: its own, and those that send next)
    const run = (x: [number, string, number]) => { const xs = [x]; while (units && mine.includes(x[1]) && xs.length < 3) { const y = mv.find((z) => z[0] === xs[xs.length - 1][2] && mine.includes(z[1])); if (!y) break; xs.push(y); } return { to: xs[xs.length - 1][2], sends: xs.map((z) => send(z[1])).join("  ") }; };
    const go = (x: [number, string, number]) => { const { to, sends } = run(x); return `${keyed ? (fin(to) ? "remove st[k]" : `st[k] = { s: ${to} }`) : `st = ${to}`} ${sends}`; };
    const chain = (xs: typeof mv) => xs.reduceRight((rest, x) => `if ${at} == ${x[0]} { ${go(x)} }${rest && ` else { ${rest} }`}`, "");
    const body = (m: string) => {
      const xs = mv.filter((x) => x[1] === m), o = xs.find((x) => !x[0]);
      if (!keyed) return chain(xs);
      const open = o && `${fin(run(o).to) ? "" : `st[k] = { s: ${run(o).to} }`} ${run(o).sends}`;
      return `if k in st { ${chain(xs.filter((x) => x[0]))} }${open ? ` else { ${mine.includes(m) ? `if size(st) < 2 { ${open} }` : open} }` : ""}`;
    };
    return `component P for V { var st: ${keyed ? `map K -> { s: int[0..${n}] } max 3` : `int[0..${n}] = 0`}
${used.map((m) => (mine.includes(m) ? ` on adm?T${m}${keyed ? "(k)" : ""} { ${body(m)} }` : ` on ${port}?${m}${f(m) && "(v)"} { ${body(m)} }`)).join("\n")}
${waits !== undefined && mine === (again ? C : S) ? ` on cli[k]?Late { if k in st { ${again ? go(opening) : "remove st[k]"} } }` : ""} }`;
  };
  const service = (mine: string[], side: string) => `type K = opaque
contract Admin { ${used.filter((m) => mine.includes(m)).map((m) => `message T${m}${keyed ? "(k: K)" : ""}`).join("  ")}  queue 1  protocol { initial I ${used.filter((m) => mine.includes(m)).map((m) => ` I ? T${m} -> I`).join("")} } }
contract Cli { ${keyed ? "key k: K  " : ""}${used.map((m) => `message ${m}${f(m)}`).join("  ")}${waits === undefined ? "" : "  message Late"}  queue ${queue}
  protocol { initial S0 ${mv.map((x) => ` S${x[0]} ${C.includes(x[1]) ? "?" : "!"} ${x[1]} -> S${x[2]}`).join("")}${waits === undefined ? "" : `  S${waits} after 5ms ${again ? "!" : "?"} Late -> S${last}`} } }
service V { ${side} cli: Cli${keyed ? " max 2" : ""}${dedup && side === "provides" ? " dedup" : ""}  provides adm: Admin${waits === undefined ? "" : "  time { timer lag 1ms }"} }`;
  const told = (mine: string[]) => used.filter((m) => mine.includes(m)).map((m) => `T${m}`);
  return { name: `seed ${seed}${units ? ", units" : ""}`, ends: [[service(S, "provides"), comp(S)], [service(C, "requires"), comp(C)]], told: [told(S), told(C)], keyed, keys };
}

const adm = (...ms: string[]) => `contract Adm { ${ms.map((m) => `message ${m}(k: K)`).join("  ")}  queue 1  protocol { initial I ${ms.map((m) => ` I ? ${m} -> I`).join("")} } }`;
const ends = (cli: string, max: number | [number, number], [s, cs]: [string, string], [p, cp]: [string, string], rest = ""): Program["ends"] =>
  [[`type K = opaque\n${s}\n${cli}\nservice V { provides cli: Cli max ${[max].flat()[0]}  provides adm: Adm${rest} }`, cs], [`type K = opaque\n${p}\n${cli}\nservice V { requires cli: Cli max ${[max].flat().at(-1)}  provides adm: Adm${rest} }`, cp]];
/** the same of a contract with no key: `told` and the component of each end */
const plain = (cli: string, ...[s, c]: [string[], string][]): Program["ends"] => {
  const end = (side: string, [told, comp]: [string[], string]) => [`contract Adm { ${told.map((m) => `message ${m}`).join("  ")}  queue 1  protocol { initial J ${told.map((m) => ` J ? ${m} -> J`).join("")} } }\n${cli}\nservice V { ${side} cli: Cli  provides adm: Adm }`, comp] as const;
  return [end("provides", s), end("requires", c)];
};
/** L0-F17, a message that a timeout discarded and that comes out of its order, or never. The client's second conversation, in
 *  the step of the timeout or (`later`) in one after it, finds the server in L still; from there, and from I, the server
 *  comes to Y or X with a different number of the client's messages. With `exchange` the server, which has one state, does not
 *  tell the second exchange from the first. */
const discarded = (name: string, walk: string, after: boolean, o: { later?: true; exchange?: true } = {}): Program & { walk: string } => {
  const K = o.exchange ? "" : "[k]", at = o.exchange ? "s" : "st[k].s", to = (n: number) => (o.exchange ? `s = ${n}` : `st[k] = { s: ${n} }`), over = o.exchange ? "s = 0" : "remove st[k]", go = o.exchange ? "" : "(k)";
  const cli = `contract Cli { ${o.exchange ? "key exchange" : "key k: K"}  message Open  message Alt  message A  message B  message Hi  message M  message N  message Rep  message Late  queue 3
  protocol { initial I  I ? Open -> S  S ! Hi -> L  L ? A -> T  T ! Rep -> E  T after 5ms ! Late -> E
    L ? Alt -> Z  ${after ? "Z ? A -> U  U ! M -> Y" : "Z ! M -> Y"}  Y ? B -> X  X ! N -> E  I ? Alt -> P  P ? B -> Q  Q ! M -> X } }`;
  const service = (side: string, m: string) => `type K = opaque
contract Adm { message ${m}${o.exchange ? "" : "(k: K)"}  queue 1  protocol { initial I  I ? ${m} -> I } }
${cli}
service V { ${side} cli: Cli${o.exchange ? "" : " max 1"}  provides adm: Adm  time { timer lag 1ms } }`;
  const vars = o.exchange ? "var s: int[0..6] = 0" : "var st: map K -> { s: int[0..6] } max 1", has = (yes: string, no: string) => (o.exchange ? `if s > 0 { ${yes} } else { ${no} }` : `if k in st { ${yes} } else { ${no} }`), send = (m: string) => `send cli${K}!${m}`;
  const go2 = `if ${at} == 2 { ${to(3)}  ${send("B")} }${o.later ? ` else { if ${at} == 4 { ${to(2)}  ${send("Alt")} } }` : ""}`;
  return { name, keyed: !o.exchange, keys: 1, ...(o.exchange ? { exchange: true as const } : {}), told: [["Tick"], ["Go"]], walk, ends: [
    [service("provides", "Tick"), `component P for V { ${vars}
  on cli${K}?Open { ${to(1)}  ${send("Hi")} }
  on cli${K}?A { ${has(`${after ? `if ${at} == 2 { ${to(4)}  ${send("M")} } else { ${over}  ${send("Rep")} }` : `${over}  ${send("Rep")}`}`, "")} }
  on cli${K}?Alt { ${has(to(2), to(3))} }
  on adm?Tick${go} { ${after ? "" : has(`if ${at} == 2 { ${to(4)}  ${send("M")} }`, "")} }
  on cli${K}?B { ${has(`if ${at} == 4 { ${over}  ${send("N")} } else { if ${at} == 3 { ${over}  ${send("M")}  ${send("N")} } }`, "")} } }`],
    [service("requires", "Go"), `component C for V { ${vars}
  on adm?Go${go} { ${has(go2, `${o.exchange ? "" : "if size(st) < 1 { "}${to(1)}  ${send("Open")}${o.exchange ? "" : " }"}`)} }
  on cli${K}?Hi { ${send("A")} }  on cli${K}?Late { ${o.later ? to(4) : `${to(2)}  ${send("Alt")}`} }
  on cli${K}?M { }  on cli${K}?N { ${over} }  on cli${K}?Rep { ${over} } }`]] };
};
const DISCARDED = [
  discarded("L0-F17, a discarded message comes after the next", "c:Go#a Open#a Hi#a time Alt#a~ c:Go#a A#a~ M#a settle B#a N#a", true),
  discarded("L0-F17, a discarded message never comes", "c:Go#a Open#a Hi#a time Alt#a~ c:Go#a s:Tick#a M#a settle B#a N#a", false),
  discarded("L0-F17, a discarded message comes in a later step", "c:Go#a Open#a Hi#a time c:Go#a Alt#a~ c:Go#a A#a~ M#a settle B#a N#a", true, { later: true }),
  discarded("L0-F17, a discarded message of an exchange", "c:Go Open Hi time Alt~ c:Go s:Tick M settle B N", false, { exchange: true }),
];
/** L0-F18, a message of the client that its own timeout discarded, and that comes after newer ones: the server, which goes
 *  on, reads this A in V, where only a client that took M sends one */
const CLIENTS: Program & { walk: string } = { name: "L0-F18, a message that the client's timeout discarded", keyed: true, keys: 1, told: [["TX", "TY"], ["TA", "TB"]], walk: "s:TX#a X#a c:TA#a time s:TY#a Y#a c:TB#a B#a A#a M#a",
  ends: ends(`contract Cli { key k: K  message X  message Y  message A  message B  message M  message Late  queue 2
  protocol { initial I  I ! X -> S  S ? A -> T  T ! Y -> P  T after 5ms ! Late -> E
    S ! Y -> P  P ? A -> P  P ? B -> W  I ! Y -> P  W ! M -> V  V ? A -> E } }`, 1,
    [adm("TX", "TY"), `component C for V { var st: map K -> { s: int[1..3] } max 1
  on adm?TX(k) { if not (k in st) and size(st) < 1 { st[k] = { s: 1 }  send cli[k]!X } }
  on adm?TY(k) { if k in st { if st[k].s == 1 { st[k] = { s: 2 }  send cli[k]!Y } } }
  on cli[k]?A { if k in st { if st[k].s == 3 { remove st[k] } } }
  on cli[k]?B { st[k] = { s: 3 }  send cli[k]!M } }`],
    [adm("TA", "TB"), `component D for V { var st: map K -> { s: int[1..4] } max 1
  on cli[k]?X { st[k] = { s: 1 } }
  on cli[k]?Y { st[k] = { s: 3 } }
  on adm?TA(k) { if k in st { if st[k].s == 1 { st[k] = { s: 2 }  send cli[k]!A } } }
  on adm?TB(k) { if k in st { if st[k].s == 3 { st[k] = { s: 4 }  send cli[k]!B } } }
  on cli[k]?M { remove st[k]  send cli[k]!A }  on cli[k]?Late { remove st[k] } }`], "  time { timer lag 1ms }") };
/** The reproductions, each with the walk that shows it: `s:Go#a` tells the end that provides `Go` for the key `#a`, `c:`
 *  the other; `X#a` lets the first message on its way that is an X of `#a` reach the other end, its settlement at once (or
 *  with `~`, later; with `?`, if it is still on its way); `time` passes, and the timeouts fire; `settle` lets what waits
 *  settle; `all`: the next message of the end that provides comes, then that of the other. A step has no key (`s:Go`, `X`)
 *  where the contract has none, or has `key exchange`. */
/** L0-F23: on a port out of order each end sends its next message only after it took the other's, and no answer has come yet */
const rally = (rest: string, budget = "", rounds = 12): Program["ends"] => {
  const cli = `contract Cli { message M  message A  ${rest}  protocol { initial I  I ? M -> W  W ! A -> I } }`;
  const its = (m: string) => `contract Adm { message ${m}  protocol { initial I  I ? ${m} -> I } }`;
  return [[`${cli}\n${its("None")}\nservice S { provides cli: Cli  provides adm: Adm  ${budget} }`, "component C for S { on cli?M { send cli!A } }"],
    [`${cli}\n${its("Go")}\nservice R { requires cli: Cli  provides adm: Adm  ${budget} }`, `component D for R { var n: int[0..${rounds}] = 0  on adm?Go { if n == 0 { n = 1  send cli!M } }  on cli?A { if n < ${rounds} { n = n + 1  send cli!M } } }`]];
};
/** `local`: not over HTTP, where the next message of a queue waits for the answer to the one before it */
const WRITTEN: (Program & { walk: string; local?: true })[] = [
  // X and C cross at the end of a conversation of the key, then X and B at the beginning of the next
  { name: "L0-F12", keyed: true, keys: 1, told: [["Tell"], ["SB", "SC"]],
    walk: "c:SB#a B#a s:Tell#a c:SC#a X#a C#a s:Tell#a c:SB#a X#a B#a",
    ends: ends("contract Cli { key k: K  message B  message C  message X  queue 3\n  protocol { initial S0  S0 ? B -> S1  S0 ? C -> S1  S1 ? C -> S3  S1 ! X -> S3 } }", 2,
      [adm("Tell"), `component C for V { var st: map K -> { s: int[1..1] } max 2
  on cli[k]?B { st[k] = { s: 1 } }  on cli[k]?C { if k in st { remove st[k] } else { st[k] = { s: 1 } } }
  on adm?Tell(k) { if k in st { remove st[k]  send cli[k]!X } } }`],
      [adm("SB", "SC"), `component D for V { var st: map K -> { s: int[1..1] } max 2
  on adm?SB(k) { if not (k in st) and size(st) < 2 { st[k] = { s: 1 }  send cli[k]!B } }
  on adm?SC(k) { if k in st { remove st[k]  send cli[k]!C } }
  on cli[k]?X { if k in st { remove st[k] } } }`]) },
  // each end counts a closed conversation whose message the other holds back; the same with a budget of faults
  ...["", "dup", "loss", "reorder"].map((f) => ({ name: `L0-F13${f && `, ${f}`}`, keyed: true, keys: 4, told: [["Go"], ["Go", "Op"]] as const,
    walk: "s:Go#c s:Go#a X#c c:Go#c c:Go#a C#a c:Op#d B#d X#a C#c",
    ends: ends("contract Cli { key k: K  message B  message X  message C  queue 6\n  protocol { initial S0  S0 ? B -> S1  S0 ! X -> S2  S0 ? C -> S2  S1 ! X -> S2  S1 ? C -> S2 } }", 1,
      [adm("Go"), `component C for V { var st: map K -> { s: int[1..1] } max 1
  on adm?Go(k) { if not (k in st) and size(st) < 1 { send cli[k]!X } }
  on cli[k]?B { st[k] = { s: 1 } }  on cli[k]?C { remove st[k] } }`],
      [adm("Go", "Op"), `component D for V { var st: map K -> { s: int[1..1] } max 1
  on adm?Go(k) { if not (k in st) and size(st) < 1 { send cli[k]!C } }
  on adm?Op(k) { if not (k in st) and size(st) < 1 { st[k] = { s: 1 }  send cli[k]!B } }
  on cli[k]?X { remove st[k] } }`], f && `  faults { ${f} 1 on cli }`) })),
  // a timeout ends the conversation at the end that provides, which opens the key again while M is on its way
  { name: "L0-F14, a timeout", keyed: true, keys: 1, told: [["Go"], ["Go"]], walk: "s:Go#a X#a c:Go#a time s:Go#a X#a",
    ends: ends("contract Cli { key k: K  message X  message M  message Late  queue 1\n  protocol { initial S0  S0 ! X -> S1  S1 ? M -> S2  S1 after 5ms ? Late -> S2 } }", 1,
      [adm("Go"), `component C for V { var st: map K -> { s: int[1..1] } max 1
  on adm?Go(k) { if not (k in st) and size(st) < 1 { st[k] = { s: 1 }  send cli[k]!X } }
  on cli[k]?M { remove st[k] }  on cli[k]?Late { remove st[k] } }`],
      [adm("Go"), `component D for V { var st: map K -> { s: int[1..1] } max 1
  on cli[k]?X { st[k] = { s: 1 } }  on adm?Go(k) { if k in st { remove st[k]  send cli[k]!M } } }`], "  time { timer lag 1ms }") },
  // a timeout whose handler opens the key again: what the first conversation left on its way comes late, or never settles
  { name: "L0-F17, room", keyed: true, keys: 1, told: [["Rep"], ["Go"]], walk: "c:Go#a time Open#a~ Alt#a~ Data#a~ s:Rep#a Rep#a settle D#a D#a",
    ends: ends(`contract Cli { key k: K  message Open  message Alt  message Data  message Rep  message D  message Late  queue 2
  protocol { initial I  I ? Open -> W  W ! Rep -> L  L ? D -> L1  L1 ? D -> E  W after 5ms ! Late -> E  I ? Alt -> X1  X1 ? Data -> X2  X2 ! Rep -> L } }`, 1,
      [adm("Rep"), `component C for V { var st: map K -> { s: int[1..4] } max 1
  on adm?Rep(k) { if k in st { if st[k].s == 1 { st[k] = { s: 3 }  send cli[k]!Rep } } }
  on cli[k]?Open { st[k] = { s: 1 } }  on cli[k]?Alt { st[k] = { s: 2 } }  on cli[k]?Data { st[k] = { s: 1 } }
  on cli[k]?D { if k in st { if st[k].s == 3 { st[k] = { s: 4 } } else { remove st[k] } } } }`],
      [adm("Go"), `component D for V { var once: bool = false  var st: map K -> { s: int[1..1] } max 1
  on adm?Go(k) { if not once and not (k in st) and size(st) < 1 { once = true  st[k] = { s: 1 }  send cli[k]!Open } }
  on cli[k]?Late { send cli[k]!Alt  send cli[k]!Data }
  on cli[k]?Rep { remove st[k]  send cli[k]!D  send cli[k]!D } }`], "  time { timer lag 1ms }") },
  // the client's A is discarded, and comes after B or never: M says that A came, or that Alt did, and nothing of B
  ...DISCARDED,
  // the client's own timeout discards its B, which comes once the server closed, and opens a conversation there that the
  // client did not begin: its next A says nothing of Y
  CLIENTS,
  // more timeouts in a row than the bound of rule 3 has messages, and then the answer
  { name: "L0-F17, a retry on every timeout", keyed: true, keys: 1, told: [["Rep"], ["Go"]], walk: `c:Go#a${" time".repeat(70)}${" Open#a".repeat(71)} s:Rep#a Rep#a`,
    ends: ends(`contract Cli { key k: K  message Open  message Rep  message Late  queue 1
  protocol { initial I  I ? Open -> W  W ! Rep -> E  W after 5ms ! Late -> E } }`, 1,
      [adm("Rep"), `component C for V { var st: map K -> { s: int[1..1] } max 1
  on cli[k]?Open { st[k] = { s: 1 } }  on adm?Rep(k) { if k in st { remove st[k]  send cli[k]!Rep } } }`],
      [adm("Go"), `component D for V { var st: map K -> { s: int[1..1] } max 1
  on adm?Go(k) { if not (k in st) and size(st) < 1 { st[k] = { s: 1 }  send cli[k]!Open } }
  on cli[k]?Late { send cli[k]!Open }  on cli[k]?Rep { remove st[k] } }`], "  time { timer lag 1ms }") },
  // the same with units (L0-F16): the one that the timeout discards still comes, and its answer once the next one came too; of
  // both the server, which had opened the key, takes one message and not the other
  { name: "L0-F16, L0-F17, a unit that a timeout discards, and the next", keyed: true, keys: 1, told: [["Tell", "Rep"], ["Go"]],
    walk: "c:Go#a s:Tell#a time Open#a~ Data#a~ Alt#a~ Data#a~ settle Hi#a s:Rep#a Rep#a",
    ends: ends(`contract Cli { key k: K  message Open  message Alt  message Data  message Hi  message Rep  message Late  queue 2
  protocol { initial I  I ? Open -> W  W ? Data -> D  D ! Rep -> E  D after 5ms ! Late -> E
    I ? Alt -> X1  X1 ? Data -> X2  X2 ! Rep -> E  I ! Hi -> H  H ? Data -> J  J ? Data -> J  J ! Rep -> E } }`, 1,
      [adm("Tell", "Rep"), `component C for V { var once: bool = false  var st: map K -> { s: int[1..3] } max 1
  on adm?Tell(k) { if not once and not (k in st) and size(st) < 1 { once = true  st[k] = { s: 2 }  send cli[k]!Hi } }
  on adm?Rep(k) { if k in st { if st[k].s == 3 { remove st[k]  send cli[k]!Rep } } }
  on cli[k]?Open { st[k] = { s: 1 } }  on cli[k]?Alt { st[k] = { s: 1 } }  on cli[k]?Data { st[k] = { s: 3 } } }`],
      [adm("Go"), `component D for V { var once: bool = false  var st: map K -> { s: int[1..2] } max 1
  on adm?Go(k) { if not once and not (k in st) and size(st) < 1 { once = true  st[k] = { s: 1 }  send cli[k]!Open  send cli[k]!Data } }
  on cli[k]?Late { send cli[k]!Alt  send cli[k]!Data }
  on cli[k]?Hi { st[k] = { s: 2 } }  on cli[k]?Rep { remove st[k] } }`], "  time { timer lag 1ms }") },
  // two exchanges of one port are one queue, over HTTP too: the last message of the first is on its way when the next one opens,
  // which waits for it (`one queue` in `overHttp`). Were it sent at once and came first, it would be rejected and never sent again
  { name: "two exchanges of one queue", keyed: false, keys: 1, told: [["None"], ["Go"]], walk: "c:Go Open Rep c:Go still Bye~ settle Open Rep Bye",
    ends: plain(`contract Cli { key exchange  message Open  message Rep  message Bye  queue 3
  protocol { initial I  I ? Open -> S  S ! Rep -> L  L ? Bye -> E } }`,
      [["None"], "component C for V { on adm?None { }  on cli?Open { send cli!Rep }  on cli?Bye { } }"],
      [["Go"], `component D for V { var s: int[0..1] = 0
  on adm?Go { if s == 0 { s = 1  send cli!Open } }  on cli?Rep { s = 0  send cli!Bye } }`]) },
  // the other end is at its own max for Op, and has the conversation from W on
  { name: "L0-F14, max", keyed: true, keys: 2, told: [["TOp", "TW", "TV"], ["TN"]],
    walk: "s:TOp#b Op#b s:TOp#a Op#a s:TW#b W#b s:TV#b V#b c:TN#b N#b s:TW#a W#a s:TV#a c:TN#a N#a",
    ends: ends(`contract Cli { key k: K  message Op  message W  message V  message N  queue 3
  protocol { initial I  I ! Op -> S1  S1 ! W -> R  R ! V -> R2  R2 ? N -> E  I ! W -> Q  Q ? N -> E } }`, [2, 1],
      [adm("TOp", "TW", "TV"), `component C for V { var st: map K -> { s: int[1..3] } max 2
  on adm?TOp(k) { if not (k in st) and size(st) < 2 { st[k] = { s: 1 }  send cli[k]!Op } }
  on adm?TW(k) { if k in st { if st[k].s == 1 { st[k] = { s: 2 }  send cli[k]!W } } }
  on adm?TV(k) { if k in st { if st[k].s == 2 { st[k] = { s: 3 }  send cli[k]!V } } }
  on cli[k]?N { remove st[k] } }`],
      [adm("TN"), `component D for V { var st: map K -> { s: int[1..4] } max 1
  on cli[k]?Op { st[k] = { s: 1 } }
  on cli[k]?W { if k in st { st[k] = { s: 2 } } else { st[k] = { s: 4 } } }  on cli[k]?V { st[k] = { s: 3 } }
  on adm?TN(k) { if k in st { if st[k].s >= 3 { remove st[k]  send cli[k]!N } } } }`]) },
  // a unit whose first message is rejected (Rep crossed it) and whose second would open the key again, at a port that is full of
  // conversations whose last message is not settled: the unit waits, however often it comes, and is taken once they are
  { name: "L0-F16, a unit rejected in part, and deferred", fills: true, keyed: true, keys: 1, told: [["Fin"], ["Go", "Two"]],
    walk: `c:Go#z M#z s:Fin#z c:Two#z ${Array.from({ length: 2 }, (_x, k) => `c:Go#${k} M#${k} s:Fin#${k} Rep#${k}~`).join(" ")} Rep#z c:Go#v M#v s:Fin#v Rep#v~ X#z? Y#z? X#z? Y#z? X#z? Y#z? X#z? Y#z? settle`,
    ends: ends(`contract Cli { key k: K  message M  message X  message Y  message Rep  message Done  queue 3
  protocol { initial I  I ? M -> S  S ! Rep -> E  S ? X -> T  T ? Y -> U  I ? Y -> U  U ! Done -> E } }`, 2,
      [adm("Fin"), `component C for V { var st: map K -> { s: int[1..2] } max 2
  on cli[k]?M { st[k] = { s: 1 } }  on cli[k]?X { st[k] = { s: 2 } }
  on cli[k]?Y { if k in st { remove st[k] }  send cli[k]!Done }
  on adm?Fin(k) { if k in st { if st[k].s == 1 { remove st[k]  send cli[k]!Rep } } } }`],
      [adm("Go", "Two"), `component D for V { var st: map K -> { s: int[1..2] } max 2
  on adm?Go(k) { if not (k in st) and size(st) < 2 { st[k] = { s: 1 }  send cli[k]!M } }
  on adm?Two(k) { if k in st { if st[k].s == 1 { st[k] = { s: 2 }  send cli[k]!X  send cli[k]!Y } } }
  on cli[k]?Rep { remove st[k] }  on cli[k]?Done { remove st[k] } }`]) },
  // L0-F16: a message of a unit is rejected, where the two ends cross. The others of its unit are taken: were the unit turned
  // away whole for it, each end would go on in a loop of its own, and what was sent would be lost, or `queue_full`
  { name: "L0-F16, a unit that crosses the opening of the other end", keyed: false, keys: 1, told: [["Tell"], ["Go"]], walk: "s:Tell c:Go all all all all",
    ends: plain(`contract Cli { message M message N message X message P message R queue 4
  protocol { initial I
    I ! M -> P1  P1 ! N -> P2  P2 ? X -> L
    L ! P -> L1  L1 ! P -> L2  L2 ? R -> L
    I ? X -> Q0  Q0 ! P -> Q1  Q1 ? R -> Q2  Q2 ? R -> Q0
    Q0 ! M -> D } }`,
      [["Tell"], `component C for V { var st: int[0..2] = 0
  on adm?Tell { if st == 0 { st = 1 send cli!M send cli!N } }
  on cli?X { if st == 1 { send cli!P send cli!P } else { st = 2 } }
  on cli?R { send cli!P send cli!P } }`],
      [["Go"], `component D for V { var st: int[0..2] = 0
  on adm?Go { if st == 0 { st = 1 send cli!X } }
  on cli?M { st = 2 }
  on cli?N { }
  on cli?P { if st == 1 { send cli!R send cli!R } } }`]) },
  { name: "L0-F16, one message of a unit rejected, then each end goes on when it is told", keyed: false, keys: 1, told: [["Tell", "Kick"], ["Go", "Kick"]], walk: "s:Tell c:Go all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick",
    ends: plain(`contract Cli { message M message N message X message P message R queue 4
  protocol { initial I
    I ! M -> P1  P1 ! N -> P2  P2 ? X -> L
    L ! P -> L1  L1 ! P -> L2  L2 ? R -> L
    I ? X -> Q0  Q0 ! P -> Q1  Q1 ? R -> Q2  Q2 ? R -> Q0
    Q0 ! M -> D } }`,
      [["Tell", "Kick"], `component C for V { var st: int[0..4] = 0
  on adm?Tell { if st == 0 { st = 1 send cli!M send cli!N } }
  on cli?X { if st == 1 { st = 3 send cli!P } else { st = 2 } }
  on cli?R { st = 3 send cli!P }
  on adm?Kick { if st == 3 { st = 4 send cli!P } } }`],
      [["Go", "Kick"], `component D for V { var st: int[0..3] = 0
  on adm?Go { if st == 0 { st = 1 send cli!X } }
  on cli?M { st = 2 }
  on cli?N { }
  on cli?P { if st == 1 { st = 3 send cli!R } }
  on adm?Kick { if st == 3 { st = 1 send cli!R } } }`]) },
  { name: "L0-F16, the units of the two ends cross", keyed: false, keys: 1, told: [["Tell", "Kick"], ["Go", "Kick"]], walk: "s:Tell c:Go all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick",
    ends: plain(`contract Cli { message M message N message X message Y message P message R queue 4
  protocol { initial I
    I ! M -> P1  P1 ! N -> P2  P2 ! P -> L1  L1 ! P -> L2  L2 ? R -> P2
    P1 ? X -> D  P2 ? X -> D  L1 ? X -> D  L2 ? X -> D
    I ? X -> Q1  Q1 ? Y -> Q0  Q0 ! P -> R1  R1 ? R -> R2  R2 ? R -> Q0
    Q1 ! M -> D  Q0 ! M -> D } }`,
      [["Tell", "Kick"], `component C for V { var st: int[0..4] = 0
  on adm?Tell { if st == 0 { st = 1 send cli!M send cli!N } }
  on adm?Kick { if st == 1 { st = 3 send cli!P } else { if st == 3 { st = 4 send cli!P } } }
  on cli?X { st = 2 }
  on cli?Y { }
  on cli?R { st = 3 send cli!P } }`],
      [["Go", "Kick"], `component D for V { var st: int[0..3] = 0
  on adm?Go { if st == 0 { st = 1 send cli!X send cli!Y } }
  on adm?Kick { if st == 3 { st = 1 send cli!R } }
  on cli?M { st = 2 }
  on cli?N { }
  on cli?P { if st == 1 { st = 3 send cli!R } } }`]) },
  { name: "L0-F16, a unit of messages that the other end is past", keyed: false, keys: 1, told: [["Tell", "Kick"], ["Go", "Up", "Kick"]], walk: "s:Tell c:Go c:Up all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick all s:Kick c:Kick",
    ends: plain(`contract Cli { message M message N message X message U message V message P message R queue 4
  protocol { initial I
    I ! M -> P1  P1 ! N -> P2  P2 ? X -> L
    L ! P -> L1  L1 ! P -> L2  L2 ? R -> L
    L ? U -> D  L1 ? U -> D  L2 ? U -> D
    I ? X -> Q0  Q0 ? U -> Q1  Q1 ? V -> Q2
    Q2 ! P -> R1  R1 ? R -> R2  R2 ? R -> Q2
    Q0 ! M -> D  Q1 ! M -> D  Q2 ! M -> D } }`,
      [["Tell", "Kick"], `component C for V { var st: int[0..5] = 0
  on adm?Tell { if st == 0 { st = 1 send cli!M send cli!N } }
  on adm?Kick { if st == 3 { st = 4 send cli!P } }
  on cli?X { if st == 1 { st = 3 send cli!P } else { st = 5 } }
  on cli?U { st = 2 }
  on cli?V { }
  on cli?R { st = 3 send cli!P } }`],
      [["Go", "Up", "Kick"], `component D for V { var st: int[0..4] = 0
  on adm?Go { if st == 0 { st = 1 send cli!X } }
  on adm?Up { if st == 1 { st = 3 send cli!U send cli!V } }
  on adm?Kick { if st == 4 { st = 3 send cli!R } }
  on cli?M { st = 2 }
  on cli?N { }
  on cli?P { if st == 3 { st = 4 send cli!R } } }`]) },
  ...[["order none  queue 1", ""], ["queue 1", "faults { reorder 1 on cli }"]].map(([rest, budget]) => ({ name: `L0-F23, ${budget ? "reorder 1" : "order none"}`, keyed: false, keys: 1, local: true as const, told: [["None"], ["Go"]] as const, ends: rally(rest, budget), walk: `c:Go${" M~ A~".repeat(6)}` })),
];

// ---------------------------------------------------------------------------------------------------------------------
// The network between the two ends

/** what is on its way from one end: a message, or a unit. `old`: a contract timeout of its sender
 *  discarded it. `come`: it reaches the other end, whose outcome for each message is
 *  given (`AWAY` first when none is taken from the network for good, but not to come again); one that is deferred stays on
 *  its way. `settle`: its sender hears of it, `taken` or turned away. `waits`: another one of its queue is not settled yet,
 *  and this end sends one at a time */
interface Unit { key?: string; old?: true; ids: string[]; ms: string[]; come(): Promise<string> | string; settle(taken: boolean): Promise<void> | void; waits?(): boolean; stray?(): void }
const AWAY = "turned away: ";
/** the outcome of a unit receipt, as `come` gives it */
const unitSaid = (a: { outcome: string; deliveries: { outcome: string; violation?: { kind: string } }[] }) =>
  (a.outcome === "taken" || a.deliveries.at(-1)!.outcome === "deferred" ? "" : AWAY) + (a.outcome === "taken" ? a.deliveries.map(said).join("+") : said(a.deliveries.at(-1)!));
interface Pair {
  /** the two ends are apart, over HTTP */
  net?: true;
  /** per end, what it sent that has not come, in the order it was sent */
  way: [Unit[], Unit[]];
  tell(e: number, m: string, key: string | undefined, id: string): string;
  /** what the end `e` has in flight: the id of each message, and its queue */
  flight(e: number): Map<string, string>;
  /** the contract timeouts that are due fire: per end, the queue of each conversation that one of its own closed */
  due(): [string[], string[]];
  now: { t: number };
  /** once what the last step began on the network is done */
  quiet(): Promise<void>;
  notices: string[];
  close(): Promise<void>;
}
/** `Program.fills`, for one runtime: the 64 entries more only make its walk long */
function fillsSoon(rt: unknown): void {
  const x = rt as { sem?: Sem; inner?: { sem: Sem } }, sem = x.sem ?? x.inner!.sem, cap = sem.cap.bind(sem);
  sem.cap = (i) => cap(i) - 64;
}
type Sem = { cap(i: number): number };
type Rt = { receive(e: string, p: string, m: string, v: unknown[], o: object): { outcome: string; violation?: { kind: string } }; snapshot(e: string): { in_flight: Record<string, string[]> }; timeout(e: string, p: string, m: string, g: number, k?: unknown): { outcome: string; violation?: { kind: string } } };
const flightOf = (rt: Rt) => new Map(Object.entries(rt.snapshot("e").in_flight).filter(([p]) => p === "cli" || p.startsWith("cli[")).flatMap(([q, ids]) => ids.map((id) => [id, q] as const)));
const said = (d: { outcome: string; violation?: { kind: string } }) => (d.violation ? `violation ${d.violation.kind}` : d.outcome);

/** The contract timeouts of `alarms` that are due fire. */
function fire(rts: Rt[], alarms: Scheduled[][], now: number, way: [Unit[], Unit[]]): [string[], string[]] {
  const fired: [string[], string[]] = [[], []];
  for (const e of [0, 1]) for (const t of alarms[e].splice(0)) {
    if (t.at > now) { alarms[e].push(t); continue; }
    if (!("port" in t)) continue;
    const d = said(rts[e].timeout("e", t.port, t.msg, t.generation, t.key));
    // (one that was armed for a state the conversation left is `discarded`)
    if (d === "received") fired[e].push(t.key === undefined || t.key === null ? t.port : `${t.port}[${String(t.key)}]`); else if (d !== "discarded") throw new Error(`a contract timeout of the ${e ? "client" : "server"} is a ${d}`);
  }
  for (const e of [0, 1]) if (fired[e].length) { const there = flightOf(rts[e]); for (const u of way[e]) if (!u.ids.some((id) => there.has(id))) u.old = true; }
  return fired;
}

/** the ways to run a pair in this process: the runtime of each end; `grouped`, the one in memory, with the messages of a step on a
 *  queue given one after the other, and the next ones of the queue once they are settled, as the durable one hands them; `units`, the same with
 *  the messages of a step given as one (`Runtime.receiveUnit`); and `mixed`, the end 0 or 1 in memory and the other one durable */
type Here = "memory" | "grouped" | "durable" | "units" | "mixed0" | "mixed1";
/** the ways to serve a pair over HTTP: `mixed`, the end 0 or 1 by `serveHttp` and the other one by `serveDurable` */
type Served = "serveHttp" | "serveDurable" | "mixedHttp0" | "mixedHttp1";
function inProcess({ Runtime, DurableRuntime }: Code, gens: unknown[], pairOf: Here, p: Program): Pair {
  const kind = (e: number) => (pairOf === "units" ? "grouped" : pairOf === "mixed0" || pairOf === "mixed1" ? (Number(pairOf.at(-1)) === e ? "memory" : "durable") : pairOf);
  const way: [Unit[], Unit[]] = [[], []], now = { t: 1000 }, notices: string[] = [], alarms: Scheduled[][] = [[], []];
  const rts: Rt[] = [];
  const drop = (e: number, u: Unit) => { way[e].splice(way[e].indexOf(u), 1); };
  /** the steps so far, and of `grouped`: the unit of each queue that came last, until its answer; the step each unit was sent in */
  let step = 0;
  const busy = new Map<string, Unit>(), sentAt = new Map<Unit, { step: number; ms: Outbound[] }>();
  for (const e of [0, 1]) {
    const o = { clock: () => now.t, schedule: (t: Scheduled) => { alarms[e].push(t); }, onNotice: (x: string) => { notices.push(x); } };
    const how = kind(e);
    if (how === "grouped") {
      const rt = new Runtime(gens[e] as never, { ...o, output: (m: Outbound) => {
        if (m.port !== "cli") return;
        const at = way[e].find((u) => u.key === (p.keyed ? String(m.key) : undefined) && sentAt.get(u)!.step === step);
        if (at) { at.ids.push(m.id); at.ms.push(m.msg); sentAt.get(at)!.ms.push(m); return; }
        const q = `${e}${p.keyed ? String(m.key) : ""}`, u: Unit = { ...(p.keyed ? { key: String(m.key) } : {}), ids: [m.id], ms: [m.msg], waits: () => !!busy.get(q)?.ids.some((id) => flightOf(rt as never).has(id)),
          settle: () => { if (busy.get(q) === u) busy.delete(q); step++; for (const id of u.ids) rt.settle("e", "cli", id); },
          come: () => {
            step++;
            const { ms } = sentAt.get(u)!;
            const d = pairOf === "units" && ms.length > 1 ? unitSaid((rts[1 - e] as unknown as InstanceType<Code["Runtime"]>).receiveUnit("e", "cli", ms, ms[0].key !== undefined ? { key: ms[0].key as string } : {})) : undefined;
            const ds = d !== undefined ? [d] : ms.map((x) => said(rts[1 - e].receive("e", "cli", x.msg, x.values, { id: x.id, ...(x.key !== undefined ? { key: x.key } : {}) })));
            if (ds.includes("deferred")) return "deferred";
            // (one that a timeout discarded holds back nothing: the queue is that of the next conversation)
            if (!u.old) busy.set(q, u);
            drop(e, u);
            return ds.join("+");
          } };
        sentAt.set(u, { step, ms: [m] });
        way[e].push(u);
      } } as never);
      rts.push(rt as never);
    } else if (how === "memory") {
      const rt = new Runtime(gens[e] as never, { ...o, output: (m: Outbound) => {
        if (m.port !== "cli") return;
        const u: Unit = { ...(p.keyed ? { key: String(m.key) } : {}), ids: [m.id], ms: [m.msg], settle: () => { rt.settle("e", "cli", m.id); },
          come: () => { const d = said(rts[1 - e].receive("e", "cli", m.msg, m.values, { id: m.id, ...(kind(1 - e) === "durable" ? { ack: () => {} } : {}), ...(m.key !== undefined ? { key: m.key } : {}) })); if (d !== "deferred") drop(e, u); return d; } };
        way[e].push(u);
      } } as never);
      rts.push(rt as never);
    } else {
      const rt = new DurableRuntime(gens[e] as never, { ...o, store: new MemoryStore(), generation: 1, copies: () => false, onBreach: () => {}, onUnknown: () => {}, transport: (h: HandOff) => {
        const [m] = h.messages, u: Unit = { ...(p.keyed ? { key: String(m.key) } : {}), ids: h.messages.map((x) => x.id), ms: h.messages.map((x) => x.msg), settle: (taken) => { h.done(taken ? "taken" : "lost"); },
          come: () => {
            const a = (rts[1 - e] as unknown as InstanceType<Code["DurableRuntime"]>).receiveUnit("e", "cli", h.messages.map((x) => ({ msg: x.msg, values: x.values, id: x.id })), { ...(m.key !== undefined ? { key: m.key } : {}), ack: () => {} } as never);
            const d = unitSaid(a);
            if (d !== "deferred") drop(e, u);
            return d;
          } };
        way[e].push(u);
      } } as never);
      rt.start();
      rts.push(rt as never);
    }
  }
  if (p.fills) rts.forEach(fillsSoon);
  return { way, now, notices, quiet: async () => {}, close: async () => {},
    tell: (e, m, key, id) => { step++; return said(rts[e].receive("e", "adm", m, p.keyed ? [key] : [], { id, ack: () => {} })); },
    flight: (e) => flightOf(rts[e]),
    due: () => {
      step++;
      // (of `grouped`: what a timeout discards behind another message of its queue is handed to nobody, as in the durable runtime)
      const behind = way.map((us) => us.filter((u, j) => u.waits && !u.old && (us.findIndex((x) => x.key === u.key && !x.old) !== j || u.waits())));
      const fired = fire(rts, alarms, now.t, way);
      for (const e of [0, 1]) for (const u of behind[e]) if (u.old) drop(e, u);
      return fired;
    } };
}

/** The two ends over HTTP: each is served, and sends to a proxy that holds the request until the walk lets it come, and the
 *  answer until it lets the settlement come. An answer that defers goes back at once, with no pause asked for. What a
 *  contract timeout discarded it gives up (502, at each try), so that the sender goes on, and may let come later. */
async function overHttp({ serveHttp, serveDurable }: Code, gens: unknown[], pairOf: Served, p: Program): Promise<Pair> {
  const way: [Unit[], Unit[]] = [[], []], url = ["", ""], now = { t: 1000 }, notices: string[] = [], alarms: Scheduled[][] = [[], []], proxies: http.Server[] = [], hs: { runtime: unknown; close(): Promise<void> }[] = [];
  /** the units that came, whose answer the walk holds: the next one of their queue waits for it */
  const held: [Set<Unit>, Set<Unit>] = [new Set(), new Set()];
  const strays = new Set<string>();
  let crossed: string | undefined;
  const proxy = async (from: number) => {
    const s = http.createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (d: Buffer) => parts.push(d)).on("end", () => {
        const body = Buffer.concat(parts), inner = JSON.parse(body.toString() || "{}") as { messages?: { id: string; message: string }[] }, key = req.headers["conversation-key"];
        const ids = inner.messages?.map((m) => m.id) ?? [String(req.headers["message-id"])], ms = inner.messages?.map((m) => m.message) ?? [req.url!.split("/").pop()!];
        let answer: { status: number; headers: Record<string, string>; text: string } | undefined;
        const lost = () => { res.writeHead(502, { "content-type": "application/json" }).end("{}"); };
        if (strays.has(ids[0])) { lost(); return; }
        const back = () => { res.writeHead(answer!.status, answer!.headers).end(answer!.text); };
        const again = () => way[from].some((x) => x.ids[0] === ids[0]);
        const u: Unit = { ...(key !== undefined && p.keyed ? { key: String(key) } : {}), ids, ms, stray: () => { strays.add(ids[0]); lost(); }, settle: async () => {
          if (strays.has(ids[0])) return;
          back();
          held[from].delete(u);
          await until(() => again() || ids.every((id) => !flightOf(hs[from].runtime as Rt).has(id)), "a settlement");
          if (again()) throw new Error("a message that came is handed again");
        },
          come: async () => {
            const headers = Object.fromEntries(Object.entries(req.headers).filter(([k, v]) => typeof v === "string" && !["host", "content-length", "connection", "transfer-encoding"].includes(k))) as Record<string, string>;
            const r = await fetch(url[1 - from] + req.url!, { method: "POST", headers, body }), text = await r.text();
            answer = { status: r.status, text, headers: Object.fromEntries([...r.headers].filter(([k]) => k.startsWith("viz") || k === "content-type")) };
            way[from].splice(way[from].indexOf(u), 1);
            const a = JSON.parse(text) as { outcome: string; deliveries?: { outcome: string; violation?: { kind: string } }[]; violation?: { kind: string } };
            const d = a.deliveries ? unitSaid({ outcome: a.outcome, deliveries: a.deliveries }) : said(a);
            // (the sender keeps what is deferred by the status alone: any other gives it up after some tries)
            if (d === "deferred" && (r.status !== 503 || !r.headers.has("retry-after"))) throw new Error(`${ms.join("+")} is deferred with the status ${r.status}`);
            if (strays.has(ids[0])) { if (d === "deferred") way[from].unshift(u); return d; }
            if (d === "deferred") { answer.headers["retry-after"] = "0"; back(); } else held[from].add(u);
            return d;
          } };
        // one queue: a message is not sent while one that the component sent before it there is in flight (what settles that
        // one may be its answer, or a later message of the peer)
        const flight = [...flightOf(hs[from].runtime as Rt)], q = flight.find(([id]) => id === ids[0])?.[1], first = flight.find(([, x]) => x === q)?.[0];
        if (q !== undefined && first !== ids[0]) crossed ??= `${ms.join("+")} is sent on ${q} while a message before it is in flight`;
        way[from].push(u);
      });
    });
    await new Promise<void>((ok) => { s.listen(0, "127.0.0.1", ok); });
    proxies.push(s);
    return `http://127.0.0.1:${(s.address() as { port: number }).port}`;
  };
  for (const e of [0, 1]) {
    const o = { clock: () => now.t, schedule: (t: Scheduled) => { alarms[e].push(t); }, onNotice: (x: string) => { notices.push(x); } }, peers = { cli: await proxy(e) };
    const how = pairOf === "mixedHttp0" || pairOf === "mixedHttp1" ? (Number(pairOf.at(-1)) === e ? "serveHttp" : "serveDurable") : pairOf;
    const h = how === "serveHttp" ? await serveHttp(gens[e] as never, o as never, { peers, retryDelay: 1, onLost: () => {} }) : await serveDurable(gens[e] as never, { ...o, store: new MemoryStore(), generation: 1, peerAuth: "none", peers, retryDelay: 1, onBreach: () => {} } as never);
    hs.push(h as never);
    url[e] = (h as { url: string }).url;
  }
  const rts = hs.map((h) => h.runtime as Rt);
  if (p.fills) rts.forEach(fillsSoon);
  return { net: true, way, now, notices, due: () => { const was = way.map((us) => new Set(us.filter((u) => u.old))), fired = fire(rts, alarms, now.t, way); for (const e of [0, 1]) for (const u of way[e]) if (u.old && !was[e].has(u)) u.stray!(); return fired; },
    tell: (e, m, key, id) => said(rts[e].receive("e", "adm", m, p.keyed ? [key] : [], { id, ack: () => {} })),
    flight: (e) => flightOf(rts[e]),
    // (each queue with a message in flight has one at the proxy: on its way, or with its answer held)
    quiet: () => until(() => [0, 1].every((e) => Object.entries(rts[e].snapshot("e").in_flight)
      .every(([q, ids]) => !q.startsWith("cli") || !ids.length || [...way[e].filter((u) => !u.old), ...held[e]].some((u) => q === (u.key === undefined ? "cli" : `cli[${u.key}]`)))), "the next message of a queue").then(() => { if (crossed) throw new Error(crossed); }),
    close: async () => { for (const s of proxies) { s.close(); s.closeAllConnections(); } await Promise.all(hs.map((h) => h.close())); } };
}
async function until(done: () => boolean, what: string) {
  for (const t0 = performance.now(); !done();) { if (performance.now() - t0 > 5000) throw new Error(`${what} does not come in 5 s`); await new Promise((r) => setTimeout(r, 1)); }
}

// ---------------------------------------------------------------------------------------------------------------------
// A walk

const stats: Record<string, number> = { programs: 0, walks: 0, http: 0, received: 0, rejected: 0, refused: 0, deferred: 0, timeouts: 0, late: 0, units: 0, mixed: 0, gone: 0 };
/** what is left out: the seeds that make no program, and the programs with no walk over HTTP; at the usual seeds no more may be than are today */
const left = { empty: 0, unserved: 0 }, MOST: typeof left = { empty: 50, unserved: 79 };
/** Plays the steps of `written`, or `STEPS` at random; then all that is on its way comes. What went wrong, or null. */
async function walk(pair: Pair, p: Program, seed: number, written: string | undefined, trail: string[]): Promise<string | null> {
  const r = rng(seed), int = (n: number) => Math.floor(r() * n), late: { u: Unit; e: number; taken: boolean }[] = [], came = new Set<string>(), name = (u: Unit) => `${u.ms.join("+")}${u.key ?? ""}`;
  const before = [new Map<string, string>(), new Map<string, string>()];
  let n = 0;
  // no loss: what is no more in flight has come to the other end. `fired`: per end, the queues of the conversations that a
  // timeout of the end itself closed, which drops what it sent there, and nothing else
  const lost = (fired: readonly (readonly string[])[] = [[], []]): string | null => {
    for (const e of [0, 1]) {
      const at = pair.flight(e), gone = [...before[e]].filter(([id, q]) => !at.has(id) && !came.has(id) && !fired[e].includes(q));
      before[e] = at;
      if (gone.length) return `${gone.length} message${gone.length > 1 ? "s" : ""} of the ${e ? "client" : "server"} settled that never came to the other end`;
    }
    return null;
  };
  const tell = (e: number, m: string, key?: string): string | null => { const d = pair.tell(e, m, key, `t${++n}`); trail.push(`${e ? "client" : "server"} told ${m}${key ?? ""}${d === "received" ? "" : `: ${d}`}`); return lost(); };
  let moved = false, unit: Unit | undefined;
  const come = async (e: number, u: Unit, lag: boolean): Promise<string | null> => {
    const d = await u.come(), taken = !d.startsWith(AWAY), each = (taken ? d : d.slice(AWAY.length)).split("+").map((x) => x.split(" ")[0]);
    for (const x of each) stats[x] = (stats[x] ?? 0) + 1;
    if (u.ids.length > 1 && taken) { stats.units++; if (each.includes("received") && each.some((x) => x !== "received")) stats.mixed++; }
    trail.push(`${name(u)} comes: ${d}`);
    if (each.includes("violation")) return `${name(u)} of the ${e ? "client" : "server"} is a ${d}`;
    if (d !== "deferred") { moved = true; for (const id of u.ids) came.add(id); if (lag) { late.push({ e, u, taken }); stats.late++; } else await u.settle(taken); }
    return lost();
  };
  // (what a timeout discarded, and the first of each queue)
  const heads = (e: number) => pair.way[e].filter((u, j, all) => u.old || all.findIndex((x) => x.key === u.key && !x.old) === j && !u.waits?.()).sort((x, y) => ((x.key ?? "") < (y.key ?? "") ? -1 : (x.key ?? "") > (y.key ?? "") ? 1 : 0));
  const time = () => { pair.now.t += 5; const fired = pair.due(), n = fired.flat().length; stats.timeouts += n; trail.push(`a time passes${n ? `, and the timeouts fire of ${fired.map((qs, e) => qs.map((q) => `${q} at the ${e ? "client" : "server"}`)).flat().join()}` : ""}`); return lost(fired); };
  if (written !== undefined) for (const step of written.split(" ")) {
    let wrong: string | null = null;
    await pair.quiet();
    const told = /^([sc]):(\w+)(#\w+)?$/.exec(step), msg = /^(\w+)(#\w+)?([~?]?)$/.exec(step);
    if (told) wrong = tell(told[1] === "s" ? 0 : 1, told[2], told[3]);
    else if (step === "time") wrong = time();
    // (what is sent, and must not be, has the time to come)
    else if (step === "still") { if (pair.net) await new Promise((r) => setTimeout(r, 100)); await pair.quiet(); }
    else if (step === "all") for (const e of [0, 1]) { const [u] = heads(e); if (u) wrong ??= await come(e, u, false); await pair.quiet(); }
    else if (step === "settle") { for (const x of late.splice(0)) await x.u.settle(x.taken); wrong = lost(); }
    else {
      const e = [0, 1].find((x) => heads(x).some((u) => u.key === msg![2] && u.ms[0] === msg![1]));
      // (the durable runtime may have put it in the unit of the message before it, which came)
      if (e === undefined && unit?.key === msg![2] && unit.ms.lastIndexOf(msg![1]) > 0) continue;
      if (e === undefined && msg![3] === "?") continue;
      if (e === undefined) return `the step ${step} has no message`;
      unit = heads(e).find((u) => u.key === msg![2] && u.ms[0] === msg![1])!;
      wrong = await come(e, unit, msg![3] === "~");
    }
    if (wrong) return wrong;
  } else for (let k = 0; k < STEPS; k++) {
    let wrong: string | null = null;
    await pair.quiet();
    const e = int(2), what = int(12);
    if (what < 4) { if (p.told[e].length) wrong = tell(e, p.told[e][int(p.told[e].length)], p.keyed ? `#${"abc"[int(p.keys)]}` : undefined); }
    else if (what < 8) { const h = heads(e); if (h.length) wrong = await come(e, h[int(h.length)], int(2) === 0); }
    else if (what < 10) { const j = late.findIndex((x) => x.e === e); if (j >= 0) { const [x] = late.splice(j, 1); await x.u.settle(x.taken); wrong = lost(); } }
    else if (what < 11) wrong = time();
    else {
      // (one that a timeout discarded may never come)
      const end = pair.way.findIndex((us) => us.some((u) => u.old));
      if (end >= 0) { const u = heads(end).find((x) => x.old)!; pair.way[end].splice(pair.way[end].indexOf(u), 1); stats.gone++; trail.push(`${name(u)}, which was discarded, never comes`); }
    }
    if (wrong) return wrong;
  }
  for (const x of late.splice(0)) await x.u.settle(x.taken);
  do {
    moved = false;
    await pair.quiet();
    for (const e of [0, 1]) for (const u of heads(e)) { const wrong = await come(e, u, false); if (wrong) return wrong; await pair.quiet(); }
  } while (moved);
  const [s, c] = pair.way;
  return s.length || c.length ? `a wait without end: the server's [${s.map(name).join()}] and the client's [${c.map(name).join()}] are each deferred, and nothing else is on its way` : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// L0-F15, open: once the two ends part, two loops of the contract keep each to its own, and both directions grow

const VAR = (n: number) => `var st: map K -> { s: int[1..${n}] } max 1`;
/** Each way to part that is known between two programs that `viz check` proves: `begin` plays it, up to where each end goes on
 *  in its own loop on `#a`. */
const PART: { name: string; queue: number; ends: Program["ends"]; begin(pair: Pair): Promise<void> }[] = [
  { name: "a contract timeout, and the end that timed out opens the key again", queue: 2,
    ends: ends(`contract Cli { key k: K  message H  message P  message R  message Late  queue 2
  protocol { initial I  I ! H -> T  T after 5ms ? Late -> E
    I ! P -> U1  U1 ! P -> U2  U2 ? R -> U0  U0 ! P -> U1
    T ! P -> V0  V0 ? R -> V1  V1 ? R -> V2  V2 ! P -> V0 } }`, 1,
      [adm("Open", "Go"), `component C for V { ${VAR(2)}
  on adm?Open(k) { if not (k in st) and size(st) < 1 { st[k] = { s: 1 }  send cli[k]!H } }
  on adm?Go(k) { if not (k in st) and size(st) < 1 { st[k] = { s: 2 }  send cli[k]!P  send cli[k]!P } }
  on cli[k]?Late { remove st[k] }
  on cli[k]?R { send cli[k]!P  send cli[k]!P } }`],
      [adm("None"), `component D for V { ${VAR(3)}  on adm?None(k) { }
  on cli[k]?H { st[k] = { s: 1 } }
  on cli[k]?P { if k in st { if st[k].s == 1 { send cli[k]!R  send cli[k]!R } else { if st[k].s == 2 { st[k] = { s: 3 }  send cli[k]!R } else { st[k] = { s: 2 } } } } else { st[k] = { s: 2 } } } }`],
      "  time { timer lag 1ms }"),
    begin: async (pair) => {
      pair.tell(0, "Open", "#a", "o");
      await pair.way[0][0].come();
      pair.now.t += 5;
      pair.due();
      pair.tell(0, "Go", "#a", "g");
    } },
  // (so a component that uses a key once does not close it: the late message is the other end's)
  { name: "a contract timeout, and a late message opens a key that the component opens once", queue: 2,
    ends: ends(`contract Cli { key k: K  message H  message R  message Q  message Late  queue 2
  protocol { initial I  I ! H -> T  T after 5ms ? Late -> E  T ? Q -> T1  T1 ? Q -> T2  T2 ! R -> T
    I ? Q -> S0  S0 ! R -> S1  S1 ! R -> S2  S2 ? Q -> S0 } }`, 1,
      [adm("Open"), `component C for V { var once: bool = false  ${VAR(3)}
  on adm?Open(k) { if not once and not (k in st) and size(st) < 1 { once = true  st[k] = { s: 1 }  send cli[k]!H } }
  on cli[k]?Late { remove st[k] }
  on cli[k]?Q { if k in st { if st[k].s == 1 { st[k] = { s: 2 } } else { if st[k].s == 2 { st[k] = { s: 1 }  send cli[k]!R } else { send cli[k]!R  send cli[k]!R } } } else { st[k] = { s: 3 }  send cli[k]!R  send cli[k]!R } } }`],
      [adm("None"), `component D for V { var n: int[0..1] = 0  on adm?None(k) { }
  on cli[k]?H { send cli[k]!Q  send cli[k]!Q }  on cli[k]?R { send cli[k]!Q  send cli[k]!Q } }`],
      "  time { timer lag 1ms }"),
    begin: async (pair) => {
      pair.tell(0, "Open", "#a", "o");
      await pair.way[0][0].come();
      pair.now.t += 5;
      pair.due();
    } },
];
async function open15(code: Code, tmp: string): Promise<string | null> {
  for (const c of PART) {
    const p: Program = { name: `L0-F15 ${PART.indexOf(c)}`, keyed: true, keys: 1, told: [[], []], ends: c.ends };
    // (solution (b): the checker warns of it at both ends)
    for (const [svc, comp] of p.ends) if (!(check(svc, comp) as Warned).warning_codes?.some((w) => w.code === "warning.two_loops")) return `${c.name}: viz check does not warn of it`;
    const pair = inProcess(code, await gensOf(p, tmp), "memory", p), wrong = await grown(pair, c);
    if (wrong) return `${c.name}: ${wrong}`;
  }
  return null;
}
/** plays `#a` from where the two ends parted until neither takes the other's next message */
async function grown(pair: Pair, { queue, begin }: (typeof PART)[number]): Promise<string | null> {
  await begin(pair);
  const bound = queue + 64;
  for (let k = 0; k < 200; k++) {
    let moved = 0;
    for (const e of [1, 0]) { const [u] = pair.way[e]; if (!u) continue; const d = await u.come(); if (d.startsWith("violation")) return `round ${k}: ${d}`; if (d !== "deferred") { moved++; await u.settle(d === "received"); } }
    if (moved) continue;
    const held = [0, 1].map((e) => pair.flight(e).size), told = [0, 1].map((e) => pair.way[e].length);
    // (when a solution of it is built, this is a wait that no walk may end in: then this check goes, and the walk joins WRITTEN)
    if (held.some((h) => h <= bound || h > bound + 2)) return `both ends wait with ${held.join(" and ")} messages in flight, and the bound is ${bound} and one step more`;
    if (held.join() !== told.join()) return `of ${held.join(" and ")} messages in flight, ${told.join(" and ")} have not come: one settled that did not`;
    return pair.notices.some((x) => x.includes("port 'cli'")) && !pair.notices.some((x) => x.includes("#a")) ? null : `the hosts are not told: ${pair.notices.join(" | ") || "no notice"}`;
  }
  return "the two ends go on: it is closed there, and this check is to be replaced by its walk";
}

/** A receiver that defers a message for ever and asks for no pause (`Retry-After: 0`, or `retry_in: 0`) gets it again after a
 *  small one all the same, from both adapters: counted in half a second, where a try without a pause takes some ms. */
async function paused({ serveHttp, serveDurable }: Code, tmp: string): Promise<string | null> {
  const p = WRITTEN[0], gen = (await gensOf(p, tmp))[1];
  for (const how of ["serveHttp", "serveDurable"] as const) for (const inBody of [false, true]) {
    let n = 0;
    const s = http.createServer((req, res) => { req.resume().on("end", () => { n++; res.writeHead(503, inBody ? {} : { "retry-after": "0" }).end(JSON.stringify({ outcome: "deferred", ...(inBody ? { retry_in: 0 } : {}) })); }); });
    await new Promise<void>((ok) => { s.listen(0, "127.0.0.1", ok); });
    const peers = { cli: `http://127.0.0.1:${(s.address() as { port: number }).port}` };
    const h = how === "serveHttp" ? await serveHttp(gen as never, {} as never, { peers, onLost: () => {} }) : await serveDurable(gen as never, { store: new MemoryStore(), generation: 1, peerAuth: "none", peers, onBreach: () => {}, onNotice: () => {} } as never);
    (h.runtime as unknown as Rt).receive("e", "adm", "SB", ["#a"], { id: "1", ack: () => {} });
    await new Promise((r) => setTimeout(r, 500));
    const got = n;
    await h.close();
    s.close();
    s.closeAllConnections();
    if (got < 2 || got > 6) return `${how}, ${inBody ? "retry_in" : "Retry-After"} 0: the message is sent ${got} times in 0.5 s, and 2 to 6 are asked for`;
  }
  return null;
}

/** A host of `serveHttp` that gives no `onNotice` finds the notice of a port that holds messages back on standard error, with the
 *  port and the count and no key: here a client that settles nothing opens conversations. */
async function noticed({ serveHttp }: Code, tmp: string): Promise<string | null> {
  const gen = (await gensOf(WRITTEN[0], tmp))[0], s = http.createServer((req) => { req.resume(); });
  await new Promise<void>((ok) => { s.listen(0, "127.0.0.1", ok); });
  const h = await serveHttp(gen as never, {} as never, { peers: { cli: `http://127.0.0.1:${(s.address() as { port: number }).port}` }, onLost: () => {} });
  const real = console.error, lines: string[] = [], rt = h.runtime as unknown as Rt;
  let n = 0;
  console.error = (...x: unknown[]) => { lines.push(x.join(" ")); };
  try {
    while (n < 80 && rt.receive("e", "cli", "B", [], { id: `b${n}`, key: `#${n}` }).outcome === "received") { rt.receive("e", "adm", "Tell", [`#${n}`], { id: `t${n}` }); n++; }
  } finally { console.error = real; }
  s.closeAllConnections();
  await h.close();
  s.close();
  s.closeAllConnections();
  return n === 67 && lines.length === 1 && lines[0].startsWith("viz runtime: port 'cli' has 67 conversations") && !lines[0].includes("#") ? null
    : `serveHttp with no onNotice: ${n} conversations are taken, and standard error has ${JSON.stringify(lines).slice(0, 300)}`;
}

/** L0-F23 as a host sees it: the two services of `rally` over HTTP, with the requiring end's answers `delay` ms late. Every round is
 *  played, with no violation, while most answers are still on their way */
async function rallied({ serveHttp, serveDurable }: Code, tmp: string): Promise<string | null> {
  const rounds = 12;
  for (const [name, ends] of [["order none", rally("order none  queue 1", "", rounds)], ["reorder 1", rally("queue 1", "faults { reorder 1 on cli }", rounds)]] as const) {
    const gens = await gensOf({ name: `rally ${name}`, keyed: false, keys: 1, told: [[], []], ends }, tmp);
    for (const how of ["serveHttp", "serveDurable"] as const) for (const delay of [40, 1000]) {
      const url = ["", ""], broken: string[] = [], hs: { runtime: unknown; url: string; close(): Promise<void> }[] = [], waits = new Set<NodeJS.Timeout>();
      const proxy = http.createServer((req, res) => {
        const parts: Buffer[] = [];
        req.on("data", (d: Buffer) => parts.push(d)).on("end", async () => {
          const headers = Object.fromEntries(Object.entries(req.headers).filter(([k, v]) => typeof v === "string" && !["host", "content-length", "connection", "transfer-encoding"].includes(k))) as Record<string, string>;
          try {
            const r = await fetch(url[1] + req.url!, { method: "POST", headers, body: Buffer.concat(parts) }), text = await r.text();
            const t = setTimeout(() => { waits.delete(t); res.writeHead(r.status, Object.fromEntries([...r.headers].filter(([k]) => k.startsWith("viz") || k === "content-type"))).end(text); }, delay);
            waits.add(t);
          } catch { res.destroy(); }
        });
      });
      await new Promise<void>((ok) => { proxy.listen(0, "127.0.0.1", ok); });
      const at = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`, played = () => ((hs[1].runtime as Rt).snapshot("e") as unknown as { variables: { n: number } }).variables.n;
      // (each end needs the other's address: the one behind the proxy starts last)
      try {
        for (const e of [0, 1]) {
          const o = { onNotice: () => {}, onViolation: (_x: string, d: { violation?: { kind: string } }) => { broken.push(d.violation?.kind ?? "?"); } }, peers = { cli: e ? url[0] : at };
          hs.push((how === "serveHttp" ? await serveHttp(gens[e] as never, o as never, { peers, onLost: () => {} }) : await serveDurable(gens[e] as never, { ...o, store: new MemoryStore(), generation: 1, peerAuth: "none", peers, onBreach: () => {} } as never)) as never);
          url[e] = hs[e].url;
        }
        (hs[1].runtime as Rt).receive("e", "adm", "Go", [], { id: "go", ack: () => {} });
        for (const t0 = performance.now(); played() < rounds && !broken.length && performance.now() - t0 < 20_000;) await new Promise((r) => setTimeout(r, 5));
        if (broken.length || played() !== rounds) return `L0-F23, ${name}, ${how}, answers ${delay} ms late: round ${played()} of ${rounds}, violations: ${broken.join() || "none"}`;
      } finally { for (const t of waits) clearTimeout(t); proxy.closeAllConnections(); await Promise.all(hs.map((h) => h.close())); proxy.close(); }
    }
  }
  return null;
}

/** L0-F23 over a restart: the durable runtime stops between the hand-off of a unit of two messages and its settlement, and a new
 *  run on the store hands it again. The peer's next message says that it took both, or one, or none, and has that room */
async function restarted({ DurableRuntime }: Code, tmp: string): Promise<string | null> {
  const cases = [["both", "I ? M -> P  P ! A -> Q  Q ! A -> I", "received"], ["one", "I ? M -> P  P ! A -> Q  Q ! A -> R  Q ? M -> P  R ? M -> P", "violation queue_full"], ["none", "I ? M -> I  I ! A -> I", "violation queue_full"]] as const;
  for (const [took, protocol, want] of cases) for (const settles of [false, true]) {
    const svc = `contract Cli { message M  message A  order none  queue 2  protocol { initial I  ${protocol} } }\nservice S { provides cli: Cli }`;
    const gen = await loadGenerated(load(svc, "component C for S { on cli?M { send cli!A  send cli!A } }"), tmp, `restarted-${took}-${settles}`), store = new MemoryStore();
    const run = (generation: number) => {
      const units: HandOff[] = [], rt = new DurableRuntime(gen as never, { store, generation, copies: () => false, onBreach: () => {}, onUnknown: () => {}, onNotice: () => {}, transport: (h: HandOff) => { units.push(h); } } as never);
      rt.start();
      return { units, say: (id: string) => { const d = rt.receive("e", "cli", "M", [], { id, ack: () => {} } as never); return `${d.outcome}${d.violation ? ` ${d.violation.kind}` : ""}`; } };
    };
    const a = run(1), first = a.say("m1"), b = run(2);
    if (first !== "received" || a.units[0]?.messages.length !== 2 || b.units[0]?.messages.length !== 2) return `L0-F23, a restart: M is ${first}, and the units handed have ${[a, b].map((x) => x.units.map((u) => u.messages.length)).join(" and ")} messages`;
    if (settles) b.units[0].done("taken");
    const got = b.say("m2");
    if (got !== (settles ? "received" : want)) return `L0-F23, a restart after a unit of two messages, ${settles ? "settled" : "not settled"}, of which the peer's next message shows ${took}: it is ${got}, and not ${settles ? "received" : want}`;
  }
  return null;
}

/** L0-F23 where the process of a durable service is killed (`SIGKILL`) between the hand-off of a unit of two messages and its
 *  settlement: another process on the same directory hands the unit again, and the peer's next message has the room that it shows */
async function killed(tmp: string): Promise<string | null> {
  const seen: string[] = [], client = http.createServer((q, r) => { let s = ""; q.on("data", (x) => { s += x; }); q.on("end", () => { seen.push(`${q.url} ${s}`); if (answers) r.writeHead(200).end(); }); });
  let answers = false;
  await new Promise<void>((ok) => client.listen(0, "127.0.0.1", ok));
  const until = async (is: () => boolean, what: string) => { const t = Date.now(); while (!is()) { if (Date.now() - t > 30_000) throw new Error(`${what} within 30 s`); await new Promise((ok) => setTimeout(ok, 10)); } };
  const kids: ChildProcess[] = [];
  try {
    for (const [took, protocol, want] of [["both", "I ? M -> P  P ! A -> Q  Q ! A -> I", 200], ["none", "I ? M -> I  I ! A -> I", 500]] as const) {
      const dir = path.join(tmp, `killed-${took}`), src = [`contract Cli { message M  message A  order none  queue 2  protocol { initial I  ${protocol} } }\nservice S { provides cli: Cli }`, "component C for S { on cli?M { send cli!A  send cli!A } }"];
      const run = async () => {
        const kid = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, [CHILD]: JSON.stringify({ dir, src, peer: `http://127.0.0.1:${(client.address() as { port: number }).port}` }) } });
        kids.push(kid);
        let url = "";
        kid.stdout!.on("data", (x) => { url += x; });
        await until(() => url.endsWith("\n"), "the service did not start");
        return { say: async (id: string) => (await fetch(`${url.trim()}/v0/e/cli/M`, { method: "POST", headers: { "message-id": id, "content-type": "application/json" }, body: "{}" })).status,
          kill: async () => { const gone = new Promise((ok) => kid.on("close", ok)); kid.kill("SIGKILL"); await gone; } };
      };
      seen.length = 0; answers = false;
      const a = await run(), first = await a.say("m1");
      await until(() => seen.length === 1, "the unit did not come");
      await a.kill();
      const b = await run();
      await until(() => seen.length === 2, "the unit did not come again");
      const got = await b.say("m2");
      await b.kill();
      if (first !== 200 || seen[0] !== seen[1] || got !== want) return `L0-F23, a killed process after a unit of two messages, of which the peer's next message shows ${took}: M is ${first}, the unit handed again is ${seen[0] === seen[1] ? "the same" : "another"}, and the next M is ${got}, not ${want}`;
    }
    return null;
  } finally { for (const k of kids) k.kill("SIGKILL"); client.closeAllConnections(); client.close(); }
}
const CHILD = "VIZ_TWO_SERVICES_CHILD";
/** the service of `killed`, in its own process, on the files of `dir`: it writes its address, and serves until it is killed */
async function child(o: { dir: string; src: [string, string]; peer: string }): Promise<void> {
  const { Engine, RealFS, acquire } = await import("../src/runtime/store/engine/index.js"), { serveDurable } = await import("../src/runtime/http-store.js");
  fs.mkdirSync(path.join(o.dir, "store"), { recursive: true });
  const gen = await loadGenerated(load(...o.src), path.join(o.dir, "gen"), `p${process.pid}`), files = new RealFS(path.join(o.dir, "store")), nonce = `p${process.pid}`;
  const got = acquire(files, { pid: process.pid, nonce, alive: (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as { code?: string }).code === "EPERM"; } } });
  if (!got.ok) throw new Error(got.why);
  const h = await serveDurable(gen as never, { store: new Engine(files, { nonce, store: "S" }), generation: got.g, peerAuth: "none", peers: { cli: o.peer }, onNotice: () => {}, onBreach: () => {}, onUnknown: () => {} } as never);
  fs.writeSync(1, `${h.url}\n`);
}

/** the generated modules of the two ends, one after the other: each writes the `package.json` of the folder that they share.
 *  One that is no program is a fault of `program`, which makes none */
async function gensOf(p: Program, tmp: string): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const [e, [svc, comp]] of p.ends.entries()) {
    try { out.push(await loadGenerated(load(svc, comp), tmp, `${p.name.replace(/\W+/g, "-")}-${e}`)); } catch (x) { throw new Error(`${p.name} is no program: ${(x as Error).message}`); }
  }
  return out;
}

/** `net`: only a walk over HTTP shows it; `slow`: `rallied` is what must show it */
type Edit = { from: string; to: string; file?: "http.ts" | "durable/index.ts" };
/** Each rule of 6.7 undone that a walk between two services shows (the room of rule 2: test/durable-l0.ts, test/brokers.ts; a unit in memory, and one whose answer is lost: test/unit-receive.ts, test/unit-http.ts) */
const MUTATIONS: { name: string; edits: Edit[]; net?: true; slow?: true }[] = [
  ...[true as const, undefined].map((slow) => ({ name: `a message of the peer that came may still come again (L0-F23)${slow ? ", over HTTP" : ""}`, slow, edits: [{ from: "joined(u, [m]) : this.peerMore(i, most);", to: "joined(u, [m]) : this.inOrder(i) ? more : (u, m) => joined(u, [m]);" }] })),
  { name: "a message waits while any is in flight (L0-F12)", edits: [{ from: "held.length <= queue + Math.max(queue, PEER_AHEAD)", to: "!held.length" }] },
  { name: "an opening waits at max + 1 entries, at both ends (L0-F13)", edits: [{ from: "most = this.sem.cap(i) + PEER_AHEAD", to: "most = this.sem.cap(i)" }, { from: "if (p.provided && this.opensPast(inst, i)) return", to: "if (this.opensPast(inst, i)) return" }] },
  { name: "no timeout of the peer (L0-F14)", edits: [{ from: "return !!p.contract.timeouts?.get(e)?.some((x) => x.dm[0] === dir);", to: "return !dir;" }] },
  { name: "a peer at its max takes an opening (L0-F14)", edits: [{ from: "(this.sem.kind[i] !== \"plain\" && e === ct.initial)", to: "false" }] },
  { name: "a unit is turned away whole for a message rejected in it (L0-F16)", edits: [{ from: "(!inp && last.outcome === \"discarded\");", to: "(!inp && last.outcome === \"discarded\") || (unit && !ds.every(takes));", file: "durable/index.ts" }] },
  // (the messages after it are not taken, and answered as it was: with no answer for them, the unit's could not be made at all)
  { name: "a unit is cut at the message rejected in it (L0-F16)", edits: [{ from: "if (refused(d)) break;", to: "if (refused(d)) break; if (!takes(d)) { while (ds.length < msgs.length) { had.push(false); ds.push(d); } break; }", file: "durable/index.ts" }] },
  { name: "the side of a conversation that a timeout closed goes on (L0-F17)", edits: [{ from: "      inst.peer.delete(qk);\n      if (this", to: "      if (this" }] },
  { name: "the answer of a unit that a timeout discarded settles the next one (L0-F16, L0-F17)", edits: [{ from: "try { this.answered(x, p, token, how,", to: "try { this.answered(x, p, p.token, how,", file: "durable/index.ts" }] },
  { name: "what a timeout discarded comes before the next message (L0-F17)", edits: [{ from: "add({ ...n, m: CLOSED, y: [], f: [], g: joined(y.reduce(more, g), f) });", to: "add({ ...n, m: CLOSED });" }] },
  { name: "the peer tells one exchange from another (L0-F17)", edits: [{ from: "if (kind === \"plain\" || isRR(p)) return [{", to: "if (kind !== \"keyed\" || isRR(p)) return [{" }] },
  { name: "a timeout of the peer discards nothing that it sent (L0-F18)", edits: [{ from: ".filter((e) => this.peerEnds(i, e)) : []);", to: ".filter((e) => !i && !e) : []);" }] },
  { name: "a timeout drops what every conversation has in flight", edits: [{ from: "      inst.inflight.delete(qk);\n", to: "      for (const x of inst.inflight.keys()) inst.inflight.set(x, []);\n" }] },
  { name: "a unit deferred is answered for the message rejected in it (L0-F16)", net: true, edits: [{ from: "a.turned ? statusOf(a.turned) : 500; }", to: "statusOf(a.deliveries.find((d) => statusOf(d) !== 200)!); }", file: "http.ts" }] },
  { name: "a unit in memory ends at a message rejected in it (L0-F16)", edits: [{ from: "if (d.outcome === \"deferred\" || d.outcome === \"violation\") break;", to: "if (d.outcome === \"deferred\" || d.outcome === \"violation\" || d.outcome === \"rejected\") break;" }] },
  { name: "serveHttp has no route for a unit (L0-F16)", net: true, edits: [{ from: "m = single ?? UNIT_PATH.exec(path);", to: "m = single!;", file: "http.ts" }] },
  { name: "serveHttp answers a message of a durable sender that it turned away with 409 (L0-F16)", net: true, edits: [{ from: "durable && (status === 409 || status === 429) ? 200 : status, body", to: "status, body", file: "http.ts" }] },
  { name: "serveHttp sends the exchanges of a port on queues of their own", net: true, edits: [{ from: "oneQueue.has(o.port) ? null : o.key ?? null", to: "o.key ?? null", file: "http.ts" }] },
  { name: "a receiver that asks for no pause gets none", edits: [{ from: "Math.max(MIN_PAUSE, ms)", to: "ms", file: "http.ts" }] },
  { name: "a host of serveHttp without onNotice is told nothing", edits: [{ from: "if (tell) tell.call(rt, text); else line(() => `viz runtime: ${text}`);", to: "if (tell) tell.call(rt, text);", file: "http.ts" }] },
];
let copies = 0;
async function codeOf(tmp: string, edits: Edit[]): Promise<Code> {
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src"), dir = edits.length ? path.join(tmp, `code-${++copies}`) : src;
  if (edits.length) {
    fs.cpSync(src, dir, { recursive: true });
    for (const e of edits) {
      const file = path.join(dir, "runtime", e.file ?? "index.ts");
      const text = fs.readFileSync(file, "utf8");
      if (text.split(e.from).length !== 2) throw new Error(`the text to replace, '${e.from}', occurs ${text.split(e.from).length - 1} times`);
      fs.writeFileSync(file, text.replace(e.from, () => e.to));
    }
  }
  const at = (f: string) => import(pathToFileURL(path.join(dir, "runtime", f)).href) as Promise<Code>;
  return { Runtime: (await at("index.ts")).Runtime, DurableRuntime: (await at("durable/index.ts")).DurableRuntime, serveHttp: (await at("http-store.ts")).serveHttp, serveDurable: (await at("http-store.ts")).serveDurable };
}

const t0 = performance.now(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-two-"));
let failures = 0;
const spent: Record<string, number> = {};
const made = new Map<string, unknown[]>();
const HERE: readonly Here[] = ["memory", "grouped", "durable", "units", "mixed0", "mixed1"], SERVED: readonly Served[] = ["serveHttp", "serveDurable", "mixedHttp0", "mixedHttp1"];
const isServed = (how: Here | Served): how is Served => (SERVED as readonly string[]).includes(how);
/** Plays the written walks, then the seeds; with `first`, stops at the first failure and gives it. */
async function play(code: Code, first: boolean, seeds: number[], overNet: boolean): Promise<string | null> {
  const programs = [...(one ? [] : WRITTEN), ...seeds.map((n) => program(n)), ...seeds.filter((n) => one || n <= UNITS).map((n) => program(n, true))];
  let net = 0, last = "";
  for (const p of programs) {
    if (!p) { left.empty++; continue; }
    if (!made.has(p.name)) made.set(p.name, await gensOf(p, tmp));
    const gens = made.get(p.name)!, script = (p as { walk?: string }).walk;
    if (one) console.log(p.ends.map(([s, c]) => `${s}\n${c}`).join("\n\n"));
    stats.programs++;
    // (an adapter hands a message on once the one before it is answered: of the programs with a contract timeout, those
    // whose walk asks for no more are played over HTTP, with the walk's clock and timers, as a host may give its own)
    const wire = overNet && !(p as { local?: true }).local && (!p.ends[0][0].includes("after 5ms") || [...DISCARDED, CLIENTS].some((x) => x === p)) && (script !== undefined || (p.name.endsWith("units") !== last.endsWith("units") ? (net = 1) : ++net) <= OVER_HTTP) ? SERVED : [];
    last = p.name;
    if (!wire.length) left.unserved++;
    /** the walks of `grouped`, by their number: those of the durable runtime, and of the one in memory given units, are the same */
    const each: string[] = [];
    for (const how of [...HERE, ...wire]) for (let w = 0; w < (script ? 1 : how === "memory" ? WALKS : how === "mixed0" || how === "mixed1" ? MIXED : isServed(how) ? 1 : DURABLE); w++) {
      const t1 = performance.now(), trail: string[] = [], http = isServed(how);
      let wrong: string | null, pair: Pair | undefined;
      stats.walks++;
      if (http) stats.http++;
      try { pair = isServed(how) ? await overHttp(code, gens, how, p) : inProcess(code, gens, how, p); wrong = await walk(pair, p, w + 977 * (stats.programs + 1), script, trail); } catch (e) { wrong = `threw ${(e as Error).stack}`; } finally { await pair?.close(); spent[how] = (spent[how] ?? 0) + performance.now() - t1; }
      const steps = trail.join("; ");
      if (how === "grouped") each[w] = steps;
      if (!wrong && (how === "durable" || how === "units") && steps !== each[w]) wrong = `a unit is not its messages one after the other: with those, ${each[w]}`;
      if (!wrong) continue;
      if (first) return `${p.name}, ${how}: ${wrong}`;
      failures++;
      if (failures <= 5 || one) console.log(`  FAIL ${p.name}, ${how}, walk ${w}: ${wrong}\n       ${trail.join("; ")}`);
      break;
    }
  }
  return null;
}
// (the process that `killed` starts, and kills)
if (process.env[CHILD]) { fs.rmSync(tmp, { recursive: true, force: true }); await child(JSON.parse(process.env[CHILD]!)); await new Promise(() => {}); }
try {
  const range = (n: number) => Array.from({ length: n }, (_x, k) => k + 1);
  if (MUTATE) for (const m of MUTATIONS) {
    const code = await codeOf(tmp, m.edits), why = m.slow ? await restarted(code, tmp) ?? await rallied(code, tmp) : m.net ? await play(code, true, [], true) : m.edits[0].file === "http.ts" ? await paused(code, tmp) ?? await noticed(code, tmp) : await play(code, true, range(SEEDS), false);
    if (!why) failures++;
    console.log(`  ${why ? "ok  " : "FAIL"} mutation '${m.name}': ${why?.slice(0, 260) ?? "every walk passes"}`);
  } else {
    const code = await codeOf(tmp, []);
    if (one && !program(one)) { failures++; console.log(`  FAIL seed ${one} makes no program: its contract has no message for the end that provides to send`); }
    await play(code, false, one ? [one] : range(SEEDS), true);
    const f15 = one ? null : await open15(code, tmp);
    if (f15) { failures++; console.log(`  FAIL L0-F15 (open): ${f15}`); }
    const pause = one ? null : await paused(code, tmp) ?? await noticed(code, tmp);
    if (pause) { failures++; console.log(`  FAIL ${pause}`); }
    const slow = one ? null : await restarted(code, tmp) ?? await killed(tmp) ?? await rallied(code, tmp);
    if (slow) { failures++; console.log(`  FAIL ${slow}`); }
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
if (MUTATE) { console.log(failures ? `\n${failures} FAILED` : "\nevery mutation fails a walk"); process.exit(failures ? 1 : 0); }
if (!one) {
  // (the numbers are of the usual seeds; of another number of them, half of its share is asked for)
  for (const [name, usual] of [["programs", SEEDS / 2], ["received", 1000], ["rejected", 300], ["refused", 20], ["timeouts", 350], ["late", 500], ["http", 20], ["units", 150], ["mixed", 15], ["gone", 20]] as const) {
    const least = many ? Math.floor(usual * Math.min(1, many / 90) / 2) : usual;
    if (stats[name] < least) { failures++; console.log(`  FAIL ${name}: ${stats[name]}, and at least ${least} are asked for`); }
  }
  console.log(`  left out: ${left.empty} seeds whose contract has no message for the end that provides to send, and, over HTTP, ${left.unserved} of ${stats.programs} programs`);
  for (const k of ["empty", "unserved"] as const) if (!many && left[k] > MOST[k]) { failures++; console.log(`  FAIL left out (${k}): ${left[k]}, and ${MOST[k]} are recorded`); }
  if (stats.deferred !== DEFERRED) { failures++; console.log(`  FAIL deferred: ${stats.deferred}, and ${DEFERRED} are recorded`); }
}
console.log(`${failures ? `\n${failures} FAILED` : "\nno message is lost between two services, and none waits for ever"}: ${Object.entries(stats).map(([k, v]) => `${k} ${v}`).join(", ")} (~${Math.round((performance.now() - t0) / 1000)} s: ${Object.entries(spent).map(([k, v]) => `${k} ${Math.round(v / 1000)}`).join(", ")})`);
process.exit(failures ? 1 : 0);
