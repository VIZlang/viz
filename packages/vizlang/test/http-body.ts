// The largest request body that serveHttp takes (0.1.2). A body over the cap is answered 413 before it has ended, is
// not delivered, and the server goes on; a body of exactly the cap is taken.
//
//   tsx test/http-body.ts     (the adapter, then the adapter with each defect: each must fail)
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateTs } from "../src/gen/ts.js";
import { parse } from "../src/lang/parser.js";
import { buildModel } from "../src/lang/typecheck.js";
import type { Generated } from "../src/runtime/index.js";

type Adapter = typeof import("../src/runtime/http.js");
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const SERVICE = "contract C {\n  message M\n  protocol {\n    initial I\n    I ? M -> I\n  }\n}\nservice S { provides cli: C }";
const COMPONENT = "component X for S {\n  on cli?M { }\n}";

interface Answer { status: number; body: string; connection: string | undefined }
/** one POST of M whose body is `parts`; with `open`, the request is not ended until the answer has come */
function post(url: string, parts: Buffer[], open = false): Promise<Answer> {
  return new Promise((resolve, reject) => {
    // (the client asks to keep the connection: that it is closed is the server's doing)
    const agent = new http.Agent({ keepAlive: true });
    const req = http.request(`${url}/v0/e/cli/M`, { method: "POST", agent }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => { clearTimeout(wait); req.destroy(); agent.destroy(); resolve({ status: res.statusCode!, body, connection: res.headers.connection }); });
    });
    const wait = setTimeout(() => { req.destroy(); reject(new Error("no answer in 10 s")); }, 10_000);
    req.on("error", (e) => { clearTimeout(wait); reject(e); });
    for (const p of parts) req.write(p);
    if (!open) req.end();
  });
}
/** a valid body of M of `n` bytes: `{}` and spaces */
const bodyOf = (n: number): Buffer[] => {
  const all = Buffer.alloc(n, " ");
  all.write("{}");
  const parts: Buffer[] = [];
  for (let i = 0; i < n; i += 60_000) parts.push(all.subarray(i, i + 60_000));
  return parts;
};

/** What the adapter `H` does wrong, or null. */
async function wrong(H: Adapter, generated: Generated): Promise<string | null> {
  for (const maxBody of [undefined, 1000]) {
    const cap = maxBody ?? 1 << 20, of = `with ${maxBody === undefined ? "no option" : `maxBody ${maxBody}`}, `;
    const got: string[] = [], taken = () => got.length;
    const server = await H.serveHttp(generated, {}, { peers: {}, ...(maxBody === undefined ? {} : { maxBody }) });
    const receive = server.runtime.receive.bind(server.runtime);
    server.runtime.receive = (...a) => { got.push(a[2]); return receive(...a); };
    try {
      const at = await post(server.url, bodyOf(cap));
      if (at.status !== 200 || taken() !== 1) return `${of}a body of ${cap} bytes is answered ${at.status}, and ${taken()} messages were delivered`;
      const over = await post(server.url, bodyOf(cap + 1), true);
      if (over.status !== 413 || over.body !== JSON.stringify({ error: `the body is larger than ${cap} bytes` })) return `${of}a body of ${cap + 1} bytes is answered ${over.status} ${over.body.slice(0, 80)}`;
      if (over.connection !== "close") return `${of}the connection of a body too large stays open`;
      // (ended at once: its end may come before the connection is closed)
      const ended = await post(server.url, bodyOf(cap + 1)).catch((e: Error) => e);
      if (ended instanceof Error && !["ECONNRESET", "EPIPE"].includes((ended as NodeJS.ErrnoException).code ?? "")) return `${of}a body of ${cap + 1} bytes that has ended: ${ended.message}`;
      if (!(ended instanceof Error) && ended.status !== 413) return `${of}a body of ${cap + 1} bytes that has ended is answered ${ended.status}`;
      if (taken() !== 1) return `${of}a body too large was delivered`;
      const after = await post(server.url, [Buffer.from("{}")]);
      if (after.status !== 200 || taken() !== 2) return `${of}the next request is answered ${after.status}`;
    } catch (e) {
      return `${of}${(e as Error).message}`;
    } finally { await server.close(); }
  }
  for (const maxBody of [0, -1, 1.5, NaN, Infinity]) {
    const server = await H.serveHttp(generated, {}, { peers: {}, maxBody }).catch((e: Error) => e);
    if (!(server instanceof Error)) { await server.close(); return `maxBody ${maxBody} is taken`; }
  }
  return null;
}

const MUTATIONS: [string, string, string][] = [
  ["the body has no cap", "if (size > cap) { refuse(); return; }", ""],
  ["a body of the cap itself is refused", "if (size > cap)", "if (size >= cap)"],
  ["the option is not read", "maxBody = bodyCap(opts.maxBody)", "maxBody = bodyCap(undefined)"],
  ["a body too large that has come whole has no answer", "tooLarge(); };", "setImmediate(() => { if (!req.complete) tooLarge(); }); };"],
  ["the connection stays open", '{ connection: "close" }', "{}"],
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-body-"));
let bad = 0;
try {
  /** the adapter of the sources at `src`, and the program generated for its runtime */
  const of = async (src: string, name: string): Promise<[Adapter, Generated]> => {
    const m = buildModel(parse(SERVICE, "service"), parse(COMPONENT, "component"));
    const file = path.join(tmp, `${name}.ts`);
    fs.writeFileSync(file, generateTs(m.service, m.component!, { runtime: pathToFileURL(path.join(src, "runtime", "index.ts")).href, sources: { service: SERVICE, component: COMPONENT } }));
    const { generated } = (await import(pathToFileURL(file).href)) as { generated: Generated };
    return [(await import(pathToFileURL(path.join(src, "runtime", "http.ts")).href)) as Adapter, generated];
  };
  const says = await wrong(...(await of(SRC, "body")));
  if (says) { bad++; console.error(`FAIL ${says}`); } else console.log("ok   serveHttp takes a body of the cap, and answers 413 to a larger one");
  for (const [k, [name, from, to]] of MUTATIONS.entries()) {
    const dir = path.join(tmp, `m${k}`), file = path.join(dir, "runtime", "http.ts");
    fs.cpSync(SRC, dir, { recursive: true });
    const text = fs.readFileSync(file, "utf8");
    if (text.split(from).length !== 2) throw new Error(`mutation "${name}": the text to replace does not occur once`);
    fs.writeFileSync(file, text.replace(from, () => to));
    const got = await wrong(...(await of(dir, `b${k}`)));
    if (got) console.log(`ok   caught: ${name} (${got})`); else { bad++; console.error(`FAIL not caught: ${name}`); }
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
process.exit(bad ? 1 : 0);
