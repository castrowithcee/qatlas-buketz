import { beforeEach, describe, expect, it, vi } from "vitest";
import { bundlesOf, type HistoryItem } from "@/app/_ui/history/items";
import type { HistoryEntry, TaskVersion } from "@/lib/tasks";
import { actorLabel } from "@/lib/tasks/actor-label";
import type { CommentItem } from "@/app/_ui/comments/comment-data";
import { taskHistory } from "./history-data";

type Start = { after: string | null; including?: boolean };
type Input = Start & { limit: number; about?: string };
const stored = vi.hoisted(() => ({
  entries: [] as HistoryEntry[],
  versions: [] as TaskVersion[],
  comments: [] as CommentItem[],
}));
const calls = vi.hoisted(() => vi.fn());

const startIn = (all: { id: string }[], { after, including }: Start) =>
  all.findIndex(({ id }) => id === after) + (including ? 0 : 1);
const pageOf = <T>(all: T[], start: number, limit: number) => ({
  items: all.slice(start, start + limit),
  hasMore: all.length > start + limit,
});
vi.mock("@/lib/tasks", () => ({
  listNamedHistory: async (_: unknown, __: string, input: Input) => {
    calls("entries");
    const isContent = (field: string) =>
      ["created", "title", "description"].includes(field);
    const all = stored.entries.filter(
      ({ field }) =>
        !input.about || isContent(field) === (input.about === "content"),
    );
    const start = startIn(all, input);
    const { items, hasMore } = pageOf(all, start, input.limit);
    return {
      status: "ok",
      items,
      next: hasMore ? items.at(-1)!.id : null,
      names: {},
      fieldTypes: {},
    };
  },
  listVersions: async (
    _: unknown,
    __: string,
    { after, limit }: { after: number | null; limit: number },
  ) => {
    calls("versions");
    const all = stored.versions.filter(
      ({ number }) => after === null || number < after,
    );
    const { items, hasMore } = pageOf(all, 0, limit);
    return {
      status: "ok",
      items,
      next: hasMore ? items.at(-1)!.number : null,
    };
  },
}));
vi.mock("./comment-data", () => ({ taskComments: () => ({}) }));
vi.mock("@/app/_ui/comments/comment-data", () => ({
  commentPage: async (_: unknown, from: Start) => {
    calls("comments");
    const start = startIn(stored.comments, from);
    const { items, hasMore } = pageOf(stored.comments, start, 20);
    return { items, next: hasMore ? items.at(-1)!.id : null };
  },
}));

