# Ports of open-source state machines (after 1.0), and other target languages (2.0)

## What this document is

This document holds two plans.

1. **The ports pipeline.** A port takes the state machine of a widely used open-source project and writes it in VIZ.
   Each port then checks the VIZ model and generates code from it, and shows the result next to the original. The
   list below is ordered; work on it starts after 1.0. The first port is a pilot: the maintainers may run it earlier as
   a test of the language.
2. **Other target languages in 2.0.** Today `viz gen` writes TypeScript. Generating other languages is a 2.0 goal.
   The section on it lists what 1.0 must not rule out and the questions still open. It does
   not add work to 0.1 or 1.0.

## Why ports

- The original is public, so anyone can compare the VIZ contract and the generated code with the code it replaces.
- Several of these projects have open issues that are state-machine bugs. A port turns such an issue into a
  concrete target: VIZ either reproduces the bug as a counterexample, or excludes it by construction, or cannot
  express it. In the last case the issue shows a language gap to report.
- Each port gives the cards of the planned README demo: a known change, its effect on the verdict, the regenerated
  code, and the replayed behavior.
- After the release, every port runs on each new version of VIZ (an "ecosystem check"), so the ports also serve as
  a regression suite of real systems.

## Rules for every port

- **Upstream.**
  - Pin the upstream project to a commit, and link the exact files the port models.
  - Use only projects under a permissive license: Apache-2.0, MIT or BSD-3-Clause.
  - Excerpts of the original keep its license and NOTICE, with attribution.
- **Not affiliated.**
  - The port's README says it is an unofficial port, and that the project does not endorse it.
  - The repository name describes the system, not the project, for example `viz-circuit-breaker`. The README
    names the project it comes from.
- **Scope.**
  - A port models the state-machine module, not the whole project.
  - The README lists what is modeled, what is left out, and every finite bound the model uses (nodes, retries,
    queue sizes, ranges).
- **Outcome of each target issue.** Each issue a port targets gets one of these outcomes, filled in when the port is
  done:
  - *reproduced*: the checker finds the counterexample, and the fix is proved;
  - *excluded by construction*: the VIZ semantics cannot produce the failure. For example, two threads inside one
    handler cannot happen, because delivering a message to a component is one atomic step (spec.md, "Semantics", "Actions", rule 5);
  - *not expressible*: a language gap, written down as such;
  - *not a bug*: the upstream project rejected the report, or the model shows the behavior is intended.
- **Counterexamples are hypotheses.**
  - A counterexample is a hypothesis until it is reproduced against the upstream code.
  - A confirmed bug is reported upstream with the trace.
  - A security bug goes through the project's security policy. If the issue is already public, the trace goes on
    that issue.
- **What a port ships:**
  - the VIZ contract and component;
  - the `viz check` output (verdict and state count);
  - the generated code;
  - a side-by-side page (original and VIZ);
  - CI that runs the checker;
  - its demo cards.

## The pipeline

The order puts first the ports with an open, confirmed or reproducible target, and those that need the fewest
language features. "Needs" names the language features a port relies on. Each one has to be checked against the
1.0 design before the port starts.

### 1. Circuit breaker: resilience4j (pilot)

