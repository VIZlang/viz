// Test only (test/po17-validate.ts, test/codes-coverage.ts): `node --import <tsx> --import <this> src/cli.ts …` loads
// the generator named by the environment variable VIZ_TEST_GENERATOR (a mutated copy of src/gen/ts.ts, written by
// test/po17-mutants.ts) in place of src/gen/ts.ts, so that a test can see `viz gen` refuse what its validator rejects.
// Nothing of the package reads this variable: without this hook it has no effect.
import { register } from "node:module";

if (process.env.VIZ_TEST_GENERATOR) register("./gen-swap-hooks.mjs", import.meta.url, { data: process.env.VIZ_TEST_GENERATOR });
