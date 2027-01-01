// Gate G4 of item 4 (docs/design/item4-proof.md, section 9): nothing depends on the host's time zone. The same runs
// under TZ=UTC, TZ=Pacific/Kiritimati (+14:00) and TZ=America/St_Johns (a half-hour offset with daylight saving) must
// print the same, byte for byte.
//   npx tsx test/tz-host.ts          the corpus (each program's verdict and its generated module), the tables that the
//                                    reader computes, the tests of dates and of the tz data, and the mutations
//   npx tsx test/tz-host.ts --all [--only TEXT] [--jobs N] [--keep DIR]
//                                    every command of `npm test`, and the examples, replay and conformance tests too
//                                    (needs the build); --only keeps the commands that hold TEXT, --keep writes every
//                                    output to DIR. What two runs under one zone print differently may differ: a
//                                    measured duration (printed with "~" before it, `MEASURED`), the random part of an id
//                                    of the runtime, the random name of a temporary directory, and what the durable
//                                    runtime's test prints of its random stores (`masked` below lists them). A line
//                                    that differs in nothing else is counted and reported; any other difference fails.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as TzT from "../src/lang/tz.js";
import { tzif } from "./tz/tzif.js";
import { checkNames } from "./names.js";

const self = fileURLToPath(import.meta.url), pkgDir = path.resolve(path.dirname(self), ".."), root = path.resolve(pkgDir, "../..");
const tsx = path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), lang = path.join(pkgDir, "src", "lang");
const HOSTS = ["UTC", "Pacific/Kiritimati", "America/St_Johns"];
/** A duration a test measured, or a list of them, which the test prints with "~" before it. Any other number of ms or s is
 *  a result (a deadline, an instant of the run), which must be the same under every host's zone. */
const MEASURED = /~(?:\d+(?:\.\d+)?|\[[-\d.,]*\])(?= m?s\b)/g;
const args = process.argv.slice(2);

/** The offsets of the host's zone in January and July: the three hosts must differ, or the gate tests nothing */
const hostOffsets = () => [0, 6].map((m) => new Date(2027, m, 1).getTimezoneOffset()).join(" ");

if (args[0] === "--child-host") console.log(hostOffsets());
else if (args[0] === "--child-tables") {
  // the tables of the zones of test/tz.ts's shapes, from the reader in the directory given
  const tz = await import(pathToFileURL(path.join(args[1], "tz.ts")).href) as typeof TzT;
  for (const [version, footer] of [["2", "CET-1CEST,M3.5.0,M10.5.0/3"], ["2", "AAA3BBB,J60/0,300/2:30:15"], ["3", "<-02>2<-01>,M3.5.0/-1,M10.5.0/50"], ["2", "NST3:30NDT,M3.2.0,M11.1.0"]]) {
    const rule = tz.readRule(footer, version === "3");
    const o = rule.k === "yearly" ? rule.changes[1].to : rule.o;
    // a zone whose last explicit transition is the start of a winter
    const bytes = tzif({ version, types: [561, o / 1000], trans: [["1999-12-01T00:00", 1]], footer });
    const t = tz.zoneTable(tz.readTzif(bytes), Date.UTC(2100, 0, 1));
    console.log(footer, JSON.stringify([t.u, t.o, t.until]));
  }
} else if (args[0] === "--child-zones") {
  // programs with named zones, by the checker whose src/ is given: the starts of runs and a counterexample
  const { check, runComponent } = await import(pathToFileURL(path.join(args[1], "check", "oracle.ts")).href) as typeof import("../src/check/oracle.js");
  const { tzRelease } = await import(pathToFileURL(path.join(args[1], "lang", "zones.ts")).href) as typeof import("../src/lang/zones.js");
  for (const [zone, from, to] of [["Europe/Paris", "2027-03-28T00:00", "2027-03-28T05:00"], ["America/St_Johns", "2027-11-07T00:00", "2027-11-07T03:00"], ["Pacific/Kiritimati", "1994-12-30T22:00", "1995-01-01T02:00"]]) {
    const s = `type D = date 1h in @${from} .. @${to} zone ${zone}\ncontract C { message Go  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } }\nservice S {\n  tz ${tzRelease()}\n  provides cli: C\n  time { timer lag 0ms }\n  property p: after cli?Go respond cli!Ok within 59min\n}\n`;
    const c = `component X for S {\n  timer T\n  var d: D\n  on cli?Go { d = now(D)  start T after 1h }\n  on T { send cli!Ok }\n}\n`;
    // (a start written wrong is one that the checker's own replay may refuse: said here, so that the comparison sees it)
    const checked = () => { try { return JSON.stringify(check(s, c)); } catch (e) { return `refused: ${(e as Error).message}`; } };
    console.log(JSON.stringify(runComponent(s, c, { trace: [{ act: { type: "advance", ms: 5_400_000 } }] as never })), checked());
  }
} else if (args[0] === "--child-corpus") {
  const { check } = await import("../src/check/oracle.js"), { generateTs } = await import("../src/gen/ts.js"), { corpusPrograms } = await import("./po17-programs.js");
  let n = 0;
  for (const p of corpusPrograms()) {
    n++;
    console.log(p.name, JSON.stringify(check(p.svc, p.comp)));
    let code: string;
    try { code = generateTs(p.service, p.component, { runtime: "vizlang/runtime", sources: { service: p.svc, component: p.comp } }); } catch (e) { code = `refused: ${(e as Error).message}`; }
    console.log(code);
  }
  console.log(`${n} programs`);
} else await main();

