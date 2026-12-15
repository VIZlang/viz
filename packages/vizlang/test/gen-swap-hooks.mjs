// The resolve hook of test/gen-swap.mjs: src/gen/ts.ts, as the sources import it, resolves to the mutant.
import { pathToFileURL } from "node:url";

let mutant;
export function initialize(file) { mutant = pathToFileURL(file).href; }
export async function resolve(specifier, context, next) {
  const r = await next(specifier, context);
  return /\/src\/gen\/ts\.ts$/.test(r.url) && context.parentURL !== mutant ? { ...r, url: mutant } : r;
}
