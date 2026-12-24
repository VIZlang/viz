// PO17 (po17-proof.md, G2 and V15): mutations of the generator, each a small change to a copy of src/gen/ts.ts that
// makes it write code the interpreter does not compute. The validator must reject each one on the gate's programs
// (G1's or G4's). The list has, as G2 asks: the 22 of the feasibility prototype (3.4), each fix of M2 reverted (A to F,
// and K and F1's guard), and at least one mutation per rule of 4.1 that changes its template or, for R30 to R33, its
// bound. Each names the rules it targets.
// Used by test/po17-gates.ts (G2: every mutation rejected, and every rule targeted), test/po17-validate.ts and
// test/codes-coverage.ts (the refusal of `viz gen`: a mutant written in place of the generator, in a copy of the
// sources: writeMutantSources).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkNames } from "./names.js";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const GENERATOR = path.join(pkgDir, "src", "gen", "ts.ts");

/** A mutation: its name, the group of G2 it belongs to, the rules of po17-proof.md 4.1 it targets, what it
 *  re-introduces, the text of the generator replaced, and its replacement. */
export interface Mutation { name: string; group: "3.4" | "M2" | "rule"; rules: string[]; what: string; from: string; to: string }
let group: Mutation["group"] = "3.4";
const m = (name: string, rules: string[], what: string, from: string, to: string): Mutation => ({ name, group, rules, what, from, to });
const PLAIN_OP = "return `(((${l}) as number) ${e.op} ((${r}) as number))`;\n              return helper(";
const NONE_TEST = "return `((${expr(t)}) ${e.op === \"==\" ? \"===\" : \"!==\"} null)`;\n            }\n";
/** the mutations after it belong to group `g` (the list is evaluated in order) */
const section = (g: Mutation["group"]): Mutation[] => { group = g; return []; };

