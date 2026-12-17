// The store of the durable runtime (milestone M3 of docs/design/durable-proof.md, section 9): the interface (2.1 to
// 2.4, with the fencing of docs/design/durable-op6.md 3.1), the in-memory reference model (2.5), the transaction of a
// commit with the deletion rule (3.4, with D1 and D2), CHECK (3.4, K0 to K6), and the fault-injecting store (8.2).
// The runtime does not use it yet: STEP, PUBLISH and RESTART over it are milestone M4, and so is `due(x)`, which reads
// the timers of the payload (3.2).
export * from "./types.js";
export { canonical, sha256 } from "./canonical.js";
export { MemoryStore } from "./memory.js";
export { prepare, released, type StepSpec } from "./rule.js";
export { check, namedKeys, type CheckOptions, type CheckResult, type Memory, type Named, type InputNaming, type OutboxNaming } from "./check.js";
export { FaultyStore, opsOf, opLabel, type Call, type Op, type PendingOp, type Plan } from "./faulty.js";
