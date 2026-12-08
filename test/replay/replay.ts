// AT12: `viz run --trace` reproduces every counterexample of `viz check`, step for step. For each pair below that
// gives a violation with a trace, the run that replays the trace must end in the same violation (kind and property)
// and print the same steps, byte for byte: actions, events, external results, variables, protocol states and
// messages in flight. Then a few checks of `viz run` itself: its output is again a valid input, a seed gives the same
// run every time, and a trace that cannot happen is refused.
//
//   tsx test/replay/replay.ts [--count N]       examples, exactness cases, N random pairs of the differential test
//   VIZ_TASKS_ROOT=<tasks> tsx test/replay/replay.ts --gate     also every violation of the benchmark's pairs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, runComponent } from "../../packages/vizlang/src/check/oracle.js";
import { generate } from "../../packages/vizlang/test/differential/generate.js";
import { enumerate, materialize } from "../support/cases.js";
import { REPO_ROOT } from "../support/run.js";

const args = process.argv.slice(2);
const count = Number(args.includes("--count") ? args[args.indexOf("--count") + 1] : 300);
const gate = args.includes("--gate");

let failures = 0, replayed = 0, skipped = 0;
const tally = new Map<string, number>();
const fail = (msg: string) => { failures++; console.log(`FAIL ${msg}`); };
const ok = (cond: boolean, msg: string) => { if (cond) console.log(`  ok   ${msg}`); else fail(msg); };

function replay(name: string, svc: string, comp: string, maxStates?: number) {
  const c = check(svc, comp, maxStates ? { maxStates } : {});
  if (c.result !== "violation" || !c.steps.length) { skipped++; return; }
  const r = runComponent(svc, comp, { trace: c.steps });
  const want = JSON.stringify({ result: "violation", kind: c.kind, property: c.property, steps: c.steps });
  const got = JSON.stringify({ result: r.result, kind: "kind" in r ? r.kind : undefined, property: "property" in r ? r.property : undefined, steps: "steps" in r ? r.steps : undefined });
  replayed++;
  tally.set(c.kind, (tally.get(c.kind) ?? 0) + 1);
  if (want === got) return;
  const cs = c.steps, rs = ("steps" in r ? r.steps : undefined) ?? [];
  const at = cs.findIndex((s, i) => JSON.stringify(s) !== JSON.stringify(rs[i]));
  fail(`${name}: checker ${c.kind}${c.property ? "/" + c.property : ""} in ${cs.length} steps; run ${r.result}` +
    `${"kind" in r ? " " + r.kind : ""}${"message" in r && r.message ? " (" + r.message + ")" : ""}` +
    (at >= 0 ? `\n    first different step ${at}:\n    check ${JSON.stringify(cs[at])}\n    run   ${JSON.stringify(rs[at])}` : ""));
}

const read = (p: string) => fs.readFileSync(p, "utf8");

// ---- examples
const ex = path.join(REPO_ROOT, "examples");
for (const d of fs.readdirSync(ex)) {
  const dir = path.join(ex, d);
  if (!fs.existsSync(path.join(dir, "service.viz"))) continue;
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith(".viz") && f !== "service.viz") replay(`examples/${d}/${f}`, read(path.join(dir, "service.viz")), read(path.join(dir, f)));
  }
}
// ---- exactness cases and random pairs
const exact = path.join(REPO_ROOT, "test", "exactness");
for (const d of fs.readdirSync(exact)) {
  const dir = path.join(exact, d);
  if (fs.existsSync(path.join(dir, "service.viz"))) replay(`test/exactness/${d}`, read(path.join(dir, "service.viz")), read(path.join(dir, "component.viz")));
}
for (let seed = 1; seed <= count; seed++) {
  const g = generate(seed);
  replay(`differential seed ${seed}`, g.service, g.component, 300_000);
}
// ---- the benchmark's corpus (not published yet): every pair that gives a violation with a trace
if (gate) {
  const root = process.env.VIZ_TASKS_ROOT;
  if (!root) { console.error("--gate needs VIZ_TASKS_ROOT"); process.exit(2); }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-replay-"));
  for (const c of enumerate(root, { transforms: true }).cases) {
    const files = materialize(c, root, tmp);
    replay(c.id, read(files.service), read(files.component));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---- viz run itself
console.log("[viz run]");
{
  const svc = read(path.join(ex, "room-booking", "service.viz"));
  const comp = read(path.join(ex, "room-booking", "component.viz"));
  const c = check(svc, comp);
  if (c.result !== "violation") throw new Error("the room-booking example should give a violation");
  const r1 = runComponent(svc, comp, { trace: c.steps });
  const r2 = runComponent(svc, comp, "steps" in r1 && r1.steps ? { trace: r1.steps } : {});
  ok(JSON.stringify(r1) === JSON.stringify(r2), "the output of viz run, given back as its input, gives the same run");

  const half = c.steps.slice(0, -1);
  const h = runComponent(svc, comp, { trace: half });
  ok(h.result === "stopped" && "reason" in h && h.reason === "end of trace" && !!h.enabled?.length && h.steps.length === half.length,
    `a partial trace stops at its end and lists the enabled actions (${"enabled" in h ? h.enabled?.map((a) => a.type).join(", ") : h.result})`);

  const s1 = JSON.stringify(runComponent(svc, comp, { seed: 7, steps: 40 }));
  const s2 = JSON.stringify(runComponent(svc, comp, { seed: 7, steps: 40 }));
  const s3 = JSON.stringify(runComponent(svc, comp, { seed: 8, steps: 40 }));
  ok(s1 === s2, "the same seed gives the same run, byte for byte");
  ok(s1 !== s3, "another seed gives another run");
  const seeded = JSON.parse(s1);
  const again = runComponent(svc, comp, { trace: seeded.steps });
  ok(JSON.stringify((again as { steps: unknown }).steps) === JSON.stringify(seeded.steps), "a seeded run replays as a trace");

  const bad = (trace: unknown[], what: string, needle: string) => {
    const r = runComponent(svc, comp, { trace });
    ok(r.result === "error" && "message" in r && typeof r.message === "string" && r.message.includes(needle), `${what} is refused (${"message" in r ? r.message : r.result})`);
  };
  const deliver = c.steps.find((s) => s.act?.type === "deliver")!.act!;
  bad([{ step: 1, act: deliver }], "an action that is not enabled", "is not enabled");
  bad([{ step: 1, act: { type: "jump", port: "x" } }], "an unknown action", "unknown action type");
  bad([{ step: 1, action: "something" }], "a step without act", "no 'act'");
  const send = c.steps.find((s) => s.act?.type === "env_send")!.act! as { type: "env_send"; port: string; msg: string; values: unknown[] };
  bad([{ step: 1, act: { ...send, values: [...send.values, 1] } }], "a send with too many values", "field(s)");
  bad([{ step: 1, act: { ...send, port: "nope" } }], "an unknown port", "no port 'nope'");
}

console.log(`replay: ${replayed} counterexamples replayed (${[...tally].sort().map(([k, v]) => `${v} ${k}`).join(", ")}), ${skipped} pairs without a trace`);
if (failures) { console.log(`replay FAILED: ${failures} failure(s)`); process.exit(1); }
console.log("replay PASSED: viz run reproduces every counterexample, step for step");
