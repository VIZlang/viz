// Random programs with request clauses, reads and senders (item 9) for the region-graph differential
// (run-timed.ts --frontend): a request/response port, plain, keyed or of a `per` component, with bounds up to 3 ms;
// requests answered at once, from a timer or from a backend, and now and then not at all, twice or late; requests
// refused by `max` or by the window of an instant; faults on the requests and on the way to a backend; enum and opaque senders; reads with
// parameters, some of which fail in some state; and properties over requests, replies, senders and reads.
//
// Four programs of five are made for one cell of the table of frontend-rules.ts: a form of property that reads a
// sender, on a kind of port, each in turn. One of ten is made for the refusals (a window, and a request lost and
// copied) on each kind of port in turn. The others are of any kind, with and without senders.
import { SENDER_FORMS } from "./frontend-rules.js";

/** mulberry32: a small deterministic generator */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** the seeds of the first programs made for a form of property, one on each kind of port (KINDS) */
export const madeFor = (form: (typeof SENDER_FORMS)[number]): number[] => [1, 2, 3, 4].map((x) => 5 * SENDER_FORMS.indexOf(form) + x);

export function generateFrontend(seed: number): { service: string; component: string } {
  const rnd = rng(seed * 11 + 5);
  const choose = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const some = (p: number) => rnd() < p;
  const refusals = seed % 10 === 0;
  const turn = refusals ? seed / 10 : seed % 5 === 0 ? null : Math.floor(seed / 5) * 4 + (seed % 5) - 1;
  const form = turn === null || refusals ? null : SENDER_FORMS[Math.floor(turn / 4) % SENDER_FORMS.length];
  const kind = turn === null ? choose(["plain", "plain", "keyed", "per"]) : ["plain", "plain", "keyed", "per"][turn % 4];
  const beside = turn !== null && turn % 4 === 1;
  const keyed = kind === "keyed", per = kind === "per";
  // the forms that compare the senders of two requests: a Get follows each Ask answered Yes, and nothing else does
  const chain = !!form?.endsWith(" =");
  // a request that ends the conversation, with a key: the conversation closes and may open again
  const made = turn !== null; // for a cell: small, and mostly right, so that the search reaches it
  const closes = kind !== "plain" && some(made && keyed ? 0.9 : 0.5);
  // most keyed programs are small: a large one passes the budget of both searches, and nothing is compared
  // of a keyed program the reference keeps every name of a key: each reply ending the conversation keeps it within reach
  const short = made && keyed && closes && (chain || some(0.7));
  const small = keyed && (made || some(0.8));
  const window = refusals || some(made ? 0.1 : 0.25);
  // two keyed conversations with opaque senders are past the budget: one form of the three has them
  const sender = refusals ? "none" : form !== null ? (chain && (keyed ? form === "precedes each within =" : some(0.5)) ? "opaque" : "enum") : choose(small ? ["none", "none", "enum", "enum"] : ["none", "none", "enum", "enum", "opaque"]);
  const backend = beside || (turn === null && !keyed && some(0.3));
  const within = keyed && made ? 1 : choose(small || made ? [1, 1, 2] : [1, 2, 3, 3]), lag = small || made ? 0 : choose([0, 0, 1]);
  const second = chain || (some(made ? 0.1 : 0.4) && !small);
  const by = () => (sender === "opaque" ? "any" : choose(["A", "B", "A or B", "any"]));
  const askBy = chain && keyed && sender === "enum" ? "A" : form !== null && sender === "enum" ? choose(["A or B", "any"]) : by();
  const k = keyed ? "[k]" : "";
  const each = keyed ? "for each k: " : "";
  const props: string[] = [];
  if (some(made ? 0.03 : 0.15)) props.push(`${each}at_most ${choose([1, 2])} cli${k}!Yes`);
  if (some(made ? 0.1 : 0.3)) props.push(`${each}cli${k}?Ask precedes cli${k}!${choose(["Yes", "No", "Busy"])}`);
  // an opaque sender reads too: the other forms name its requests only
  if (some(made ? 0.1 : 0.35) || (made && sender === "opaque")) props.push(`always last(cli@N(x): x) <= ${choose([1, 2, 2, 2])}`);
  if (!made && some(0.12)) props.push(choose(["after cli@N respond cli@N", "cli@N(x) precedes each cli@N(x)"]));
  const ask = `cli${k}?Ask`, yes = `cli${k}!Yes`, no = `cli${k}!No`;
  let goal = "";
  /** a property of each form that reads a sender */
  const about = (f: (typeof SENDER_FORMS)[number]): string => {
    const [x, y] = choose([["A", "B"], ["B", "A"]]), done = choose([yes, no]);
    // the component answers A with Yes and B with No, when it answers at once
    const own = some(0.75) ? (x === "A" ? yes : no) : done, late = form === f ? `cli${k}!Busy` : done;
    switch (f) {
      case "never": return some(0.3) ? `never cli@N from ${x}` : `${each}never ${ask} from ${x}`;
      case "at_most": return some(0.3) ? `at_most 1 cli@N from ${x}` : `${each}at_most 1 ${ask} from ${x}`;
      case "at_most within": return `${each}at_most 1 ${ask} from ${x} within 1ms`;
      case "precedes": return `${each}${ask} from ${x} precedes ${own}`;
      case "precedes each": return `${each}${ask} from ${x} precedes each ${own}`;
      case "precedes each within": return `${each}${ask} from ${x} precedes each ${own} within 1ms`;
      case "precedes each =": return `${each}${ask} from w precedes each cli${k}?Get from w`;
      case "precedes each within =": return `${each}${ask} from w precedes each cli${k}?Get from w within 1ms`;
      case "first precedes each": return `${each}first ${ask} from ${x} precedes each ${own}`;
      case "first precedes each =": return `${each}first ${ask} from w precedes each cli${k}?Get from w`;
      case "after never": return `${each}after ${ask} from ${x} never ${ask} from ${y}`;
      case "respond": return `${each}after ${ask} from ${x} respond ${late}`;
      case "respond within": return `${each}after ${ask} from ${x} respond ${late} within 1ms`;
      case "per at_most": return `${each}per ${ask} from ${x}: at_most 1 ${ask} from ${y}`;
      case "after until": return `${each}after ${ask} from ${x} until ${ask} from ${y}: never ${some(0.75) ? (x === "A" ? no : yes) : done}`;
      case "after for": return `${each}after ${ask} from ${x} for 1ms: never ${done}`;
      case "always": return `${each}always count(${ask} from ${x}) bound 2 <= ${choose([1, 2])}`;
      case "only if": return `${each}${done} only if ${ask} from ${x}`;
      case "goal": goal = `cli?Ask from ${x}`; return "";
    }
  };
  if (form === "only if") props.push(`${each}${yes} only if ${ask} from A`, `${each}${no} only if ${ask} from A`); // one holds, one does not
  else if (form !== null) props.push(about(form));
  if (sender === "enum" && !chain && some(form === null ? 0.5 : 0.35)) props.push(about(choose(SENDER_FORMS.filter((f) => !f.endsWith(" =")))));
  let service = [
    "type K = opaque",
    "type U = opaque",
    "type R = enum { A, B }",
    "type P = int[0..1]",
    "type M = int[0..2]",
    "contract C {",
    ...(kind === "plain" ? [] : ["  key k: K"]),
    `  message Ask${window ? `(at: time[0ms..${choose([0, 1, 2])}ms])` : ""}`,
    "  message Yes",
    "  message No",
    "  message Busy",
    ...(second ? ["  message Get", "  message Got"] : []),
    "  protocol {",
    "    initial I",
    "    I ? Ask -> W",
    `    W ! Yes -> ${chain ? "J" : closes ? "E" : "I"}`,
    `    W ! No -> ${short ? "E" : "I"}`,
    `    W ! Busy -> ${short ? "E" : "I"}`,
    ...(second ? [`    ${chain ? "J" : "I"} ? Get -> G`, `    G ! Got -> ${chain && closes ? "E" : "I"}`, "    G ! Busy -> I"] : []),
    "  }",
    `  request Ask -> Yes, No within ${within}ms else Busy`,
    ...(second ? ["  request Get -> Got within 1ms else Busy"] : []),
    "  read N: M",
    "  read Eq(a: P, b: P): bool",
    "}",
    ...(backend ? ["contract B {", "  key exchange", "  message Call", "  message Ok", "  protocol { initial I  I ? Call -> W  W ! Ok -> D }", "}"] : []),
    "service S {",
    `  provides cli: C${keyed ? ` max ${choose(small ? [1] : [1, 1, 2])}` : ""}${some(0.3) ? " serve within 1ms" : ""}${sender === "enum" ? " from R" : sender === "opaque" ? " from U" : ""}`,
    ...(backend ? ["  requires be: B"] : []),
    `  time { timer lag ${lag}ms }`,
    ...(sender === "none" ? [] : [`  allow { cli?Ask by ${askBy}  ${second ? `cli?Get by ${chain ? "any" : by()}  ` : ""}cli@N by ${made ? "any" : by()}  cli@Eq by ${by()} }`]),
    ...props.filter((p) => p).map((p, i) => `  property p${i}: ${p}`),
    ...(goal ? [`  goal g: reach ${goal}`] : []),
    ...(refusals ? ["  faults { loss 1 on cli  dup 1 on cli }"] : some(made ? (keyed ? 0.05 : 0.15) : small ? 0.2 : 0.35) ? [`  faults { ${choose(["loss 1 on cli", "dup 1 on cli", "dup 1 on cli"])} }`] : []),
    "}",
    "",
  ].join("\n");

  const reply = (m: string) => `send cli${keyed ? "[c]" : ""}!${m}`;
  const count = "if n < 2 { n = n + 1 }";
  // a timer has no conversation: on a keyed port the component keeps the key it owes
  const busyKey = keyed ? "if owes != none { send cli[owes]!Busy  owes = none }" : "if owes { owes = false  send cli!Busy }";
  const owe = keyed ? "owes = c" : "owes = true";
  // one program of three with a backend has a fault on the way to it, chosen by the seed, so that the choices above are
  // the same with it and without; and unless its form needs another way to reply, it replies when the backend answers
  const fault = backend && seed % 3 === 0 ? ["loss 1 on be", "dup 1 on be", "loss 1 on be  dup 1 on be"][Math.floor(seed / 3) % 3] : null;
  const drawnHow = form === "only if" || chain || refusals ? "now" : form?.startsWith("respond") ? "timer" : made ? choose(["now", "now", "now", "timer", "timer", ...(backend ? ["backend", "backend"] : []), ...(form !== "goal" && some(0.3) ? ["bug"] : [])])
    : choose(["now", "now", "timer", "timer", "timer", ...(backend ? ["backend", "backend", "backend", "backend"] : []), "bug"]);
  const how = fault && !(form === "only if" || chain || refusals || form?.startsWith("respond")) ? "backend" : drawnHow;
  const onAsk: string[] = made && keyed ? [] : [count]; // a count triples the states
  if (how === "now") onReply(onAsk);
  if (how === "timer") {
    const drawn = choose([0, 1, 1, 2]), d = form === "respond within" ? 2 : drawn; // past the bound of the property
    // one timer for all the conversations: a request that finds it armed is answered at once
    onAsk.push(keyed ? `if owes != none { ${reply("Busy")} } else { ${owe}  start t after ${d}ms }` : `${owe}  start t after ${d}ms`);
  }
  if (how === "backend") onAsk.push(`if calling { ${reply("Busy")} } else { ${owe}  calling = true  send be!Call  start t after ${choose([1, 2])}ms }`);
  if (how === "bug") onAsk.push(...choose([[], [reply("Yes"), reply("No")], [`if n == 1 { ${reply("Yes")} }`]]));
  function onReply(out: string[]) {
    if (sender === "enum") out.push(`if who == A { ${reply("Yes")} } else { ${reply("No")} }`);
    else if (chain && keyed) out.push(reply("Yes"));
    else if (sender === "opaque") out.push(`if seen == none or seen == who { seen = who  ${reply("Yes")} } else { ${reply("No")} }`);
    else out.push(reply(choose(["Yes", "No"])));
  }
  const usesTimer = how === "timer" || how === "backend";
  const component = [
    `component W for S${per ? " per id: K" : ""} {`,
    "  var n: M = 0",
    "  var zero: P = 0",
    ...(sender === "opaque" && !(chain && keyed) ? ["  var seen: U"] : []),
    ...(usesTimer ? [keyed ? "  var owes: K" : "  var owes: bool"] : []),
    ...(how === "backend" ? ["  var calling: bool"] : []),
    ...(usesTimer ? ["  timer t"] : []),
    `  read N = ${choose(small || made ? ["n"] : ["n", "n", "n", "n", "n", "n + 1", "2 - n"])}`,
    `  read Eq(a, b) = ${choose(made ? ["a == b", "a == b", "a + b > n"] : small ? ["a == b", "a + b > n", "(a == b) or (n < 2)", "(a == b) or (1 / (2 - n) >= 0)"] : ["a == b", "a == b", "(a == b) or (n < 2)", "(a != b) or (n > 0)", "a + b > n", "a + b > n", "(a == b) or (1 / (2 - n) >= 0)", "(a == b) or (1 / zero == 0)"])}`,
    `  on cli${keyed ? "[c]" : ""}?Ask${window ? "(at)" : ""}${sender === "none" ? "" : " from who"} { ${onAsk.join("  ")} }`,
    ...(second ? [`  on cli${keyed ? "[c]" : ""}?Get { ${reply(some(0.9) ? "Got" : "Busy")} }`] : []),
    ...(usesTimer ? [`  on t { ${busyKey} }`] : []),
    ...(backend ? [`  on be?Ok { ${how === "backend" ? "calling = false  if owes { owes = false  cancel t  send cli!Yes }" : ""} }`] : []),
    "}",
    "",
  ].join("\n");
  // one of three with a conversation that ends has fresh keys, chosen by the seed too (RR-K)
  if (closes && Math.floor(seed / 5) % 3 === 0) service = service.replace("  key k: K", "  key fresh k: K");
  return { service: !fault ? service : service.includes("  faults { ") ? service.replace("  faults { ", `  faults { ${fault}  `) : service.replace(/\}\n$/, `  faults { ${fault} }\n}\n`), component };
}

