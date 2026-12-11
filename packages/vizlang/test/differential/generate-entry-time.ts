// Random programs with instants and timers in map entries (F3 with F5) for the region-graph differential
// (run-timed.ts --entries): constants up to 3 ms, int keys, an instant and a timer in each entry; entries put,
// changed and removed, their timers started after a delay or at the entry's instant, cancelled and re-armed by their
// own handler; instants of entries compared with `now` (in an aggregate too) and with each other (D2), the offset a
// literal or a `duration` kept in the entry. Sends follow the protocol, so that the verdicts are not all
// `send_outside_protocol`.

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

export function generateEntryTime(seed: number): { service: string; component: string } {
  const rnd = rng(seed * 11 + 5);
  const choose = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const c = () => choose([0, 1, 2, 3]);
  const c1 = () => choose([1, 2, 3]);
  const op = () => choose(["<", "<=", ">", ">=", "==", "!="]);
  const field = rnd() < 0.35;
  const lag = choose([0, 0, 1]);
  // two entries make many clocks: then fewer of the other features
  const max = rnd() < 0.35 ? 2 : 1;
  // a duration kept in each entry, the offset of a comparison of two entries' instants
  const dur = max === 2 && rnd() < 0.5;
  const props = [
    `after cli?Req respond cli!Resp within ${c1()}ms`,
    `at_most 1 cli!Resp within ${c1()}ms`,
    `after cli?Req for ${c()}ms: never cli!Resp`,
    "after cli?Req respond cli!Resp",
  ].filter(() => rnd() < 0.35);
  if (!props.length) props.push(`after cli?Req respond cli!Resp within ${c1()}ms`);
  const service = [
    "type Slot = int[0..1]",
    ...(dur ? ["type Gap = duration { 1ms, 3ms }"] : []),
    "contract C {",
    `  message Req(k: Slot${field ? `, dl: time[${c()}ms..3ms]` : ""})`,
    "  message Resp",
    "  queue 1",
    "  protocol { initial I  I ? Req -> W  W ! Resp -> I }",
    "}",
    "service S {",
    "  provides cli: C",
    `  time { timer lag ${lag}ms }`,
    ...props.map((p, k) => `  property p${k}: ${p}`),
    "}",
    "",
  ].join("\n");

  const answer = "if busy { busy = false  send cli!Resp }";
  const at = () => choose([`now + ${c()}ms`, "now", ...(field ? ["dl"] : [])]);
  // a put, guarded by the capacity most of the time (unguarded, a full map is a runtime error)
  const entry = () => `{ at: ${at()}${dur ? `, d: ${choose(["1ms", "3ms"])}` : ""} }`;
  const put = rnd() < 0.85 ? `if not (k in m) and size(m) < ${max} { m[k] = ${entry()} }` : `if not (k in m) { m[k] = ${entry()} }`;
  const onReq: string[] = ["busy = true", put];
  const how = choose(["now", "timer", "timer", "guard"]);
  const ops = [
    `if k in m { start m[k].t after ${c()}ms }`,
    "if k in m { start m[k].t at m[k].at }",
    "if k in m { cancel m[k].t }",
    "if k in m { remove m[k] }",
    `if k in m { m[k].at = ${at()} }`,
  ];
  if (how === "timer") onReq.push(choose(ops.slice(0, 2)));
  if (rnd() < 0.6) onReq.push(choose(ops));
  if (rnd() < 0.3 && max === 1) onReq.push(choose(ops));
  // an instant of an entry against now, in an aggregate or by key
  const nowGuard = () => choose([
    `if exists j in m: m[j].at ${op()} now ${choose(["+", "-"])} ${c()}ms { ${answer} }`,
    `if k in m { if now ${op()} m[k].at { ${answer} } }`,
  ]);
  // two instants of entries (D2): only with two entries
  const diagGuard = () => dur && rnd() < 0.7
    ? `if 0 in m and 1 in m { if m[0].at + m[0].d ${op()} m[1].at { ${answer} } }`
    : `if 0 in m and 1 in m { if m[0].at ${op()} m[1].at ${choose(["+", "-"])} ${c()}ms { ${answer} } }`;
  if (how === "now") onReq.push(answer);
  if (how === "guard") onReq.push(max === 2 && rnd() < 0.6 ? diagGuard() : nowGuard());
  else if (rnd() < 0.3) onReq.splice(2, 0, max === 2 && rnd() < 0.5 ? diagGuard() : nowGuard());
  const onT = [
    choose([answer, answer, `remove m[j]  ${answer}`, `m[j].at = now  ${answer}`, `start m[j].t after ${c1()}ms`, `if now ${op()} m[j].at { ${answer} } else { remove m[j] }`]),
    ...(rnd() < 0.3 ? [choose(["remove m[j]", `start m[j].t after ${c1()}ms`])] : []),
  ];
  const component = [
    "component W for S {",
    "  var busy: bool",
    `  var m: map Slot -> { at: time${dur ? ", d: Gap" : ""}, t: timer } max ${max}`,
    `  on cli?Req(k${field ? ", dl" : ""}) { ${onReq.join("  ")} }`,
    `  on m[j].t { ${onT.join("  ")} }`,
    "}",
    "",
  ].join("\n");
  return { service, component };
}
