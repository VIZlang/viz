import type { CodeInfo } from "./types.js";

/** The limits (`inconclusive`): a bound of the search or of a resource, never a verdict. */
export const LIMIT = {
  "limit.state_budget": { rule: "spec.md#search", summary: "The search found more states than its budget (--max-states)." },
  "limit.broker_client_side": { rule: "spec.md#brokers-01", summary: "No failure was found, and nothing is proved: on a port with redeliver the contract lets the client send after its first message, lets the component send first, or goes on after the Ack." },
  "limit.external_calls": { rule: "spec.md#actions", summary: "A handler run needs more than 12 external results: the search cuts it (D6)." },
  "limit.step_runs": { rule: "spec.md#what-the-checker-explores-with-collections", summary: "One step has more runs (orders of the entries of its loops and aggregates, with the results of the calls) than the search lists: 1,000,000, or --max-states when that is given and larger." },
  "limit.trace_rebuild": { rule: "spec.md#checker-output", summary: "A violation was found, and rebuilding its trace past a cut needs more runs than the state budget." },
  "limit.accelerated_trace": { rule: "spec.md#what-the-checker-explores-with-time", summary: "With --accelerate, a violation was found; the search without acceleration, which gives its counterexample, reached a limit first, and the accelerated search's own skips too many periods to be written out." },
  "limit.e4_resources": { rule: "spec.md#engine-e4-wide-integer-ranges-01", summary: "Engine E4's integer sets grew beyond its bounds (BDD nodes, depth)." },
  "limit.e4_calendar_calls": { rule: "spec.md#engine-e4-wide-integer-ranges-01", summary: "The tables of the calendar functions that engine E4 needs take more calls of the calendar than the state budget: the interval of the dates, times that of the months of an add_months." },
  "limit.ordered_combinations": { rule: "spec.md#ordered-values-01", summary: "The orders of a message's ordered fields against the values present are more than the state budget." },
  "limit.date_stretches": { rule: "spec.md#the-clock-of-dates", summary: "The stretches a run with dates may start in are more than the state budget." },
  "limit.read_arguments": { rule: "spec.md#requests-reads-and-senders-02", summary: "The arguments a read, or together the reads that properties and goals name, may take in one state are more than the state budget: every reachable state evaluates the read for each." },
  "limit.date_units": { rule: "spec.md#dates-01", summary: "The units a message's date fields may take are more than the state budget." },
  "limit.beyond_exact": { rule: "spec.md#what-the-checker-explores-with-time", summary: "A bound of the zones, or an instant or a timeline's counter of a counterexample, is a number at or beyond 2^53, where whole numbers are not exact: durations or offsets near the largest (2^47), with several instants and timers at once, or many one after another. Hold fewer at once. In a program with `time`, no clock of dates and no duration added to a date, all durations divided by a common factor give the same result." },
  "limit.trace_states": { rule: "spec.md#checking-a-trace", summary: "viz trace check: more states of one conversation, or ways to share the faults, than --limit explain the trace of an instance up to an entry, or its run has more moves back of a timeline." },
  "limit.timeline_zones": { rule: "spec.md#timelines-01", summary: "A limit of the timeline zones of 0.1." },
} as const satisfies Record<string, CodeInfo>;

