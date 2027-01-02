import { describe, expect, it } from "vitest";
import { browserLocale, chooseLocale } from "./choose-locale";
import { readDefaultLocale } from "./default-locale";

const choose = (given: Partial<Parameters<typeof chooseLocale>[0]>) =>
  chooseLocale({
    account: null,
    acceptLanguage: null,
    instanceDefault: "de",
    isComplete: true,
    ...given,
  });

describe("the language of a page", () => {
  it("is the choice of the account, also against the browser", () => {
    expect(choose({ account: "de", acceptLanguage: "en-US" })).toBe("de");
    expect(choose({ account: "en", isComplete: false })).toBe("en");
  });

  it("else follows the browser, by weight and primary subtag", () => {
    expect(browserLocale("fr, en-GB;q=0.7, de;q=0.9")).toBe("de");
    expect(browserLocale("en;q=0, fr")).toBeNull();
    expect(choose({ acceptLanguage: "en-US,en;q=0.9" })).toBe("en");
  });

  it("falls to the instance for a browser that asks for French alone", () => {
    const french = "fr-FR,fr;q=0.9";
    expect(choose({ acceptLanguage: french, instanceDefault: "en" })).toBe(
      "en",
    );
    expect(choose({ acceptLanguage: french })).toBe("de");
  });

  it("is German without a choice while texts are missing", () => {
    expect(
      choose({
        acceptLanguage: "en-US",
        instanceDefault: "en",
        isComplete: false,
      }),
    ).toBe("de");
  });

  it("ignores a choice that is no language of the app", () => {
    expect(choose({ account: "fr", acceptLanguage: "en" })).toBe("en");
  });

  it("refuses a default of the instance that is none", () => {
    expect(readDefaultLocale({})).toBe("de");
    expect(readDefaultLocale({ QONE_DEFAULT_LANGUAGE: "en" })).toBe("en");
    expect(() => readDefaultLocale({ QONE_DEFAULT_LANGUAGE: "fr" })).toThrow(
      "must be one of de, en",
    );
  });
});
