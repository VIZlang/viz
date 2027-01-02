// `serveDurable` on a store that the caller made: ./http.ts, with this form of it beside that of a folder. It is for `serveFolder` (./log/serve.ts), which gives each component its part of one
// store, and for VIZ's own tests. No export path of the package gives this module, since its caller owes the store what ./store/folder.ts does: the lock, the generation from
// it, a nonce for each run, the program on record, and the end in its order (docs/design/durable-folder.md, section 1).
import { ownStore, type DurableOptions } from "./durable/index.js";
import * as http from "./http.js";
import type { Generated } from "./index.js";

export * from "./http.js";
/** the options of `serveDurable`, with a store and a generation in the place of a folder */
export interface DurableHttpOptions extends Omit<http.DurableHttpOptions, "folder" | "create" | "replaces">, Pick<DurableOptions, "store" | "generation" | "hook" | "observe"> {}
/** what it gives then: the end of the run is its caller's to see */
export type DurableHttp = Omit<http.DurableHttp, "ended">;

export function serveDurable(generated: Generated, opts: http.DurableHttpOptions): Promise<http.DurableHttp>;
export function serveDurable(generated: Generated, opts: DurableHttpOptions): Promise<DurableHttp>;
export function serveDurable(generated: Generated, opts: DurableHttpOptions | http.DurableHttpOptions): Promise<DurableHttp> {
  if (opts && (opts as { folder?: unknown }).folder === undefined) ownStore.add(opts);
  return http.serveDurable(generated, opts as http.DurableHttpOptions);
}
