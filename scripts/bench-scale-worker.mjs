// The worker of scripts/bench-scale.ts: it registers tsx, so the script loads as in the main thread, then runs the
// worker side of bench-scale.ts (which measures the built checker, scripts/built.ts).
import { register } from "tsx/esm/api";
register();
await import("./bench-scale.ts");
