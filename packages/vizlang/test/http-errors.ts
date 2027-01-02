// What serveHttp answers when a function of the host fails (0.1.4). The answer has none of its text, which may name a host, a
// file or a password; the host is told it, once: by onViolation where it is a violation, else on standard error. What the
// runtime itself says of the request keeps its text.
//
//   tsx test/http-errors.ts     (the adapter, then the runtime with each defect: each must fail)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateTs } from "../src/gen/ts.js";
import { parse } from "../src/lang/parser.js";
import { buildModel } from "../src/lang/typecheck.js";
import type { Generated } from "../src/runtime/index.js";

type Adapter = typeof import("../src/runtime/http.js");
type Runtime = typeof import("../src/runtime/index.js");
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const SERVICE = `type Id = opaque
type Key = opaque
type L = timeline
contract C { key c: Id  message M(n: int[0..9])  protocol { initial I  I ? M -> I } }
contract D { key k: Key  message Ask  message Told  protocol { initial R  R ? Ask -> W  W ! Told -> E } }
service S { provides cli: C  requires be: D max 1  external ok(): bool  external pure same(): bool  time { timer lag 1s } }`;
const COMPONENT = `component X for S per id: Id {
  var l: L = none
  var n: int[0..9] = 0
  var made: Key = none
  on cli?M(x) { l = now(L)  if same() { }  if ok() { if x < 9 { made = new }  n = n + x } }
  on be[k]?Told { }
}`;
const SECRET = "connect ECONNREFUSED postgres://app:s3cret@10.0.0.7/db\nviz: a line of its own";
const FAILED = '{"outcome":"error","error":"the step failed"}', REFUSED = '"violation":{"kind":"runtime_error","message":"the step failed"}';

/** a RuntimeError whose message is an object that neither JSON nor a text can be made of */
const odd = (R: Runtime) => Object.assign(new R.RuntimeError("x"), { message: { toJSON() { throw new Error(SECRET); }, toString() { throw new Error(SECRET); } } });

