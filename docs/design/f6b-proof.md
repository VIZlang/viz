# F6b timelines: the proof gate (AT16)

Status: **reviewed on 2026-12-09**, with both proposals below approved (the scaling test and rule T3).
The syntax of F6b in [0.1-language.md](0.1-language.md) was approved as written the same day.

This note proves the four lemmas that F6b's design names as its gate:
1. the reduction;
2. the bisimulation;
3. integer-point exactness;
4. extrapolation containment.

It then states the theorem they give, a correction to one of AT16's tests, and three type rules the proof needs.

Every lemma was also checked by brute force on small cases (see "Machine checks"). That check is evidence, not part
of the proof.

## Setting

A program has one or more timelines. Each lemma is about one timeline H, since values of different timelines never
meet (a type error), and each has its own DBM. H has a declared budget `back R max N`, with R ≥ 1 and N ≥ 1 (rule T4); without `back`, R = N = 0, and no move back
is possible, since r starts at 0.

**Concrete semantics.** A configuration is (q, h, v):
- q is the discrete state: variables of other types, queues, monitors, protocol states, the int values used as
  offsets, and r, the moves back left (r starts at N).
- h is the counter, an integer.
- v gives each live timeline value e an integer v(e). A value that is `none` is not live.

The transitions are:
- **Forward move:** h := h + δ, for any integer δ ≥ 0.
- **Back move:** when r > 0, h := h − δ for an integer δ with 1 ≤ δ ≤ R, and r := r − 1.
- **Program steps.** A step reads h once, and touches timeline values only through these:
  - set `e = now(H) + n` or `e = now(H) − n`, where n is an integer literal or an int value of q;
  - copy `e = f`;
  - receive a field `H[A..B]`, which takes any integer in [h + A, h + B];
  - reject a message that has such a field, for a value outside [h + A, h + B] (see "A rejected message");
  - set `e = none`;
  - comparisons `now(H) + a ~ e + b` and `e + a ~ f + b`, where ~ is one of `< <= > >= == !=` and a, b are
    offsets as above.

Moves are actions of their own (`move(timeline, delta)` in the trace), so several can happen between two steps.

## Lemma 1: the reduction

**The clocks.** Let x_e = h − e for each live value e.

The type rules (T1–T3 below) make a step depend on h and v only through the differences h − v(e) and v(e) − v(f).
- There are no timeline constants (T1).
- No difference is stored (T2).
- No timeline value is a key or is read by a property (T3).

So configurations (q, h, v) and (q, h + t, v + t) take the same steps for every integer t, and their successors
correspond the same way. The configuration is therefore determined, up to that translation, by (q, x), with x the
vector of clocks. In those terms:

| program operation | on the clocks |
|---|---|
| forward move by δ | x_e := x_e + δ for every live e |
| back move by δ ≤ R | x_e := x_e − δ for every live e, r := r − 1 |
| `e = now(H) ± n` | x_e := ∓n (constant reset) |
| `e = f` | x_e := x_f (copy) |
| field `H[A..B]` | x_e :∈ [−B, −A] (interval reset, integer bounds) |
| `e = none` | x_e removed |
| `now(H) + a ~ e + b` | x_e ~ b − a (a guard) |
| `e + a ~ f + b` | x_f − x_e ~ b − a (a diagonal) |

**Comparisons on integers.**
- `x < c` is `x <= c − 1`, and `x > c` is `x >= c + 1`.
- `==` is two non-strict bounds.
- `!=` is the union of `<= c − 1` and `>= c + 1`.

So every comparison and every negation of one is a union of at most two non-strict difference constraints. Both
branches of an `if` are then sets of non-strict constraints. This holds on integers and not on reals, and it is used
throughout.

**The shift.** Let X be the set of values a reset can give a clock, with the sign of every offset taken as it is,
negative offsets included:
- −n for `e = now(H) + n`;
- n for `e = now(H) − n`;
- every integer in [−B, −A] for a field `H[A..B]`.

Here n ranges over the literal, or over every value of the int range it is taken from. X is finite.

Let W = max(0, −min X), the largest future offset of a reset; W = 0 when X is empty (no value is ever set). Let
S = W + N·R and y_e = x_e + S.

*Invariant:* in every reachable configuration, y_e ≥ r·R for every live e. By induction:
- A reset gives y_e ≥ S − W = N·R ≥ r·R.
- A copy keeps it.
- A forward move raises it.
- A back move by δ ≤ R gives y_e ≥ r·R − δ ≥ (r − 1)·R, and r becomes r − 1.

