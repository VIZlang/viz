// The checker inside the VS Code extension (editors/vscode): the extension requires a CommonJS build of src/, made by its
// scripts/build-checker.js. This builds it in a copy of the repository's files, as `npm run build` of the extension does, and runs the
// extension's own tests on it: a source that does not compile or load that way (import.meta, a data file that the build
// leaves out) fails here, and not when somebody opens a .viz file.
//   npx tsx test/vscode-checker.ts
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check } from "../src/check/oracle.js";
import { tzRelease } from "../src/lang/zones.js";

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.."), ext = path.join(root, "editors", "vscode");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-vscode-")), modules = path.join(tmp, "node_modules");
try {
  // the extension beside the examples its tests read, as in the repository
  const here = path.join(tmp, "editors", "vscode"), checker = path.join(here, "checker"), pkg = path.join(tmp, "packages", "vizlang");
  for (const f of ["src", "syntaxes", "test", "scripts", "package.json", "tsconfig.checker.json"]) fs.cpSync(path.join(ext, f), path.join(here, f), { recursive: true });
  for (const f of ["src", "tz", "package.json"]) fs.cpSync(path.join(root, "packages", "vizlang", f), path.join(pkg, f), { recursive: true });
  fs.copyFileSync(path.join(root, "tsconfig.base.json"), path.join(tmp, "tsconfig.base.json"));
  fs.symlinkSync(path.join(root, "node_modules"), modules, "junction");
  fs.cpSync(path.join(root, "examples"), path.join(tmp, "examples"), { recursive: true });
  const build = () => spawnSync(process.execPath, [path.join(here, "scripts", "build-checker.js")], { encoding: "utf8" });
  const built = build();
  line(built.status === 0, `the extension's checker is built: ${(built.stdout + built.stderr).trim().split("\n").slice(-3).join(" ").slice(0, 400)}`);
  if (built.status === 0) {
    const t = spawnSync(process.execPath, ["--test", ...fs.readdirSync(path.join(here, "test")).filter((f) => f.endsWith(".test.js")).map((f) => path.join("test", f))], { cwd: here, encoding: "utf8" });
    const count = (k: string) => Number(new RegExp(`${k} (\\d+)`).exec(t.stdout)?.[1] ?? 0);
    line(t.status === 0 && count("pass") > 0, `the extension's own tests: ${count("pass")} pass, ${count("fail")} fail${t.status ? `\n${(t.stdout + t.stderr).slice(0, 3000)}` : ""}`);
    // a program with a named zone reads the tz data that the build carries, and the result is this checker's
    const service = `type D = date 1h in @2027-03-28T00:00 .. @2027-03-28T04:00 zone Europe/Paris\ncontract C { message Go  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } }\nservice S {\n  tz ${tzRelease()}\n  provides cli: C\n  time { timer lag 0ms }\n  property p: after cli?Go respond cli!Ok within 59min\n}\n`;
    const component = "component X for S {\n  timer T\n  on cli?Go { if now(D) < @2027-03-28T03:00 { start T after 1h } else { send cli!Ok } }\n  on T { send cli!Ok }\n}\n";
    const theirs = (createRequire(import.meta.url)(path.join(here, "src", "checker.js")) as { check: typeof check }).check;
    const want = JSON.stringify(check(service, component));
    let got: string;
    try { got = JSON.stringify(theirs(service, component)); } catch (e) { got = `throws ${(e as Error).message}`; }
    line(got === want && want.includes("+01:00"), `a program with a named zone: ${got === want ? "the same counterexample" : `${got.slice(0, 300)}, not ${want.slice(0, 300)}`}`);
    // the identity that the extension shows is of all it carries: a source beside src/lang and src/check, the tz data
    const identity = () => spawnSync(process.execPath, ["-p", "require('./src/checker.js').snapshot().sources"], { cwd: here, encoding: "utf8" }).stdout.trim();
    const ids = [identity()];
    for (const f of ["src/run/step.ts", "src/lang/typecheck.ts", "tz/release.json", "tz/zoneinfo/Europe/Paris"]) {
      const at = path.join(pkg, f), was = fs.readFileSync(at);
      fs.appendFileSync(at, "\n");
      build();
      ids.push(identity());
      fs.writeFileSync(at, was);
    }
    build();
    ids.push(identity());
    line(ids.every((x) => /^[0-9a-f]{12}$/.test(x)) && new Set(ids).size === 5 && ids[0] === ids[5], `another source of src/lang or src/run, or another file of tz/, is another snapshot (${ids.join(", ")})`);
    // the workers of the parallel search are found beside the build too, for a search as small as this one
    // (they are off with time, so its program has none: the zone is in a type that no clock reads)
    const untimed = [service.replace("message Go ", "message Go(d: D) ").replace(/  time .*\n  property .*\n/, ""), "component X for S {\n  var m: D\n  on cli?Go(d) { m = d  send cli!Ok }\n}\n"];
    const same = JSON.stringify(check(untimed[0], untimed[1]));
    const run = spawnSync(process.execPath, ["-e", `const { check } = require(${JSON.stringify(path.join(here, "src", "checker.js"))}); const { parStats, parallelHooks } = require(${JSON.stringify(path.join(checker, "dist", "check", "par.js"))}); parallelHooks.serialBelow = 1; parallelHooks.minChunk = 1; const [s, c] = JSON.parse(process.argv[1]); const out = JSON.stringify(check(s, c, { workers: 2 })); process.stdout.write(JSON.stringify([out, parStats.chunks, parStats.fallbacks, parStats.lastFallback]));`, JSON.stringify(untimed)], { encoding: "utf8" });
    let par: [string, number, number, string] = ["", 0, 0, ""];
    try { par = JSON.parse(run.stdout) as typeof par; } catch { /* reported below */ }
    line(par[0] === same && same.includes('"proved"') && par[1] > 0 && par[2] === 0, `with two workers: ${par[0] === same ? `the same, ${par[1]} chunks, ${par[2]} times without them${par[3] && ` (${par[3]})`}` : (run.stdout + run.stderr).slice(0, 400)}`);
  }
} finally {
  // the link first, by itself: what it leads to is the repository's
  if (fs.existsSync(modules)) fs.unlinkSync(modules);
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failures ? `${failures} FAILED, ${passes} ok` : `all ${passes} ok`);
process.exitCode = failures ? 1 : 0;
