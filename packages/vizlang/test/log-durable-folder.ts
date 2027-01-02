// A log of the store in the durable runtime, on VIZ's engine: components that share a folder (src/runtime/store/folder.ts), and a process that is killed.
//   killed    a process that runs the script of log-durable.ts and kills itself (SIGKILL; TerminateProcess on Windows) at one point of the runtime or of the store: another
//             one goes on from the folder. It comes to the same logs, the same states and the same answers as the run that nothing happened to, each commit of both processes
//             is a step of the model (the first one leaves its book beside the folder as it dies), and the trace of both together is well formed
//   anywhere  the same, killed from outside at a random moment, which may be within the write of a file: nobody has its book, so what the folder comes to is compared, and the trace
//   full      the disk is full for a while, as the service goes on: nothing is lost, and everything that waited is done once there is room
//   tsx test/log-durable-folder.ts [section...] [--every N] [--from K] [--rounds N] [--mutations]
// `killed` takes each N-th point (17; 1 for all of them). `--mutations`: what only a folder can show, each found by a run that is stopped and goes on.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as native from "../src/runtime/log/native.js";
import * as reader from "../src/runtime/log/reader.js";
import * as rules from "../src/runtime/log/rules.js";
import * as runtime from "../src/runtime/index.js";
import * as durable from "../src/runtime/durable/index.js";
import * as left from "../src/runtime/left.js";
import * as trace from "../src/runtime/trace.js";
import * as store from "../src/runtime/store/index.js";
import type { Json } from "../src/runtime/store/canonical.js";
import type { Store } from "../src/runtime/store/types.js";
import { SIZES } from "../src/runtime/store/engine/index.js";
import { type OpenComponents, openComponents } from "../src/runtime/store/folder.js";
import { DslComponent } from "../src/check/impl.js";
import { Semantics, type State, entryTimersOf } from "../src/run/step.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { type DurableKit, DurableWorld } from "./log-durable-world.js";
import { type Mutation, eachMutant } from "./mutant.js";
import { ALL, COPY, type Program, SINK, type Setting, type Source, script, sorted } from "./log-reader-world.js";

const KIT: DurableKit = { reader, rules, native, runtime, store, durable, trace, left };
const argOf = (name: string): string | undefined => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
const number = (name: string, or: number): number => Number(argOf(name) ?? or), took = (t0: number): string => `${((performance.now() - t0) / 1000).toFixed(1)} s`;
const J = JSON.stringify;

