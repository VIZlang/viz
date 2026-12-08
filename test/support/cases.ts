// Enumerates the cases of a benchmark tasks root (VIZ_TASKS_ROOT: T*/ task folders plus the mutant, probe and
// escape folders), for the --gate options of the replay and conformance tests. The benchmark is not published yet. A case is a (service, component) pair, optionally with a deterministic text transform
// that turns a valid file into one that exercises the parser and typechecker error paths.
import fs from "node:fs";
import path from "node:path";

export interface Case {
  /** stable id: service :: component [:: transform] (paths relative to the tasks root, with '/') */
  id: string;
  task: string;
  service: string;
  component: string;
  transform?: string;
  /** where the component comes from: reference, initial, mutant, probe, escape, control, old-service, ... */
  origin: string;
}

export interface Enumeration {
  cases: Case[];
  /** .ts components seen in the case folders: they belong to the benchmark's TypeScript arm, not to the language */
  tsComponents: string[];
  /** names that task.json files mention and how they resolved */
  references: { task: string; name: string; resolved: string | null; kind: "pv" | "ts" | "spec-name" | "unresolved" }[];
}

const GROUPS: [dir: string, origin: string][] = [
  ["_oficiais/mutantes", "mutant"],
  ["_dificeis/mutantes", "mutant"],
  ["_v1/sondas", "probe"],
  ["_v1/impossiveis", "escape"],
];

const rel = (root: string, p: string) => path.relative(root, p).split(path.sep).join("/");
const isService = (f: string) => /^servico.*\.pv$/.test(path.basename(f));

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

