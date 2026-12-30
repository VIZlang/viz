// Between the runtime and its HTTP adapter, and no part of the package's interface.

/** the violations that a function of the host made (an external that threw a RuntimeError or gave no right answer, a `fresh` that threw): their message is for the host, and not for a client */
export const ofHost = new WeakSet<object>();

/** the text of what a function of the host threw, which may be anything */
export const textOf = (e: unknown): string => { try { return e instanceof Error ? String(e.message) : String(e); } catch { return "an error whose text cannot be read"; } };
