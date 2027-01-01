// How a step of the step function (step.ts) is shown: the counterexample format of `viz check`, which `viz run`
// prints too. The 0.x checker (src/check/explore.ts) writes the same text from its own states; for a program with
// no keyed port, every string here is the one it writes.
//
// A keyed port shows each conversation as `port[key]`; a port with `key exchange`, and a provides port of a `per`
// component (keyed by the instance key), have one conversation at a time and show as the port alone.
import { MapValue, RPort, RType, Value, isRR } from "../lang/typecheck.js";
import type { Step } from "../check/explore.js";
import { Vars } from "../check/impl.js";
import { Action, Call, Conv, Event, Msg, Semantics, State, StepResult, ticksOf, whole } from "./step.js";
import { format } from "../lang/dates.js";
import { ordOut } from "../lang/ordered.js";

/** Whether a value of type `t` holds a date (F5b), shown as written: "@2026-01-31", or an ordered value (F6), shown
 *  as a number */
const written = (t: RType) => t.k === "date" || t.k === "ordered";
const hasDate = (t: RType | undefined): boolean => !!t && (written(t) || (t.k === "map" && (written(t.key) || t.fields.some((f) => written(f.type)))) || (t.k === "set" && written(t.key)));
/** A value as a trace shows it: a date as "@2026-01-31", an ordered value as a number (or a string of a decimal
 *  that no number holds exactly), in a collection too; anything else as it is */
export function shown(t: RType, v: Value | unknown): unknown {
  if (v === null || v === undefined) return v;
  if (t.k === "date") return `@${format(v as number, t)}`;
  if (t.k === "ordered") return ordOut(v as string);
  if (t.k === "map" && hasDate(t)) return (v as MapValue).map(([k, rec]) => [shown(t.key, k), Object.fromEntries(Object.entries(rec).map(([f, x]) => [f, shown(t.fields.find((y) => y.name === f)?.type ?? { k: "bool" }, x)]))]);
  if (t.k === "set" && written(t.key)) return (v as Value[]).map((x) => shown(t.key, x));
  return v;
}

export class Renderer {
  private timeVars: Set<string>;
  /** the instant fields and timers of the entries of each map (F3), shown as instants */
  private entryTimes = new Map<string, string[]>();
  constructor(private sem: Semantics, private variables: { name: string; type?: RType }[]) {
    this.timeVars = new Set(variables.filter((v) => v.type?.k === "time").map((v) => v.name));
    for (const v of variables) {
      if (v.type?.k !== "map") continue;
      const fs = [...v.type.fields.filter((f) => f.type.k === "time").map((f) => f.name), ...(v.type.timers ?? [])];
      if (fs.length) this.entryTimes.set(v.name, fs);
    }
  }

  /** An instant of the run's clock (whole ticks), in ms: "@5000ms", "@0.5ms" (F5). */
  instant(t: number): string { return `@${this.ms(t)}ms`; }
  /** ticks as ms, in exact decimals */
  ms(t: number): string {
    const scale = this.sem.opts.scale ?? 1;
    const digits = Math.round(Math.log10(scale));
    if (!digits) return String(t);
    // (a tick of 10 ms or more: its zeros are after the digits)
    if (digits < 0) return t ? `${t}${"0".repeat(-digits)}` : "0";
    if (10 ** digits !== scale || !Number.isSafeInteger(t)) return String(Number((t / scale).toFixed(digits)));
    // (a power of 10 ticks per ms: the digits of the ticks, with the point put in, which no division rounds)
    const d = String(Math.abs(t)).padStart(digits + 1, "0"), part = d.slice(-digits).replace(/0+$/, "");
    const text = `${t < 0 ? "-" : ""}${d.slice(0, -digits)}${part && `.${part}`}`, short = String(Number(text));
    return short.includes("e") ? short : text; // (below 1e-6 ms, as a number is written: 1e-7)
  }

  showMsg(port: RPort, m: Msg): string {
    const f = port.contract.messages.get(m.m)!.fields;
    // an instant in flight has no value yet: it is chosen at arrival (F5); a delivered one is an instant
    const show = (i: number) => (f[i].type.k === "time" ? (m.a[i] === null ? "?" : this.instant(m.a[i] as number)) : JSON.stringify(shown(f[i].type, m.a[i])));
    return f.length ? `${m.m}(${f.map((x, i) => `${x.name}=${show(i)}`).join(", ")})` : m.m;
  }

  /** What is outside its window in a delivery of `m` that is `late`: timelines and time are never in one program (F6b) */
  private outside(port: RPort, m: Msg): string {
    return port.contract.messages.get(m.m)!.fields.some((f) => f.type.k === "timeline") ? "a timeline value is outside its window at arrival" : "an instant is outside its window after arrival";
  }

