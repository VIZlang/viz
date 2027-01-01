// The start of the thread of session.ts: a thread cannot start from a TypeScript file before the loader is there.
import { register } from "tsx/esm/api";
register();
await import("./session.ts");
