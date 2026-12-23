/** The fields of the host's options `o`, each function of it bound to `o`: a host may write a hook as a method that reads
 *  `this`, and a runtime made over other options (an adapter's, the durable runtime's) calls it as one of the host's own */
export function hooksOf<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).map(([k, f]) => [k, typeof f === "function" ? (f as (...a: unknown[]) => unknown).bind(o) : f])) as T;
}
