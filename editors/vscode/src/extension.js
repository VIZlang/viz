// VS Code side of the VIZ extension: syntax and type errors while you type, and the result of
// `viz check` (proof, counterexample or stop) when a component is opened or saved.
"use strict";
const vscode = require("vscode");
const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const PAIRS_KEY = "viz.servicePairs";
const MAX_RUNNING = 2;

/** @type {import("./analysis.js") | null} */
let analysis = null;
let staticDiags, checkDiags, output, status, context;
const timers = new Map(); // uri -> debounce timer
const runs = new Map(); // component uri -> { child, timer, stopped }
const queue = new Map(); // component uri -> pending job (the latest request wins)
const verdicts = new Map(); // uri -> { text, tooltip }
const pairedService = new Map(); // component uri -> service uri, from the last analysis

function isViz(doc) {
  return doc && doc.languageId === "viz";
}

function cfg() {
  const c = vscode.workspace.getConfiguration("viz");
  return { maxStates: c.get("maxStates", 1000000), timeoutSeconds: c.get("timeoutSeconds", 60) };
}

function toRange(r) {
  return new vscode.Range(r.line, r.col, r.endLine, r.endCol);
}

function openDoc(uri) {
  const key = uri.toString();
  return vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
}

/** The text of a file: the editor's buffer when it is open, else the file on disk. */
function textOf(uri) {
  const d = openDoc(uri);
  if (d) return d.getText();
  try {
    return fs.readFileSync(uri.fsPath, "utf8");
  } catch {
    return null;
  }
}

function setVerdict(uri, text, tooltip) {
  verdicts.set(uri.toString(), { text, tooltip });
  refreshStatus();
}

function refreshStatus() {
  const ed = vscode.window.activeTextEditor;
  if (!ed || !isViz(ed.document)) {
    status.hide();
    return;
  }
  const v = verdicts.get(ed.document.uri.toString());
  status.text = v ? v.text : "VIZ";
  status.tooltip = v ? v.tooltip : "VIZ";
  status.show();
}

// ------------------------------------------------------------------ pairing

/** Files next to `uri` that may hold VIZ: *.viz and files with the same extension as `uri`. */
function siblings(uri) {
  const dir = path.dirname(uri.fsPath);
  const ext = path.extname(uri.fsPath);
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith(".viz") || (ext && n.endsWith(ext)))
    .map((n) => path.join(dir, n))
    .filter((p) => p !== uri.fsPath)
    .sort()
    .map((p) => vscode.Uri.file(p));
}

/**
 * The service of a component: the file chosen with "VIZ: Choose Service for This Component", else the
 * only file in the same folder that declares `service <name>`.
 * Returns { uri, text } or { candidates: Uri[] } when there is none or more than one.
 */
function findService(compUri, serviceName) {
  const pairs = context.workspaceState.get(PAIRS_KEY, {});
  const chosen = pairs[compUri.toString()];
  if (chosen) {
    const u = vscode.Uri.parse(chosen);
    const t = textOf(u);
    if (t != null && analysis.declaresService(t, serviceName)) return { uri: u, text: t };
  }
  const found = [];
  for (const u of siblings(compUri)) {
    const t = textOf(u);
    if (t != null && analysis.declaresService(t, serviceName)) found.push({ uri: u, text: t });
  }
  if (found.length === 1) return found[0];
  return { candidates: found.map((f) => f.uri) };
}

// ------------------------------------------------------------------ syntax and type errors

function diag(range, message, severity, code) {
  const d = new vscode.Diagnostic(toRange(range), message, severity);
  d.source = "viz";
  if (code) d.code = code;
  return d;
}

/**
 * Reads a file and publishes its syntax and type errors. For a component, also finds its service.
 * Returns { role, service?: { uri, text }, blocked: boolean } (blocked: the component cannot be checked).
 */
