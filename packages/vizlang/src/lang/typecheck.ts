import {
  ComponentDecl, ContractDecl, Dir, EventRef, Expr, Handler, LangError, Loc, Program, Property,
  ServiceDecl, Stmt, TypeRef,
} from "./ast.js";

export type RType =
  | { k: "bool" }
  | { k: "int"; lo: number; hi: number }
  | { k: "enum"; name: string; values: string[] }
  | { k: "opaque"; name: string }
  /** an instant (F5): a number on the component's clock, or none. A message field has a window `lo..hi`, in ms after
   *  arrival */
  | { k: "time"; lo?: number; hi?: number }
  /** a finite set of durations, in ms */
  | { k: "duration"; name: string; values: number[] };

/** A contract timeout `S after D ! M -> F` (F5), by its state S: `dm` is the direction and message, as in `trans` */
export interface RTimeout { d: number; dm: string; to: string }

export interface RMessage { name: string; fields: { name: string; type: RType }[] }
export interface RContract {
  name: string;
  messages: Map<string, RMessage>;
  msgDir: Map<string, Dir>; // provider view
  queue: number;
  initial: string;
  /** state -> (dir+msg) -> next state, provider view */
  trans: Map<string, Map<string, string>>;
  /** messages the provider receives and promises to process once: a network copy is discarded */
  idempotent: Set<string>;
  /** `key k: K`: the protocol runs once per key value, a conversation per key */
  key?: { name: string; type: RType };
  /** `key exchange`: a hidden key, fresh at each opening; one conversation at a time */
  exchange?: boolean;
  /** `order none`: any message in flight may arrive next */
  orderNone?: boolean;
  /** the timeouts of each state that has one (F5); they are not in `trans` */
  timeouts?: Map<string, RTimeout[]>;
}
/** A fault budget: `n` faults of `kind` in a run (`any`: no limit), on the ports named. `named`: written with `on`. */
export interface RFault { kind: "loss" | "dup" | "reorder"; n: number | "any"; ports: string[]; named?: boolean }
export interface RPort {
  name: string;
  provided: boolean;
  contract: RContract;
  /** the most conversations of a keyed port open at once */
  max?: number;
  /** a copy of a message already handled is not delivered; the replies recorded for it are sent again */
  dedup?: boolean;
}
export interface RService {
  name: string;
  ports: RPort[];
  portByName: Map<string, RPort>;
  externals: Map<string, RType[]>;
  /** `forEach`: a `for each k:` property, with the type of the keys it ranges over */
  properties: { name: string; p: Property; forEach?: { name: string; type: RType } }[];
  goals: { name: string; seq: EventRef[] }[];
  /** `loss` and `dup`: the 0.x budgets, which the 0.x checker reads; `list`: every budget, the 0.x ones included
   *  (loss on the `provides` ports, dup on every port), which the step function reads */
  faults: { loss: number; dup: number; list: RFault[] };
  /** `time { timer lag L }` (F5), in ms; present when the service or its component uses time */
  time?: { lag: number };
}
export interface RVar { name: string; type: RType; init: Value }
export interface RComponent {
  name: string;
  vars: RVar[];
  handlers: Map<string, Handler>; // key "port?msg"
  /** type of every identifier in each handler, resolved */
  enumLits: Map<string, RType>;
  /** `per k: K`: one instance per key value */
  per?: { name: string; type: RType };
  /** the timers, in declaration order (F5); the handler of timer T is `handlers.get("T?")` */
  timers: string[];
}

export type Value = number | boolean | string | null; // enum literal = string name, opaque = "#n", none = null

/** Component-view direction for a message on a port. */
export function compDir(port: RPort, msg: string): Dir | undefined {
  const d = port.contract.msgDir.get(msg);
  if (!d) return undefined;
  return port.provided ? d : d === "?" ? "!" : "?";
}
/** Contract (provider-view) direction that corresponds to a component-view direction. */
export function contractDir(port: RPort, cd: Dir): Dir {
  return port.provided ? cd : cd === "?" ? "!" : "?";
}

export function typeName(t: RType): string {
  switch (t.k) {
    case "bool": return "bool";
    case "int": return `int[${t.lo}..${t.hi}]`;
    case "enum": return t.name.startsWith("enum#") ? `enum {${t.values.join(", ")}}` : t.name;
    case "opaque": return t.name;
    case "time": return t.lo !== undefined ? `time[${t.lo}ms..${t.hi}ms]` : "time";
    case "duration": return t.name;
  }
}

/** Whether a contract's state is final: no transition and no timeout leaves it. */
export function isFinal(c: RContract, st: string): boolean {
  return c.trans.get(st)!.size === 0 && !c.timeouts?.get(st)?.length;
}

/** The type of an expression. An instant (`time`) records its form: `now` is `now`, possibly plus or minus a duration
 *  (`off`); otherwise a stored instant. A duration is of a named set, or a literal. */
type ET = { k: "int" } | { k: "bool" } | { k: "enum"; name: string; values?: string[] } | { k: "opaque"; name: string } | { k: "none" } | { k: "new" }
  | { k: "time"; now?: boolean; off?: boolean } | { k: "dur"; name?: string; lit?: number; values?: number[] };
function etName(t: ET) {
  if (t.k === "new") return "a new value";
  if (t.k === "time") return "an instant";
  if (t.k === "dur") return t.name ?? "a duration";
  if (t.k === "enum" && t.name.startsWith("enum#")) return t.values ? `enum {${t.values.join(", ")}}` : "anonymous enum";
  return t.k === "enum" || t.k === "opaque" ? t.name : t.k;
}
function toET(t: RType): ET {
  if (t.k === "int") return { k: "int" };
  if (t.k === "bool") return { k: "bool" };
  if (t.k === "enum") return { k: "enum", name: t.name, values: t.values };
  if (t.k === "time") return { k: "time" };
  if (t.k === "duration") return { k: "dur", name: t.name, values: t.values };
  return { k: t.k, name: t.name };
}
function assignable(target: RType, src: ET): boolean {
  switch (target.k) {
    case "int": return src.k === "int";
    case "bool": return src.k === "bool";
    case "enum": return src.k === "enum" && src.name === target.name;
    case "opaque": return (src.k === "opaque" && src.name === target.name) || src.k === "none" || src.k === "new";
    case "time": return src.k === "time" || src.k === "none";
    case "duration": return src.k === "dur" && (src.name !== undefined ? src.name === target.name : target.values.includes(src.lit!));
  }
}
/** `new` takes the opaque type of the place it is written in. */
function annotate(e: Expr, t: RType) {
  if (e.k === "new" && t.k === "opaque") e.type = t.name;
}

