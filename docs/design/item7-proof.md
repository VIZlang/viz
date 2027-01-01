# Item 7: acceleration of periodic timers (PO10): the proof

The proof document of item 7 of the 0.2 design (docs/design/0.2-design.md, "Acceleration of periodic timers", obligation
PO10). It defines when a timer that re-arms itself can be accelerated, proves that the accelerated zone search, explored
to the end, reaches the same discrete states, and gives the same verdicts as the search of 0.1 whenever both conclude,
and states exactly what changes in the output and what does not. **Status: reviewed, section 14 decided
(2026-12-19); milestones M1 to M5 built (section 13).**

## 1. Goal

A component that restarts a timer of the same duration in every period (a heartbeat, a poll) makes the zone search
walk period after period. docs/limitations.md states the cost: "a timer re-armed periodically inside a long
deadline costs about deadline / period zones (a 5 s poll inside 24 h is about 17,000); a year of 1 s polls exhausts
the default budget". `test/time.ts` pins it: for a poll of 5 s inside a deadline of n · 5 s, the states grow as
a · n + b. Item 7 removes that growth without changing any verdict.

## 2. The obligation

**PO10.** With acceleration, for every program:
1. explored to the end (neither search stopped by the state budget or by a violation), the search reaches exactly the
   discrete states the search without acceleration reaches; and the result (`proved`, `violation`,
   `unreachable_goal`) is the same whenever both searches conclude. The state budget (`--max-states`, the search's
   only budget: it has no time limit, docs/spec.md, "Search") can stop either one before the end, and then it is
   `inconclusive`, a resource limit and not a result; a verdict that the search without acceleration reaches within the
   budget is not lost (section 8, Proposition D); a search stopped early, by the budget or at a
   violation, has reached only part of those states, and the two parts may differ;
2. every counterexample is a run of the program that `viz run` replays;
3. what differs in the output is exactly the list of section 8, and with acceleration off (the default, Q1) nothing
   differs, byte for byte (PO18).

## 3. Setting

The zone search of 0.1 (docs/spec.md, "What the checker explores with time"; `check/keyed.ts`, `expand`; and
docs/design/at14-proof.md) stores pairs (s, Z): a discrete state s, with its clock handles in canonical order, and a
closed, extrapolated zone Z over its clocks. To expand (s, Z), it checks s, lets time pass (`elapse`: every clock
grows within the invariants of s), checks the alarms of timed properties on the elapsed zone, then runs every
enabled action; each run is a successor (s′, Z′), split on the atoms of G* (D2) and normalized (restricted,
extrapolated with M, renamed). A successor whose zone is inside a stored zone of the same discrete state is dropped
(inclusion, D3). The search is breadth-first in a fixed order.

A timer T with lag L fires at some instant in [deadline, deadline + L] (docs/spec.md, "Time"). `start T after P` in
T's own handler re-arms it at the step's instant plus P. Write τ for the time since T was last armed: T fires when
τ ∈ [P, P + L], and τ ≤ P + L is an invariant of every state where T is armed.

**A periodic cycle.** At a discrete state s with T armed, a run ρ of the action "T fires" (with fixed external
results, watch and order choices) is a *periodic cycle* when:
- (C1) its successor's discrete part, in canonical form, is s, with T's handle in the same canonical position;
- (C2) its clock operations (`ZoneClock.log`, the `make` and `bound` records) are exactly: T's due guard, the
  deactivation of T's old clock, and one `make` of T's new clock at offset P; no other clock is made, reset, guarded
  or compared; and every canonical position of a clock but T's holds the same clock in the successor as in s, so no
  time variable, entry instant, property instant, contract timeout or date clock changes. The log alone does not show
  this (found in M1): a handler that exchanges two time variables (`x = u  u = w  w = x  x = none`) makes, resets and
  compares nothing, and leaves the canonical discrete part as it was, while the clocks of u and w change places and
  Lemma 1 fails; the clocks are therefore compared one by one;
- (C3) the split on G* gives one piece (it does by C2: no stored instant changes);
- (C4) P > 0. A timer re-armed with `start T after 0ms` (allowed by the language) is never a periodic cycle: with P =
  0 every iterate of Lemma 1 starts at delay 0, the bound M / P of Theorem B's search is not defined (and with L = 0
  so is n₀ = ⌈P / L⌉), and the cycle is left to the ordinary search, which handles it with inclusion as in 0.1 (with L
  = 0 the iterate is the zone R itself and is dropped at once; with L > 0 each iterate widens the delay by L, and the
  search pays about M / L of them, as without acceleration).

In words: the timer fires, re-arms itself for P, and leaves everything else as it was. A heartbeat whose send leaves
the discrete state unchanged (its protocol state loops) is a cycle; a heartbeat that counts its periods, or appends to
a queue, is not, since the discrete state grows. The other clocks of s are written y = (y_1, …, y_r).

## 4. Lemma 1: the iterations in closed form

Let R be a set of valuations at s with τ = 0 (just after T was armed) and y ∈ S. Write Post(X) for the valuations
after one traversal of the cycle from X (time passes, T fires, T re-armed), restricted to the invariants of s; Inv for
those invariants on y (each of the form y_i ≤ b_i).

**Lemma 1.** Post^j(R) = { (τ = 0, y + d·1) : y ∈ S, jP ≤ d ≤ j(P + L), y + d·1 ∈ Inv }.

*Proof.* By induction on j. One traversal lets time pass by d₁ with τ going from 0 to d₁ ∈ [P, P + L] (the guard and
the invariant of T; by C2 no other clock is guarded), adds d₁ to every y_i, and resets τ to 0. The sum of j amounts
each in [P, P + L] ranges over [jP, j(P + L)], every value being reached (the interval sum of intervals). The
invariants are upper bounds on clocks that only grow during the cycle (C2: none is reset), so if y + d·1 satisfies
them, every intermediate y + d′·1 with d′ ≤ d does too: checking them at the end is checking them all along. ∎

So the j-th iterate differs from the first only by how much time has passed, an interval of width jL.

## 5. Theorem A: the tail is one zone

**Theorem A.** Let L > 0 and n₀ = ⌈P / L⌉. For every n ≥ n₀,
⋃_{j ≥ n} Post^j(R) = { (τ = 0, y + d·1) : y ∈ S, d ≥ nP, y + d·1 ∈ Inv },
which is a zone: R with every clock delayed by at least nP, within Inv, then τ reset to 0.

*Proof.* By Lemma 1 the union is the same set with d ranging over ⋃_{j ≥ n} [jP, j(P + L)]. Consecutive intervals
overlap or touch iff (j + 1)P ≤ j(P + L), that is iff j ≥ P / L. So for n ≥ n₀ every interval from the n-th on meets
the next, and the union is [nP, ∞). The set is then the image of a zone by a delay with a lower bound, an
intersection with Inv and a reset, each of which maps zones to zones (DBM operations: shift by nP, `up`, constrain,
reset). ∎

**Why not from the first iteration.** For j < n₀ the intervals leave gaps, and the gaps can matter. The accelerated
search (section 7) computes a tail from R₁, the zone just after T's first firing, so a tail started at n adds the
iterates from T's (n + 1)-th firing on, at delays d ≥ (n + 1)P from T's first arming; the example must therefore
place the gap that matters after the second firing. Take P = 10 s, L = 50 ms (the lag of every timer), and a second
timer Y armed with T, due after 30.16 s, so that Y fires in [30.16, 30.21]. T's third firing comes in [30, 30.15], so
it always precedes Y: when Y fires, τ ≤ 0.21 s. Y's handler starts a timer Z after 7 s; in that new state, T's
handler sends `Late` unless Z has fired. Concretely, T fires next at least 9.79 s after Y, while Z fires at most
7.05 s after Y, so `Late` is never sent. A tail started at n = 1 (the union of Post^j(R₁) for j ≥ 1, the gaps filled:
d ∈ [2P, ∞) from T's arming, within Y's invariant d ≤ 30.21 s) contains d = 25 s, a firing of T that no run has (the
real second and third firings lie in [20, 20.1] and [30, 30.15]); from it Y fires at τ ∈ [5.16, 5.21] s, T fires
again at most 4.89 s later, before Z, and `Late` is sent: a spurious violation. (A gap between the second and the
third firing exists because 3P > 2(P + L).) Theorem A fills no gap: its tail starts at n₀ = ⌈P / L⌉ = 200, at
delays d ≥ 201P = 2,010 s, where Y's invariant leaves it empty. For the search to compute a tail there at all,
something else must be possible at s from the start: a client that may send at any time. Without one, (s, R₁) is
pass-through until Y is due, and the search jumps there by Theorem B (found in M2, when G2 was built: as first written
the example never reached Theorem A).