function analyzeStatic(uri, text) {
  const o = analysis.outline(text);
  if (o.role !== "component") {
    const ps = analysis.ownProblems(text);
    staticDiags.set(uri, ps.map((p) => diag(p.range, p.message, vscode.DiagnosticSeverity.Error, p.phase)));
    if (o.role === "service") setVerdict(uri, `VIZ: service ${o.name}`, "A service file. Its components are checked when they are opened or saved.");
    return { role: o.role, blocked: true };
  }
  const header = analysis.componentHeader(text);
  const svc = uri.scheme === "file" ? findService(uri, o.service) : { candidates: [] };
  if (!svc.uri) {
    pairedService.delete(uri.toString());
    const own = analysis.componentProblems(text, null).own;
    const ds = own.map((p) => diag(p.range, p.message, vscode.DiagnosticSeverity.Error, p.phase));
    const names = svc.candidates.map((u) => path.basename(u.fsPath)).join(", ");
    const msg = svc.candidates.length
      ? `${svc.candidates.length} files in this folder declare service ${o.service} (${names}). Run "VIZ: Choose Service for This Component" to pick one.`
      : `No file in this folder declares service ${o.service}. Run "VIZ: Choose Service for This Component" to pick it, and the component will be checked.`;
    ds.push(diag(header, msg, vscode.DiagnosticSeverity.Information, "no-service"));
    staticDiags.set(uri, ds);
    setVerdict(uri, "$(circle-slash) VIZ: no service", msg);
    return { role: "component", blocked: true };
  }
  pairedService.set(uri.toString(), svc.uri.toString());
  const r = analysis.componentProblems(text, svc.text);
  const ds = r.own.map((p) => diag(p.range, p.message, vscode.DiagnosticSeverity.Error, p.phase));
  const svcName = path.basename(svc.uri.fsPath);
  if (r.service) {
    const d = diag(header, `The service ${svcName} has an error, so this component cannot be checked: ${r.service.message}`, vscode.DiagnosticSeverity.Warning, "service-error");
    d.relatedInformation = [new vscode.DiagnosticRelatedInformation(new vscode.Location(svc.uri, toRange(r.service.range)), r.service.message)];
    ds.push(d);
    staticDiags.set(svc.uri, [diag(r.service.range, r.service.message, vscode.DiagnosticSeverity.Error, r.service.phase)]);
  } else if (!openDoc(svc.uri)) {
    staticDiags.delete(svc.uri);
  }
  if (r.pair) {
    const d = diag(header, `${r.pair.message} (in ${svcName}, line ${r.pair.range.line + 1}, with this component)`, vscode.DiagnosticSeverity.Error, r.pair.phase);
    d.relatedInformation = [new vscode.DiagnosticRelatedInformation(new vscode.Location(svc.uri, toRange(r.pair.range)), r.pair.message)];
    ds.push(d);
  }
  staticDiags.set(uri, ds);
  const blocked = Boolean(r.own.length || r.service || r.pair);
  if (blocked) setVerdict(uri, "$(error) VIZ: errors", "Fix the syntax and type errors to check the component.");
  return { role: "component", service: svc, blocked };
}

/** True when the file has no unsaved edits (or is not open). */
function clean(uri) {
  const d = openDoc(uri);
  return !d || !d.isDirty;
}

/**
 * Re-reads a file shortly after an edit. When the edit leaves it, and its service, as saved (undo or
 * revert to the saved text), the check runs again as after a save.
 */
function scheduleStatic(doc) {
  const key = doc.uri.toString();
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      if (!openDoc(doc.uri)) return;
      safely(() => {
        const st = analyzeStatic(doc.uri, doc.getText());
        if (!clean(doc.uri)) return;
        if (st.role === "component" && !st.blocked && clean(st.service.uri)) requestCheck(doc.uri);
        if (st.role === "service") for (const c of componentsOf(doc.uri)) if (clean(c.uri)) requestCheck(c.uri);
      });
    }, 250),
  );
}

// ------------------------------------------------------------------ checks

function stop(key) {
  queue.delete(key);
  const r = runs.get(key);
  if (r) {
    r.stopped = true;
    clearTimeout(r.timer);
    r.child.kill();
    runs.delete(key);
  }
}

