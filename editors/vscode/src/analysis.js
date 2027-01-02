// What the extension knows about VIZ files, without the editor: what a file declares, its syntax and
// type errors, and where a check result belongs in the component. Positions here are 0-based.
"use strict";
const { parse, lex, buildModel, LangError } = require("./checker.js");

const ID = "[A-Za-z_][A-Za-z0-9_]*";
const ARGS = "(?:\\s*\\((?:[^()]|\\([^()]*\\))*\\))?";
const RE = {
  component: new RegExp(`component\\s+${ID}(?:\\s+for\\s+${ID})?`),
  handler: new RegExp(`on\\s+${ID}\\s*[?!]\\s*${ID}${ARGS}`),
  send: new RegExp(`send\\s+${ID}\\s*!\\s*${ID}${ARGS}`),
  property: new RegExp(`property\\s+${ID}`),
  goal: new RegExp(`goal\\s+${ID}`),
};

/**
 * What a file declares: { role: "component", name, service } | { role: "service", name } | { role: "none" }.
 * `program` is the parsed file, or null when it has a syntax error (the role then comes from the tokens).
 */
function outline(text) {
  let program = null;
  try {
    program = parse(text);
  } catch (e) {
    if (!(e instanceof LangError)) throw e;
  }
  if (program) {
    const comp = program.decls.find((d) => d.kind === "component");
    if (comp) return { role: "component", name: comp.name, service: comp.service, program };
    const svc = program.decls.find((d) => d.kind === "service");
    if (svc) return { role: "service", name: svc.name, program };
    return { role: "none", program };
  }
  let toks = null;
  try {
    toks = lex(text);
  } catch {
    // a character outside the language: read the declarations from the text instead
  }
  if (toks) {
    const id = (i) => toks[i] && toks[i].kind === "id";
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].v === "component" && id(i + 1) && toks[i + 2] && toks[i + 2].v === "for" && id(i + 3)) {
        return { role: "component", name: toks[i + 1].v, service: toks[i + 3].v, program: null };
      }
    }
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].v === "service" && id(i + 1)) return { role: "service", name: toks[i + 1].v, program: null };
    }
    return { role: "none", program: null };
  }
  const bare = text.replace(/\/\*[\s\S]*?(\*\/|$)|\/\/.*/g, " ");
  const c = new RegExp(`\\bcomponent\\s+(${ID})\\s+for\\s+(${ID})`).exec(bare);
  if (c) return { role: "component", name: c[1], service: c[2], program: null };
  const s = new RegExp(`\\bservice\\s+(${ID})`).exec(bare);
  if (s) return { role: "service", name: s[1], program: null };
  return { role: "none", program: null };
}

/** True when the text declares `service <name>`. */
function declaresService(text, name) {
  const o = outline(text);
  return o.role === "service" && o.name === name;
}

/** A range that starts at a 0-based position: the text that `re` matches there, else the word there. */
function rangeAt(text, line, col, re) {
  const l = text.split("\n")[line] ?? "";
  let len = 0;
  if (re) {
    const r = new RegExp(re.source, "y");
    r.lastIndex = col;
    const m = r.exec(l);
    if (m) len = m[0].length;
  }
  if (!len) {
    const w = /[A-Za-z0-9_]+|\S/y;
    w.lastIndex = col;
    const m = w.exec(l);
    len = m ? m[0].length : 1;
  }
  return { line, col, endLine: line, endCol: col + len };
}

/** A checker error (LangError, 1-based) as a problem with a range in its own file. */
function problem(e, text) {
  const line = e.loc.line - 1;
  const col = e.loc.col - 1;
  return { phase: e.phase, file: e.file, message: e.message, range: rangeAt(text, line, col) };
}

/** Syntax and type errors of a file read on its own (a service is typechecked alone). */
function ownProblems(text) {
  let program;
  try {
    program = parse(text, "service");
  } catch (e) {
    if (e instanceof LangError) return [problem(e, text)];
    throw e;
  }
  if (!program.decls.some((d) => d.kind === "service")) return [];
  try {
    buildModel(program, null);
    return [];
  } catch (e) {
    if (e instanceof LangError) return [problem(e, text)];
    throw e;
  }
}

/**
 * Syntax and type errors of a component, typechecked with its service when there is one.
 * Returns { own, service, pair }: `own` are the component's errors; `service` is an error of the service
 * read alone (positions in the service); `pair` is an error that only the two files together have and
 * that the checker places in the service.
 */
