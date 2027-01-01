// The end of a service on a folder, in the one order that the proofs ask for (store/folder.ts): what serves it is closed, then the folder is free, and then the host is told.
// `serveDurable` (./http.ts) has one adapter to close; a host of several components has all of them, and the run of the logs.
import { line, say } from "./hooks.js";
import type { Ended } from "./http.js";
import type { OpenFolder } from "./store/folder.js";

/** the ms that the folder and the notice of an end wait for the adapter to close */
const CLOSES = 1000;
/** `its`: what serves the folder `held`. `end`: for an end that something beside the folder's store finds */
export function ends(held: Pick<OpenFolder, "over" | "ending" | "close">, its: { close(o?: { stop?: boolean }): Promise<void> }, tell: (text: () => string) => void): { ended: Promise<Ended>; close(o?: { stop?: boolean }): Promise<void>; end(e: Ended): void } {
  let over: (e: Ended) => void, closing: Promise<void> | undefined;
  const ended = new Promise<Ended>((ok) => { over = ok; });
  let last: Ended | undefined, late: ReturnType<typeof setTimeout> | undefined;
  /** the end, once: the folder is freed, and then the host is told, who may start again as it is */
  const free = (how: Ended | undefined, open = ""): Ended => {
    if (last) return last;
    // (the run may end by itself as its host closes it: its stop record cannot be written, say)
    last = how ?? held.ending() ?? { why: "closed" };
    for (const e of held.close()) line(() => `viz runtime: the end of the store: ${say(e)}`);
    told(last, open);
    return last;
  };
  /** The run is over, and writes nothing more. A connection that the host took from the server (an upgraded one, say) may keep the adapter from closing for ever: neither the folder nor the notice waits for it longer than this */
  const soon = (how: Ended | undefined): void => {
    if (!last) late ??= setTimeout(() => { free(how, ". The service has not closed yet (a connection that the host upgraded may be open): `ended` waits for that, and the port may be taken until then"); }, CLOSES);
  };
  /** once, whoever asks: the adapter first, which ends every answer and every timer, and with them all that uses the store */
  const finish = (how: Ended | undefined, o?: { stop?: boolean }): Promise<void> => (closing ??= (async () => {
    try {
      const done = its.close(o);
      // (with `stop: false` the run goes on, and may take a step of its host, until the adapter has closed)
      if (how || o?.stop !== false) soon(how);
      await done;
    } catch (e) { line(() => `viz runtime: the end of the service: ${say(e)}`); }
    clearTimeout(late);
    over(free(how));
  })());
  const told = (e: Ended, open: string): void => {
    if (e.why === "closed") return; // (by the host's own word)
    tell(() => `the service has ended by itself (${e.why}): ${say(e.error)}${e.error.cause === undefined ? "" : `: ${say(e.error.cause)}`}. Nothing is served until it is started again; what was answered is kept${open}`);
  };
  const end = (e: Ended): void => { void finish(e); soon(e); };
  void held.over.then(end);
  // (a run that has ended already is not closed by its host, who may not have heard of it yet)
  return { ended, close: (o) => finish(held.ending(), o), end };
}