**L = 0.** With no lag the intervals are points jP and never merge: Theorem A gives nothing, and Theorem B is the
only acceleration (section 6).

**A tail beyond M.** n₀P is about P² / L: for a period of 30 days and a lag of 1 ms it is beyond the exact integers. Let
σ be the largest offset of an instant in the future, so that every clock x of a stored zone, shifted (x + σ), is at least
0, and every constant it is compared with, shifted, is at most M (`timeConstants`). When n₀P > M + σ, the tail is
computed with the lower bound D₀ = M + σ + 1 in place of n₀P, and the stored zone is the same.

*Proof.* Let c be any lower bound with c ≥ D₀, and T_c the set of Theorem A with d ≥ c. If s has an invariant y_i ≤ b_i on
another clock, then b_i + σ ≤ M and y_i + σ ≥ 0 for y ∈ S, so y_i + d ≤ b_i needs d ≤ M: T_c is empty for every such c.
Otherwise T_c is not empty, and its bounds, in the closed matrix, are: y_i − y_j, those of R for every c; 0 − y_i ≤ −(c +
the least y_i of R), and nothing above y_i; τ's clock fixed at −P; and between y_i and τ's clock, the same two moved by
P. Shifted, the lower bound of y_i is at least c > M, and that of y_i minus τ's clock at least c + P − σ > M. Extra_M
replaces every lower bound beyond M by "> M", whatever it was, so the extrapolated matrix does not depend on c. The atoms
of G* are over pairs (y_i, y_j), the same for every c. ∎

### 5.1 The theorem and the forms added since it was written

The proof was written before the clock of dates, named zones, the request clauses and durations in fields could meet a
periodic timer. Theorem A uses three facts about s: the only clock the cycle resets is T's; the cycle guards no other
clock; and what bounds the other clocks while time passes are upper bounds (Inv). Its place in the order (right after R₁,
section 7) uses only that a tail is a successor like any other. For each form:

| Form | Clocks and bounds it adds at s | Theorem A |
|---|---|---|
| dates (`date`) in variables, messages and maps, in a program with no clock of dates | none: a date is a value of the discrete state | holds as written; a cycle that changes a date fails C1 |
| a clock of dates: a program that reads `now(D)` or starts a timer at a date, in any handler, or whose contracts have a window `D[a..b]` on a field of a message | for each such type, the end of the unit, x_D ≤ 0; every step but a boundary first requires `now` < that end | **left out, by C2**: T's firing records that guard before its due guard, so its log has more than two operations. No firing in such a program is a cycle: no tail, no jump, no key `acceleration` (O3) |
| named zones | the same clocks, with units of different lengths; only through a type that has a clock of dates | as the two rows above |
| request clauses (item 9), `request Req -> … within D else T` | none of their own: a clause is the property `respond … within D`, whose clock is made when the request is taken. Its bound is an **alarm**, not an invariant (no lag is added), and the reply `T` comes from a timer of the component, which is an invariant as every timer | holds as written. The clock is one of the y_i: the cycle neither makes nor reads it, or its log shows it (a cycle that takes a request or replies also changes the protocol's state: C1). The alarm is checked on the tail's elapsed zone, as on every stored pair's (section 7, "Checks and alarms") |
| the other parts of item 9: reads, senders, `allow` | none: a read is an action of the environment, or a function of the discrete state checked on arrival | holds as written: Theorem A puts no condition on the other actions of s. A read that a property names keeps s from being pass-through (Theorem B) |
| durations in fields (F3) and in messages | none; `start T after m[k].p` gives T the period P = the field's value | holds as written: the value is part of s, and by C1 the successor's is the same, so every period of the chain is the same P. Two values are two discrete states, each with its cycle and its n₀. The values are among the constants of M and σ. `start T after 0ms`, or a field whose value is 0, fails C4 |
| timelines | none: a program with a timeline and time is refused | does not arise |

A contract timeout, and a timer of a map's entry, are invariants y_i ≤ b_i as the proof has them. `start T at u` (a stored
instant) either compares u with `now` or keeps u's clock, and fails C2.

So the theorem holds as written wherever the detection lets it apply, and the one form it does not cover is left out by a
condition that was already there.

## 6. Theorem B: periods where nothing else can happen

**Pass-through.** A stored pair (s, X) is *pass-through* for a cycle ρ when, from the elapsed zone of X: every run of
every action enabled at s is disabled or is ρ; no alarm of a timed property can pass; and s itself passes its checks
(it does, or the search has already stopped at its first visit, since the checks of s are discrete).

**Lemma 2 (monotony).** Along Post^j(R), the condition "some action other than ρ, or some alarm, is possible" is
monotone in j: once it holds, it holds for every larger j for which Post^j(R) is not empty.

*Proof.* At s, the actions other than ρ are either enabled independently of clocks (a message of the environment, a
fault: then they are possible for every j and s is never pass-through) or guarded by a lower bound on a clock (a
timer or timeout due, a boundary of a date clock, an alarm x > b). By Lemma 1 the upper bound of each y_i in the
elapsed zone of Post^j(R) is non-decreasing in j (it grows by P + L per period until an invariant caps it), so a
lower-bound guard that can hold at j can hold at j + 1. ∎

**Theorem B.** Let R be the successor of a cycle (τ = 0), with (s, R) pass-through, and let m be the least j ≥ 1
such that (s, Post^j(R)) is not pass-through (m = ∞ if there is none). Then replacing the chain (s, R),
(s, Post^1(R)), …, (s, Post^{m−1}(R)) by the single successor (s, Post^m(R)) changes no reachable discrete state and
no verdict.

