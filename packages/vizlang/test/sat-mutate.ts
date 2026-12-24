// What the tests of the trusted files share: their listings in docs/design/0.3-m0-proof.md, mutants of their source, and
// arguments that are not plain data.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = path.dirname(fileURLToPath(import.meta.url));
export const SRC = path.join(here, "..", "src");
export const read = (file: string): string => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
export const PROOF = read(path.join(here, "..", "..", "..", "docs", "design", "0.3-m0-proof.md"));
/** the code that the proof document has under a heading */
export function listing(heading: string): string {
  const from = PROOF.indexOf(`\n${heading}\n`);
  return from < 0 ? "" : /```ts\n([\s\S]*?)```/.exec(PROOF.slice(from))?.[1] ?? "";
}
export const importsOf = (file: string): string[] => ts.preProcessFile(read(file), true, true).importedFiles.map((i) => i.fileName);

export type Edit = readonly [from: string, to: string];
/** Allocations over 10^7 cells fail, as when memory runs out, so that no test takes gigabytes. */
const capped = <T extends object>(type: T): T => new Proxy(type, {
  construct(t, args) {
    if (typeof args[0] === "number" && args[0] > 1e7) throw new RangeError("no memory");
    return Reflect.construct(t as never, args) as object;
  },
});
/** the JavaScript of each source seen */
const written = new Map<string, string>();
/** The module of a source, each edit applied to its one place, with the imports given and the allocations capped. */
export function compile<T>(source: string, edits: readonly Edit[], imports: Record<string, unknown> = {}): T {
  let text = source;
  for (const [from, to] of edits) {
    const n = text.split(from).length - 1;
    if (n !== 1) throw new Error(`the text to replace occurs ${n} times: ${from}`);
    text = text.replace(from, () => to);
  }
  let js = written.get(text);
  if (js === undefined) written.set(text, js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText);
  const exports = {};
  new Function("exports", "require", "Int32Array", "Int8Array", "Uint8Array", js)(exports, (name: string) => imports[name], capped(Int32Array), capped(Int8Array), capped(Uint8Array));
  return exports as T;
}

/** the same object with another `length` */
export const withLength = (x: object, length: unknown): never => new Proxy(x, { get: (t, k) => (k === "length" ? length : Reflect.get(t, k, t)) }) as never;
/** the same object, each read of it and of what it holds written down in `reads` */
export function spy<T extends object>(reads: string[], x: T, name: string): T {
  const inner = new Map<PropertyKey, unknown>();
  return new Proxy(x, {
    getPrototypeOf(t) { reads.push(`${name}'s class`); return Reflect.getPrototypeOf(t); },
    get(t, k) {
      reads.push(`${name}.${String(k)}`);
      const v: unknown = Reflect.get(t, k, t);
      if (typeof v !== "object" || v === null) return v;
      if (!inner.has(k)) inner.set(k, spy(reads, v, `${name}.${String(k)}`));
      return inner.get(k);
    },
  });
}
export const twice = (reads: readonly string[]): string[] => reads.filter((x, i) => reads.indexOf(x) !== i);
