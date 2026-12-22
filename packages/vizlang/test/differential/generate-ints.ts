// Generator of small random services and components for the differential test of engine E4 (step 15): the forms of
// generate.ts without opaque values, which E4 leaves to the other engines. Opaque types become an enum E, the fields
// carry integers (N, and sometimes M, a range of its own) and enums, the component adds and subtracts integers (so
// that range errors happen), and properties bind only enum fields. About a third of the pairs carry a trap: a branch
// that sends Err, under never cli!Err, taken only for a value in the middle of a range or for a sum of two values.
//
// With `edge`, the same shapes at the edges of the exact integers: N and M lie at 2^53 - 1 or at -(2^53 - 1), a variable
// `w` at the other edge holds negated values, and the externals take sums, differences and negations, so that the
// checks of the interpreter at the edges (a variable, a field, an external's argument, intermediate results that leave
// the exact integers and come back) are met on both sides. The programs without `edge` do not change.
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

type Ty = "E" | "M" | "N";
interface Ev { port: string; dir: "?" | "!"; msg: string; fields: Ty[] }

export interface Generated { seed: number; service: string; component: string }

const MAX = Number.MAX_SAFE_INTEGER;

export function generateInts(seed: number, edge = false): Generated {
  const r = rng(seed);
  /** the choices of the edges only: the programs without them take the same numbers as before */
  const e = rng(seed ^ 0x5eed1e);
  const trap: "int" | "sum" | null = r.chance(0.35) ? r.pick(["int", "sum"] as const) : null;
  const K = trap === "int" ? r.pick([4, 5, 6]) : r.pick([1, 2, 4, 5, 6]);
  const twoTypes = r.chance(0.2);
  const backend = r.chance(0.5);
  const faults = r.chance(0.4);
  const loss = faults ? r.int(0, 1) : 0;
  const dup = faults && (!backend || r.chance(0.5)) ? r.int(loss ? 0 : 1, 1) : 0;
  const queue = r.chance(0.8) ? 1 : 2;
  /** the lowest value of N: the ranges [0..K] and M's are written from it */
  const base = !edge ? 0 : e.chance(0.5) ? MAX - K - e.int(0, 1) : -MAX;
  const at = (n: number) => String(Math.min(base + n, MAX));
  const range = (lo: number, hi: number) => `int[${at(lo)}..${at(hi)}]`;

  const pickFields = (max: number, allowU: boolean): Ty[] => {
    const n = r.int(0, max);
    const out: Ty[] = [];
    for (let i = 0; i < n; i++) out.push(r.pick<Ty>(allowU && twoTypes ? ["E", "M", "N"] : ["E", "N", "N"]));
    return out;
  };
  const req = (() => {
    const f = pickFields(2, true);
    if (trap && !f.includes("N")) f.unshift("N");
    return f.length ? f : (["N"] as Ty[]);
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
      a.fields.forEach((ta, ia) => b.fields.forEach((tb, ib) => { if (ta === tb && ta === "E") cands.push([a, ia, b, ib]); }));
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
      if (ib >= 0 && a.fields[ia] === "E") {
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
  const external = r.chance(0.3) || (edge && e.chance(0.7));
  const M = r.pick([range(1, K + 1), range(0, Math.max(1, K - 1)), range(Math.min(2, K), K + 2)]);

  const service = [
    "type E = enum { A, B, C }",
    `type N = ${range(0, K)}`,
    `type M = ${M}`,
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
    ...(external ? ["  external chk(x: N): bool"] : []),
    ...(external && edge ? ["  external two(x: N, y: N): bool"] : []),
    ...props,
    ...(trap ? ["  property trap: never cli!Err"] : []),
    `  goal g: reach cli!Ok`,
    ...(faults ? [`  faults { loss ${loss}, dup ${dup} }`] : []),
    "}",
    "",
  ].join("\n");

  // ---- component
  const vars: [string, Ty | "bool"][] = [["a", "E"]];
  if (trap === "sum") vars.push(["b", "N"]);
  else if (r.chance(0.5)) vars.push(["b", r.pick<Ty>(["E", "N", "M"])]);
  if (r.chance(0.25)) vars.push(["c", "M"]);
  if (r.chance(0.6)) vars.push(["m", "N"]);
  if (r.chance(0.4)) vars.push(["f", "bool"]);
  /** the type written for `m`: N, or a range of its own that overlaps N */
  const mType = r.chance(0.6) ? "N" : r.pick([range(1, K + 1), range(0, Math.max(1, K - 1)), range(Math.min(2, K), K + 2)]);
  const varsOf = (t: Ty | "bool") => vars.filter(([, vt]) => vt === t).map(([n]) => n);
  /** the integers of the handler: parameters and variables of N and M */
  const intsOf = (params: [string, Ty][]) => [...params.filter(([, t]) => t !== "E").map(([n]) => n), ...varsOf("N"), ...varsOf("M")];
  /** a value of type t: a parameter, a variable, a constant, or for an integer a sum or difference (which may leave
   *  the range: a runtime error) */
  const valueOf = (t: Ty, params: [string, Ty][]): string => {
    const ps = params.filter(([, pt]) => pt === t).map(([n]) => n);
    const vs = varsOf(t);
    if (t === "E") return r.pick([...ps, ...vs, "A", "B", "C"]);
    const is = intsOf(params);
    const x = r.next();
    if (is.length && x < 0.12) return `${r.pick(is)} + 1`;
    if (is.length && x < 0.2) return `${r.pick(is)} - ${r.int(1, 2)}`;
    if (is.length >= 2 && x < 0.27) return `${r.pick(is)} + ${r.pick(is)} - ${at(r.int(0, K))}`;
    return r.pick([...ps, ...vs, at(r.int(0, K))]);
  };
  /** with `edge`: an argument of an external, one step around the edge, on one side or the other, or through it and back */
  const argOf = (is: string[]): string => {
    const x = e.pick([...is, "w"]), y = e.pick([...is, "w"]);
    return e.pick([x, `-${x}`, `${x} + 1`, `${x} - 1`, `-${x} + ${e.int(1, 3)}`, `-(${x} + 1)`, `${x} + ${y}`, `${x} - ${y}`, `${x} + ${x} - ${x}`, `${x} + 2 - ${e.int(1, 2)}`]);
  };
  /** the sum of two integers of N compares with a constant of twice the base */
  const twice = edge ? ` + ${at(0)}` : "";
  const cond = (params: [string, Ty][]): string => {
    const cs: string[] = [];
    for (const [p, t] of params) {
      if (t !== "E") cs.push(`${p} == ${at(r.int(0, K))}`, `${p} < ${at(r.int(1, K))}`, `${p} >= ${at(r.int(0, K))}`);
      else cs.push(`${p} == A`, `${p} != B`, ...varsOf("E").map((v) => `${p} == ${v}`));
      if (t === "N" && external) cs.push(`chk(${p})`);
    }
    for (const v of [...varsOf("N"), ...varsOf("M")]) cs.push(`${v} == ${at(r.int(0, K))}`, `${v} < ${at(r.int(1, K))}`);
    const is = intsOf(params);
    if (is.length >= 2) cs.push(`${is[0]} + ${is[1]} > ${edge ? r.int(1, 2 * K) + twice + twice : r.int(1, 2 * K)}`, `${is[0]} - ${is[1]} == ${r.int(-1, 1)}`, `${is[0]} <= ${is[1]}`);
    for (const v of varsOf("E")) cs.push(`${v} == A`, `${v} != C`);
    for (const v of varsOf("bool")) cs.push(v, `not ${v}`);
    if (edge && external) for (let i = 0; i < cs.length + 2; i += 2) cs.push(e.chance(0.7) ? `chk(${argOf(is)})` : `two(${argOf(is)}, ${argOf(is)})`);
    if (edge && is.length) cs.push(`w < -${is[0]} + 1`, `w + ${is[0]} == 0`);
    if (!cs.length) return "true";
    return r.chance(0.25) ? `${r.pick(cs)} and ${r.pick(cs)}` : r.pick(cs);
  };
  const store = (params: [string, Ty][]): string[] => {
    const out: string[] = [];
    for (const [v, t] of vars) {
      if (!r.chance(0.35)) continue;
      if (t === "bool") out.push(`${v} = ${r.pick(["true", "false", `not ${v}`])}`);
      else out.push(`${v} = ${valueOf(t === "E" ? "E" : r.pick<Ty>(["N", "M"]), params)}`);
    }
    if (edge && e.chance(0.3)) { const is = intsOf(params); if (is.length) out.push(`w = -${e.pick(is)}${e.pick(["", "", "", " + 1", " - 1"])}`); }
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
      return [`if ${p} == ${at(r.int(2, K - 1))} { send cli!Err } else { ${body.join("  ")} }`];
    }
    if (trap === "sum") {
      const p = ps.find(([, t]) => t === "N")![0];
      const c = r.int(K + 1, 2 * K - 1);
      return [`if b + ${p} == ${edge ? at(c - K) + ` + ${at(K)}` : c} and b != ${p} { send cli!Err } else { ${body.join("  ")} }`, `b = ${p}`];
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
  const lowOf = (ty: string) => (ty === "N" ? at(0) : ty === "M" ? M.slice(4, M.indexOf("..")) : ty.slice(4, ty.indexOf("..")));
  const component = [
    "component Impl for S {",
    ...vars.map(([n, t]) => `  var ${n}: ${tyName(n, t)}${t === "E" ? " = A" : t === "bool" ? " = false" : ` = ${lowOf(tyName(n, t))}`}`),
    ...(edge ? [`  var w: int[${-(base + K)}..${-base}]`] : []),
    ...handlers,
    "}",
    "",
  ].join("\n");
  return { seed, service, component };
}