/** Whether a service and component use a form that 0.x does not have: keys, `per`, `max`, `dedup`, `new`, `~`
 *  events, `for each`, `first`, `order none`, `loss any`, `reorder` or a fault with `on`. Those programs are checked by the search over the step function (check/keyed.ts);
 *  every other program keeps the 0.x checker, byte for byte. */
export function newForms(service: RService, component: RComponent | null): boolean {
  if (service.time) return true;
  if (service.ports.some((p) => p.contract.key || p.contract.exchange || p.max !== undefined || p.dedup || p.contract.orderNone)) return true;
  if (service.faults.list.some((f) => f.named || f.n === "any" || f.kind === "reorder")) return true;
  const refs = (p: Property): EventRef[] => {
    switch (p.k) {
      case "never": case "at_most": return [...p.e, ...(p.scope ? [...p.scope.s, ...(p.scope.k === "after_until" ? p.scope.t : [])] : [])];
      default: return [...p.a, ...p.b];
    }
  };
  if (service.properties.some((pr) => pr.forEach || (pr.p.k === "precedes" && pr.p.first) || refs(pr.p).some((e) => e.dir === "~"))) return true;
  if (service.goals.some((g) => g.seq.some((e) => e.dir === "~"))) return true;
  if (!component) return false;
  if (component.per) return true;
  const expr = (e: Expr): boolean => e.k === "new" || (e.k === "un" && expr(e.e)) || (e.k === "bin" && (expr(e.l) || expr(e.r))) || (e.k === "call" && e.args.some(expr));
  const stmt = (x: Stmt): boolean => x.k === "assign" ? expr(x.e)
    : x.k === "send" ? !!x.key || x.args.some(expr)
    : x.k === "if" ? expr(x.cond) || x.then.some(stmt) || x.else.some(stmt)
    : true;
  return [...component.handlers.values()].some((h) => h.key !== undefined || h.body.some(stmt));
}

export interface Model { service: RService; component: RComponent | null }

