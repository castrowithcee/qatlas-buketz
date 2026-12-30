import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { NODES } from "@/lib/pages/format/schema";
import { SEARCH_KINDS, TRASH_ONLY_KINDS } from "./kinds";
import { normalizeSynonymTerms } from "./synonym-rules";

const directory = fileURLToPath(
  new URL("../../../db/migrations/", import.meta.url),
);
const migrations = readdirSync(directory)
  .map((file) => readFileSync(directory + file, "utf8"))
  .join("\n");

/** Messages have an index of their own, see messages.ts. */
const REGISTERED = SEARCH_KINDS.filter((kind) => kind !== "message");

describe("the kinds of objects that can be found", () => {
  it("are those registered in the database", () => {
    const registered = [
      ...migrations.matchAll(
        /INSERT INTO app\.search_kind[^;]*VALUES([^;]*);/g,
      ),
    ].flatMap(([, values]) =>
      [...values!.matchAll(/\('([a-z_]+)'/g)].map(([, kind]) => kind),
    );
    // app.search tells it as a page.
    expect(registered.sort()).toEqual([...REGISTERED, "shared_page"].sort());
  });

  it.each(REGISTERED)("%s has a source and triggers", (kind) => {
    expect(migrations).toContain(
      `CREATE FUNCTION app.search_source_${kind}(ids uuid[])`,
    );
    // Added, changed and removed at least. What is only found in the trash is indexed by what puts it there,
    // and for a changed entry of a base app.search_base_entries_changed asks whether it says anything new.
    const least = kind === "base_entry" ? 2 : 3;
    expect(
      migrations.split(`app.search_rows_changed('${kind}', `).length - 1,
    ).toBeGreaterThanOrEqual(TRASH_ONLY_KINDS.includes(kind) ? 1 : least);
  });
});

describe("the kinds that have a trash", () => {
  it("are kinds with a source for it", () => {
    const kinds = [
      ...migrations.matchAll(
        /CREATE FUNCTION app\.search_trash_source_(\w+)\(/g,
      ),
    ].map(([, kind]) => kind);
    const registered = [
      ...migrations.matchAll(/SET has_trash = true WHERE kind IN \(([^)]*)\)/g),
    ].flatMap(([, list]) =>
      [...list!.matchAll(/'([a-z_]+)'/g)].map(([, kind]) => kind),
    );
    expect(kinds.sort()).toEqual(registered.sort());
    expect(SEARCH_KINDS).toEqual(expect.arrayContaining(kinds));
    expect(kinds).toEqual(expect.arrayContaining([...TRASH_ONLY_KINDS]));
  });
});

describe("the text of a page", () => {
  // Nothing to read, or only what it points to, whose title is for those who see that.
  const without = [
    "horizontalRule",
    "file",
    "base",
    "app",
    "board",
    "form",
    "button",
    "hardBreak",
    "reference",
    "mention",
  ];
  it.each([...NODES.keys()])("knows %s", (type) => {
    const start = migrations.lastIndexOf("FUNCTION app.search_page_text(");
    const body = migrations.slice(start, migrations.indexOf("\n$$;", start));
    expect(body.includes(`'${type}'`)).toBe(!without.includes(type));
  });
});

describe("normalizeSynonymTerms", () => {
  it("trims the terms and keeps each once", () => {
    expect(
      normalizeSynonymTerms([" AGB ", "agb", "Allgemeine  Bedingungen"]),
    ).toEqual(["AGB", "Allgemeine Bedingungen"]);
  });
  it.each([
    [["AGB"]],
    [["AGB", "agb"]],
    [["AGB", "!?"]],
    [["AGB", ""]],
    [["AGB", "a\0"]],
    [["AGB", "x".repeat(101)]],
    [Array.from({ length: 21 }, (_, n) => `w${n}`)],
  ])("refuses %j", (terms) => {
    expect(normalizeSynonymTerms(terms)).toBeNull();
  });
});
