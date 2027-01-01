// A name says nothing: a program has the same result when one of its names is replaced by a name that every object of
// JavaScript has (`toString`, `constructor`). The checker keeps the variables of a state in an object, and asked with
// `in` whether a name is a variable: an enum value of such a name was read as the function of that name, was equal to
// nothing, and the branch behind it was never explored, so the result could be a false `proved`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check, runComponent } from "../src/check/oracle.js";
import { Runtime } from "../src/runtime/index.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { eachMutant, type Mutation } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};

const service = (type: string, property = "") => `${type}
contract C {
  message A(x: X)
  message R
  protocol { initial I  I ? A -> P  P ! R -> I }
}
service S {
  provides p: C
${property}}
`;
const component = (body: string, variable = "") => `component M for S {
${variable}  on p?A(x) { ${body} }
}
`;
type R = { result: string; kind?: string; states?: number; transitions?: number; steps?: { act?: unknown }[]; errors?: { message: string }[] };
const show = (r: R) => `${r.result}${r.kind ? "/" + r.kind : ""}, ${r.states} states${r.transitions === undefined ? "" : `, ${r.transitions} transitions`}, ${r.steps?.length ?? 0} steps`;

/** Programs that have the name `n` in one place each, with the result that every name gives. */
const programs: [string, (n: string) => readonly [string, string], string][] = [
  ["an enum value that is compared, and no answer to it", (n) => [service(`type X = enum { ${n}, b }`), component(`if x == ${n} { } else { send p!R }`)], "violation/deadlock"],
  ["an enum value that is compared, and the message that must never go", (n) => [service(`type X = enum { ${n}, b }`, "  property q: never p!R\n"), component(`if x == ${n} { send p!R }`)], "violation/property"],
  ["an enum value that is assigned and compared", (n) => [service(`type X = enum { ${n}, b }`), component(`v = ${n}  if v == ${n} { send p!R }`, "  var v: X = b\n")], "proved"],
  ["a variable that is set and read", (n) => [service("type X = int[0..1]"), component(`if ${n} { } else { ${n} = true  send p!R }`, `  var ${n}: bool\n`)], "violation/deadlock"],
];
const NAMES = ["toString", "constructor", "valueOf", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString", "__defineGetter__", "__lookupSetter__"];
const engines = [undefined, "bdd"] as const;
const of = (c: typeof check, p: readonly [string, string], engine?: "bdd") => c(p[0], p[1], engine ? { engine } : {}) as R;

for (const [what, program, expected] of programs) {
  for (const engine of engines) {
    const other = show(of(check, program("other"), engine));
    const differ = NAMES.map((n) => [n, show(of(check, program(n), engine))]).filter(([, r]) => r !== other);
    line(other.startsWith(expected) && !differ.length, `${what}${engine ? ", --engine bdd" : ""}: ${other}, with each of ${NAMES.length} names${differ.length ? `; but ${differ.map((d) => d.join(": ")).join("; ")}` : ""}`);
  }
  const n = "constructor", found = of(check, program(n));
  if (found.result === "violation") {
    const run = runComponent(...program(n), { trace: found.steps!.filter((s) => s.act).map((s) => ({ act: s.act })) } as never) as R;
    line(`${run.result}/${run.kind}` === expected, `${what}: viz run reaches it with the name '${n}' (${run.result}/${run.kind})`);
  }
}

// `__proto__` sets the prototype of an object and is never a key of it: no program can have a value or a variable of this name
for (const [what, program] of programs) {
  const r = of(check, program("__proto__"));
  line(r.result === "error" && /^'__proto__' cannot name (an enum value|a variable); use another name$/.test(r.errors![0].message), `${what}: '__proto__' is refused (${r.errors?.[0].message ?? show(r)})`);
}

/** The examples and the cases of conformance, each of their names replaced in turn: by a name of JavaScript, and by one that nothing has. */
function renamed(c: typeof check, only?: readonly string[]): { runs: number; programs: number; differ: string[] } {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const folders = ["examples", "test/conformance/cases"].flatMap((base) => fs.readdirSync(path.join(root, base)).map((d) => path.join(root, base, d)))
    .filter((d) => fs.existsSync(path.join(d, "service.viz")) && fs.existsSync(path.join(d, "component.viz")) && (!only || only.includes(path.basename(d))));
  const summary = (r: R): string => (r.result === "error" ? `error: ${r.errors![0].message}` : `${show(r)}: ${(r.steps ?? []).map((s) => (s.act as { type?: string } | undefined)?.type ?? "").join(" ")}`);
  let runs = 0; const programs = new Set<string>(), differ: string[] = [];
  for (const d of folders) {
    // without the comments; and a name of JavaScript that is there already gives way, as two names could become one
    const [s, k] = ["service.viz", "component.viz"].map((f) => fs.readFileSync(path.join(d, f), "utf8").replace(/\/\/.*$/gm, "").replace(/\b(toString|constructor)\b/g, "zq_$1"));
    const base = of(c, [s, k]);
    if (base.result === "error" || base.result === "inconclusive" || base.states! > 1100) continue; // (1,015 states: `collections`, which compares enum values)
    for (const x of new Set((s + k).match(/[A-Za-z_]\w*/g))) {
      const put = (y: string) => [s, k].map((text) => text.replace(new RegExp(`(?<![\\w"/])${x}(?![\\w"/])`, "g"), y)) as [string, string];
      const other = summary(of(c, put("zq9")));
      if (other.startsWith("error")) continue; // a word of the language, or a name of the library
      const y = ++runs % 2 ? "toString" : "constructor", r = summary(of(c, put(y)));
      programs.add(d);
      if (r !== other) differ.push(`${path.basename(d)}, ${x} as ${y}: ${r}, and not ${other}`);
    }
  }
  return { runs, programs: programs.size, differ };
}
{
  const { runs, programs, differ } = renamed(check);
  line(runs > 500 && !differ.length, `${runs} names of ${programs} programs, each replaced by one of JavaScript: the result is the same${differ.length ? `; but ${differ.slice(0, 5).join("; ")}` : ""}`);
}

// the runtime: an external with such a name that the host did not give is missing, as any other. Every object has a function of that
// name, which gave the answer in its place: `hasOwnProperty` said false, and the step was taken
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-js-names-"));
  const g = async (n: string) => loadGenerated(load(`contract C {
  message A(x: int[0..1])
  message R
  protocol { initial I  I ? A -> P  P ! R -> I }
}
service S {
  provides p: C
  external ${n}(x: int[0..1]): bool
}
`, `component M for S {
  on p?A(x) { if ${n}(x) { }  send p!R }
}
`), dir, `m_${n}`);
  const told = (rt: Runtime, values: number[] = [1]): string => { const d = rt.receive("e", "p", "A", values) as { outcome: string; violation?: { message?: string } }; return `${d.outcome}${d.violation ? `: ${d.violation.message}` : ""}`; };
  for (const n of ["other", "hasOwnProperty", "toString", "constructor", "__proto__"]) {
    const m = await g(n), asked: unknown[] = [];
    const none = [undefined, {}].map((externals) => told(new Runtime(m, { externals: externals as never })));
    line(none.every((r) => r === `violation: no implementation of the external predicate '${n}'`), `an external '${n}' that the host does not give: ${[...new Set(none)].join(" / ")}`);
    const own = told(new Runtime(m, { externals: { [n]: (x: unknown) => { asked.push(x); return true; } } }));
    class Host { }
    Object.defineProperty(Host.prototype, n, { value: (x: unknown) => { asked.push(x); return false; } });
    const method = told(new Runtime(m, { externals: new Host() as never }));
    line(own === "received" && method === "received" && asked.length === 2, `an external '${n}' that is a function of the object, or a method of its class: it is asked (${own}, ${method}, ${asked.length} calls)`);
  }
  // the counter of a timeline is a function of the host by its name too
  for (const n of ["Other", "toString", "constructor"]) {
    const m = await loadGenerated(load(`type ${n} = timeline
contract C {
  message A
  message R
  protocol { initial I  I ? A -> P  P ! R -> I }
}
service S { provides p: C }
`, `component M for S {
  var at: ${n}
  on p?A { at = now(${n})  send p!R }
}
`), dir, `t_${n}`);
    let said = "";
    try { said = told(new Runtime(m, { counters: {} }), []); } catch (e) { said = (e as Error).message; }
    line(said === `the runtime has no counter for timeline ${n} (RuntimeOptions.counters)`, `a timeline '${n}' whose counter the host does not give: ${said}`);
    line(told(new Runtime(m, { counters: { [n]: () => 7 } }), []) === "received", `a timeline '${n}' with its counter: the message is received`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

const mutations: (Mutation & { engine?: "bdd"; name: string })[] = [
  { name: "the search asks with `in` whether a name is a variable", file: "check/impl.ts", from: "if (Object.prototype.hasOwnProperty.call(st, e.name)) return st[e.name] as Value;", to: "if (e.name in st) return st[e.name] as Value;" },
  { name: "the BDD engine asks with `in`", file: "check/e4.ts", from: "if (Object.prototype.hasOwnProperty.call(st, e.name)) return st[e.name];", to: "if (e.name in st) return st[e.name];", engine: "bdd" },
];
await eachMutant(mutations, (m, mutated) => {
  const p = programs[0][1]("toString"), r = of(mutated, p, (m as { engine?: "bdd" }).engine);
  line(r.result === "proved", `mutation "${m.name}": the program that deadlocks is ${r.result}, so the checks above would fail`);
  if (m.file !== "check/impl.ts") return;
  const { differ } = renamed(mutated, ["collections", "enum-tostring"]);
  line(differ.length > 0, `mutation "${m.name}": so would the names of the examples (${differ[0] ?? "no program differs"})`);
});

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