export function buildModel(specProgram: Program, componentProgram: Program | null, componentFile = "component"): Model {
  // ---- types (shared namespace) ----
  const types = new Map<string, RType>();
  const enumLits = new Map<string, RType>();
  const err: (msg: string, loc: Loc, file?: string) => never = (msg, loc, file) => { throw new LangError("type", msg, loc, file); };

  const registerEnum = (t: RType, loc: Loc, file?: string) => {
    if (t.k !== "enum") return;
    const seen = new Set<string>();
    for (const v of t.values) {
      if (seen.has(v)) err(`value '${v}' repeated in the enum`, loc, file);
      seen.add(v);
      if (enumLits.has(v)) err(`the enum value '${v}' already exists in another enum; value names must be unique in the file`, loc, file);
      enumLits.set(v, t);
    }
  };
  const resolve = (t: TypeRef, loc: Loc, file?: string): RType => {
    if (t.k === "named") {
      const r = types.get(t.name);
      if (!r && t.name === "time") return { k: "time" };
      if (!r) err(`unknown type '${t.name}'`, t.loc, file);
      return r;
    }
    if (t.k === "duration") {
      if (new Set(t.values).size !== t.values.length) err(`a duration repeated in 'duration { … }'`, loc, file);
      return { k: "duration", name: t.name, values: [...t.values] };
    }
    if (t.k === "enum") {
      // an anonymous enum with exactly the values of an existing enum is that same type
      if (t.name.startsWith("enum#")) {
        const prev = enumLits.get(t.values[0]);
        if (prev && prev.k === "enum" && prev.values.length === t.values.length && t.values.every((v, i) => v === prev.values[i])) return prev;
      }
      const r: RType = { k: "enum", name: t.name, values: t.values };
      registerEnum(r, loc, file);
      return r;
    }
    return t;
  };

  const allDecls = [
    ...specProgram.decls.map((d) => ({ d, file: "service" as string | undefined })),
    ...(componentProgram?.decls ?? []).map((d) => ({ d, file: componentFile as string | undefined })),
  ];
  if (componentProgram) {
    for (const d of componentProgram.decls) {
      if (d.kind !== "component" && d.kind !== "type") {
        err(`the component file can only declare 'type' and 'component'; '${d.kind} ${d.name}' belongs to the service, which is read-only`, d.loc, componentFile);
      }
    }
  }
  for (const { d, file } of allDecls) {
    if (d.kind !== "type") continue;
    if (types.has(d.name)) {
      // repeating the service's own definition in the component file is accepted
      const prev = types.get(d.name)!;
      const t = d.type;
      const same =
        (t.k === "bool" && prev.k === "bool") ||
        (t.k === "int" && prev.k === "int" && t.lo === prev.lo && t.hi === prev.hi) ||
        (t.k === "opaque" && prev.k === "opaque") ||
        (t.k === "enum" && prev.k === "enum" && t.values.length === prev.values.length && t.values.every((v, i) => v === prev.values[i])) ||
        (t.k === "duration" && prev.k === "duration" && t.values.length === prev.values.length && t.values.every((v, i) => v === prev.values[i]));
      if (same) continue;
      err(`type '${d.name}' declared twice, with different definitions${file === componentFile ? "; the service already declares this type, use it without redeclaring it" : ""}`, d.loc, file);
    }
    if (d.type.k === "named") err(`type '${d.name}' cannot be an alias of another type`, d.loc, file);
    types.set(d.name, resolve(d.type, d.loc, file));
  }

  // ---- contracts ----
  const contracts = new Map<string, RContract>();
  for (const { d } of allDecls) {
    if (d.kind !== "contract") continue;
    if (contracts.has(d.name)) err(`contract '${d.name}' declared twice`, d.loc);
    contracts.set(d.name, buildContract(d, resolve, err));
  }

  // ---- service ----
  const services = allDecls.filter((x) => x.d.kind === "service").map((x) => x.d as ServiceDecl);
  if (services.length !== 1) err(`expected exactly one 'service', found ${services.length}`, { line: 1, col: 1 });
  const s = services[0];
  const ports: RPort[] = [];
  const portByName = new Map<string, RPort>();
  for (const p of s.ports) {
    const c = contracts.get(p.contract);
    if (!c) err(`unknown contract '${p.contract}'`, p.loc);
    if (portByName.has(p.name)) err(`port '${p.name}' declared twice`, p.loc);
    if (p.provided && c.idempotent.size) {
      // On a provided port the component is the provider, and in the model a network copy and a client
      // resend are the same message: keeping the promise there is a separate decision (component-side dedup).
      err(`contract '${c.name}' declares 'idempotent', which only applies on a 'requires' port; '${p.name}' is 'provides'`, p.loc);
    }
    if (p.max !== undefined && !c.key) {
      err(c.exchange
        ? `contract '${c.name}' declares 'key exchange', which has one conversation at a time; remove 'max' from port '${p.name}'`
        : `'max' limits the conversations of a keyed port; contract '${c.name}' of port '${p.name}' declares no 'key'`, p.loc);
    }
    if (p.dedup && !p.provided) err(`'dedup' applies to a 'provides' port; on '${p.name}', a 'requires' port, the runtime already discards copies by message id`, p.loc);
    const rp: RPort = { name: p.name, provided: p.provided, contract: c, ...(p.max !== undefined ? { max: p.max } : {}), ...(p.dedup ? { dedup: true } : {}) };
    ports.push(rp);
    portByName.set(p.name, rp);
  }
  const externals = new Map<string, RType[]>();
  for (const e of s.externals) {
    if (externals.has(e.name)) err(`external '${e.name}' declared twice`, e.loc);
    externals.set(e.name, e.params.map((f) => {
      const t = resolve(f.type, e.loc);
      if (t.k === "time") err(`external '${e.name}': an instant cannot be passed to an external in 0.1; compare it with 'now' in the handler instead`, e.loc);
      return t;
    }));
  }
  const checkEvent = (e: EventRef) => {
    const port = portByName.get(e.port);
    if (!port) err(`unknown port '${e.port}'`, e.loc);
    if (e.dir === "~") {
      if (e.msg !== "Refused") err(`there is no runtime event '${e.port}~${e.msg}'; the one '~' event is '${e.port}~Refused', an opening beyond the port's 'max'`, e.loc);
      if (port.max === undefined) err(`'${e.port}~Refused' needs 'max' on port '${e.port}': only a port with a limit refuses an opening`, e.loc);
      if (e.binds) err(`'${e.port}~Refused' has no fields to bind`, e.loc);
      return;
    }
    const cd = compDir(port, e.msg);
    if (!cd) err(`message '${e.msg}' does not exist in contract '${port.contract.name}'`, e.loc);
    if (cd !== e.dir) {
      err(`on port '${e.port}' the component ${cd === "!" ? "sends" : "receives"} '${e.msg}'; write '${e.port}${cd}${e.msg}'`, e.loc);
    }
  };
  const fieldsOf = (e: EventRef) => portByName.get(e.port)!.contract.messages.get(e.msg)!.fields;
  /** names bound by an event, with the field type of each */
  const bindsOf = (e: EventRef) => {
    const out = new Map<string, RType>();
    if (!e.binds) return out;
    const fs = fieldsOf(e);
    if (e.binds.length > fs.length) {
      err(`'${e.msg}' has ${fs.length} field(s) (${fs.map((f) => f.name).join(", ") || "none"}); the event binds ${e.binds.length}`, e.loc);
    }
    e.binds.forEach((b, i) => {
      if (b === null) return;
      if (fs[i].type.k === "time") err(`field '${fs[i].name}' of '${e.msg}' is an instant, and a property cannot bind it in 0.1; write '_' in its place`, e.loc);
      if (out.has(b)) err(`the name '${b}' appears twice in the same event`, e.loc);
      out.set(b, fs[i].type);
    });
    return out;
  };
  const sameType = (a: RType, b: RType) => (a.k === "int" && b.k === "int") || typeName(a) === typeName(b);
  const checkSet = (set: EventRef[], bindsAllowed: boolean, what: string) => {
    for (const e of set) {
      checkEvent(e);
      if (e.binds && !bindsAllowed) err(`binding values between events only works in 'precedes each' and 'respond'; remove the '(…)' from ${what}`, e.loc);
    }
  };
  /** A binds names (every alternative binds the same names); B may use any of them, with the same type */
  const checkBinding = (a: EventRef[], b: EventRef[]) => {
    const per = a.map(bindsOf);
    const names = [...per[0].keys()];
    per.forEach((m, i) => {
      const ns = [...m.keys()];
      if (ns.length !== names.length || ns.some((n) => !names.includes(n))) {
        err(`the alternatives of '… or …' must bind the same names (${names.join(", ") || "none"})`, a[i].loc);
      }
      for (const n of ns) if (!sameType(m.get(n)!, per[0].get(n)!)) err(`'${n}' binds fields of different types`, a[i].loc);
    });
    for (const e of b) {
      for (const [n, t] of bindsOf(e)) {
        if (!names.includes(n)) err(`'${n}' is not bound in the first event; bind it there, for example ${a[0].port}${a[0].dir}${a[0].msg}(${n})`, e.loc);
        if (!sameType(t, per[0].get(n)!)) err(`'${n}' binds fields of different types (${typeName(per[0].get(n)!)} and ${typeName(t)})`, e.loc);
      }
    }
  };
  const setText = (set: EventRef[]) => set.map((e) => `${e.port}${e.dir}${e.msg}`).join(" or ");
  const propNames = new Set<string>();
  const forEachTypes = new Map<string, { name: string; type: RType }>();
  for (const pr of s.properties) {
    if (propNames.has(pr.name)) err(`property '${pr.name}' declared twice`, pr.loc);
    propNames.add(pr.name);
    const p = pr.p;
    if (p.k === "precedes" && p.within !== undefined && !p.each) err(`'within' applies to 'precedes each': write ${setText(p.a)} precedes each ${setText(p.b)} within …`, pr.loc);
    if (p.k === "precedes" && p.within !== undefined && p.first) err(`'first … precedes each' does not take 'within' in 0.1`, pr.loc);
    if (p.k === "at_most" && p.within !== undefined && p.scope) err(`'at_most … within' counts in every window of its length, and takes no scope`, pr.loc);
    if (p.k === "at_most" && p.within !== undefined && p.n < 1) err(`'at_most 0 … within' is 'never': write never …`, pr.loc);
    if (p.k === "never" || p.k === "at_most") {
      checkSet(p.e, false, "never/at_most");
      if (p.scope) { checkSet(p.scope.s, false, "the scope"); if (p.scope.k === "after_until") checkSet(p.scope.t, false, "the scope"); }
    } else if ((p.k === "precedes" && p.each) || p.k === "respond") {
      checkSet(p.a, true, ""); checkSet(p.b, true, "");
      checkBinding(p.a, p.b);
    } else {
      checkSet(p.a, false, p.k === "precedes" ? "'precedes' without 'each'" : "'after … never'");
      checkSet(p.b, false, p.k === "precedes" ? "'precedes' without 'each'" : "'after … never'");
    }
    // `for each k:` and the events written port[k]
    const refs = p.k === "never" || p.k === "at_most"
      ? [...p.e, ...(p.scope ? [...p.scope.s, ...(p.scope.k === "after_until" ? p.scope.t : [])] : [])]
      : [...p.a, ...p.b];
    let ft: RType | undefined;
    for (const e of refs) {
      if (e.key === undefined) continue;
      if (!pr.forEach || e.key !== pr.forEach.name) {
        err(pr.forEach ? `'${e.port}[${e.key}]': the key of this property is named '${pr.forEach.name}'` : `'${e.port}[${e.key}]' in a property needs 'for each ${e.key}:' before it`, e.loc);
      }
      const c = portByName.get(e.port)!.contract;
      if (!c.key) err(c.exchange ? `the key of port '${e.port}' is hidden ('key exchange'); write '${e.port}${e.dir}${e.msg}'` : `contract '${c.name}' of port '${e.port}' declares no 'key'; write '${e.port}${e.dir}${e.msg}'`, e.loc);
      if (ft && typeName(ft) !== typeName(c.key.type)) err(`'${pr.forEach.name}' would be a key of two types (${typeName(ft)} and ${typeName(c.key.type)})`, e.loc);
      ft = c.key.type;
    }
    if (pr.forEach && !ft) err(`'for each ${pr.forEach.name}:' needs at least one event written port[${pr.forEach.name}], on a port whose contract declares 'key'`, pr.forEach.loc);
    if (ft) forEachTypes.set(pr.name, { name: pr.forEach!.name, type: ft });
  }
  for (const g of s.goals) {
    for (const e of g.seq) {
      checkEvent(e);
      if (e.key !== undefined) err(`a goal is reached in any conversation; write '${e.port}${e.dir}${e.msg}' without '[${e.key}]'`, e.loc);
    }
  }
  // ---- faults: a 0.x form keeps its 0.x meaning (the last one written counts); each port has at most one budget
  // of each kind
  const list: RFault[] = [];
  const owner = new Map<string, Loc>();
  s.faults.list.forEach((f, x) => {
    if (!f.on && f.kind !== "reorder" && s.faults.list.slice(x + 1).some((g) => !g.on && g.kind === f.kind)) return;
    let names: string[];
    if (f.on) {
      names = [];
      for (const o of f.on) {
        const p = portByName.get(o.name);
        if (!p) err(`'${f.kind} … on ${o.name}': there is no port '${o.name}'`, o.loc);
        if (names.includes(o.name)) err(`port '${o.name}' is named twice in '${f.kind} … on'`, o.loc);
        if (f.kind === "reorder" && p.contract.orderNone) err(`'reorder' on port '${o.name}': its contract '${p.contract.name}' has 'order none', where any order is already possible`, o.loc);
        names.push(o.name);
      }
    } else {
      names = ports.filter((p) => (f.kind === "loss" ? p.provided : f.kind === "reorder" ? !p.contract.orderNone : true)).map((p) => p.name);
    }
    for (const n of names) {
      const k = `${f.kind} ${n}`;
      if (owner.has(k)) err(`port '${n}' has two '${f.kind}' budgets; give each port at most one`, f.loc);
      owner.set(k, f.loc);
    }
    list.push({ kind: f.kind, n: f.n, ports: names, ...(f.on ? { named: true } : {}) });
  });

  // ---- time (F5): the lag is required as soon as the service uses time
  const timedProp = s.properties.find((x) => isTimed(x.p));
  const timeoutPort = ports.find((p) => p.contract.timeouts?.size);
  const timeField = ports.find((p) => [...p.contract.messages.values()].some((m) => m.fields.some((f) => f.type.k === "time")));
  if (!s.time) {
    if (timedProp) err(`property '${timedProp.name}' uses time: declare the lag in service '${s.name}', for example time { timer lag 50ms }`, timedProp.loc);
    if (timeoutPort) err(`contract '${timeoutPort.contract.name}' of port '${timeoutPort.name}' has a timeout: declare the lag in service '${s.name}', for example time { timer lag 50ms }`, s.ports.find((x) => x.name === timeoutPort.name)!.loc);
    if (timeField) err(`contract '${timeField.contract.name}' of port '${timeField.name}' has a field of type time: declare the lag in service '${s.name}', for example time { timer lag 50ms }`, s.ports.find((x) => x.name === timeField.name)!.loc);
  }

  const service: RService = {
    name: s.name, ports, portByName, externals,
    properties: s.properties.map((x) => ({ name: x.name, p: x.p, ...(forEachTypes.has(x.name) ? { forEach: forEachTypes.get(x.name)! } : {}) })),
    goals: s.goals.map((g) => ({ name: g.name, seq: g.seq })),
    faults: { loss: s.faults.loss, dup: s.faults.dup, list },
    ...(s.time ? { time: { lag: s.time.lag } } : {}),
  };

  // ---- component ----
  const comps = (componentProgram?.decls ?? []).filter((d) => d.kind === "component") as ComponentDecl[];
  if (!componentProgram) return { service, component: null };
  if (comps.length !== 1) err(`the component file must declare exactly one 'component', found ${comps.length}`, { line: 1, col: 1 }, componentFile);
  const c = comps[0];
  const cerr: (msg: string, loc: Loc) => never = (msg, loc) => err(msg, loc, componentFile);
  if (c.service !== s.name) cerr(`the component says 'for ${c.service}', but the service is '${s.name}'`, c.loc);

  // `per k: K` (R1 to R5 of docs/design/0.1-language.md, "The per-instance cutoff theorem")
  let per: RComponent["per"];
  if (c.per) {
    const t = resolve(c.per.type, c.per.loc, componentFile);
    if (t.k !== "opaque") cerr(`the key of a 'per' component must be an opaque type; ${typeName(t)} is not`, c.per.loc);
    if (externals.has(c.per.name)) cerr(`'${c.per.name}' is already an external`, c.per.loc);
    per = { name: c.per.name, type: t };
    for (const p of ports) {
      if (!p.provided) continue;
      const k = p.contract.key;
      if (!k || typeName(k.type) !== typeName(t)) {
        cerr(`in a 'per ${c.per.name}: ${typeName(t)}' component every 'provides' port is keyed by ${typeName(t)}, so that each message goes to the instance of its key; ` +
          `port '${p.name}' (contract '${p.contract.name}') ${k ? `is keyed by ${typeName(k.type)}` : p.contract.exchange ? "has a hidden key ('key exchange')" : "declares no 'key'"}`, c.per.loc);
      }
    }
  }
  /** a port keyed by the instance key: its one conversation is the instance's */
  const instPort = (p: RPort) => !!per && p.provided;
  for (const p of ports) {
    if (p.contract.key && !instPort(p) && p.max === undefined) {
      err(`port '${p.name}' is keyed (contract '${p.contract.name}' declares 'key'): write after the contract 'max N', the most conversations open at once` +
        (per ? "" : "; only the provides ports of a 'per' component, keyed by the instance key, go without"), s.ports.find((x) => x.name === p.name)!.loc, "service");
    }
  }
  if (per) {
    for (const pr of s.properties) {
      const fe = forEachTypes.get(pr.name);
      if (fe && typeName(fe.type) === typeName(per.type)) {
        err(`in a 'per ${per.name}: ${typeName(per.type)}' component, properties are already per instance; 'for each ${fe.name}:' over ${typeName(per.type)} is not needed: remove it`, pr.forEach!.loc, "service");
      }
    }
  }

  const vars: RVar[] = [];
  const varTypes = new Map<string, RType>();
  const timers: string[] = [];
  const needLag = (what: string, loc: Loc) => {
    if (!s.time) cerr(`${what} uses time: declare the lag in service '${s.name}', for example time { timer lag 50ms }`, loc);
  };
  for (const t of c.timers) {
    if (timers.includes(t.name) || c.vars.some((v) => v.name === t.name)) cerr(`'${t.name}' is declared twice`, t.loc);
    if (portByName.has(t.name)) cerr(`'${t.name}' is the name of a port; give the timer another name`, t.loc);
    if (externals.has(t.name)) cerr(`'${t.name}' is already an external`, t.loc);
    if (per && t.name === per.name) cerr(`'${t.name}' is the instance key; give the timer another name`, t.loc);
    needLag(`timer '${t.name}'`, t.loc);
    timers.push(t.name);
  }
  for (const v of c.vars) {
    if (varTypes.has(v.name)) cerr(`variable '${v.name}' declared twice`, v.loc);
    if (per && v.name === per.name) cerr(`'${v.name}' is the instance key; give the variable another name`, v.loc);
    if (externals.has(v.name)) cerr(`'${v.name}' is already an external`, v.loc);
    const t = resolve(v.type, v.loc, componentFile);
    if (t.k === "time") {
      if (t.lo !== undefined) cerr(`'time[…]' is the type of a message field; a variable is 'time'`, v.loc);
      needLag(`variable '${v.name}'`, v.loc);
    }
    let init: Value;
    if (v.init) {
      init = constValue(v.init, t, enumLits, cerr);
    } else {
      init = t.k === "int" ? t.lo : t.k === "bool" ? false : t.k === "enum" ? t.values[0] : t.k === "duration" ? t.values[0] : null;
    }
    if (t.k === "int" && typeof init === "number" && (init < t.lo || init > t.hi)) cerr(`initial value ${init} outside ${typeName(t)}`, v.loc);
    varTypes.set(v.name, t);
    vars.push({ name: v.name, type: t, init });
  }

  const handlers = new Map<string, Handler>();
  const block = (h: Handler, scope: Map<string, RType>, params: Set<string>, fixed: Map<string, string>) =>
    checkBlock(h.body, { scope, params, fixed, inst: instPort, varTypes, enumLits, externals, portByName, timers, timed: !!s.time, err: cerr });
  for (const h of c.handlers) {
    if (h.timer) {
      if (!timers.includes(h.port)) cerr(portByName.has(h.port) ? `'on ${h.port} { … }' handles a timer; for a message write 'on ${h.port}?Msg'` : `unknown timer '${h.port}'; declare it with 'timer ${h.port}'`, h.loc);
      const key = `${h.port}?`;
      if (handlers.has(key)) cerr(`handler 'on ${h.port}' declared twice`, h.loc);
      const scope = new Map<string, RType>(varTypes);
      const fixed = new Map<string, string>();
      if (per) { scope.set(per.name, per.type); fixed.set(per.name, "the instance key"); }
      block(h, scope, new Set(), fixed);
      handlers.set(key, h);
      continue;
    }
    const port = portByName.get(h.port);
    if (!port) cerr(`unknown port '${h.port}'`, h.loc);
    const msg = port.contract.messages.get(h.msg);
    if (!msg) cerr(`message '${h.msg}' does not exist in contract '${port.contract.name}'`, h.loc);
    if (compDir(port, h.msg) !== "?") cerr(`the component sends '${h.msg}' on port '${h.port}', it does not receive it; a handler is not allowed`, h.loc);
    const key = `${h.port}?${h.msg}`;
    if (handlers.has(key)) cerr(`handler '${key}' declared twice`, h.loc);
    if (h.params.length !== msg.fields.length) {
      cerr(`'${h.msg}' has ${msg.fields.length} field(s) (${msg.fields.map((f) => f.name).join(", ") || "none"}); the handler declares ${h.params.length}`, h.loc);
    }
    const scope = new Map<string, RType>(varTypes);
    const fixed = new Map<string, string>();
    if (per) { scope.set(per.name, per.type); fixed.set(per.name, "the instance key"); }
    h.params.forEach((pn, i) => {
      if (varTypes.has(pn)) cerr(`the parameter '${pn}' hides the variable of the same name; use another name`, h.loc);
      if (per && pn === per.name) cerr(`the parameter '${pn}' hides the instance key; use another name`, h.loc);
      scope.set(pn, msg.fields[i].type);
    });
    if (h.key !== undefined) {
      const ck = port.contract;
      if (!ck.key) cerr(ck.exchange ? `the key of port '${h.port}' is hidden ('key exchange'); write 'on ${h.port}?${h.msg}'` : `contract '${ck.name}' declares no 'key'; write 'on ${h.port}?${h.msg}'`, h.loc);
      if (instPort(port)) cerr(`port '${h.port}' is keyed by the instance key: write 'on ${h.port}?${h.msg}' and read the key as '${per!.name}'`, h.loc);
      if (scope.has(h.key)) cerr(`the key name '${h.key}' hides another name; use another name`, h.loc);
      scope.set(h.key, ck.key.type);
      fixed.set(h.key, "the conversation's key");
    }
    const params = new Set(h.params);
    block(h, scope, params, fixed);
    handlers.set(key, h);
  }
  for (const t of timers) if (!handlers.has(`${t}?`)) cerr(`timer '${t}' has no handler: write 'on ${t} { … }'`, c.timers.find((x) => x.name === t)!.loc);
  return { service, component: { name: c.name, vars, handlers, enumLits, timers, ...(per ? { per } : {}) } };
}

