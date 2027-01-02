// What the runtime tells `serveHttp` of the messages that it took off, so that a try of one, or the pause after it, ends then and
// not at the next message of its queue, which may never come (docs/design/durable-l0.md, L0-F19). Internal, as `ageOf` (./age.ts)
// is: this module is reached by no export path of the package, so no host can take the place of the adapter.

/** Both hear of the messages of one entity: a state that the host gives another entity too has the same ids, and what comes of them
 *  there says nothing of the first. `off` hears the ids (a replay's copy: its `ref`) of messages that are in flight no more for a reason that says so: the peer's next
 *  message showed them taken, a contract timeout closed their conversation, or `settle` was called (`settled`: what the host says itself). It is called once the state of the
 *  step is kept, while the step may still go on: what it reads of the runtime, it reads later. An instance that the host takes out or
 *  replaces (`importInstance`) says nothing of its messages, and is no such reason. `put` hears what a state that the host puts in
 *  place has in flight: what `off` told of those holds no more, until a state without them is put in place */
export type Left = { off: (entity: string, ids: readonly string[], settled: boolean) => void; put: (entity: string, ids: ReadonlySet<string>) => void };

/** the messages that `settle` took off before they were handed to the adapter: while a step hands over its messages, one after the other,
 *  the host's code may run (it gives the URL of a peer), and `off` then speaks of one that the adapter does not know yet. Nothing else
 *  can take one off there: the runtime refuses a step and an import of that instance until the last is handed over */
export const offEarly = new WeakSet<object>();

/** Whether the message `id` of an entity (a replay's copy: its `ref`), which is in flight, may have been handed to its peer: an adapter keeps the order of a
 *  queue, so what waits there behind another has reached nobody, and no message of the peer can show that it was taken. Given by the durable
 *  runtime and by `serveHttp`; without it each message may have been */
export type Handed = (entity: string, id: string) => boolean;
/** that of a runtime, keyed by the options object it is made with */
export const handedOf = new WeakMap<object, Handed>();

/** A request whose answer has the events of the step that takes it, for its sender to read. `unread`: it ended with no answer, and will never have one */
export interface Reader { unread?: true }
const READER = Symbol("reader");
/** The options `o` of the entry that takes the request of `reader` (none: nobody reads what its step sends). The mark is on the options and nowhere else, so a message that the host gives the same instance meanwhile, from a hook say, is of
 *  no request; and it goes with a copy of them, which a host makes that has put a function of its own before the entry */
export function readBy<T extends object>(reader: Reader | undefined, o: T): T { return reader ? Object.assign(o, { [READER]: reader }) : o; }
export const readerOf = (o: object): Reader | undefined => (o as { [READER]?: Reader })[READER];
/** The messages that the answer to a request has, for its sender to read: the step that took the request sent them on the same port, in the same conversation. Where that port has no URL they are
 *  not lost (docs/design/item2-proof.md 4.8). No `Ack` and no `Nack` to a broker is one, which takes it by its own request alone. Of the durable runtime also each hand-off (`HandOff`)
 *  all of whose messages are such ones, and were committed by this run: but for those of a request that is `unread` */
export const inAnswer = new WeakMap<object, Reader>();
/** the hand-offs of those that the adapter answers as `lost` since their port has no URL: settled, but as no loss */
export const readThere = new WeakSet<object>();

/** the listener of a runtime, keyed by the options object it is made with */
export const leftOf = new WeakMap<object, Left>();
