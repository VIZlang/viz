// Small random programs with brokers, for the gates G2 and G3 of docs/design/item3-proof.md (section 14): the variants of
// the contract that the conditions of section 2.2 tell apart, sends on the port from other handlers and to other
// conversations, handlers that do not reply, `dedup` with `dead_letter`, ordered and integer bodies, `loss`, `dup`,
// `reorder`, `order none`, a second port (a broker's, a keyed one or a plain one), collections, `for` loops whose order
// matters, `pure` externals, runs cut past 12 external results, and time.

/** mulberry32: a small deterministic generator */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (p: number) => next() < p, pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)] };
}

export interface BrokerProgram { seed: number; svc: string; comp: string; /** what the program has, for the count of what was met */ has: string[] }

/** The program of `seed`. `time`, `loss`: how often it has time, or a `loss` budget on the port; `small`: the least types. */
export function generateBroker(seed: number, { time = 0.15, loss = 0.2, small = false } = {}): BrokerProgram {
  const r = rng(seed * 7919 + 13);
  const has: string[] = [];
  const maybe = (p: number, what: string): boolean => { const y = r.chance(p); if (y) has.push(what); return y; };
  const body = small ? r.pick(["int[0..0]", "int[0..0]", "int[0..1]", "opaque"]) : r.pick(["opaque", "opaque", "ordered", "int[0..1]"]);
  has.push(`body ${body}`);
  const shape = r.pick(["deliver", "deliver", "deliver", "deliver", "loop", "stop", "names"]);
  has.push(`contract ${shape}`);
  const orderNone = maybe(0.1, "order none"), timed = maybe(time, "time"), timeout = timed && maybe(0.3, "contract timeout");
  const nack = shape !== "loop" || r.chance(0.5);
  const max = r.chance(small ? 0.1 : 0.55) ? 2 : 1;
  has.push(`max ${max}`);
  const queue = r.chance(0.15) ? 2 : 1;
  const [S0, S1] = shape === "names" ? ["Idle", "Busy"] : ["Ready", "Working"];
  const contract = [
    "contract Deliver {", "  key m: MsgKey", "  message Job(b: Body)", "  message Ack", ...(nack ? ["  message Nack"] : []), ...(shape === "stop" ? ["  message Stop"] : []),
    `  queue ${queue}`, ...(orderNone ? ["  order none"] : []),
    `  protocol { initial ${S0}  ${S0} ? Job -> ${S1}  ${S1} ! Ack -> ${shape === "loop" ? S0 : "Done"}${nack ? `  ${S1} ! Nack -> ${S0}` : ""}` +
      `${shape === "stop" ? `  ${S0} ? Stop -> Done` : ""}${timeout ? `  ${S1} after 10ms ! ${nack ? "Nack" : "Ack"} -> Done` : ""} }`,
    "}"];
  const dedup = maybe(0.3, "dedup");
  const faults: string[] = [];
  const dead = nack && r.chance(0.7) ? r.pick([1, 2, 2, 3]) : 0;
  faults.push("redeliver on jobs");
  has.push("redeliver");
  if (dead) { faults.push(`dead_letter ${dead} on jobs`); has.push("dead_letter"); }
  if (maybe(loss, "loss")) faults.push("loss 1 on jobs");
  if (maybe(0.2, "dup")) faults.push("dup 1 on jobs");
  if (!orderNone && maybe(0.08, "reorder")) faults.push("reorder 1 on jobs");
  const second = r.pick(["none", "none", "none", "plain", "broker", "keyed"]);
  has.push(`second port ${second}`);
  if (second === "broker") faults.push("redeliver on more");
  const pure = maybe(0.15, "pure"), cut = maybe(0.05, "a long run"), cutArg = cut ? ", n: int[0..12]" : "";
  // the component
  const vars: string[] = [], reads = { last: false, seen: false, set: false };
  const use = (k: keyof typeof reads, decl: string) => { if (!reads[k]) vars.push(`  var ${decl}`); reads[k] = true; };
  const ok = () => (cut ? `ok(b, 0)` : "ok(b)");
  const cond = (): string => r.pick([
    () => ok(), () => ok(),
    () => { use("last", "last: MsgKey"); return "last == m"; },
    () => { use("last", "last: MsgKey"); return "last == none"; },
    () => { use("seen", "seen: Body"); return "seen == b"; },
    ...(body === "ordered" ? [() => { use("seen", "seen: Body"); return "seen != none and b < seen"; }] : []),
    () => { use("set", "held: set MsgKey max 2"); return "m in held"; },
  ])();
  const change = (): string => r.pick([
    () => "",
    () => { use("last", "last: MsgKey"); return "last = m  "; },
    () => { use("seen", "seen: Body"); return "seen = b  "; },
    () => { use("set", "held: set MsgKey max 2"); return "if size(held) < 2 or m in held { add m to held }  "; },
    () => { use("set", "held: set MsgKey max 2"); return "remove m from held  "; },
    () => { use("set", "held: set MsgKey max 2"); use("last", "last: MsgKey"); has.push("a loop whose order matters"); return "for x in held { last = x }  "; },
  ])();
  const reply = (): string => r.pick(["send jobs[m]!Ack", "send jobs[m]!Ack", ...(nack ? ["send jobs[m]!Nack", "send jobs[m]!Nack"] : []), "noreply"]).replace("noreply", () => { has.push("no reply"); return ""; });
  const elsewhere = (): string => { use("last", "last: MsgKey"); has.push("a reply in another conversation"); return `if last != none { send jobs[last]!${nack && r.chance(0.5) ? "Nack" : "Ack"} }`; };
  const job = cut ? `if ${Array.from({ length: 13 }, (_x, i) => `ok(b, ${i})`).join(" or ")} { ${reply()} } else { ${reply()} }`
    : r.chance(0.12) ? `${change()}${elsewhere()}`
      : r.chance(0.3) ? `${change()}${reply()}` : `${change()}if ${cond()} { ${change()}${reply()} } else { ${change()}${reply()} }`;
  const handlers = [`  on jobs[m]?Job(b) { ${job} }`];
  if (shape === "stop") handlers.push("  on jobs[m]?Stop { }");
  if (second === "plain") handlers.push(`  on more?Go { ${r.chance(0.4) ? elsewhere() + "  " : ""}send more!Ok }`);
  if (second === "broker") handlers.push(`  on more[m]?Job(b) { ${r.chance(0.3) ? change() : ""}send more[m]!Ack }`);
  if (second === "keyed") handlers.push(`  on more[m]?Go { ${r.chance(0.4) ? elsewhere() + "  " : ""}send more[m]!Ok }`);
  const timer = timed && r.chance(0.7);
  if (timer) handlers.push(`  on T { ${r.chance(0.4) ? elsewhere() : ""} }`), handlers[0] = handlers[0].replace("{ ", "{ start T after 5ms  ");
  // the properties
  const pool = [
    "property a: at_most 1 jobs!Ack", "property a: at_most 2 jobs?Job", "property a: after jobs?Job respond jobs!Ack",
    "property a: for each k: at_most 1 jobs[k]?Job", "property a: for each k: jobs[k]?Job precedes jobs[k]!Ack", "property a: never jobs~Refused",
    "property a: for each k: after jobs[k]?Job respond jobs[k]!Ack", "goal a: reach jobs!Ack", "goal a: reach jobs?Job, jobs?Job",
    ...(dead ? ["property a: never jobs~DeadLetter", ...(shape === "stop" ? [] : ["property a: jobs?Job(b) precedes each jobs~DeadLetter(b)"]), "goal a: reach jobs~DeadLetter"] : []),
    ...(nack ? ["property a: after jobs!Nack never jobs!Ack", "property a: at_most 2 jobs!Nack"] : []),
  ];
  const props = r.chance(0.35) ? [r.pick(pool)] : r.chance(0.5) ? [r.pick(pool), r.pick(pool).replace(" a:", " c:")] : [];
  const svc = [
    "type MsgKey = opaque", `type Body = ${body}`, ...contract,
    ...(second === "plain" ? ["contract More { message Go  message Ok  queue 1  protocol { initial I  I ? Go -> X  X ! Ok -> E } }"] : []),
    ...(second === "keyed" ? ["contract More { key m: MsgKey  message Go  message Ok  queue 1  protocol { initial I  I ? Go -> X  X ! Ok -> E } }"] : []),
    "service W {", `  provides jobs: Deliver max ${max}${dedup ? " dedup" : ""}`,
    ...(second === "none" ? [] : [`  provides more: ${second === "broker" ? "Deliver max 1" : second === "keyed" ? "More max 1" : "More"}`]),
    `  external ${pure ? "pure " : ""}ok(b: Body${cutArg}): bool`,
    ...(timed ? ["  time { timer lag 1ms }"] : []),
    `  faults { ${faults.join(", ")} }`, ...props.map((p) => `  ${p}`), "}"].join("\n") + "\n";
  const comp = ["component C for W {", ...vars, ...(timer ? ["  timer T"] : []), ...handlers, "}"].join("\n") + "\n";
  return { seed, svc, comp, has };
}

