/**
 * Reads a calendar in the format of RFC 5545 that nobody trusts: what is worth keeping of it, and its dates in single
 * months. Whatever it does not end by itself ends with the process, see server.ts.
 */
import { createHash } from "node:crypto";
import ICAL from "ical.js";
import { withTimeLimit } from "@/lib/pages/collab/time-limit";
import {
  CALENDAR_TEXT_LIMITS,
  MAX_CALENDAR_EVENTS,
  MAX_DATES_PER_MONTH,
  MAX_KEPT_BYTES,
  MAX_MONTH_BYTES,
  type CalendarDate,
  type ReadCalendar,
} from "@/lib/reader/calendar";
import { cleanText } from "@/lib/reader/protocol";
import { DescribedZone, namedZone } from "./calendar-zones";
import { Unreadable } from "./limits";

const DAY = 86_400_000;
const DEFAULT_TIMES = {
  /** For a single recurring event. A rule can go on for ever without a date. */
  seriesMs: 1_000,
  /** For all of them. */
  totalMs: 8_000,
};

type Property = [string, Record<string, string>, string, ...unknown[]];
type Component = [string, Property[], Component[]];

// Nobody who attends, no alarm and no attachment.
const KEPT = new Set([
  "uid",
  "dtstart",
  "dtend",
  "duration",
  "rrule",
  "rdate",
  "exdate",
  "recurrence-id",
  "sequence",
  "status",
  "summary",
  "location",
  "url",
]);
const KEPT_OF_ZONES = new Set([
  "dtstart",
  "rrule",
  "rdate",
  "tzoffsetfrom",
  "tzoffsetto",
]);

const hashOf = (text: string, length: number) =>
  createHash("sha256").update(text).digest("hex").slice(0, length);

/** One line of plain text. The characters that turn the direction of a text could disguise what follows it. */
const plain = (value: unknown, max: number): string =>
  cleanText(
    cleanText(String(value))
      .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
      .replace(/[\s\u2028\u2029]+/g, " ")
      .trim()
      .slice(0, max),
  );

function secureUrl(value: unknown): string | null {
  const url = URL.parse(String(value));
  return url?.protocol === "https:" &&
    !url.username &&
    !url.password &&
    url.href.length <= CALENDAR_TEXT_LIMITS.url
    ? url.href
    : null;
}

type Parts = { events: string[]; zones: string[]; zoneName: string | null };

/** Each event on its own, so that a broken one costs nothing but itself. */
function split(text: string): Parts {
  const lines = text.split(/\r\n|\n|\r/);
  while (lines.at(-1)?.trim() === "") lines.pop();
  // Without the last line some of it is missing, and what was there before is worth more.
  if (
    !/^BEGIN:VCALENDAR\s*$/i.test(lines[0] ?? "") ||
    !/^END:VCALENDAR\s*$/i.test(lines.at(-1)!)
  ) {
    throw new Unreadable("damaged");
  }
  const parts: Parts = { events: [], zones: [], zoneName: null };
  let open: { end: string; lines: string[]; into: string[] } | null = null;
  for (const line of lines) {
    if (open) {
      open.lines.push(line);
      if (line.trimEnd().toUpperCase() === open.end) {
        open.into.push(open.lines.join("\r\n"));
        open = null;
      }
      continue;
    }
    const begin = /^BEGIN:(VEVENT|VTIMEZONE)\s*$/i.exec(line)?.[1];
    if (begin) {
      const name = begin.toUpperCase();
      open = {
        end: `END:${name}`,
        lines: [line],
        into: name === "VEVENT" ? parts.events : parts.zones,
      };
    }
    parts.zoneName ??= /^X-WR-TIMEZONE:(.+)$/i.exec(line)?.[1]?.trim() ?? null;
  }
  if (parts.events.length > MAX_CALENDAR_EVENTS) {
    throw new Unreadable("too-large");
  }
  return parts;
}