/** A line without what differs from run to run under one zone. The durable runtime's test (`durable`) prints more of it:
 *  its random store ids and what is hashed or signed over them, the ports it listens on, and the HTTP date of an answer
 *  (still in GMT). */
function masked(l: string, durable: boolean): string {
  l = l.replace(MEASURED, "~#").replace(/\b[0-9a-f]{8}-[0-9a-f]{3}(?=:)/g, "#").replace(/(\bviz-[a-z0-9-]+-)[A-Za-z0-9]{6}(?=[\\/])/g, "$1#");
  return !durable ? l : l.replace(/\b[0-9a-f]{32}\b/g, "#").replace(/(-> )[0-9a-f]{10}\b/g, "$1#").replace(/("hash":")[0-9a-f]{64}"/g, '$1#"')
    .replace(/("viz-signature":")[^"]+"/g, '$1#"').replace(/("date":")\w{3}, \d\d \w{3} \d{4} \d\d:\d\d:\d\d GMT"/g, '$1# GMT"').replace(/(127\.0\.0\.1:)\d+/g, "$1#");
}
interface Out { code: number; out: string }
function under(zone: string, argv: string[], cwd: string): Promise<Out> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [tsx, ...argv], { cwd, env: { ...process.env, TZ: zone }, stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.stderr.on("data", (d: Buffer) => chunks.push(d));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code: code ?? 1, out: Buffer.concat(chunks).toString("utf8") }));
  });
}