  /** The port, with the conversation's key on a keyed port. */
  label(i: number, k: Value | undefined): string {
    const name = this.sem.ports[i].name;
    return this.sem.kind[i] === "keyed" ? `${name}[${k}]` : name;
  }

  private envName(i: number, k?: Value): string {
    const p = this.sem.ports[i];
    return p.provided ? `client of '${this.label(i, k)}'` : `provider of '${this.label(i, k)}'`;
  }

  eventName(e: Event): string {
    return `${e.port}${e.key !== undefined ? `[${e.key}]` : ""}${e.dir}${e.msg}`;
  }

  /** The component's protocol state of each port: on a keyed port, of each conversation it takes part in. */
  protocol(s: State): Record<string, string> {
    const out: Record<string, string> = {};
    this.sem.ports.forEach((p, i) => {
      const kind = this.sem.kind[i];
      if (kind === "plain") { out[p.name] = s.mv[i]; return; }
      const mine = s.cv![i].filter((c) => c.o === 1);
      if (kind === "keyed") for (const c of mine) out[this.label(i, c.k)] = c.mv;
      else out[p.name] = mine.length ? mine[0].mv : p.contract.initial;
    });
    return out;
  }

  inFlight(s: State): Record<string, string[]> {
    const tr: Record<string, string[]> = {};
    this.sem.ports.forEach((p, i) => {
      if (this.sem.kind[i] === "plain") {
        if (s.ci[i].length) tr[`to the component on '${p.name}'`] = s.ci[i].map((m) => this.showMsg(p, m));
        if (s.co[i].length) tr[`from the component on '${p.name}'`] = s.co[i].map((m) => this.showMsg(p, m));
        return;
      }
      for (const c of s.cv![i]) {
        if (c.ci.length) tr[`to the component on '${this.label(i, c.k)}'`] = c.ci.map((m) => this.showMsg(p, m));
        if (c.co.length) tr[`from the component on '${this.label(i, c.k)}'`] = c.co.map((m) => this.showMsg(p, m));
      }
    });
    return tr;
  }

  private inDeclarationOrder(v: Vars): Vars {
    const o: Vars = {};
    for (const x of this.variables) {
      if (!Object.prototype.hasOwnProperty.call(v, x.name)) continue;
      o[x.name] = this.timeVars.has(x.name) && v[x.name] !== null ? this.instant(v[x.name] as number) : hasDate(x.type) ? shown(x.type!, v[x.name] as Value) as Value : v[x.name];
    }
    for (const [name, fs] of this.entryTimes) {
      if (!(name in o)) continue;
      o[name] = (o[name] as MapValue).map(([k, rec]) => {
        const r: Record<string, Value> = { ...rec };
        for (const f of fs) if (typeof rec[f] === "number") r[f] = this.instant(rec[f] as number);
        return [k, r];
      });
    }
    for (const k of Object.keys(v)) if (!(k in o)) o[k] = v[k];
    return o;
  }

  /** A step of a trace. The checker's key order: step, action, act, variables, protocol, events, externals,
   *  in_flight. */
  step(s: State, n: number, action: string, act?: Action, events: string[] = [], calls: Call[] = []): Step {
    const out: Step = {
      step: n,
      action,
      ...(act ? { act: this.actShown(act) } : {}),
      ...(s.now !== undefined ? { now: this.instant(s.now) } : {}),
      ...(s.dk && s.dk.t[0] >= 0 ? { today: Object.fromEntries(this.sem.dclocks.map((c, i) => [c.name, `@${format(s.dk!.t[i], c)}`])) } : {}),
      variables: this.inDeclarationOrder(s.v),
      protocol: this.protocol(s),
    };
    const entries = this.sem.armedEntries(s);
    if ((s.tm && s.tm.some((h) => h !== null)) || entries.length || s.dk?.ta.some((d) => d !== null)) {
      out.timers = {};
      s.tm?.forEach((h, k) => { if (h !== null) out.timers![this.sem.timers[k]] = this.instant(h); });
      // F5b: a timer waiting for a date
      s.dk?.ta.forEach((x, k) => { if (x !== null) out.timers![this.sem.timers[k]] = `at @${format(x.d, this.sem.dclocks[x.c])}`; });
      for (const x of entries) out.timers[`${x.map}[${x.key}].${x.field}`] = this.instant(x.h);
    }
    if (events.length) out.events = events;
    if (calls.length) out.externals = calls.map((c) => {
      const ps = this.sem.service.externals.get(c.name);
      return { call: `${c.name}(${c.args.map((a, k) => JSON.stringify(ps ? shown(ps[k], a) : a)).join(", ")})`, result: c.result, ...(c.memo ? { memo: true } : {}) };
    });
    const tr = this.inFlight(s);
    if (Object.keys(tr).length) out.in_flight = tr;
    return out;
  }