export const MUTATIONS: Mutation[] = [
  // the 22 of the feasibility prototype (po17-proof.md 3.4), on the generator after M2
  m("enum-tostring", ["R6"], "#43 (3): a name resolved as a variable by `in` (an enum value `toString` read as a variable)",
    "if (varType.has(e.name)) return `v[${q(e.name)}]`;", "if (e.name in Object.fromEntries(varType)) return `v[${q(e.name)}]`;"),
  m("ordered-none", ["R46"], "#43 (1): an ordered variable's assignment checked as a send (none refused)",
    "body.push(`${ind}v[${q(s.name)}] = checkAssign(", "body.push(`${ind}v[${q(s.name)}] = ${varType.get(s.name)!.k === \"ordered\" ? \"checkSend\" : \"checkAssign\"}("),
  m("big-arg", ["R24"], "#43 (2): an external's argument passed as a float (Number)",
    ": expr(a))).join(\", \")}])`;", ": `Number(${expr(a)})`)).join(\", \")}])`;"),
  m("safe-always", ["R9", "R10", "R11"], "F4: plain numbers beyond the safe integers",
    "const safe = (e: Expr) => { const t = bounds(e); return !!t && t[0] >= -MAXB && t[1] <= MAXB; };", "const safe = (_e: Expr) => true;"),
  m("bounds-mul", ["R33"], "F4: the bounds of a product from the ends only",
    "if (e.op === \"*\") { const p = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]]; return [bmin(...p), bmax(...p)]; }", "if (e.op === \"*\") { return [a[0] * b[0], a[1] * b[1]]; }"),
  m("bounds-sum", ["R31"], "F4: the bounds of a sum aggregate without the capacity",
    "return t && [n * bmin(t[0], BigInt(0)), n * bmax(t[1], BigInt(0))];", "return t && [bmin(t[0], BigInt(0)), bmax(t[1], BigInt(0))];"),
  m("send-key-order", ["R50"], "the key of a keyed send evaluated after the arguments",
    "body.push(`${ind}  const k = checkSend(${typeRef(contract.key!.type)}, ${expr(s.key)}, ${q(`the key of ${s.port}!${s.msg}`)}, ${where});`);\n            body.push(`${ind}  x.send(${q(s.port)}, ${q(s.msg)}, [${args.join(\", \")}], k);`);",
    "body.push(`${ind}  const as = [${args.join(\", \")}];`);\n            body.push(`${ind}  const k = checkSend(${typeRef(contract.key!.type)}, ${expr(s.key)}, ${q(`the key of ${s.port}!${s.msg}`)}, ${where});`);\n            body.push(`${ind}  x.send(${q(s.port)}, ${q(s.msg)}, as, k);`);"),
  m("for-live", ["R55"], "a `for` over the live collection instead of the keys present at its start",
    "body.push(`${ind}for (const ${x} of collKeys(v[${q(s.coll)}] as any, ${coll(s.coll).k === \"map\"})) {`);", "body.push(`${ind}for (const ${x} of (v[${q(s.coll)}] as any).keys()) {`);"),
  m("istime-field", ["R39"], "an instant field of a map not seen as an instant",
    "if (e.k === \"field\") return (coll(e.map) as Extract<RType, { k: \"map\" }>).fields.find((f) => f.name === e.field)?.type.k === \"time\";\n", ""),
  m("loose-neq", ["R20"], "`!=` written as JavaScript's loose `!=`", "case \"!=\": return `((${l}) !== (${r}))`;", "case \"!=\": return `((${l}) != (${r}))`;"),
  m("round-mode", ["R18"], "round_div's mode dropped (always trunc)", "`, ${q(e.mode!)}, ${q(`line ${e.loc.line}`)})`)", "`, \"trunc\", ${q(`line ${e.loc.line}`)})`)"),
  m("where-off-by-one", ["R46"], "the line of an assignment's error off by one", "${q(`'${s.name}'`)}, ${where});`);", "${q(`'${s.name}'`)}, ${q(`line ${s.loc.line + 1}`)});`);"),
  m("put-timers", ["R51"], "a replaced entry keeps its timers armed (the disarm dropped)",
    "...(t.timers ?? []).map((x) => `${q(x)}: null`)];\n          body.push(`${ind}  mapPut(", "];\n          body.push(`${ind}  mapPut("),
  m("and-or", ["R22"], "`and` written as `||`", "case \"and\": return `(((${l}) as boolean) && ((${r}) as boolean))`;", "case \"and\": return `(((${l}) as boolean) || ((${r}) as boolean))`;"),
  m("else-swap", ["R56"], "if/else branches swapped",
    "stmts(s.then, ind + \"  \");\n          if (s.else.length) {\n            body.push(`${ind}} else {`);\n            stmts(s.else, ind + \"  \");",
    "stmts(s.else, ind + \"  \");\n          if (s.then.length) {\n            body.push(`${ind}} else {`);\n            stmts(s.then, ind + \"  \");"),
  m("date-plain-add", ["R35"], "a date operation written with plain numbers",
    "return `dateBin(${q(e.op)}, ${l}, ${r}, ${e.unit ?? 0}, ${q(`line ${e.loc.line}`)})`;", "return `((${l}) ${e.op} (${r}))`;"),
  m("lt-le", ["R19"], "`<` written as `<=`", "return `(((${l}) as number) ${e.op} ((${r}) as number))`;\n          }", "return `(((${l}) as number) ${e.op === \"<\" ? \"<=\" : e.op} ((${r}) as number))`;\n          }"),
  m("init-int", ["R67"], "an integer variable's initial value off by one",
    "w(`  init: () => (${js(Object.fromEntries(component.vars.map((v) => [v.name, v.init])))})", "w(`  init: () => (${js(Object.fromEntries(component.vars.map((v) => [v.name, typeof v.init === \"number\" ? v.init + 1 : v.init])))})"),
  m("key-type", ["R25"], "a map key checked against the type of the first variable",
    "const keyExpr = (name: string, e: Expr, where: string) => `checkKey(${typeRef(coll(name).key)}", "const keyExpr = (name: string, e: Expr, where: string) => `checkKey(${typeRef(component.vars[0].type)}"),
  m("ord-plain", ["R34"], "two ordered values compared as strings",
    "if (e.ord) { intHelpers.add(\"ordLess\"); return `ordLess(${l}, ${q(e.op)}, ${r}, ${q(`line ${e.loc.line}`)})`; }", ""),
  m("entry-cancel-absent", ["R62"], "cancelling the timer of an absent entry refused (entryOf for entryIf)",
    "body.push(`${ind}  const e = entryIf(v[${q(s.timer)}] as any, k);`);", "body.push(`${ind}  const e = entryOf(v[${q(s.timer)}] as any, k, ${q(s.timer)}, ${where});`);"),
  m("sum-where-dropped", ["R29"], "the `where` of a sum aggregate dropped", "${e.where ? `if (!(${expr(e.where)})) continue; ` : \"\"}", ""),
  // the fixes of M2 reverted (po17-proof.md section 2, A to F), and F1's guard (po17-lemmas.md section 9)
  ...section("M2"),
  m("m2-a-arg", ["R42"], "A: an external's argument that may be beyond 2^53 not refused as it is evaluated (x.arg dropped)",
    "(mayBeBig(a, ps?.[i]) ? `x.arg(${q(e.name)}, ${expr(a)})` : expr(a))", "expr(a)"),
  m("m2-b-calendar", ["R44"], "B: the calendar's date refused before its second argument is evaluated",
    "return `calendar(${q(e.name)}, ${args[0]}, ", "return `calendar(${q(e.name)}, dateArg(${args[0]}, ${q(e.name)}, ${q(`line ${e.loc.line}`)}), "),
  m("m2-c-date", ["R43"], "C: a date operand refused before the other is evaluated (iadd of dateArg)",
    "return `dateBin(${q(e.op)}, ${l}, ${r}, ${e.unit ?? 0}, ${q(`line ${e.loc.line}`)})`;", "return `iadd(dateArg(${l}, ${q(e.op)}, ${q(`line ${e.loc.line}`)}), ${r})`;"),
  m("m2-d-negation", ["R14"], "D: negation as plain `-x` (gives -0)", "`(0 - ((${expr(e.e)}) as number))`", "`(-((${expr(e.e)}) as number))`"),
  m("m2-d-product", ["R11"], "D: a product that can be -0 written plain", "!(e.op === \"*\" && negZero(e))", "true"),
  m("m2-e-start", ["R58"], "E: `start T at t` refused without the line", "body.push(`${ind}x.start(${q(s.timer)}, ${at}, ${where});`);", "body.push(`${ind}x.start(${q(s.timer)}, ${at}, \"\");`);"),
  m("m2-e2-arm", ["R61"], "E2: the timer of an entry refused without the line",
    "the instant is none`)}, ${where});`);", "the instant is none`)}, \"\");`);"),
  m("m2-f-line", ["R41"], "F: a none timeline value refused without the line",
    "${q(e.op)}, ${lref(e.r)}, ${q(`line ${e.loc.line}`)})`;", "${q(e.op)}, ${lref(e.r)}, \"\")`;"),
  m("m2-k-ref", ["R45"], "K: a none instant refused as soon as it is read (x.ref with a message)", "return `x.ref(${expr(e)})`;\n    };\n    /** PO17", "return `x.ref(${expr(e)}, \"none\")`;\n    };\n    /** PO17"),
  m("f1-guard", ["R9", "R10", "R11"], "F1: the plain form chosen from the node's bounds only (SC-F1)", "if (safe(e) && safe(e.l) && safe(e.r) && !(e.op === \"*\" && negZero(e)))", "if (safe(e) && !(e.op === \"*\" && negZero(e)))"),
  // one per rule more, on templates the list above does not change
  ...section("rule"),
  m("r3-none", ["R3"], "R3: none written as undefined", "case \"none\": return \"null\";", "case \"none\": return \"undefined\";"),
  m("r6-param", ["R6"], "R6: a parameter read one place off", "return `a[${params.get(e.name)}]`;", "return `a[${params.get(e.name)! + 1}]`;"),
  m("r7-fresh", ["R7"], "R7: `new` of the wrong type", "case \"new\": return `x.fresh(${q(e.type!)})`;", "case \"new\": return `x.fresh(${q(e.type! + \"X\")})`;"),
  m("r12-div", ["R12"], "R12: `/` as `%`", "case \"/\": return `${helper(\"idiv\", l, r)}`", "case \"/\": return `${helper(\"imod\", l, r)}`"),
  m("r15-min", ["R15"], "R15: min as max", "{ min: \"imin\", max: \"imax\", abs: \"iabs\" }", "{ min: \"imax\", max: \"imax\", abs: \"iabs\" }"),
  m("r21-not", ["R21"], "R21: `not` dropped", "case \"un\": return e.op === \"not\" ? `(!(${expr(e.e)}))`", "case \"un\": return e.op === \"not\" ? `(${expr(e.e)})`"),
  m("r26-in-kind", ["R26"], "R26: a map tested as a set", "${keyExpr(e.coll, e.e, `line ${e.loc.line}`)}, ${coll(e.coll).k === \"map\"})`;", "${keyExpr(e.coll, e.e, `line ${e.loc.line}`)}, false)`;"),
  m("r28-any-all", ["R28"], "R28: exists and all swapped", "return ${e.op === \"exists\" ? \"any\" : e.op === \"all\" ? \"every\" : \"n\"};", "return ${e.op === \"exists\" ? \"every\" : e.op === \"all\" ? \"any\" : \"n\"};"),
  m("r39-op", ["R39"], "R39: two instants compared with the operator reversed", "return `x.test(${ref(e.l)}, ${q(e.op)}, ${ref(e.r)})`;", "return `x.test(${ref(e.r)}, ${q(e.op)}, ${ref(e.l)})`;"),
  m("r45-shift-sign", ["R45"], "R45: an offset subtracted added", "if (e.k === \"bin\") return `x.shift(${ref(e.l)}, ${e.op === \"-\" ? \"0 - \" : \"\"}", "if (e.k === \"bin\") return `x.shift(${ref(e.l)}, ${e.op === \"+\" ? \"0 - \" : \"\"}"),
  m("r48-line-store", ["R48"], "R48: now(H) stored as the reference itself", "`x.lineStore(${q(t.name)}, ${lref(s.e)})`", "lref(s.e)"),
  m("r49-send-arg", ["R49"], "R49: a send's arguments reversed", "x.send(${q(s.port)}, ${q(s.msg)}, [${args.join(\", \")}]);`);", "x.send(${q(s.port)}, ${q(s.msg)}, [${args.reverse().join(\", \")}]);`);"),
  m("r53-remove", ["R53"], "R53: remove of a map as of a set", "${keyExpr(s.coll, s.key, `line ${s.loc.line}`)}, ${coll(s.coll).k === \"map\"}) as any;`);", "${keyExpr(s.coll, s.key, `line ${s.loc.line}`)}, false) as any;`);"),
  m("r54-add-max", ["R54"], "R54: a set's capacity off by one", "${q(s.set)}, ${coll(s.set).max}, ${where});`);", "${q(s.set)}, ${coll(s.set).max + 1}, ${where});`);"),
  m("r57-after", ["R57"], "R57: `start T after d` started at now", "const at = s.after ? `{ base: \"now\", off: (${expr(s.after)}) as number }` : ref(s.at!);\n          body.push(`${ind}x.start(",
    "const at = s.after ? `{ base: \"now\", off: 0 }` : ref(s.at!);\n          body.push(`${ind}x.start("),
  m("r60-cancel", ["R60"], "R60: cancel dropped", "body.push(`${ind}x.cancel(${q(s.timer)});`);", "body.push(`${ind}x.cancel(${q(s.timer)} + \"x\");`);"),
  m("r65-service", ["R65"], "R65: the service written without its properties", "w(`export const service = ${js(serviceToData({ ...service, portByName: undefined as unknown as RService[\"portByName\"] }))} as const;`);",
    "w(`export const service = ${js(serviceToData({ ...service, properties: [], portByName: undefined as unknown as RService[\"portByName\"] }))} as const;`);"),
  m("r66-timers", ["R66"], "R66: the component's timers dropped", "if (component.timers.length) w(`  timers: ${js(component.timers)},`);", ""),
  // PO17 M5: one per rule of 4.1 the list above does not target (G2), each changing the rule's template: a literal
  // changed, a helper swapped, an argument dropped or reordered
  m("r1-int", ["R1"], "R1: an integer literal off by one", "case \"int\": return String(e.v);", "case \"int\": return String(e.v + 1);"),
  m("r2-bool", ["R2"], "R2: a boolean literal negated", "case \"bool\": return String(e.v);", "case \"bool\": return String(!e.v);"),
  m("r4-dur", ["R4"], "R4: a duration one millisecond off", "case \"dur\": return String(e.v);", "case \"dur\": return String(e.v + 1);"),
  m("r5-date", ["R5"], "R5: a date literal one unit off", "case \"datelit\": return String(e.idx);", "case \"datelit\": return String(e.idx! + 1);"),
  m("r8-today", ["R8"], "R8: now(D) of another date type", "case \"today\": return `x.today(${q(e.type)})`;", "case \"today\": return `x.today(${q(e.type + \"_\")})`;"),
  m("r9-iadd", ["R9"], "R9: `+` through isub", "{ \"+\": \"iadd\", \"-\": \"isub\", \"*\": \"imul\" }[e.op as", "{ \"+\": \"isub\", \"-\": \"isub\", \"*\": \"imul\" }[e.op as"),
  m("r10-isub", ["R10"], "R10: `-` through iadd", "{ \"+\": \"iadd\", \"-\": \"isub\", \"*\": \"imul\" }[e.op as", "{ \"+\": \"iadd\", \"-\": \"iadd\", \"*\": \"imul\" }[e.op as"),
  m("r10-plain-swap", ["R10"], "R10: a plain `-` with its operands reordered", PLAIN_OP,
    "return e.op === \"-\" ? `(((${r}) as number) - ((${l}) as number))` : `(((${l}) as number) ${e.op} ((${r}) as number))`;\n              return helper("),
  m("r11-imul", ["R11"], "R11: `*` through iadd", "{ \"+\": \"iadd\", \"-\": \"isub\", \"*\": \"imul\" }[e.op as", "{ \"+\": \"iadd\", \"-\": \"isub\", \"*\": \"iadd\" }[e.op as"),
  m("r13-mod", ["R13"], "R13: `%` as `/`", "case \"%\": return `${helper(\"imod\", l, r)}`", "case \"%\": return `${helper(\"idiv\", l, r)}`"),
  m("r16-max", ["R16"], "R16: max as min", "{ min: \"imin\", max: \"imax\", abs: \"iabs\" }", "{ min: \"imin\", max: \"imin\", abs: \"iabs\" }"),
  m("r17-abs", ["R17"], "R17: abs as negation", "{ min: \"imin\", max: \"imax\", abs: \"iabs\" }", "{ min: \"imin\", max: \"imax\", abs: \"ineg\" }"),
  m("r23-or", ["R23"], "R23: `or` written as `&&`", "case \"or\": return `(((${l}) as boolean) || ((${r}) as boolean))`;", "case \"or\": return `(((${l}) as boolean) && ((${r}) as boolean))`;"),
  m("r27-size", ["R27"], "R27: size one more", "case \"size\": return `collSize(v[${q(e.coll)}] as any)`;", "case \"size\": return `(collSize(v[${q(e.coll)}] as any) + 1)`;"),
  m("r30-range", ["R30"], "R30: a name's bounds without its upper end", "(t?.k === \"int\" ? [BigInt(t.lo), BigInt(t.hi)] : null)", "(t?.k === \"int\" ? [BigInt(t.lo), BigInt(t.lo)] : null)"),
  m("r30-loop", ["R30"], "R30: a loop variable's bounds not the key's range", "if (locals.has(e.name)) return ofType(localType.get(e.name));", "if (locals.has(e.name)) return [BigInt(0), BigInt(0)];"),
  m("r31-field", ["R31"], "R31: a field's bounds not its declared range",
    "case \"field\": return ofType((coll(e.map) as Extract<RType, { k: \"map\" }>).fields.find((f) => f.name === e.field)?.type);", "case \"field\": return [BigInt(0), BigInt(0)];"),
  m("r31-size", ["R31"], "R31: the bounds of size without the capacity", "case \"size\": return [BigInt(0), BigInt(coll(e.coll).max)];", "case \"size\": return [BigInt(0), BigInt(0)];"),
  m("r31-count", ["R31"], "R31: the bounds of count without the capacity", "if (e.op === \"count\") return [BigInt(0), n];", "if (e.op === \"count\") return [BigInt(0), BigInt(0)];"),
  m("r32-neg", ["R32"], "R32: the bounds of a negation not negated", "return t && [-t[1], -t[0]]; }", "return t && [t[0], t[1]]; }"),
  m("r32-abs", ["R32"], "R32: the bounds of abs from the upper end only", "if (e.name === \"abs\") return [BigInt(0), mag(a)];", "if (e.name === \"abs\") return [BigInt(0), a[1]];"),
  m("r32-min", ["R32"], "R32: the lower bound of min as of max", "if (e.name === \"min\") return [bmin(a[0], b![0]),", "if (e.name === \"min\") return [bmax(a[0], b![0]),"),
  m("r32-max", ["R32"], "R32: the upper bound of max as of min", "bmax(a[1], b![1])];", "bmin(a[1], b![1])];"),
  m("r32-round-div", ["R32"], "R32: the bounds of round_div without the rounding's 1", "return [-(mag(a) + BigInt(1)), mag(a) + BigInt(1)];", "return [-mag(a), mag(a)];"),
  m("r33-add", ["R33"], "R33: the upper bound of a sum without the right operand's", "if (e.op === \"+\") return [a[0] + b[0], a[1] + b[1]];", "if (e.op === \"+\") return [a[0] + b[0], a[1]];"),
  m("r33-sub", ["R33"], "R33: the lower bound of a difference with the wrong end of the right operand", "if (e.op === \"-\") return [a[0] - b[1], a[1] - b[0]];", "if (e.op === \"-\") return [a[0] - b[0], a[1] - b[0]];"),
  m("r33-div", ["R33"], "R33: the bounds of a quotient without the negative end", "if (e.op === \"/\") return [-mag(a), mag(a)];", "if (e.op === \"/\") return [BigInt(0), mag(a)];"),
  m("r33-mod", ["R33"], "R33: the bounds of a remainder without the negative end", "const m = bmin(mag(a), mag(b)); return [-m, m];", "const m = bmin(mag(a), mag(b)); return [BigInt(0), m];"),
  m("r36-date-cmp", ["R36"], "R36: two dates compared with the operator reversed", "return `dateBin(${q(e.op)}, ${l}, ${r},",
    "return `dateBin(${q(({ \"<\": \">\", \">\": \"<\", \"<=\": \">=\", \">=\": \"<=\" } as Record<string, string>)[e.op] ?? e.op)}, ${l}, ${r},"),
  m("r37-default", ["R37"], "R37: a calendar function's absent second argument as 1", "${args[1] === undefined ? \"0\" :", "${args[1] === undefined ? \"1\" :"),
  m("r38-none", ["R38"], "R38: an instant compared with none, the test reversed", `${NONE_TEST}            return \`x.test(`,
    "return `((${expr(t)}) ${e.op === \"==\" ? \"!==\" : \"===\"} null)`;\n            }\n            return `x.test("),
  m("r40-none", ["R40"], "R40: a timeline value compared with none, the test reversed", `${NONE_TEST}            return \`x.lineTest(`,
    "return `((${expr(t)}) ${e.op === \"==\" ? \"!==\" : \"===\"} null)`;\n            }\n            return `x.lineTest("),
  m("r47-none", ["R47"], "R47: an instant variable assigned none stores 0", "const val = e.k === \"none\" ? \"null\"", "const val = e.k === \"none\" ? \"0\""),
  m("r52-entry", ["R52"], "R52: a field set on an absent entry not refused (entryIf for entryOf)",
    "body.push(`${ind}  const e = entryOf(v[${q(s.map)}] as any, k, ${q(s.map)}, ${where});`);", "body.push(`${ind}  const e = entryIf(v[${q(s.map)}] as any, k);`);"),
  m("r59-where", ["R59"], "R59: the timer of a date started without the line", "${js({ name, g, a, n, off })}, ${where});`);", "${js({ name, g, a, n, off })}, \"\");`);"),
  m("r63-runtime", ["R63"], "R63: the module imports another runtime", "} from ${q(runtime)};`;", "} from ${q(runtime + \"/index.js\")};`;"),
  m("r64-types", ["R64"], "R64: the type data declared in the reverse order", "const decl = types.map((t, i) => `const T${i}: RType = ${t};`);", "const decl = types.map((t, i) => `const T${types.length - 1 - i}: RType = ${t};`);"),
  m("r69-unchecked", ["R69"], "R69: a read's value checked against another type than the read's",
    "checkRead(${typeRef(read.type)},", "checkRead(${typeRef({ k: \"int\", lo: -99, hi: 99 })},"),
  m("r69-params", ["R69"], "R69: a read's parameter taken from the wrong place", "params: r.params.map((p) => p.name), body: [] }, r])", "params: r.params.map((p) => p.name).reverse(), body: [] }, r])"),
  m("r68-params", ["R68"], "R68: a handler's parameters reordered", "${q(key)}: (v, a, x) => {", "${q(key)}: (v, x, a) => {"),
];

