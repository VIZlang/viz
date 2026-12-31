// CLI test: usage, --help, --version, exit codes, unreadable files, and the same output from the TypeScript
// sources (through tsx) and from the build (dist/cli.js, when it exists).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { jsonLines, pieces, renderText, textLines } from "../src/text.js";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")) as { version: string };
// tsx through node, not node_modules/.bin/tsx: on Windows that is a .cmd shim, which spawnSync cannot run.
const tsx = path.resolve(pkgDir, "..", "..", "node_modules", "tsx", "dist", "cli.mjs");
const dist = path.join(pkgDir, "dist", "cli.js");
const cases = path.resolve(pkgDir, "..", "..", "test", "conformance", "cases");

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-cli-test-"));
const file = (name: string, text: string) => { const p = path.join(tmp, name); fs.writeFileSync(p, text); return p; };
const service = file("service.viz", `
contract Echo {
  message Ping
  message Pong
  protocol {
    initial Idle
    Idle    ? Ping -> Waiting
    Waiting ! Pong -> Idle
  }
}
service EchoService {
  provides cli: Echo
  goal answers: reach cli!Pong
}
`);
const good = file("good.viz", "component E for EchoService {\n  on cli?Ping { send cli!Pong }\n}\n");
const silent = file("silent.viz", "component E for EchoService {\n  on cli?Ping { }\n}\n");
const broken = file("broken.txt", "component E for EchoService {\n  on cli?Ping { send cli!Pong && }\n}\n");
// Any input that crashes the checker would do: this one is a known limit, an expression nested so deep that the
// recursive parser runs out of stack.
const nested = file("nested.viz", `component E for EchoService {\n  var x: int[0..1] = 0\n  on cli?Ping { if ${"(".repeat(100_000)}x == 1${")".repeat(100_000)} { } send cli!Pong }\n}\n`);

type Run = { status: number | null; stdout: string; stderr: string };
/** Item 10: a usage error prints its object on stdout, with a code of the usage area and the version. */
const usageError = (stdout: string): boolean => {
  try {
    const j = JSON.parse(stdout) as { result?: string; code?: string; version?: string; message?: string };
    return j.result === "usage_error" && /^usage\./.test(j.code ?? "") && j.version === pkg.version && typeof j.message === "string";
  } catch { return false; }
};
const viz: [string, string[]][] = [["src", [tsx, path.join(pkgDir, "src", "cli.ts")]]];
if (fs.existsSync(dist)) viz.push(["dist", [dist]]);
else console.log("  note: dist/cli.js not built, only the sources are tested (run `npm run build` first to test the build)");
const runners = viz.map(([name, own]): [string, (args: string[]) => Run] => [name, (args) => spawnSync(process.execPath, [...own, ...args], { encoding: "utf8" })]);
/** A run whose output is lost: "closed", stdout is a pipe whose reader closes before anything is written; "middle", the
 *  reader closes after the first piece it reads; "both", as "closed", and stderr with it (`2>&1 | head`); "file", stdout
 *  is a file that is open for reading only. The exit code of the run, and its stderr. */
const lost = (own: string[], args: string[], how: "closed" | "middle" | "both" | "file"): Promise<string> => new Promise((done, fail) => {
  const fd = how === "file" ? fs.openSync(service, "r") : undefined;
  const p = spawn(process.execPath, [...own, ...args], { stdio: ["ignore", fd ?? "pipe", "pipe"] });
  let stderr = "";
  p.stderr!.setEncoding("utf8").on("data", (d: string) => { stderr += d; });
  if (how === "closed" || how === "both") p.stdout!.destroy();
  if (how === "both") p.stderr!.destroy();
  if (how === "middle") p.stdout!.once("data", () => p.stdout!.destroy());
  p.on("error", fail).on("close", (status) => {
    if (fd !== undefined) fs.closeSync(fd);
    const lines = stderr.split(/\r?\n/).filter((l) => l !== "");
    done(`exit ${status}, stderr ${lines.length === 0 ? "empty" : `${lines.length} line${lines.length === 1 ? "" : "s"}: ${lines.at(/^node:/.test(lines[0]!) ? 0 : -1)}`}`);
  });
});
/** A run with stdout a file that takes at most `most` bytes of one write, and `room` bytes in all, as a disk that is nearly
 *  full: a write takes what there is room for and says how much, and only the next one fails. */
