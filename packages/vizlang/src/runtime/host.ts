// Between the runtime and its HTTP adapter, and no part of the package's interface.

/** the violations that an external of the host made (it threw a RuntimeError, or gave no right answer): their message is for the host, and not for a client */
export const ofHost = new WeakSet<object>();
