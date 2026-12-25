/** whether `e` is of the class `of`: `instanceof`, for a value the host threw, which may be a proxy that cannot be asked */
export function isA<T>(e: unknown, of: abstract new (...a: never[]) => T): e is T { try { return e instanceof of; } catch { return false; } }
/** the breaches of `e`, a StepError; one of the host's own may hold no list of them, or one that cannot be read */
export function breachOf(e: unknown): string[] | undefined {
  try { const b = heldBy(e, "breach"); return Array.isArray(b) && b.every((s) => typeof s === "string") ? b as string[] : undefined; } catch { return undefined; }
}
/** what `e` holds as `key`; an error of the host may be any value, also one whose getter throws */
export function heldBy(e: unknown, key: string): unknown {
  if (typeof e !== "object" || e === null) return undefined;
  try { return (e as Record<string, unknown>)[key]; } catch { return undefined; }
}

/** The options of a runtime made over a host's (an adapter's, the durable runtime's): `over`, with its own values, and for
 *  every other option the host's own object `host`, read when the option is, whatever its shape: a field, a method of a
 *  class, an inherited one, a getter. A function of the host's is called as its method, so a host may write a hook as a
 *  method that reads `this`; one it takes away is there no more, and one it sets later is there from then on. Nothing is
 *  copied, so neither is this object to be (a spread of it has the options of `over` alone). */
export function optionsOver<T extends object, O extends object>(host: T, over: O): Omit<T, keyof O> & O {
  const mine = (k: PropertyKey) => Object.prototype.hasOwnProperty.call(over, k);
  return new Proxy(over, {
    get: (_o, k) => {
      if (mine(k)) return Reflect.get(over, k);
      const v = Reflect.get(host, k) as unknown;
      // (a record of functions keeps its own, also one that is itself a function: a class with static methods)
      return typeof v === "function" && k !== "counters" && k !== "externals" ? (v as (...a: unknown[]) => unknown).bind(host) : v;
    },
    has: (_o, k) => mine(k) || k in host,
  }) as Omit<T, keyof O> & O;
}

/** gives a notice to the host's `onNotice`: a notice only, so one that throws, or returns a promise that rejects, is
 *  ignored (no rejection is left behind, which would end the process) */
export function giveNotice(host: { onNotice?: (notice: string) => void }, text: string): void {
  try {
    const r: unknown = host.onNotice?.(text);
    if (r !== null && (typeof r === "object" || typeof r === "function") && typeof (r as PromiseLike<unknown>).then === "function") (r as PromiseLike<unknown>).then(undefined, () => {});
  } catch { /* a notice only */ }
}