const parts = `--import=data:text/javascript,${encodeURIComponent(`import fs from "node:fs";
const own = fs.writeSync, most = Number(process.env.MOST); let room = Number(process.env.ROOM);
fs.writeSync = (fd, b, off = 0, len = b.length - off, ...more) => {
  if (fd !== 1) return own(fd, b, off, len, ...more);
  if (room <= 0) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
  const n = own(1, b, off, Math.min(len, most, room)); room -= n; return n;
};`)}`;
const intoFile = (own: string[], args: string[], room: number, most: number): { status: number | null; text: string; stderr: string } => {
  const p = path.join(tmp, "taken.txt"), fd = fs.openSync(p, "w");
  const r = spawnSync(process.execPath, [...own, ...args], { encoding: "utf8", stdio: ["ignore", fd, "pipe"], env: { ...process.env, NODE_OPTIONS: parts, ROOM: String(room), MOST: String(most) } });
  fs.closeSync(fd);
  return { status: r.status, text: fs.readFileSync(p, "utf8"), stderr: r.stderr };
};

const outputs: Record<string, string[]> = {};
for (const [name, run] of runners) {
  console.log(`[${name}]`);
  const help = run(["--help"]);
  line(help.status === 0 && help.stdout.startsWith("Usage: viz check [--max-states N] [--timing] [--engine bdd] [--workers N] [--accelerate] [--brokers MODE] [--text]\n                 <service.viz> <component.viz>"), "--help prints the usage on stdout and exits 0");
  const ver = run(["--version"]);
  line(ver.status === 0 && ver.stdout.trim() === pkg.version, `--version prints ${pkg.version}`);
  const none = run([]);
  line(none.status === 2 && none.stderr.includes("Usage: viz check"), "no arguments: usage on stderr, exit 2");
  const one = run(["check", service]);
  line(one.status === 2, "'check' with one file: exit 2");
  const unknown = run(["verify", service, good]);
  line(unknown.status === 2, "unknown command: exit 2");
  const ok = run(["check", service, good]);
  const okJson = JSON.parse(ok.stdout);
  line(ok.status === 0 && okJson.result === "proved" && okJson.states > 0, `proved: exit 0 (${okJson.result}, ${okJson.states} states)`);
  const bad = run(["check", service, silent]);
  const badJson = JSON.parse(bad.stdout);
  line(bad.status === 1 && badJson.result === "violation" && badJson.kind === "deadlock", `violation: exit 1 (${badJson.result}/${badJson.kind})`);
  const err = run(["check", service, broken]);
  const errJson = JSON.parse(err.stdout);
  line(err.status === 2 && errJson.result === "error" && errJson.errors[0].phase === "syntax" && errJson.errors[0].line === 2,
    `syntax error, any file extension: exit 2 (${errJson.errors[0].message})`);
  const again = run(["check", service, good]);
  line(again.stdout === ok.stdout && !/"ms"/.test(ok.stdout), "the default output has no ms and is the same, byte for byte, on a second run");
  const timed = run(["check", "--timing", service, good]);
  line(timed.status === 0 && typeof JSON.parse(timed.stdout).ms === "number", "--timing adds ms");
  const small = run(["check", service, good, "--max-states", "2"]);
  const smallJson = JSON.parse(small.stdout);
  line(small.status === 3 && smallJson.result === "inconclusive" && smallJson.max_states === 2 && /--max-states/.test(smallJson.reason),
    `--max-states 2: inconclusive with exit 3, the budget is named (${smallJson.result}, max_states ${smallJson.max_states})`);
  const big = run(["check", "--max-states=1000", service, good]);
  line(big.status === 0 && JSON.parse(big.stdout).result === "proved", "--max-states=1000 is accepted");
  for (const bad of [["--max-states"], ["--max-states", "0"], ["--max-states", "-5"], ["--max-states", "1e6"], ["--max-states", "abc"], ["--frobnicate"]]) {
    const r = run(["check", service, good, ...bad]);
    line(r.status === 2 && usageError(r.stdout) && r.stderr.includes("Usage: viz check"), `'${bad.join(" ")}': usage error, exit 2`);
  }
  // --workers N (PO16): the same output, byte for byte, and the same exit code, on a program proved and on one with a
  // violation, both of the search without time; 1 is the serial search
  for (const [c, want] of [["faults", 0], ["keyed-max", 1]] as const) {
    const files = ["service.viz", "component.viz"].map((f) => path.join(cases, c, f));
    const serial = run(["check", ...files]);
    line(serial.status === want, `${c}: exit ${want} serially (${(JSON.parse(serial.stdout) as { result?: string }).result})`);
    for (const w of [["--workers", "1"], ["--workers", "4"], ["--workers=2"]]) {
      const r = run(["check", ...w, ...files]);
      line(r.status === serial.status && r.stdout === serial.stdout && r.stderr === serial.stderr, `${c}, ${w.join(" ")}: the serial output, byte for byte, exit ${r.status}`);
    }
  }
  // --accelerate (item 7): a poll of 5 s inside 200 s, proved with fewer states; a program without time, the same bytes
  const pollSvc = file("poll-service.viz", "contract C {\n  message Open\n  message Done\n  queue 1\n  protocol { initial I  I ? Open -> W  W ! Done -> F }\n}\nservice S {\n  provides cli: C\n  time { timer lag 0ms }\n  property soon: after cli?Open respond cli!Done within 200s\n}\n");
  const pollComp = file("poll.viz", "component K for S {\n  timer poll\n  timer end\n  on cli?Open { start poll after 5s  start end after 200s }\n  on poll { start poll after 5s }\n  on end { cancel poll  send cli!Done }\n}\n");
  type Fast = { result?: string; states: number; acceleration?: { jumps: number; tails: number; stepped: number; note?: string } };
  const slowPoll = run(["check", pollSvc, pollComp]), fastPoll = run(["check", "--accelerate", pollSvc, pollComp]);
  const slowJ = JSON.parse(slowPoll.stdout) as Fast, fastJ = JSON.parse(fastPoll.stdout) as Fast;
  line(slowPoll.status === 0 && fastPoll.status === 0 && slowJ.acceleration === undefined && fastJ.acceleration?.jumps === 1 && fastJ.states < slowJ.states,
    `--accelerate: ${fastJ.result} with ${fastJ.states} states (${slowJ.states} without), "acceleration" in the output`);
  line(run(["check", "--accelerate", service, good]).stdout === ok.stdout, "--accelerate on a program without time: the same output, byte for byte");
  for (const bad of [["--workers"], ["--workers", "0"], ["--workers", "-2"], ["--workers", "1.5"], ["--workers", "65"], ["--workers", "abc"], ["--workers="]]) {
    const r = run(["check", service, good, ...bad]);
    const j = (() => { try { return JSON.parse(r.stdout) as { code?: string }; } catch { return {}; } })();
    line(r.status === 2 && usageError(r.stdout) && j.code === "usage.bad_value" && r.stderr.includes("viz: --workers needs a whole number from 1 to 64") && r.stderr.includes("Usage: viz check"),
      `'${bad.join(" ")}': usage error usage.bad_value, exit 2`);
  }
  // --brokers MODE (item 3): the output without it, and `search`, on a program with a violation and one with no broker; with a
  // layer (M2), other counts and the same violation
  for (const c of ["broker", "faults"]) {
    const files = ["service.viz", "component.viz"].map((f) => path.join(cases, c, f));
    const plain = run(["check", ...files]);
    for (const w of [["--brokers", "native"], ["--brokers=reference"]]) {
      const r = run(["check", ...w, ...files]);
      const { search, ...rest } = JSON.parse(r.stdout) as { search?: { brokers?: string; ports?: { port: string; searched_by: string; layers: string[] }[] } };
      const native = w[1] === "native";
      const layer = native && c === "broker", of = (x: object) => { const { result, kind, property, steps } = x as Record<string, unknown>; return JSON.stringify([result, kind, property, (steps as unknown[]).length]); };
      line(r.status === plain.status && r.stderr === plain.stderr && (layer ? of(rest) === of(JSON.parse(plain.stdout) as object) : JSON.stringify(rest, null, 2) + "\n" === plain.stdout) && !plain.stdout.includes('"search"') && search?.brokers === (native ? "native" : "reference") &&
        JSON.stringify(search?.ports?.map((x) => [x.port, x.searched_by, x.layers.length])) === (native ? (c === "broker" ? '[["jobs","native",1]]' : "[]") : undefined),
        `${c}, ${w.join(" ")}: the output without it${layer ? ", with other counts," : ""} and "search" (${JSON.stringify(search)}), exit ${r.status}`);
    }
  }
  for (const bad of [["--brokers"], ["--brokers", "fast"], ["--brokers="]]) {
    const r = run(["check", service, good, ...bad]);
    line(r.status === 2 && usageError(r.stdout) && (JSON.parse(r.stdout) as { code?: string }).code === "usage.bad_value" && r.stderr.includes("viz: --brokers takes 'native' or 'reference'"), `'${bad.join(" ")}': usage error usage.bad_value, exit 2`);
  }
  const missing = run(["check", service, path.join(tmp, "nope.viz")]);
  const missingJson = JSON.parse(missing.stdout) as { result?: string; code?: string; file?: string; version?: string };
  line(missing.status === 2 && missing.stderr.startsWith("viz: cannot read") && missingJson.result === "file_error" && missingJson.code === "file.unreadable" && missingJson.file === path.join(tmp, "nope.viz") && missingJson.version === pkg.version &&
    `viz: ${(missingJson as { message?: string }).message}\n` === missing.stderr,
    `unreadable file: one-line message, "result": "file_error" on stdout, exit 2 (${missing.stderr.trim()})`);
  const crash = run(["check", service, nested]);
  let crashJson: { result?: string; message?: string } = {};
  try { crashJson = JSON.parse(crash.stdout); } catch { /* checked below */ }
  line(crash.status === 4 && crashJson.result === "internal_error" && typeof crashJson.message === "string" && crash.stderr.startsWith("viz: internal error"),
    `a crash of the checker is not a verdict: exit 4, "result": "internal_error" (${crashJson.message ?? crash.stdout.slice(0, 80)})`);
  // viz run
  const trace = file(`trace-${name}.json`, bad.stdout);
  const replayed = run(["run", "--trace", trace, service, silent]);
  const replayedJson = JSON.parse(replayed.stdout);
  line(replayed.status === 1 && replayedJson.result === "violation" && replayedJson.kind === "deadlock" &&
    JSON.stringify(replayedJson.steps) === JSON.stringify(badJson.steps), "run --trace replays a counterexample: same steps, exit 1");
  const fresh = run(["run", service, good]);
  const freshJson = JSON.parse(fresh.stdout);
  line(fresh.status === 0 && freshJson.result === "stopped" && freshJson.enabled[0]?.type === "env_send",
    `run without a trace stops at the initial state and lists the enabled actions, exit 0 (${freshJson.reason})`);
  const seeded = run(["run", "--seed", "3", "--steps", "10", service, good]);
  const seededJson = JSON.parse(seeded.stdout);
  line(seeded.status === 0 && seededJson.reason === "step limit" && seededJson.steps.length === 11 && run(["run", "--seed=3", "--steps=10", service, good]).stdout === seeded.stdout,
    "run --seed 3 --steps 10: 10 steps, the same on a second run");
  const notJson = run(["run", "--trace", broken, service, good]);
  const notJsonOut = JSON.parse(notJson.stdout) as { result?: string; code?: string; message?: string; version?: string };
  line(notJson.status === 2 && notJsonOut.result === "error" && notJsonOut.code === "trace.invalid" && notJsonOut.version === pkg.version &&
    notJsonOut.message === `'${broken}' is not JSON` && notJson.stderr.startsWith(`viz: ${notJsonOut.message}: `),
    `run with a trace that is not JSON: "result": "error", "code": "trace.invalid" on stdout without the parser's text, which stays on stderr, exit 2 (${notJson.stderr.trim().slice(0, 60)})`);
  const wrong = run(["run", "--trace", file(`wrong-${name}.json`, JSON.stringify([{ step: 1, act: { type: "deliver", port: "cli" } }])), service, good]);
  line(wrong.status === 2 && JSON.parse(wrong.stdout).result === "error", `run with an action that is not enabled: "result": "error", exit 2`);
  const budget = run(["run", "--max-states", "5", service, good]);
  line(budget.status === 0 && JSON.parse(budget.stdout).result === "stopped", "run --max-states 5: a budget of the reads of a state, and this program has none");
  // a read of 12 arguments: a budget of 11 ends the run as inconclusive, one of 12 does not
  const readSvc = file(`read-service-${name}.viz`, "contract Echo {\n  message Ping\n  message Pong\n  protocol { initial Idle  Idle ? Ping -> Waiting  Waiting ! Pong -> Idle }\n  read Twice(n: int[0..11]): int[0..22]\n}\nservice EchoService {\n  provides cli: Echo\n}\n");
  const readComp = file(`read-${name}.viz`, "component E for EchoService {\n  read Twice(n) = n + n\n  on cli?Ping { send cli!Pong }\n}\n");
  const [under, enough] = ["11", "12"].map((n) => run(["run", "--max-states", n, readSvc, readComp]));
  const underJ = JSON.parse(under.stdout) as { result?: string; code?: string; max_states?: number };
  line(under.status === 3 && underJ.result === "inconclusive" && underJ.code === "limit.read_arguments" && underJ.max_states === 11 && enough.status === 0 && JSON.parse(enough.stdout).result === "stopped",
    `run --max-states 11 with a read of 12 arguments: inconclusive, exit 3 (${underJ.code}); with 12 the run goes on, exit ${enough.status}`);
  for (const bad of [["--seed"], ["--seed", "-1"], ["--steps", "5"], ["--trace"], ["--max-states", "0"]]) {
    const r = run(["run", service, good, ...bad]);
    line(r.status === 2 && usageError(r.stdout) && r.stderr.includes("Usage: viz check"), `run '${bad.join(" ")}': usage error, exit 2`);
  }
  // viz gen
  const gen = run(["gen", service, good]);
  line(gen.status === 0 && gen.stdout.startsWith("// Generated by viz gen") && gen.stdout.includes('from "vizlang/runtime"') && gen.stdout.includes('"cli?Ping": (v, a, x) => {'),
    "gen prints a TypeScript module that imports vizlang/runtime, one function per handler, exit 0");
  const genOut = path.join(tmp, `gen-${name}.ts`);
  const genFile = run(["gen", "--out", genOut, "--runtime", "./rt.js", service, good]);
  line(genFile.status === 0 && genFile.stdout === "" && fs.readFileSync(genOut, "utf8").includes('from "./rt.js"'), "gen --out FILE --runtime MODULE writes the file and imports the runtime from MODULE");
  const genErr = run(["gen", service, broken]);
  line(genErr.status === 2 && JSON.parse(genErr.stdout).result === "error", "gen with a syntax error: the error result, exit 2");
  const genAgain = run(["gen", service, good]);
  line(genAgain.stdout === gen.stdout, "gen prints the same module, byte for byte, on a second run");
  for (const bad of [["--out"], ["--runtime"], ["--frob"]]) {
    const r = run(["gen", service, good, ...bad]);
    line(r.status === 2 && r.stderr.includes("Usage: viz check"), `gen '${bad.join(" ")}': usage error, exit 2`);
  }
  // viz openapi
  const described = run(["openapi", service, good]), api = JSON.parse(described.stdout) as { openapi?: string; "x-viz-adapter"?: { name?: string }; paths?: object };
  line(described.status === 0 && api.openapi === "3.1.0" && api["x-viz-adapter"]?.name === "serveHttp" && JSON.stringify(Object.keys(api.paths ?? {})) === '["/v0/{entity}/cli/Ping","/v0/{entity}/cli"]', "openapi prints the description of the service, exit 0, with the path of a message and of a unit");
  line(run(["openapi", service, good]).stdout === described.stdout, "openapi prints the same description, byte for byte, on a second run");
  const apiOut = path.join(tmp, `openapi-${name}.json`), apiFile = run(["openapi", "--adapter=serveDurable", "--out", apiOut, service, good]);
  line(apiFile.status === 0 && apiFile.stdout === "" && Object.keys((JSON.parse(fs.readFileSync(apiOut, "utf8")) as { paths: object }).paths).includes("/v0/{entity}/cli"), "openapi --adapter serveDurable --out FILE writes the file, with the path of a unit");
  const apiJson = JSON.parse(run(["openapi", "--json", service, good]).stdout) as { result?: string; code?: string; adapter?: string; document?: string; version?: string };
  line(apiJson.result === "described" && apiJson.code === "gen.described" && apiJson.adapter === "serveHttp" && apiJson.document === described.stdout && apiJson.version === pkg.version, "openapi --json: the description in an object, the same one as without it");
  line(run(["openapi", "--text", service, good]).stdout.startsWith("described"), "openapi --text: a line, not the description");
  const apiErr = run(["openapi", service, broken]);
  line(apiErr.status === 2 && JSON.parse(apiErr.stdout).result === "error", "openapi with a syntax error: the error result, exit 2");
  for (const bad of [["--out"], ["--adapter"], ["--adapter", "serveOther"], ["--runtime", "x"], ["--json", "--text"]]) {
    const r = run(["openapi", service, good, ...bad]);
    line(r.status === 2 && r.stderr.includes("Usage: viz check"), `openapi '${bad.join(" ")}': usage error, exit 2`);
  }
  // the output is written entry by entry, with the bytes of JSON.stringify: a counterexample can be longer than any string
  {
    const all = (xs: Iterable<string>) => [...xs].join("\n");
    const odd = { result: "violation", kind: "property", none: undefined, steps: [{ step: 0, "a\nb": "x\n    y", list: [[], {}, [1, null]], u: undefined }, "steps", null, 3, []], after: { steps: [1] }, version: "1" };
    const same = [odd, { ...odd, steps: [] }, { ...odd, steps: undefined }, { result: "proved", states: 3 }, { steps: [{}] }].filter((r) => all(jsonLines(r)) !== JSON.stringify(r, null, 2) || all(pieces(jsonLines(r))) !== JSON.stringify(r, null, 2));
    line(!same.length, `the pieces of a result are those of JSON.stringify${same.length ? `: ${JSON.stringify(same)}` : ""}`);
    const long = { result: "violation", kind: "property", steps: Array.from({ length: 600 }, (_, i) => ({ step: i, action: "x".repeat(1_000_000) })), version: "1" };
    for (const [what, lines] of [["JSON", () => jsonLines(long)], ["text", () => textLines(long)]] as const) {
      let size = 0, most = 0;
      for (const p of pieces(lines())) { size += p.length + 1; most = Math.max(most, p.length); }
      let whole = "";
      try { whole = what === "JSON" ? JSON.stringify(long, null, 2) : renderText(long); } catch (e) { whole = (e as Error).message; }
      line(size > 600_000_000 && most < 3_000_000 && whole === "Invalid string length", `600 million characters as ${what}: ${size}, at most ${most} in a piece; as one string: ${whole.slice(0, 40)}`);
    }
  }
  // and the command itself: with a longest string of 1.5 million characters in place of the platform's, a counterexample of more
  // is printed whole. The limit is on what `join` and `JSON.stringify` give and on each string printed, whatever built it
  // (a string built in another way and not printed is not seen)
  {
    const limit = `--import=data:text/javascript,${encodeURIComponent(`const cap = (f) => function (...a) { const s = f.apply(this, a); if (typeof s === "string" && s.length > 1.5e6) throw new RangeError("Invalid string length"); return s; };
Array.prototype.join = cap(Array.prototype.join); JSON.stringify = cap(JSON.stringify);
const same = cap((x) => x), log = console.log, write = process.stdout.write;
console.log = (...a) => log(...a.map((x) => same(x))); process.stdout.write = function (x, ...a) { return write.call(this, same(x), ...a); };`)}`;
    const svc = file("long-service.viz", "contract C {\n  message Open\n  message Bad\n  protocol { initial I  I ? Open -> W  W ! Bad -> D }\n}\nservice S {\n  provides cli: C\n  time { timer lag 0ms }\n  property no: never cli!Bad\n}\n");
    const comp = file("long.viz", `component K for S {\n  var m: map int[0..99] -> { n: int[0..1] } max 100\n  timer hb\n  timer end\n  on cli?Open { ${Array.from({ length: 100 }, (_, i) => `m[${i}] = { n: 1 }`).join("  ")}  start hb after 1ms  start end after 700ms }\n  on hb { start hb after 1ms }\n  on end { cancel hb  send cli!Bad }\n}\n`);
    const cut = (r: { status: number | null; stdout: string }) => `exit ${r.status}, ${r.stdout.length} characters${r.status === 1 ? "" : `: ${r.stdout.slice(0, 200)}`}`;
    const cliOf = name === "src" ? [tsx, path.join(pkgDir, "src", "cli.ts")] : [dist];
    const long = (cli: string[], text: string[]) => spawnSync(process.execPath, [...cli, "check", ...text, svc, comp], { encoding: "utf8", maxBuffer: 1e9, env: { ...process.env, NODE_OPTIONS: limit } });
    for (const text of [[], ["--text"]]) {
      const r = long(cliOf, text);
      line(r.status === 1 && r.stdout.length > 1_500_000 && (text.length ? r.stdout.startsWith("violation: ") : JSON.parse(r.stdout).steps.length > 1400), `a counterexample longer than any string${text.length ? ", --text" : ""}: ${cut(r)}`);
    }
    if (name === "src") {
      const root = path.join(tmp, "one-string"), from = "for (const piece of pieces(textMode ? textLines(o) : jsonLines(o))) print(`${piece}\\n`);";
      fs.cpSync(path.join(pkgDir, "src"), path.join(root, "src"), { recursive: true });
      fs.copyFileSync(path.join(pkgDir, "package.json"), path.join(root, "package.json"));
      const cli = path.join(root, "src", "cli.ts"), code = fs.readFileSync(cli, "utf8");
      if (code.split(from).length !== 2) throw new Error(`mutation one-string: the text to replace occurs ${code.split(from).length - 1} times in cli.ts`);
      for (const [what, to] of [["", "console.log(textMode ? textLines(o).join(\"\\n\") : JSON.stringify(o, null, 2));"], [", built piece by piece", `let all = "";\n  ${from.replace("print(`${piece}\\n`);", "all += piece + \"\\n\";")}\n  console.log(all);`]]) {
        fs.writeFileSync(cli, code.replace(from, () => to));
        const r = long([tsx, cli], []);
        line(r.status === 4 && r.stdout.includes("Invalid string length"), `mutation 'the result is printed as one string${what}': ${cut(r)}`);
      }
    }
  }
  // item 10: the version on every output, --text, viz gen --json and --text, an unwritable file
  const proved = JSON.parse(run(["check", service, good]).stdout) as { result: string; version?: string };
  line(proved.result === "proved" && proved.version === pkg.version, `every output has "version" (${proved.version})`);
  const asText = run(["check", "--text", service, silent]);
  line(asText.status === 1 && asText.stdout.startsWith("violation: ") && asText.stdout.includes(`(viz ${pkg.version})`), "check --text: the result as text, the same exit code");
  const genJson = run(["gen", "--json", service, good]);
  const genJ = JSON.parse(genJson.stdout) as { result?: string; code?: string; module?: string; version?: string };
  line(genJson.status === 0 && genJ.result === "generated" && genJ.code === "gen.generated" && genJ.module === run(["gen", service, good]).stdout && genJ.version === pkg.version,
    "gen --json: the module in an object, the same module as without it");
  line(run(["gen", "--text", service, good]).stdout.startsWith("generated"), "gen --text: a line, not the module");
  const both = run(["gen", "--json", "--text", service, good]);
  line(both.status === 2 && usageError(both.stdout), "gen --json --text: a usage error");
  // --text holds wherever it is among the options, also for an error about an earlier one; a value is not a flag
  for (const args of [["check", "--frobnicate", "--text", service, good], ["check", "--text", "--frobnicate", service, good]]) {
    const r = run(args);
    line(r.status === 2 && r.stdout.startsWith("usage error [usage."), `${args.slice(0, 3).join(" ")}: the usage error as text, whatever the order`);
  }
  // `--steps --text`: '--text' is the value of --steps, not the flag, so the error stays JSON
  const valueNotFlag = run(["run", "--seed", "1", "--steps", "--text", service, good]);
  line(valueNotFlag.status === 2 && usageError(valueNotFlag.stdout), "run --steps --text: '--text' is the value of --steps, the error is JSON");
  line(run(["gen", "--frob", "--json", "--text", service, good]).stdout.trimStart().startsWith("{"), "gen --frob --json --text: JSON, the two modes exclude each other");
  // no command, or --help with arguments: usage.arguments; a word that is no command: usage.unknown_command
  const bare = JSON.parse(run([]).stdout) as { code?: string };
  const helpMore = JSON.parse(run(["--help", "x"]).stdout) as { code?: string };
  const frob = JSON.parse(run(["frobnicate"]).stdout) as { code?: string; values?: { command?: string } };
  line(bare.code === "usage.arguments" && helpMore.code === "usage.arguments" && frob.code === "usage.unknown_command" && frob.values?.command === "frobnicate",
    `viz, viz --help x, viz frobnicate: ${bare.code}, ${helpMore.code}, ${frob.code}`);
  const ctlCmd = run(["x\u001b[2Jy"]);
  line(ctlCmd.status === 2 && !ctlCmd.stderr.includes("\u001b") && ctlCmd.stderr.includes("\\u001b"), "an unknown command with a control character: escaped on stderr");
  // --text: --timing's ms and the external call bound are in the text; a control character never reaches the terminal
  const timedText = run(["check", "--timing", "--text", service, good]).stdout;
  line(/\n  \d+(\.\d+)? ms\n/.test(timedText), "check --timing --text prints the time");
  const extSvc = file("ext-service.viz", `contract Echo {\n  message Ping\n  message Pong\n  queue 1\n  protocol { initial Idle  Idle ? Ping -> Waiting  Waiting ! Pong -> Idle }\n}\nservice EchoService {\n  provides cli: Echo\n  external ok(x: int[0..1]): bool\n}\n`);
  const extComp = file("ext.viz", "component E for EchoService {\n  on cli?Ping { if ok(1) { } send cli!Pong }\n}\n");
  line(run(["check", "--text", extSvc, extComp]).stdout.includes("at most 1 external calls in one run of cli?Ping"), "check --text prints the external call bound");
  const ctl = file("ctl.viz", "component E for EchoService {\n  on cli?Ping { send cli!Pong \u001b[31m }\n}\n");
  const ctlOut = run(["check", "--text", service, ctl]).stdout;
  line(!ctlOut.includes("\u001b") && ctlOut.includes("\\u001b"), `check --text escapes a control character of the file (${ctlOut.split("\n")[0].slice(0, 70)})`);
  const unwritable = run(["gen", "--out", path.join(tmp, "no-such-dir", "x.ts"), service, good]);
  const unw = JSON.parse(unwritable.stdout || "{}") as { result?: string; code?: string };
  line(unwritable.status === 2 && unwritable.stderr.startsWith("viz: cannot write") && unw.result === "file_error" && unw.code === "file.unwritable" &&
    (unw as { version?: string }).version === pkg.version && `viz: ${(unw as { message?: string }).message}\n` === unwritable.stderr && (unw as { file?: string }).file === path.join(tmp, "no-such-dir", "x.ts"),
    `unwritable --out: "result": "file_error", exit 2 (${unwritable.stderr.trim().slice(0, 40)})`);
  // an output that is lost: exit 2, never the code of a verdict that nobody could read, and one line on stderr
  const own = viz.find(([n]) => n === name)![1];
  // (with threads, Node pipes the stdout of each into the one of the process, and takes the silence of console.log away)
  const threads = ["check", "--workers", "2", ...["service.viz", "component.viz"].map((f) => path.join(cases, "faults", f))];
  const commands: [string, string[]][] = [["check, proved", ["check", service, good]], ["check --workers 2, proved", threads], ["check, a violation", ["check", service, silent]], ["check --text", ["check", "--text", service, good]],
    ["run --seed", ["run", "--seed", "1", service, good]], ["gen", ["gen", service, good]], ["gen --json", ["gen", "--json", service, good]], ["openapi", ["openapi", service, good]],
    ["openapi --text", ["openapi", "--text", service, good]], ["--help", ["--help"]], ["--version", ["--version"]]];
  const told = /^exit 2, stderr 1 line: viz: cannot write the output: [A-Z]+$/;
  for (const how of ["closed", "file"] as const) for (const [what, args] of commands) {
    const got = await lost(own, args, how);
    line(told.test(got), `${what}, ${how === "closed" ? "a reader that closes at once" : "a file that takes no write"}: ${got}`);
  }
  for (const [what, args] of [["check --workers 2, proved", threads], ["gen", ["gen", service, good]], ["--help", ["--help"]]] as const) {
    const got = await lost(own, [...args], "both");
    line(got === "exit 2, stderr empty", `${what}, a reader of stdout and stderr that closes at once: ${got}`);
  }
  // stdout is a file: one that has room for only a part, and one that takes each write in parts and has room for all
  for (const [what, args] of commands) {
    const all = run(args);
    if (all.stdout.length <= 100) continue; // --version, and what --text gives for a file: all of it fits
    const r = intoFile(own, args, 100, 1e9);
    line(r.status === 2 && r.text === all.stdout.slice(0, 100) && r.stderr === "viz: cannot write the output: ENOSPC\n", `${what}, a file with room for 100 of ${all.stdout.length} bytes: exit ${r.status}, ${r.text.length} written, stderr ${JSON.stringify(r.stderr.slice(0, 60))}`);
    const q = intoFile(own, args, Infinity, 70);
    line(q.status === all.status && q.text === all.stdout && q.stderr === all.stderr, `${what}, a file that takes 70 bytes of a write: exit ${q.status}, ${q.text.length} of ${all.stdout.length} written`);
  }
  // stdout closed from the start arrives as the null device (Node opens it there, or the shell): nothing tells it from `> /dev/null`
  const shut = spawnSync("sh", ["-c", '"$0" "$@" >&-', process.execPath, ...own, "check", service, silent], { encoding: "utf8" });
  if (shut.error) console.log(`  note: no 'sh' here (${(shut.error as NodeJS.ErrnoException).code}): stdout closed from the start is not tested`);
  else line(shut.status === 1 && shut.stdout === "" && shut.stderr === "", `stdout closed from the start: the exit code of the result, ${shut.status}, and stderr ${JSON.stringify(shut.stderr.slice(0, 60))}`);
  // (more than one piece of `pieces`: a reader on Windows may get the whole of one write at once, and then nothing is cut)
  const long = ["run", "--seed", "1", "--steps", "4000", service, good], middle = await lost(own, long, "middle");
  const whole = spawnSync(process.execPath, [...own, ...long], { encoding: "utf8", maxBuffer: 1e9 });
  line(whole.status === 0 && whole.stdout.length > 1_200_000 && told.test(middle), `a reader that closes in the middle of ${whole.stdout.length} characters: ${middle}`);
  outputs[name] = [ok.stdout, bad.stdout, err.stdout, small.stdout, replayed.stdout, fresh.stdout, seeded.stdout, gen.stdout];
}
if (outputs.dist) line(JSON.stringify(outputs.src) === JSON.stringify(outputs.dist), "the build and the sources print the same results, byte for byte");
fs.rmSync(tmp, { recursive: true, force: true });

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
