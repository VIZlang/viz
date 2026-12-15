// The worker of par.ts run from the TypeScript sources (the tests): it registers tsx, then loads par-worker.ts. The
// build runs par-worker.js instead.
import { register } from "tsx/esm/api";
register();
await import("./par-worker.ts");