/** Asks for a check of the component at `uri` (its buffer if open, else the file). */
function requestCheck(uri) {
  const key = uri.toString();
  stop(key);
  queue.set(key, uri);
  pump();
}

function pump() {
  while (runs.size < MAX_RUNNING && queue.size) {
    const [key, uri] = queue.entries().next().value;
    queue.delete(key);
    safely(() => start(key, uri));
  }
}

function start(key, uri) {
  const text = textOf(uri);
  if (text == null) return;
  const st = analyzeStatic(uri, text);
  if (st.role !== "component" || st.blocked) {
    checkDiags.delete(uri);
    return;
  }
  const doc = openDoc(uri);
  const version = doc ? doc.version : null;
  const svc = st.service;
  const { maxStates, timeoutSeconds } = cfg();
  const label = `${path.basename(uri.fsPath)} against ${path.basename(svc.uri.fsPath)}`;
  setVerdict(uri, "$(sync~spin) VIZ: checking", `Checking ${label}`);

  const child = cp.spawn(process.execPath, [path.join(__dirname, "check-runner.js")], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const run = { child, stopped: false, timedOut: false, timer: null };
  runs.set(key, run);
  run.timer = setTimeout(() => {
    run.timedOut = true;
    child.kill();
  }, timeoutSeconds * 1000);
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (c) => (out += c));
  child.stderr.setEncoding("utf8").on("data", (c) => (err += c));
  child.on("error", (e) => {
    err += String(e);
  });
  child.on("close", (code) => {
    clearTimeout(run.timer);
    if (runs.get(key) === run) runs.delete(key);
    pump();
    if (run.stopped) return;
    const now = openDoc(uri);
    if (version !== null && (!now || now.version !== version)) return; // edited meanwhile: the result is stale
    const header = analysis.componentHeader(text);
    if (run.timedOut) {
      checkDiags.set(uri, [diag(header, `The check stopped after ${timeoutSeconds} s without a verdict (setting viz.timeoutSeconds).`, vscode.DiagnosticSeverity.Warning, "stopped")]);
      setVerdict(uri, "$(warning) VIZ: stopped", `No verdict: the check took more than ${timeoutSeconds} s.`);
      output.appendLine(`\n=== ${label}\nstopped after ${timeoutSeconds} s, no verdict`);
      return;
    }
    let result;
    try {
      result = JSON.parse(out);
    } catch {
      checkDiags.set(uri, [diag(header, `The checker failed (exit code ${code}). See the VIZ output.`, vscode.DiagnosticSeverity.Error, "checker-failed")]);
      setVerdict(uri, "$(error) VIZ: checker failed", "See the VIZ output.");
      output.appendLine(`\n=== ${label}\nthe checker failed (exit code ${code}):\n${err}`);
      return;
    }
    output.appendLine(`\n=== ${label}\n${analysis.formatResult(result)}`);
    publish(uri, text, svc, result, header, maxStates);
  });
  child.stdin.end(JSON.stringify({ service: svc.text, component: text, maxStates }));
}

