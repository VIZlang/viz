// The durable runtime's word on the message of a step that the 0.1 runtime refuses (`Violation.copy`; docs/design/durable-proof.md 4.7).
// Internal, as ./age.ts: no export path of the package reaches this module.

/** the id of the message of the step that `entity` refuses now, when it is a copy and no `dup` of its port is left */
export type CopyOf = (entity: string) => string | undefined;

/** what a 0.1 runtime asks at each step it refuses for a violation of the step itself, keyed by the options object it is made with */
export const copyOf = new WeakMap<object, CopyOf>();
