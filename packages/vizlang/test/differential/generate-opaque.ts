// Generator of small random services and components for gate G1 of docs/design/item5-proof.md: engine E4 on opaque
// values, against the default engine. One or two opaque types, small integers and an enum. Messages with two or more
// fields of one opaque type are common; the component stores values, compares them with == and != (with each other and
// with none), adds integers, forwards values to a backend and sends them back; the properties bind opaque values
// (`precedes each`, `respond`, one or two names); faults, up to two copies, also on the backend's port. About 0.4 of
// the pairs carry a trap: a branch that sends Err, under never cli!Err, taken only when two fields of one message
// differ or agree, when a value arrives again, when a third distinct value arrives, or when a stored value and an
// integer meet.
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
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p: number) => next() < p,
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)],
  };
}

type Ty = "T" | "U" | "N" | "E";
type Param = [string, Ty];
export interface Generated { seed: number; service: string; component: string;
  /** the backend may have two messages in flight that were copied, or one copied twice: the messages' ids then split
   *  E4's skeletons, and gate G3 is not compared (open item O7 of docs/design/item5-proof.md) */
  copies: boolean }

export function generateOpaque(seed: number): Generated {
  const r = rng(seed);
  /** about 0.4 of the pairs keep to properties and answers that a sound component can meet, so that proofs are common */
  const calm = r.chance(0.4);
  const trap = r.chance(calm ? 0.2 : 0.5) ? r.pick(["fields-differ", "fields-agree", "again", "third", "with-int"] as const) : null;
  const twoTypes = r.chance(0.3), backend = r.chance(0.5), external = r.chance(0.25);
  const K = r.int(1, 3);
  const others: Ty[] = ["N", "E", ...(twoTypes ? ["U" as const] : [])];

  // ---- messages: the request has one to three fields, the first of type T; often two of type T
  const req: Ty[] = ["T"];
  if (r.chance(0.6) || trap === "fields-differ" || trap === "fields-agree") req.push("T");
  if (trap === "with-int") req.push("N");
  else if (r.chance(0.4)) req.push(r.pick(others));
  const small = (max: number): Ty[] => Array.from({ length: r.int(0, max) }, () => (r.chance(0.7) ? "T" : r.pick(others)));
  const ok = small(2), ask = backend ? small(2) : [], yes = backend ? small(2) : [];
  const fields = (fs: Ty[]) => (fs.length ? `(${fs.map((t, i) => `${t.toLowerCase()}${i}: ${t}`).join(", ")})` : "");

  // ---- properties
  interface Ev { name: string; fields: Ty[] }
  const events: Ev[] = [
    { name: "cli?Req", fields: req }, { name: "cli!Ok", fields: ok }, { name: "cli!Err", fields: [] },
    ...(backend ? [{ name: "be!Ask", fields: ask }, { name: "be?Yes", fields: yes }, { name: "be?No", fields: [] }] : []),
  ];
  /** A and B with one or two names bound to opaque fields of the same types on both sides, or null */
  const bound = (a: Ev, b: Ev): [string, string] | null => {
    const left = a.fields.map((_t, i) => i).filter((i) => a.fields[i] === "T" || a.fields[i] === "U");
    const pa: (string | null)[] = a.fields.map(() => null), pb: (string | null)[] = b.fields.map(() => null);
    let n = 0;
    for (let j = 0; j < b.fields.length && n < 2; j++) {
      const c = left.filter((i) => a.fields[i] === b.fields[j] && pa[i] === null);
      if (!c.length || (n && r.chance(0.5))) continue;
      pa[r.pick(c)] = pb[j] = `x${n++}`;
    }
    const text = (e: Ev, p: (string | null)[]) => `${e.name}(${p.map((x) => x ?? "_").join(", ")})`;
    return n ? [text(a, pa), text(b, pb)] : null;
  };
  const props: string[] = [];
  const kept = ["after cli?Req respond cli!Ok or cli!Err", "cli?Req precedes each cli!Ok or cli!Err", "per cli?Req: at_most 1 cli!Ok", "cli?Req precedes cli!Ok"];
  for (let k = r.int(1, 3); k > 0; k--) {
    const a = r.pick(events), b = r.pick(events.filter((e) => e !== a));
    const natural = bound(events[0], r.pick([events[1], backend ? events[3] : events[1]]));
    if (calm) { props.push(natural && r.chance(0.6) ? `${natural[0]} precedes each ${natural[1]}` : r.pick(kept)); continue; }
    const p = r.chance(0.5) && natural ? natural : bound(a, b);
    if (p && r.chance(0.8)) { props.push(r.chance(0.7) ? `${p[0]} precedes each ${p[1]}` : `after ${p[0]} respond ${p[1]}`); continue; }
    props.push(r.pick([
      `at_most ${r.int(1, 3)} ${a.name}`, `${a.name} precedes ${b.name}`, `per ${a.name}: at_most ${r.int(1, 2)} ${b.name}`,
      ...kept, `after ${a.name} never ${b.name}`,
    ]));
  }
  const loss = r.chance(calm ? 0.1 : 0.2) ? 1 : 0, dup = r.chance(calm ? 0.15 : 0.3) ? r.int(1, 2) : 0, beQueue = backend && r.chance(0.2) ? 2 : 1;
  const service = [
    "type T = opaque", ...(twoTypes ? ["type U = opaque"] : []), `type N = int[0..${K}]`, "type E = enum { A, B }",
    "contract C {", `  message Req${fields(req)}`, `  message Ok${fields(ok)}`, "  message Err",
    `  queue ${r.chance(0.85) ? 1 : 2}`, "  protocol { initial I  I ? Req -> W  W ! Ok -> I  W ! Err -> I }", "}",
    ...(backend ? [
      "contract B {", `  message Ask${fields(ask)}`, `  message Yes${fields(yes)}`, "  message No",
      ...(r.chance(0.4) ? ["  idempotent Ask"] : []), `  queue ${beQueue}`, "  protocol { initial R  R ? Ask -> W  W ! Yes -> R  W ! No -> R }", "}",
    ] : []),
    "service S {", "  provides cli: C", ...(backend ? ["  requires be: B"] : []), ...(external ? ["  external chk(x: T): bool"] : []),
    ...props.map((p, i) => `  property p${i}: ${p}`), ...(trap ? ["  property trap: never cli!Err"] : []),
    "  goal g: reach cli!Ok", ...(loss || dup ? [`  faults { loss ${loss}, dup ${dup} }`] : []), "}", "",
  ].join("\n");

  // ---- component
  const vars: Param[] = [["a", "T"]];
  if (trap === "third" || r.chance(0.5)) vars.push(["b", "T"]);
  if (twoTypes && r.chance(0.6)) vars.push(["u", "U"]);
  if (trap === "with-int" || r.chance(0.4)) vars.push(["n", "N"]);
  if (r.chance(0.3)) vars.push(["e", "E"]);
  const named = (ps: Param[], t: Ty) => [...ps, ...vars].filter(([, x]) => x === t).map(([x]) => x);
  const value = (t: Ty, ps: Param[]): string => {
    const own = ps.filter(([, x]) => x === t).map(([x]) => x);
    if (t === "E") return r.pick([...named(ps, "E"), "A", "B"]);
    if (t === "N") { const xs = named(ps, "N"); return xs.length && r.chance(0.2) ? `${r.pick(xs)} ${r.pick(["+", "-"])} 1` : r.pick([...xs, String(r.int(0, K))]); }
    // a value the handler received, mostly: a variable may be none, which cannot be sent
    if (own.length && r.chance(calm ? 0.97 : 0.8)) return calm ? own[0] : r.pick(own);
    return r.pick([...named(ps, t), "none"]);
  };
  const cond = (ps: Param[]): string => {
    const cs: string[] = [];
    for (const t of ["T", "U"] as const) {
      const xs = named(ps, t);
      for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) cs.push(`${xs[i]} == ${xs[j]}`, `${xs[i]} != ${xs[j]}`);
      for (const x of xs) if (vars.some(([v]) => v === x)) cs.push(`${x} == none`, `none != ${x}`);
    }
    for (const x of named(ps, "N")) cs.push(`${x} < ${r.int(1, K)}`, `${x} + 1 == ${r.int(1, K + 1)}`);
    for (const x of named(ps, "E")) cs.push(`${x} == A`);
    if (external) for (const x of ps.filter(([, t]) => t === "T")) cs.push(`chk(${x[0]})`);
    if (!cs.length) return "true";
    return r.chance(0.3) ? `${r.pick(cs)} ${r.pick(["and", "or"])} ${r.pick(cs)}` : r.pick(cs);
  };
  const store = (ps: Param[]) => vars.filter(() => r.chance(0.4)).map(([v, t]) => `${v} = ${value(t, ps)}`);
  const send = (what: string, fs: Ty[], ps: Param[]) => `send ${what}${fs.length ? `(${fs.map((t) => value(t, ps)).join(", ")})` : ""}`;
  const answer = (ps: Param[], a: () => string, b: () => string, depth = 0): string => {
    if (!calm && r.chance(0.03)) return "";
    if (depth < 2 && r.chance(0.5)) return `if ${cond(ps)} { ${[...store(ps), a()].join("  ")} } else { ${answer(ps, a, b, depth + 1)} }`;
    return [...(depth ? [] : store(ps)), r.chance(0.75) ? a() : b()].join("  ");
  };
  const params = (fs: Ty[]): Param[] => fs.map((t, i) => [`p${i}`, t]);
  const on = (what: string, ps: Param[], body: string) => `  on ${what}${ps.length ? `(${ps.map(([x]) => x).join(", ")})` : ""} { ${body} }`;
  const okSend = (ps: Param[]) => () => send("cli!Ok", ok, ps);
  const err = (ps: Param[]) => (trap ? okSend(ps) : () => "send cli!Err"); // with a trap, only the trap sends Err
  const pr = params(req), py = params(yes);
  let body = answer(pr, backend ? () => send("be!Ask", ask, pr) : okSend(pr), err(pr));
  const branch = (c: string) => `if ${c} { send cli!Err } else { ${body} }`;
  if (trap === "fields-differ") body = branch("p0 != p1");
  else if (trap === "fields-agree") body = branch("p0 == p1");
  else if (trap === "again") body = `${branch("p0 == a")}  a = p0`;
  else if (trap === "third") body = `${branch("a != none and b != none and a != b and p0 != a and p0 != b")}  if a == none { a = p0 } else { if b == none { b = p0 } }`;
  else if (trap === "with-int") body = `${branch(`p0 == a and n + p${req.length - 1} == ${r.int(1, 2 * K)}`)}  a = p0  n = p${req.length - 1}`;
  const component = [
    "component Impl for S {",
    ...vars.map(([v, t]) => `  var ${v}: ${t}${t === "N" ? " = 0" : t === "E" ? " = A" : r.chance(0.5) ? " = none" : ""}`),
    on("cli?Req", pr, body),
    ...(backend ? [on("be?Yes", py, answer(py, okSend(py), err(py))), on("be?No", [], answer([], err([]), okSend([])))] : []),
    "}", "",
  ].join("\n");
  return { seed, service, component, copies: backend && dup > 0 && (dup > 1 || beQueue > 1) };
}
