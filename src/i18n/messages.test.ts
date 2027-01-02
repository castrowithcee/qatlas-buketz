import { createTranslator } from "next-intl";
import type german from "./messages/de/frame.json";
import { describe, expect, it } from "vitest";
import { loadMessages, withFallback } from "./messages";

describe("the texts of a language", () => {
  it("stand in English where one is missing", () => {
    const t = createTranslator({
      locale: "de",
      messages: withFallback(
        { a: { one: "One", two: "Two" } },
        { a: { one: "Eins" } },
      ) as { a: { one: string; two: string } },
    });
    expect([t("a.one"), t("a.two")]).toEqual(["Eins", "Two"]);
  });

  it("count none, one and two", async () => {
    for (const [locale, expected] of [
      ["de", ["0 Bereiche", "1 Bereich", "2 Bereiche"]],
      ["en", ["0 areas", "1 area", "2 areas"]],
    ] as const) {
      const t = createTranslator({
        locale,
        messages: (await loadMessages(locale)) as { frame: typeof german },
      });
      expected.forEach((words, max) =>
        expect(t("frame.phoneBar.explained", { max })).toContain(words),
      );
    }
  });
});