function buildContract(
  d: ContractDecl,
  resolve: (t: TypeRef, loc: Loc) => RType,
  err: (m: string, l: Loc) => never,
): RContract {
  const messages = new Map<string, RMessage>();
  for (const m of d.messages) {
    if (messages.has(m.name)) err(`message '${m.name}' declared twice in '${d.name}'`, m.loc);
    const names = new Set<string>();
    for (const f of m.fields) {
      if (names.has(f.name)) err(`field '${f.name}' repeated in '${m.name}'`, m.loc);
      names.add(f.name);
    }
    messages.set(m.name, { name: m.name, fields: m.fields.map((f) => ({ name: f.name, type: resolve(f.type, m.loc) })) });
  }
  for (const m of d.messages) {
    for (const f of m.fields) {
      const ft = messages.get(m.name)!.fields.find((x) => x.name === f.name)!.type;
      if (ft.k === "time" && ft.lo === undefined) err(`field '${f.name}' of '${m.name}' is an instant: give its window after arrival, for example time[1min..30d]`, m.loc);
    }
  }
  const msgDir = new Map<string, Dir>();
  const trans = new Map<string, Map<string, string>>();
  const timeouts = new Map<string, RTimeout[]>();
  for (const t of d.transitions) {
    if (!messages.has(t.msg)) err(`message '${t.msg}' is not declared in '${d.name}'`, t.loc);
    const prev = msgDir.get(t.msg);
    if (prev && prev !== t.dir) err(`message '${t.msg}' appears with '?' and with '!'; each message has a single direction`, t.loc);
    msgDir.set(t.msg, t.dir);
    if (!trans.has(t.from)) trans.set(t.from, new Map());
    const key = t.dir + t.msg;
    if (t.after !== undefined) {
      if (!d.key) err(`a timeout needs a keyed contract ('key k: K' or 'key exchange'), so that it closes one conversation; '${d.name}' declares no key`, t.loc);
      if (messages.get(t.msg)!.fields.length) err(`'${t.msg}' is the message of a timeout, which the runtime delivers with no values: it cannot have fields`, t.loc);
      const list = timeouts.get(t.from) ?? [];
      if (list.some((x) => x.dm === key)) err(`state '${t.from}' has two timeouts for '${t.dir}${t.msg}'`, t.loc);
      list.push({ d: t.after, dm: key, to: t.to });
      timeouts.set(t.from, list);
      if (!trans.has(t.to)) trans.set(t.to, new Map());
      continue;
    }
    const m = trans.get(t.from)!;
    if (m.has(key)) err(`state '${t.from}' has two transitions for '${t.dir}${t.msg}'`, t.loc);
    m.set(key, t.to);
    if (!trans.has(t.to)) trans.set(t.to, new Map());
  }
  if (!trans.has(d.initial)) trans.set(d.initial, new Map());
  for (const m of d.messages) {
    if (!msgDir.has(m.name)) err(`message '${m.name}' does not appear in the protocol of '${d.name}'`, m.loc);
  }
  const idempotent = new Set<string>();
  for (const i of d.idempotent) {
    if (!messages.has(i.name)) err(`'idempotent ${i.name}': the message is not declared in '${d.name}'`, i.loc);
    if (idempotent.has(i.name)) err(`'${i.name}' appears twice in 'idempotent' of '${d.name}'`, i.loc);
    if (msgDir.get(i.name) !== "?") {
      err(`'idempotent ${i.name}': only applies to messages the provider receives ('?'); '${i.name}' is sent by the provider`, i.loc);
    }
    idempotent.add(i.name);
  }
  for (const [st, list] of timeouts) {
    for (const x of list) {
      if (trans.get(x.to)!.size || timeouts.get(x.to)?.length) {
        err(`the timeout of state '${st}' must end in a final state, which closes the conversation; '${x.to}' has transitions`, d.transitions.find((t) => t.from === st && t.after !== undefined)!.loc);
      }
    }
  }
  let key: RContract["key"];
  if (d.key && !("exchange" in d.key)) {
    const t = resolve(d.key.type, d.key.loc);
    if (t.k !== "opaque") err(`the key of contract '${d.name}' must be an opaque type; ${typeName(t)} is not`, d.key.loc);
    if (messages.get(d.key.name)) err(`the key '${d.key.name}' has the name of a message of '${d.name}'`, d.key.loc);
    key = { name: d.key.name, type: t };
  }
  return {
    name: d.name, messages, msgDir, queue: d.queue, initial: d.initial, trans, idempotent,
    ...(key ? { key } : {}), ...(d.key && "exchange" in d.key ? { exchange: true } : {}),
    ...(d.order?.none ? { orderNone: true } : {}),
    ...(timeouts.size ? { timeouts } : {}),
  };
}

