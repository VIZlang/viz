// The command line of the durable suites (durable-p5.ts, durable-op6.ts, durable-store.ts, durable-engine.ts,
// durable-runtime.ts): an option a suite does not know, one with no value, a value it cannot use and an argument that
// is no option are errors, so that a mistyped selection never runs less than was asked and passes.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** whether the module at `url` is the script Node runs, not one imported; also when the path given leaves out the
 *  extension (tsx finds it) or goes through a link */
export function isMain(url: string): boolean {
  const given = process.argv[1];
  if (given === undefined) return false;
  const real = (p: string) => { try { return fs.realpathSync.native(p); } catch { return null; } };
  const self = real(fileURLToPath(url)), at = path.resolve(given);
  return self !== null && [at, `${at}.ts`].some((p) => real(p) === self);
}

/** checks the arguments: `flags` take no value; `values` take one, which must be in the list or match the pattern */
export function checkArgs(flags: string[], values: Record<string, RegExp | readonly string[]>, argv = process.argv.slice(2)): void {
  const known = [...flags, ...Object.keys(values)].map((n) => `--${n}`).join(", ");
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], n = a.slice(2);
    if (!a.startsWith("--")) throw new Error(`unknown argument ${a}; the options: ${known}`);
    if (argv.indexOf(a) !== i) throw new Error(`${a} is given twice`);
    if (flags.includes(n)) continue;
    if (!Object.hasOwn(values, n)) throw new Error(`unknown option ${a}; the options: ${known}`);
    const v = argv[++i], want = values[n];
    if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
    if (want instanceof RegExp ? !want.test(v) : !want.includes(v)) throw new Error(`${a} takes ${want instanceof RegExp ? want.source : want.join(", ")}, not ${v}`);
  }
}

/** the last words of a suite that passed, which claim only what ran */
export const passed = (o: { gate?: string; code: boolean; mutants: number; one?: string }): string => {
  const said = [
    ...(o.code ? [o.gate ? `gate ${o.gate} passes` : "every gate passes"] : []),
    ...(o.one ? [`the mutation ${o.one} was run${o.gate ? ` against gate ${o.gate}` : " and fails its gate"}`]
      : o.mutants ? [o.gate ? `${o.mutants} mutations were run against it` : "every mutation fails its gate"] : []),
  ];
  return said.join(", ") + (o.code ? "" : " (the code itself was not run)") + (o.mutants ? "" : " (no mutation was run)");
};
