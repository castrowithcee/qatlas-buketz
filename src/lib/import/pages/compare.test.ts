import { describe, expect, it } from "vitest";
import type { FieldValues } from "@/lib/fields/values";
import {
  compareFile,
  comparePage,
  hasNewLinks,
  isUnfilled,
  standingsOf,
  unresolvedLinks,
  type Resolved,
  type Row,
} from "./compare";

const written = {
  title: "A",
  labels: ["t1"],
  customFields: { f1: "x", f2: ["a", "b"] },
  parentId: null,
  revision: 3,
  sha256: "old",
  links: {},
};
const now = {
  title: "A",
  labels: ["t1"],
  customFields: { f1: "x", f2: ["b", "a"] },
  parentId: null,
  revision: 3,
};
const source = {
  title: "A",
  labels: ["t1"],
  customFields: { f1: "x", f2: ["a", "b"] } as FieldValues | null,
  parentId: null,
  sha256: "old",
  hasNewLinks: false,
};

describe("comparePage", () => {
  it("finds nothing where neither side changed", () => {
    expect(comparePage(source, now, written)).toEqual([]);
  });

  it("tells a change of the source from one in Buketz", () => {
    expect(
      comparePage({ ...source, title: "B", sha256: "new" }, now, written),
    ).toEqual([
      { field: "title", oldValue: "A", newValue: "B", changedInBuketz: false },
      {
        field: "content",
        oldValue: null,
        newValue: null,
        changedInBuketz: false,
      },
    ]);
    const edited = {
      ...{ title: "C", labels: ["t2"], parentId: "p", revision: 4 },
      customFields: now.customFields,
    };
    expect(comparePage(source, edited, written)).toEqual([
      { field: "title", oldValue: "C", newValue: "A", changedInBuketz: true },
      {
        field: "labels",
        oldValue: "t2",
        newValue: "t1",
        changedInBuketz: true,
      },
      { field: "parent", oldValue: "p", newValue: null, changedInBuketz: true },
      {
        field: "content",
        oldValue: null,
        newValue: null,
        changedInBuketz: true,
      },
    ]);
  });

  it("compares all labels, and none of a source that says nothing", () => {
    const tagged = { ...now, labels: ["t1", "t2"] };
    expect(comparePage({ ...source, labels: null }, tagged, written)).toEqual(
      [],
    );
    expect(comparePage({ ...source, labels: [] }, tagged, written)).toEqual([
      {
        field: "labels",
        oldValue: "t1,t2",
        newValue: null,
        changedInBuketz: true,
      },
    ]);
  });

  it("compares the values of fields that the source tells of", () => {
    const wanted = { f1: "y", f2: ["a", "b"], f3: null };
    const other = {
      ...now,
      customFields: { ...now.customFields, f3: 1, f4: 2 },
    };
    expect(
      comparePage({ ...source, customFields: wanted }, other, written),
    ).toEqual([
      {
        field: "customFields",
        oldValue: '{"f1":"x","f3":1}',
        newValue: '{"f1":"y","f3":null}',
        changedInBuketz: true,
      },
    ]);
    expect(
      comparePage({ ...source, customFields: { f1: "y" } }, now, written),
    ).toMatchObject([{ field: "customFields", changedInBuketz: false }]);
    expect(
      comparePage({ ...source, customFields: null }, other, written),
    ).toEqual([]);
  });

  it("does not count what is the same on both sides", () => {
    expect(
      comparePage({ ...source, title: "B" }, { ...now, title: "B" }, written),
    ).toEqual([]);
  });

  it("moves a page below one that is still to come", () => {
    expect(
      comparePage({ ...source, parentId: undefined }, now, written),
    ).toMatchObject([{ field: "parent", newValue: null }]);
  });
});