function componentProblems(componentText, serviceText) {
  let comp;
  try {
    comp = parse(componentText, "component");
  } catch (e) {
    if (e instanceof LangError) return { own: [problem(e, componentText)], service: null, pair: null };
    throw e;
  }
  if (serviceText == null) return { own: [], service: null, pair: null };
  let spec;
  try {
    spec = parse(serviceText, "service");
    buildModel(spec, null);
  } catch (e) {
    if (e instanceof LangError) return { own: [], service: problem(e, serviceText), pair: null };
    throw e;
  }
  try {
    buildModel(spec, comp);
    return { own: [], service: null, pair: null };
  } catch (e) {
    if (!(e instanceof LangError)) throw e;
    if (e.file === "service") return { own: [], service: null, pair: problem(e, serviceText) };
    return { own: [problem(e, componentText)], service: null, pair: null };
  }
}

function sendsIn(stmts, out = []) {
  for (const s of stmts) {
    if (s.k === "send") out.push(s);
    if (s.k === "if") {
      sendsIn(s.then, out);
      sendsIn(s.else, out);
    }
  }
  return out;
}

function show(v) {
  return v === null ? "none" : String(v);
}

/** One step of a counterexample on one line. */
function stepText(s) {
  let t = `step ${s.step}: ${s.action}`;
  if (s.events && s.events.length) t += ` [${s.events.join(", ")}]`;
  if (s.externals && s.externals.length) t += ` (${s.externals.map((x) => `${x.call} = ${x.result}`).join(", ")})`;
  return t;
}

const AT_SEND = new Set(["property", "send_outside_protocol", "queue_full", "runtime_error"]);

/**
 * Where a violation belongs in the component, and what to show beside it.
 * Returns { range, related: [{ file: "component" | "service", range, message }] }.
 * The handler comes from the first event of the last step, the culprit from its last event; a send is
 * marked only when the handler has exactly one statement that sends the culprit (no loops: a statement
 * runs at most once per handler run). Otherwise the handler, or the component declaration, is marked.
 */
function locateViolation(result, componentText, serviceText) {
  const cprog = parse(componentText, "component");
  const comp = cprog.decls.find((d) => d.kind === "component");
  const header = rangeAt(componentText, comp.loc.line - 1, comp.loc.col - 1, RE.component);
  const at = (loc, re) => rangeAt(componentText, loc.line - 1, loc.col - 1, re);
  const handlerOf = (ev) => {
    const m = new RegExp(`^(${ID})\\?(${ID})$`).exec(ev || "");
    return m ? comp.handlers.find((h) => h.port === m[1] && h.msg === m[2]) : undefined;
  };

  const steps = result.steps || [];
  const last = steps[steps.length - 1];
  const events = (last && last.events) || [];
  const related = [];
  let range = header;

  const handler = AT_SEND.has(result.kind) ? handlerOf(events[0]) : undefined;
  if (handler) {
    range = at(handler.loc, RE.handler);
    const culprit = new RegExp(`^(${ID})!(${ID})$`).exec(events.length > 1 ? events[events.length - 1] : "");
    if (culprit && result.kind !== "runtime_error") {
      const sends = sendsIn(handler.body).filter((s) => s.port === culprit[1] && s.msg === culprit[2]);
      if (sends.length === 1) range = at(sends[0].loc, RE.send);
      else for (const s of sends) related.push({ file: "component", range: at(s.loc, RE.send), message: `one of the statements that send ${culprit[0]}` });
    }
    if (result.kind === "runtime_error") {
      const m = /\(line (\d+)\)/.exec(result.detail || "");
      const line = m ? Number(m[1]) - 1 : -1;
      const l = componentText.split("\n")[line];
      if (l !== undefined && l.trim()) {
        const col = l.length - l.trimStart().length;
        range = { line, col, endLine: line, endCol: l.trimEnd().length };
      }
    }
  }

  let sprog = null;
  try {
    sprog = serviceText == null ? null : parse(serviceText, "service");
  } catch {
    sprog = null;
  }
  const svc = sprog && sprog.decls.find((d) => d.kind === "service");
  if (svc && result.property) {
    const p = svc.properties.find((x) => x.name === result.property);
    if (p) related.push({ file: "service", range: rangeAt(serviceText, p.loc.line - 1, p.loc.col - 1, RE.property), message: `property ${p.name}` });
  }
  if (svc && result.kind === "unreachable_goal") {
    const m = /goal '([^']+)'/.exec(result.detail || "");
    const g = m && svc.goals.find((x) => x.name === m[1]);
    if (g) related.push({ file: "service", range: rangeAt(serviceText, g.loc.line - 1, g.loc.col - 1, RE.goal), message: `goal ${g.name}` });
  }
  for (const s of steps) {
    const h = s.events && s.events.length ? handlerOf(s.events[0]) : undefined;
    related.push({ file: "component", range: h ? at(h.loc, RE.handler) : header, message: stepText(s) });
  }
  return { range, related };
}

