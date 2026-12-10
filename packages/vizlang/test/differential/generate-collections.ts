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
