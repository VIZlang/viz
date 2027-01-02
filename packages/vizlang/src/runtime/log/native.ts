// The word of the one who runs a component on a store that has its logs (docs/design/log-proof.md, section 5). Internal, as ../age.ts: no export path
// of the package reaches this module, so no host can say that a port is served by such a log when it is not.

/** The runtimes, by the options object that each is made with, whose ports with `log` are served by logs of the store that has their state. On such a port a message and its end are
 *  in the commit of the step, so nothing is on its way between two steps: the runtime keeps no ledger, no id and no place of a peer for it, and takes its messages by `take` alone */
export const nativeOf = new WeakSet<object>();

/** What `Runtime.take` says of a value that is not in its window now. `over`: it will never be in it again. `in`: after how many ms it may be; without it nobody can say when */
export interface Later { over?: true; in?: number }