So every clock stays non-negative. Guards and resets move by S and stay integers. A guard whose shifted constant is
negative is decided by y ≥ 0 alone.

**Result.** After the shift the program is a finite-state system with:
- non-negative integer clocks;
- integer moves forward;
- at most N moves back, each of at most R;
- constant, copy and interval resets with integer constants;
- non-strict guards and non-strict diagonal constraints.

Reachability of a discrete state is the same in the concrete semantics and in this system. ∎

**Constants used below.**
- K is the largest non-negative constant of a guard `y ~ c` after the shift, or 0 when there is none. An offset from
  an int range gives one guard for each value of the range.
- R_w = S + max X, the largest value a reset can give after the shift, with every reset form and every sign of
  offset counted; R_w = S when X is empty.
- G\* is the set of diagonal atoms `y_i − y_j <= d`, built as in D2:
  - one atom for each diagonal comparison and each value of its offset;
  - each strict atom written non-strict;
  - closed under copies and the canonical permutation.

  D is the largest |d| in G\*, or 0 when G\* is empty.
- M = max(K, R_w + D), and **C(r) = M + r·R**.

## Lemma 2: the bisimulation

**Definition.** For two integer valuations a, b of the same live clocks in a discrete state q with r moves back left,
a ≈ b when:
1. for each clock i, a_i = b_i, or a_i > C(r) and b_i > C(r);
2. a and b satisfy the same atoms of G\*.

