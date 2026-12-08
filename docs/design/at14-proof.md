# AT14: comparing two stored instants is exact (the proof)

The proof gate of D2 (docs/design/0.1-language.md, "Comparing two instants: splitting zones"). It shows that the
checker's search, which splits zones on the atoms of G*, extrapolates them with Extra_M and intersects them again
with those atoms, reaches exactly the discrete states that the program reaches. **Status: reviewed by the owner
on 2026-12-08.** Two points rest on results cited from memory (marked *[from memory]*): they must still be checked
against the papers before the release, as the design asks.

## 1. Setting

- **Clocks.** Each stored instant t is a clock x = now − t (src/check/timed.ts). Shifted by S, the largest offset of
  an instant in the future, every clock is never negative: x′ = x + S ≥ 0. Below, every clock is shifted.
- **Operations** of a step, in the order the step function makes them:
  - **delay**: every clock grows by the same d ≥ 0, within the invariants (x ≤ b);
  - **guard on one clock**: x ~ c, ~ ∈ {<, ≤, =, ≥, >}, c whole, c ≤ K;
  - **diagonal guard**: x − y ~ c, with c in the set C of constants of G*;
  - **constant reset**: x := c, c whole, 0 ≤ c ≤ R (an instant `now ± D`);
  - **copy**: x := y (an instant copied: the step function shares the handle);
  - **interval reset**: x :∈ [c1, c2], whole bounds, 0 ≤ c1 ≤ c2 ≤ R (an instant chosen in its window at arrival);
  - **deactivation**: x is dropped (an instant that no place holds any more).
- **Constants.** K bounds the constants of one-clock guards and invariants, R the resets, D = max |c| over C. The
  checker (src/check/timed.ts, `timeConstants`) takes B as the largest of: the lag, every bound of a `time[A..B]`
  window, every contract timeout, every `within` and `for` window, every value of a `duration` type and every
  duration written in a handler. Then S = B and, when C is not empty, M = 4·B + lag: M ≥ K (a guard compares two
  offsets, 3·B + lag at most once shifted) and M ≥ R + D (R ≤ 2·B, D ≤ 2·B). When C is empty, M = 3·B + lag, as in
  step 6.
- **C** is the set of constants of every comparison of two instants that are not `now`: two time variables, a
  variable and a handler parameter, or two parameters (src/check/timed.ts, `diagonalConstants`), each with both
  signs. The constants of comparisons with a parameter are in C for D, so that M ≥ R + D covers them (the interval
  reset case below); they cost pieces, never exactness.
- **G\*.** The atoms x − y ≤ c and x − y < c, for c in C ∪ −C, over the pairs of clocks held in time variables.
  Only time variables and handler parameters appear in a comparison of two instants. A clock reaches a time
  variable only from `now ± D`, a window, or another time variable or parameter. The checker uses every pair of
  variable clocks, with every constant: a finer set than the design's G\*, which only makes the pieces finer.
- **Parameters.** A handler parameter of type time is a field `time[A..B]` of the message, and nothing else: it is
  made by an interval reset when the message arrives, in the same step, and it lives only in that step. Its
  comparisons are guards on that step's exact zone (no extrapolation happens within a step). Its atoms with every
  stored clock z are fixed by the interval reset case of Lemma 1 (by the regions when z ≤ M, by x − z < −D when
  z > M); a copy of the parameter into a variable (the copy case) comes after that reset in the same step, and from
  then on the variable's pairs are atoms of G\*.

## 2. The relation ≈

Two valuations a and b of the same clocks are **equivalent**, a ≈ b, when:
1. **regions up to M**: for each clock, a(x) > M iff b(x) > M; for the clocks at most M, the same integer parts, the
   same clocks with a zero fractional part, and the same order of the fractional parts;
2. **atoms**: every atom of G\* has the same truth value in a and b.

≈ has finite index: finitely many regions up to M, and finitely many truth assignments to the finitely many atoms.

## 3. Lemma 1: ≈ is a time-abstract bisimulation

Let a ≈ b. For each operation from a there is one from b with ≈ results.
- **Delay.** For part 1 this is the classical region argument (Alur and Dill 1994): for a delay d from a there is a
  delay d′ from b with a + d and b + d′ in the same region up to M. Part 2: a delay does not change any difference
  of two clocks, so no atom changes, in a and in b. Invariants x ≤ b with b ≤ K are decided by the region.
- **Guard on one clock.** c ≤ K ≤ M: the region decides it, so it holds in a iff in b.
- **Diagonal guard.** It is an atom of G\* (or its negation): same truth value by part 2.
- **Constant reset x := c.** The new x is c in both. Part 1: c ≤ R ≤ M, a whole number, the same region. Part 2: an
  atom x − z ≤ d after the reset is z ≥ c − d. If z ≤ M the region of z decides it, since c − d ≤ R + D ≤ M (and if
  c − d < 0 it holds on both sides). If z > M it holds on both sides, since c − d ≤ M < z. The same for < and for the
  atoms z − x. Atoms not involving x are unchanged.
- **Copy x := y.** The new x equals y in both. Part 1: x takes y's region. Part 2: an atom between x and z after the
  copy is the same atom between y and z before it. When y is a variable, that is an atom of G\*, which ≈ matches.
  When y is a parameter, it was made in this step by an interval reset, whose case below fixes its atoms with every
  stored z in a and in b alike. The atoms between x and y say x − y = 0, true on both sides.
