# Item 4: named zones with daylight saving (D16, PO6): the proof

The proof document of item 4 of the 0.2 design (docs/design/0.2-design.md, "Named zones with daylight saving
(D16)", obligation PO6). It defines what a date type with a named zone means, including the instants where the
wall clock jumps forward (a gap) or back (an overlap), proves that the checker stays exact with it and that the
runtime computes the same clock, and lists what the proof rests on. **Status: reviewed, and section 12
decided (2026-12-19); M1 to M5 are built (section 10;
what was decided while building them is in 5.5 to 5.8); O1, O3, O5 (b), O8 and O9 of section 11 are open.**

## 1. Goal

In 0.1 a date type counts its units in a fixed offset: `date 1d in @2027-01-01 .. @2028-12-31 zone -03:00`
(docs/spec.md, "Dates"). A program whose users live in a zone with daylight saving cannot state "every day at 09:00
local time" or "the first day of the month in Paris": its units drift by an hour twice a year. Item 4 lets a date
type name a zone of the IANA time zone database:

```
service S {
  tz 2026f                                                  // the pinned release (Q3)
  ...
}
type Hour = date 1h in @2027-01-01 .. @2027-12-31 zone Europe/Paris
```

and keeps everything 0.1 proved: `proved` is never false, the same input gives the same output, and the running code
computes the same clock as the model.

## 2. The obligation

PO6 in the design reads: "With a pinned tz database version and zones as a finite declared type, the calendar
functions are total and finite on the declared date range, and the check stays exact." This document states it as
five claims, each proved in section 4 or 5:

- **Z1 (the declared rules, exactly).** The checker, `viz run`, the generated code and the runtime compute every
  date clock from one table per declared zone, derived from the pinned release by one function, and from nothing
  else: no host time zone, no host tz data, no library that carries its own.
- **Z2 (a proven semantics for gaps and overlaps).** For every zone table, the units of a date type are consecutive
  intervals of instants that partition its span; `now(D)` is a non-decreasing function of the instant; a unit is
  empty exactly when the clock reaches its two endpoint labels at the same instant (its labels fall in a gap, above
  every wall time shown before); and with a fixed offset the definition is 0.1's, value for value.
- **Z3 (finite and total).** The transitions inside the span of a date type are finite, every unit has a first
  instant, and the calendar functions are total on the range, as in 0.1.
- **Z4 (the check stays exact).** The search of 0.1 (zones for the clocks of dates, F5b's start choices), with the
  unit lengths of Z2 in place of the constant G, reaches exactly the discrete states of the semantics; for a type with
  a fixed offset its states, counts and bytes are unchanged (PO18).
- **Z5 (the code computes the model's clock).** At every instant, the runtime's `now(D)`, its first instant of a unit
  (timers at a date) and its range check equal the model's.

What stays outside the proof, in section 8: that the pinned release states the rules the world actually follows for
the range (A-TZ1: its agreement with the host's data monitored, Q7, and the host's data's agreement with the
authorities assumed), and that the vendored data is the compilation of that release (A-TZ2, named, checked in CI).

## 3. Definitions

**Instants.** An instant is a number of ms since 1970-01-01T00:00Z on the POSIX time scale (no leap seconds), as in
0.1 (`packages/vizlang/src/lang/dates.ts`: "no host time zone is ever read"), **with the decimals of ms that 0.1
takes**: `viz run` accepts starts and delays with decimals of ms (its clock counts ticks of 10^−k ms, `run/run.ts`),
and the zone search works over the real numbers. So every definition and lemma below is stated for t any real number,
and holds on a run's grid of ticks as a restriction; nothing assumes that an instant is a whole ms. What is whole is
the data: the transitions u_k and the offsets o_k (whole seconds in the tz data) and the labels L_i (whole local ms),
so every first instant f(L) is a whole ms (Lemma 2), and so is every unit boundary, as in 0.1.

**A zone table.** For a zone z, a finite sorted list of transitions u_1 < u_2 < … < u_m (instants) and offsets
o_0, o_1, …, o_m (whole ms; the tz data gives whole seconds), with u_0 = −∞ and u_{m+1} = +∞: the offset in force on
[u_k, u_{k+1}) is o_k. Only the total offset from UTC counts. Whether a period is called daylight saving, and the
sign of its saving (negative in some zones), play no role.

**The wall clock.** W(t) = t + o(t). On each stretch [u_k, u_{k+1}) it is t + o_k, strictly increasing. At u_k it
jumps by Δ_k = o_k − o_{k−1}: forward when Δ_k > 0 (a **gap**: the wall times [u_k + o_{k−1}, u_k + o_k) are never
shown), back when Δ_k < 0 (an **overlap**: the wall times [u_k + o_k, u_k + o_{k−1}) are shown twice).

**Labels.** A date type `date G in A .. B zone z` has the labels L_i = A + i·G for i = 0 … n, in local ms (the
wall-clock ms since 1970-01-01T00:00, as `parseLocal` computes them today), n = (B − A)/G + 1. Unit i is the label
interval [L_i, L_{i+1}). The literals, the arithmetic `d ± n`, `d1 − d2`, the comparisons and the calendar functions
(`add_months`, `month_start`, `day_start`, `weekday`) act on the unit index i, exactly as in 0.1: they never read an
instant. So `d + 1` with G = 1d is the next calendar day, whatever its length, and `d + 24h` with G = 1h is the same
wall time on the next day (23, 24 or 25 hours later). A program that needs an elapsed duration uses `time`
instants, which are unchanged.

**Reaching a label.** The wall clock has *reached* L by t when W(t′) ≥ L for some t′ ≤ t.

**The monotone wall clock.** M(t) = sup over t′ ≤ t of W(t′). It is non-decreasing. Stretch j − 1 shows the wall
times [u_{j−1} + o_{j−1}, u_j + o_{j−1}) and approaches u_j + o_{j−1} without showing it (over the real numbers the
stretch has no last instant, so its wall times have no maximum); so the **peak** before u_k, the supremum of every
wall time shown before u_k, is P_k = max over 1 ≤ j ≤ k of (u_j + o_{j−1}), taken over the whole earlier history (an
overlap whose peak the clock has not regained when a later transition comes keeps it), and on stretch k,
M(t) = max(W(t), P_k). The **repeated stretch** of u_k is R_k = { t in [u_k, u_{k+1}) : W(t) < P_k } =
[u_k, min(u_{k+1}, P_k − o_k)), not empty iff u_k + o_k < P_k: after an overlap at u_k, and after any transition that
comes before the clock has regained the peak of an earlier overlap. M(t) = W(t) outside the repeated stretches, and
M(t) = P_k on R_k, where no instant t′ ≤ t shows P_k (each wall time shown before u_k is below the supremum of its
own stretch, so below P_k). With a single overlap at u_k and no earlier one still being recovered, P_k =
u_k + o_{k−1} and R_k = [u_k, u_k − Δ_k). Hence the wall clock has reached L by t iff L < M(t), or L = M(t) and some
t′ ≤ t shows it; in a repeated stretch R_k, the labels reached are exactly those below P_k.

**First instants.** For a label L, f(L) = min { t : W(t) ≥ L }, the first instant at which the wall clock shows L or
later; the least element exists (Lemma 2).

**Units (semantics O-mono, Q1).** The instants of unit i are U_i = { t : the wall clock has reached L_i by t and has
not reached L_{i+1} by t }: outside the repeated stretches, the t with L_i ≤ M(t) < L_{i+1}; inside one, where M(t) is
a supremum no instant shows, the t with L_i < M(t) ≤ L_{i+1}, the unit that held the wall times just below the peak.
`now(D)` at instant t is the i with t ∈ U_i. The span of the type is [f(L_0), f(L_n)). A timer at date d fires at
f(L_d), within the lag, as 0.1's "first instant of unit d".

In words: a unit begins the first time the wall clock reaches its label, and lasts until the wall clock first reaches
the next label. In a gap, a unit whose whole label interval the clock jumps over, above every wall time it has shown,
gets no instant: the clock reaches its two endpoint labels at the same instant (Lemma 3); a unit whose label alone
lies in the gap begins at the jump and is shorter (with G = 2h, the Paris unit 02:00 of 2027-03-28 lasts from
01:00Z to 02:00Z, one hour). In an
overlap, the repeated wall times belong to the unit that was current when the clock jumped back, which therefore
lasts longer: until the clock regains the highest wall time it had shown, through any later transition.

**Example** (Europe/Paris, 2027). On 2027-03-28 at 01:00Z the offset goes from +01:00 to +02:00; on 2027-10-31 at
01:00Z it goes back.

| Type | 2027-03-28 | 2027-10-31 |
|---|---|---|
| G = 1d | the day lasts 23 h | the day lasts 25 h |
| G = 1h | label 02:00 is empty; 01:00 lasts 1 h, then 03:00 | label 02:00 lasts 2 h (00:00Z to 02:00Z), then 03:00 |
| G = 30min | labels 02:00 and 02:30 are empty | 02:00 lasts 30 min, 02:30 lasts 1 h 30 min |

## 4. The semantics (Z2, Z3)

**Lemma 1 (units are intervals).** U_i = [f(L_i), f(L_{i+1})).

*Proof.* The wall clock has reached L by t iff some t′ ≤ t has W(t′) ≥ L iff t ≥ f(L), f(L) being the least such
t′ (Lemma 2). So t ∈ U_i iff t ≥ f(L_i) and not t ≥ f(L_{i+1}). ∎

**Corollary.** f is non-decreasing in L, so the U_i are consecutive, pairwise disjoint, and their union is the span.
`now(D)` = max { i : f(L_i) ≤ t } is non-decreasing in t and never holds an empty unit. A run never sees `now(D)` go
back, as in 0.1, which the window rule (`D[a..b]` from `now(D)`), the urgency of the boundary step and every
program written against 0.1 rely on.

**Lemma 2 (closed form of f).** Let k be the first stretch whose wall times reach L: the least k with
u_{k+1} + o_k > L. Then f(L) = max(u_k, L − o_k), a whole ms.

*Proof.* On stretch j, W takes every value of [u_j + o_j, u_{j+1} + o_j) (t runs over the real interval
[u_j, u_{j+1})), so it reaches L there iff u_{j+1} + o_j > L. No stretch before k reaches L, by the choice of k. On
stretch k, W(t) = t + o_k ≥ L iff t ≥ L − o_k, and t ≥ u_k; the set of such t in the stretch is the interval
[max(u_k, L − o_k), u_{k+1}), not empty by the choice of k, so its least element exists and is the maximum, a whole
ms since u_k, o_k and L are. (For whole numbers, u_{k+1} + o_k > L iff u_{k+1} − 1 + o_k ≥ L: the test a whole-ms
implementation makes.) ∎

The ends u_{k+1} + o_k are not sorted in k: a jump back can bring a stretch's end below an earlier one (in the
synthetic table of Lemma 3 they are 2h, −1h, +∞), so the test u_{k+1} + o_k > L is not monotone in k and a binary
search over it can miss the least k (for L = 1h it is true, false, true). The search runs over their prefix maxima
instead: some j ≤ k has u_{j+1} + o_j > L iff max over j ≤ k of (u_{j+1} + o_j) > L, and that maximum is the peak
P_{k+1} of section 3 (with P_{m+1} = +∞), which is non-decreasing in k. So the k of Lemma 2 is the least k with
P_{k+1} > L, and f costs a binary search over the peaks of the transitions of the span. M(t) is max(W(t), P_k) on
stretch k, with the peaks P_k computed once per table as prefix maxima of u_j + o_{j−1}; on a repeated stretch it is
P_k, which no instant of the stretch shows. No table of n entries is needed,
which matters for fine units (a year of minutes is 525,600 labels).

**Lemma 3 (empty and long units).** U_i is empty iff f(L_i) = f(L_{i+1}): the wall clock reaches the two endpoint
labels of the unit at the same instant. Equivalently, W(f(L_i)) ≥ L_{i+1}: the first wall time at or above L_i is
already at or above L_{i+1}. Then f(L_i) is a transition u_k with k ≥ 1, P_k ≤ L_i, and
[L_i, L_{i+1}) ⊆ [P_k, u_k + o_k): the label interval lies in the wall times the jump at u_k passes over at or above
the peak (a gap above the peak; a wall time of such a gap that the clock shows again after a later jump back is
still skipped); conversely, a label interval inside [P_k, u_k + o_k) for some k ≥ 1 is an empty unit. The
characterization is by reached labels, not by the values of M: M is a supremum, which need not be reached, so an
empty unit may contain a value of M that no instant shows. For example, with the offset +2h before t = 0, −2h from
t = 0 and +2h from t = 1h, and G = 1h: f(2h) = f(3h) = 1h, so the unit [2h, 3h) is empty, yet M(t) = P_1 = 2h on
R_1 = [0, 1h); those instants belong to the unit [1h, 2h) (section 3). The length of a non-empty unit is
ℓ_i = f(L_{i+1}) − f(L_i) = G − (the length of the part of [L_i, L_{i+1}) that M jumps over) + (the time of unit i
that lies in repeated stretches, where M is flat), and ℓ_i ≥ 0.

*Proof.* By Lemma 1, U_i = [f(L_i), f(L_{i+1})), which is empty iff f(L_{i+1}) ≤ f(L_i), that is (f being
non-decreasing) iff f(L_i) = f(L_{i+1}). f(L_{i+1}) ≤ f(L_i) iff the wall clock has reached L_{i+1} by f(L_i), iff
some t′ ≤ f(L_i) has W(t′) ≥ L_{i+1}; every t′ < f(L_i) has W(t′) < L_i < L_{i+1} (definition of f), so iff
W(f(L_i)) ≥ L_{i+1}. If so, W(f(L_i)) > L_i, and by Lemma 2 f(L_i) = max(u_k, L_i − o_k) with W(L_i − o_k) = L_i, so
f(L_i) = u_k, and k ≥ 1 since u_0 = −∞ is no instant. Every wall time shown before u_k is below L_i, so their
supremum P_k ≤ L_i, and W(u_k) = u_k + o_k ≥ L_{i+1}. Conversely, if [L_i, L_{i+1}) ⊆ [P_k, u_k + o_k) with k ≥ 1,
every instant before u_k shows a wall time below P_k ≤ L_i, and u_k shows u_k + o_k ≥ L_{i+1}, so
f(L_i) = f(L_{i+1}) = u_k. For the length, M increases at rate 1 outside the repeated stretches, is flat on them, and
jumps where the clock jumps forward above its peak; integrating over [f(L_i), f(L_{i+1})) gives the formula (whether
the end point of a jump, such as an unreached supremum, belongs to the part jumped over changes no length). ∎

**Lemma 4 (fixed offsets are 0.1).** With m = 0, f(L) = L − o_0, so U_i = [A − o_0 + i·G, A − o_0 + (i + 1)·G): the
unit boundaries of `Clocks` in `lang/dates.ts` (`absStart`, a + k·g). ∎

**Lemma 5 (when the wall clock and O-mono agree).** No first instant f(L) lies in a repeated stretch, so every
repeated stretch that is not empty lies inside the span or outside it. For every t in the span,
floor((W(t) − A)/G) is the unit of t (`now(D)` at t) iff, for every k whose repeated stretch R_k is not empty and lies
inside the span, no label L_i lies in (u_k + o_k, P_k), the wall times the clock shows again below its peak (with a
single overlap at a time, the overlap's repeated wall times (u_k + o_k, u_k + o_{k−1})). A repeated stretch outside
the span plays no role: a 30-minute Paris type whose only unit is the 02:00 of 2027-10-31 has the span 00:00Z to
00:30Z, before the jump back at 01:00Z, and agrees with the wall clock throughout, although its exclusive end label
02:30 lies in the repeated wall times (02:00, 03:00).

*Proof.* Let t ∈ R_k. Then W(t) < P_k, the supremum of the wall times shown before u_k, so some t′ < u_k ≤ t shows
W(t′) > W(t). For any L ≤ W(t), t′ already shows L or later, so f(L) ≤ t′ < t; for any L > W(t), t does not show L
or later, so f(L) ≠ t. Hence t is no f(L), and in particular neither f(L_0) nor f(L_n). R_k is an interval: if it
met the span [f(L_0), f(L_n)) without lying inside it, it would contain f(L_0) or f(L_n). So R_k is inside the span
or disjoint from it, and only the stretches inside it hold instants of the span. Outside repeated stretches
W(t) = M(t) and W(t) is shown, so the unit of t is the i with L_i ≤ W(t) < L_{i+1}. Inside an R_k that lies in the
span, write S = P_k = M(t): the unit of t is the i with L_i < S ≤ L_{i+1}, and W(t) < S. W(t) names that unit iff
no label lies in (W(t), S). As t runs over R_k, W(t) runs over [u_k + o_k, min(S, u_{k+1} + o_k)), whose least value
is u_k + o_k, so they agree on the whole of R_k iff no label lies in (u_k + o_k, S). ∎

So for G = 1d and transitions away from midnight (the common case), and for G = 1h with whole-hour overlaps aligned
on hours, O-mono is the wall clock, and only the unit lengths change. They differ where a label boundary falls in a
repeated stretch: for 30-minute units in an overlap of one hour, or for days in a zone whose clock goes back across
midnight. There, say the clock reaches 00:30 and goes back to 23:30: the wall clock would show the previous day again
for an hour; O-mono starts the later day at the first midnight (f of its label, Lemma 2: the stretch before the jump
already reaches 00:00) and keeps it current through the repeated hour, so the previous day lasts 24 hours and the
later day 25. Q1 records the alternatives.

**Lemma 6 (finite and total, Z3).** The transitions of a zone inside a span [f(L_0), f(L_n)] are finite, every label
of the range has a first instant, and the calendar functions are total on the range.

*Proof.* The vendored data of a zone (section 6) is a finite list of explicit transitions and a rule for the instants
after the last of them, which gives at most two transitions a year; so the zone has finitely many offsets, between a
least o_min and a greatest o_max. The bound on the span counts its exclusive end: the labels are L_0 = A and L_n = B +
G, where A and B are dates of years 0001 to 9999 (the literals' rule of 0.1) but L_n, the end of the last unit, need
not be: for a daily range ending on 9999-12-31, L_n is 10000-01-01T00:00 local. By Lemma 2, f(L) ≤ L − o_min for every
label L (u_k + o_{k−1} ≤ L since stretch k − 1 does not reach L, and L − o_k ≤ L − o_min), and f(L) ≥ L − o_max (W(t)
≤ t + o_max). So the span [f(L_0), f(L_n)) lies inside the bounded interval [A − o_max, B + G − o_min], which reaches
at most one day before year 0001 and G plus one day after year 9999 (an offset is less than a day); it holds at most
the explicit transitions plus two per year it meets, a finite number. Lemma 2 needs the transitions up to the first
one after L_n − o_min (to know where the stretch that reaches L_n ends), so the footer rule is expanded through the
instant B + G − o_min and one transition beyond, not through the literal years: the expansion is a function of the
exclusive end and the zone's offsets. Every label L_i with i ≤ n is at most L_n, and the wall clock reaches L_n (it
grows without bound), so f(L_i) exists (Lemma 2 finds k). The calendar functions read labels only (section 3), so
their totality is 0.1's: `add_months` beyond the years 0001 to 9999 is the same runtime error as today, and no new
case appears. ∎

**Out of range.** A step whose instant is outside [f(L_0), f(L_n)) is refused with `outside_date_range`, as in 0.1;
`absStart` and `absEnd` become f(L_0) and f(L_n).

## 5. The checker, the runtime and the code (Z1, Z4, Z5)

### 5.1 What the search does today

A date clock is a ticker (docs/spec.md, "The clock of dates"; `run/step.ts`, `tick` and `boundary`): the state holds
`dk.t[i]`, the current unit, and `dk.h[i]`, a clock handle for the end of that unit; the boundary step requires
`now >= end`, increments the unit and makes the next end with `clock.make(c.g)`; every other step requires
`now < end` of each clock. The start (`begin`) chooses one segment among those `Clocks.segments` lists, one per
stretch between two boundaries of any clock. `timeConstants` (`check/timed.ts`) adds each clock's G to the constants.

### 5.2 The change

1. The boundary step makes the next end with ℓ_j for the next non-empty unit j (Lemma 3), not G, and sets `dk.t[i] =
   j`: it skips the empty units in one step, and the timers waiting for any of the skipped dates start, due now (their
   first instant is this boundary: f(L_d) = f(L_j) for every skipped d). **The end of the range is checked before j is
   chosen.** The units after the current one may all be empty up to the end of the range (a Paris hourly type whose
   range ends at the 02:00 of the spring transition: unit 02:00 is empty, and unit 01:00 ends at f(L_n), the end of
   the span); then no j exists. Write e for the last non-empty unit of the clock (the greatest i ≤ n − 1 with f(L_i) <
   f(L_{i+1}); it exists unless every unit is empty, and a date type whose span is empty, every label in one gap, has
   no instant with a `now(D)` and is refused when the program is loaded, with a new code `type.date_range_empty`). The
   test of the last unit, today `dk.t[i] ≥ n − 1`, becomes `dk.t[i] ≥ e` at every site of `run/step.ts` that makes
   it: the list of enabled actions (a `tick` is listed below the last unit), `tick`'s guard on its own clock, `tick`'s
   horizon test on the clocks declared after it, the urgency guard of `step` (which names `outside_date_range`), and
   `advance` (its count of the units passed at once, and its stop at the end of a range). The horizon test needs it
   too: `tick` of a clock checks the end of a later-declared clock only when that clock is in its last unit; kept at
   n − 1, it would skip a later clock that stands at e < n − 1 (an hourly Paris range ending at the empty 02:00 of a
   spring transition), and an earlier clock with a boundary at that clock's end f(L_n) would tick there, a state of
   the checker outside the span. With `dk.t[i] ≥ e` at every site, at the last non-empty unit no boundary step is
   enabled, its end is f(L_n), and time cannot pass it (`outside_date_range`, as at the end of a 0.1 range), whichever
   clock reaches the instant first. No unit beyond e is ever made current. A timer at a date d > e has f(L_d) =
   f(L_n), the end of the span: it is armed and never fires, since no step of the span reaches that instant, and the
   runtime refuses every step at it (`outside_date_range`); with a fixed offset e = n − 1, so this is 0.1's guard.
   The verdict follows 0.1's rule for the horizon, which does not change: the span is [f(L_0), f(L_n)), its end is not
   an instant of the run, so a timer due at f(L_n) is due when no step exists, as one started with a duration that
   reaches the end of the range is in 0.1. So a property without a bound that only this timer would satisfy holds inside
   the range (it is owed at the horizon, not missed), a bound that ends inside the range is reported, and there is no
   deadlock, since a timer is armed. What is new is that such a date can be written inside the declared range: with a
   fixed offset every date of the range starts before its end. It does not make the verdict wrong, because the `range`
   of the proof states where it holds, and no instant of that range is left out of the search.
2. `Clocks` lists the boundaries f(L_i) of each clock (Lemma 2), not a + k·g; its segments, its `at`, `text`,
   `startText` and `parseStart` follow. `startText` writes the instant with its explicit offset when a clock names a
   zone (`@2027-10-31T02:30:00.000+01:00`), and `parseStart` refuses a start without an offset that falls in a gap or
   an overlap of the first clock (Q6). `maxSegments`, which bounds the segments before they are listed (the state
   budget's test, `limit.date_stretches` in `check/keyed.ts`), counts ⌈span/G⌉ + 1 for each clock, plus one, today,
   which is a bound only when the boundaries are a + k·g: forward shifts shorten the span by their sizes while every label
   keeps its boundary (three shifts of +1 h at whole hours, labels at :30, G = 1 h and n = 3,900: 3,900 segments
   against a count of 3,899). For a clock with a named zone, its term becomes the number of its labels whose first
   instant lies inside the span, plus one (two binary searches over i, f(L_i) being non-decreasing in i): every
   boundary of the clock inside the span is the first instant of at least one of them, so the sum stays at least the
   number of segments. A clock with a fixed offset keeps today's term, so its count, and the budget's test, are 0.1's.
3. `timeConstants` adds max ℓ_i over the span, not G.
4. `viz run`'s `advance` (`run/step.ts`), which passes boundaries arithmetically with G, uses the same boundary list.
5. The runtime's timer at a date (`Semantics.handle` with the `epoch` option, `run/step.ts`) arms the timer at
   `absStart + d·G − now` today: a fixed-offset first instant. It becomes f(L_d) − now, with the shared f. Without the
   change, a Paris hourly timer armed before the spring transition for 03:00 would be armed one hour after f(03:00).
   G3 has a case that arms a timer at a date across each kind of transition (before a gap for a label after it,
   before an overlap for a label after it), in the runtime and in `viz run`, and compares the firing instants.

Everything else is unchanged: the units, the labels and the calendar of section 3 are the integers of 0.1. Every
other use of `absStart`, `absEnd` or a product by G in the clock's code (`syncDates` through `Clocks.at`, the range
check) goes through the boundary list of (2); M3 lists each site it changes, and a mutation that leaves one on G
fails G3 or G5.

### 5.3 Z4: the search stays exact

**Theorem 1.** With the change of 5.2, the search reaches exactly the discrete states of the semantics of section 3,
and for a program whose date types all have fixed offsets, it is 0.1's search byte for byte.

*Proof.*
- *The ticker is a clock of AT14's setting.* docs/design/at14-proof.md proves the zone search exact for clocks with
  constant resets x := c, 0 ≤ c ≤ R, guards and invariants with constants up to K, and M ≥ max(K, R + D). The
  boundary step is a guard (the end is reached), a deactivation (the old end) and a constant reset to ℓ_j. The
  ℓ_i form a finite set of whole numbers (Lemma 6 and whole-ms offsets), each at most G plus the overlaps inside one
  unit. With 5.2 (3), B is at least every ℓ_i, so R ≤ B ≤ M and K ≤ M as AT14 requires, and its Lemmas 1 and 2 and
  its theorem apply unchanged: the reset constant depends on the discrete part (`dk.t`), which AT14 allows, since
  every reset of a step is a constant of that step.
- *The start covers every instant.* F5b's argument: in a segment, every clock's `now(D)` is fixed, so all instants
  of a segment give the same discrete state, and the start chooses one per segment with the zone of its instants.
  With 5.2 (2) the boundaries are the f(L_i); a segment is still a maximal interval on which every `now(D)` is
  constant (Lemma 1), and the segments are finite (Lemma 6).
- *Skipping empty units.* An empty unit has no instant (Lemma 3), so no step of the semantics sees it as `now(D)`;
  the boundary step of 5.2 (1) goes to the unit that holds the instant, which is the semantics.
- *Fixed offsets.* By Lemma 4, every ℓ_i = G and every f(L_i) is 0.1's boundary; the code path makes the same clocks
  with the same constants, so the states, counts and counterexamples are 0.1's. The regression gate checks it at 0
  differences (G7). ∎

### 5.4 Z1 and Z5: one table, one function

- **One function.** `lang/dates.ts` is already "the one implementation of their calendar, shared by the typechecker,
  the interpreter, the runtime and the generated code". The zone functions (f, M, `now(D)` at an instant, the
  boundary list) are added there, and nowhere else. PO17's part 3 ("the shared code: everything else in a step is
  the same code on both sides", docs/design/po17-proof.md 1.1) then covers them: the runtime and `viz run` call the
  same function objects, which G3 of PO17 checks (the shared helpers are the same function object).
- **One table.** The tables come from the package's vendored data of the pinned release (section 6), read by one
  reader. Nothing reads the host's zone: the functions use the UTC methods of `Date` only, as today, and the reader
  does not call `Intl`. Gate G4 runs the corpus under several host zones and compares the outputs byte for byte.
- **The module's data (PO17 part 2).** A generated module records, for each date clock, the zone's name, the
  release and the SHA-256 of the zone's table restricted to the span. The validator compares them with the sources.
  The runtime loads its own table for that zone and release, computes the same hash, and refuses to load the module
  on a difference (`runtime.tz_mismatch`), before any step. Since A3 of PO17 is monitored (decided, Q6 of PO17: the
  runtime refuses a module of another vizlang version) and the release is part of the package, a runtime of another
  release cannot load the module: this is the design's gate "the runtime refuses to start on another tz database
  version".
- **Z5.** The runtime reads its clock once per step (0.1) and computes `now(D)`, a timer's first instant and the
  range check with the shared functions on the same table, so at every instant they equal the model's, which uses the
  same functions in the checker and in `viz run`.
- **The cache.** VIZ has no verdict cache yet. The one of item 10 (PO16) will key on everything a verdict depends on;
  the release and the tables' hashes join the key (O8).

### 5.5 As built (M2 and M3)

What the code needs beyond the text above, each with its argument.

- **The release and the names (Q3, Q8).** `tz 2026f` is a clause of the service. A release other than the package's is
  refused whether or not a type names a zone; a stated release that no type needs is accepted, since it changes
  nothing. The names are those of the release's list of canonical zones, compared with their case: a name that links to
  another zone is refused, so one zone has one name in programs and proofs. A name is looked up in the list, never
  opened as a path, so a host whose file names ignore case takes the same names.
- **e, the last non-empty unit**, is the greatest i ≤ n − 1 with f(L_i) < f(L_n), one binary search over i. It is the e
  of 5.2 (1): f(L_i) is non-decreasing, so for the greatest such i, f(L_{i+1}) = f(L_n) and unit i is not empty, and
  every later unit starts at f(L_n) and is empty.
- **max ℓ_i without listing the units.** `longestUnit` measures, for each transition u in [f(L_0), f(L_n)], the unit of
  u − 1 (when u > f(L_0)) and the unit of u (when u < f(L_n)), and takes G too when a unit lies before, between or after
  the measured ones. Every unit it does not measure is empty or lasts exactly G. By Lemma 2, f(L) = max(u_k, L − o_k),
  with k the stretch that holds f(L): it is L − o_k, unless the clock jumped over L at u_k, and then it is u_k. Let unit i
  be neither empty nor measured.
  - It begins after the start of a stretch: if f(L_i) were a transition u, unit i, not empty, would be the unit of u,
    which is measured. So f(L_i) = L_i − o_k.
  - It ends in the same stretch, and not at a transition: with a transition u in (f(L_i), f(L_{i+1})], unit i would hold
    u − 1 (every first instant is a whole ms), and the unit of u − 1 is measured. So f(L_{i+1}) is in stretch k and is
    not u_k, and f(L_{i+1}) = L_{i+1} − o_k.

  So ℓ_i = L_{i+1} − L_i = G. A unit whose label the clock jumps over begins at the transition: it is the unit of u,
  which is measured (it lasts less than G when it ends in the same stretch), or an empty one before it, of length 0.
  The units between the one of u − 1 and the one of u are empty: they begin after u − 1 and no later than u, so all at
  u. The units between the one of u and the one of u′ − 1, for the next transition u′, begin after u and end before
  u′, so they are not empty (a unit is empty only at a transition, Lemma 3) and last G; the same holds before the first
  transition of the span and after the last. So G is counted exactly when some unit lasts it or a measured one is at
  least as long, every other value is the length of a unit, and the result is the maximum, never more and never less.
  `test/zones.ts` compares it with the longest of the units listed one by one, over random programs.
- **The units that `advance` passes at once** (5.2 (4), `Clocks.pass`). `ms` whole ms after the end b of the current
  unit, the clock is in the unit of b + ms, or in e when b + ms ≥ f(L_n). A timer waiting for date d must see its
  boundary f(L_d) as a step, so the clock stops at the unit of f(L_d) − 1, the last one that begins before f(L_d): with
  an empty unit before d, that is not d − 1. A run with decimals of ms is covered since every boundary is a whole
  number of ms: the whole ms at or before an instant is in the same unit.
- **The start (Q6).** `readings` lists every instant that shows a wall time. None means a gap, and the jump over it is
  the first stretch whose peak is above it (Lemma 2); the message gives both offsets. Several means an overlap (a table
  may give more than two), and the message lists each. A start with an offset is one instant and is always read. Its
  offset may have seconds (`+00:09:21`) when a clock names a zone, since the zone's own offset may have them and the
  start a trace writes must be read back.
- **The record of a proof.** The checker has no ledger object yet (item 10). As section 8 says, a proof of a program
  with a named zone names the release and the zones: in `range`, when a clock of the program is in one, and as data in
  the key `tz`, always, a zone that no clock reads included, since its rules decided that its range is not empty.
- **What is refused.** Nothing for the zone alone: engine E4 refused these programs until item 5 took dates and their
  clock (docs/design/item5-proof.md, 3.2 and 3.4). `viz gen` and the runtime refused a named zone
  until M4 (5.6).
- **The reference of G5** (`test/differential/reference.ts`, `refUnits`, and `regions.ts`) shares nothing with
  `Clocks`, f or the peaks: it walks the instants of the span on a grid and keeps the greatest label shown so far, the
  definition of M and of now(D). It has its own start, boundary steps and constants. Its clocks count units of q, the
  greatest common divisor of every constant of the program and of the differences between boundaries: an instant x is
  at x/q, a guard x ◇ c with q | c holds iff x/q ◇ c/q, and the map is a bijection of the reals that keeps the order,
  so the two region graphs are the same. A search that runs out of its budget compares nothing: the written programs
  must all be compared, and `--zones` fails when fewer than one program in twenty has an empty unit, or fewer than one
  in ten a unit longer than G. Its random programs (`generate-zones.ts`) use transitions whose instants and
  offsets are whole quarters of an hour, so that q is large; offsets in seconds are covered by the comparison of
  `Clocks` with `refUnits` alone (`test/zones.ts`).
- **The record of G7** (`test/differential/dates-golden.json`) holds the texts of its programs and three digests of
  each (the check, the generated module, and the runs: one of no time and, when the program reads a clock, four in which time passes). Those of the checks and
  the modules are of the checker of before M2; O4 and then O6 wrote runs again, 299 of the 305 as of now, each compared
  with the output before and reviewed. The record depends on neither the
  vendored release nor the package's version, so a new one leaves it valid; a reviewed change of one output rewrites
  that digest and no other.
- **G4 on named zones.** `test/tz-host.ts` runs the language, run and G5 parts of `test/zones.ts` under the three host
  zones in every `npm test`, and a checker that writes the host's offset into a start fails it.
- **The mutations of `timeConstants` and `maxSegments`.** The first needs the program of section 9: two waits of
  24 h 30 min that begin in the 25-hour day, whose second end is never in the same day; with G as the largest constant
  the extrapolation forgets the end of the day, and the search finds a run that no instants realize. The second is
  shown on section 5.2 (2)'s table, given to `Clocks`.

### 5.6 As built (M4)

What the design left open for the generated code and the runtime, each with its argument.

- **The module's form of a zone.** Wherever a date type is written in a module (the types `Ti`, the service's data, the
  variables, the clocks), its zone is `{ name, release, sha256 }`, in place of the table (`gen/model.ts`, `inModule`).
  The validator computes the same form from the source's types and compares it like the rest of the data (rules R64,
  R65 and R66 of docs/design/po17-proof.md), so a module that names another zone, release or hash is not an image of its
  source. The types of the code keep the two forms apart: no clock function takes a type without its table.
