// Self-test of `always` properties (F4, AT7 of docs/design/0.1-language.md): `count` and `sum` with their bounds,
// `first` and `last`, `for each k:`, and what the typechecker rejects.
//   - AT7: a `sum` bound overrun is the violation bound_exceeded; a refund cap per key holds for a component that
//     checks it per key, and fails for one that checks it over all keys together.
import { check, runComponent } from "../src/check/oracle.js";

type R = ReturnType<typeof check>;
let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};
const show = (r: R) =>
  `${r.result}${"kind" in r && r.kind ? "/" + r.kind : ""}${"property" in r && r.property ? "/" + r.property : ""}${"states" in r ? ", " + r.states + " states" : ""}${"detail" in r ? ": " + r.detail : ""}`;
const errs = (r: R) => (r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : r.result);
/** viz run replays a counterexample and ends in the same violation */
const replays = (s: string, c: string, r: R) => {
  if (r.result !== "violation") return false;
  const x = runComponent(s, c, { trace: r.steps } as never) as { result: string; kind?: string; property?: string; message?: string };
  return x.result === "violation" && x.kind === r.kind && x.property === r.property ? x : false;
};

// ---- AT7 (1): a sum bound overrun
console.log("[a sum and its bound]");
const pay = (prop: string) => `
type Amt = int[1..3]
contract Pay {
  message Pay(a: Amt)
  message Accepted(a: Amt)
  message Refused
  queue 1
  protocol { initial I  I ? Pay -> W  W ! Accepted -> I  W ! Refused -> I }
}
service Till {
  provides cli: Pay
  property ${prop}
}
`;
const capped = `
component TillImpl for Till {
  var total: int[0..7]
  on cli?Pay(a) {
    if total + a <= 7 { total = total + a  send cli!Accepted(a) } else { send cli!Refused }
  }
}
`;
const uncapped = `
component TillImpl for Till {
  on cli?Pay(a) { send cli!Accepted(a) }
}
`;
{
  const s = pay("cap: always sum(cli!Accepted(a): a) bound 7 <= 7");
  const r = check(s, capped);
  line(r.result === "proved", `a component that caps the total at 7: ${show(r)}`);
  const r2 = check(s, uncapped);
  line(r2.result === "violation" && r2.kind === "property" && r2.property === "cap" && /bound_exceeded: sum\(cli!Accepted\(a\): a\) bound 7 is [89], outside -7\.\.7/.test(r2.detail ?? ""),
    `a component without the cap leaves the bound: ${show(r2)}`);
  const x = replays(s, uncapped, r2);
  line(!!x && /bound_exceeded/.test((x as { message?: string }).message ?? ""), `viz run replays it, with the same message (${x ? (x as { message?: string }).message : "no"})`);
  // the bound is part of the property: a sum that stays within it but breaks the comparison is the comparison
  const r3 = check(pay("cap: always sum(cli!Accepted(a): a) bound 100 <= 7"), uncapped);
  line(r3.result === "violation" && r3.property === "cap" && !/bound_exceeded/.test(r3.detail ?? ""), `with a wide bound, the comparison fails first: ${show(r3)}`);
  // count, and a constant times a term
  const r4 = check(pay("few: always 2 * count(cli!Accepted) bound 9 <= sum(cli!Accepted(a): a) bound 7 + 3"), capped);
  line(r4.result === "violation" && r4.property === "few", `2 * count <= sum + 3 fails after enough payments of 1: ${show(r4)}`);
  const r5 = check(pay("few: always count(cli!Accepted) bound 7 <= sum(cli!Accepted(a): a) bound 7"), capped);
  line(r5.result === "proved", `count <= sum, since every amount is at least 1: ${show(r5)}`);
}

// ---- AT7 (2): a refund cap per key
console.log("[a refund cap per key]");
const shop = `
type K = opaque
type Amt = int[1..3]
contract Order {
  key id: K
  message Capture(c: Amt)
  message Captured(c: Amt)
  message Refund(a: Amt)
  message Refunded(a: Amt)
  message Denied
  queue 1
  protocol {
    initial Idle
    Idle ? Capture  -> Capturing
    Capturing ! Captured -> Open
    Open ? Refund   -> Refunding
    Refunding ! Refunded -> Open
    Refunding ! Denied   -> Open
  }
}
service Shop {
  provides cli: Order max 2
  property cap: for each k: always sum(cli[k]!Refunded(a): a) bound 3 <= sum(cli[k]!Captured(c): c) bound 3
}
`;
const perKey = `
component ShopImpl for Shop {
  var orders: map K -> { cap: int[0..3], back: int[0..3] } max 2
  on cli[id]?Capture(c) { orders[id] = { cap: c, back: 0 }  send cli[id]!Captured(c) }
  on cli[id]?Refund(a) {
    if orders[id].back + a <= orders[id].cap { orders[id].back = orders[id].back + a  send cli[id]!Refunded(a) }
    else { send cli[id]!Denied }
  }
}
`;
const global = `
component ShopImpl for Shop {
  var orders: map K -> { cap: int[0..3], back: int[0..3] } max 2
  on cli[id]?Capture(c) { orders[id] = { cap: c, back: 0 }  send cli[id]!Captured(c) }
  on cli[id]?Refund(a) {
    // the cap over all orders together, not per order
    if (sum o in orders: orders[o].back) + a <= (sum o in orders: orders[o].cap) { orders[id].back = orders[id].back + a  send cli[id]!Refunded(a) }
    else { send cli[id]!Denied }
  }
}
`;
{
  const r = check(shop, perKey);
  // the count too: this search stores more states than one page of the store's columns holds (2^16)
  line(r.result === "proved" && r.states === 317_832, `refunds capped per order: ${show(r)}`);
  const r2 = check(shop, global);
  line(r2.result === "violation" && r2.kind === "property" && r2.property === "cap" && !/bound_exceeded/.test(r2.detail ?? "")
    && /for each k: always sum\(cli\[k\]!Refunded\(a\): a\) bound 3 <= sum\(cli\[k\]!Captured\(c\): c\) bound 3/.test(r2.detail ?? ""),
    `refunds capped over all orders: one order refunds more than it captured: ${show(r2)}`);
  line(!!replays(shop, global, r2), "viz run replays it");
}

