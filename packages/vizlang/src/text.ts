// Item 10 (docs/design/item10-output.md, 2.4): the text for people of every output, `--text`. It is a function of the
// JSON object alone, so the two never disagree; the JSON stays the default output.

type Obj = Record<string, unknown>;

const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
/** A value as text, with every control character escaped (as JSON writes it): a name or message from a program or
 *  a trace someone else wrote never reaches the terminal as a control sequence. The renderer adds the line breaks. */
export const safe = (t: string): string => t.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
const str = (x: unknown): string => safe(typeof x === "string" ? x : JSON.stringify(x) ?? String(x));
/** appends lines one by one: a step can have more lines (external calls) than a call takes arguments */
const append = (out: string[], lines: string[]): void => { for (const l of lines) out.push(l); };
const coded = (o: Obj): string => (typeof o.code === "string" ? ` [${o.code}]` : "");

/** One step of a counterexample or a run, as lines. */
function step(s: Obj): string[] {
  const out = [`  ${str(s.step)}. ${str(s.action)}`];
  if (typeof s.start === "string") out.push(`     start ${str(s.start)}`);
  if (typeof s.now === "string") out.push(`     at ${str(s.now)}`);
  const today = s.today as Obj | undefined;
  if (today && Object.keys(today).length) out.push(`     today ${Object.entries(today).map(([k, v]) => `${str(k)}=${str(v)}`).join(", ")}`);
  for (const e of list(s.events)) out.push(`     event ${str(e)}`);
  for (const x of list(s.externals)) { const c = x as Obj; out.push(`     ${str(c.call)} -> ${str(c.result)}${c.memo ? " (memo)" : ""}`); }
  const protocol = s.protocol as Obj | undefined;
  if (protocol && Object.keys(protocol).length) out.push(`     protocol ${Object.entries(protocol).map(([k, v]) => `${str(k)}=${str(v)}`).join(", ")}`);
  const vars = s.variables as Obj | undefined;
  if (vars && Object.keys(vars).length) out.push(`     variables ${Object.entries(vars).map(([k, v]) => `${str(k)}=${str(v)}`).join(", ")}`);
  const flight = s.in_flight as Record<string, unknown[]> | undefined;
  if (flight) for (const [k, v] of Object.entries(flight)) out.push(`     ${str(k)}: ${list(v).map(str).join(", ")}`);
  return out;
}

/** The fix of an error, as a line. */
function fix(f: unknown): string[] {
  if (!f || typeof f !== "object") return [];
  const o = f as Obj;
  const e = o.edit as Obj | undefined;
  return [`    fix: ${str(o.text)}${e ? ` (line ${str(e.line)}, column ${str(e.column)}: replace ${str(e.length)} with ${str(JSON.stringify(e.text))})` : ""}`];
}

/** How brokers were searched (item 3, `--brokers`), as lines: the mode, then each broker port. */
function searched(s: Obj): string[] {
  const out = [`  brokers: ${str(s.brokers)}`];
  for (const x of list(s.ports)) {
    const p = x as Obj;
    const named = (what: string, l: unknown) => (list(l).length ? `; ${what} ${list(l).map(str).join(", ")}` : "");
    out.push(`    ${str(p.port)}: searched by the ${str(p.searched_by)} search${named("layers", p.layers)}${named("conditions met, not built in this version: layers", p.not_built)}`);
    for (const f of list(p.failed)) out.push(`      ${str((f as Obj).condition)} fails: ${str((f as Obj).reason)}`);
  }
  return out;
}

