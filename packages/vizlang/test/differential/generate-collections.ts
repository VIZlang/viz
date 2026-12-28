// Generator of small random programs with maps, sets, aggregates and `for` (F3), for the differential test of
// collections (run-collections.ts): the checker (src/check/keyed.ts, entries sorted, values renamed, one order for a
// loop that commutes) against the reference explorer (concrete values, every order of every loop).
//
// One shape: a provides port keyed by an opaque K with `max`, whose client puts, deletes and asks under its key. The
// component keeps a map K -> { n: int[0..1], f: bool } and a set of K, both small, and its handlers are drawn from a
// pool of statements on them: inserts (guarded by the size, or not, so that capacity_exceeded is reachable), field
// writes (of an entry that may be absent), removals, loops that commute and loops that do not, and conditions made of
// `in`, `size`, `exists`, `all`, `count` and `sum … where`.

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
    pick: <T>(xs: T[]): T => xs[Math.floor(next() * xs.length)],
  };
}

export interface GeneratedCollections { seed: number; service: string; component: string }

export function generateCollections(seed: number): GeneratedCollections {
  const r = rng(seed);
  // the reference's states grow with the product of these: two conversations only with one-entry collections
  const convs = r.chance(0.3) ? 2 : 1;
  const mapMax = convs === 2 ? 1 : r.int(1, 2);
  const setMax = convs === 2 ? 1 : r.int(1, 2);
  const cycle = r.chance(0.5); // a conversation goes back to Idle after its answer, instead of ending

  const cond = () => r.pick([
    "id in m",
    "id in s",
    `size(m) == ${r.int(0, mapMax)}`,
    "exists x in m: m[x].f",
    "all x in s: x in m",
    "(count x in m: m[x].n == 1) >= 1",
    "(sum x in m: m[x].n where m[x].f) == 1",
    "last == id",
    "c == 1",
  ]);
  const put = () => r.pick([
    "m[id] = { n: v, f: false }",
    `if size(m) < ${mapMax} or id in m { m[id] = { n: v, f: true } }`,
    "add id to s",
    `if size(s) < ${setMax} { add id to s }`,
    "for x in m { m[x].f = not m[x].f }",
    "for x in m { if m[x].n == 1 { m[x].f = true } }",
    "for x in m { last = x }",
    "for x in s { if x in m { c = m[x].n } }",
    "c = count x in m: m[x].f",
  ]);
  const del = () => r.pick([
    "remove m[id]",
    "remove id from s",
    "if id in m { m[id].f = true }",
    "m[id].n = 0",
    "for x in m { if m[x].f { remove m[x] } }",
    "for x in s { remove x from s }",
  ]);
  const stmts = (pool: () => string, n: number) => Array.from({ length: n }, pool).join("\n    ");

  const props: string[] = [];
  const prop = (s: string) => props.push(`  property p${props.length + 1}: ${s}`);
  const pool = [
    () => prop("never cli!Yes"),
    () => prop(`at_most ${r.int(1, 3)} cli!Ok`),
    () => prop("cli?Put precedes cli!Yes"),
    () => prop("after cli!Yes never cli!No"),
  ];
  for (let k = r.int(1, 2); k > 0; k--) r.pick(pool)();

  const back = cycle ? "Idle" : "Done";
  const service = `type K = opaque
type V = int[0..1]
contract C {
  key k: K
  message Put(v: V)
  message Del
  message Ask
  message Ok
  message Yes
  message No
  queue 1
  protocol {
    initial Idle
    Idle ? Put -> W1
    W1 ! Ok -> ${back}
    Idle ? Del -> W2
    W2 ! Ok -> ${back}
    Idle ? Ask -> W3
    W3 ! Yes -> ${back}
    W3 ! No -> ${back}
  }
}
service S {
  provides cli: C max ${convs}
${props.join("\n")}
}
`;
  const component = `component Impl for S {
  var m: map K -> { n: V, f: bool } max ${mapMax}
  var s: set K max ${setMax}
  var last: K
  var c: int[0..2] = 0
  on cli[id]?Put(v) {
    ${stmts(put, r.int(1, 3))}
    send cli[id]!Ok
  }
  on cli[id]?Del {
    ${stmts(del, r.int(1, 2))}
    send cli[id]!Ok
  }
  on cli[id]?Ask {
    if ${cond()} { send cli[id]!Yes } else { send cli[id]!No }
  }
}
`;
  return { seed, service, component };
}

/** Programs whose aggregates call externals (`--calls`): the calls are events, so properties of their outcomes see the order
 *  of the entries. A map and a set filled by the peer, then `Go`, whose handler evaluates one or two of these aggregates: in a
 *  condition, a value sent, assigned, put in an entry or given to an external, one in another, inside a loop, or beside a
 *  loop that commutes or does not. Some externals are `pure`, some bodies have a runtime error at some entries. */