// ---- first and last
console.log("[first and last]");
{
  const s = `
type V = int[0..3]
contract Feed {
  message Put(x: V)
  message Ok(x: V)
  queue 1
  protocol { initial I  I ? Put -> W  W ! Ok -> I }
}
service Gauge {
  provides cli: Feed
  property up: always last(cli!Ok(x): x) >= first(cli!Ok(x): x)
}
`;
  const rising = `
component G for Gauge {
  var top: int[0..3]
  on cli?Put(x) { top = max(top, x)  send cli!Ok(top) }
}
`;
  const echo = `
component G for Gauge {
  on cli?Put(x) { send cli!Ok(x) }
}
`;
  const r = check(s, rising);
  line(r.result === "proved", `the latest value never falls below the first: ${show(r)}`);
  const r2 = check(s, echo);
  line(r2.result === "violation" && r2.property === "up" && r2.steps.filter((x) => /cli!Ok/.test(JSON.stringify(x))).length === 2, `an echo falls below the first, at the second Ok: ${show(r2)}`);
  // a comparison that reads a none first or last is not judged: 'last < 0' cannot fail before any Ok…
  const r3 = check(s.replace("always last(cli!Ok(x): x) >= first(cli!Ok(x): x)", "always last(cli!Ok(x): x) + 1 > 0"), echo);
  line(r3.result === "proved", `a comparison of a none last is not judged: ${show(r3)}`);
  // …and a comparison of constants and counts is judged at every event
  const r4 = check(s.replace("always last(cli!Ok(x): x) >= first(cli!Ok(x): x)", "always count(cli?Put) bound 9 == count(cli!Ok) bound 9"), echo);
  line(r4.result === "violation" && r4.property === "up", `count(Put) == count(Ok) fails between a Put and its Ok: ${show(r4)}`);
}

// ---- what is rejected, and a port named always
console.log("[what is rejected]");
{
  const cases: [string, string, string][] = [
    ["a sum without a bound", "p: always sum(cli!Accepted(a): a) <= 7", "'sum' needs a bound"],
    ["a count without a bound", "p: always count(cli!Accepted) <= 7", "'count' needs a bound"],
    ["a sum without its value", "p: always sum(cli!Accepted(a)) bound 7 <= 7", "'sum' takes the value of a field"],
    ["a count with a value", "p: always count(cli!Accepted(a): a) bound 7 <= 7", "'count' counts events and takes no value"],
    ["a name the event does not bind", "p: always sum(cli!Accepted(a): b) bound 7 <= 7", "'b' is not bound by cli!Accepted"],
    ["a negative bound", "p: always sum(cli!Accepted(a): a) bound -1 <= 7", "a bound is at least 0"],
    ["a missing comparison", "p: always sum(cli!Accepted(a): a) bound 7", "expected a comparison"],
    ["a product of two amounts", "p: always count(cli!Accepted) bound 7 * count(cli!Accepted) bound 7 <= 7", "only a constant multiplies a term"],
    ["a keyed event without for each", "p: always count(cli!Accepted) bound 7 <= count(cli!Refused) bound 7", ""],
  ];
  for (const [what, prop, frag] of cases.slice(0, -1)) {
    const r = check(pay(prop), capped);
    line(r.result === "error" && errs(r).includes(frag), `${what}: ${errs(r)}`);
  }
  const s = pay("p: always?Pay precedes always!Accepted").replace(/cli/g, "always");
  const r = check(s, capped.replace(/cli/g, "always"));
  line(r.result === "proved", `a port named 'always' still names events in a property: ${show(r)}`);
  const kv = check(shop.replace("for each k: always sum(cli[k]!Refunded(a): a)", "always sum(cli[k]!Refunded(a): a)"), perKey);
  line(kv.result === "error" && errs(kv).includes("needs 'for each k:'"), `a keyed event without 'for each': ${errs(kv)}`);
  const bool = check(pay("p: always sum(cli!Accepted(a): a) bound 7 <= 7").replace("message Accepted(a: Amt)", "message Accepted(a: bool)"), `
component TillImpl for Till {
  on cli?Pay(a) { send cli!Accepted(true) }
}
`);
  line(bool.result === "error" && errs(bool).includes("'sum' takes an integer field"), `a sum of a bool: ${errs(bool)}`);
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