const actor = { accountId: "a" };
const task = "00000000-0000-4000-8000-000000000000";
const uuid = (kind: number, n: number) =>
  `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ada = {
  type: "account" as const,
  tokenName: null,
  account: { id: "ada", name: "Ada" },
};
const START = Date.UTC(2027, 0, 1);
const at = (ms: number) => new Date(START + ms).toISOString();

const entry = (
  n: number,
  ms: number,
  field: string,
  newValue: unknown,
  hidden = false,
): HistoryEntry => ({
  id: uuid(1, n),
  field,
  oldValue: null,
  newValue,
  hidden,
  actor: ada,
  createdAt: at(ms),
  automation: null,
});
const version = (number: number, ms: number | null): TaskVersion => ({
  number,
  title: "T",
  description: "x".repeat(number),
  author: ms === null ? null : ada,
  actors: ms === null ? [] : [ada],
  createdAt: ms === null ? null : at(ms),
});
const comment = (n: number, ms: number): CommentItem => ({
  id: uuid(3, n),
  author: ada,
  body: `Kommentar ${n}`,
  mentions: {},
  time: "",
  createdAt: at(ms),
  edited: false,
  version: 1,
  editable: false,
  deletable: false,
});

/** Everything of a filter, part by part. */
async function readAll(filter: Parameters<typeof taskHistory>[2]) {
  const items: HistoryItem[] = [];
  let after: string | null = null;
  do {
    const part: Awaited<ReturnType<typeof taskHistory>> = await taskHistory(
      actor,
      task,
      filter,
      after,
    );
    items.push(...part!.items);
    after = part!.next;
  } while (after !== null);
  return items;
}
const shown = (items: HistoryItem[]) =>
  bundlesOf(items, (it) => it.slice(0, 10)).flat();

beforeEach(() => {
  calls.mockClear();
  const HOUR = 3_600_000;
  // Every hour a change of the text with its version, one of the status and a comment.
  const hours = Array.from({ length: 200 }, (_, n) => 200 - n);
  stored.entries = [
    ...hours.flatMap((n) => [
      entry(n * 2 + 1, n * HOUR + 2000, "milestone", true),
      entry(n * 2, n * HOUR, "description", { length: n + 1 }),
    ]),
    entry(0, 0, "projects", null, true),
  ];
  stored.versions = [
    ...hours.map((n) => version(n + 1, n * HOUR + 20)),
    version(1, null),
  ];
  stored.comments = hours.map((n) => comment(n, n * HOUR + 1000));
});

describe("taskHistory", () => {
  it("gives everything once, each version with its entry, over many parts", async () => {
    const items = await readAll(null);
    expect(new Set(items.map(({ id }) => id)).size).toBe(items.length);
    expect(items).toHaveLength(401 + 201 + 200);
    const all = shown(items);
    // The versions went into their entries, only the one without an author stands for itself.
    expect(all).toHaveLength(200 * 3 + 1);
    expect(all.at(-1)).toMatchObject({ version: 1, at: null, actors: [] });
    expect(all.slice(0, 3).map(({ kind }) => kind)).toEqual([
      "details",
      "comments",
      "content",
    ]);
    expect(all.filter((it) => it.version !== undefined)).toHaveLength(201);
    const times = all.slice(0, -1).map((it) => it.at!);
    expect(times).toEqual(times.toSorted().reverse());
  });

  it("does not mix in what is added while older parts are loaded", async () => {
    // The first part has no comment yet: they begin on a later one.
    stored.comments = [comment(1, 1)];
    const first = await taskHistory(actor, task, null, null);
    const later = 1000 * 3_600_000;
    stored.comments.unshift(comment(2, later));
    stored.entries.unshift(entry(999, later, "milestone", false));
    stored.versions.unshift(version(202, later));
    const items = [...first!.items];
    let after = first!.next;
    while (after !== null) {
      const part = await taskHistory(actor, task, null, after);
      items.push(...part!.items);
      after = part!.next;
    }
    expect(new Set(items.map(({ id }) => id)).size).toBe(items.length);
    expect(items).toHaveLength(401 + 201 + 1);
    expect(items.map(({ id }) => id)).not.toContain(uuid(3, 2));
  });

  it("tells nothing of a hidden entry but that it is there", async () => {
    const hidden = (await readAll("details")).filter((it) => "isHidden" in it);
    expect(hidden).toEqual([{ id: uuid(1, 0), isHidden: true }]);
  });

  it("tells that a rule did it, not which one", async () => {
    const byRule = { id: uuid(4, 1), projectId: uuid(4, 2) };
    stored.entries = [
      { ...entry(2, 2000, "status", "s"), automation: byRule },
      entry(1, 1000, "status", "t"),
    ];
    const items = await readAll("details");
    expect(JSON.stringify(items)).not.toContain(byRule.id);
    expect(shown(items).map(({ actors }) => actors.map(actorLabel))).toEqual([
      ["Ada (durch eine Regel)"],
      ["Ada"],
    ]);
  });

  it("reads only the sources of the filter", async () => {
    const comments = await readAll("comments");
    expect(comments).toHaveLength(200);
    expect(new Set(calls.mock.calls.flat())).toEqual(new Set(["comments"]));
    const details = shown(await readAll("details"));
    expect(details).toHaveLength(200);
    expect(details.every(({ kind }) => kind === "details")).toBe(true);
    const content = shown(await readAll("content"));
    expect(content).toHaveLength(201);
    expect(content.every(({ kind }) => kind === "content")).toBe(true);
  });

  it("refuses a place in the list that it did not give", async () => {
    for (const after of ["", "x", '{"entries":"1 OR 1=1"}', '{"other":null}']) {
      expect(await taskHistory(actor, task, null, after)).toBeNull();
    }
    expect(calls).not.toHaveBeenCalled();
  });
});
