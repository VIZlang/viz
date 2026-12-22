// Random programs with a periodic timer (item 7, gate G1 of docs/design/item7-proof.md) for run-timed.ts --periodic: a
// timer that re-arms itself (lags from 0 to 3 ms, periods from 0 to 3 ms, first armed for its period or for another
// duration), other timers, a contract timeout, timed properties, messages of the environment, external results, and
// handlers that sometimes break the conditions of a cycle: they count periods (C1), store `now` or exchange two
// instants (C2), or re-arm after 0 ms (C4). What the instants hold is observed by a later step, so that a period
// skipped wrongly shows in the verdict or in the discrete states.
import { rng } from "./generate-timed.js";

export function generatePeriodic(seed: number): { service: string; component: string } {
  const rnd = rng(seed * 11 + 5);
  const choose = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const p = (x: number) => rnd() < x;
  const c = () => choose([0, 1, 2, 3]);
  const long = () => choose([1, 2, 4, 5, 6, 7, 8, 9, 11, 13]);
  const lag = choose([0, 0, 1, 2, 3]);
  const period = p(0.08) ? 0 : choose([1, 2, 3]);
  const first = p(0.6) ? period : c();
  const ping = p(0.2), backend = p(0.35), other = p(0.75), external = p(0.15);
  const breaks = p(0.4) ? choose(["count", "now", "swap", "branch"]) : "";
  const instants = breaks === "now" || breaks === "swap" || p(0.4);
  const props = [
    `after cli?Req respond cli!Resp or cli!Late within ${long()}ms`,
    `cli?Req precedes each cli!Resp within ${long()}ms`,
    `after cli?Req for ${long()}ms: never cli!Resp`,
    "never cli!Late",
    ...(ping ? ["at_most 1 cli!Pong within 2ms"] : []),
  ].filter(() => p(0.28));
  const service = [
    "contract C {",
    "  message Req",
    "  message Resp",
    "  message Late",
    ...(ping ? ["  message Ping", "  message Pong"] : []),
    "  queue 1",
    `  protocol { initial I  I ? Req -> W  W ! Resp -> ${p(0.2) ? "I" : "D"}  W ! Late -> D${ping ? "  W ? Ping -> P  P ! Pong -> W  P ! Late -> D  P ! Resp -> D" : ""} }`,
    "}",
    ...(backend ? [
      "contract B {",
      "  key exchange",
      "  message Call",
      "  message Unknown",
      "  queue 1",
      `  protocol { initial I  I ? Call -> W  W after ${long()}ms ! Unknown -> D }`,
      "}",
    ] : []),
    "service S {",
    "  provides cli: C",
    ...(backend ? ["  requires be: B"] : []),
    `  time { timer lag ${lag}ms }`,
    ...(external ? ["  external ok(x: int[0..1]): bool"] : []),
    ...props.map((x, k) => `  property p${k}: ${x}`),
    ...(p(0.2) ? [`  goal seen: reach cli!${choose(["Late", "Resp"])}`] : []),
    "}",
    "",
  ].join("\n");

  const stop = "live = false  cancel hb  cancel tm  cancel zz";
  const finish = (msg: string) => `if live { ${stop}  send cli!${msg} }`;
  const seen = instants
    ? [`if u != none and now ${choose([">", ">=", "<", "=="])} u + ${long()}ms { ${finish("Late")} } else { ${finish("Resp")} }`,
      `if u != none and w != none and u ${choose(["<", ">", "<="])} w { ${finish("Late")} } else { ${finish("Resp")} }`]
    : [];
  // what another timer or the timeout does: end, look at the instants, or start a third timer whose firing the
  // periodic timer's handler looks at (as in the gap example of the proof, section 5)
  const flags = p(0.4);
  const act = () => choose([finish("Resp"), ...seen, ...seen, ...(flags ? [`if live { phase = 1  start zz after ${c()}ms }`] : [])]);
  const onHb = [
    ...(flags ? [`if phase == 1 { ${finish("Late")} }`] : []),
    ...(external ? [`if ok(1) { ${choose([finish("Late"), ...seen, ...seen])} }`] : []),
    ...(breaks === "count" ? [`if n < 3 { n = n + 1 }${p(0.5) ? ` else { ${finish("Late")} }` : ""}`] : []),
    ...(breaks === "now" ? [`${choose(["u", "w"])} = now`] : []),
    ...(breaks === "swap" ? ["x = u  u = w  w = x  x = none"] : []),
    ...(breaks === "branch" ? [`if now > r + ${long()}ms { ${finish(choose(["Late", "Resp"]))} }`] : []),
    `if live { start hb after ${period}ms }`,
  ];
  const onReq = [
    "live = true",
    ...(instants ? [`u = now ${choose(["+", "-"])} ${c()}ms`, `w = now ${choose(["+", "-"])} ${c()}ms`] : []),
    ...(breaks === "branch" ? ["r = now"] : []),
    `start hb after ${first}ms`,
    ...(other ? [`start tm after ${long()}ms`] : []),
    ...(backend ? ["if not called { called = true  send be!Call }"] : []),
  ];
  const component = [
    "component W for S {",
    "  var live: bool",
    ...(backend ? ["  var called: bool"] : []),
    ...(breaks === "count" ? ["  var n: int[0..3]"] : []),
    ...(instants ? ["  var u: time", "  var w: time"] : []),
    ...(breaks === "swap" ? ["  var x: time"] : []),
    ...(breaks === "branch" ? ["  var r: time"] : []),
    ...(flags ? ["  var phase: int[0..2]"] : []),
    "  timer hb",
    "  timer tm",
    "  timer zz",
    `  on cli?Req { ${onReq.join("  ")} }`,
    ...(ping ? [`  on cli?Ping { ${instants && p(0.5) ? `${choose(seen)}  if live { send cli!Pong }` : choose(["send cli!Pong", "send cli!Pong", finish("Resp")])} }`] : []),
    `  on hb { ${onHb.join("  ")} }`,
    `  on tm { ${act()} }`,
    `  on zz { ${flags ? "phase = 2" : ""} ${p(0.5) ? finish("Resp") : ""} }`,
    ...(backend ? [`  on be?Unknown { ${act()} }`] : []),
    "}",
    "",
  ].join("\n");
  return { service, component };
}