/** Whether a property uses time: `within`, or the scope `after S for D`. */
export function isTimed(p: Property): boolean {
  return ((p.k === "respond" || p.k === "precedes" || p.k === "at_most") && p.within !== undefined) || ((p.k === "never" || p.k === "at_most") && p.scope?.k === "for");
}

function constValue(e: Expr, t: RType, enumLits: Map<string, RType>, err: (m: string, l: Loc) => never): Value {
  if (e.k === "int" && t.k === "int") return e.v;
  if (e.k === "un" && e.op === "-" && e.e.k === "int" && t.k === "int") return -e.e.v;
  if (e.k === "bool" && t.k === "bool") return e.v;
  if (e.k === "none" && (t.k === "opaque" || t.k === "time")) return null;
  if (e.k === "dur" && t.k === "duration" && t.values.includes(e.v)) return e.v;
  if (e.k === "id" && t.k === "enum") {
    const et = enumLits.get(e.name);
    if (et && et.k === "enum" && et.name === t.name) return e.name;
  }
  return err(`initial value must be a constant of type ${typeName(t)}`, e.loc);
}

interface Ctx {
  scope: Map<string, RType>;
  params: Set<string>;
  /** names that cannot be assigned besides the parameters: the instance key and the conversation key */
  fixed: Map<string, string>;
  /** whether a port is keyed by the instance key */
  inst: (p: RPort) => boolean;
  varTypes: Map<string, RType>;
  enumLits: Map<string, RType>;
  externals: Map<string, RType[]>;
  portByName: Map<string, RPort>;
  /** the component's timers */
  timers: string[];
  /** whether the service declares its lag (F5) */
  timed: boolean;
  err: (m: string, l: Loc) => never;
}

