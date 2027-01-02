// The service: both components and the logs between them, in one process, with their state in one folder. The two modules are what `viz gen` makes of the components:
//
//   viz gen shop/service.viz shop/component.viz --out shop.ts
//   viz gen parcels/service.viz parcels/component.viz --out parcels.ts
import { serveFolder, type FolderService } from "vizlang/runtime/http";
import { traceFiles } from "vizlang/runtime";
import { generated as parcels } from "./parcels.js";
import { generated as shop } from "./shop.js";

/** `folder`: where the state and the logs are. `create`: true for the first start, which makes them, and for no other: with a wrong path a later start is refused then, and does not begin an empty service. `traces`: a folder for the record of each
 *  step. `client`: where the answers of the shop go. `inStock`: asked for each order, each time that it comes */
export async function start(o: { folder: string; create: boolean; traces: string; client: string; inStock: (goods: string) => boolean }): Promise<FolderService> {
  const service = await serveFolder({
    folder: o.folder,
    create: o.create,
    logs: { orders: {}, parcels: {} }, // no limit: each log keeps everything
    components: {
      shop: {
        generated: shop,
        logs: { out: "orders" },
        peers: { cli: o.client },
        copies: () => false, // a client that hears twice that its order is placed does nothing about it
        trace: traceFiles(o.traces),
      },
      parcels: {
        generated: parcels,
        // what is not in stock comes again after 100 ms, and after ten times the host is told
        logs: { orders: { log: "orders", retryDelay: 100, stalledAfter: 10 }, out: "parcels" },
        externals: { in_stock: (goods) => o.inStock(String(goods)) },
        trace: traceFiles(o.traces),
      },
    },
    onNotice: (text) => { console.error(text); },
  });
  const timer = setInterval(() => {
    for (const c of Object.values(service.components)) try { c.runtime.exportTrace(); } catch (e) { console.error(e); }
  }, 200);
  void service.ended.then(() => { clearInterval(timer); });
  return service;
}
