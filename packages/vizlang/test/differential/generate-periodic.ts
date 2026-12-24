// Random programs with a periodic timer (item 7, gate G1 of docs/design/item7-proof.md) for run-timed.ts --periodic: a
// timer that re-arms itself (lags from 0 to 3 ms, periods from 0 to 3 ms, first armed for its period or for another
// duration), other timers, a contract timeout, timed properties, messages of the environment, external results, and
// handlers that sometimes break the conditions of a cycle: they count periods (C1), store `now` or exchange two
// instants (C2), or re-arm after 0 ms (C4). What the instants hold is observed by a later step, so that a period
// skipped wrongly shows in the verdict or in the discrete states.
//
// With `forms`, about four programs in ten have a form that came after the proof of Theorem A (its section 5.1): the
// period is a value of a duration type, taken from the message, in a variable or in the entry of a map; or the client's
// contract has a request clause. And half the programs have longer waits. The other choices of a seed are the same with and
// without it.
//
// With `beside`, two programs in three have one to three of the forms of BESIDE: each period changes a collection, visits
// its entries, makes a value, asks a pure external, or its timer is an entry's. The next period is then the same one only up
// to the names and the order of the entries ("The same firing", section 8). They are added to the program that the seed
// gives without it.
import { rng } from "./generate-timed.js";

/** What a period does beside its timer, with `beside`; the names are those of the tally of run-timed.ts */
export const BESIDE = ["a map", "a set", "an order of `for`", "the timer of an entry", "a new key of its entry", "a value of `new`", "a pure external", "a watch of `for each`"] as const;
export type Beside = (typeof BESIDE)[number];

/** `g` with some of BESIDE in the handler of its periodic timer. */
function withBeside(g: { service: string; component: string }, seed: number): Generated {
  const rnd = rng(seed * 19 + 11), p = (x: number) => rnd() < x;
  if (p(1 / 3)) return { ...g, beside: [] };
  const on = new Set<Beside>();
  for (const n = 1 + Math.floor(rnd() * 3); on.size < n; ) on.add(BESIDE[Math.floor(rnd() * BESIDE.length)]);
  // (each needs what it is made of)
  if (on.has("a new key of its entry")) on.add("the timer of an entry");
  if (on.has("an order of `for`")) on.add("a map");
  if (["a set", "a pure external", "a watch of `for each`"].some((x) => on.has(x as Beside))) on.add("a value of `new`");
  const has = (x: Beside) => on.has(x), tok = has("a value of `new`"), rekey = has("a new key of its entry"), entry = has("the timer of an entry");
  let { service, component } = g;
  const vars: string[] = [], atReq: string[] = [], atHb: string[] = [];
  if (tok || rekey) service = `type Tok = opaque\n${service}`;
  if (has("a set")) {
    vars.push("var zs: set Tok max 2");
    atReq.push("zt = new  add zt to zs");
    atHb.push("remove zt from zs");
  }
  if (tok) { vars.push("var zt: Tok"); atHb.push("zt = new"); }
  if (has("a set")) atHb.push("add zt to zs");
  if (has("a pure external")) {
    service = service.replace("service S {\n", "service S {\n  external pure pk(t: Tok): bool\n");
    vars.push("var zb: bool");
    atHb.push(p(0.5) ? "zb = pk(zt)" : "if pk(zt) { zb = true } else { zb = false }");
  }
  if (has("a map")) {
    vars.push("var zq: map int[0..1] -> { n: int[0..1] } max 2");
    atReq.push("zq[1] = { n: 0 }  zq[0] = { n: 1 }");
    // an entry leaves and comes back, so the entries have another order after it
    atHb.push(p(0.5) ? "remove zq[1]  zq[1] = { n: 0 }" : "remove zq[0]  zq[0] = { n: 1 }");
    if (has("an order of `for`")) {
      vars.push("var zl: int[0..1]");
      atHb.push("for zx in zq { zl = zx }");
      if (p(0.5)) atHb.push("if zl == 0 { remove zq[0]  zq[0] = { n: 1 } }");
      component = component.replace("  on tm { ", `  on tm { if live and zl == ${p(0.5) ? 0 : 1} { live = false  cancel hb  cancel zz  send cli!${p(0.7) ? "Late" : "Resp"} }  `);
    }
  }
  if (has("a watch of `for each`")) {
    service = service.replace("service S {\n", "contract G {\n  key k: Tok\n  message Go\n  message Ok\n  queue 1\n  protocol { initial I  I ? Go -> W  W ! Ok -> end }\n}\nservice S {\n  provides zg: G max 1\n")
      .replace(/\n}\n$/, "\n  property watched: for each k: first zg[k]?Go precedes each zg[k]!Ok\n}\n");
    component = component.replace("  on tm { ", "  on zg[k]?Go { send zg[k]!Ok }\n  on tm { ");
  }
  if (entry) {
    const key = rekey ? "zk" : "0";
    vars.push(`var zh: map ${rekey ? "Tok" : "int[0..1]"} -> { q: int[0..1], t: timer } max ${rekey ? 1 : 2}`, ...(rekey ? ["var zk: Tok"] : []));
    atReq.push(rekey ? "zk = new  zh[zk] = { q: 0 }" : "zh[1] = { q: 0 }  zh[0] = { q: 1 }  start zh[1].t after 9ms");
    component = component.replace("  timer hb\n", "").replace("  on hb { ", "  on zh[ze].t { ")
      .replace(/start hb after/g, `start zh[${key}].t after`).replace(/cancel hb/g, `cancel zh[${key}].t`);
    // the other entry's timer is armed too, and does nothing
    if (!rekey) component = component.replace(/  on zh\[ze\]\.t \{ (.*) \}\n/, (_m, body: string) => `  on zh[ze].t { if ze == 0 { ${body} } }\n`);
    if (rekey) component = component.replace("if live { start zh[zk].t after", "if live { remove zh[ze]  zk = new  zh[zk] = { q: 0 }  start zh[zk].t after");
  }
  component = component.replace("  var live: bool\n", ["  var live: bool", ...vars.map((v) => `  ${v}`), ""].join("\n"))
    .replace("{ live = true", `{ ${[...atReq, "live = true"].join("  ")}`)
    .replace(entry && !rekey ? "  on zh[ze].t { if ze == 0 { " : entry ? "  on zh[ze].t { " : "  on hb { ", (m) => m + atHb.map((x) => `${x}  `).join(""));
  return { service, component, beside: BESIDE.filter(has) };
}

