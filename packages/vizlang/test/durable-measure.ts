// The heap and the time of a durable step with a large message, on the reference store and on the engine (a real directory). Not
// a test: the numbers are reported, not promised.
//   tsx test/durable-measure.ts [--sizes 1,5,20] [--repeats 7] [--store memory|engine] [--json FILE]
// Each number is of a process of its own, which first runs steps with a message of 64 KB (the code is compiled then). `heap` is
// what a phase allocated in the heap of V8 (the growth, and what each collection in the phase took away, by V8's own trace),
// without the buffers outside it; `kept` is what is left of both after a collection. The phases:
//   take     a request to `serveDurable`'s runtime with a message of that size: its step, committed and checked, which sends the
//            same message on (`receive` until it returns)
//   settle   from there until the hand-off of that message is answered and settled (with the HTTP request and its answer)
//   read, check, prepare, commit   the store's part, one operation each, on that instance once it is settled: a commit computed
//            from it with the same payload and the same message to send
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const PHASES = ["take", "settle", "read", "check", "prepare", "commit"] as const;
type Row = Record<(typeof PHASES)[number], { ms: number; heap: number; kept: number }>;
/** what a child reports: per phase its time, its span on the child's clock, the growth of the heap and what is left */
type Raw = { spans: Record<(typeof PHASES)[number], { from: number; to: number; grown: number; kept: number }>; first: number };

if (args[0] === "--child") await child(args[1] as "memory" | "engine", Number(args[2]), args[3]!);
else parent();

function parent(): void {
  const sizes = (opt("--sizes") ?? "1,5,20").split(",").map(Number), repeats = Number(opt("--repeats") ?? 7), stores = opt("--store") ? [opt("--store")!] : ["memory", "engine"];
  if (!sizes.every((s) => s > 0) || !Number.isSafeInteger(repeats) || repeats < 1 || !stores.every((s) => s === "memory" || s === "engine")) throw new Error("durable-measure: --sizes takes megabytes, --repeats a whole number above 0, --store memory or engine");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const out: { store: string; size: number; rows: Row[] }[] = [];
  const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };
  const cell = (xs: number[]) => `${med(xs).toFixed(0)} (${Math.min(...xs).toFixed(0)} to ${Math.max(...xs).toFixed(0)})`;
  for (const store of stores) for (const size of sizes) {
    const rows: Row[] = [];
    for (let i = 0; i < repeats; i++) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-durable-measure-"));
      try {
        const r = spawnSync(process.execPath, ["--expose-gc", "--trace-gc", "--max-old-space-size=12000", "--import", "tsx", fileURLToPath(import.meta.url), "--child", store, String(size), dir], { cwd: root, encoding: "utf8", maxBuffer: 1e8 });
        const line = r.stdout?.split("\n").find((l) => l.startsWith("ROW "));
        if (r.status !== 0 || !line) throw new Error(`durable-measure: a run ended with ${r.status}: ${r.stdout}${r.stderr}`);
        rows.push(rowOf(JSON.parse(line.slice(4)) as Raw, r.stdout));
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
    out.push({ store, size, rows });
    console.log(`${store}, ${size} MB, ${repeats} runs: the median (the least to the most)`);
    for (const p of PHASES) console.log(`  ${p.padEnd(8)} ${cell(rows.map((r) => r[p].ms))} ms, heap ${cell(rows.map((r) => r[p].heap))} MB, kept ${cell(rows.map((r) => r[p].kept))} MB`);
  }
  const file = opt("--json");
  if (file) fs.writeFileSync(file, JSON.stringify(out));
}

function rowOf(raw: Raw, out: string): Row {
  // (V8 counts its milliseconds from another start than `performance.now`: the first collection the child asked for is in both)
  // (and the thread of tsx has a heap of its own: the lines of the heap in which a collection was asked for)
  const lines = out.split("\n").filter((l) => / ms: .* -> /.test(l)), heap = lines.find((l) => l.includes("testing"))!.split("]")[0]!;
  const all = [...lines.filter((l) => l.includes(heap)).join("\n").matchAll(/(\d+) ms: [^\n]*? ([\d.]+) \([\d.]+\) -> ([\d.]+) \([\d.]+\) MB([^\n]*)/g)].map((m) => ({ at: Number(m[1]), took: Number(m[2]) - Number(m[3]), asked: m[4]!.includes("testing") }));
  const shift = all.find((c) => c.asked)!.at - raw.first;
  return Object.fromEntries(PHASES.map((p) => {
    const s = raw.spans[p], mine = all.filter((c) => !c.asked && c.at - shift >= s.from - 5 && c.at - shift <= s.to + 5);
    return [p, { ms: s.to - s.from, heap: s.grown + mine.reduce((n, c) => n + c.took, 0), kept: s.kept }];
  })) as Row;
}

