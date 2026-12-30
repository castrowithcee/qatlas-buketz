import ICAL from "ical.js";

/** Zones that a calendar names without describing them: by their IANA name, or by the one that Windows and Outlook use. */

const WINDOWS_ZONES: Record<string, string> = {
  "AUS Central Standard Time": "Australia/Darwin",
  "AUS Eastern Standard Time": "Australia/Sydney",
  "Alaskan Standard Time": "America/Anchorage",
  "Arab Standard Time": "Asia/Riyadh",
  "Arabian Standard Time": "Asia/Dubai",
  "Arabic Standard Time": "Asia/Baghdad",
  "Argentina Standard Time": "America/Argentina/Buenos_Aires",
  "Atlantic Standard Time": "America/Halifax",
  "Azerbaijan Standard Time": "Asia/Baku",
  "Azores Standard Time": "Atlantic/Azores",
  "Bangladesh Standard Time": "Asia/Dhaka",
  "Belarus Standard Time": "Europe/Minsk",
  "Canada Central Standard Time": "America/Regina",
  "Cape Verde Standard Time": "Atlantic/Cape_Verde",
  "Caucasus Standard Time": "Asia/Yerevan",
  "Cen. Australia Standard Time": "Australia/Adelaide",
  "Central America Standard Time": "America/Guatemala",
  "Central Europe Standard Time": "Europe/Budapest",
  "Central European Standard Time": "Europe/Warsaw",
  "Central Standard Time": "America/Chicago",
  "Central Standard Time (Mexico)": "America/Mexico_City",
  "China Standard Time": "Asia/Shanghai",
  "E. Africa Standard Time": "Africa/Nairobi",
  "E. Australia Standard Time": "Australia/Brisbane",
  "E. Europe Standard Time": "Europe/Chisinau",
  "E. South America Standard Time": "America/Sao_Paulo",
  "Eastern Standard Time": "America/New_York",
  "Egypt Standard Time": "Africa/Cairo",
  "FLE Standard Time": "Europe/Kyiv",
  "GMT Standard Time": "Europe/London",
  "GTB Standard Time": "Europe/Bucharest",
  "Georgian Standard Time": "Asia/Tbilisi",
  "Greenwich Standard Time": "Atlantic/Reykjavik",
  "Hawaiian Standard Time": "Pacific/Honolulu",
  "India Standard Time": "Asia/Kolkata",
  "Iran Standard Time": "Asia/Tehran",
  "Israel Standard Time": "Asia/Jerusalem",
  "Jordan Standard Time": "Asia/Amman",
  "Kaliningrad Standard Time": "Europe/Kaliningrad",
  "Korea Standard Time": "Asia/Seoul",
  "Middle East Standard Time": "Asia/Beirut",
  "Morocco Standard Time": "Africa/Casablanca",
  "Mountain Standard Time": "America/Denver",
  "Nepal Standard Time": "Asia/Kathmandu",
  "New Zealand Standard Time": "Pacific/Auckland",
  "Newfoundland Standard Time": "America/St_Johns",
  "Pacific SA Standard Time": "America/Santiago",
  "Pacific Standard Time": "America/Los_Angeles",
  "Pakistan Standard Time": "Asia/Karachi",
  "Romance Standard Time": "Europe/Paris",
  "Russian Standard Time": "Europe/Moscow",
  "SA Pacific Standard Time": "America/Bogota",
  "SE Asia Standard Time": "Asia/Bangkok",
  "Singapore Standard Time": "Asia/Singapore",
  "South Africa Standard Time": "Africa/Johannesburg",
  "Taipei Standard Time": "Asia/Taipei",
  "Tasmania Standard Time": "Australia/Hobart",
  "Tokyo Standard Time": "Asia/Tokyo",
  "Turkey Standard Time": "Europe/Istanbul",
  "US Eastern Standard Time": "America/Indiana/Indianapolis",
  "US Mountain Standard Time": "America/Phoenix",
  "W. Australia Standard Time": "Australia/Perth",
  "W. Central Africa Standard Time": "Africa/Lagos",
  "W. Europe Standard Time": "Europe/Berlin",
};

const DAY_SECONDS = 86_400;

/** As a VTIMEZONE describes it. */
export class DescribedZone extends ICAL.Timezone {
  private readonly known = new Map<string, number>();

  /** As it is, but in a gap the offset before it, as RFC 5545 wants it. */
  override utcOffset(shown: ICAL.Time): number {
    const key = shown.toString();
    let offset = this.known.get(key);
    if (offset === undefined) {
      offset = super.utcOffset(shown);
      const before = this.offsetAfter(shown, -DAY_SECONDS);
      if (
        offset > before &&
        this.offsetAfter(shown, before - offset) === before
      ) {
        offset = before;
      }
      this.known.set(key, offset);
    }
    return offset;
  }

  private offsetAfter(shown: ICAL.Time, seconds: number): number {
    const other = shown.clone();
    other.adjust(0, 0, 0, seconds);
    return super.utcOffset(other);
  }
}

class NamedZone extends ICAL.Timezone {
  private readonly clock: Intl.DateTimeFormat;
  private readonly known = new Map<number, number>();

  /** Throws for a name that is none. */
  constructor(name: string) {
    super({ tzid: name });
    this.clock = new Intl.DateTimeFormat("en-US", {
      timeZone: name,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  }

  /** Seconds that the zone is ahead of UTC when its clock shows the time. As in src/lib/tasks/local-time.ts. */
  override utcOffset(shown: ICAL.Time): number {
    const { year, month, day, hour, minute, second } = shown;
    const wall = Date.UTC(year, month - 1, day, hour, minute, second) / 1000;
    // No clock changes in between.
    const quarter = Math.floor(wall / 900);
    let offset = this.known.get(quarter);
    if (offset === undefined) {
      const before = this.offsetAt(wall - DAY_SECONDS);
      const after = this.offsetAt(wall + DAY_SECONDS);
      offset =
        [before, after].find((it) => this.offsetAt(wall - it) === it) ?? before;
      this.known.set(quarter, offset);
    }
    return offset;
  }

  private offsetAt(instant: number): number {
    const parts = Object.fromEntries(
      this.clock
        .formatToParts(instant * 1000)
        .map(({ type, value }) => [type, Number(value)]),
    );
    return (
      Date.UTC(
        parts.year!,
        parts.month! - 1,
        parts.day,
        parts.hour,
        parts.minute,
        parts.second,
      ) /
        1000 -
      instant
    );
  }
}

/** Null for a name that says nothing. */
export function namedZone(name: string): ICAL.Timezone | null {
  const trimmed = name.trim().replace(/^"|"$/g, "");
  // Some programs put their own prefix before the name: /citadel.org/20070227_1/Europe/Berlin.
  const parts = trimmed.split("/");
  for (const candidate of [
    WINDOWS_ZONES[trimmed] ?? trimmed,
    parts.slice(-3).join("/"),
    parts.slice(-2).join("/"),
  ]) {
    if (/^(?:UTC|GMT|Z)$/i.test(candidate)) return ICAL.Timezone.utcTimezone;
    if (!/^[A-Za-z][A-Za-z0-9_+/-]{1,63}$/.test(candidate)) continue;
    try {
      return new NamedZone(candidate);
    } catch {
      // Not a zone either.
    }
  }
  return null;
}
