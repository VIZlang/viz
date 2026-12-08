// Generator of small random services and components for the differential test. Each seed gives one (service,
// component) pair written with the forms of the language: opaque types (one or two), integer ranges wider than four
// values, a client contract and sometimes a provider contract (with or without `idempotent`), externals, every
// property form (scopes, `each`, bound values, `respond`, alternatives), goals, and faults or none. The component
// stores, compares and forwards values, so that some pairs prove and others fail in every way.
//
// About a third of the pairs carry a trap: a branch that sends `Err`, under `never cli!Err`, taken only for a value
// in the middle of an int range or for a third distinct opaque value (two are stored first). A checker that tries
// only some values (the ends of a range, two opaque values) misses it. The int variable `m` has its own range
// sometimes, so that values cross ranges and range errors happen.

/** mulberry32: a small deterministic generator */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p: number) => next() < p,
    pick: <T>(xs: T[]): T => xs[Math.floor(next() * xs.length)],
  };
}

type Ty = "T" | "U" | "N";
interface Ev { port: string; dir: "?" | "!"; msg: string; fields: Ty[] }

export interface Generated { seed: number; service: string; component: string }

export function generate(seed: number): Generated {
  const r = rng(seed);
  const trap: "int" | "opaque" | null = r.chance(0.35) ? r.pick(["int", "opaque"] as const) : null;
  const K = trap === "int" ? r.pick([4, 5, 6]) : r.pick([1, 2, 4, 5, 6]);
  const twoTypes = r.chance(0.2);
  const backend = r.chance(0.5);
  const faults = r.chance(0.4);
  const loss = faults ? r.int(0, 1) : 0;
  const dup = faults && (!backend || r.chance(0.5)) ? r.int(loss ? 0 : 1, 1) : 0;
  const queue = r.chance(0.8) ? 1 : 2;

  const pickFields = (max: number, allowU: boolean): Ty[] => {
    const n = r.int(0, max);
    const out: Ty[] = [];
    for (let i = 0; i < n; i++) out.push(r.pick<Ty>(allowU && twoTypes ? ["T", "U", "N"] : ["T", "T", "N"]));
    return out;
  };
  const req = (() => {
    const f = pickFields(2, true);
    const need: Ty | null = trap === "int" ? "N" : trap === "opaque" ? "T" : null;
    if (need && !f.includes(need)) f.unshift(need);
    return f.length ? f : (["T"] as Ty[]);
  })();
  const ok = pickFields(1, false);
  const ask = backend ? pickFields(1, false) : [];
  const yes = backend ? pickFields(1, false) : [];
  const fieldName = (t: Ty, i: number) => `${t.toLowerCase()}${i}`;
  const decl = (name: string, fs: Ty[]) => `  message ${name}${fs.length ? `(${fs.map((t, i) => `${fieldName(t, i)}: ${t}`).join(", ")})` : ""}`;

  const events: Ev[] = [
    { port: "cli", dir: "?", msg: "Req", fields: req },
    { port: "cli", dir: "!", msg: "Ok", fields: ok },
    { port: "cli", dir: "!", msg: "Err", fields: [] },
  ];
  if (backend) {
    events.push({ port: "be", dir: "!", msg: "Ask", fields: ask }, { port: "be", dir: "?", msg: "Yes", fields: yes }, { port: "be", dir: "?", msg: "No", fields: [] });
  }
  const ev = (e: Ev, binds?: string) => `${e.port}${e.dir}${e.msg}${binds ?? ""}`;
  const set = (n: number) => {
    const xs = [...events].sort(() => r.next() - 0.5).slice(0, n);
    return xs.map((e) => ev(e)).join(" or ");
  };
  /** an A(x) / B(x) pair over a field type both events carry, or null */
  const bound = (): [string, string] | null => {
    const cands: [Ev, number, Ev, number][] = [];
    for (const a of events) for (const b of events) {
      if (a === b) continue;
      a.fields.forEach((ta, ia) => b.fields.forEach((tb, ib) => { if (ta === tb) cands.push([a, ia, b, ib]); }));
    }
    if (!cands.length) return null;
    const [a, ia, b, ib] = r.pick(cands);
    const binds = (pos: number) => `(${Array.from({ length: pos + 1 }, (_, i) => (i === pos ? "x" : "_")).join(", ")})`;
    return [ev(a, binds(ia)), ev(b, binds(ib))];
  };

  /** properties that a component which answers each request once keeps; mixed with random ones below */
  const boundOn = (a: Ev, b: Ev): string | null => {
    for (let ia = 0; ia < a.fields.length; ia++) {
      const ib = b.fields.indexOf(a.fields[ia]);
      if (ib >= 0) {
        const binds = (pos: number) => `(${Array.from({ length: pos + 1 }, (_, i) => (i === pos ? "x" : "_")).join(", ")})`;
        return `${ev(a, binds(ia))} precedes each ${ev(b, binds(ib))}`;
      }
    }
    return null;
  };
  const [eReq, eOk] = events;
  const natural: string[] = [
    "cli?Req precedes each cli!Ok or cli!Err",
    "per cli?Req: at_most 1 cli!Ok",
    "after cli?Req respond cli!Ok or cli!Err",
    "after cli!Err until cli?Req: never cli!Ok",
    `at_most ${r.int(1, 3)} cli!Err`,
    "never cli!Err",
  ];
  const sameReqOk = boundOn(eReq, eOk);
  if (sameReqOk) natural.push(sameReqOk, sameReqOk);
  if (backend) {
    natural.push("per cli?Req: at_most 1 be!Ask", "be?Yes precedes each cli!Ok", "be?Yes or be?No precedes each cli!Ok or cli!Err", "after be!Ask respond cli!Ok or cli!Err");
    const fwd = boundOn(eReq, events[3]);
    if (fwd) natural.push(fwd, fwd);
    const back = boundOn(events[4], eOk);
    if (back) natural.push(back);
  }

  const props: string[] = [];
  const nProps = r.int(1, 3);
  for (let k = 0; k < nProps; k++) {
    if (r.chance(0.7)) { props.push(`  property p${k}: ${r.pick(natural)}`); continue; }
    const form = r.int(0, 9);
    let body: string;
    switch (form) {
      case 0: body = `never ${set(1)}`; break;
      case 1: body = `at_most ${r.int(0, 2)} ${set(r.int(1, 2))}`; break;
      case 2: body = `${set(1)} precedes ${set(1)}`; break;
      case 3: { const b = bound(); body = b && r.chance(0.7) ? `${b[0]} precedes each ${b[1]}` : `${set(r.int(1, 2))} precedes each ${set(r.int(1, 2))}`; break; }
      case 4: body = `after ${set(1)} never ${set(1)}`; break;
      case 5: body = `per ${set(1)}: at_most ${r.int(0, 2)} ${set(1)}`; break;
      case 6: body = `after ${set(1)} until ${set(1)}: never ${set(1)}`; break;
      case 7: body = `after ${set(1)} until ${set(1)}: at_most ${r.int(1, 2)} ${set(1)}`; break;
      case 8: { const b = bound(); body = b && r.chance(0.5) ? `after ${b[0]} respond ${b[1]}` : `after ${set(1)} respond ${set(r.int(1, 2))}`; break; }
      default: { const b = bound(); body = b ? `${b[0]} precedes each ${b[1]}` : `never ${set(1)}`; }
    }
    props.push(`  property p${k}: ${body}`);
  }
  const external = r.chance(0.3);

  const service = [
    "type T = opaque",
    ...(twoTypes ? ["type U = opaque"] : []),
    `type N = int[0..${K}]`,
    "contract C {",
    decl("Req", req),
    decl("Ok", ok),
    "  message Err",
    `  queue ${queue}`,
    "  protocol {",
    "    initial Idle",
    "    Idle ? Req -> Busy",
    "    Busy ! Ok -> Idle",
    "    Busy ! Err -> Idle",
    "  }",
    "}",
    ...(backend ? [
      "contract B {",
      decl("Ask", ask),
      decl("Yes", yes),
      "  message No",
      ...(r.chance(0.4) ? ["  idempotent Ask"] : []),
      "  queue 1",
      "  protocol {",
      "    initial R",
      "    R ? Ask -> W",
      "    W ! Yes -> R",
      "    W ! No -> R",
      "  }",
      "}",
    ] : []),
    "service S {",
    "  provides cli: C",
    ...(backend ? ["  requires be: B"] : []),
    ...(external ? ["  external chk(x: T): bool"] : []),
    ...props,
    ...(trap ? ["  property trap: never cli!Err"] : []),
    `  goal g: reach cli!Ok`,
    ...(faults ? [`  faults { loss ${loss}, dup ${dup} }`] : []),
    "}",
    "",
  ].join("\n");

  // ---- component
  const vars: [string, Ty | "bool"][] = [["a", "T"]];
  if (trap === "opaque") vars.push(["b", "T"]);
  else if (r.chance(0.5)) vars.push(["b", twoTypes ? r.pick<Ty>(["T", "U"]) : "T"]);
  if (r.chance(0.25)) vars.push(["c", "T"]);
  if (r.chance(0.6)) vars.push(["m", "N"]);
  if (r.chance(0.4)) vars.push(["f", "bool"]);
  /** the type written for `m`: N, or a range of its own that overlaps N */
  const mType = r.chance(0.6) ? "N" : r.pick([`int[1..${K + 1}]`, `int[0..${Math.max(1, K - 1)}]`, `int[${Math.min(2, K)}..${K + 2}]`]);
  const varsOf = (t: Ty | "bool") => vars.filter(([, vt]) => vt === t).map(([n]) => n);
  /** a value of type t: a parameter or a variable (an opaque variable may still be none), or a constant for N */
  const valueOf = (t: Ty, params: [string, Ty][]): string => {
    const ps = params.filter(([, pt]) => pt === t).map(([n]) => n);
    const vs = varsOf(t);
    if (t === "N") {
      const opts = [...ps, ...vs, String(r.int(0, K))];
      if (vs.length && r.chance(0.1)) return `${vs[0]} + 1`;
      return r.pick(opts);
    }
    if (ps.length && (r.chance(0.85) || !vs.length)) return r.pick(ps);
    if (vs.length) return r.pick(vs);
    return ps.length ? r.pick(ps) : "none";
  };
  const cond = (params: [string, Ty][]): string => {
    const cs: string[] = [];
    for (const [p, t] of params) {
      if (t === "N") cs.push(`${p} == ${r.int(0, K)}`, `${p} < ${r.int(1, K)}`, `${p} >= ${r.int(0, K)}`);
      else for (const v of varsOf(t)) cs.push(`${p} == ${v}`, `${p} != ${v}`);
      if (t === "T" && external) cs.push(`chk(${p})`);
    }
    for (const v of [...varsOf("T"), ...varsOf("U")]) cs.push(`${v} == none`, `${v} != none`);
    for (const v of varsOf("N")) cs.push(`${v} == ${r.int(0, K)}`, `${v} < ${r.int(1, K)}`);
    for (const v of varsOf("bool")) cs.push(v, `not ${v}`);
    if (varsOf("T").length >= 2) cs.push(`${varsOf("T")[0]} == ${varsOf("T")[1]}`);
    if (!cs.length) return "true";
    return r.chance(0.25) ? `${r.pick(cs)} and ${r.pick(cs)}` : r.pick(cs);
  };
  const store = (params: [string, Ty][]): string[] => {
    const out: string[] = [];
    for (const [v, t] of vars) {
      if (!r.chance(0.35)) continue;
      if (t === "bool") out.push(`${v} = ${r.pick(["true", "false", `not ${v}`])}`);
      else if (t === "N") out.push(`${v} = ${valueOf("N", params)}`);
      else {
        const ps = params.filter(([, pt]) => pt === t).map(([n]) => n);
        out.push(`${v} = ${ps.length && r.chance(0.8) ? r.pick(ps) : "none"}`);
      }
    }
    return out;
  };
  const sendOf = (port: string, msg: string, fs: Ty[], params: [string, Ty][]) =>
    `send ${port}!${msg}${fs.length ? `(${fs.map((t) => valueOf(t, params)).join(", ")})` : ""}`;
  /** one of two answers, maybe under (nested) conditions; sometimes none, rarely two */
  const answer = (params: [string, Ty][], a: () => string, b: () => string, depth = 0): string[] => {
    const x = r.next();
    if (x < 0.04) return [];
    if (x < 0.06) return [a(), b()];
    if (x < 0.6 && depth < 2) {
      const inner = answer(params, a, b, depth + 1);
      return [`if ${cond(params)} { ${[...store(params), a()].join("  ")} } else { ${inner.join("  ")} }`];
    }
    return [r.chance(0.7) ? a() : b()];
  };
  const params = (fs: Ty[]): [string, Ty][] => fs.map((t, i) => [`${t.toLowerCase()}p${i}`, t]);
  const head = (port: string, msg: string, ps: [string, Ty][]) => `  on ${port}?${msg}${ps.length ? `(${ps.map(([n]) => n).join(", ")})` : ""} {`;
  const okSend = (ps: [string, Ty][]) => () => sendOf("cli", "Ok", ok, ps);
  // with a trap, only the trap sends Err
  const errSend = trap ? okSend([]) : () => "send cli!Err";
  /** the trap, first in the handler of cli?Req; the answer follows in its else branch */
  const withTrap = (ps: [string, Ty][], body: string[]): string[] => {
    if (trap === "int") {
      const p = ps.find(([, t]) => t === "N")![0];
      return [`if ${p} == ${r.int(2, K - 1)} { send cli!Err } else { ${body.join("  ")} }`];
    }
    if (trap === "opaque") {
      const p = ps.find(([, t]) => t === "T")![0];
      return [
        `if a != none and b != none and a != b and ${p} != a and ${p} != b { send cli!Err } else { ${body.join("  ")} }`,
        `if a == none { a = ${p} } else { if b == none { b = ${p} } }`,
      ];
    }
    return body;
  };

  const handlers: string[] = [];
  const pr = params(req);
  if (!backend) {
    handlers.push(head("cli", "Req", pr), ...withTrap(pr, [...store(pr), ...answer(pr, okSend(pr), errSend)]).map((x) => `    ${x}`), "  }");
  } else {
    const fwd = () => sendOf("be", "Ask", ask, pr);
    const direct = r.chance(0.25) ? errSend : fwd;
    handlers.push(head("cli", "Req", pr), ...withTrap(pr, [...store(pr), ...answer(pr, fwd, direct)]).map((x) => `    ${x}`), "  }");
    const py = params(yes);
    if (r.chance(0.95)) handlers.push(head("be", "Yes", py), ...[...store(py), ...answer(py, okSend(py), errSend)].map((x) => `    ${x}`), "  }");
    if (r.chance(0.95)) handlers.push(head("be", "No", []), ...answer([], errSend, okSend([])).map((x) => `    ${x}`), "  }");
  }
  const tyName = (n: string, t: Ty | "bool") => (t === "bool" ? "bool" : n === "m" ? mType : t);
  const mInit = mType === "N" ? "" : ` = ${mType.slice(4, mType.indexOf(".."))}`;
  const component = [
    "component Impl for S {",
    ...vars.map(([n, t]) => `  var ${n}: ${tyName(n, t)}${t === "T" || t === "U" ? " = none" : n === "m" ? mInit : ""}`),
    ...handlers,
    "}",
    "",
  ].join("\n");
  return { seed, service, component };
}