- **The hash.** Let a and b be the stretches that hold f(L_0) and f(L_n). The hash is the SHA-256 of the JSON text of
  [f(L_0), [u_{a+1}, …, u_b], [o_a, …, o_b]] (`spanRules`), all whole ms.

  **Lemma 7.** These rules determine f(L_i) for every i ≤ n, and W(t) for every t of the span. So two tables that give a
  type the same hash (SHA-256 without a collision) give it the same units, unit lengths, timers' instants and range.

  *Proof.* Let W′ be the clock of the rules alone, from f(L_0) on, with o_b kept for ever after u_b. It is W on
  [f(L_0), f(L_n)], whose instants are all in the stretches a to b. For i ≤ n, f is non-decreasing, so f(L_i) is in that
  interval, and it is the least t ≥ f(L_0) with W(t) ≥ L_i; W′ is W up to there, so it is also the least t ≥ f(L_0)
  with W′(t) ≥ L_i, which the rules determine. ∎

  In closed form, f(L) is the greater of f(L_0) and Lemma 2 on the table of the rules alone; the test rebuilds that
  table for random types around the transitions of every zone and compares every label. f(L_0) is needed: when the clock
  jumps over L_0, it is u_a, which is not among the transitions kept. What the zone does before or after the span is not
  in the hash, since the type's clock does not read it.