/** The range of the component declaration (`component Name for Service`), or the first line. */
function componentHeader(componentText) {
  const o = outline(componentText);
  if (o.program) {
    const comp = o.program.decls.find((d) => d.kind === "component");
    if (comp) return rangeAt(componentText, comp.loc.line - 1, comp.loc.col - 1, RE.component);
  }
  const lines = componentText.split("\n");
  const i = lines.findIndex((l) => /\bcomponent\b/.test(l));
  const line = i < 0 ? 0 : i;
  const col = i < 0 ? 0 : lines[i].indexOf("component");
  return rangeAt(componentText, line, col, RE.component);
}

/** What a proof rests on and the program does not say, one text each (`assumes` of `viz check`). */
function assumed(result) {
  return (result.assumes || []).map((a) => a.text);
}

/**
 * The warnings that come with a result, whatever it is: [{ message, code, related }]. They belong to the
 * component; `related` has the place in the service of the property that a warning names, when there is one.
 */
function warningsOf(result, serviceText) {
  const codes = result.warning_codes || [];
  return (result.warnings || []).map((message, i) => {
    const { code, values = {} } = codes[i] || {};
    const svc = serviceText != null && values.property !== undefined ? outline(serviceText).program : null;
    const p = svc && svc.decls.find((d) => d.kind === "service").properties.find((x) => x.name === values.property);
    return { message, code, related: p ? [{ file: "service", range: rangeAt(serviceText, p.loc.line - 1, p.loc.col - 1, RE.property), message: `property ${p.name}` }] : [] };
  });
}

/** A check result as text for the output channel. */
function formatResult(result) {
  const out = [];
  const head = result.kind ? `${result.result} (${result.kind}${result.property ? `: ${result.property}` : ""})` : result.result;
  out.push(`result: ${head}`);
  if (result.detail) out.push(result.detail);
  if (result.reason) out.push(result.reason);
  if (result.errors) for (const e of result.errors) out.push(`${e.file || "?"}:${e.line}:${e.column} ${e.phase} error: ${e.message}`);
  if (result.states !== undefined) out.push(`states: ${result.states}${result.transitions !== undefined ? `, transitions: ${result.transitions}` : ""}${result.max_states !== undefined ? ` (budget ${result.max_states})` : ""}`);
  if (result.properties && result.properties.length) out.push(`properties: ${result.properties.length} kept`);
  if (result.goals && result.goals.length) out.push(`goals: ${result.goals.join(", ")}`);
  if (result.abstractions && result.abstractions.length) out.push(`abstractions: ${result.abstractions.join("; ")}`);
  for (const f of result.faults || []) out.push(`under the faults: ${f.text}`);
  for (const a of assumed(result)) out.push(`assuming: ${a}`);
  if (result.steps && result.steps.length) {
    out.push("counterexample:");
    for (const s of result.steps) {
      out.push(`  ${stepText(s)}`);
      const vars = Object.entries(s.variables || {});
      if (vars.length) out.push(`      variables: ${vars.map(([k, v]) => `${k} = ${show(v)}`).join(", ")}`);
      const prot = Object.entries(s.protocol || {});
      if (prot.length) out.push(`      protocol: ${prot.map(([k, v]) => `${k} ${v}`).join(", ")}`);
      for (const [k, v] of Object.entries(s.in_flight || {})) out.push(`      in flight ${k}: ${v.join(", ")}`);
    }
  }
  for (const w of warningsOf(result, null)) out.push(`warning [${w.code}]: ${w.message}`);
  return out.join("\n");
}

module.exports = { outline, declaresService, rangeAt, ownProblems, componentProblems, locateViolation, componentHeader, formatResult, assumed, warningsOf, stepText, RE };
