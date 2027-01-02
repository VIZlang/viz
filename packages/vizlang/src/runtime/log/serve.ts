// `serveFolder`: several components of one process on one folder, and the logs between them (docs/design/0.4-log.md: 2.2, 6.1 and 9.1).
//
// Each component has the durable runtime and the HTTP adapter that `serveDurable` gives to one (../http.ts), on its own part of one store (../store/folder.ts, `openComponents`). The logs are
// of all of them: one `Host` (./host.ts) binds them, and has the run on them. In this order:
//
//   the start   The folder is opened, and locked. What its state can refuse is asked of a look, before the fence: what the binding refuses, and what each component would refuse as it restarts. So
//               a start that is refused leaves what is on record as it was. Then the fence, for all of them; then the logs are made and bound; then each component restarts and listens
//   the end     Whoever ends it, and in one turn: the clock is put on record, and no message of a log is handed over any more; then each component stops, and the last one writes the stop record
//               of the run, which is so its last. Once the adapters have closed, the folder is free, and then the host is told (../ends.ts)
//   one stops   A component that has stopped cannot begin again in this run, and what comes to it in a log would wait without a word. So the stop of one is the end of all
import { DurableRuntime, RunStopped, internalOf, type InternalOptions } from "../durable/index.js";
import { ends } from "../ends.js";
import { calledSafely, optionsOver, sayNotice } from "../hooks.js";
import { breachToStderr, serveDurable, type DurableHttpOptions as OnStore, type DurableHttp as Served } from "../http-store.js";
import type { DurableHttp, DurableHttpOptions, Ended } from "../http.js";
import { Runtime, checkModuleVersion, type Delivery, type Generated } from "../index.js";
import { openComponents } from "../store/folder.js";
import { plain } from "../store/plain.js";
import { CLEAN_STOP, type Look, type Store } from "../store/types.js";
import type { Asks, LogOptions, PortBinding } from "./bind.js";
import { Calls, type Listens } from "./calls.js";
import { Host, planOf, storeOver, type HostOptions, type LogHandle } from "./host.js";

/** A component of a folder: what `serveDurable` takes for one, but for what is of the folder; and the log of each of its ports that has `log on` */
export interface ComponentOptions extends Omit<DurableHttpOptions, "folder" | "create" | "peers"> {
  generated: Generated;
  /** by port: the name of its log, or that with options of its own */
  logs?: Readonly<Record<string, PortBinding>>;
  /** the base URL of the peer of each port that is at no log */
  peers?: Record<string, string>;
}
export interface FolderOptions {
  /** the folder of the state of all the components, and of the logs, on a disk of this machine. One process serves it at a time */
  folder: string;
  /** true: for a start that brings something new. A folder, a component or a log that is not there is made by it, and refused without it */
  create?: boolean;
  /** true: for one start, once the folder was put back from a copy */
  restored?: boolean;
  /** the limits of each log. One that is not here is as it is on record */
  logs?: Readonly<Record<string, LogOptions>>;
  /** by the name that each has in the folder */
  components: Readonly<Record<string, ComponentOptions>>;
  /** what the host is told of the folder and of the logs; and of a component that has no `onNotice` of its own, with its name before it. Default: standard error */
  onNotice?: (notice: string) => void;
}
export interface FolderService {
  readonly logs: Readonly<Record<string, LogHandle>>;
  /** each component as `serveDurable` gives one. It ends with the others */
  readonly components: Readonly<Record<string, Omit<DurableHttp, "close" | "ended">>>;
  /** The groups of a component that is not served end, in every log: what they have not done waits for nobody then. Under its name it reads no log again */
  remove(component: string): Promise<{ log: string; group: string }[]>;
  /** as of `serveDurable`, for all of them */
  close(o?: { stop?: boolean }): Promise<void>;
  /** resolves once the service has ended, whatever ended it; it never rejects */
  readonly ended: Promise<Ended>;
}