/** A program written by hand, with its verdict, and what the reference, which keeps every opaque name, needs to give it:
 *  the states of its search (without, 1,000), or too many (`alone`: the checker alone gives the verdict) */
export interface Program { what: string; service: string; component: string; verdict: string; states?: number; alone?: true }
/** `key`: the contract is keyed, and its keys fresh; `ask`, `yes`: the fields of the request and of its reply; `end`: the state after Yes; `arg`: the type of the
 *  read's parameter */
interface Parts { key?: true | "fresh"; arg?: string; ask?: string; yes?: string; end?: string; port?: string; backend?: string; items?: string; is?: string; per?: string; states?: number; alone?: true }
const programOf = (what: string, verdict: string, o: Parts, body: string): Program => ({
  what, verdict, ...(o.states ? { states: o.states } : {}), ...(o.alone ? { alone: true as const } : {}),
  service: `type K = opaque
type U = opaque
type R = enum { A, B }
type M = int[0..2]
contract C {
${o.key ? `  key${o.key === "fresh" ? " fresh" : ""} k: K\n` : ""}  message Ask${o.ask ?? ""}
  message Yes${o.yes ?? ""}
  message Busy
  protocol { initial I  I ? Ask -> W  W ! Yes -> ${o.end ?? "I"}  W ! Busy -> I }
  request Ask -> Yes within 1ms else Busy
  read N: M
  read Was: M
  read Is(u: ${o.arg ?? "U"}): bool
}
${o.backend ?? ""}service S {
  provides cli: C${o.port ?? ""}
${o.backend ? "  requires be: B\n" : ""}  time { timer lag 0ms }
${o.items ?? ""}}
`,
  component: `component W for S${o.per ?? ""} {
  var n: M = 0
  read N = n
  read Was = n
  read Is(u) = ${o.is ?? "u == u"}
${body}}
`,
});
const backend = (protocol: string, key = "", queue = 1) => `contract B {
${key}  message Call
${protocol.includes("More") ? "  message More\n" : ""}  message Ok
  queue ${queue}
  protocol { ${protocol} }
}
`;
const EXCHANGE = "  key exchange\n", SENDERS = "  allow { cli?Ask by any  cli@N by any  cli@Was by any  cli@Is by any }\n";
const YES = "  on cli?Ask { send cli!Yes }\n", OWED = "  property p: after cli?Ask respond cli!Yes\n", LATER = "  timer t\n  on cli?Ask { start t after 1ms }\n  on t { send cli!Busy }\n";
/** the same program with a second request port, `two` */
const twoPorts = ({ service, ...p }: Program): Program => ({ ...p, service: service.replace("service S {\n", "contract D {\n  key k: K\n  message Go\n  message Late\n  message Ok\n  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Late -> I }\n  request Go -> Ok within 1ms else Late\n}\nservice S {\n  provides two: D\n") });

