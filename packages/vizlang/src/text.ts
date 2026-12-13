// Item 10 (docs/design/item10-output.md, 2.4): the text for people of every output, `--text`. It is a function of the
// JSON object alone, so the two never disagree; the JSON stays the default output.

type Obj = Record<string, unknown>;

const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string => (typeof x === "string" ? x : JSON.stringify(x));
const coded = (o: Obj): string => (typeof o.code === "string" ? ` [${o.code}]` : "");

/** One step of a counterexample or a run, as lines. */
function step(s: Obj): string[] {
  const out = [`  ${String(s.step)}. ${str(s.action)}`];
  if (typeof s.now === "string") out.push(`     at ${s.now}`);
  for (const e of list(s.events)) out.push(`     event ${str(e)}`);
  for (const x of list(s.externals)) { const c = x as Obj; out.push(`     ${str(c.call)} -> ${String(c.result)}${c.memo ? " (memo)" : ""}`); }
  const vars = s.variables as Obj | undefined;
  if (vars && Object.keys(vars).length) out.push(`     variables ${Object.entries(vars).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ")}`);
  const flight = s.in_flight as Record<string, unknown[]> | undefined;
  if (flight) for (const [k, v] of Object.entries(flight)) out.push(`     ${k}: ${list(v).map(str).join(", ")}`);
  return out;
}

/** The fix of an error, as a line. */
function fix(f: unknown): string[] {
  if (!f || typeof f !== "object") return [];
  const o = f as Obj;
  const e = o.edit as Obj | undefined;
  return [`    fix: ${str(o.text)}${e ? ` (line ${String(e.line)}, column ${String(e.column)}: replace ${String(e.length)} with ${JSON.stringify(e.text)})` : ""}`];
}

/** The text of any object a command prints. */
export function renderText(r: Obj): string {
  const out: string[] = [];
  switch (r.result) {
    case "proved":
      out.push(`proved: ${String(r.states)} states, ${String(r.transitions)} transitions`);
      if (list(r.properties).length) out.push(`  properties: ${list(r.properties).map(str).join(", ")}`);
      if (list(r.goals).length) out.push(`  goals reached: ${list(r.goals).map(str).join(", ")}`);
      for (const f of list(r.faults)) out.push(`  under the faults: ${str((f as Obj).text)}`);
      break;
    case "violation":
      out.push(`violation: ${str(r.kind)}${r.property !== undefined ? ` of ${str(r.property)}` : ""}${coded(r)}`);
      if (r.detail !== undefined) out.push(`  ${str(r.detail)}`);
      if (r.message !== undefined) out.push(`  ${str(r.message)}`);
      if (r.states !== undefined) out.push(`  after ${String(r.states)} states`);
      for (const s of list(r.steps)) out.push(...step(s as Obj));
      break;
    case "inconclusive":
      out.push(`inconclusive${coded(r)}: ${str(r.reason)}`);
      if (typeof r.cut === "string") out.push(`  cut: ${r.cut}`);
      out.push(`  ${String(r.states)} states, budget ${String(r.max_states)}`);
      break;
    case "stopped":
      out.push(`stopped${coded(r)}: ${str(r.reason)}`);
      for (const s of list(r.steps)) out.push(...step(s as Obj));
      if (r.needs) { const n = r.needs as Obj; out.push(`  step ${String(n.step)} needs the result of ${str(n.call)}`); }
      for (const a of list(r.enabled)) out.push(`  enabled: ${str((a as Obj).action ?? a)}`);
      break;
    case "error":
      if (r.errors) {
        for (const e of list(r.errors)) {
          const o = e as Obj;
          out.push(`${o.file ? `${str(o.file)}:` : ""}${String(o.line)}:${String(o.column)}: ${str(o.phase)} error${coded(o)}: ${str(o.message)}`);
          out.push(...fix(o.fix));
        }
      } else out.push(`error${coded(r)}: ${str(r.message)}`);
      for (const s of list(r.steps)) out.push(...step(s as Obj));
      break;
    case "generated":
      out.push(`generated${typeof r.file === "string" ? ` ${r.file}` : ""}`);
      break;
    case "usage_error":
    case "file_error":
      out.push(`${String(r.result).replace("_", " ")}${coded(r)}: ${str(r.message)}`);
      break;
    case "internal_error":
      out.push(`internal error, a bug in the checker: ${str(r.message)}`);
      break;
    default:
      out.push(JSON.stringify(r));
  }
  for (const [i, w] of list(r.warnings).entries()) out.push(`warning${coded((list(r.warning_codes)[i] ?? {}) as Obj)}: ${str(w)}`);
  if (typeof r.version === "string") out.push(`(viz ${r.version})`);
  return out.join("\n");
}
