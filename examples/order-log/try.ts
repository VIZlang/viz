// Runs the service of service.ts, orders from it, and kills it in the middle, a few times: then it looks into both logs. In the folder of the repository:
//
//   npm install && npm run build
//   npx tsx examples/order-log/try.ts [--kills 3] [--orders 15] [--quiet]
//
// Each customer places one order after the other. An order that got no answer, since the service was gone, is placed again with the same id, for as long as it takes.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)), me = fileURLToPath(import.meta.url), args = process.argv.slice(2);
const option = (name: string, or: string): string => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1]! : or);
const KILLS = Number(option("kills", "3")), ORDERS = Number(option("orders", "15")), CUSTOMERS = ["c1", "c2", "c3"];
const say = (text: string): void => { if (!args.includes("--quiet")) console.log(text); };
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** the process that is killed: the service, and nothing else */
async function service(folder: string, traces: string, client: string, create: boolean): Promise<void> {
  const { start } = await import("./service.js");
  // one time in three the goods are not there, so at any moment some order waits for its turn
  const s = await start({ folder, create, traces, client, inStock: () => Math.random() < 2 / 3 });
  process.send!({ url: s.components.shop!.url });
  process.on("message", () => { void s.close().then(() => { process.exit(0); }); });
}

async function main(): Promise<boolean> {
  const viz = path.join(path.dirname(createRequire(import.meta.url).resolve("vizlang/package.json")), "dist", "cli.js");
  for (const name of ["shop", "parcels"]) {
    const gen = spawnSync(process.execPath, [viz, "gen", path.join(here, name, "service.viz"), path.join(here, name, "component.viz"), "--out", path.join(here, `${name}.ts`)], { encoding: "utf8" });
    if (gen.status !== 0) throw new Error(`viz gen ${name}: ${gen.stderr || gen.stdout}`);
  }
  const dir = option("in", "") || fs.mkdtempSync(path.join(os.tmpdir(), "order-log-")), folder = path.join(dir, "data"), traces = path.join(dir, "traces");
  fs.mkdirSync(traces, { recursive: true });
  // the answers of the shop go to the client, which has a server for them
  const client = http.createServer((q, r) => { q.resume(); q.on("end", () => { r.end("{}"); }); });
  await new Promise<void>((ok) => client.listen(0, "127.0.0.1", ok));

  let process0: ChildProcess, url = "";
  const begin = async (create = false): Promise<void> => {
    process0 = spawn(process.execPath, [...process.execArgv, me, "--service", folder, traces, `http://127.0.0.1:${(client.address() as { port: number }).port}`, ...(create ? ["--create"] : [])], { stdio: ["ignore", "inherit", args.includes("--quiet") ? "ignore" : "inherit", "ipc"] });
    url = await new Promise<string>((ok, no) => { process0.once("message", (m: { url: string }) => { ok(m.url); }); process0.once("exit", () => { no(new Error("the service did not start")); }); });
  };
  const end = async (how: () => void): Promise<void> => { const gone = new Promise((ok) => process0.once("exit", ok)); how(); await gone; };

  let answered = 0, again = 0;
  const order = async (customer: string, goods: string, id: string): Promise<void> => {
    for (;; again++) {
      try {
        const r = await fetch(`${url}/v0/${customer}/cli/Place`, { method: "POST", headers: { "message-id": id, connection: "close" }, body: JSON.stringify({ goods }) });
        if (r.status === 200) { answered++; return; }
      } catch { /* nobody is there, or nobody any more: was the order taken? The same id asks that */ }
      await wait(50);
    }
  };

  await begin(true);
  const customers = CUSTOMERS.map(async (c) => { for (let i = 1; i <= ORDERS; i++) { await order(c, `#${c}'s order ${i}`, `${c}-${i}`); await wait(20 + Math.random() * 60); } });
  for (let k = 1; k <= KILLS; k++) {
    const next = Math.floor((k * CUSTOMERS.length * ORDERS) / (KILLS + 1));
    while (answered < next) await wait(5);
    await end(() => { process0.kill("SIGKILL"); });
    say(`killed after ${answered} orders that had an answer`);
    await begin();
  }
  await Promise.all(customers);

  // the packer has time for what is left, and then the service ends as it should
  await wait(1500);
  await end(() => { process0.send("close"); });
  client.close();

  const { start } = await import("./service.js");
  const s = await start({ folder, create: false, traces, client: "http://127.0.0.1:1", inStock: () => true });
  while (s.logs.orders!.report().groups.some((g) => g.left.count > 0)) await wait(20);
  const all = async (log: string) => { const out = []; for (let at: string | undefined; ; ) { const r = await s.logs[log]!.read(at); out.push(...r.records); if (r.end) return out; at = r.next; } };
  const orders = await all("orders"), parcels = await all("parcels");
  await s.close();
  let right = true;
  for (const c of CUSTOMERS) {
    const goods = Array.from({ length: ORDERS }, (_, i) => `#${c}'s order ${i + 1}`), ordered = orders.filter((m) => m.key === `#${c}`).map((m) => m.fields.goods), packed = parcels.filter((m) => m.key === `#${c}`).map((m) => `${m.fields.n} ${m.fields.goods}`);
    const ok = ordered.join() === goods.join() && packed.join() === goods.map((g, i) => `${i + 1} ${g}`).join();
    right &&= ok;
    say(`${c}: ${ORDERS} orders had an answer; ${ordered.length} are in the log "orders", ${packed.length} parcels in the log "parcels"${ok ? ", each once and in its order" : ": WRONG"}`);
  }
  console.log(`${KILLS} kills, ${answered} orders, ${again} requests made again for want of an answer, ${parcels.length} parcels: ${right ? "nothing is lost, and nothing is there twice" : "something is WRONG"}. The folder: ${dir}`);
  return right;
}

const at = args.indexOf("--service");
if (at >= 0) await service(args[at + 1]!, args[at + 2]!, args[at + 3]!, args.includes("--create"));
else process.exit((await main()) ? 0 : 1);
