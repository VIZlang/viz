// The build of the vendored tz data (item 4, docs/design/item4-proof.md, section 6; assumption A-TZ2):
//   npx tsx scripts/tz.ts --archives DIR          writes the files below from the release's archives in DIR
//   npx tsx scripts/tz.ts --archives DIR --check  builds them again and compares; exit code 1 on any difference
// It downloads nothing: DIR holds the archives that scripts/tz-release.json names, whose sizes and SHA-512 (those of
// the release's announcement) must match. It needs tar, make and a C compiler: the release's own zic and zdump are
// built from its archive and used, never the system's. It writes
//   packages/vizlang/tz/zoneinfo/<zone>     the compiled file (TZif) of every canonical zone: each Zone of the
//                                           release's main files, not the names that only link to one
//   packages/vizlang/tz/release.json        the release, the SHA-256 of each archive, of each zone's file and of the
//                                           listing
//   packages/vizlang/test/tz/zdump.txt.gz   gate G1's reference: the release's zdump on those files
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export interface Pin { release: string; archives: { file: string; url: string; bytes: number; sha512: string }[] }
/** packages/vizlang/tz/release.json */
export interface Vendored {
  release: string;
  archives: { file: string; url: string; bytes: number; sha256: string; sha512: string }[];
  listing: { sha256: string };
  zones: Record<string, string>;
}
/** Where the files go */
export interface Places { zoneinfo: string; release: string; listing: string }
export const PLACES: Places = {
  zoneinfo: path.join(root, "packages", "vizlang", "tz", "zoneinfo"),
  release: path.join(root, "packages", "vizlang", "tz", "release.json"),
  listing: path.join(root, "packages", "vizlang", "test", "tz", "zdump.txt.gz"),
};
/** Runs a command in a directory and returns its output (a test gives its own) */
export type Run = (cmd: string, args: string[], cwd: string) => Buffer;
const run: Run = (cmd, args, cwd) => execFileSync(cmd, args, {
  cwd, maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, LC_ALL: "C" },
});

/** The source files of the release that hold its canonical zones; `backward` holds only the old names, as links */
const MAIN = ["africa", "antarctica", "asia", "australasia", "europe", "northamerica", "southamerica", "etcetera", "factory"];
/** The listing covers every year to 2100 */
const YEARS_BEFORE = "2101";

export const sha = (alg: "sha256" | "sha512", b: Uint8Array): string => crypto.createHash(alg).update(b).digest("hex");

/** The names of the `Zone` lines of a source file */
export const zonesOf = (source: string): string[] => [...source.matchAll(/^Zone[ \t]+(\S+)/gm)].map((m) => m[1]);

