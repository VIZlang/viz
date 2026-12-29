// Rule H (docs/design/durable-proof.md 3.9): what the errors of one entry hold, read once, where they enter the runtime,
// into a record of ours (`ErrorsRead`). Every later step, and the HTTP adapter, goes over that record, and asks the host's
// errors nothing more, but its text: so one guard is enough, and two bounds, on the values read and on what is written of them
// (`Room`).
import { StepError, roomFor } from "./index.js";
import { escapes, heldBy, isA, plain, say } from "./hooks.js";

/** the most values one reading takes from the errors of an entry: a getter of the host may make another each time */
export const CHAIN = 100_000;

/** several errors that go with the one an entry throws (rule H): its `hostError`, or a StepError's `hookError`. Its message is one text, escaped once, as that of a HookError */
export class SeveralErrors extends AggregateError {
  constructor(errors: unknown[]) {
    const room = roomFor(), its = errors.map((e) => say(e, room)).join("; ");
    super(errors, plain(its));
    this.name = "SeveralErrors";
    escapes(this, its);
  }
}

/** the error of the step in `e`: a StepError's cause; `e` itself when it is none, or one whose cause cannot be read */
export function causeOf(e: unknown): unknown {
  if (!isA(e, StepError)) return e;
  try { return e.cause; } catch { return e; }
}

/** whether two thrown values are one: NaN is itself, and 0 is -0, as in the sets and maps they are kept in */
export const same = (a: unknown, b: unknown): boolean => a === b || (a !== a && b !== b);

/** gives `e` the value `v` as `key` (`undefined`: takes `key` off), and says whether it holds it: an error of the host may
 *  be frozen, or have a setter that throws or does nothing, and that is no error to throw in its place */
export function holds(e: unknown, key: string, v: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  try { return (v === undefined ? Reflect.deleteProperty(e, key) : Reflect.set(e, key, v)) && same((e as Record<string, unknown>)[key], v); } catch { return false; }
}

/** what each error thrown was given to carry (`give`), and when (`gifts`, their count); `own`: the `hostError` it had of the
 *  host, which the gift holds too, and which is put back when the gift is taken off. Of every runtime of the process: a
 *  host may throw the same object to this one, to the run after it, and to another in a callback of this one */
const carried = new WeakMap<object, { at: number; hook?: unknown; host?: unknown; own?: unknown }>();
let gifts = 0;
/** the count of the gifts so far: what an entry that begins now takes for given before it */
export const giftsSoFar = (): number => gifts;
/** the record of each error an entry threw, for the adapter that catches it */
const records = new WeakMap<object, ErrorsRead>();

/** What one error holds: `own`, its cause, which stays in it (none for a StepError); `came`, the errors that came with it, in
 *  order (a StepError's cause first, the members of a `SeveralErrors`, the hook's error, the host's); `bare`: it only holds
 *  others, and is no error of its own (a StepError, for its cause; a list, for its members); `cause`: what `causeOf` gives */
interface Held { own: unknown[]; came: unknown[]; bare: boolean; step: boolean; cause: unknown; failed: boolean; host: unknown }

/**
 * The one reading of the errors `tops`, and of every one they hold. Each error is read once: a constant number of its
 * fields, and its list. It takes `CHAIN` values at most out of them, near ones first, and of those as near the ones in a field
 * before the members of a list (so that no error keeps another at its side from being read), and `cut` says whether it left
 * any, which `list` then says; the error of the step of each of `tops` is taken whatever the count. What cannot be read counts
 * as absent.
 */