export function generateCalls(seed: number): GeneratedCollections {
  const r = rng(seed * 7 + 3);
  const three = r.chance(0.15), mapMax = three ? 3 : 2, withSet = !three && r.chance(0.4), pure = () => (r.chance(0.3) ? "pure " : "");
  const test = (x: string) => r.pick([`m[${x}].f`, `not m[${x}].f`, `m[${x}].n == 1`, `m[${x}].n == 0`]);
  const call = (x: string) => r.pick([`ok(${x})`, `non(${x})`, `ok(${x})`, `lv(m[${x}].n)`]);
  /** a condition on the entry x of m, most of them with a call */
  const body = (x: string): string => r.pick([
    () => `(${test(x)} and ok(${x})) or (${test(x)} and non(${x}))`,
    () => `(m[${x}].f and ok(${x})) or (not m[${x}].f and non(${x}))`,
    () => `${test(x)} and ${call(x)}`,
    () => `${call(x)} or ${call(x)}`,
    () => `${test(x)} or ${call(x)}`,
    () => `${call(x)} and 1 / m[${x}].n == 1`,
    () => `${test(x)} and 1 / m[${x}].n == 1`,
    () => test(x),
  ])();
  let k = 0;
  const cond = (): string => {
    const x = `x${++k}`, y = `y${k}`;
    // with three entries, none in another: each loop has six orders
    if (three) return `exists ${x} in m: (${body(x)})`;
    return r.pick([
      () => `exists ${x} in m: (${body(x)})`,
      () => `exists ${x} in m: (exists ${y} in m: (${y} == ${x} and (${body(y)})))`,
      () => `all ${x} in m: (${body(x)})`,
      () => `(count ${x} in m: (${body(x)})) == ${r.int(0, 2)}`,
      () => `(sum ${x} in m: m[${x}].n where (${body(x)})) == ${r.int(0, 2)}`,
      () => `lv(count ${x} in m: (${body(x)}))`,
      () => withSet ? `exists ${x} in s: (${x} in m and (exists ${y} in m: (${y} != ${x} and ${call(y)})))` : `exists ${x} in m: (${test(x)} and (all ${y} in m: (${y} == ${x} or ${call(y)})))`,
      () => withSet ? `all ${x} in s: (${call(x).replace(/lv\(.*\)/, `ok(${x})`)})` : `(exists ${x} in m: (${body(x)})) and (all ${y} in m: (${body(y)}))`,
    ])();
  };
  const stmt = () => r.pick([
    () => `if ${cond()} { }`,
    () => `if ${cond()} { c = 1 }`,
    () => `if ${cond()} { send c!Yes  yes = true }`,
    () => { const x = `x${++k}`; return `c = count ${x} in m: (${body(x)})`; },
    () => { const x = `z${++k}`; return `for ${x} in m { if ${test(x)} { m[${x}].f = not m[${x}].f } }`; },
    () => { const x = `z${++k}`; return `for ${x} in m { if ${call(x)} { c = m[${x}].n } }`; },
    () => { const x = `z${++k}`; return three ? `c = size(m)` : `for ${x} in m { if m[${x}].f { m[${x}].f = ${cond()} } }`; },
  ])();
  const ev = () => r.pick(["ok(_)", "non(_)", "ok(_)", "non(_)", "lv(_)"]) + r.pick([" is true", " is true", " is false"]);
  const prop = () => r.pick([
    () => `after ${ev()} never ${ev()}`,
    () => `after ${ev()} never ${ev()}`,
    () => `${ev()} precedes ${ev()}`,
    () => `at_most ${r.int(1, 2)} ${ev()}`,
    () => "after ok(a) is true never non(a) is true".replace(/a\)/g, "_)"),
    () => "never c!Yes",
  ])();
  const put = r.pick(["size(m) < MAX or k in m", "size(m) < MAX", "(size(m) == 0 and h) or (size(m) == 1 and not h)", "(size(m) == 0 and not h) or (size(m) == 1 and h)"]).replace("MAX", String(mapMax));
  const stmts = [stmt(), ...(three || r.chance(0.5) ? [] : [stmt()])];
  const service = `type K = opaque
contract C {
  message Put(k: K, h: bool)
  message Go
  message Yes
  message No
  queue 1
  protocol {
    initial A0
${Array.from({ length: mapMax }, (_, i) => `    A${i} ? Put -> A${i + 1}`).join("\n")}
    A${mapMax} ? Go -> B
    B ! Yes -> Z
    B ! No -> Z
  }
}
service S {
  provides c: C
  external ${pure()}ok(k: K): bool
  external ${pure()}non(k: K): bool
  external ${pure()}lv(n: int[0..3]): bool
${(r.chance(0.5) ? [prop(), prop()] : [prop()]).map((p, i) => `  property p${i + 1}: ${p}`).join("\n")}
}
`;
  const component = `component Impl for S {
  var m: map K -> { n: int[0..2], f: bool } max ${mapMax}
${withSet ? "  var s: set K max 2\n" : ""}  var c: int[0..3] = 0
  var yes: bool = false
  on c?Put(k, h) {
    if ${put} { m[k] = { n: ${r.pick(["0", "1", "size(m)", "size(m)"])}, f: h }${withSet ? "  if size(s) < 2 { add k to s }" : ""} }
  }
  on c?Go {
    ${stmts.join("\n    ").replace(/send c!Yes {2}yes = true/g, "if not yes { send c!Yes  yes = true }")}
    if not yes { send c!No }
  }
}
`;
  return { seed, service, component };
}