function checkBlock(stmts: Stmt[], cx: Ctx) {
  for (const s of stmts) {
    if (s.k === "assign") {
      if (cx.params.has(s.name)) cx.err(`'${s.name}' is a handler parameter and cannot be assigned`, s.loc);
      if (cx.fixed.has(s.name)) cx.err(`'${s.name}' is ${cx.fixed.get(s.name)} and cannot be assigned`, s.loc);
      const t = cx.varTypes.get(s.name);
      if (!t) cx.err(`unknown variable '${s.name}'`, s.loc);
      const et = exprType(s.e, cx);
      if (!assignable(t, et)) cx.err(`cannot assign ${etName(et)} to '${s.name}' (${typeName(t)})`, s.loc);
      if (et.k === "time" && et.off && !et.now) cx.err(`an instant is built from 'now', 'now + D', 'now - D' or a copy; '${s.name} = t + D' is not allowed (docs/design/0.1-language.md, F5)`, s.e.loc);
      annotate(s.e, t);
    } else if (s.k === "send") {
      const port = cx.portByName.get(s.port);
      if (!port) cx.err(`unknown port '${s.port}'`, s.loc);
      const msg = port.contract.messages.get(s.msg);
      if (!msg) cx.err(`message '${s.msg}' does not exist in contract '${port.contract.name}'`, s.loc);
      if (compDir(port, s.msg) !== "!") cx.err(`the component receives '${s.msg}' on port '${s.port}', it does not send it`, s.loc);
      if (s.args.length !== msg.fields.length) {
        cx.err(`'${s.msg}' has ${msg.fields.length} field(s) (${msg.fields.map((f) => f.name).join(", ") || "none"}); the send passes ${s.args.length}`, s.loc);
      }
      const ck = port.contract;
      if (s.key) {
        if (!ck.key) cx.err(ck.exchange ? `the key of port '${s.port}' is hidden ('key exchange'); write 'send ${s.port}!${s.msg}'` : `contract '${ck.name}' declares no 'key'; write 'send ${s.port}!${s.msg}'`, s.loc);
        if (cx.inst(port)) cx.err(`port '${s.port}' is keyed by the instance key: write 'send ${s.port}!${s.msg}'`, s.loc);
        const kt = exprType(s.key, cx);
        if (!assignable(ck.key.type, kt)) cx.err(`the key of port '${s.port}' is ${typeName(ck.key.type)}, got ${etName(kt)}`, s.key.loc);
        annotate(s.key, ck.key.type);
      } else if (ck.key && !cx.inst(port)) {
        cx.err(`port '${s.port}' is keyed: write 'send ${s.port}[key]!${s.msg}', with the key of the conversation`, s.loc);
      }
      s.args.forEach((a, i) => {
        if (msg.fields[i].type.k === "time") cx.err(`field '${msg.fields[i].name}' of '${s.msg}' is an instant; the component cannot send one in 0.1`, a.loc);
        const et = exprType(a, cx);
        if (!assignable(msg.fields[i].type, et)) cx.err(`field '${msg.fields[i].name}' of '${s.msg}' is ${typeName(msg.fields[i].type)}, got ${etName(et)}`, a.loc);
        annotate(a, msg.fields[i].type);
      });
    } else if (s.k === "start" || s.k === "cancel") {
      if (!cx.timers.includes(s.timer)) cx.err(`unknown timer '${s.timer}'; declare it with 'timer ${s.timer}'`, s.loc);
      if (s.k === "start" && s.after) {
        const et = exprType(s.after, cx);
        if (et.k !== "dur") cx.err(`'start ${s.timer} after' takes a duration, such as 5s, got ${etName(et)}`, s.after.loc);
      }
      if (s.k === "start" && s.at) {
        const et = exprType(s.at, cx);
        if (et.k !== "time") cx.err(`'start ${s.timer} at' takes an instant, got ${etName(et)}`, s.at.loc);
        if (et.off && !et.now) cx.err(`'start ${s.timer} at' takes 'now', 'now + D', 'now - D' or a stored instant, without a duration added to it`, s.at.loc);
      }
    } else {
      const ct = exprType(s.cond, cx);
      if (ct.k !== "bool") cx.err(`the 'if' condition must be bool, it is ${etName(ct)}`, s.cond.loc);
      checkBlock(s.then, cx);
      checkBlock(s.else, cx);
    }
  }
}

