// The published files that the scripts of this folder use, pinned (docs/design/0.3-m0-solver.md, 6.2). None is in the
// repository: bench/sat/instances.txt has where each comes from, its size and its SHA-256.
//   tsx scripts/sat/instances.ts              which are in the cache, and whether they are the pinned ones
//     --from DIR      copies them from a folder where they are already, as HASH.cnf.xz or by their published name
//     --download      fetches those that are missing, from the addresses in the list and nowhere else
//     --cache DIR     the cache (bench/sat/.cache, which git ignores)
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HERE = path.dirname(fileURLToPath(import.meta.url)), BENCH = path.resolve(HERE, "../../bench/sat");
export interface Pinned { sha256: string; bytes: number; answer: "sat" | "unsat" | "unknown"; family: string; name: string; url: string; /** the name in the cache, without its ending */ hash: string; file: string }
export function parseList(text: string): Pinned[] {
  const list = text.split(/\r?\n/).flatMap((line, i): Pinned[] => {
    if (line.trim() === "" || line.startsWith("#")) return [];
    const bad = (why: string): never => { throw new Error(`instances.txt, line ${i + 1}: ${why}`); }, f = line.split("\t");
    if (f.length !== 6) bad("six fields with tabs between them are expected");
    const [sha256, bytes, answer, family, name, url] = f as [string, string, string, string, string, string];
    if (!/^[0-9a-f]{64}$/.test(sha256)) bad("the SHA-256 is 64 hexadecimal digits");
    if (!/^[1-9][0-9]*$/.test(bytes)) bad("the size is a number");
    if (answer !== "sat" && answer !== "unsat" && answer !== "unknown") bad("the answer is sat, unsat or unknown");
    if (!url.startsWith("https://")) bad("the address begins with https://");
    const hash = /\/file\/([0-9a-f]{32})\?/.exec(url)?.[1] ?? name.replace(/\..*/, ""), file = /\/file\//.test(url) ? `${hash}.cnf.xz` : name;
    if (!/^[\w.-]+$/.test(file) || /^\.+$/.test(file)) bad("a file name with other characters");
    return [{ sha256, bytes: Number(bytes), answer: answer as Pinned["answer"], family, name, url, hash, file }];
  });
  if (new Set(list.map((x) => x.file)).size < list.length) throw new Error("instances.txt has a file twice");
  return list;
}
export const instances = (): Pinned[] => parseList(fs.readFileSync(path.join(BENCH, "instances.txt"), "utf8"));
/** what differs from the pin, or null */
export function differs(bytes: Uint8Array, p: Pinned): string | null {
  if (bytes.length !== p.bytes) return `${bytes.length} bytes, not ${p.bytes}`;
  const sum = createHash("sha256").update(bytes).digest("hex");
  return sum === p.sha256 ? null : `the SHA-256 is ${sum}, not ${p.sha256}`;
}

export async function main(args: string[], pinned = instances(), log = console.log as (line: string) => void): Promise<number> {
  const { values: v } = parseArgs({ args, options: { from: { type: "string" }, download: { type: "boolean" }, cache: { type: "string" } } });
  const cache = path.resolve(v.cache ?? path.join(BENCH, ".cache")), missing: string[] = [];
  fs.mkdirSync(cache, { recursive: true });
  let here = 0;
  for (const p of pinned) {
    const at = path.join(cache, p.file);
    let bytes: Uint8Array | null = fs.existsSync(at) ? fs.readFileSync(at) : null;
    const old = bytes !== null;
    if (!bytes && v.from) {
      const found = [p.file, p.name].filter((f) => path.basename(f) === f).map((f) => path.join(v.from!, f)).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f));
      bytes = found.find((b) => differs(b, p) === null) ?? found[0] ?? null; // two formulas can have the same published name
    }
    if (!bytes && v.download) {
      const r = await fetch(p.url, { signal: AbortSignal.timeout(300_000) });
      if (!r.ok) throw new Error(`${p.url}: ${r.status}`);
      bytes = new Uint8Array(await r.arrayBuffer());
    }
    if (!bytes) { missing.push(p.file); continue; }
    const why = differs(bytes, p);
    if (why) throw new Error(`${p.file} is not the pinned file: ${why}`); // it is not kept, and nothing after it is fetched
    if (!old) fs.writeFileSync(at, bytes);
    here++;
  }
  log(`${here} files are the pinned ones, in ${path.relative(process.cwd(), cache)}${missing.length ? `; ${missing.length} are missing (--download fetches them, --from DIR copies them)` : ""}`);
  return missing.length > 0 || here === 0 ? 1 : 0;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