- **Upstream:** [resilience4j/resilience4j](https://github.com/resilience4j/resilience4j), Java, Apache-2.0.
- **Module:** `resilience4j-circuitbreaker/src/main/java/io/github/resilience4j/circuitbreaker/internal/CircuitBreakerStateMachine.java`.
  It is one file, with the states CLOSED, OPEN, HALF_OPEN, DISABLED, FORCED_OPEN and METRICS_ONLY.
- **Targets** (status as of 2026-12-09):
  - [#2602](https://github.com/resilience4j/resilience4j/issues/2602): a call admitted while CLOSED that ends in
    HALF_OPEN with an ignored exception releases a permit into HALF_OPEN. More trial calls are then admitted than
    the limit allows. If the start and the end of a call are separate events, this is an interleaving of events
    and the checker should find it. No maintainer has answered it.
  - [#2533](https://github.com/resilience4j/resilience4j/issues/2533): this issue reports three defects. No
    maintainer has answered it.
    - `reset()` skips the pre-transition hook. This is an unhandled case and is expressible.
    - Concurrent transitions rerun the state constructor and leave orphan timers. This is a race between threads
      inside one object, so it is expected to be *excluded by construction*.
    - The HALF_OPEN timer interrupts its own thread. This is outside the model.
  - [#1090](https://github.com/resilience4j/resilience4j/issues/1090): the HALF_OPEN limit does not hold under
    load.
    - This one is *questioned*, not unanswered. In 2020 a maintainer suggested that the extra calls had been
      admitted while CLOSED. The reporter answered with logs, and no maintainer has replied since.
    - The reporter's logs show that calls time out after 1 s, while the breaker waits 10 s in OPEN.
    - A later comment, by a non-maintainer on 2020-12-22, checked a TLA+ model of the documented design. It found
      the HALF_OPEN limit to be the permitted calls plus the number of calling threads, because calls admitted
      while CLOSED can still be running.
    - The issue stays a target because a model can settle the question. Calls in flight across a state change are
      events, so the case is expressible.
    - The model must use the reporter's timings: a 1 s call timeout and a 10 s wait in OPEN. A run that is merely
      possible is not enough, because it shows only that the case can happen, not that it happened here.
      - If, with those timings, every extra call must have been admitted while CLOSED, the outcome is *not a bug*
        for this report.
      - Otherwise the excess has to come from HALF_OPEN itself, and that run is the counterexample.
- **Needs:** timers (OPEN to HALF_OPEN after a wait), bounded counts (the window of calls), and calls modeled as
  two events (start and end).

### 2. Payment retry: Kill Bill

- **Upstream:** [killbill/killbill](https://github.com/killbill/killbill), Java, Apache-2.0.
- **Module:** the state machines are declared in XML.
  - `payment/src/main/resources/org/killbill/billing/payment/retry/RetryStates.xml` declares `PAYMENT_RETRY`,
    with the states INIT, SUCCESS, RETRIED and ABORTED.
  - `payment/src/main/resources/org/killbill/billing/payment/PaymentStates.xml` declares one machine per
    transaction type: AUTHORIZE, CAPTURE, PURCHASE, REFUND, VOID and others.
  - They run in `payment/src/main/java/org/killbill/billing/payment/core/sm/`.
  - The Janitor is in `payment/.../core/janitor/`.
- **Target:** [#1599](https://github.com/killbill/killbill/issues/1599), confirmed by maintainers.
  - The bug: the account lock is released before `PAYMENT_RETRY` leaves INIT. A concurrent request then starts
    the Janitor on the INIT attempt, before its properties are stored.
  - A fix was merged in PR #2062, but the maintainers wrote that they could not reproduce the bug, so they could
    not verify the fix. The issue is still open.
  - A counterexample trace and a proof of the fixed model would answer exactly that.
- **Needs:**
  - two event sources on one stored attempt: the payment flow and the Janitor;
  - keys, one attempt per payment;
  - a lock modeled as a state of the account.
- **Side by side:** the upstream XML machines next to the VIZ contract.

### 3. Raft membership changes: etcd-io/raft

- **Upstream:** [etcd-io/raft](https://github.com/etcd-io/raft), Go, Apache-2.0. It is the consensus library of
  etcd, the store of Kubernetes.
- **Module:** election and joint-consensus configuration changes.
- **Targets:**
  - [#558](https://github.com/etcd-io/raft/issues/558), confirmed by a maintainer, with fix PR #561 open:
    - a follower persists a second configuration change but crashes before it persists the commit index;
    - after restarting, it can win an election under a configuration two versions old;
    - two nodes then commit different entries at the same index.
  - [#456](https://github.com/etcd-io/raft/issues/456): the project's TLA+ model lacks a guard that the code has,
    so the model reaches two leaders in one term. The code is not affected. This is a case for generating code
    from the model: when both come from one source, they cannot drift apart. The point is about the method, not a
    bug VIZ would find.
  - [#354](https://github.com/etcd-io/raft/issues/354), where a rejected configuration change becomes an empty
    entry without telling the caller, is treated upstream as by design. It is not a target.
- **Needs:**
  - a system of several instances of one component: five nodes, because the trace reported in #558 moves the
    configuration from {1,2,3} to {1,4,5};
  - a crash between two writes to disk;
  - partitions.

  Several interacting instances may be beyond 1.0. If so, this port's outcome is *not expressible* until
  composition exists, and it is the reference case for designing composition.

### 4. Payment orchestration: Hyperswitch

- **Upstream:** [juspay/hyperswitch](https://github.com/juspay/hyperswitch), Rust, Apache-2.0.
- **Module:** the enums `IntentStatus` and `AttemptStatus` in `crates/common_enums/src/enums.rs`, with the
  transitions that are spread across the code.
- **Targets:** the project has GitHub issues disabled. Its merged pull requests name state and concurrency fixes,
  and each one is a target: reproduce the bug it fixes, then prove the fix.
  - #15494, merged 2026-12-02: a race condition while processing a webhook in the decline flow.
  - #13386: a race between updating the authentication value and updating the authentication status.
  - #14931: concurrent payout fulfillment.
  - #14489: concurrent duplicate dispute webhooks.
  - #11491, open: refund amount validation and concurrency.
- **Properties to prove** beyond those targets:
  - no capture after a void;
  - refunds never exceed the captured amount;
  - a retried request with the same idempotency key never charges twice.
- **Needs:** keys (one intent with several attempts), bounded amounts, and an external connector as a `requires`
  port with loss and duplication.

### 5. OAuth 2.0 and OpenID Connect flows: Ory Hydra

- **Upstream:** [ory/hydra](https://github.com/ory/hydra), Go, Apache-2.0.
- **Module:** the login, consent and logout flows.
- **Target:** [#4070](https://github.com/ory/hydra/issues/4070), not yet answered by a maintainer, with fix PR
  #4114 open.
  - The bug: accepting a logout request returns before the session is destroyed.
  - A concurrent authorization request in that window then signs the user back in, silently.
  - This is an interleaving of requests between the browser, the relying party, the consent app and Hydra.
  - It is security-relevant and already public, so a confirming trace goes on that issue.
- **Needs:** several parties as ports, and conversations keyed by session.

### 6. EV charging: EVerest

- **Upstream:** [EVerest/EVerest](https://github.com/EVerest/EVerest), C++, Apache-2.0, a Linux Foundation Energy
  project.
- **Module:** `modules/EVSE/EvseManager/`.
  - `IECStateMachine.cpp` implements states A to F of IEC 61851-1.
  - `Charger.cpp` holds the charging states that the targets touch: `ChargingPausedEVSE`, and the fatal-error
    paths `stop_charging_on_fatal_error_internal()` and `entered_fatal_error_state()`.
  - `manifest.yaml` declares the configuration `state_F_after_fault_ms`.
- **Targets:**
  - [#3511](https://github.com/EVerest/EVerest/issues/3511), filed by a maintainer as a question: when no energy
    is available and the vehicle drops from C to B during the 5 s grace period, the charger stops instead of
    keeping the charge loop alive. This is an unhandled input case.
  - [#3478](https://github.com/EVerest/EVerest/issues/3478), filed by a maintainer: the description of
    `state_F_after_fault_ms`, the code and the standard disagree. This is a case for generated code: the code
    follows the contract by construction.
  - [#1447](https://github.com/EVerest/EVerest/issues/1447), unanswered: a timer callback stops its own timer and
    joins its own thread. Expected *excluded by construction*, because the runtime owns the timers.
- **Needs:** timers, and the vehicle as a peer whose protocol follows the IEC states.

### 7. HTTP/2 streams: nghttp2

- **Upstream:** [nghttp2/nghttp2](https://github.com/nghttp2/nghttp2), C, MIT.
- **Module:** the stream states of RFC 9113, in `lib/nghttp2_stream.c`.
- **Target:** the mitigation of HTTP/2 Rapid Reset (CVE-2023-44487), released in nghttp2 v1.57.0. The property is
  that the resources held by streams opened and reset within a window stay bounded.
- **Needs:** keys (one conversation per stream), time, and bounded counts over a window.

### 8. Alarm panel: Home Assistant

- **Upstream:** [home-assistant/core](https://github.com/home-assistant/core), Python, Apache-2.0.
- **Module:** `homeassistant/components/manual/alarm_control_panel.py`, the manual alarm: disarmed, arming, armed
  modes, pending, triggered.
- **Targets:** none chosen yet. The value of this port is that everyone understands the system, which makes it a
  good demo card: "a wrong code during the entry delay still triggers".
- **Needs:** timers (arming and entry delays).

### 9. Vehicle failsafe: PX4

- **Upstream:** [PX4/PX4-Autopilot](https://github.com/PX4/PX4-Autopilot), C++, BSD-3-Clause.
- **Module:**
  - The failsafe framework is in `src/modules/commander/failsafe/` (`framework.cpp`, `failsafe.cpp`). It selects
    an action: hold, return to launch, land, descend, disarm, terminate, and others.
  - Arming has two states, set in `Commander::arm()` and `Commander::disarm()` in
    `src/modules/commander/Commander.cpp`.
  - The pre-arm checks are in `src/modules/commander/HealthAndArmingChecks/`.
- **Targets:** none chosen yet. Candidate properties: the selected action never moves to a less safe one while the
  cause persists, and the vehicle never disarms in flight except through an explicit action.
- **Needs:** timers, and the cause conditions modeled as inputs.

## Other target languages (2.0)

### What exists today

- `packages/vizlang/src/gen/ts.ts` writes one TypeScript module with:
  - the types of the messages;
  - the service as data;
  - the component as TypeScript functions, one per `on`, statement for statement as the interpreter.
- `packages/vizlang/src/gen/model.ts` writes the service as JSON. That JSON is the typechecked service
  (`RService`) serialized as it is: an internal shape, not a versioned format. Only the service is written as
  data; the component is written as code.
- `test/conformance/` runs the same traces through the interpreter and the generated code and compares them. The
  harness is TypeScript.

### What the ports suggest

The ports span Java (resilience4j, Kill Bill), Go (raft, Hydra), Rust (Hyperswitch), C++ (EVerest, PX4), C
(nghttp2) and Python (Home Assistant). The strongest 2.0 acceptance test for a target language is a port: the
generated module replaces the upstream module and passes the upstream project's own tests for it.

### What 1.0 must not rule out

These are constraints on 1.0, not tasks for it:

- **The semantics stay independent of JavaScript.**
  - Integers are defined by their declared ranges, not by a float64.
  - Instants and durations are defined by their units.
  - The iteration order of maps and sets is defined by the spec.
  - Runtime errors are defined by name.
- **The conformance cases stay data.** The `.viz` sources, the traces and the expected outcomes can be read by a
  harness written in any language.
- **Generated code reaches the runtime only through a documented interface:** ports, messages, timers, monitors and
  dedup. Then a runtime in another language can implement the same interface.
- **Each target is a backend behind one entry point,** for example `viz gen --target ts`. Adding a language then
  means adding a backend, not forking the generator.

### Open questions

- **What is exported?** Two options:
  - the typechecked model as a versioned JSON intermediate form, read by every backend;
  - generators inside vizlang, each reading the typechecked tree.
- **Which runtime?** A native runtime per language, or one shared runtime (for example WebAssembly) with thin
  bindings.
- **Which targets first?** The ports suggest Go and Java.
- **Who maintains a backend,** the core team or the community? Either way, a backend proves conformance by passing
  the language-neutral conformance suite.
