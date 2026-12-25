import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BaseEntry } from "@/lib/bases";
import {
  EntryWindows,
  KEPT_PAGES,
  SETTLE_MS,
  type LoadEntries,
} from "./entry-windows";
import { linesOf, PAGE, pagesOf, sectionKey, sectionsOf } from "./lines";
import {
  MAX_WINDOWS,
  readRequest,
  REST,
  requestParams,
  type EntriesAnswer,
  type EntriesRequest,
  type Stand,
} from "./request";

const entryOf = (n: number, version = 1) =>
  ({ id: `e${n}`, values: {}, version }) as BaseEntry;
const standOf = (count: number): Stand => ({
  count,
  groups: null,
  moreGroups: false,
});

describe("the lines", () => {
  const groups = [
    { value: "a", count: 3 },
    { value: null, count: 0 },
    { value: 7, count: 2 },
  ];
  const sections = sectionsOf({ count: 5, groups, moreGroups: false });

  it("have a place for each heading and entry, both ways", () => {
    const lines = linesOf(sections);
    expect(lines.count).toBe(8);
    const all = Array.from({ length: 8 }, (_, line) => lines.at(line)!);
    expect(
      all.map((line) =>
        line.kind === "group"
          ? line.section.key
          : `${line.section.key}${line.offset}`,
      ),
    ).toEqual(['"a"', '"a"0', '"a"1', '"a"2', "null", "7", "70", "71"]);
    all.forEach((line, at) =>
      expect(
        lines.lineOf(
          line.section.key,
          line.kind === "entry" ? line.offset : -1,
        ),
      ).toBe(at),
    );
    expect(lines.at(8)).toBeUndefined();
    expect(lines.lineOf("7", 2)).toBeUndefined();
  });

  it("of a closed group are its heading alone", () => {
    const lines = linesOf(sections, (key) => key === sectionKey("a"));
    expect(lines.count).toBe(5);
    expect(lines.at(1)).toMatchObject({
      kind: "group",
      section: { key: "null" },
    });
    expect(lines.lineOf('"a"', 2)).toBe(0);
  });

  it("without groups need no more than their number", () => {
    const lines = linesOf(sectionsOf(standOf(100_000)));
    expect(lines.at(99_999)).toMatchObject({ kind: "entry", offset: 99_999 });
    expect(pagesOf(lines, 99_990, 100_000).map(({ number }) => number)).toEqual(
      [1999],
    );
    expect(pagesOf(lines, 40, 110).map(({ number }) => number)).toEqual([
      0, 1, 2,
    ]);
  });
});

describe("a request", () => {
  it("is read as it was written", () => {
    const request: EntriesRequest = {
      windows: [
        { offset: 0, limit: 50 },
        { offset: 5_000, limit: 200, value: 'a:"b"' },
        { offset: 1, limit: 1, value: null },
        { offset: 1, limit: 1, value: false },
      ],
      stand: true,
      summary: false,
      entryId: "e",
      offset: true,
      chart: true,
      part: { group: '"a"', second: REST },
    };
    expect(readRequest(new URLSearchParams(requestParams(request)))).toEqual(
      request,
    );
  });

  it("is refused outside of its bounds", () => {
    const read = (...windows: string[]) =>
      readRequest(
        new URLSearchParams(windows.map((window) => ["fenster", window])),
      );
    expect(read("2147483647:200")).not.toBeNull();
    for (const window of [
      "2147483648:1",
      "-1:50",
      "0:0",
      "0:201",
      "0",
      "0:50:",
      "0:50:{}",
      "0:50:[1]",
      "0:50:x",
      "1.5:50",
    ]) {
      expect(read(window), window).toBeNull();
    }
    expect(read()).toBeNull();
    expect(read(...Array(MAX_WINDOWS).fill("0:1"))).not.toBeNull();
    expect(read(...Array(MAX_WINDOWS + 1).fill("0:1"))).toBeNull();
    const part = (text: string) =>
      readRequest(new URLSearchParams({ stand: "1", teil: text }));
    expect(part("null")!.part).toEqual({ group: "null" });
    for (const text of ["", "x", "{}", "[1]"]) {
      expect(part(text), text).toBeNull();
    }
  });
});

