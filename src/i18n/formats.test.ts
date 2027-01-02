import { describe, expect, it } from "vitest";
import {
  collator,
  dateTimeFormat,
  formatTag,
  numberFormat,
  WEEK_START,
} from "./formats";
import { LOCALES } from "./locales";

const at = new Date("2027-03-07T23:30:00Z");
const options = {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "Europe/Berlin",
} as const;

describe("formats by language", () => {
  it("writes date and time in the zone that is asked for", () => {
    expect(dateTimeFormat("de", options).format(at)).toBe(
      "8. März 2027 um 00:30",
    );
    expect(dateTimeFormat("en", options).format(at)).toBe(
      "March 8, 2027 at 12:30 AM",
    );
  });

  it("writes numbers", () => {
    expect(numberFormat("de").format(1234.5)).toBe("1.234,5");
    expect(numberFormat("en").format(1234.5)).toBe("1,234.5");
  });

  it("sorts", () => {
    const sorted = (locale: "de" | "en") =>
      ["b10", "ä", "b9", "z"].sort(collator(locale, { numeric: true }).compare);
    expect(sorted("de")).toEqual(["ä", "b9", "b10", "z"]);
    expect(sorted("en")).toEqual(["ä", "b9", "b10", "z"]);
  });

  it("begins the week as the region of the language does in CLDR", () => {
    for (const { code } of LOCALES) {
      const region = new Intl.Locale(code).maximize().region;
      expect(formatTag(code)).toBe(`${code}-${region}`);
    }
    expect(WEEK_START).toEqual({ de: 1, en: 7 });
  });
});
