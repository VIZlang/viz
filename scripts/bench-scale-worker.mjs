// The worker of scripts/bench-scale.ts: it registers tsx, so the TypeScript sources load as in the main thread,
// then runs the worker side of bench-scale.ts.
import { register } from "tsx/esm/api";
register();
await import("./bench-scale.ts");