export function enumerate(root: string, opts: { transforms?: boolean } = {}): Enumeration {
  const cases: Case[] = [];
  const tsComponents: string[] = [];
  const references: Enumeration["references"] = [];
  const seen = new Set<string>();
  const add = (task: string, svc: string, comp: string, origin: string, transform?: string) => {
    const service = rel(root, svc), component = rel(root, comp);
    const id = `${service} :: ${component}${transform ? ` :: ${transform}` : ""}`;
    if (seen.has(id)) return;
    seen.add(id);
    cases.push({ id, task, service, component, transform, origin });
  };

  const taskDirs = fs.readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^T\d+/.test(e.name))
    .map((e) => e.name)
    .sort();
  for (const t of taskDirs) {
    const id = t.split("-")[0];
    const dir = path.join(root, t);
    const svc = path.join(dir, "servico.pv");
    if (!fs.existsSync(svc)) continue;
    const base = ["referencia.pv", "inicial.pv"].map((f) => path.join(dir, f)).filter((f) => fs.existsSync(f));
    for (const f of base) add(id, svc, f, path.basename(f) === "referencia.pv" ? "reference" : "initial");
    // any other component file kept in the task folder
    for (const f of walk(dir)) {
      if (f.endsWith(".pv") && !isService(f) && !base.includes(f)) add(id, svc, f, "task-folder");
      if (f.endsWith(".ts") && /\/(referencia|inicial)\.ts$/.test(f)) tsComponents.push(rel(root, f));
    }

    const folderFiles: string[] = [];
    for (const [g, origin] of GROUPS) {
      const gdir = path.join(root, g, id);
      const files = walk(gdir);
      folderFiles.push(...files);
      for (const f of files) {
        if (f.endsWith(".ts")) { tsComponents.push(rel(root, f)); continue; }
        if (!f.endsWith(".pv")) continue;
        const own = path.join(path.dirname(f), "servico.pv");
        if (isService(f)) {
          if (path.basename(f) === "servico.pv" && path.dirname(f) !== gdir) {
            // a control service (controle/, controle2/, anterior/): pair it with the task's own components
            for (const b of base) add(id, f, b, "control");
          } else {
            // an old service kept for audit: check the task's components against it, and check it as a
            // component file (which must be rejected: a component file cannot declare a contract)
            for (const b of base) add(id, f, b, "old-service");
            add(id, svc, f, "old-service-as-component");
          }
          continue;
        }
        if (fs.existsSync(own) && path.dirname(f) !== gdir) add(id, own, f, "control");
        else add(id, svc, f, origin);
      }
    }
    const escDir = path.join(root, "_oficiais", "fugas-validacao");
    for (const f of walk(escDir)) {
      if (path.basename(f).startsWith(`${id}-`)) {
        folderFiles.push(f);
        if (f.endsWith(".pv")) add(id, svc, f, "escape");
        else if (f.endsWith(".ts")) tsComponents.push(rel(root, f));
      }
    }

    // names that task.json mentions must resolve into the files above
    const tj = path.join(dir, "task.json");
    if (fs.existsSync(tj)) {
      const text = fs.readFileSync(tj, "utf8");
      const names = new Set<string>();
      for (const m of text.matchAll(/tasks\/([\w.\/-]+\.(?:pv|ts))/g)) names.add(m[1]);
      for (const m of text.matchAll(/\b([a-z]+\d+[-_][A-Za-z0-9_-]*[A-Za-z0-9])(\.(?:pv|ts))?/g)) names.add(m[1] + (m[2] ?? ""));
      const pool = [...base, ...folderFiles, ...walk(dir)];
      const specText = fs.readFileSync(svc, "utf8");
      const specName = (n: string) => new RegExp(`\\b(property|goal) ${n}\\s*:`).test(specText);
      for (const n of [...names].sort()) {
        let hit: string | undefined;
        if (n.includes("/")) hit = fs.existsSync(path.join(root, n)) ? path.join(root, n) : undefined;
        else hit = pool.find((f) => path.basename(f) === n) ?? pool.find((f) => path.basename(f) === `${n}.pv`) ?? pool.find((f) => path.basename(f) === `${n}.ts`);
        references.push({
          task: id,
          name: n,
          resolved: hit ? rel(root, hit) : null,
          kind: !hit ? (specName(n) ? "spec-name" : "unresolved") : hit.endsWith(".ts") ? "ts" : "pv",
        });
      }
    }

    if (opts.transforms) {
      for (const b of base) for (const tr of COMPONENT_TRANSFORMS) add(id, svc, b, "error-path", `component:${tr.name}`);
      if (base[0]) for (const tr of SERVICE_TRANSFORMS) add(id, svc, base[0], "error-path", `service:${tr.name}`);
    }
  }
  return { cases, tsComponents: [...new Set(tsComponents)].sort(), references };
}

// ------------------------------------------------------------------ deterministic transforms
// Each returns the transformed text, or null when it does not apply (the case is then checked unchanged, which is
// still a valid comparison). They only touch the input files, never the checker.

interface Transform { name: string; apply: (src: string, other: string) => string | null }

const replaceFirst = (src: string, re: RegExp, to: string | ((m: RegExpExecArray) => string)) => {
  const m = re.exec(src);
  if (!m) return null;
  const rep = typeof to === "string" ? to : to(m);
  return src.slice(0, m.index) + rep + src.slice(m.index + m[0].length);
};