*Proof.* For 0 ≤ j < m, the only successor of (s, Post^j(R)) is (s, Post^{j+1}(R)) by ρ, and none of these pairs
fails a check or an alarm. So the discrete states reachable through the chain are s and those reachable from
(s, Post^m(R)), and every violation through the chain is one from (s, Post^m(R)). If m = ∞, the chain reaches only s,
and the cycle's successor can be dropped. An empty iterate is pass-through only vacuously, and Lemma 2's monotony
holds only over non-empty iterates, so m is found by two binary searches over j with Lemma 1's closed form, not by
walking the chain. First e, the least j ≥ 1 with Post^j(R) empty (e = ∞ if there is none within the search's bound):
emptiness persists for larger j, since Post^{j+1}(R) = Post(Post^j(R)) and Post(∅) = ∅, so "Post^j(R) is empty" is
monotone in j and the search for e is exact. Then m, over [1, e − 1] only, where every iterate is non-empty and "not
pass-through" is monotone (Lemma 2); if no j < e is found, m = ∞: the chain ends at e, which holds no valuation, so
nothing follows it. Each search takes O(log(M / P)) zone operations (P > 0 by C4). ∎

Theorem B holds for every L, including 0.

**The bound of the searches.** Both run over [1, N] with N = ⌊M / P⌋ + 1, so NP > M. Every clock of R, shifted, is at
least 0, so in Post^N(R) and after it every clock but T's is above every constant of a guard, an alarm or an
invariant. If Post^N(R) is not empty, no other clock has an invariant, so e = ∞; and if it is pass-through, no guard or
alarm on another clock is left to become possible, so m = ∞. An iterate whose largest delay j(P + L) is above M is
computed without that upper bound: by the same argument its guards, alarms and invariants, and its extrapolated zone,
are the same, and the products stay within exact integers.

## 7. Theorem C: the accelerated search is exact

**The accelerated search.** When the expansion of (s, Z) finds a run ρ that is a periodic cycle, with successor
(s, R₁) (R₁ has τ = 0), it emits, in this order:
1. if (s, R₁) is pass-through: (s, Post^m(R₁)) in place of (s, R₁), with m as in Theorem B, and nothing else for ρ
   (nothing at all if m = ∞);
2. otherwise (s, R₁) as before and, if L > 0 and the tail holds more than four periods, the tail
   (s, ⋃_{j ≥ n₀} Post^j(R₁)) right after it (Theorem A).

Either new successor is reached from (s, Z) by ρ's own firing (from Z to R₁, with its delay and guard as in 0.1)
followed by m further periods (a jump) or by j ≥ n₀ further periods (a tail): j + 1 firings of T in all, which is
what the expansion of a counterexample (section 8) emits.

Each is normalized (extrapolated with M, renamed) and stored by inclusion, as every successor is. The iterates
Post^j(R₁) with j < n₀ are found by the ordinary search, one period per level; every later iterate is inside the
tail and is dropped by inclusion, and so is every tail computed from them.

**When a tail is left out.** The tail holds the periods n₀, n₀ + 1, … up to the last j with Post^j(R₁) not empty, which
an invariant of another clock sets. It is emitted only when n₀P ≤ M + σ, and Post^{n₀ + 4}(R₁) is not empty, that is,
when a delay d ≥ (n₀ + 4)P is within Inv (by Lemma 1, d = jP is the least delay of the j-th iterate, so the j-th is not
empty iff some d ≥ jP is within Inv). The first condition leaves out a tail that starts beyond the constants: a delay
above M + σ puts every clock but T's above M, so the iterates from about the (M + σ) / P-th on are one zone once
normalized, and the ordinary search ends the chain there by inclusion, no later than at the n₀-th period. This is a rule
of cost (section 9), and any rule in its place is as exact: without the tail, (s, R₁) is stored, or inside a stored
zone, as in the search of 0.1, and its expansion finds Post^1(R₁) by ρ, the expansion of that one finds Post^2(R₁), and
so on, so every iterate is covered as in 0.1. Theorem C's proof uses the tail only where it is emitted.

**Theorem C.** Explored to the end, the accelerated search reaches exactly the discrete states of the search of 0.1;
and a violation is reachable in one iff it is in the other, so each reports a violation iff the other does whenever
both conclude (a search stops at its first violation, so the states the two have reached by then may differ).

*Proof.* AT14 proves the search of 0.1 exact with two facts: every concrete run is covered by stored zones
(soundness), and every valuation of a stored zone is ≈-equivalent to a valuation that a concrete run reaches
(completeness), where ≈ is AT14's time-abstract bisimulation (regions up to M and the atoms of G*, its Lemma 1).
Both carry over.
- *Soundness.* A concrete run that traverses the cycle j times from a valuation of R₁ is at a valuation of Post^j(R₁).
  If j < n₀, or if the tail was left out, it is covered as in 0.1; if j ≥ n₀ it is in the tail (Theorem A). In case 1, a
  run in the chain can only continue by ρ until it reaches Post^m(R₁) (pass-through), which is stored. Inclusion drops
  only zones inside stored ones, which AT14's D3 argument covers (every operation, the new ones included, is monotone
  for inclusion: a delay with a lower bound, an intersection, a reset).
- *Completeness.* Let v be in the tail. By Theorem A, v ∈ Post^j(R₁) for some j ≥ n₀, so some u ∈ R₁ reaches v by j
  traversals of ρ. R₁ is a stored zone, so u ≈ u′ for a valuation u′ a concrete run reaches (AT14). ≈ is a
  bisimulation for every operation of a step (AT14, Lemma 1), so from u′ the same j traversals reach a v′ ≈ v. The
  same holds for Post^m(R₁) in case 1, with j = m. After the normalization, AT14's Lemma 2 (the stored zone lies
  between its piece and the piece's ≈-closure) applies to the tail as to any piece, and ≈ is transitive. So every
  valuation of a stored zone is ≈ to a concretely reached one, and every discrete successor the search shows from it
  is shown by a concrete run.
- *Checks and alarms.* The checks of s are discrete. An alarm can pass from the tail's elapsed zone iff it can from
  some Post^j(R₁), j ≥ n₀ (the tail is their union, and elapsing distributes over a union).
- *Termination.* The tail and Post^m(R₁) are normalized with the same M, so there are still finitely many stored zones
  per discrete state. ∎

## 8. What changes, and what does not (PO18)

**With acceleration off** (the default, Q1): the code path is not entered; every output is 0.1's, byte for byte. The
regression gate runs the corpus at 0 differences.

**With acceleration on**, for every program:

| | Same | May differ |
|---|---|---|
| result | `proved`, `violation`, `unreachable_goal`: the same (Theorem C) | a search that ran out of its budget without acceleration may now finish (`inconclusive` becomes a verdict); never the reverse (Proposition D, below) |
| violation | it is a violation of the program; `viz run` replays it | which violation is reported, when several are reachable: the first found in the accelerated order, which counts a tail or a jump as one level |
| counterexample | concrete, in the trace format of 0.1, with every period as its own `timer` step | the run itself, its length, and its instants; with acceleration it is shortest in accelerated levels, not in steps |
| counts | — | `states` and `transitions`; `cut`, the first run past 12 external results of an `inconclusive`, may name another run |
| the key `acceleration` | absent with the option off, on a verdict of the search without acceleration (a counterexample, or any verdict after the accelerated search stopped at a limit), and when the search met no periodic cycle | otherwise present: `jumps` (chains skipped, Theorem B); `tails` (firings of a cycle, with something else possible in the period, whose later periods were taken as one more zone, Theorem A); `stepped` (such firings with no tail, taken one at a time: the lag is 0, O4, another deadline leaves no room for a tail, section 7 and O6, or the tail would start beyond the constants, section 7) and, when there are any of these, `note`, which says that they are not accelerated yet, and why; on a counterexample of the accelerated search, `counterexample: "accelerated"`, and the `note` says why it is that one; when both searches stopped at a limit, the `note` says that the accelerated one stopped first, and why |
| semantics, `viz run`, the generated code, the runtime | unchanged | — |