const OPTIONS = ["folder", "create", "restored", "logs", "components", "onNotice"], OF_FOLDER = ["folder", "create", "restored", "store", "generation"];
/** what is no option of `serveFolder`, before anything is opened */
function check(o: FolderOptions): void {
  const no = (text: string): never => { throw new TypeError(plain(text)); };
  if (typeof o !== "object" || !o) no("serveFolder takes { folder, components }: the folder of their state, and each component by its name");
  for (const k of Object.keys(o)) if (!OPTIONS.includes(k)) no(`serveFolder has no option '${k}'; it has ${OPTIONS.join(", ")}. What is of one component is in components.NAME`);
  if (typeof o.folder !== "string" || !o.folder.trim() || o.folder.includes("\0")) no("folder is the path of the folder that holds the state of the components and the logs, a string");
  for (const k of ["create", "restored"] as const) if (o[k] !== undefined && typeof o[k] !== "boolean") no(`${k} is true, for a start that ${k === "create" ? "brings something new" : "follows on a restore of the folder"}, or false`);
  if (typeof o.components !== "object" || !o.components || !Object.keys(o.components).length) no("components is an object with each component by its name, and has one at least");
  for (const [name, c] of Object.entries(o.components)) {
    if (typeof c !== "object" || !c || typeof c.generated !== "object" || !c.generated) no(`components.${name} is { generated, ... }: the module of the component, and its options`);
    for (const k of OF_FOLDER) if ((c as unknown as Record<string, unknown>)[k] !== undefined) no(`components.${name} takes no option '${k}': it is of the whole folder, and not of one component`);
    if (c.replaces !== undefined && typeof c.replaces !== "string") no(`components.${name}.replaces is the id of a program, a string`);
    checkModuleVersion(c.generated);
  }
}

/** tries of the looks before the fence: a look changes nothing, and a disk may fail once */
const LOOKS = 3;
/** What is on record, for each component as it has it; nothing is changed */
function looksOf(names: readonly string[], view: (name: string) => Store): Map<string, Look> {
  for (let k = 1; ; k++) try { return new Map(names.map((n) => [n, view(n).look!()])); } catch (e) { if (k === LOOKS) throw e; }
}
/** What a component refuses as it restarts, asked before the fence: by the runtime that it has, over what was looked at, and no further than to where it would fence */
function restarts(c: ComponentOptions, store: Store, generation: number, internal: InternalOptions): void {
  const fence = new Error("the fence"), at = storeOver(store, { fence: () => { throw fence; } });
  const its = optionsOver(calledSafely(c as unknown as OnStore), { store: at, generation, unnamedCallers: c.authenticate !== undefined ? undefined : c.unnamedCallers ?? false, transport: () => { /* nothing is sent */ } });
  try { new DurableRuntime(c.generated, its, internal).start(); } catch (e) { if (e !== fence) throw e; }
}

