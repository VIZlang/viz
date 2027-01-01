// The monitor of A-TZ1a (docs/design/item4-proof.md, section 8 and 5.6): the offset the host's own tz data gives a zone
// at an instant, to compare with the pinned release's. This is the one place that reads `Intl`, and nothing but the
// breach `tz_rules_differ` depends on it: the clock and every step use the pinned table.
const formats = new Map<string, Intl.DateTimeFormat>();

/** The host's offset of zone `zone` at `t` (ms since 1970-01-01 UTC), in ms, exact to the second, or null when the host
 *  has no data for the zone or does not give its wall clock. Never throws: a monitor changes no step. */
export function hostOffset(zone: string, t: number): number | null {
  try {
    let f = formats.get(zone);
    // a zone the host does not know is a RangeError here
    if (!f) formats.set(zone, (f = new Intl.DateTimeFormat("en-US", { timeZone: zone, calendar: "gregory", numberingSystem: "latn", hourCycle: "h23", era: "short", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })));
    const at = Math.floor(t / 1000) * 1000, part: Record<string, string> = {};
    for (const p of f.formatToParts(at)) part[p.type] = p.value;
    const [y, mo, d, h, mi, s] = ["year", "month", "day", "hour", "minute", "second"].map((k) => Number(part[k]));
    const wall = new Date(0);
    // year 1 BC is year 0 of the calendar the table counts in
    wall.setUTCFullYear(part.era === "BC" ? 1 - y : y, mo - 1, d);
    wall.setUTCHours(h, mi, s, 0);
    const off = wall.getTime() - at;
    return Number.isFinite(off) ? off : null;
  } catch { return null; }
}