export class ErrorsRead {
  readonly held = new Map<unknown, Readonly<Held>>();
  cut = false;
  private left = CHAIN;
  private readonly tops: Set<unknown>;
  /** `since`: what a top was given before that gift is taken off it first (an error object the host throws again) */
  constructor(tops: Iterable<unknown>, private readonly since = -1) {
    this.tops = new Set(tops);
    for (const e of this.tops) this.held.set(e, NONE);
    this.go(this.tops);
  }
  /** adds an error the runtime has kept, and what it holds */
  add(e: unknown): void { if (!this.held.has(e)) { this.held.set(e, NONE); this.go([e]); } }
  private go(from: Iterable<unknown>): void {
    for (let level = [...from], first = true; level.length; first = false) {
      const next: unknown[] = [];
      for (const e of level) this.held.set(e, this.read(e, next, first));
      for (const e of level) if (isA(e, SeveralErrors)) this.members(e, this.held.get(e)!, next);
      level = next;
    }
  }
  /** takes the value `v` of an error into `to`, and into `next` when it is to be read: false when no more may be, unless it
   *  is `free` */
  private take(to: unknown[], v: unknown, next: unknown[], free = false): boolean {
    if (!free) {
      if (!this.left) { this.cut = true; return false; }
      this.left--;
    }
    to.push(v);
    if (!this.held.has(v)) { this.held.set(v, NONE); next.push(v); }
    return true;
  }
  /** reads the list of `e` */
  private members(e: SeveralErrors, h: Held, next: unknown[]): void {
    const members: unknown[] = [];
    h.bare = true;
    // (one whose list cannot be read whole is an error as any other, and so is an empty one)
    try { for (const v of e.errors) if (!this.take(members, v, next)) break; } catch { h.bare = false; }
    if (!members.length) h.bare = false;
    h.came = members.concat(h.came);
  }
  /** reads the fields of `e`, `first`: one the entry itself met */
  private read(e: unknown, next: unknown[], first: boolean): Held {
    if (typeof e !== "object" || e === null) return none();
    const h: Held = { own: [], came: [], bare: false, step: isA(e, StepError), cause: causeOf(e), failed: heldBy(e, "hookFailed") === true, host: heldBy(e, "hostError") };
    let hook = h.failed ? heldBy(e, "hookError") : undefined;
    const top = this.tops.has(e), had = top ? carried.get(e) : undefined;
    if (had && had.at <= this.since) {
      if ("host" in had && same(h.host, had.host) && holds(e, "hostError", had.own)) h.host = had.own;
      if ("hook" in had && h.step && h.failed && same(hook, had.hook) && holds(e, "hookFailed", false)) { h.failed = false; hook = undefined; holds(e, "hookError", undefined); }
      carried.delete(e);
    }
    // (a StepError whose cause cannot be read, or is past the bound, is an error as any other)
    h.bare = h.step && h.cause !== e;
    if (h.bare) { if (top) this.tops.add(h.cause); h.bare = this.take(h.came, h.cause, next, first); }
    if (h.failed) this.take(h.came, hook, next);
    if (h.host !== undefined) this.take(h.came, h.host, next);
    const cause = h.step && h.cause !== e ? undefined : heldBy(e, "cause");
    if (cause !== undefined) this.take(h.own, cause, next);
    return h;
  }
  /** gives `e` the errors `others` to carry, as a StepError's `hookError`, or as the `hostError` of any other (several as a
   *  `SeveralErrors`); false when it cannot hold them (it is no object, it is frozen, a setter of it throws) */
  give(e: unknown, others: unknown[]): boolean {
    const h: Held = this.held.get(e)!, one = (all: unknown[]): unknown => (all.length > 1 ? new SeveralErrors(all) : all[0]);
    const note = (gift: { hook: unknown } | { host: unknown; own: unknown }): true => { h.came = h.came.concat(others); carried.set(e as object, { ...carried.get(e as object), ...gift, at: ++gifts }); return true; };
    if (h.step && !h.failed && holds(e, "hookFailed", true)) {
      const hook = one(others);
      if (hook === undefined || holds(e, "hookError", hook)) return note({ hook });
      holds(e, "hookFailed", false);
    }
    // (a thrown `undefined` alone goes in a SeveralErrors: as the `hostError` itself it would read as none)
    const all = h.host === undefined ? others : [h.host, ...others], host = all[0] === undefined && all.length === 1 ? new SeveralErrors(all) : one(all);
    // (given twice before it is taken off: the host's own is still the one of before the first)
    const had = typeof e === "object" && e !== null ? carried.get(e) : undefined, own = had && "host" in had && same(had.host, h.host) ? had.own : h.host;
    return holds(e, "hostError", host) && note({ host, own });
  }
  /** the errors of the record from those of `from` on, each once, in order: with those that came with them, and, with
   *  `causes`, their causes and what came with those. The ones that only hold others are left out (unless nothing else is
   *  there: a list that holds itself alone). The last says so when the reading was cut */
  list(from: unknown[], causes = false): unknown[] {
    const out: unknown[] = [], next = [...from].reverse(), seen = new Set<unknown>();
    while (next.length) {
      const e = next.pop();
      if (seen.has(e)) continue;
      seen.add(e);
      const h = this.held.get(e) ?? NONE;
      if (!h.bare) out.push(e);
      if (causes) for (const c of h.own) next.push(c);
      for (let k = h.came.length - 1; k >= 0; k--) next.push(h.came[k]);
    }
    if (!out.length) out.push(...from);
    if (this.cut) out.push(new Error(`the errors of one entry hold more than ${CHAIN} values: those past them are not given`));
    return out;
  }
  /** keeps the record for whoever catches `e` */
  keepFor(e: unknown): void { if (typeof e === "object" && e !== null) records.set(e, this); }
}
/** the record of a value that holds nothing: one for each reading, which what is read next may write on (a function may be a list) */
const none = (): Held => ({ own: [], came: [], bare: false, step: false, cause: undefined, failed: false, host: undefined });
/** the place of a value not read yet, one for all of them: nothing writes on it */
const NONE: Readonly<Held> = Object.freeze({ ...none(), own: Object.freeze([]) as unknown as unknown[], came: Object.freeze([]) as unknown as unknown[] });

/** the error an entry threw (a StepError's cause), then every other it came with, each once (`list`) */
export function errorsOf(e: unknown): unknown[] {
  return ((typeof e === "object" && e !== null ? records.get(e) : undefined) ?? new ErrorsRead([e])).list([e]);
}