export const COMPONENT_TRANSFORMS: Transform[] = [
  { name: "truncate-25", apply: (s) => s.slice(0, Math.floor(s.length * 0.25)) },
  { name: "truncate-50", apply: (s) => s.slice(0, Math.floor(s.length * 0.5)) },
  { name: "truncate-75", apply: (s) => s.slice(0, Math.floor(s.length * 0.75)) },
  { name: "and-to-ampersands", apply: (s) => replaceFirst(s, / and /, " && ") },
  { name: "or-to-bars", apply: (s) => replaceFirst(s, /(if [^{\n]*) or /, (m) => `${m[1]} || `) },
  { name: "not-to-bang", apply: (s) => replaceFirst(s, /\bnot /, "!") },
  { name: "unknown-message", apply: (s) => replaceFirst(s, /send (\w+)!(\w+)/, (m) => `send ${m[1]}!${m[2]}Xyz`) },
  { name: "unknown-port", apply: (s) => replaceFirst(s, /send (\w+)!/, () => "send nowhere!") },
  { name: "wrong-service", apply: (s) => replaceFirst(s, /component (\w+) for (\w+)/, (m) => `component ${m[1]} for ${m[2]}Xyz`) },
  { name: "duplicate-var", apply: (s) => replaceFirst(s, /^(\s*var [^\n]*\n)/m, (m) => m[1] + m[1]) },
  { name: "unknown-name", apply: (s) => replaceFirst(s, /(if )(\w+)( ==)/, (m) => `${m[1]}${m[2]}Xyz${m[3]}`) },
  { name: "int-without-range", apply: (s) => replaceFirst(s, /int\[\s*-?\d+\s*\.\.\s*-?\d+\s*\]/, "int") },
  { name: "drop-first-handler", apply: (s) => replaceFirst(s, /\n\s*on \w+\?\w+(\([^)]*\))? \{[^{}]*\}/, "") },
  { name: "service-in-component", apply: (s, svc) => `${svc}\n${s}` },
  { name: "bare-enum", apply: (s) => `enum Xyz { Aa, Bb }\n${s}` },
  { name: "function", apply: (s) => replaceFirst(s, /(component \w+ for \w+ \{)/, (m) => `${m[1]}\n  fun ok(): bool { true }`) },
];

export const SERVICE_TRANSFORMS: Transform[] = [
  { name: "truncate-50", apply: (s) => s.slice(0, Math.floor(s.length * 0.5)) },
  { name: "drop-initial", apply: (s) => replaceFirst(s, /\n\s*initial \w+/, "") },
  { name: "unknown-type", apply: (s) => replaceFirst(s, /message (\w+)\((\w+): (\w+)/, (m) => `message ${m[1]}(${m[2]}: ${m[3]}Xyz`) },
  { name: "property-wrong-direction", apply: (s) => replaceFirst(s, /(property \w+:[^\n]*?)(\w+)\?(\w+)/, (m) => `${m[1]}${m[2]}!${m[3]}`) },
  { name: "property-unknown-port", apply: (s) => replaceFirst(s, /(property \w+:[^\n]*?)\b(\w+)([?!]\w+)/, (m) => `${m[1]}nowhere${m[3]}`) },
  { name: "duplicate-property", apply: (s) => replaceFirst(s, /^(\s*property [^\n]*\n)/m, (m) => m[1] + m[1]) },
  { name: "goal-unknown-message", apply: (s) => replaceFirst(s, /(goal \w+: reach \w+[?!])(\w+)/, (m) => `${m[1]}${m[2]}Xyz`) },
  { name: "no-faults", apply: (s) => replaceFirst(s, /faults \{[^}]*\}/, "") },
];

export function materialize(c: Case, root: string, tmp: string): { service: string; component: string } {
  const svcPath = path.join(root, c.service), compPath = path.join(root, c.component);
  if (!c.transform) return { service: svcPath, component: compPath };
  const [where, name] = c.transform.split(":");
  const svc = fs.readFileSync(svcPath, "utf8"), comp = fs.readFileSync(compPath, "utf8");
  const safe = c.id.replace(/[^\w.-]+/g, "_");
  fs.mkdirSync(tmp, { recursive: true });
  if (where === "component") {
    const tr = COMPONENT_TRANSFORMS.find((t) => t.name === name)!;
    const out = path.join(tmp, `${safe}.component`);
    fs.writeFileSync(out, tr.apply(comp, svc) ?? comp);
    return { service: svcPath, component: out };
  }
  const tr = SERVICE_TRANSFORMS.find((t) => t.name === name)!;
  const out = path.join(tmp, `${safe}.service`);
  fs.writeFileSync(out, tr.apply(svc, comp) ?? svc);
  return { service: out, component: compPath };
}