- **The load.** The runtime checks the module's version, then each date type of the service's data, the variables, the
  `per` key and the clocks: the release is the package's, the zone exists in it, and the hash of the rules computed from
  the package's own data is the module's. Then the release of the service's record of its zones, which also covers a
  zone that only an unused type names. Any difference is `runtime.tz_mismatch`, thrown by the constructor, so no step
  runs. The types `Ti` of the module are used for the bounds of a value alone, which are labels, so nothing reads their
  zone. The HTTP adapters and the durable runtime are given a `Runtime` or make one, so the same check covers them.
- **A timer at a date** (5.2 (5)) is armed at f(L_d) − now with the shared `unitStart`. A date whose units up to the
  end of the range are all empty has f(L_d) = f(L_n): it is armed there, and a firing there is refused
  (`outside_date_range`), as every step at that instant is. The stored state keeps the timer's deadline as every other
  timer's, so rule O of docs/design/durable-proof.md (3.9) holds for it unchanged: an entry cut by an error of the store
  or the clock leaves it owed, and the payment arms it from the committed state at the same instant (gate `owes` plays
  a program whose timers are at dates of a named zone). M4 adds no entry of the runtime.
- **The monitor (Q7, A-TZ1a).** At every observation of the clock inside the ranges (a message, a timer, a timeout, a
  tick), the runtime compares, for each named zone of the component's clocks, W(now) − now on the pinned table with the
  offset that the host's `Intl` gives (`runtime/host-zone.ts`, the one file that reads it). *It changes no step:* its
  result reaches only the list of breaches and its own ledger, and an error of the host's data is "no data", never an
  exception. *Outside the ranges* it does not look: the table answers for no instant there, and the step is refused with
  its own breach. *A type that no clock reads* needs no monitor: a step reads of it labels alone, and the rules of its
  zone decided only that its range is not empty, which is a fact of the pinned table.