/** where the check of an instance stops, as the first line has it and as its own line has it */
const STOPS: Record<string, [at: string, what: string]> = {
  breach: ["the breach", "the runtime noted a breach of the assumptions"], dead_letter: ["the dead letter", "a dead letter breaks a property, and the run of the model ends with it"], late_response: ["the late answer", "an answer is late, which breaks a property, and the run of the model ends before it"],
};
/** The report of viz trace check, as lines. */
function traceReport(r: Obj): string[] {
  const count = (n: unknown, what: string, many = `${what}s`) => `${str(n)} ${n === 1 ? what : many}`, out: string[] = [];
  const more = (n: unknown, what: string) => { if (n !== undefined) out.push(`  and ${count(n, "more instance")} ${what}`); };
  const named = (o: Obj) => (o.instance === "" ? '""' : str(o.instance)), texts = (o: Obj) => list(o.texts).map(str).join("; ");
  const at = (o: Obj) => (o.instance === undefined ? "  the trace" : `  ${named(o)}${o.entry === undefined ? "" : `, entry ${str(o.entry)}`}`);
  const m = r.malformed as Obj | undefined;
  if (m) {
    const where = [m.file !== undefined ? `${str(m.file)}${m.line !== undefined ? `:${str(m.line)}` : ""}` : "", m.instance !== undefined ? `${str(m.instance)}${m.entry !== undefined ? `, entry ${str(m.entry)}` : ""}` : ""].filter((x) => x);
    return [`malformed${coded(r)}: ${str(m.message)}`, `  rule ${str(m.rule)}${where.length ? ` at ${where.join(", ")}` : ""}`];
  }
  // (the first one that stopped is told at once, and how many more: each has a line of its own below)
  const stops = list(r.stopped), first = stops[0] as Obj | undefined, others = stops.length - 1 + (typeof r.more_stopped === "number" ? r.more_stopped : 0);
  const upTo = first ? `; ${named(first)} is explained up to ${STOPS[String(first.why)]?.[0] ?? str(first.why)} of entry ${str(first.entry)} (${texts(first)})${others ? `, and ${others} more up to such an entry` : ""}` : "";
  out.push(`${str(r.result)}: ${r.accepted === r.instances ? "" : `${str(r.accepted)} of `}${count(r.instances, "instance")} explained${first ? " as a whole" : ""}, ${count(r.entries, "entry", "entries")} in ${count(r.files, "file")}${r.unchecked !== undefined ? `, of which ${str(r.unchecked)} ${r.unchecked === 1 ? "was" : "were"} not checked` : ""}${upTo}`);
  for (const x of list(r.rejected)) {
    const o = x as Obj;
    out.push(`${at(o)} (${str(o.kind)}${o.step !== undefined ? `, step ${str(o.step)}` : ""})${coded(o)}: ${str(o.message)}`);
    if (o.expected !== undefined) out.push(`    the model: ${str(o.expected)}`);
    if (o.found !== undefined) out.push(`    the entry: ${str(o.found)}`);
    for (const s of list(o.states)) {
      const c = s as Obj, flight = (k: string) => (list(c[k]).length ? list(c[k]).map(str).join(", ") : "nothing"), faults = c.faults_used as Obj | undefined;
      out.push(`    before it, perhaps: ${str(c.conversation)} in ${str(c.peer)}, on its way to the component ${flight("to_component")}, from it ${flight("from_component")}${faults ? `, after ${Object.entries(faults).map(([k, n]) => `${str(k)} ${str(n)}`).join(", ")}` : ""}`);
    }
    if (o.more_states !== undefined) out.push(`    (${count(o.more_states, "more state")})`);
    for (const n of list(o.notes)) out.push(`    the runtime noted: ${str(n)}`);
  }
  more(r.more_rejected, "rejected");
  for (const x of list(r.inconclusive)) out.push(`${at(x as Obj)}${coded(x as Obj)}: ${str((x as Obj).message)}`);
  more(r.more_inconclusive, "inconclusive");
  for (const x of stops) { const o = x as Obj; out.push(`${at(o)}${coded(o)}: ${STOPS[String(o.why)]?.[1] ?? str(o.why)} (${texts(o)}); from there on ${count(o.unchecked, "entry is", "entries are")} not checked`); }
  more(r.more_stopped, "explained up to such an entry");
  for (const f of list(r.cut)) out.push(`  ${str(f)}: its last line is cut, and was not read`);
  for (const f of list(r.empty)) out.push(`  ${str(f)}: it has no entries`);
  return out;
}

/** The text of any object a command prints. */
export const renderText = (r: Obj): string => textLines(r).join("\n");