/** A program of these generators with a contract that takes a second job before the reply to the first one: what `redeliver` and `dead_letter`
 *  refuse (`type.broker_second_message`). */
export const secondJob = (svc: string): string => {
  const out = svc.replace(/(protocol \{ initial \w+  \w+ \? Job -> (\w+))/, "$1  $2 ? Job -> $2");
  if (out === svc) throw new Error("broker-random: no contract with a job");
  return out;
};

/** The program of `seed` on a contract beyond `Deliver` (docs/design/f9-redelivery-proof.md, section 5): several replies in one
 *  handling, a reply after another, a component that may send first, several jobs in one conversation, each after the reply to the one before. */
export function generateReplies(seed: number): BrokerProgram {
  const r = rng(seed * 6_007 + 29);
  const has: string[] = [];
  const maybe = (p: number, what: string): boolean => { const y = r.chance(p); if (y) has.push(what); return y; };
  // the contract: from each state, the component's replies and the state each leads to
  const shape = r.pick(["after", "after", "nacks", "either", "first", "jobs"]);
  has.push(`contract ${shape}`);
  const back = r.pick(["Ready", "Done"]);
  const moves = ({
    after: [["Working", "Ack After"], ["Working", "Nack Ready"], ["After", `Nack ${back}`], ...(r.chance(0.5) ? [["After", "Ack Done"] as [string, string]] : [])],
    nacks: [["Working", "Ack Done"], ["Working", "Nack Working"]],
    either: [["Working", "Ack Done"], ["Working", "Nack Left"], ["Left", "Ack Done"], ["Left", `Nack ${back}`]],
    first: [["Ready", "Hello Said"], ["Said", "Ack Done"], ["Said", "Nack Ready"], ["Working", "Ack Done"], ["Working", "Nack Ready"]],
    jobs: [["Working", "Ack Next"], ["Working", "Nack Ready"]],
  } as Record<string, [string, string][]>)[shape];
  const from = (s: string) => moves.filter(([x]) => x === s).map(([, y]) => y.split(" ") as [string, string]);
  const int = r.pick(["int[0..0]", "int[0..0]", "int[0..1]"]), keys = shape === "first" && seed % 2 === 0, queue = r.pick([2, 3]);
  const orderNone = maybe(0.15, "order none"), dedup = maybe(0.25, "dedup"), other = shape === "first" || maybe(0.35, "a reply from another handler");
  const faults: string[] = [], dead = r.pick([0, 1, 1, 2, 2, 2]);
  faults.push("redeliver on jobs");
  if (dead) { faults.push(`dead_letter ${dead} on jobs`); has.push("dead_letter"); }
  const loss = maybe(0.6, "loss") ? r.pick(["1", "1", "2", "any"]) : null;
  if (loss) faults.push(`loss ${loss} on jobs`);
  if (maybe(0.2, "dup")) faults.push("dup 1 on jobs");
  // a run of replies from a state, one at least on the way out most of the time
  const replies = (s: string, key: string): string => {
    let text = "";
    for (let i = 0; i < 3 && s !== "Done"; i++) {
      const next = from(s);
      if (!next.length || (s === "Ready" && i > 0) || r.chance(i === 0 ? 0.1 : 0.25)) break;
      const [m, to] = r.pick(next);
      text += `send jobs[${key}]!${m}  `;
      s = to;
    }
    return text;
  };
  const vars = ["  var last: MsgKey"], cond = r.pick(["ok(b)", "ok(b)", "seen == b"]);
  // (where the component speaks first, half of the programs have the key of another job in the body, and speak to that one)
  if (keys || cond === "seen == b") vars.push(keys ? "  var seen: MsgKey" : "  var seen: Body = 0");
  const note = keys || cond === "seen == b" ? "seen = b  " : "", to = keys && r.chance(0.6) ? "seen" : "last";
  const job = r.chance(0.5) ? `${note}${replies("Working", "m")}` : `if ${cond} { ${note}${replies("Working", "m")}} else { ${note}${replies("Working", "m")}}`;
  const at = shape === "first" ? r.pick(["Ready", "Ready", "Said"]) : r.pick(["Working", ...(shape === "after" ? ["After", "After"] : shape === "either" ? ["Left"] : [])]);
  const handlers = [`  on jobs[m]?Job(b) { last = m  ${job} }`, ...(other ? [`  on more?Go { if ${to} != none { ${replies(at, to)}}  send more!Ok }`] : [])];
  const pool = [
    ...(dead ? ["never jobs~DeadLetter", "never jobs~DeadLetter", "jobs?Job(b) precedes each jobs~DeadLetter(b)", "jobs!Nack precedes each jobs~DeadLetter", "after jobs~DeadLetter never jobs?Job", "at_most 1 jobs~DeadLetter", "for each k: after jobs[k]!Ack never jobs[k]~DeadLetter"] : []),
    `at_most ${dead || 2} jobs?Job`, "after jobs!Nack never jobs!Ack", "at_most 2 jobs!Nack", "at_most 1 jobs!Ack", "for each k: after jobs[k]!Ack never jobs[k]?Job", "after jobs?Job respond jobs!Ack",
  ];
  const props = [`  property a: ${r.pick(pool)}`, ...(r.chance(0.4) ? [`  property c: ${r.pick(pool)}`] : []), ...(dead && r.chance(0.15) ? ["  goal g: reach jobs~DeadLetter"] : [])];
  const svc = [
    "type MsgKey = opaque", ...(keys ? [] : [`type Body = ${int}`]),
    "contract Deliver {", "  key m: MsgKey", `  message Job(b: ${keys ? "MsgKey" : "Body"})`, "  message Ack", "  message Nack", ...(shape === "first" ? ["  message Hello"] : []), `  queue ${queue}`, ...(orderNone ? ["  order none"] : []),
    `  protocol { initial Ready  Ready ? Job -> Working${shape === "jobs" ? "  Next ? Job -> Working" : ""}  ${moves.map(([s, y]) => `${s} ! ${y.replace(" ", " -> ")}`).join("  ")} }`, "}",
    ...(other ? ["contract More { message Go  message Ok  queue 1  protocol { initial I  I ? Go -> X  X ! Ok -> E } }"] : []),
    "service W {", `  provides jobs: Deliver max ${r.chance(0.1) ? 2 : 1}${dedup ? " dedup" : ""}`, ...(other ? ["  provides more: More"] : []), `  external ok(b: ${keys ? "MsgKey" : "Body"}): bool`,
    `  faults { ${faults.join(", ")} }`, ...props, "}"].join("\n") + "\n";
  return { seed, svc, comp: ["component C for W {", ...vars, ...handlers, "}"].join("\n") + "\n", has };
}
