# Item 9: the frontend contract, PO12 to PO15 and PO19 (the proof)

The proof gate of item 9 of the 0.2 design (docs/design/0.2-design.md, "9. The frontend contract", obligations PO12
to PO15, decisions O2 and O3). It defines what a frontend contract is in VIZ, states the language changes, the
runtime's and the adapters' behavior, and a generated client, states each obligation precisely, proves it, places
every assumption on a side of the closed loop, and plans gates and milestones. **Status: draft for review
(2026-12-19); the decisions of section 14 are taken, and milestones M1 (the language and the checker), M2 (the
runtime in process) and the first two parts of M3 (reads and senders in `serveHttp`, 3.9, in the durable
runtime, 3.10, and in `serveDurable`, 3.11 and 3.13), and M4 (`viz openapi`, 6.8.1) are built (section 12).** The durable runtime, and so `serveDurable`, still refuses a program
with a request clause (`runtime.frontend_forms`; 3.8). A proof that does not close stops its item; section 13 lists
what is open, each with proposed solutions.

The code cited is `packages/vizlang/src/run/step.ts` (`Semantics`), `packages/vizlang/src/runtime/index.ts`
(`Runtime`), `packages/vizlang/src/runtime/http.ts` (`serveHttp`, `serveDurable`) and
`packages/vizlang/src/runtime/durable/`, on the branch `release/0.2` after item 1's milestone M4b-1.

## 0. The results in brief

- **A frontend is the peer of a `provides` port**, as every client is today. Item 9 makes that peer something VIZ
  can keep inside the proof: the contract says how requests pair with replies, what may be read, and who may send
  what; the checker proves the component's side; the adapter answers each request with its reply; and a generated
  client is proved to behave as the model's peer. Nothing in item 9 adds a theory the checker lacks: the pairing is a
  shape of the protocol plus a timed `respond`, a read is an expression, a sender is a field the environment chooses.
- **Request/response ports (PO12).** A contract declares `request Req -> R1, R2 within D else T`. Type rules make
  its protocol alternate (request, reply, request, reply) per conversation (RR1 to RR4), and the checker proves the
  generated property that each request has its reply within D (O2: the timeout reply `T` is in the contract and the
  component sends it); in a program with dates, the runtime takes only a request whose bound falls before the end of
  the range the verdict names (rule RR-H). In the model a reply is taken by the client in the step that sends it
  (rule RR-S), and the network's faults on such a port are delays or absorbed copies (Theorem F), so an HTTP
  frontend's lost requests, lost responses, retries and timeouts spend no fault budget. The adapter correlates a
  reply to its request by the request's id, never by the conversation key (Lemma C), which also removes the
  key-reuse hazard of docs/limitations.md ("A reply is matched to its conversation by key only") for these ports.
- **State reads (PO13).** A read is a pure expression over the component's variables, declared in the contract and
  defined in the component, validated by PO17's expression rules, checked for runtime errors at every reachable
  state, answered between steps, and, in the durable mode, linearizable on one node given a fence read (RF).
- **Who may send what (PO14).** `provides cli: Cart from Role` and an `allow { … }` block, deny by default. A sender
  the rule does not allow is refused before anything of the instance is read or written, so the model, whose
  environment sends only with allowed senders, covers every run. The identity's truth is assumed (the identity
  provider), its form is monitored.
- **OpenAPI (PO15).** One wire-shape table drives both the adapter's validation and the printed description. The
  equality "the description accepts exactly what the adapter accepts" holds as stated for the standard parts, and
  the rules no OpenAPI parameter can say (the body cap, I-JSON, header pairs) are listed as data in `x-viz` rules,
  so `Acc_adapter = Acc_standard ∧ Acc_x-viz` exactly.
- **The generated client (PO19, proposed).** A fixed library (`packages/vizlang-client`) interprets the contract's
  tables; the generator writes data and types only. Its theorem: every wire behavior of the client, for any
  application code above it and any network answer, is the behavior of the model's free peer, with E1 (it follows its
  contract), E3 (one id per message, kept on retries), D-FT-1 (an unknown outcome is never taken as "not taken": the
  request keeps its send in the model, in flight, delivered, replied or refused as the server left it) and D-FT-2
  (retries make only copies) proved for it instead of assumed, given that the application's credentials
  authenticate every attempt of a request as one sender (open item OI-14).
- **The closed loop.** Every client behavior is inside the model (a generated client by PO19; any client by Theorem
  F and the gate), or is refused with no action of the model (a forbidden sender, a request outside the protocol, a
  stale contract, an Origin not allowed), or is reported as a breach (`client_deviation`, `sender_form`). CORS is
  outside the model and is proved to add no behavior (Lemma X).
- **Durable mode.** A reply is recorded in the commit that sends it; the response index answers a retry with the
  reply, or with `202 pending` before it; replies are never settled `lost`; a crash between the reply's commit and
  the HTTP response is an unknown outcome at the client, resolved by its retry while the server retains the request's
  id (D-FT-1; open item OI-11, and OI-12, decided: retention by age on rr ports, durable-proof.md L9a). Item 9's
  durable part needs item 1's M4b-2 (finding ids, Q10's monitors, built) and M4c (retention by age, OI-12 (b), and
  authenticated peers, OI-13 (a); built) first.
- **Twenty-one questions** for the owner (section 14), each with options, impacts and a recommendation.

## 1. Scope

### 1.1 What a frontend contract is in VIZ

