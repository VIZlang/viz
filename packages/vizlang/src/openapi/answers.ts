// The answers of the HTTP adapters, as data (docs/design/item9-proof.md 3.6), for the requests that ../runtime/http-frontend.ts
// checks: `viz openapi` prints them as `x-viz-answers`, and makes each status's body schema of them. A row is an answer that an adapter
// gives today. Those of a port with request clauses (a reply, 202 `pending`, `runtime.key_reuse`) come with M3-3, which gives them;
// those of retention by age (a deferral with `retry_in`, `runtime.unit_over_capacity`) with M3-5, until when no host can turn it on.
export type AdapterName = "serveHttp" | "serveDurable";
/** What is asked for: a message, a read, a unit of messages; of a broker's port (F9', docs/design/f9-redelivery-proof.md,
 *  section 9) the report of a message that it ended, and the places that are free; `path`: a request that names none of them */
export type Asked = "message" | "read" | "unit" | "report" | "places" | "path";
/** What a client may conclude (3.6). `definite`: this request was taken, or it was not, as the row says; `transient`: it was not taken yet,
 *  and is asked again with the same id; `unknown`: it may have been taken, by an attempt before this one or by this one */
export type Class = "definite" | "transient" | "unknown";
export interface AnswerRow {
  status: number;
  to: readonly Asked[];
  /** only on a port whose broker redelivers */
  broker?: true;
  /** the adapter that gives it, when only one does */
  only?: AdapterName;
  /** the members of the body that have one value */
  outcome?: string;
  reason?: string;
  code?: string;
  /** the other members, and whether each is always there */
  more?: Record<string, "always" | "sometimes">;
  when: string;
  /** the class on a first attempt of a request, and on one after an attempt whose outcome is unknown */
  first: Class;
  retry: Class;
}

const POSTS = ["message", "unit"] as const, ALL = ["message", "read", "unit", "report", "places"] as const;
const ERROR = { error: "always" } as const, D = { first: "definite", retry: "definite" } as const, BEFORE = { first: "definite", retry: "unknown" } as const;
const LATER = { first: "transient", retry: "transient" } as const, NOBODY = { first: "unknown", retry: "unknown" } as const;
const DURABLE = { only: "serveDurable" } as const, MEMORY = { only: "serveHttp" } as const;
/** what became of a message: the rows of a message alone, and in a unit the members of `deliveries` (of a unit that was turned away, all but the last have the outcome alone: durable-l0.md, L0-F27, "Its size") */
export const DELIVERIES: readonly AnswerRow[] = [
  { status: 200, to: ["message"], outcome: "received", when: "the message was taken", ...D },
  { status: 200, to: ["message"], outcome: "discarded", when: "a copy of a message taken before, or a reply to an exchange that is closed: nothing ran", ...D },
  { status: 200, to: ["message"], outcome: "replayed", when: "a copy of a message taken before, on a port with dedup: its replies were sent again", ...D },
  { status: 409, to: ["message"], outcome: "rejected", reason: "protocol", when: "not taken: the protocol does not allow the message in the conversation's state", ...D },
  { status: 409, to: ["message"], outcome: "rejected", reason: "late", when: "not taken: an instant of the message is outside its window at arrival", ...D },
  { status: 409, to: ["message"], outcome: "rejected", reason: "window", when: "not taken: a date or a timeline value of the message is outside its window at arrival", ...D },
  { status: 429, to: ["message"], outcome: "refused", when: "not taken: the port has as many conversations open as its max", ...D },
  { status: 500, to: ["message"], outcome: "violation", more: { violation: "always" }, when: "not taken: the step was refused, and the state is as before", ...D },
  { status: 503, to: ["message"], outcome: "deferred", when: "not taken yet: the port has as many conversations as it can hold", ...LATER },
  { status: 503, to: ["message"], outcome: "deferred", reason: "receipt", when: "not taken yet: the message waits for the settlement of messages still in flight", ...LATER },
];
/** The same, on a port whose broker redelivers: what a message of a unit has there too. (The other answers of such a port need what no message of a unit has: the count of its sends, or the broker's identity of its enqueue) */
export const DELIVERIES_OF_BROKERS: readonly AnswerRow[] = [
  { status: 200, to: ["message", "report"], broker: true, outcome: "ignored", reason: "acknowledged", when: "nothing ran: the broker took the acknowledgement of this message before, so it is acknowledged again there", ...D },
];
/** A VIZ peer's message (a request with the fencing headers and an id) is a unit of one, whose answer is a 200 also when the message is not taken:
 *  what became of it is in the body (durable-l0.md, L0-F16) */