// ---------------------------------------------------------------- the world on a folder
type Memory = InstanceType<typeof store.MemoryStore>;
/** a store of the folder as the world takes one: what it puts in the place of `commit` and `change` is for its callers, and not for the store itself */
function shared(o: OpenComponents, names: readonly string[]): Memory {
  const of = (s: Store): Memory => Object.fromEntries((["look", "fence", "quarantined", "doubted", "read", "commit", "list", "outbox", "stop", "stops", "stopRecord", "id", "log", "logs", "body", "change", "times", "identity"] as const).map((k) => [k, (s[k] as (...a: never[]) => unknown).bind(s)] as [string, unknown]).concat([["component", s.component]])) as unknown as Memory;
  const views = new Map(names.map((n) => [n, of(o.view(n))]));
  return Object.assign(of(o.view(names[0]!)), { view: (n: string) => views.get(n)! });
}
/** One run on a folder. With `die`, the process ends at that point, and leaves its book */
class FolderWorld extends DurableWorld {
  die: { at: number; book: string } | undefined;
  override point(): void {
    if (this.points === this.die?.at) { fs.writeFileSync(this.die.book, J(this.book())); process.kill(process.pid, "SIGKILL"); for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); }
    super.point();
  }
  /** all that the book knows, between two commits */
  book(): Json {
    return JSON.parse(J({
      now: this.now, n: this.n, points: this.points, commits: this.commits, ever: [...this.ever], given: [...this.given], models: [...this.models].map(([k, m]) => [k, m.s]), acts: [...this.acts], said: [...this.said], refused: [...this.refused],
      order: this.order, told: this.told, notices: this.notices, kinds: [...this.kinds], lines: [...this.its].map(([k, i]) => [k, i.lines]),
    })) as Json;
  }
  goesOn(b: Record<string, never>): void {
    Object.assign(this, { now: Math.max(this.now, b.now), n: b.n, points: b.points, commits: b.commits });
    for (const k of ["ever", "given", "acts", "said", "kinds"] as const) for (const [q, v] of b[k] as [never, never][]) (this[k] as Map<never, never>).set(q, v);
    for (const [q, s] of b.models as [string, State][]) { const { service, component } = this.programs.find((p) => p.name === q.split("|")[0])!, impl = new DslComponent(component, service); this.models.set(q, { sem: new Semantics(service, impl, { ...(component.per ? { per: component.per.type } : {}), timers: component.timers ?? [], entryTimers: entryTimersOf(impl.variables()) }), s }); }
    for (const r of b.refused as string[]) this.refused.add(r);
    for (const k of ["order", "told", "notices"] as const) this[k].push(...b[k] as string[]);
    for (const [k, lines] of b.lines as [string, string[]][]) this.its.set(k, { lines } as never);
  }
  /** of one whose book nobody has: what was there before this run */
  hasNoBook(lines: string[]): void {
    this.blind = true;
    for (const [name, l] of this.ever) for (const e of this.store.log(name)?.pieces[0]!.records.from(0) ?? []) l.push({ at: [...e.at], key: e.key, body: null });
    for (const t of lines) { let l: [string, string]; try { l = JSON.parse(t) as [string, string]; } catch { continue; } const it = this.its.get(l[0]); if (it) it.lines.push(l[1]); else this.its.set(l[0], { lines: [l[1]] } as never); }
  }
  /** (what was refused once is in the row of its key) */
  override answer(name: "pay" | "slow", b: string): boolean {
    const log = this.blind && name === "pay" ? this.store.log("in") : undefined, e = log && [...log.pieces[0]!.records.from(0)].find((r) => (this.store.body("in", r.at) as string[])[1] === b);
    if (e && log.groups.some((g) => { const h = g.rows.get(e.key)?.h; return h?.again !== undefined && h.at[3] === e.at[3]; })) this.refused.add(b);
    return super.answer(name, b);
  }
  override end(): void {
    if (!this.blind) { super.end(); return; }
    const bad = [...this.logs.sound(), ...(this.idle() ? [] : ["a group has not done all"])];
    if (bad.length) throw new Error(bad.join("; "));
    this.traced();
  }
  /** what the folder has: of each log what was appended, key by key, and each instance */
  has(): string {
    const logs = this.store.logs().sort().map((name) => { const by: Record<string, Json[]> = {}; for (const e of this.store.log(name)!.pieces[0]!.records.from(0)) (by[e.key] ??= []).push(this.store.body(name, e.at)!); return [name, Object.entries(by).sort(([a], [b]) => (a < b ? -1 : 1))]; });
    return sorted([logs, this.served.map((s) => [s.name, s.store.list().sort().map((x) => { const { was } = this.read(s, x); return [x, was!.inst.state.v, was!.out.length]; })])]);
  }
}
async function program(s: Source, name: string, reads: Record<string, string>, appends: Record<string, string>, dir: string): Promise<Program> {
  const pair = load(s.service, s.component);
  return { name, source: s, service: pair.service, component: pair.component, generated: await loadGenerated(pair, dir, `p_${pair.component.name}`), reads, appends };
}
const SYSTEMS = ["copy", "all"] as const;
type System = (typeof SYSTEMS)[number];
const system = async (which: System, dir: string): Promise<Program[]> => [
  which === "copy" ? await program(COPY, "copy", { jobs: "in" }, { out: "out", tries: "tries" }, dir) : await program(ALL, "all", { jobs: "in" }, { out: "out" }, dir), await program(SINK, "sink", { jobs: "out" }, {}, dir)];
const opened: OpenComponents[] = [];
async function world(folder: string, programs: Program[], o: Setting = {}, tell?: (t: string) => void, kit = KIT, opens = openComponents): Promise<FolderWorld> {
  const at = await opens(folder, Object.fromEntries(programs.map((p) => [p.name!, p.generated])), { create: true }, undefined, tell);
  opened.push(at);
  if (at.fence() !== "ok") throw new Error("the folder is not given");
  return new FolderWorld(kit, programs, { ...o, on: { store: shared(at, programs.map((p) => p.name!)), g: at.generation } });
}
const closed = (w: FolderWorld): void => { w.stop(); const errors = opened.pop()!.close(); if (errors.length) throw errors[0]; };