VIZ checks one component against free peers (docs/design/n8-composition.md, 1.1): the peer of a `provides` port
sends any message its protocol state allows, with any values. A frontend (a browser application, a mobile
application, a command line, an agent) is such a peer. Today it can send a message (`POST
{base}/v0/{entity}/{port}/{Msg}`), but the component's reply leaves as a new POST to the peer's URL, which a browser
cannot receive; there is no read of state, no CORS, and anyone who reaches the URL may send any message the protocol
accepts (the design's section 9).

A **frontend contract** is a contract of a `provides` port that a client outside the server process uses over HTTP,
with four additions, each part of the checked program:
1. **pairing**: which reply answers which request, and within what bound (request/response, section 2.1);
2. **reads**: what a client may learn of an instance's state without a step (section 2.3);
3. **senders**: which sender may send which message or read (section 2.4);
4. **identity**: the contract's hash, so a client built for one contract is refused by a server of another
   (section 2.5).

Around it, outside the checked program but inside item 9: the adapter's HTTP exchange for these ports (section 3),
CORS (configuration, section 3.5), the OpenAPI description (PO15), and the generated client (section 4).

**The client as a checked environment.** The model's free peer is the environment the component is checked
against. Item 9 does not check a frontend's own logic (that is a component of a `system`, N8, 0.4: open item OI-2);
it proves that the generated client's wire behavior is a behavior of that free peer (PO19), and monitors the clients
that are not generated where a deviation is observable (A6). So a frontend is inside the model by construction
(generated client) or inside it up to a reported breach (any other client).

### 1.2 What item 9 delivers, and what it does not

Delivers: the language changes of section 2 (parser, type rules, codes, the JSON form of O4); the checker's
semantics for request/response ports, reads and senders; the runtime's reply records, reads and sender check; the
request/response exchange in the durable adapter (`serveDurable`; the in-process adapter refuses rr ports, decision
Q5); both HTTP adapters' reads, senders and CORS; `viz openapi`; the client library and `viz gen
--target client`; the gates of section 11.

Does not deliver: server push to a browser (OI-1); a frontend's logic checked with the server (OI-2, N8); reads
that return collections (OI-3); templates, example applications, and
integrations with an identity provider or a database, which lie outside the proof boundary (section 9).

### 1.3 Terms

- **rr port**: a `provides` port whose contract declares `request` clauses (a request/response contract). The
  component is the provider; the frontend is the client.
- **Request**: a `?` message of an rr contract; **reply**: a `!` message of it. **Exchange**: one request and its
  reply on one conversation.
- **Request id** `r`: the request's message id (`Idempotency-Key`, section 3.2). **Reply record**: what the runtime
  keeps of an exchange, by `(instance, port, r)`.
- **Sender**: the value of the port's sender type the adapter gives a request (section 2.4).
- **Definite answer**: an HTTP answer that says whether the runtime took the request; **unknown outcome**: any other
  ending of an attempt (D-FT-1; section 3.6). An answer of checks 1 to 8 that refuses the attempt is definite only
  while no earlier attempt of the same request id may have been taken (3.6, "Refusals before the record").
- **Generated client**: the library of `packages/vizlang-client` with the data `viz gen --target client` writes.
- E1 to E5 are L0's environment (docs/design/durable-l0.md, 5.1); EA1 to EA5, SA1 to SA4, R1 to R6 are item 1's
  (docs/design/durable-proof.md 1.3, docs/design/durable-op6.md); A1 to A4 are PO11's monitors
  (docs/design/po11-proof.md, section 2).

## 2. The language changes

### 2.1 Request/response contracts

```
type CartId = opaque
type Item = enum { Tea, Cake }
type Qty = int[1..5]
type Amount = int[0..100]
contract Cart {
  key cart: CartId
  message Add(item: Item, qty: Qty)
  message Added(total: Amount)
  message Full
  message Busy
  message Pay
  message Paid
  message Declined
  protocol {
    initial Open
    Open   ? Add -> Adding
    Adding ! Added -> Open
    Adding ! Full -> Open
    Adding ! Busy -> Open
    Open   ? Pay -> Paying
    Paying ! Paid -> Done
    Paying ! Declined -> Open
    Paying ! Busy -> Open
  }
  request Add -> Added, Full within 200ms else Busy
  request Pay -> Paid, Declined within 5s else Busy
  read Total: Amount
  read Settled: bool
}
```

`request Req -> R1, …, Rn within D else T` declares that each `Req` is answered by exactly one of `R1 … Rn, T`, at
most `D` after the component receives it, and that `T` is the reply the component sends when it cannot give one of
the others in time (O2). `within` and `else` are required.

`key fresh cart: CartId` in place of `key cart: CartId` says that a key is used by one conversation only: the client opens
each conversation with a key that no closed conversation of the port had (decision Q17 (a)). `fresh` is a word of the
language only there, before a name: `key fresh: K` is a key named `fresh`. The model's peer never does otherwise (RR-K,
2.2), and the runtime refuses the client that does (3.8).

Type rules (codes in section 2.7). Let `Q` be the states of the protocol, `I` its **idle** states and `P` its
**pending** states.

- **RR1 (messages).** Every `?` message is the request of exactly one clause; every `!` message is a reply (an `Ri`
  or the `T`) of at least one clause; `T` is not among the `Ri` of its clause.
- **RR2 (states).** `Q` is split into `I` (every transition out is `?`, or none: a final state) and `P` (every
  transition out is `!`, and there is at least one). `initial` is in `I`.
- **RR3 (alternation).** Every `?` transition goes from `I` to `P`; every `!` transition goes from `P` to `I`. All
  the `?` transitions into one pending state `p` carry the same request, whose clause is `cl(p)`; the labels out of
  `p` are replies of `cl(p)`, and include `T` of `cl(p)`.
- **RR4 (no timeouts, no sends of the client's side).** An rr contract has no contract timeout (`after`) and no
  `idempotent` (a promise of a `requires` contract's provider). Notifications the server starts are a port of their
  own (OI-1).
- **RR5 (ports).** An rr contract is used on a `provides` port, which is `dedup` whether or not it says so (section
  3.1 needs the records), or on a `requires` port of a component that calls such a service (section 8.6).
- **RR6 (fresh keys).** `key fresh` is in a contract with request clauses, used on `provides` ports. In another contract
  nothing tells a client that opens a key again from a copy of its first message that the network brings late, since only
  these ports have a record of each request; and on a `requires` port it is the component that opens, which RR-K says
  nothing of (OI-18).

The clause generates, for each request `Req` of port `p`, the property (named `p.Req.answered`, listed in the
verdict):

```
for each k: after p[k]?Req respond p[k]!R1 or … or p[k]!Rn or p[k]!T within D     // keyed port
after p?Req respond p!R1 or … or p!Rn or p!T within D                             // unkeyed, or a `per` component
```

The timed `respond` is a safety property (docs/spec.md, "Time"): the checker proves it on every run, with no
assumption of quiet clients. A component that waits on a `requires` port arms a timer and sends `T` when it fires;
the checker tells it when the bound can be missed, with the lag counted (a timer fires within `[deadline, deadline +
lag]`). In a program with dates the proof covers the runs inside the range it names, and a request whose bound falls
at or after the range's end is not taken (RR-H, 3.2).

### 2.2 The model of a request/response port

Three rules change the semantics (docs/spec.md, "Semantics"), on rr ports only; every other port keeps rules 1 to 8.

- **RR-S (a reply is taken at its send).** Rule 5.4, for a send `p[c]!R` on an rr port: the component's protocol
  state moves, the event `p[c]!R` happens, and the peer's protocol state moves by the same transition in the same
  step; the reply joins no queue. Rules 2, 6 and 7 never see a reply.
- **RR-R (a refused request returns the peer to where it was).** Rule 4 (rejected), a rejection for a value outside
  its window, a `~Refused` opening and a `~Parked` request (refusal-policy.md) on an rr port set the peer's protocol
  state of the conversation to the component's (for `~Refused`, the conversation is not open on either side). The
  current rule 4 leaves the peer ahead (refusal-policy.md RP-F1): for rr ports this closes RP-F1. Each of these
  refusals commits, and the runtime records it (`ref`, 3.1): a retry of the refused request is answered from that
  record (check 8, 3.2) with the same refusal, so a request is refused at most once and never taken after its refusal.
- **RR-F (faults).** `loss`, `dup` and `reorder` budgets that name an rr port apply to its requests only. With RR-S
  and the records of section 3.1 they are not needed for HTTP clients (Theorem F); a program may still declare them.

A contract with `key fresh` has one rule more:

- **RR-K (a used key opens nothing).** A key is **used** on port `p` when a conversation of it that the component took part
  in closed (the component's side reached a final state). Rule 1 offers no message that opens a conversation of `p` with a
  used key, and a trace that sends one is refused as not enabled. An opening that the component did not take does not use
  its key: one that was refused (RR-R) or lost leaves the client where it was, free to ask again, with a new request id. In
  a `per` component the port has one key, the instance's, so it has one conversation in the life of the instance. The
  state keeps the used keys of each such port, and forgets one when nothing else in the state holds its value: Lemma K
  (6.12) says why the verdict is the same as with all of them.

The generated property needs `for each` with a timed `respond` on keyed ports. If the checker of 0.1 does not take
that combination, M1 adds it with a differential test against the reference explorer (OI-9).

**What the model gains.** With RR-S the queues from the component on an rr port are always empty, so the model of
an rr port is smaller than that of an ordinary port: one request at most in flight per conversation (the peer
cannot send in a pending state), no reply in flight, no copies of replies.

### 2.3 Reads

The contract declares a read's name, parameters and result type; the component defines it:

```
type Count = int[0..5]
contract Cart { …  read Total: Amount  read Line(i: Item): Count  read Settled: bool }
component CartImpl for Shop per c: CartId {
  var total: Amount = 0
  var lines: map Item to Qty max 2
  var settled: bool = false
  read Total = total
  read Line(i) = lines[i] ?? 0
  read Settled = settled
  …
}
```

`Line` returns `Count`, not `Qty`: an item with no line reads `0`, which is outside `Qty = int[1..5]`, so with the
result type `Qty` the checks on a state below would report `runtime_error` for `Line` at the initial state (the map is
empty). (The map syntax above is illustrative; M1 writes the example with the collection forms of docs/spec.md and
adds it to `examples/` with its verdict.)

- **RD1 (pure).** A read's expression uses the component's variables, the instance key, the read's parameters,
  constants, operators, aggregates over collections, and nothing else: no external, no `now`, no `now(D)`, no
  `now(H)`, no `new`, and no comparison of two instants or of two timeline values (an instant or a timeline value may
  be compared with `none`): their order is part of the clock of a state, not of its variables. The expression forms of
  handlers have no assignment, so RD1 makes a read a function of the variables.
- **RD2 (types).** Parameters and the result are of types a message field may have (docs/spec.md, "Types"), but for
  instants, timeline values and types with a window (a window is checked when a message arrives). No collection is
  returned, so no iteration order can leak (D-INT-8, by construction).
- **RD3 (names).** Reads and messages share the contract's names; every read of the contract is defined by the
  component, once.
- **Checks on a state.** The checker evaluates every read at every reachable state, for every value of its
  parameters, and reports `runtime_error` with the read's name when one fails (an arithmetic error, a result outside
  its type). The argument lists are chosen as the environment chooses a message's fields (`forEachChoice` in
  check/domains.ts): an opaque parameter takes each value in the state, each new value an earlier parameter of its
  type took, and one more new value, so every pattern of equalities among the parameters and the state's values is
  tried (with two opaque parameters of one type and none in the state: `(#1, #1)` and `(#1, #2)`). A read that fails
  only on distinct arguments, such as `(a == b) or (1 / zero == 0)` with `zero` 0, is therefore reported. So a read
  of a proved program never fails in the runtime.
- **Read events.** `cli@Total(v)` is the event "the client of `cli` read `Total` and got `v`", usable in properties
  where an event is (decision Q7). It is an action of the environment, at any state, that moves monitors and
  nothing else. A program whose properties mention no read event does not explore read actions at all: they change
  no state, so removing them changes no verdict (they are not counted as enabled actions by the obligation and
  deadlock checks, which treat them as a client's new message is treated).

### 2.4 Senders

```
type Role = enum { Customer, Support }
service Shop {
  provides cli: Cart max 4 from Role
  allow {
    cli?Add by Customer
    cli?Pay by Customer
    cli@Total by Customer or Support
    cli@Line by Customer
    cli@Settled by any
  }
  …
}
component CartImpl for Shop per c: CartId {
  on cli?Pay from who { … }
}
```

- **SN1.** `from T` on a port declares that every message and read on it carries a sender of type `T`, an enum
  (roles, O3) or an opaque type (an identity). One sender type per port (decision Q10).
- **SN2 (deny by default).** On a port with `from`, every request and every read is listed in `allow` exactly once;
  a missing one is an error, not an implicit allowance. `any` is every value of `T` (the only form for an opaque
  `T`: the sender is authenticated, and the component decides with it).
- **SN3.** A handler may bind the sender (`from who`); an event may match it (`cli?Pay from Customer`, `cli?Pay
  from who` binding `who` in `precedes each`, `respond`, `only if` and the amounts of `always`, as fields are).
  A name that is no value of `T` must be compared: some event on the other side of the property uses it. Otherwise
  `from Custmer` would bind a name nobody reads and match every sender, and a goal or a property about one sender would
  be judged for all of them; it is `type.sender_value`. The names a goal or an amount binds are compared with nothing,
  so there the sender is always a value of `T`. An enum with a value `any`, which `allow` could not tell from `any`, is
  `type.sender_type`, and a message received or a read with a field named `from`, the sender's name in a trace, is
  `type.name_hidden`. **Decided under the owner's standing approval (2026-12-22).** It refuses programs that this
  milestone accepted before its release; no released program has `from`.
- **Model.** Rule 1 on such a port chooses the sender with the message: an enum among the allowed values, an opaque
  identity as an opaque field (a value of the state or one new value, renamed canonically). The client's last
  message (rule 8) and a `dedup` record keep the sender with the message.

### 2.5 The contract's identity

`viz gen` computes `contractHash(C)`, the SHA-256 of the canonical JSON form (O4) of the contract `C` alone (its
messages, protocol, keys, request clauses and read declarations; not the service, the component or `allow`). The
generated client sends it as `Viz-Contract`; the adapter refuses a request or read whose `Viz-Contract` is present
and differs (409, `runtime.contract_mismatch`), before any instance access (decision Q18). A request without the
header is taken as today. So a frontend bundle cached from an older contract cannot act on a server of another,
while a change of the component alone (same contract) keeps clients working.

*As built (M3-1).* The hash is `contractHash` of `runtime/http-frontend.ts`, over the contract as the generated module has it:
the messages with their directions and fields, the protocol and its timeouts, `queue`, `idempotent`, `order none`, the key,
the request clauses and the reads. It leaves out what a client cannot see on the wire: the names of the contract and
of its types, the sender that a service adds with `from`, and the release and rules of a named zone. The order of the
messages and of the reads does not count; that of the fields, and of an enum's values, does. The adapter computes it from
the module, so the module does not carry it; `vizlang/runtime/http` exports it for M5's generator.

### 2.6 What `viz check --json` adds

A `proved` result gains, per rr port, `requests`: `[{"port", "request", "replies", "else", "within_ms",
"property"}]`; `reads`: `[{"port", "read", "params", "type"}]`; `senders`: `[{"port", "type", "allow": [{"event",
"by"}]}]`; and the ledger rows of section 7 in its assumption ledger (item 10). The JSON form of a program (O4)
carries the same clauses as data, so an agent never parses the text.

### 2.7 Codes

New codes, in the registry's areas (`src/codes/`), never renamed once released:

| code | when |
|---|---|
| `type.rr_request_clause` | RR1: a `?` message in no clause or in two, a reply in no clause, `T` among the `Ri` (`values`: `message`, `rule`) |
| `type.rr_state_mixed` | RR2: a state with both `?` and `!` transitions out, or a pending state with none (`state`) |
| `type.rr_alternation` | RR3: a `?` into a non-pending state, a `!` into a non-idle one, a pending state reached by two requests, or a reply outside its clause (`state`, `message`) |
| `type.rr_timeout_or_idempotent` | RR4 |
| `type.rr_port_side` | RR5: `serve within` on a port that is not a `provides` port with request clauses, or `redeliver` or `dead_letter` on a port with them; RR6: a contract with `key fresh` on a `requires` port (`port`, `contract`) |
| `type.key_fresh` | RR6: `key fresh` in a contract without request clauses (`contract`) |
| `type.read_impure` | RD1 (`read`, `construct`) |
| `type.read_type` | RD2 (`read`, `type`) |
| `type.read_definition` | RD3: a read undefined, defined twice, or clashing with a message (`read`) |
| `type.sender_unlisted` | SN2 (`port`, `event`) |
| `type.sender_value` | SN2, SN3: in `by`, in an event of a property, a goal or an amount, or in a handler, a sender that is no value of the port's sender type and that no other event is compared with, or a sender where there is none: a port without `from`, a message the component sends, an event of the runtime (`port`, `value`) |
| `type.sender_type` | SN1: a sender type that is neither an enum nor an opaque type, or `from` on a `requires` port (`port`, `type`) (M1) |
| `type.read_key` | a read event written with a conversation's key (`port`, `read`) (M1) |
| `syntax.request_clause_form`, `syntax.allow_form` | a clause without `within` or `else`; an entry of `allow` without `by` (`found`) (M1) |
| `limit.read_arguments` | a read with more combinations of arguments than the state budget, in a state the search or `viz run` reaches, or the reads the properties and goals name with more choices together (M1) |
| `gen.frontend_forms`, `runtime.frontend_forms` | `viz gen` and the runtime's constructor, given a `requires` port whose contract has request clauses or reads (8.6); `runtime.frontend_forms` also, until M3 is done (3.9), from the durable runtime, given request clauses; from `serveHttp` until M3-1, and from `serveDurable` until M3-2, given any of these forms (`port`) (M1, M2) |
| `runtime.sender_refused` | 403, PO14 |
| `runtime.unauthenticated` | 401: the host's `authenticate` refused the request |
| `runtime.id_reuse` | 409: a request id seen with another content (section 3.2) |
| `runtime.key_reuse` | 409: an opening, under `key fresh`, with a key whose conversation closed (3.8) |
| `runtime.contract_mismatch` | 409, section 2.5 |
| `runtime.origin_refused` | 403, section 3.5 |
| `runtime.rr_needs_durable` | `serveHttp` refuses to start a service with an rr port (decision Q5) |
| `client.not_allowed`, `client.outcome_pending`, `client.unknown_outcome`, `client.gave_up`, `client.desync`, `client.contract_mismatch`, `client.needs_storage` | the generated client (section 4) |
| `gen.client` | `viz gen --target client` succeeded |

Three breach kinds join PO11's: `client_deviation` (A6), `sender_form` (A7) and `service_time` (A8, decision Q20), each
reported exactly once through `onBreach` with an occurrence identity (section 6.5); RR-H's refusals are an occurrence of
their own of the kind `outside_date_range` (A9, 3.8). The numbers follow PO11's own monitors, A1 to A5: this document
first called these three A5 to A7, before item 4 gave A5 to `tz_rules_differ`, whose identities (`A5|zone|n`) a store may
hold; the ones of item 9 were not built then, so they are the ones renamed.

## 3. The runtime and the adapters

### 3.1 Reply records

For an rr port `p`, the runtime keeps per instance:
- `pend[p, c]`: the request id `r` and the content hash `h` of the request taken on conversation `c` whose reply has
  not been sent yet (at most one per conversation, by Lemma A);
- `rep[p, r]`: for an exchange whose reply was sent, `(c, h, reply message, reply id, fields)`;
- `ref[p, r]`: for a request the gate refused at a step that commits (rule 4, `~Refused`, `~Parked`: RR-R), `(c, h,
  the answer)`, written by that step's commit (in the durable mode, the commit of a rejection is in the response index
  today, M4b-1, with its 409 as the response: 3.7).

`h` is the canonical text of (message, fields, conversation key, sender) itself, and not a hash of it: two requests have
the same `h` exactly when they are the same request, with no assumption on a hash function (the same choice as for the
signed strings of durable-op6.md 11.2, which carry the body's bytes). When a step sends `p[c]!R`
(by RR3 it is the reply to `pend[p, c]`), the same commit moves the entry from `pend` to `rep` (in the durable mode,
in the payload, one transaction with the step: SA1). `rep` and `ref` keep an entry within the response horizon of
item 1 (Q10: the last `R` commits that took inputs on the port, all conversations together, so a count and not an age;
by the owner's decision on OI-12 ((b), 2026-12-20; its details, 2026-12-21), an rr port has retention by age
instead, which item 9's M3 turns on:
each entry kept until its commit's instant plus `E + σ`, never dropped by count, a full port deferring a new id,
durable-proof.md Q10 amended and L9a, built with item 1's M4c), and the runtime's own replies on an rr port are
settled taken at their commit (RR-S): no publisher, no settlement, no `lost`.

### 3.2 The HTTP exchange of an rr port

An rr port is served by `serveDurable` only (decision Q5 (b)): its reply records live in the payload, under SA1 and
PO2's monitors. `serveHttp`, whose records would be in memory and lost at a restart, refuses to start a service with
an rr port (`runtime.rr_needs_durable`); its reads, senders and CORS are as below.

A request is `POST {base}/v0/{entity}/{port}/{Req}` with the fields as today, and:
- `Idempotency-Key`: required on an rr port (400 without it; D-E2E-5); it is the request id `r`. `Message-Id`, if
  present, must equal it (as in the durable mode today).
- `Conversation-Key` on a keyed port, as today; on one keyed by the instance it may be left out (3.9, 11).
- Optional: `Viz-Contract` (section 2.5), the fencing headers of a VIZ sender (`Viz-Store` with `Viz-Generation`, and
  the echo `Viz-Fence` with `Viz-Fence-Store`, as item 1 built them; the generated client sends none of them: 3.7;
  that the adapter takes them from any client is open item OI-13, closed by its form (a), decided: from item 1's M4c
  they are taken only with a `Viz-Signature` of the store they name, durable-op6.md section 11),
  and whatever the host's `authenticate` reads (typically `Authorization`).

The adapter answers, after the checks of 3.4:
- `r` in `rep[p, r]` with the same `h`: **200** `{"outcome": "replayed", "reply"}`, nothing run (an absorbed copy);
- `r` in `ref[p, r]` with the same `h`: the recorded refusal, with its status of 3.6 (409 `rejected` with its reason,
  429 `refused`, 202 `parked`) and `Idempotent-Replayed: true`, nothing run (an absorbed copy): neither the gate nor
  RR-H is evaluated again, so a retry that arrives after the window has opened, after the conversation has moved, or
  at or after `t_end`, gets the refusal its first attempt got;
- `r` in `rep`, `ref` or `pend` with another `h`, or on another conversation: **409** `{"outcome": "rejected", "code":
  "runtime.id_reuse"}`, nothing run, breach A6;
- `r = pend[p, c].r` with the same `h`: the request waits (below), nothing run;
- otherwise `receive` runs the step: `received` and the reply sent in that step: **200** `{"outcome": "received",
  "reply"}`; `received` and no reply yet: the request waits; any other outcome: the status of today's table
  (section 3.6), and no reply.

`reply` is `{"message", "id", "fields"}`. The body of a 200 on an rr port carries the reply, the instance's
`version` (a count of its commits) and nothing of the step's other events or sends (decision Q12: a frontend must not
see the component's calls to its backends).

**Waiting.** A request that waits is held open until the reply's step commits, then answered 200 with it, or until
the adapter's `hold` (default `D + lag + 1s`) passes, then answered **202** `{"outcome": "pending", "retry_in"}`. A
202 is definite: the request was taken, its reply is not sent yet; the client asks again with the same id. Several
held HTTP requests of the same `r` (the original and retries whose connection the client may have abandoned) are all
answered with the reply.

**The end of a range of dates (rule RR-H).** In a program whose verdict names a range (docs/spec.md, "The clock of
dates", "The horizon"), let `t_end` be the first instant after the range's last unit (with several clocks, of where
their ranges overlap). The checker's runs stop at `t_end` and no obligation is reported because of the stop, so the
generated property says nothing of a request taken at an instant `t` with `t + D ≥ t_end`: no run it explores passes
that bound, a reply that waits on a timer or a backend may be due after `t_end`, and the runtime refuses every step from
`t_end` on. (On today's checker, a component whose reply timer fires 48h after the request, with a range of one day and
`within 72h`, is proved, though no run inside the range has the reply.) So the runtime takes a request of an rr port
only at a step whose clock reading `t` has `t + D < t_end`, `D` the bound of its clause. A first arrival with `t + D ≥
t_end` is refused before the step, as a step outside the range is (docs/spec.md, "In the runtime"): the state kept,
nothing recorded (its retry is not a copy), answered 500 `violation` of kind `outside_date_range`, and the breach
`outside_date_range` reported once per stretch of such refusals, as for a run that leaves the range. A retry of a taken
request, or of one the gate refused at a step that committed, is answered by check 8 from its record, before this
rule, as before. In the model the refused attempt is no action; once the
client takes that answer the peer has not sent (6.9, case NS2: a request whose attempts that reach check 9 are all
refused by RR-H, one of those answers taken, has no action in `ι`), which a free peer may do, and in the image of every
prefix of the execution in which no such answer is taken its send stays in flight (6.9, PO19 (v)), which a free peer may do as well, so the runtime's runs stay runs of `M(P)`, and in each of them every request taken
has its bound before `t_end`. The rule is the runtime's and not the checker's: counting `t_end` as reaching every bound,
or reporting a request whose bound crosses `t_end`, is sound but fails every program with dates whose rr component ever
waits (a request can be taken in the last `D` of the range), which is the case O2's timeout reply exists for; RR-H keeps
every verdict as it is and makes the runtime take only the requests the verdict covers. A program with no dates has no
`t_end`, and RR-H does nothing.

### 3.3 Reads over HTTP

`GET {base}/v0/{entity}/{port}/{Read}`, parameters as query fields with the wire form of message fields, answered
**200** `{"read", "value", "version"}`. A read runs no step, no monitor and no hook, reads neither the clock nor the
counters, records nothing of the instance, and does not create it: an instance that has no state answers from the
initial state, whose key, in a `per` component, is the host's `instanceKey` of the entity. A read on an instance in its
exclusive window (a host callback during a step) is refused with `runtime.reentrant_delivery`, so every answer is a
state at a step boundary. Reads are not entry points of PO11's section 2 (no monitor of the instance runs), as
`snapshot` is not; a sender that is no value of the port's type is reported on a read as on a message (A7), which is not
of the instance.

In process, a read is `Runtime.read(entity, port, read, args, { sender })`, with parameters and result in the wire form of
message fields (3.8).

### 3.4 Senders, and the order of the checks

The adapter takes a host function `authenticate(request) → sender | refusal` (on a port without `from` its value is no
sender to the component, and tells the adapter one caller from another: 3.9, 4). The checks of a request run in this
order; each refusal is answered before anything after it runs:

| # | check | answer when it fails | reads the instance |
|---|---|---|---|
| 1 | the target: visible ASCII, a path that is there, percent-encoded, the method, and for `serveDurable` a name of at most 256 bytes (OI-30) | 400, 404, 405 | no |
| 2 | CORS: an `Origin` that is present and not allowed (3.5) | 403 `runtime.origin_refused` | no |
| 3 | size, I-JSON, the wire shape (PO15) | 413, 400 | no |
| 4 | `Viz-Contract` | 409 `runtime.contract_mismatch` | no |
| 5 | `authenticate` | 401 `runtime.unauthenticated`; a sender outside `T`: 500 and breach A7 | no |
| 6 | `allow` (PO14) | 403 `runtime.sender_refused` | no |
| 6a | on a port keyed by the instance, for a message and for a read, a `Conversation-Key` that is given and is not the instance's key (3.9, 11) | 400 | its key alone |
| 7 | fencing (durable mode): (a) a request with a fencing header has no `Origin` (OI-13 (b)), and carries a `Viz-Signature` of the store it names (OI-13 (a), durable-op6.md 11; from item 1's M4c); (b) R3, its generation not below the instance's fence of that store | (a) 403 `runtime.peer_unauthenticated`; (b) 412 | (a) no; (b) yes (the fence) |
| 8 | request id (3.2) | 200 replayed, the recorded refusal, 409 id_reuse, wait | yes |
| 9 | `receive`: routing, the protocol gate, windows, `max`, the range of dates (RR-H, 3.2), the step | today's table | yes |

Checks 1 to 6, and check 7 (a), are functions of the request, the port table and the configuration: they read no
instance and no store. That is what PO14's proof needs (6.7), and what keeps a refused sender from learning anything
of an instance, a reply record included. In the durable mode, check 7 (a) runs earlier than its row, as built
(durable-op6.md 11.6): after the size and the form of the fencing headers, and before the JSON part of check 3 (the body
as JSON, the wire shape), so a request with fencing headers whose signature fails is answered 403 whatever its body. It
is a function of the request and the configuration wherever it stands among checks 1 to 7 (a), so nothing here depends
on that place. A header that a check of a request with fencing headers decides on (`Viz-Contract` for check 4, a
credential for check 5) must be in the string that request's signature and its answer's cover (durable-op6.md 11.2):
otherwise a signed 409 or 401 can be obtained for a request the receiver takes. Both are, since M3-2 (3.11, 2; Lemma M of 6.13), and
`authenticate` is given no other header of such a request (3.11, 3). `Origin` is not in the string, and need not be: the answer it
gets settles nothing at a VIZ sender (durable-op6.md 11.5), so check 2 leaves such a request to check 7 (a).

### 3.5 CORS

Adapter configuration: `cors: { origins: string[], maxAge?: number }`. The adapter answers a preflight (`OPTIONS`)
with the allowed methods (`GET, POST`), the request headers the client sends (`Content-Type`, `Idempotency-Key`,
`Message-Id`, `Conversation-Key`, `Viz-Contract`, `Authorization`; no fencing header: 3.7), and `maxAge`. On
every answer to an allowed `Origin`, whatever its status (202, 4xx and 5xx included), it sets
`Access-Control-Allow-Origin` and exposes the response headers the client reads (`Viz-Store`, `Viz-Generation`,
`Idempotent-Replayed`, `Retry-After`). A request whose `Origin` is present and not allowed is refused (check 2,
decision Q19), so a browser on another origin causes no step, whatever it sends and whether or not it preflights.
CORS is not authentication: a client that sends no `Origin` passes check 2, and check 5 decides. In `serveDurable` with keys, the
answers of check 2, given before the body is read, have no fencing header and no signature, as those of check 1 (durable-op6.md 11.2).

### 3.6 The answer table

One row per answer. "Class" is the retry class of D-OPS-1; "model" is the answer's image in the run of the model
(PO19's map, 6.9): the actions the answer reveals, each of which stands in that run at the server's step that made
it, not at the answer.

| answer | outcome | class | generated client | model |
|---|---|---|---|---|
| 200 `received` with `reply` | taken, answered | definite | takes the reply once (by its id) | rule 1 at the first attempt, rule 5 if `ι` has not delivered `r` yet, the reply (RR-S) |
| 200 `replayed` with `reply` | a copy of a taken request | definite | takes the reply if not taken yet | if the client has not taken the reply yet (an earlier answer lost, or a 202 before): rule 5 if `ι` has not delivered `r` yet, and the reply (RR-S); otherwise none (an absorbed copy) |
| 202 `pending` | taken, no reply yet | definite | keeps waiting; asks again with the same id after `retry_in` | rule 1 at the first attempt, rule 5 without a reply if `ι` has not delivered `r` yet; otherwise none |
| 202 `parked` | set aside (refusal policy) | definite | the request is not answered; state as before it | `~Parked`, RR-R |
| 409 `rejected`, `reason` `protocol` | not taken | definite | `client.desync` (never for a conformant client: Lemma D) | rule 4, RR-R; breach A6 |
| 409 `rejected`, `reason` `late`, `early`, `window` | not taken | definite | state as before; the reason to the application | rule 4, RR-R |
| 409 `rejected`, `code` `runtime.key_reuse` (`key fresh`) | this attempt not taken; the request was, when it is a retry of a taken opening whose id left the records (3.8, OI-11) | definite, within the retention | `client.desync` (within the retention, never for a conformant client: Lemma D) | none: RR-K has no such opening; breach A6 |
| 409 `id_reuse`, `contract_mismatch` | this attempt not taken | definite on a first attempt, a client fault; on a retry, unknown (below) | first attempt: error to the application; retry: as unknown, the code to the application | first attempt: none; retry: as unknown |
| 409 `runtime.received_before` (a host of `serveDurable` that now gives `authenticate`, or no longer does: 3.11, 7) | this attempt not taken; a request with this id was received before, and nobody knows whether from this sender | unknown | error to the application, which finds out by a read; the same id is not sent again | as unknown |
| 429 `refused` | an opening beyond `max`, not taken | definite | the conversation is not open | `~Refused`, RR-R |
| 503 `deferred` | not taken yet (also a new id on an rr port whose retention is full, reason `retention`: OI-12 (b), durable-proof.md 3.7) | transient | asks again with the same id, at `Retry-After`; when that instant is past `t0 + E` (a full port may ask for up to `E + σ`), the retry is refused as expired (OI-11's check, M3): an unknown outcome, no longer a delay | none (a delay, or a request that stays in flight) |
| 400, 401, 403, 404, 405, 413 | this attempt not taken | definite on a first attempt; on a retry, unknown (below) | first attempt: error to the application (a generated client never sends 400, 404, 405 or 413: PO15); retry: as unknown, the code to the application | first attempt: none; retry: as unknown |
| 412 | a request of a VIZ sender's store at a generation below the instance's fence of that store (R3) | definite on a first attempt; on a retry, unknown (below): an earlier run of the peer sent it and it was taken, a later run was heard, and the earlier one asks again | never sent to the generated client, which sends no fencing header (3.7); if seen, unknown (a forged raise of the fence was open item OI-13, closed by its form (a): from item 1's M4c a raise needs the store's signature, durable-op6.md 11) | none |
| 500 `violation` | the step refused | definite | state as before; error to the application | the model's run ends (a proved program has none, but under a breach); a request refused by RR-H (kind `outside_date_range` before `t_end`), at a first attempt or at a retry: none, the peer has not sent (3.2, 6.9; a retry of a taken request, or of one the gate refused, meets its record at check 8, before RR-H) |
| 500 `error`, other 5xx, network error, reset, timeout, a response the browser hides, a response of a lower generation than taken | unknown | unknown | asks again with the same id until a definite answer, or until the application gives up (`client.gave_up`): the conversation is then `unknown` and the client sends no new request on it (only `resolve()`, 4.2, or a resume after a restart, 4.3, asks again with the same id) | none: the request stays as the server left it, in flight, delivered, replied (the peer took the reply, RR-S) or refused by the gate (D-FT-1, PO19 (v)) |

**Refusals before the record.** The answers of checks 1 to 7 (400, 401, 403, 404, 405, 409 `contract_mismatch`, 412,
413) are given before check 8 reads the record of `r`, and 409 `id_reuse` says that a record of `r` exists with
another content. Each says that **this attempt** was not taken, and nothing of an earlier attempt of the same `r`:
if an earlier attempt was taken and its answer lost, a token that expired, a contract redeployed or an identity that
changed between the attempts makes the retry refused here, while `r` was taken. So such an answer is definite for `r`
only on a **first attempt**: an attempt before which every attempt of `r` (if any) was answered "not taken" (a 503
deferral). On a **retry** (an attempt after one whose outcome was unknown, or after a 202 `pending`), it is an unknown
outcome for `r`: the client keeps `x = waiting(…)` (it gives the code to the application, for instance to renew its
`auth`, and asks again with the same `r`) until check 8 or check 9 answers, or until the application gives up
(`x = unknown(…)`). Answers of check 8 (200 `replayed`, the recorded refusal, the wait) and of check 9 read the
record and are definite on
every attempt that arrives while `r`'s id is retained (in `seen`, and its exchange in the response horizon): in the
durable mode, which alone serves rr ports (Q5), a refusal of the gate (rule 4, `~Refused`, `~Parked`) is committed
and recorded in `ref` (3.1), so check 8 answers a retry of it with the same answer, whatever the state or the clock at
the retry (a window that has opened since included), and the gate never sees that request again. A retry whose
exchange has left the response index while its id is in `seen` gets Q10's breach, a 500
`error` (3.7): the row "unknown" of the table, so the generated client keeps `x = waiting(…)` and asks again, each
attempt gets the same 500 while the record is missing, and the application ends it by giving up (`x = unknown(…)`,
`client.gave_up`); it is never taken as "not taken". On an rr port, with retention by age (OI-12 (b), item 1's M4c),
the response index and `seen` keep `r` until its commit's instant plus `E + σ` (durable-proof.md L9a), so within that
time this 500 does not arise. A retry that arrives after `r`'s id has left `seen` (by Q10's count since M4b-2 on a
port without retention by age; on an rr port only once the reading is past `E + σ` after its commit: 3.7) reaches
check 9 as a new request, and its
answer says nothing of an earlier attempt: a `protocol` rejection there may follow an earlier attempt that was taken,
and the client would reset to `idle` while `r` was taken. That is part of open item OI-11.

This table is data: `viz openapi` prints it (`x-viz-answers`, with the column "first attempt or retry") and the client
library reads it.

**Units, and a VIZ peer's message.** The rows 409 `rejected` and 429 are of a client's request with one message. A unit
of messages, whoever sends it, is answered 200 with the outcome of each message in `deliveries`, also when none of them
was taken (durable-l0.md, L0-F16). A deferred message or a refused step turns the whole unit away, with the 503 or the
500 of that message, which is the last one in `deliveries`; of each before it the answer has the outcome alone. A step that throws does too, with the row 500 `error`,
which has no `deliveries`. A VIZ peer's message (fencing headers and an id) is a unit
of one: its 409 or 429 is a 200 with the same body. Both adapters answer so. Of a unit that waits, `serveHttp` says `"outcome": "deferred"`, and `serveDurable` `"refused"`
(durable-l0.md, L0-F27); and `serveHttp` has one row more, 500 `runtime.recorded_not_run`, `unknown`, for a unit with a message on record after one that is not, on a `provides` port without a broker. Each of these outcomes has the class of its row above.
On a port whose broker redelivers a message can also be `ignored` (f9-redelivery-proof.md, 9.4 and 9.5): alone with the reason `acknowledged` or `told`, and in a unit with `acknowledged` alone, since `told` needs the broker's identity of the enqueue, for which a unit has no place. Both are 200, and definite.

### 3.7 The durable mode

`serveDurable` serves rr ports with item 1's runtime. What item 9 adds:
- `pend`, `rep` and `ref` are in the payload; the commit of the step that sends a reply moves the entry (one
  transaction), and the commit of a step the gate refuses writes its `ref` entry. The response index (durable-proof.md,
  Q8) answers a retry: the reply if `rep` has it, 202 if `pend` has it, the recorded refusal if `ref` has it (as it
  answers a retry of a committed rejection today, M4b-1), from the commit records, in this run or a later one, with
  `Idempotent-Replayed: true`.
- A crash after the reply's commit and before the HTTP response is written closes the connection: the client's
  outcome is unknown, and its retry is answered from the record by the next run while the server retains `r` (below;
  after that, an unknown outcome at the client, never "not taken": 3.6). No reply is ever settled `lost`.
- A retry whose exchange left the response horizon is reported (Q10's breach) and gets a 500, not run, **while its id
  is still in `seen`** (durable-proof.md L9; the client's outcome is unknown, 3.6). The response index keeps the last
  `R` commits that took inputs on the port, all conversations together (default 64, durable-proof.md 3.2), so a reply
  record leaves it after `R` later commits on its port, whatever its age: under load, a retry of a recent request can
  meet this answer. That was open item OI-12; by its decision ((b), 2026-12-20; its details, 2026-12-21) M3 turns
  on retention by age on every rr port (durable-proof.md Q10 amended, built with item 1's M4c): `seen` and the response index keep each entry until
  the reading is past its commit's instant plus `E + σ`, never by count, and a new request id that finds the port full
  is deferred (503 `deferred`, reason `retention`, `Retry-After`; nothing committed, the id not recorded) instead of an
  entry being dropped, so within `E + σ` of its commit a retry is always answered from its record (L9a, a theorem on
  such ports; after a restart that raised `E`, a retry whose record the earlier run dropped is deferred instead, never
  run as new: durable-proof.md 3.7), and this 500 is left as L9a's monitor.
- What the runtime does with `seen`. Up to M4b-1 a committed id never left it: an id leaves `seen` by a step only when
  that step is refused or throws before its commit (`forget` in `runtime/index.ts`), and the durable commit writes the
  whole instance, `seen` included, in the payload of every commit; so a retry beyond the response index was always
  reported and never taken again, and `seen`, with every payload, grew with every id the instance ever took (OI-12).
  M4b-2 (built) bounds `seen` by Q10's count (`idHorizon`, default 4,096 ids per port, durable-proof.md Q10; on every
  port whose ids it records, requires and `dedup` ports and, since M4b-2, every provides port, 3.2 there): an id
  leaves it after that many later ids on its port, whatever its age. On an rr port,
  with retention by age (OI-12 (b), M4c), it leaves only once the reading is past `E + σ` after its commit, never by
  count. A retry that arrives after its id has left `seen` cannot be told from a new
  request: it reaches `receive` as one, and if the protocol state allows it, it is taken a second time with no breach.
  The guarantee holds for a retry that arrives while its id is in `seen` (its reply while its record is in the index
  too), and the retention this needs covers the latest arrival of a retry of one id (not only its sending: a retry
  can stay in the network). On a port without retention by age neither retention has a lower bound in time; on an rr
  port, with it (OI-12 (b)), both last until `E + σ` after the commit (L9a), and what is left is that every retry
  arrives within that time, which OI-11's expiry check makes a refusal at arrival instead of a second take.
- **Reads (RF, decision Q6).** A read takes the instance's records and the store's fence in one snapshot read (SA4),
  answers only if the fence is the run's generation and the check of the instance passes, and tests the stop flag
  (R6) in the same turn as it hands the answer's bytes to the socket. Its linearization point is the snapshot read.
- **Fencing.** The generated client sends none of the fencing headers (`Viz-Store`, `Viz-Generation`, `Viz-Fence`,
  `Viz-Fence-Store`): for durable-op6.md it is a client outside VIZ, as every other HTTP client, its records are not
  held (R4), and the window W-ext of a late answer to it is closed by R6's tombstones (durable-op6.md section 6,
  decision O5, built with M4b-1). It is not a VIZ sender because that would need more than the echo: the adapter takes
  `Viz-Fence` only with its `Viz-Fence-Store` and the sender's own `Viz-Store` and `Viz-Generation` (`senderHeaders`
  in `runtime/http.ts` answers 400 otherwise), so the client would need an identity and a generation of its own (and,
  from item 1's M4c, a private key that every receiver's `peerAuth` binds to that identity: durable-op6.md 11);
  R4's promise (a sender that echoed a generation refuses every lower one) would need the highest generation it took
  kept across its restarts, which the memory adapter cannot do; and R4 would hold its records until its next echo,
  which a client that never comes back never sends. A client that honors the generation stays the later option
  durable-op6.md 6.6 and its decision O5 name. Within a run of the library, the client still takes an answer of a
  generation lower than one it
  took of the same `Viz-Store` as no answer (unknown, 3.6), so its view never goes back to an older run's; no proof
  rests on this (a late answer of an older run is a true one, the commit it acknowledges being on the chain, and R6
  keeps it named: durable-op6.md 6.1), and a restart, which forgets it, loses nothing.

### 3.8 The runtime in process (M2)

`Runtime` runs the rules itself, so that both adapters (M3) and a host that has no HTTP get the same ones. What it does,
and what the text above left open or said otherwise:

- **What still refuses the forms, until M3 is done.** The durable runtime, and so `serveDurable`, refuses every program with a request
  clause with `runtime.frontend_forms`, before a runtime is made; `serveHttp` refuses
  the request clauses alone, with `runtime.rr_needs_durable`, and for good (Q5). `viz gen`
  (`gen.frontend_forms`) and `Runtime` (`runtime.frontend_forms`) refuse one form only: a contract with request clauses or
  reads on a `requires` port, where the component is the client (8.6).
- **The records.** One field of the instance, `rr`, holds them: a record per request id of an rr port, `{ conversation, h,
  its state }`, whose state is one of `pend`, `rep` (with the reply) and `ref` (with the answer), and the id pending on each
  conversation. They are committed with the step that writes them. A record lives exactly as long as its id is in `seen`:
  the 64 `dedup` records of 0.1 kept by count are not enough, since a retry of an older request would find its id seen and
  no record. So in process, without `retention`, records are kept as long as the instance, as its ids are; with
  `retention`, an id and its record leave together, by the count, and a pending one never does: the pending request is the
  last message of its conversation's client, since a request that comes while it waits is refused by the gate and is not kept as the
  last, and the count never drops the id of a `dedup` record the model keeps, that of a live conversation's `last`.
- **The peer's state.** The runtime has no action for the client's send, and its `ev` stayed at the start of the contract,
  while RR-S moves it with each reply. So on an rr port the runtime moves `ev` by the request's transition when the
  message arrives, if the client's state has one, and keeps the message as the client's last (`last`), which is the model's
  rule 1 immediately before rule 5; a request with no transition is left to the gate, whose refusal resets `ev` (RR-R). The
  receipts the runtime infers on other ports (durable-l0.md, L0-F1) have nothing to infer here: no reply is in flight.
- **The order of the checks, and what each leaves.** A peer writes what it likes: `receive` takes the name of any message
  or of none, a reply's name included, and any values, sender, id and key. In this order, each refusal answered before
  anything after it runs:

  | | `receive` checks | on a port | when it fails | what it leaves |
  |---|---|---|---|---|
  | 1 | the port, the name (one of the contract's messages; the name of a read is not one) and the form of the values, one for each field | any | `BadMessage` | nothing |
  | 2 | `allow` lists the sender for the message. It lists the messages received only, so a reply's name has no sender | with `from`, for a sender that is a value of the type | `runtime.sender_refused`, thrown | nothing |
  | 3 | no other entry of the instance is going on | any | `runtime.reentrant_delivery` | nothing |
  | 4 | a sender is given, and is a value of the type | with `from` | the breach `sender_form` (A7), thrown | nothing |
  | 5 | with request clauses, an id, a string; on a keyed port, a key, an opaque value | as said | `BadMessage` | nothing |
  | 6 | the id is not on record (check 8 of 3.4) | with request clauses | the record's answer, or `runtime.id_reuse` | nothing, or the record's mark and A6, once |
  | 7 | the instant is inside the ranges of dates | any | `violation`, `outside_date_range` | what is observed (below), and A3 once a stretch; no id, no record |
  | 8 | a request's bound ends before the end of the ranges (RR-H; a reply's name has no bound) | with request clauses | the same | what is observed, and A9 once a stretch; no id, no record |
  | 9 | under `key fresh`, the request opens no conversation with a used key (RR-K) | with request clauses | `rejected`, `runtime.key_reuse` | what is observed, the id and its record, and A6, once |
  | 10 | an entry is free for a new conversation (`max + 1 + 64`: durable-l0.md 6.7, rule 4) | keyed, `provides`, without request clauses | `deferred` | what is observed; no id |
  | 11 | each timeline value is in its window | any | `rejected`, `window` | what is observed; with request clauses, the id and its record |
  | 12 | each instant and each date is in its window | any | `rejected`, `late` or `window` | the same |
  | 13 | the message is one the component's state takes | any | `rejected`, `protocol` | the same; with request clauses, A6 |
  | 14 | the conversation is one of the `max` | keyed, or `per` | `refused` | the same, and the event `~Refused` that the monitors read |

  *What is observed* from check 7 on is the instance, made if there was none, with the counters' readings and the
  ledgers of the environment's monitors: a reading that a monitor had not is one more in its count, and one that agrees
  ends its stretch, whatever the message is answered. So a message that is deferred, inside the ranges, ends a stretch
  of A3, and one that check 8 refuses is an observation of A3 and of A5 too (po11-proof.md).

  On a port without `from` a sender that is given is refused before all of these (`BadMessage`), and check 3 stands
  before check 1, which leaves nothing either way. A sender that is no value of the type is refused by check 3 while an
  entry is going on, and is then not reported: nothing is taken of such a call, and A7 is about the senders of what is
  taken. `read` makes checks 1 to 4, the parameters in place of the values and the names of the contract's reads in
  place of the messages'; on a port without `from`, check 1 before check 3 too. Check 10 does not fail on a port with
  request clauses: its entries are its open conversations, for no reply is in flight there (RR-S), so they are at most
  `max`, and one opening more reaches check 14.

  So a sender that is refused, or a message that is malformed, makes no instance, no id and no record, whatever it
  names, and the same id is then free for the request of a sender that may; and a reply's name from a peer that may send
  is a request out of the protocol, on record and reported, with dates and without, as a request that the state does not
  take is. Either, with an instant, a date or a timeline value outside its window, is answered for that, and is on
  record but not reported: check 13 is not made. Nothing rests on the report: the request is refused, and the client's
  state goes back to the component's, by either check (RR-R). (Check 2 reads a table in which an event that is not there
  has no sender, and not every sender: with the second, a sender refused for every request could name a reply, make the
  instance, learn its state, and take the id of another's request.)
- **Check 8 stands before the readings.** It runs after the message is found well formed and its sender allowed, and before
  the counters, the clock and the ranges of dates are read: a retry changes nothing and observes nothing but A6, also at an
  instant where a step would be refused. A request without an id is refused as malformed (`BadMessage`).
- **What `receive` answers.** `Delivery` gains `reply` (the reply to this request, when the step sent it or a record has
  it: `{ message, id, fields }`, the fields by name in wire form), `replies` (every reply the step sent, each with its port,
  key and request id, also from `fire`, `timeout` and the answers of a backend, for an adapter that holds requests), the
  outcome `pending` (the request was taken and has no reply yet), `replayed` on a refusal given again from its record, and
  `code` for `runtime.id_reuse`. Replies are not in `sent`, are not handed to `output` and are not settled (RR-S). A host
  that misses `replies` loses nothing while the id is on record: the request asked again gets the reply. With `retention`, whose
  count may drop the record, a request asked again after that is a new one, and may run a second time (OI-11).
- **A rejection before the step.** A timeline value outside its window is refused before the step function runs. On an rr
  port that refusal records the id and its `ref` as the gate's refusals do.
- **RR-H** is A9: refused before the step when `t + D >= t_end`, kind `outside_date_range`, nothing recorded. It has its own
  ledger, by port and request, and not A3's: the clock is inside the ranges, where every other step of the instance
  observes A3 and would end the stretch, and the next refusal would be reported again. The stretch of a request ends when one
  of the same port and message arrives with `t + D < t_end`.
- **The sender** is an option of `receive` and of `read`, and never a field of the message: `{ sender }`. It is checked before
  anything of the instance is read. One that `allow` does not list is refused with `runtime.sender_refused` (thrown, no
  report). One that is no value of the port's type, or none given on a port with `from`, is A7: reported through `onBreach`,
  and thrown. A sender given on a port without `from` is malformed (`BadMessage`).
- **A read** is answered from the instance's committed state, or, for an entity that has none, from the initial state,
  without making the instance. It is refused with `runtime.reentrant_delivery` while an entry of the instance is going on,
  up to and including the hand-over to `output`; `onBreach`, and `onViolation` for a refused step, are called when the entry is
  done and may read. `onViolation` for a late response is called as time passes, before the step, and may not.
- **A key used again, under `key fresh`.** An opening whose key a closed conversation had is refused before the step: `rejected`
  with `code` `runtime.key_reuse`, its record written as the gate's refusals write theirs (so a retry gets the same answer,
  with `replayed`), nothing else of the instance changed, and A6 reported once (6.5). It stands after check 8, so a retry of
  the first conversation's opening is answered from its record and is no reuse; after the ranges of dates and RR-H, which
  record nothing; and before the entries are counted (check 10), for a delay would not make the key a fresh one. *How long
  a key is remembered.* The runtime takes a key for used while the instance's state holds it as used (RR-K) or while one
  record of a request that was taken in a conversation of it is kept; nothing else is stored. So without `retention` a key
  is remembered as long as the instance, and with it at least as long as the last request of its conversation; in a `per`
  component, always. *When it no longer is*, the opening is taken as
  one of a new key, and nothing is reported. **The proof assumes that this does not happen** (assumption FK): the model's
  peer never opens a used key (RR-K), so an instance whose client does it after the key was forgotten has left the
  assumption, and no monitor says so. What still holds of that run is what Lemma K gives and no more: it is a run of the
  model in which the key's second life has another name, so every property holds that does not compare the two lives, and
  one that does, a `for each` of that key such as `at_most 1`, may be false, as may what the host or a backend concludes
  from having seen the key once. The options that remember longer, and what each costs, are OI-19.
  *A retry past the retention.* A request whose id left the records is a new one to the runtime (OI-11), so a retry of
  an opening that was taken, and whose conversation closed, is refused here as a key used again when the state still
  holds the key: a client that keeps its contract gets `runtime.key_reuse`, which it reads as "not taken" though its
  request was, and is reported. It runs nothing, where without `key fresh` the same retry would be taken a second time.
  What ends it is OI-11's: a bound on how long a client asks again, within the retention.
- **The generated properties** `p.Req.answered` of a keyed port are `for each`, which the runtime does not monitor (0.1); on
  an unkeyed port a late reply is reported as every timed response.

**The obligations of M2.** (a) *Every id of an rr port in `seen` has one record, and every record's id is in `seen`.* An
id enters `seen` in an attempt that reaches check 9 and stays only if the attempt commits (`forget`); an attempt that
commits ends taken or refused, and writes the record in the same commit; both leave together. So check 8 is complete: a
second arrival never reaches the step. (b) *The instance follows `M(P)`.* The runtime's step on an rr port is rule 1 and
rule 5 of the step function the checker uses, from the committed state, with `ev = mv` before each request (Lemma A;
RR-S and RR-R restore it), so `taken` never finds two states. (c) *A reply goes to its request*: Lemma C with `pend` as
above. (d) *The module computes what the interpreter computes* for handlers with a sender (one more parameter: R68) and
for reads (R69). (a) is checked in the gate after every step, by comparing `seen` with the records; (b) and (c) by the
conformance runs against `viz run`, which hold the request, the message and the fields of each reply, and by the
scripted clients; (d) by the validator, and by running the module beside the interpreter at every run and read of
`run-timed.ts --frontend` (`test/differential/beside.ts`), with the same questions to the clock and `new` in the same
order, the same variables, sends and timers or the same error: so the rules and the cells of 11.1 hold for the module as
they do for the interpreter.

### 3.9 The HTTP adapters (M3): the design pass

What was built since sections 3.2 to 3.7 were written, what it changes in them, what they left open, and the pull requests
that M3 is split into.

**What changed under the design.**

- *A stored instance across a new release* (item4-proof.md, O5 (a)). A first request on an instance stored under other rules
  of a named zone is answered 503 with `Retry-After: 60` and the code `runtime.tz_stored_mismatch`, and a retry of a request
  on record is answered. It is an answer of checks 8 and 9, so it stands after `allow`: who may not send does not learn it.
  In 3.6 it is a row of the class of 503 `deferred`: not taken yet, asked again with the same id, and the same rule past
  `t0 + E`. **A read of such an instance is refused the same way**: a read is code of the new module on a state of the old
  one, whose dates it would read under other rules. It concerns the durable mode (`serveHttp` keeps nothing across a run).
- *Host errors are read once* (durable-proof.md 3.9, rule H; `runtime/errors.ts`). `authenticate` is one more host function:
  what it throws goes through that reading, to the host alone. A caller is told that its sender could not be established,
  never why.
- *The clock round.* The adapters read the host's options where they use them, a clock that steps back is held, and a server
  that cannot listen is an error of the start. A read calls no clock, so nothing of 3.3 changes; the expiry check of OI-11
  (b) must take its instant from the same held clock (`runtime.now()`), never from `Date.now`.
- *Signed fencing* (durable-op6.md 11) and *deferral by a VIZ receiver* (11.5) are built, as 3.4 and 3.6 already say.

**What the text left open, decided here** (each by AGENTS.md and the principles; for the owner's veto).

1. *Which requests get the new order.* Every request of a program with a read or a sender, and of any program whose host
   gives `authenticate` or `cors`. No such program ran on `serveHttp` before, so no answer that exists changes; every other
   program keeps the handler of 0.1, answer by answer. (One body has a member more since: a message rejected for a date
   or a timeline value outside its window has its cause in `error`, as one rejected for its state or for an instant
   always had. A sender that does not read it settles the message as before.) (Rejected: the new order for all, which
   changes 400 into 404 for an unknown port, and the bodies, of programs that run today.)
2. *What a name that the component does not receive is.* 404, like a port or a message that is not there: the path names
   nothing that can be asked. So a reply's name is refused at check 1, not by the protocol.
3. *What an answer says.* On these programs, `outcome`, and `reason`, `code`, `retry_in` or the violation's kind, property
   and code when there are, and nothing else: no events, no ids sent, no state of the protocol, no breach, no text of a
   host's error. Q12 says it for the reply of an rr port; the same reason holds on any port, since the instance may be of
   other callers. What is withheld from the caller goes to the host: `onViolation` and `onBreach`, or the new
   `onRequestError`, or else standard error: a breach or a refused step that no hook was called with, and each error that came
   with the one the entry threw (rule H of docs/design/durable-proof.md 3.9), a hook's own included.
4. *Who may post on a port without `from`.* A `requires` port has no sender, and its messages arrive at the same server: on
   a public one, any client could answer in the backend's place. `authenticate`, when the host gives it, is asked for every
   request, with the port's name: on a port without `from`, `null` refuses, and any other value says who the caller is to the
   adapter alone, for decision 6; the component never sees it. It is then a string, a number or a boolean, compared by value: an object
   would tell callers apart by what JSON makes of it, which may be the same for two (a `Map`), so it is an error of the host's, a
   500, as `undefined` is. The host's promise is one more: the same caller gets the same value each time, since a retry with another
   value is another caller's request, and runs. It is asked with the entity too, so a host can keep one identity's instance from
   another. A service with a port that has `from` does not start without it, and none starts with an `authenticate` that is
   given and is no function, `null` included.
5. *An answer of `authenticate` that is not one.* `null` refuses: 401. `undefined`, or a value outside `T`, is A7: 500, and
   reported. A throw, a rejection, or no answer in 10 s is 500, and reported: the request is not run (fail closed). Whether the
   host is asked is decided at the start: an `authenticate` taken away later is a throw, not an open port.
6. *A retry on `serveHttp`.* The responses kept for `Idempotency-Key` are kept by sender, whatever `authenticate` gave, on a
   port with `from` or without: the same key from another sender is another request, never answered with the first one's response. The key names one request: with another message or
   content it is 409 `runtime.id_reuse` (it would else be told that a request was taken which never ran). They are the last
   1,024 of each sender on each instance's port, so no caller can push out another's response. Those of one unit are dropped together, so that none is on record without the others (durable-l0.md, L0-F27). `Message-Id` is the runtime's id
   within a sender, so that no caller's message is taken for a copy of another's. *That is all that holds of it*: how many ids and `dedup`
   records the runtime remembers is counted for the port, all senders together, so the messages of one caller can make it forget the id
   of another's, whose late retry by `Message-Id` alone is then run a second time (OI-22). A retry by `Idempotency-Key` is not touched by it.
   The adapter gives the runtime the sender and the id as one text, and the runtime's memory of ids
   is as it was. **Without `authenticate`** there is no identity, and the callers of a port are one: they share its keys, its ids
   and its 1,024 responses. (Rejected: no response kept there, which would run a retry twice; and a bound for the connection or the
   address, which is no identity: a retry may come from another.)
7. *`version` in process.* The number of steps that the instance committed in this run (0: none). A read never sees
   anything else change, so two answers with one version are one state, and of two versions the higher is the later. The count begins again
   with the process, so the answer names the run: `Viz-Store`, drawn at the start, and `Viz-Generation: 1`, which are what
   the client of 4.2 compares versions within. They are on the answers of reads only: a VIZ sender reads those headers in
   the answer to a message as a signed fence.
8. *No origin is allowed by default*, the server's own included: a browser sends `Origin` with a `POST` to its own server
   too. `"*"`, `"null"` and a text that is not an origin as a browser writes it are errors of the start. The layer never
   allows credentials (OI-8).
9. *What a cache may keep*: nothing. Every answer has `Cache-Control: no-store` and `Vary: Origin`.
10. *Check 3.* The body's size, UTF-8, JSON, one key for each field, and the form of each value; a read's
    parameters, each once, strictly decoded, and no body. Since M4 the check
    interprets the table of PO15 (6.8.1), and two equal keys in one object, of which `JSON.parse` takes the last, are refused (400).
11. *`Conversation-Key` on a port keyed by the instance.* It is not needed: the conversation is the entity's, which the path
    names. One that is given and is not the instance's key is refused (400): a caller that means another conversation must not
    have its message taken in this one, nor be told by a read the state of this one as that of the other. So the rule is one for
    messages and reads. On any other port a read names no conversation, and the header is not read; nor is it with a message on a port
    without a key. Where it is not read it does not tell two requests apart: a retry with it and one without are one request, here and in
    the handler of 0.1. The key is the host's `instanceKey` of the entity, or the stored instance's own, so the
    comparison stands after `allow` (check 6a), where a caller may learn of the instance, and it makes no instance. The key given
    and the key left out are one request to a retry.
12. *A request that never reaches the adapter.* Node.js answers a request it cannot parse, or whose request line and headers pass
    16 KiB, itself (400, 408, 431), with no CORS header: spec.md says so. (Rejected: an answer of the adapter's own there: the
    request has no parsed `Origin` to answer to, and one read from the raw bytes would be a second parser.)

**The pull requests**, each useful and proven alone, in this order:

| | Subject | Proof and gate |
|---|---|---|
| M3-1 | `serveHttp`: reads, `authenticate`, checks 1 to 6, CORS, `Viz-Contract`, the refusal of rr ports (Q5). **Built** | PO14 and Lemma X for this adapter, Lemma S, Lemma W (6.13); `test/frontend-http.ts`: G9-3, G9-4 and G9-7 for it |
| M3-2 | `serveDurable`: the same checks, durable reads (RF); no fencing header with an `Origin` (OI-13 (b)); `Viz-Contract` and the credential inside the signed string; reads refused on an instance of other rules. **Built** (3.10, 3.11) | PO13 (b) and PO14 in the durable mode (6.6, 6.7), Lemmas S and W for it (6.13), Lemma X; G9-3, G9-4 and G9-7 with the store's log, `test/frontend-durable.ts` |
| M3-3 | rr ports in `serveDurable`: records in the payload, `hold` and 202, RR-H, `runtime.sender_changed` (OI-14 (b)); A9 in `observed`, `rr` as `before`, and the lines of `rr` and `rules` in `KEPT_OF_REFUSED` | PO12 (b) under SA1; G9-2, G9-8 with a restart |
| M3-4 | The service budget: `service_time` (A8) | PO12 (c); its part of G9-2 |
| M3-5 | Retention by age on every rr port, with the expiry check (OI-11 (b)); the used keys (OI-19 (b)) | L9a and 3.7; the horizon's edges |
| M3-6 | A VIZ component as the client of an rr port (8.6), with `new` as the only opening key (OI-18 (c)) | Lemma C from the other side; a pair of components over HTTP |

M3-3 turns `runtime.frontend_forms` off for the durable runtime, but a host that needs ids forgotten waits for M3-5: until
then an rr port keeps every id, which is safe and grows. M3-2 does not need M3-3, and neither changes `serveHttp`.

### 3.10 Reads and senders in the durable runtime (M3-2)

`DurableRuntime` runs a program with reads and senders; it refuses request clauses until M3-3. What it does (each decided by AGENTS.md and the principles; for the owner's veto):

1. *The sender* is the option `sender` of `receive` and of `receiveUnit`, never a field of the message, and `authorize` asks
   `allow` alone, as in process (3.8). On a port with `from`, the form of the message and then its sender are checked before the store
   is read, so also before R3's fence, the response index and the instance's window. In a unit every message is checked before any runs. The rows of
   3.4 are kept: 6, then 7 (b), 8 and 9. A program without `from` has none of these checks, and its entries are as they were.
2. *A sender that is no value of the type* (A7) is reported to `onBreach` at once, with no id, and no commit records it. It is
   not of the instance: a commit would let a request that is refused write to an instance, and make one, against PO14. A crash
   before the report loses it, together with the answer to the request; the request asked again is reported again.
   (Rejected: a pending breach of the instance, for that reason.)
3. *A read* is `read(entity, port, read, args, { sender })`, and gives the value and the version. It checks the arguments and
   the sender, takes one snapshot of the instance (its state, its records and the store's fence), and runs the check of a
   step's read on it. A run that a later one fenced stops and gives no value; an instance whose store broke its word is
   quarantined and gives none; one stored under other rules of a named zone is refused with `runtime.tz_stored_mismatch` (3.9).
4. *A read leaves nothing.* It commits nothing, makes no instance, reads no clock, lists no stop records (no commit is
   computed from what it read), pays nothing that the instance is owed, and leaves no entry in the run's memory for a name that has
   no instance, or that the store could not read. An error of the store in a read is the caller's alone: the instance owes nothing for it.
5. *A read during an entry of the same instance* is refused with `runtime.reentrant_delivery`, as in process, from the
   step's first check of the store until its answer and its commit are done. The transport is called after that, and may read. The one
   function of the host that a read calls, `instanceKey`, is asked only for a name with no instance, which has no hand-off to settle.
6. *The version* is the instance's count of commits over every run of the store (0: none), where in process it is the steps
   of this run (3.9, 7). A commit that a read cannot see (a settlement, an observation) counts too, so two answers with one version
   are of one state, and of two versions the higher is the later; the store's id names what the count is of.
7. *A retry* is answered from its record by its id, whoever sends it, if `allow` lists that sender for the message: in process the ids
   are the host's. An adapter must keep the ids of two senders apart, as `serveHttp` does (3.9, 6), and Lemma S is of the adapter.
   For that the two entries take two more options: `content`, a hash for each id, kept with the commit; and `before`, the ids that the
   same requests may be on record by from a time without senders (3.11, 6 to 8).

### 3.11 Reads and senders over `serveDurable` (M3-2)

What 3.4 to 3.7 leave open for this adapter, and what is as in `serveHttp` (3.9) or as built in item 1. Points 1 to 8 are decided under
the owner's standing approval; all are for the owner's veto.

1. *Which requests get the new order*: as in 3.9, 1, those of a program with a read or a sender, and of any whose host gives
   `authenticate` or `cors`. Every other program keeps the answers it has, and its records, byte by byte, but for point 4. The answers say what
   3.9, 3 says; those to a unit say it for each delivery, and those of a deferral by retention have `retry_in`.
2. *The signed string* is the one of durable-op6.md 11.2, whose first line is `viz-request-2` and which holds the try (`Viz-Try`), with up to two
   lines more between the one of `Conversation-Key` and the body's length: `viz-contract:` and the header's value, when the request has a `Viz-Contract`; then
   `authorization:` and its value, when it has an `Authorization`. A header that is not there has no line, so the string of a
   hand-off, which has neither, is the one of item 1. (One case has the second: a peer URL with a user and a password. Node adds an `Authorization` from it to what it is given, so the sender reads the string off the
   request that Node made, and signs what it sends. `Host` and `Connection`, which Node adds too, are read by no check, and `authenticate` is not given them.) Each of the two lines has its name, where the others are `-` or `+value` in a fixed
   place: with a bare value, a request with one of the two headers could be read as one with the other. No two requests
   that differ in what a check reads have one string (Lemma M, 6.13). (Rejected: another first line for these requests, a second form to verify for nothing.)
3. *Who a VIZ peer is to `authenticate`.* The host is asked for a hand-off as for any request, with the store that the signature
   verified in the new field `peer`, and with those headers alone that the signed string holds, so no answer rests on a header that
   somebody else could change. Under `peerAuth: "none"` nothing is verified: `peer` is absent, and the headers are all there. *A unit* is asked for once, with `event` empty and
   its messages in the body; `allow` is then asked for each of its messages, before any runs. *A host that could not say* (a throw, or
   no answer in 10 s) is a 503 to a hand-off, where a client gets a 500: a VIZ sender takes a 500 of a VIZ receiver as "not taken" and settles the unit
   `lost` after its tries, and a fault of the identity provider must lose no unit.
4. *A fencing header with an `Origin`* is refused for every program of `serveDurable`, listed origins and `peerAuth: "none"` included:
   403 `runtime.peer_unauthenticated`, signed when there are keys, which a VIZ sender takes as "not taken yet", so a proxy that
   adds an `Origin` loses no unit. It changes an answer that exists. It stands before the signature is looked at, and check 2 lets such a request pass to it.
   (Rejected: `runtime.origin_refused`, on which a sender settles the unit `lost` after its tries.)
5. *The answers before the body is read* (checks 1 and 2, a preflight, 413) have no fencing header and no signature when there are keys.
6. *The ids on record.* When the host gives `authenticate`, the id given to the runtime is a line feed and the JSON text of `[sender, id]`, for a client's request
   and for each message of a unit. Without it, the id is as it came. *The two forms are never equal*: a header's value holds no line feed, and an id in the body of a unit that
   begins with one is refused by check 3 (400, a constant), on every request of point 1. So who gives as an id the text of another's pair names no record of that other,
   by either look-up; what somebody gave before the host told its senders apart is in point 8. (Rejected: the JSON text alone, which any caller can give as an id: point 7's look-up of the id as it came would find the other's record, tell its
   existence, and refuse a request that nobody has made; and a mark on the record, which the ids that are only `seen` do not have.)
7. *An id taken before the host gave `authenticate`* is on record as it came, and nobody knows who sent it. A request whose id, as
   it came, is on record on that instance's port so, in the response index or among the ids seen, does not run. It is answered 409
   `runtime.received_before`, which says that a request with this id was received when the callers were told apart otherwise than now, and nothing of what became of it, whoever asks: the
   asker may be another sender. *One caller is known*: a VIZ peer. The commit's record names the store that handed a
   unit (`from`, durable-op6.md 2.2), and with keys the signature says that the same store asks; its unit, taken before, is
   answered as a retry of its own, or its queue would wait for ever behind a unit that was taken. (Under `"none"` the store is the one the
   request names, as in everything that option takes on trust. Such an answer says of each message of the unit whether it was received or rejected: durable-l0.md, L0-F16.)
   The id as it came is looked up in the form it has, which no pair has (6): what is found was written without a sender.
   A unit whose ids are seen and whose commit left the response index is Q10's finding, 500 `runtime.recorded_not_run`, as before.
   *The reverse*: a host that no longer gives `authenticate`. The id as it came is looked up as it is, and one found so is answered as it is today. One that is not is looked for inside the pairs of every sender, in
   the response index and among the ids seen: a pair of any sender with this id is on record, so the request does not run. A VIZ peer whose store the record names, for the same content, is answered as a retry of its own; anyone else gets the same 409, since
   nobody says who asks, and the first such answer in a run is told to the operator (`onNotice`). A pair that is only among the ids seen gives a VIZ peer Q10's finding. This is so for every program of `serveDurable`, one of 0.1 included, whose records a
   run with `authenticate` may have written. *In that program* the body of a unit may give any text as an id (6 refuses it on the requests of point 1 alone): the text of a pair that is on record with its hash is answered 409 too. Its hash tells it from a text that somebody chose before there were callers. A text so chosen and only seen
   keeps the id in it from running, as giving that id would. In both directions the content of a VIZ peer's unit is compared when its record has the hash, computed for the sender that the record has: another content is 409 `runtime.id_reuse`, and is not told as received.
   So over any sequence of starts with and without `authenticate`, with a crash anywhere between, what was taken under an id is not run a second time for the same request (Lemma S, its converse). (Rejected: to run it, a second run after an upgrade, against E3; and to answer with the first
   response, which may be another's.)
8. *An id used again for another request.* The commit's record gets one optional field, `input.content`: for each id, a hash of its
   sender (when the host is asked), its message and its content, each value in the one form in which the runtime writes it on the wire (`Runtime.asksOf`; 6.8.1, 8). A request with an id on record on its port for another hash, or in another conversation, is 409 `runtime.id_reuse`, and does
   not run: on a port that the component provides and on one that it requires (where a copy is the step's to discard, and an id used again would be discarded as one, and told as a message that came), and in a unit whose other
   ids are new. It is looked for first, in every record of the port that the response index names, so it is no finding and no breach: a caller's mistake is told to the caller. (An id whose record left the index has no hash to compare: a request with it is a copy to the step on a
   port that the component requires, and Q10's finding elsewhere.) A record without the field is read as today, and nothing is compared. *With `authenticate`*, a record that has the pair of point 6 and no such field was not
   written for that pair (a sender chose that text as the id of a message of its unit, before): it is one of point 7. *When that record has left the response
   index*, the text is only among the ids seen, which have no mark of who gave them, and nobody can say whether it is the pair's own request, or that unit's message. It does not run, and
   is Q10's finding, 500 `runtime.recorded_not_run`, true of both: the id is on record, and no answer to this request is. The finding names both cases, and does not call the request a retry.
   (Rejected: `runtime.received_before`, which would be false of a sender's own retry, and hide the finding that Q10 owes it; to run it, against E3; and a mark for each id seen, a
   cost on every message for a text that only a sender who foresaw the pair could have left.) The hash is there only on the requests
   of point 1, so the records of other programs do not change. *A commit of 0.2 before this point reads a store with the field*: it compares no
   fields of a record but by the hash of the whole, and answers a retry from the record without the comparison, as it did. **It does not know the ids by caller**: after a run with `authenticate` it looks for the id as it came, which is not on record, so *it takes a retry of a request
   that was taken under a caller for a new one, and runs it a second time*. A run of this code after it has both ids on record, and runs neither again (point 7). No published version is such a one: 3.13, 4.
9. *A read* is `GET` as in 3.3, with the version of 3.10, 6; `Viz-Store` and `Viz-Generation` are those of every answer. An instance stored under other rules
   of a named zone is 503 `runtime.tz_stored_mismatch` with `Retry-After`, for a read as for a message. A run that a later one fenced closes the connection,
   as for a message: it has nothing to say of the instance.
10. *Check 6a* reads the instance's key from its record in the store, after `allow`; the host's `instanceKey` is asked for a name with no instance,
    once for the request, as in process. A name whose key is another instance's (3.12) is answered 409 `runtime.instance_key_taken` there too, a read as a message.

### 3.12 One instance for each key (OI-23 (a))

The model of a `per` component has one instance for each key. The runtime makes an instance for each *name* of an entity, and takes its key from
the host's `instanceKey`, or from the name with `#` in front of one that does not begin with it. So two names with one key made two instances, and a property proved
for that key was false of the two together. From here **an instance is made only when no other instance has its key** (Lemma I, 6.14). The
points are for the owner's veto; it changes an answer that exists, and the changelog says so.

1. *What is refused.* Every entry on a name that has no instance and whose key is another instance's: a message, a unit, a read, a snapshot, a tick, and a timer or a timeout. A name that
   has an instance is never asked for its key again and never refused for it. The refusal is an error with the code `runtime.instance_key_taken` (`InstanceKeyTaken`), thrown as
   `runtime.sender_refused` is, and not a rejected `Delivery`, which the durable runtime would put on record. It names the entity asked for and its key, and not the other entity, so a host that passes the text on tells nothing.
2. *Over HTTP*, in both adapters and for every program: 409 `{"outcome": "rejected", "code": "runtime.instance_key_taken"}`, with a constant text. A client does not
   try again: the other instance keeps its key. A VIZ sender settles the unit `lost` after its tries (rejected: a 503, with which the unit's queue would wait behind it for ever),
   and **its host is told why, with the code in the text**. `serveHttp` takes a 409 `rejected` for the protocol's answer to the message; this one says that no instance took it, so it is
   given to `onLost` (at once when no try before may still be taken: durable-l0.md, L0-F19), whose `why` is `HTTP 409 runtime.instance_key_taken` and what it means. `serveDurable` had no word for its host when it settled a unit `lost`: `onNotice` now has one for every
   such unit, whatever the cause (the message or the last of the unit, its queue, and the last answer or that nothing was sent), so this one is told by the same path as the others.
   *What is promised* (Lemma N, durable-proof.md 3.5). The messages lost, their port and the cause are in the payload that the settlement commits, in an optional list, `lost`, and each later commit of the instance keeps them there until the host was told. So the notice rests neither on the run that
   settled the unit nor on the settlement being the last commit. It is told once in a run: at the end of the settlement; when the check after the commit throws, by the next entry on the instance, which pays what the instance is owed; when a check finds a store breach, there, for the run acts on the instance no more; when
   the run ends before, by the next one at its restart, whatever was committed meanwhile. A run that starts while the last commit is one from before the telling tells it again. One case is left without it: the store lost or altered the instance's state record, so that
   no such payload can be read, after a run that ended before it told, or that did not get its commit's answer. (Rejected: the settlement's own record, looked for in the last commit alone, as this was first made: any other commit hides it; and the notices of every instance gathered at the restart, which a run that ends
   between two of them loses all the same.) A message of the unit that the receiver was seen to take is not named as lost.
   *A message that its receiver rejected*, or refused past `max`, in a unit that it took (durable-l0.md, L0-F16) is told the same way: the settlement `taken` puts these of the unit in the list, marked `rejected`, with what the receiver said of the last one,
   and the notice says that the receiver did not take them, and that they are settled and not handed again. A receiver outside VIZ whose 2xx answer has no such body says nothing of them, and there is no notice.
   So is *a message that its receiver turned away at each try*, and that a later message of the peer settles all the same (durable-proof.md 3.5): the commit of that step puts it in the list, marked `rejected`.
   And so is *a unit that was taken by an answer which was not read whole* (durable-l0.md, L0-F27, "Its size"): the settlement puts its messages in the list, marked `unread`, and the notice says that what became of each was not read.
   Only the refusal of this runtime for this name is answered so: one that another runtime of the host gave, and that a hook passed on, is an error of the host.
3. *Where it stands.* After the form, the contract, `authenticate`, `allow` and check 6a, and before the instance is made: a caller who may not send learns no more than today. One who may
   learns that the key has another name, and nothing of the instance: not its name, its state or whether it goes on. The refused entry runs no handler, commits nothing, records no id, arms nothing and takes no key.
4. *Which name has the key.* The one whose instance is made first. The test and the claim are one synchronous act, after `instanceKey` returned: an entry that the host makes from inside
   `instanceKey` is before it, and one from inside the step is after it and refused. In the durable runtime an instance is made by its first commit. The entry that
   makes it has the key from its claim on, and loses it at its end when no instance was committed (a unit refused whole, a tick, a clock that threw; but a step that the host's error cut has its instance on record, as an
   observation, and so its key); after a commit that threw, once a read of the store says so.
   An entry that the host makes from the clock on the same name may make the instance meanwhile: that is the one there is, and a claim is given up only by the entry that made it, and only when no instance has the key.
   In process that entry may also remove the instance that it made, which frees the key (6), and another name may take it: so after the clock the entry outside tests the key and claims it again, and is refused if another name has it.
   A unit in process (`receiveUnit`) makes its steps on an instance of its own, which takes the place of the one of its name when the unit is taken, and goes when it is not. A function of the host that the unit calls may ask for a `snapshot` of that name, which makes one meanwhile, with another
   key where `instanceKey` answers so. The instance that goes gives up its key, unless the one that stays has the same.
5. *After a crash* the one with a commit in the store has the key. With none, neither has, and the first to come has it. A commit whose answer was lost is in the store or is not,
   and the restart reads which. A run that a later one fenced may hold a claim: its commit is refused, so the claim makes no instance.
6. *An instance that ended* (its conversations closed, no handler left to run) is still the instance of its key: when its conversation opens again, the model has the same instance, with its variables, and so has the runtime. The durable runtime
   removes none, so a key stays with its name for as long as the store does. In process, a host that removes an instance (`importInstance` of `null`) frees its key, and says by it that the story of the key is over. An import of data that is no instance throws, and takes no key.
7. *`instanceKey` is asked once* for each request to a name without an instance: the key that check 6a compared is the one the instance is made with. It is asked for no name that has one, at the restart neither. When it throws, the
   entry fails as before, with that error, and nothing is claimed; a snapshot too asks once. The key that was asked for is kept for its own name, whatever other names the host enters meanwhile, until the instance is made or the turn ends.
8. *The restart finds the owner of each key without asking.* The key is on record in the instance (`state.ik`), and the restart reads every instance already, for its check: it fills a map from key to names,
   and each first commit adds to it. A snapshot looks in it too, and takes no key; one asked for before the start, which is allowed, reads the keys from the store. A request looks in the map, and reads no other instance. **The store has no new field for a key and no index, and every byte of it is as before** (but for the list of the units settled `lost` and not told, there only while there is one: 2; a version before it does not read it, and its next commit on the instance leaves it out: a loss not told by then is told to nobody, also by this version after it). The cost is one key and one name
   in memory for each instance stored. An instance quarantined at the restart has its key all the same, when its record can be read; when not, or when it is not there, a notice says that a second name of its key would not be refused.
9. *Pairs stored already* go on, each under its own name, with their timers and hand-offs: to stop one would lose what it was given. The guarantee does not hold for their key, and the restart says so with one notice (`onNotice`) for each such key,
   which has the names. A third name of that key is refused. In process, where `importInstance` is the restart, the second of a pair is taken, and is told on standard error once, since that runtime has no notices.
10. *What does not change*: a component without `per`, which has no key and no map; and one whose names have different keys, whose answers, records and calls of the host are the same, but for the second question that 7 leaves out.

**Tests** (`test/instance-key.ts`), each point with a mutation: the program of two names `a` and `#a`, proved `at_most 1` for its `Ok`, which gives two `Ok` for `#a` before the
change, in process, in the durable runtime and over both adapters; the refusal with the store's log and the instances compared before and after; a race from inside `instanceKey` and from
inside a step or the clock; a commit that throws, applied or not, in the run that goes on and in the next; an entry that commits nothing, then the other name; what the host of a VIZ sender is told; an `instanceKey` that counts its calls, throws, or changes its answer;
a store with a pair, its notice, and a third name; and the bytes of a store of a program with different keys, against those of the version before. For a unit in process, `claims` of `test/unit-receive.ts`: the host asks for this instance or enters another one from each function that the first entry on it calls, and then
throws, answers what is wrong, or goes on; after each of 2,430 runs the keys that are taken are those of the instances that are there.

### 3.13 A start that does not name its callers (OI-24 (c))

The ids of a store served with `authenticate` are each on record under a caller. A run of `serveDurable` without it refuses a retry of one, given bare (3.11, 7): nothing runs twice, but no
client is told any more what became of a request that it made. So the store says that its ids are by caller, and such a start is refused. The points are for the owner's veto.

1. *The member.* The payload of an instance has one more optional member, `callers`, always `true`. A commit writes it when it records an id under a sender (3.11, 6), and every later commit on the instance
   keeps it. It is absent otherwise: a store whose host never gave `authenticate` has the bytes that it had. It is kept by instance since the store has no record of the whole, and one more would be a new assumption of every backend.
   It is not read off the ids: before 3.11 a sender could give that text as the id of a message of its unit, and would then keep the service from starting.
2. *The start.* `serveDurable` without `authenticate` looks for the member on every instance, before it fences the store, and again on what the restart reads after it. When one has it the start fails with
   `runtime.callers_unnamed`, whose text and values name the first such instance and their number. By the first look the store is as it was, and the run that serves goes on; the second is for a commit between the two, and this
   run then stops, having taken no input and handed nothing. VIZ's engine reads its log at its fence, so it has a look of its own, which changes nothing (`look`, durable-op6.md 4.7, Lemma E4). A first look that throws found nothing, and is made again, at once
   and three times in all: it changes nothing, so another is as good as the first, and one error of a disk, or a compaction of the run that serves, ends no run. (It costs a start whose looks do not throw nothing. The start is one synchronous act, so it does not wait between them.) When all three throw, and with a store of the host's that is
   read only once it is fenced and has no `look`, it is left to the second: the start is refused all the same, but a run that served the store is then fenced and over. A start with `authenticate` looks for no such member (it looks for that of 3.14).
3. *To go on all the same* a host gives the option `unnamedCallers: true`, at each such start. The ids on record under a caller are then nobody's: a retry of one is refused (3.11, 7), and a notice (`onNotice`) says so, with the first such instance and
   their number. The member stays. With `authenticate` the option changes nothing. (Rejected: that one such start removes the member. A start after it would refuse a retry with nothing said at the start.)
4. *A version before.* No published version can read such a store: 0.1.1 has the runtime that keeps nothing and its HTTP adapter (`serveHttp`), and no store. So the only code that reads one and does not know the member is a commit of 0.2 before this point,
   which ignores it, and drops it at its next commit on the instance; what is refused after such a run is said by Lemma N. Nothing is built for that case (OI-27), and the changelog and docs/spec.md do not speak of it.
   **The rule for what comes**: from the first release with the durable runtime on, a payload with a member that changes whether an entry may run is refused by a version that does not know it. Two released versions may then meet on one store,
   and one that passed over such a member would run what the other had refused. 3.14 gives the rule its form.
5. *What it costs*: nothing beyond the look of 3.14, which every start makes; no request costs more.
6. *What it does not find*: a host that gives the same caller another name (OI-25).

**Tests** (`test/frontend-durable.ts`, gate `unnamed`), each point with a mutation: the start refused with the store's bytes and the run that serves as they were, also when the look throws once and twice; three looks that throw; a commit between the two looks; the option, its
notice and the retry it refuses; a client's id that is the text of a pair, and a host that never gives `authenticate`; a commit without an id after one with; a store on VIZ's engine, whose files and whose serving run a refused start leaves as they were; and a store that the version before wrote to.
Every gate of the milestone that starts a runtime runs on the reference store and on VIZ's engine (`test/engine-store.ts`, which opens the engine again at each fence, as a start of another process does): `frontend-durable.ts`,
`frontend-runtime.ts`, `instance-key.ts` and `zones-runtime.ts`. The mutations run on the reference store.

### 3.14 A payload that needs what a version does not know (OI-27 (a))

The rule of 3.13, 4, for the versions that come: one that does not know a member which changes whether an entry may run does not pass over it. It must be in the first release that has the durable runtime, since a reader that is out cannot be taught to refuse. The points are for the
owner's veto.

1. *The member.* The payload of an instance may have one more optional member, `needs`: a list of names, those of the members that a reader must know. A version writes a name in the same commit as the member that it names, and keeps it as long as the member is there. The name may be of
   something else, such as a field of a commit record or of an outbox entry: every commit writes the payload, so the name is there from that commit on. A member that only informs is not named, and an older version passes over it as before.
   This version writes `needs` in one case: `["inst.broker"]`, for an instance that has a ledger of its broker's messages (f9-redelivery-proof.md, 9.9). The payload of any other instance has none, and the bytes that it had. It knows the names of the members that it reads (`MEMBERS`, durable-proof.md 3.2); one whose names it all knows is served, and its next commit writes the list anew: only the names of what this version itself writes.
   **The form of a name**, a rule for the versions that come, since the first release fixes how a name is read: a member of the payload is named by its name alone (`callers`); any other field is named by its path, with a dot between its parts: from the payload for a field inside one of its members
   (`mon.limits`), and from `outbox` or `commit` for a field of an outbox entry or of a commit record (`outbox.fence`). No member of the payload has a dot in its name, or the name `outbox` or `commit`. A name is compared whole, so a version refuses a path of a later one whatever its parts are, and never takes it
   for the member that its last part names: `fence` and `lost` are members of the payload, and an outbox entry may get a field of either name. This version knows no path. (Rejected: bare names for every field, with the rule that no two fields of the store ever have one name: a version that broke it would have its list dropped in silence.)
2. *The refusal.* A payload is refused when its `needs` has a name that this version does not know, or is no list of names (then nobody can say what it needs). The error is `runtime.stored_needs`; its text and values have the instance and the names, in the text at most eight of them,
   each cut at 60 characters, quoted, with every control and format character escaped.
3. *Where.* At the start, for every host, by the look before the fence of 3.13, 2, so that a start that is refused leaves the store, and the run that serves it, as they were; and again on what the restart reads after the fence, for a payload written between the two and for a store that
   gives no look: this run then stops, with its stop record, having taken no input, handed nothing and changed no instance. A run that already served was then fenced by this start, and is over. The start is refused whole and not for the one instance: a member may be about the others too,
   as `callers` and a key are. (Rejected: to refuse at the first read of the instance, which costs no read, but comes after the fence, so that a start made by mistake would end the run that serves.) After the start no such payload is met: only a later run writes one, and its fence
   ends this run. A read outside an entry (`payload`, `snapshot`) throws the same error.
   A record that is no payload at all is damage and not a later version's: the check finds it, and quarantines its instance alone.
4. *What becomes of the messages.* Nothing stored is changed or dropped: the instance's outbox, its timers and the ids on record wait for a version that knows the names. No one answers for the service meanwhile. A sender of `serveDurable` has no answer to its hand-off, so the unit stays in its outbox and is
   handed again (durable-proof.md 3.5), and is never settled lost for it. One of `serveHttp` has no outbox: it sends the message again until it is answered, for as long as its process runs (durable-l0.md, L0-F19); with `attempts` set, it gives the message up as lost after them if no try of it can have come, as when every connection is refused. A client has no answer, and its retry with the same id is found by the version that starts next, or runs then for the first time. That a service is not served is told by its start that fails.
5. *What it costs.* One more read of each instance at each start, and on VIZ's engine one more read of the log, which a start without `authenticate` made already. Measured on 10,000 instances of one commit each (medians of five starts, on a machine with other work): on the reference
   store 2.4 s without the look and 2.6 s with it, 0.13 s of it the reads; on VIZ's engine, on files, 7.2 s and 8.6 s, 0.9 s of it the look and 0.2 s the reads. With four commits each, 4.9 s and 5.5 s, and 13.4 s and 17.6 s: on
   the engine it grows with the log: a start takes 19% and 31% longer than one without the look, on the reference store 8% and 12%. A look that throws is made at most twice more. No request costs more.

**Tests** (`test/frontend-durable.ts`, gate `needs`, on both stores), each point with a mutation: starts with and without `authenticate` refused beside a run that serves, which goes on, with the store's bytes and its fences as they were; the same with an instance that needs nothing before the refused one and after it, and with a look that throws once; a unit in the outbox of a refused instance, and one on its way to
it, both taken once by the version that starts next; a store that is read only once it is fenced; each form of `needs`, a path that ends or begins with the name of a member among them, and its message; what this version writes; and a run that a later version fences while it serves.

## 4. The generated client

### 4.1 Form

`viz gen --target client <service> <port> [--out FILE]` writes a module of **data and types only**: the contract's
tables (messages and fields with their wire shapes, the protocol of the client's side, the request clauses, the
reads, the answer table of 3.6), `contractHash`, and TypeScript types for each request, reply and read. Behavior is in
a fixed library, `packages/vizlang-client`, with no dependency, running in browsers and in Node.js (`fetch`,
`crypto.randomUUID`). The library interprets the tables; it is proved once (PO19), and the generated data is checked
against the port table by the same round trip as PO15 (decision Q14).

```ts
import { connect } from "vizlang-client";
import { cart } from "./cart.client.js";            // written by viz gen --target client
const shop = connect(cart, { base: "https://shop.example/", auth: () => token(), store: localStore("shop") });
const c = shop.open();                                // a new conversation, its key drawn fresh
const a = await c.request("Add", { item: "Tea", qty: 2 });
// a: { outcome: "reply", reply: { message: "Added", fields: { total: 4 } } }
//  | { outcome: "not_taken", reason, code } | { outcome: "unknown", code: "client.unknown_outcome" }
const t = await shop.read("cart-17", "Total");        // { value: 4, version: 12 }
```

### 4.2 The state machine

Per conversation the client keeps `(s, x)`: `s` the client's protocol state, and `x` one of `idle`, `waiting(r, m,
fields, h)` or `unknown(r, m, fields, h)`. Per server store (`Viz-Store`), the highest generation taken in this run of
the library (not stored: 3.7).

- `request(m, fields)`: allowed only when `x = idle` and the client's side of the protocol allows `? m` in `s` (else
  `client.not_allowed`, nothing sent), and only when the conversation holds no stored outcome `o` (4.3) that the
  library has not yet given to the application (else `client.outcome_pending`, nothing sent): the library gives an
  outcome by resolving the call that waits for it, in the same synchronous turn as its write returns, or by listing it
  in `recovered` after a restart, so no call of the application runs between the write and the giving, and a
  `request` that replaces `o` is always made after `o` was given. It draws `r` (a random UUID), stores `(r, m, fields, h)`
  with the
  conversation's `s` and `x = waiting(…)` through the storage adapter, in one write, before the first byte is sent,
  and sends.
- Each attempt ends with an answer of 3.6: *definite and taken with a reply*: take the reply (once per reply id), `s`
  moves by the request and the reply, `x = idle`; *202 pending*: wait and ask again with the same `r`; *definite and
  not taken* (for a refusal before the record, on a first attempt only: 3.6): `s` unchanged, `x = idle`; *transient*:
  ask again with the same `r`; *unknown* (a refusal before the record on a retry included): ask again with the same
  `r`, with backoff, until a definite answer, or until the application gives up: `x = unknown(…)`, and every later
  `request` on the conversation is refused (`client.unknown_outcome`) until `resolve()`, which asks again with the
  same `r` as an attempt does, gets a definite answer.
- `open()` draws a fresh key; a conversation is never reopened with a key the client used (decision Q17), whether or not
  the contract says `key fresh`. So the generated client keeps RR-K, given that `crypto.randomUUID` draws distinct ids,
  which PO19 assumes.
- Reads: retried freely (they change nothing); the client keeps per instance the highest `version` it saw and asks
  again when an answer is older (monotonic reads, D-REP-6).

### 4.3 The client's crashes

With a persisting storage adapter (decision Q21), a restart resumes every `waiting` and `unknown` conversation by asking
again with its `r`, from the `s` stored with it (J3), on keyed and unkeyed ports alike: a keyed conversation may have
moved from its initial state before the request, and a definite answer to the resumed request moves from, or keeps, that
`s`. When the library takes a reply or a definite refusal, on a keyed or an unkeyed conversation, it writes over the
entry, in one write and before giving the outcome to the application, the new `s` with `x = idle` **and the outcome**
`o = (r, the reply or the refusal's code)`; `o` stays in the entry until the application acknowledges it (`ack(r)`, or
its next `request` on the conversation, whose write replaces the entry, and which 4.2 admits only after `o` was given
to the application), and only then may the library drop it (and,
on a keyed port, remove the entry). A restart gives every stored `o` to the application again (the `recovered` list
of `connect`), with its `r` and with no attempt: a crash between the write and the application's acknowledgement loses
no outcome, and an outcome given before the crash and not acknowledged is given again, once per restart, so the
application drops a repeat by its `r`. A keyed conversation a restart does not find is never sent on again, as with the
memory adapter. With the memory adapter, a restart forgets every
conversation; on a keyed port the client then opens new conversations only (fresh keys), so it never sends on a
conversation whose state it lost. An unkeyed port has one conversation per instance, which a restarted client cannot
replace by a fresh one, and whose state may have moved since (a request the client sent before its restart may have been
taken and answered); so the library refuses the memory adapter on an unkeyed rr port (`connect` fails with
`client.needs_storage`) and serves it only with a persisting adapter, which keeps that conversation's `(s, x)` (J3): by
the write above, a restart finds either the old entry, whose retry is answered from the record while the server
retains `r` (its id in `seen` and its exchange in the response index: 3.6, 3.7, OI-11, OI-12), and otherwise gets an
unknown outcome (Q10's 500, or the refusal of OI-11's expiry check once it is built), never "not taken"; or the new
state with the outcome not yet acknowledged, which it gives to the application again. Both adapters keep PO19 on the
ports the library serves them on; only the persisting one keeps the application's knowledge of the outcome across a
restart (at least once, by `r`). A memory adapter on an unkeyed rr port is open item OI-10.

**One client per conversation.** The model has one free peer per conversation, and the library keeps that peer's
state on its side. On a keyed port each conversation is the library's own (it draws the key fresh, Q17). On an unkeyed
port the instance's one conversation is shared by every client that sends on it: two libraries (two tabs, two
devices, two users) that both `connect` to it each keep their own `s`, and when one moves the conversation, the
other's next request is sent from a state the conversation has left, and is rejected (`protocol`) and reported by A6
as a deviation although each library followed 4.2. So on an unkeyed rr port PO19 has one more premise: **one owner**,
no other client sends on the instance's conversation while the library serves it (named; partly monitored: a request
of another client from a state the conversation has left is rejected, changes nothing of the instance, and is
reported by A6; another client whose state happens to agree is not seen). Removing the premise is part of open item
OI-10.

**One sender per request.** The library stores `(r, m, fields, h)` and re-sends it on every attempt (4.2), but the
sender is not in what it sends: the adapter derives it at check 5 from the credentials that `auth` gives at each
attempt, and the application may renew them between attempts (3.6), across a restart of the library too. If an
attempt of `r` authenticates as another sender than `r`'s first (a user switches accounts after a lost answer, say),
it is not a copy: check 8 finds `r` with another `h` (3.1: `h` includes the sender) and answers 409 `id_reuse` with
breach A6, or check 6 refuses it (403); either is an unknown outcome on a retry (3.6), so the library keeps `x =
waiting(…)` and never takes it as "not taken", but the attempt is no action of the model's peer and the server
reports a deviation. Excluding the sender from `h` instead would replay `r`'s reply to another identity, so `h`
keeps the sender. So PO19 has one more premise: **one sender per request**, every attempt of one request id carries
credentials that `authenticate` maps to the same sender (named; partly monitored: a retry with another sender is refused and
changes nothing of the instance, and is reported by A6 when it reaches check 8, while one that `allow` refuses at
check 6 gets 403 with no report). Removing the premise is open item OI-14.

## 5. The obligations, stated

Let `P` be a program that `viz check` proves, `C` its component, `p` a port of `C`, and `M(P)` its model with the
rules of section 2.

**PO12 (request/response).**
- **(a) Model.** If `p` is an rr port, in every run of `M(P)` and every conversation `c` of `p`, every event
  `p[c]?Req` is followed on `c` by exactly one reply event `p[c]!R`, `R` a reply of `Req`'s clause, whose step's
  clock reading is at most `D` after the request's, and no reply event on `c` is not preceded by its request. In a
  program whose verdict names a range ending at `t_end` (3.2), "every event" is every event whose clock reading `t` has
  `t + D < t_end`, and the runtime takes no other request (RR-H), so every request the runtime takes is one of them.
- **(b) Adapter.** For every HTTP request `q` that carries a request with id `r` on `(x, p, c)`, accepted by the
  checks 1 to 7 of 3.4: if the runtime takes `r` (outcome `received`), every answer the adapter gives to `q`, or to a
  later request with id `r` and the same content hash within the horizon, is a 200 with the reply that (a) pairs with
  that request, or a 202 before that reply's commit; if the runtime does not take it, the answer is the status of
  that outcome and carries no reply. No answer carries the reply of another request.
- **(c) Real time.** The model's bound `D` holds in the runtime's clock up to the monitored lag (A1); the time from
  the request's arrival to its step and from the reply's step to the answer is within the port's service budget `S`,
  or the breach `service_time` is reported (A8, decision Q20 (b)). So each reply reaches the adapter's answer within
  `D` plus the lag plus `S`, or a breach says which bound was left.

**PO13 (state reads).**
- **(a)** For every read `R` of `C`, the generated read function returns, on every instance state `s` and every
  argument, the interpreter's value of `R`'s expression in `s`, and writes nothing (no variable, no field of the
  instance, no record).
- **(b)** Every answer the runtime gives to a read is that value in a state the instance had at a step boundary
  within the read's real-time interval: linearizable with respect to the instance's steps, on one node (D-REP-6), in
  process; in the durable mode, given RF (3.7) and SA4.

**PO14 (who may send what).** On a port with `from T`, a request or read whose sender (as `authenticate` gave it) is
not allowed by `allow` is answered 403, and the runtime performs no operation on the instance: no read or write of
its state or records, no id recorded, no monitor run, no event. Hence every transition of an instance is one of a
request or read with an allowed sender, which `M(P)` has (rule 1 with allowed senders); and the theorems of item 1
(L0, PO1) hold with their environment's peers restricted to allowed senders.

**PO15 (OpenAPI).** Let `Sh(P)` be the wire-shape table of `P`'s ports, `O(P)` the description printed from it, and
for an HTTP request `q`: `Acc_A(q)` iff the adapter's checks 1, 3 and 4 pass (its syntactic acceptance: the path and
method, the size, I-JSON and the wire shape, and the contract's identity, which the description states as the `const`
of `Viz-Contract`; check 2 is the CORS configuration, which the description does not carry, and is outside both sides,
as is every check from 5 on), `Acc_O(q)` iff `q` is valid against `O(P)` under OpenAPI 3.1 request validation (path
template, method, parameters, request body under JSON Schema 2020-12, with format annotations not asserted, each
JSON number of the body read as the double `JSON.parse` gives, which is how the adapter reads it: the number rule N of
6.8, which the description states), and
`X_O(q)` iff `q` satisfies every rule listed in `O(P)`'s `x-viz-rules` (the body cap, I-JSON, header pairs and
equalities, evaluated on the same values). Then for every `q`: `Acc_A(q) ⟺ Acc_O(q) ∧ X_O(q)`. (The design's sentence "accepting exactly the
requests the adapter accepts" is this equality with the extension rules counted; decision Q13.)

**PO19 (the generated client; proposed, decision Q16).** For every application code calling the library, every sequence
of answers and failures of the network and the server in which every attempt of a request id arrives while the server
retains that id (3.6, 3.7; OI-11), on an unkeyed port with no other client sending on the instance's conversation (one
owner, 4.3; OI-10), with an application whose `auth` gives, at every attempt of one request id, credentials that
`authenticate` maps to one sender (one sender per request, 4.3; OI-14), and every crash of the client with a storage
adapter that returns what it stored: the
sequence of requests the client sends on `p`, with the definite answers it takes, is the image of a run of the free peer
of `p` in `M(P)` in which (i) every new request id is a send that the peer's protocol state allows (E1), (ii) every
attempt with an id already sent carries the same message, fields and conversation, and, by the one-sender premise, the
same sender (E3, D-FT-2), (iii) on each
conversation at most one request id is not definitely answered (EA3), (iv) each reply is taken at most once (EA4), and
(v) an attempt whose outcome is unknown is never taken by the client as "not taken" (D-FT-1): the client keeps the
conversation's `s` and `x` (`waiting`, or `unknown` once the application gives up) and sends no new request on it, and
the request keeps its send in the image. The image is built with hindsight (6.9), so (v) is stated of every prefix of
the execution: in the image of a prefix that ends while the outcome is unknown, the request's send stands, with what
the server did with it by the prefix's end, which is one of: (a) nothing, the send in flight; (b) delivered, its reply
not yet sent (after a 202, or with its answer lost); (c) delivered and replied, the peer having taken the reply at its
send (RR-S), while every answer that carried the reply was lost, so the client holds the outcome as unknown and its
`s` as the state before the send; (d) refused at a step of the gate (rule 4, `~Refused`, `~Parked`), RR-R returning
the peer to the client's `s`, while the refusal's answer was lost. In none of them does the client treat the outcome
as known: it moves `s` or `x` only on a definite answer it takes. Only such an answer, taken later (after `resolve()`,
4.2, or a resume, 4.3), can remove the send from the image of a longer prefix (6.9, case NS2, possible from (a) only);
in (b) to (d) a later answer reveals actions already in the image.

## 6. The proofs

### 6.1 Lemma A (alternation)

*Under RR1 to RR3 and RR-S, in every run of `M(P)` and on every conversation `c` of an rr port, the component's
events on `c` form a word of `(Req_1 R_1)(Req_2 R_2)…` possibly ending with one `Req`, each `R_j` a reply of
`Req_j`'s clause; and the peer's protocol state on `c` equals the component's whenever no request is in flight on
`c`.*

*Proof.* Events on `c` happen only at rule 5.1 (a `?`, the component's state moving) and rule 5.4 (a `!`). By RR2
and RR3 a `?` leaves an idle state for a pending one and a `!` a pending state for an idle one, so the component's
state alternates and so do its events; the reply's label is a transition out of the pending state entered by
`Req_j`, which by RR3 belongs to `Req_j`'s clause. For the second part: initially both states are `initial`. The
peer's state moves at rule 1 (its send of a request) and, by RR-S, at the reply's send, by the same transition as the
component's; rules 2, 6 and 7 never move it for a reply. Between the peer's send and the request's delivery the
component's state on `c` cannot move: it would need a `?` on `c` (the only request in flight is this one: the peer,
in a pending state, cannot send, by RR3 read from the peer's side) or a `!` from an idle state (RR2 forbids it;
rule 5.4 would give `send_outside_protocol`). A copy of a handled request is answered by its `dedup` record (RR5) and
makes no event. A refusal of the request resets the peer (RR-R). ∎

### 6.2 Lemma ET (early take) and Theorem F (faults are delays)

RR-S has the peer take a reply in the step that sends it, while a real client takes it when an HTTP answer reaches
it, later or never. Lemma ET says that the component cannot tell.

*Lemma ET. Let `w` be a client's actions on `c` (its sends and its takes) that follow the client's side of the
contract (E1). Moving each take of a reply to the step that sent it gives a sequence that also follows the contract,
and the component's observations (the requests it receives, in order, with their values) are unchanged.* *Proof.* By
E1 and RR3 read from the client's side, after sending a request the client's next action on `c` is the take of a
reply; so between a reply's send and its real take the client sends nothing on `c`, and moving the take earlier
reorders it only with actions of other conversations, of other ports, and of time, none of which reads the client's
state on `c` (RR4: no contract timeout reads it). The component observes the client only through its sends, whose
order and values do not change. ∎

*Theorem F. Let the client of an rr port keep E3 (one id per request, kept on every retry) and let every retry
arrive within the horizon of `rep`. Then every fault of the HTTP exchange (a request lost, a response lost, a request
delivered twice, a retry, a reset, a timeout, a crash of the server between a commit and its answer) leaves the
instance's transitions those of a run of `M(P)` that spends no fault budget of `p`.* *Proof.* By cases on what
reaches the runtime. A lost request reaches nothing: no transition; the first attempt that arrives is the message,
taken by L0's late send (durable-l0.md, section 3) as an undelayed send would be. A second arrival of a taken `r`
finds `pend` or `rep` (3.2, check 8) and is answered without a transition: an absorbed copy, as in durable-proof.md
Theorem 1, with no `dup` spent. A request the gate refused at a step that committed (rule 4, `~Refused`, `~Parked`)
left its record in `ref` (3.1): that refusal is its one transition (RR-R), and a second arrival of it finds `ref`
(check 8) and is answered with the same refusal without a transition, an absorbed copy as above, whatever the state
or the clock at that arrival (a window that has opened since included: the gate is not evaluated again). An attempt
refused before the record (checks 1 to 7) or by RR-H, a deferral (503), and a step refused (500 `violation`) or
thrown leave no record and no transition (as today), so a retry of a request none of whose attempts left a record is
a first arrival of a message the model has not taken. A lost response or a crash after the commit leaves a
transition that has happened; its retry is answered from `rep`, with no transition. The reply needs no `loss` and no
`dup`: by RR-S it is in no queue. ∎

Consequence: an rr port is checked with no fault budget, and the verdict covers HTTP clients that lose, repeat and
time out without bound, up to the horizon (a retry beyond it is a reported breach, Q10, while its id is in `seen`;
after that it is undetectable, OI-11).

### 6.3 Theorem PO12 (a)

*Proof.* *At most one reply, and none without its request:* Lemma A. *At least one within `D`:* the property
`p.Req.answered` of 2.1 is one of `P`'s properties; `viz check` proves it, and the checker is sound for timed `respond`
(docs/spec.md, "Time"; the exactness of zones, docs/design/at14-proof.md); under Lemma A at most one request is open on
`c`, so "a B within D of the oldest such A" is "the reply within `D` of this request". *The end of a range of dates:*
the checker proves the property on the runs inside the range, which stop at `t_end`; for a request at `t` with `t + D <
t_end`, time passes `t + D` inside the range in the runs it explores, and passing it without the reply is a violation
(docs/spec.md, "Time"), so a proved program sends the reply at most `D` after `t`, before `t_end`. A request at `t` with
`t + D ≥ t_end` is not taken by the runtime (RR-H, 3.2): in the runtime's run the attempt is no action of `M(P)`, so it
is no event the claim covers, and its answer is the definite 500 of 3.6 with the breach `outside_date_range`. ∎

The proof is the checker's soundness, as the design's PO12 row says; what item 9 adds is the shape (RR1 to RR3) that
turns "a reply within `D`" into "exactly one, the right one", and RR-H, which keeps the runtime to the requests whose
bound the proof covers.

### 6.4 Lemma C (correlation) and PO12 (b)

*Lemma C. At every point of an execution of the adapter: (i) for each `(x, p, c)`, every HTTP request held waiting
carries `r = pend[p, c].r` with its hash; (ii) when a step sends `p[c]!R`, it is the reply to the request `pend[p,
c].r`; (iii) `rep[p, r]` holds the reply to `r` and nothing else.* *Proof.* (ii): by Lemma A the reply on `c` answers
the last request taken on `c`, and `pend[p, c]` is set by the step that takes it and moved to `rep` by the step that
answers it (3.1): no other request is taken on `c` in between, since the component's state on `c` is pending and the
gate rejects any `?` there (RR2). (i): a request is held only by check 8 with `r = pend[p, c].r` and the same hash,
or after its own step took it and set `pend[p, c]` to it; the entry leaves `pend` only at the reply's commit, which
answers every held request of `(x, p, c)` with that reply (3.2). (iii): by (ii) and the move of 3.1, in one commit
(SA1 in the durable mode, monitored by PO2). Records are keyed by `r`, not by the conversation key, so a key used again
for a new conversation cannot receive another exchange's reply. ∎

*PO12 (b).* Take `q` with id `r` on `(x, p, c)`. If the runtime takes it: its answer is the reply of the same step,
or it waits and gets the reply at its commit (Lemma C (i), (ii)), or 202 at `hold`; a later request with `r` and the
same hash is answered from `rep` or waits (check 8), and with another hash gets 409 (no reply). If the runtime does not
take it, no entry of `pend` or `rep` names `r`, so check 8 does not answer it with a reply: a retry of a request the
gate refused gets that refusal from `ref` (check 8), and otherwise `receive`'s outcome gives the status of 3.6. The
durable mode adds: the response index rebuilds the same answers from the commit records
(3.7), and a crash between a commit and its answer leaves the client's outcome unknown, which its retry resolves by
the same case analysis. ∎

### 6.5 Lemma D (a conformant client is never rejected by the gate) and the monitor A6

*Lemma D. On an rr port, a request of a client that follows its contract (E1), keeps E3 and is the only client of its
conversation (the model's one peer of it: on a keyed port by its fresh key, on an unkeyed port the one-owner premise
of 4.3) is never rejected with reason `protocol`, within the horizon.* *Proof.* By Lemma A, when the client sends
a request from its state `i` (no
request in flight on `c`), the component's state on `c` is `i`; it cannot move before the request is delivered (proof
of Lemma A), and the contract allows `? Req` in `i` on both sides. A retry of a taken request, or of one the gate
refused, never reaches the gate (check 8: `rep`, `pend`, `ref`); one of a request with no record is the same message
in the same state. A conversation that closed (a final
state) is never sent on by a conformant client, which opens a new one, under `key fresh` with a key it did not use, so it
is never refused with `key_reuse` either: a key is used only once a conversation of it closed (RR-K), and the client that
opened that conversation is the only one of its key. ∎

So on an rr port, a rejection with reason `protocol`, and a request id reused with another content (check 8), are
observations no conformant client produces. Each is a **breach of E1 or E3 by that client**, or, on an unkeyed port, of
the one-owner premise by the clients of the conversation together (4.3), or of the one-sender premise by the
application (a retry whose credentials authenticate as another sender: its `h` differs, 4.3) (A6, `client_deviation`),
reported exactly once through `onBreach` under PO11's rule, with the occurrence identity `(instance, port,
conversation, request id, kind)` (no generation: the same id is the same occurrence at every retry; this uses the
deterministic finding ids approved for item 1's M4b-2). The kind is `protocol`, `id_reuse` or, under `key fresh`,
`key_reuse`, and the conversation is the one of the id's record. The ledger is the records themselves, so it is as bounded as they are: a `protocol` rejection, and one
for a used key, is reported by the attempt that writes its `ref`, and every retry is answered from there; an id reused is reported once per
id, by a mark on its record, whatever contents or conversations it is reused with. The request is answered 409 and changes nothing, so the
instance's run is still a run of `M(P)` (a rejection changes nothing of `α`: durable-l0.md, Theorem L0, item 3): the breach
says that the run of that **client** has left the model, not the instance's (decision Q11).

What A6 cannot see: a client that lost a reply (its response never arrived), never asked again, and sent a new
request. The server cannot tell it from a client that took the reply; by Lemma ET it is harmless to the component's
proof; it is the client's own divergence, which PO19 excludes for the generated client.

### 6.6 PO13

*(a).* The generator writes each read as a function returning the image of its expression under PO17's expression
rules (docs/design/po17-proof.md), with one new rule for the read's wrapper (`R69`, a function of the variables and
the parameters whose body is one `return` of an expression image), checked by the validator like every handler. By
the lemmas of those rules (docs/design/po17-lemmas.md) the image computes the interpreter's value, with the same
runtime errors. By RD1 the expression has no external, no clock or counter reading and no `new`; the expression
forms have no assignment; so the image contains no write and reads only the variables and the parameters. The
checks on a state (2.3) try every argument list up to a renaming of opaque values, which a read cannot tell apart (it
compares them only with `==` and `!=`), so they make every runtime error of a read a `runtime_error` of the checked
program, and a proved
program's reads return a value.

*(b).* In process, a read is answered outside the instance's exclusive window (3.3), from the instance's committed
state; the runtime is single-threaded and a step commits its state at once, so the linearization point is the moment
the read reads it, which lies in the read's interval, and the state is the one after the last committed step. In the
durable mode, by RF: the snapshot read (SA4) returns the state of the last commit and the store's fence in one atomic
read; if the fence is the run's generation, no later generation had fenced the store at that point, so no commit of
another run lies after the state read (durable-op6.md, the seal and K6); the check passing says the state is the one
the chain names. A pause after the snapshot delays the answer and moves no point outside the interval. The read holds the
instance's window from before the snapshot until the value is computed, and does not give control away in between but to
`instanceKey`, whose entries on the instance are refused; so no commit of this run falls between the state and the
value. The version is in the record that the snapshot returns with the state, and each commit adds one to it: it names that state. ∎

PO13 is stated for one node, as D-REP-6 asks, so that follower reads (0.5) do not weaken it silently: a read level
other than linearizable will be a declared level of the read, never a change of this one.

### 6.7 PO14

*Proof.* Checks 1 to 6 of 3.4 are functions of the request, the port table and the configuration, and run before
check 7, the first that touches the instance; a refusal at check 6 returns before it. So a refused request causes no
operation on the instance (it does not reach `receive`, the response index, `pend` or `rep`), and no runtime entry is
called for it: like a 400, it is no transition of the runtime and no action of `ρ` in L0's map (durable-l0.md 6.6,
"Incoming"). Every request that reaches check 7 has an allowed sender, and `M(P)`'s rule 1 offers exactly the
allowed senders with each message (2.4), so the late send that L0 builds for it is a send of the model. The same holds
for reads (a read is no transition at all). In check 6 a name that is not a message received or a read, such as a reply's,
has no sender: `allow` lists every event that may have one (SN2), so an absent entry refuses. ∎

*In the durable runtime* the same checks stand at the head of `receive`, `receiveUnit` and `read` (3.10), before the first
operation on the store. Up to there an entry reads its arguments and the program, and writes nothing but the run's memory of the
entry itself, which it removes: so a refused one leaves no operation in the store's log and no commit, and the instance is
the same to every later entry. In a unit all senders are checked first, so one of them refused leaves no step of the others.
The report of A7 is a call of the host, after which nothing of the instance has changed either. ∎

*Over `serveDurable`* (3.11) checks 1 to 6 are those of `serveHttp`, and 7 (a) is a function of the request and the configuration too
(durable-op6.md 11.6). The handler calls the runtime after them only: `authorize`, for each message of a unit; then check 6a, the first
read of the store; then the entry, which asks `allow` again itself. No entry of another request comes between check 6 and
the entry's own checks (one synchronous turn), and nothing of the store is read before `authenticate` has answered. ∎

The identity is the adapter's: that the sender is who `authenticate` says is assumed (A-ID, the identity provider
and the host's token handling); that it is a value of `T` is monitored (A7): a value outside `T` is a breach, and the
request is answered 500 without running.

### 6.8 PO15

*Construction.* `Sh(P)` is computed from the port table that the generated module carries (`generated.service`):
for each port, its path, its keyed-ness, its requests and reads, and for each field a shape constructor. The adapter's
checks 1, 3 and 4 interpret `Sh(P)` (check 4 reads the contract's hash, which `Sh(P)` carries); the printer maps each
constructor to a schema fragment.

*The number rule (N).* Both sides read a JSON number as the adapter does today: as the value `JSON.parse` gives it
(http.ts parses the body with `JSON.parse`, then `Runtime.message` checks the values), that is the IEEE-754 double
nearest to the token's decimal value, ties to even, `±Infinity` from magnitude `L = 2^1024 - 2^970` on, and `0` or
`-0` for a token too small for a subnormal (ECMA-262's `RoundMVResult`). Every fragment below, and every rule of
`x-viz-rules`, is evaluated on that value: `1.00000000000000001` and `0.99999999999999999` are the number 1 on both
sides, `1e-400` is 0 and `-1e-400` is `-0`. "Integer", "safe integer" and the bounds of a row are properties of that
value. N is printed in the description: the root extension `x-viz-numbers: "json-parse-binary64"` and a sentence of
`info.description` state it.

| shape | adapter accepts | fragment |
|---|---|---|
| `int[a..b]` | a JSON number whose value (N) is an integer in `[a, b]` | `{"type": "integer", "minimum": a, "maximum": b}` |
| `bool` | `true`, `false` | `{"type": "boolean"}` |
| `enum {…}` | one of the names | `{"enum": [names]}` |
| `duration {…}` | one of the lengths, a JSON number of ms | `{"type": "integer", "enum": [lengths]}` |
| `opaque` | a string that starts with `#` | `{"type": "string", "pattern": "^#"}` |
| `date U in A..B zone Z` | the date's wire form, in range, valid in the calendar | `{"type": "string", "pattern": π(U, A, B, Z)}` |
| `time[A..B]` | a whole number of ms of either sign (`message` checks `Number.isInteger`; the I-JSON rule refuses an integer of magnitude 2^53 or more), so a safe integer; the window is checked at arrival: 409, not 400 | `{"type": "integer", "minimum": -(2^53 - 1), "maximum": 2^53 - 1}`, the bounds written as integers |
| timeline value `H[A..B]` | a whole number of the counter of either sign, a safe integer (`message` checks `Number.isSafeInteger`); the window, `[A, B]` from the step's reading of the counter, is checked at arrival: 409 `rejected`, not 400 (a reading of `-10` takes `-9` in `H[1..1]`) | the same |
| `ordered` | both wire forms `ordOf` reads (F6): a JSON number that `JSON.parse` reads as finite, so of magnitude below `L = 2^1024 - 2^970` (from `L` on it reads `±Infinity`, which `ordOf` refuses; below it, the nearest double, `1e-400` included as 0), or a string matching δ = `^-?(0\|[1-9][0-9]*)(\.[0-9]+)?$` (`ordOf`'s `DECIMAL`; its rewrite of `"-0"` and `"-0.0…"` to `"0"` changes no answer, since `DECIMAL` matches them) | `{"type": ["number", "string"], "minimum": -M, "maximum": M, "pattern": δ}`, `M = 1.7976931348623157e308`, the largest double (6.8.1, 10) |
| message body | an object with exactly the fields | `{"type": "object", "required": [all], "properties": {…}, "additionalProperties": false}` |
| port keyed by the message (a keyed port, but the next row's) | `Conversation-Key` present, starting with `#` | a required header parameter, `{"type": "string", "pattern": "^#"}` |
| port keyed by the instance (a `provides` port of a `per` component), its messages and its reads | `Conversation-Key` absent, or any string: whether it is the instance's key is check 6a, which reads the instance | an optional header parameter, `{"type": "string"}` |
| rr port | `Idempotency-Key` present | a required header parameter |
| `Viz-Contract` | absent, or the hash (check 4; a mismatch is a 409, not a 400) | an optional header with `{"const": hash}` |

*Lemma O1.* OpenAPI request validation is the conjunction of the validations of the path, the method, each
parameter and the body; the adapter's checks 1, 3 and 4 are the conjunction of the same parts over `Sh(P)` (the order
of the parts changes which 4xx is answered, never whether the request is accepted). Checks 5, 6 and 6a are outside both
sides: who sends, what `allow` lets it send, and the instance's own key are not functions of the request and `Sh(P)`, and
the description names their answers (401, 403, and the 400 of 6a). *Lemma O2*, by constructor, from
JSON Schema 2020-12's definitions, each applied to the value N gives: each fragment accepts exactly the values its
row's middle column accepts. Both sides see one value per number token, so no token is read two ways. The
`integer` rows need I-JSON: JSON Schema's `integer` takes any number with a zero fraction (`1.0`), which the adapter
takes as well (`Number.isInteger` of the value), and a value that is an integer of magnitude 2^53 or more is not
I-JSON, refused by the adapter (400) and named in `x-viz-rules`. The `time` and timeline rows are signed: their
fragment's bounds are `±(2^53 - 1)`, the safe integers, which is `message`'s `Number.isSafeInteger` for a timeline
value and `Number.isInteger` with the I-JSON rule for an instant; no `minimum: 0`, since `message` takes a negative
instant or counter value, and their windows are checks at arrival (409), outside both sides. The `ordered` row has two forms in one fragment: in JSON Schema
2020-12 `pattern` applies to strings only and `minimum`, `maximum` to numbers only, so a number
passes iff `-M <= v <= M` for its value `v` under N,
which is exactly when `v` is finite, that is when `ordOf` gives a value, and a string passes iff it matches δ, which is exactly
`ordOf`'s string test (δ is anchored, and its `$` does not match before a final newline, as in `DECIMAL`). A number
that is not the one its double is written as passes the fragment and `ordOf`, and would give the component another value than the one written
(`9007199254740993` is read as `9007199254740992`; `18446744073709551616` is a double, and `ordOf` gives it the double's shortest form `18446744073709552000`). It is refused by the rule `exact-numbers` (check 3, `x-viz-rules`) on both sides: an
`ordered` number token is taken iff the decimal it writes is the shortest decimal of its value under N, which is the value `ordOf` gives it. So
`12.50`, `1e21` and `9007199254740994` are taken, `9007199254740993`, `18446744073709551616`, `0.10000000000000001` and `1e-400` are refused, and what is taken is exactly what was written; any other value is sent as a string
(OI-29). *Lemma O3 (dates)*:
`π(U, A, B, Z)` is a regular expression, built by `viz openapi`, whose language is exactly the wire forms of the dates of the type (a finite language, so one exists);
the gate checks it exhaustively over every unit of `[A, B]` and one unit beyond each end, and over the malformed forms
of the date grammar. *Lemma O4 (the rules no parameter can say).* The body cap (`MAX_BODY`), no duplicate
key in an object (I-JSON), no `ordered` number that is not the one its double is written as (called "rounded" below), "the fencing headers go together", "`Message-Id` equals `Idempotency-Key`
when both are present": each is a rule of the adapter's check 3 and an entry of `x-viz-rules` (a name, the headers or
part it reads, and its predicate as data), and the adapter's check 3 is `Sh(P)`'s standard part and these rules, no
more. Then `Acc_A = Acc_O ∧ X_O` by O1, O2, O3 and O4. A header the description does not list is ignored by OpenAPI
validation and must be ignored by the adapter: O4's list is the only place where the adapter reads a header beyond
the listed ones. ∎

*Another reading of numbers.* JSON Schema 2020-12 reads a number as its mathematical value and leaves the
precision of a parser to the implementation; a validator that reads each token as its exact decimal value reads
every token whose decimal value is a double as N does, and may differ on the others. It refuses
`1.00000000000000001`, `0.99999999999999999` and `1e-400` for `int[0..1]`, which N reads as 1, 1 and 0 and the
adapter takes; it refuses `9007199254740991.4` for a `time` or timeline field, which N reads as 2^53 - 1 and the
adapter takes. (In an `ordered` field the rule `exact-numbers` leaves only tokens that both readings take; a token between `M` and `L`, which N reads as `M`, is refused by that rule and by the bound.) PO15 is stated with N,
and `x-viz-numbers` and `info.description` tell such a validator that the description means N. On every request the
generated client writes the two readings give the same verdict: its integers are safe integers, written exactly; an
`ordered` number is `ordOut`'s shortest form of a double, which for a non-integer is a non-integer decimal of
magnitude below 2^53, and an integer of 2^53 or more is sent as its string, as `ordOut` writes it. The adapter keeps reading numbers with
`JSON.parse` (decided under the owner's standing approval, 2026-12-20): refusing every token that is not exactly a
double instead would change today's code and refuse ordinary tokens such as `0.1`, which `ordOut` itself writes for
an `ordered` value, while N matches today's code and keeps the equality closed. For an `ordered` field the rule `exact-numbers` does refuse a token that is rounded: `0.1` is
the shortest form of its double, so it is taken.

Responses are described as well (each status of 3.6, its body schema): that every answer the adapter gives
validates against them is a gate over the conformance suites, not a theorem of item 9 (OI-5). An `ordered` field of a
reply or a read's answer has the same fragment, and its form is `ordOut`'s, as the runtime writes it today: a number
when the number reads back to the same value (`12.5`, `0.1`), else the decimal string (`"18446744073709551617"`,
`"0.10000000000000001"`), and since M4 the string for every integer of 2^53 or more, which another reader of JSON may round
(OI-29). So an answer, a message of a component and a request of the generated client (M5) have one form, which check 3 takes.

#### 6.8.1 As built (M4)

`Sh(P)` is `src/runtime/wire.ts`, a table of data and the functions that interpret it. The checks 1, 3 and 4 of
`src/runtime/http-frontend.ts` call them, and `src/openapi/` prints the same table, so there is one table and two readers.
`Runtime.message` keeps its own writing of the same rules, and checks a message again when it is taken: the gate compares the two,
refusal text by refusal text. What the document left open was decided so, by the project's principles:

1. *One adapter.* `serveHttp` and `serveDurable` do not take the same requests (two ids of one request, the fencing
   headers) nor give the same answers, so a description is of one of them, named in `x-viz-adapter`: `--adapter`, by default
   `serveDurable` for a service declared `durable`, else `serveHttp`.
2. *A program that the adapter does not start has no description* but the error `gen.openapi_not_served`: today a port with
   request clauses, and a `requires` port whose contract has them or reads. The rows of 3.6 that only such a port can give (202 `pending`, a
   reply, `runtime.key_reuse`) come with M3-3, and those of retention by age with M3-5. So nothing is described that nobody can hold against an adapter.
3. *Which handler.* The equality is that of the checks of 3.4, which run for every program with reads or senders, and for any
   other when the host gives `authenticate` or `cors`. For the others the handler of 0.1 answers, whose acceptance does not change
   (3.9, 1). The description says so (`x-viz-adapter.when`, and `info.description`). That handler takes the form of every request that the description
   takes, and more (tested as an inclusion): OI-28.
4. *The path of a unit* is described for both adapters, which take one from any client (`serveHttp` since L0-F27 of durable-l0.md).
5. *A date's texts.* `parseUnit` reads more than the printed form: a leading `@`, no time at midnight, no seconds at a whole
   minute, no ms at a whole second, and the ms without their last zeros. π covers exactly these. It is built as a tree of blocks (years,
   days, hours, minutes, seconds, ms), where blocks whose units fall alike share one expression: 9,999 years of days take 897
   characters. Where the unit does not divide a day the expression can be of any length; past 65,536 characters, or past 2^21 steps of work (9,999 years of days take 11,385), the schema has the
   general form of a date and `x-viz-date` (`first`, `last`, `unit_ms`), and `x-viz-rules` has the rule `dates`, so the equality stays exact.
6. *The query of a read.* Every value there is text. An integer or a duration has the form `^(0|-?[1-9][0-9]{0,15})$`, a boolean is `true` or
   `false`, an ordered value is a string of δ; each parameter once and no other. OpenAPI's reading of a query value by its type is looser
   (`+1`, `1.0`), so the rule `query` states the form.
7. *The rules* are `target` (9), `path-encoding`, for `serveDurable` `entity-size` (OI-30), `body-size`, `body-json` (UTF-8, no byte order mark, whatever the `Content-Type`; a body
   with nothing but white space is `{}`), `unique-keys`, `query`, `read-body`, `exact-numbers` when a message has an `ordered` field, `one-id` when the component provides a port, `unit-ids`, and for `serveDurable` `fencing-headers`; `dates`
   when it is needed. Each has the requests it is of, the part it reads, its data, and the status of its refusal, which the gate checks too.
8. *An `ordered` integer of 2^53 or more* (OI-29 (c)). The rule that 6.8 had first refused each one written as a number, and it lost messages
   between two VIZ services: `ordOut` wrote some as numbers (`9007199254740994`, `1e21`), both adapters send a component's messages with it, and the sender
   settles a message answered 400 as lost. As built, `ordOut` writes each as a string: in messages, answers of reads, events, and the traces of `viz check` and `viz run`, whose
   form is the wire's. Every receiver takes the string and has the same value in its state: both adapters, with the checks of 3.4 and with the handler of 0.1, and the
   published 0.1.1 (its `ordOf` is the same; run by hand over HTTP, both ways). And a number is refused only when it is rounded, so what a sender
   of 0.1.1 writes, or a unit that an earlier version left in a store, is taken as its value. The table reads the tokens in the pass that looks for a key given twice; a schema
   with the rule has `x-viz-exact`. The forms of one value are one content for `runtime.id_reuse` (3.11, 8), in each adapter: `12.5`, `"12.5"` and `"12.50"`, or a date with and without its time of 00:00.
   (Until review 216 of L0-F23 the adapters compared the values as they were written, and answered such a retry 409, though check 8 of a port with request clauses took it for the same request.) An instant and a timeline value are absolute, and are
   compared as numbers: a retry with the same one is the same request, also once the clock or the counter has left its window, since the response is looked for before the window is checked.
   A durable sender that sent such a value as a number before this version, and writes the same message again from its record after it, sends the string: the same content too. But
   a store has hashes of the content as it was written: where a client wrote a value in another form than the runtime's own, and a commit of 0.2 before this one took the request, its retry after the upgrade
   is answered 409, and nothing runs. No published version has a durable runtime, so no store of one is concerned; this was read in the code, not run.
9. *What Node's HTTP parser answers.* PO15 is of requests that are HTTP/1.1: the parser stands before the adapter, and answers a request that is not by itself (400), or one that is
   larger than it takes (431: 16 KiB of path and headers), whose `Expect` it does not know (417), or that does not end in time (408), with no body and no `Content-Type`. The description says so (`info.description`, `x-viz-http`). Its
   class is `unknown`: where bytes that are not HTTP follow a whole request, the adapter may have taken that request, and the client sees the parser's 400 in place of its answer. The versions of the parser are not alike
   (seen: Node 20.14 and 22.24). A target with a byte that is not ASCII, a tab or a form feed is refused by 22 and let pass by 20, so check 1 refuses it as well (rule `target`), and it is 400 on
   both. The rest that differs is outside the description: a header's name with a space, which 20 drops and 22 refuses; more than 2,000 headers, of which 20 drops the last and 22 answers 431; and a method that only one of them has.
   A header given twice reaches the adapter as one, joined by `, `, on both. The gate sends each such request as bytes and names who answers it (all but the 408, which Node gives after minutes).

10. *The bounds of an `ordered` number* are the largest double and its negative, against the text of 6.8 that had them as `L`, exclusive. Under N the two take the same values, since no double lies between `M` and `L`.
   But a tool that reads the description with `JSON.parse` reads `L` as infinite and writes `null`, which is no schema. The gate holds that a description read and written again is the same text.
11. *White space.* A body is `{}` when it is empty or has only the four characters that JSON calls white space (space, tab, line feed, carriage return): the expression `blank` of the rule `body-json`. Before, the checks used `trim`, which takes
   a byte order mark, U+00A0 and others as well, against the rule. The handler of 0.1 is as it was.
12. *What the requests cannot show* the gate asks of the text: the parameters and the body of each operation, and whether they are needed, are compared with the program, since a header that is not described
   is passed over, and one that is told as not needed is refused by a rule all the same. The class of each answer (`first_attempt`, `retry`) is compared with 3.6, and each refusal is also given to a request that was taken before.
13. *The answer to a unit* is described by the rule of 3.6, "Units, and a VIZ peer's message", and the gate plays it: units with a message rejected, or refused past `max`, before and after one that is taken, deferred or refused for a
   violation, sent by a client and by a VIZ peer, to each adapter. The status must be 200, or the one that the rows of a message alone give for the last message of `deliveries`, with the outcome alone of each before it; and the description has no row for a unit that none of these answers is, so one that says 409 for a
   unit is found, as an adapter that gives it is.

### 6.9 PO19

*The image.* For a client execution, build `ι`, with hindsight, as lemma F of durable-l0.md builds `ρ`. Its
component steps stand where the server made them, which precedes every answer that reveals them: the delivery of `r`
(rule 5) at the step that took `r`, and `r`'s reply (RR-S: the peer takes it in that step) at the component's step
that sent it, a delivery's or a timer's; so a reply stays in its sending step, and every later step of the instance
sees the state that step left, whatever order the HTTP answers arrive in. Each request id `r`, at its first attempt,
is a rule-1 send of the peer with `r`'s message, fields and sender, except in exactly two cases, in which `r` has no
action in `ι`: (NS1) an attempt of `r` that is a first attempt in the sense of 3.6 (every earlier attempt of `r`, if
any, answered 503 `deferred`, a delay) is refused before the record and the library takes that answer (it writes the conversation's `(s, x)` with it, J3;
a definite answer, 6.7, "like a 400": the client sends `r` no more); (NS2) at least one attempt of `r` reaches check 9, every
attempt of `r` that reaches check 9 is refused by RR-H (3.2: nothing recorded, the state kept, no action of `M(P)`),
and the library takes a 500 `outside_date_range` answer to one of them (definite at a first attempt and at a retry,
3.6; taken as in NS1). In both, no attempt of `r` is taken or refused by the gate (rule 4, `~Refused`, `~Parked`), so none is a
transition of the runtime or an action of `ρ`, and the client is `idle` on `c` after the answer and may send a new
request there, which the peer can send only if `r` is not in flight. Every other request has its send in `ι`, a
request none of whose attempts is taken or refused by the gate included: one whose attempts are each lost before the
server, or refused before the record or by RR-H in a way that is neither NS1 nor NS2 (the answer lost, or not
taken before a crash, or a refusal before the record on a retry), has an unknown outcome that is never resolved, and its send stays in flight in `ι` (PO19 (v), 6.11), also when the application gives up
(`x = unknown(…)`: the client sends no new request on `c`, so the send in flight is never followed by another). A
request the application gave up on is not of that kind when a later attempt of it (by `resolve()`, 4.2, or a resume
after a restart, 4.3) gets a definite answer the library takes: that answer decides its case as for any attempt (NS2
for an RR-H refusal; its send in `ι` for a taken answer or a refusal of the gate). `ι` is
built with hindsight, so which case holds is known of `r` from its first attempt on, before any answer arrives. The
client's answers reveal these steps and place none of them: the **first** definite taken answer for `r` (a 200 `received`, a 200 `replayed`, a 202 `pending`) reveals the delivery; the
**first** answer that carries `r`'s reply (a 200 `received` or `replayed`, at once or after a 202) reveals the reply,
and the library takes it then, later than the peer in `ι` (by Lemma ET a take moved from the reply's send to the
answer that brings it leaves a run of the contract with the same observations); a later answer that carries it
reveals nothing (an absorbed copy, Theorem F). A definite not-taken answer of the gate (rule 4, `~Refused`,
`~Parked`) reveals the refusal at the step that made it, with RR-R, whether it answers that step's attempt or a later
attempt from `ref` (check 8, 3.2: the same refusal of the same step), so a committed refusal of `r` is `r`'s one
refusal in `ι`, and no attempt of `r` after it reaches the gate; an unknown outcome (a refusal before the record on
a retry included) reveals nothing; every other answer to a later attempt with `r` reveals nothing. Write `ι_t` for
the prefix of `ι` made of the client's sends before the library's transition `t` and the server's steps before it.

*Invariant J.* For every conversation, between library transitions `t`: (J1) if `x = idle`, `s` is the peer's state
on `c` in `ι_t`, and no request of the client on `c` is in flight in `ι_t`; (J2) if `x = waiting(r, …)` or
`unknown(r, …)`, `s` is the peer's state before `r`'s send, `r` is the only request of `c` whose answer the library
has not taken, and either (J2a) `r` has an action in `ι`: then `r`'s send is in `ι_t`, and in `ι_t` it is in flight,
or delivered with its reply not yet sent (after a 202), or replied, the library's take not yet made (the take Lemma ET
moves to the reply's send), or refused at a step of the gate (rule 4, `~Refused`, `~Parked`), where RR-R returned the
peer to `s` with no request of the client on `c` in flight, the library's take of that answer not yet made; or (J2b) `r` has no
action in `ι` (6.9's cases NS1 and NS2 only: a first attempt of `r` refused before the record, with that answer
taken, or at least one attempt of `r` reaching check 9, every such attempt refused by RR-H, with one of those
answers taken; a request whose outcome stays unknown is J2a, in flight), as `ι`'s hindsight knows from `r`'s first attempt on, the
intervals in which the library waits for an answer, or holds an unknown outcome, included):
then, as in J1, `s` is the peer's state on `c` in `ι_t` and no request of the client on `c` is in flight in `ι_t`;
(J3) the storage adapter holds, for every `waiting` and `unknown` entry, `(r, m, fields, h)` with the conversation's
`s` and `x`, on keyed and unkeyed ports alike, and, for every conversation whose last taken outcome the application
has not acknowledged, its `s` with `x = idle` and that outcome `o` (4.3), and, on an unkeyed port, the conversation's
`s` and `x` when `x = idle` too, each as the library last wrote them in one write; (J4) every reply id the application
was given is in the set of taken reply ids, given once within a run of the library; after a crash, only a stored
outcome not yet acknowledged is given again, from J3, with its `r` and with no attempt.

*Proof, by the library's transitions.* `request` from `idle` with `? m` allowed in `s` (and no stored outcome not yet
given to the application, 4.2, so its write drops only an outcome the application was given: J3, J4): J1 gives `s` = the
peer's state, so the send is allowed (i); the id is new and stored, with `s`, before the first byte (J3), so a crash cannot
lose it;
J2 holds after: J2a if `r` has an action in `ι` (its rule-1 send stands at this first attempt), J2b otherwise (nothing
of `r` enters `ι`, so J1's facts about the peer carry over). An attempt with `r`: it re-sends the stored `(r, m, fields,
h)` with the credentials `auth` gives at that attempt, which `authenticate` maps to `r`'s first sender by the
one-sender premise (ii); it adds nothing to `ι`. A definite taken answer with reply `R` (a 200 `received` or
`replayed`, the first that brings `R`): `ι_t` holds the delivery and the reply at the server's steps that made them; `R` is a transition from the
pending state `r` entered (by Lemma C the reply is `r`'s), and the library moves `s` by `? m` then `! R`, as the peer
moved in `ι` at those steps (RR-S), `x = idle`, and the outcome is written with them before the application gets it (J3,
4.3): J1. A 202: `ι_t` holds the delivery; J2a, in its delivered case (or its replied case, if the reply was sent
since). A definite not-taken answer: on a first attempt refused before the record, J2b held (case NS1: `r` has no action in `ι`),
so the peer is at `s` with nothing in flight on `c`. A 500 `outside_date_range` (RR-H, at a first attempt or at a retry
after unknown outcomes, the application's give-up followed by `resolve()` or a resume included): it is a check-9 answer, so no earlier attempt of `r` was taken or refused by the gate (check 8,
which runs before it, would have answered that attempt's retry from `r`'s record, within the retention of `r`'s id:
OI-11), and the library sends no later attempt of `r` (it is idle after the answer); the library takes this answer, so case NS2 holds, J2b held, and the peer is at
`s` with nothing in flight on `c`. Otherwise it is a refusal of the gate, made by the one step that refused `r` while
`r` was in flight (after a 202, every attempt of `r` meets its record at check 8, within the retention of `r`'s id:
OI-11; and a refusal before the record on a retry is unknown, 3.6), and given at that step's attempt or, at a later
attempt, by check 8 from `ref` (3.2: the same refusal, the gate not evaluated again, so no attempt of `r` after the
refusal is taken, a window that has opened since included), and `ι` applies RR-R at the gate's step that made the
refusal, which returned the peer to `s` before the answer arrived (J2a held, in its refused case, from that step
on); in each case the library keeps `s`, and writes it with the outcome: J1. A transient or
unknown answer (a refusal before the record on a retry included): nothing changes; J2, in the same case. Give up: `x =
unknown`, with nothing sent and nothing taken, so J2 holds in the same case as before it: the case is fixed by `ι`'s
hindsight over the whole execution, not by the give-up. A give-up follows an unknown outcome (4.2), so every later
attempt of `r` is a retry and NS1 cannot hold of `r`; the library sends one only by `resolve()` (4.2) or by a resume
after a restart (4.3), each re-sending the stored `(r, m, fields, h)` as any attempt does, and it takes that attempt's
answer by the branches above: a 500 `outside_date_range` it takes makes NS2 hold, so J2b held from `r`'s first attempt
on, the interval after the give-up included (the peer at `s`, nothing in flight on `c`); a definite taken answer, a
202 or a refusal of the gate reveals an action of `r`, so J2a held throughout; and if no definite answer of `r` is ever
taken, J2a, with `r`'s send in `ι` followed by what the server did with it: in flight, delivered with its reply not
yet sent, delivered and replied (the server took `r` and committed its reply, every answer carrying it lost: the peer
took the reply at its send, RR-S, and the library, holding the outcome as unknown, keeps the `s` before the send and
sends nothing more on `c`), or refused at a step of the gate (RR-R, the answer lost), (v) in its cases (a) to (d).
The image of a **prefix** of the execution that ends while `x = unknown` is built with hindsight over that prefix, in
which no answer of NS1 or NS2 is taken, so it has `r`'s send, in one of those four cases by the server's steps in
the prefix: J2a, and (v), at every point; the image of the whole execution may omit that send (NS2 later, only from case (a)), and the two differ in that send only, never
delivered in the first and followed there by no send on `c`, so each is a run of the free peer and each satisfies J
for its own case. `request` refuses on `c` while `unknown`, so (iii) holds: no second id on `c` while one is not definitely
answered. A reply id already taken is not taken again (iv), nor given again to the application within a run (J4). An
unknown outcome is never mapped to "not taken" (v): only the rows of 3.6 marked definite change `s` or `x` to `idle` (a
check-9 answer to a retry is definite within the retention of `r`'s id, 3.6 and OI-11). A crash: the memory of the
library is lost; with a persisting adapter, J3 restores every `waiting` and `unknown` entry with its conversation's `(s,
x)` as last written, keyed or not, and on an unkeyed port the idle conversation's `(s, x)` too, which is J1 or J2 of the
state before the crash (a reply or refusal not yet written is answered again from the record while the server retains
`r`, and the stored `s` is the state it moves from; after that, its retry gets an unknown outcome, J2 in the same case;
one written and not yet acknowledged is given to the application again from the entry, with no
attempt and no take, so no wire action and J4), whose next attempts re-send the stored request (ii); with the memory
adapter, which the library takes on keyed ports only (4.3), the lost conversations are never sent on again (the client
opens fresh keys only), so their sends stay in `ι` as the server left them (in flight, delivered, replied or refused,
(v)'s cases (a) to (d)), followed by no send on those conversations, which a free peer may do; and the idle keyed conversations a persisting adapter does not keep are never sent on again
either. ∎

PO19 is stated for any application code: the library's API refuses every call that would break J, so no sequence of
calls reaches a wire behavior outside `ι`, given the credentials `auth` returns, which are the application's (the
one-sender premise, 4.3, OI-14). What it rests on: the storage adapter returns what it stored (named), the
JavaScript engine and `fetch` report a response only when one was received (named), and `crypto.randomUUID` draws
distinct ids (named with its bound, as NU is for item 1).

### 6.10 Lemma X (CORS adds no behavior)

*The CORS layer (check 2 and the preflight) is a function of the request's `Origin`, method and headers and of the
configuration; it reads no instance and no store and calls no runtime entry. So the runtime's entry calls in an
execution with CORS are the subsequence, of the same execution without it, of the requests it lets through, and every
theorem about the runtime's executions (L0, PO1, PO2, PO11, PO12 to PO14) holds unchanged.* *Proof.* By the
definition of the layer (3.5) and the order of 3.4: a refused request returns at check 2, before any check that reads
state; a preflight is answered by the layer alone. In `serveDurable` a request with a fencing header and an `Origin` passes check 2
and returns at check 7 (a), which reads no state either. ∎

*Corollary (no processed response is hidden).* For an allowed `Origin`, every answer carries the CORS headers (3.5),
so a request the runtime processed is never answered with a response the browser hides; a hidden response
(`TypeError` in `fetch`) is then only a network failure, which the client takes as unknown (3.6) in any case. A
mutation of the gate removes the headers from one status (section 11).

### 6.11 What the theorems do not say

- Nothing about a frontend's own logic above the client (OI-2), or about what a human reads on a screen.
- Nothing about liveness beyond `D`: a request that never reaches the server (a client that gives up for ever) is a
  send in flight for ever, which the model allows (D10: no delivery bound).
- PO12 (c) is model time plus the monitored lag plus the monitored service budget (A8); nothing about the network
  between the adapter and the client (D10).
- With dates, nothing about a run after the range's end `t_end`: the runtime refuses its steps (docs/spec.md, "In the
  runtime"), and a request whose bound reaches `t_end` is not taken (RR-H).
- PO13 is linearizable on one node; replicated reads are 0.5's (D-REP-6).
- PO15 is about requests; responses are gated (OI-5).
- Lemma K is about what a client does to the component. That two clients never draw one key is the premise that a key is
  fresh (4.2), which `key fresh` monitors only while the key is remembered (the assumption FK of 3.8, OI-19).

### 6.12 Lemma K (a used key may be forgotten with its value)

RR-K needs the set `U(p)` of the keys used on each port `p`, which grows for ever. The checker keeps of it only what the
rest of the state still holds. Write `s` for a state without its used keys, `|s|` for the opaque values in it (in the
variables, the messages, the conversations, the records, the memo of the pure externals, the monitors and the keys that
they watch), and let two searches differ in this alone: in `F`, `U(p)` has every key used; in `A`, after each step,
`U(p)` is cut to `U(p) ∩ |s|`. In both, the environment gives a key or an opaque field any value.

*Lemma K. On ports that the component provides, `F` and `A` have the same verdict for every property, goal and check on a
state; and `A` has finitely many states whenever the program without `fresh` has.*

*Proof.* Opaque values are only compared, so a bijection of them maps runs to runs.

*(1) What `F` does, `A` does.* Relate `(s, U)` of `F` to `(t, V)` of `A` when `t = π(s)` and `V ⊆ π(U)` for a bijection
`π`. A step of `F` is one of `A` by `π`: the used keys stop openings and nothing else, and `A` has fewer. The relation
holds after it: a conversation that closes adds the same key to both, and `A` only takes keys out. The events are the
same, so a property broken in `F` is broken in `A`, and a goal reached is reached. *The checks on a state* ask whether
something can still happen, which more openings could change. On a keyed port with room for a conversation, a client can
always open one with a key never used, in `F` and in `A`; and one with no room has a conversation that the component is in,
whose requests the used keys do not touch (its key is not used: it is open), or a message in flight, which can still
happen. In a `per` component the one key is the instance's, which is in every state, so it is in `U` and `V` alike. So
the checks say the same.

*(2) What `A` does, `F` does.* Take a run of `A`, and build one of `F` with the same `π`: where the environment, or `new`,
brings a value that is not in `|t|`, for `t` the state before the step, let `F` bring one that never was in the run.
This is a choice `F` has (for `new`, up to names: item5-proof.md, Lemma 12 (b)). Then `V = π(U ∩ |s|)` at every state:
a value that left `|s|` never comes back in this run, so a used key that is in `|s|` was in it at every state since
its conversation closed, and `A` never cut it. An opening that `A` takes has a key that is not in `V`: if it is in
`|t|`, its key in `F` is not in `U`, by that equality; if it is not, the key in `F` is new. So `F` takes it too, and
the checks agree as above. So what `A` reports, `F` has.

*The counterexample is a run of `viz run`*, which is an `F` that keeps every result of a pure external too. Its trace
names the values that the environment brings, and not those that `new` makes: `viz run` gives those the smallest name
that its state before the step does not hold and that the step has not made, so the trace must use the names that `viz
run` will give. The search's own names will not do: it gives a new value the name of a used key that it forgot. So,
for a program with `key fresh`, the trace is rebuilt as a run of `A` whose states carry one thing more, `N`: the
values that were forgotten with a used key or with an entry of the memo. In it `new` takes the smallest name that is
neither in the state before the step nor in `N`, and that the step has not made, and the environment brings a name
above every one that the states and `N` had so far, or, for a new ordered value, one of the same gap of the values
present that is not in `N`: a gap has values without end, and nothing compares a new value with one of `N`. Then, at
each step:

- *The names in `viz run`'s state are those in `A`'s and in `N`.* The two states differ in the used keys and the memo
  only. Both add to these the same entries, by the same step, and `A` moves to `N` each value that it takes out of them.
  So `new` makes the same name in both: it asks the state before the step, and what the step has made already is the
  same.
- *A value that left the state never comes back.* What `A` takes out, a used key or an entry of the memo, has such a
  value: the key, or at least one argument of the entry. The value is in `N` from then on, so `new` avoids it, and the
  environment brings a value of the state, where it is not, or a name never used. `N` may also hold values that the state
  still has, the other arguments of an entry that was taken out; those may come again, and nothing here says that they do
  not. So `V = U ∩ |s|` as above, and likewise the memo of `A` is the part of `viz run`'s whose values the state still
  holds: `viz run` takes each opening of the trace, and answers a pure call as the trace says, for the call of an entry
  that was taken out has a value that left the state, and is never made again. (An argument that is `none` is no value, and
  it does come back: no entry is taken out for it, OI-21.)
- *It is the run that the search found, renamed.* Each state has the canonical form of the search's state at that step,
  which the replay compares, so a bijection of the values takes the one to the other: the trace has the same number of
  steps, and its last one breaks the same property. `viz run` replays the whole trace before it is given, and another
  result is an internal error.

A program with a pure external and without `key fresh` has its trace built with the search's own names first, and
rebuilt as above only when `viz run` does not give that one name by name (OI-20): the argument is the same, with no used
keys. `viz run` replays the rebuilt one too, and another result is an internal error. With time or a timeline the steps
that are given are `viz run`'s and the text of the violation is the build's, which may name a key: so the names of each
step of the build are compared with those of `viz run`'s, and a difference is another result in both forms. Every other program has its trace built with the search's own names, as `viz run` keeps nothing that the search
forgets.

*(3) The number of states.* `V(p) ⊆ |t|`, a set of values that are in the state already, so a state of the program without
`fresh` has at most `2^(|t|)` forms for each port, and finitely many up to the names. The canonical form writes the used
keys last, sorted by the names that the rest of the state gave them, so they give no name, and two states that differ in
their order are one. ∎

*What it costs, and what it does to the other forms.* A state is new only when it holds a key that is used, beside the same
one with the key not used: a variable, a queue or a watched key that keeps the key of a closed conversation. Without that
the states are those of the program without `fresh`, and there are fewer runs. **`for each k`**: the monitor's key is part
of `|s|`, so the key it watches is remembered for as long as it watches, and a property such as `for each k: at_most 1
cli[k]?Open` is proved for the reason one would give. **`respond`** and the property of a clause speak of requests that were
taken, and RR-K takes none away once it is sent. **`max`** counts conversations that are open; the used keys are of those
that are not. **A conversation that ends by a refusal, or by the loss of its opening**, never began for the component, and
does not use its key. **A copy** of an opening that arrives after the conversation closed opens nothing: its record is
kept while the copy may arrive (rule 5, RR5). **The memo of the pure externals** (F7) is a place of a used key's value,
and a used key is no place of the memo's: an entry goes when no other part of the state, the used keys left out, holds
its value. Were each a place of the other's, both would stay for ever. A step drops the entries before it closes
conversations, so an entry that only a closing conversation held goes one step later, and the used key with it. **The
proof engine E4** takes no program with request clauses, and the generated code differs in the service's data alone: no
handler reads whether a key was used.

*Why only on a port that the component provides.* On a `requires` port the component opens, and step (1) fails: `A` forgets
a used key, the environment of `F` may send that very value to the component again, and the component then opens it: `F`
has a run that `A` calls an opening with a new key. This is OI-18.

*The gate.* `test/frontend.ts` runs the two searches side by side to a depth, on programs that keep the key of a closed
conversation in a variable, in a message and in a monitor, or have two ports with fresh keys, and compares each level,
the used keys cut to what the state holds, which must be all that the search that forgets keeps; and the violations and the checks on a state that each search met, on programs in which a key that came
back breaks a property or leaves a read without a value. The counterexamples have a gate of their own: random programs
(`generateForgotten`) with `key fresh` on one port, on two or in a `per` component, whose violation needs a new value
after a key, or a value that a pure external was asked about, was forgotten: one that the client opens with, or one that
`new` makes, of the key's type or of another, in a handler or in a timer. Each counterexample is replayed by `viz run`.
Each program is listed with what it needs, a key of the first port, one of the second or an answer: without the notes of
those values in `N`, its counterexample must be one that `viz run` does not give. One program of each kind that the
generator makes with one port or with `per` is listed, and one with two ports, whose search is longer; `--forgotten N` takes
the others. `test/keyed.ts` has the programs without `key fresh`: each form of the rebuilding, and the text.

### 6.13 Lemmas S and W (what a caller learns, and what a request costs)

They are about `serveHttp` with the order of 3.4 (3.9, 1), and, with what is said at the end of each, about `serveDurable` (3.11).

*Lemma S (a caller learns nothing of another's request). The answer to a request is a function of the request, the
configuration, the answer of `authenticate` to it, and: for a request refused by checks 1 to 6, nothing else; for a read
taken, the instance's variables and its version; for a message taken, the outcome of its own step, or the response kept for
the same sender's own request, the sender being what `authenticate` gave, on a port with `from` or without; and for one with a
`Message-Id` that this sender gave before, also whether the runtime still remembers it. When the host gives no
`authenticate`, the callers of a port are one sender, and the lemma says nothing between them.* *Proof.* Checks 1 to 4 read the request and the configuration alone. `authenticate` is
asked once, after them, with that request. Check 6 compares its answer with `allow`; both ways out of it say the port and the event,
which the request names. Nothing before that point reads an instance, a kept response, or whether an instance exists: an
entity that has received nothing gives the same refusal, and the same answer of a read as one in the initial state but for
the version. (Check 6a stands after `allow`, and reads the instance's key.) After it, a read is PO13 (a), on what `allow` lets this sender read. A kept response is found by the entity, the port, the *sender*,
the conversation and the id, so it is of a request of this sender; the id that the runtime sees holds the sender too (the JSON text
of the pair, which is one text for one pair, since the sender is a string, a finite number or a boolean), so
`dedup` finds no other's record, and a copy on a `requires` port is one of the same sender's. Whether the runtime still remembers
the id is a function of how many messages the port took since, from all senders (3.9, 6): the lemma does not say that a sender's record
outlives another's messages, and it does not (OI-22). The body is made from `outcome`, `reason`, `code` and the violation's kind, property and
code (3.9, 3): the program's constants, with no value of the state. The two in-memory waits are not shared: the only
suspension is that of `authenticate`, and what follows it, up to the answer, is one synchronous turn. ∎

*Over `serveDurable`* the lemma holds with the response on record in place of the one kept, and one more answer: when the host now gives
`authenticate`, a request learns also whether a request with its bare id was received on that port before it did (409
`runtime.received_before`), and nothing of what became of it. The records and ids of *another sender* are no part of any answer, also when a request gives as its id the text of the
other's pair. *Proof.* Let `b` be the id as it came and `p` the form with the sender. `p` begins with a line feed and `b` never does (3.11, 6: a header's value cannot, and check 3 refuses it in a body
before anything is read). A retry is answered from a record that the index
finds by `p`. A record found by a pair's text was written for that pair, or is of a time without senders: the first has
the hash of 3.11, 8, which holds the sender, equal to this request's; the second has none, or one without a
sender, which differs. So what is answered from a record is this sender's own request, of this content. If `p` is found only
among the ids seen, it was given by this sender, or before the host told its senders apart by whoever chose the text of this pair as the id of a unit's message (from then on check 3 refuses it): the answer is one constant,
which says that the id is on record and not which of the two it was, and nothing runs. The bare id `b` is looked for after
that. No record or id seen that was written with a sender equals it, so what it finds is of a time without senders; it is told as one constant, but to a VIZ peer whose store the record names: with keys, by EU and PK of durable-op6.md 11.3, that
store asks, and it handed the unit on record. The store's
errors are told as constants too: a finding, a quarantine and other rules by their code. A run fenced or stopped tells nothing. ∎

*The converse, a host that no longer gives `authenticate`.* *Let an id `b` be on record on a port, as it came or in the pair of any sender. Then no later request with the id `b` on that port runs, whoever sends it and whether the host gives
`authenticate` or not, but one of a sender `s` that `authenticate` names when what is on record are pairs of others alone. And a request without `authenticate` is told of a request that was made under a sender only that its id was received, unless it is
of the VIZ store that the record names.* *Proof.* Three forms can answer or stop a request. With `authenticate`: `p`, its own pair, answered or refused as above; and `b`, refused as above; a pair of
another sender is no record of it. Without: `b`, answered as a retry when the index has it, and Q10's finding (or, on a port that the component requires, the step's own discard of a copy) when it is only seen; and any pair whose second member is `b`. The pairs are recognized without a doubt: a text on
record that begins with a line feed is one that this adapter wrote, or that somebody chose before (which can stop a request and never answers one, since its record has no hash); in the JSON text of a pair every quote inside a string has a `\` before it, so
the last `,"` that is not the end of the last string opens the last member, and that member's text is one for each id. The test of the ids is made on the whole record of the port, the index of every conversation and the ids seen, after the retry is looked for and before a step; so
what is found does not run. Every id taken is on record from its commit on (E3, 3.2), and that commit is applied or not, whatever ends the run after it: so a crash between two starts changes nothing of the argument, which reads the store
alone. What is told: the answer from a pair's record is given only when the record's `from` is the store that asks (with keys, by EU and PK), for the same hash; else the 409, a constant. The text of a pair given as an id finds the pair's record itself: it has a hash, and is refused. ∎

It holds as far as the ids are kept: one that left the ids seen (`idHorizon`) is on record no more, as in Q10. It says nothing between the requests made without `authenticate`, which have one sender.

It does not say that a program keeps its callers apart: an outcome depends on the state that others made, and a read may
show it. That is the program's own, written in `allow`, its handlers and its reads, and the host's, which is asked with the
entity's name.

*Lemma W (a request's work and what it leaves are bounded by its size). Let `b` be the request's bytes, at most `maxBody` and
Node's limit on the headers. Checks 1 to 6 take time `O(b)` with the module's data fixed, and leave nothing. A read leaves
nothing. A message taken runs one step, and leaves at most that step's instance, one id and one kept response.* *Proof.*
The body is kept up to the cap and no further. JSON is parsed once; each field is looked at once: an opaque value or an enum's by
its text, a number, a date by a pattern without repetition, an ordered value by its digits, once from each end
(`lang/ordered.ts`: it was turned into an integer and divided by ten for each zero at its end, which is quadratic). An
error's text is cut before it is sent. Of a request refused before its body is read, and of a preflight, the body is
dropped, and the connection closed when the body may be larger than the cap. No check of 1 to 6 writes, but to `onBreach`
or `onRequestError`, once for each breach or error. `authenticate` is the host's, given up after 10 s. A read makes no instance (3.8). The kept
responses are at most 1,024 for each sender on each instance's port, without the request's content (its hash). ∎

So work without a bound needs requests without a bound: how many a caller may make, and on how many instances, is the
host's to limit (OI-7), and `authenticate` sees each one first.

*In the durable runtime* (3.10) a read costs one read of the instance's records and the check of its chain, which are the
instance's size and not the request's; it leaves nothing, the entry in the run's memory of a name without an instance
included, so names made up by callers do not add up. A refused sender costs no operation on the store.

*Over `serveDurable`*, checks 1 to 7 (a) add one verification of a signature over the request's bytes, and one signature for each answer
after the body is read: `O(b)` each. These are the costs of the checks: the step of a unit is the runtime's own, and takes more than the unit's size (each message of it is looked for among those before it), as for a program of 0.1. The hashes of the ids are compared in one
pass over the records that the response index of the port names. A 403 of 7 (a) is reported at most once for each store and cause, with a bound for stores that nobody
configured (durable-op6.md 11.2). A message taken leaves its step's commit, whose record holds the id (as long as the sender's
name and the header) and one hash of 44 characters; the records are kept as item 1 keeps them, by its horizons.

**Lemma M (the signed string says the request).** Let `m(q)` be the string of 3.11, 2. If `m(q) = m(q')`, then `q` and `q'` have the same method,
path, body, fencing headers, try, ids and `Conversation-Key`, and the same `Viz-Contract` and `Authorization`, the absence of each included.
*Proof.* Every part before the body is one line: no header value, method or path holds a line feed. The first eleven lines are in each string and in one
order (the first line, the method, the path, the store, the generation, `Viz-Fence`, `Viz-Fence-Store`, `Viz-Try`, `Message-Id`, `Idempotency-Key`,
`Conversation-Key`), and each of the optional ones is `-` when absent and `+` with its value when present: so the eleven are equal one by one, and what they stand for too.
The twelfth line starts with `v` (`viz-contract:`), with `a` (`authorization:`) or with a digit (the length of the body), and says which it is; after the first
comes the second or the length, after the second the length. So the two strings have the same ones of the two lines, with the same values, hence the same
headers present; a header with an empty value has a line, and is not one that is absent. The length then says where the body starts: after the line feed that ends it. ∎

So a `Viz-Contract` or an `Authorization` that is added to a signed request, changed, taken away, or given under the other's name on the way makes another string, and
the signature fails (EU of durable-op6.md 11.3); and a signed answer to one of the two requests is no answer to the other, since `a(q, r)` holds `m(q)`. With `Viz-Try` in it, the answer is of one try, as in item 1.

### 6.14 Lemma I (one instance for each key)

**Lemma I.** Let `X` be a store (in process: a runtime) in which no two instances have one key, and let every instance be made as 3.12 says. Then at every instant no two instances of `X` have
one key; and for each key `k`, the steps of the instances with key `k`, over every run of `X`, are the steps of one instance.

*Proof.* By induction on the instants at which an instance is made; between them nothing changes, since the key of an instance is written when it is made and by no step after.
*In process.* The map `M` has the pair (key, name) of every instance there is, and beside them only the claims of entries that are still making theirs. An instance of a name `x` is made when `x` has none and
`M` has no other name for its key `k`. The test and the claim are in one synchronous sequence with no call of the host in it. (An import makes its instance from the data first, which may throw, and then claims and puts it there.) The clock is read between the claim and the making, and may enter the runtime: on another name with the key `k`, it finds the claim and is
refused; on `x` itself, it may make the instance, with `k` or with another key that the host then gives, and the entry outside takes that instance and makes none; or make it and then remove it, which takes the pair of `x` out of `M`,
and another name may then have `k`: so the entry outside tests and claims once more after the clock, with no call of the host between that and the making, and is refused if `M` has another name for `k`. A pair leaves `M` by one function only, which does nothing while the instance of the name has the key;
and an entry gives up a claim only when it added it, so the claim of the entry outside stands when one inside is cut. (A unit claims the key of the instance that it makes its steps on, and a `snapshot` within it may make another one of `x`, with a pair of its own. When the unit is taken its instance is put in the place of the other, and then the pair of that one leaves; when it is not, the pair of
the unit's own leaves. The function that takes a pair out asks for the instance of `x` in the runtime that makes the unit's steps and in the one that the unit is of, so a unit that ends before it has an instance leaves the pair of the one that is there.) So no instance is without its pair, on any path, and two instances with `k` would need two names in `M` for `k`, the second added while the first was there.
*In the durable runtime.* Let `g` be the generation of the run that makes `x` by a commit answered `ok` or lost and applied. The run fenced the store at its start and then read every instance. An instance made before that fence was read. One made
after it was made by a run with a generation of at least `g`: the store applies no commit of a lower one (SA2g), and lists every instance that has a record (SA3). If one of a higher generation had fenced the store before the commit of `x`, that commit would be refused, against
the assumption. So every instance there is at the commit was read at the restart or committed by this run, and is in `M`: this run adds a name at its claim, before the commit, and takes it out only when the store says that nothing of `x` was committed: a commit whose
outcome the run does not know (it threw) keeps the claim until a read of `x` tells. So no instance with key `k` is there at the commit of `x`.
*The steps.* With one instance for `k` from its making on, every step with key `k` is that instance's. In process, a host that removes it ends the story of `k` by its own word (3.12, 6). ∎

**What it restores.** A property proved of the component `for each` key speaks of a run of the model, which has one instance with key `k`. The runtime's instance refines such a run (PO1 of durable-proof.md for its commits), and by the lemma
all that the runtime does with key `k` is that run: `at_most 1` for each key holds of the key, whatever the names that callers use. It does not hold for a key of a pair that
was stored before (3.12, 9), which the notice names.

**What a caller learns** (Lemma S). The refusal is a function of the map alone. It comes after `allow`, has one constant text, and tells that some other name has the key, which 3.9 did not list. A caller who may send to both names could learn it from
`Conversation-Key` already; one whom `authenticate` lets in by one name alone learns that somebody used the other. (To hide it, the refusal would have to look like an answer of an instance, and be false.)

**What it costs** (Lemma W). One look in a map for each entry on a name without an instance. A refused entry adds nothing to it, so names made up by callers do not add up.

### 6.15 Lemma N (a start that does not name its callers)

Call an instance *marked* when its stored payload has `callers`. An id is recorded *under a sender* by a commit of an entry whose adapter gave the pair of 3.11, 6 (the entry's option `before`).

**Lemma N.** In every history of a store, whatever versions of the runtime ran it:
(1) if an instance is marked, some commit recorded an id under a sender on it;
(2) if a commit recorded an id under a sender on an instance, and every commit on it from then on is of a version with the member, the instance is marked, and stays so;
(3) a start without `authenticate` and without `unnamedCallers`, on a store with a marked instance at its fence, runs no step, answers nothing and hands nothing; and when the instance was marked at the first look, and one of those looks (three at most) reads to its end, it writes nothing to the store either;
(4) a start is refused with `runtime.callers_unnamed` only when an instance is marked and the host gives neither option.

*Proof.* (1) The member is written by one expression, in the commit: it is there when the payload read has it, or when the entry has the option `before`. By induction on the instance's commits, the first payload with it is of a commit with that option, which records the ids of
its input under their sender. A version before builds the payload from the members it knows and writes no other. No value of a request reaches the member: the option is there by the host's `authenticate`, not by the id's text.
(2) That expression, by induction: a payload read with the member gives one with it, whatever the kind of the commit. The first commit is the one that records the id.
(3) *At the first look* the start throws before its first write, the fence (a look that throws finds none, and is made again; when three throw, as on a store that is read only once it is fenced, none is found). *Else* the instance is marked at the fence. The restart reads every instance after it (SA3), and no commit of an earlier run is applied from there on (SA2g), so what it reads is what was there at the
fence, and it finds the member. It throws before its first notice of a pair, payment and publisher; the steps, the answers and the hand-offs all come after the start. (It has written the fence and its stop record.) What a callback of the host does meanwhile is refused: no entry is taken before the restart
has checked every instance. (4) The start throws that error at the two looks alone, each on an instance that has the member. ∎

**What it restores.** Let every start on a store be of a version with the member and without `unnamedCallers`. Then no run without `authenticate` serves a store on which an id is recorded under a sender, by (2) and (3). So an id
recorded so is looked for only under what `authenticate` gave, and with the host's promise that this is the same value for the same caller, a retry of a request on record is found (3.11, 6 to 8), or is Q10's finding.

**After a commit of 0.2 before this point.** Let one run the store in between. By (2) an instance on which it committed nothing is still marked, and (3) holds of it. One on which it committed lost the mark, and by (1) nothing is refused for it: if no other
is marked, a start without `authenticate` serves with nothing said at its start; a retry of an id under a sender on that instance is refused all the same (3.11, 7: the ids are on record in the payload, which that commit keeps), and the first one is told to the operator. The next id recorded under a sender marks it again. So going back and coming again never has a start refused that (4)
does not allow, and loses the refusal of the start for the instances written meanwhile, and no other. What that commit itself does with such an id is in 3.11, 8.

### 6.16 Lemma V (a payload that a version does not know)

A payload is *foreign* to a version when it has a member `needs` that is no list of names, or that has a name the version does not know. SA1 to SA4 are those of durable-proof.md 2.4.

**Lemma V.** Let a run of this version have the generation `g`.
(1) If an instance has a foreign payload when the start looks, and one of its looks (three at most) reads without an error up to a foreign payload or to its end, the start throws, and has written nothing to the store. If one has it when the restart reads it, the start throws, having run no step, answered nothing and handed nothing; it has written its fence and its stop record.
(2) No commit of the run is computed from a foreign payload, and none replaces one.
(3) No start is refused so on a store that only versions wrote whose names this one knows; so on none of 0.2.

*Proof.* (1) The look comes before the fence, the start's first write, and reads the payload of every instance until one is foreign; one that throws found nothing, and is made again, so what the start is refused by is one look. Three looks that throw (or a store that is read only once it is fenced), or one that misses what is written since, leave it to the restart, which tests the payload of each instance as it reads it, before its check, its
key, its publishers and any callback of the host; every step, answer and hand-off comes after the restart. (2) A start that goes on read no foreign payload after its fence. Every payload the run commits has no `needs`, or one with `inst.broker` alone, which the version knows: the commit builds it from the members it knows. So a
foreign payload that is there later was committed by another run, after this run's fence (SA3), so at a generation above `g` (SA2). From then on the store's generation is above `g`: every commit of this run answers `fenced` and changes nothing, and a check of what it reads is fenced (K6). A payload read without a
check, in an entry on another name, stops the run in the same way. (3) By the test itself: what is refused has a name that this version does not know, or no list. A version writes a list or nothing. ∎

With durable-proof.md 3.5, a unit whose hand-off had no answer is not settled, so a message for a refused instance stays with a sender that has a store; and by (1) and (2) what the instance owes stays in its records. So the first start of a version that knows the names finds the store as the last such version left it.

## 7. The closed loop: the ledger rows of item 9

| Item | Side | Monitor or reason |
|---|---|---|
| each request of an rr port gets exactly one reply, within `D` of model time | proven | Lemma A and the checker's soundness (PO12 (a)); with dates, for the requests the runtime takes (RR-H) |
| with dates, a request whose bound `t + D` is at or after the range's end `t_end` | refused, reported | RR-H (3.2): not taken, 500 `outside_date_range`, breach `outside_date_range` once per stretch |
| the adapter answers a request with its own reply, or with no reply when not taken | proven | Lemma C (PO12 (b)); records under SA1 (monitored by PO2) in the durable mode |
| network faults on an rr port are delays or absorbed copies | proven, given E3 and the horizon | Theorem F |
| E3 for the client (one id per request, kept on retries) | proven for the generated client (PO19), given one sender per request (OI-14); monitored for others where observable (an id with another content: A6) | |
| E1 for the client (it follows its contract) | proven for the generated client (PO19); monitored for others where observable (A6: a `protocol` rejection on an rr port); harmless where not (Lemma ET) | |
| FK: under `key fresh`, no key opens a second conversation (RR-K) | proven for the generated client, given distinct ids from `crypto.randomUUID`; for others **assumed**, and monitored while the key is remembered (A6 `key_reuse`: the opening refused, 409): for the instance's life without `retention`, and in a `per` component; with `retention`, while a request of the first conversation is on record or the state holds the key. After that a used key is taken with no report, and the properties that compare its two lives are not proved of that run (3.8) | open item OI-19 |
| a reply is taken when sent (RR-S) | proven given E1 | Lemma ET |
| D-FT-1 at the client (an unknown outcome is never taken as "not taken"; in the model the request is in flight, delivered, replied or refused by the gate, as the server left it) | proven for the generated client, for attempts that arrive while the server retains their id | PO19 (v); a later arrival is open item OI-11 |
| the reply records cover every retry | proven up to `E + σ` after the commit on rr ports, which have retention by age (OI-12 (b), decided 2026-12-21: durable-proof.md L9a, item 1's M4c), Q10's breach staying as its monitor; beyond it, undetectable without OI-11's expiry check: open item OI-11 | 3.7 |
| a reply's real time | `D` proven in model time; the lag monitored (A1); the service time monitored against `S` (A8) | PO12 (c), decision Q20 (b): breach `service_time` |
| a read is side-effect free and a function of the state | proven | PO13 (a): PO17's expression rules, R69 |
| a read is linearizable with respect to steps, on one node | proven in process; in the durable mode given RF and SA4 | PO13 (b) |
| a read of a proved program never fails | proven | the checks on a state (2.3) |
| a forbidden sender changes nothing | proven | PO14 |
| A-ID, the sender is who `authenticate` says | assumed, named | the identity provider and the host's token handling; outside the proof boundary |
| A9, a request whose bound passes the end of the range of dates | refused, reported | RR-H: breach `outside_date_range`, once per stretch (3.8) |
| A7, the sender is a value of the port's type | monitored | breach `sender_form`, request answered 500 without running |
| the client and the server share the contract | monitored for clients that send `Viz-Contract` (refused when not); assumed for others | section 2.5 |
| CORS | outside the model; proven to add no behavior | Lemma X |
| OpenAPI accepts exactly what the adapter accepts | proven | PO15 |
| an rr exchange's records survive a restart | proven, given SA1 and SA3 (monitored by PO2) | decision Q5 (b): rr ports only on `serveDurable`; `serveHttp` refuses them |
| the client's storage adapter returns what it stored; `fetch` reports a response only when one was received; `crypto.randomUUID` draws distinct ids | assumed, named | PO19's premises |
| every attempt of one request id authenticates as one sender (one sender per request) | assumed, named; partly monitored (a retry with another allowed sender meets another `h` at check 8: 409 `id_reuse`, unknown at the client, A6; one `allow` refuses gets 403 with no report) | PO19's premise (4.3); open item OI-14 |
| on an unkeyed rr port, one client sends on the instance's conversation (one owner) | assumed, named; partly monitored (A6 reports a request of another client from a state the conversation has left) | PO19's premise (4.3); open item OI-10 |
| the application code above the client | outside, and needs nothing | PO19 holds for every call sequence |

Every verdict of a program with an rr port, a read or a sender type carries these rows in its assumption ledger
(item 10's ledger), each monitored row with the breach that reports it.

## 8. Composition with item 1 and the HTTP adapters

### 8.1 `Idempotency-Key` and `Message-Id`

On an rr port the request id is `Idempotency-Key`, required; `Message-Id`, when present, equals it. The record is
bound to the request's content hash, so F5 of roadmap-1.0.md (a replay that does not compare the request) and D-E2E-3
are met for rr ports by construction, and a mismatch is refused and reported (A6). D-E2E-5 (a request without an id
on a `dedup` port) is met by the requirement. On the other ports nothing changes.

### 8.2 Retries

A retry is the same request with the same id (D-FT-2). The client honors `Retry-After` (503) and `retry_in` (202),
and otherwise backs off; the server never needs the retries to be bounded (Theorem F), but the client bounds them
by the application's patience (give up: `unknown`), and D-OPS-2 (a process-wide retry budget) applies to it later.
A deferral (refusal-policy.md, `wait`) is a 503 and is retried with the same id, as a VIZ sender does (refusal-policy
Q11).

### 8.3 D-FT-1, unknown outcomes

At the client: every ending that is not a definite answer (a refusal before the record on a retry included, 3.6) is
unknown and leaves the request as the server left it in the image of every prefix that ends while it is unknown: in
flight, delivered with its reply not yet sent, delivered and replied (the server took it and committed its reply, every
answer carrying the reply lost, so the peer took the reply at its send, RR-S, while the client holds the outcome as
unknown), or refused by the gate (the answer lost); never taken by the client as "not taken", until a later definite answer (after `resolve()` or a resume) decides it (PO19 (v), for
attempts that arrive while the server retains their id: OI-11). At the server: an rr reply is never settled `lost` (RR-S
settles it taken at its commit), so the transport's report of a loss, which D-FT-1 restricts, never concerns an rr
reply. A crash between the reply's commit and the HTTP answer, a reset, a proxy's 5xx and a response the browser hides
are all unknown at the client and resolved by the retry while the server retains `r` (3.7; on an rr port at least
until `E + σ` after its commit, OI-12 (b) and durable-proof.md L9a; after that the outcome stays unknown: OI-11).

### 8.4 The durable runtime

Section 3.7. What item 9 needs of item 1: the response index keyed by message id (Q8, built), the horizon (Q10),
fencing (R3, R4) and R6's tombstones, which close W-ext for the generated client as for every HTTP client outside VIZ
(3.7; built), and the deterministic finding ids and occurrence identities of
M4b-2 (A6's identity uses them), and M4c: retention by age, which M3 turns on for every rr port (OI-12 (b)), and the
fencing headers taken only from authenticated VIZ peers (OI-13 (a), durable-op6.md section 11). Item 9's durable
part therefore follows M4b-2 and M4c (section 12). The reply's commit is a
commit like any other: the crash points of durable-proof.md 3.8 are unchanged, and G1 gains the conformance traces of
the rr examples.

### 8.5 The refusal policy

Refusals on an rr port follow refusal-policy.md, with RR-R: `reject` is a 409 and returns the peer; `wait` is a 503,
a delay; `park` is a 202 `parked`, distinct from `pending` by its `outcome`, with the event `p~Parked` and RR-R. A
parked request gets no reply: PO12 (a) speaks of requests the component receives, and a parked one is not received.

### 8.6 A VIZ component as the client of an rr port

A component may `require` an rr contract (RR5). Its runtime sends the request as today and takes the reply from the
HTTP answer of that request, not from a later POST: the reply is correlated by the request id, which acts as the
exchange id of `key exchange`. So the key-reuse hazard of docs/limitations.md does not arise for rr contracts, without
`key exchange`. The model of a `requires` rr port is the free provider of the contract with RR-S from the other side
(the component takes the reply when the provider sends it). This part is small and is in M3; it also gives 0.4's N8 a
synchronous link to compose.

## 9. Repository and packaging

As the design's "Repository" says: everything whose behavior a proof of item 9 covers lives in VIZlang/viz:
- `packages/vizlang`: the language, the checker, the generator (`--target client` writes data and types), the runtime,
  both adapters, `viz openapi`, the codes;
- `packages/vizlang-client` (decision Q15): the client library, with no dependency, published on its own, versioned
  with `vizlang` in lockstep (a client module records the version that generated it, and the library refuses another,
  as `runtime.module_version` does), and tested in the same CI (PO19's gate, and the end-to-end gate against
  `serveDurable`).

Outside, in a separate repository: starter templates, example frontend applications, integrations with identity
providers (the `authenticate` side of A-ID) and databases. They use the published packages and carry no proof.

## 10. Fit with 0.3, 0.4 and 1.0

- **0.3, the symbolic backend.** RR-S, RR-R and the senders are changes of the transition relation that an encoding
  states directly (a reply moves two protocol states at once; a sender is one more chosen field); reads are
  self-loops that the encoding omits when no property names them; Lemma A is an invariant IC3 can be given. The
  checks on a state for reads are `Inv ⇒ ¬Bad` with `Bad` "a read fails" (D-INT-1's form).
- **0.4.** N6 asks the transport for "correlation and copy recognition, as PO12": Lemma C is that statement for HTTP,
  and the binary transport reuses it. N8's `system` can link a client component to an rr port (8.6), which is where a
  frontend's own logic becomes checkable (OI-2). N9's adapters follow PO15's form (one table, two interpreters).
- **1.0.** D-REP-6 (read levels; PO13 is the linearizable level on one node), D-INT-8 (no collection returned by a
  read), D-E2E-3, D-E2E-4, D-E2E-5 (8.1), D-OPS-1 (the answer table of 3.6 is the retry classes for these ports),
  D-OPS-4 (checks 1 to 3), D-OPS-7 (PO12 (c)), D-PRV-7 (the description can list personal fields when D-PRV lands),
  D-EVO (the contract hash of 2.5 is the identity a later compatibility check, D-EVO-3, refines into "compatible"
  instead of "equal").
- **ports.md's constraints.** The client library reads tables, not JavaScript semantics: a client in another
  language implements the same tables and the same answer table, and PO19's gate is data (wire traces against the
  model's peer).

## 11. Gates and mutations

| Gate | What | For |
|---|---|---|
| G9-1 | the type rules RR1 to RR5, RD1 to RD3, SN1 to SN3 (each code raised by a program); the generated property on every rr example, with components that do not answer, answer twice, answer late, answer from a timer past `D`; the checks on a state for reads (a read that fails only on distinct opaque arguments included); read events in properties; senders in rule 1; on random programs, the verdicts and the reachable discrete states of the checker and of the reference explorer; both take their steps from one step function, so every action the reference is offered and every step it takes is held against rule 1, RR-S, RR-R, SN2 and SN3 written a second time (`frontend-rules.ts`; the table of what it holds is 11.1) | PO12 (a), PO13 checks, PO14 model |
| G9-2 | conformance over HTTP on every rr example with `serveDurable` (and `serveHttp`'s refusal of each, Q5): lost requests, lost responses, requests delivered twice, retries before and after the reply, responses held past `hold`, a step or an answer delayed past `S` (the breach `service_time` reported once, A8), crashes at every crash point between the request and the answer; a dated rr example whose reply waits on a timer and comes at `D`, with requests whose bound `t + D` is 1 ms before the range's end `t_end`, at `t_end` and after it (RR-H: the first taken and answered with its reply before `t_end`; the others 500 `outside_date_range`, nothing recorded, the breach reported once, a retry of the first answered from its record after `t_end`); a request with a date window rejected at its first attempt because its window has not opened yet (409 `rejected` `window`), then a retry with the same id after the window has opened, and another at `t_end` or after it: each answered 409 `rejected` `window` from `ref` with `Idempotent-Replayed: true`, nothing run and the instance's state unchanged (a new id with the same content, after the window has opened, is taken); on an aged rr port, OI-11 (b)'s expiry check with a host clock that goes back: a mark of 50, `E` = 10, an unseen request with `t0` = 50 refused at a reading of 100, then the host clock set back to 50: the same request refused again in the run, and again after a crash and a restart (the refusal's reading stored by its observation commit before the answer); after a restart that raises `E` to 60, the same request taken at the reading 100 as a first delivery (it was never taken or recorded: a delay in the model), its reply the model's; every answer compared with the model's reply for that request | PO12 (a) with dates (RR-H), PO12 (b), Theorem F |
| G9-3 | reads interleaved with steps, with host callbacks reading during a step (refused), durable reads with a fenced run (refused) and a pause before the answer; the instance's state, payload and store bytes compared before and after each read (`serveHttp`: `test/frontend-http.ts`, M3-1; the durable runtime: the gate `stored` of `test/frontend-runtime.ts`, and `test/zones-runtime.ts` for an instance of other rules; `serveDurable`: `test/frontend-durable.ts`, M3-2) | PO13 |
| G9-4 | every forbidden sender at every message and read; a retry of an allowed request by a forbidden sender; a sender outside `T` (A7); the store read log empty for every refused request (`serveHttp`: the same; the durable runtime: the gate `stored`; `serveDurable`: `test/frontend-durable.ts`, with a unit and a VIZ peer, retries of ids recorded before the host gave `authenticate`, and ids used again) | PO14, Lemma S |
| G9-5 | the adapter's checks and an independent JSON Schema 2020-12 evaluator (written in the test, for the subset `viz openapi` prints) on every message and read of the examples, at every boundary value, with each field and header mutated (a wrong `Viz-Contract` included: refused by check 4 and by the `const`), with I-JSON violations and oversized bodies; the date patterns exhaustively (Lemma O3); an `ordered` field in both forms (Lemma O2): the numbers `12.5`, `0`, `-0`, `1e-400`, `0.10000000000000001`, `±(L - 1)` written as integers, `±L` and `±1e400` (refused by both sides), an integer beyond 2^53 written as a number (taken by both sides when it is not rounded, `9007199254740994` and `1e21`, and refused by both when it is, `9007199254740993`: OI-29), the strings `"12.5"`, `"-0.0"`, `"18446744073709551617"`, and the strings δ refuses (`"01"`, `"1."`, `".5"`, `"+1"`, `"1e3"`, `" 1"`, `"1\n"`, `"-"`), each against `Runtime.message`'s `ordOf` and the printed fragment; `time` and timeline fields at negative values (a counter reading `-10` with `-9` in `H[1..1]`, taken; `-10` and `-8`, accepted by checks 1, 3 and 4 and by the schema, then 409 at the window; a negative instant, 409 at its window) and at `±(2^53 - 1)` (accepted) and `±2^53` (refused by both sides); raw number tokens sent as request text, the evaluator given `JSON.parse`'s value of the same text (rule N, Lemma O2): for `int[0..1]` the tokens `1.00000000000000001`, `0.99999999999999999`, `1e-400`, `-1e-400` (taken by both sides as 1, 1, 0, `-0`) and `-0.00000000000000001`, `1.0000000000000002` (refused by both), for a `time` or timeline field `9007199254740991.4` (taken) and `9007199254740991.5` (2^53: refused), for an `ordered` field `9007199254740991.5` (refused by the rule `exact-numbers` on both sides); the printed description carries `x-viz-numbers` | PO15 |
| G9-6 | the client library against a scripted server that answers every class of 3.6 at every attempt, and fails, at a bound (every sequence of at most `n` answers per conversation, `n = 6`, two conversations), with crashes of the client at every point (between an outcome's write and the application's acknowledgement included: the outcome given again after the restart), the application's calls at every point (a `request` on a conversation whose stored outcome is not yet given included: refused, `client.outcome_pending`), both storage adapters (the memory adapter on keyed ports, 4.3), the sequences in which a 202 precedes the reply (held, or a 200 `replayed`), and refusals before the record (401, 403, 409 `contract_mismatch`) on a first attempt and on a retry after a lost answer of a taken request, and a retry after a lost answer whose `auth` authenticates as another sender (409 `id_reuse` or 403: kept unknown, never "not taken"), a 500 `outside_date_range` (RR-H) on a first attempt and on a retry after a lost answer of an attempt RR-H refused, each followed by a request with a shorter bound on the same conversation, and a retry after a lost answer of a taken request answered 200 `replayed` from its record (check 8, before RR-H), every attempt of a request lost before the server and the application giving up (its send in flight in the image, `x = unknown`), and a first attempt lost before the server followed by a retry refused by RR-H, with that answer taken (no action in the image, case NS2 of 6.9, and the next request on the conversation a transition of the peer) and with that answer lost and the application giving up (its send in flight in the image), every attempt of a request lost before the server and the application giving up, then a retry sent by a resume after a restart (4.3) and, separately, by `resolve()` (4.2), refused by RR-H with that answer taken (no action in the image of the whole execution, case NS2 of 6.9, while the image of every prefix that ends during the give-up has its send in flight; the next request on the conversation a transition of the peer) and answered 200 `received` with its reply taken (its send, delivery and reply in the image, J2a throughout), a request taken and answered with its reply committed (200 `received`), that answer and the answer of every retry (200 `replayed`) lost, then the application giving up (its send, delivery and reply in the image of every prefix from the reply's step on, the peer past the reply by RR-S, while the client holds `x = unknown` with the `s` before the send and sends nothing more on the conversation; case (c) of PO19 (v)), the same after a 202 whose later answers are lost (case (b), then (c) once the reply is sent), and a request refused by the gate (409 `rejected` `late`) with that answer and every retry's answer lost, then the application giving up (case (d)), each also followed by `resolve()` whose answer is taken (the reply, or the refusal, given then, and the next request a transition of the peer); its wire trace mapped by `ι` and replayed against the model's free peer through `viz run`'s step function, for the whole execution and for every prefix of it (each image built with hindsight over its own prefix), and, in the image of every prefix, every request whose outcome the client holds as unknown at the prefix's end checked to have its send in the image, in flight, delivered with its reply not yet sent, delivered and replied, or refused by the gate, with the client's `s` the state before the send and no new request on the conversation (PO19 (v), cases (a) to (d)); then end to end, the library against `serveDurable` with G9-2's faults | PO19 |
| G9-7 | every preflight and every refused `Origin` leaves the runtime's entry log and the store unchanged; every status of 3.6 carries the CORS headers for an allowed `Origin` (`serveHttp`: the same; `serveDurable`: `test/frontend-durable.ts`, with a fencing header beside an `Origin`) | Lemma X, OI-13 (b) |
| G9-8 | every input a peer may write, crossed (3.8: names, a reply's, a read's and unknown ones; values, senders, ids and keys, right, wrong and missing; with and without senders, a key and dates; at first contact, answered, waiting, the id again, and the end of the range), against the answer and the traces that the order of the checks gives; scripted deviating clients (a request in a pending state, an id reused with another content, a retry of an id with another sender): each breach reported once, also across retries and (M3) a restart; under `key fresh`, a key reused after its conversation closed, on a keyed port and in a `per` component, with and without `retention`, and once it is forgotten | A6 |
| regression | the corpus at 0 differences: no program of the corpus uses the new forms, and the new rules apply to rr ports only | O5 |

Mutations, each of which must fail a gate: RR2 or RR3 not enforced (G9-1); the generated property not generated, or
without `for each` on a keyed port (G9-1); RR-S removed (the reply queued: G9-2 sees replies in flight and capacity
held); RR-R removed (G9-6: the client's restored state is no state of the model); a reply correlated by conversation key
instead of request id (G9-2, with a key used again); `pend` not moved to `rep` in the reply's commit (G9-2's crash
points); a retry while pending answered 202 at once instead of held, then never answered with the reply (G9-2); the
content hash not compared (G9-8); check 8 not answering from `ref` (a retry of a refused request passed to `receive`:
G9-2, the retry after the window has opened is taken, a second transition of a request after its refusal); a read
whose expression calls an external accepted (G9-1), a read's opaque parameters checked with one new value shared by
all (G9-1), a read served during a step (G9-3), a durable read without the fence (G9-3); the sender check after check 7 (G9-4: a store read for a refused
request) or after the protocol gate; the schema's `minimum` off by one, a required field dropped, `additionalProperties`
allowed, `Conversation-Key` optional on a port keyed by the message or required on one keyed by the instance, the `ordered` fragment string-only (`12.5` as a number taken by the adapter, refused by the schema) or number-only (`"12.5"`), δ unanchored (`"x1"`), or the bound `L` inclusive or dropped (`1e400`), the `time` or timeline fragment with `minimum: 0` (`-9` in `H[1..1]` at a reading of `-10` taken by the adapter, refused by the schema), the evaluator reading number tokens as exact decimals instead of rule N (`1.00000000000000001` for `int[0..1]` taken by the adapter, refused by the evaluator), or the rule `exact-numbers` dropped, or asked of the size alone (`0.10000000000000001` in an `ordered` field taken) (G9-5); the client giving a new id to a retry, taking a 5xx or a hidden response as
not taken, taking a refusal before the record on a retry as not taken, the image mapping a reply after a 202 to no
action, the image mapping a request RR-H refused, its answer taken (case NS2 of 6.9), to a send left in flight (the next request on the conversation is no
transition of the model's peer), the check of (v) accepting only a send in flight or delivered with its reply pending (it fails on case (c), the lost answer of a taken and replied request followed by a give-up, which the image has replied), the client treating an unknown outcome whose request the server took and replied to as known (moving `s` past the reply, or admitting a new `request` on the conversation, before a definite answer), the image omitting the send of a request with no attempt taken or refused by the gate outside cases NS1 and NS2 of 6.9 (every attempt lost before the server, or an RR-H answer lost, then the application giving up: an unknown outcome with no send in the image, against (v)), the image fixing a request's case at its give-up (a request given up on mapped to a send in flight whatever its later answer: after an RR-H answer taken by `resolve()` or by a resume, the next request on the conversation is no transition of the model's peer), sending on a conversation that is `unknown`, taking a reply twice, an outcome dropped from the entry before the
application acknowledged it, a `request` admitted while an outcome is stored and not yet given to the application,
skipping the local protocol check, or sending
before the storage adapter returned (G9-6); A8 not reported, or its budget measured from the step instead of the arrival
(G9-2); an expiry refusal's reading not raising the port's floor, or answered before the observation commit that
stores it (G9-2: the refused request taken at the host's reading of 50, in the run or after the restart);
RR-H removed, or its test `t + D < t_end` weakened to `t + D ≤ t_end` (G9-2: the request at `t + D = t_end`
is taken, its reply's step falls at `t_end` and is refused, and the request gets 202 and never its reply); a preflight
that creates the instance, a 500 without CORS headers (G9-7); A6 not reported, or reported at every retry (G9-8).

### 11.1 What the second writing of the rules holds (G9-1)

The checker and the reference take their steps from one step function (`src/run/step.ts`), so a rule that is wrong
there is wrong in both, and their verdicts agree. The case that matters most is a proof of a property that does not
hold, such as `cli?Ask from A precedes cli!Yes` judged without its sender. So `test/differential/frontend-rules.ts`
states the rules again, from the text of the program and this document, and holds the reference to them: each list of
actions it is offered, and each action it tries. **A rule is held on the step, not at the end of a path:** from the
state before and the action, the second writing computes what the step must be, and compares:

- **what is possible**: the actions offered are, one by one, the ones the state has (the requests and reads of the client,
  the oldest message of each queue, each fault left on each message, each armed timer, the messages of a backend), and
  each of them can be taken, but for a timer before its deadline;
- **the events**: a read gives the event of the read asked for, with its arguments and its sender; a delivery gives the
  event of the message taken, with its values, its sender and its key, or `~Refused`, or none; every other event of the
  port is a reply; and a read's value is the one that the component's read gave, evaluated once, on that state;
- **the handler**: the one of the message or of the timer runs, once, with the values of the message, the key and the
  variables of the state, and the step is what it returned: its sends in their order, its variables and its timers. A
  message with no handler, and a handler that fails, is the violation it is. The reference records its interpreter's
  runs for this, a copy of what each was given and gave (`recorded`, `regions.ts`);
- **whether a request is refused**: a copy with a record is answered from it, a request outside its window is rejected, and
  an opening with `max` conversations open is refused, each when it is due and never otherwise; and an instant is chosen
  in the whole window of its field;
- **the sends**: one that the contract has in the component's state is taken, and one that it does not have, or that finds
  the queue of a backend full, is the violation, and the step ends there;
- **the conversations**, of the request port and of the backend's: each side is where the contract's transitions take it,
  each message is in flight as it was sent, and a request has an identity of its own and, once taken or refused, a record
  while a copy of it may arrive;
- **the keys watched**: a `for each` property is asked to watch each key that the client's request brings, once, and
  watches the one chosen;
- **the monitors**: all that each property keeps, the one that each request clause makes included, and each goal; an
  instant that a property starts to measure from is the instant of the step;
- **the rest of the state**: each field of the state is either computed by a rule above or listed with the kinds of step
  that may change it, and in every other step it is as it was. A read, a refusal, a copy answered from its record, a
  request sent and a fault change neither the component's variables nor its timers. A field that is not listed is an
  error, so a new one cannot be missed.

And in each state it computes, from the state and the contract: whether a read has no value, whether an answer is owed for
ever (obligation) and whether nothing but a fault can happen while a reply is owed (deadlock); how long time may pass
before each armed timer must fire (F5); and which answers are owed beyond the bound of a `respond … within` or of a
clause. The step function must say the same. The first state is computed too, so every monitor, conversation, record,
timer and fault left is right in every state the search reaches, by induction, whatever the verdict is. What a handler
computes from what it is given, and a read, are the interpreter's, and are not held here (OI-16). A program with a form
that the second writing does not have (an external, a date, a timeline, a collection, `new`, a timer at a stored instant)
is refused, not read in part.

**The state after a step that is a violation is held too**, since a counterexample shows it: every monitor, goal, side,
message, record, variable and timer of it is what the design gives at the event where the step ends. When a property is
broken, every other one is judged at that event too, and no later send is made. A send that finds its queue full has
moved the component's side (docs/spec.md, rule 5.4), and its message is in no queue. What comes after the last event has
not happened: the peer of a request refused is not back in its state, no record is left, no conversation is forgotten,
and a message whose own event breaks a property has no handler run.

**Every field of a result is held, there or not**: a violation names a property when a property is broken and only then,
and the send that failed when a send failed and only then; an error of the program has the text, the place, the code and
the values of its text that the interpreter's error has, and that of a read the name and the arguments before them; and
a field that no kind of result has, or no event has, is an error. The same is held of what is said of a state alone (a
read, an obligation, a deadlock). A read that a step takes has a value, since it had one in the state. The words that
`step.ts` adds for an amount beyond its bound are not held (OI-16).

**A fault on the way to a backend** (`loss` and `dup` on a `requires` port, and `idempotent`) is read too: each message
of both queues may be lost, and copied unless it is a copy; the first copy gives the message an identity; the first copy
of a message that is lost is the message now; the runtime discards a copy of an answer (rule 3); and the provider
discards a copy of an `idempotent` message, and takes or ignores any other (rule 2).

**What the claim rests on: the sweep.** `test/differential/sweep-rules.ts` makes every mutant of `src/run/step.ts` that
a fixed set of operators gives (a statement left out; a condition, or a part of one, always or never so; a comparison
that takes or loses its equal case; + for -; a number one more or one less, that of a loop's header too; a result, an
outcome or a violation that is another of its kind; a result with a field less, or with one of another kind of
result, or with no events; an error with another code, place, read or arguments; an event with a field that no event
has), and runs the reference under the rules, on the programs written by hand and the first 95 random ones, with each
mutant that some program reaches. A mutant must be caught, by a rule, by a crash or by a step that does not end, or be in `sweep-accepted.ts` with a
proof that it changes nothing for any program the rules read, or with what is not held (OI-16). The run fails otherwise;
when a mutant of that list is caught, or no program reaches it; when one with a proof has another search on some program
(where the proof is that only names differ, the two are compared with their identities and opaque values numbered as
they come); when no random program has a fault on the way to a backend; when no mutant is run; and when the numbers of
the next sentence are not its own. As of this version it makes 4309 mutants, and 1942 are in a place that a program
reaches: all are caught but 89 that have a proof and 145 that are not held. (57 of these are in the rules of a broker, which no program
of it has: `sweep-broker.ts` runs them, docs/design/f9-redelivery-proof.md, section 8.) (The numbers are those of the source. What was run for this version is the part that it changed, rule 12 of the broker: of the 61 mutants of the lines changed 11 were run here and 59 by `sweep-broker.ts`, and no program reaches one (`withAck`, the test of the port). The other mutants were not run again since that change:
both sweeps are to be run whole before the pull request.) The others are in a place that no program of
it reaches (`--unreached` lists them): forms that the rules do not read or no program has (OI-16), tests of an action
that no search asks for, what an earlier check stops first, and conditions that have one value in all of these programs.
A mutant that asks ten times what the source asks on the same program is stopped there, and that is no verdict. *One step does not end* is one: a call of
the step function (with the calls that make the same action of the same state again, because it asked for a choice) that asks more than a hundred times the most that one asks in the source on any of these programs, or takes a hundred times as many calls.
Seven mutants are caught by that alone. Each is a loop that comes back to where it was (`freshId`, `checkReads`: the counter stands still, or every name is taken; `next`, and the catch of `NeedWatch` in `step`: the same choice is asked for again), or has no last value (`everyValue`).

**So 11.1 claims the rules above for the mutants of those operators on those programs, and nothing of the places not
reached.** It is not in `npm test`; run it when `step.ts` or the rules change, in two processes, about fifteen minutes:

```
npx tsx packages/vizlang/test/differential/sweep-rules.ts --part 1/2
npx tsx packages/vizlang/test/differential/sweep-rules.ts --part 2/2
```

The sweep makes no mutant of these functions of `step.ts`, which copy a state or freeze it, and decide nothing of a step.
`test/clone.ts` and `test/share.ts` compare them with a plain copy of the whole state, and the rules hold that no step
changes the state it is given:

| Function | Why it has no mutant |
|---|---|
| `copyJson` | the copy of any part of a state; `test/clone.ts` holds that it is what JSON gives |
| `queue`, `queues`, `conv`, `prims`, `monitors` | the copy of one field of a state: a new array, with its messages shared |
| `share` | the copy of a state, field by field with those above |
| `convAny`, `shareAny` | the same copies key by key, for a conversation or a state with an optional part or a key of a checker |
| `keysAre` | whether a state or a conversation has the plain keys only, so that its copy is one literal; `test/share.ts` copies one with each other key |
| `zeroed` | the copy of a message's values, with 0 for -0, which no program of the sweep makes (OI-16) |
| `shareHooks`, `deepFreeze`, `freezeLeaves`, `sameCopy` | the check of the copies itself: they freeze what is shared, and compare the copy by a literal with the one key by key, only in a test |

`newTexts`, with the comparisons of values it uses, and `apart` are not of them: they pick the messages that may be taken out of
order, so their mutants are made. No program of the sweep has such a port, so they are counted as not reached (OI-16);
`test/share.ts` compares its list with the plain one, on random queues.

A check that the sweep cannot need, because the states before were held to the others, is the next one.

**A request that arrives is never one the component's state does not take**, so the table has no row for that rejection:
*on a request port, with a client that follows the contract, a delivered request without a record is in the transitions
of the component's state.* Take the first request `r` of a conversation for which this fails, sent from the peer's state
`x`. A state with a request in it owes no reply (RR2), and a request leads to a state that owes one (RR3), from which the
client sends nothing. So since its last request the peer went back to a state with requests, which only a reply (RR-S)
or a refusal (RR-R) does, and each leaves both sides in one state; or there was none, and both are in the initial state;
or the last one opened the conversation of a key, or of a `per` component, and was lost before the component entered it:
once nothing of it is in flight the conversation is forgotten, no copy of it can arrive, and both
sides are in the initial state again. So at the send the component is in `x` too, which takes `r`. Until `r` is taken or refused, the component's side does not
move: a reply needs a state that owes one, and no other request arrives, for the peer sends none, and a copy of an
earlier one has a record, which answers it. A copy of `r` that arrives first, when `r` was lost, finds `x` as well; one
that arrives after `r` was taken or refused has a record, kept while a copy may arrive. A conversation that ends leaves
both sides in the initial state, and its next request is new. ∎ The second writing takes a delivery that contradicts
this as an error.

The table is each row below by each kind of port: **plain**, **plain beside a keyed port** (a service with an exchange
backend or another keyed port: the step function keeps a store of conversations, and the plain port outside it),
**keyed**, and **per** (the port of a `per` component).

| Row | A program reaches the cell when |
|---|---|
| rule 1: a first request; a next request | the client is offered the request that its state has, with every value it may give it, in a conversation with no request yet; after one |
| RR-S: a reply | a step sends a reply, and none is in flight after it |
| RR-R: outside the window; beyond `max` (keyed ports only) | a request is refused, and the peer returns to its state |
| RR-R: once a loss is spent | the same in a state with no loss left: **a loss excuses a peer that is ahead only when a step lost that very request**, and only until the next one is taken |
| RR-R: a copy of a refused request | the refused request has a copy in flight, whose record answers it |
| a lost request | the peer is ahead with nothing in flight, because its request was lost |
| RR-K: a used key opens nothing (keyed and `per`) | under `key fresh`, a key whose conversation closed is in the state, and no opening with it is offered |
| RR-K: a used key is forgotten (keyed ports only) | a step takes the last place that held a used key's value out of the state (Lemma K) |
| SN2: a request; a read; an identity asks; an identity reads | the action is offered by each sender that `allow` lists and by no other; by each opaque identity that the reference has |
| a key to watch (keyed ports only) | a `for each` property may start to watch the key of a request |
| a deadline passed: a property; a clause | an answer is owed beyond the bound of a `respond … within`; of a request clause |
| SN3: identities compared | an event is judged differently by two opaque senders |
| SN3, each form that reads a sender, twice: another sender; the sender | the step's judgment would be another one if the sender were not read; if it matched no event |

The forms: `never`, `at_most`, `at_most … within`, `precedes`, `precedes each`, `precedes each … within`, the last two
with the sender bound in both events, `first … precedes each` with a value and with the sender bound, `after … never`,
`respond`, `respond … within`, `per …: at_most`, `after … until …: never`, `after … for …: never`, `always`,
`only if`, and `reach`. That is 213 cells. Two more, on a keyed port and in a `per` component, are for a used key whose
conversation's last request has a copy in flight, which the programs written by hand reach.

The faults on a backend's port have a table of their own, each row by **a plain backend** and **an exchange**, 18 cells
that the programs written by hand reach: a call lost; an answer lost; a call copied; an answer copied; a copy of a lost
message that is the message; a copy that the runtime discards (rule 3); a copy that the provider takes; one that it
ignores (rule 2); a copy of an `idempotent` call that it discards (rule 2). Every run has these programs, and fails when
one is empty. One random program of three with a backend has such faults too, and calls the backend where its form lets
it: a run of 150 random ones fails when none reaches one of the 8 cells of an exchange with no `idempotent` message.

**The run fails on an empty cell.** `generate-frontend.ts` makes four programs of five for one form on one kind of
port, each in turn, and one of ten for the refusals; `run-timed.ts --frontend` counts the programs that reach each
cell and fails when a cell has fewer than one program for each 150 (`npm test` runs 150; a run of fewer holds no
table, and says so). A program too large for the
budget of the two searches is compared by neither, but the rules are held on a part of each of its levels, to a depth
of 14 steps: the reference keeps every opaque name it ever gave, and two conversations of a keyed port with opaque
senders pass the budget before they compare their senders. The same is done, to a depth of 8, after a violation that
comes at once, where both searches stop. A property that the second writing cannot read, or that does not begin its
line, is an error, never skipped.

Before the random programs come those written by hand (`PROGRAMS` in `generate-frontend.ts`), for the rules that no
random program needs: a full queue, a message with no handler, an answer owed for ever, a deadlock, a handler that
fails, a backend that answers twice or opens the exchange, copies of copies, and the forms of property that bind values.
Each has its verdict beside it, which the checker must give, and the reference too. Three, with values of an opaque key,
pass every budget the reference may have here: they say so (`alone`), the run prints their number and fails on a fourth,
and the rules are held on them as on the others.
`test/frontend.ts` breaks each rule and each form in a copy of the step function, and the rules must see it.

What the table does not have, each with what would close it, is OI-16.

## 12. Milestones

| | Milestone | Needs | Size |
|---|---|---|---|
| M0 | This document reviewed; decisions Q1 to Q21 taken | — | — |
| M1 | The language and the checker: request clauses, reads, `from` and `allow`, the codes, the JSON form; RR-S, RR-R, senders in rule 1, read actions and read events, the checks on a state for reads; `for each` with timed `respond` if absent (OI-9); `serve within S` on rr ports (Q20); `viz check --json`'s additions; G9-1. **Built**, but for two parts that have no place yet: the ledger rows of 2.6 (item 10's ledger is not built) and the clauses in O4's JSON form of a program (not built either). As built: a sender is the last value of its message or read; `redeliver` and `dead_letter` on an rr port are refused; an rr contract on a `requires` port keeps the ordinary rules until M3's 8.6; RD1 refuses the comparisons of two instants or timeline values, and RD2 the types with a window (2.3); Lemma ET's relation is checked over the states of a bounded number of actions, and on every step of the random programs; G9-1 is `test/frontend.ts` and `run-timed.ts --frontend` | M0 | about 900 lines and tests |
| M2 | The runtime in process: `pend` and `rep`, check 8, RR-H, reads (R69 in the validator), the sender check, A6 and A7 through `onBreach`; G9-3, G9-4, G9-8 in process. **Built** (3.8); the gates are `test/frontend-runtime.ts` and the conformance runs in process | M1 | about 500 lines and tests |
| M3 | In six pull requests (3.9). Both HTTP adapters: GET reads, `authenticate`, the order of 3.4, CORS, `Viz-Contract`; the durable mode with the rr exchange (hold, 200, 202; records in the payload, the response index for rr, RF), and `serveHttp`'s refusal of rr ports (Q5); the service-time monitor (Q20); 8.6, a VIZ component as an rr client; retention by age turned on for every rr port (`aged`, OI-12 (b)), together with the expiry check of OI-11 (b): `aged` is internal to the durable runtime until then (no host can set it), and M3 sets it only with the check, so a late copy on an aged port is refused, never run; G9-2, G9-7 | M2; item 1's M4b-2 and M4c for the durable part | about 700 lines and tests |
| M4 | `viz openapi`: the shape table, the adapter's checks 1, 3 and 4 rewritten to interpret it, the printer, the date patterns, `x-viz-rules`, `x-viz-numbers` and `x-viz-answers`; G9-5. **Built** (6.8.1); the gate is `test/openapi.ts` | M3 | about 600 lines and tests |
| M5 | `packages/vizlang-client` and `viz gen --target client`; G9-6; the spec, the guide and docs/limitations.md updated (the key-reuse entry gains the rr route) | M3, M4 | about 600 lines and tests |

M1 to M3 are on the critical path of item 9; M4 and M5 can run in parallel once M3's wire is fixed.

## 13. Open items (to be closed), with proposed solutions

Each is a gap between what a frontend may want and what item 9 proves; none is accepted as permanent.

- **OI-1, server push to a client.** A component cannot start a message to a browser (RR4), and a reply that comes
  after `hold` is fetched by asking again. Proposed: (a) a push port, its messages carried as Server-Sent Events with
  ids, the client library acting as a receiver that ignores ids it took (EA4), its model the ordinary `provides`
  port with the library proved as for PO19; (b) polling with reads (available with item 9); (c) 0.4's transport.
  Recommendation: (b) now, (a) as an item of 0.3 or 0.4 with its own proof.
- **OI-2, a frontend's logic checked with the server.** Proposed: a client component in an N8 `system`, linked to the
  rr port (8.6), run in the browser on the client library, whose API mirrors the runtime's `requires` interface so a
  generated component can run on it. Target 0.4, with N8.
- **OI-3, reads that return collections.** Proposed: a read returns a list in the canonical order of its keys (enum
  by declaration, integers ascending, opaque values by the bytes of their wire form), with a lemma that the order is a
  function of the set, and RD2 relaxed. After 0.2.
- **OI-4, the server's service time.** Closed by decision Q20 (b): every rr port has a service budget `S` (declared
  `serve within S`, or the adapter's configured default), monitored as the breach `service_time` (A8) like the lag,
  built with M1 (the declaration) and M3 (the monitor); the measured distribution stays reported.
- **OI-5, response descriptions.** PO15 proves requests; responses are gated. Proposed: PO15' by the same one-table
  construction for every status of 3.6. (An `ordered` integer beyond 2^53 is written as its string since OI-29.)
- **OI-6, exactly once across a restart of the in-process adapter.** Closed by decision Q5 (b): an rr port is served
  by `serveDurable` only, and `serveHttp` refuses it, so no rr reply record is ever in memory only.
- **OI-7, overload.** A public endpoint needs rate limits (D-OPS-2, D-OPS-4). Proposed: a rate refusal as a cause of
  the refusal policy (`capacity`, a 503 with `Retry-After`), which is a delay in the model.
- **OI-8, cookies.** If `authenticate` reads a cookie, check 2 protects browsers that send `Origin`; proposed: the
  generated client uses a bearer token from `auth`, and the guide says so.
- **OI-9, `for each` with a timed `respond`.** Closed by M1: the checker takes the combination, tested against the
  region-graph reference (`run-timed.ts --frontend`, which requires proofs of keyed programs among those it compares).
  As it was: if the checker of 0.1 refuses the combination on keyed ports, M1 adds
  it with a differential test against the reference explorer (PO12 (a) needs it on keyed rr ports; a `per` component
  does not).
- **OI-10, an unkeyed rr port with a client that loses its state, or with several clients.** A client restarted with
  the memory adapter cannot
  open a fresh conversation on an unkeyed port (there is one per instance), and the conversation's state it lost may
  have moved (4.3); the library therefore refuses the memory adapter on an unkeyed rr port (`client.needs_storage`).
  Proposed: (a) a resynchronization read the runtime answers for an rr conversation (its protocol state and whether a
  request is pending, with its id), together with a client epoch the adapter raises at that read and requires on every
  later request, so that a request sent before the client lost its state and still in the network is refused
  (definitely) instead of taken after the read; its proof is PO19's J1 re-established at the read; (b) RR5 restricted
  to keyed contracts, so that `open()` always has a fresh key. Recommendation: (a), with M5, its proof added to 6.9
  before it is built.
  The same gap has a second case: **several clients on one unkeyed conversation** (two tabs, two devices, two users;
  4.3), which PO19 now excludes by its one-owner premise. Proposed: (a) above also closes it, since every client joins
  the conversation by the resynchronization read, and the epoch it raises makes the requests of every client that
  joined before it refused (definitely, not taken, with a code of their own and no A6 report) until that client reads
  again: one owner at a time, enforced by the server, and PO19's J1 re-established at each read; (c) the library takes
  an exclusive lock on its storage (the Web Locks API in browsers, a lock file in Node.js), so that two libraries on one
  storage never serve together (`connect` fails with a code of its own): this closes the case of two tabs on one
  storage only, not two devices or two users; (d) the library refuses unkeyed rr ports (`connect` fails) until (a) is
  built. Recommendation: (a) with M5 as above, which removes the premise; (c) with M5 in any case, as it costs nothing
  and closes the commonest case before (a) is proven; (d) only if (a) is not ready when M5 ships.
- **OI-11, retries after the retention of ids.** A retry that arrives after its id has left `seen` is undetectable
  (durable-proof.md L9): it may be taken again (3.7), or refused by check 9 as a new request, which the client takes
  as definite while its first attempt was taken (3.6). Up to M4b-1 a committed id never left `seen` (3.7); since item
  1's M4b-2 (built) Q10's count bounds `seen`, so this arises; OI-12 is the retention it needs, decided as (b):
  retention by age on rr ports, from the commit's instant (durable-proof.md Q10 amended, L9a; item 1's M4c).
  What must be bounded is the retry's **arrival**, not its sending: an attempt sent before the client stops can stay
  in the network until after its id has left `seen`. Proposed: (a) the generated client stops sending attempts of an
  id at a bound `B` the contract's data carries (the client measures `B` from its first attempt, with its monotonic
  clock), and then takes the outcome as unknown (`client.gave_up`): proven for the generated client in PO19 given its
  clock's rate, named; this bounds when the last attempt is sent, and closes OI-11 only with a bound on its transit,
  which no party measures, so (a) alone does not close it; (b) request ids that carry the time `t0` of their first
  attempt on the client's clock (a UUID of version 7), and an expiry check at arrival, before check 8, for every
  client and whatever the transit: with `E` the expiry bound and `σ` the declared skew of a client's clock against
  the server's, an id with `t0 > now + σ` (dated in the future beyond the skew) is refused, and an id with
  `t0 < now − E` that the server no longer holds is refused, each with an answer of its own (neither taken nor a
  check-9 refusal, so the client keeps the outcome unknown) and as a reported breach; an id the server still holds is
  answered by check 8 whatever its age. `now` is one non-decreasing reading of the server's clock, the same reading
  the retention below uses (a step back of the clock would otherwise accept an id already dropped; durable-proof.md
  L9a takes the reading as the larger of `runtime.now()` and the port's floor: the newest reading the port's payload
  holds and, within the run, every reading taken on the port; a refusal by this check on an instance with a record
  is answered only after an observation commit stores its reading, so a step back of the host clock, even across a
  restart, never lets through a request the check refused while `E` is not raised; a restart that raises `E` can
  admit it, soundly, since the refused request was neither taken nor recorded and its take is a first delivery of a
  delayed message: durable-proof.md 3.7, L9a, section 11 (6)). What the
  retention must cover: every `now` at which an arrival of `r` can pass the check, that is, every `now` not past
  `t0 + E`, `r`'s own timestamp. The server does not keep `t0` with the record; **the rule, as decided (OI-12 (b),
  2026-12-21), is measured from the record's commit: the server keeps `r` in `seen`, and its record in the response
  index, until `now` is past `commit + E + σ`.** It covers what the check lets through: the commit is at or after the
  arrival of the attempt it took, which is after the first attempt was sent, and `t0` can be up to `σ` later than that
  sending on the server's clock (a client clock ahead by `σ`), so an attempt of `r` passes the check until `commit +
  E + σ` at most (durable-proof.md L9a proves it); a retention of `E` from the commit would drop `r` while a retry
  dated `σ` ahead still passes the check and is taken as new. Setting the retention above the client's sending bound
  `B` does not suffice, since a retry delayed in transit arrives after it. The residue is the client's clock (`σ`
  declared, an id beyond it refused as a breach) and the server's non-decreasing reading (named). Recommendation: (b)
  with M3, which closes OI-11 at arrival given OI-12's retention, and (a) with M5, `B` set below `E − σ` on the
  client's clock, so that the generated client meets (b)'s refusal only for an attempt held in transit beyond the
  margin `E − σ − B` (an unknown outcome, never "not taken").
- **OI-12, the retention of ids and reply records has no lower bound in time.** Up to M4b-1 the runtime kept every
  committed id in `seen` (an id leaves it only when its step is refused or throws: `forget`, 3.7), and the durable
  commit writes the whole instance in every payload, so `seen` and each payload grew with every id an instance ever
  took (the growth durable-proof.md F2 names for 0.1). Item 1's bounds are counts: M4b-2 (built) bounds `seen` by
  Q10's count (default 4,096 ids per port), and the response index keeps the last `R` commits per port (default 64,
  built); each drops its oldest entry under count pressure whatever its age. OI-11's (b) needs the reverse on rr
  ports: no id and no reply record dropped while an arrival of it can pass the expiry check (`now` not past `t0 + E`,
  so, measured from the record's commit, `now` not past `commit + E + σ`: OI-11). Under count pressure a recent record
  is dropped, and its retry gets Q10's 500 (3.6, unknown at the client) or, once its id has left `seen` too, is taken
  a second time with no breach. Proposed: (a) an item 1 runtime change: on rr ports, `seen` and the response index
  drop an entry by age only, once `now` is past its commit's instant plus `E + σ`, never by count; storage is then the
  requests of one window `E + σ`, bounded only by overload control (OI-7); (b) the same age rule, with Q10's counts
  kept as a capacity: when a port's `seen` or response index is full of entries not yet past their commit's instant
  plus `E + σ`, a new request id is deferred (503 `deferred` with `Retry-After`, a delay in the model, 3.6) instead of
  an entry being dropped, so storage stays bounded by the counts and no record an accepted arrival can need is ever
  dropped; (c) the counts as they are, and the guarantee qualified: a retry whose record was dropped under count
  pressure gets Q10's 500, a reported breach, and its outcome stays unknown at the client. Recommendation: (b), built
  in item 1 as a follow-up to M4b-2 (where Q10's count on `seen` landed), before item 9's M3 builds OI-11's expiry
  check, with its proof added to durable-proof.md L9, which for rr ports then becomes a theorem (every arrival the
  check accepts of an id the server has recorded, that is, whose step committed, finds that id in `seen` and its
  record in the index: its committed rejection, its entry of `pend` while its reply is not sent, or its reply record
  once it is; an arrival of an id never recorded, a first arrival, finds neither, as before) instead of a condition.
  (a) leaves storage unbounded without OI-7; (c) leaves a breach that a correct client meets under load. (b) amends
  item 1's Q10 on rr ports. **Decided by the owner (2026-12-20): (b)**, built in item 1 as a follow-up to M4b-2,
  before item 9's M3. **Its details, decided by the owner (2026-12-21):** the age is measured from the record's commit
  instant, an entry of `seen` or of the response index kept until `commit + E + σ` (OI-11's argument above shows that
  this retention suffices), never dropped by count, `evicted` never counted; Q10's counts a capacity, by default the
  id horizon for both, a unit taking one slot per id; a new id that finds the port full (the expired entries set
  aside) deferred with 503 `deferred` and `Retry-After` from the oldest entry's expiry, nothing committed, the id not
  recorded; an option per port in item 1's `DurableOptions` (`E` and `σ` required, no defaults), which M3 turns on for
  every rr port; the clock `runtime.now()`, taken with the newest stored instant as its floor, a step back reported
  through `onNotice`. **Decided under the owner's standing approval (2026-12-21):** RR5 stays, so an rr provides port
  is a `dedup` port and the option is allowed on `dedup` ports, refused only on `requires` ports; on an aged `dedup`
  port the age rule covers the 0.1 instance's `seen`, its `dedup` records and the response index alike, each kept
  until its commit's instant plus `E + σ` (a record the model keeps staying, with its id and its commit's entry),
  never dropped by count, the id horizon, the record horizon and `R` becoming capacities, and a new id that finds any
  of them full deferred (503 `deferred`, nothing committed). Dropping a record by age is sound because, past `commit +
  E + σ`, no arrival of its id passes the expiry check of OI-11 (b), so no copy can need it (durable-proof.md L9a).
  And until M3 builds that check, `aged` is internal to the durable runtime, not one of its public options (built and
  gated with M4c, through an internal entry, settable by no host); M3 turns it on for rr ports together with the
  check, so no deployment runs an aged port that runs a late copy as new. Stated and proved in durable-proof.md: Q10
  amended, 3.2, 3.7, L9a (the theorem), the gate `retention` and milestone M4c (built; the expiry check and turning
  the option on are this item's M3).
- **OI-13, fencing headers are accepted from any HTTP client.** The durable adapter reads `Viz-Store`,
  `Viz-Generation`, `Viz-Fence` and `Viz-Fence-Store` from every request that carries them (`senderHeaders` in
  `runtime/http.ts`), and nothing checks that the sender is the VIZ store it names. The attack: a client sends a
  request with the `Viz-Store` of a real peer store `S` and a very high `Viz-Generation` (2^53 − 1, say); once a step
  takes it, R3 sets the instance's `fence[S]` to that generation, so the instance answers every later hand-off of the
  real `S` with 412 (its generation is now below the fence), and the real peer, which takes a 412 as "fenced"
  (durable-op6.md 2.4), stops its run. Its messages to the instance then wait until an operator acts: a denial of
  service against a peer, from a client that needs only the store's id (sent on every answer, and exposed to browsers
  by 3.5). A forged `Viz-Fence` can also lift R4's holds of `S`'s records early. This predates item 9 (it holds for
  any HTTP client of a durable service built with M4b-1) and grows with it, since rr ports face browsers and any party
  on the Internet. Proposed: (a) the adapter takes the fencing headers only from authenticated VIZ peers: mutual TLS,
  or a signed peer token naming the store id, checked by `serveDurable` before check 7 (a function of the request and
  the configuration, so 3.4's order and PO14's proof are kept), and a request with fencing headers from anyone else is
  refused (400 or 403) before anything of the instance is read; (b) the adapter refuses the fencing headers on every
  request that carries an `Origin` (a browser), which no VIZ peer sends, since the generated client sends none (3.7)
  and a VIZ component calling an rr port (8.6) is a server-side runtime; this closes the browser route at no cost, and
  leaves a non-browser client able to attack, on rr ports too, since a VIZ component calling an rr port (8.6) sends
  `Viz-Store` and `Viz-Generation` on every request and so they cannot be refused there outright; (c) a bound on the
  generation jump per store (a generation at most a configured step above the instance's fence of the store), and a
  store id accepted only if the instance has taken a hand-off from it before: this narrows the attack (a forger must
  know a real store id and raise it step by step) and closes nothing, so it is a mitigation only. Recommendation: (a)
  in item 1, as a follow-up to M4b-2 beside OI-12's, so it is built before M3, where 8.6's VIZ callers of rr ports
  first send fencing headers to an rr port; and (b) with M3, where the adapter's `Origin` handling is built, so that
  no browser can fence a peer even on a service configured without peer authentication. (a) with its proof (the
  fencing rules R3 and R4 take effect only for an authenticated store) added to durable-op6.md, closes the attack for
  every client. (c) is not recommended: it adds configuration and proves nothing. **(a) as designed (decided by the
  owner, 2026-12-21; durable-op6.md section 11, built with item 1's M4c):** an Ed25519 signature (`node:crypto`) in
  `Viz-Signature` over a canonical string of the method, the path, the four fencing headers, a value drawn for each try
  (`Viz-Try`, added on 2026-12-23), `Message-Id`, `Idempotency-Key`, `Conversation-Key` and the body itself
  (length-prefixed), checked with the key `peerAuth.peers`
  binds to the `Viz-Store` named, after the body is read and before anything of the instance is read (check 7 (a) of
  3.4), refused with 403 `runtime.peer_unauthenticated`; fencing headers refused when no keys are configured,
  `peerAuth: "none"` keeping the old behavior with a notice (a breaking change); answers signed too, over a string
  that carries the request's string itself, and verified by the sender before it raises a fence, learns a peer or
  stops on a 412; a replayed signed request a network copy, with no nonce or timestamp the receiver checks (Lemma AR),
  and an answer of one try only (Lemma AT); PK, EU, NT and NR named.
  The proof that R3 and R4 take effect only for an authenticated store is its Lemma AP.
- **OI-14, a retry with other credentials.** The sender of an attempt is what `authenticate` derives from the
  credentials `auth` gives at that attempt, and the library does not check that they authenticate as `r`'s first
  sender; an application that renews its credentials for another identity between the attempts of `r` (after a lost
  answer, or across a restart of the library) makes a retry that is not a copy (4.3), which PO19 now excludes by its
  one-sender premise. Proposed: (a) the library binds each request to a principal: `auth` returns the credentials
  with `principal`, the application's stable name of the identity they authenticate as; the library stores
  `principal` with `(r, m, fields, h)` in the request's one write (J3, so it survives a restart), and before every
  attempt compares the principal `auth` gives with the stored one: on a difference it sends nothing, keeps `x =
  waiting(…)` and gives `client.identity_changed` to the application, which renews credentials for the stored
  principal or gives up (`x = unknown(…)`); PO19's (ii) is then proven for the library, and the residue is that
  `principal` names the sender `authenticate` derives (part of A-ID, named); (b) the adapter answers a retry whose
  record differs from `r`'s only by its sender with a code of its own (409 `runtime.sender_changed`: an unknown
  outcome at the client, as `id_reuse` is on a retry) instead of `id_reuse`, so the breach names the cause; it makes
  the report precise and proves nothing for the client; (c) the sender left out of `h`, so that a retry with another
  allowed sender is replayed: it discloses `r`'s reply to another identity, and is not proposed. Recommendation: (a)
  with M5, its proof added to 6.9 before it is built, and (b) with M3, where check 8 is built.
- **OI-15, `viz run` evaluated the reads of a state without a budget. Closed in M1** (decided under the owner's standing
  approval, 2026-12-22). The checker counts the combinations of a read's arguments before it evaluates them, and answers
  `limit.read_arguments` past the state budget; `viz run` evaluated them all, so a read of `int[0..4294967295]` ended it
  with an internal error, and a smaller one could keep it busy. It has the checker's default budget and `--max-states`
  now, and a run past it ends as `inconclusive` with `limit.read_arguments`. A budget may be larger than any list: the
  values are taken one at a time, the choices of a client's reads stop at 2^26 whatever the budget, and the replay of a
  counterexample has the budget of its search. Not taken: evaluating only the reads the
  trace names, which would make a run accept a state the checker refuses.

- **OI-16, what the second writing of the rules does not hold (11.1).** (1) *Forms of property.* `per …: never`,
  `always` over two amounts or with a comparison other than `<=` and `==`, and an event written as a set with `or`
  (but for the replies of a clause) have no program of `run-timed.ts --frontend`; `after … until …: at_most`, `after …
  for …: at_most`, and `always` over a sum or a first have one written by hand, and no cell for their sender. (2)
  *Forms of a program that the rules refuse or no program has*, so what `step.ts` does for them is not held here:
  dates, timelines, externals and brokers, collections and the order of a loop, `new`, a timer at a stored instant, a
  contract's timeouts, `reorder` and `order none` (so `newTexts` and `apart` too), and a `provides` port without request clauses.
  (3) *What the interpreter computes*: the value of a read, and what a handler returns from what it is given. (4)
  *Around the verdict*: the text of a message (the amount beyond its bound; and no program has an error with values),
  the resource limit on the arguments of the reads, a step that runs inside another one, -0 and an instant given by a
  host, and how the variables are copied (`test/share.ts` and `test/clone.ts` hold that). The mutants that show each
  point of (2) and (4) in a place the programs reach are the `open` ones of `sweep-accepted.ts`. Other tests run most of
  these forms (`run-faults.ts`, `run-timed.ts --zones`, `test/brokers.ts`, `test/externals.ts`), several of them against
  a reference that shares the step function. Proposed: (a) each form added to `frontend-rules.ts` and to the programs,
  with the sweep to say when it is held; (b) the second writing generated from the grammar of properties; (c) a second
  evaluator of a handler's expressions; (d) the texts compared with ones recorded. Recommendation: (a), a form at a
  time, `reorder` and `order none` first, which change what every queue offers; (b) if the forms grow; (c) after (a);
  (d) with the next change of a message.

- **OI-17, a key used again after its conversation closed.** Closed: `key fresh` is in the language as Q17 (a) decided it
  (2.1, RR6, RR-K; Lemma K of 6.12; 3.8), with its case in G9-8. Without `fresh` the model's free peer may open a closed
  key again, so the runtime takes the opening, correctly and with no report; records are kept by request id, so the new
  conversation gets no old reply (Lemma C).
- **OI-18, `key fresh` where the component is the client, or without request clauses.** RR6 refuses both
  (`type.rr_port_side`, `type.key_fresh`). On a `requires` port it is the component that opens, so freshness is a claim about
  the component, to be checked and not assumed: a used key that the search forgot (Lemma K) may come back to the component
  in a message of another port, and its opening would then have to be a violation, which the bounded state cannot tell from
  an opening with a key never used. Proposed: (a) the environment may mark a value it brings as used before, one bit that
  the value keeps while it is in the state, so an opening with it is the violation, with its proof and with the renaming
  of a value that comes back with its bit; (b) the set of all used keys kept in the state, exact and unbounded, for a search with
  a budget; (c) `new` as the only key an opening may have on such a port, which is syntax and needs no state. Without
  request clauses the runtime has no records to remember a used key by, beyond its state. Recommendation: (c) for the client,
  with 8.6 in M3, which is where a VIZ component opens rr conversations, and (a) if a component has to open with keys it is given;
  nothing for the second until a program asks for it.
- **OI-19, a used key that the runtime forgot.** Under `key fresh` with `retention`, a client that opens a used key once its
  records left and the state holds it no more has left the assumption FK, and nothing reports it (3.8). Proposed: (a) the
  used keys kept for the instance's life, an option of the runtime: FK is then monitored without a horizon, at the cost of
  one key for each conversation that ever closed (some 40 bytes for the generated client's keys), in memory and, in the
  durable mode, in rows of their own beside the payload, since in it each commit would write them all; (b) the used keys
  kept by age, as the records are from M3 on (OI-12 (b)): bounded by the conversations closed in that time, and
  FK is monitored for that time; (c) keys that say when they were made, issued or signed by the server, an opening refused
  when its key is older than what (b) keeps: complete and bounded, at the cost of a form of the key on the wire, of a round
  trip or a secret, and of the server's clock. Recommendation: (b) with M3, where the records' age gives it with no new state,
  and (a) as an option for a component whose properties compare the lives of a key; (c) only if a client that is not the
  generated one has to be served with a bounded state.
- **OI-20, the names of a counterexample with a pure external and without `key fresh`. Closed** (decided by the owner,
  2026-12-23: only the counterexamples that `viz run` does not give name by name change). `viz run` keeps every answer of
  a pure external, and the search forgets one with its value, so 6.12's argument applies to the memo too: a `new` made
  after such a value was dropped took its name in the counterexample and another in `viz run`, which then did not
  reproduce the trace; so with an ordered value that the environment brings (F6), chosen in a gap where a dropped one
  was. With time, where `viz run` replays the trace before it is given, the check ended in an internal error. Two forms
  were weighed: (a) the rebuilding of 6.12 for every program with a pure external; (b) the same rebuilding only when
  `viz run` does not give the trace name by name, which costs a run of each counterexample. Built: (b), since (a) also
  changed traces that `viz run` gives: where a value was made, asked about and dropped in one step, one that the
  environment brings later took another name.
- **OI-21, a pure external asked about `none`. Closed** (decided by the owner, 2026-12-23, as (a)). The search forgets an
  answer of a pure external with the first of its opaque or ordered arguments that the state no longer holds, since such a
  value never comes back. `none`, the value of a variable that is not set, is in no state's values, so the answer about
  it was forgotten at once, and it does come back: asked again, the external could answer otherwise. A program that
  relies on the two answers being equal, which `viz run` makes so, had a violation that is not one of the program, or,
  with time, where `viz run` replays the counterexample before it is given, an internal error; and a goal that only two
  different answers reach was reported as reached, so the program was proved wrongly. A property that was proved does
  hold: the runs in which the answers are equal were among those searched. The solutions: (a) an entry stays when each of
  its opaque or ordered arguments is `none` or held by the state. The states stay finite: an entry has a name, a result,
  and for each argument `none` or one of the values that the state holds, which are finitely many; (b) refuse a pure
  external's argument that may be `none`, which would refuse programs that are right. Built: (a). The number of states of
  a program that asks about `none` may differ from before.
- **OI-22, a sender whose `Message-Id` the runtime forgot because of another's messages.** The runtime remembers, of each port of an
  instance, the `dedup` records that the model keeps, those that Lemma D2 of docs/design/durable-l0.md names, and the last 64 besides (or `retention`'s `records`), and with `retention` the last
  `ids` ids, whoever sent them. Two callers that `authenticate` tells apart share that memory: after enough messages of the one, a
  retry of the other by `Message-Id` alone is not answered from its record. It is not run while its id is kept (500 `runtime.recorded_not_run`, L0-F29), and runs again after. It is so for every client of 0.1 too, where it runs again in both cases; what is new is that callers are told
  apart, and so might expect more. The records of the model are not to change: they are what the checker's `dedup` stands for. The solutions:
  (a) *A window for each sender.* `receive` is told a group for the id (the adapter gives the sender's text), and the records beyond the
  model's, and `retention`'s ids, are counted for each group. Of the records, docs/design/durable-l0.md uses only that the model's own are among
  those kept (its condition C1), which this leaves as it is; the copy that it leaves out, one that comes after 64 newer records of its port
  (docs/limitations.md, "Keys (0.1)"), is then one that comes after 64 newer ones of its own sender. So the theorems stay as they are, and
  Lemma S loses its last clause. What Lemma W says of memory changes: a port keeps 64 records for each caller,
  as it keeps 1,024 responses, bounded by the callers that `authenticate` lets in. In the durable mode the group must be in the payload, a
  change of the store's format.
  (b) *Retention by age* (OI-12 (b)): a record stays `E + σ`, whatever else arrives, and a full port defers a new id. L9a then
  proves it for every sender, with no group and no change of a lemma; but one caller can fill the port, and the others are deferred until
  it empties: nothing runs twice, and somebody waits. It exists in the durable runtime alone.
  (c) *A share for each caller*, kept by the host (OI-7): no change here, and no proof.
  Recommendation: (b) where retention by age is on (rr ports, M3-5), and (a) for the other ports, in process first. Until then the documents
  say what holds: a client that must be able to retry late sends `Idempotency-Key`.
- **OI-23, two names of an entity with one instance key.** By default the key of an instance of a `per` component is its entity's name
  with `#` in front, or the name itself when it begins with one, so `a` and `#a` are two instances with the key `#a`; so are any two names
  for which the host's `instanceKey` gives one key. The model has one instance for each key, and a property that is proved `for each` of
  them, such as `at_most 1`, is then false of the key: each of the two instances keeps it, and both together do not. It is so in process, over
  HTTP and in the durable runtime, since 0.1. The solutions: (a) an instance is made only when no other has its key: the runtime keeps
  the entity of each key, the durable one from the instances it reads at the restart, and a first message (or a read) for a second name is refused
  with a code of its own. Every program whose names have different keys is as before, also with an `instanceKey` of the host's; two that are
  stored already with one key go on, with a notice at the restart. (b) A default that is one to one (`#` before every name): `#a`
  has the key `##a` then, which changes the key of each instance that a host names by the opaque value itself, and leaves an `instanceKey`
  that is not one to one. (c) The second name is another name of the first instance: a host that decides by the entity's name in
  `authenticate` would let in by one name whom it keeps out by the other. **Decided by the owner (2026-12-23): (a), for 0.2.** **Built**: 3.12, 6.14, `test/instance-key.ts`.
- **OI-24, a host that stops giving `authenticate` to `serveDurable`.** Requests are on record by their sender and their id (3.11, 6). If a later
  start gave no `authenticate`, a retry of a request taken before was a new request and ran a second time, with nothing reported. Solutions: (a) the
  host's promise to give the same value for the same caller (3.9, 4), across starts too; (b) an id given bare is looked for among the second members of the
  pairs on record, which costs a look at every id kept for the port; (c) the store keeps the fact that its host names its callers, and a start
  that does not is refused. **Built: (c)** (3.13, Lemma N of 6.15).
- **OI-25, a host that gives the same caller another name.** The ids on record are under the name that `authenticate` gave. When a later start, or a later
  request, gives another for the same caller, a retry of a request taken before is a new request and runs a second time, with nothing reported: for the store
  it is another caller. As built the host promises that it does not happen, and docs/spec.md says so. Solutions: (a) that promise; (b) an option that gives, for a sender, the names it had
  before: the id is looked for under each of them too, and what is found is answered as the caller's own, since the host vouches for it. It costs a look for each name, changes nothing of the store, and finds
  the renames that the host knows of; (c) an option that gives a caller's key apart from its sender, so that the name or the role may change and the ids on record do not; it does not help when the key
  itself changes, and a store written before has the senders as keys; (d) an id on record under any other sender is not run, and is answered as one received before: it finds every rename, but two callers that both
  chose the id `1` would refuse each other, and one would learn of the other's request, against Lemma S (rejected). Recommended: (b), when a host needs to rename its callers.
- **OI-26, a refused start on VIZ's engine ended the run that serves.** The engine reads its log at its fence, so a start without `authenticate` on a store whose ids are by caller
  was refused after it had fenced a run that served the store. Solutions: (a) the host stops the old run before it starts the new one; (b) the engine reads its log, without a new segment, for a look before the fence. **Built: (b)** (3.13, 2; durable-op6.md 4.7).
- **OI-27, a version that does not know a member of the payload passes over it.** (3.11, 8; 3.13, 4.) The reader takes the members it knows, and its next commit writes no other; the payload has no number of its form either, and one is passed over in the same way. So a commit of 0.2 before
  3.11 finds no record of an id by caller as it came, and runs a retry of its request a second time. No published version has the durable runtime (0.1.1 has the runtime that keeps nothing, and `serveHttp`), so none can read such a store, and nothing is built for a return between commits of 0.2.
  For the versions that come, the rule of 3.13, 4 must be in the first release that has the durable runtime: a reader that is out cannot be taught to refuse. Solutions: (a) an optional member `needs`, the names of the members that a reader must know; a version refuses a payload that names one it
  does not. No payload of 0.2 has it, so no byte changes, and a member that only informs may still be added without it; (b) a number of the form, higher than the reader's is refused: any new form then refuses every version before it, also where the new member is not used; (c) every unknown member is refused: the same, and a member that only
  informs could not be added without it. **Built: (a)** (3.14, Lemma V of 6.16).

- **OI-28, the handler of 0.1 has no exact description.** A program without reads and senders, whose host gives neither `authenticate` nor `cors`,
  is served by the handler of 0.1, which takes more than `viz openapi` describes (it does not read `Viz-Contract`, and takes a key twice) and
  whose answers have more members (6.8.1, 3). Solutions: (a) the checks of 3.4 for every program, at a release that may change the wire: one handler, one
  description; (b) a second table of what the handler of 0.1 takes, and a description of it. Recommended: (a). Until then the description says which handler it is of,
  and that the other takes every request it describes is held by the gate.
- **OI-29, an integer of 2^53 or more in an `ordered` field. Closed**, as (c). 6.8 had the adapter refuse it as a number, since `JSON.parse` may read another integer than the
  client wrote. But a VIZ sender wrote those that a double holds as numbers, and its message was lost (6.8.1, 8). Solutions: (a) the senders write such a value as its string, and
  the receiver refuses every such number: a sender of a version before still loses to a receiver with the rule; (b) the rule refuses only a number that is rounded, that is, whose decimal is
  not the shortest one of the double it is read as: a client that rounded the value before it wrote it is not caught; (c) both: (a) for what is sent, (b) for what is taken. **Built: (c)**.
- **OI-30, a name of an instance longer than 256 bytes over `serveDurable`. Closed.** The store keeps no longer name (durable-proof.md 6.3). The runtime refused it before it wrote a byte, but the adapter had
  passed it, and closed the connection without an answer, which a client reads as an outcome it does not know. Solutions: (a) check 1 refuses
  it (400), and the description has a rule with the largest size; (b) the error gets a 400 of its own where the runtime throws it. **Built**: (a) for the checks of 3.4 (rule `entity-size`), and the
  handler of 0.1 refuses it with 400 before it enters the runtime. `serveHttp` keeps no store and has no such limit.
- **OI-31, the responses that `serveHttp` keeps under `Idempotency-Key` have no bound. Open, for the owner's decision; no code yet.** Of a program without reads and senders, whose
  host gives neither `authenticate` nor `cors`, every one is kept until the process ends: about 470 bytes each on Node 20 with a short answer (200,000 keys on one port: 91 MB; under `Message-Id` alone, where 1,024 are kept: 0.5 MB).
  A service that gets 100 requests in a second keeps about 4 GB after a day. Everywhere else the last 1,024 of a port of an instance are kept. Solutions: (a) the last 1,024 of each port of an instance here too, in the
  one `keptAnswers`, whose parameter `keys` goes; (b) a time, for example 24 hours: a client can reckon with it, but the memory still grows with the traffic, and without a second bound on the number it is not
  bounded; (c) a number that the host sets, with 1,024 as its default: (a) and an option more, which can come later without a change to (a).
  *What it does to spec.md.* "The HTTP adapter" says that a second request with the same key is not delivered again, with no end. With (a) it would say: while its response is among the last 1,024 of that port of the instance.
  A retry that comes after 1,024 other requests with a name to the same port of the same instance would be delivered again, and may run twice, with no sign of it to the client. That breaks E3 for that client, and is the promise
  that is given up; the section "Over HTTP" states the same bound already for a program with reads or senders, and the ids of a port with `dedup` have one of 64 records. An entity is one instance, so
  the traffic of others does not count. A client that has to retry later than that needs `serveDurable`, whose record is kept by `horizon`, and which answers a retry past it 500 `runtime.recorded_not_run`,
  not run. **Recommended: (a)**, in a change of its own with an entry in the changelog under "Changed", before 1.0: memory without a bound ends in the loss of the process, and with it of every response kept, while one rule for every path is simpler to state and to test.

## 14. Decisions for the owner

**Decided by the owner (2026-12-19):** Q1 as recommended, (a): the server decides the timeout, and the component sends `T` itself from a timer the checker proves. **The other questions, decided by the owner (2026-12-19) under the condition that each obeys the principles of the design:** Q2 (a), Q3 (a), Q4 (a), Q5 (b, changed under the owner's condition: principle 5 of the design, the closed loop: under (a) a restart of the in-process adapter loses the reply records, so a retry runs a second time with no record and no breach, a behavior outside the model that nothing reports; with (b) every rr record is in the store under SA1, SA3 and PO2's monitors, and OI-6 is closed), Q6 (a), Q7 (a) with the sigil `@`, Q8 (a), Q9 (a), Q10 (a), Q11 (a), Q12 (a), Q13 (a), Q14 (a), Q15 (a), Q16 yes, Q17 (a), Q18 (a), Q19 (a), Q20 (b, changed under the owner's condition: principle 5 of the design, the closed loop: a real-time bound that rests on a service time measured and not monitored leaves the assumption neither proven nor monitored; with (b) every rr port has a service budget, declared or the adapter's default, whose breach `service_time` (A8) is reported, and OI-4 is closed), Q21 (a). **OI-12, decided by the owner (2026-12-20):** (b), the age rule on rr ports with Q10's counts kept as a capacity (a full port defers a new id with 503 `deferred`), built in item 1 as a follow-up to M4b-2, before M3.

**Decided by the owner (2026-12-20):** OI-13 as recommended: (b) with M3 (no fencing headers on a request that
carries `Origin`), and (a) in item 1 as a follow-up to M4b-2, next to OI-12 (fencing headers only from
authenticated VIZ peers, its proof added to durable-op6.md). (b) is restated to refuse the headers on every request
that carries `Origin`, not on rr ports outright, since 8.6's VIZ callers of rr ports send them; (a), built before
M3, covers those callers. OI-10 as recommended: (a) and (c) with M5 (one owner per
conversation enforced by the resynchronization read with an epoch, and an exclusive storage lock).

**Decided by the owner (2026-12-20), later the same day:** OI-14 as recommended: (a) with M5, the library stores a
principal with each request and refuses to send it under another, and (b) with M3, the code `runtime.sender_changed`
(409).

**Decided by the owner (2026-12-21):** OI-12 (b)'s details: the age measured from the record's commit instant, an
entry of `seen` or of the response index kept until `commit + E + σ`, never dropped by count, `evicted` never counted,
Q10's counts a capacity (by default the id horizon, for both; a unit one slot per id), a new id on a full port
deferred (503 `deferred`, `Retry-After` from the oldest entry's expiry, nothing committed, the id not recorded), opt-in
per port in item 1's `DurableOptions` (`E` and `σ` required with no defaults),
turned on by M3 for every rr port, the clock `runtime.now()` with the newest stored instant as its floor and a step
back reported through `onNotice`, and L9 a theorem on such ports (durable-proof.md Q10 amended and L9a; OI-12 above).

**Decided by the owner (2026-12-21):** OI-13 (a)'s design: Ed25519 signatures over a canonical string of the fencing
headers, the ids and the body, `peerAuth` binding each store id to its key, the check before anything of the instance
is read (403 `runtime.peer_unauthenticated`), fencing headers refused by default and `"none"` as the opt-out (a
breaking change), answers signed and verified, replays handled as network copies with no nonce or timestamp, PK and EU
named (durable-op6.md section 11; OI-13 above).

**Decided under the owner's standing approval (2026-12-21):** a 503 `deferred` and a 403
`runtime.peer_unauthenticated` from a VIZ receiver keep the sender's unit in flight, never settled `lost`; the
publisher waits for `Retry-After` on a deferral and reports a 403 (durable-op6.md 11.5; refusal-policy.md 4.2). Under
the same approval, the same day, two conflicts found in review of the design: (1) RR5 stays, so the option of OI-12 is
allowed on `dedup` ports (every rr provides port) and refused only on `requires` ports; on an aged `dedup` port the
0.1 instance's `seen`, its `dedup` records and the response index are each kept until `commit + E + σ`, never dropped
by count, their counts becoming capacities, a new id that finds any of them full deferred (503 `deferred`, nothing
committed), and a record dropped by age is sound because no later arrival of its id passes OI-11's expiry check
(durable-proof.md L9a); (2) the signed strings carry the body's bytes themselves, length-prefixed, in place of their
SHA-256, and an answer's string carries the request's string, so no hash function is assumed (EU stays; durable-op6.md
11.2); and `aged` internal to the durable runtime until M3, which turns it on for rr ports together with OI-11's
expiry check, so that no deployment runs an aged port without it (durable-proof.md 3.2, L9a). The choices made where
these decisions are silent are listed, for the owner's veto, in durable-proof.md section 11 and durable-op6.md 11.9.

- **Q1. The timeout reply (O2).** (a) Server-decided: `within D else T` is a property the checker proves; the
  component sends `T` itself (from a timer) when it cannot answer in time; the client always learns the server's
  decision. (b) Client-decided, as 0.1's contract timeouts: the client gives itself `T` after `D` and ignores a later
  reply. (c) Both. *Impacts:* (b) lets the client show "timed out" while the server charged; (a) needs no new
  semantics and keeps one outcome per request. **Recommended: (a).**
- **Q2. Where request clauses and reads are declared.** (a) In the contract, shared by both sides (the client is
  generated from it). (b) In the service. **Recommended: (a)**; the component defines the reads' expressions.
- **Q3. The model of a reply.** (a) RR-S: taken at its send, no queue, no faults (Lemma ET, Theorem F). (b) An
  ordinary queue with `loss` and `dup`. *Impacts:* (a) is smaller and needs no budgets on rr ports; (b) lets the
  model's peer take a copy of an old reply as a new one, which no HTTP client sees. **Recommended: (a).**
- **Q4. Server-started messages and contract timeouts on an rr contract.** (a) Forbidden (RR4); notifications on a
  port of their own (OI-1). (b) Allowed, with streamed responses. **Recommended: (a)** in 0.2.
- **Q5. rr ports on the in-process adapter.** (a) Allowed, records in memory, the restart named in the ledger (OI-6).
  (b) Only in `serveDurable`. **Recommended: (a)**, with a `viz check` warning when the service is not `durable`.
- **Q6. Durable reads.** (a) Linearizable: a snapshot read with the fence and a check per read (RF). (b) From the
  executor's memory, with a stale window named. (c) Both, (b) opt-in per read. **Recommended: (a)** for 0.2, measured;
  (c) later if the measurement asks for it.
- **Q7. Reads in properties.** (a) The read event `cli@Total(v)` in 0.2, checked by `viz check` (not by the runtime's
  monitors, as `for each`); read actions explored only when a property names one. (b) Reads without events; state
  invariants over them with D-INT-1 in 0.3. **Recommended: (a).** The sigil `@` (a date literal is `@` and a digit)
  is part of the question.
- **Q8. Read parameters and results.** (a) Parameters and results of message-field types, no collection (RD2). (b)
  No parameters. (c) Collections now. **Recommended: (a)**; collections are OI-3.
- **Q9. The sender declaration.** (a) `from T` on the port and a service block `allow { … }`, deny by default (SN2,
  an error for an unlisted message or read). (b) In the contract. (c) Allow by default. **Recommended: (a).**
- **Q10. Roles and identities on one port.** (a) One sender type per port, an enum or an opaque identity. (b) A pair
  (a role and an identity). **Recommended: (a)** in 0.2; (b) when a program needs both, as a later extension of SN1.
- **Q11. A deviating client.** (a) The breach `client_deviation`, scoped to the client: the request is refused and
  the instance's proof still covers it. (b) A refusal only. (c) Also quarantine the conversation. **Recommended:
  (a).**
- **Q12. The body of an rr answer.** (a) The reply, the outcome and the version only, none of the step's other events
  or sends. (b) As today (all events and sent ids). **Recommended: (a)**: a frontend must not see a component's calls
  to its backends.
- **Q13. OpenAPI exactness.** (a) OpenAPI 3.1, the equality counted with `x-viz-rules` for what no parameter can say.
  (b) Change the adapter so that frontend ports have only rules a standard validator checks (one combined fencing
  header, no `Message-Id`). **Recommended: (a)**; it changes no wire that item 1 built.
- **Q14. The client's form.** (a) A fixed library interpreting generated data, proved once (PO19). (b) Generated code
  per contract, validated per program as PO17. **Recommended: (a).**
- **Q15. Packaging.** (a) `packages/vizlang-client` from M5, versioned in lockstep. (b) A subpath export
  `vizlang/client` first, split when it grows. *Impacts:* a frontend installing `vizlang` would install the checker;
  the client runs in browsers, the rest in Node.js. **Recommended: (a).**
- **Q16. PO19 in the design's table.** Add "PO19, the generated client: its wire behavior is a behavior of the
  model's free peer (E1, E3, D-FT-1, D-FT-2 for it)". **Recommended: yes.**
- **Q17. Fresh keys.** (a) The generated client always opens with a fresh key, and an opt-in `key fresh` in a
  contract makes the runtime refuse an opening whose key was used within the horizon (409, A6), with the model's peer
  never reopening a closed key. (b) The client's fresh keys only. **Recommended: (a)**, the opt-in form the owner
  favoured for key reuse.
- **Q18. The contract's identity.** (a) `Viz-Contract`, refused on mismatch (section 2.5). (b) No check until D-EVO's
  compatibility rules. **Recommended: (a).**
- **Q19. Origin enforcement.** (a) The server refuses a request whose `Origin` is present and not allowed (check 2).
  (b) CORS headers only, the browser enforcing. **Recommended: (a)**: it gives Lemma X's corollary.
- **Q20. The service time.** (a) Measured and reported in 0.2. (b) A declared budget, monitored as a breach (OI-4).
  **Recommended: (a)** now, (b) with D-OPS-3's decision.
- **Q21. The client's persistence.** (a) A storage adapter, memory by default; across a client restart the outcome is
  kept only with a persisting adapter (PO19 holds with both). (b) Persistence required. **Recommended: (a).**

**Decided under the owner's standing approval (2026-12-20):** RR-H (3.2), the runtime takes a request of an rr port
only when its bound ends before the end of the range of dates, instead of a rule in the checker, which would fail
every dated program whose rr component waits. It changes no verdict and no model rule.

**Decided under the owner's standing approval (2026-12-20), later:** number rule N (6.8): the adapter keeps reading
numbers with `JSON.parse`, and the generated description is evaluated on that same value (`x-viz-numbers`), rather than
the adapter refusing tokens that are not exactly representable, which would change the code and refuse ordinary
tokens such as `0.1`.

**Taken with M2 (2026-12-23), for the owner's veto** (each in 3.8, with its reason): the monitors of item 9 are A6 to A9,
since a store may hold `A5` for time zones; `h` is the content itself, not its SHA-256; a record lives as long as its id;
RR-H's refusals have a ledger of their own (A9); a sender outside its type, or missing, is thrown after its report; a read
is refused also while `output` is being called; `serveHttp` refuses all the forms until M3, reads and senders included,
which 3.2 gives it later; a `requires` port whose contract has reads is refused with the ones with request clauses.

**Taken with `key fresh` (2026-12-23), for the owner's veto** (Q17 (a) leaves these open): it is refused on a `requires`
port, where it would be a claim about the component that the bounded state cannot decide, and without request clauses,
where the runtime has no records to know a used key by (RR6, OI-18); a key is used when its conversation **closes**, for
only then can the same key open again, and what the component never took part in is nothing it can have relied on, so an
opening that was lost, or refused by `max` or by a window, uses nothing, and a request of an open conversation is no
reuse; a used key is remembered by the state, which holds it while the program can compare it, and by the records of the
requests taken with it, so for the horizon of `retention` and, without `retention`, for ever; after that an opening with
it is taken as one of a new key with nothing said, since refusing every key not known to be new would refuse the new
ones; the record of an opening refused for its key does tell, while it lasts, and is not asked, so that how long a key is
remembered depends on the requests taken with it and not on the attempts refused: that a client does not do it is the
assumption FK of the proof (3.8, 7), and OI-19 has what would shorten it; the refusal is a kind of its own, `runtime.key_reuse`, and comes after the record of
the id, the dates and RR-H, and before the room for a new conversation, so it does not depend on `max`.

## 15. For the reviewer

1. Check Lemma A against `Semantics.deliver` and the send path of `handle` in step.ts: the component's state on a
   conversation moves only at rule 5.1 and 5.4, and a timer or a timeout handler cannot send a reply from an idle
   state without `send_outside_protocol`.
2. Check RR-R against the refusal of an opening (step.ts, the `~Refused` branch): today the peer's state of the
   conversation is left as it was after its send; RR-R resets it on rr ports.
3. Check Theorem F's cases "a request the gate refused at a step that committed left its record in `ref`" and "an
   attempt refused before the record or by RR-H, a deferral, and a step refused or thrown leave no record" against
   the durable mode (the in-process adapter refuses rr ports, Q5) (a committed rejection is in the response index:
   its retry, also after its window has opened, gets the same 409 with `Idempotent-Replayed: true`, a definite
   not-taken answer, which 3.6 maps to RR-R once).
4. Check Lemma C (i) against the hold of 3.2 when two retries of one id arrive while the first is held, and when the
   reply's step is a timer's.
5. Check that RD1's excluded forms are all the expression forms that read anything but the variables and the
   parameters (externals, the clocks, counters, `new`), and that no expression form of the interpreter writes.
6. Check that checks 1 to 6 of 3.4 read nothing of the instance in both adapters as they would be built, the
   response index and the `Idempotency-Key` cache included.
7. Check PO19's image `ι` against 3.6 row by row, in particular the 202 `pending` row (taken, no reply) followed by a
   200 `replayed` (the reply, in `ι`, at the component's step that sent it, revealed by the first answer that brings
   it), the 409 rows (RR-R), and the refusals
   before the record on a retry (unknown, not "not taken").
8. Check Lemma K's list of the places a value may be (6.12) against `State` in step.ts, field by field: a field that holds
   an opaque value and is not a place would let a used key be forgotten while the program can still compare it. The memo
   of a pure external is a place, and `uk` is not one for it (6.12, "What it costs").