/** Two timers whose periods are skipped one after the other, over a map with entries of equal text that both put in another
 *  order: after the first skip the run may have them in another order than the stored state, and the second skip starts
 *  there ("What the build does when the run is another one", section 8). `one` gives each entry's part to another, `two`,
 *  armed later and with a shorter period, puts the equal entries back, and `tm` ends it with a violation. */
export function generateInTurn(seed: number): { service: string; component: string } {
  const rnd = rng(seed * 23 + 17), int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1)), p = (x: number) => rnd() < x;
  const mix = <T>(xs: T[]): T[] => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = int(0, i); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const equal = p(0.7) ? 2 : 3, P = int(5, 10), Q = int(1, 2), first = P * int(2, 9) + 1, end = first + int(2, 3) * Q + (p(0.5) ? 1 : 0), lag = p(0.8) ? 0 : 1;
  const own = p(0.8) ? ["k0", "k1"] : ["k0"], same = Array.from({ length: equal }, (_, i) => `t${i}`), all = [...own, ...same];
  const n = (v: string) => (same.includes(v) ? 2 : own.indexOf(v));
  // mostly the parts go round, so that the equal entries come from others and their order is another one in each period
  const turn = [...mix(same), ...own], to = p(0.8) ? turn : mix(all), back = mix(same).slice(0, p(0.7) ? equal : 1);
  const put = (v: string) => `m[${v}] = { n: ${n(v)} }`;
  const service = [
    "type Tok = opaque",
    "contract C {", "  message Req", "  message Late", "  queue 1", "  protocol { initial I  I ? Req -> W  W ! Late -> D }", "}",
    "service S {", "  provides cli: C", `  time { timer lag ${lag}ms }`, "  property ok: never cli!Late", "}", "",
  ].join("\n");
  const component = [
    "component K for S {",
    `  var m: map Tok -> { n: int[0..2] } max ${all.length}`,
    ...all.flatMap((v) => [`  var ${v}: Tok`, `  var x${v}: Tok`]),
    "  timer one", "  timer two", "  timer tm",
    `  on cli?Req { ${mix(all).map((v) => `${v} = new`).join("  ")}  ${mix(all).map(put).join("  ")}  start one after ${P}ms  start two after ${first}ms  start tm after ${end}ms }`,
    `  on one { ${all.map((v) => `x${v} = ${v}`).join("  ")}  ${all.map((v, i) => `${v} = x${to[i]}`).join("  ")}  ${all.map((v) => `m[${v}].n = ${n(v)}`).join("  ")}  ${all.map((v) => `x${v} = none`).join("  ")}  start one after ${P}ms }`,
    `  on two { ${back.map((v) => `remove m[${v}]  ${put(v)}`).join("  ")}  start two after ${Q}ms }`,
    "  on tm { cancel one  cancel two  send cli!Late }",
    "}", "",
  ].join("\n");
  return { service, component };
}