/** The event with nothing but what a date is made of. Null for one that is called off as a whole. */
function reduce(source: string): Component | null {
  const [, properties] = ICAL.parse(source) as Component;
  const valueOf = (wanted: string) =>
    properties.find(([name]) => name === wanted)?.[3];
  if (
    /^cancelled$/i.test(String(valueOf("status"))) &&
    valueOf("recurrence-id") === undefined
  ) {
    return null;
  }
  const kept = properties.flatMap((property): Property[] => {
    const [name, { tzid }, type, value] = property;
    if (!KEPT.has(name)) return [];
    const params: Record<string, string> = tzid ? { tzid } : {};
    switch (name) {
      case "uid":
        // It often holds the address of a person. One that was kept already stays as it is.
        return [
          [
            name,
            {},
            "text",
            /^[0-9a-f]{32}$/.test(String(value))
              ? value
              : hashOf(String(value), 32),
          ],
        ];
      case "summary":
      case "location": {
        const text = plain(
          value,
          CALENDAR_TEXT_LIMITS[name === "summary" ? "title" : name],
        );
        return text ? [[name, {}, "text", text]] : [];
      }
      case "url": {
        const url = secureUrl(value);
        return url ? [[name, {}, "uri", url]] : [];
      }
      default:
        return [[name, params, type, ...property.slice(3)]];
    }
  });
  return ["vevent", kept, []];
}

/** The zones of a calendar by the names that its times use. */
class Zones {
  private readonly described = new Map<string, Component>();
  private readonly found = new Map<string, ICAL.Timezone>();
  private readonly fallback: ICAL.Timezone;
  readonly used: Component[] = [];

  constructor(sources: string[], calendarZone: string | null) {
    for (const source of sources) {
      try {
        const [, properties, parts] = ICAL.parse(source) as Component;
        const tzid = properties.find(([name]) => name === "tzid")?.[3];
        const changes = parts.map(([name, inner]): Component => [
          name,
          inner.filter(([it]) => KEPT_OF_ZONES.has(it)),
          [],
        ]);
        if (tzid && changes.length > 0) {
          this.described.set(String(tzid), [
            "vtimezone",
            [["tzid", {}, "text", String(tzid)]],
            changes,
          ]);
        }
      } catch {
        // Then its name has to do.
      }
    }
    // For a zone that nobody knows: that of the calendar, or whatever clock its reader has.
    this.fallback =
      (calendarZone && namedZone(calendarZone)) || ICAL.Timezone.localTimezone;
  }

  get(tzid: string): ICAL.Timezone {
    let zone = this.found.get(tzid);
    if (!zone) {
      zone = this.describedZone(tzid) ?? namedZone(tzid) ?? this.fallback;
      this.found.set(tzid, zone);
    }
    return zone;
  }

  private describedZone(tzid: string): ICAL.Timezone | null {
    const component = this.described.get(tzid);
    if (!component) return null;
    try {
      const zone = new DescribedZone({
        tzid,
        component: new ICAL.Component(component),
      });
      const isGood = withTimeLimit(DEFAULT_TIMES.seriesMs, () => {
        // Works out all changes of its clock up to then.
        zone.utcOffset(ICAL.Time.fromData({ year: 2100, month: 1, day: 1 }));
        return (zone as unknown as { changes: unknown[] }).changes.length > 0;
      });
      if (!isGood) return null;
      this.used.push(component);
      return zone;
    } catch {
      return null;
    }
  }
}

type Month = ReadCalendar["months"][number] & {
  from: number;
  to: number;
  bytes: number;
};

const monthAt = (month: string, plus = 0) => {
  const [year, number] = month.split("-").map(Number);
  return Date.UTC(year!, number! - 1 + plus);
};

const isLocal = (time: ICAL.Time) => time.zone === ICAL.Timezone.localTimezone;
/** Milliseconds, for a time without a zone as if it were in UTC. */
const at = (time: ICAL.Time) =>
  time.isDate
    ? Date.UTC(time.year, time.month - 1, time.day)
    : time.toUnixTime() * 1000;
const dayOf = (time: ICAL.Time) => time.toString().slice(0, 10);
/** What a RECURRENCE-ID or EXDATE names: a day, or an instant. */
const nameOf = (time: ICAL.Time) => (time.isDate ? dayOf(time) : at(time));

type Event = {
  component: ICAL.Component;
  uid: string;
  start: ICAL.Time;
};

