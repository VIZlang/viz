// Retention by age's channel into the 0.1 runtime (docs/design/durable-proof.md 3.2, Q10 amended, L9a). Internal until
// item 9's M3: this module is reached by no export path of the package (`./runtime` and `./runtime/http` only), so no
// host can turn the rule on; the durable runtime registers the options object it gives the 0.1 runtime here, and the
// 0.1 runtime refuses a key `age` in its public `retention` option.

/** Per entity and port: null where the counts apply, or else the groups of ids of the commits past their expiry
 *  instant (what one commit added: its ids, and their `dedup` records). On such a port nothing is dropped by count,
 *  and a group leaves whole once the model keeps none of its records (L0-F4). */
export type AgeOf = (entity: string, port: number) => string[][] | null;

/** the rule by age of a 0.1 runtime, keyed by the options object it is made with */
export const ageOf = new WeakMap<object, AgeOf>();
