import { readdirSync, readFileSync } from "node:fs";
import {
  parse,
  TYPE,
  type MessageFormatElement,
} from "@formatjs/icu-messageformat-parser";
import { describe, expect, it } from "vitest";
import { LOCALES, SOURCE_LOCALE } from "./locales";
import { MESSAGE_AREAS, type Messages } from "./messages";

const folder = new URL("./messages/", import.meta.url);

/** Every text by its full key. */
const flatten = (messages: Messages, prefix = ""): [string, string][] =>
  Object.entries(messages).flatMap(([key, value]) =>
    typeof value === "string"
      ? [[prefix + key, value]]
      : flatten(value, `${prefix}${key}.`),
  );

const textsOf = (locale: string, area: string) =>
  new Map(
    flatten(
      JSON.parse(
        readFileSync(new URL(`${locale}/${area}.json`, folder), "utf8"),
      ),
    ),
  );

/** The names of the values that a text takes. */
function argumentsOf(elements: MessageFormatElement[]): string[] {
  return elements.flatMap((element) => {
    if (element.type === TYPE.literal || element.type === TYPE.pound) return [];
    if (element.type === TYPE.tag) {
      return [element.value, ...argumentsOf(element.children)];
    }
    const nested =
      element.type === TYPE.plural || element.type === TYPE.select
        ? Object.values(element.options).flatMap((it) => argumentsOf(it.value))
        : [];
    return [element.value, ...nested];
  });
}

/** What differs between the texts of a language and those of the source. */
function problems(
  file: string,
  source: Map<string, string>,
  own: Map<string, string>,
): string[] {
  const names = (key: string, text: string) => {
    try {
      return [...new Set(argumentsOf(parse(text)))].sort().join(", ");
    } catch (error) {
      found.push(`${file}: ${key} is no ICU message (${String(error)})`);
      return undefined;
    }
  };
  const found = [
    ...[...source.keys()]
      .filter((key) => !own.has(key))
      .map((key) => `${file}: ${key} is missing`),
    ...[...own.keys()]
      .filter((key) => !source.has(key))
      .map((key) => `${file}: ${key} is not in the source language`),
  ];
  for (const [key, text] of own) {
    const mine = names(key, text);
    const other = source.get(key);
    if (other === undefined || mine === undefined) continue;
    const theirs = [...new Set(argumentsOf(parse(other)))].sort().join(", ");
    if (mine !== theirs) {
      found.push(`${file}: ${key} takes {${mine}} instead of {${theirs}}`);
    }
  }
  return found;
}

describe("the text files", () => {
  it.each(LOCALES.map(({ code }) => code))(
    "of %s have one file per area",
    (locale) => {
      expect(readdirSync(new URL(locale, folder)).sort()).toEqual(
        MESSAGE_AREAS.map((area) => `${area}.json`).sort(),
      );
    },
  );

  it("have a folder per language", () => {
    expect(readdirSync(folder).sort()).toEqual(
      LOCALES.map(({ code }) => code).sort(),
    );
  });

  it.each(LOCALES.map(({ code }) => code))(
    "of %s have the keys and values of the source",
    (locale) => {
      expect(
        MESSAGE_AREAS.flatMap((area) =>
          problems(
            `messages/${locale}/${area}.json`,
            textsOf(SOURCE_LOCALE, area),
            textsOf(locale, area),
          ),
        ),
      ).toEqual([]);
    },
  );

  it("are refused with file and key", () => {
    const source = new Map([
      ["a", "{n, plural, one {# x} other {# y}}"],
      ["b", "B"],
    ]);
    const own = new Map([
      ["a", "{count}"],
      ["c", "{"],
    ]);
    expect(problems("f.json", source, own)).toEqual([
      "f.json: b is missing",
      "f.json: c is not in the source language",
      "f.json: a takes {count} instead of {n}",
      expect.stringContaining("f.json: c is no ICU message"),
    ]);
  });
});