describe("the entries that are held", () => {
  type Asked = {
    request: Partial<EntriesRequest>;
    signal: AbortSignal;
    query?: string;
    answer: (more?: Partial<EntriesAnswer>) => Promise<void>;
    fail: () => Promise<void>;
  };
  let asked: Asked[] = [];
  let version = 1;
  const load: LoadEntries = (request, signal, query) =>
    new Promise((resolve, reject) => {
      const settled = async (act: () => void) => {
        act();
        await vi.advanceTimersByTimeAsync(0);
      };
      asked.push({
        request,
        signal,
        query,
        answer: (more = {}) =>
          settled(() =>
            resolve({
              windows: (request.windows ?? []).map(({ offset, limit }) =>
                Array.from({ length: limit }, (_, n) =>
                  entryOf(offset + n, version),
                ),
              ),
              people: [],
              ...more,
            }),
          ),
        fail: () => settled(() => reject(new Error("offline"))),
      });
    });
  beforeEach(() => {
    vi.useFakeTimers();
    asked = [];
    version = 1;
  });
  afterEach(() => vi.useRealTimers());

  const begin = (count = 10_000) =>
    new EntryWindows(
      {
        stand: standOf(count),
        windows: [Array.from({ length: PAGE }, (_, n) => entryOf(n))],
      },
      load,
    );
  const see = (windows: EntryWindows, line: number) =>
    windows.show(pagesOf(linesOf(windows.read().sections), line, line + 1));
  const at = (windows: EntryWindows, line: number) =>
    windows.entryAt(windows.read().sections[0]!, line);
  const settle = () => vi.advanceTimersByTimeAsync(SETTLE_MS);

  it("come from the server first, and are not asked for again", async () => {
    const windows = begin();
    see(windows, 0);
    await settle();
    expect(asked).toEqual([]);
    expect(at(windows, 3)?.id).toBe("e3");
    expect(at(windows, 60)).toBeUndefined();
  });

  it("are loaded where scrolling pauses, not on the way", async () => {
    const windows = begin();
    for (let line = 0; line < 5_000; line += 100) {
      see(windows, line);
      await vi.advanceTimersByTimeAsync(16);
    }
    expect(asked).toEqual([]);
    await settle();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.request.windows).toEqual([{ offset: 4_900, limit: PAGE }]);
    await asked[0]!.answer();
    expect(at(windows, 4_903)?.id).toBe("e4903");
  });

  it("are given up when they are out of sight before they come", async () => {
    const windows = begin();
    see(windows, 1_000);
    await settle();
    see(windows, 9_000);
    expect(asked[0]!.signal.aborted).toBe(true);
    await asked[0]!.answer();
    expect(at(windows, 1_000)).toBeUndefined();
    await settle();
    await asked[1]!.answer();
    expect(at(windows, 9_000)?.id).toBe("e9000");
    windows.stop();
  });

  it("stay few, and those in sight stay", async () => {
    const windows = begin();
    for (let page = 1; page <= KEPT_PAGES + 10; page++) {
      see(windows, page * PAGE);
      await settle();
      await asked.at(-1)!.answer();
    }
    expect(windows.read().pages.size).toBe(KEPT_PAGES);
    expect(at(windows, (KEPT_PAGES + 10) * PAGE)).toBeDefined();
    expect(at(windows, 0)).toBeUndefined();
  });

  it("are brought up to date where they are in sight, in one step", async () => {
    const windows = begin();
    see(windows, 5_000);
    await settle();
    await asked[0]!.answer();
    version = 2;
    const done = vi.fn();
    void windows.refresh().then(done);
    expect(asked[1]!.request).toMatchObject({
      stand: true,
      windows: [{ offset: 5_000, limit: PAGE }],
    });
    // Nothing goes away meanwhile.
    expect(at(windows, 5_000)?.version).toBe(1);
    expect(done).not.toHaveBeenCalled();
    await asked[1]!.answer({ stand: standOf(10_001) });
    expect(done).toHaveBeenCalledOnce();
    expect(at(windows, 5_000)?.version).toBe(2);
    expect(windows.read().stand.count).toBe(10_001);
    // What is out of sight is shown as it was until it is there again.
    see(windows, 0);
    expect(at(windows, 0)?.version).toBe(1);
    await settle();
    await asked[2]!.answer();
    expect(at(windows, 0)?.version).toBe(2);
  });

  it("end a refresh with the last one, and never go back to an older answer", async () => {
    const windows = begin();
    see(windows, 0);
    const done = vi.fn();
    void windows.refresh().then(done);
    void windows.refresh();
    expect(asked[0]!.signal.aborted).toBe(true);
    await asked[0]!.answer({ stand: standOf(1) });
    expect(done).not.toHaveBeenCalled();
    void windows.refresh();
    await asked[1]!.answer({ stand: standOf(1) });
    expect(done).not.toHaveBeenCalled();
    version = 2;
    await asked[2]!.answer({ stand: standOf(2) });
    expect(done).toHaveBeenCalledOnce();
    expect(windows.read().stand.count).toBe(2);
    expect(at(windows, 0)?.version).toBe(2);
  });

  it("keep what this account changed in its place until then", async () => {
    const windows = begin();
    windows.open("e3", entryOf(3));
    windows.put(entryOf(3, 5));
    expect(at(windows, 3)?.version).toBe(5);
    expect(windows.find("e3")?.version).toBe(5);
    // An open entry comes along, wherever it stands.
    void windows.refresh();
    expect(asked[0]!.request.entryId).toBe("e3");
    await asked[0]!.answer({ stand: standOf(0), entry: null });
    expect(windows.find("e3")?.version).toBe(5);
  });

  it("tell what became of the open one, and nothing older than they know", async () => {
    const windows = begin();
    windows.open("x", { ...entryOf(3), id: "x", version: 5 });
    expect(asked[0]!.request).toEqual({ entryId: "x" });
    const x = (version: number) => ({
      ...entryOf(3),
      id: "x",
      version,
      description: "Text",
      descriptionRevision: 1,
    });
    await asked[0]!.answer({ entry: x(6) });
    expect(windows.read().opened).toMatchObject({ entry: x(6) });
    const refreshed = async (answer: Partial<EntriesAnswer>) => {
      void windows.refresh();
      await asked.at(-1)!.answer({ stand: standOf(1), ...answer });
      return windows.read().opened;
    };
    expect(await refreshed({ entry: x(4) })).toMatchObject({ entry: x(6) });
    // A list has no description and takes none away.
    windows.put({ ...entryOf(3), id: "x", version: 7 });
    expect(windows.find("x")).toMatchObject({
      version: 7,
      description: "Text",
    });
    expect(await refreshed({ entry: null, trash: { version: 8 } })).toEqual({
      id: "x",
      entry: expect.objectContaining({ version: 7 }),
      state: "deleted",
      version: 8,
    });
    expect(await refreshed({ entry: x(9) })).toMatchObject({ state: "there" });
    const lost = { id: "x", entry: null, state: "lost" };
    expect(await refreshed({ entry: null, trash: null })).toEqual(lost);
    expect(await refreshed({ entry: null, trash: null })).toEqual(lost);
    // One that was never there is something else.
    windows.open("y");
    await asked.at(-1)!.answer({ entry: null, trash: { version: 1 } });
    expect(windows.read().opened).toEqual({
      id: "y",
      entry: null,
      state: "unknown",
    });
  });

  it("say that they are not all there, until they are", async () => {
    const windows = begin();
    see(windows, 0);
    void windows.refresh();
    await asked[0]!.fail();
    expect(windows.read().failed).toBe(true);
    expect(at(windows, 0)?.id).toBe("e0");
    // More of them do not make up for it.
    see(windows, 500);
    await settle();
    await asked[1]!.answer();
    expect(windows.read().failed).toBe(true);
    void windows.refresh();
    await asked[2]!.answer({ stand: standOf(10_000) });
    expect(windows.read().failed).toBe(false);
  });

  it("do not wait for the last line, which is not asked for twice at once", async () => {
    const windows = begin();
    const summary = { all: {}, groups: [] };
    windows.setSummaries("?summen=x");
    expect(asked[0]).toMatchObject({
      request: { summary: true },
      query: "?summen=x",
    });
    void windows.refresh();
    void windows.refresh();
    expect(asked.filter(({ request }) => request.summary)).toHaveLength(1);
    await asked.at(-1)!.answer({ stand: standOf(5) });
    expect(windows.read().stand.count).toBe(5);
    expect(windows.read().summary).toBeNull();
    await asked[0]!.answer({ summary });
    expect(windows.read().summary).toBe(summary);
    // Once more for what changed meanwhile.
    expect(asked.filter(({ request }) => request.summary)).toHaveLength(2);
    windows.setSummaries("");
    expect(asked.at(-1)!.signal.aborted).toBe(true);
  });
});
