// Runs one check in its own process, so a long or large search never blocks the editor and can be
// stopped. Reads {"service", "component", "maxStates"} as JSON on stdin; writes the result as JSON on
// stdout, the same object `viz check` prints. The process ends by itself (no process.exit).
"use strict";
const { check } = require("./checker.js");

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  input += chunk;
});
process.stdin.on("end", () => {
  const { service, component, maxStates } = JSON.parse(input);
  const result = check(service, component, maxStates ? { maxStates } : {});
  process.stdout.write(JSON.stringify(result));
});