function exprType(e: Expr, cx: Ctx): ET {
  switch (e.k) {
    case "int": return { k: "int" };
    case "bool": return { k: "bool" };
    case "none": return { k: "none" };
    case "dur": return { k: "dur", lit: e.v };
    case "now": return { k: "time", now: true };
    case "id": {
      const t = cx.scope.get(e.name);
      if (t) return toET(t);
      const lit = cx.enumLits.get(e.name);
      if (lit) return toET(lit);
      if (e.name === "now") {
        // contextual: `now` is the step's instant unless a variable, a parameter or an enum value has that name
        if (!cx.timed) cx.err(`'now' uses time: declare the lag in the service, for example time { timer lag 50ms }`, e.loc);
        const n = e as unknown as { k: string; name?: string };
        n.k = "now";
        delete n.name;
        return { k: "time", now: true };
      }
      if (e.name === "new") {
        // contextual: `new` is a fresh value unless a variable, a parameter or an enum value has that name
        const n = e as unknown as { k: string; name?: string };
        n.k = "new";
        delete n.name;
        return { k: "new" };
      }
      if (cx.externals.has(e.name)) cx.err(`'${e.name}' is an external; call it with parentheses`, e.loc);
      return cx.err(`unknown name '${e.name}'`, e.loc);
    }
    case "call": {
      const ps = cx.externals.get(e.name);
      if (!ps) cx.err(`unknown external '${e.name}' (only externals declared in the service can be called)`, e.loc);
      if (ps.length !== e.args.length) cx.err(`'${e.name}' expects ${ps.length} argument(s), got ${e.args.length}`, e.loc);
      e.args.forEach((a, i) => {
        const at = exprType(a, cx);
        if (!assignable(ps[i], at)) cx.err(`argument ${i + 1} of '${e.name}' should be ${typeName(ps[i])}, it is ${etName(at)}`, a.loc);
        annotate(a, ps[i]);
      });
      return { k: "bool" };
    }
    case "new": return { k: "new" };
    case "un": {
      const t = exprType(e.e, cx);
      if (e.op === "not" && t.k !== "bool") cx.err(`'not' needs bool, got ${etName(t)}`, e.loc);
      if (e.op === "-" && t.k !== "int") cx.err(`'-' needs an integer, got ${etName(t)}`, e.loc);
      return t;
    }
    case "bin": {
      const l = exprType(e.l, cx), r = exprType(e.r, cx);
      if (e.op === "and" || e.op === "or") {
        if (l.k !== "bool" || r.k !== "bool") cx.err(`'${e.op}' needs bool on both sides`, e.loc);
        return { k: "bool" };
      }
      if (e.op === "+" || e.op === "-") {
        if (l.k === "time") {
          if (r.k !== "dur") cx.err(`'${e.op}' after an instant takes a duration, such as 5s; two instants cannot be ${e.op === "-" ? "subtracted" : "added"}`, e.loc);
          if (l.off) cx.err(`add one duration to an instant: 'now + 5s', not 'now + 5s + 1s'`, e.loc);
          return { k: "time", now: l.now, off: true };
        }
        if (l.k === "dur" || r.k === "dur" || r.k === "time") cx.err(`a duration is added to an instant: write 'now + D' or 't + D' in a comparison`, e.loc);
        if (l.k !== "int" || r.k !== "int") cx.err(`'${e.op}' needs integers on both sides`, e.loc);
        return { k: "int" };
      }
      if (l.k === "time" || r.k === "time") {
        if ((e.op === "==" || e.op === "!=") && (l.k === "none" || r.k === "none")) {
          const t = l.k === "time" ? l : r as { k: "time"; now?: boolean; off?: boolean };
          if (t.now || t.off) cx.err(`only a stored instant can be none; compare the instant itself with none`, e.loc);
          return { k: "bool" };
        }
        if (l.k !== "time" || r.k !== "time") cx.err(`cannot compare ${etName(l)} with ${etName(r)}`, e.loc);
        return { k: "bool" };
      }
      if (l.k === "dur" || r.k === "dur") {
        if (e.op !== "==" && e.op !== "!=") cx.err(`durations are compared with == and != only`, e.loc);
        const ok = l.k === "dur" && r.k === "dur" && (l.name === undefined || r.name === undefined || l.name === r.name);
        if (!ok) cx.err(`cannot compare ${etName(l)} with ${etName(r)}`, e.loc);
        return { k: "bool" };
      }
      if (e.op === "==" || e.op === "!=") {
        if (l.k === "new" || r.k === "new") cx.err(`'new' is a value never seen before, so '${e.op}' with it is always ${e.op === "==" ? "false" : "true"}: assign it to a variable first`, e.loc);
        const same =
          l.k === r.k && (l.k !== "enum" && l.k !== "opaque" ? true : (l as { name: string }).name === (r as { name: string }).name);
        const noneCmp = (l.k === "none" && r.k === "opaque") || (r.k === "none" && l.k === "opaque");
        if (!same && !noneCmp) cx.err(`cannot compare ${etName(l)} with ${etName(r)}`, e.loc);
        return { k: "bool" };
      }
      if (l.k !== "int" || r.k !== "int") cx.err(`'${e.op}' needs integers on both sides`, e.loc);
      return { k: "bool" };
    }
  }
}
