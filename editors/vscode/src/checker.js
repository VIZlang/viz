// The only file that loads the VIZ checker. scripts/build-checker.js compiles it from
// packages/vizlang/src into ../checker; snapshot.json there says which sources it came from.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "checker");
const dir = path.join(root, "dist");

const { parse, lex } = require(path.join(dir, "lang", "parser.js"));
const { buildModel } = require(path.join(dir, "lang", "typecheck.js"));
const { LangError } = require(path.join(dir, "lang", "ast.js"));
const { check } = require(path.join(dir, "check", "oracle.js"));

/** Which checker sources this extension carries, or null when snapshot.json is missing. */
function snapshot() {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "snapshot.json"), "utf8"));
  } catch {
    return null;
  }
}

module.exports = { parse, lex, buildModel, LangError, check, snapshot };