- **Reported once.** The monitor is A5 of docs/design/po11-proof.md, whose theorem gives "exactly once": an occurrence
  is a clock and an episode, which starts at the first observation that differs or finds no data and ends at the next
  one that agrees; the clocks of a zone whose episodes start together are told by one report, which names the zone (5.8,
  Lemma 9). The ledger is in the instance, and the durable runtime stores it. "Reported at the start" for a host without
  the zone (section 8) is the first observation of each instance, made before its first step: PO11's reports are per
  instance, and the constructor has no instance to report to. The report itself is made when that entry ends, as every
  report of PO11 (its section 3): the step the entry took, and the messages it sent, come before the call of `onBreach`,
  so a host cannot use the report to hold the first step back.
- **The conformance cases (G3)** are `test/conformance/cases/zone-*`: every trace of the coverage of each, in process and
  over HTTP. The instants of the timers are also written by hand in `test/zones-runtime.ts`, so an error that `viz run`
  and the runtime shared would be seen. The gates and mutations of M4 are there, and the durable runtime's in
  `test/durable-runtime.ts` (gates `f3` and `owes`).
- **The end of the range (O4).** The rule is O4's (a): at the end of the first range that ends, every clock shows the
  unit that ends. The module and the runtime never show another one: a clock's `now(D)` is computed by a step or a tick
  inside the ranges alone, and at that instant a step is refused and a tick keeps the state. No trace of the G3 cases
  reaches that instant, so `test/zones-runtime.ts` plays it: the range that ends first declared second
  (`zone-end-in-gap-later`), a message at its last millisecond and one at its end, refused with its violation and its
  breach.