/** The warnings: a result that holds, with a part of a profile the service lacks, or what the service and its peer can come to. */
export const WARNING = {
  "warning.durable_no_dup": { rule: "spec.md#durable-services-01", summary: "A port of a durable service has no 'dup' budget.", values: ["port"] },
  "warning.durable_no_dedup": { rule: "spec.md#durable-services-01", summary: "A 'provides' port of a durable service has no 'dedup'.", values: ["port"] },
  "warning.durable_no_idempotent": { rule: "spec.md#durable-services-01", summary: "The contract of a 'requires' port of a durable service declares no 'idempotent' message.", values: ["port", "contract"] },
  "warning.for_each_in_one_instance": { rule: "spec.md#keys-conversations-and-instances-01", summary: "A property 'for each' value of a key is checked in one instance of a 'per' component at a time: two instances that each keep it can break it together, with the same value.", values: ["property", "variable", "type", "component", "instance"] },
  "warning.time_stands_still": { rule: "spec.md#time-01", summary: "With a lag of 0, timers can fire for ever at one instant, each time due at once: while they do, no time passes, and what would come later in such a run is not checked.", values: ["timers"] },
  "warning.window_redelivered": { rule: "spec.md#brokers-01", summary: "A broker sends a message again without end, though each delivery is rejected once a value of it has passed its window: the port has 'redeliver' and no 'dead_letter'.", values: ["port", "fields"] },
  "warning.two_loops": { rule: "spec.md#time-01", summary: "Two services on the contract of a port can come to wait for each other for ever: after a contract timeout each goes on in another loop of it.", values: ["port", "contract", "timeout", "at", "provides", "requires", "add_timeouts"] },
} as const satisfies Record<string, CodeInfo>;

/** Why `viz run` stopped without a violation. */
export const STOP = {
  "stop.end_of_trace": { rule: "spec.md#running-a-component", summary: "The trace has no more steps." },
  "stop.step_limit": { rule: "spec.md#running-a-component", summary: "The run made the number of steps of --steps." },
  "stop.no_action": { rule: "spec.md#running-a-component", summary: "No action that a seeded run draws is enabled; 'enabled' lists the reads that no property or goal names, which change nothing, and at the end of a range of dates only the moves of a timeline." },
  "stop.external_needed": { rule: "spec.md#running-a-component", summary: "A handler calls an external predicate whose result the trace does not give." },
} as const satisfies Record<string, CodeInfo>;

/** A trace `viz run` cannot follow; and what `viz trace check` says of the trace of a runtime. */
export const TRACE = {
  "trace.step": { rule: "spec.md#checking-a-trace", summary: "viz trace check: rejected, since the step is not the one of the model there: another outcome, event, message sent or external called, or a step that the model does not make." },
  "trace.state": { rule: "spec.md#checking-a-trace", summary: "viz trace check: rejected, since the state of the component after the step is another in the model." },
  "trace.message": { rule: "spec.md#checking-a-trace", summary: "viz trace check: rejected, since in no run is this the next message that the component takes: its peer cannot have sent it, or the network cannot have brought it there." },
  "trace.settlement": { rule: "spec.md#checking-a-trace", summary: "viz trace check: rejected, since in no run has the message of the component that the entry settles left its queue as it says (taken, lost)." },
  "trace.copies": { rule: "spec.md#checking-a-trace", summary: "viz trace check: rejected, since no run has as many copies of a message as the trace counts." },
  "trace.faults": { rule: "spec.md#checking-a-trace", summary: "viz trace check: rejected, since each run up to the entry needs more faults than the service declares, or more conversations at once than a port has." },
  "trace.time": { rule: "spec.md#checking-a-trace", summary: "viz trace check: rejected, since time cannot pass to the instant of the step: it is before that of the step before it, or past a deadline, or outside the dates of the program." },
  "trace.refusal": { rule: "spec.md#checking-a-trace", summary: "viz trace check: rejected, since the step that the runtime refused is no such violation in the model, or cannot have been refused for what the entry says: an error of the host's own, a copy past the budget, an instant outside the range of the dates." },
  "trace.replay": { rule: "spec.md#checking-a-trace", summary: "viz trace check: inconclusive, since the run that was found is not one that the trace is of when it is played again: a fault of the checker, and we ask you to report it." },
  "trace.nothing_checked": { rule: "spec.md#checking-a-trace", summary: "viz trace check: inconclusive, since nothing was checked: the trace has no entry, or its first one records a breach of the assumptions of the proof." },
  "trace.partly_checked": { rule: "spec.md#checking-a-trace", summary: "viz trace check: inconclusive from an entry of an instance on, since the runtime noted a breach of the assumptions of the proof there, or the run of the model ends there, at a dead letter or a late answer that breaks a property. The entries before it are explained." },
  "trace.newer_form": { rule: "spec.md#checking-a-trace", summary: "viz trace check: inconclusive from an entry on that this version does not read: another number of the form, or a kind of entry, step or outcome, or the code of an error of the host's own, that it does not know." },
  "trace.starts_later": { rule: "spec.md#checking-a-trace", summary: "viz trace check: inconclusive, since the trace of the instance starts after its first step." },
  "trace.not_kept": { rule: "spec.md#checking-a-trace", summary: "viz trace check: inconclusive from an entry on that was written while the runtime kept no trace: what its steps were is not in it." },
  "trace.malformed": { rule: "spec.md#checking-a-trace", summary: "viz trace check: a line is damaged, an entry is missing or was changed, two entries claim one place, or one settles a message that was never sent, or was settled before." },
  "trace.other_program": { rule: "spec.md#checking-a-trace", summary: "viz trace check: the header of the trace names another service or component than the files given." },
  "trace.no_instance": { rule: "spec.md#checking-a-trace", summary: "viz trace check: the trace has no instance of the name given, or has not one alone and --witness is given with no --instance." },
  "trace.invalid": { rule: "spec.md#running-a-component", summary: "A step of the trace cannot happen (an action not enabled, a value outside its type, more results than calls), or the scale given for the run is not a power of 10, or has no whole number of ticks for a duration of the program." },
  "trace.start": { rule: "spec.md#the-clock-of-dates", summary: "The start of the run is not an instant the clock can take." },
  "trace.decimals": { rule: "spec.md#time-01", summary: "An instant of the trace has more decimals of ms than are exact, or each step that a seeded run could draw, with the values drawn for it, would pass the exact integers." },
} as const satisfies Record<string, CodeInfo>;

