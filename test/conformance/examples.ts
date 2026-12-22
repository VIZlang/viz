// The examples run with no hand translation, as a user would run them: `viz gen` from the built package writes each
// component's module, which imports the runtime as "vizlang/runtime"; the modules typecheck with tsc --strict
// against the package's declarations; and every conformance trace of each example runs through the built runtime and
// agrees with viz run. Run `npm run build` first.
//
//   tsx test/conformance/examples.ts
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO_ROOT } from "../lib/run.js";
import { compare, inProcess, load, traces } from "./harness.js";

const dist = path.join(REPO_ROOT, "packages", "vizlang", "dist", "cli.js");
if (!fs.existsSync(dist)) { console.error("packages/vizlang/dist not found: run `npm run build` first"); process.exit(1); }
const out = path.join(REPO_ROOT, "test", "conformance", ".generated");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) { passes++; console.log(`  ok   ${msg}`); } else { failures++; console.log(`  FAIL ${msg}`); } };

const ex = path.join(REPO_ROOT, "examples");
/** the examples with the forms the runtime does not run yet */
const REFUSED = ["cart"];
const list: { name: string; svc: string; comp: string; file: string }[] = [];
for (const d of fs.readdirSync(ex).sort()) {
  const dir = path.join(ex, d);
  if (!fs.existsSync(path.join(dir, "service.viz"))) continue;
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith(".viz") || f === "service.viz") continue;
    const file = path.join(out, `${d}-${f.replace(/\.viz$/, "")}.ts`);
    const r = spawnSync(process.execPath, [dist, "gen", "--out", file, path.join(dir, "service.viz"), path.join(dir, f)], { encoding: "utf8" });
    // item 9: until the runtime runs the rules of requests, reads and senders, viz gen refuses their programs with its
    // code and writes nothing; every other example must be generated
    if (REFUSED.includes(d)) {
      let code: unknown;
      try { code = (JSON.parse(r.stdout) as { errors: { code: string }[] }).errors[0].code; } catch { /* reported below */ }
      line(r.status === 2 && code === "gen.frontend_forms" && !fs.existsSync(file), `viz gen examples/${d}/${f} is refused (exit ${r.status}, ${String(code)})`);
      continue;
    }
    line(r.status === 0 && r.stdout === "" && fs.existsSync(file), `viz gen examples/${d}/${f} (exit ${r.status})`);
    list.push({ name: `examples/${d}/${f}`, svc: path.join(dir, "service.viz"), comp: path.join(dir, f), file });
  }
}

// and the conformance cases, which use every form of the language: their modules must typecheck too
const casesDir = path.join(REPO_ROOT, "test", "conformance", "cases");
for (const d of fs.readdirSync(casesDir).sort()) {
  const file = path.join(out, `case-${d}.ts`);
  const r = spawnSync(process.execPath, [dist, "gen", "--out", file, path.join(casesDir, d, "service.viz"), path.join(casesDir, d, "component.viz")], { encoding: "utf8" });
  line(r.status === 0 && fs.existsSync(file), `viz gen test/conformance/cases/${d} (exit ${r.status})`);
}

// the modules typecheck as a user's project would: strict, NodeNext, the runtime's types from the package
fs.writeFileSync(path.join(out, "tsconfig.json"), JSON.stringify({
  compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true, skipLibCheck: false, types: [] },
  include: ["*.ts"],
}, null, 2));
const tsc = spawnSync(process.execPath, [path.join(REPO_ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", out], { encoding: "utf8" });
line(tsc.status === 0, `the generated modules typecheck with tsc --strict against vizlang/runtime${tsc.status ? `:\n${tsc.stdout}` : ""}`);

// the built runtime, through the package's exports; its class has the same shape as the sources'
const { Runtime } = (await import("vizlang/runtime")) as unknown as typeof import("../../packages/vizlang/src/runtime/index.js");
for (const e of list) {
  const pair = load(fs.readFileSync(e.svc, "utf8"), fs.readFileSync(e.comp, "utf8"));
  const { generated } = (await import(pathToFileURL(e.file).href)) as { generated: Parameters<typeof inProcess>[0] };
  const t = traces(pair);
  let bad = 0, first = "";
  let n = 0;
  for (const tr of t.traces) {
    const d = await compare(pair, tr, inProcess(generated, pair.service, `t${++n}`, Runtime));
    if (d) { bad++; first ||= `"${tr.target}": ${d}`; }
  }
  line(bad === 0, `${e.name}: ${t.traces.length} traces through the built runtime agree with viz run${bad ? ` (${bad} differ; first ${first})` : ""}`);
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
