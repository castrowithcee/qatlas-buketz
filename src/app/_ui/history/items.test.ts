import { describe, expect, it, vi } from "vitest";
import type { ShownActor } from "../actor";
import {
  bundlesOf,
  filterOf,
  historyHref,
  mergeSources,
  readCursors,
  sidesOf,
  startOf,
  type Cursors,
  type HistoryEntry,
  type SourcePart,
} from "./items";

const ada: ShownActor = {
  type: "account",
  tokenName: null,
  account: { id: "a", name: "Ada" },
};
const agent: ShownActor = { ...ada, type: "agent", tokenName: "Nachtlauf" };
const entry = (
  id: string,
  at: string | null,
  rest: Partial<HistoryEntry> = {},
): HistoryEntry => ({
  id,
  kind: "content",
  at: at && `2027-03-01T${at}:00.000Z`,
  actors: [ada],
  text: "hat etwas getan",
  ...rest,
});
const dayOf = (at: string) => at.slice(0, 10);
const bundles = (...entries: HistoryEntry[]) =>
  bundlesOf(entries, dayOf).map((bundle) =>
    bundle.map(({ id }) => id).join(""),
  );

describe("mergeSources", () => {
  /** Reads a source from the place where a cursor stopped, a few entries at once. */
  const source = (
    all: [id: string, at: string | null][],
    after: string | null,
    size: number,
  ): SourcePart => {
    const begin = startOf(after);
    const start =
      all.findIndex(([id]) => id === begin.after) + (begin.including ? 0 : 1);
    return {
      entries: all.slice(start, start + size).map(([id, at]) => ({
        at,
        cursor: id,
        item: entry(id, null),
      })),
      hasMore: all.length > start + size,
    };
  };
  const at = (n: number) => new Date(Date.UTC(2027, 0, 1) + n).toISOString();

  it("gives everything once and in order, whatever is added meanwhile", () => {
    // Thousands of entries, several at the same moment and sources of different length.
    const make = (name: string, count: number, step: number) =>
      Array.from({ length: count }, (_, n): [string, string] => [
        `${name}${count - n}`,
        at((count - n) * step),
      ]);
    const all = {
      a: make("a", 2000, 7),
      b: make("b", 500, 3),
      c: make("c", 3, 5000),
      d: [] as [string, string][],
    };
    const known = Object.values(all).flat();
    let from: Cursors | null = { a: null, b: null, c: null, d: null };
    const got: string[] = [];
    while (from) {
      const parts: Record<string, SourcePart> = {};
      for (const name of Object.keys(from) as (keyof typeof all)[]) {
        parts[name] = source(all[name], from[name]!, 20);
      }
      const page = mergeSources(parts, from, 30);
      expect(page.items.length).toBeLessThanOrEqual(30);
      got.push(...page.items.map(({ id }) => id));
      // Newer ones come on top of each source, also of one that was empty.
      for (const name of Object.keys(all) as (keyof typeof all)[]) {
        all[name].unshift([`neu-${name}${got.length}`, at(1e9 + got.length)]);
      }
      from = page.next === null ? null : JSON.parse(page.next);
    }
    expect(new Set(got).size).toBe(got.length);
    expect(got.toSorted()).toEqual(known.map(([id]) => id).toSorted());
    const times = new Map(known);
    const order = got.map((id) => times.get(id)!);
    expect(order).toEqual(order.toSorted().reverse());
  });

  it("puts what has no time last and the first source before others of the same moment", () => {
    const page = mergeSources(
      {
        x: source(
          [
            ["x2", at(5)],
            ["x1", null],
          ],
          null,
          9,
        ),
        y: source(
          [
            ["y2", at(5)],
            ["y1", at(1)],
          ],
          null,
          9,
        ),
      },
      { x: null, y: null },
    );
    expect(page.items.map(({ id }) => id)).toEqual(["x2", "y2", "y1", "x1"]);
    expect(page.next).toBeNull();
  });
});

describe("readCursors", () => {
  const checks = { a: (it: string) => /^\d+$/.test(it), b: () => true };
  it("takes only what mergeSources can have given", () => {
    expect(readCursors('{"a":"3","b":null}', checks)).toEqual({
      a: "3",
      b: null,
    });
    expect(readCursors('{"a":"^3"}', checks)).toEqual({ a: "^3" });
    for (const bad of [
      "",
      '{"a":"^x"}',
      "null",
      "3",
      '{"a":"x"}',
      '{"a":3}',
      '{"toString":"1"}',
      '{"c":null}',
      undefined,
    ]) {
      expect(readCursors(bad, checks), String(bad)).toBeNull();
    }
  });
});