Configurations (q, a) and (q', b) are related when q = q' and a ≈ b. Index: each clock takes one of C(r) + 2 classes
and the atoms are finite, so ≈ has finitely many classes for each q.

**Claim.** ≈ is a bisimulation. For every transition (q, a) → (q′, a′) there is a transition (q, b) → (q′, b′) with
the same label and a′ ≈ b′, and symmetrically. The matching choice is always the same one: the same δ, the same reset
value and the same branch.

*Proof*, by cases.
- **Guards** `y_i ~ c` with c ≤ K ≤ C(r). If a_i = b_i, the guard agrees. If both are above C(r) ≥ c, it holds or
  fails on both. **Diagonals** are atoms of G\*, so condition 2 decides them. Both branches of a comparison are
  decided, so q′ is the same.
- **Forward move by δ.** Equal values stay equal. Values above C(r) stay above it. Differences, and so atoms, do not
  change. r does not change.
- **Back move by δ ≤ R.** r becomes r − 1, and the cap becomes C(r − 1) = C(r) − R. Equal values stay equal. If a_i,
  b_i > C(r), then a_i − δ and b_i − δ are both above C(r) − R = C(r − 1). Atoms do not change. **This case is why the
  cap carries the term r·R:** with a cap of M alone, a value just above M could move back below a guard constant on
  one side only.
- **Constant reset `y_e := c`**, with c ≤ R_w. The new values are equal. Take an atom between e and another clock z,
  `y_e − y_z <= d` or `y_z − y_e <= d`:
  - if a_z = b_z, it agrees;
  - if both are above C(r) ≥ R_w + D ≥ c + D, then y_e − y_z < −D ≤ d (the first atom holds on both sides) and
    y_z − y_e > D ≥ d (the second fails on both sides).

  Atoms between other clocks do not change.
- **Copy `e = e`** changes nothing, and is not a reset; Lemma 3 treats it as a no-op too.
- **Copy `y_e := y_f`**, with f ≠ e. The new value of e is related as f's was. An atom `y_e − y_z <= d` after the copy is
  `y_f − y_z <= d` before it, which is in G\* by the closure under copies, so condition 2 decides it. If z = f, it is
  0 <= d on both sides.
- **Interval reset `y_e :∈ [c1, c2]`.** For the value v chosen on a's side, b chooses the same v. Then v ≤ c2 ≤ R_w,
  and atoms with other clocks agree as for a constant reset. On integers there are no fractional parts to match, so
  this case is simpler than its counterpart in D2.
- **Deactivation** removes the clock on both sides. **Discrete updates** do not read the clocks.

So the relation is a bisimulation. r never increases, so the cap never has to grow. ∎

## Lemma 3: integer-point exactness

A zone is a DBM over y_0 = 0, y_1 … y_n. Each entry m_ij is an integer or ∞ and stands for the constraint
y_i − y_j ≤ m_ij; every bound is non-strict. It is closed when m_ij ≤ m_ik + m_kj for all i, j, k. Write ⟦Z⟧ for the
set of integer points of Z.

**3a. Emptiness.** Let Z be closed with m_ii ≥ 0, that is, no negative cycle. Then ⟦Z⟧ is not empty: the point
p_i = −m_0i is in it.
- p_i − p_j = m_0j − m_0i ≤ m_ij, by closure.
- p_i ≤ m_i0, because m_0i + m_i0 ≥ 0.
- The point is finite because every clock has a lower bound (y ≥ 0), so m_0i ≤ 0.

So "the closure finds no negative cycle" is the exact test for an integer point.

**3b. Tightness.** If Z is closed and m_ij is finite, some integer point has y_i − y_j = m_ij. Add the bound
y_j − y_i ≤ −m_ij. Every new cycle passes through that edge and through a path from i to j of weight at least m_ij,
so no cycle is negative. Then apply 3a. So a closed integer DBM is the smallest DBM containing its integer points,
and two closed DBMs with the same integer points are equal.

**3c. Eliminating one variable.** Let a system of non-strict difference constraints have integer bounds, and let one
variable t appear with coefficient ±1 against the others. If an integer point of the rest has a real t that fits,
then it has an integer t: the constraints on t form an interval whose ends are integers.

**3d. The operations.** Each operation below computes on the DBM exactly the image of ⟦Z⟧, followed by closure:
- **Guard or atom** y_i − y_j ≤ c: lower m_ij to c. Taking integer points commutes with intersection. The negation is
  y_j − y_i ≤ −c − 1, also a DBM bound.
- **Forward move:** set m_i0 = ∞ for i ≥ 1. A point q of the result satisfies all diagonal bounds and lower bounds of
  Z. It comes from Z by an integer δ in the interval
  [max(0, max_i(q_i − m_i0)), min_j(q_j + m_0j)].
  That interval is not empty because q_i − q_j ≤ m_ij ≤ m_i0 + m_0j and q_j ≥ −m_0j. Its ends are integers (3c).
- **Back move by δ ∈ [1, R]:** set m_i0 := m_i0 − 1 and m_0i := m_0i + R, with diagonals kept. Fourier–Motzkin
  elimination of δ from {y′ + δ·1 ∈ Z, 1 ≤ δ ≤ R} gives exactly these bounds plus the bounds m_i0 + m_0j on y′_i − y′_j,
  which closure already implies. An integer δ exists by 3c, in the interval
  [max(1, max_j(−m_0j − y′_j)), min(R, min_i(m_i0 − y′_i))].
- **Removing a clock e:** drop its row and column. In a closed DBM this is Fourier–Motzkin elimination, since
  min(m_ij, m_ie + m_ej) = m_ij. An integer value of e exists by 3c, in the interval
  [max_i(q_i − m_ie), min_j(q_j + m_ej)].
- **Constant reset:** remove e, then add y_e = c. **Copy** of f ≠ e: remove e, then add y_e − y_f = 0. A copy of e
  onto itself is a no-op: removing e first would lose its bounds. **Interval reset:**
  remove e, then add c1 ≤ y_e ≤ c2. Each is a removal followed by an intersection, and the interval reset relates e
  to no other clock.

∎

## Lemma 4: extrapolation containment

**The algorithm** (D2's order, with the integer cap). Let Z be the closed zone of a successor, in a discrete state
with r moves back left, and let C = C(r).
1. **Split** Z on the atoms of G\*, in D2's order. Each piece P satisfies each atom, or its negation (`<= −d − 1` on
   the reversed pair), on all its points. Let A_P be the set of those decided constraints. **A piece whose closure has
   a negative cycle is discarded:** it has no integer point (3a). Extrapolation could make it non-empty, and the
   points it gained would have no related point in the piece.
2. **Extrapolate:** Extra_C(P) sets, for i ≠ 0, m_ij := ∞ when m_ij > C, and, for j ≠ 0, m_ij := −(C + 1) when
   m_ij < −(C + 1). It changes nothing else. In particular, it never removes y ≥ 0.
3. **Intersect and close:** P′ = close(Extra_C(P) ∩ A_P).

**Claim.** P ⊆ P′, and every integer point b of P′ is ≈ to an integer point a of P.

*Proof.* P ⊆ P′ because Extra_C only loosens bounds and P satisfies A_P. For the second part, let
L = {i : b_i ≤ C} and U = {i : b_i > C}. We need an integer point a of P with:
- a_i = b_i for i ∈ L;
- a_i ≥ C + 1 for i ∈ U.

Atoms then agree automatically, because a ∈ P and b ∈ P′ both satisfy A_P, and A_P decides every atom of G\*.

Add the unary bounds above to P. By 3a, it is enough that no cycle is negative. P is closed and every added edge
touches y_0, so a negative cycle would have to be one of these, for some i, j (possibly i = j):

  lower(i) + m_ij + upper(j) < 0

where lower(i) is the new or original lower bound of y_i and upper(j) is the new or original upper bound of y_j.
Every case uses only b ∈ P′ ⊆ Extra_C(P), b ≥ 0, and the closure inequalities m_i0 ≤ m_ij + m_j0 and
m_0j ≤ m_0i + m_ij:
- **Both bounds original:** this is a cycle of P, which is not negative, since empty pieces were discarded.
- **New lower bound on i, original upper bound on j.**
  - i ∈ L: we need b_i ≤ m_i0. If m_i0 ≤ C, Extra kept it and b satisfies it. Otherwise b_i ≤ C < m_i0.
  - i ∈ U: we need C + 1 ≤ m_i0. If m_i0 ≤ C, Extra kept it, so b_i ≤ C, which contradicts i ∈ U.
- **Original lower bound on i, new upper bound on j ∈ L:** we need b_j ≥ −m_0j. If m_0j ≥ −(C + 1), Extra kept it.
  Otherwise Extra raised the lower bound to C + 1 > b_j, which contradicts b ∈ P′.
- **Both bounds new, j ∈ L:** we need lower(i) − b_j ≤ m_ij.
  - If −(C + 1) ≤ m_ij ≤ C, Extra kept the bound, so b_i − b_j ≤ m_ij. Also lower(i) ≤ b_i: it equals b_i for
    i ∈ L and is C + 1 ≤ b_i for i ∈ U.
  - If m_ij > C, then lower(i) − b_j ≤ C + 1 − 0 ≤ m_ij.
  - If m_ij < −(C + 1), then b_i − b_j ≤ −(C + 1), so b_j ≥ C + 1, which contradicts j ∈ L.

So the system has an integer solution a. ∎

**Finitely many zones.** Before the closure of step 3, every finite bound of Extra_C(P) ∩ A_P lies in
[−(C + 1) − (D + 1), C + D + 1]: Extra_C puts the bounds of P in [−(C + 1), C], and an atom of A_P or its negation
has a constant d or −d − 1 with |d| ≤ D. P′ is not empty, since P ⊆ P′. So its closure has no negative cycle, and
each closed bound is the weight of a simple path of at most n + 1 edges. Every finite bound of P′ is then an
integer in [−(n + 1)(C + D + 2), (n + 1)(C + D + 2)]. For each discrete state, with n clocks and the cap of its r,
there are finitely many such DBMs.

## The theorem

**Zone exploration with these operations visits a discrete state exactly when the concrete semantics reaches it.**
That includes a monitor state, that is, a property violation.

*Proof.*
- **Nothing is missed.** By induction on the run, every reachable concrete configuration, mapped by Lemma 1, is an
  integer point of an explored zone. The operations are exact (Lemma 3), splitting is a partition, and P ⊆ P′
  (Lemma 4).
- **Nothing is spurious.** By induction, every integer point of an explored zone is ≈ to a reachable configuration.
  The operations are exact (Lemma 3), and Lemma 4 gives a ≈-related point of the piece. ≈ is an equivalence and a
  bisimulation (Lemma 2), so every transition of a related point is matched by a reachable one. Related
  configurations have the same q, so they have the same r and the same cap.
- **It ends.** Zones are finite for each discrete state (Lemma 4).

Inclusion subsumption (D3) is sound on top: a zone inside a stored one adds no behavior. ∎

## A rejected message

A message with a field `H[A..B]` may arrive with a value outside [h + A, h + B]. The runtime then takes the message from
its queue and does nothing else: no handler runs, and no timeline value changes. The transition is
(q, h, v) → (q′, h, v), where q′ is q without the message (on a request port, with the record of the refusal).

*When it is enabled.* Always, when such a message is at the head of its queue. The semantics has no value for a message
on its way, since the value is chosen at arrival; a rejection chooses an integer outside [h + A, h + B], and there is one for
every h, A and B. So the condition reads neither h nor v. This allows more than one counter that every party reads
allows: there a value leaves its window only after a move. A sender may read another node, so the semantics asks for no move
and spends no move back.

*The lemmas.*
- **Lemma 1.** The step is the same from (q, h + t, v + t), so it is a step on (q, x) that leaves x as it is. It is no reset, so
  X, W and S are as before, and the invariant y_e ≥ r·R holds after it since y and r do not change.
- **Lemma 2.** With a ≈ b, both sides have the step, reach the same q′, and keep a and b; r does not change, so the cap does
  not. The atoms of G\* are the same.
- **Lemmas 3 and 4.** The zone does not change. There is no new constraint, constant or reset, so K, R_w, D, M and C(r) are
  as before.

The theorem holds as stated, with this transition among the program steps. The discrete states may be more: q′ may be a state that no
other step reaches. They are finite if the program's are; on a port of a broker a rejected message waits to be sent again, and
[f9-redelivery-proof.md](f9-redelivery-proof.md) keeps the waiting ones finite.

## What the runtime tells of the counter

The runtime does not see the moves. It reads the counter once at each step (`observeLines`, `packages/vizlang/src/runtime/index.ts`), so
what it has is the readings h_0, h_1, …, h_k. The first is the instance's start. Between two of them the counter may have moved several times, back and
forward.

**Lemma 5.** Let d_i be h_{i−1} − h_i where that is positive, and 0 elsewhere. With `back R max N`, a run of the model has the
readings h_0 … h_k at its steps if and only if the sum of ⌈d_i / R⌉ is at most N. The most moves back that such a run has left
is N less that sum. Without `back`, a run has them if and only if every d_i is 0.

*Proof.* Take a run that has the readings. Between h_{i−1} and h_i let its moves forward add up to F ≥ 0, and let it have b moves back that add up to B. Then
h_i = h_{i−1} + F − B, so B ≥ d_i, and B ≤ b·R. So b ≥ d_i / R, and b is whole: b ≥ ⌈d_i / R⌉. This holds whatever
the counter did in between: a move forward before or after a move back makes B larger, and never asks for fewer moves. The budget is one for the whole run, so at
least the sum is spent.

The other way, a fall by d_i > 0 is ⌈d_i / R⌉ moves back in a row: each by R but the last, which is by what is left, from 1 to R. A rise is one move forward. A step
neither moves the counter nor reads r, so these moves and the steps are a run if the sum is at most N, and it spends just the sum. ∎

The runtime keeps r, which starts at N. A fall by d needs ⌈d / R⌉ moves. If that is more than r, the runtime tells a breach. It takes them from r, which is never
below 0. By the lemma:
- **A breach that is told is a true one.** No run of the model has the readings so far, so the counter has moved back more than was declared. The count is a lower
  bound on the moves that there were. That is also so for two instances that read one counter, of which each sees some of the moves.
- **After a breach each later fall is one too,** since no run has all the readings.
- **With no breach told, the counter may still have broken its declaration:** it may have gone back and up again between two steps more often than `max` allows. No proof
  rests on that. The component has seen only readings that a run of the model has, and `viz check` speaks of that run.

Before, each fall was taken for one move: one by more than R was a breach whatever was left, and took one move from r. So a counter that went back twice between two
steps, as it may, was told as a breach. `test/timeline.ts` compares the runtime with every state that the model's `move` reaches, on random readings, and finds three
mutations of the rule.

## A correction to AT16: verdicts under scaling

AT16 says: "Scaling. Every constant times k: the verdicts must not change." F6b's cost section says the same:
"Uniform scaling keeps the verdicts but not the counts". **On integer timelines, this is false.**

*Counterexample.*

```
message Pair(a: Height[0..10], b: Height[0..10])
on cli?Pair(a, b) { if a > b and a < b + 1 { send cli!Bad } }
```

There is no integer strictly between b and b + 1, so `never cli!Bad` holds. With every constant times 2 (windows
[0..20], `a < b + 2`), a = b + 1 sends Bad. The brute-force check confirms both verdicts.

The reason is that strict comparisons become non-strict ones with a −1, and the −1 does not scale. Real-valued
`time` has no such problem, so AT2 stands.

**A second counterexample: offsets from `int` values.** An `int` offset is data, not a constant, so it does not scale.

```
message Three(a: Height[0..1], b: Height[0..1], c: Height[0..1], d: int[0..1])
on cli?Three(a, b, c, d) { if a == b + d and b == c + d and a == c + 1 { send cli!Bad } }
```

At scale 1 the guards give 2·d = 1, which has no integer solution. At scale 2 (windows [0..2], `a == c + 2`),
d = 1 with a, b, c = 2, 1, 0 sends Bad. All three comparisons are non-strict.

**A third counterexample: the `else` of a comparison.** An `else` negates its guard, and on integers the negation of
`a <= b` is `a >= b + 1`. So programs written with `<=`, `>=` and `==` only still make strict gaps:

```
message Check(a: Height[0..10], b: Height[0..10])
on cli?Check(a, b) {
  if a <= b { send cli!Ok } else if a >= b + 1 { send cli!Ok } else { send cli!Bad }
}
```

At scale 1, Bad is unreachable; at scale 2 (`a >= b + 2`), a = b + 1 reaches it.

**Decided on 2026-12-09** (the test changes, F6b does not): **scaling does not keep verdicts on timelines.**
- AT16 scales the literal offsets, the window bounds A and B and R in `back R max N` by k, and leaves N unchanged
  (it counts moves, not amounts of the counter). It records the counts, and does not require the verdicts to stay
  the same.
- AT16 keeps the three programs above as tests: unreachable at scale 1, reachable at scale 2.
- The cost section says that uniform scaling does not keep verdicts on timelines, unlike `time`.

The review first approved a narrower form, scaling on programs with only non-strict comparisons. The review of this
note then found that `int` offsets and the `else` of a comparison each break it. Both have the same cause, an
integer gap that scaling opens, as the strict comparison does, so the claim was dropped rather than narrowed again.
The review also found that N must not be scaled: a different count of moves back is a different budget, not the
same program at another scale. That is a rule about what the test scales, not a fourth cause.
`time` keeps its scaling claim (AT2), since its values are real.

## Type rules the proof needs

Lemma 1 holds only if a step sees timeline values only through differences. F6b's text implies the first two rules;
the third is new, and the review approved it; the fourth is a well-formedness rule:
- **T1.** No timeline literals or constants, and no arithmetic on timeline values except `now(H) ± n` and the two
  sides of a comparison.
- **T2.** `e = f + n` is rejected, as for `time`: with diagonals it is the update that makes reachability
  undecidable. A difference `e − f` appears only inside a comparison and is never stored.
- **T3 (new).** A timeline value is not the key of a map, set or conversation, and no property reads its value.
  Keys are sorted, and the sort would depend on absolute values, outside the reduction. Properties compare message
  names and keys, never timeline values, so in practice this is only the key rule. **Decided on 2026-12-09: timeline
  keys are rejected in 0.1.**
- **T4.** `back R max N` needs R ≥ 1 and N ≥ 1. A move back by at most 0 would make the back operation of 3d add a
  successor that no move reaches.

## Machine checks

Two local scripts enumerate integer points in a box. They were not committed; the AT16 tests will make them
differential tests when the code lands.
- **Lemmas 3 and 4:** 1,500 random closed DBMs with 1 to 3 clocks and bounds in [−6, 6]. For each, the script checks
  nonemptiness, tightness, forward move, back move (R = 1..4), constant, copy and interval resets, and split +
  Extra_C + intersect containment, with up to 3 atoms and C = 1..7. **0 failures.**
- **Lemma 2:** 612,527 related pairs. For each, the script checks forward and back moves, the budget, constant and
  interval resets, and guards up to K. **0 failures.**
- **The scaling counterexample:** unreachable at scale 1, reachable at scale 2.

**What the split is given** has a test in the repository, `test/timeline-zones.ts`: a program in 15 forms, one for each operator
and each place that the offset of a comparison of two values may come from. In each form, the search without the split says
`proved` of a goal that no run reaches, and a concrete search agrees that none does. 13 mutations of the constants of G\* and of
the split give the same wrong `proved`. The intersection of step 3 has no mutation, for it is redundant while M ≥ D, as the checker
has it: a decided constraint has a constant in [−D − 1, D], and Extra_C keeps what a bound says within [−(C + 1), C].

## What remains open

- The citations behind D2 (Bouyer 2004 and others) are not needed here. Lemmas 3 and 4 are proved directly for
  integer DBMs, without the real-valued results.
- AT14 (D2 on real-valued `time`) is a separate gate. This note does not close it.
- The `per` theorem with timelines is outside AT16. It is proved in cutoff-proof.md (Lemma 6).
