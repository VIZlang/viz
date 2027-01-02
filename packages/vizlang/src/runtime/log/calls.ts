// Which component of this host answers at the address that another one calls: an edge of the rule for circles (docs/design/0.4-log.md, 3.4).
//
// It is asked of the place to which the machine would go, and not of how that is written: `127.0.0.1`, `0x7f.1`, `LOCALHOST.` and a name that is looked up can all be the same one. What is behind a
// place that is none of this host is not asked: another service that comes back here, or a proxy.
// No start depends on a name server. A name is looked up only if its address has the port of a component and the call would close a circle; a start waits once, for all such names together, no longer
// than `PATIENCE`; and what is not known by then is told and refuses nothing. An address can change while the service runs: one that is new is looked at when it is used, and then nobody waits.
import dns from "node:dns/promises";
import net from "node:net";
import os from "node:os";
import type { Plan } from "./bind.js";

/** A component that listens: `host` as its options have it, and its port; 0, while nobody knows it */
export interface Listens { name: string; host: string; port: number }
/** `at`: the component that answers there. `could`: that is not known, and which ones it may be; `names`: those whose numbers are missing for it. None of both: nobody of this host answers there */
export interface Answers { at?: string; could?: string[]; names?: string[] }

/** ms: how long one is waited for that looks up names (the text of it says it in words) */
const PATIENCE = 2000;
/** the numbers of the names that were looked up */
export class Names {
  private readonly has = new Map<string, readonly string[]>();
  private readonly asked = new Map<string, Promise<void>>();
  /** by name that was looked up in vain: why */
  readonly why = new Map<string, string>();
  of(name: string): readonly string[] | undefined { return this.has.get(name); }
  /** Comes back when each of them has its numbers or an error, and after `PATIENCE` in any case. One that is still being looked up is not asked for a second time: a name without an answer holds one thread of the process, and not one more at each try */
  async find(names: readonly string[]): Promise<void> {
    let t: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((ok) => { t = setTimeout(ok, PATIENCE); });
    await Promise.race([Promise.all(names.map((n) => this.asked.get(n) ?? this.ask(n))), late]);
    clearTimeout(t);
    for (const n of names) if (this.asked.has(n) && !this.why.has(n)) this.why.set(n, `${n} had no answer in two seconds`);
  }
  private ask(name: string): Promise<void> {
    const its = (async () => { try { this.has.set(name, (await dns.lookup(name, { all: true })).map((a) => numberOf(a.address) ?? a.address)); this.why.delete(name); } catch (e) { this.why.set(name, (e as Error).message); } this.asked.delete(name); })();
    this.asked.set(name, its);
    return its;
  }
}

/** the number that a host is written as, in one form for each place: one of IPv4 within IPv6 is that of IPv4. None: it is a name */
function numberOf(host: string): string | undefined {
  const h = host.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (!net.isIPv6(h)) return net.isIPv4(h) ? h : undefined;
  const at = new URL(`http://[${h}]`).hostname.slice(1, -1), four = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(at);
  return four ? four.slice(1).flatMap((x) => [parseInt(x, 16) >> 8, parseInt(x, 16) & 255]).join(".") : at;
}
/** the numbers of the machine's networks. (A system that does not give them is none that refuses a start) */
function own(): (string | undefined)[] { try { return Object.values(os.networkInterfaces()).flatMap((all) => (all ?? []).map((a) => numberOf(a.address))); } catch { return []; } }
const isHere = (n: string): boolean => n.startsWith("127.") || n === "::1" || own().includes(n);
const nameOf = (host: string): string => host.toLowerCase().replace(/\.$/, "");
/** the places to which a call to `host` can go; undefined: it is a name that has to be looked up */
function placesOf(host: string, names: Names): readonly string[] | undefined {
  const n = numberOf(host), name = nameOf(host);
  // (a call to the number that says "any" goes to the machine itself)
  if (n !== undefined) return n === "0.0.0.0" ? ["127.0.0.1"] : n === "::" ? ["::1"] : [n];
  return name === "localhost" || name.endsWith(".localhost") ? ["127.0.0.1", "::1"] : names.of(name);
}
/** whether a call that goes to one of `to` comes to who listens at `host`; undefined: `host` is a name that has to be looked up */
function comesTo(to: readonly string[], host: string, names: Names): boolean | undefined {
  const n = numberOf(host), any = host === "" || n === "::";
  if (any || n === "0.0.0.0") return to.some((x) => (any || net.isIPv4(x)) && isHere(x));
  const at = placesOf(host, names);
  return at && to.some((x) => at.includes(x));
}

/** who of `all` answers at `url`, as far as `names` has what is needed for it */
export function answers(url: string, all: readonly Listens[], names: Names): Answers {
  if (!URL.canParse(url)) return {};
  const { hostname: host, port, protocol } = new URL(url), at = Number(port || (protocol === "https:" ? 443 : 80)), there = all.filter((l) => l.port !== 0 && l.port === at);
  if (!there.length) return {};
  const to = placesOf(host, names);
  if (!to) return { could: there.map((l) => l.name), names: [nameOf(host)] };
  const who = there.flatMap((l) => { const is = comesTo(to, l.host, names); return is === false ? [] : [{ name: l.name, ...(is === undefined && { of: nameOf(l.host) }) }]; }), missing = who.flatMap((w) => w.of ?? []);
  // (more than one: the same port at two numbers of the machine, and a name that has both)
  return missing.length || who.length > 1 ? { could: who.map((w) => w.name), names: missing } : who.length ? { at: who[0]!.name } : {};
}

