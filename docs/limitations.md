# Known limitations (0.x preview)

VIZ 0.x is a preview. This page lists the limits of the language and of the checker that are known today.
Some are requirements that cannot be written yet; others are checks that are narrower than their name
suggests. The language reference is [spec.md](spec.md).

## Requirements that cannot be written

- **No "at least N".** There is no minimum count of events: no "at least N A before B", no "from the N-th
  time on", and no way to tell the first occurrence of an event from the second.
- **No time or expiry.** There are no clocks, timeouts or deadlines. A timeout has to be modeled as a
  message that arrives on a port.
- **Amounts in properties are linear and bounded.** `always` compares sums, counts and first or last values
  (0.1), but a term cannot multiply two amounts, and every `count` and `sum` declares a bound: a total that can
  grow without limit (over conversations that close and open again) cannot be checked as such.
- **One fact per property.** Each property tracks a single fact about the past. A rule that depends on
  several past facts has to be split into several properties, and some such rules cannot be written.
- **Repeated answers.** `A precedes each B` needs a new A for every B, so it does not fit a requirement
  that asks to repeat B, such as answering a client's resend again.
- **Several B for one A.** A bound value is consumed by the first matching B. Letting several B events
  carry the value of the last A needs the pattern `A(x) or B(x) precedes each B(x)`, which relies on B
  being checked before A re-arms.
- **Alternatives that bind values** must bind the same names, with the same types, in every alternative;
  fields of different types cannot be joined.
- **Requests and responses are not paired.** No property ties a provider's response to the specific
  request it answers.

- **Timelines have limits in 0.1.** `viz check` does not take a timeline and `time` or a date clock in one program,
  and is inconclusive on window bounds or offsets beyond 2^47 and on more than 256 constants in the comparisons of
  two values of one timeline. The model's integers do not wrap: code that computes on unsigned 32-bit heights agrees
  with it only while every result of its arithmetic, such as `expiry - delta` or a sum, stays within 0 to 2^32 - 1.
- **Dates take a fixed offset.** A date type counts in a fixed offset from UTC; zones with daylight saving cannot
  be declared.

## Checks that are narrower than they look

- **`respond` is checked only when all clients are quiet.** It finds a component that never answers once
  the clients stop sending. It does not find a slow answer, and a provider that keeps sending messages
  (in a loop, or spontaneously) can keep the obligation from being reported: a component that waits
  forever on such a provider violates neither `respond` nor the deadlock check.
- **`respond` has no exceptions** ("respond B unless C"), and it opens at every occurrence of A.
- **`respond` on a `provides` port** whose protocol state only allows sends adds nothing to the deadlock
  check, which already reports that case.
- **An old A can justify a late B.** In `A precedes each B`, an A stays available until a B consumes it,
  however much later that B comes.
- **Scopes judge the opening event.** In `after S until T: never E`, if S itself matches E, the property is
  violated at S.
- **Network copies of requests.** Without `idempotent`, a network copy of a request to a provider is
  processed as a new request, which can reopen a flow that had finished.

## Cost of checking

- **Value-bound monitors multiply the number of states**, roughly 2-4x, because the monitor keeps the last
  bound value after it has been checked.
- **No state reduction for duplicated messages.** With `dup` faults, some services grow too large to check.
- **Ordered or computed integers are listed in full.** Every value is explored, so nothing is missed. An
  integer field that the component compares with `<`, `<=`, `>` or `>=`, or adds to, is sent with every
  value of its range, and a wide range multiplies the states by its size. Integers that are only stored,
  forwarded and compared with `==` and `!=` cost no more than opaque values (see "Values" in
  [spec.md](spec.md)). When the budget runs out, the `inconclusive` reason names the fields sent in full.
  Engine E4 (`--engine bdd`) keeps them as sets instead, for programs without opaque values or 0.1 forms (see
  "Engine E4" in [spec.md](spec.md)).
- **State budget.** The search stops when it has found more states than its budget (`--max-states`,
  10,000,000 by default) and returns `inconclusive`, with the budget in `max_states` and the variables
  that keep growing. This is a resource limit, not a limit of the language: with a larger budget the same
  check goes further, and a finite system always ends with `proved` or `violation` given enough memory. A
  state takes about 55 to 105 bytes, plus about 60 bytes for each distinct integer value when a wide
  range is sent in full. Variables that the requirements do not need add states. There is no
  time limit.
- **Very deep nesting.** The parser is recursive: an expression nested tens of thousands of levels deep (for
  example 100,000 parentheses) exhausts its stack. `viz check` then reports an internal error (exit code 4),
  not a verdict.
- **Time (0.1).**
  - Comparing two stored instants (D2) splits zones: a program with many such constants, or a `duration` type with
    many values in them, has finer zones and more states. Its exactness argument is docs/design/at14-proof.md
    (reviewed; two cited results still to be checked against the papers before the release).
  - A timer re-armed periodically inside a long deadline costs about deadline / period zones (a 5 s poll inside
    24 h is about 17,000); a year of 1 s polls exhausts the default budget.
  - An instant cannot be sent, passed to an external or bound in a property.
  - The runtime checks the timed responses (`within`) when time passes (`tick`) and at each step, not between.
- **Faults (0.1).**
  - `reorder` and `order none` change no verdict today: the protocol gate rejects what arrives out of turn, and
    what it accepts the peer could have sent in order (see "Faults" in the spec). They will matter with time.
  - There is no `dup any`.
  - A lost message on a `requires` port without a timeout leaves the component waiting; time comes in F5.
- **Keys (0.1).**
  - The runtime does not monitor `for each` properties; `viz check` checks them.
  - A `dedup` record holds the replies of the copy's own handler only. A reply sent later, by another
    handler, is not sent again for a copy. The runtime keeps the last 64 records per port (one per message its
  handler handled), while the checker keeps a record as long as a copy can arrive: a copy delayed past 64
  newer records on its port is not recognized by the runtime, and runs the handler again if its protocol
  state allows it. A proof that relies on `dedup` holds in the runtime only for copies that arrive within
  that window.
  - The runtime recognizes a copy by its message id (`receive`'s `id` option, or the `Message-Id` header over
    HTTP). The sender must give the original and every copy the same id, and each distinct message an id of
    its own: a new message that reuses a handled id is answered with the earlier replies, and its handler
    does not run. A message without an id gets no `dedup` record and finds none, so a repeated delivery of it
    runs the handler again.
  - The runtime keeps its instances, their state and their `dedup` records in memory: a restart loses them
    (a durable runtime is planned after 0.1). A copy that arrives after a restart finds no record and runs
    its handler again if its protocol state allows it, however few messages came between.
  - A client cannot resend its last message once its conversation has closed and nothing of it is in
    flight; a copy already on the network may still arrive and opens a new conversation (or is answered
    from a `dedup` record).
  - The checker of keyed programs keeps whole states in memory (no compact store yet), so it reaches its
    budget sooner than the 0.x checker on large programs.
- **Maps and sets (0.1).**
  - An entry's instant is stored as a time variable's is: `t + D` is not, and a timer starts at `now ± D` or at a
    stored instant without an offset.
  - Each entry's instants and timers are clocks of the zone: a map of N entries with an instant and a timer each
    adds 2N clocks, and comparing the instants of two entries splits the zone on each pair.
  - Maps do not nest, and a collection cannot be sent, passed to an external or written in a property.
  - A loop whose body does not commute costs up to n! orders for n entries; the commuting test is syntactic, so a
    body that commutes for a reason the syntax does not show (two writes that happen to agree) is explored in
    every order.
