// Checks every example under examples/ with the viz CLI and compares the verdict with the expected one below.
// Every .viz component in examples/ must be listed here, so a new example cannot go unchecked.
//
//   tsx test/examples/check-examples.ts [--cli dist|src]     (default: dist; run `npm run build` first)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO_ROOT, runProcess, vizCommand } from "../lib/run.js";

interface Expect {
  service: string; component: string; result: string; kind?: string; property?: string; states: number;
  /** The service with this text, which it must hold, in place of the first one: what the example says of a variant */
  change?: [from: string, to: string];
}

const EXPECTED: Expect[] = [
  { service: "payment/service.viz", component: "payment/component.viz", result: "proved", states: 537 },
  { service: "payment/service.viz", component: "payment/component-small-amounts.viz", result: "violation", kind: "property", property: "approved_first", states: 501 },
  { service: "room-booking/service.viz", component: "room-booking/component.viz", result: "violation", kind: "property", property: "no_room_first", states: 21 },
  { service: "room-booking/service.viz", component: "room-booking/component-fixed.viz", result: "proved", states: 289 },
  { service: "guarded-release/service.viz", component: "guarded-release/component.viz", result: "proved", states: 15 },
  { service: "guarded-release/service.viz", component: "guarded-release/component-cached-grant.viz", result: "violation", kind: "property", property: "guarded", states: 22 },
  { service: "queue-worker/service.viz", component: "queue-worker/component.viz", result: "proved", states: 42 },
  { service: "queue-worker/service.viz", component: "queue-worker/component-always-nack.viz", result: "violation", kind: "property", property: "handled", states: 61 },
  { service: "htlc-deadline/service.viz", component: "htlc-deadline/component.viz", result: "proved", states: 986 },
  { service: "htlc-deadline/service.viz", component: "htlc-deadline/component-assumes-growth.viz", result: "violation", kind: "send_outside_protocol", states: 826 },
  { service: "charge-timeout/service.viz", component: "charge-timeout/component.viz", result: "proved", states: 20 },
  { service: "charge-timeout/service.viz", component: "charge-timeout/component-own-timer.viz", result: "violation", kind: "send_outside_protocol", states: 11 },
  { service: "order-lease/service.viz", component: "order-lease/component.viz", result: "proved", states: 2870 },
  { service: "order-lease/service.viz", component: "order-lease/component-latest-value.viz", result: "violation", kind: "property", property: "same_value", states: 194 },
  { service: "cart/service.viz", component: "cart/component.viz", result: "proved", states: 2216 },
  { service: "cart/service.viz", component: "cart/component-late-timer.viz", result: "violation", kind: "property", property: "cli.Pay.answered", states: 133 },
  { service: "prorated-refund/service.viz", component: "prorated-refund/component.viz", result: "proved", states: 1153 },
  { service: "prorated-refund/service.viz", component: "prorated-refund/component-ceil-extra-day.viz", result: "violation", kind: "property", property: "refund_cap", states: 409 },
  { service: "daily-cutoff/service.viz", component: "daily-cutoff/component.viz", result: "proved", states: 1143 },
  { service: "daily-cutoff/service.viz", component: "daily-cutoff/component-next-van.viz", result: "violation", kind: "property", property: "promise", states: 1096 },
  { service: "order-log/shop/service.viz", component: "order-log/shop/component.viz", result: "proved", states: 12 },
  { service: "order-log/parcels/service.viz", component: "order-log/parcels/component.viz", result: "proved", states: 24009 },
  { service: "order-log/parcels/service.viz", component: "order-log/parcels/component-ack-anyway.viz", result: "violation", kind: "property", property: "packed_first", states: 3 },
  // only the named zone shows the defect: with vans 24 hours apart the same component is right
  { service: "daily-cutoff/service.viz", component: "daily-cutoff/component-next-van.viz", change: ["zone Europe/Paris", "zone +01:00"], result: "proved", states: 1111 },
];

const args = process.argv.slice(2);
const mode = (args.includes("--cli") ? args[args.indexOf("--cli") + 1] : "dist") as "dist" | "src";
const { cmd, pre } = vizCommand(mode);
if (mode === "dist" && !fs.existsSync(pre[0])) {
  console.error("packages/vizlang/dist/cli.js not found: run `npm run build` first, or pass --cli src");
  process.exit(1);
}
const dir = path.join(REPO_ROOT, "examples");
let failures = 0;

// every component file under examples/ is listed
const listed = new Set(EXPECTED.flatMap((e) => [e.service, e.component]));
const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
for (const f of walk(dir).filter((f) => f.endsWith(".viz"))) {
  const rel = path.relative(dir, f).split(path.sep).join("/");
  if (!listed.has(rel)) { failures++; console.log(`  FAIL examples/${rel} is not listed in test/examples/check-examples.ts`); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-examples-"));
for (const e of EXPECTED) {
  let service = path.join(dir, e.service);
  if (e.change) {
    const text = fs.readFileSync(service, "utf8");
    if (!text.includes(e.change[0])) { failures++; console.log(`  FAIL examples/${e.service} has no '${e.change[0]}' to change`); continue; }
    service = path.join(tmp, "service.viz");
    fs.writeFileSync(service, text.replace(e.change[0], e.change[1]));
  }
  const p = await runProcess(cmd, [...pre, "check", service, path.join(dir, e.component)], REPO_ROOT);
  let r: Record<string, unknown> = {};
  try { r = JSON.parse(p.stdout); } catch { /* reported below */ }
  const ok = r.result === e.result && r.kind === e.kind && r.property === e.property && r.states === e.states &&
    p.exit === ({ proved: 0, violation: 1, error: 2, inconclusive: 3 } as Record<string, number>)[e.result];
  if (!ok) failures++;
  const got = `${r.result ?? "no JSON"}${r.kind ? "/" + r.kind : ""}${r.property ? "/" + r.property : ""}, ${r.states} states, exit ${p.exit}`;
  console.log(`${ok ? "  ok  " : "  FAIL"} examples/${e.component}${e.change ? ` with '${e.change[1]}'` : ""}: ${got}${ok ? "" : ` (expected ${e.result}${e.kind ? "/" + e.kind : ""}${e.property ? "/" + e.property : ""}, ${e.states} states)`}`);
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `${failures} example check(s) FAILED` : `all ${EXPECTED.length} examples give the expected verdict (cli = ${mode})`);
process.exit(failures ? 1 : 0);
