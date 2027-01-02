// Generator of small random programs that compare a `new` with what the handler holds (run-new.ts): the fields, the sender and the key of
// the message, kept in a variable or a set or dropped, before the `new` or after it. The message comes
//   - on a port that the component requires (plain, keyed or a `key exchange`), where nothing else keeps its values, sometimes with a copy
//     or an order changed, and on a keyed one sometimes with a timeout, which closes the conversation whose key the handler has; or
//   - on a port that it provides, whose client may have sent its next message already.
// The other generators make no such program: theirs give `new` to a variable, and compare it with the key of a later answer.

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

export type NewShape = "plain" | "keyed" | "exchange" | "provides";
export interface GeneratedNew { seed: number; shape: NewShape; timed: boolean; service: string; component: string }

export function generateNew(seed: number): GeneratedNew {
  const rnd = rng(seed), chance = (p: number) => rnd() < p, pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const shape = pick(["plain", "plain", "keyed", "keyed", "exchange", "provides", "provides"] as const), up = shape !== "provides";
  // (once: the handler does it the first time only, so that no later message, which finds another state, makes up for what the first one misses)
  const two = chance(0.3), once = chance(0.4), sender = !up && chance(0.3), timed = shape === "keyed" && chance(0.4), set = chance(0.3);
  const fields = two ? "v: T, w: T" : "v: T", params = two ? "(v, w)" : "(v)";
  // what the handler holds, and where a value goes
  const held = ["v", ...(two ? ["w"] : []), ...(sender ? ["who"] : []), ...(shape === "keyed" ? ["k"] : [])];
  const keep = (): string => pick([() => `old = ${pick([...held, "mine", "none"])}`, () => `old = ${pick(held)}`, ...(set ? [() => `if size(s) < 2 { add ${pick(held)} to s }`, () => `remove ${pick(held)} from s`] : [])])();
  const test = (of: readonly string[]): string => pick([() => `mine ${pick(["==", "!="])} ${pick([...of, "old"])}`, () => `mine ${pick(["==", "!="])} ${pick(of)}`, () => `old ${pick(["==", "!="])} ${pick(["mine", ...of])}`,
    ...(set ? [() => pick(["mine in s", "not (mine in s)"])] : [])])();
  const answer = (of: readonly string[]): string => pick(["send cli!Ok", "send cli!Ok", "send cli!Bad", `send cli!R(${pick([...of, "mine"])})`]);
  /** a handler that makes one or two values beside what it holds, and compares */
  const body = (of: readonly string[], say: () => string): string => {
    const out = chance(0.5) ? [keep()] : [];
    out.push("mine = new");
    if (chance(0.3)) out.push(chance(0.5) ? "old = mine  mine = new" : keep());
    out.push(`if ${test(of)} { ${say()} } else { ${say()} }`);
    if (chance(0.3)) out.push(pick(["mine = new", "old = none"]));
    return out.join("  ");
  };
  // (an answer that carries a value is for a property about it)
  const event = up ? "up?A" : "cli?A", binds = `${event}(x${two ? ", _" : ""})`;
  const props = [
    "never cli!Bad",
    ...(up && shape !== "keyed" ? [`${binds} precedes each cli!R(x)`, `cli!R(x) only if ${binds}`] : []),
    ...(shape === "keyed" ? ["for each q: at_most 1 up[q]!Q"] : []),
  ].filter((_p, n) => n === 0 || chance(0.6));
  const faults = up && !timed && chance(0.25) ? [pick(["dup 1 on up", "reorder 1 on up", "dup 1 on up, reorder 1 on up"])] : !up && !sender && chance(0.25) ? ["dup 1"] : [];
  const key = shape === "keyed" ? "  key k: T\n" : shape === "exchange" ? "  key exchange\n" : "", on = shape === "keyed" ? "up[k]" : "up";
  const service = [
    "type T = opaque",
    "contract Ask {",
    ...(up ? ["  message Go"] : [`  message A(${fields})`, "  message B"]),
    "  message Ok",
    "  message Bad",
    "  message R(x: T)",
    `  queue ${up ? 1 : 2}`,
    `  protocol { initial I  ${up ? "I ? Go -> W" : "I ? A -> J  J ? B -> W"}  W ! Ok -> I  W ! Bad -> I  W ! R -> I }`,
    "}",
    ...(up ? [
      "contract Up {",
      `${key}  message Q`,
      `  message A(${fields})`,
      ...(timed ? ["  message Late"] : []),
      `  queue ${faults.length ? 2 : 1}`,
      `  protocol { initial I  I ? Q -> W  W ! A -> ${shape === "plain" ? "I" : "D"}${timed ? "  W after 5s ! Late -> D" : ""} }`,
      "}",
    ] : []),
    "service S {",
    `  provides cli: Ask${sender ? " from T" : ""}${!up && faults.length && chance(0.5) ? " dedup" : ""}`,
    ...(sender ? ["  allow { cli?A by any  cli?B by any }"] : []),
    ...(up ? [`  requires up: Up${shape === "keyed" ? " max 1" : ""}`] : []),
    ...(timed ? ["  time { timer lag 0ms }"] : []),
    ...(faults.length ? [`  faults { ${faults[0]} }`] : []),
    ...props.map((p, n) => `  property p${n}: ${p}`),
    "}",
    "",
  ].join("\n");
  const say = (of: readonly string[]) => () => answer(of);
  const open = pick(["mine = new  send up[mine]!Q", "mine = new  send up[mine]!Q  mine = none", "old = new  send up[old]!Q"]);
  const component = [
    "component C for S {",
    "  var mine: T",
    "  var old: T",
    ...(set ? ["  var s: set T max 2"] : []),
    ...(up ? [
      ...(once ? ["  var done: bool"] : []),
      `  on cli?Go { ${shape === "keyed" ? open : "send up!Q"} }`,
      `  on ${on}?A${params} { ${once ? `if done { send cli!Ok } else { done = true  ${body(held, say(held))} }` : body(held, say(held))} }`,
      ...(timed ? [`  on ${on}?Late { mine = new  if ${test(["k"])} { ${answer(["k"])} } else { ${answer(["k"])} } }`] : []),
    ] : [
      "  var flag: bool",
      `  on cli?A${params}${sender ? " from who" : ""} { ${body(held, () => pick(["flag = true", "flag = false"]))} }`,
      `  on cli?B { if flag { ${answer(["old"])} } else { ${answer(["mine"])} } }`,
    ]),
    "}",
    "",
  ].join("\n");
  return { seed, shape, timed, service, component };
}
