// What puts an instance back as it was before a step that an error of the runtime itself cuts, a full stack say (docs/design/f9-redelivery-proof.md
// 9.4, "A step that is cut"). Each write keeps first what it writes over, so no step copies the instance: a map notes the key, and the list of its
// keys only where one goes from its middle, whose place nothing else would tell. Internal: no export path of the package reaches this module.

type Obj = Record<PropertyKey, unknown>;
/** `m`: a map, whose key `k` had the value `v` ("set"), was not there ("new"), was the first one ("first"), or one of the others, which were `keys` ("gone"); `o`: an object, whose fields were `was` */
type Kept = { m: Held<unknown, unknown>; k?: unknown; v?: unknown; how: "set" | "new" | "first" | "gone"; keys?: unknown[] } | { o: Obj; was: Obj };
export type Log = Kept[];

/** the log of the entry that runs now, while its step is not done (none: nothing is kept) */
let open: Log | null = null;
/** `to` is written from here on; the one before, which the caller puts back */
export function logsTo(to: Log | null): Log | null { const was = open; open = to; return was; }

/** A map of an instance. The step's log has what each write to it needs before the write is made: an error between the two changes nothing */
class Held<K, V> extends Map<K, V> {
  /** the map as it was, once `putBack` had to make another one */
  declare was?: Map<K, V>;
  /** how the last key that went is in the log `log` */
  declare went?: "first" | "gone";
  declare log?: Log;
  override set(k: K, v: V): this {
    if (open) open.push({ m: this as Held<unknown, unknown>, k, v: this.get(k), how: this.has(k) ? "set" : "new" });
    return super.set(k, v);
  }
  override delete(k: K): boolean {
    if (open && this.has(k)) {
      const m = this as Held<unknown, unknown>, v = this.get(k), went = this.log === open ? this.went : undefined;
      // (one list of the keys does for all that go after it, whose values are enough)
      if (went === "gone") open.push({ m, k, v, how: "set" });
      // (the oldest of many ids leaves at each step, with a retention: that needs no list)
      else if (this.keys().next().value === k && !went) { open.push({ m, k, v, how: "first" }); this.went = "first"; }
      else { open.push({ m, k, v, how: "gone", keys: [...this.keys()] }); this.went = "gone"; }
      this.log = open;
    }
    return super.delete(k);
  }
}
/** `m`, whose writes are kept from here on: the same map, with the two methods above */
export function hold(m: object): void { if (!(m instanceof Held)) Object.setPrototypeOf(m, Held.prototype); }
/** The object `x` of an instance, for a write to a field of it */
export function saved<T extends object>(x: T): T { if (open) open.push({ o: x as Obj, was: { ...x } as Obj }); return x; }

/** Puts back what `log` kept, the last write first. A map whose keys had to be put in their order again is then `asWas` of it, and the caller puts that one in its place */
export function putBack(log: Log): void {
  for (let n = log.length - 1; n >= 0; n--) {
    const x = log[n];
    if ("o" in x) { for (const f of Object.keys(x.o)) delete x.o[f]; Object.assign(x.o, x.was); continue; }
    const at = asWas(x.m);
    if (x.how === "set") at.set(x.k, x.v);
    else if (x.how === "new") at.delete(x.k);
    else if (x.how === "first") x.m.was = new Map([[x.k, x.v], ...at]);
    else x.m.was = new Map(x.keys!.map((k) => [k, k === x.k ? x.v : at.get(k)]));
  }
}
export const asWas = <K, V>(m: Map<K, V>): Map<K, V> => (m as Held<K, V>).was ?? m;
/** The instance is put back, with the maps that `asWas` gave */
export function endLog(log: Log): void { for (const x of log) if ("m" in x) x.m.was = undefined; }

/** Throws the error of a full stack unless 64 KB of it are left, by a call with as many arguments: the engine looks for their room before it makes the call. An entry asks for it once, before
 *  it writes anything. The step may then use all of the stack that there is: what puts it back, or hands it over, runs once the step returned or threw, from the entry's own depth, a few calls deep.
 *  That code may never have run, or the engine may have dropped it since, and V8 compiles no function with less than 40 KB left: 42 KB is the least with which nothing was lost
 *  (test/broker-torn.ts, `stackTorn`; Node.js 20 and 24), and the rest is a margin */
export function roomOnStack(): void { nothing.apply(null, ROOM); }
const ROOM = new Array<number>(8192).fill(0) as unknown as [];
const nothing = (): void => {};