**The counterexample, concretely.** A jump or a tail is one level of the search and many steps of a run. A stored state
reached by one keeps its *skip*: the cycle (T's canonical position and P) and m for a jump, or that it is a tail. The
trace is built from the chain of stored states as in 0.1 (`violationTimed`), with three differences.

1. *Two parts for a skip.* First ρ's own firing from (s, Z), an ordinary step: its delay is solved from its recorded
   clock operations (T's due guard on its existing deadline, whichever `start` set it, and the invariants of s; the
   window [P, P + L] is not imposed, since the arming before the cycle may be for another duration: started after 100 ms
   and re-armed after 1 ms, T first fires 100 ms after its arming). It reaches R₁. Then the periods after R₁, one
   *compact step* whose delay d has the bounds of Lemma 1 measured from R₁ (d ∈ [mP, m(P + L)] for a jump; d ≥ n₀P for a
   tail), which re-arms T at its end.
2. *The number of periods.* For a jump it is m. For a tail the compact trace is solved, and j is the least integer with
   j ≥ n₀ and d ≤ j(P + L).
3. *The expansion.* The trace is built again with j ordinary firings of T in the place of the compact step, each a step
   of the component's own handler from the state before it, with its own `advance` and `timer` steps. All of its
   instants are solved together, as those of any trace. So there are j + 1 firings in all (from a freshly armed T with P
   = 1 s, L = 0 and m = 3, the destination is 4 s after the arming), and `viz run` replays it as it replays any trace
   (Q4).

*The compact trace has instants.* The violation is one of the program (Theorem C, completeness): a concrete run takes
the chain's steps, with j′ traversals of ρ after R₁ at each skip, j′ = m or j′ ≥ n₀, and the same guards after it. By
Lemma 1 its delay at the skip is within the compact step's bounds, and T was armed P after the last firing. The
invariants of s on the other clocks hold all along when they hold at the end, as in Lemma 1. So its instants solve the
compact trace.

*The expansion has instants.* Take a solution of the compact trace, with delay d at a skip. For a jump d ∈ [mP, m(P +
L)]. For a tail d ≥ n₀P, and j is least: if j = n₀, then jP ≤ d ≤ j(P + L); if j > n₀, then d > (j − 1)(P + L) ≥ jP,
since j − 1 ≥ n₀ ≥ P / L. So d is a sum of j delays in [P, P + L], and those are the instants of the j firings;
everything before and after the skip keeps its instants. The bounds of each period (T's due guard and the invariants of
s at each firing) hold by Lemma 1's proof, and T's last arming is P after the last firing, as in the compact step. The
solution of the expanded trace is the earliest one (below), at or before this one at every step.

*The same firing.* C1 compares canonical forms, so the periods of a cycle are the same only up to the names of the
values and the order of the entries: a cycle may make a value with `new` and forget the one before, put an entry back at
the end of its map, or renew the key of the entry whose timer it is. The first firing, written with the names and the
order of its own state, is then no action of the next state, or is another one. What each period repeats is the first
firing *carried* to the state it starts from.

Write x for the state that the first firing starts from, x₁ for the one it leads to, and y for a state with the stored
form of x. A state's stored form renames its opaque values by the order in which the form meets them, and its ordered
ones by their rank. Let β take the k-th name of the form in x to the k-th in y, an ordered value to the one of its rank,
and every other value to itself. It is a bijection, since both forms have as many names, it keeps the order of the
ordered values, and β(x) is y but for the order of the entries of maps and sets.

The firing is (T, κ, V, W, E): the timer; the key κ of its entry, when it is an entry's; the keys V of the entries that
the `for` loops and the aggregates whose body does not commute visit, in the order visited; the answers W to whether a `for each` starts to watch each value made; and
the results E of the externals, in the order of the calls. The firing carried by β is (T, β(κ), β⁺(V), W, E), where β⁺
is β with the k-th value that `new` makes in the first firing sent to the k-th made in y. A trace writes a choice of
`for` as an index among the entries not visited yet, in the state's own order; so each index is computed in y, from the
key.

**Lemma 3.** The carried firing is a run of the component from y, with the same calls, sends and clock operations up to
β⁺, and it leads to β⁺(x₁) but for the order of the entries.

*Proof.* By induction on the steps of the handler. An expression reads an opaque value only by equality with others, and
an ordered one by its order, and β⁺ keeps both; a value made by `new` is different from every one in the state before the
firing and from those that it made before, on both sides, so β⁺ stays a bijection.
The order of the entries is read by nothing but a loop: an aggregate whose body commutes
has the same value in every order, and any other counts as a loop whose body does not commute,
and a lookup, an insertion, a removal and the test of the capacity read keys and their number. A loop whose body
commutes makes no call and no value and gives the same result in every order, so nothing is recorded for it; any other
loop asks for each next entry, and the carried firing visits the images in the same order. An external gives E at the
k-th call by definition; a pure one gives the answer in the memo, and the memos are images. Whether to watch a value is
asked in the order in which the values are made. The timers of entries are found by the key, and the monitors compare
values by equality. So each step of the handler does on y the image of what it did on x. ∎

By C1, x₁ has the stored form of x. So β⁺(x₁), with its entries in the order that x₁ has them, is an exact renaming of
x₁, and has that form too: it is a state y for the next period, and by induction every period is the first firing
carried. The run's own state may keep the entries in another order, which only the index of a `for` sees. The order
matters to the form itself in one case: two entries with the same text but for names met first in them keep their place,
so the same state in another order can have another form. That is why the build reads the names, and at the end the
clocks, from β⁺(x₁) in the order of x₁, and not from the run's state.

The build does this: it runs the first firing again to read V and the values made, takes the names of the stored form in
each state, and checks the form after each period. For a program that forgets values each period runs under the same
notes `N` as the rest of the trace (docs/design/item9-proof.md, 6.12): each is one of its steps, so that argument covers
it unchanged.

*The firing before a skip.* The state stored after a skip is not the one that the firing leads to: its zone is moved to
the landing. So a successor is the one sought when it is a firing of a timer that re-arms itself with the cycle's P and
leaves the handles of every other clock, its discrete part is the stored one, and its zone, moved as the search moved
it, is the stored one. The landing is computed for no other successor: one that cancels T has no clock to move.

*When the run is another one.* The build first follows the run in its own order of the entries, and asks of each step
only that the state it leads to has the stored form. Two entries with the same text may then stand in another order than
in the stored state, and after the periods of a skip they often do: that state has another form, and the build goes on
from it as long as the next stored form is met. Lemma 3 does not hold from there: it needs a first firing that starts
from a state of the stored form. So a skip is written only from such a state, and when the run's is not one, as in a
skip right after another, this build has not found the search's run. It is then made again by the pairs of Lemma R
(docs/design/item3-proof.md, 9.1), which keep beside the run the same state in the order of the stored one; there every
skip starts from the stored form.

What a failure of the first build means follows from what it rests on.
- *Another build may succeed*: no successor has the next stored form; a skip starts from another form; the last state
  does not have the violation found. Each asks for the search's order of the entries, which the run need not have.
- *An error of the checker, in either build*: a period that does not run, that visits an entry not there, or that leads
  to another form (Lemma 3, once the first firing starts from the stored form); no instants for the trace, whole or
  compact (each step is one of the program from the stored zone, and the two paragraphs above); a violating step that
  does not violate when it is run again (the same step from the same state); a trace that `viz run` does not give with
  the notes `N` (it makes the same steps from the same states).
- *A bound* (below) is one on the periods and the size of the search's chain, which both builds follow; it is the result
  `inconclusive`. In 1,200 random programs with a bound of 3 and of 8 periods, the build by the pairs met it in each of
  the 456 cases where the first one did.

*The alarms.* An alarm is not an invariant: time may pass its bound. The search stops at the first stored state whose
elapsed zone passes one, but in a tail the solved run may pass it in an earlier period than the last, and with two
alarms the first that passes may be of another property than the one the search met first. The counterexample given is
then the run up to the first violation that `viz run` reports, with its property: it is a violation of the program on
that run. In a jump no alarm passes in the periods skipped (they are pass-through), and no other kind of violation can
come first: every firing but the last step of the trace is a step the search took with no violation.

*What stays as it was.* A program with a clock of dates has no cycle (section 5.1), so the start of a run at a date is
solved as before. The timer of an entry of a map is a cycle's timer as any other, by its canonical position; the handles
of an entry are found by it too. A program with collections may list its entries in another order after some periods,
and the trace after the skip is then another run to the same stored state, with its own bounds: the build repeats 2 and
3 from the trace it has just built until j is the one it was built with, so that the two arguments above speak of one
trace.

**The solver.** Every bound of a trace is on a difference of two instants, w ≥ u − c. If such a system has a solution
with every instant that the solver chooses (the steps', and those in a window) at least 0, it has a least one, which
gives every instant its smallest value at once (the pointwise minimum of two solutions is a solution), and it is the
longest path to each instant from T₀ = 0. 0.1 closed the matrix of all pairs by shortest paths, once and then again
after each instant it fixed, which is cubic in the steps: 9.7 s for 400 steps and 82 s for 800, in the plain search's
long counterexamples too. The solver now finds the longest paths over the bounds alone, in one
of two ways, below; a value that depends on itself is a cycle of positive weight, so there is no solution. The
instants are the same as before: fixing the instants in order, each at its earliest value given the ones before, gives
each the least solution's value, by induction. That order fails where an instant is raised only by the choice of 0 for
a later one, and the solver finds this case (no path to the instant starts at T₀ or at a choice made before it) and
tries the next number of decimals, as before. `test/solve-trace.ts` compares the two on random traces.

*The order of the bounds.* The least solution does not depend on the order in which the bounds are taken: a value
rises only to what a bound asks of values that are themselves no higher than the least solution's, so none goes past
it, and when no bound raises a value the values are a solution. First (`raised`) the solver takes the bounds of one
step at a time, in the order of the trace, and settles all the values before the next step. A value that rises is
looked at again with the bounds taken so far that start from it, and only with those. If a set of bounds has no
solution, some value rises for ever, or T₀ has to rise. While the bounds that last raised each value make no cycle,
each value is at most the sum of the bounds on a path of distinct instants, and every rise is of a whole tick; so
there are finitely many rises before a cycle, and the solver looks for one after every n rises, n being the number of
instants.

This is quick where a bound that goes back (a deadline armed later than another) raises the few instants before it
that are too early. It is not where each step raises all the ones before it: two timers of P + 1 and P ms that fire in
turn, the start of the second free, make it 1 ms later at each round, and 20,000 steps took 8 s. So the solver counts
the bounds it looks at, and past 16 times the number of bounds and instants it stops and starts again with the second
way.

*The second way* (`eliminated`) removes the instants one by one, each right after the last bound that names it. To
remove x, for each pair of a bound x ≥ u + c into it and a bound w ≥ x + d out of it, the bound w ≥ u + c + d is kept,
the largest of each pair (u, w). The longest path between two instants that are left is then the same as before: a
path through x enters it by one of the first and leaves it by one of the second. If x ≥ x + d with d > 0 comes up,
some cycle is positive, and there is no solution; and a positive cycle does come up, at the latest when its last
instant but one is removed, or T₀ is asked to be above itself. At the end the instants are read back, the last removed
first: the longest path from T₀ to x ends with a bound into x from an instant that was there when x was removed, whose
value is known by then. So the values are the longest paths, the same least solution, and which of the two ways ran
changes no instant.

*The cost.* An instant of the trace, or a clock (the instant of its making plus its period), is there from the first
bound that names it to the last. When x is removed, the instants left that share a bound with it are those that both
an earlier and a later step name, and those of the step at hand: at most w + 3, w being the most clocks alive at once
(T₀, the step's instant and the one before it are the others). So removing one costs at most (w + 3)² pairs, and with
B bounds and n instants the solver takes at most a constant times B + n (the first way, before it stops) plus B + n ·
(w + 3)²: for one program it grows with the steps, whatever the shape of the trace. The factor of the clocks is why
the first way goes first: with 100 timers alive, 3,000 steps take it 0.1 s and the second way 3 s. Measured: 20,000
periods, also when only the last instant needs every period to be late, and 24,000 steps whose longest path goes on
and back for every other step take 0.1 to 0.2 s, and 20,000 steps of the two timers that drift 0.4 s.

**The bound.** A trace of the accelerated search has at most 100,000 firings in its skips, in all, and their steps, as
they are given, at most 100,000,000 characters. The second bound is needed because each step shows the whole state: with
a map of 100 entries, 28,000 periods take 550 million. It is known before the periods are built: by C1 every period's
two steps, the time that passes and the firing, show the state of the first with other names and instants, so their size
is that of the first's but for the digits of a number, and the build multiplies. (On that program the estimate is
550,908,324 characters and the output has 550,774,430.) Past either bound the check answers `inconclusive` with the code
`limit.accelerated_trace`, and says that a violation was found and which bound it met: a violation is never given
without a run that `viz run` reproduces.

The cost is even per firing: 1,000 take 0.3 s, 20,000 take 1.6 s and 7.5 MB of output, 99,000 take 7.6 s and 37 MB, most
of it the steps as `viz run` prints them. With a pure external asked about a new value in each period, `viz run`
remembers every answer, and the notes `N` every value: neither is read again at each step, but looked up in an index
that passes from one state of the run to the next. One part of the cost is left that grows faster: the two lists are
copied, as blocks, at each step (O7).

A counterexample of the plain search has no such bound, and one of 550 million characters is longer than the longest
string of the platform. `viz check` therefore writes its result entry by entry, never as one string, with the same
bytes.

**When the accelerated search stops at a limit.** It can stop where the plain search concludes, in two ways. It may store
more: a tail is a zone that the plain search does not store. And it searches in another order: a jump or a tail puts the
end of a long wait one level away, so the states after it are searched before the ones that the plain search meets first.
A program with a violation in 9 steps beside a wait of 60 periods, after which a message has 41 values, shows the second
with jumps alone: the plain search finds the violation with 20 states, and the accelerated one passes a budget of 80
before it. If the message has six ordered fields, the accelerated search stops at the state that receives it
(`limit.ordered_combinations`), even with the default budget. So when the accelerated search stops at a limit (the state
budget, or a state whose next steps are more than the budget) after a jump or a tail, with no violation found, the plain
search runs with the same options and the same budget, and the output is its own:

| the accelerated search | the plain search | the output |
|---|---|---|
| explored to the end | not run | the accelerated search's: `proved`, `unreachable_goal`, or `inconclusive` past a cut run, with its counts and the key `acceleration` |
| found a violation | finds one | the plain search's, byte for byte (Q2 (b)) |
| found a violation | stops at a limit | the accelerated search's counterexample, marked; or `limit.accelerated_trace` (the bound above) |
| stopped at a limit | `proved`, or a violation (`unreachable_goal` too) | the plain search's, byte for byte: its counts, and no key `acceleration` |
| stopped at a limit | `inconclusive` | the plain search's `reason`, `code`, counts and, past a cut run, `cut`; and the key `acceleration`, with what the accelerated search did, and a `note` that says that it stopped first, and why |

If neither a jump nor a tail was taken before the limit, the search was the plain one until then: its own result is
given, and nothing runs again. The tables of the stopped search are released before the other starts, so the memory is that
of one search; the time is at most that of two, and only where the answer would have been `inconclusive`.

**Proposition D (the option loses nothing).** If the plain search, within a budget B, ends in a verdict (`proved`, or a
violation of any kind), then the check with acceleration and the same B gives the same verdict, and for a violation other
than `unreachable_goal` the same output, byte for byte.

*Proof.* The accelerated search ends in one of three ways. (1) It stops at a limit. After a jump or a tail the output is
the plain search's, which is the verdict. Before any, each successor was stored as the plain search stores it, in the same
order, so the plain search stops at the same limit, against the hypothesis. (2) It finds a violation. Before any jump or
tail it is the plain search until then, so the output is the same. After one the plain search runs with B, and gives by
hypothesis a verdict. That is a violation with a trace, and its output is given: `proved` or `unreachable_goal` would mean
that it explored to the end with no violation reachable, against Theorem C. (3) It explores to the end with no violation. By
Theorem C none is reachable, so the plain search, which ends in a verdict, explored to the end too, and the two have the
same discrete states. So the same goals are reached, and no run was cut in either: a run is cut in one iff in the other,
as a discrete successor is found in one iff in the other. The verdict is the same. ∎

The proof uses the plain search as it is, and no bound on what the accelerated one stores; whether that is ever more is a
question of cost alone.

**Q2 (b), decided**, keeps counterexamples byte for byte: on a violation, the search is re-run without acceleration
and its result reported, so the rows "violation" and "counterexample" above differ from 0.1 only when that search
exceeds the budget, and then the accelerated counterexample is reported, marked as such. A proved program, where
acceleration saves the most, differs from 0.1 only in its counts and the key `acceleration`.

**As built.** When a jump or a tail was taken, a violation is reported by the search without acceleration (Q2 (b)), byte
for byte. When that search stops at a limit first, the accelerated search's own counterexample is given, replayed by
`viz run` as every one, and marked: the result has the key `acceleration`, with `counterexample: "accelerated"` and a
`note` that says why the other search stopped and that a shorter counterexample may exist. When neither a jump nor a
tail was taken the search is that of 0.1, and it reports the violation itself. `unreachable_goal` has no trace and is
decided by exploring to the end, so it is reported by the accelerated search (Theorem C), with its own `states`. If the
search without acceleration ever concluded without a violation, the check would end as an internal error, never as a
verdict.

## 9. Effect on the search and the counts

- **Zones at a cycle's state.** Without acceleration, about min(D, M) / P per starting zone, D the time until
  something else can happen. With Theorem B (nothing else possible meanwhile): a constant per starting zone. With
  Theorem A only: at most n₀ + 1 = ⌈P / L⌉ + 1 besides the starting zone (its n₀ first iterates, R₁ among them, and the
  tail). A starting zone is a zone in which the state is entered other than by the cycle: an action that leaves s and comes
  back (a client's message) gives new ones; in the heartbeat below their number does not depend on D.
- **Examples.** The poll of `test/time.ts` (5 s inside n · 5 s, lag 0): states a · n + b today; with Theorem B, a
  constant independent of n (no message can arrive while it waits). A heartbeat of 1 s with a lag of 50 ms inside
  24 h, with clients sending at any time: 86,400 zones per starting zone today, at most 21 with Theorem A. Measured in
  M2: 116 states in all, for a deadline of 1 minute, 24 hours or 30 days (301 without acceleration for the minute,
  growing with the deadline).
- **Two periodic timers.** Each timer's deadline is an invariant of the other's cycle, due again within its own period
  and lag, so the wait never lasts to the end of the component's work, only to the other's next firing. When the tail
  from R₁ is empty or short there, the search is the one without acceleration, and its cost grows with the deadline: two
  heartbeats of 1 s with a lag of 300 ms and a client that may send at any time take 391, 871, 1,771 and 3,631 states
  inside 10, 20, 40 and 80 s, the same with and without the option. When one timer is much slower than the other, the
  tails of the faster one fit between two firings of the slower: 1 s and 30 s inside 1 minute take 76 states, and 396
  without.
- **Why a short tail is left out** (section 7). As first built, every tail that is not empty was taken. Each is a wide
  zone that the plain search does not store, expanded in its turn, and with two cycles at one state they multiply:
  timers of 3 ms and 2 ms with a lag of 1 ms inside 20 ms took 1,057 states against 468 without acceleration, so a proof
  within a budget of 1,000 became `inconclusive` (section 8, Proposition D, came later); two timers of entries took
  4,323 against 2,609. With the rule both take what the plain search takes. The least number of periods, the second
  condition of the rule, was chosen by measure, on 38 programs with one or two periodic timers and on the proved ones
  among 400 random programs of G1. The columns are the rules "more than n periods":

  | | plain | every tail | n = 1 | n = 2 | n = 3 | n = 4 | n = 6 | n = 8 |
  |---|---|---|---|---|---|---|---|---|
  | states of the 38 programs | 9,493 | 11,887 | 9,440 | 8,234 | 8,464 | 8,647 | 8,788 | 8,973 |
  | the most, against the plain search | 1 | 2.86 | 1.51 | 1.11 | 1.00 | 1.00 | 1.00 | 1.00 |
  | random programs with more states than the plain search | 0 | 1 | 1 | 1 | 1 | 0 | 0 | 0 |

  The random programs are those of the generator before it had longer waits (section 12); with them, 400 give one
  program with more states for every tail and for n = 1, and none from n = 2 on. Four is the least with which none of
  these programs takes more states than without acceleration. It is a measure, not a proof. The first condition
  of the rule came after it, from one directed program of G1, with one timer, that took 166 states against 154: its n₀P
  is beyond the largest constant. With it that program takes 154. The rule
  costs a constant: a wait of at most four periods past the n₀-th is walked one period at a time.
- **The ratio P / L.** The zones of Theorem A grow with it: a period of 30 days with a lag of 1 ms has n₀ = 2.6 · 10⁹,
  and gains only from M, past which the iterates are one zone as in 0.1.
- **The cost of the detection.** Checking C1 to C4 reads the run's clock log and compares the canonical discrete key,
  which the search computes anyway; the binary search of Theorem B costs O(log(M / P)) zone operations per jump.
- **Programs without a periodic cycle** take no new path: their states and counts are unchanged even with
  acceleration on.

## 10. The generated code and the runtime

Acceleration is a way of searching; the semantics does not change. The generated code and the runtime run every
period: each firing is a step, committed by the durable runtime (item 1) like any visible step, and re-armed after a
restart from the stored deadline (`reschedule`). PO17 is not touched: it validates the handlers against the
interpreter, and the interpreter's step function is the one acceleration composes. The trace checker of item 2
replays the runtime's log period by period. A proved verdict obtained with acceleration rests on exactly the
assumptions of the same verdict without it.

## 11. The assumption ledger

| Id | Assumption | Side | How it is reported |
|---|---|---|---|
| T-LAG | Each firing of T comes within [deadline, deadline + L]: Lemma 1 sums exactly these windows, period after period | monitored, unchanged from 0.1 (timer lag) | the lag breach, through `onBreach` (item 8), at the first late firing |
| T-ARM | `start T after P` arms T at the step's instant plus P, in the runtime as in the model, so periods add up as in Lemma 1 (no drift correction, no catching up of missed periods) | proven: the runtime runs the generated handler (PO17) and the shared timer code | — |
| AT14 | The search of 0.1 is exact: Lemmas 1 and 2, the monotony of Lemma G and the theorem of docs/design/at14-proof.md | proven there, the region closure of Extra_M included (its Lemma F), and checked on the code by `test/extrapolation.ts` | — |

Acceleration adds no assumption: T-LAG is the lag every timed verdict of 0.1 already rests on.

## 12. Gates and mutations

- **G1. Differential.** `test/differential/run-timed.ts` gains a generator of periodic programs: a timer re-arming
  itself (lags from 0 to 3 ms, periods up to 3 ms, first armed for its period or for another duration), other timers,
  contract timeouts, timed properties, environment messages, and handlers that sometimes break C1, C2 or C4 (counting
  periods, storing `now`, a period of 0 ms). On 3,000 seeds: the same result with and without acceleration; on proved
  programs the same reachable discrete states (`opts.discrete`); on violations, both counterexamples replayed by
  `viz run`. Since M2 the generator also takes the forms of section 5.1 that keep their cycles: a period held in a
  variable or in the entry of a map, and a request clause.
- **G2. The gap example of section 5**, scaled to small constants (P > 2L, Y due just after T's latest third
  firing), with a client that may send at any time: proved with and without acceleration; and with Theorem A forced to
  start at n = 1 from R₁, it must report the spurious `Late` (the gate shows the test can fail).
- **G3. The cost.** The poll of `test/time.ts`: with acceleration, the same `states` for n = 10, 20 and 40; a 1 s
  heartbeat with a 50 ms lag over 24 h with a client that may send at any time: at most ⌈P / L⌉ + 1 zones at the
  cycle's state besides the starting one, and a verdict within the default budget. Two periodic timers: the states of
  the search without acceleration when no tail fits, never more, and their growth with the deadline (O6); fewer when one
  timer is much slower than the other.
- **G4. Regression.** The corpus at 0 differences with acceleration off; with it on, the same results, and the
  differences listed by field (counts, counterexamples), for the owner.
- **G5. Counterexamples.** Every violation of G1 and G3 with acceleration on is replayed by `viz run`, including
  traces with thousands of periods.
- **Mutations**, each of which must fail a gate: n₀ computed with ⌊ ⌋ instead of ⌈ ⌉ (G1, G2 at their boundary cases);
  the tail started at n = 1 (G2); acceleration applied when the cycle also stores `now` in a variable (G1); when an
  environment message is enabled at s, for Theorem B (G1); the invariants of the other clocks not applied to the tail
  (G1, with a second timer); Theorem A applied with L = 0 (G1); a cycle with P = 0 accelerated (G1); the alarms not
  checked on the tail (G1, with a `respond … within`); j chosen below n₀ in the expansion of a counterexample (G5: the
  replay fails); the first firing (from Z to R₁) left out of the expansion of a jump or a tail (G5: the replay fails
  or reaches another state); the first firing's delay solved in [P, P + L] instead of from its recorded guard (G5,
  with a first arming other than P: the solver finds no instants or the replay fails); Theorem B's search for m run
  over every j, with an empty iterate read as pass-through (G1, with a second timer that can fire only from the first
  iterate's elapsed zone and whose invariant empties every later iterate: its firing is lost).
- **Built in M1** (`test/accelerate.ts`, and `run-timed.ts --periodic` with `generate-periodic.ts`): Lemma 1 against
  the periods one at a time on random zones, G1, G3's poll, and the mutations that M1's code carries: `now` stored, an
  environment message, P = 0, m over every j, and, for Theorem B, the invariants not applied to an iterate and the
  alarms not in the pass-through test; beyond the list: the clocks not compared (an exchange), the discrete part not
  compared, other external results taken as the cycle, a cut run ignored, the lag counted once, and m + 1 for m. An
  ignored *send* of the environment alone changes no verdict (it commutes with the cycle, and the state after it has
  the delivery enabled), so the environment's mutation ignores sends and deliveries. C3 is checked, and follows from
  C2, so no mutation of it can show.
- **Built in M2** (the same files): the tail against the iterates, point by point on random zones, and the zone of a tail
  beyond M (section 5); G1 complete; G2, in small constants and in its own numbers; G3's heartbeat, with the zones at the
  cycle's state counted; the forms of section 5.1, those left out included; and the mutations of Theorem A: n₀ rounded down;
  the tail from the first period; the tail counted from the firing before R₁; a tail with a lag of 0; the invariants not
  applied to the tail; the alarms not checked on it; the tail in place of R₁ instead of after it; T's clock not at its reset;
  a bound smaller than M + σ + 1 for a tail beyond M; and a violation found after a tail reported by the accelerated search.
  Two change no verdict, only the cost, and G3's heartbeat catches them: no tail, and a tail with its first period only.
  n₀ rounded down shows only when R₁ is narrower than the lag: after a fresh arming R₁ already spans [P, P + L], and the
  union is one interval one period earlier; so its program makes T fire at one instant. Three changes were tried and
  show in no verdict, no discrete state and not in the heartbeat's cost: the tail stored without its normalization (a
  tail's constants come from stored zones, so there are finitely many either way, and Extra_M only merges them), the
  tail before R₁ (the order of two successors), and the atoms of G* not intersected again
  (AT14, 4.4: with this M the extrapolation keeps the atoms by itself, so there is no program that shows it).

- **After M2's review.** `tails` counts only tails taken, and the gates that ask for enough programs with one
  (`run-timed.ts --periodic`, `test/accelerate.ts`) count those: with no tail ever stored they fail, which a mutation
  holds. Half the programs of the generator have waits 12 ms longer, so that enough of them have room for a tail. Each
  directed program states its verdict and what the accelerated search must do in it. The rule of section 7 is compared
  with the periods of the tail on random zones. The mutations of Theorem A run with the rule off, so that they show on
  short deadlines too; the checker with the rule off and nothing else changed must agree with the plain search on every
  program, which also holds that the rule is one of cost alone.

- **Built in M3** (the same files, and `test/solve-trace.ts`): G5. For every violation of G1 found after a jump or a
  tail, the accelerated search's own counterexample is built as well (the option `ownTrace`, for tests), and `viz run`
  replays it inside the check; `run-timed.ts --periodic` asks for enough of them with periods skipped. Directed
  programs: a value made with `new` in each period, one also asked about, two bounds that pass in one tail, a first
  arming other than P, an entry put back in each period; a jump and a tail of about 5,000 periods, and one past the
  bound. Mutations: one period less than the delay needs; a tail's delay with no lower bound; the first firing counted
  as a period; its delay solved in [P, P + L]; the names of the first firing kept; another bound that passes first
  refused; and the first number of periods of a tail kept. A j below n₀ alone cannot show: j is the least with d ≤ j(P +
  L), and d ≥ n₀P > (n₀ − 1)(P + L) for a tail, so it is at least n₀ already.

- **After M3's review.** The expansion repeated the action of the first firing as it was written, where the periods are
  the same only up to names and the order of the entries: the statement is now "The same firing" (section 8, Lemma 3).
  The generator has, with `beside`, the forms that show it: a map, a set, a `for` whose order matters, the timer of an
  entry, with the same key or a new one each period, a value of `new`, a pure external asked about it, and a `for each`
  that may watch it. `run-timed.ts --periodic` checks one seed in four with one to three of them, beside the program
  without, and asks for enough counterexamples expanded with each: a map 22, a set 15, an order of `for` 13, the timer
  of an entry 26, a new key of it 19, a value of `new` 31, a pure external 9, a `for each` 7, over 3,000 seeds. The
  checker before the correction fails 42 of 1,000 of these programs. Directed programs hold each part of the firing,
  with a mutation for each: the landing computed for a successor that cancels the timer, the key of the first firing,
  the first firing's places in a `for`, no answer to whether to watch, other external results. Also: the delay of a tail
  in tenths of a ms; the bound on the periods of two skips together; the bound on the size of the steps; 8,000 periods
  that ask about a new value each; a trace of 20,000 periods each as late as it can be, which takes the solver a minute
  when it goes through the bounds in one direction only; and instants of two and three decimals.

- **After the review of the whole.** A skip right after another could start from the run in another order of the entries
  than the stored state's, and ended the check in an internal error; it now asks for the build by the pairs ("When the
  run is another one", section 8). The generator has a family for this shape (`generateInTurn`): two timers whose
  periods are skipped one after the other, entries of equal text, and both timers put them in another order.
  `run-timed.ts --periodic` checks one seed in eight with a program of it: over 3,000 seeds, 375 programs, 181 of them
  with two skips and a counterexample that only the pairs build. The checker before the correction failed 14 of its
  first 300. The other gates that were missing, each with a mutation: the key `acceleration` is there exactly when a
  periodic cycle was met, and says what the search counted, in every comparison and over the corpus (G4 is now in
  `test/accelerate.ts`); a counterexample is the exception, as docs/spec.md says: it has the key only when it is the
  accelerated search's own, so one after firings that were only stepped has none; with two searches, the time is that
  of both and the tables of the first are released; a memo of 80 answers is found again and shared without a write
  (`test/linear.ts`); the command prints a counterexample longer than a string may be (`test/cli.ts`, with a smaller
  limit on strings); and a trace whose longest path turns back at every other step (`test/solve-trace.ts`). The least
  counts of `run-timed.ts --periodic` are held from 3,000 programs on; a run of fewer says that it does not hold them.

- **After the second review of the whole.** The solver of the instants has two ways and a proven bound (section 8):
  the shape above was quadratic in the one it had, as another was in the one before. `test/solve-trace.ts` runs each
  way alone against the direct solver, with a mutation for each part of the second. The counts of the key are compared
  in the marked counterexample and when both searches stop; the time of both is checked where the first finds a
  violation; the directed programs say which counterexamples are built by the pairs, and no other may be; G4 runs with
  300 states too; and `test/shard.ts` holds that the least counts of `run-timed.ts --periodic` are enforced. Each has
  a mutation that passed every gate before.

- **Built in M4.** G4 over the corpus of this repository (69 programs of the examples, the conformance cases and the
  exactness cases, 26 of them with time), with the default budget and with 300 states: every output is the same with the
  option and without it, byte for byte. No program of the corpus has a periodic cycle, so the corpus shows that the
  option changes nothing without one, and nothing about the acceleration itself: that rests on G1, G3 and G5. Over 3,000
  random programs with a periodic timer, `run-timed.ts --periodic` agrees on every one. What differs in programs with a
  cycle is what section 8 lists: `states`, `transitions`, the key `acceleration`, and the marked counterexample when the
  budget ends the other search.

- **Built in M5.** *The gate of Proposition D* (`compareBudgets` in `differential/periodic.ts`): a program is checked
  with budgets around the number of states that the plain search needs (half of it, one less, that number, 2 and 6 more,
  and 1.3 times it), with and without the option. Each verdict of the plain search must be given, byte for byte when the
  accelerated search stopped; when both stop, the result must be the plain one's, with the note. It runs on two programs
  made for it (section 8: many values, too many orders), on the directed programs and 130 seeds in `test/accelerate.ts`,
  and on one program in four of `run-timed.ts --periodic`: of 750, 19 have a budget where the accelerated search alone
  stops. Before M5 each was a violation lost. Four mutations: no second search after the budget, or after another limit;
  one only after a tail; and nothing said when both stop. With every tail taken, the proof of 468 states above is kept
  within a budget of 468. G1 still fails if the accelerated search stops where the plain one does not, within its own
  large budget: the second search must not hide the cost of the first. *The first condition of the rule of section 7*:
  its program must take what the plain search takes, and a mutation removes the condition (166 states against 154). *The
  corpus* has a program with a periodic timer, `test/conformance/cases/heartbeat`, with a jump, a tail and firings one
  at a time: G4 over the 70 programs, 27 of them with time, gives the same output for every other program, and for this
  one, with either budget, 54 states against 102, 98 transitions against 189, and the key `acceleration`.

## 13. Milestones

| | Milestone | Content |
|---|---|---|
| M0 | This document reviewed, section 14 decided (2026-12-19) | — |
| M1 (built, 2026-12-21) | Detection and Theorem B | the cycle test (C1 to C4) on the clock log, the pass-through test, the closed form of Lemma 1 and the binary search for m, the option of Q1; G1 (the pass-through part), G3's poll |
| M2 (built, 2026-12-23) | Theorem A | section 5.1; the tail, its normalization and its place in the order; G1 complete, G2, G3's heartbeat |
| M3 (built, 2026-12-23) | Counterexamples | the solver's delay variable, the expansion into periods, Q2's re-run without acceleration on a violation (and the marked fallback); the solver by longest paths; G5 |
| M4 (built, 2026-12-23) | Regression and documentation | G4's list for the owner (section 12); docs/spec.md ("What the checker explores with time") and docs/limitations.md (the cost entry rewritten with the new bounds) |
| M5 (built, 2026-12-23) | Nothing lost, and the corpus | Proposition D and its gate (section 8); no tail beyond the constants (section 7); a program with a periodic timer in the corpus |

M1 alone removes the growth of every program in which nothing else can happen between periods; M2 adds the programs
with clients that may send at any time.

## 14. Decisions for the owner

**Decided by the owner (2026-12-19):** Q1 as recommended, (a): an option (`--accelerate`), off by default; turning it on by default later only with a reviewed regression update. **The other questions, decided by the owner (2026-12-19) under the condition that each obeys the principles of the design, each as recommended:** Q2 (b), Q3 (a) in 0.2, with (b) and (c) as the open items O1 and O2, Q4 (a), Q5 (a).

- **Q1. Off or on by default.** (a) An option (`--accelerate`, `accelerate: true`), off by default, as `--max-orders`
  of item 11, so PO18 holds unchanged with the default options; turning it on by default later is a breaking change
  with a reviewed regression update (O5). (b) On by default now, with that regression update. Impact: (a) changes no
  existing output and lets agents opt in where the cost bites; (b) helps every timed program at once and changes
  counts and some counterexamples in the corpus. **Recommended: (a)** now, (b) after a release of use.
- **Q2. Counterexamples with acceleration on.** (a) The accelerated search's own counterexample (section 8); (b) on a
  violation, re-run the search without acceleration and report its result, so a violation is 0.1's byte for byte
  (falling back to (a), marked, if that search exceeds the budget). Impact: (a) is fast and always replayable, but the
  trace can differ from 0.1's; (b) keeps violations stable for an agent comparing runs, at the cost of the plain
  search on violated programs only. **Recommended: (b)**: a proved program, where acceleration matters most, pays
  nothing, and a violated one gets the shortest trace.
- **Q3. Which cycles.** (a) One action of one timer (C1 to C3), as here; (b) also cycles of several actions (a poll
  that sends and is answered), whose delay window is a projection of a zone and still an interval; (c) also cycles
  that reset other instants (`last = now`). Impact: (b) needs the detection of a cycle along a path and the proof of
  its window; (c) breaks Lemma 1 (another clock is reset each period) and needs a different argument. **Recommended:
  (a) in 0.2**, (b) and (c) as open items O1 and O2.
- **Q4. Long counterexamples.** (a) Every period is a step of the trace (section 8), the format unchanged; (b) a new
  trace action `repeat` (k periods of T) that `viz run` expands. Impact: (b) shortens traces but changes the trace
  format, the conformance cases and the replay. **Recommended: (a).**
- **Q5. Lag 0.** (a) Theorem B only, as written; (b) refuse acceleration when L = 0. **Recommended: (a)**: the poll of
  `test/time.ts` has lag 0 and Theorem B removes its whole growth.

## 15. Open items

- **O1. Cycles of several actions.** (Open; Q3 (b).) Proposed: detect, at expansion, a path back to s whose clock
  operations touch only one clock that is reset once; its total delay is an interval (the projection of a zone onto one
  variable), and Lemma 1 and Theorems A to C hold with [P, P + L] replaced by that interval.
- **O2. Cycles that reset other instants** (a heartbeat that stores the time of its last beat). (Open; Q3 (c).)
  Proposed: when every other reset in the cycle is a copy of `now` into a variable not otherwise compared with clocks
  outside the cycle, the reset clocks are a function of τ, and the cycle's zone stays one shape; this needs its own
  lemma.
- **O3. The clocks of dates.** (Open.) A ticker is a periodic timer (the boundary step), but it changes `now(D)`, so it
  is not a cycle in the sense of C1. Proposed: treat a run of boundary steps that change nothing but `now(D)` as Theorem
  B's pass-through, when no program expression reads `now(D)` in that stretch; E4 already handles the clock of dates
  without `time` by the position in its list of boundary events (docs/design/item5-proof.md, 3.4). A component's own
  periodic timer in a program with a clock of dates is left out too (section 5.1). Proposed: admit in C2 the guard
  "`now` is before the end of the unit" for each clock of dates. It is an upper bound (x_D < 0) on a clock the cycle
  does not reset, so Lemma 1 holds with it added to Inv, and Theorems A and B with it; the cycle then lasts to the end
  of the unit, and the state after the boundary, with another `now(D)`, starts its own. It needs the strict bound in the
  closed form, and G1 on programs of the clock of dates.
- **O4. Lag 0 with other actions possible.** (Open.) Theorem A needs L > 0, and Theorem B needs nothing else possible. A
  poll with lag 0 while clients may send at any time keeps the cost of 0.1. Proposed research: the exact periodicity of
  τ makes the other clocks matter only modulo P below M, which suggests a quotient of the iterates by their offset
  modulo P; it needs a proof that the discrete successors depend only on that offset.
- **O5. On by default** (Q1). `--accelerate` stays an option in 0.2. Turning it on by default changes counts of programs
  with a periodic timer, so it needs a release of use and a reviewed regression update. The corpus has one such program
  since M5 (section 12), whose counts would change. Every verdict the plain search reaches is kept (section 8,
  Proposition D), so what remains is the review of the counts, and the time of a second search where both stop.
- **O6. Two periodic timers.** (Open.) Where another periodic timer cuts the wait, no tail fits, and the cost grows with
  the deadline as without acceleration (section 9). Proposed: the cycle of the pair. With periods P and Q, the runs in
  which both timers fire and nothing else changes are a cycle of several actions (O1) that resets two clocks; from some
  wait D₀ on, a firing of one timer finds the other at every phase, so all the later iterates would be one zone per
  timer that fires. A simulation on whole ms supports it: with (P, Q, L) = (10, 10, 3), (20, 20, 1) and (20, 30, 1),
  every phase is reached from D₀ = 43, 401 and 901 ms on, for good (45 periods at most, in ten triples). It needs a
  lemma in the place of Lemma 1 for two reset clocks, a proven D₀, a detection over a path and not one step, and an
  expansion of a counterexample over two timers. It is the larger work, of the size of M2 and M3 together, and it waits
  for a program that needs it; O1 is its first half. Of the two smaller parts this item had, a result lost near the
  budget is closed by Proposition D (section 8), and a tail beyond the constants by the rule of section 7. That the
  accelerated search never stores more than the plain one is not proven, and nothing rests on it: it is a question of
  cost.
- **O7. The lists of a long run are copied at each step.** A run that keeps every answer of a pure external (`viz run`,
  and the replay of a counterexample), or notes every value forgotten, looks them up in an index, but each state has its
  own list, copied whole when a step adds to it: with a new value asked about in each of n periods, n²/2 pointers. It is
  small beside the rest up to some 30,000 periods. Proposed: one list shared by the states of a run, with the length
  that each has. A state is plain data that the runtime, the timelines and the tests copy and read as such, so the form
  of these two parts would change there too.
