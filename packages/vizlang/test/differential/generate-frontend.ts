// Random programs with request clauses, reads and senders (item 9) for the region-graph differential
// (run-timed.ts --frontend): a request/response port, plain, keyed or of a `per` component, with bounds up to 3 ms;
// requests answered at once, from a timer or from a backend, and now and then not at all, twice or late; requests
// refused by `max` or by the window of an instant; faults on the requests; enum and opaque senders; reads with
// parameters, some of which fail in some state; and properties over requests, replies, senders and reads.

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

export function generateFrontend(seed: number): { service: string; component: string } {
  const rnd = rng(seed * 11 + 5);
  const choose = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const some = (p: number) => rnd() < p;
  const kind = choose(["plain", "plain", "keyed", "per"]);
  const keyed = kind === "keyed", per = kind === "per";
  // a request that ends the conversation, with a key: the conversation closes and may open again
  const closes = kind !== "plain" && some(0.5);
  // most keyed programs are small: a large one passes the budget of both searches, and nothing is compared
  const small = keyed && some(0.8);
  const window = some(0.25) && !small;
  const sender = choose(small ? ["none", "none", "enum", "enum"] : ["none", "none", "enum", "enum", "opaque"]);
  const backend = !keyed && some(0.3);
  const within = choose(small ? [1, 1, 2] : [1, 2, 3, 3]), lag = small ? 0 : choose([0, 0, 1]);
  const second = some(0.4) && !small;
  const by = () => (sender === "opaque" ? "any" : choose(["A", "B", "A or B", "any"]));
  const askBy = by();
  const k = keyed ? "[k]" : "";
  const each = keyed ? "for each k: " : "";
  const props: string[] = [];
  if (some(0.15)) props.push(`${each}at_most ${choose([1, 2])} cli${k}!Yes`);
  if (some(0.3)) props.push(`${each}cli${k}?Ask precedes cli${k}!${choose(["Yes", "No", "Busy"])}`);
  if (some(0.35)) props.push(`always last(cli@N(x): x) <= ${choose([1, 2, 2, 2])}`);
  if (some(0.04)) props.push(choose(["after cli@N respond cli@N", "cli@N(x) precedes each cli@N(x)"]));
  if (sender === "enum" && some(0.4)) props.push(choose(["never cli?Ask from B", `${each}cli${k}?Ask from A precedes cli${k}!Yes`, "at_most 1 cli@N from A"]));
  if (sender === "opaque" && !keyed && some(0.4)) props.push(choose(["first cli?Ask from w precedes each cli?Ask from w", "cli?Ask from w precedes each cli@N from w"]));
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
    `    W ! Yes -> ${closes ? "E" : "I"}`,
    "    W ! No -> I",
    "    W ! Busy -> I",
    ...(second ? ["    I ? Get -> G", "    G ! Got -> I", "    G ! Busy -> I"] : []),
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
    ...(sender === "none" ? [] : [`  allow { cli?Ask by ${askBy}  ${second ? `cli?Get by ${by()}  ` : ""}cli@N by ${by()}  cli@Eq by ${by()} }`]),
    ...props.map((p, i) => `  property p${i}: ${p}`),
    ...(some(small ? 0.2 : 0.35) ? [`  faults { ${choose(["loss 1 on cli", "dup 1 on cli", "dup 1 on cli"])} }`] : []),
    "}",
    "",
  ].join("\n");

  const reply = (m: string) => `send cli${keyed ? "[c]" : ""}!${m}`;
  const count = "if n < 2 { n = n + 1 }";
  // a timer has no conversation: on a keyed port the component keeps the key it owes
  const busyKey = keyed ? "if owes != none { send cli[owes]!Busy  owes = none }" : "if owes { owes = false  send cli!Busy }";
  const owe = keyed ? "owes = c" : "owes = true";
  const how = choose(["now", "now", "timer", "timer", "timer", ...(backend ? ["backend", "backend", "backend", "backend"] : []), "bug"]);
  const onAsk: string[] = [count];
  if (how === "now") onReply(onAsk);
  if (how === "timer") {
    const d = choose([0, 1, 1, 2]);
    // one timer for all the conversations: a request that finds it armed is answered at once
    onAsk.push(keyed ? `if owes != none { ${reply("Busy")} } else { ${owe}  start t after ${d}ms }` : `${owe}  start t after ${d}ms`);
  }
  if (how === "backend") onAsk.push(`if calling { ${reply("Busy")} } else { ${owe}  calling = true  send be!Call  start t after ${choose([1, 2])}ms }`);
  if (how === "bug") onAsk.push(...choose([[], [reply("Yes"), reply("No")], [`if n == 1 { ${reply("Yes")} }`]]));
  function onReply(out: string[]) {
    if (sender === "enum") out.push(`if who == A { ${reply("Yes")} } else { ${reply("No")} }`);
    else if (sender === "opaque") out.push(`if seen == none or seen == who { seen = who  ${reply("Yes")} } else { ${reply("No")} }`);
    else out.push(reply(choose(["Yes", "No"])));
  }
  const usesTimer = how === "timer" || how === "backend";
  const component = [
    `component W for S${per ? " per id: K" : ""} {`,
    "  var n: M = 0",
    "  var zero: P = 0",
    ...(sender === "opaque" ? ["  var seen: U"] : []),
    ...(usesTimer ? [keyed ? "  var owes: K" : "  var owes: bool"] : []),
    ...(how === "backend" ? ["  var calling: bool"] : []),
    ...(usesTimer ? ["  timer t"] : []),
    `  read N = ${choose(small ? ["n"] : ["n", "n", "n", "n", "n", "n + 1", "2 - n"])}`,
    `  read Eq(a, b) = ${choose(small ? ["a == b", "a + b > n", "(a == b) or (n < 2)", "(a == b) or (1 / (2 - n) >= 0)"] : ["a == b", "a == b", "(a == b) or (n < 2)", "(a != b) or (n > 0)", "a + b > n", "a + b > n", "(a == b) or (1 / (2 - n) >= 0)", "(a == b) or (1 / zero == 0)"])}`,
    `  on cli${keyed ? "[c]" : ""}?Ask${window ? "(at)" : ""}${sender === "none" ? "" : " from who"} { ${onAsk.join("  ")} }`,
    ...(second ? [`  on cli${keyed ? "[c]" : ""}?Get { ${reply(some(0.9) ? "Got" : "Busy")} }`] : []),
    ...(usesTimer ? [`  on t { ${busyKey} }`] : []),
    ...(backend ? [`  on be?Ok { ${how === "backend" ? "calling = false  if owes { owes = false  cancel t  send cli!Yes }" : ""} }`] : []),
    "}",
    "",
  ].join("\n");
  return { service, component };
}