describe("bundlesOf", () => {
  it("joins what the same one did in quick succession, content and details apart", () => {
    expect(
      bundles(
        entry("5", "10:20"),
        entry("4", "10:18", { kind: "details" }),
        entry("3", "10:10"),
        entry("2", "10:05", { kind: "details" }),
        entry("1", "09:40"),
      ),
    ).toEqual(["53", "42", "1"]);
  });

  it("keeps what a rule did for somebody apart from what they did", () => {
    const byRule = { actors: [{ ...ada, byRule: true }] };
    expect(
      bundles(
        entry("3", "10:20", byRule),
        entry("2", "10:19", byRule),
        entry("1", "10:18", { actors: [ada] }),
      ),
    ).toEqual(["32", "1"]);
  });

  it("ends a bundle at another actor, a token of the same account and a new day", () => {
    expect(
      bundles(
        entry("3", "10:02"),
        entry("2", "10:01", { actors: [agent] }),
        entry("1", "10:00"),
      ),
    ).toEqual(["3", "2", "1"]);
    const late = entry("1", null, { at: "2027-02-28T23:59:00.000Z" });
    expect(bundles(entry("2", "00:01"), late)).toEqual(["2", "1"]);
    // Of deleted accounts nobody knows whether they are the same.
    const gone = { actors: [{ ...ada, account: null }] };
    expect(
      bundles(entry("2", "10:01", gone), entry("1", "10:00", gone)),
    ).toEqual(["2", "1"]);
  });

  it("leaves comments and what stands alone on their own", () => {
    expect(
      bundles(
        entry("5", "10:04", { kind: "comments" }),
        entry("4", "10:03", { kind: "comments" }),
        entry("3", "10:02"),
        entry("2", "10:01"),
        entry("1", "10:00", { alone: true }),
      ),
    ).toEqual(["5", "4", "32", "1"]);
  });

  it("does not tear a bundle where a part was loaded, and drops what a later entry replaces", () => {
    const first = [entry("4", "10:03"), entry("version", "10:02")];
    const older = [
      entry("3", "10:02", { replaces: "version" }),
      entry("2", "10:01"),
    ];
    expect(bundles(...first)).toEqual(["4version"]);
    expect(bundles(...first, ...older)).toEqual(["432"]);
  });
});

describe("sidesOf", () => {
  const previous = vi.fn(async (before: number | null) =>
    before === null ? 5 : before > 1 ? before - 1 : undefined,
  );
  const sides = (from?: number, to?: number, now: number | null = 5) =>
    sidesOf({ from, to }, now, previous);

  it("compares with the current state or with the version before", async () => {
    expect(await sides()).toEqual({ from: 4, to: 5 });
    expect(await sides(2)).toEqual({ from: 2, to: 5 });
    expect(await sides(5)).toEqual({ from: 4, to: 5 });
    expect(await sides(undefined, 3)).toEqual({ from: 2, to: 3 });
    expect(await sides(undefined, 1)).toEqual({ from: undefined, to: 1 });
    expect(await sides(4, 2)).toEqual({ from: 2, to: 4 });
  });

  it("knows a current state that no version holds yet", async () => {
    expect(await sides(undefined, undefined, null)).toEqual({
      from: 5,
      to: null,
    });
    expect(await sides(5, undefined, null)).toEqual({ from: 5, to: null });
  });
});

describe("addresses", () => {
  it("name the filter and what is compared", () => {
    expect(historyHref("/p/verlauf", null)).toBe("/p/verlauf");
    expect(historyHref("/p/verlauf", "details", { von: 2, bis: null })).toBe(
      "/p/verlauf?filter=angaben&von=2",
    );
    const all = ["content", "details", "comments"] as const;
    expect(filterOf({ filter: "kommentare" }, all)).toBe("comments");
    expect(filterOf({ filter: "kommentare" }, ["content"])).toBeNull();
    for (const filter of ["x", "toString", ["inhalt"], undefined]) {
      expect(filterOf({ filter }, all)).toBeNull();
    }
  });
});
