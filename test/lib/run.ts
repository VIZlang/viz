// Helpers of the tests that run the checker as a subprocess: the repository root, a process runner, a pool, and the
// command line of the CLI (from the sources or the build).
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export interface Proc { exit: number | null; stdout: string; stderr: string }

export function runProcess(cmd: string, args: string[], cwd: string, timeoutMs = 300_000): Promise<Proc> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => { clearTimeout(timer); resolve({ exit: code, stdout, stderr }); });
    child.on("error", (e) => { clearTimeout(timer); resolve({ exit: null, stdout, stderr: stderr + String(e) }); });
  });
}


export async function pool<T, R>(items: T[], concurrency: number, fn: (x: T, i: number) => Promise<R>, onDone?: (n: number) => void): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
      onDone?.(++done);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker));
  return out;
}

/** The command line for the new checker: the built CLI (default) or the TypeScript sources through tsx. */
export function vizCommand(mode: "dist" | "src"): { cmd: string; pre: string[] } {
  if (mode === "dist") return { cmd: process.execPath, pre: [path.join(REPO_ROOT, "packages", "vizlang", "dist", "cli.js")] };
  return { cmd: path.join(REPO_ROOT, "node_modules", ".bin", "tsx"), pre: [path.join(REPO_ROOT, "packages", "vizlang", "src", "cli.ts")] };
}
