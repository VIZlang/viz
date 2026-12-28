// Random programs with time (F5) for the region-graph differential (run-timed.ts): constants up to 3 ms, timers
// started after a delay or at a stored instant, cancelled and restarted, instants stored and compared with `now`,
// instants in a window after arrival, contract timeouts on a `key exchange` backend, the lag, and each timed property
// form. Sends follow the protocol, so that the verdicts are not all `send_outside_protocol`.

/** mulberry32: a small deterministic generator */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateTimed(seed: number): { service: string; component: string } {
  const rnd = rng(seed * 7 + 3);
  const choose = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const c = () => choose([0, 1, 2, 3]);
  const c1 = () => choose([1, 2, 3]);
  const backend = rnd() < 0.45;
  const field = rnd() < 0.35;
  const lag = choose([0, 0, 1, 2]);
  const props = [
    `after cli?Req respond cli!Resp within ${c1()}ms`,
    `cli?Req precedes each cli!Resp within ${c1()}ms`,
    `at_most 1 cli!Resp within ${c1()}ms`,
    `after cli?Req for ${c()}ms: never cli!Resp`,
    "after cli?Req respond cli!Resp",
  ].filter(() => rnd() < 0.35);
  if (!props.length) props.push(`after cli?Req respond cli!Resp within ${c1()}ms`);
  const service = [
    "contract C {",
    `  message Req${field ? `(dl: time[${c()}ms..${3}ms])` : ""}`,
    "  message Resp",
    "  queue 1",
    "  protocol { initial I  I ? Req -> W  W ! Resp -> I }",
    "}",
    ...(backend ? [
      "contract B {",
      "  key exchange",
      "  message Call",
      "  message Ok",
      "  message Unknown",
      "  queue 1",
      `  protocol { initial I  I ? Call -> W  W ! Ok -> D  W after ${c1()}ms ! Unknown -> D }`,
      "}",
    ] : []),
    "service S {",
    "  provides cli: C",
    ...(backend ? ["  requires be: B"] : []),
    `  time { timer lag ${lag}ms }`,
    ...props.map((p, k) => `  property p${k}: ${p}`),
    ...(backend && rnd() < 0.4 ? ["  faults { loss 1 on be }"] : []),
    "}",
    "",
  ].join("\n");

  // the component answers each Req once: at once, from a timer, or from the backend's answer
  const answer = "if busy { busy = false  send cli!Resp }";
  const onReq: string[] = ["busy = true"];
  const how = choose(backend ? ["now", "timer", "timer", "backend", "backend"] : ["now", "timer", "timer", "stored"]);
  // comparisons of two stored instants (D2): a second instant u, updates of each kind (a constant from now, a copy,
  // an instant in a window) before and after a guard t op u + c
  const diag = rnd() < 0.5;
  const stored = how === "stored" || diag || rnd() < 0.3;
  if (stored) onReq.push(choose([`t = now + ${c()}ms`, "t = now", ...(field ? ["t = dl"] : [])]));
  if (how === "now") onReq.push(answer);
  if (how === "timer") onReq.push(choose([`start tm after ${c()}ms`, ...(stored ? ["start tm at t"] : []), ...(field ? ["start tm at dl"] : [])]));
  if (how === "stored") onReq.push(`start tm after ${c1()}ms`);
  if (how === "backend") onReq.push("if not calling { calling = true  send be!Call } else { busy = false  send cli!Resp }");
  if (field && rnd() < 0.5) onReq.unshift(`if now ${choose(["<", ">=", "<="])} dl { cancel tm }`);
  const diagGuard = () => `if t != none and u != none { if t ${choose(["<", "<=", ">", ">=", "==", "!="])} u ${choose(["+", "-"])} ${c()}ms { ${answer} } }`;
  const diagUpdate = (inReq = true) => choose([`u = now + ${c()}ms`, `u = now - ${c()}ms`, "u = t", `t = now + ${c()}ms`, ...(field && inReq ? ["u = dl", "t = dl"] : [])]);
  if (diag) {
    const where = rnd();
    if (where < 0.5) { onReq.splice(1, 0, diagUpdate()); onReq.push(diagGuard()); }
    else { onReq.splice(1, 0, diagGuard(), diagUpdate()); }
  }
  const onTm0 = how === "stored"
    ? [`if t != none { if now ${choose(["<", ">=", ">"])} t + ${c()}ms { ${answer} } else { start tm after ${c1()}ms } }`]
    : [rnd() < 0.3 && stored ? `if t != none and now ${choose(["<", ">="])} t { ${answer} }` : answer];
  const onTm = diag && rnd() < 0.5 ? [diagUpdate(false), diagGuard(), ...onTm0] : onTm0;
  const component = [
    `component W for S${backend ? "" : ""} {`,
    "  var busy: bool",
    ...(stored ? ["  var t: time"] : []),
    ...(diag ? ["  var u: time"] : []),
    ...(backend ? ["  var calling: bool"] : []),
    "  timer tm",
    `  on cli?Req${field ? "(dl)" : ""} { ${onReq.join("  ")} }`,
    `  on tm { ${onTm.join("  ")} }`,
    ...(backend ? [
      `  on be?Ok { calling = false  ${answer} }`,
      `  on be?Unknown { calling = false  ${choose([answer, "", "start tm after 1ms"])} }`,
    ] : []),
    "}",
    "",
  ].join("\n");
  return { service, component };
}