export function readCalendar(
  data: Uint8Array,
  wanted: readonly string[],
  { seriesMs, totalMs } = DEFAULT_TIMES,
): ReadCalendar {
  // Without the byte order mark, which the decoder takes away.
  const parts = split(new TextDecoder().decode(data).trimStart());
  const zones = new Zones(parts.zones, parts.zoneName);
  const root = new ICAL.Component("vcalendar");
  root.getTimeZoneByID = (tzid) => zones.get(tzid);

  const months = wanted.map((month): Month => ({
    month,
    dates: [],
    incomplete: false,
    // A day more on both sides, because the month of the reader begins and ends elsewhere.
    from: monthAt(month) - DAY,
    to: monthAt(month, 1) + DAY,
    bytes: 0,
  }));
  const end = Math.max(...months.map(({ to }) => to));
  const missing = (after = -Infinity) => {
    for (const month of months) if (month.to > after) month.incomplete = true;
  };
  const isFull = ({ dates, bytes }: Month) =>
    dates.length >= MAX_DATES_PER_MONTH || bytes >= MAX_MONTH_BYTES;

  const keys = new Map<string, number>();
  function add(
    { component, uid }: Event,
    /** Which date of the series it is. */
    name: string | number,
    start: ICAL.Time,
    until: number,
  ) {
    const from = at(start);
    // An event without a length counts when it begins.
    const touched = months.filter(
      (month) => from < month.to && Math.max(until, from + 1) > month.from,
    );
    if (touched.length === 0) return;
    const base = hashOf(`${uid} ${name}`, 16);
    const again = keys.get(base) ?? 0;
    keys.set(base, again + 1);
    const text = (it: string) =>
      (component.getFirstPropertyValue(it) as string | null) ?? null;
    const written = (ms: number) => {
      const iso = new Date(Math.min(ms, Date.UTC(9000, 0))).toISOString();
      if (start.isDate) return iso.slice(0, 10);
      return `${iso.slice(0, 19)}${isLocal(start) ? "" : "Z"}`;
    };
    const date: CalendarDate = {
      key: again ? `${base}-${again}` : base,
      title: text("summary"),
      location: text("location"),
      url: text("url"),
      start: written(from),
      end: written(until),
    };
    const bytes = Buffer.byteLength(JSON.stringify(date)) + 1;
    for (const month of touched) {
      if (isFull(month) || month.bytes + bytes > MAX_MONTH_BYTES) {
        month.incomplete = true;
      } else {
        month.dates.push(date);
        month.bytes += bytes;
      }
    }
  }

  /** When a date that begins then is over. */
  function ending({ component, start }: Event): (from: ICAL.Time) => number {
    const last = component.getFirstPropertyValue("dtend") as ICAL.Time | null;
    const duration = component.getFirstPropertyValue(
      "duration",
    ) as ICAL.Duration | null;
    const atLeast = start.isDate ? DAY : 0;
    if (last && last.isDate === start.isDate) {
      const length = Math.max(atLeast, at(last) - at(start));
      return (from) => at(from) + length;
    }
    if (duration instanceof ICAL.Duration) {
      return (from) => {
        const over = from.clone();
        over.addDuration(duration);
        return Math.max(at(from) + atLeast, at(over));
      };
    }
    return (from) => at(from) + atLeast;
  }

  const kept: Component[] = [];
  const singles: Event[] = [];
  const series: Event[] = [];
  /** Dates of a series that are told on their own, by the series and what they stand for. */
  const moved = new Map<
    string,
    Map<string | number, { event: Event; sequence: number }>
  >();
  for (const source of parts.events) {
    try {
      const reduced = reduce(source);
      if (!reduced) continue;
      const component = new ICAL.Component(reduced, root);
      const start = component.getFirstPropertyValue("dtstart");
      if (!(start instanceof ICAL.Time) || start.year < 1800) {
        throw new Error("no start");
      }
      const uid = String(component.getFirstPropertyValue("uid") ?? "");
      const event = { component, uid, start };
      const stands = component.getFirstPropertyValue("recurrence-id");
      if (stands instanceof ICAL.Time) {
        // shortcut: RANGE=THISANDFUTURE moves only the one date, until a calendar is found that uses it.
        const of = moved.get(uid) ?? new Map();
        moved.set(uid, of);
        const sequence = Number(component.getFirstPropertyValue("sequence"));
        const known = of.get(nameOf(stands));
        if (!known || known.sequence <= sequence) {
          of.set(nameOf(stands), { event, sequence });
        }
      } else if (
        component.hasProperty("rrule") ||
        component.hasProperty("rdate")
      ) {
        series.push(event);
      } else singles.push(event);
      kept.push(reduced);
    } catch {
      missing();
    }
  }

  const guarded = (work: () => void) => {
    try {
      work();
    } catch {
      missing();
    }
  };
  for (const event of singles) {
    guarded(() => add(event, "", event.start, ending(event)(event.start)));
  }
  for (const [, dates] of moved) {
    for (const [name, { event }] of dates) {
      const status = event.component.getFirstPropertyValue("status");
      if (/^cancelled$/i.test(String(status))) continue;
      guarded(() => add(event, name, event.start, ending(event)(event.start)));
    }
  }

  function repeat(event: Event, reached: (ms: number) => void) {
    const { component, uid, start } = event;
    const overAt = ending(event);
    const left = new Set<string | number>(moved.get(uid)?.keys());
    for (const property of component.getAllProperties("exdate")) {
      for (const value of property.getValues() as ICAL.Time[]) {
        const time = value.clone();
        if (!time.isDate && isLocal(time)) time.zone = start.zone;
        left.add(start.isDate ? dayOf(time) : nameOf(time));
      }
    }
    const seen = new Set<number>();
    /** False once nothing that follows can be shown. */
    const take = (time: ICAL.Time, until = overAt(time)): boolean => {
      const from = at(time);
      reached(from);
      if (from >= end) return false;
      if (seen.has(from) || left.has(dayOf(time)) || left.has(from)) {
        return true;
      }
      if (months.every((month) => month.to <= from || isFull(month))) {
        missing(from);
        return false;
      }
      if (months.some((month) => from < month.to && until >= month.from)) {
        seen.add(from);
        add(event, start.isDate ? dayOf(time) : from, time, until);
      }
      return true;
    };
    for (const property of component.getAllProperties("rdate")) {
      for (const value of property.getValues() as (ICAL.Time | ICAL.Period)[]) {
        if (value instanceof ICAL.Period) {
          take(value.start, at(value.getEnd()));
        } else take(value);
      }
    }
    // Also when its rule leaves it out.
    take(start);
    // The rule counts in what the clock shows. Working out the instants of all the years before costs too much.
    const clock = (time: ICAL.Time) => {
      const shown = time.clone();
      if (!shown.isDate) shown.zone = ICAL.Timezone.localTimezone;
      return shown;
    };
    const first = Math.min(...months.map(({ from }) => from));
    const longest = overAt(start) - at(start) + 2 * DAY;
    for (const property of component.getAllProperties("rrule")) {
      const rule = (property.getFirstValue() as ICAL.Recur).clone();
      if (rule.until?.isDate && !start.isDate) {
        const { year, month, day } = rule.until;
        rule.until = ICAL.Time.fromData(
          { year, month, day, hour: 23, minute: 59, second: 59 },
          ICAL.Timezone.localTimezone,
        );
      } else if (rule.until && !isLocal(start)) {
        rule.until = clock(rule.until.convertToZone(start.zone));
      }
      const from = clock(start);
      // Without a count every date is the same some whole steps later, so the years before can be left out.
      const step =
        { DAILY: 1, WEEKLY: 7 }[rule.freq as string]! * rule.interval;
      const steps = Math.floor((first - longest - at(from)) / DAY / step);
      if (!rule.count && steps > 0) from.adjust(steps * step, 0, 0, 0);
      const dates = rule.iterator(from);
      for (let next = dates.next(); next; next = dates.next()) {
        const { year, month, day, hour, minute, second } = next;
        const shown = Date.UTC(year, month - 1, day, hour, minute, second);
        if (shown + longest < first) {
          reached(shown);
          continue;
        }
        const time = next.clone();
        if (!time.isDate) time.zone = start.zone;
        if (!take(time)) break;
      }
    }
  }

  const deadline = performance.now() + totalMs;
  for (const event of series) {
    const time = Math.min(seriesMs, Math.floor(deadline - performance.now()));
    if (time < 1) {
      missing();
      break;
    }
    let last = -Infinity;
    try {
      withTimeLimit(time, () => repeat(event, (ms) => (last = ms)));
    } catch {
      missing(last);
    }
  }

  const content = ICAL.stringify([
    "vcalendar",
    [
      ["version", {}, "text", "2.0"],
      ["prodid", {}, "text", "Qatlas One"],
      ...(parts.zoneName
        ? [["x-wr-timezone", {}, "unknown", plain(parts.zoneName, 100)]]
        : []),
    ],
    [...zones.used, ...kept],
  ] as unknown[]);
  if (Buffer.byteLength(content) > MAX_KEPT_BYTES) {
    throw new Unreadable("too-large");
  }
  return {
    status: "calendar",
    content: `${content}\r\n`,
    months: months.map(({ month, dates, incomplete }) => ({
      month,
      dates: dates.sort((a, b) =>
        a.start === b.start
          ? a.key.localeCompare(b.key)
          : a.start < b.start
            ? -1
            : 1,
      ),
      incomplete,
    })),
  };
}
