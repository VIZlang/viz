// What a check of one instance of a `per` component says of all of them. The checker runs one, and what it proves holds of each.
// A property with `for each c:` over another key than the instance's reads as a rule on c, whoever works on it. It is one only
// where runs that each keep it keep it together too (docs/spec.md, "Keys, conversations and instances").
import { amountsOf, type EventRef, type Property } from "../lang/ast.js";
import { type RComponent, type RService, type RType, typeName } from "../lang/typecheck.js";
import type { WarningCode } from "../codes/index.js";

/** Whether any interleaving of runs that each keep `p` keeps `p`:
 *  - `never E`, also as `at_most 0 E` and with `per S:` (a scope that is always open): an E that breaks it is in one of the runs;
 *  - `A precedes B`, and `first A precedes each B` that compares no value: each B has an A before it, in its own run;
 *  - `A respond B` that compares no value, with `within` or without: the run of the oldest open A has a B after it, in time;
 *  - `B only if C`: a step is of one run;
 *  - `always` on the `first`, or on the `last`, of the same events only: the values are those of one event, and its run compared them.
 *  No other form is: two runs that each keep it can break it together (test/assumes.ts has a pair of runs for each). */
export function eachAlone(p: Property): boolean {
  const compares = (set: EventRef[]) => set.some((e) => e.binds?.some((b) => b !== null));
  switch (p.k) {
    case "never": return !p.scope || p.scope.k === "per";
    case "at_most": return p.n === 0 && (!p.scope || p.scope.k === "per");
    case "precedes": return !p.each || (!!p.first && !compares(p.b));
    case "after_never": return false;
    case "respond": return !compares(p.b);
    case "only_if": return true;
    case "always": {
      const all = [...amountsOf(p.l), ...amountsOf(p.r)], of = (a: (typeof all)[number]) => JSON.stringify([a.op, a.e.map((e) => [e.port, e.dir, e.msg, e.key, e.sender])]);
      return all.every((a) => (a.op === "first" || a.op === "last") && of(a) === of(all[0]));
    }
  }
}

/** Whether two instances can work on the same value of `t`: the component gets one from outside, in a message (with its sender), or as the key of a
 *  conversation that its peer opens. A value that it made itself, with `new`, is no other instance's. (The message of a contract timeout has no fields.) */
function comesFromOutside(service: RService, t: RType): boolean {
  return service.ports.some(({ provided, contract: ct }) => {
    const inward = provided ? "?" : "!", taken = [...ct.trans.values()].flatMap((m) => [...m.keys()]).filter((dm) => dm[0] === inward).map((dm) => dm.slice(1));
    return taken.some((m) => ct.messages.get(m)!.fields.some((f) => typeName(f.type) === typeName(t)))
      || (!!ct.key && typeName(ct.key.type) === typeName(t) && [...(ct.trans.get(ct.initial)?.keys() ?? [])].some((dm) => dm[0] === inward));
  });
}

/** The properties `for each` value of a type that two instances of a `per` component can have in common, which the instances can break together though each keeps them. */
export function instanceWarnings(service: RService, component: RComponent): { text: string; code: WarningCode; values: Record<string, unknown> }[] {
  const per = component.per;
  if (!per) return [];
  return service.properties.flatMap(({ name, p, forEach: each }) => {
    if (!each || eachAlone(p) || !comesFromOutside(service, each.type)) return [];
    const type = typeName(each.type), instance = typeName(per.type);
    return [{ code: "warning.for_each_in_one_instance" as const, values: { property: name, variable: each.name, type, component: component.name, instance },
      text: `property '${name}' is checked for each ${each.name}: ${type} in one instance of '${component.name}' at a time, and there is an instance for each ${instance}: two that each keep it can break it together, with the same ${each.name}. For a rule on all of them, make ${each.name} the instance key, or use a map in one component` }];
  });
}