// ---------------------------------------------------------------- the process that is killed
const child = process.argv.indexOf("--child");
if (child >= 0) {
  const [which, root, folder, at] = process.argv.slice(child + 1) as [System, string, string, string], w = await world(folder, await system(which, root)), file = `${folder}.lines`;
  if (at === "anywhere") {
    // (its trace goes to a file, a line at a time, since nobody hears from it again)
    w.its.set = function (this: typeof w.its, k, v) { v.lines.push = (l) => { fs.appendFileSync(file, `${J([k, l])}\n`); return Array.prototype.push.call(v.lines, l); }; return Map.prototype.set.call(this, k, v) as never; };
    w.blind = true;
    fs.writeSync(1, "ready\n");
  } else w.die = { at: Number(at), book: `${folder}.book` };
  w.open(); script(w);
  // (a run that came to its end was not killed)
  process.exit(7);
}

let failed = 0;
const ok = (c: boolean, what: string): boolean => { if (!c) { failed++; console.log(`FAIL ${what}`); } return c; };
const asked = process.argv.slice(2).filter((a) => /^[a-z]+$/.test(a)), only = (s: string): boolean => (!asked.length && !process.argv.includes("--mutations")) || asked.includes(s);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "viz-log-folder-")), self = fileURLToPath(import.meta.url);
let folders = 0;
const fresh = (): string => path.join(root, `s${++folders}`);
const attempt = async (what: string, f: () => Promise<void>): Promise<void> => { try { await f(); } catch (e) { ok(false, `${what}: ${(e as Error).stack?.split("\n").slice(0, 4).join("\n") ?? String(e)}`); for (const o of opened.splice(0)) o.close(); } };
try {
  const base = new Map<System, { has: string; points: number; commits: number; ms: number; programs: Program[] }>();
  if (process.argv.includes("--mutations")) {
    const D = "runtime/durable/index.ts", F = "runtime/store/folder.ts";
    const mutations: Mutation[] = [
      { name: "a part names the component as the host does, and not as the store", file: D, from: "of: this.store.component, instance:", to: "of: this.logs.served.component, instance:" },
      { name: "the host's fence is that of the first component", file: F, from: "fence: () => store.fence(run.generation, undefined, store.all())", to: "fence: () => store.fence(run.generation, store.all()[0])" },
    ];
    // (one run to its end, and the next one with other messages)
    const short = async (kit: DurableKit, opens: typeof openComponents): Promise<string | null> => {
      for (const which of SYSTEMS) {
        const programs = await system(which, root), folder = fresh();
        try { let b: Json | undefined; for (const n of [0, 1]) { const w = await world(folder, programs, {}, undefined, kit, opens); if (b) w.goesOn(b as never); w.open(); script(w, n); b = w.book(); closed(w); } } catch (e) { for (const o of opened.splice(0)) o.close(); return `${which}: ${(e as Error).message}`; }
      }
      return null;
    };
    const none = await short(KIT, openComponents);
    ok(none === null, `the short gate without a mutation: ${none}`);
    await eachMutant(mutations, async (m, _c, load) => {
      const of = async <T>(file: string): Promise<T> => await load(file) as T;
      const kit: DurableKit = { reader: await of(`runtime/log/reader.ts`), rules: await of("runtime/log/rules.ts"), native: await of("runtime/log/native.ts"), runtime: await of("runtime/index.ts"), store: await of("runtime/store/index.ts"), durable: await of(D), trace: await of("runtime/trace.ts"), left: await of("runtime/left.ts") };
      const found = await short(kit, (await of<{ openComponents: typeof openComponents }>(F)).openComponents);
      ok(found !== null, `mutation '${m.name}' is not found`);
      if (found) console.log(`mutation '${m.name}': ${found.replace(/\s+/g, " ").slice(0, 220)}`);
    }, false, false);
  }
  if (["killed", "anywhere", "full"].some(only)) for (const which of SYSTEMS) await attempt(`${which}, a run that nothing happens to`, async () => {
    const programs = await system(which, root), w = await world(fresh(), programs), t0 = performance.now();
    w.open(); script(w); base.set(which, { has: w.has(), points: w.points, commits: w.commits, ms: performance.now() - t0, programs }); closed(w);
  });
  if (only("killed")) for (const [which, { has, points, programs }] of base) {
    const t0 = performance.now(), every = number("--every", 17);
    let n = 0;
    for (let k = number("--from", Math.min(which === "copy" ? 3 : 11, every - 1)); k < points && failed < 5; k += every) await attempt(`${which}, killed at ${k}`, async () => {
      const folder = fresh(), p = spawnSync(process.execPath, [...process.execArgv, self, "--child", which, root, folder, String(k)], { encoding: "utf8" });
      if (!ok(fs.existsSync(`${folder}.book`) && p.status !== 7, `${which}: the process was not killed at ${k} of ${points}: ${p.status} ${p.stderr.slice(0, 600)}`)) return;
      const w = await world(folder, programs);
      w.goesOn(JSON.parse(fs.readFileSync(`${folder}.book`, "utf8")) as never);
      w.open(); script(w); n++;
      ok(w.has() === has, `${which}, killed at ${k}: it comes to\n${w.has()}\nand not to\n${has}`);
      closed(w);
    });
    console.log(`killed, ${which}: ${n} of ${points} points, ${took(t0)}`);
  }
  if (only("anywhere")) for (const [which, { has, programs, ms }] of base) {
    const t0 = performance.now(), rounds = number("--rounds", 4);
    let n = 0;
    for (let k = 0; k < rounds && failed < 5; k++) await attempt(`${which}, killed from outside, round ${k}`, async () => {
      const folder = fresh(), p = spawn(process.execPath, [...process.execArgv, self, "--child", which, root, folder, "anywhere"], { stdio: ["ignore", "pipe", "inherit"] });
      const over = new Promise<number | null>((go) => { p.on("close", (c) => { go(c); }); });
      await new Promise<void>((go) => { p.stdout.once("data", () => { go(); }); p.once("close", () => { go(); }); });
      // (the first steps of a process take longer than those of this one, which has made them before)
      await new Promise((go) => setTimeout(go, Math.random() * 3 * ms));
      p.kill("SIGKILL");
      if (await over !== 7) n++;
      const w = await world(folder, programs), file = `${folder}.lines`;
      w.hasNoBook(fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l) : []);
      w.open(); script(w);
      ok(w.has() === has, `${which}, killed from outside, round ${k}: it comes to\n${w.has()}\nand not to\n${has}`);
      closed(w);
    });
    console.log(`anywhere, ${which}: ${rounds} runs, ${n} of them killed before their end, ${took(t0)}`);
  }
  if (only("full")) for (const [which, { has, programs, commits }] of base) {
    const t0 = performance.now(), real = fs.writeSync;
    let n = 0, refused = 0;
    for (let k = 1; k < commits && failed < 5; k += number("--every", 5)) await attempt(`${which}, a full disk from the commit ${k} on`, async () => {
      const heard: string[] = [], folder = fresh(), w = await world(folder, programs, {}, (t) => { heard.push(t); });
      let answers = 0, full = false;
      // (what is smaller than the reserve fits into what the reserve gave, and the store writes nothing else before it has one again)
      (fs as { writeSync: unknown }).writeSync = (fd: number, data: Uint8Array, ...rest: never[]) => {
        if (full && fd > 2 && (data.length >= SIZES.room || fs.readdirSync(folder).some((f) => f.startsWith("ROOM-")))) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" });
        return (real as (...a: unknown[]) => number)(fd, data, ...rest);
      };
      try {
        w.asks = (f) => { if (w.commits === k) full = true; const r = f(); if (r === "full" && ++answers === 6) full = false; return r; };
        w.open(); script(w); n++; refused += answers;
      } finally { (fs as { writeSync: unknown }).writeSync = real; }
      ok(w.has() === has, `${which}, a full disk from the commit ${k} on: it comes to\n${w.has()}\nand not to\n${has}`);
      const told = ["the disk of the store is full", "there is room again"].map((t) => heard.filter((h) => h.includes(t)).length);
      ok(J(told) === "[1,1]" && answers === 6, `${which}, a full disk from the commit ${k} on: ${answers} answers; the host heard ${J(heard)}`);
      closed(w);
    });
    console.log(`full, ${which}: ${n} runs of ${commits} commits, ${refused} of them refused for a time, ${took(t0)}`);
  }
} finally { for (const o of opened.splice(0)) o.close(); fs.rmSync(root, { recursive: true, force: true }); }
console.log(failed ? `${failed} failed` : "log-durable-folder: all passed");
process.exitCode = failed ? 1 : 0;