function publish(uri, text, svc, result, header, maxStates) {
  const W = vscode.DiagnosticSeverity;
  const link = (related) => related.map(
    (r) => new vscode.DiagnosticRelatedInformation(new vscode.Location(r.file === "service" ? svc.uri : uri, toRange(r.range)), r.message),
  );
  // a warning changes no verdict, and comes with any
  const warned = analysis.warningsOf(result, svc.text).map((w) => {
    const d = diag(header, w.message, W.Warning, w.code);
    d.relatedInformation = link(w.related);
    return d;
  });
  if (result.result === "proved") {
    checkDiags.set(uri, warned);
    const rests = analysis.assumed(result);
    setVerdict(uri, "$(pass) VIZ: proved", [`Proved: ${result.states} states, ${(result.properties || []).length} properties, ${(result.goals || []).length} goals.`, ...rests.map((a) => `Assuming: ${a}`)].join("\n"));
    return;
  }
  if (result.result === "inconclusive") {
    const msg = `No verdict: ${result.reason} In the editor, the budget is the setting viz.maxStates (now ${maxStates}).`;
    checkDiags.set(uri, [diag(header, msg, W.Warning, "inconclusive"), ...warned]);
    setVerdict(uri, "$(warning) VIZ: inconclusive", msg);
    return;
  }
  if (result.result === "error") {
    // The editor found no error before the check, so the files changed on disk meanwhile.
    const e = (result.errors || [])[0] || { message: "error", line: 1, column: 1 };
    const range = e.file === "component" ? analysis.rangeAt(text, e.line - 1, e.column - 1) : header;
    checkDiags.set(uri, [diag(range, e.message, W.Error, e.phase)]);
    setVerdict(uri, "$(error) VIZ: errors", e.message);
    return;
  }
  const loc = analysis.locateViolation(result, text, svc.text);
  const d = diag(loc.range, result.detail, W.Error, result.kind);
  d.relatedInformation = link(loc.related);
  checkDiags.set(uri, [d, ...warned]);
  setVerdict(uri, "$(error) VIZ: violation", `${result.kind}: ${result.detail}`);
}

/** The components open in the editor whose service is `serviceUri`. */
function componentsOf(serviceUri) {
  const key = serviceUri.toString();
  return vscode.workspace.textDocuments.filter((d) => isViz(d) && pairedService.get(d.uri.toString()) === key);
}

// ------------------------------------------------------------------ commands

async function cmdCheck() {
  const ed = vscode.window.activeTextEditor;
  if (!ed || !isViz(ed.document)) return;
  const doc = ed.document;
  const o = analysis.outline(doc.getText());
  output.show(true);
  if (o.role === "component") {
    requestCheck(doc.uri);
    return;
  }
  if (o.role === "service" && doc.uri.scheme === "file") {
    const comps = siblings(doc.uri).filter((u) => {
      const t = textOf(u);
      const c = t == null ? null : analysis.outline(t);
      return c && c.role === "component" && c.service === o.name;
    });
    if (!comps.length) vscode.window.showInformationMessage(`No component for service ${o.name} in this folder.`);
    for (const u of comps) requestCheck(u);
  }
}

async function cmdChooseService() {
  const ed = vscode.window.activeTextEditor;
  if (!ed || !isViz(ed.document) || ed.document.uri.scheme !== "file") return;
  const doc = ed.document;
  const o = analysis.outline(doc.getText());
  if (o.role !== "component") {
    vscode.window.showInformationMessage("This file does not declare a component.");
    return;
  }
  const ext = path.extname(doc.uri.fsPath);
  const glob = ext && ext !== ".viz" ? `**/*.{viz,${ext.slice(1)}}` : "**/*.viz";
  const files = await vscode.workspace.findFiles(glob, "**/node_modules/**");
  const items = [];
  for (const u of files) {
    if (u.toString() === doc.uri.toString()) continue;
    const t = textOf(u);
    if (t != null && analysis.declaresService(t, o.service)) {
      items.push({ label: path.basename(u.fsPath), description: vscode.workspace.asRelativePath(u), uri: u });
    }
  }
  if (!items.length) {
    vscode.window.showWarningMessage(`No file in the workspace declares service ${o.service}.`);
    return;
  }
  items.sort((a, b) => a.description.localeCompare(b.description));
  const pick = await vscode.window.showQuickPick(items, { placeHolder: `Service ${o.service} for ${path.basename(doc.uri.fsPath)}` });
  if (!pick) return;
  const pairs = { ...context.workspaceState.get(PAIRS_KEY, {}) };
  pairs[doc.uri.toString()] = pick.uri.toString();
  await context.workspaceState.update(PAIRS_KEY, pairs);
  requestCheck(doc.uri);
}

// ------------------------------------------------------------------ wiring

function safely(fn) {
  try {
    return fn();
  } catch (e) {
    output.appendLine(`internal error: ${e && e.stack ? e.stack : e}`);
    return undefined;
  }
}