/** an address, of the port `port` of `component`; `late`: it, or who answers there, was not known when the service began */
interface Call extends Answers { component: string; port: string; url: string; late: boolean }
/** The calls of the components of a host, as far as they go to each other */
export class Calls {
  /** by component, each port that it requires at which another one answers, and that one */
  readonly known: Record<string, Record<string, string>>;
  private listens: readonly Listens[] = [];
  private readonly names = new Names();
  private readonly all = new Map<string, Call>();
  private circle: Plan["circle"] | undefined;
  /** who is told, once the service runs */
  private tell: ((text: string) => void) | undefined;
  private readonly said = new Set<string>();
  private asking = 0;
  /** by component: its peers as the runtime has them, by those of the host. (Two components can have the same object of the host) */
  private readonly over: Record<string, WeakMap<object, Record<string, string>>>;
  /** `requires`: by component, its ports that have a peer */
  constructor(private readonly requires: Readonly<Record<string, readonly string[]>>) { [this.known, this.over] = [Object.fromEntries(Object.keys(requires).map((n) => [n, {}])), Object.fromEntries(Object.keys(requires).map((n) => [n, new WeakMap()]))]; }

  /** Looks at each address as it is now. No name is looked up */
  look(listens: readonly Listens[], peers: (component: string) => unknown): void {
    this.listens = listens;
    for (const [component, ports] of Object.entries(this.requires)) for (const port of ports) {
      let url: unknown;
      // (one that cannot be read now is looked at when it is used)
      try { const its = peers(component); url = typeof its === "object" && its && Object.hasOwn(its, port) ? (its as Record<string, unknown>)[port] : undefined; } catch { url = undefined; }
      if (typeof url === "string") this.judge({ component, port, url }); else { this.all.delete(`${component} ${port}`); delete this.known[component]![port]; }
    }
  }
  private judge({ component, port, url }: Pick<Call, "component" | "port" | "url">): void {
    const its: Call = { component, port, url, late: this.tell !== undefined, ...answers(url, this.listens, this.names) };
    this.all.set(`${component} ${port}`, its);
    if (its.at !== undefined) this.known[component]![port] = its.at; else delete this.known[component]![port];
  }
  /** What could stand in the way of the calls of which it is not known where they go, each with the circle that it would be part of */
  private open(): { its: Call; error: NonNullable<ReturnType<Plan["circle"]>> }[] {
    const all = [...this.all.values()], of: Record<string, Record<string, string | readonly string[]>> = Object.fromEntries(Object.entries(this.known).map(([n, ports]) => [n, { ...ports }]));
    for (const c of all) if (c.could) of[c.component]![c.port] = c.could;
    return all.flatMap((its) => { const error = its.could && this.circle!(of, [its.component, its.port]); return error ? [{ its, error }] : []; });
  }
  /** Looks up the names of those calls that can be part of a circle, all together and for no longer than `PATIENCE`, and looks at the addresses again. Where there is none, nobody is asked, and nobody waits */
  async ask(circle: Plan["circle"]): Promise<void> {
    this.circle = circle;
    const names = [...new Set(this.open().flatMap(({ its }) => its.names!))];
    if (!names.length) return;
    await this.names.find(names);
    for (const c of [...this.all.values()]) if (c.could) this.judge(c);
  }
  /** The service runs: from now on `tell` hears of each address that is new and closes a circle, and of each that could and of which nobody can say where it goes */
  from(tell: (text: string) => void): void {
    this.tell = tell;
    this.tells();
    // (an address that came while the service began: its names are looked up now, and the start does not wait for that)
    if (this.open().some(({ its }) => its.names!.some((n) => !this.names.why.has(n)))) void this.news();
  }
  private async news(): Promise<void> {
    this.asking++;
    try { await this.ask(this.circle!); } finally { this.asking--; }
    this.tells();
  }
  private tells(): void {
    const say = ({ port, component, url }: Call, text: (at: string, of: string) => string): void => { const is = `log_circle: ${text(new URL(url).origin, `the address of the port ${port} of ${component}`)}`; if (!this.said.has(is)) { this.said.add(is); this.tell!(is); } };
    for (const its of this.all.values()) {
      const error = its.late && its.at !== undefined && this.circle!(this.known, [its.component, its.port]);
      if (error) say(its, (at, of) => `${of} is ${at} now, and ${its.at!} answers there. A start with it is refused: ${error.message}`);
    }
    for (const { its, error } of this.open()) {
      const why = its.names!.map((n) => this.names.why.get(n)), peer = (error.coded!.values!.path as string[])[1]!;
      if (!why.includes(undefined)) say(its, (at, of) => `nobody can say where ${of} goes, ${at}: ${why.length ? why.join("; ") : "more than one component listens at that port, and the name has the number of each"}. If ${peer} answers there, it can be part of a circle with which a start is refused: ${error.message}`);
    }
  }
  /** the peers of the host, for the runtime of `component`: what it reads there is looked at */
  read(component: string, peers: Record<string, string>): Record<string, string> {
    if (typeof peers !== "object" || !peers) return peers;
    const over = this.over[component]!;
    let its = over.get(peers);
    if (!its) over.set(peers, its = new Proxy(peers, { get: (t, port) => { const url: unknown = Reflect.get(t, port); if (typeof port === "string" && typeof url === "string") this.used(component, port, url); return url; } }));
    return its;
  }
  private used(component: string, port: string, url: string): void {
    const had = this.all.get(`${component} ${port}`), same = had?.url === url;
    if (!this.tell || !this.requires[component]!.includes(port) || (same && (!had.could || this.asking))) return;
    if (!same) this.judge({ component, port, url });
    void this.news();
  }
}
