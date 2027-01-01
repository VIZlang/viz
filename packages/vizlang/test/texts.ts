// The canonical text of a record and its hash (docs/design/durable-proof.md 5.6), written a second time from the definition and with
// no memory of any value, and a chain of commits to compare the store's code with: gate `texts` of durable-store.ts (the reference
// store) and of durable-engine.ts (the bytes of the files).
import crypto from "node:crypto";
import { commitId, commitKey, keyOf, prepare, type RecordKey, type Snapshot, type StepSpec, type Store, type StoredRecord, type Txn } from "../src/runtime/store/index.js";

/** the canonical JSON of `v`: sorted keys, no spaces, safe integers, plain objects, an `undefined` field left out */
export function plain(v: unknown): string {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") { if (!Number.isSafeInteger(v)) throw new TypeError("not a safe integer"); return JSON.stringify(v); }
  if (typeof v !== "object") throw new TypeError(`a value of type ${typeof v}`);
  if (Array.isArray(v)) return `[${Array.from({ length: v.length }, (_, i) => { if (!Object.hasOwn(v, i)) throw new TypeError("a hole"); return plain(v[i]); }).join(",")}]`;
  if (![Object.prototype, null].includes(Object.getPrototypeOf(v) as null)) throw new TypeError("not a plain object");
  return `{${Object.entries(v).filter(([, e]) => e !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, e]) => `${JSON.stringify(k)}:${plain(e)}`).join(",")}}`;
}
export const hashText = (t: string): string => crypto.createHash("sha256").update(Buffer.from(t, "utf8")).digest("hex");

/** the state record with the hash of its own commit's entry empty: what `hstate` of that commit is of, and `hprev` of the next one (item2-proof.md, I2-F5) */
export const ownEmpty = (S: NonNullable<Txn["state"]>): unknown => ({ ...S, man: { ...S.man, live: S.man.live.map((e) => (e.key === commitKey(S.v, S.c) ? { ...e, hash: "" } : e)) } });

/** what is wrong with the hashes of a transaction computed from the state record `prev` */
export function hashesOf(T: Txn, prev: Txn["state"] | null): string[] {
  const { state, commit, outbox } = T, own = commitKey(state.v, state.c), bad: string[] = [];
  const is = (what: string, got: string | null | undefined, v: unknown) => { const want = v === null ? null : hashText(plain(v)); if (got !== want) bad.push(`${what} is ${got}, not ${want}`); };
  const was = prev && ownEmpty(prev);
  is("hprev", state.man.hprev, was); is("the commit record's hprev", commit.hprev, was);
  is("hout", state.man.hout, outbox);
  is("the commit record's hash", state.man.live.find((e) => e.key === own)?.hash, commit);
  for (const o of outbox) is(`the hash of entry ${o.j}`, state.man.live.find((e) => e.key === `O:${o.v}:${o.c}:${o.j}`)?.hash, o);
  is("hstate", commit.hstate, ownEmpty(state));
  return bad;
}

/** a text of `n` characters: long enough for the text of what holds it to be kept (canonical.ts, `worth`) */
export const long = (n: number): string => "The l\u00f6ng \"text\" of a message. ".repeat(Math.ceil(n / 30)).slice(0, n);

/** the step `n` of the chain, computed from the read `D`: text of every kind (keys in another order than sorted, keys that are
 *  numbers and `__proto__`, escapes, characters of two and four bytes, fields that are `undefined`), inputs, settlements, holds */
