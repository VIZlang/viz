// Tests of the HTTP adapter itself (packages/vizlang/src/runtime/http.ts), on the payment and room-booking examples:
// Idempotency-Key, copies by Message-Id, the protocol gate, refused steps, bad requests, retries and lost messages;
// and on the keyed conformance case: Conversation-Key both ways, and 429 for an opening beyond `max`.
//
//   tsx test/conformance/adapter.ts
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { serveHttp } from "../../packages/vizlang/src/runtime/http.js";
import { REPO_ROOT } from "../lib/run.js";
import { load, loadGenerated } from "./harness.js";

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) { passes++; console.log(`  ok   ${msg}`); } else { failures++; console.log(`  FAIL ${msg}`); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-adapter-"));
const example = (dir: string, comp: string) => load(
  fs.readFileSync(path.join(REPO_ROOT, "examples", dir, "service.viz"), "utf8"),
  fs.readFileSync(path.join(REPO_ROOT, "examples", dir, comp), "utf8"));

/** A peer that answers each request with the next status of `script` (then 200), and records what it got. */
async function peer(script: number[] = []) {
  const got: { path: string; id: string; key: string; conv?: string; body: unknown }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const conv = req.headers["conversation-key"];
      got.push({ path: req.url ?? "", id: String(req.headers["message-id"]), key: String(req.headers["idempotency-key"]), ...(typeof conv === "string" ? { conv } : {}), body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      res.writeHead(script.shift() ?? 200).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { got, url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
const post = async (url: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text); } catch { /* checked by the caller */ }
  return { status: res.status, json, text, replayed: res.headers.get("idempotent-replayed") };
};

console.log("[payment]");
{
  const pair = example("payment", "component.viz");
  const g = await loadGenerated(pair, tmp, "payment");
  const p = await peer();
  const lost: string[] = [];
  const rt = await serveHttp(g, {}, { peers: { cli: p.url, acq: p.url }, onLost: (o) => lost.push(o.id) });
  const at = (e: string, port: string, msg: string) => `${rt.url}/v0/${e}/${port}/${msg}`;

  const a = await post(at("order-1", "cli", "Authorize"), { amount: 7 }, { "idempotency-key": "k1" });
  await rt.idle();
  line(a.status === 200 && a.json.outcome === "received" && (a.json.sent as string[]).length === 1, `Authorize: 200, received, one message sent (${a.text.slice(0, 80)})`);
  line(p.got.length === 1 && p.got[0].path === "/v0/order-1/acq/Request" && JSON.stringify(p.got[0].body) === '{"amount":7}' && p.got[0].id === p.got[0].key,
    `the peer got acq!Request(amount=7), with Message-Id and Idempotency-Key equal (${p.got[0]?.path})`);

  const before = JSON.stringify(rt.runtime.snapshot("order-1"));
  const again = await post(at("order-1", "cli", "Authorize"), { amount: 7 }, { "idempotency-key": "k1" });
  await rt.idle();
  line(again.status === 200 && again.text === a.text && again.replayed === "true", "the same Idempotency-Key again: the first response, replayed, and Idempotent-Replayed: true");
  line(JSON.stringify(rt.runtime.snapshot("order-1")) === before && p.got.length === 1, "the replay did not reach the component: same state, nothing sent");

  const gate = await post(at("order-1", "cli", "Authorize"), { amount: 7 }, { "idempotency-key": "k2" });
  line(gate.status === 409 && gate.json.outcome === "rejected" && gate.json.state === "Pending", `a new Authorize while Pending: 409, rejected, state Pending (${gate.json.error})`);
  const other = await post(at("order-2", "cli", "Authorize"), { amount: 9 });
  await rt.idle();
  line(other.status === 200 && rt.runtime.snapshot("order-2").protocol.cli === "Pending" && rt.runtime.snapshot("order-1").protocol.cli === "Pending",
    "another entity has its own instance");

  const ok1 = await post(at("order-1", "acq", "Approved"), {}, { "message-id": "m1" });
  await rt.idle();
  line(ok1.status === 200 && ok1.json.outcome === "received" && p.got.at(-1)!.path === "/v0/order-1/cli/Authorized", "the acquirer's Approved: received, cli!Authorized sent to the client");
  const ok2 = await post(at("order-1", "acq", "Approved"), {}, { "message-id": "m1" });
  line(ok2.status === 200 && ok2.json.outcome === "discarded", "the same Message-Id again on the requires port: a copy, discarded");

  for (const [what, url, body, headers, status] of [
    ["an unknown message", at("order-3", "cli", "Refund"), {}, {}, 400],
    ["a value outside its type", at("order-3", "cli", "Authorize"), { amount: 0 }, {}, 400],
    ["a missing field", at("order-3", "cli", "Authorize"), {}, {}, 400],
    ["an extra field", at("order-3", "cli", "Authorize"), { amount: 1, note: "x" }, {}, 400],
    ["a body that is not JSON", at("order-3", "cli", "Authorize"), "{", {}, 400],
    ["an unknown port", at("order-3", "nope", "Authorize"), {}, {}, 400],
    ["another path", `${rt.url}/order-3/cli/Authorize`, {}, {}, 404],
  ] as const) {
    const r = await post(url, body, headers);
    line(r.status === status && typeof r.json.error === "string", `${what}: ${status} (${r.json.error})`);
  }
  const get = await fetch(at("order-3", "cli", "Authorize"));
  line(get.status === 405, "GET: 405");
  line(lost.length === 0 && rt.runtime.snapshot("order-1").in_flight.acq.length === 0, "nothing lost, nothing left in flight");
  await rt.close();
  await p.close();
}

console.log("[retries]");
{
  const pair = example("payment", "component.viz");
  const g = await loadGenerated(pair, tmp, "payment-retries");
  const p = await peer([503, 503]);
  const lost: string[] = [];
  const rt = await serveHttp(g, {}, { peers: { cli: p.url, acq: p.url }, attempts: 3, retryDelay: 10, onLost: (o) => lost.push(o.id) });
  await post(`${rt.url}/v0/o/cli/Authorize`, { amount: 3 });
  await rt.idle();
  line(p.got.length === 3 && new Set(p.got.map((x) => x.id)).size === 1 && lost.length === 0 && rt.runtime.snapshot("o").in_flight.acq.length === 0,
    `503, 503, then 200: three tries of the same message (one Message-Id), then settled (${p.got.length} tries)`);
  await rt.close();
  await p.close();

  const q = await peer([503, 503, 503]);
  const rt2 = await serveHttp(g, {}, { peers: { cli: q.url, acq: q.url }, attempts: 3, retryDelay: 10, onLost: (o) => lost.push(o.id) });
  await post(`${rt2.url}/v0/o/cli/Authorize`, { amount: 3 });
  await rt2.idle();
  line(q.got.length === 3 && lost.length === 1 && rt2.runtime.snapshot("o").in_flight.acq.length === 0, "503 on every try: the message is lost, reported, and no longer in flight");
  await rt2.close();
  await q.close();
}

console.log("[a refused step]");
{
  const pair = example("room-booking", "component.viz");
  const g = await loadGenerated(pair, tmp, "booking");
  const p = await peer();
  const seen: string[] = [];
  const rt = await serveHttp(g, { externals: { large_room: () => false }, onViolation: (_e, v) => seen.push(`${v.kind}/${v.property}`) }, { peers: { cli: p.url, cal: p.url } });
  const before = JSON.stringify(rt.runtime.snapshot("b"));
  const r = await post(`${rt.url}/v0/b/cli/Request`, { people: 5 });
  await rt.idle();
  const v = r.json.violation as { kind: string; property: string } | undefined;
  line(r.status === 500 && r.json.outcome === "violation" && v?.kind === "property" && v.property === "no_room_first",
    `a step that breaks no_room_first: 500, violation (${v?.kind}/${v?.property})`);
  line(JSON.stringify(rt.runtime.snapshot("b")) === before && p.got.length === 0 && seen.length === 1, "the step was refused: same state, nothing sent, onViolation called once");
  await rt.close();
  await p.close();
}

console.log("[keyed: Conversation-Key and max]");
{
  const dir = path.join(REPO_ROOT, "test", "conformance", "cases", "keyed-max");
  const pair = load(fs.readFileSync(path.join(dir, "service.viz"), "utf8"), fs.readFileSync(path.join(dir, "component.viz"), "utf8"));
  const g = await loadGenerated(pair, tmp, "keyed-max");
  const p = await peer();
  const rt = await serveHttp(g, {}, { peers: { cli: p.url, be: p.url } });
  const open = (key?: string) => post(`${rt.url}/v0/gw/cli/Open`, { n: 1 }, key ? { "conversation-key": key } : {});

  const none = await open();
  line(none.status === 400 && typeof none.json.error === "string", `an Open without Conversation-Key on a keyed port: 400 (${none.json.error})`);
  const a = await open("#a");
  await rt.idle();
  line(a.status === 200 && a.json.outcome === "received" && p.got.length === 1 && p.got[0].path === "/v0/gw/be/Ask" && p.got[0].conv === "#a",
    `Open in conversation #a: 200, and be!Ask reaches the peer with Conversation-Key #a (${p.got[0]?.conv})`);
  const b = await open("#b");
  await rt.idle();
  line(b.status === 200 && p.got.length === 2 && p.got[1].conv === "#b", "a second conversation, #b: 200, its be!Ask carries #b");
  const c = await open("#c");
  await rt.idle();
  line(c.status === 429 && c.json.outcome === "refused" && p.got.length === 2, `a third, #c, beyond max 2: 429, refused, nothing sent (${c.text.slice(0, 80)})`);
  const snap = rt.runtime.snapshot("gw");
  line(JSON.stringify(Object.keys(snap.protocol).sort()) === '["be[#a]","be[#b]","cli[#a]","cli[#b]"]',
    `the snapshot shows the two open conversations of each port (${JSON.stringify(snap.protocol)})`);
  const ans = await post(`${rt.url}/v0/gw/be/Ans`, {}, { "conversation-key": "#a", "message-id": "m1" });
  await rt.idle();
  line(ans.status === 200 && p.got.length === 3 && p.got[2].path === "/v0/gw/cli/Done" && p.got[2].conv === "#a", "be?Ans in #a: cli!Done goes to the client of #a");
  await rt.close();
  await p.close();
}

console.log("[dates on the wire]");
{
  // F5b: a date field is "2027-01-28" in the type's offset; out of range, off a unit or not a string is a 400
  const dir = path.join(REPO_ROOT, "test", "conformance", "cases", "dates");
  const pair = load(fs.readFileSync(path.join(dir, "service.viz"), "utf8"), fs.readFileSync(path.join(dir, "component.viz"), "utf8"));
  const g = await loadGenerated(pair, tmp, "dates");
  const p = await peer();
  const rt = await serveHttp(g, {}, { peers: { cli: p.url } });
  const book = (d: unknown, entity = "a") => post(`${rt.url}/v0/${entity}/cli/Book`, { d });
  const ok = await book("2027-01-28");
  await rt.idle();
  line(ok.status === 200 && JSON.stringify(p.got[0]?.body) === '{"d":"2027-01-31","w":3}',
    `a date in and a date out: Booked ${JSON.stringify(p.got[0]?.body)} (the last day of the month, and a Thursday)`);
  line(JSON.stringify((rt.runtime.snapshot("a").variables as Record<string, unknown>).last) === "0", "the instance keeps the unit index");
  for (const [what, d] of [["a date after the range", "2027-03-04"], ["a date off a unit", "2027-01-30T12:00"], ["a number", 3], ["a date that does not exist", "2027-02-29"]] as const) {
    const r = await book(d, "b");
    line(r.status === 400 && typeof r.json.error === "string", `${what}: 400 (${r.json.error})`);
  }
  await rt.close();
  await p.close();
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