/** Serves the components of a folder, each over HTTP as `serveDurable` does, with the logs between them (docs/spec.md, "Components and logs in one folder") */
export async function serveFolder(o: FolderOptions): Promise<FolderService> {
  check(o);
  const { folder, create = false, restored = false } = o, all = { ...o.components }, names = Object.keys(all), of = (n: string): ComponentOptions => all[n]!;
  const tell = (text: () => string): void => { sayNotice(calledSafely(o), text); };
  // (the service as the runtime reads it from the module; what is wrong with the options of a component is found here)
  const services = new Map(names.map((n) => [n, new Runtime(of(n).generated, optionsOver(calledSafely(of(n)), { output: () => { /* nothing is sent */ } })).service]));
  // (a port that appends has no peer, and a component without a `port` is at one that nobody knows before it listens)
  const calls = new Calls(Object.fromEntries(names.map((n) => [n, services.get(n)!.ports.filter((p) => !p.provided && !p.append).map((p) => p.name)])));
  const at = (port: (n: string) => number): Listens[] => names.map((n) => ({ name: n, host: of(n).host ?? "127.0.0.1", port: port(n) })), peersOf = (n: string): unknown => of(n).peers;
  calls.look(at((n) => of(n).port ?? 0), peersOf);
  const asks: Asks = {
    create, restored, ...(o.logs && { logs: o.logs }),
    components: Object.fromEntries(names.map((n) => [n, { service: services.get(n)!, ...(of(n).logs && { logs: of(n).logs! }), calls: calls.known[n]! }])),
  };
  const replaces = Object.fromEntries(names.flatMap((n) => (of(n).replaces === undefined ? [] : [[n, of(n).replaces!]])));
  const held = await openComponents(folder, Object.fromEntries(names.map((n) => [n, of(n).generated])), { create, replaces }, undefined, (text) => { tell(() => text); });

  const served = new Map<string, Served>(), had = held.components.filter((c) => !held.made.components.includes(c));
  let host: Host | undefined, closing = false, early: Ended | undefined, end = (e: Ended): void => { early ??= e; };
  try {
    const looks = looksOf(names, (n) => held.view(n)), of1 = { folder, had, asks };
    const { bound, circle } = planOf(of1, looks.get(names[0]!)! as Required<Look>, Date.now());
    for (const n of names) restarts(of(n), storeOver(held.view(n), { look: () => looks.get(n)! }), held.generation, { logs: { run: undefined as never, served: { service: services.get(n)!, ...bound.get(n)!, given: never, body: never } } });
    // (a name is looked up only where the call could close a circle; and the start goes on after two seconds, whatever the name server does)
    await calls.ask(circle);
    const closed = circle(calls.known);
    if (closed) throw closed;
    // (another run took the folder since the look: `refusal` says so)
    if (held.fence() !== "ok") throw new RunStopped("fenced as it started");
    for (const text of held.notices) tell(() => text);
    const over: HostOptions["over"] = (e) => {
      // (of a later run the store says more, and by itself)
      if (e.why === "failed") end(held.ending() ?? { why: "failed", error: errorOf(held.refusal(e.error)) });
    };
    host = new Host({ ...of1, store: held.view(names[0]!), generation: held.generation, onNotice: (text) => { tell(() => text); }, over });
    for (const n of names) {
      const c = of(n), store = host.store.view!(n);
      const its = optionsOver(c as unknown as OnStore, {
        store: storeOver(store, { stop: (g, notice) => {
          try { store.stop(g, notice); } finally { if (!closing && (notice as { reason?: unknown }).reason === CLEAN_STOP) setImmediate(() => { end({ why: "closed" }); }); }
        } }),
        generation: held.generation, folder: undefined, create: undefined, replaces: undefined,
        get peers() { return calls.read(n, c.peers ?? {}); },
        ...(c.onNotice === undefined && { onNotice: (text: string) => { tell(() => `${n}: ${text}`); } }),
        ...(c.onBreach === undefined && { onBreach: (x: string, breach: string[], d?: Delivery, id?: string) => { breachToStderr(x, breach, d, id, n); } }),
      });
      // (a folder without a log has no clock on record, and a commit there brings none)
      if (host.store.logs().length) internalOf.set(its, { logs: { run: host.run, served: host.served(n) } });
      served.set(n, await serveDurable(c.generated, its as OnStore));
    }
    // each component has its port now, and an address may have come meanwhile
    calls.look(at((n) => Number(/:(\d+)$/.exec(served.get(n)!.url)![1])), peersOf);
    const round = circle(calls.known);
    if (round) throw round;
    calls.from((text) => { if (!closing) tell(() => text); });
    if (early) throw early.error ?? new Error(plain(`the service on ${JSON.stringify(folder)} was stopped as it started`));
  } catch (e) {
    const its = held.refusal(e);
    closing = true;
    try { host?.close(); } catch { /* the error that is thrown came first */ }
    const all = [...served.values()].map((s) => s.close());
    // (each component that has not stopped does so now: without the stop record of the run the next start would take this one for one that was killed)
    held.abandon("the start failed");
    await Promise.all(all);
    throw its;
  }
  const logs = host, { ended, close, end: finish } = ends(held, { close: async (c) => {
    closing = true;
    try { logs.close(c); } catch (e) { tell(() => `the end of the logs: the time of the end could not be put on record: ${errorOf(e).message}`); }
    await Promise.all([...served.values()].map((s) => s.close(c)));
  } }, tell);
  end = finish;
  const components = Object.freeze(Object.fromEntries([...served].map(([n, { close: _, ...its }]) => [n, its])));
  return { logs: host.logs, components, remove: (component) => logs.remove(component), close, ended };
}
const errorOf = (e: unknown): Error => (e instanceof Error ? e : new Error(plain(String(e))));
const never = (): never => { throw new Error("internal error: a step before the fence"); };