### 5.7 The start of a run is the one written (O7)

A start x is s + d: s the whole ms from `Clocks.from` to it, and 0 ≤ d < 1 its decimals of ms, at most 9. As one binary
number it loses decimals when s is large (one day less 1 ms in, 0.9 is held as 0.90000000596), so the two are held apart
(`RunStart` of `lang/dates.ts`): s as a number, d as the digits written. With k digits in d and 10^K ticks per ms, K ≥ k
(`viz run` counts the start's decimals in its scale), D = d·10^K is a whole number of ticks.

**Lemma 8.** (i) `parseStart` and `startText` are inverse on the starts of at most 9 decimals, up to the zeros at the
end and the offset the start is written in. (ii) x is in the unit of s, for every clock. (iii) The end e of a unit,
counted from the start in ticks as (e − s)·10^K − D in binary floating point, is exact when it is at most 2^53, and
otherwise the value computed is at least 2^53. (iv) The checker's start, the end e of its segment less a whole number q
of ticks, is held exactly.

*Proof.* (i) Both move s by whole ms alone (the range's first instant and an offset are whole ms) and copy the digits.
The last unit of a range may end after the year 9999, the last one a literal writes: a start there is written with its
year, of 5 digits or 6 (Date's last is 275760), and read so (`parseLocal`); no literal of the language is. (ii) A
boundary f(L) is a whole ms (Lemma 2), so f(L) ≤ s + d iff f(L) ≤ s; the unit of an instant is the last with f(L_i) at
or before it (Lemma 1). (iii) P = (e − s)·10^K is a multiple of 2^K, so it is a double, computed without rounding, when
P ≤ 2^(53+K). If P − D ≤ 2^53, then P < 2^53 + 10^K ≤ 2^(53+K) for K from 1 to 9, and with K = 0 D is 0 and P ≤ 2^53: P
is exact, and the difference is a whole number of at most 2^53, so exact too. If P − D > 2^53, rounding keeps the order:
with P exact, the difference is rounded to 2^53 or more; with P > 2^(53+K), its rounded value is at least 2^(53+K), and
less D it is above 2^53. (iv) q < 2^53 is whole, so its remainder r by 10^K is exact, and so is (q − r)/10^K, a whole
number of at most q; the start is s = e − (q − r)/10^K, D = 0 when r = 0, and s = e − (q − r)/10^K − 1, D = 10^K − r
otherwise. ∎

**Theorem 2.** The run from a start of at most 9 decimals of ms is the run from the instant written.

*Proof.* The state after the start holds the units, right by (ii), the ends of the units, and the run's instants, which
are counted from the start and do not name it. An end is compared with instants below 2^53 (`advance` refuses to pass
it), so by (iii) each comparison is the one of the exact ends. An end made later adds a whole number of ms to an end the
run has reached, below 2^53, so it is exact or at least 2^53 by the same argument. The start is shown and read back by
(i), and the checker's by (iv). ∎

*What changes for a program.* Where one number held the start exactly, or to the 9 decimals shown, s, D and the text are
what they were. Elsewhere the start shown was not the one written, or not the one the checker solved: a counterexample
whose start has decimals, one day into the range, was shown at `…:59.999900000006` for `…:59.9999`. Its verdict, steps
and count do not change, and its start is now the one solved. A given scale is a power of 10. One below 1 has ticks of
10, 100, … ms, and is refused when the end of a unit of a clock is on none of them (`Clocks.between`), so that D is a whole
number of ticks there too. The ends after the first range has ended are not asked for: one between two ticks counts as the
later one, which is after the end of the span, itself a tick, so the range named as ended is the one that ended.

**Lemma 9 (two instants plus durations).** `viz run` compares a + d with b + e as the program does, where a and b are
instants of the run in ticks and d and e the durations added to each, in ms.

*Proof.* a and b are integers of at most 2^53 − 1 in size (`exact`, `advance`). The sums may both pass 2^53 and round to one
number: at 9 decimals of ms one day is 8.64·10^16 ticks. So X = a − b is compared with Y = (e − d)·10^k instead, which gives
the same answer in the integers. Each is computed with one rounding to the nearest double (for k < 0, Y is the whole number
nearest to a product that misses it by less than a half), which gives an integer below 2^53 exactly, gives any other as 2^53
or more in size, with its sign, and never inverts an order. If X or Y is computed below 2^53, it is exact, and the other is
exact or beyond 2^53 on its true side: the comparison is right. If both are at or above it, two different numbers may have
rounded to one, and X − Y is computed on big integers; there k ≥ 0, since below that Y is at most a tenth of e − d. ∎

### 5.8 A stored instance across a new release (O5)

A store outlives the version of the package that wrote it. The host writes the new release in the program's `tz` clause,
checks it again, generates the module and starts it on the same store. What may the new module do with an instance that
the old one stored?

**What a state holds of the rules.** Of a program with named zones, a stored state holds the current unit of each clock
and its end, the deadline (not the date) of a timer started at a date, and values that steps chose by reading `now(D)`:
a date kept, a window taken, a branch. A state with no timer at a date armed holds the other ones all the same.

**The record.** The *rules* of a module are the list, over the clocks of the component with a named zone, in the order
of the clocks, of their hashes (5.6). An instance carries the rules of the module that made it (`InstanceData.rules`,
each with the type, the zone and the release, for the message): an initial one gets the module's, and the export of an
instance writes the ones it carries. A program with no named zone records nothing, so its stored bytes are what they
were.

**The rule.** `Runtime.importInstance` takes an instance whose list of hashes is the module's, and refuses any other
before any step (`runtime.tz_stored_mismatch`). An instance with no record counts as an empty list: it was stored by a
program with no named zone, or by a build from before the record, whose rules are not known. The release, the zone's
name and the type's name are not compared: by Lemma 7 the hash alone fixes what a clock reads, so a release that changed
another zone, or a zone that the new release calls by another name, changes no step. No other part of an instance holds
the name of a zone. The ledger of A5, the episodes of `tz_rules_differ` that are going on, holds places in the record:
an episode is of the rules of a clock, and equal lists have the same rules at the same place, whatever each release
calls them. (An instance stored before the ledger was by places has names there: each is read as every place that its
own record gives that name.)

**Lemma 9.** Over runs of modules whose lists of hashes are equal, each episode of each clock (a longest run of the
observations of A5 at which the host's data for the clock's zone, by the name that the module of the run gives it,
differs from the pinned rules) is told once, by a report that names that zone, and nothing else is told.

*Proof.* At an observation, all the clocks of one name are compared alike: they have one zone, whose pinned offset and
whose host's offset at that instant are one each. The step takes a clock out of the ledger when the two agree. When they
differ it puts in the clocks of the name that are not there, and tells the name when there is one. So, by induction on
the observations, after each of them the ledger is the set of the clocks that differ at it, since the step reads no name
but its own module's, and the import between two runs keeps the places, which name the same clocks in both. A clock's
episode begins at an observation where it differs and was not in the ledger, and at such an observation its name is
told; a name is told at no other. ∎

The three ways in which a release may change the names are cases of it.
- *Renamed*: the clocks of `Europe/Paris` are now of a zone of another name. They stay in the ledger. An episode is told
  once over the rename, and ends when the host agrees under the new name.
- *Split*: two clocks of one name are now of two. After an observation under the one name both are in
  the ledger, or neither, so an episode of the one name is told under neither of the two; and from then on each ends and
  begins by itself. (With no observation since an earlier merge, one of them alone may be there: the ledger is that of
  the last observation, made under other names, and the lemma holds of it as it is.)
- *Merged*: clocks A and B of two names are now of one. When the host differed for B's old name alone, only B is in the
  ledger. If the host differs for the one name now, A's episode begins there, and is told; B's goes on. A ledger by
  names would have held the one name for B, and A's episode would never have been told.

**Theorem 3.** Let runs of a module M, and then of a module M′, act on one store, the two generated from programs that
differ at most in the release and in the names of their zones. (i) *Equal rules.* Every history of an instance over all
the runs is a history of the durable runtime of M′ (and of M). So Theorem 1 of docs/design/durable-proof.md holds for it
with the model of M′, and what `viz check` proved of the new program covers it, the steps before the upgrade included.
(ii) *Different rules.* No run of M′ takes a step on an instance that M stored. Its history is one of M in which, from
the upgrade on, only messages already committed are handed to their receivers and settled; the record still names the
rules of M. So a later run of M continues it, and Theorem 1 holds for the whole with the model of M.

*Proof.* (i) The step function reads the rules only through the clocks: the first instants f(L_i), i ≤ n (the unit of an
instant, the ends and lengths of units, a timer at a date, the range), and W over the span (the monitor A-TZ1a; the
offset in which an instant is written). By Lemma 7 equal hashes give equal values of all of them, clock by clock. The
labels, the calendar and the windows read no zone. So the step functions of M and M′ are equal, on every state and
input, and so are the initial states: a history of one is a history of the other. The ledger of A5 is read by no step,
and by Lemma 9 its reports are those of one run, but for the names of the zones. (ii) Every step of the runtime (a
message or a unit, a timer, a timeout, a tick) runs on the instance that `importInstance` gave it, so none runs. What
the durable runtime does with no step reads no rule: the check of the store, the answer of a retry from its commit
record, the pending reports, the hand-off of a committed message (its text was fixed by the commit), its settlement
(`settle` takes the message off its queue and off the peer's side; it reads no clock), and the observation commits (a
fence, the copies counted, a finding about a request). The commits of these keep the instance, or what `settle` made of
it, with the rules it carries. In the model of M they are the receiver's take of a message, its loss and a copy by the
network, or no action; each was open to M's own run. ∎

**Why refuse, and not report.** The theorem that covers a run is of one model. With other rules the state need not be
one that the model of M′ reaches: if the new release starts the hour 04:00 of tomorrow one hour later than the old one
did, and an instance stored under the old one was at 04:00, then `now(D)` under the new one is 03:00: it goes back,
which the corollary of Lemma 1 excludes, and which the window rule and the program itself rely on. A report would leave
the step taken, and its commit and its messages with it. The refusal takes nothing: it can be undone by the old version.
(A settlement writes a ledger of A5 stored by names back by clocks. A build that knows names alone does not read those,
and would tell an episode that goes on once more; it loses none.)

**Each entry, on an instance of other rules.**
- *The restart* checks it as any other, reports its pending breaches and runs its publishers. Its timers and timeouts
  are not armed: a firing could only be refused. One notice per instance and run names it (`onNotice`). The restart goes
  on with the others.
- *A message or a unit*: a retry of one taken before is answered from its record. Any other is refused before any step,
  nothing committed or recorded: the error `runtime.tz_stored_mismatch`, and over HTTP 503 with `Retry-After: 60`. A
  503 says that the message was not taken and may be sent again. What the sender then does is its own rule. A durable
  VIZ sender keeps it in flight, never settled `lost`, and hands it again after that delay (docs/design/durable-op6.md,
  11.5): from it no message is lost, and one run of it does not hand the message again sooner. (It holds the instant in
  memory. A sender that restarts hands its messages in flight at its restart, so it may ask again before the delay is
  over, and is refused again.) A sender of `serveHttp` reads no `Retry-After` here: it sends the message again after
  longer and longer waits, and tells its host; if the host set `attempts`, it settles the message lost after them
  (`onLost`), but only when no earlier try of it may still be taken (durable-l0.md, L0-F19). A client outside VIZ is asked to wait by the header, and nothing here rests on its doing so.
- *A timer or a timeout* that the host fires all the same, and *a tick*, are refused by the same error. The runtime
  arms nothing again after one: its timers are not a due of this run (rule O).
- *A wake* and *a settlement* go on, by (ii). A message committed under the old rules reaches its receiver.
- *`snapshot`* gives the state as committed, with no time passed to it.

**What the host does.** It runs the version that stored the instance, on that store, until what must end there has
ended, and gives the new version another store for the new entities (one store has one run at a time, so the two
versions do not share it). Or it decides itself that the state fits the new rules, which VIZ cannot do for it today:
item O9 of section 11.

**In process.** `Runtime.exportInstance` and `importInstance` carry the record too, so a host that kept the exported
instance itself meets the same refusal.

**What the record does not see.** Any other change of the program between the two runs: the durable store does not know
which program wrote it (OP-12 of docs/design/durable-proof.md). A named-zone range that is made longer over a new
transition changes its hash and is refused too. So does a first unit that begins at another instant, which the hash
holds. What the hash does not hold is the labels and the end of the range: a range made longer, or shorter, at its end
with the same transitions keeps its hash, and so does another size of the unit, or a first label moved inside one gap,
where the first instant is the same. The instance then goes on under the new program, as under any other change of it.

**The arming again (O5 (b)): design, not built.** Let M′ have other rules, and let t be the last instant of the stored
state (`now`). Say that the rules *agree up to t* when, for every clock and every label L_i, i ≤ n, f(L_i) = f′(L_i) or
both are after t, and W = W′ on the part of the span up to t. A government's change is published before its first
effect, so this is the common case. Let φ(s) be the stored state s in which the end of each current unit, and the
deadline of each timer started at a date d whose first instant is after t, are computed again with f′; every other field
is s's.

*Obligation.* If the rules agree up to t and s is reached by M by a history σ whose last instant is t, then φ(s) is
reached by M′ by σ. The sketch: by induction on σ. The units shown, the windows and the monitor up to t read only f at
labels reached by t, and W up to t, which agree; so M′ takes the same steps with the same outcomes. A timer at a date
armed at a step at t₀ ≤ t has the deadline f′(L_d) in M′: the same as in M when f(L_d) ≤ t, and φ's when it is after. A
firing in σ was at an instant from f(L_d) to its lag after it, all at most t, so it is open to M′ too. What is left to
prove: that a deadline of M that has not fired by t is not past its lag in one and not in the other; the units that the
two make empty after t; the end of the range, which may move; and the ledgers of the monitors (an occurrence is named by
its arming, and φ must keep the generation, or arm with a new one and prove that no firing of the old one is taken).

*What it needs stored.* The clock and the label d of each timer started at a date (a deadline alone does not say whether
it came from `at d` or `after`), and the rules themselves up to t, or their list [f(L_0), u, o] whole: a hash of the
whole span cannot say where two rules part. An instance stored before that has neither, and stays with the refusal. A
gate compares φ(s) with the state that M′ reaches by replaying σ, over random changes of the rules after and before t; a
change before t must be refused.

## 6. The tz data and its provenance

The release is the input every proof above takes as given. What VIZ does with it (Q2, decided (b)):

- The package vendors, for one pinned release, the compiled data of every canonical zone of that release (the TZif
  format of the release's own compiler, version 2 or later: explicit transitions as 64-bit instants, and a footer
  rule for the instants after them). The build script that produces it records the SHA-256 of the release's source
  archive and of each vendored file, and CI recompiles it and compares. (M1: `scripts/tz.ts`, which downloads nothing.
  The release publishes its code and its data as two archives; `scripts/tz-release.json` pins both by the size and the
  SHA-512 of the release's announcement, and the script refuses any other. It builds the release's own `zic` and
  `zdump`, and compiles with `-b slim`: the footer holds the rule instead of its transitions. A canonical zone is a
  `Zone` of the release's main files, not a name that links to one.)
- VIZ reads TZif and expands the footer rule with its own code (a few hundred lines in `lang/`), which joins the
  trusted base of the checker and is tested by G1 to G3. A file is refused when its second block of data or its footer
  is not what the format allows, or when the footer does not give the type of the last transition: its offset, its mark
  of daylight saving and its name. With no transition the footer gives the local time of every instant (RFC 9636, 3.2 and
  3.3), and the file's types are compared with nothing. Not looked at: the data of the first block, for readers of version 1, and the
  characters and length of a name that the footer does not have, which the format only recommends.
- One vizlang release ships one tz release. A program states the release it was written against (`tz 2026f`, Q3);
  a program that states another one is refused with the release the package has. Updating the tz data is a vizlang
  release, with the regression gate run over the corpus (only programs with named zones can change).

## 7. Effect on the search and the counts

- **Programs with fixed offsets**: no change, byte for byte (Theorem 1, G7), but for the last instant of a run with
  several clocks (section 11, O4).
- **Programs with named zones** are new, so nothing regresses. Their cost is 0.1's cost per unit: the start adds one
  choice per non-empty segment (empty units remove choices), and a program whose only date is `now(D)` has a fixed
  number of states per unit. The extrapolation constant grows from G to max ℓ_i (25 h instead of 24 h for days in a
  zone with a one-hour overlap), which can only refine zones where a constant of the program lies between the two.
- **E4** (item 5) takes the values of dates and, in a program without `time`, their clock, those of a named zone
  included. Its proof treats the clock of dates by its boundary list (docs/design/item5-proof.md, section 3.4), made
  with the boundaries of this document.
- **Acceleration of periodic timers** (item 7) does not touch the tickers in 0.2 (docs/design/item7-proof.md, open
  item O3).

## 8. The assumption ledger

| Id | Assumption | Side | How it is reported |
|---|---|---|---|
| A-TZ1a | The pinned table agrees with the host's tz data for the zone at every step's instant | monitored (Q7 (a), always on for a program with a named zone) | breach `tz_rules_differ` when the host's tz data, read only by the monitor, gives the zone another offset at the step's instant, or has no data for the zone (reported at the first observation of each instance, 5.6) (the verdict, the runtime's clock and every step still use the pinned table) |
| A-TZ1b | The host's tz data states the rules the zone's authorities apply at the step's instant: a government may change its rules after a release, and a range in the future is exactly where this happens | assumed, named | not reported by the monitor: when the host's data carries the same outdated rule as the pinned release, the two agree and no breach is raised; keeping the host's tz data updated narrows it, and so would `viz tz-diff` (proposed in O2, not built) |
| A-TZ2 | The vendored TZif files are the compilation of the pinned release by its own compiler | assumed, named; checked in CI, and by the release workflow on the commit it packs, by recompiling from the archives of pinned SHA-512 (`scripts/tz-check.sh`) | a CI failure, not a runtime breach |
| A-TZ3 | The runtime's version and its tz release are the module's | monitored | the runtime refuses the module (`runtime.tz_mismatch`, PO17's A3) |
| A-CLK | The host clock reads POSIX time (UTC without leap seconds) | assumed, named, unchanged from 0.1 | the timer lag and `outside_date_range` breaches of 0.1 see a clock that jumps |
| A1, A2, A4, A5 of PO17 | the JavaScript engine, the toolchain, the shared built-ins, the interpreter as the reference | unchanged | as in PO17 |

A-TZ1, that the pinned release states the rules the zone's authorities apply for the whole declared range, is the
conjunction of A-TZ1a and A-TZ1b: the monitor watches its first part, the pinned table against the host's data, and
the second, the host's data against the authorities, stays a named assumption.

A proof of a program with a named zone names the release and the zones, in the key `tz`, and in `range` ("under the
rules of tz 2026f for Europe/Paris") when a clock of the program is in one (5.5). The verdict's ledger of item 10, once
it is built, takes them from there.

## 9. Gates and mutations

- **G1. The table against the release's own tool.** For every canonical zone and every year from 1900 to 2100, the
  transitions and offsets VIZ computes (explicit part and footer) equal the listing of the release's own dump tool,
  stored as test data produced by the build script of section 6. Run in CI. (The listing is `zdump -i -c 2101`: from
  the zone's first offset, so before 1900 too, through 2100.)
- **G2. Properties of the semantics**, for every zone of the release, and for synthetic tables with a transition
  inside an earlier overlap's repeated stretch (a jump back, a second jump back or a jump forward before the clock
  regains its peak), and for G in {1 ms, 1 s, 1 min, 15 min, 30 min, 1 h, 1 d, 7 d}, over random spans (spans ending
  in a gap; spans at the ends of the literal range, a daily range ending on 9999-12-31 and one starting on 0001-01-01;
  instants with decimals of ms): f non-decreasing; the units partition the span (Lemma 1); `now(D)` at f(L_i) is i for
  a non-empty unit; a unit is empty iff f(L_i) = f(L_{i+1}), iff W(f(L_i)) ≥ L_{i+1}, iff its label interval lies in
  [P_k, u_k + o_k) for some k ≥ 1 (Lemma 3), including Lemma 3's example, where an empty unit contains a value of M
  that no instant shows; M(t) = max(W(t), P_k) is non-decreasing over every instant of a fine grid and at every
  transition, M(t) ≥ W(t), with equality outside the repeated stretches; f by the binary search over the peaks
  equals f by a scan of every stretch, including Lemma 3's table, whose stretch ends are not sorted; Lemma 5's
  condition, over the repeated stretches inside the span, exactly characterizes agreement with W, including a span
  that ends before an overlap whose repeated wall times hold its exclusive end label; `maxSegments` at least the
  number of segments, including a table with three forward shifts and labels off the hours of the shifts (5.2 (2));
  with a fixed offset, every
  function equals 0.1's.
- **G3. Conformance cases.** Europe/Paris in March and October 2027 with G = 1d, 1h and 30min; a zone with a 30-minute
  shift (Australia/Lord_Howe); a zone whose clock went back after it had shown midnight (the later day starting at the
  first midnight and lasting 25 hours: `zone-midnight-passed`), and one whose clock went back at midnight, not yet shown
  (the earlier day lasting 25 hours: `zone-midnight`); a zone with a historical offset in seconds; a timer at an empty label; a timer at a
  date armed before a gap and before an overlap for a label after it (5.2 (5)); an hourly range ending at the empty
  02:00 of a spring transition (5.2 (1)), alone and as the later-declared of two clocks, the earlier one with a
  boundary at its end; a window `D[0..2]` across a gap; two clocks in different zones. In every one whose clock goes
  back, a step of the component a quarter into the stretch shown again; the runner fails when one of these cases has no
  such step. Read from the wall clock, `now(D)` would there be a unit that has passed in `zone-midnight`,
  `zone-midnight-passed` and `zone-october`. In `zone-half-hour`, `zone-seconds` and `zone-two` the clock goes back
  inside the unit it shows, and the two readings give one unit: their steps show that no unit begins and no timer fires
  in the stretch. The runner holds the list of these cases, each with its zones, and fails when a case's clocks do not
  go back as the list says, so one whose dates are moved off its transition is found. `test/zones-runtime.ts` steps at
  each quarter of an hour of the two midnights, with that mutation. Each is a trace `viz run` replays and the runtime
  reproduces, step by step, over HTTP and in process.
- **G4. No host zone.** The test suite and the corpus run under `TZ=UTC`, `TZ=Pacific/Kiritimati` and
  `TZ=America/St_Johns` with identical output, byte for byte, but for what differs between two runs under one zone (a
  duration a test measured, which it prints with `~` before it, and a random name: a deadline or an instant must be the
  same). `npm test`, and so CI, runs the part that dates can reach: the corpus and
  its generated modules, the reader's tables, and the tests of dates and of the tz data (`test/tz-host.ts`). Every
  test under the three zones is `npm run test:tz-host:all --workspace vizlang`, which is run by hand.
- **G5. The search is exact.** `test/differential/run-timed.ts` gains date clocks with named zones (random spans
  around transitions of random zones, constants up to a few ms scaled onto the unit lengths): the checker and the
  region-graph reference give the same verdicts and, on proved programs, the same discrete states.
- **G6. The runtime refuses another release.** A module generated with one release and a runtime built with another
  (a test build with a changed release tag), and a module whose table hash was edited: both refused before any step.
- **G7. Regression.** The whole corpus at 0 differences, every field of every verdict (PO18).
- **G8. The start as written** (5.7): starts of 1 to 9 decimals of ms, far into three ranges and in a unit that ends
  after the year 9999, shown, run to the end of their unit tick by tick and read back; the checker's, solved and
  replayed (`test/zones.ts`).
- **G9. A stored instance** (5.8), on the durable stores, over HTTP and in process: the same hashes under another
  release and other names go on, an episode of A5 with them; others (one, their order, their number, none recorded) are
  refused at a message, a unit, a timer, a timeout and a tick, with no timer and no timeout armed and one notice, also
  when the instance is paid again; a stale run's request is fenced and a finding thrown before the refusal; a retry, a
  snapshot, a hand-off, a pending breach and a settlement, taken or lost, go on; the refusal of another runtime, which a
  hook passes on, is not taken for this one's; the version that stored the instance continues it
  (`test/zones-runtime.ts`).
- **Mutations**, each of which must fail at least one gate: a transition moved by 1 ms (G1); the footer rule dropped
  (G1, for years after the explicit list); the sign of an offset flipped (G1); offsets in seconds rounded to minutes
  (G1, G3); M replaced by W, the wall-clock semantics (G2's monotony, G3's 30-minute and midnight cases); the first
  instant of an empty label taken as the end of the gap plus its size (G2, G3's timer at an empty label); an empty
  unit not skipped by the boundary step (G2, G5); a unit taken as empty iff M takes no value in its label interval
  (G2, on Lemma 3's example, where the empty unit [2h, 3h) would be kept); the ticker's guard kept at n − 1 instead
  of the last non-empty unit, at any one of the sites of 5.2 (1), `tick`'s horizon test on later clocks included
  (G3's range ending in a gap, alone and as the later-declared of two clocks; G5); `maxSegments` kept at
  ⌈span/G⌉ + 1 for a clock with a named zone (G2, on the table with three forward shifts); the footer expanded
  through the year of B instead of B + G − o_min (G2's range ending on 9999-12-31); M taken as a maximum over whole
  ms on a run with decimals of ms (G2); the binary search of f run over the stretch ends u_{k+1} + o_k instead of
  the peaks (G2, on Lemma 3's table with L = 1h); the runtime's timer at a date left at `absStart` + d·G (G3's timer
  across a transition); `timeConstants` keeping G instead of max ℓ_i (G5, on a program with a guard between 24 h and
  25 h); the reader calling `Intl` or the host's zone (G4); the runtime skipping the hash check (G6).

## 10. Milestones

| | Milestone | Content |
|---|---|---|
| M0 | This document reviewed, section 12 decided (2026-12-19) | — |
| M1 | The tz data | the build script, the vendored files, the TZif reader and footer expansion, f and M in `lang/dates.ts`; G1, G2, G4. **Built:** the build script (`scripts/tz.ts`), the 341 canonical zones of release 2026f (`packages/vizlang/tz`), the reader and the expansion (`lang/tz.ts`), f, M, W, `now(D)` at an instant, the empty unit and the bound on the segments (`lang/dates.ts`), G1 and G2 on every canonical zone, on zones written byte by byte and on synthetic tables, with their mutations (`test/tz.ts`), G4 (`test/tz-host.ts`; the whole test suite under the three zones is run by hand, `npm run test:tz-host:all --workspace vizlang`), and the CI step that compiles the zones again and compares. The release is 2026f, of 2026-10-27: 2026c, the one first written here, has rules for Cuba that are out of date from 2026-11-01 |
| M2 | The language | the syntax of `zone` and `tz` (Q8, Q3), the typechecker (with `type.date_range_empty`, 5.2 (1)), labels, `viz run` (`advance`, `start`), the trace and wire formats. **Built** (5.5): the parser and the typechecker (`syntax.zone_name_form`, `syntax.tz_form`, `type.zone_needs_tz`, `type.tz_release`, `type.unknown_zone`, `type.date_range_empty`), the package's zones by name (`lang/zones.ts`), labels in every format as in 0.1, `viz run`; tested by `test/zones.ts`. There is no `viz format` command to extend. The wire is the runtime's, so its cases are M4's |
| M3 | The checker | the ticker lengths and its guard at the last non-empty unit (5.2 (1)), `Clocks`, `timeConstants`; G5; the regression gate G7. **Built** (5.5): the five sites of 5.2 (1), `Clocks`, `longestUnit`, `Clocks.pass`; G5 (`run-timed.ts --zones` and the written programs of `test/zones.ts`); G7 (`differential/dates-golden.json`, recorded with the checker of before M2; O4 and O6 wrote runs of it again); the mutations of M2 and M3, each failing a gate |
| M4 | The code and the runtime | the module's data and the validator (PO17 part 2), the runtime's timer at a date (5.2 (5)), the runtime's check (`runtime.tz_mismatch`), the HTTP adapter; G3, G6; Q7's monitor, always on for a program with a named zone, and its gate (a host whose data differs from the pinned table at a step's instant, and one without the zone: each reported once). **Built** (5.6): the module's zones and their hash (`lang/zones.ts`, `zoneRef`), the validator, the load check, the timer at a date, the monitor (`runtime/host-zone.ts`), in the durable runtime too; G3 (`test/conformance/cases/zone-*`), G6 and the monitor's gate, with their mutations (`test/zones-runtime.ts`). `gen.named_zones` and `runtime.named_zones` are retired: they stay in the registry, and nothing gives them |
| M5 | Documentation | docs/spec.md "Dates", docs/limitations.md (the entry "A named time zone is fixed in the program" checked against what is built), an example. **Built:** docs/spec.md, "Named zones"; `examples/daily-cutoff`, whose wrong component is proved with `zone +01:00` and has a counterexample in Paris (`test/examples/check-examples.ts` checks both), in the tour, the conformance tests and every test that walks the examples |

M1 is independent of everything else in 0.2. M3 and M4 need M2.

## 11. Open items

- **O1. A zone chosen per instance.** A user's own zone, read from a message, is not a static property of a type.
  Proposed: a finite declared type of zones (`type Z = zones { Europe/Paris, America/Sao_Paulo }`) and date types
  parameterized by a value of it; the checker explores each zone, the cost multiplying by their number (Q4, option b).
- **O2. Watching the world's rules.** Closed by Q7: A-TZ1's agreement with the host's data (A-TZ1a) is monitored by
  the runtime monitor of section 8, always on for a program with a named zone (M4); the host data's agreement with
  the authorities (A-TZ1b) stays a named assumption. Proposed besides, as a planning aid with no proof obligation:
  a `viz tz-diff` command that lists, for a program, the transitions of its spans that a newer release changes, so
  a re-check can be planned before the rules take effect.
- **O3. Instants shown in local time.** Traces show `time` instants from the start of the run (`@5000ms`). Showing
  them in a named zone is presentation only, with no proof obligation, and is left to item 10's renderer.

- **O4. The last instant of a run with several clocks.** Closed by solution (a), **accepted by the owner
  (2026-12-22)**. It was present in 0.1 too, with fixed offsets. When `viz run`'s
  `advance` stopped at the exact end of one clock's range, and another clock had a boundary at that instant, the
  `today` of that last step showed the other clock's new unit when no timer waited for it, and the unit that ended when
  one did; the checker's `tick` takes no boundary step there (5.2 (1)). No verdict depends on it: every step at that
  instant is refused (`outside_date_range`). Solutions: (a) `advance` passes at once only the boundaries before the
  end of the span, so the unit that ended is shown, as in the checker; (b) it takes every boundary at that instant.
  As built: `advance` passes at once no boundary at the end of the first range that ends or later, and its loop already
  took none there, so both cases show the unit that ended. The comparison of G5 with the definition no longer accepts
  the next unit at that instant, and `test/zones.ts` has both cases, in fixed offsets and in named zones, and the
  mutation that passes the boundary. The checker writes the steps of a counterexample with the
  same `advance`, so one whose last step is at that instant shows the unit that ended too. AGENTS.md counts the counterexample
  as part of the verdict, hence the owner's review: over 5,928 programs compared with the checker of before, 5
  counterexamples change, each in the dates of its last step only; no result, property, count or step does. In G7's record 25 programs of 305
  change, all with two clocks, in the digest of their runs only, and each difference was read as the `today` of one
  clock, one unit back, in the steps at the end instant; where the clock had shown its last unit, the list of enabled
  steps also gained its `tick`, listed then for every clock with a later unit (O6 has since taken every `tick` out of
  that list). Those 25 digests were written
  again, and no other. To undo the change, remove the bound in `advance`, write those digests again (with
  O6's list), and
  with them the comparison of G5 at that instant and the cases and the mutation of `test/zones.ts`.

- **O5. An instance stored under one release and restored by another.** A durable store keeps an instance across an
  upgrade of the package, and its state is one that the old rules made. **(a) is built** (5.8, Theorem 3): each instance
  carries the release and the hashes of the rules its clocks read; one of the same hashes goes on under another release,
  and one of others is refused before any step (`runtime.tz_stored_mismatch`). Open: (b) the date each timer waits for
  is stored too, with the rules themselves, and a restore arms it again at f(L_d) under the new rules when the two agree
  up to the state's instant. Its design and its proof obligation are at the end of 5.8; no code.

- **O6. Steps listed that no trace may have.** Closed by solution (a), **accepted by the owner (2026-12-23)**. At the end
  of a trace, `enabled` of `viz run` listed the checker's boundary step (`tick`) of each clock of dates, which a trace may
  not name, and at the end of a range the steps that are refused there; so it did before named zones. No verdict reads
  the list. At the stop of a seeded run neither was listed.
  Solutions: (a) the same rule at the end of a trace. Compared over the 305 programs of G7's record, 299 change, in that
  list alone: a `tick` less, or, at the end of the range, no step; the check, the module and the steps of each run are
  equal. Those digests are then written again, which asks for the owner's review; (b) the list stays, and docs/spec.md
  says what it holds. As built: one rule for every stop (`listEnabled`), which also leaves out the move of a timeline that
  would take its counter past the exact integers, refused too. The 299 outputs were compared field by field with those of
  before: 440 runs list a `tick` less, 433 end at the end of the range and list no step (the peer's send or a delivery
  before), and nothing else differs. Those 299 digests, all of runs, were written again, and no other.

- **O7. A start finer than its number.** The start of a run was held as a number of ms since the start of the range. Far
  into the range its last decimals did not fit: a start 21 h 35 min in, written `…:00.000000000008`, ran as
  `…:00.000000000015`, which was the start the trace showed and replayed. No verdict reads it: `viz check` covers every
  start. Solutions: (a) hold a start as whole ms and its decimals apart, and count the ticks from the two, so that
  every start of at most 9 decimals of ms is the one written; (b) refuse such a start with `trace.decimals`.
  **Closed by (a), accepted by the owner (2026-12-23):** 5.7. AGENTS.md counts the counterexample as part of the verdict,
  hence the review: a counterexample whose start has decimals of ms shows the exact start. None of the 305 programs of
  G7's record has one, so no digest changes for it; the cases of G8 hold it.

- **O8. The release in the key of a verdict cache.** No cache exists, so no verdict can be reused under other rules.
  When item 10 builds it, its key must hold the release and, for each date type of a named zone, the hash of its rules
  (5.6). By Lemma 7 the hash alone keeps the verdict; the release is in the text of the proof. Solutions: (a) both in the
  key; (b) the version of the package, which fixes the release, and so every table. Proposed: (b) if the key has the
  version anyway, which a change of the checker needs, else (a).

- **O9. Going on with an instance of other rules.** An instance that 5.8 refuses can only go on under the version that
  stored it. If it lives long (a subscription) and its rules changed, that version must then be kept as long as the
  instance. Solutions: (a) O5 (b): the runtime makes the state that the new rules give, where the two agree up to its
  instant, with no decision to take; (b) a command of the operator, run with the runtime stopped, that names an instance
  and the rules it has and is to have, writes the new record and, with it, a breach that says which rules made the
  state: the theorem does not cover what follows, and the report says so for good; (c) a move of single instances to
  another store, so that one store holds those of the old rules and the new version takes the rest without waiting for
  them. (a) does not cover a change that reaches back before the instance's instant (a release that corrects the past,
  or an upgrade made after the change took effect), which leaves (b). Proposed: (a), then (b) for what is left.

## 12. Decisions for the owner

**Decided by the owner (2026-12-19):** Q1 as recommended, (a): the O-mono semantics. **The other questions, decided by the owner (2026-12-19) under the condition that each obeys the principles of the design:** Q2 (b), Q3 (a), Q4 (a) in 0.2, with (b) after under O1, Q5 (a), Q6 (a), Q7 (a, changed under the owner's condition: principle 5 of the design, the closed loop: a monitor off by default leaves A-TZ1, an assumption the verdict rests on and that can be watched, neither proven nor monitored in a default run; the monitor is therefore always on for a program with a named zone, and also reports a host without data for the zone; it reads the host's data in the monitor only, never in the semantics, so no verdict changes), Q8 (a).

- **Q1. Semantics of gaps and overlaps.** (a) **O-mono** (section 3): a unit begins the first time the wall clock
  reaches its label; a unit is empty exactly when the clock reaches its two endpoint labels at the same instant
  (Lemma 3), not whenever its label lies in a gap (with G = 2h, the Paris unit 02:00 of 2027-03-28 lasts one hour);
  repeated wall times belong to the unit current at the jump. `now(D)` never
  goes back. (b) **O-wall**: `now(D)` is the unit of the wall clock; in an overlap it can go back (a day, at a
  midnight jump back), units are no longer intervals, and the window rule, the urgency of the boundary step and the
  monotony that 0.1 programs assume all need new proofs. (c) **Refuse**: only types for which Lemma 5's condition
  holds over the span (and with no empty unit) are accepted; O-mono and O-wall then coincide, but whether a program is
  accepted depends on the release, and a fine unit near any transition is refused. Impact: (a) keeps every 0.1
  argument and adds Lemmas 1 to 5; (b) is the most literal and the most expensive to prove; (c) is the smallest
  change and the least useful. **Recommended: (a).**
- **Q2. The source of the tz data.** (a) VIZ's own compiler of the release's source files; (b) the release's compiled
  files (TZif), vendored with recorded hashes and recompiled in CI, read by VIZ's reader (section 6); (c) the host's
  `Intl` data. Impact: (a) adds a compiler of a rich rule language to the trusted base; (b) trusts the release's own
  compiler (A-TZ2, checked by recompiling) and adds a small reader; (c) makes verdicts depend on the host, which
  principle 2 forbids. **Recommended: (b)**, with (a) possible later as a second, independent derivation compared in
  CI.
- **Q3. Where the release is pinned.** (a) The program states it (`tz 2026f` in the service) and VIZ refuses another;
  (b) the vizlang release pins it silently. Impact: (a) makes an update of the rules a visible change to the program
  (a silent default would be an assumption nobody wrote, D1's reasoning); (b) changes verdicts on an upgrade with no
  change to the program. **Recommended: (a)**, required as soon as a named zone is used.
- **Q4. Zones per type or per instance.** (a) One zone per date type, static (this document); (b) a finite declared
  type of zones and date types parameterized by it (O1). **Recommended: (a) in 0.2**, (b) after, with its own proof.
- **Q5. A label in a gap as a value.** (a) Accepted on the wire and in messages, like any unit of the range (label
  arithmetic produces such values anyway); (b) refused as a bad message (400). **Recommended: (a)**: (b) would make
  `d + 1` produce values the wire refuses.
- **Q6. A trace's `start` without an offset in an ambiguous instant.** (a) Refused, with the two readings (or the gap)
  in the message; (b) the earlier instant. **Recommended: (a)**: the checker always writes the offset, so only a
  hand-written trace meets the case.
- **Q7. Monitoring A-TZ1.** (a) A runtime monitor that compares the pinned table with the host's data at each step
  (A-TZ1a) and reports `tz_rules_differ` through `onBreach` (item 8), never changing the clock; (b) assumed only.
  Impact: (a) makes the assumption visible where it matters, at the cost of reading `Intl` in the monitor only (never
  in the semantics); (b) is silent when a government changes its rules. **Recommended: (a).** The draft proposed the
  monitor opt-in, off by default; as decided above, it is always on for a program with a named zone, the one default
  M4 implements.
- **Q8. The syntax of a zone name.** (a) The IANA name as a token after `zone` (`zone Europe/Paris`, letters, digits,
  `/`, `_`, `-`, `+`), the fixed offsets keeping their form; (b) a quoted name, which would bring string literals into
  the language. **Recommended: (a).**
