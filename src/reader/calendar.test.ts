import { describe, expect, it } from "vitest";
import {
  MAX_DATES_PER_MONTH,
  readCalendarSchema,
  type CalendarDate,
} from "@/lib/reader/calendar";
import { readCalendar } from "./calendar";
import { Unreadable } from "./limits";

// Calendars as Google, Outlook and Apple write them, with nothing in them that belongs to anybody.

const lines = (...parts: string[]) => parts.join("\r\n");
const file = (...parts: string[]) =>
  Buffer.from(
    lines("BEGIN:VCALENDAR", "VERSION:2.0", ...parts, "END:VCALENDAR", ""),
  );
const event = (...parts: string[]) =>
  lines("BEGIN:VEVENT", ...parts, "END:VEVENT");

const BERLIN = lines(
  "BEGIN:VTIMEZONE",
  "TZID:Europe/Berlin",
  "X-LIC-LOCATION:Europe/Berlin",
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "TZNAME:GMT+2",
  "DTSTART:19700329T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "TZNAME:GMT+1",
  "DTSTART:19701025T030000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
  "END:STANDARD",
  "END:VTIMEZONE",
);
const W_EUROPE = lines(
  "BEGIN:VTIMEZONE",
  "TZID:W. Europe Standard Time",
  "BEGIN:STANDARD",
  "DTSTART:16010101T030000",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10",
  "END:STANDARD",
  "BEGIN:DAYLIGHT",
  "DTSTART:16010101T020000",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3",
  "END:DAYLIGHT",
  "END:VTIMEZONE",
);

function dates(data: Buffer, ...months: string[]): CalendarDate[] {
  const read = readCalendarSchema.parse(readCalendar(data, months));
  // What is kept has the same dates in it.
  expect(readCalendar(Buffer.from(read.content), months)).toEqual(read);
  const found = new Map(
    read.months.flatMap((month) => {
      expect(month.incomplete).toBe(false);
      return month.dates.map((date) => [date.key, date] as const);
    }),
  );
  return [...found.values()];
}
const starts = (data: Buffer, ...months: string[]) =>
  dates(data, ...months).map(({ start }) => start);

