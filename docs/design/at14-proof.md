# AT14: comparing two stored instants is exact (the proof)

The proof gate of D2 (docs/design/0.1-language.md, "Comparing two instants: splitting zones"). It shows that the
checker's search, which splits zones on the atoms of G*, extrapolates them with Extra_M and intersects them again
with those atoms, reaches exactly the discrete states that the program reaches. **Status:** the first version was
reviewed on 2026-12-08, with two results taken from papers and not proved here. This version proves them, and the
steps that it gave without an argument, and rests on nothing outside this document. It waits for its review
(section 7). Every lemma about zones is also checked by program (section 6).

## 1. Setting

- **Values.** Instants and clocks are real numbers. "Whole" means a whole number of ms.
- **Clocks.** Each stored instant t is a clock x = now − t (src/check/timed.ts). Shifted by S, the largest offset of
  an instant in the future, every clock is never negative: x′ = x + S ≥ 0. Below, every clock is shifted. The
  difference of two clocks is the same shifted or not.
- **Operations** of a step, in the order the step function makes them:
  - **delay**: every clock grows by the same d ≥ 0, within the invariants (x ≤ c);
  - **guard on one clock**: x ~ c, ~ ∈ {<, ≤, =, ≥, >}, c whole, c ≤ K (c may be negative: then x ≥ 0 decides it);
  - **diagonal guard**: x − y ~ c, with c in the set C of constants of G*;
  - **constant reset**: x := c, c whole, 0 ≤ c ≤ R (an instant `now ± D`; a timer, a timeout or the instant of a
    property that starts now);
  - **copy**: x := y (an instant copied, or a timer started at a stored one: the step function shares the handle);
  - **interval reset**: x :∈ [c1, c2], whole bounds, 0 ≤ c1 ≤ c2 ≤ R (an instant chosen in its window at arrival);
  - **deactivation**: x is dropped (an instant that no place holds any more).

  With a clock of dates, the start of a run makes several clocks at once. It happens once, before any clock exists.
- **Constants.** K bounds the constants of one-clock guards and invariants, R the resets, D = max |c| over C. The
  checker (src/check/timed.ts, `timeConstants`) takes B as the largest of: the lag, every bound of a `time[A..B]`
  window, every contract timeout, every `within` and `for` window, every value of a `duration` type, every duration
  written in a handler, and the longest unit of each clock of dates. An instant has at most one duration added (the
  type checker refuses a second one), so an offset is at most B in size. Then S = B, and:
  - R ≤ 2·B: a reset is S less an offset;
  - K ≤ 3·B + lag: a guard compares two offsets, at most 2·B apart, and an invariant is a duration and the lag; the
    shift adds B to either;
  - D ≤ 2·B: a comparison of two stored instants compares two offsets.

  When C is not empty, M = 4·B + lag. When C is empty, M = 3·B + lag, as in step 6.
- **C** is the set of constants of every comparison of two instants that are not `now`: two time variables, a
  variable and a handler parameter, or two parameters (src/check/timed.ts, `diagonalConstants`), each with both
  signs. The constants of comparisons with a parameter are in C for D, so that M ≥ R + D covers them (the interval
  reset case below); they cost pieces, never exactness, and the search would be exact without them (section 6).
