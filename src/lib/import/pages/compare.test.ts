import { describe, expect, it } from "vitest";
import {
  compareFile,
  comparePage,
  hasNewLinks,
  standingsOf,
  unresolvedLinks,
  type Resolved,
  type Row,
} from "./compare";

const written = {
  title: "A",
  type: "t1",
  parentId: null,
  revision: 3,
  sha256: "old",
  links: {},
};
const now = { title: "A", type: "t1", parentId: null, revision: 3 };
const source = {
  title: "A",
  type: "t1",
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
    const edited = { title: "C", type: "t2", parentId: "p", revision: 4 };
    expect(comparePage(source, edited, written)).toEqual([
      { field: "title", oldValue: "C", newValue: "A", changedInBuketz: true },
      { field: "type", oldValue: "t2", newValue: "t1", changedInBuketz: true },
      { field: "parent", oldValue: "p", newValue: null, changedInBuketz: true },
      {
        field: "content",
        oldValue: null,
        newValue: null,
        changedInBuketz: true,
      },
    ]);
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
    "issue:x#1": { reason: "dead" },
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
        { line: 7, text: "issue:x#1", kind: "issue", reason: "dead" },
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
