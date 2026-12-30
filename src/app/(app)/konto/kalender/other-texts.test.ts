import { describe, expect, it } from "vitest";
import { OTHER_CALENDAR_ERRORS } from "@/lib/calendars/other-rules";
import { ERROR_TEXTS } from "./other-texts";

describe("the errors of a calendar", () => {
  it.each(OTHER_CALENDAR_ERRORS)("%s is told", (error) => {
    expect(ERROR_TEXTS[error].length).toBeGreaterThan(10);
  });
});