async function main(): Promise<void> {
  const all = args.includes("--all"), k = args.indexOf("--only"), only = k >= 0 ? args[k + 1] : "", j = args.indexOf("--jobs"), jobs = j >= 0 ? Number(args[j + 1]) : 3;
  const kd = args.indexOf("--keep"), keep = kd >= 0 ? path.resolve(args[kd + 1]) : "";
  if (keep) fs.mkdirSync(keep, { recursive: true });
  if (!Number.isInteger(jobs) || jobs < 1) throw new Error("--jobs takes a whole number above 0");
  let failures = 0, passes = 0;
  const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
  // at most `jobs` processes at once
  let free = jobs;
  const waiting: (() => void)[] = [];
  const run = async (zone: string, argv: string[], cwd: string): Promise<Out> => {
    if (free > 0) free--; else await new Promise<void>((r) => waiting.push(r));
    try { return await under(zone, argv, cwd); } finally { const next = waiting.shift(); if (next) next(); else free++; }
  };
  const three = (argv: string[], cwd = pkgDir) => Promise.all(HOSTS.map((z) => run(z, argv, cwd)));

  const hosts = (await three([self, "--child-host"])).map((r) => r.out.trim());
  line(new Set(hosts).size === 3, `the three hosts have different offsets (${hosts.join("; ")}, in minutes, January and July)`);

  /** the first line that differs from the first host's, and the number of lines that differ only from run to run */
  const compare = (rs: Out[], perRun: boolean, durable = false): { bad: string; lines: number } => {
    let lines = 0;
    const [a, ...rest] = rs.map((r) => r.out.split("\n"));
    for (const [k, b] of rest.entries()) for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (a[i] === b[i]) continue;
      if (perRun && a[i] !== undefined && b[i] !== undefined && masked(a[i], durable) === masked(b[i], durable)) { lines++; continue; }
      return { bad: `line ${i + 1} under ${HOSTS[k + 1]}: ${(b[i] ?? "none").slice(0, 200)}; under ${HOSTS[0]}: ${(a[i] ?? "none").slice(0, 200)}`, lines };
    }
    return { bad: "", lines };
  };
  // what the comparison forgives is a duration a test measured, and no other number of ms
  const forgives = (a: string, b: string) => [false, true].every((durable) => !compare([{ code: 0, out: a }, { code: 0, out: b }], true, durable).bad);
  const kept = (a: string, b: string) => [false, true].every((durable) => !!compare([{ code: 0, out: a }, { code: 0, out: b }], true, durable).bad);
  line(forgives("  ok   364 days at once: stopped in ~12 ms", "  ok   364 days at once: stopped in ~9 ms") && forgives("every program agrees (~1.2 s)", "every program agrees (~31.0 s)")
    && forgives("(gaps ~[60,121] ms)", "(gaps ~[61] ms)") && kept("the timer fires in 5 ms", "the timer fires in 6 ms") && kept("a deadline (5 ms)", "a deadline (6 ms)")
    && kept("the reply came late, 5 ms", "the reply came late, 7200005 ms")
    && kept("the run starts 0.75 ms after", "the run starts 48000000.75 ms after") && kept("timer 'T' is 5 ms past its deadline", "timer 'T' is 6 ms past its deadline")
    && kept("(the offset 5 ms is outside the window 0..3 ms)", "(the offset 6 ms is outside the window 0..3 ms)"), "a measured duration may differ from run to run, and an instant or a deadline may not");

  const same = async (what: string, argv: string[], cwd = pkgDir, perRun = false, inTurn = false) => {
    const rs: Out[] = inTurn ? [] : await three(argv, cwd);
    if (inTurn) for (const z of HOSTS) rs.push(await run(z, argv, cwd));
    if (keep) for (const [i, r] of rs.entries()) fs.writeFileSync(path.join(keep, `${what.replace(/[^\w.-]+/g, "_")}.${i}.txt`), r.out);
    const { bad, lines } = compare(rs, perRun, inTurn), code = rs.find((r) => r.code !== 0);
    const last = rs[0].out.trimEnd().split("\n").at(-1)?.trim() ?? "";
    line(!bad && !code && rs[0].out !== "", `${what}: ${bad}${bad && code ? "; " : ""}${bad && !code ? "" : (code ? `exit code ${code.code}: ${code.out.slice(-300)}` : `the same (${rs[0].out.length} characters${lines ? `, ${lines} lines that differ from run to run` : ""}; ${last.slice(0, 100)})`)}`);
  };

  if (all) {
    const read = (d: string) => (JSON.parse(fs.readFileSync(path.join(d, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
    const split = (script: string, cwd: string) => script.split("&&").map((c) => c.trim().split(/\s+/)).map((w) => {
      if (w[0] !== "tsx") throw new Error(`a test command that is not 'tsx …': ${w.join(" ")}`);
      return { argv: w.slice(1), cwd };
    });
    const cmds = [...split(read(pkgDir).test, pkgDir), ...["test:examples", "test:replay", "test:conformance"].flatMap((s) => split(read(root)[s], root))]
      .filter((c) => c.argv[0] !== "test/tz-host.ts" && c.argv.join(" ").includes(only));
    if (!cmds.length) throw new Error(`no command holds '${only}'`);
    // a test with workers of its own runs after the others, under one zone at a time, with every job for its workers
    const own = (c: { argv: string[] }) => c.argv[0] === "test/durable-runtime.ts";
    await Promise.all(cmds.filter((c) => !own(c)).map((c) => same(c.argv.join(" "), c.argv, c.cwd, true)));
    for (const c of cmds.filter(own)) await same(c.argv.join(" "), [...c.argv, "--jobs", String(jobs)], c.cwd, true, true);
  }

  await same("the verdicts and the generated modules of the corpus", [self, "--child-corpus"]);
  await same("the tables the reader computes", [self, "--child-tables", lang]);
  if (!all) {
    await same("test/tz.ts", ["test/tz.ts"]);
    await same("test/dates.ts", ["test/dates.ts"]);
    // it prints the time of one check
    await same("test/date-clock.ts", ["test/date-clock.ts"], pkgDir, true);
    // the programs with named zones
    await same("test/zones.ts --hosts", ["test/zones.ts", "--hosts"], pkgDir, true);
  }

  // the reader that reads the host's zone: the tables must differ
  const mutants: [string, string, string, string][] = [
    ["the calendar computed in the host's zone", "dates.ts", "  t.setUTCFullYear(y, m - 1, d);\n  t.setUTCHours(0, 0, 0, 0);", "  t.setFullYear(y, m - 1, d);\n  t.setHours(0, 0, 0, 0);"],
    ["the reader takes an offset from the host's zone", "tz.ts", "offs.push(s * 1000);", "offs.push(i === 0 ? -new Date(0).getTimezoneOffset() * 60_000 : s * 1000);"],
    ["the reader calls Intl", "tz.ts", "offs.push(s * 1000);", 'offs.push(i === 0 ? Intl.DateTimeFormat().resolvedOptions().timeZone.length * 1000 : s * 1000);'],
  ];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-tz-host-"));
  try {
    fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}\n');
    for (const [i, [name, file, from, to]] of mutants.entries()) {
      const dir = path.join(tmp, `m${i}`);
      fs.mkdirSync(dir);
      for (const f of ["dates.ts", "tz.ts", "ordered.ts"]) {
        const text = fs.readFileSync(path.join(lang, f), "utf8");
        if (f === file && text.split(from).length !== 2) throw new Error(`the mutation '${name}': its text is not once in ${f}`);
        const now = f === file ? text.replace(from, () => to) : text;
        checkNames(name, f, text, now);
        fs.writeFileSync(path.join(dir, f), now);
      }
      const rs = await three([self, "--child-tables", dir]), bad = rs.every((r) => r.code === 0) && compare(rs, false).bad;
      line(!!bad, `the mutation '${name}' ${bad ? "fails the gate" : "passes the gate"}`);
    }
    // the start of a run written with the host's offset in it: the copy of the checker must differ, and unchanged it must not
    fs.cpSync(path.join(pkgDir, "tz"), path.join(tmp, "tz"), { recursive: true });
    for (const [name, to] of [["none", "offsetText(o)"], ["the start of a run written with the host's offset", "offsetText(o + 60_000 * new Date(abs).getTimezoneOffset())"]]) {
      const dir = path.join(tmp, `src-${to.length}`), file = path.join(dir, "lang", "dates.ts"), from = '${this.zoned ? offsetText(o) : ""}';
      fs.cpSync(path.join(pkgDir, "src"), dir, { recursive: true });
      const text = fs.readFileSync(file, "utf8");
      if (text.split(from).length !== 2) throw new Error(`the mutation '${name}': its text is not once in dates.ts`);
      const now = text.replace(from, () => `\${this.zoned ? ${to} : ""}`);
      checkNames(name, "dates.ts", text, now);
      fs.writeFileSync(file, now);
      const rs = await three([self, "--child-zones", dir]), ran = rs.every((r) => r.code === 0) && rs[0].out.includes("property") && !rs[0].out.includes("refused: "), bad = compare(rs, false).bad;
      line(ran && !!bad === (name !== "none"), `the mutation '${name}' ${!ran ? `does not run: ${rs[0].out.slice(-300)}` : bad ? "fails the gate" : "passes the gate"}`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }

  console.log(failures ? `${failures} FAILED, ${passes} ok` : `all ${passes} ok`);
  process.exit(failures ? 1 : 0);
}