- **G\*.** The atoms x − y ≤ c and x − y < c, for c in C ∪ −C, over the ordered pairs of clocks held in time
  variables (the instants in the fields of a map's entries count as time variables). Only time variables and handler
  parameters appear in a comparison of two instants. A clock reaches a time variable only from `now ± D`, a window, or
  another time variable or parameter: never from a timer, a timeout or a property. The checker uses every pair of
  variable clocks, with every constant: a finer set than the design's G\*, which only makes the pieces finer.
- **Parameters.** A handler parameter of type time is a field `time[A..B]` of the message, and nothing else: it is
  made by an interval reset when the message arrives, in the same step, and it lives only in that step. Its
  comparisons are guards on that step's exact zone (no extrapolation happens within a step).

**The hypotheses**, and what each is for:

| | Hypothesis | Where it is used |
|---|---|---|
| H1 | every constant is whole (or all are multiples of one unit, which is the same) | Lemmas A, B, 1, C and F: a region decides the comparisons with whole constants only |
| H2 | every clock, shifted, is never negative | Lemma F: a clock at most M is at most M more than any other, and the bounds −x ≤ c are never dropped |
| H3a | M ≥ K | Lemma 1: a guard on a clock beyond M; Lemma I: the bound of an invariant |
| H3b | M ≥ R | Lemma 1: a new clock is one that the region describes |
| H3c | M ≥ R + D, when C is not empty | Lemma 1, one case: an atom between a new clock and one beyond M |
| H4 | the sums of the zones are exact numbers | Lemma E, for the code (4.2) |

The extrapolation stays inside the region closure for every whole M ≥ 0, without H3 (Lemmas F and 2). In section 4 only Lemma I
uses H3, and of it H3a. H3 is what makes the regions up to M, with the atoms, a bisimulation. The M of the checker satisfies
H3a, H3b and H3c, by the bounds on K, R and D above.

## 2. The relation ≈

Two valuations a and b of the same clocks are **equivalent**, a ≈ b, when:
1. **regions up to M**: for each clock, a(x) > M iff b(x) > M; for the clocks at most M, the same integer parts, the
   same clocks with a zero fractional part, and the same order of the fractional parts (equal ones included);
2. **atoms**: every atom of G\* has the same truth value in a and b.

≈ is an equivalence. It has finite index: finitely many regions up to M, and finitely many truth assignments to the
finitely many atoms.

Write a(0) = 0 for the zero clock, and L(a) for the set of 0 and the clocks x with a(x) ≤ M.

**Lemma A (a region is its whole comparisons).** Let a, b ≥ 0. They satisfy part 1 iff (i) L(a) = L(b) = L, and (ii)
for all x, y in L and every whole k: a(x) − a(y) ≤ k iff b(x) − b(y) ≤ k.

*Proof.* (i) is the first clause of part 1. For x, y in L write a(x) − a(y) = I + f, with I the difference of the
integer parts and f that of the fractional parts, so −1 < f < 1. Then a(x) − a(y) ≤ k iff I < k, or I = k and f ≤ 0.
Part 1 gives b the same I and the same sign of f (the fractional part of 0 is 0), so it gives (ii). Conversely, (ii)
with y = 0 gives a(x) and b(x) the same least whole number not below them, and with x = 0, for a(y) and b(y), the same
greatest one not above: so the same integer part, and a zero fractional part together. Then (ii) with k = I says
whether f ≤ 0, for the pair x, y and for y, x: the same order of the fractional parts. ∎

Since s < k iff not −s ≤ −k, (ii) holds for < too, and so for =, ≥ and >.

**Lemma B (a map between equivalent valuations).** If a and b satisfy part 1, there is an increasing bijection φ of
the real numbers with φ(t + 1) = φ(t) + 1, φ(0) = 0, and φ(a(x)) = b(x) for every x in L. For it, and all real s, t and
whole k: s − t ≤ k iff φ(s) − φ(t) ≤ k.

*Proof.* Let 0 = f₀ < f₁ < … < f_m < 1 be the fractional parts of a on L, and 0 = g₀ < … < g_m < 1 those of b. By part
1 there are as many, and the clocks with f_i in a are those with g_i in b. Let φ take f_i to g_i and 1 to 1, be linear
between two of them, and go on by φ(t + n) = φ(t) + n for whole n. It is increasing and onto. φ(a(x)) is the integer
part of a(x), which is that of b(x), plus the fractional part of b(x). Last, s ≤ t + k iff φ(s) ≤ φ(t + k) = φ(t) + k. ∎

So φ(n) = n for whole n, and t ≤ n iff φ(t) ≤ n.

## 3. Lemma 1: ≈ is a time-abstract bisimulation

Within a step, part 2 is asked for more pairs. Let W be the clocks of the time variables, and those made in the step
so far. At the start of a step W is the clocks of the variables, and part 2 for W is that of ≈. At its end, the clocks
that no variable holds leave W.

**Lemma 1.** Assume H1, H2, H3a, H3b, and H3c when C is not empty. Let a and b satisfy part 1, and part 2 for all pairs
of W. For each operation from a there is one from b, with the same truth of the guard if it is one, whose results
satisfy part 1, and part 2 for all pairs of the new W.

*Proof.* Let φ be the map of Lemma B for a and b, and L = L(a) = L(b).
- **Delay.** For the delay d ≥ 0 from a, take d′ = −φ(−d) from b. −d ≤ 0 gives φ(−d) ≤ 0, so d′ ≥ 0. For x in L and
  whole k, a(x) + d ≤ k iff a(x) − (−d) ≤ k iff φ(a(x)) − φ(−d) ≤ k iff b(x) + d′ ≤ k. In the same way a(x) + d ≥ k
  iff −d − a(x) ≤ −k iff φ(−d) − φ(a(x)) ≤ −k iff b(x) + d′ ≥ k. With k = M: the same clocks of L stay at most M, and
  a clock beyond M stays beyond. The difference of two clocks does not change. So (i) and (ii) of Lemma A hold, which is
  part 1, and no atom changes, which is part 2. An invariant x ≤ c has c ≤ K ≤ M: it holds after both delays or after
  neither, and one that holds at the end of a delay held all through it.
- **Guard on one clock**, x ~ c. If x is in L, then a(x) − 0 ~ c iff b(x) − 0 ~ c by Lemma A. If not, a(x) > M ≥ K ≥ c
  and b(x) > c: the same truth value. (This, and the invariants, is where H3a is used.)
- **Diagonal guard.** It says that an atom, or each of two, holds or fails, for a pair of W: the same by part 2.
- **Interval reset x :∈ [c1, c2].** For the value v chosen from a, take v′ = φ(v) from b. The bounds are whole, so
  c1 ≤ v ≤ c2 gives c1 ≤ v′ ≤ c2. Part 1: v ≤ R ≤ M (H3b), so x is in L on both sides; for another z in L and whole k,
  v − a(z) ≤ k iff v′ − b(z) ≤ k by Lemma B, and the same for z − x; the other pairs are as before. Part 2, for a z in
  W: if z is in L, part 1 decides every atom of x and z, whose constants are whole. If z is not in L, then
  x − z < R − M ≤ −D on both sides (H3c), below every constant of C ∪ −C. So for every such c, x − z ≤ c and x − z < c
  hold, and z − x ≤ c and z − x < c fail, on both sides. This is the only place where M ≥ R + D is used.
- **Constant reset x := c.** The interval reset with c1 = c2 = c.
- **Copy x := y.** The variable shares the clock of y: no valuation changes. y is a clock of a variable or one made in
  this step (section 1, G\*), so it is in W already, and part 2 holds for its pairs.
- **Deactivation.** Fewer clocks and fewer pairs on both sides. ∎

So let a ≈ b, and take a step of the program from (q, a), a discrete state with a valuation, to (q₁, a₁). From (q, b) there
is a step with the same action and the same outcome of each guard, so with the same discrete result, to some (q₁, b₁) with
a₁ ≈ b₁. Whether a state or a step is a failure (a property, a deadlock, a runtime error) is decided by the discrete
state, by guards and by invariants: so it is one from both or from neither.

The interval reset was the open question of the design. The map φ answers it: it is defined for every real number, so for
the value v too, wherever v lies among the fractional parts.

## 4. The zones of the checker

### 4.1 Bounds and matrices

A **bound** is ∞ or a pair (c, ≺), c whole, ≺ ∈ {<, ≤}. A real d satisfies (c, ≺) when d ≺ c, and always ∞. Bounds are
ordered by (c, <) < (c, ≤) < (c + 1, <) < ∞: the smaller one allows less. The sum of (c, ≺) and (c′, ≺′) is c + c′, with
≤ if both have it and < otherwise. It keeps the order, and if d satisfies β and e satisfies γ, d + e satisfies β + γ. A
bound is **negative** when it is below (0, ≤), that is, when 0 does not satisfy it. β(d) is the least bound that the real
d satisfies: (d, ≤) for a whole d, and (⌈d⌉, <) for another. So d satisfies γ iff β(d) ≤ γ, and β(d + e) ≤ β(d) + β(e).

A **matrix** m over 0 … n has a bound m_ij for each i, j, with m_ii ≤ (0, ≤). [m] is the set of the valuations v, with
v₀ = 0, in which v_i − v_j satisfies m_ij for all i, j. Its graph has an edge from i to j of weight m_ij, and the weight
of a walk is the sum of its edges. m is **closed** when m_ii = (0, ≤) and m_ij ≤ m_ik + m_kj for all i, j, k. Every
constant of a matrix here is whole (H1).

**Lemma C (when bounds have a solution).** [m] is not empty iff no cycle of m has negative weight.

*Proof.* If v is in [m], the differences around a cycle sum to 0, and 0 satisfies its weight. Conversely let no cycle be
negative. Let N = n + 1 and ε = 1/(N + 1), and let w_ij be c for m_ij = (c, ≤) and c − ε for (c, <). A simple cycle has
at most N edges. If its weight in m is (c, ≤), then c ≥ 0, and its weight in w is c. If it is (c, <), then c ≥ 1, since
(0, <) is negative and c is whole, and its weight in w is at least 1 − Nε > 0. So no cycle is negative in w, and there is
a least weight u_i in w of the walks that start at i (the empty one has weight 0). u_i ≤ w_ij + u_j, so v_i = u_i − u₀ has
v_i − v_j ≤ w_ij, which satisfies m_ij. ∎

**Lemma D (closed matrices).** Let m be closed.
1. Values v for some of the indices that satisfy the bounds of m between them extend to values for all of them that do.
   So [m] is not empty.
2. For i ≠ j, m_ij is the least bound that v_i − v_j satisfies for every v in [m].
3. If m and m′ are closed, [m] ⊆ [m′] iff m_ij ≤ m′_ij for all i, j. So two closed matrices with the same valuations are
   equal.

*Proof.* (1) Add one index k. Each index a that has a value asks v_k − v_a to satisfy m_ka, and v_a − v_k to satisfy
m_ak: two half-lines for v_k, one bounded from above and one from below (or the whole line). Two that are bounded on the
same side have a common point. One from above, by a, and one from below, by b, have one iff v_b − v_a satisfies m_bk + m_ka.
It does: for a ≠ b it satisfies m_ba ≤ m_bk + m_ka, and for a = b, 0 satisfies m_ak + m_ka ≥ m_aa = (0, ≤). Finitely many
intervals of the line of which every two have a common point have one that is in all. So v_k exists. Values for all the
indices, less the one of 0, are a valuation of [m].
(2) By (1), every real d that satisfies m_ij and for which −d satisfies m_ji is v_i − v_j for some v in [m]. And
m_ij + m_ji ≥ m_ii is not negative. If m_ij = (c, ≤), then d = c is such a d, and satisfies no bound below (c, ≤). If
m_ij = (c, <), then m_ji is ∞ or has a constant e with c + e ≥ 1, so every d between c − 1 and c is one, and no bound below
(c, <) has them all. If m_ij = ∞, every d that is large enough is one.
(3) If the entries of m are at most those of m′, [m] ⊆ [m′]. Conversely, every v in [m] satisfies m′_ij, so m_ij ≤ m′_ij by
(2); and m_ii = m′_ii. ∎

**Lemma E (the operations of the code).** With exact sums (H4), the operations of `Zone` (src/check/dbm.ts) on a closed
matrix m do what their names say. They give closed matrices, or a negative m_ii where the result is empty.
- **`close`**, on any matrix with m_ii = (0, ≤). Every value that it writes is the weight of a walk of m, so [m] does not
  change. After the round of k, the entry of (i, j) is at most the weight of every simple path from i to j (for i = j, of
  every simple cycle at i) whose inner indices are at most k. By induction: one that goes through k splits at k into two
  whose inner indices are less than k. The entries for these are at most their weights when (i, j) is looked at in the round
  of k; and entries only fall, so it does not matter in which order a round looks at them. If no cycle is negative, a walk
  weighs at least as much as a simple path in it. So each entry is at the end the least weight of the walks from i to j,
  and m_ii = (0, ≤); one walk after another is a walk, so the result is closed. If a cycle is negative, a simple one is,
  and m_ii is negative at the end for an i on it.
- **`constrain(i, j, b)`** adds the bound b on x_i − x_j. If b ≥ m_ij, nothing changes. Otherwise a walk that takes the new
  edge twice has in it the cycle of the edge and that from j to i, of weight b + m_ji. If that is not negative, a least walk
  takes the edge at most once, so the closure is min(m_kl, m_ki + b + m_jl), which the code computes. Column i and row j do
  not change then, as m_ki + b + m_ji ≥ m_ki and m_ji + b + m_jl ≥ m_jl: so it does not matter that they are read while the
  matrix is written. If it is negative, the zone is empty; the entries that are read are at most those of m, so that of (i, i)
  becomes at most m_ii + b + m_ji: negative.
- **`allows(i, j, b)`** says that b + m_ji is not negative: by the same argument, that the bound b leaves a valuation.
- **`up`** (time passes): m_i0 becomes ∞ for i ≥ 1. The result m′ is closed: only entries of column 0 grew, and an
  m′_i0 = ∞ with i ≥ 1 has to be at most m′_ik + m′_k0, in which m′_k0 = ∞ for k ≥ 1, and m′_i0 is for k = 0. For v in [m]
  and d ≥ 0, v + d is in [m′]. Let v be in [m′]. A d ≥ 0 with v − d in [m] is a value d ≥ 0 for the index 0 beside the values
  v_i of the others, as in the proof of D (1). There every two of the half-lines that m asks for have a common point. Each has
  one with [0, ∞) too: those from below always, and those from above since 0 is in them, as v satisfies m′_0j = m_0j. So there
  is a point in all.
- **`addClock(h, lo, hi)`**, with lo ≤ hi, is the closure of m with an edge from h to 0 of weight (hi, ≤) and one from 0 to
  h of weight (−lo, ≤): a walk to h or from h goes through 0, and the cycle of the two weighs hi − lo ≥ 0. Its valuations
  are those of m, each with every value of [lo, hi] for h.
- **`restrict`** leaves out rows and columns. What stays is closed, and its valuations are those of [m] restricted, by
  D (1).
- **`within`** compares entry by entry: inclusion, by D (3). ∎

So every zone of the search is closed and has whole constants, and the zone of a step has exactly the valuations that the
operations of the step give from those of the zone before it.

### 4.2 The numbers are exact

In the code a bound (c, ≤) is the number 2c + 1, and (c, <) is 2c. The sum of two is 2(c + c′), plus 1 if both have ≤. A
double holds every whole number up to 2^53. Durations are at most 2^47 ms, and a bound of a zone is a sum of them along a
path of clocks. So with durations near the largest, a few clocks are enough for a bound at or beyond 2^53. There the last
bit, which says whether the bound is strict, is lost: a zone can come out empty that is not, and a violation is missed.
Before the check below, the search said `proved` of a program with 11 instants of 2^47 ms, or 22 of 2^46 ms, and a
violation that `viz run` reaches. `test/exact-zones.ts` has them, and one with seven instants and a timer, the fewest that we
know: the extrapolation keeps each instant up to M = 4·B + lag from the one before, here 5·2^47 ms.

So H4 is not assumed: it is checked where a sum is made. `exact` (src/check/dbm.ts) lets ∞ and the numbers below 2^53 in
size pass. For another it stops the search, which is then `inconclusive`, with the code `limit.beyond_exact`.

**Lemma H (what is stored is exact).** As long as `exact` stops nothing, every number in a zone is the exact value of its
bound, and every comparison that the code makes comes out as with the exact values.

*Proof.* Let a and b be exact and below 2^53 in size. Halving them is exact, and so is the sum of the halves, which is at most
2^53 in size, and doubling it. Adding 1 is exact below 2^53. Above, it may be rounded; but rounding keeps the order, and
2^53 is a double, so the result is not below 2^53. The same holds below −2^53. So (*) the computed sum is below 2^53 in size
iff the exact one is, and then they are equal; and otherwise it is on the same side of every number below 2^53 in size. By
induction on the operations:
- `close` and `constrain` store a sum v only where v is less than the entry, and v passes `exact` then. In `constrain`,
  m_ki + b passes it before m_jl is added. If the exact v is 2^53 or more and the entry is finite, v is not less, exact or
  computed, and is not stored. If the entry is ∞, or v is −2^53 or less, the search stops.
- `addClock` passes all its sums. `restrict` and `up` make none.
- `allows` compares a sum with (0, ≤) and keeps nothing: right by (*), whatever the size of the sum. `within` and the store
  compare entries.
- `meets` says whether a zone has a point of a piece: a guard that holds or fails, a piece of the split, an atom. The bounds
  of a piece are on one difference x_i − x_j, and hold together for some value of it. The values of x_i − x_j in the zone are
  an interval, as it is convex (of whole numbers, for a timeline); so are those that a bound leaves; and intervals of which
  each two meet have a common point. So the zone has a point of the piece iff it has one of each bound, which `allows` says
  (Lemma C). A piece without a point is not made: it stops nothing, by however much it fails.
- `extrapolate` adds 2S or −2S to an entry and compares the sum with (M_i, ≤) and (−M_j, <), which are far below 2^53 in
  size: right, since rounding keeps the order. A sum between these two is exact, and taking the shift away gives the entry
  back. `close` comes after it, and `constrain` for the intersection.
- The constants themselves are at most M + S ≤ 4·2^47 + 2^47 + 2^47 in size. ∎

So a search that ends with a result satisfies H4 in all its zones. The same `exact` guards the integer zones of the
timelines (docs/design/f6b-proof.md), beside their own limit of 2^50. It also guards the instants of a counterexample, which
are sums of durations too: a violation whose counterexample needs an instant at or beyond 2^53 ticks is `inconclusive` with the
same code, and the reason names the violation. So is one whose counterexample takes a timeline's counter there. The counters
and the values of a timeline are found as distances from a source (`solveLines`), and each distance passes `exact`. They are the
greatest solution at or below the source. So any solution, moved until its largest number is at the source, is at or below
them, and they span the least that a solution spans. That can be twice the size of the largest number of a run, so the source is
at 2^53 − 1 and not at 0. If every number of some run is below 2^53 in size, they span at most 2^54 − 2, and no distance is
below −2^53 + 1: nothing stops.

A stop is never taken for a result. `BeyondExact` is a `ClockStop` (src/run/step.ts), which a step lets through also where it is
thrown inside a handler, whose other errors are errors of the program; the search says `inconclusive`, or, with acceleration,
starts again without it.

**Lemma H′ (when nothing is stopped).** Let N be the most clocks that a zone has within a step, those made in it included.
If (3N + 5)(M + S) < 2^52, `exact` stops no sum of the zones.

*Proof.* The zone of a step is the solutions of a system of bounds over its clocks and two instants, the ends of its delay:
N + 2 indices. Its bounds are those kept by the extrapolation of the stored zone, at most M in size, so M + S without the
shift, and the constants of the step, which are no larger. As long as the zone is not empty, a finite entry is the weight
of a simple path in this system: at most N + 1 edges, so (N + 1)(M + S) in size. This holds within `close` too, where an
entry read in the round of k is the least weight of the paths with inner indices less than k. `close` adds two entries.
`constrain` adds an entry of column i, the constant, and one of row j; if the zone becomes empty, that of row j may have
been lowered once, by another entry and the constant. That is at most 3(N + 1) + 2 terms of size M + S. And a bound with a
constant below 2^52 in size is a number below 2^53. ∎

With durations of up to a year, M + S ≤ 6·B is below 2^38, and it takes thousands of clocks to reach the limit.

**Lemma S (a common factor).** Let the component have no clock of dates and add no duration to a date. Let k > 0, and let each
duration of the program (`eachDuration`, src/check/timed.ts) be a whole number of ms when multiplied by k. In exact numbers,
the program with all of them multiplied by k has the same result, the same states and the same transitions.

*Proof.* Such a program uses an instant only to compare the difference of two instants with a sum of these durations, to make
another whose distance from it is between two such sums, and to let time pass up to a bound that is one. So v ↦ k·v takes each
run to a run of the other program with the same steps, and 1/k takes it back. In the search every bound is multiplied by k:
the constants, B, S, M and C are linear in the durations, and a sum, a minimum and a comparison of bounds go with a factor. ∎

So the reason of a stop says to divide all durations by a common factor, where the lemma holds (`dividable`,
src/check/timed.ts). It does not say so for the others. The units and the range of a clock of dates are constants too, and stay
as they are: in a range of two days a timer of 60 h never fires, and one of 30 h can. A duration added to a date is a number
of its units. And the numbers of a timeline are whole: see "A correction to AT16" in f6b-proof.md.

### 4.3 Extra_M stays inside the region closure

Let P be a closed matrix, so not empty, of clocks that are never negative: p_0i ≤ (0, ≤) for all i (H2). Let M ≥ 0 be
whole, M₀ = 0, and M_i = M for i ≥ 1. Let e_ii = (0, ≤), and for i ≠ j:
- e_ij = ∞ if p_ij > (M_i, ≤);
- e_ij = (−M_j, <) if p_ij < (−M_j, <);
- e_ij = p_ij otherwise.

Extra_M(P) is the closure of e. This is `extrapolate(M, shift)`: it adds the shift to the entries (S for a clock, 0 for the
zero clock), takes it away after the rule, and calls `close`. In each case p_ij ≤ e_ij, so P ⊆ [e] = Extra_M(P).

Every v in [e] has v_i ≥ 0: p_0i ≤ (0, ≤) = (M₀, ≤) is never dropped, and e_0i, which is p_0i or (−M, <), is at most (0, ≤).

**Lemma F.** Assume H1 and H2. For every v in Extra_M(P) there is a u in P in the same region up to M (part 1 of ≈).

*Proof.* Let L be the set of 0 and the i with v_i ≤ M. Let r be the matrix with r_ii = (0, ≤) and, for i ≠ j:
- r_ij = β(v_i − v_j) for i and j in L;
- r_ij = β(v_i) + (−M, <) for i in L and j not in L;
- r_ij = ∞ for i not in L.

*A valuation u in [r] is in the region of v.* For j not in L, r_0j = (−M, <), so u_j > M. For i and j in L and whole k:
if v_i − v_j ≤ k, then β(v_i − v_j) ≤ (k, ≤), so u_i − u_j ≤ k; if v_i − v_j > k, then v_j − v_i < −k, so
β(v_j − v_i) ≤ (−k, <) and u_i − u_j > k. With j = 0 and k = M, u_i ≤ M for i in L. So L(u) = L, and Lemma A gives part 1.

*r is closed*, that is, r_ij ≤ r_ik + r_kj. For k = i or k = j it holds, as r_ii and r_jj are (0, ≤). Let k be neither. If i
is not in L, r_ik = ∞. If k is not in L, r_kj = ∞. If both are in L, then for j in L the sum is
β(v_i − v_k) + β(v_k − v_j) ≥ β(v_i − v_j), and for j not in L it is β(v_i − v_k) + β(v_k) + (−M, <) ≥ β(v_i) + (−M, <).
(For i = j, β(v_i − v_i) = (0, ≤).)

So it is enough that P and [r] have a common valuation. By Lemma C they have one if the graph with the edges of both p and
r has no negative cycle. Suppose that it has one, and take one with the fewest edges, so a simple one. Two edges of p, one
after the other, could be replaced by one that weighs no more, since p is closed; if they are the whole cycle, it is not
negative. The same holds for r. One edge from i to i is not negative. So the edges of p and r alternate, and there are both.
Take an edge of p in the cycle, from i to j, with i ≠ j. The edge of r after it starts at j and is finite, so **j is in L**.
Let the edge of r before it be from h to i; so h is in L too.

*If i is in L*, then r_ij ≤ p_ij. For v is in [e], so v_i − v_j satisfies e_ij, that is, r_ij ≤ e_ij; and:
- if e_ij = p_ij, this is r_ij ≤ p_ij;
- if p_ij > (M_i, ≤): v_i − v_j ≤ v_i ≤ M_i, since v_j ≥ 0 and i is in L (for i = 0, v₀ = 0 = M₀). So
  r_ij ≤ (M_i, ≤) < p_ij;
- if p_ij < (−M_j, <): v_i − v_j < −M_j, so v_j > M_j + v_i ≥ M_j. But j is in L, so v_j ≤ M_j. This does not occur.

The edge of r from i to j in the place of that of p gives a negative cycle in which three edges of r come one after the
other, or that has edges of r alone. As r is closed, there is a negative cycle with fewer edges, or one edge from an index to
itself is negative: a contradiction.

*If i is not in L*, then (−M, <) + p_ij ≥ β(−v_j). Here i ≥ 1 and v_i > M, and v_i − v_j satisfies e_ij; and:
- if e_ij = p_ij: −v_i satisfies (−M, <) and v_i − v_j satisfies p_ij, so −v_j satisfies the sum;
- if p_ij > (M, ≤): the sum is at least (−M, <) + (M + 1, <) = (1, <), and β(−v_j) ≤ (0, ≤) is below it;
- if p_ij < (−M_j, <): v_j > M_j + v_i ≥ M_j, but j is in L. This does not occur.

So the edge of r from h to i and that of p from i to j weigh together β(v_h) + (−M, <) + p_ij ≥ β(v_h) + β(−v_j) ≥
β(v_h − v_j). If h = j, they are the whole cycle, and it is not negative. If not, this is r_hj, and the edge of r from h to
j in their place gives a negative cycle with fewer edges. Both are contradictions. ∎

**What the lemma does not say.** It does not use H3; nor that the constant is the same for every clock: with an M_i for each,
in the rule and in the regions, the proof is the same. And it says nothing of part 2. That u and v can differ in an atom
is why the zones are split first (section 6 has a program). What it keeps of the atoms is this:

**Lemma F′ (Extra_M keeps the small differences).** Let i, j ≥ 1 and |c| ≤ M. If x_i − x_j ≤ c in all of P, then in all of
Extra_M(P); and the same for x_i − x_j < c.

*Proof.* p_ij ≤ (c, ≤) by D (2). So p_ij ≤ (M, ≤) is not dropped, and e_ij is p_ij or (−M, <), which is at most (c, <). For <
in the same way. ∎

### 4.4 Lemma 2: a stored zone lies between its piece and the piece's ≈-closure

The checker, for each successor zone Z (closed), does (src/check/timed.ts, `splitDiagonal` and `normalize`):
1. **Split.** For each pair (x, y) of variable clocks, the difference x − y is put in one interval of C ∪ −C:
   below the smallest constant, equal to one, between two, or above the largest. Each piece P is Z intersected with
   one interval per pair: on P every atom has one truth value, and P's intervals, A, say which. The intervals of a pair
   are disjoint and cover the line, so the pieces are disjoint and cover Z. Empty pieces are dropped.
2. **Extrapolate.** Extra_M(P), on the shifted clocks that the state still names.
3. **Intersect again.** Z″ = Extra_M(P) ∩ A, closed.

**Lemma 2.** Assume H1 and H2. For every whole M ≥ 0, P ⊆ Z″ ⊆ [P]≈.

*Proof.* P ⊆ Extra_M(P) and P ⊆ A, so P ⊆ Z″. Let v be in Z″. By Lemma F some u in P satisfies part 1 with v. v is in A,
and so is u. A gives every atom of G\* its truth value: the interval of (x, y) says it for x − y and each c in C ∪ −C, and so
for y − x too, since −c is in the set with c. So u and v satisfy part 2, and v ≈ u. ∎

With M ≥ D, as in the checker, step 3 changes nothing: A is made of bounds on differences of two clocks with constants of
at most D in size, and Lemma F′ keeps them. The code makes the intersection all the same: Lemma 2 then holds whatever M is.
This is why no program shows the mutation of docs/design/item7-proof.md that leaves it out.

### 4.5 Monotony

**Lemma G.** Let P ⊆ Q be closed, with the same clocks, never negative. Then Extra_M(P) ⊆ Extra_M(Q). Every other operation
of section 1, the split and the intersection are monotone for inclusion too.

*Proof.* p_ij ≤ q_ij for all i, j, by D (3). For given i ≠ j, the rule takes a bound β to ∞ if β > (M_i, ≤), and otherwise to
the larger of β and (−M_j, <). If q_ij goes to ∞, nothing is asked of p_ij. If not, then p_ij ≤ q_ij ≤ (M_i, ≤) does not
either, and the larger one of p_ij and (−M_j, <) is at most that of q_ij and (−M_j, <). So each e_ij of P is at most that of
Q, and [e] of P is inside [e] of Q. Closing does not change these sets. The other operations take a set of valuations to those
that a relation leads to (a delay, a reset, a copy, a deactivation), or to its intersection with a fixed set (a guard, an
invariant, an interval of the split, A). Both are monotone. ∎

*The matrices have to be closed.* With M = 1, let P be the zone of x₂ ≤ 2 and x₁ − x₂ ≤ −1. x₁ ≤ 1 follows, so P is inside the
zone Q of x₁ ≤ 1. If the rule were used on these two bounds as they are, it would drop x₂ ≤ 2 and keep x₁ − x₂ ≤ −1, which
allows x₁ = 5, x₂ = 6. Extra_M(Q) keeps x₁ ≤ 1. Every zone of the search is closed when it is extrapolated (Lemma E).

### 4.6 No zone is empty

A step starts from the stored zone after the delay, within the invariants of its state (`elapse`, src/check/timed.ts). If that
zone were empty, no side of a guard would be possible and no action enabled, and the search would leave the state in silence.

**Lemma I.** Assume H1 to H3a. A stored zone is not empty, and every point of it satisfies the invariants of its discrete state.
So the zone that `elapse` gives is not empty, and every guard of the step has a side that the zone allows.

*Proof.* By induction on the order in which zones are stored. The first has no clocks, and its state no invariants. Let Y be
stored for q. A delay of 0 is allowed at every point of Y, so the zone after `elapse` has Y in it. In the step that follows:
- *The zone stays non-empty.* The sides of a guard cover every value of the difference, so the zone has a point of one of them;
  `meets` finds it (4.2), and only such a side is taken. A guard that an action requires is taken if the zone has a point of it,
  or the action is not enabled. A new clock takes any value of its interval beside each point. Dropping a clock keeps the others.
- *Every point at the end satisfies the invariants of the new state q₁* (`invariants`, src/run/step.ts). A step takes no time, so a
  clock keeps its value. Each invariant of q₁ is of one of these:
  - A clock that had an invariant in q. The bound is the same: the lag for a timer and for that of a map entry, 0 for the end of a
    unit of dates, and for a timeout the lag and the least duration of the state where its conversation is. That state changes in
    `enter`, which makes the clock anew or takes it away; where it changes elsewhere (`timeout`, `tidy`), the clock is taken away;
    and a contract with request clauses, whose reply changes it in the send, has no timeouts. All points satisfied this bound
    after `elapse`.
  - A new clock, of an instant that is now or later: a timer started `after` a duration, or `at` now or at a date; a timeout; the
    end of a unit of dates that now is in. So it is at most 0, not shifted, and every bound is at least 0.
  - The clock of a stored instant, for a timer started `at` it. The step function asks whether the instant is past, and keeps the
    clock only on the side where it is not: below 0. On the other, the timer has a new clock, of now.

So Z has a point, and is inside the invariants of q₁. Each piece P that is not dropped has one (`splitDiagonal`), and every clock
of an invariant is among those kept (`handlesOf`). Let v be in Z″. By Lemma 2 there is a u in P with v ≈ u. u satisfies x ≤ c, and
c ≤ K ≤ M (H3a), so v does too, by part 1 of ≈. Z″ has P in it, so it is not empty. A zone that the acceleration makes for q
(`later`, src/check/accelerate.ts) is made within the same invariants, with the timer just armed, and is left out if it is empty. ∎

`elapse` looks, all the same, and an empty zone is an internal error. A mutation in `test/extrapolation.ts` keeps the clock of a
timeout when the conversation goes on to a state with a shorter one: without that look, the search says `proved` of a program
with a violation.

## 5. Theorem: the search is exact

The search starts from the initial discrete state with its zone, which has no clocks (with a clock of dates, from one zone
for each start). From each stored (q, Y) it takes every action, with every outcome of the guards that Y allows, computes
the exact successor zone Z (Lemma E), splits and normalizes it (4.4), and stores each Z″ with its discrete state, unless a
zone stored for the same discrete state contains it. A stored zone is never taken away.

**Theorem.** Assume H1 to H4. Every discrete state and every failure that the search finds is one that a concrete run
reaches. If the search has explored all that it stored, it has found every one that a concrete run reaches.

- **Soundness: every concrete run is covered.** When all is explored, for every concrete run to (q, a) there is a stored
  (q, Y) with a in Y. By induction on the steps. It holds at the start. Let a be in the stored Y, and let the run go on to
  (q₁, a₁). Y has been explored, with the action of the run and its outcome of the guards. So a₁ is in that successor zone Z,
  in one of its pieces P, and P ⊆ Z″. Z″ is stored, or inside a zone that is. A failure of the run at (q, a), or in the
  step from it, is found when Y is explored. This uses P ⊆ Z″ and that `within` is inclusion, and neither H3 nor Lemma G.
- **Completeness: nothing else is found.** For every stored (q, Y) and every v in Y, some concrete run reaches a (q, a) with
  a ≈ v. By induction on the order in which zones are stored. For the first ones it holds with a = v. Let Z″ be stored for
  q₁, from the stored (q, Y), by its piece P, and let v be in Z″. By Lemma 2 there is a u in P with u ≈ v. Z is exact, so a
  step leads from (q, y) to (q₁, u), for some y in Y. No run need reach y itself. But by the hypothesis for Y, a concrete run
  reaches some (q, a) with a ≈ y, and by Lemma 1 a step leads from there to some (q₁, a₁) with a₁ ≈ u. ≈ is transitive, so
  a₁ ≈ v. A failure found at y in Y, or in a step from it, is one at that a, by Lemma 1.
- **Termination.** Let the discrete states be finitely many (if not, the state budget ends the search). Each has a fixed
  number of clocks. An entry e_ij is ∞, or a bound with a constant from −M to M: at most 2(2M + 1) + 1 values. There are
  finitely many sets A, and Z″ is the closure of e with the bounds of A. So a discrete state has finitely many stored zones.
- **Inclusion (D3).** Soundness has it already: what a zone inside a stored one covers, the stored one covers. Lemma G says
  more: every successor of the smaller zone is inside the successor of the larger one with the same action, the same
  outcomes of the guards and the same intervals A.
- **Programs without comparisons of two instants**: C is empty, there is no split, part 2 of ≈ asks nothing, and M = 3·B + lag
  as in step 6 satisfies H3a and H3b, which are all that Lemma 1 needs then. Their states, counts and bytes are those of
  step 6.

A violation is also replayed: the checker solves its trace for the instants, and `viz run` takes the steps.

### 5.1 Timers that fire for ever at one instant

With a lag of 0 a deadline that is due lets no time pass. Call a *still run* from (q, a) an endless run of firings of
timers and of contract timeouts alone, in which no time passes. `viz check` gives the warning
`warning.time_stands_still` when some concrete run reaches a state with a still run, and for no other program, once
the search has explored all that it stored (`src/check/standing.ts`). A state from which time never passes, whatever
happens, has one or leads to one: while time cannot pass a deadline is due, and a run that takes only firings meets no
state without one. (A date that has no next unit lets no time pass either. There nothing is done at all, so it is not
this.) With a lag above 0 there is nothing to look for: what is started again is not at its limit, so a run that lets
each deadline fire at its limit goes on in time.

The *names* are the timers, those of the entries of a map by the map, and the contract timeouts of 0 ms.

**Lemma J (the chain of a still run).** *A still run has an endless chain of firings in which the handler of each
starts the deadline of the next, due at once, and that deadline stays due until it fires.*

*Proof.* A deadline fires once for each time that it is started: by `start`, or by a `send` that takes a conversation
into a state with a timeout. So every firing of the run is of a deadline that was there at the beginning, or that an
earlier firing of the run started; call that one its parent. A deadline that fires in the run is due at its one
instant, so a timeout of more than 0 ms has no parent, nor has a timer started `after D` or `at now + D` with D > 0.
Finitely many are there at the beginning, and a handler starts finitely many. So the firings make finitely many trees,
each with finitely many branches at each node. There are infinitely many firings, so one tree has an endless branch.
Between a parent and its child the deadline is not started again, or the later start would be the parent, and not
cancelled, or it would not fire. ∎

**By the text** (`rounds`). Let name u follow name t when a `start` of the handler of t can make u due at once, or a
`send` in it is on the port of u. Keep the names that lead round to themselves, and those that such a one leads to.
*Every other name fires finitely often in a still run.* Its parents, back to the beginning, are not kept either, since
what follows a kept name is kept. No name comes twice among them, or it would lead round to itself. So these firings
are at most as deep in their trees as there are names, and there are finitely many. So some endless rest of the run
fires kept names only, and a still run that is the rest of another is as good. If no name is kept there is none, and
the search is not asked. A periodic timer, `on hb { start hb after 1s }`, is not kept, and its firings beside another
deadline are not looked at.

**By the graph of the search** (`Chain`). Its nodes are pairs of a stored state and a kept name, one that is due
there. When the search takes from a stored state the firing of a kept t, into the zone Z″ that the stored state i has
or contains, it gets for each kept u that Z″ allows to be due: an edge to (i, u) from (the state, u), if u was due
there; and a *marked* edge to (i, u) from (the state, t), if u follows t. *If a concrete run reaches a still run, some
strongly connected part has a marked edge inside.* Take the rest of the run that fires kept names only. By soundness
each of its states lies in a stored one, and the next one in the stored state that the edge leads to. With the name
that the chain of Lemma J waits for, this is an endless walk in the graph, and each firing of the chain is a marked
edge. The graph is finite, so from some point on the walk stays in one part, and takes marked edges there. With
`--accelerate`, a successor that is not stored has no kept name due: it is pass-through, so nothing but its own cycle
can happen, whose period is above 0 ([item7-proof.md](item7-proof.md), section 7).

**Lemma K (the look is exact).** *Start from the stored states of these parts, and take the firings of kept names
without a delay, with zones split and normalized as in the search, in the discrete states of these parts. A concrete
run reaches a state with a still run iff a way from a start comes back to the discrete state and the zone of a place
on it.*

*Proof.* If there is a still run, the rest that was taken above, from where it stays in its part, begins in a start
and goes through such places. There are finitely many (termination, above), so one comes again. `wayBack` does not go
into a place inside one that it is done with: by Lemma G what the smaller one leads to is inside what the larger one
leads to, so an endless way from it gives one from the larger, where none was. Conversely, let a way lead from a place
(q, Z) back to it. By Lemma 2 each v in Z is equivalent to one that a step leads to from the place before it, so, back
round the way, from some v′ in Z by at least one firing, up to ≈. Going back so for ever, a class of ≈ comes again,
since there are finitely many. So from a valuation of that class firings without a delay lead to one of the same
class, and by Lemma 1, whose discrete steps have no delay, the same can be done from there, for ever. Back along the
way from the start, that class comes in the same manner from a valuation of a stored zone. As in the theorem, a
concrete run reaches one that is equivalent to it, and by Lemma 1 it goes on to that class. ∎

*The numbers.* Lemma K is for a look that goes to its end. A sum that is not exact (4.2), or a step with too many
runs, ends it: there is no warning then, and the result of the search stands (A2, section 7).

*What the two filters are for.* The look alone would be right, from every stored state where a deadline is due. It
would look again at much of the search of a program with no such run: a periodic timer that fires beside another that
is due, or a timer that tries again at once three times and then waits. Both lead back to a discrete state, and
neither goes round. A coarser form of the two (is there any kept name; do the discrete states come back) took 20 to 55
% more time on such programs, and this one 2 to 6 % (`docs/changelog-0.2-details.md`). `test/standing.ts` holds the
whole against a search over concrete instants, and has a mutation for each part.

## 6. What the tests check

- `test/extrapolation.ts` checks the lemmas on the code: `Zone`, `splitDiagonal` and `normalize`. What a zone holds, the test
  decides by itself: for the small zones on every point of a grid that is fine enough, for the others by its own search for a
  negative cycle.
  - Lemma F, and that the coded operator is that of 4.3: every zone of two clocks with constants up to 4 (33,167 zones), with
    M from 0 to 4 and two shifts; every zone of three clocks with constants up to 1 (74,755), and one in 401 of those with
    constants up to 2.
  - Lemma G: every two zones of two clocks with constants up to 2, one inside the other.
  - Lemmas 2 and F′: 217,825 pieces of zones of two and three clocks, for seven choices of M and C, two of them with M < D; and
    that the pieces are the zone, each point once.
  - Lemmas F, G and 2 on 18,000 random zones of three, four and five clocks.
  - Lemma E: each operation, against the bounds written in the test. Lemma 1: on a grid of two clocks with M = R + D,
    equivalent points lead to the same classes; with M = R + D − 1 they do not.
  - 40 mutations: of the extrapolation, the closure, a guard, a piece, a new clock, the split, the intersection, of M, and of
    what the split is given (below). A program gets a wrong verdict with M = 3·B + lag: the checker needs H3c, and not only the
    proof.
- `test/exact-zones.ts` checks 4.2: the zones, and the counters of a timeline, against the same operations on integers of any
  size; programs at the two sides of the limit; 250 random programs of up to 12 instants, each with all its durations multiplied by
  one factor, up to 2^47 ms, which give the result, the counts and the steps of the program itself, or stop;
  four programs on the two sides of Lemma S, with what the reason of a stop says; and 21 mutations.
- `test/solve-trace.ts` checks the solver of the instants against a direct one on integers of any size, also near 2^53.
- `test/differential/run-timed.ts`: on 3,000 random timed programs with constants up to 3 ms, about half of them
  comparing two stored instants after each kind of update (a constant reset, a copy, an instant from a message
  window), the checker and the region-graph reference (regions.ts) give the same verdict, and on every proved
  program the same reachable discrete states. The reference keeps ≈ itself: regions up to M, and for each pair with
  a clock beyond M the place of their difference among the constants, fixed when the clock went beyond (a new clock
  next to one beyond M is below every constant, by the inequality of the interval reset above).
- `test/time.ts`: a booking (a slot must not overlap the stored one and must start at least the lead after now),
  5 s against 24 h in both orders, scaled by 1, 1,000 and 86,400: the same verdict and counts.
- `test/time.ts`: an automaton with three clocks x, y, z from 0, S0 −(z := 0)→ S1 −(y > 2, y := 0)→ S2
  −(x < z + 1, z < y + 1)→ S3; the idea is from Bengtsson and Yi (2004). S3 is unreachable: in S2, x − y > 2, and the
  last guard asks for x − y < 2. The checker proves it (75 states), and the region-graph reference agrees.

**The split is needed.** The idea that an extrapolation by the largest constant alone goes wrong where two clocks are compared
is known from the literature on timed automata (Bouyer, 2004). Nothing here rests on it: a program of our own shows it for this
M (`test/extrapolation.ts`, "a program that needs the split"). Two messages come, and each starts a timer of 2 ms, which is
armed again until it has fired five times. t1 and t2 are the instants of the messages, and t3 is that of the first timer's
fifth firing. At the fifth firing of the second one, the component says Bad if t2 < t1 + 1ms and now > t3 + 1ms. Both differences
are the same, t2 − t1 and now − t3, so Bad has no run. But t3 is 10 ms after t1, and M is 4 · 2 ms = 8 ms: the extrapolation
drops that difference, and with it what ties t2 − t1 to the time that is left to the second timer.
- The checker finds that Bad is unreachable, and the region-graph reference agrees. The split keeps the zones of t2 − t1 < 1
  and those of the others apart, each with its own time left.
- The same search without the split (`noSplit`, an option for the tests) reaches Bad. With `goal bad: reach cli!Bad` it says
  `proved`, which is wrong; with `never cli!Bad` it finds a violation for which there are no instants, an internal error.
- With four firings the difference is 8 ms, which M keeps, and the search without the split is right.

So it takes a loop that is longer than M. Random programs did not show it: 74,657 of them had the same verdict without the
split.

**What the split is given** has to be complete too: the instants held in variables and in the entries of maps
(`storedInstants`), and the constants of every comparison of two of them, c and −c (`diagonalConstants`). The test has the same
program in 18 forms, and each needs the split: the six operators, and `t1 + 1ms > t2`; a duration on each side; the duration in a
variable, in the field of a map or in a message, and the second value of its type; the instants in three fields of an entry, in
three entries, in a variable and a field, one of them in two variables (one clock), and read through `exists` and `for`. Without
any one of these the search says `proved`, which is wrong, and each has a mutation. There are no other places:
- The key of a map and the element of a set are opaque, enum, int or ordered values. So a set holds neither an instant nor a
  duration, and a loop variable is neither.
- A property cannot bind an instant. The instants that it keeps, and the deadlines of timers and timeouts, are compared with now
  alone.
- With `per`, a state holds the instants of one instance. The search has one initial state, for the instance `#1` (`initial` in
  src/run/step.ts, called once in `exploreKeyed`), and a `State` has one set of variables, of timers, of the instants of each
  property and of units of dates, and the key of its instance (`ik`). No action makes another instance: a port keyed by the
  instance has the conversation of `ik` alone, and the conversations of the other ports, with their timeouts, are its own. The
  instants that `storedInstants` and `handlesOf` list are read from that state. That the result for one instance is that for any
  number of them is the cutoff theorem of docs/design/0.1-language.md ("The cutoff, written out"), and not part of this proof.
- An instant in a message, compared before it is stored, needs no split, and not even its constant in C. A window starts at the
  arrival or later, so its clock z, shifted, is at most S = B, and not 2·B. For a clock x up to M, the region decides x − z. For
  one beyond, x − z > M − B ≥ 2·B + lag with M = 3·B + lag: no constant of a comparison is above that. So no program shows that
  these constants are left out. The test does it, on 300 random programs that compare only so, and no result changes; nor does
  it on one where x is at 3·B, for which M = 3·B − 1 gives a wrong `proved`. The checker keeps the constants: leaving them out
  would change the counts of such programs.

## 7. For the reviewer, and two open items

To review first:
1. Lemma F: the three cases for i in L, and the three for i not in L; and that the rule of 4.3 is that of `extrapolate`.
2. Lemma 1: the interval reset, with φ, and the one use of M ≥ R + D.
3. The completeness of the theorem. The first version said that a piece "is reached by a concrete run". A piece is a
   successor of a stored zone, whose valuations are reached only up to ≈; the induction above has the step that was missing.
4. Lemma E for `constrain` in place, and Lemma H for the comparisons of sums that are rounded.

**A1 (open): a result where the search now stops with `limit.beyond_exact`.** Two ways:
- *(a) Divide by a common factor.* H1 asks for a common unit only: with every constant divided by the greatest common
  divisor g of all of them, the zones are the same, divided by g, and so are the result and the counts, as in Lemma S. It takes:
  g, over the constants of `timeConstants` and, with a clock of dates, the distances between the ends of its units and of its
  range, which the checker can divide too; the durations of the step function divided when the search reads them; and the
  instants of a counterexample multiplied by g again. Used only when a search has stopped, it costs the others nothing. It does not help a program with durations of both 2^47 ms and 1 ms.
- *(b) Zones on integers of any size, for such a program alone*: the search starts again, after a stop, with a `Zone` on
  BigInt. It takes: a second form of the operations of dbm.ts, of the store and of the solver of the instants, and a
  differential test of the two. It is slower, and only there. It gives a result for every such program; a counterexample
  beyond 2^53 ticks needs the clock of `viz run` on BigInt too.

(b) closes the item. (a) is less work, and enough where all durations are, for example, whole hours.

**A2 (open): the look of 5.1 may stop before its end.** It takes the steps of the search again, from the same
discrete states and from zones inside those that the search took with the delay. The search met no sum there that is
not exact, or it would have stopped. That a zone inside has none either is not proved, and no program is known where
it has one. Three ways:
- *(a) Prove it.* A bound of the zone inside is a sum of bounds of the program and of the zone that was stored, as
  those of the zone with the delay are; what is missing is that none of these sums is larger than one that the search
  made.
- *(b) Say it.* A warning that the look ended, in place of none. It takes one line, and a test that makes the look
  end, which there is (`test/standing.ts`, "the look stops").
- *(c) The zones on integers of any size* of A1 (b), for the look too.