  /** An action as a trace writes it: the dates of a message as "@2026-01-31" (F5b) */
  private actShown(a: Action): Action {
    if (a.type !== "env_send" && a.type !== "read" && !("from" in a)) return a;
    const p = this.sem.ports.find((x) => x.name === a.port)!;
    const fs = a.type === "read" ? this.sem.readSent(p, a.read) : p.contract.messages.get(a.msg!)!.fields;
    if (!fs.some((f) => f.type.k === "date" || f.type.k === "ordered")) return a;
    return { ...a, values: a.values!.map((v, k) => shown(fs[k].type, v) as Value) };
  }

  /** The conversation an action on port `i` names in `s`, if the port is keyed. */
  private conv(s: State, i: number, a: Action): Conv | null {
    if (this.sem.kind[i] === "plain") return null;
    return s.cv![i][this.sem.convIndex(s, i, this.sem.kind[i] === "inst" ? s.ik : a.key)] ?? null;
  }

  /** The text of `a`, applied to `s` with result `r`. */
  actionText(s: State, a: Action, r: StepResult): string {
    const cs = this.sem.dclocks;
    if (a.type === "move") {
      // F6b: the counter of a timeline moves
      const i = this.sem.lines.findIndex((l) => l.name === a.line);
      return `${a.line} moves ${a.delta < 0 ? `back by ${-a.delta}` : `forward by ${a.delta}`}${s.tl && i >= 0 && r.k === "ok" ? `: now(${a.line}) is ${r.state.tl!.h[i]}` : ""}`;
    }
    if (a.type === "begin") {
      const { t } = this.sem.clocks!.segment(a.unit);
      return `the run starts: ${cs.map((c, i) => `now(${c.name}) is @${format(t[i], c)}`).join(", ")}`;
    }
    if (a.type === "tick") {
      const i = cs.findIndex((c) => c.name === a.date);
      return `@${format(s.dk!.t[i], cs[i])} ends: now(${cs[i].name}) is @${format(this.sem.clocks!.next(i, s.dk!.t[i]).unit, cs[i])}`;
    }
    if (a.type === "advance") return `time passes: ${this.ms(ticksOf(a.ms, this.sem.opts.scale ?? 1) ?? Math.round(a.ms * (this.sem.opts.scale ?? 1)))} ms`;
    if (a.type === "timer") return a.key !== undefined ? `timer '${a.timer.replace(".", `[${a.key}].`)}' fires` : `timer '${a.timer}' fires`;
    const i = this.sem.ports.findIndex((p) => p.name === a.port);
    const p = this.sem.ports[i];
    const c = this.conv(s, i, a);
    const k = c ? c.k : a.key;
    const lab = this.label(i, k);
    // (who keeps the message: with `log on p` a log does what a broker does with `redeliver on p`)
    const b = this.sem.service.broker, by = b && Object.hasOwn(b, p.name) && b[p.name].log ? "log" : "broker";
    // a refusal that a property forbids is still a refusal: the step's events say so
    const outcome = r.k === "ok" ? r.outcome : r.k === "violation" && r.events.some((e) => e.dir === "~" && e.msg === "Refused") ? "refused" : undefined;
    if (a.type === "timeout") {
      const cv = s.cv![i].find((x) => x.te !== undefined && x.te !== null && (this.sem.kind[i] === "exchange" || x.k === k));
      const st = cv ? cv.mv : "?";
      const d = cv ? this.sem.cto[i].get(st)!.find((x) => x.msg === a.msg)!.d : 0;
      return `runtime delivers ${lab}?${a.msg} to the component: the timeout of ${this.ms(whole(d, this.sem.opts.scale ?? 1))} ms in state '${st}' (the conversation closes; what is still in flight on it is discarded)`;
    }
    switch (a.type) {
      case "read": {
        // item 9: the read with its arguments, and the value the client got
        const fs = this.sem.readSent(p, a.read);
        const e = r.k === "ok" || r.k === "violation" ? r.events[0] : undefined;
        const n = p.contract.reads!.find((x) => x.name === a.read)!;
        const args = fs.length ? `(${fs.map((f, j) => `${f.name}=${JSON.stringify(shown(f.type, a.values[j]))}`).join(", ")})` : "";
        return `client of '${p.name}' reads ${a.read}${args}${e ? `: ${JSON.stringify(shown(n.type, e.values[n.params.length]))}` : ""}`;
      }
      case "env_send": return `${this.envName(i, k)} sends ${this.showMsg(p, { m: a.msg, a: a.values })}`;
      case "env_receive": {
        if (a.late_ack === "taken") return `the ${by} of '${lab}' takes the late Ack to ${this.showMsg(p, c!.rd!)} after all: the time of its delivery had ended`;
        const m = (c ? c.co : s.co[i])[a.index ?? 0];
        const late = a.late_ack ? " (FAULT: the network reorders: a late Ack still in flight)" : this.order(i, a.index);
        if (outcome === "discarded") return `${this.envName(i, k)} discards the copy of ${this.showMsg(p, m)} (${m.m} is idempotent)${late}`;
        return `${this.envName(i, k)} receives ${this.showMsg(p, m)}${outcome === "ignored" ? " (outside its protocol; ignored)" : ""}${late}`;
      }
      case "deliver": {
        const m = (c ? c.ci : s.ci[i])[a.index ?? 0];
        const late = this.order(i, a.index);
        if (outcome === "discarded") return `runtime discards the copy of ${lab}?${this.showMsg(p, m)}${late}`;
        if (a.late) return `runtime rejects ${lab}?${this.showMsg(p, m)}: ${this.outside(p, m)} (explicit error to the sender)${late}`;
        const win = outcome === "rejected" ? this.sem.outOfWindow(s, i, m) : null;
        if (win) return `runtime rejects ${lab}?${this.showMsg(p, m)}: ${win} (explicit error to the sender)${late}`;
        if (outcome === "rejected") return `runtime rejects ${lab}?${this.showMsg(p, m)}: outside the protocol in state '${c ? c.mv : s.mv[i]}' (explicit error to the sender)${late}`;
        if (outcome === "refused") return `runtime refuses ${lab}?${this.showMsg(p, m)}: '${p.name}' has ${this.sem.max(i)} conversation(s) open, its max (explicit refusal to the sender)${late}`;
        if (outcome === "replayed" && isRR(p)) return `runtime answers the copy of ${lab}?${this.showMsg(p, m)} from its record, and does not run it again: the reply, once there is one, or the same refusal (dedup)${late}`;
        if (outcome === "replayed") return `runtime answers the copy of ${lab}?${this.showMsg(p, m)} with the replies it recorded for that message (dedup)${late}`;
        if (a.late) return `runtime rejects ${lab}?${this.showMsg(p, m)}: ${this.outside(p, m)} (explicit error to the sender)${late}`;
        // with instants, the event carries the ones chosen at arrival
        const recv = r.k === "ok" || r.k === "violation" ? r.events.find((e) => e.dir === "?") : undefined;
        return `delivers ${lab}?${this.showMsg(p, recv ? { m: m.m, a: recv.values } : m)} to the component${late}`;
      }
      case "lose":
      case "dup": {
        const m = (a.queue === "to_component" ? (c ? c.ci : s.ci[i]) : (c ? c.co : s.co[i]))[a.index];
        const where = a.queue === "to_component" ? "to the component" : "from the component";
        if (a.type === "lose" && m.l) return `the time of the ${c!.nk !== undefined && c!.nk === this.sem.service.broker?.[p.name]?.deadLetter ? "last " : ""}delivery on '${lab}' ends before the ${by} takes ${this.showMsg(p, m)}, which a later step sent`;
        return `FAULT: the network ${a.type === "lose" ? "loses" : "duplicates"} ${this.showMsg(p, m)} (${where} on '${lab}')`;
      }
      case "resend":
        if (a.from !== undefined) return `FAULT: the client of '${a.port}' resends a message that its ${by} kept`; // (as for "redeliver")
        return `FAULT: the client of '${lab}' resends ${this.showMsg(p, (c ? c.last : s.last[i])!)}`;
      case "redeliver":
        if (a.from !== undefined) return by === "log" ? `the log of '${a.port}' gives a message again that it kept` : `the broker of '${a.port}' delivers again a message that it kept`; // (the search's; a counterexample has `viz run`'s words)
        if ((r.k === "ok" || r.k === "violation") && r.events.some((e) => e.msg === "DeadLetter")) return `the broker of '${lab}' gives up on ${this.showMsg(p, c!.rd!)}: it had its last delivery, and no Ack came (dead_letter)`;
        return by === "log" ? `the log of '${lab}' gives ${this.showMsg(p, c!.rd!)} again, not acknowledged (log)` : `the broker of '${lab}' delivers again ${this.showMsg(p, c!.rd!)}, not acknowledged (redeliver)`;
    }
  }

  /** A message taken before `index` older ones: under `order none`, or a reorder fault. */
  private order(i: number, index: number | undefined): string {
    if (!index) return "";
    const older = `${index} older message${index === 1 ? "" : "s"} still in flight`;
    return this.sem.ports[i].contract.orderNone ? ` (out of order, ${older}; 'order none')` : ` (FAULT: the network reorders: ${older})`;
  }

  /** The events of a step, then the send that was refused, if any. */
  eventNames(r: StepResult): string[] {
    if (r.k !== "ok" && r.k !== "violation") return [];
    const out = r.events.map((e) => this.eventName(e));
    if (r.k === "violation" && r.attempted) out.push(this.eventName(r.attempted));
    return out;
  }
}