/** Its lines, or groups of them. */
export function textLines(r: Obj): string[] {
  if (typeof r.format === "string" && r.format.startsWith("viz-trace-check/")) return traceReport(r);
  const out: string[] = [];
  switch (r.result) {
    case "proved":
      out.push(`proved: ${str(r.states)} states, ${str(r.transitions)} transitions`);
      if (list(r.properties).length) out.push(`  properties: ${list(r.properties).map(str).join(", ")}`);
      if (list(r.goals).length) out.push(`  goals reached: ${list(r.goals).map(str).join(", ")}`);
      for (const f of list(r.faults)) out.push(`  under the faults: ${str((f as Obj).text)}`);
      for (const a of list(r.assumes)) out.push(`  assuming: ${str((a as Obj).text)}`);
      // item 9: the requests, the reads and the senders
      for (const q of list(r.requests)) { const o = q as Obj; out.push(`  request ${str(o.port)}?${str(o.request)}: ${[...list(o.replies), o.else].map(str).join(" or ")} within ${str(o.within_ms)} ms`); }
      for (const q of list(r.reads)) { const o = q as Obj; const ps = list(o.params) as Obj[]; out.push(`  read ${str(o.port)}@${str(o.read)}${ps.length ? `(${ps.map((x) => `${str(x.name)}: ${str(x.type)}`).join(", ")})` : ""}: ${str(o.type)}`); }
      for (const q of list(r.senders)) for (const a of list((q as Obj).allow) as Obj[]) out.push(`  ${str(a.event)} by ${Array.isArray(a.by) ? a.by.map(str).join(" or ") : str(a.by)}`);
      // with a date clock, where the proof holds (up to the horizon)
      if (r.range !== undefined) out.push(`  ${str(r.range)}`);
      // item 4: the range names the rules of the zones that a clock is in; this line, every zone, when it leaves one out
      if (r.tz !== undefined) {
        const zs = list((r.tz as Obj).zones).map(str), said = str(r.range ?? "").split("under the rules of tz ")[1]?.split(" for ")[1]?.split(" and ") ?? [];
        if (zs.some((z) => !said.includes(z))) out.push(`  under the rules of tz ${str((r.tz as Obj).release)} for ${zs.join(" and ")}`);
      }
      break;
    case "violation":
      out.push(`violation: ${str(r.kind)}${r.property !== undefined ? ` of ${str(r.property)}` : ""}${coded(r)}`);
      if (r.detail !== undefined) out.push(`  ${str(r.detail)}`);
      if (r.message !== undefined) out.push(`  ${str(r.message)}`);
      if (r.states !== undefined) out.push(`  after ${str(r.states)} states`);
      for (const s of list(r.steps)) append(out, step(s as Obj));
      break;
    case "inconclusive":
      out.push(`inconclusive${coded(r)}: ${str(r.reason)}`);
      if (typeof r.cut === "string") out.push(`  cut: ${str(r.cut)}`);
      out.push(`  ${r.states !== undefined ? `${str(r.states)} states, ` : ""}budget ${str(r.max_states)}`);
      // a run (item 9): the steps before the state it does not evaluate
      for (const s of list(r.steps)) append(out, step(s as Obj));
      break;
    case "stopped":
      out.push(`stopped${coded(r)}: ${str(r.reason)}`);
      for (const s of list(r.steps)) append(out, step(s as Obj));
      if (r.needs) { const n = r.needs as Obj; out.push(`  step ${str(n.step)} (${str(n.act)}) needs the result of ${str(n.call)}`); }
      for (const a of list(r.enabled)) out.push(`  enabled: ${str((a as Obj).action ?? a)}`);
      break;
    case "error":
      if (r.errors) {
        for (const e of list(r.errors)) {
          const o = e as Obj;
          out.push(`${o.file ? `${str(o.file)}:` : ""}${str(o.line)}:${str(o.column)}: ${str(o.phase)} error${coded(o)}: ${str(o.message)}`);
          append(out, fix(o.fix));
        }
      } else out.push(`error${coded(r)}: ${str(r.message)}`);
      for (const s of list(r.steps)) append(out, step(s as Obj));
      break;
    case "generated":
    case "described":
      out.push(`${str(r.result)}${typeof r.file === "string" ? ` ${str(r.file)}` : ""}`);
      break;
    case "refused":
      out.push(`refused${coded(r)}: ${str(r.message)}`);
      for (const f of list(r.findings)) { const o = f as Obj; out.push(`  ${str(o.rule)}${o.handler !== null ? ` in ${str(o.handler)}` : ""}${o.line !== null ? ` at line ${str(o.line)}` : ""}: ${str(o.message)}`); }
      break;
    case "usage_error":
    case "file_error":
      out.push(`${str(r.result).replace("_", " ")}${coded(r)}: ${str(r.message)}`);
      break;
    case "internal_error":
      out.push(`internal error, a bug in the checker: ${str(r.message)}`);
      break;
    default:
      out.push(JSON.stringify(r));
  }
  // --timing, and the most external calls of each handler (PO9): both are in the JSON, so both are in the text
  const acc = r.acceleration as Obj | undefined;
  if (acc) out.push(`  acceleration: ${str(acc.jumps)} chains of periods skipped, ${str(acc.tails)} firings with their later periods as one zone, ${str(acc.stepped)} firings explored one at a time${acc.note !== undefined ? `; ${str(acc.note)}` : ""}`);
  if (typeof r.ms === "number") out.push(`  ${r.ms} ms`);
  const bound = r.external_call_bound as Record<string, unknown> | undefined;
  if (bound) for (const [h, n] of Object.entries(bound)) out.push(`  at most ${str(n)} external calls in one run of ${str(h)}`);
  const search = r.search as Obj | undefined;
  if (search) append(out, searched(search));
  for (const [i, w] of list(r.warnings).entries()) out.push(`warning${coded((list(r.warning_codes)[i] ?? {}) as Obj)}: ${str(w)}`);
  if (typeof r.version === "string") out.push(`(viz ${r.version})`);
  return out;
}

/** The lines of JSON.stringify(r, null, 2), those of each entry of `steps` as one string: a counterexample can be longer than
 *  the longest string, so the whole is never made. */
export function* jsonLines(r: Obj): Generator<string> {
  const steps = r.steps;
  if (!Array.isArray(steps) || !steps.length) { yield JSON.stringify(r, null, 2); return; }
  const mark = "\u0000steps", [before, after] = JSON.stringify({ ...r, steps: [mark] }, null, 2).split(`\n    ${JSON.stringify(mark)}\n`);
  yield before;
  for (let i = 0; i < steps.length; i++) yield `    ${(JSON.stringify(steps[i], null, 2) ?? "null").replace(/\n/g, "\n    ")}${i < steps.length - 1 ? "," : ""}`;
  yield after;
}

/** The lines in strings of about a million characters, to print one after the other. */
export function* pieces(lines: Iterable<string>): Generator<string> {
  let part: string[] = [], size = 0;
  for (const l of lines) {
    part.push(l);
    size += l.length + 1;
    if (size >= 1_000_000) { yield part.join("\n"); part = []; size = 0; }
  }
  if (part.length) yield part.join("\n");
}