/** The programs for the rules that no random program needs: run-timed.ts --frontend checks each, its verdict too */
export const PROGRAMS: Program[] = [
  programOf("a second send finds the queue of an exchange full", "queue_full", { backend: backend("initial I  I ? Call -> V  V ? More -> W  W ! Ok -> D", EXCHANGE) }, "  on cli?Ask { if n == 0 { n = 1  send be!Call  send be!More }  send cli!Yes }\n  on be?Ok { }\n"),
  programOf("a second send finds the queue of a plain backend full", "queue_full", { backend: backend("initial I  I ? Call -> V  V ? More -> W  W ! Ok -> I") }, "  on cli?Ask { if n == 0 { n = 1  send be!Call  send be!More }  send cli!Yes }\n  on be?Ok { }\n"),
  programOf("a plain backend asked again after it answered", "proved", { backend: backend("initial I  I ? Call -> W  W ! Ok -> I  I ? More -> W") }, "  on cli?Ask { if n == 0 { n = 1  send be!Call }  send cli!Yes }\n  on be?Ok { n = 0 }\n"),
  programOf("a send the exchange does not have", "send_outside_protocol", { backend: backend("initial I  I ? Call -> W  W ! Ok -> D  D ? More -> D2", EXCHANGE) }, "  on cli?Ask { send be!Call  send be!Call  send cli!Yes }\n  on be?Ok { }\n"),
  programOf("the backend's answer has no handler", "missing_handler", { backend: backend("initial I  I ? Call -> W  W ! Ok -> D", EXCHANGE) }, "  on cli?Ask { if n == 0 { n = 1  send be!Call }  send cli!Yes }\n"),
  programOf("a request has no handler", "missing_handler", {}, "  timer t\n  on t { }\n"),
  programOf("an answer with no bound is owed, and never comes", "obligation/p", { port: " from R", items: SENDERS + "  property q: after cli?Ask from B respond cli!Busy\n  property p: after cli?Ask from A respond cli!Yes\n" }, "  on cli?Ask from who { send cli!Busy }\n"),
  programOf("an answer with no bound is owed for a key, and never comes", "obligation/p", { key: true, port: " max 1", items: "  property p: for each k: after cli[k]?Ask respond cli[k]!Yes\n" }, "  on cli[c]?Ask { send cli[c]!Busy }\n"),
  programOf("an answer with no bound that a timer gives", "proved", { items: "  property p: after cli?Ask respond cli!Yes\n" }, "  timer t\n  on cli?Ask { start t after 1ms }\n  on t { send cli!Yes }\n"),
  programOf("an answer with no bound that the backend may give", "property/cli.Ask.answered", { backend: backend("initial I  I ? Call -> W  W ! Ok -> I"), items: "  property p: after cli?Ask respond cli!Yes\n" }, "  on cli?Ask { send be!Call }\n  on be?Ok { send cli!Yes }\n"),
  programOf("a request that is never answered", "deadlock", {}, "  on cli?Ask { }\n"),
  programOf("one key is never answered, and another may ask", "property/cli.Ask.answered", { states: 7_000, key: true, port: " max 2" }, "  on cli[c]?Ask { if n == 0 { n = 1 } else { send cli[c]!Yes } }\n"),
  programOf("a handler that fails after a send", "runtime_error", {}, "  on cli?Ask { send cli!Yes  n = n + 1 }\n"),
  programOf("a timer's handler that fails", "runtime_error", {}, "  timer t\n  on cli?Ask { start t after 1ms }\n  on t { n = n + 3 }\n"),
  programOf("a timer started again, stopped, and started by its own handler", "proved", {}, "  timer t\n  timer z\n  on cli?Ask { start z after 0ms  start t after 2ms  start t after 0ms  cancel z }\n  on t { if n == 0 { n = 1  start t after 1ms } else { n = 0  send cli!Yes } }\n  on z { n = 2 }\n"),
  programOf("a read that fails on a sender not met", "runtime_error", { port: " from U", items: SENDERS, is: "u == seen or 1 / (1 - n) == 1" }, "  var seen: U\n  on cli?Ask from who { seen = who  n = 1  send cli!Yes }\n"),
  programOf("the values of a read, bound twice", "property/p", { items: "  property p: cli@N(x) precedes each cli@N(x)\n" }, "  on cli?Ask { send cli!Yes }\n"),
  programOf("another value than the one bound", "property/p", { port: " from U", items: SENDERS + "  property p: cli@Was(x) from w precedes each cli@N(x) from w\n" }, "  on cli?Ask from who { if n < 2 { n = n + 1 }  send cli!Yes }\n"),
  programOf("requests lost without end, and one copied", "proved", { items: "  faults { loss any on cli  dup 1 on cli }\n" }, "  on cli?Ask { send cli!Yes }\n"),
  programOf("a backend's answer with an instant, copied", "proved", { states: 3_000, backend: backend("initial I  I ? Call -> W  W ! Ok -> I", "", 2).replace("message Ok", "message Ok(at: time[0ms..1ms])"), items: "  faults { dup 1 on be }\n" }, "  on cli?Ask { if n == 0 { n = 1  send be!Call }  send cli!Yes }\n  on be?Ok(at) { n = 0 }\n"),
  // the two sides of a backend: its queues, its messages not taken, and a conversation that begins again
  programOf("a plain backend that answers twice", "proved", { backend: backend("initial I  I ? Call -> W  W ! Ok -> V  V ! More -> I") }, "  on cli?Ask { if n == 0 { n = 1  send be!Call }  send cli!Yes }\n  on be?Ok { }\n  on be?More { n = 0 }\n"),
  programOf("an exchange whose backend answers twice", "proved", { backend: backend("initial I  I ? Call -> W  W ! Ok -> V  V ! More -> D", EXCHANGE) }, "  on cli?Ask { if n == 0 { n = 1  send be!Call }  send cli!Yes }\n  on be?Ok { }\n  on be?More { n = 0 }\n"),
  programOf("a plain backend answers what is called back", "proved", { backend: backend("initial I  I ? Call -> W  W ! Ok -> D  W ? More -> E", "", 2) }, "  timer t\n  on cli?Ask { if n == 0 { n = 1  send be!Call  start t after 1ms }  send cli!Yes }\n  on be?Ok { cancel t }\n  on t { send be!More }\n"),
  programOf("an exchange ended by the component, and begun again", "proved", { backend: backend("initial I  I ? Call -> W  W ? More -> D  W ! Ok -> D", EXCHANGE, 4) }, "  on cli?Ask { if n < 2 { n = n + 1  send be!Call  send be!More }  send cli!Yes }\n  on be?Ok { }\n"),
  programOf("an exchange begun again finds its queue full", "queue_full", { backend: backend("initial I  I ? Call -> W  W ? More -> D  W ! Ok -> D", EXCHANGE, 4) }, "  on cli?Ask { if n < 2 { n = n + 1  send be!Call  send be!More } else { send be!Call }  send cli!Yes }\n  on be?Ok { }\n"),
  // obligation and deadlock: what may still happen, on each kind of port
  programOf("an answer with no bound that an exchange may give", "property/cli.Ask.answered", { backend: backend("initial I  I ? Call -> W  W ! Ok -> D", EXCHANGE), items: OWED }, "  on cli?Ask { send be!Call }\n  on be?Ok { send cli!Yes }\n"),
  programOf("an answer owed beside an exchange not begun", "obligation/p", { backend: backend("initial I  I ? Call -> W  W ! Ok -> D", EXCHANGE), items: OWED }, "  on cli?Ask { if n == 1 { send be!Call }  send cli!Busy }\n  on be?Ok { }\n"),
  programOf("an answer owed beside an exchange that waits", "obligation/p", { backend: backend("initial I  I ? Call -> V  V ? More -> W  W ! Ok -> D", EXCHANGE), items: OWED }, "  on cli?Ask { if n == 0 { n = 1  send be!Call }  send cli!Busy }\n  on be?Ok { }\n"),
  programOf("a key answered otherwise while another asks", "obligation/p", { states: 3_000, key: true, port: " max 2", items: "  property p: for each k: after cli[k]?Ask respond cli[k]!Yes\n" }, "  on cli[c]?Ask { send cli[c]!Busy }\n"),
  programOf("a request of an instance that is never answered", "deadlock", { key: true, per: " per id: K" }, "  on cli?Ask { }\n"),
  programOf("a conversation that ends, on a plain port", "proved", { end: "E" }, YES),
  // copies
  programOf("a request copied twice", "proved", { items: "  faults { dup 2 on cli }\n" }, LATER),
  programOf("a request of a key copied twice", "proved", { states: 10_000, key: true, end: "E", port: " max 1", items: "  faults { dup 2 on cli }\n" }, "  on cli[c]?Ask { send cli[c]!Yes }\n"),
  programOf("an opening refused beyond max, and copied", "proved", { states: 8_000, key: true, port: " max 1", items: "  faults { dup 1 on cli }\n" }, "  on cli[c]?Ask { send cli[c]!Yes }\n"),
  // fresh keys: what a key opens once its conversation closed, beside the same program without 'fresh'
  programOf("each key asks once, with fresh keys", "proved", { states: 8_000, key: "fresh", end: "E", port: " max 1", items: "  property p: for each k: at_most 1 cli[k]?Ask\n" }, "  on cli[c]?Ask { send cli[c]!Yes }\n"),
  programOf("a key asks twice, without them", "property/p", { states: 8_000, key: true, end: "E", port: " max 1", items: "  property p: for each k: at_most 1 cli[k]?Ask\n" }, "  on cli[c]?Ask { send cli[c]!Yes }\n"),
  programOf("the last key never asks again", "proved", { states: 8_000, key: "fresh", end: "E", port: " max 1", items: "  property p: never cli!Busy\n" }, "  var was: K\n  on cli[c]?Ask { if was == c { send cli[c]!Busy } else { was = c  send cli[c]!Yes } }\n"),
  programOf("an instance with one conversation in its life", "proved", { key: "fresh", per: " per id: K", end: "E", items: "  property p: at_most 1 cli!Yes\n" }, YES),
  twoPorts(
    programOf("an instance whose conversation is over, and an answer owed on another port", "deadlock", { key: "fresh", per: " per id: K", end: "E" }, "  on cli?Ask { n = 1  send cli!Yes }\n  on two?Go { if n == 0 { send two!Ok } }\n")),
  twoPorts(programOf("an answer owed on another port, before an instance has its one conversation", "property/p", { key: "fresh", per: " per id: K", end: "E", items: "  property p: never cli?Ask\n" }, "  on cli?Ask { n = 1  send cli!Yes }\n  on two?Go { if n == 1 { send two!Ok } }\n")),
  programOf("a copy of the request of a used key", "proved", { states: 10_000, key: "fresh", end: "E", port: " max 1", items: "  faults { dup 1 on cli }\n" }, "  on cli[c]?Ask { send cli[c]!Yes }\n"),
  programOf("a copy of the one request of an instance", "proved", { key: "fresh", per: " per id: K", end: "E", items: "  property p: at_most 1 cli?Ask\n  faults { dup 1 on cli }\n" }, YES),
  // the forms of a property, and what they bind
  programOf("an answer that asks again", "property/p", { items: "  property p: after cli@N respond cli@N within 1ms\n" }, YES),
  programOf("three requests in the time of two", "property/p", { items: "  property p: at_most 2 cli?Ask within 1ms\n" }, YES),
  programOf("a sum of what was read", "property/p", { items: "  property p: always sum(cli@N(x): x) bound 2 <= 2\n" }, "  on cli?Ask { if n < 2 { n = n + 1 }  send cli!Yes }\n"),
  programOf("the first value read", "property/p", { items: "  property p: always first(cli@N(x): x) <= 1\n" }, "  on cli?Ask { if n < 2 { n = n + 1 }  send cli!Yes }\n"),
  programOf("a reply with the value of its request", "property/p", { ask: "(v: M)", yes: "(v: M)", port: " from R", items: "  allow { cli?Ask by B  cli@N by any  cli@Was by any  cli@Is by any }\n  property p: cli!Yes(x) only if cli?Ask(x)\n" }, "  on cli?Ask(v) { if v == 2 { send cli!Yes(1) } else { send cli!Yes(v) } }\n"),
  programOf("a reply only once asked, for each key", "proved", { states: 2_000, key: true, end: "E", port: " max 1", items: "  property p: for each k: cli[k]!Yes only if cli[k]?Ask\n" }, "  on cli[c]?Ask { send cli[c]!Yes }\n"),
  programOf("a read of an identity is counted", "property/p", { items: "  property p: at_most 1 cli@Is\n" }, YES),
  programOf("a request that names another key", "property/p", { alone: true, key: true, ask: "(o: K)", end: "E", port: " max 1", items: "  property p: for each k: never cli[k]!Yes\n" }, "  on cli[c]?Ask(o) { send cli[c]!Yes }\n"),
  programOf("a count beyond its bound", "property/p", { items: "  property p: always count(cli?Ask) bound 1 <= 2\n" }, YES),
  programOf("an amount before its first value", "proved", { items: "  property p: always first(cli@N(x): x) == 0\n" }, YES),
  programOf("a value that the reply does not repeat", "property/p", { ask: "(v: M)", yes: "(v: M)", items: "  property p: after cli?Ask(x) respond cli!Yes(x) within 1ms\n" }, "  on cli?Ask(v) { send cli!Yes(1) }\n"),
  programOf("a value of the second read, owed an answer", "property/p", { items: "  property p: after cli@Is(x) respond cli!Yes within 1ms\n" }, YES),
  programOf("requests one ms apart", "proved", { items: "  property p: at_most 2 cli?Ask within 1ms\n" }, LATER),
  programOf("reads counted for a time", "property/p", { items: "  property p: after cli?Ask for 1ms: at_most 1 cli@N\n" }, YES),
  programOf("requests counted for a time", "proved", { items: "  property p: after cli!Busy for 1ms: at_most 2 cli?Ask\n" }, LATER),
  programOf("requests counted until a reply", "proved", { items: "  property p: after cli?Ask until cli!Busy: at_most 1 cli?Ask\n" }, LATER),
  programOf("a reply for the key asked before", "property/cli.Ask.answered", { alone: true, key: true, end: "E", port: " max 2", items: "  property p: for each k: cli[k]!Yes only if cli[k]?Ask\n" }, "  var was: K\n  on cli[c]?Ask { if was == none { was = c } else { if was != c { send cli[was]!Yes } } }\n"),
  programOf("a read that names a key", "property/q", { key: true, arg: "K", end: "E", port: " max 1", items: "  property q: never cli@Is\n  property p: for each k: never cli[k]!Busy\n" }, "  on cli[c]?Ask { send cli[c]!Yes }\n"),
  programOf("a message of the same name on two ports", "proved", { backend: "contract B {\n  message Busy\n  protocol { initial I  I ? Busy -> I }\n}\n", items: "  property p: never cli!Busy\n" }, "  on cli?Ask { if n == 0 { n = 1  send be!Busy }  send cli!Yes }\n"),
  programOf("a first value that is not the one asked", "property/p", { items: "  property p: always first(cli@N(x): x) == 0\n" }, "  on cli?Ask { if n < 2 { n = n + 1 }  send cli!Yes }\n"),
  programOf("an instance asked about another key", "proved", { key: true, per: " per id: K", ask: "(o: K)" }, "  on cli?Ask(o) { send cli!Yes }\n"),
  (({ service, ...p }) => ({ ...p, service: service.replaceAll("Busy", "Refused") }))(programOf("a message named as the refusal of an opening", "proved", { key: true, port: " max 1", items: "  property p: never cli!Busy\n" }, "  on cli[c]?Ask { send cli[c]!Yes }\n")),
  programOf("a backend that names a key", "property/cli.Ask.answered", { alone: true, key: true, end: "E", port: " max 1", backend: "contract B {\n  message Call\n  message Ok(o: K)\n  protocol { initial I  I ? Call -> W  W ! Ok -> D }\n}\n", items: "  property p: for each k: never cli[k]!Busy\n  property q: never be?Ok\n" }, "  on cli[c]?Ask { if n == 0 { n = 1  send be!Call } else { send cli[c]!Yes } }\n  on be?Ok(o) { }\n"),
  programOf("an exchange that the backend opens", "proved", { backend: backend("initial I  I ! Ok -> V  V ? Call -> D", EXCHANGE) }, YES + "  on be?Ok { send be!Call }\n"),
  programOf("an opening refused that a property forbids", "property/p", { key: true, port: " max 1", items: "  property p: never cli~Refused\n" }, "  on cli[c]?Ask { send cli[c]!Yes }\n"),
  programOf("a request too many, of another key", "property/p", { states: 2_000, key: true, port: " max 2", items: "  property p: at_most 1 cli?Ask\n" }, "  on cli[c]?Ask { send cli[c]!Yes }\n"),
  // a field that an event leaves out ('_') is not bound, and not compared
  programOf("a reply for one field of its request", "proved", { ask: "(o: R, q: R)", yes: "(o: R, q: R)", items: "  property p: cli?Ask(_, q) precedes each cli!Yes(_, q)\n" }, "  on cli?Ask(o, q) { send cli!Yes(A, q) }\n"),
  programOf("a reply only once asked, for one field of the request", "proved", { ask: "(o: R, q: R)", yes: "(o: R, q: R)", items: "  property p: cli!Yes(_, q) only if cli?Ask(_, q)\n" }, "  on cli?Ask(o, q) { send cli!Yes(A, q) }\n"),
  // the identity of a request that was lost is the client's yet: no other request, and no message of the backend, has it
  // (a read that no property allows is the verdict, at once: the rules are held past it)
  programOf("a request lost of each of two keys", "property/p", { key: true, port: " max 2", items: "  property p: never cli@Was\n  faults { loss 2 on cli }\n" }, "  on cli[c]?Ask { send cli[c]!Yes }\n"),
  programOf("a request lost on each of two ports", "proved", { backend: backend("initial I  I ? Call -> W  W ! Ok -> D") + "contract D {\n  message Ask\n  message Yes\n  message Busy\n  protocol { initial I  I ? Ask -> W  W ! Yes -> I  W ! Busy -> I }\n  request Ask -> Yes within 1ms else Busy\n}\n", items: "  provides two: D\n  faults { loss any on cli, two }\n" }, "  on cli?Ask { send cli!Yes }\n  on two?Ask { send two!Yes }\n  on be?Ok { }\n"),
  programOf("a call copied after a request was lost", "proved", { backend: backend("initial I  I ? Call -> W  W ! Ok -> D"), items: "  faults { loss 1 on cli  dup 1 on be }\n" }, "  on cli?Ask { if n == 1 { send be!Call }  if n < 2 { n = n + 1 }  send cli!Yes }\n  on be?Ok { }\n"),
  programOf("a call copied after a request of a key was lost", "property/p", { key: true, port: " max 1", backend: backend("initial I  I ? Call -> W  W ! Ok -> D"), items: "  property p: never cli@Was\n  faults { loss 1 on cli  dup 1 on be }\n" }, "  on cli[c]?Ask { if n == 1 { send be!Call }  if n < 2 { n = n + 1 }  send cli[c]!Yes }\n  on be?Ok { }\n"),
  // faults on the way to a backend and back: an answer or a call lost, copied, and a copy whose message was lost
  ...(["", EXCHANGE]).flatMap((key) => {
    const what = key ? "an exchange" : "a plain backend", end = key ? "D" : "I";
    const once = "  timer t\n  on cli?Ask { if n == 0 { n = 1  send be!Call  start t after 1ms }  send cli!Yes }\n  on be?Ok { cancel t }\n  on t { }\n";
    return [
      programOf(`${what}: one message lost, and one copied`, "proved", { backend: backend(`initial I  I ? Call -> W  W ! Ok -> ${end}`, key), items: "  faults { loss 1 on be  dup 1 on be }\n" }, once),
      programOf(`${what}: a message copied twice, and the message lost`, "proved", { states: 2_000, backend: backend(`initial I  I ? Call -> W  W ! Ok -> ${end}`, key), items: "  faults { loss 1 on be  dup 2 on be }\n" }, once),
      programOf(`${what}: an idempotent call copied`, "proved", { backend: backend(`initial I  I ? Call -> W  W ! Ok -> ${end}`, `${key}  idempotent Call\n`), items: "  faults { dup 1 on be }\n" }, once),
      programOf(`${what}: an answer lost, and an answer owed`, "obligation/p", { backend: backend(`initial I  I ? Call -> W  W ! Ok -> ${end}`, key), items: "  faults { loss 1 on be }\n" + OWED }, "  on cli?Ask { if n == 0 { n = 1  send be!Call }  send cli!Busy }\n  on be?Ok { }\n"),
      programOf(`${what}: a call lost, on which a reply waits`, "property/cli.Ask.answered", { backend: backend(`initial I  I ? Call -> W  W ! Ok -> ${end}`, key), items: "  faults { loss 1 on be }\n" }, "  on cli?Ask { send be!Call }\n  on be?Ok { send cli!Yes }\n"),
      programOf(`${what}: a call lost, and nothing more to do`, "proved", { end: "E", backend: backend(`initial I  I ? Call -> W  W ! Ok -> ${end}`, key), items: "  faults { loss 1 on be }\n" }, "  on cli?Ask { send be!Call  send cli!Yes }\n  on be?Ok { }\n"),
    ];
  }),
];

