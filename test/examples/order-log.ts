// The example examples/order-log as a person runs it, with the built package: two components and the logs between them, in a process that is killed while orders come in.
//   it typechecks as a project of a user would: strict, with the types of the package;
//   nothing is lost and nothing is there twice, over more kills than it has by itself;
//   with the wrong packer of the example nothing is lost either: the runtime refuses the step that breaks the property, and the log hands the order over again;
//   and it would show a loss: with that packer, and without the property, it says so.
// A copy is run, so nothing is written beside the example. The pages that show its code have what is in it (docs/guide/logs.md).
//
//   tsx test/examples/order-log.ts [--kills 8] [--orders 40]     (run `npm run build` first)
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../lib/run.js";

const argOf = (name: string, or: string): string => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1]! : or; };
const from = path.join(REPO_ROOT, "examples", "order-log"), out = path.join(REPO_ROOT, "test", "examples", ".generated", `order-log-${process.pid}`);
let failures = 0;
const line = (ok: boolean, text: string): void => { if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${text}`); };
const WRONG = "parcels/component-ack-anyway.viz", PROPERTY = /^ *property packed_first: .*\n/m;
/** a copy of the example; `wrong`: with the wrong packer in the place of the right one; `unasked`: and without the property that it breaks */
function copy(name: string, { wrong = false, unasked = false } = {}): string {
  const to = path.join(out, name);
  fs.cpSync(from, to, { recursive: true, filter: (f) => !/[\\/](shop|parcels)\.ts$/.test(f) });
  if (wrong) fs.copyFileSync(path.join(from, WRONG), path.join(to, "parcels/component.viz"));
  if (unasked) {
    const file = path.join(to, "parcels/service.viz"), text = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    if (!PROPERTY.test(text)) throw new Error("the service of the packer has no property packed_first");
    fs.writeFileSync(file, text.replace(PROPERTY, ""));
  }
  fs.mkdirSync(path.join(to, "run"));
  return to;
}
const run = (dir: string, kills: string, orders: string) => spawnSync(process.execPath, [...process.execArgv, path.join(dir, "try.ts"), "--kills", kills, "--orders", orders, "--in", path.join(dir, "run"), "--quiet"], { encoding: "utf8", timeout: Math.max(300_000, Number(kills) * 30_000) });

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "package.json"), '{ "type": "module" }');
try {
  const right = copy("right"), kills = argOf("kills", "8"), t = Date.now(), r = run(right, kills, argOf("orders", "40"));
  line(r.status === 0 && /nothing is lost, and nothing is there twice/.test(r.stdout), `${r.stdout.trim().split("\n").at(-1)?.split(". The folder")[0]} (${Date.now() - t} ms)${r.status === 0 ? "" : `: exit ${r.status}\n${r.stdout}\n${r.stderr.slice(-2000)}`}`);

  // (the modules are there now)
  fs.writeFileSync(path.join(right, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true, skipLibCheck: false, types: ["node"] }, include: ["*.ts"] }));
  const tsc = spawnSync(process.execPath, [path.join(REPO_ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", right], { encoding: "utf8" });
  line(tsc.status === 0, `it typechecks with tsc --strict against the package${tsc.status ? `:\n${tsc.stdout}` : ""}`);

  for (const [unasked, want, what] of [[false, 0, "with the packer that acknowledges what it cannot pack nothing is lost, since the runtime refuses that step"], [true, 1, "with that packer and without the property it says that something is wrong"]] as const) {
    const w = run(copy(unasked ? "unasked" : "wrong", { wrong: true, unasked }), "1", "10");
    line(w.status === want && /something is WRONG/.test(w.stdout) === unasked, `${what} (exit ${w.status})${w.status === want ? "" : `:\n${w.stdout}\n${w.stderr.slice(-2000)}`}`);
  }

  const guide = fs.readFileSync(path.join(REPO_ROOT, "docs", "guide", "logs.md"), "utf8").replace(/\r\n/g, "\n"), sources = ["shop/service.viz", "shop/component.viz", "parcels/service.viz", "parcels/component.viz", "service.ts"].map((f) => fs.readFileSync(path.join(from, f), "utf8").replace(/\r\n/g, "\n"));
  const shown = [...guide.matchAll(/<!-- of examples\/order-log -->\n```\w*\n([\s\S]*?)```/g)].map((m) => m[1]!), stale = shown.find((code) => !sources.some((s) => s.includes(code)));
  line(shown.length > 0 && stale === undefined, `the ${shown.length} pieces of it in docs/guide/logs.md are as they are in it${stale === undefined ? "" : `: not\n${stale}`}`);
} finally { fs.rmSync(out, { recursive: true, force: true }); }
console.log(failures ? `${failures} check(s) of examples/order-log FAILED` : "examples/order-log is as it says");
process.exit(failures ? 1 : 0);