export interface Generated { service: string; component: string; beside: Beside[] }

export function generatePeriodic(seed: number, forms = false, beside = false): Generated {
  const g = generate(seed, forms);
  return beside ? withBeside(g, seed) : { ...g, beside: [] };
}

function generate(seed: number, forms: boolean): { service: string; component: string } {
  const rnd = rng(seed * 11 + 5);
  // (its own choices, so that the others stay those of the seed)
  const rndForm = rng(seed * 13 + 7);
  const form = forms ? (["", "", "", "variable", "entry", "clause"][Math.floor(rndForm() * 6)]) : "";
  const choose = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const p = (x: number) => rnd() < x;
  const c = () => choose([0, 1, 2, 3]);
  // with `forms`, half the programs have every long duration 12 ms longer: a tail is taken only where more than four
  // periods fit in it (section 7)
  const far = forms && rng(seed * 17 + 3)() < 0.5 ? 12 : 0;
  const long = () => choose([1, 2, 4, 5, 6, 7, 8, 9, 11, 13]) + far;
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
  // a contract with clauses has one for every request, and the bound of its reply
  const clause = form === "clause" && !ping ? `  request Req -> Resp within ${1 + Math.floor(rndForm() * 14) + far}ms else Late` : "";
  const byValue = form === "variable" || form === "entry";
  const other2 = period === 0 ? 0 : 1 + (period % 3);
  const armed = form === "variable" ? "per" : form === "entry" ? "m[0].per" : `${period}ms`;
  const service = [
    ...(byValue ? [`type Period = duration { ${[...new Set([period, other2])].join("ms, ")}ms }`] : []),
    "contract C {",
    `  message Req${byValue ? "(p: Period)" : ""}`,
    "  message Resp",
    "  message Late",
    ...(ping ? ["  message Ping", "  message Pong"] : []),
    "  queue 1",
    ...(clause ? [clause] : []),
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
    `if live { start hb after ${armed} }`,
  ];
  const onReq = [
    "live = true",
    ...(form === "variable" ? ["per = p"] : form === "entry" ? ["m[0] = { per: p }"] : []),
    ...(instants ? [`u = now ${choose(["+", "-"])} ${c()}ms`, `w = now ${choose(["+", "-"])} ${c()}ms`] : []),
    ...(breaks === "branch" ? ["r = now"] : []),
    `start hb after ${first}ms`,
    ...(other ? [`start tm after ${long()}ms`] : []),
    ...(backend ? ["if not called { called = true  send be!Call }"] : []),
  ];
  const component = [
    "component W for S {",
    "  var live: bool",
    ...(form === "variable" ? [`  var per: Period = ${period}ms`] : form === "entry" ? ["  var m: map int[0..0] -> { per: Period } max 1"] : []),
    ...(backend ? ["  var called: bool"] : []),
    ...(breaks === "count" ? ["  var n: int[0..3]"] : []),
    ...(instants ? ["  var u: time", "  var w: time"] : []),
    ...(breaks === "swap" ? ["  var x: time"] : []),
    ...(breaks === "branch" ? ["  var r: time"] : []),
    ...(flags ? ["  var phase: int[0..2]"] : []),
    "  timer hb",
    "  timer tm",
    "  timer zz",
    `  on cli?Req${byValue ? "(p)" : ""} { ${onReq.join("  ")} }`,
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