describe("the calendars of others", () => {
  it("reads a series of Google with a date left out and one moved to another day", () => {
    const google = file(
      "PRODID:-//Google Inc//Google Calendar 70.9054//EN",
      "X-WR-TIMEZONE:Europe/Berlin",
      BERLIN,
      event(
        "DTSTART;TZID=Europe/Berlin:20270316T180000",
        "DTEND;TZID=Europe/Berlin:20270316T193000",
        "RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270420T215959Z",
        "EXDATE;TZID=Europe/Berlin:20270323T180000",
        "DTSTAMP:20270101T000000Z",
        "ATTENDEE;CN=Anna:mailto:anna@example.org",
        "UID:chor@example.org",
        "SUMMARY:Chor",
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        "TRIGGER:-P0DT0H30M0S",
        "END:VALARM",
      ),
      event(
        "DTSTART;TZID=Europe/Berlin:20270407T200000",
        "DTEND;TZID=Europe/Berlin:20270407T213000",
        "RECURRENCE-ID;TZID=Europe/Berlin:20270406T180000",
        "UID:chor@example.org",
        "SUMMARY:Chor verschoben",
      ),
    );
    expect(
      dates(google, "2027-03", "2027-04").map(({ title, start, end }) => [
        title,
        start,
        end,
      ]),
    ).toEqual([
      ["Chor", "2027-03-16T17:00:00Z", "2027-03-16T18:30:00Z"],
      // The clocks have changed, the hour on them has not.
      ["Chor", "2027-03-30T16:00:00Z", "2027-03-30T17:30:00Z"],
      ["Chor verschoben", "2027-04-07T18:00:00Z", "2027-04-07T19:30:00Z"],
      ["Chor", "2027-04-13T16:00:00Z", "2027-04-13T17:30:00Z"],
      ["Chor", "2027-04-20T16:00:00Z", "2027-04-20T17:30:00Z"],
    ]);
    const { content } = readCalendar(google, ["2027-03"]);
    expect(content).not.toMatch(/anna|google\.com|VALARM|DTSTAMP/);
  });

  it.each([
    ["with its description", W_EUROPE],
    ["only by its name", ""],
  ])("knows the time zone of Outlook %s", (_, zone) => {
    const outlook = file(
      "METHOD:PUBLISH",
      ...(zone ? [zone] : []),
      event(
        "UID:040000008200E00074C5B7101A82E008",
        "SUMMARY;LANGUAGE=de-DE:Jour fixe",
        "DTSTART;TZID=W. Europe Standard Time:20270322T093000",
        "DTEND;TZID=W. Europe Standard Time:20270322T103000",
        "RRULE:FREQ=WEEKLY;UNTIL=20270412T073000Z;INTERVAL=1;BYDAY=MO;WKST=MO",
        // One that is no date of the series, before one that is.
        "EXDATE;TZID=W. Europe Standard Time:20270330T093000,20270405T093000",
      ),
      event(
        "UID:040000008200E00074C5B7101A82E008",
        "RECURRENCE-ID;TZID=W. Europe Standard Time:20270412T093000",
        "DTSTART;TZID=W. Europe Standard Time:20270503T140000",
        "DTEND;TZID=W. Europe Standard Time:20270503T150000",
      ),
    );
    expect(starts(outlook, "2027-03", "2027-04", "2027-05")).toEqual([
      "2027-03-22T08:30:00Z",
      "2027-03-29T07:30:00Z",
      "2027-05-03T12:00:00Z",
    ]);
  });

  it("reads additional, called off and counted dates of Apple", () => {
    const apple = file(
      BERLIN,
      event(
        "UID:6A2B",
        "SUMMARY:Yoga",
        "DTSTART;TZID=Europe/Berlin:20270326T070000",
        "DURATION:PT45M",
        "RRULE:FREQ=DAILY;COUNT=5",
        "RDATE;TZID=Europe/Berlin:20270402T080000",
        "EXDATE;TZID=Europe/Berlin:20270327T070000",
      ),
      event(
        "UID:6A2B",
        "RECURRENCE-ID;TZID=Europe/Berlin:20270329T070000",
        "STATUS:CANCELLED",
        "DTSTART;TZID=Europe/Berlin:20270329T070000",
      ),
      event("UID:off", "STATUS:CANCELLED", "DTSTART:20270328T100000Z"),
    );
    expect(
      dates(apple, "2027-03", "2027-04").map(({ start, end }) => [start, end]),
    ).toEqual([
      ["2027-03-26T06:00:00Z", "2027-03-26T06:45:00Z"],
      ["2027-03-28T05:00:00Z", "2027-03-28T05:45:00Z"],
      ["2027-03-30T05:00:00Z", "2027-03-30T05:45:00Z"],
      ["2027-04-02T06:00:00Z", "2027-04-02T06:45:00Z"],
    ]);
  });

  it("keeps days as days, with the end after the last one", () => {
    const days = file(
      event(
        "UID:a",
        "SUMMARY:Urlaub",
        "DTSTART;VALUE=DATE:20270428",
        "DTEND;VALUE=DATE:20270505",
      ),
      event("UID:b", "SUMMARY:Tag der Arbeit", "DTSTART;VALUE=DATE:20270501"),
      event(
        "UID:c",
        "DTSTART;VALUE=DATE:20270503",
        "DURATION:P2D",
        "RRULE:FREQ=YEARLY",
        "EXDATE;VALUE=DATE:20280503",
      ),
    );
    expect(
      dates(days, "2027-05").map(({ title, start, end }) => [
        title,
        start,
        end,
      ]),
    ).toEqual([
      ["Urlaub", "2027-04-28", "2027-05-05"],
      ["Tag der Arbeit", "2027-05-01", "2027-05-02"],
      [null, "2027-05-03", "2027-05-05"],
    ]);
    // The same one in every month that it touches.
    const read = readCalendar(days, ["2027-04", "2027-05"]);
    expect(read.months[0]!.dates[0]!.key).toBe(read.months[1]!.dates[0]!.key);
    expect(starts(days, "2028-05", "2029-05")).toEqual(["2029-05-03"]);
  });

  it("takes a time without a zone as it is, and one of an unknown zone in that of the calendar", () => {
    const local = event("UID:a", "DTSTART:20270610T120000");
    const unknown = event(
      "UID:b",
      "DTSTART;TZID=Mittelerde:20270611T120000",
      "DTEND;TZID=Mittelerde:20270611T130000",
    );
    expect(starts(file(local, unknown), "2027-06")).toEqual([
      "2027-06-10T12:00:00",
      "2027-06-11T12:00:00",
    ]);
    expect(
      starts(file("X-WR-TIMEZONE:America/New_York", local, unknown), "2027-06"),
    ).toEqual(["2027-06-10T12:00:00", "2027-06-11T16:00:00Z"]);
  });

  it("finds a zone behind the prefix of a program, and without a useful description", () => {
    const at = (tzid: string, ...more: string[]) =>
      starts(
        file(...more, event("UID:a", `DTSTART;TZID=${tzid}:20270610T120000`)),
        "2027-06",
      );
    const noon = ["2027-06-10T10:00:00Z"];
    expect(at("/citadel.org/20070227_1/Europe/Berlin")).toEqual(noon);
    expect(at("Europe/Berlin")).toEqual(noon);
    expect(at('"Romance Standard Time"')).toEqual(noon);
    expect(
      at(
        "Europe/Berlin",
        lines("BEGIN:VTIMEZONE", "TZID:Europe/Berlin", "END:VTIMEZONE"),
      ),
    ).toEqual(noon);
    expect(at("UTC")).toEqual(["2027-06-10T12:00:00Z"]);
  });

  it("moves a time that the change of the clock skips behind the gap", () => {
    const night = (...zone: string[]) =>
      starts(
        file(
          ...zone,
          event(
            "UID:a",
            "DTSTART;TZID=Europe/Berlin:20270327T023000",
            "RRULE:FREQ=DAILY;COUNT=3",
          ),
        ),
        "2027-03",
      );
    const expected = [
      "2027-03-27T01:30:00Z",
      "2027-03-28T01:30:00Z",
      "2027-03-29T00:30:00Z",
    ];
    expect(night()).toEqual(expected);
    expect(night(BERLIN)).toEqual(expected);
  });

  it("counts the weeks of a series from its first date, however long ago", () => {
    const biweekly = event(
      "UID:a",
      "DTSTART;TZID=Europe/Berlin:20100105T200000",
      "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH",
    );
    const found = starts(file(biweekly), "2027-06");
    expect(found.length).toBeGreaterThan(3);
    for (const start of found) {
      const days =
        (Date.parse(start.slice(0, 10)) - Date.parse("2010-01-05")) /
        86_400_000;
      expect([0, 2]).toContain(days % 14);
    }
  });

  it("has a date on the last day of a rule that ends with a day", () => {
    const until = event(
      "UID:a",
      "DTSTART;TZID=Europe/Berlin:20270601T200000",
      "RRULE:FREQ=DAILY;UNTIL=20270603",
    );
    expect(starts(file(until), "2027-06")).toHaveLength(3);
  });
});