- **Interval reset x :∈ [c1, c2].** Given the value v chosen from a, choose v′ for b with the same integer part, a
  zero fractional part exactly when v has one, and the same place among b's fractional parts as v has among a's
  (possible since a and b have the same order of fractional parts). The bounds are whole, so v′ ∈ [c1, c2]; part 1
  holds. Part 2: an atom between x and a clock z ≤ M is decided by the regions of x and z (integer parts and the
  order of fractional parts decide x − z against a whole constant). For z > M: x − z < R − M ≤ −D, below every
  constant of C ∪ −C, so every atom between x and z has the same value on both sides.
- **Deactivation** drops x on both sides.

So ≈ is a time-abstract bisimulation, and a discrete state is reachable from a iff from b.

## 4. Lemma 2: a stored zone lies between its piece and the piece's ≈-closure

The checker, for each successor zone Z (closed), does (src/check/timed.ts, `splitDiagonal` and `normalize`):
1. **Split.** For each pair (x, y) of variable clocks, the difference x − y is put in one interval of C ∪ −C:
   below the smallest constant, equal to one, between two, or above the largest. Each piece P is Z intersected with
   one interval per pair: on P every atom has one truth value, and P's intervals, A, say which.
2. **Extrapolate.** Extra_M(P), on the shifted clocks.
3. **Intersect again.** Z″ = Extra_M(P) ∩ A, closed.

Claim: P ⊆ Z″ ⊆ [P]≈.
- P ⊆ Extra_M(P), since extrapolation only weakens bounds, and P ⊆ A; so P ⊆ Z″.
- *[from memory: Bouyer 2004]* Extra_M(P) is included in the region closure of P up to M: every valuation of
  Extra_M(P) is in the same region up to M as some valuation of P.
- Let v ∈ Z″. By the previous point v has the region of some u ∈ P (part 1 of ≈). v ∈ A and u ∈ P ⊆ A, and A fixes
  the truth value of every atom of G\* (each pair has its one interval), so v and u satisfy the same atoms (part 2).
  So v ≈ u.

## 5. Theorem: the search is exact

- **Soundness.** Every concrete run is covered: each step's exact successor zone is the union of its pieces, and
  each piece is inside its stored zone Z″.
- **Completeness.** Every valuation of a stored zone is ≈ to a valuation of its piece (Lemma 2), which is reached
  by a concrete run. Since ≈ is a bisimulation (Lemma 1), every discrete successor that the stored zone shows
  (a guard holds, an action is enabled, a monitor fails) is also shown from that reached valuation. By induction on
  the length of the abstract path, every discrete state the search reaches is reached by a concrete run.
- **Termination.** Extra_M takes finitely many values on zones with constants up to M, and there are finitely many
  sets A; so each discrete state has finitely many stored zones.
- **Inclusion (D3).** The store keeps a zone only if no stored zone of the same discrete state contains it. Each
  operation above (delay, guard, reset, copy, interval reset, deactivation, the split, Extra_M on closed zones, the
  intersection) is monotone for inclusion, so every successor of the smaller zone is inside a successor of the
  larger one, piece by piece: dropping the smaller one loses no discrete state. *[Monotony of Extra_M on closed
  zones: the bound rules are monotone entrywise, and closure is monotone.]*
- **Programs without comparisons of two instants**: C is empty, there is no split, M = 3·B + lag as in step 6, and
  their states, counts and bytes are those of step 6.

## 6. What the tests check

- `test/differential/run-timed.ts`: on 3,000 random timed programs with constants up to 3 ms, about half of them
  comparing two stored instants after each kind of update (a constant reset, a copy, an instant from a message
  window), the checker and the region-graph reference (regions.ts) give the same verdict, and on every proved
  program the same reachable discrete states. The reference keeps ≈ itself: regions up to M, and for each pair with
  a clock beyond M the place of their difference among the constants, fixed when the clock went beyond (a new clock
  next to one beyond M is below every constant, by the inequality of the interval reset above).
- `test/time.ts`: a booking (a slot must not overlap the stored one and must start at least the lead after now),
  5 s against 24 h in both orders, scaled by 1, 1,000 and 86,400: the same verdict and counts.
- `test/time.ts`: **Bengtsson and Yi's counterexample** ("Timed Automata: Semantics, Algorithms and Tools", 2004,
  Fig. 6): clocks x, y, z from 0; S0 −(z := 0)→ S1 −(y > 2, y := 0)→ S2 −(x < z + 1, z < y + 1)→ S3. S3 is
  unreachable; the classical normalization by the clocks' ceilings (2 for y, 1 for z) enables the last guard. The
  checker proves S3 unreachable (75 states); the region-graph reference agrees.
- **Bouyer's own counterexample** (FMSD 2004: four clocks and a loop) is **not tested**: her paper could not be read
  from the development machine (the LSV server refused the connection, HAL answered with a bot check, Springer
  asked for a login). Gastin, Mukherjee and Srivathsan (arXiv 1904.08590) state the general result: "A seminal paper
  by Bouyer revealed that Extra_M is not correct in the presence of diagonal constraints in guards".
- The checker without the split (a test option) also proves this automaton: its M is one constant for every clock,
  4 × the largest duration + the lag (8 here), above the ceilings the counterexample relies on. On 74,657 random
  single-property programs it never gave a verdict different from the checker's. That is no argument for leaving
  the split out: Bouyer's result is that no such constant makes classical extrapolation correct in general.

## 7. For the reviewer

1. Check the region-closure lemma of Extra_M against Bouyer 2004, and that it applies with M ≥ max(K, R + D) as used.
2. Check Lemma 1's interval reset case, which the design called the open question.
3. Add Bouyer's own four-clock automaton as a test once her paper can be read.