function onOpen(doc) {
  if (!isViz(doc)) return;
  safely(() => {
    const st = analyzeStatic(doc.uri, doc.getText());
    if (st.role === "component" && !st.blocked) requestCheck(doc.uri);
  });
}

function onChange(e) {
  const doc = e.document;
  if (!isViz(doc) || !e.contentChanges.length) return;
  const key = doc.uri.toString();
  stop(key);
  checkDiags.delete(doc.uri);
  setVerdict(doc.uri, "VIZ: edited", "Save to check the component again.");
  scheduleStatic(doc);
  for (const c of componentsOf(doc.uri)) {
    stop(c.uri.toString());
    checkDiags.delete(c.uri);
    setVerdict(c.uri, "VIZ: service edited", "Save the service to check this component again.");
    scheduleStatic(c);
  }
}

function onSave(doc) {
  if (!isViz(doc)) return;
  safely(() => {
    const st = analyzeStatic(doc.uri, doc.getText());
    if (st.role === "component" && !st.blocked) requestCheck(doc.uri);
    if (st.role === "service") for (const c of componentsOf(doc.uri)) requestCheck(c.uri);
  });
}

function onClose(doc) {
  if (!isViz(doc)) return;
  const key = doc.uri.toString();
  stop(key);
  clearTimeout(timers.get(key));
  timers.delete(key);
  staticDiags.delete(doc.uri);
  checkDiags.delete(doc.uri);
  verdicts.delete(key);
  const svcKey = pairedService.get(key);
  pairedService.delete(key);
  // the service's errors were shown because of this component: clear them if nothing else shows that service
  if (svcKey && ![...pairedService.values()].includes(svcKey)) {
    const svcUri = vscode.Uri.parse(svcKey);
    if (!openDoc(svcUri)) staticDiags.delete(svcUri);
  }
}

/** What `activate` returns to other extensions and to tests: read-only access to the last verdicts. */
const api = {
  /** The status text of a file, such as "$(pass) VIZ: proved", or undefined. */
  verdictOf: (uri) => {
    const v = verdicts.get(uri.toString());
    return v ? v.text : undefined;
  },
};

function activate(ctx) {
  context = ctx;
  output = vscode.window.createOutputChannel("VIZ");
  staticDiags = vscode.languages.createDiagnosticCollection("viz");
  checkDiags = vscode.languages.createDiagnosticCollection("viz-check");
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = "viz.showOutput";
  ctx.subscriptions.push(output, staticDiags, checkDiags, status);
  ctx.subscriptions.push(vscode.commands.registerCommand("viz.showOutput", () => output.show(true)));

  try {
    analysis = require("./analysis.js");
  } catch (e) {
    output.appendLine(`The bundled checker could not be loaded, so only highlighting works:\n${e && e.stack ? e.stack : e}`);
    vscode.window.showErrorMessage("VIZ: the bundled checker could not be loaded. See the VIZ output.");
    return api;
  }
  const snap = require("./checker.js").snapshot();
  output.appendLine(snap ? `VIZ checker ${snap.vizlang}, built from sources ${snap.sources} on ${snap.built}` : "VIZ checker: snapshot.json missing");

  ctx.subscriptions.push(
    vscode.commands.registerCommand("viz.check", cmdCheck),
    vscode.commands.registerCommand("viz.chooseService", cmdChooseService),
    vscode.workspace.onDidOpenTextDocument(onOpen),
    vscode.workspace.onDidChangeTextDocument(onChange),
    vscode.workspace.onDidSaveTextDocument(onSave),
    vscode.workspace.onDidCloseTextDocument(onClose),
    vscode.window.onDidChangeActiveTextEditor(refreshStatus),
    { dispose: () => [...runs.keys()].forEach(stop) },
  );
  for (const doc of vscode.workspace.textDocuments) onOpen(doc);
  refreshStatus();
  return api;
}

function deactivate() {
  for (const key of [...runs.keys()]) stop(key);
}

module.exports = { activate, deactivate };