describe("what a calendar must not do", () => {
  it("shows its texts as one line of text, and only links with https", () => {
    const [date] = dates(
      file(
        event(
          "UID:a",
          "DTSTART:20270610T120000Z",
          "SUMMARY:<b>Zeile</b>\\n\u0007zwei \u202eund\\, mehr\\; Ende",
          `LOCATION:${"ä".repeat(300)}`,
          "URL:javascript:alert(1)",
        ),
      ),
      "2027-06",
    );
    expect(date).toMatchObject({
      title: "<b>Zeile</b> zwei und, mehr; Ende",
      location: "ä".repeat(200),
      url: null,
    });
    const link = (url: string) =>
      dates(
        file(event("UID:a", "DTSTART:20270610T120000Z", `URL:${url}`)),
        "2027-06",
      )[0]!.url;
    expect(link("https://example.org/a?b=1")).toBe("https://example.org/a?b=1");
    expect(link("http://example.org/")).toBeNull();
    expect(link("https://user:word@example.org/")).toBeNull();
  });

  it("goes on for ever: only the months asked for are worked out", () => {
    const endless = file(
      event("UID:a", "DTSTART:20100101T080000Z", "RRULE:FREQ=DAILY"),
    );
    // With the days around them.
    expect(starts(endless, "2027-02")).toHaveLength(30);
  });

  it("has more dates than fit", () => {
    const read = readCalendar(
      file(
        event("UID:a", "DTSTART:20270610T000000Z", "RRULE:FREQ=MINUTELY"),
        event("UID:b", "DTSTART;VALUE=DATE:20270601", "SUMMARY:Einmal"),
      ),
      ["2027-04", "2027-06"],
    );
    expect(read.months[0]).toEqual({
      month: "2027-04",
      dates: [],
      incomplete: false,
    });
    expect(read.months[1]!.incomplete).toBe(true);
    expect(read.months[1]!.dates).toHaveLength(MAX_DATES_PER_MONTH);
    expect(read.months[1]!.dates[0]!.title).toBe("Einmal");
  });

  it.each([
    ["never comes", "RRULE:FREQ=SECONDLY;BYMONTH=2;BYMONTHDAY=30"],
    ["is too far away", "RRULE:FREQ=SECONDLY"],
  ])("ends with a rule whose date %s", (_, rule) => {
    const read = readCalendar(
      file(
        event("UID:a", "DTSTART:19900101T000000Z", rule),
        event("UID:b", "DTSTART:20270610T120000Z", "SUMMARY:Bleibt"),
        event("UID:c", "DTSTART:20270611T120000Z", "RRULE:FREQ=DAILY;COUNT=2"),
      ),
      ["2027-06"],
      { seriesMs: 200, totalMs: 2_000 },
    );
    expect(read.months[0]!.incomplete).toBe(true);
    expect(read.months[0]!.dates).toHaveLength(3);
  });

  it("costs the good events nothing when one is broken", () => {
    const read = readCalendar(
      file(
        event("UID:a", "DTSTART:nonsense"),
        event("UID:b", "SUMMARY:Ohne Beginn"),
        event("UID:c", "DTSTART:20270610T120000Z", "RRULE:FREQ=SOMETIMES"),
        event("UID:d", "DTSTART:20270610T120000Z"),
      ),
      ["2027-06"],
    );
    expect(read.months[0]).toMatchObject({ incomplete: true });
    expect(read.months[0]!.dates).toHaveLength(1);
  });

  it.each([
    ["a page to sign in", "<!doctype html><title>Anmelden</title>"],
    ["nothing", ""],
    [
      "the first part of a calendar",
      lines("BEGIN:VCALENDAR", event("UID:a", "DTSTART:20270610T120000Z")),
    ],
  ])("is not read when it is %s", (_, text) => {
    expect(() => readCalendar(Buffer.from(text), ["2027-06"])).toThrow(
      new Unreadable("damaged"),
    );
  });

  it("has too many events", () => {
    const many = Array.from({ length: 20_001 }, () => event());
    expect(() => readCalendar(file(...many), ["2027-06"])).toThrow(
      new Unreadable("too-large"),
    );
  });
});
