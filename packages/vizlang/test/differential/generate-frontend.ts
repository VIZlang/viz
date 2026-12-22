// Random programs with request clauses, reads and senders (item 9) for the region-graph differential
// (run-timed.ts --frontend): a request/response port, plain, keyed or of a `per` component, with bounds up to 3 ms;
// requests answered at once, from a timer or from a backend, and now and then not at all, twice or late; requests
// refused by `max` or by the window of an instant; faults on the requests; enum and opaque senders; reads with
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
  const service = [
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
  const how = form === "only if" || chain || refusals ? "now" : form?.startsWith("respond") ? "timer" : made ? choose(["now", "now", "now", "timer", "timer", ...(backend ? ["backend", "backend"] : []), ...(form !== "goal" && some(0.3) ? ["bug"] : [])])
    : choose(["now", "now", "timer", "timer", "timer", ...(backend ? ["backend", "backend", "backend", "backend"] : []), "bug"]);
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
  return { service, component };
}
