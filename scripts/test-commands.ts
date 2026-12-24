// The tests of `npm run check`, as the commands that npm runs: every test of `npm test`, `test:examples`, `test:replay` and
// `test:conformance`, read from the package.json files, so a new test is picked up. For the scripts that run them in another
// way: scripts/test-parallel.ts, on every core, and scripts/ci-parts.ts, in the jobs of the CI. What they would not run as npm
// does is refused.
import fs from "node:fs";
import path from "node:path";

/** `tsx WORDS`, in `cwd`; the name tells both */
export interface Command { name: string; cwd: string; words: string[] }
export const command = (root: string, cwd: string, words: string[]): Command => ({ name: `${path.relative(root, cwd).replaceAll("\\", "/") || "."}: ${words.join(" ")}`, cwd, words });

/** The commands of an npm script: `tsx a.ts --x 1 && tsx b.ts`, each a tsx run in `cwd`. */
export const commandsOf = (script: string, root: string, cwd: string): Command[] => script.split("&&").map((c) => c.trim()).map((c) => {
  // plain words only: a quote, an escape, a variable, a glob or another operator means something to the shell npm runs
  // the script in, which this split would not reproduce (a quoted '--entries' would reach the test with its quotes)
  // (words are separated by spaces only: a newline would start another command, a tab is not needed)
  if (/[^\w ./:=,@+-]/.test(c)) throw new Error(`a test command with shell syntax that is not reproduced: ${c}`);
  const words = c.split(/\s+/);
  if (words[0] !== "tsx" || words.length < 2) throw new Error(`a test command that is not 'tsx …': ${c}`);
  return command(root, cwd, words.slice(1));
});

/** the scripts around the tests, which the callers do themselves (the build, the typecheck, npm test into the package): a command
 *  added to one of them would run in npm run check and not there, so they must be these */
const MIRRORED: Record<string, string> = {
  check: "npm run build && npm run typecheck && npm test && npm run test:examples && npm run test:replay && npm run test:conformance",
  build: "npm run build --workspace vizlang",
  typecheck: "tsc --noEmit",
  test: "npm run test --workspace vizlang",
};
const REST = ["test:examples", "test:replay", "test:conformance"];

/** The commands of `npm test`, and those of the other scripts, in their order. */
export function testCommands(root: string): { unit: Command[]; rest: Command[] } {
  const pkgDir = path.join(root, "packages", "vizlang");
  const scripts = (dir: string): Record<string, string> => (JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
  const top = scripts(root), viz = scripts(pkgDir);
  for (const [n, body] of Object.entries(MIRRORED)) if (top[n] !== body) throw new Error(`the script '${n}' is not the one known here ('${body}'): update scripts/test-commands.ts, and the scripts that use it, with it`);
  // npm runs a script's pre and post hooks around it; the callers launch the commands of the scripts directly, so a hook on
  // any script `npm run check` goes through would be skipped: refuse to run rather than pass without it
  const hooked = [
    ...[...Object.keys(MIRRORED), ...REST].map((n) => ({ of: top, where: "package.json", n })),
    ...["build", "test"].map((n) => ({ of: viz, where: "packages/vizlang/package.json", n })),
  ].flatMap(({ of, where, n }) => ["pre", "post"].filter((p) => Object.hasOwn(of, p + n)).map((p) => `${where}: ${p}${n}`));
  if (hooked.length) throw new Error(`npm hooks that would not run (${hooked.join(", ")}); run npm run check, or add their commands to the scripts`);
  const get = (of: Record<string, string>, n: string): string => of[n] ?? (() => { throw new Error(`there is no script '${n}'`); })();
  return { unit: commandsOf(get(viz, "test"), root, pkgDir), rest: REST.flatMap((n) => commandsOf(get(top, n), root, root)) };
}
