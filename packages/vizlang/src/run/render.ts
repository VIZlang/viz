// How a step of the step function (step.ts) is shown: the counterexample format of `viz check`, which `viz run`
// prints too. The 0.x checker (src/check/explore.ts) writes the same text from its own states; for a program with
// no keyed port, every string here is the one it writes.
//
// A keyed port shows each conversation as `port[key]`; a port with `key exchange`, and a provides port of a `per`
// component (keyed by the instance key), have one conversation at a time and show as the port alone.
import { RPort, RType, Value } from "../lang/typecheck.js";
import type { Step } from "../check/explore.js";
import { Vars } from "../check/impl.js";
import { Action, Call, Conv, Event, Msg, Semantics, State, StepResult } from "./step.js";

export class Renderer {
  private timeVars: Set<string>;
  constructor(private sem: Semantics, private variables: { name: string; type?: RType }[]) {
    this.timeVars = new Set(variables.filter((v) => v.type?.k === "time").map((v) => v.name));
  }

  /** An instant of the run's clock (whole ticks), in ms: "@5000ms", "@0.5ms" (F5). */
  instant(t: number): string { return `@${this.ms(t)}ms`; }
  /** ticks as ms, in exact decimals */
  ms(t: number): string {
    const scale = this.sem.opts.scale ?? 1;
    const digits = Math.round(Math.log10(scale));
    return digits ? String(Number((t / scale).toFixed(digits))) : String(t);
  }

  showMsg(port: RPort, m: Msg): string {
    const f = port.contract.messages.get(m.m)!.fields;
    // an instant in flight has no value yet: it is chosen at arrival (F5); a delivered one is an instant
    const show = (i: number) => (f[i].type.k === "time" ? (m.a[i] === null ? "?" : this.instant(m.a[i] as number)) : JSON.stringify(m.a[i]));
    return f.length ? `${m.m}(${f.map((x, i) => `${x.name}=${show(i)}`).join(", ")})` : m.m;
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
    for (const x of this.variables) if (x.name in v) o[x.name] = this.timeVars.has(x.name) && v[x.name] !== null ? this.instant(v[x.name] as number) : v[x.name];
    for (const k of Object.keys(v)) if (!(k in o)) o[k] = v[k];
    return o;
  }

  /** A step of a trace. The checker's key order: step, action, act, variables, protocol, events, externals,
   *  in_flight. */
  step(s: State, n: number, action: string, act?: Action, events: string[] = [], calls: Call[] = []): Step {
    const out: Step = {
      step: n,
      action,
      ...(act ? { act } : {}),
      ...(s.now !== undefined ? { now: this.instant(s.now) } : {}),
      variables: this.inDeclarationOrder(s.v),
      protocol: this.protocol(s),
    };
    if (s.tm && s.tm.some((h) => h !== null)) {
      out.timers = {};
      s.tm.forEach((h, k) => { if (h !== null) out.timers![this.sem.timers[k]] = this.instant(h); });
    }
    if (events.length) out.events = events;
    if (calls.length) out.externals = calls.map((c) => ({ call: `${c.name}(${c.args.map((a) => JSON.stringify(a)).join(", ")})`, result: c.result }));
    const tr = this.inFlight(s);
    if (Object.keys(tr).length) out.in_flight = tr;
    return out;
  }

  /** The conversation an action on port `i` names in `s`, if the port is keyed. */
  private conv(s: State, i: number, a: Action): Conv | null {
    if (this.sem.kind[i] === "plain") return null;
    return s.cv![i][this.sem.convIndex(s, i, this.sem.kind[i] === "inst" ? s.ik : a.key)] ?? null;
  }

  /** The text of `a`, applied to `s` with result `r`. */
  actionText(s: State, a: Action, r: StepResult): string {
    if (a.type === "advance") return `time passes: ${this.ms(Math.round(a.ms * (this.sem.opts.scale ?? 1)))} ms`;
    if (a.type === "timer") return `timer '${a.timer}' fires`;
    const i = this.sem.ports.findIndex((p) => p.name === a.port);
    const p = this.sem.ports[i];
    const c = this.conv(s, i, a);
    const k = c ? c.k : a.key;
    const lab = this.label(i, k);
    // a refusal that a property forbids is still a refusal: the step's events say so
    const outcome = r.k === "ok" ? r.outcome : r.k === "violation" && r.events.some((e) => e.dir === "~") ? "refused" : undefined;
    if (a.type === "timeout") {
      const cv = s.cv![i].find((x) => x.te !== undefined && x.te !== null && (this.sem.kind[i] === "exchange" || x.k === k));
      const st = cv ? cv.mv : "?";
      const d = cv ? this.sem.cto[i].get(st)!.find((x) => x.msg === a.msg)!.d : 0;
      return `runtime delivers ${lab}?${a.msg} to the component: the timeout of ${this.ms(d * (this.sem.opts.scale ?? 1))} ms in state '${st}' (the conversation closes; what is still in flight on it is discarded)`;
    }
    switch (a.type) {
      case "env_send": return `${this.envName(i, k)} sends ${this.showMsg(p, { m: a.msg, a: a.values })}`;
      case "env_receive": {
        const m = (c ? c.co : s.co[i])[a.index ?? 0];
        const late = this.order(i, a.index);
        if (outcome === "discarded") return `${this.envName(i, k)} discards the copy of ${this.showMsg(p, m)} (${m.m} is idempotent)${late}`;
        return `${this.envName(i, k)} receives ${this.showMsg(p, m)}${outcome === "ignored" ? " (outside its protocol; ignored)" : ""}${late}`;
      }
      case "deliver": {
        const m = (c ? c.ci : s.ci[i])[a.index ?? 0];
        const late = this.order(i, a.index);
        if (outcome === "discarded") return `runtime discards the copy of ${lab}?${this.showMsg(p, m)}${late}`;
        if (a.late) return `runtime rejects ${lab}?${this.showMsg(p, m)}: an instant is outside its window after arrival (explicit error to the sender)${late}`;
        if (outcome === "rejected") return `runtime rejects ${lab}?${this.showMsg(p, m)}: outside the protocol in state '${c ? c.mv : s.mv[i]}' (explicit error to the sender)${late}`;
        if (outcome === "refused") return `runtime refuses ${lab}?${this.showMsg(p, m)}: '${p.name}' has ${this.sem.max(i)} conversation(s) open, its max (explicit refusal to the sender)${late}`;
        if (outcome === "replayed") return `runtime answers the copy of ${lab}?${this.showMsg(p, m)} with the replies it recorded for that message (dedup)${late}`;
        if (a.late) return `runtime rejects ${lab}?${this.showMsg(p, m)}: an instant is outside its window after arrival (explicit error to the sender)${late}`;
        // with instants, the event carries the ones chosen at arrival
        const recv = r.k === "ok" || r.k === "violation" ? r.events.find((e) => e.dir === "?") : undefined;
        return `delivers ${lab}?${this.showMsg(p, recv ? { m: m.m, a: recv.values } : m)} to the component${late}`;
      }
      case "lose":
      case "dup": {
        const m = (a.queue === "to_component" ? (c ? c.ci : s.ci[i]) : (c ? c.co : s.co[i]))[a.index];
        const where = a.queue === "to_component" ? "to the component" : "from the component";
        return `FAULT: the network ${a.type === "lose" ? "loses" : "duplicates"} ${this.showMsg(p, m)} (${where} on '${lab}')`;
      }
      case "resend": return `FAULT: the client of '${lab}' resends ${this.showMsg(p, (c ? c.last : s.last[i])!)}`;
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
