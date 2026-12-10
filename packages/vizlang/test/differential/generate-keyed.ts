// Generator of small random programs with the 0.1 forms of F1 and F2, for the differential test of keyed programs
// (run-keyed.ts): the checker (src/check/keyed.ts) against the reference with 1, 2 and 3 concrete instances.
//
// Two shapes, one opaque type K:
//   - a `per id: K` component: a provides port keyed by the instance key, a requires port keyed by K with `max` (or
//     with `key exchange`), `new`, sometimes `dedup` and faults. A counter of the instance's conversations gives the
//     per-instance bug of AT1: a branch taken only in the instance's second conversation;
//   - a component without `per`: a provides port keyed by K with `max`, whose openings beyond it are refused
//     (`cli~Refused`), and a requires port keyed by K, sometimes with a smaller `max` than the client's (so that the
//     component opens one conversation too many), and `for each` properties.
// Properties mix the 0.x forms with `first … precedes each` (AT6: the first stored value against a later one) and,
// without `per`, `for each k:`.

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

export interface GeneratedKeyed { seed: number; per: boolean; service: string; component: string }

export function generateKeyed(seed: number): GeneratedKeyed {
  const r = rng(seed);
  const per = r.chance(0.6);
  const exchange = per && r.chance(0.3);
  const cycle = r.chance(0.5); // the client's conversation goes back to Idle instead of ending
  // without `per` the peer chooses every key, and the reference lists every concrete one: there the value that
  // Open carries is an int, so that the reference's states stay few
  // with `per` the reference runs up to 3 instances, whose states multiply: there faults come without fields
  const faults = r.chance(per ? 0.3 : 0.2);
  const openField = r.chance(per ? (faults ? 0.25 : 0.6) : 0.5); // Open carries a value (a K with `per`, else an int)
  const askField = openField && r.chance(0.6); // Ask carries it on
  const V = per ? "K" : "int[0..1]";
  const dedup = r.chance(faults ? 0.15 : 0.3);
  const loss = faults ? r.int(0, 1) : 0;
  const dup = faults ? r.int(loss ? 0 : 1, 1) : 0;
  const cliMax = per || faults ? 1 : r.int(1, 2);
  const upMax = per ? r.int(1, 2) : r.chance(0.4) ? 1 : cliMax;
  const bug = r.chance(0.4); // the per-instance bug: Err in the second conversation

  const props: string[] = [];
  const prop = (s: string) => props.push(`  property p${props.length + 1}: ${s}`);
  const cliK = per ? "cli" : "cli[k]";
  const upK = per || exchange ? "up" : "up[k]";
  const pool = [
    () => prop("never cli!Err"),
    () => prop(`at_most ${r.int(1, 2)} up!Ask`),
    () => prop("cli?Open precedes up!Ask"),
    () => prop("after cli?Open respond cli!Done or cli!Err"),
    () => prop("per cli?Open: at_most 1 up!Ask"),
    ...(openField && askField ? [
      () => prop("first cli?Open(v) precedes each up!Ask(v)"),
      () => prop("cli?Open(v) precedes each up!Ask(v)"),
    ] : []),
    ...(!per ? [
      () => prop("never cli~Refused"),
      () => prop(`at_most ${r.int(1, 2)} cli~Refused`),
      () => prop(`for each k: at_most 1 ${cliK}!Done`),
      () => prop(`for each k: ${cliK}?Open precedes ${upK}!Ask`),
      ...(openField && askField ? [() => prop(`for each k: first ${cliK}?Open(v) precedes each ${upK}!Ask(v)`)] : []),
    ] : []),
  ];
  const n = r.int(1, 2);
  for (let k = 0; k < n; k++) r.pick(pool)();

  const service = [
    "type K = opaque",
    "contract Req {",
    "  key id: K",
    `  message Open${openField ? `(v: ${V})` : ""}`,
    "  message Done",
    "  message Err",
    "  queue 1",
    `  protocol { initial Idle  Idle ? Open -> Busy  Busy ! Done -> ${cycle ? "Idle" : "End"}  Busy ! Err -> End }`,
    "}",
    "contract Up {",
    exchange ? "  key exchange" : "  key r: K",
    `  message Ask${askField ? `(w: ${V})` : ""}`,
    "  message Ans",
    "  queue 1",
    "  protocol { initial Idle  Idle ? Ask -> Wait  Wait ! Ans -> Fin }",
    "}",
    "service S {",
    `  provides cli: Req${per ? "" : ` max ${cliMax}`}${dedup ? " dedup" : ""}`,
    `  requires up: Up${exchange ? "" : ` max ${upMax}`}`,
    ...props,
    ...(faults ? [`  faults { loss ${loss}, dup ${dup} }`] : []),
    "}",
  ].join("\n") + "\n";

  const askArgs = askField ? "(v)" : "";
  const openParams = openField ? "(v)" : "";
  const component = per
    ? [
        "component C for S per id: K {",
        "  var mine: K",
        "  var n: int[0..2]",
        `  on cli?Open${openParams} {`,
        bug ? "    if n == 1 { send cli!Err } else {" : "    if true {",
        "      mine = new",
        `      send up${exchange ? "" : "[mine]"}!Ask${askArgs}`,
        "    }",
        "    if n < 2 { n = n + 1 }",
        "  }",
        `  on up${exchange ? "" : "[x]"}?Ans {`,
        `    ${exchange ? "if true" : "if x == mine"} { send cli!Done } else { send cli!Err }`,
        "  }",
        "}",
      ]
    : [
        "component C for S {",
        "  var last: K",
        `  on cli[c]?Open${openParams} {`,
        "    last = c",
        `    send up[c]!Ask${askArgs}`,
        "  }",
        "  on up[x]?Ans {",
        bug ? "    if x == last { send cli[x]!Err } else { send cli[x]!Done }" : "    send cli[x]!Done",
        "  }",
        "}",
      ];
  return { seed, per, service, component: component.join("\n") + "\n" };
}