describe("a page without content", () => {
  const folder = { ...written, revision: 0, sha256: null };
  const empty = { ...now, revision: 0 };

  it("is not told from the source when somebody writes on the page of a folder", () => {
    const edited = { ...empty, revision: 2 };
    expect(comparePage({ ...source, sha256: null }, edited, folder)).toEqual(
      [],
    );
    expect(comparePage(source, edited, folder)).toMatchObject([
      { field: "content", changedInBuketz: true },
    ]);
  });

  it("waits for its content only while nobody has touched it", () => {
    expect(isUnfilled(source, empty, folder)).toBe(true);
    expect(isUnfilled({ sha256: null }, empty, folder)).toBe(false);
    expect(isUnfilled(source, empty, { ...folder, sha256: "old" })).toBe(false);
    for (const touched of [
      { revision: 1 },
      { title: "B" },
      { labels: ["t2"] },
      { customFields: {} },
      { parentId: "p" },
    ]) {
      expect(isUnfilled(source, { ...empty, ...touched }, folder)).toBe(false);
    }
  });
});

it("compares files by their name and bytes", () => {
  const file = { title: "x.png", sha256: "1" };
  expect(compareFile(file, file, file)).toEqual([]);
  expect(
    compareFile({ ...file, sha256: "2" }, { ...file, title: "y.png" }, file),
  ).toMatchObject([
    { field: "title", changedInBuketz: true },
    { field: "content", changedInBuketz: false },
  ]);
});

describe("links", () => {
  const at = (key: string, line = 1) => ({ key, line, text: key, count: 2 });
  const targets: Record<string, Resolved> = {
    "page:a": { id: "1" },
    "page:neu": { reason: "new" },
    "page:papierkorb": { reason: "trashed" },
    "issue:x#1": { reason: "no_task" },
  };
  const resolve = (key: string) => targets[key]!;

  it("change a page only when a target came", () => {
    expect(hasNewLinks([at("page:a")], { "page:a": "1" }, resolve)).toBe(false);
    expect(hasNewLinks([at("page:a")], { "page:a": null }, resolve)).toBe(true);
    expect(hasNewLinks([at("page:neu")], {}, resolve)).toBe(true);
    // Hidden, gone or in the trash: the page still says what the source says.
    for (const key of ["page:papierkorb", "issue:x#1"]) {
      expect(hasNewLinks([at(key)], { [key]: "9" }, resolve)).toBe(false);
    }
  });

  it("without a target are listed by their line, with the number of all", () => {
    const open = [
      {
        line: 4,
        text: "[[weg]]",
        kind: "page" as const,
        reason: "dead" as const,
      },
    ];
    expect(
      unresolvedLinks(
        {
          targets: [
            at("page:a"),
            at("page:neu"),
            at("page:papierkorb", 2),
            at("issue:x#1", 7),
          ],
          open,
          openCount: 1,
        },
        resolve,
      ),
    ).toEqual({
      items: [
        { line: 2, text: "page:papierkorb", kind: "page", reason: "trashed" },
        ...open,
        { line: 7, text: "issue:x#1", kind: "issue", reason: "no_task" },
      ],
      count: 5,
    });
  });
});

describe("standingsOf", () => {
  const row = (number: number, more: Partial<Row> = {}): Row => ({
    number,
    kind: "page",
    path: String(number),
    parent: null,
    hasError: false,
    isFolder: false,
    known: null,
    isTaken: false,
    ...more,
  });

  it("keeps the pages of a folder whose own content is broken", () => {
    const standings = standingsOf([
      row(1, { hasError: true, isFolder: true }),
      row(2, { parent: 1 }),
      row(3, { parent: 1, hasError: true }),
    ]);
    expect([...standings.values()]).toEqual([
      { state: "new" },
      { state: "new" },
      { state: "invalid", because: "error" },
    ]);
  });

  it("tells no more of a file nobody may see than that it cannot come", () => {
    const standings = standingsOf([row(1, { kind: "file", isTaken: true })]);
    expect(standings.get(1)).toEqual({
      state: "invalid",
      because: "unavailable",
    });
  });

  it("adds nothing below a page in the trash", () => {
    const standings = standingsOf([
      row(1, { known: { id: "a", trashed: true }, isFolder: true }),
      row(2, { parent: 1, isFolder: true }),
      row(3, { parent: 2 }),
      row(4, { parent: 1, known: { id: "b", trashed: false } }),
    ]);
    expect([...standings.values()]).toEqual([
      { state: "trashed", id: "a" },
      { state: "invalid", because: "parent_trashed" },
      { state: "invalid", because: "parent_missing" },
      { state: "known", id: "b" },
    ]);
  });
});