/** What the adapter does wrong, or null. */
async function wrong(H: Adapter, R: Runtime, generated: Generated): Promise<string | null> {
  const real = console.error, lines: string[] = [];
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  // (an error that nothing catches leaves its request with no answer, which is told as status 0)
  const uncaught = () => {};
  process.on("uncaughtException", uncaught);
  try {
    for (const heard of [false, true]) {
      let ok: () => unknown, same: () => unknown, clock: () => number, counter: () => number, key: () => string, fresh: () => string, id = 0;
      const calm = () => { ok = same = () => true; clock = () => 1000; counter = () => 5; key = () => "#e"; fresh = () => `#f${id}`; };
      calm();
      const told: string[] = [];
      const server = await H.serveHttp(generated, {
        externals: { ok: () => ok() as boolean, same: () => same() as boolean }, checkPure: true, clock: () => clock(), counters: { L: () => counter() }, instanceKey: () => key(), fresh: heard ? { avoid: () => [fresh()] } : () => fresh(),
        ...(heard ? { onViolation: (_e, v) => { told.push(v.message ?? ""); } } : {}),
      }, { peers: {}, onError: () => { told.push("onError"); } });
      const post = async (entity: string, body: string, headers: Record<string, string> = { "conversation-key": "#c" }, msg = "M", port = "cli") => {
        const r = await fetch(`${server.url}/v0/${entity}/${port}/${msg}`, { method: "POST", body, headers: { "idempotency-key": `k${id++}`, ...headers }, signal: AbortSignal.timeout(5000) });
        return { status: r.status, text: await r.text() };
      };
      const throws = (e: unknown) => () => { throw e; };
      const other = new R.Runtime(generated, { externals: { ok: () => true, same: () => true }, clock: () => 1000, counters: { L: () => 5 } });
      const violation = [500, REFUSED, true] as const, step = [500, FAILED, false] as const;
      const cases: [string, () => void, readonly [number, string, boolean], string?][] = [
        ["an external that throws", () => { ok = throws(new Error(SECRET)); }, step],
        ["an external that throws a text", () => { ok = throws(SECRET); }, step],
        ["an external that throws null", () => { ok = throws(null); }, step, "null"],
        ["an external that throws an object with no text", () => { ok = throws(Object.create(null)); }, step, "cannot be read"],
        ["a clock that throws", () => { clock = throws(new Error(SECRET)) as () => number; }, step],
        ["a counter that throws", () => { counter = throws(new Error(SECRET)) as () => number; }, step],
        ["an instanceKey that throws", () => { key = throws(new Error(SECRET)) as () => string; }, step],
        // (a 400 would be the end of the message: its sender does not send it again)
        ["an external that lets a BadMessage through", () => { ok = throws(new R.BadMessage(SECRET)); }, step],
        ["an external that delivers a bad message to another runtime", () => { ok = () => other.receive("z", "cli", "s3cret", []); }, step],
        ["a counter that lets a BadMessage through", () => { counter = throws(new R.BadMessage(SECRET)) as () => number; }, step],
        ["an external that throws a RuntimeError", () => { ok = throws(new R.RuntimeError(SECRET)); }, violation],
        ["an external that returns what is no boolean", () => { ok = () => ({ url: SECRET }); }, violation],
        ["an external that throws a RuntimeError whose message is no text", () => { ok = throws(odd(R)); }, violation, "cannot be read"],
        ["a source of new values that throws", () => { fresh = throws(new Error(SECRET)) as () => string; }, violation],
        ["a source of new values that throws a RuntimeError", () => { fresh = throws(new R.RuntimeError(SECRET)) as () => string; }, violation],
        ["a source of new values that throws a text", () => { fresh = throws(SECRET) as () => string; }, violation],
        ["a source of new values that throws a symbol", () => { fresh = throws(Symbol(SECRET)) as () => string; }, violation],
        ["a source of new values that throws null", () => { fresh = throws(null) as () => string; }, step, "': null"],
        ["a source of new values that throws a RuntimeError whose message is no text", () => { fresh = throws(odd(R)) as () => string; }, violation, "cannot be read"],
        ["a pure external that answers two ways", () => { let n = 0; same = () => (n++ ? { url: SECRET } : true); }, violation],
      ];
      for (const [what, set, [status, text, refused], says = "s3cret"] of cases) {
        const of = `${what}${heard ? ", with onViolation," : ""}`;
        told.length = lines.length = 0;
        set();
        // (an instance of its own, which has asked neither for its key nor for the pure external)
        const entity = /instanceKey|pure/.test(what) ? `new${id}` : "e%0Aviz: another", got = await post(entity, '{"n":0}').catch((e: Error) => ({ status: 0, text: e.message }));
        calm();
        if (got.status !== status || !got.text.includes(text) || got.text.includes("s3cret")) return `${of} is answered ${got.status} ${got.text}`;
        const by = refused && heard ? told : lines, not = refused && heard ? lines : told;
        if (by.length !== 1 || !by[0].includes(says) || not.length) return `${of} is told ${JSON.stringify([told, lines])}`;
        if (/[\x00-\x1f]/.test(lines.join(""))) return `${of} is written as more than one line: ${JSON.stringify(lines)}`;
        const after = await post(entity, '{"n":0}');
        if (after.status !== 200) return `${of}: the next message is answered ${after.status} ${after.text}`;
      }
      // the runtime's own words on the request
      told.length = lines.length = 0;
      const own: [string, () => ReturnType<typeof post>, number, string][] = [
        ["a value outside its type", () => post("e", '{"n":10}'), 400, "field 'n'"],
        ["a message that the port does not have", () => post("e", "{}", undefined, "Q"), 400, "port 'cli' has no message 'Q'"],
        ["a message without its key", () => post("e", "{}", {}, "Told", "be"), 400, "port 'be' is keyed: the message needs its conversation's key"],
        ["a body that is not JSON", () => post("e", "{"), 400, "the body is not JSON"],
      ];
      for (const [what, go, status, text] of own) {
        const got = await go();
        if (got.status !== status || !got.text.includes(text)) return `${what} is answered ${got.status} ${got.text}`;
      }
      await post("r", '{"n":9}');
      if (told.length + lines.length) return `the runtime's own refusals are told as errors: ${JSON.stringify([told, lines])}`;
      const range = await post("r", '{"n":9}'), said = [...lines];
      // (a step of the same runtime inside this one, whose `fresh` throws: it does not make this one's violation the host's)
      const inner = (e: string) => { const was = fresh; fresh = throws(new Error("inner")) as () => string; server.runtime.receive(e, "cli", "M", [0], { key: "#c" }); fresh = was; };
      for (const [what, set, x] of [["an external", () => { ok = () => { ok = () => true; inner("z1"); return true; }; }, 9], ["`fresh`", () => { fresh = () => { fresh = () => "#f"; inner("z2"); return "#g"; }; }, 8]] as [string, () => void, number][]) {
        set(); const got = await post("r", `{"n":${x}}`); calm();
        if (!got.text.includes('"kind":"runtime_error"') || got.text.includes("the step failed")) return `after a step inside ${what}, a value of the component out of its range is answered ${got.status} ${got.text}, and told ${JSON.stringify(lines)}`;
      }
      if (range.status !== 500 || !range.text.includes('"kind":"runtime_error"') || range.text.includes("the step failed") || said.length) return `a value of the component out of its range is answered ${range.status} ${range.text}, and told ${JSON.stringify(said)}`;
      await server.close();
    }
    return null;
  } finally { console.error = real; process.off("uncaughtException", uncaught); }
}