/** The command line: a usage error, a file, `viz gen`, `viz openapi`. */
export const CLI = {
  "usage.unknown_option": { rule: "spec.md#checker-output", summary: "An option the command does not take.", values: ["option"] },
  "usage.bad_value": { rule: "spec.md#checker-output", summary: "An option given a value it does not take." },
  "usage.arguments": { rule: "spec.md#checker-output", summary: "The command is not given the files it takes." },
  "usage.unknown_command": { rule: "spec.md#checker-output", summary: "A command viz does not have.", values: ["command"] },
  "file.unreadable": { rule: "spec.md#checker-output", summary: "A file that cannot be read (its path is the key `file`)." },
  "file.unwritable": { rule: "spec.md#generating-code-and-running-it", summary: "A file that cannot be written (its path is the key `file`)." },
  "gen.generated": { rule: "spec.md#generating-code-and-running-it", summary: "viz gen generated the module." },
  "gen.validation_failed": { rule: "spec.md#generating-code-and-running-it", summary: "viz gen refused to write a module its validator rejects (PO17): a bug of viz gen, not of the component." },
  "gen.named_zones": { rule: "spec.md#named-zones", summary: "Retired: before the generated code computed the clock of a named zone, viz gen refused a program whose date types name one.", values: ["zone"] },
  "gen.frontend_forms": { rule: "spec.md#requests-reads-and-senders-02", summary: "viz gen refused a component that requires a contract with request clauses or reads: the runtime does not run a component as their client yet, so no code is generated without them.", values: ["port"] },
  "gen.described": { rule: "spec.md#describing-the-service-openapi", summary: "viz openapi described the service." },
  "gen.openapi_not_served": { rule: "spec.md#describing-the-service-openapi", summary: "viz openapi refused a service that the adapter does not start, because of a port: it would describe requests that nobody answers.", values: ["port", "adapter"] },
} as const satisfies Record<string, CodeInfo>;
