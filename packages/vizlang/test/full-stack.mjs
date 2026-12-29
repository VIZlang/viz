// One entry of the runtime near the end of the stack, in a process of its own (test/broker-torn.ts, `stackTorn`): the ordinary path has run before, and nothing was ever cut, so what puts a step back is not compiled yet.
// Arguments: the runtime (a URL), the generated module (a URL), the KB of stack that are left, "fire" or "deliver", "stored", "process" or "http" (`serveHttp` with no peer to send to, which settles each message as it is handed over), and "cut" where an error comes at the last moment before the step is done.
const [index, made, kb, entry, how, late] = process.argv.slice(2);
const { Runtime } = await import(new URL("runtime/index.js", index).href), { generated: gen } = await import(made);
const { DurableRuntime } = how === "stored" ? await import(new URL("runtime/durable/index.js", index).href) : {}, { MemoryStore } = how === "stored" ? await import(new URL("runtime/store/index.js", index).href) : {};
let now = 1_000, sent = [], timers = [], ran = 0;
const opts = { externals: { ok: () => { ran++; return true; } }, clock: () => now, schedule: (t) => { timers.push(t); }, unschedule: () => {}, onNotice: () => {}, onError: () => {} };
const http = how === "http" ? await (await import(new URL("runtime/http.js", index).href)).serveHttp(gen, { externals: opts.externals, clock: opts.clock, onNotice: () => {} }, { peers: {}, onError: () => {}, onLost: (m) => { sent.push(m.msg); } }) : null;
const rt = http ? http.runtime : how === "stored" ? new DurableRuntime(gen, { ...opts, store: new MemoryStore(), generation: 1, outside: () => true, copies: () => false, onUnknown: () => {}, transport: (h) => { sent.push(...h.messages.map((m) => m.msg)); } }) : new Runtime(gen, { ...opts, output: (m) => { sent.push(m.msg); } });
if (how === "stored") rt.start();
const give = (k) => rt.receive(k, "jobs", "Job", [], { key: k, id: `j${k}`, delivery: 1, receipt: `r${k}` }), fire = (k, t) => rt.fire(k, t.timer, t.generation, t.key);
const enter = entry === "fire" ? fire : give;
for (let n = 0; n < 30; n++) { give(`#w${n}`); now += 5; const t = timers.pop(); if (t) fire(`#w${n}`, t); }
if (entry === "fire") give("#k");
now += 5;
await http?.idle();
const timer = timers.pop();
sent = []; ran = 0;
const nothing = () => {}, room = new Array(Math.round(Number(kb) * 128)).fill(0);
/** the entry, at the first depth where less than `kb` KB are left */
const deep = () => { let more = true; try { nothing.apply(null, room); } catch { more = false; } return more ? deep() : enter("#k", timer); };
const held = () => JSON.stringify((rt.inner ?? rt).exportInstance("#k")), had = held();
const on = Runtime.prototype, over = on.handsOver;
if (late === "cut") on.handsOver = function () { on.handsOver = over; throw new RangeError("cut"); };
let first, again, e;
try { first = deep().outcome; } catch (x) { e = x; first = `threw ${x.message}`; }
on.handsOver = over;
const torn = !!e && how !== "stored" && had !== "null" && !rt.takenDespite("#k", e) && held() !== had;
const taken = e && rt.takenDespite?.("#k", e)?.outcome;
if (e && !taken) try { again = enter("#k", timer).outcome; } catch (x) { again = `threw ${x.message}`; }
// (each message is settled, and lost, since no peer took it)
await http?.idle();
const flying = http ? [...rt.instances.get("#k").inflight.values()].flat().length : 0;
console.log(JSON.stringify({ first, taken, again, torn, sent, ran, flying }));
process.exit(0);
