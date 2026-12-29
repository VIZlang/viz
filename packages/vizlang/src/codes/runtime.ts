import type { CodeInfo } from "./types.js";

/** The runtime errors: a handler's step refused as a `runtime_error`, in the checker, `viz run` and the runtime. */
export const RUNTIME = {
  "runtime.out_of_range": { rule: "spec.md#values", summary: "An integer assigned, stored or sent outside the range of its type." },
  "runtime.none_sent": { rule: "spec.md#values", summary: "A value that is none (an opaque, ordered or date value without a value) sent in a message, or returned by a read." },
  "runtime.not_opaque": { rule: "spec.md#values", summary: "A value that should be an opaque value received in a message is not." },
  "runtime.date_out_of_range": { rule: "spec.md#dates-01", summary: "A date outside the range of its type." },
  "runtime.key_none": { rule: "spec.md#maps-sets-and-loops-01", summary: "The key of a map or the element of a set is none.", values: ["collection"] },
  "runtime.missing_entry": { rule: "spec.md#maps-sets-and-loops-01", summary: "A field of a map entry read or changed for a key the map has no entry for.", values: ["collection", "key"] },
  "runtime.capacity_exceeded": { rule: "spec.md#maps-sets-and-loops-01", summary: "An insertion into a full map or set.", values: ["collection", "max"] },
  "runtime.ordered_none": { rule: "spec.md#ordered-values-01", summary: "An operation on an ordered value that is none." },
  "runtime.division_by_zero": { rule: "spec.md#arithmetic-01", summary: "A division or a remainder by zero." },
  "runtime.beyond_exact": { rule: "spec.md#arithmetic-01", summary: "An argument of a function beyond the exact integers." },
  "runtime.date_none": { rule: "spec.md#dates-01", summary: "An operation on a date that is none." },
  "runtime.months_out_of_range": { rule: "spec.md#dates-01", summary: "add_months gives a date beyond the years 0001 to 9999." },
  "runtime.calendar_out_of_range": { rule: "spec.md#dates-01", summary: "A calendar function (add_months, month_start, day_start, weekday) of an intermediate date beyond the dates the calendar covers." },
  "runtime.instant_none": { rule: "spec.md#time-01", summary: "An instant that is none, where an instant is needed." },
  "runtime.timeline_none": { rule: "spec.md#timelines-01", summary: "A timeline value that is none, compared." },
  "runtime.no_adapter": { rule: "spec.md#generating-code-and-running-it", summary: "The runtime has no implementation of an external predicate the handler calls.", values: ["external"] },
  "runtime.adapter_not_boolean": { rule: "spec.md#generating-code-and-running-it", summary: "An external predicate's implementation returned something other than a boolean.", values: ["external"] },
  "runtime.impure_answer": { rule: "spec.md#generating-code-and-running-it", summary: "A pure external answered two ways for the same arguments (checkPure).", values: ["external"] },
  // not a step's error: the runtime's constructor throws it (a RuntimeError with this code), and no handler runs
  "runtime.module_version": { rule: "spec.md#generating-code-and-running-it", summary: "The runtime was given a module that another version of vizlang generated (or one without its version).", values: ["module", "runtime"] },
  // not a step's error either: the entry (receive, fire, timeout, tick or settle) throws it before it changes
  // anything; an adapter's answer that throws it refuses that adapter's step as any adapter's error does
  "runtime.reentrant_delivery": { rule: "spec.md#generating-code-and-running-it", summary: "A delivery (or another entry that runs a step or changes the state) to an instance while a step of that instance is going on, from a host callback; refused, nothing changes.", values: ["entity", "entry"] },
  // not a step's error: the durable HTTP adapter's answer (403) to a request whose fencing headers it cannot
  // authenticate (docs/design/durable-op6.md 11.2), before anything of the instance is read
  "runtime.peer_unauthenticated": { rule: "spec.md#generating-code-and-running-it", summary: "A request to the durable HTTP adapter that carries fencing headers (Viz-Store, Viz-Generation, Viz-Fence) without a signature that verifies with the key peerAuth binds to its store, or to an adapter with neither peerAuth keys nor peerAuth \"none\", or that has an Origin, which no VIZ peer sends; refused with 403, nothing read or recorded." },
  // not a step's error: the runtime's constructor throws it, and no handler runs
  "runtime.named_zones": { rule: "spec.md#named-zones", summary: "Retired: before it computed the clock of a named zone, the runtime refused a program whose date types name one.", values: ["zone"] },
  // not a step's error either: the runtime's constructor throws it (A-TZ3 of docs/design/item4-proof.md), and no handler runs
  "runtime.tz_mismatch": { rule: "spec.md#named-zones", summary: "The runtime was given a module generated under other rules of a time zone than the ones it has: another release of the tz database, or another hash of the zone's rules.", values: ["zone", "module", "runtime"] },
  // not a step's error: the runtime takes no step on such an instance (docs/design/item4-proof.md 5.8); the durable HTTP
  // adapter answers it with 503
  "runtime.tz_stored_mismatch": { rule: "spec.md#named-zones", summary: "An instance was stored under other rules of a time zone than the module's: no step is taken on it, and what is stored is kept as it is. The version that stored it can go on with it.", values: ["entity", "zone", "stored", "module"] },
  "runtime.frontend_forms": { rule: "spec.md#requests-reads-and-senders-01", summary: "The runtime was given a component that requires a contract with request clauses or reads, or the durable runtime a program with request clauses, whose rules they do not run yet.", values: ["port"] },
  "runtime.rr_needs_durable": { rule: "spec.md#requests-reads-and-senders-01", summary: "serveHttp was given a program with request clauses: it keeps its records in memory, and a reply's must outlive the process.", values: ["port"] },
  // not a step's error, like the two after it: an answer of serveHttp to a request, before anything of the instance is read
  "runtime.origin_refused": { rule: "spec.md#requests-reads-and-senders-01", summary: "A request from a page whose origin is not one of the option cors.origins; refused with 403, nothing read or recorded." },
  "runtime.contract_mismatch": { rule: "spec.md#requests-reads-and-senders-01", summary: "A request whose Viz-Contract is not the hash of the port's contract: its client was made for another version; refused with 409, nothing read or recorded." },
  "runtime.unauthenticated": { rule: "spec.md#requests-reads-and-senders-01", summary: "A request whose sender the host's authenticate refused; refused with 401, nothing read or recorded." },
  "runtime.sender_refused": { rule: "spec.md#requests-reads-and-senders-01", summary: "A message or a read from a sender that 'allow' does not list for it.", values: ["port", "event"] },
  // not a step's error either: thrown before any step, by both runtimes, and an answer of both HTTP adapters
  "runtime.instance_key_taken": { rule: "spec.md#generating-code-and-running-it", summary: "An entry on a name of an entity that has no instance, whose instance key is another instance's: two instances never have one key. Nothing is run, made or recorded; refused with 409 over HTTP.", values: ["entity", "key"] },
  "runtime.key_reuse": { rule: "spec.md#requests-reads-and-senders-01", summary: "A request that opens a conversation, under 'key fresh', with the key of a conversation that closed. It is not run (the 'code' of a rejected Delivery)." },
  "runtime.id_reuse": { rule: "spec.md#requests-reads-and-senders-01", summary: "A request whose id was another request's: another content, conversation or sender. It is not run (the 'code' of a rejected Delivery)." },
  "runtime.callers_unnamed": { rule: "spec.md#requests-reads-and-senders-01", summary: "serveDurable was started without 'authenticate' on a store whose ids are on record by caller, so a retry of a request taken before would be refused and its caller not told what became of it. Nothing is run; 'unnamedCallers: true' goes on all the same.", values: ["entity", "instances"] },
  "runtime.stored_needs": { rule: "spec.md#generating-code-and-running-it", summary: "The durable runtime was started on a store that a later version of VIZ wrote: the payload of an instance names, in its 'needs', members that this version does not know ('needs' of the values; null when it is no list of names). Nothing is run, and what is stored is kept as it is.", values: ["entity", "needs"] },
  // not a step's error, like the three after it: serveDurable with a folder throws it, before any step (docs/design/durable-folder.md)
  "runtime.store_in_use": { rule: "spec.md#a-service-that-keeps-its-state-in-a-folder", summary: "serveDurable was given a folder that a live process serves ('pid', with the 'generation' of its run, when they are known). Nothing is run, and that process goes on.", values: ["folder", "pid", "generation"] },
  "runtime.store_other_program": { rule: "spec.md#a-service-that-keeps-its-state-in-a-folder", summary: "serveDurable was given a folder with the state of another program than the module's, or of another version of it: 'stored' and 'given' are their ids, and 'component' the name of the one on record. Nothing is run, and what is stored is kept as it is; 'replaces', with the id stored, goes on from it when the contracts, the properties and the variables are the same.", values: ["folder", "stored", "given", "component"] },
  "runtime.store_damaged": { rule: "spec.md#a-service-that-keeps-its-state-in-a-folder", summary: "serveDurable was given a folder whose store is damaged ('why' says where): a part of what was acknowledged cannot be read. Nothing is run, and what is there is kept as it is.", values: ["folder", "why"] },
  "runtime.store_unusable": { rule: "spec.md#a-service-that-keeps-its-state-in-a-folder", summary: "serveDurable was given a folder that cannot hold a store ('why'): it cannot be made, read or written, it holds other files, or its file system is one of a network or lacks what the store needs.", values: ["folder", "why"] },
  "runtime.store_format": { rule: "spec.md#a-service-that-keeps-its-state-in-a-folder", summary: "serveDurable was given a folder whose store a later version of vizlang wrote: 'stored' is the format of its files, and 'known' the one that this version knows. It is not damaged. Nothing is run, and no file of that version is changed: it runs it.", values: ["folder", "stored", "known"] },
  "runtime.store_missing": { rule: "spec.md#a-service-that-keeps-its-state-in-a-folder", summary: "serveDurable was given a folder that does not exist, or that holds no store, without create: true. The path may be wrong, or a volume not mounted; or the service is new, and this is its first start. Nothing is run, and no store is begun.", values: ["folder"] },
  "runtime.store_moved": { rule: "spec.md#a-service-that-keeps-its-state-in-a-folder", summary: "The folder that serveDurable was given was moved, replaced or deleted while the service had it. The service ends, or does not start, and writes nothing to the folder that is there now.", values: ["folder"] },
  // not a step's error: an answer of serveDurable to a request whose id, as it came, is on record (docs/design/item9-proof.md 3.11)
  "runtime.received_before": { rule: "spec.md#requests-reads-and-senders-01", summary: "A request to serveDurable with an id on record from a time when its host gave 'authenticate' and now does not, or the reverse, so nobody knows whether the same caller sent it; answered with 409. It is not run, and what became of the first one is not told." },
  // not a step's error: the durable HTTP adapter's answer (422) to a unit with more ids than the capacity of a port
  // with retention by age, none of them recorded (docs/design/durable-proof.md 3.7), after the response index is read
  "runtime.unit_over_capacity": { rule: "spec.md#generating-code-and-running-it", summary: "A unit of messages to the durable HTTP adapter, none of whose ids the instance has recorded, with more ids than the capacity of a port with retention by age: it can never be taken, so it is refused with 422, nothing committed or recorded." },
  // not a step's error: the durable HTTP adapter's answer (500) to a request the runtime did not run because an id of it
  // is recorded and no record answers it (docs/design/durable-proof.md 3.7, Q10)
  "runtime.recorded_not_run": { rule: "spec.md#generating-code-and-running-it", summary: "A request to the durable HTTP adapter with an id the instance has recorded and no record to answer it from (its commit left the response horizon, its dedup record was dropped or is in another conversation, or only a part of its unit was taken before); reported as a breach, not run, and answered with 500, which does not say that the request was not taken." },
} as const satisfies Record<string, CodeInfo>;