/** The program of G1 or G4 that must refuse each mutation, and what the validator's finding there begins with (the rule that it names, or `subset`): the
 *  rule of a finding is where the wrong code no longer matches, so it may be another one than the mutation's own */
export const FOUND: Record<string, readonly [program: string, finding: string]> = {
  "enum-tostring": ["cases/enum-tostring", "R6.enum"],
  "ordered-none": ["cases/frontend-dates", "R46"],
  "big-arg": ["examples/guarded-release/component-cached-grant.viz", "R6.param"],
  "safe-always": ["cases/arithmetic", "R10"],
  "bounds-mul": ["own/product-corners", "R11"],
  "bounds-sum": ["own/sum-capacity", "R9"],
  "send-key-order": ["examples/order-lease/component-latest-value.viz", "subset"],
  "for-live": ["cases/collections", "R55"],
  "istime-field": ["own/instant-fields", "R39"],
  "loose-neq": ["examples/guarded-release/component-cached-grant.viz", "subset"],
  "round-mode": ["examples/prorated-refund/component-ceil-extra-day.viz", "R18"],
  "where-off-by-one": ["examples/cart/component-late-timer.viz", "R46"],
  "put-timers": ["cases/entry-time", "R51"],
  "and-or": ["examples/cart/component-late-timer.viz", "R22"],
  "else-swap": ["examples/cart/component-late-timer.viz", "R56"],
  "date-plain-add": ["examples/daily-cutoff/component-next-van.viz", "R36"],
  "lt-le": ["examples/queue-worker/component.viz", "R19"],
  "init-int": ["examples/cart/component-late-timer.viz", "R67"],
  "key-type": ["examples/cart/component-late-timer.viz", "R25.key"],
  "ord-plain": ["cases/frontend-dates", "R34"],
  "entry-cancel-absent": ["cases/entry-time", "R62"],
  "sum-where-dropped": ["examples/cart/component-late-timer.viz", "R29"],
  "m2-a-arg": ["cases/big-arg", "R24"],
  "m2-b-calendar": ["examples/daily-cutoff/component-next-van.viz", "R8"],
  "m2-c-date": ["examples/daily-cutoff/component-next-van.viz", "R36"],
  "m2-d-negation": ["cases/arithmetic", "R14.plain"],
  "m2-d-product": ["cases/arithmetic", "R11"],
  "m2-e-start": ["examples/cart/component-late-timer.viz", "R57"],
  "m2-e2-arm": ["cases/entry-time", "R61"],
  "m2-f-line": ["examples/htlc-deadline/component-assumes-growth.viz", "R41"],
  "m2-k-ref": ["cases/booking", "R45.ref"],
  "f1-guard": ["cases/po17-f1-operand-beyond", "R10"],
  "r3-none": ["examples/guarded-release/component-cached-grant.viz", "subset"],
  "r6-param": ["examples/cart/component-late-timer.viz", "R6.param"],
  "r7-fresh": ["examples/order-lease/component-latest-value.viz", "R7"],
  "r12-div": ["cases/arithmetic", "R12"],
  "r15-min": ["cases/arithmetic", "R15"],
  "r21-not": ["examples/htlc-deadline/component-assumes-growth.viz", "R21"],
  "r26-in-kind": ["examples/cart/component-late-timer.viz", "R26"],
  "r28-any-all": ["cases/collections", "R28"],
  "r39-op": ["cases/booking", "R45.ref"],
  "r45-shift-sign": ["cases/booking", "R4"],
  "r48-line-store": ["cases/po17-f-timeline-where", "R48.store"],
  "r49-send-arg": ["cases/calendar-domain", "R49"],
  "r53-remove": ["cases/collections", "R53"],
  "r54-add-max": ["cases/collections", "R54"],
  "r57-after": ["examples/cart/component-late-timer.viz", "R4"],
  "r60-cancel": ["examples/cart/component-late-timer.viz", "R60"],
  "r65-service": ["examples/cart/component-late-timer.viz", "R65"],
  "r66-timers": ["examples/cart/component-late-timer.viz", "R66"],
  "r1-int": ["examples/cart/component-late-timer.viz", "R1"],
  "r2-bool": ["examples/cart/component-late-timer.viz", "R2"],
  "r4-dur": ["examples/cart/component-late-timer.viz", "R4"],
  "r5-date": ["examples/daily-cutoff/component-next-van.viz", "R5"],
  "r8-today": ["examples/daily-cutoff/component-next-van.viz", "R8"],
  "r9-iadd": ["cases/arithmetic", "R9"],
  "r10-isub": ["cases/arithmetic", "R10"],
  "r10-plain-swap": ["examples/prorated-refund/component-ceil-extra-day.viz", "R1"],
  "r11-imul": ["cases/arithmetic", "R11"],
  "r13-mod": ["cases/arithmetic", "R13"],
  "r16-max": ["cases/arithmetic", "R16"],
  "r17-abs": ["cases/arithmetic", "R17"],
  "r23-or": ["examples/cart/component-late-timer.viz", "R23"],
  "r27-size": ["cases/collections", "R27"],
  "r30-range": ["cases/arithmetic", "R11"],
  "r30-loop": ["own/bound-edges", "R9"],
  "r31-field": ["own/sum-capacity", "R9"],
  "r31-size": ["own/bound-edges", "R9"],
  "r31-count": ["own/bound-edges", "R9"],
  "r32-neg": ["own/bound-edges", "R10"],
  "r32-abs": ["own/bound-edges", "R9"],
  "r32-min": ["own/bound-edges", "R10"],
  "r32-max": ["own/bound-edges", "R9"],
  "r32-round-div": ["own/bound-edges", "R9"],
  "r33-add": ["cases/po17-f1-operand-beyond", "R10"],
  "r33-sub": ["own/bound-edges", "R10"],
  "r33-div": ["own/bound-edges", "R10"],
  "r33-mod": ["own/bound-edges", "R10"],
  "r36-date-cmp": ["examples/daily-cutoff/component-next-van.viz", "R36"],
  "r37-default": ["examples/daily-cutoff/component-next-van.viz", "R37"],
  "r38-none": ["cases/booking", "R38"],
  "r40-none": ["examples/htlc-deadline/component-assumes-growth.viz", "R40"],
  "r47-none": ["own/none-and-now", "R47.none"],
  "r52-entry": ["examples/cart/component-late-timer.viz", "R52"],
  "r59-where": ["examples/daily-cutoff/component-next-van.viz", "R59"],
  "r63-runtime": ["examples/cart/component-late-timer.viz", "R63"],
  "r64-types": ["examples/cart/component-late-timer.viz", "R25.key"],
  "r69-unchecked": ["examples/cart/component-late-timer.viz", "R69"],
  "r69-params": ["own/two-parameters", "R6.param"],
  "r68-params": ["examples/cart/component-late-timer.viz", "R68"],
};

