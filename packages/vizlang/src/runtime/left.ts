// What the runtime tells `serveHttp` of the messages that it took off, so that a try of one, or the pause after it, ends then and
// not at the next message of its queue, which may never come (docs/design/durable-l0.md, L0-F19). Internal, as `ageOf` (./age.ts)
// is: this module is reached by no export path of the package, so no host can take the place of the adapter.

/** hears the ids (a replay's copy: its `ref`) of messages that are in flight no more for a reason that says so: the peer's next
 *  message showed them taken, a contract timeout closed their conversation, or `settle` was called. An instance that the host takes
 *  out or replaces (`importInstance`) says nothing of its messages, and tells nothing here. It is called once the state of the step
 *  is kept, while the step may still go on: what it reads of the runtime, it reads later */
export type Left = (ids: string[]) => void;

/** the listener of a runtime, keyed by the options object it is made with */
export const leftOf = new WeakMap<object, Left>();