/** Builds the release from its archives: the files to vendor, by where they go */
export function build(pin: Pin, dir: string, exec: Run = run): { zones: Map<string, Buffer>; release: Vendored; listing: Buffer } {
  const archives = pin.archives.map((a) => {
    const b = fs.readFileSync(path.join(dir, a.file));
    if (b.length !== a.bytes) throw new Error(`${a.file} has ${b.length} bytes, not the ${a.bytes} of the pinned release ${pin.release}`);
    if (sha("sha512", b) !== a.sha512) throw new Error(`${a.file} is not the pinned one: its SHA-512 differs from the release's announcement`);
    return { file: a.file, url: a.url, bytes: a.bytes, sha256: sha("sha256", b), sha512: a.sha512, content: b };
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-tz-"));
  try {
    // the bytes that were hashed are the bytes that are unpacked
    for (const a of archives) {
      fs.writeFileSync(path.join(tmp, a.file), a.content);
      // each archive holds the file `version`, and the next one is unpacked over it: each is asked on its own
      const at = path.join(tmp, "version");
      fs.rmSync(at, { force: true });
      exec("tar", ["-xzf", a.file], tmp);
      if (!fs.existsSync(at)) throw new Error(`${a.file} does not say its release: it has no file 'version'`);
      const version = fs.readFileSync(at, "utf8").trim();
      if (version !== pin.release) throw new Error(`${a.file} is of release ${version}, not ${pin.release}`);
    }
    exec("make", ["zic", "zdump"], tmp);
    // the release's format, chosen here and not left to zic's default: the footer holds the rule, not 400 years of it
    exec("./zic", ["-b", "slim", "-d", "out", ...MAIN], tmp);
    const names = MAIN.flatMap((f) => zonesOf(fs.readFileSync(path.join(tmp, f), "utf8"))).sort((a, b) => (a < b ? -1 : 1));
    const twice = names.find((n, i) => n === names[i - 1]);
    if (!names.length || twice) throw new Error(twice ? `the zone ${twice} is there twice` : "the release has no zone");
    const zones = new Map(names.map((n) => [n, fs.readFileSync(path.join(tmp, "out", ...n.split("/")))]));
    // zdump looks a name up in the system's directory, so it is given the files themselves; the listing keeps the names
    const out = path.join(tmp, "out").split(path.sep).join("/") + "/";
    const raw = exec("./zdump", ["-i", "-c", YEARS_BEFORE, ...names.map((n) => out + n)], tmp).toString("latin1");
    const listing = Buffer.from(raw.replaceAll(`TZ="${out}`, 'TZ="'), "latin1");
    const listed = [...listing.toString("latin1").matchAll(/^TZ="(.*)"$/gm)].map((m) => m[1]);
    if (listed.join() !== names.join()) throw new Error("zdump did not list the zones it was given");
    return {
      zones, listing,
      release: {
        release: pin.release,
        archives: archives.map(({ content: _, ...a }) => a),
        listing: { sha256: sha("sha256", listing) },
        zones: Object.fromEntries(names.map((n) => [n, sha("sha256", zones.get(n)!)])),
      },
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}

const text = (r: Vendored) => JSON.stringify(r, null, 2) + "\n";
/** the files under a directory, by their names from it with "/" */
export function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  // not with `recursive`, which Node 20.0 ignores
  const under = (d: string, at: string): string[] => fs.readdirSync(d, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? under(path.join(d, e.name), `${at}${e.name}/`) : [`${at}${e.name}`]));
  return under(dir, "").sort((a, b) => (a < b ? -1 : 1));
}

/** Writes what `build` made, in place of what is there */
export function write(b: ReturnType<typeof build>, to: Places): void {
  fs.rmSync(to.zoneinfo, { recursive: true, force: true });
  for (const [n, bytes] of b.zones) {
    const f = path.join(to.zoneinfo, ...n.split("/"));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, bytes);
  }
  fs.mkdirSync(path.dirname(to.release), { recursive: true });
  fs.writeFileSync(to.release, text(b.release));
  fs.mkdirSync(path.dirname(to.listing), { recursive: true });
  fs.writeFileSync(to.listing, gzipSync(b.listing, { level: 9 }));
}

/** What differs between the files that are there and what `build` made */
export function differences(b: ReturnType<typeof build>, at: Places): string[] {
  const out: string[] = [];
  const have = filesUnder(at.zoneinfo);
  for (const n of have) if (!b.zones.has(n)) out.push(`${n} is not a canonical zone of the release`);
  for (const [n, bytes] of b.zones) {
    if (!have.includes(n)) out.push(`${n} is missing`);
    else if (!fs.readFileSync(path.join(at.zoneinfo, ...n.split("/"))).equals(bytes)) out.push(`${n} is not what the release's compiler gives`);
  }
  if (!fs.existsSync(at.release)) out.push("release.json is missing");
  else if (fs.readFileSync(at.release, "utf8") !== text(b.release)) out.push("release.json differs");
  // the content, not the compressed bytes, which depend on the version of zlib
  if (!fs.existsSync(at.listing)) out.push("the listing is missing");
  else if (!gunzipSync(fs.readFileSync(at.listing)).equals(b.listing)) out.push("the listing differs");
  return out;
}

// import.meta.url has its links resolved, so the path the script was called by has them resolved too; that path may
// leave out the extension
const called = [process.argv[1], `${process.argv[1]}.ts`].find((f) => f && fs.statSync(f, { throwIfNoEntry: false })?.isFile());
if (called && import.meta.url === pathToFileURL(fs.realpathSync(called)).href) {
  const args = process.argv.slice(2);
  const check = args.includes("--check"), rest = args.filter((a) => a !== "--check");
  if (rest.length !== 2 || rest[0] !== "--archives") {
    console.error("usage: npx tsx scripts/tz.ts --archives DIR [--check]");
    process.exit(2);
  }
  const pin = JSON.parse(fs.readFileSync(path.join(root, "scripts", "tz-release.json"), "utf8")) as Pin;
  const b = build(pin, path.resolve(rest[1]));
  if (check) {
    const d = differences(b, PLACES);
    for (const x of d) console.log(`  FAIL ${x}`);
    console.log(d.length ? `the vendored tz data is not the compilation of release ${pin.release}` : `the vendored tz data is the compilation of release ${pin.release}: ${b.zones.size} zones and the listing`);
    process.exit(d.length ? 1 : 0);
  }
  write(b, PLACES);
  console.log(`tz ${pin.release}: ${b.zones.size} zones, ${[...b.zones.values()].reduce((n, x) => n + x.length, 0)} bytes, and a listing of ${b.listing.length} bytes`);
}
