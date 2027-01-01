// A store on VIZ's engine for the tests whose runs share one object, as they share a MemoryStore: an emulated directory, which
// each fence opens again, as a start in another process does. What the engine does otherwise than the reference store before its
// fence (it answers no `list` and no `read`) is then met by every start and restart of a gate. What a fenced run reads is another
// matter: here it is the later run's index, by the object that they share, and on an engine its own. `another` gives a second one on
// the directory, for a gate that asks for it.
import { Engine } from "../src/runtime/store/engine/index.js";
import { MemoryStore, newNonce, type Json, type Store, type Txn } from "../src/runtime/store/index.js";
import { Emu } from "./durable-engine-fs.js";

export class EngineStore implements Store {
  /** (`name`: the store's id, which a test may name a peer by before the first run) */
  constructor(private readonly emu = new Emu(), private readonly name = newNonce()) {}
  private at = this.open();
  private open(): Engine { return new Engine(this.emu, { nonce: newNonce(), store: this.name }); }
  /** (a start that is refused leaves the run that serves its engine) */
  fence(h: number) { const e = this.open(), r = e.fence(h); if (r === "ok") this.at = e; return r; }
  look() { return this.open().look(); }
  another(): EngineStore { return new EngineStore(this.emu, this.name); }
  read(x: string) { return this.at.read(x); }
  commit(x: string, expect: number, g: number, T: Txn) { return this.at.commit(x, expect, g, T); }
  list() { return this.at.list(); }
  outbox(x: string) { return this.at.outbox(x); }
  stop(g: number, notice: Json) { this.at.stop(g, notice); }
  stops() { return this.at.stops(); }
  stopRecord(g: number) { return this.at.stopRecord(g); }
  id() { return this.name; }
}

/** the stores of a gate: the reference model's, or, inside `onEngine`, the engine's */
let engine = false;
/** the same store as another process opens it: a second engine on the directory; of the reference model there is one */
export const another = (s: Store): Store => (s instanceof EngineStore ? s.another() : s);
export const newStore = (): Store => (engine ? new EngineStore() : new MemoryStore());
export async function onEngine<T>(f: () => T | Promise<T>): Promise<T> { engine = true; try { return await f(); } finally { engine = false; } }
