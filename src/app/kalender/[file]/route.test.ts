import { beforeEach, describe, expect, it, vi } from "vitest";

const readCalendarFeed = vi.fn();
vi.mock("@/lib/calendars/feed", () => ({ readCalendarFeed }));
const logged: string[] = [];
vi.spyOn(console, "log").mockImplementation((line) => {
  logged.push(String(line));
});
const { GET } = await import("./route");

const SECRET = "s".repeat(43);
const ask = (headers: Record<string, string> = {}) =>
  GET(new Request(`https://app.test/kalender/${SECRET}.ics`, { headers }), {
    params: Promise.resolve({ file: `${SECRET}.ics` }),
  });

beforeEach(() => {
  logged.length = 0;
  readCalendarFeed.mockReset().mockResolvedValue({
    status: "ok",
    body: "BEGIN:VCALENDAR\r\nEND:VCALENDAR",
  });
});

describe("GET /kalender/{file}", () => {
  it("answers with a calendar that is kept and asked for again", async () => {
    const response = await ask();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/calendar; charset=utf-8",
    );
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    const etag = response.headers.get("etag")!;
    for (const known of [etag, `W/${etag}`, `"other", ${etag}`]) {
      const again = await ask({ "if-none-match": known });
      expect(again.status, known).toBe(304);
      expect(again.headers.get("etag")).toBe(etag);
      expect(await again.text()).toBe("");
    }
    expect((await ask({ "if-none-match": '"other"' })).status).toBe(200);
  });

  it("answers what there is nothing for without telling why", async () => {
    readCalendarFeed.mockResolvedValue({ status: "not_found" });
    const response = await ask();
    expect(response.status).toBe(404);
    expect(response.headers.get("etag")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("tells when to come again after too many requests", async () => {
    readCalendarFeed.mockResolvedValue({ status: "limited", retryAfter: 60 });
    const response = await ask();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
  });

  it("keeps the address out of the log when it fails", async () => {
    readCalendarFeed.mockRejectedValue(
      Object.assign(new Error(`failed for /kalender/${SECRET}.ics`), {
        code: "57014",
      }),
    );
    expect((await ask()).status).toBe(503);
    expect(logged).toHaveLength(1);
    expect(logged[0]).not.toContain(SECRET);
  });
});
