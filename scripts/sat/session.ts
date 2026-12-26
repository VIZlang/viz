// A solver that can be stopped (docs/design/0.3-m0-solver.md, 6.4): it runs in a thread of its own, and keeps what it has learned
// from one query to the next. The solver has no clock and its search is one call, so only its end from outside stops it in time.
// This file is both sides: `stoppable` for the report, and the thread.
import { isMainThread, MessageChannel, type MessagePort, parentPort, receiveMessageOnPort, Worker, workerData } from "node:worker_threads";
import type { Answer } from "../../packages/vizlang/src/sat/types.js";
import { type Session, subjectOf } from "./solvers.js";

/** One query more: first, for a new problem, its variables; the clauses added since the last query; and the assumptions. */
export interface Ask { variables: number | null; clauses: number[][]; assumptions: number[]; conflicts: number }
export interface Told { answer: Answer; /** the time of the clauses and the search, in the thread */ seconds: number; /** the thread was ended at its time, and what it had learned is gone */ stopped: boolean }
export interface Stoppable { ask(q: Ask, seconds: number): Promise<Told>; close(): Promise<void> }
type Message = { started: true } | { answer: Answer; seconds: number } | { error: string };

/** The solver that the modules export together (`CdclSolver`, `solveWithProof`), in a thread that starts at the first query, and again
 *  after a stop. The time of a query runs from when the thread has it: neither its start nor the way of the clauses counts. */
export function stoppable(modules: readonly string[]): Stoppable {
  let at: { worker: Worker; port: MessagePort } | null = null;
  const close = async (): Promise<void> => { const w = at; at = null; w?.port.close(); await w?.worker.terminate(); };
  return { close, ask: (q, seconds) => new Promise<Told>((done, fail) => {
    if (!at) {
      const { port1, port2 } = new MessageChannel();
      at = { port: port1, worker: new Worker(new URL("./session-worker.mjs", import.meta.url), { workerData: { modules, port: port2 }, transferList: [port2] }) };
    }
    const { worker, port } = at;
    let timer: NodeJS.Timeout | undefined;
    const end = (f: () => void): void => { clearTimeout(timer); port.off("message", take); worker.off("error", broke); worker.off("exit", exits); f(); };
    const take = (m: Message): void => {
      if ("started" in m) timer = setTimeout(() => {
        // an answer that is there counts, though the timer was first
        const last = receiveMessageOnPort(port) as { message: Message } | undefined;
        if (last) take(last.message); else end(() => { void close().then(() => done({ answer: "unknown", seconds, stopped: true }), fail); });
      }, 1000 * seconds);
      else end(() => { if ("error" in m) void close().then(() => fail(new Error(m.error)), fail); else done({ ...m, stopped: false }); });
    };
    const broke = (e: Error): void => end(() => { at = null; fail(e); }), exits = (code: number): void => broke(new Error(`the thread of the solver ended with ${code}`));
    port.on("message", take);
    worker.on("error", broke);
    worker.on("exit", exits);
    port.postMessage(q);
  }) };
}

if (!isMainThread && parentPort && (workerData as { modules?: unknown } | null)?.modules) {
  const { modules, port } = workerData as { modules: string[]; port: MessagePort };
  let solver: Session | null = null;
  const subject = Promise.all(modules.map((m) => import(m) as Promise<object>)).then((all) => subjectOf(Object.assign({}, ...all) as Parameters<typeof subjectOf>[0], "ours"));
  port.on("message", (q: Ask) => void subject.then((s) => {
    port.postMessage({ started: true } satisfies Message);
    const start = performance.now();
    if (q.variables !== null) { solver = s.newSolver(); for (let v = 0; v < q.variables; v++) solver.newVar(); }
    for (const c of q.clauses) solver!.addClause(c);
    const answer = solver!.solve(q.assumptions, { conflicts: q.conflicts });
    port.postMessage({ answer, seconds: (performance.now() - start) / 1000 } satisfies Message);
  }).catch((e: unknown) => port.postMessage({ error: String((e as Error)?.stack ?? e) } satisfies Message)));
}
