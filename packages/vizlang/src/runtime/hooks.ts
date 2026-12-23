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
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(host) : v;
    },
    has: (_o, k) => mine(k) || k in host,
  }) as Omit<T, keyof O> & O;
}