/** Writes the generator with `mu` applied into `dir`, its imports pointing at the sources; returns its path. */
/** A copy of the package's sources with `mu` applied to its generator, for running `viz gen` with a mutated
 *  generator in a process of its own (no loader hook, so any Node the package supports): returns the copy's cli.ts. */
export function writeMutantSources(dir: string, mu: Mutation): string {
  const src = fs.readFileSync(GENERATOR, "utf8");
  const n = src.split(mu.from).length - 1;
  if (n !== 1) throw new Error(`mutation ${mu.name}: the text to replace occurs ${n} times in src/gen/ts.ts`);
  const out = src.replace(mu.from, () => mu.to);
  checkNames(mu.name, "gen/ts.ts", src, out);
  const root = path.join(dir, `src-${mu.name}`);
  fs.cpSync(path.join(pkgDir, "src"), root, { recursive: true });
  fs.writeFileSync(path.join(root, "gen", "ts.ts"), out);
  return path.join(root, "cli.ts");
}

export function writeMutant(dir: string, mu: Mutation): string {
  const src = fs.readFileSync(GENERATOR, "utf8");
  const n = src.split(mu.from).length - 1;
  if (n !== 1) throw new Error(`mutation ${mu.name}: the text to replace occurs ${n} times in src/gen/ts.ts`);
  const at = (rel: string) => pathToFileURL(path.join(pkgDir, "src", rel)).href, text = src.replace(mu.from, () => mu.to);
  checkNames(mu.name, "gen/ts.ts", src, text);
  const out = text
    .replace(`from "../lang/ast.js"`, `from ${JSON.stringify(at("lang/ast.js"))}`)
    .replace(`from "../lang/typecheck.js"`, `from ${JSON.stringify(at("lang/typecheck.js"))}`)
    .replace(`from "./model.js"`, `from ${JSON.stringify(at("gen/model.js"))}`)
    .replace(`from "../version.js"`, `from ${JSON.stringify(at("version.js"))}`);
  const file = path.join(dir, `ts-${mu.name}.ts`);
  fs.writeFileSync(file, out);
  return file;
}
