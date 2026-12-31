import ICAL from "ical.js";
import { describe, expect, it } from "vitest";
import { buildCalendar, type FeedEntry } from "./ics";

const URL_OF = "https://app.test/workspaces/w/projekte/p/aufgaben/t";

const entry = (over: Partial<FeedEntry>): FeedEntry => ({
  taskId: "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10",
  kind: "deadline",
  title: "Angebot",
  projectName: "Vertrieb",
  url: URL_OF,
  day: "2031-03-15",
  at: null,
  updatedAt: "2031-01-01T10:00:00.000Z",
  ...over,
});

/** Read by a parser of its own, not by what wrote it. */
const read = (body: string) =>
  new ICAL.Component(ICAL.parse(body))
    .getAllSubcomponents("vevent")
    .map((component) => new ICAL.Event(component));

describe("buildCalendar", () => {
  it("gives an all-day date with the day after it as its end", () => {
    const body = buildCalendar([entry({ day: "2031-03-31" })]);
    expect(body).toContain("DTSTART;VALUE=DATE:20310331");
    expect(body).toContain("DTEND;VALUE=DATE:20310401");
    const [event] = read(body);
    expect(event!.startDate.isDate).toBe(true);
  });

  it("gives an instant in UTC, on both sides of a change of the clock", () => {
    // 09:00 in Berlin on the day before and after the change in March 2031.
    const body = buildCalendar(
      ["2031-03-29T08:00:00.000Z", "2031-03-31T07:00:00.000Z"].map((at, n) =>
        entry({ taskId: `task-${n}`, day: null, at }),
      ),
    );
    expect(body).toContain("DTSTART:20310329T080000Z");
    expect(body).toContain("DTSTART:20310331T070000Z");
    const berlin = new Intl.DateTimeFormat("de-DE", {
      timeZone: "Europe/Berlin",
      timeStyle: "short",
    });
    expect(
      read(body).map((event) => berlin.format(event.startDate.toJSDate())),
    ).toEqual(["09:00", "09:00"]);
  });

  it("folds long lines at 75 octets and keeps umlauts and emoji whole", () => {
    const title = `${"Überprüfung der Öfen ".repeat(12)}${"😀".repeat(30)}`;
    const body = buildCalendar([entry({ title })]);
    for (const line of body.split("\r\n")) {
      expect(Buffer.byteLength(line), line).toBeLessThanOrEqual(75);
    }
    expect(read(body)[0]!.summary).toBe(`Deadline: ${title}`);
  });

  it("lets no title bring in a line or a property of its own", () => {
    const title =
      "a\r\nEND:VEVENT\r\nBEGIN:VEVENT\nSUMMARY:x\rUID:y;z,\\n\u0000\u2028w";
    const body = buildCalendar([entry({ title, projectName: title })]);
    const events = read(body);
    expect(events).toHaveLength(1);
    expect(events[0]!.uid).toBe(
      "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10-deadline@qatlas-one",
    );
    expect(events[0]!.summary).toBe(
      "Deadline: a END:VEVENT BEGIN:VEVENT SUMMARY:x UID:y;z,\\n w",
    );
    expect(body).not.toMatch(/(?<!\r)\n|\r(?!\n)/);
    expect(body.match(/^BEGIN:VEVENT/gm)).toHaveLength(1);
  });

  it("says nothing but that a task is due where titles are off", () => {
    const body = buildCalendar([
      entry({ title: null, projectName: null }),
      entry({ kind: "planned", title: null, projectName: null }),
    ]);
    expect(body).not.toContain("Angebot");
    expect(body).not.toContain("Vertrieb");
    expect(body).not.toContain("LOCATION");
    for (const event of read(body)) {
      expect(event.summary).toBe("Aufgabe fällig");
      expect(event.description).toBe(URL_OF);
    }
  });

  it("keeps one identity per task and kind, also after it was moved", () => {
    const before = read(
      buildCalendar([entry({ kind: "planned" }), entry({})]),
    ).map((event) => event.uid);
    const after = read(
      buildCalendar([
        entry({ kind: "planned", day: "2031-04-01" }),
        entry({ day: "2031-04-02", title: "Anders" }),
      ]),
    ).map((event) => event.uid);
    expect(after).toEqual(before);
    expect(new Set(before).size).toBe(2);
  });

  it("gives the same text for the same tasks", async () => {
    const first = buildCalendar([entry({})]);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(buildCalendar([entry({})])).toBe(first);
  });
});
