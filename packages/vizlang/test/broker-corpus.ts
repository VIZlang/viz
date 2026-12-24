// The programs of item 3's gates and measurements (docs/design/item3-proof.md, section 14): the whole corpus (the
// examples, the conformance cases, the exactness cases), and every broker program: those of the corpus, the broker
// family of scripts/bench.ts, the programs of the table of section 1.3, and those the other tests check.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "../src/lang/parser.js";
import { type BrokerFreedoms, buildModel, type RComponent, type RService } from "../src/lang/typecheck.js";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(pkgDir, "../..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

export interface Program { name: string; svc: string; comp: string; service: RService; component: RComponent }
export const load = (name: string, svc: string, comp: string): Program => {
  const m = buildModel(parse(svc, "service"), parse(comp, "component"));
  return { name, svc, comp, service: m.service, component: m.component! };
};
/** replaces every `from` by `to`, and fails if there is none: a variant must never silently stay the original */
export const sub = (text: string, ...pairs: [string, string][]): string => pairs.reduce((t, [a, b]) => {
  if (!t.includes(a)) throw new Error(`broker-corpus: '${a}' is not in the program`);
  return t.split(a).join(b);
}, text);

/** The parts of F9' (docs/design/f9-redelivery-proof.md), which no program can ask for. */
export type Parts = Pick<BrokerFreedoms, "acked" | "counts">;
/** `p` with them on each of its broker ports. */
export const withF9Prime = (p: Program, parts: Parts): Program => ({ ...p, service: { ...p.service, broker: Object.fromEntries(Object.entries(p.service.broker ?? {}).map(([k, b]) => [k, { ...b, ...parts }])) } });

/** Every program of examples/, test/conformance/cases/ and test/exactness/, each component with its service. */
export function corpus(): Program[] {
  const out: Program[] = [];
  for (const d of ["examples", "test/conformance/cases", "test/exactness"]) {
    for (const x of fs.readdirSync(path.join(root, d)).sort()) {
      const dir = path.join(root, d, x);
      if (!fs.existsSync(path.join(dir, "service.viz"))) continue;
      for (const c of fs.readdirSync(dir).sort()) {
        if (c.startsWith("component") && c.endsWith(".viz")) out.push(load(`${d}/${x}/${c}`, read(`${d}/${x}/service.viz`), read(`${d}/${x}/${c}`)));
      }
    }
  }
  return out;
}

export const STD = fs.readFileSync(path.join(pkgDir, "std", "broker.viz"), "utf8");
/** A worker on the std contract, as test/brokers.ts writes them. */
export const worker = (faults: string, props = "", extra = "", port = "provides jobs: Deliver max 1") => `${STD}
service Worker {
  ${port}
${extra}  external ok(b: Body): bool
  faults { ${faults} }
${props}}
`;
export const handler = (job: string, vars = "") => `component W for Worker {
${vars}  on jobs[m]?Job(b) { ${job} }
}
`;

/** The broker programs besides those of `corpus()`. `paper`: the counts of the table of section 1.3 (R, B, C, B and
 *  C), where the program is in it. */
export function brokerPrograms(): (Program & { paper?: [number, number, number, number] })[] {
  const out: (Program & { paper?: [number, number, number, number] })[] = [];
  const add = (name: string, svc: string, comp: string, paper?: [number, number, number, number]) => out.push({ ...load(name, svc, comp), ...(paper ? { paper } : {}) });
  const qs = read("examples/queue-worker/service.viz"), qc = read("examples/queue-worker/component.viz"), qn = read("examples/queue-worker/component-always-nack.viz");
  const bs = read("test/conformance/cases/broker/service.viz"), bc = read("test/conformance/cases/broker/component.viz");
  // the family of scripts/bench.ts ("broker dead_letter D max M")
  const family = (d: number, m: number): [string, string] => [
    d === 3 && m === 1 ? qs : sub(qs, ["dead_letter 3", `dead_letter ${d}`], ["max 1", `max ${m}`]),
    d === 3 ? qc : sub(qc, ["int[0..2]", `int[0..${d - 1}]`], ["retries < 2", `retries < ${d - 1}`])];
  add("bench: queue worker, dead_letter 3, max 1", ...family(3, 1), [1_206, 638, 518, 284]);
  add("bench: queue worker, dead_letter 5, max 1", ...family(5, 1), [2_322, 1_218, 1_010, 548]);
  add("bench: queue worker, dead_letter 3, max 2", ...family(3, 2), [92_028, 16_812, 20_598, 4_345]);
  add("bench: queue worker, dead_letter 4, max 2", ...family(4, 2));
  // the other rows of the table
  const [s2, c2] = family(2, 2);
  add("table: queue worker, dead_letter 2, max 2, kept", sub(s2, ["property handled: never jobs~DeadLetter", "property kept: jobs?Job(b) precedes each jobs~DeadLetter(b)"]), c2, [209_450, 58_414, 46_108, 11_790]);
  add("table: always-nack worker, dead_letter 3, max 2", sub(qs, ["max 1", "max 2"]), qn, [20_200, 3_865, 5_429, 1_181]);
  add("table: case broker, max 1", bs, bc, [283, 159, 179, 103]);
  add("table: case broker, max 2", sub(bs, ["max 1", "max 2"]), bc, [2_779, 633, 507, 179]);
  // test/brokers.ts
  const HANDLED = "  property handled: never jobs~DeadLetter\n";
  const twice = handler("if nacks < 2 and not ok(b) { nacks = nacks + 1  send jobs[m]!Nack } else { send jobs[m]!Ack }", "  var nacks: int[0..2] = 0\n");
  const PUB = "  requires out: Publish max 1\n";
  add("brokers.ts: the design's Worker (loss 1)", worker("redeliver on jobs, dead_letter 3 on jobs, loss 1 on jobs", HANDLED, PUB), handler("send jobs[m]!Ack"));
  add("brokers.ts: always Nack", worker("dead_letter 3 on jobs", HANDLED), handler("send jobs[m]!Nack"));
  add("brokers.ts: Nack when the job fails", worker("dead_letter 3 on jobs", HANDLED), handler("if ok(b) { send jobs[m]!Ack } else { send jobs[m]!Nack }"));
  add("brokers.ts: at most two Nacks, dead_letter 3", worker("dead_letter 3 on jobs", HANDLED), twice);
  add("brokers.ts: at most two Nacks, dead_letter 2", worker("dead_letter 2 on jobs", HANDLED), twice);
  add("brokers.ts: always Ack", worker("redeliver on jobs, dead_letter 1 on jobs", HANDLED), handler("send jobs[m]!Ack"));
  add("brokers.ts: the dead letter's field", worker("dead_letter 1 on jobs", "  property kept: jobs?Job(b) precedes each jobs~DeadLetter(b)\n"), handler("send jobs[m]!Nack"));
  const later = (prop: string) => sub(worker("redeliver on jobs", `  property ${prop}\n`, "  requires up: Work max 1\n"), ["service Worker {", `contract Work {
  key w: MsgKey
  message Do(b: Body)
  message Done
  message Fail
  queue 1
  protocol { initial I  I ? Do -> X  X ! Done -> E  X ! Fail -> E }
}
service Worker {`]);
  const relay = (onFail: string) => `component W for Worker {
  on jobs[m]?Job(b) { send up[m]!Do(b) }
  on up[w]?Done { send jobs[w]!Ack }
  on up[w]?Fail { ${onFail} }
}
`;
  add("brokers.ts: a redelivery past the Ack", later("once: after jobs?Job until jobs!Ack or jobs!Nack: at_most 1 jobs?Job"), relay("send jobs[w]!Ack"));
  add("brokers.ts: again after a Nack", later("again: after jobs!Nack never jobs?Job"), relay("send jobs[w]!Nack"));
  const both = (nm: string, faults: string) => worker(faults, "", `  provides ${nm}: Deliver max 1\n`);
  const two = (nm: string) => `component W for Worker { on jobs[m]?Job(b) { send jobs[m]!Ack }  on ${nm}[m]?Job(b) { send ${nm}[m]!Ack } }`;
  add("brokers.ts: two broker ports, reorder 1", both("reorder", "redeliver on jobs, reorder, reorder 1 on jobs"), two("reorder"));
  add("brokers.ts: a broker port and a plain one", both("constructor", "redeliver on constructor"), two("constructor"));
  add("brokers.ts: redeliver, always Ack", worker("redeliver on jobs"), handler("send jobs[m]!Ack"));
  add("brokers.ts: redeliver, always Nack", worker("redeliver on jobs"), handler("send jobs[m]!Nack"));
  for (const r of ["Nack", "Ack"]) add(`brokers.ts: a per component, ${r}`, `${STD}
service Worker {
  provides jobs: Deliver
  faults { redeliver on jobs, dead_letter 2 on jobs }
}
`, `component W for Worker per m: MsgKey { on jobs?Job(b) { send jobs!${r} } }`);
  add("brokers.ts: dedup, no reply", `${STD}
contract Loop {
  key m: MsgKey
  message Job(b: Body)
  message Ack
  queue 2
  protocol { initial R  R ? Job -> W  W ? Job -> W  W ! Ack -> R }
}
service S { provides jobs: Loop max 1 dedup  faults { redeliver on jobs } }
`, "component C for S { on jobs[m]?Job(b) { } }");
  add("brokers.ts: a body of integers", sub(STD, ["type Body = opaque", "type Body = int[-1..1]"]) + "service Worker { provides jobs: Deliver max 1  faults { dead_letter 1 on jobs } }", handler("send jobs[m]!Nack"));
  // test/durable-runtime.ts and test/po17-o7.ts
  add("durable-runtime.ts: queue worker, dead_letter 10, dup 1", sub(qs, ["redeliver on jobs, dead_letter 3 on jobs", "dead_letter 10 on jobs, dup 1 on jobs"]), qc);
  add("po17-o7.ts: a worker with other state names", `type K = opaque  type B = opaque
contract D { key m: K  message Job(b: B)  message Ack  message Nack  queue 1  protocol { initial R  R ? Job -> W  W ! Ack -> X  W ! Nack -> R } }
service S { provides jobs: D max 1  faults { redeliver on jobs, dead_letter 3 on jobs } }`, "component C for S { on jobs[m]?Job(b) { send jobs[m]!Ack } }");
  return out;
}