const MUTATIONS: [string, "http.ts" | "index.ts" | "host.ts", string, string][] = [
  ["the component's own violation is told as an error of the host", "http.ts", "if (hosts && !rt.onViolation) tell(", "if (d.violation && !rt.onViolation) tell("],
  ["the client has the text of an error", "http.ts", "error: STEP_FAILED });\n        tell(", "error: textOf(e) });\n        tell("],
  ["the host is not told an error", "http.ts", "        tell(textOf(e));\n", ""],
  ["an error with no text is read as one", "host.ts", "return e instanceof Error ? String(e.message) : String(e);", "return (e as Error).message;"],
  ["an error whose text cannot be read ends the process or is lost", "host.ts", "return \"an error whose text cannot be read\";", "return \"\";"],
  ["a BadMessage of the host is of the request", "http.ts", "if (!asked && e instanceof BadMessage)", "if (e instanceof BadMessage)"],
  ["a bad message is an error of the host", "http.ts", "        runtime.accepts(port, msg, values, typeof ckey === \"string\" ? ckey : undefined);\n", ""],
  ["a message is taken without its key", "index.ts", "if (this.sem.kind[this.port(port)] === \"keyed\" &&", "if (this.sem.kind[this.port(port)] === \"plain\" &&"],
  ["the client has the text of a violation by an external", "http.ts", "hosts ? { ...d.violation, message: STEP_FAILED } : d.violation", "d.violation"],
  ["a violation by an external is not marked", "index.ts", "      ofHost.add(v);\n", ""],
  ["a violation by `fresh` is not marked", "index.ts", "      if (threw) ofHost.add(v);\n", ""],
  ["a violation by `fresh` has the text that the step made of it", "index.ts", "threw ? textOf(threw.e) : r.message", "r.message"],
  ["the host is told what the step made of an error, and not the error", "index.ts", "throw this.threw ? (this.threw as { e: unknown }).e : e;", "throw e;"],
  ["what `fresh` threw inside an external marks the step around it", "index.ts", "      this.threw = null;\n      try { return this.sem", "      try { return this.sem"],
  ["what `fresh` threw inside a `fresh` marks the step around it", "index.ts", "      this.threw = null; // (`gen` may itself have run a step of this runtime)\n", ""],
  ["a message that is no text reaches the adapter", "index.ts", "message: textOf(e.message) };\n      ofHost", "message: e.message };\n      ofHost"],
  ["the host is not told a violation by an external", "http.ts", "      if (hosts && !rt.onViolation) tell(d.violation!.message!);\n", ""],
  ["the host is told a violation twice", "http.ts", "if (hosts && !rt.onViolation)", "if (hosts)"],
  ["a line of the log is broken by a name or a text", "http.ts", "console.error(oneLine(`viz runtime: a request on '${port}' of '${entity}': ${what}`));", "console.error(`viz runtime: a request on '${port}' of '${entity}': ${what}`);"],
  ["every violation has its text hidden", "http.ts", "hosts ? { ...d.violation, message: STEP_FAILED }", "d ? { ...d.violation, message: STEP_FAILED }"],
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-errors-"));
let bad = 0;
try {
  /** the adapter and the runtime of the sources at `src`, and the program generated for them */
  const of = async (src: string, name: string): Promise<[Adapter, Runtime, Generated]> => {
    const m = buildModel(parse(SERVICE, "service"), parse(COMPONENT, "component"));
    const file = path.join(tmp, `${name}.ts`), at = (f: string) => pathToFileURL(path.join(src, "runtime", f)).href;
    fs.writeFileSync(file, generateTs(m.service, m.component!, { runtime: at("index.ts"), sources: { service: SERVICE, component: COMPONENT } }));
    const { generated } = (await import(pathToFileURL(file).href)) as { generated: Generated };
    return [(await import(at("http.ts"))) as Adapter, (await import(at("index.ts"))) as Runtime, generated];
  };
  const says = await wrong(...(await of(SRC, "errors")));
  if (says) { bad++; console.error(`FAIL ${says}`); } else console.log("ok   serveHttp answers with no text of the host's errors, and tells the host each once");
  for (const [k, [name, its, from, to]] of MUTATIONS.entries()) {
    const dir = path.join(tmp, `m${k}`), file = path.join(dir, "runtime", its);
    fs.cpSync(SRC, dir, { recursive: true });
    const text = fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    if (text.split(from).length !== 2) throw new Error(`mutation "${name}": the text to replace does not occur once`);
    fs.writeFileSync(file, text.replace(from, () => to));
    const got = await wrong(...(await of(dir, `e${k}`)));
    if (got) console.log(`ok   caught: ${name} (${got})`); else { bad++; console.error(`FAIL not caught: ${name}`); }
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
process.exit(bad ? 1 : 0);
