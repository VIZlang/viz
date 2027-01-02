// `viz openapi` (docs/design/item9-proof.md 6.8 and 6.8.1): the description of a program's service.
import { LangError } from "../lang/ast.js";
import { parse } from "../lang/parser.js";
import { buildModel, frontendPort } from "../lang/typecheck.js";
import { logPort, pairsReplies } from "../runtime/frontend.js";
import { contractHash } from "../runtime/http-frontend.js";
import { tableOf } from "../runtime/wire.js";
import type { AdapterName } from "./answers.js";
import { documentOf, textOf } from "./document.js";
export type { AdapterName } from "./answers.js";

/** Describes a program's service as `adapter` serves it (by default `serveDurable` for a `durable` service, else `serveHttp`). A program
 *  that this adapter does not start has no description: it comes back as an error, as a syntax or type error does. */
export function describe(serviceSrc: string, componentSrc: string, given?: AdapterName): { result: "described"; adapter: AdapterName; document: string } | { result: "error"; errors: ReturnType<LangError["toJSON"]>[] } {
  try {
    const { service, component } = buildModel(parse(serviceSrc, "service"), parse(componentSrc, "component")), adapter = given ?? (service.durable ? "serveDurable" : "serveHttp");
    const client = frontendPort({ ports: service.ports.filter((p) => !p.provided) }), pairs = service.ports.find(pairsReplies), not = client ?? pairs;
    const log = logPort(service, adapter === "serveDurable"), at = not ?? log;
    if (at) {
      const loc = parse(serviceSrc, "service").decls.flatMap((d) => (d.kind === "service" ? d.ports : [])).find((p) => p.name === at.name)!.loc;
      const why = !not ? `has 'log on ${at.name}', and ${adapter === "serveHttp" ? "serveHttp has no log that takes what a step appends" : "serveDurable has no log: serveFolder serves it, and has no description yet"}` : client ? "requires a contract with request clauses or reads, and no adapter runs a component as their client yet"
        : adapter === "serveHttp" ? "has request clauses, and serveHttp never serves them: it keeps nothing on disk, and the record of a reply must outlive the process; serveDurable does not serve them yet"
          : "has request clauses, and serveDurable does not serve them yet";
      throw new LangError("type", `viz openapi does not describe this service: ${adapter} does not start it (port '${at.name}' ${why}), so no request to it would be answered; viz check and viz run take it`, loc, "service", { code: "gen.openapi_not_served", values: { port: at.name, adapter } });
    }
    return { result: "described", adapter, document: textOf(documentOf(service.name, tableOf(service.ports, component!.per !== undefined, contractHash, service.broker), adapter, frontendPort(service) !== null)) };
  } catch (e) {
    if (e instanceof LangError) return { result: "error", errors: [e.toJSON()] };
    throw e;
  }
}