const OF_PEERS: readonly AnswerRow[] = DELIVERIES.filter((r) => r.status === 409 || r.status === 429).map((r) => ({ ...r, status: 200, when: `to a VIZ peer, ${r.when}` }));
export const ANSWERS: readonly AnswerRow[] = [
  ...DELIVERIES, ...OF_PEERS,
  // (F9': a message that is over at its broker, and what a report of the end of one is answered)
  ...DELIVERIES_OF_BROKERS,
  { status: 503, to: ["message"], broker: true, outcome: "deferred", reason: "acknowledgement", when: "not taken yet: the broker may have taken the acknowledgement of the message of this key before it, or have given that one up; the same delivery is sent again", ...LATER },
  { status: 200, to: ["report"], broker: true, outcome: "dead_letter", more: { violated: "sometimes" }, when: "the message is over: its broker gave it up. violated has the names of the properties that this broke", ...D },
  { status: 200, to: ["report"], broker: true, outcome: "ended", when: "the message is over: its broker dropped it for another reason", ...D },
  { status: 200, to: ["message", "report"], broker: true, outcome: "ignored", reason: "told", when: "nothing changed: the end of this message, by its id and the broker's identity of its enqueue, was known", ...D },
  { status: 200, to: ["report"], broker: true, outcome: "ignored", reason: "before_upgrade", when: "nothing changed: whether the end of this message was told before the service was upgraded cannot be known, and its host is told of the report", ...D },
  { status: 200, to: ["places"], broker: true, more: { places: "always", at: "always" }, when: "how many messages the port has places for, and the number of the instance's step that this is after: of two answers the one with the greater at counts", ...D },
  { status: 200, to: ["read"], more: { read: "always", value: "always", version: "always" }, when: "the value of the read, and the version of the state it is of", ...D },
  { status: 200, to: ["unit"], outcome: "taken", more: { deliveries: "always" }, when: "the unit is answered: each of its messages has its own outcome in deliveries, in their order, and one or all of them may not have been taken", ...D },
  { status: 500, to: ["unit"], outcome: "refused", more: { deliveries: "always" }, when: "no message of the unit was taken: the step of the last one in deliveries was refused, and the state is as before; of those before it the outcome alone is told", ...D },
  { status: 503, to: ["unit"], ...DURABLE, outcome: "refused", more: { deliveries: "always" }, when: "no message of the unit was taken yet: the last one in deliveries is deferred; of those before it the outcome alone is told", ...LATER },
  // (with no fencing header of its own in the answer: a VIZ peer reads there that the unit was not taken by the word alone)
  { status: 503, to: ["unit"], ...MEMORY, outcome: "deferred", more: { deliveries: "always" }, when: "no message of the unit was taken yet: the last one in deliveries is deferred; of those before it the outcome alone is told", ...LATER },
  // refusals before anything of the instance is read (checks 1 to 7 of 3.4): of this attempt alone
  { status: 400, to: [...ALL, "path"], more: ERROR, when: "the request does not have the form described here, or gives the key of another conversation than the instance's", ...BEFORE },
  { status: 401, to: ALL, code: "runtime.unauthenticated", more: ERROR, when: "the host does not know the sender of the request", ...BEFORE },
  { status: 403, to: ALL, code: "runtime.origin_refused", more: ERROR, when: "the page's origin is not on the list", ...BEFORE },
  { status: 403, to: ALL, code: "runtime.sender_refused", more: ERROR, when: "the sender may not send this message, or ask for this read", ...BEFORE },
  { status: 403, to: ALL, ...DURABLE, outcome: "refused", code: "runtime.peer_unauthenticated", more: ERROR, when: "the request has fencing headers and is not of an authenticated VIZ peer", ...BEFORE },
  { status: 404, to: ["path"], more: ERROR, when: "the path names no message that the component receives and no read", ...BEFORE },
  { status: 405, to: ["path"], more: ERROR, when: "a message is a POST, and a read a GET", ...BEFORE },
  { status: 409, to: ALL, outcome: "rejected", code: "runtime.contract_mismatch", more: ERROR, when: "the client was made for another version of the contract", ...BEFORE },
  { status: 413, to: [...POSTS, "report"], more: ERROR, when: "the body is larger than the server takes", ...BEFORE },
  // checks 7 (b) and 8, and errors
  { status: 409, to: POSTS, outcome: "rejected", code: "runtime.id_reuse", more: ERROR, when: "the id of the request is on record for another request", ...BEFORE },
  { status: 409, to: ALL, outcome: "rejected", code: "runtime.instance_key_taken", more: ERROR, when: "nothing ran: the instance key of this name is another instance's", ...D },
  { status: 409, to: POSTS, ...DURABLE, outcome: "unknown", code: "runtime.received_before", more: ERROR, when: "a request with this id was received when the service told its callers apart otherwise than now", ...NOBODY },
  { status: 412, to: POSTS, ...DURABLE, outcome: "fenced", more: ERROR, when: "the request is of an earlier run of the VIZ peer that sent it: this attempt was not taken, and one before it may have been", ...BEFORE },
  { status: 500, to: POSTS, ...DURABLE, outcome: "error", code: "runtime.recorded_not_run", more: ERROR, when: "the id of the request is on record, and what became of it is not", ...NOBODY },
  { status: 500, to: ["message"], ...MEMORY, outcome: "error", code: "runtime.recorded_not_run", more: ERROR, when: "nothing ran: on a port with `dedup`, the message was taken before, and the record that answers a copy of it has gone", ...NOBODY },
  { status: 500, to: ["unit"], ...MEMORY, outcome: "error", code: "runtime.recorded_not_run", more: ERROR, when: "nothing ran: on a port that the component provides, without a broker, a message of the unit is on record, and one before it is not, which may have been taken before; or, on a port with `dedup`, the record that answers a copy of one has gone", ...NOBODY },
  { status: 500, to: ALL, outcome: "error", more: ERROR, when: "an error of the service or of its host", ...NOBODY },
  { status: 503, to: ALL, ...DURABLE, outcome: "refused", code: "runtime.tz_stored_mismatch", more: ERROR, when: "the instance is stored under other rules of a time zone, and waits for a version of the service that has them", ...LATER },
  { status: 503, to: ALL, ...DURABLE, outcome: "error", more: ERROR, when: "to a VIZ peer: the host could not say who it is", ...LATER },
];
export const answersOf = (adapter: AdapterName): AnswerRow[] => ANSWERS.filter((r) => r.only === undefined || r.only === adapter);
