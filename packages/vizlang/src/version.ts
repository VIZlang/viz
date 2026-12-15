// The version of vizlang, as a constant: `viz --version` prints it, `viz gen` writes it into the module it generates,
// and the runtime refuses a module that another version generated (PO17, decision Q6). A constant rather than a read of
// package.json, so that every build of the sources takes it, the CommonJS checker of the VS Code extension included
// (no import.meta). It must equal the version in packages/vizlang/package.json: test/cli.ts checks that
// `viz --version` prints the package's version, from the sources and from the build.
export const VERSION = "0.1.0";