export function chainSpec(D: Snapshot, n: number, g: number): Omit<StepSpec, "read"> {
  const open = (D.state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled").map((e) => e.key);
  const words = ["a", "\u00e9", "\u65e5\u672c", "x\"y", "\\", "\ud83d\udca1", "tab\t", "nul\u0000", "\ud800", "\u2028"];
  const inputs = (D.state?.man.live ?? []).filter((e) => e.kind === "commit" && e.input).map((e) => e.key);
  return {
    c: commitId("chain", n), g, step: n % 3 ? "deliver" : "timer",
    payload: { z: n, "10": [n, -n, 0], "2": words[n % words.length]!, a: null, on: n % 2 === 0, none: undefined as never, proto: JSON.parse('{"__proto__":{"b":1,"a":2}}'), deep: { list: words.slice(0, n % 7), text: "v".repeat(n * 20) }, long: long(40_000) },
    input: n % 3 ? { ids: [`m${n}`], port: "p", ...(n % 2 ? { from: "S2" } : { from: undefined }) } : null,
    response: n % 3 ? { ok: true, words } : undefined, trace: n % 4 ? [n, { b: 1, a: words[n % 5]! }] : undefined,
    outbox: Array.from({ length: n === 40 ? 12 : n % 4 }, (_, j) => ({ queue: j % 2 ? { port: "q", conv: { k: words[j]!, a: 1 } } : { port: "q" }, message: { text: "the message", zero: 0, word: words[(n + j) % words.length]!, zea: [], zeo: {}, zlong: long(4000), list: [j, { b: "deep", a: n }, "last"] } })),
    index: new Set<RecordKey>(inputs.slice(-2)), acked: new Set<RecordKey>(inputs.filter((_, i) => i % 2 === 0)), firstOfRun: n === 15 || n === 30, settles: open.slice(0, n % 3),
  };
}

/** what a commit reads of a caller's transaction: the object, the field, and another value that would be taken for it */
const READ: [string, (T: Txn) => object, PropertyKey, unknown][] = [
  ["T.state", (T) => T, "state", { v: 5, c: "zz.9", payload: null, man: null }], ["T.commit", (T) => T, "commit", { kind: "commit", v: 5, c: "zz.9" }],
  ["T.outbox", (T) => T, "outbox", []], ["T.del", (T) => T, "del", ["C:1:chain.1"]], ["the state's version", (T) => T.state, "v", 9], ["the state's payload", (T) => T.state, "payload", 1],
  ["the commit record's id", (T) => T.commit, "c", "zz.9"], ["the commit record's version", (T) => T.commit, "v", 9], ["an entry's id", (T) => T.outbox[0]!, "c", "zz.9"], ["an entry's number", (T) => T.outbox[0]!, "j", 7],
];
/** transactions whose keys, or versions, are not made of strings and whole numbers: each is refused whole */
const NO_KEY: [string, (T: Record<string, any>) => void][] = [
  ["a commit id that is an array whose element is another at each read", (T) => { let n = 0; T.commit.c = Object.defineProperty([0], 0, { enumerable: true, get: () => ++n }); }],
  ["a commit id that is an object with a text of its own", (T) => { T.commit.c = { a: 1, [Symbol.toPrimitive]: () => "q" }; }],
  ["a commit record that is an array with the fields of one", (T) => { T.commit = Object.assign([1], T.commit); }], ["a state record that is an array with the fields of one", (T) => { T.state = Object.assign([1], T.state); }],
  ["a commit id that is a number", (T) => { T.commit.c = 7; }], ["an entry's commit id that is an array", (T) => { T.outbox[0].c = ["chain.5"]; }], ["a state's commit id that is none", (T) => { delete T.state.c; }],
  ["a state's version that is a text", (T) => { T.state.v = "5"; }], ["a commit record's version that is an array", (T) => { T.commit.v = [5]; }], ["an entry's version that is none", (T) => { delete T.outbox[0].v; }],
  ["an entry's number that is a text", (T) => { T.outbox[0].j = "1"; }], ["an entry's number that is an array", (T) => { T.outbox[0].j = [1]; }],
  ["a key to delete that is undefined", (T) => { T.del = [undefined]; }], ["a key to delete that is 1.5", (T) => { T.del = [1.5]; }], ["a key to delete that is 1", (T) => { T.del = [1]; }], ["a key to delete that is an object", (T) => { T.del = [{ a: 1 }]; }], ["a hole for a key to delete", (T) => { T.del = [, "C:9:q"]; }],
];
/** what is wrong with a store to which a caller gives a transaction whose field throws, or is another, from its read `nth` on, whose keys are not plain, or which calls
 *  the store while it is read: a commit reads each field once, refuses the second, and answers the third by what the store is then, so that what it answers, holds, goes on from, and has in its log (`again`: the store recovered) are one */
export function readAgain(open: () => Store, again: (s: Store) => Store): string[] {
  const bad: string[] = [], x = "y", next = (s: Store, n: number) => { const D = s.read(x); return prepare({ ...chainSpec(D, n, 1), read: D }); };
  const put = (s: Store, T: Txn): string => { const v = s.read(x).state?.v ?? 0; try { return s.commit(x, v, 1, T); } catch (e) { return `throws ${(e as Error).message}`; } };
  const has = (s: Store) => { const D = s.read(x); return plain([D.state, [...D.records]]); };
  const upTo = (n: number) => { const s = open(); for (let i = 1; i <= n; i++) if (put(s, next(s, i)) !== "ok") throw new Error(`commit ${i} is refused`); return s; };
  const none = has(upTo(4)), whole = has(upTo(5));
  for (const [what, of, k, other] of READ) for (const how of ["throws", "is another"]) for (let nth = how === "throws" ? 1 : 2; nth <= 4; nth++) {
    const s = upTo(4), T = next(s, 5), o = of(T), was = Reflect.get(o, k) as unknown;
    let n = 0;
    Object.defineProperty(o, k, { enumerable: true, get: () => { if (++n < nth) return was; if (how === "throws") throw new Error("read"); return other; } });
    const said = put(s, T), held = has(s), then = said === "ok" ? 6 : 5, went = held === none || held === whole ? put(s, next(s, then)) : "";
    const end = has(s);
    let log: string;
    try { log = has(again(s)); } catch (e) { log = `throws ${(e as Error).message}`; }
    const want = nth === 1 ? "throws read" : "ok";
    if (said !== want || held !== (nth === 1 ? none : whole) || went !== "ok" || log !== end) bad.push(`${what} ${how} from its read ${nth} on: the commit ${said}, the store holds ${held === none ? "none of it" : held === whole ? "it" : "another"}, the next commit ${went || "is not made"}, the log ${log === end ? "is the same" : log.slice(0, 120)}`);
  }
  const logOf = (s: Store) => { try { return has(again(s)); } catch (e) { return `throws ${(e as Error).message}`; } };
  for (const [what, change] of NO_KEY) {
    const s = upTo(4), T = next(s, 5);
    change(T);
    const said = put(s, T), held = has(s), went = held === none ? put(s, next(s, 5)) : "", end = has(s), log = logOf(s);
    if (!said.startsWith("throws a transaction with") || held !== none || went !== "ok" || log !== end) bad.push(`${what}: the commit ${said}, the store holds ${held === none ? "none of it" : "another state"}, the next commit ${went || "is not made"}, the log ${log === end ? "is the same" : log.slice(0, 120)}`);
  }
  { // a key that the store holds
    const s = upTo(4), T = next(s, 5);
    Object.assign(T.commit, { v: 4, c: commitId("chain", 4) });
    const said = put(s, T), held = has(s), log = logOf(s);
    if (said !== `throws insert of an existing key ${keyOf(T.commit)} of ${x}` || held !== none || log !== none) bad.push(`a record under a key that the store holds: the commit ${said}, the store holds ${held === none ? "none of it" : "another state"}, the log ${log === held ? "is the same" : log.slice(0, 120)}`);
  }
  const other = (s: Store) => { const D = s.read(x); return prepare({ ...chainSpec(D, 5, 1), c: commitId("inner", 5), read: D }); }, s0 = upTo(4);
  put(s0, other(s0));
  const one = has(s0);
  // an accessor of the transaction that calls the store: what it commits stands, and the commit that it is in does not
  for (const [what, at] of [["T.state", (T) => [T, "state"]], ["T.del", (T) => [T, "del"]], ["a message's field", (T) => [T.outbox[0]!.message as object, "text"]]] as [string, (T: Txn) => [object, PropertyKey]][]) for (const does of ["commits", "fences"]) {
    const s = upTo(4), T = next(s, 5), inner = other(s), [o, k] = at(T), was = Reflect.get(o, k) as unknown, said: string[] = [];
    let n = 0;
    Object.defineProperty(o, k, { enumerable: true, get: () => { if (!n++) said.push(does === "commits" ? put(s, inner) : s.fence(2)); return was; } });
    said.push(put(s, T));
    const held = has(s), log = does === "commits" ? logOf(s) : held;
    if (said.join() !== (does === "commits" ? "ok,conflict" : "ok,fenced") || held !== (does === "commits" ? one : none) || log !== held) bad.push(`${what} ${does} as it is read: the inner call and the commit answer ${said.join(" and ")}, the store holds ${held === none ? "nothing new" : held === one ? "the inner commit" : "another state"}, the log ${log === held ? "is the same" : log.slice(0, 120)}`);
  }
  return bad;
}

export type Changed = { message: { text: unknown; zero?: number; word?: unknown; more?: unknown; zea?: unknown; zeo?: unknown; zlong?: string; list: unknown[] } & Record<string, unknown>; queue: Record<string, unknown> };
/** changes in place of an outbox entry of the chain, and what a check says of it when it was read from a store */
export const CHANGES: [string, (o: Changed) => void, string][] = [
  ["nothing", () => {}, "gives pass"],
  ["a text", (o) => { o.message.text = "another"; }, "does not hash to its hash"],
  ["a text of the same length", (o) => { o.message.text = "the massage"; }, "does not hash to its hash"],
  ["a long text near its end", (o) => { const t = o.message.zlong!; o.message.zlong = `${t.slice(0, -3)}#${t.slice(-2)}`; }, "does not hash to its hash"],
  ["an empty array for an empty object", (o) => { o.message.zeo = []; }, "does not hash to its hash"],
  ["an empty object for an empty array", (o) => { o.message.zea = {}; }, "does not hash to its hash"],
  ["a text deep in it", (o) => { (o.message.list[1] as { b: string }).b = "deeq"; }, "does not hash to its hash"],
  ["a number of an array", (o) => { o.message.list[0] = 7; }, "does not hash to its hash"],
  ["a number for its text", (o) => { o.message.zero = "0" as never; }, "does not hash to its hash"],
  ["a field more", (o) => { o.message.more = 1; }, "does not hash to its hash"],
  ["a field less", (o) => { delete o.message.word; }, "does not hash to its hash"],
  ["its last field less", (o) => { delete (o.message as Partial<Changed["message"]>).list; }, "does not hash to its hash"],
  ["a field undefined", (o) => { o.message.word = undefined; }, "does not hash to its hash"],
  ["a field under another name", (o) => { o.message.ward = o.message.word; delete o.message.word; }, "does not hash to its hash"],
  ["its last field under another name", (o) => { const m = o.message as Record<string, unknown>; m.lost = m.list; delete m.list; }, "does not hash to its hash"],
  ["an element more", (o) => { o.message.list.push(1); }, "does not hash to its hash"],
  ["an element less", (o) => { o.message.list.pop(); }, "does not hash to its hash"],
  ["two elements exchanged", (o) => { o.message.list.reverse(); }, "does not hash to its hash"],
  ["an object replaced by another", (o) => { o.message.list[1] = { a: 1 }; }, "does not hash to its hash"],
  ["an array for its object", (o) => { o.message.list[1] = []; }, "does not hash to its hash"],
  ["an object replaced by an equal one", (o) => { o.message.list[1] = structuredClone(o.message.list[1]); }, "gives pass"],
  ["the order of its fields", (o) => { const w = o.message.word; delete o.message.word; o.message.word = w; }, "gives pass"],
  ["-0 for 0", (o) => { o.message.zero = -0; }, "gives pass"],
  ["a field more that is undefined", (o) => { o.message.more = undefined; }, "gives pass"],
  ["an object with no prototype", (o) => { Object.setPrototypeOf(o.message.list[1], null); }, "gives pass"],
  ["a hole in an array", (o) => { delete o.message.list[0]; }, "is refused"],
  ["a number that is not an integer", (o) => { o.message.zero = 0.5; }, "is refused"],
  ["a Date in it", (o) => { o.message.word = new Date(0); }, "is refused"],
  ["an object made one that is not plain", (o) => { Object.setPrototypeOf(o.message.list[1], Date.prototype); }, "is refused"],
];
/** the same value in new objects, whatever it holds (a hole and a prototype too) */
export function remade<T>(v: T): T {
  if (typeof v !== "object" || v === null) return v;
  if (v instanceof Date && Object.keys(v).length === 0) return v;
  const out = (Array.isArray(v) ? Array(v.length) : Object.create(Object.getPrototypeOf(v) as object | null)) as Record<string, unknown>;
  for (const k of Object.keys(v)) Object.defineProperty(out, k, { value: remade((v as Record<string, unknown>)[k]), enumerable: true, writable: true, configurable: true });
  return out as T;
}

const reversed = (v: unknown): unknown => (Array.isArray(v) ? v.map(reversed) : v !== null && typeof v === "object" ? { of: Object.entries(v).reverse().map(([k, e]) => [k, reversed(e)] as const) } : v);
const write = (v: unknown): string => (Array.isArray(v) ? `[${v.map(write).join(",")}]` : v !== null && typeof v === "object" ? `{${(v as { of: [string, unknown][] }).of.map(([k, e]) => `${JSON.stringify(k)}:${write(e)}`).join(",")}}` : JSON.stringify(v));
/** texts of the same value that are JSON and not canonical */
export const NOT_CANONICAL: [string, (text: string) => string][] = [
  ["with spaces", (t) => JSON.stringify(JSON.parse(t), null, 2)],
  ["with its keys in another order", (t) => write(reversed(JSON.parse(t)))],
  ["with letters written as escapes", (t) => t.replace(/([{,])"([a-z])/g, (_, p: string, c: string) => `${p}"\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)],
  ["with a key twice", (t) => t.replace(/([{,])"v":(\d+)/g, '$1"v":0,"v":$2')],
];
