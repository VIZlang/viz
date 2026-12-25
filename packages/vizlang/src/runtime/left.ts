// What the runtime tells `serveHttp` of the messages that it has no more in flight, so that a try of one, or the pause after it,
// ends then and not at the next message of its queue, which may never come (docs/design/durable-l0.md, L0-F19). Internal, as
// `ageOf` (./age.ts) is: this module is reached by no export path of the package, so no host can take the place of the adapter.

/** hears the ids (a replay's copy: its `ref`) of messages that left flight otherwise than by a step's own sends: the peer's next
 *  message showed them taken, a contract timeout closed their conversation, they were settled, or their instance was replaced. It
 *  is called while the step that does so may still go on: what it reads of the runtime, it reads later */
export type Left = (ids: string[]) => void;

/** the listener of a runtime, keyed by the options object it is made with */
export const leftOf = new WeakMap<object, Left>();