/** The counterexamples of `key fresh` (item9-proof.md, 6.12): small programs, each with a violation that comes after
 *  conversations closed whose keys the search forgot, and that needs a new value then: a key that the client opens with,
 *  or one that `new` makes, in a handler or in a timer, of the key's type or of another (a lease), which a later client
 *  gives back in a message or as its key. One or two ports with fresh keys, or a `per` component; some with a pure
 *  external asked about a value that is dropped, whose answer `viz run` keeps. */
export function generateForgotten(seed: number): Program {
  const rnd = rng(seed * 7919 + 13), of = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
  const form = of(["one port", "two ports", "per"]), per = form === "per", lease = of(["K", "L"]);
  // (a `per` component holds its key for ever, so only a value that was asked about is forgotten there)
  const drawn = of(["", "dropped", "asked"]), pure = per ? drawn || "dropped" : drawn, late = pure === "dropped" || of([false, true]);
  const asKey = lease === "K" && !per && pure !== "asked" && of([false, true]);
  const back = "cli", other = form === "one port" ? "cli" : "web";
  const property = of(["never cli!Busy", "at_most 0 cli!Busy", ...(per ? [] : ["for each j: never cli[j]!Busy"])]);
  // the keys of the second port have a type of their own, or the first's: with one of their own the program is smaller
  const own = form === "two ports" && of([false, true]);
  const at = (p: string) => (per ? p : `${p}[c]`), ask = "tok = new  if ok(tok) { seen = true }  tok = none";
  // a value that is asked about and dropped before the client brings its own, which is then not it. On one port, and in a
  // `per` component, the client brings two in the conversation of the question, whose reply comes after it: the state holds
  // one value then, the key, so one of the two is new. With a second port, which has the question, a conversation of the
  // first goes on only once the value was asked about, and the client then brings one that is no key of the two
  if (pure === "asked") {
    const two = form === "two ports", asks = two ? "web" : "cli", of2 = two ? "K" : lease;
    const put = `${ask}  send ${per ? asks : `${asks}[${late || two ? "who" : "c"}]`}!Yes`, who = !per && (late || two);
    const shop = (name: string, use: string, no = false) => `contract ${name} {
  key fresh k: K
  message Open
${use ? `  message ${use}\n` : ""}${no ? "  message No\n" : ""}  message Yes
  message Busy
  protocol { initial I  I ? Open -> W  W ! Yes -> ${use ? "J" : "E"}  ${no ? "W ! No -> E  " : ""}W ! Busy -> E  ${use ? `J ? Use -> U  U ! Yes -> E  U ! Busy -> E ` : ""}}
  request Open -> Yes${no ? ", No" : ""} within 1ms else Busy
${use ? "  request Use -> Yes within 1ms else Busy\n" : ""}}
`;
    return {
      what: [form, late ? "a timer" : "a handler", of2 === "K" ? "a key" : "a lease", pure].join(", "), verdict: "property p", service: `type K = opaque
type L = opaque
${two ? shop("C", "Use(l: K)", true) + shop("D", "") : shop("C", `Use(l: ${lease}, m: ${lease})`)}service S {
  provides cli: C${per ? "" : " max 1"}
${two ? "  provides web: D max 1\n" : ""}  external pure ok(l: ${of2}): bool
  property p: ${property}
  time { timer lag 0ms }
}
`, component: `component X for S${per ? " per id: K" : ""} {
  var seen: bool = false
  var tok: ${of2}
${who ? "  var who: K\n" : ""}${late ? "  timer t\n" : ""}  on ${at(asks)}?Open { ${who ? "who = c  " : ""}${late ? "start t after 1ms" : put} }
${two ? "  on cli[c]?Open { if seen { send cli[c]!Yes } else { send cli[c]!No } }\n" : ""}  on ${at("cli")}?Use(${two ? "l" : "l, m"}) { if ${two ? "l == c or l == who or ok(l)" : "not seen or l == m or ok(l) or ok(m)"} { send ${at("cli")}!Yes } else { send ${at("cli")}!Busy } }
${late ? `  on t { ${put} }\n` : ""}}
`,
    };
  }
  const contract = (name: string, open: boolean, use: boolean) => `contract ${name} {
  key fresh k: K
${open ? "  message Open\n" : ""}${use ? `  message Use(l: ${lease})\n` : ""}  message Yes
  message Busy
  protocol { initial I ${open ? " I ? Open -> W  W ! Yes -> E  W ! Busy -> E " : ""}${use ? " I ? Use -> U  U ! Yes -> E  U ! Busy -> E " : ""}}
${open ? "  request Open -> Yes within 1ms else Busy\n" : ""}${use ? "  request Use -> Yes within 1ms else Busy\n" : ""}}
`;
  const service = `type K = opaque
type L = opaque
${own ? "type J = opaque\n" : ""}${form === "one port" ? contract("C", true, true) : contract("C", false, true) + contract("D", true, false).replace("k: K", own ? "k: J" : "k: K")}service S {
  provides cli: C${per ? "" : " max 1"}
${form === "one port" ? "" : `  provides web: D${per ? "" : " max 1"}\n`}${pure ? `  external pure ok(l: ${lease}): bool\n` : ""}  property p: ${property}
  time { timer lag 0ms }
}
`;
  // the value is made once another was forgotten: by a timer that the first opening starts, or by the second opening; in
  // a `per` component, which has one, by the first. One that a pure external was asked about at the first is dropped
  const make = late ? "start t after 1ms" : "tok = new", once = late || per, told = `${asKey ? "c" : "l"} != tok`;
  const first = [pure === "dropped" ? ask : "", once ? make : ""].filter(Boolean).join("  ");
  const component = `component X for S${per ? " per id: K" : ""} {
  var n: bool = false
  var seen: bool = false
  var tok: ${lease}
${once ? "" : "  var made: bool = false\n"}${late ? "  timer t\n" : ""}  on ${at(other)}?Open { if not n { n = true  ${first} }${once ? "" : ` else { if not made { made = true  ${make} } }`}  send ${at(other)}!Yes }
  on ${at(back)}?Use(l) { if ${told} { send ${at(back)}!Yes } else { send ${at(back)}!Busy } }
${late ? `  on t { tok = new }\n` : ""}}
`;
  return { what: [form, late ? "a timer" : "a handler", lease === "K" ? asKey ? "its key" : "a key" : "a lease", pure || "no external", ...(own ? ["two key types"] : [])].join(", "), verdict: "property p", service, component };
}
