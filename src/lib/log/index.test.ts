import { describe, expect, it } from "vitest";
import { buildLogLine, errorFields } from "@/lib/log";

describe("buildLogLine", () => {
  it("writes one JSON object with time, level and message", () => {
    const line = buildLogLine("info", "hello", { jobId: 7 }, new Date(0));
    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({
      jobId: 7,
      time: "1970-01-01T00:00:00.000Z",
      level: "info",
      message: "hello",
    });
  });

  it("redacts sensitive field names and protects reserved keys", () => {
    const parsed = JSON.parse(
      buildLogLine("warn", "m", {
        password: "x",
        payload: { a: 1 },
        level: "debug",
      }),
    );
    expect(parsed.password).toBe("[redacted]");
    expect(parsed.payload).toBe("[redacted]");
    expect(parsed.level).toBe("warn");
  });
});

describe("errorFields", () => {
  it("keeps name and code but not the message", () => {
    const error = Object.assign(new Error("postgres://u:pw@host"), {
      code: "ECONNREFUSED",
    });
    expect(errorFields(error)).toEqual({
      error: "Error",
      code: "ECONNREFUSED",
    });
  });
});
