// Compiles the VIZ checker from packages/vizlang/src into ./checker/dist (CommonJS), copies the tz data of
// its named zones to ./checker/tz, and records which sources it was built from in checker/snapshot.json.
// Fails when the compiler fails. With --out DIR, builds into DIR (packages/vizlang/test/vscode-checker.ts).
//
// The sources are ES modules, and some find a file beside them (a worker, the tz data) with
// import.meta.url. CommonJS has no import.meta, so the build writes the module's own URL in its place:
// the compiler's error about it (TS1343) is the only one left out.
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const here = path.resolve(__dirname, "..");
const repo = path.resolve(here, "..", "..");
const src = path.join(repo, "packages", "vizlang", "src");
const at = process.argv.indexOf("--out");
const out = at >= 0 ? path.resolve(process.argv[at + 1]) : path.join(here, "checker");

let ts;
try {
  ts = require(require.resolve("typescript", { paths: [repo] }));
} catch {
  console.error("build-checker: TypeScript not found. Run 'npm install' at the repository root first.");
  process.exit(1);
}

fs.rmSync(out, { recursive: true, force: true });
const IMPORT_META = 1343;
const config = path.join(here, "tsconfig.checker.json");
const cmd = ts.getParsedCommandLineOfConfigFile(config, { outDir: path.join(out, "dist") }, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => fail([d]) });
const program = ts.createProgram(cmd.fileNames, cmd.options);
const isImportMeta = (node) => ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword;
/** `import.meta.url` as the URL of the CommonJS module; any other use of import.meta is an error */
const url = (context) => (file) => {
  const f = ts.factory;
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) && isImportMeta(node.expression) && node.name.text === "url") {
      const lib = f.createCallExpression(f.createIdentifier("require"), undefined, [f.createStringLiteral("node:url")]);
      return f.createPropertyAccessExpression(f.createCallExpression(f.createPropertyAccessExpression(lib, "pathToFileURL"), undefined, [f.createIdentifier("__filename")]), "href");
    }
    if (isImportMeta(node)) throw new Error(`build-checker: ${file.fileName}: only import.meta.url has a CommonJS form`);
    return ts.visitEachChild(node, visit, context);
  };
  return ts.visitNode(file, visit);
};
const emitted = program.emit(undefined, undefined, undefined, false, { before: [url] });
fail([...cmd.errors, ...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics].filter((d) => d.code !== IMPORT_META));
function fail(diagnostics) {
  if (!diagnostics.length) return;
  console.error(ts.formatDiagnostics(diagnostics, { getCanonicalFileName: (f) => f, getCurrentDirectory: () => repo, getNewLine: () => "\n" }));
  console.error("build-checker: the checker did not compile; the extension was not built.");
  process.exit(1);
}
// where packages/vizlang has it: two levels above dist/lang
fs.cpSync(path.join(src, "..", "tz"), path.join(out, "tz"), { recursive: true });

// The sources this snapshot was built from, so the extension can say which checker it carries.
const files = [];
for (const dir of ["lang", "check"]) {
  for (const f of fs.readdirSync(path.join(src, dir)).sort()) if (f.endsWith(".ts")) files.push(`${dir}/${f}`);
}
const hash = crypto.createHash("sha256");
for (const f of files) hash.update(f).update("\0").update(fs.readFileSync(path.join(src, f))).update("\0");
const pkg = JSON.parse(fs.readFileSync(path.join(repo, "packages", "vizlang", "package.json"), "utf8"));
const snapshot = { vizlang: pkg.version, sources: hash.digest("hex").slice(0, 12), files: files.length, built: new Date().toISOString() };
fs.writeFileSync(path.join(out, "snapshot.json"), JSON.stringify(snapshot, null, 2) + "\n");
console.log(`build-checker: checker ${snapshot.vizlang}, sources ${snapshot.sources} (${files.length} files) -> ${path.basename(out)}/`);