async function child(kind: "memory" | "engine", size: number, dir: string): Promise<void> {
  const [{ serveDurable }, S, E, X] = await Promise.all([import("../src/runtime/http-store.js"), import("../src/runtime/store/index.js"), import("../src/runtime/store/engine/index.js"), import("../../../test/conformance/harness.js")]);
  const B = "contract B { message Out(a: K) protocol { initial I  I ? Out -> I } }\n";
  const sg = await X.loadGenerated(X.load(`type K = opaque\ncontract C { message V(a: K) protocol { initial I  I ? V -> I } }\n${B}service S { provides u: C requires b: B }`,
    "component X for S { on u?V(a) { send b!Out(a) } }"), path.join(dir, "gen"), "measure");
  // (the peer answers once the settlement is measured: before, it would come within the collection after the take)
  let answer: (() => void)[] | null = [];
  const peer = http.createServer((q, r) => { q.resume(); q.on("end", () => { const send = () => { r.writeHead(200, { "content-type": "application/json" }).end("{}"); }; if (answer) answer.push(send); else send(); }); });
  peer.keepAliveTimeout = 120_000; // (a take that holds this process for longer than the default 5 s would find its connection closed)
  await new Promise<void>((r) => peer.listen(0, "127.0.0.1", r));
  const real = path.join(dir, "store");
  fs.mkdirSync(real);
  let owner: InstanceType<typeof E.Engine> | undefined;
  const store: import("../src/runtime/store/index.js").Store = kind === "memory" ? new S.MemoryStore() : (owner = new E.Engine(new E.RealFS(real), { nonce: "m" }));
  const none = () => {};
  const srv = await serveDurable(sg, { store, generation: 1, peerAuth: "none", onBreach: none, onViolation: none, onNotice: none, onLost: none, onUnknown: none, timeout: 60_000, onStoreBreach: (x: string) => { throw new Error(`a store breach of ${x}`); },
    peers: { b: `http://127.0.0.1:${(peer.address() as { port: number }).port}` } } as never);
  // (the commits are counted at the store: a read of the instance while it waits would be measured with it)
  const commits = new Map<string, number>(), commit = store.commit.bind(store);
  store.commit = (x, ...o) => { const r = commit(x, ...o); if (r === "ok") commits.set(x, (commits.get(x) ?? 0) + 1); return r; };
  const gc = (globalThis as unknown as { gc: () => void }).gc, mem = () => process.memoryUsage(), use = () => { const m = mem(); return (m.heapUsed + m.external) / 1e6; };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const spans = {} as Raw["spans"];
  let warm = true; // (the steps before the measured one: nothing is collected or written down)
  const phase = async <T>(p: (typeof PHASES)[number], f: () => T | Promise<T>): Promise<T> => {
    if (warm) return await f();
    gc(); await wait(20); gc(); await wait(20); // (the waits keep the collections asked for out of the span)
    const at = use(), heap = mem().heapUsed, from = performance.now(), r0 = f(), r = r0 instanceof Promise ? await r0 : r0, to = performance.now(), grown = (mem().heapUsed - heap) / 1e6;
    await wait(20); gc(); await wait(5); gc();
    spans[p] = { from, to, grown, kept: use() - at };
    return r;
  };
  const run = async (x: string, mb: number) => {
    const message = "#" + "a".repeat(Math.round(mb * 1e6)), g = 1;
    await phase("take", () => { srv.runtime.receive(x, "u", "V", [message], { id: "1" } as never); });
    await phase("settle", async () => { const t = Date.now(), held = answer; answer = null; for (const send of held ?? []) send(); while ((commits.get(x) ?? 0) < 2) { if (Date.now() - t > 60_000) throw new Error("the hand-off was not settled"); await wait(1); } });
    if (store.outbox(x).some((e) => e.status === "unsettled")) throw new Error("the hand-off was not settled");
    answer = [];
    const D = await phase("read", () => store.read(x));
    const res = await phase("check", () => S.check(D, { g }));
    if (res.verdict !== "pass") throw new Error(`the check answers ${JSON.stringify(res).slice(0, 300)}`);
    const T = await phase("prepare", () => S.prepare({ read: D, c: S.commitId("measure", ++n), g, payload: D.state!.payload, step: "deliver", input: null, response: null, trace: null,
      outbox: [{ queue: { port: "b" }, message: JSON.stringify({ port: "b", message: "Out", args: [message] }) }], index: new Set(), acked: new Set(), firstOfRun: false }));
    if (await phase("commit", () => store.commit(x, D.state!.v, g, T)) !== "ok") throw new Error("the commit is refused");
  };
  let n = 0;
  for (let i = 0; i < 30; i++) await run(`w${i}`, 0.064);
  warm = false;
  gc();
  const first = performance.now();
  await run("x", size);
  console.log(`\nROW ${JSON.stringify({ spans, first })}`);
  owner?.close();
  process.exit(0);
}
