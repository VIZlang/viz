// The tests of the solver of 0.3, in the order that test/sat.ts runs them. scripts/test-parallel.ts runs each as a job
// of its own, so a test added here is in both.
export const SAT_TESTS = ["sat-checker", "sat-formats", "sat-cdcl", "sat-encoders", "sat-aig", "sat-certificate", "sat-harness"];
/** the other files named sat-*.ts: what the tests share */
export const SAT_SHARED = ["sat-cnf", "sat-lib", "sat-list", "sat-mutate", "sat-watch"];
