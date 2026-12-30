import { describe, expect, it } from "vitest";
import type { Notification } from "@/lib/notifications";
import { toItem } from "./data";

const deadlines = (titles: string[]): Notification => ({
  id: "n",
  event: "deadline_near",
  events: ["deadline_near"],
  count: titles.length,
  actor: null,
  workspaceId: "w",
  projectId: titles.length === 1 ? "p" : null,
  projectName: null,
  teamspaceId: null,
  personalId: null,
  taskId: titles.length === 1 ? "t" : null,
  taskTitle: titles.length === 1 ? titles[0]! : null,
  taskShortId: null,
  pageId: null,
  pageTitle: null,
  baseEntryId: null,
  baseEntryName: null,
  baseTableId: null,
  baseId: null,
  baseName: null,
  commentId: null,
  blockId: null,
  deadlines: titles.map((title) => ({
    taskId: "t",
    shortId: "WEB-1",
    title,
    kind: "tomorrow",
  })),
  inspection: null,
  workspace: null,
  domain: null,
  publicApp: null,
  workspaceAgent: null,
  apiToken: null,
  review: null,
  alert: null,
  chat: null,
  createdOn: "2090-05-09",
  createdAt: null,
  readAt: null,
});

describe("the day of a notification", () => {
  const at = (createdAt: string | null) => ({
    ...deadlines(["Dach"]),
    createdOn: "2090-05-09",
    createdAt,
  });

  it("follows the zone of the account when the time is known", () => {
    expect(
      toItem(at("2090-05-09T23:30:00.000Z"), "Europe/Berlin"),
    ).toMatchObject({ day: "2090-05-10", clock: "01:30" });
  });

  it("is the day in UTC, without a time, otherwise", () => {
    expect(toItem(at(null), "Pacific/Auckland")).toMatchObject({
      day: "2090-05-09",
      clock: null,
      dateTime: "2090-05-09",
    });
  });
});

describe("a notification about deadlines", () => {
  it("opens the single task", () => {
    expect(toItem(deadlines(["Dach"]), "Europe/Berlin")).toMatchObject({
      text: "Morgen fällig: „Dach“",
      href: "/workspaces/w/projekte/p/aufgaben/t",
    });
  });

  it("unfolds the tasks and has nothing to watch", () => {
    const item = toItem(deadlines(["A", "B"]), "Europe/Berlin");
    expect(item.parts).toEqual([
      { shortId: "WEB-1", text: "Morgen fällig: „A“" },
      { shortId: "WEB-1", text: "Morgen fällig: „B“" },
    ]);
    expect(item.watch).toBeNull();
  });

  it("names some of several and opens the own tasks", () => {
    expect(
      toItem(deadlines(["A", "B", "C", "D"]), "Europe/Berlin"),
    ).toMatchObject({
      text: "Morgen fällig: „A“, „B“, „C“ und 1 weitere (4 Aufgaben)",
      href: "/workspaces/w/aufgaben",
    });
  });
});

describe("a notification about an entry of a base", () => {
  const mention: Notification = {
    ...deadlines([]),
    event: "mention",
    events: ["mention"],
    count: 1,
    projectId: null,
    taskId: null,
    taskTitle: null,
    baseEntryId: "e",
    baseEntryName: "Barolo",
    baseTableId: "t",
    baseId: "b",
    baseName: "Keller",
    commentId: "c",
    deadlines: null,
  };

  it("names entry and base, and is read once its comment is shown", () => {
    expect(toItem(mention, "Europe/Berlin")).toMatchObject({
      text: "Du wurdest in „Barolo“ (Base „Keller“) erwähnt",
      href: "/workspaces/w/bases/b/tabellen/t?eintrag=e&kommentar=c&hinweis=n",
      readOnOpen: false,
      watch: { kind: "base_entry", id: "e" },
    });
  });

  it("leads to the description it mentions somebody in", () => {
    expect(
      toItem({ ...mention, commentId: null }, "Europe/Berlin"),
    ).toMatchObject({
      href: "/workspaces/w/bases/b/tabellen/t?eintrag=e#beschreibung",
      readOnOpen: true,
    });
  });

  it("tells of comments, also at an entry without a name", () => {
    const comments = toItem(
      {
        ...mention,
        event: "comment",
        events: ["comment"],
        count: 2,
        baseEntryName: null,
        commentId: null,
      },
      "Europe/Berlin",
    );
    expect(comments).toMatchObject({
      text: "Neuer Kommentar (2 Ereignisse): „Ohne Namen“ (Base „Keller“)",
      href: "/workspaces/w/bases/b/tabellen/t?eintrag=e&kommentar=letzter",
      readOnOpen: true,
    });
  });
});

it("offers to check a page only while its day counts and the account may change it", () => {
  const told: Notification = {
    ...deadlines([]),
    deadlines: null,
    pageId: "p1",
    review: { kind: "due", dueOn: "2027-01-01", isOpen: true, standsIn: false },
  };
  const may = new Map([["p1", 30]]);
  const shown = (item: Notification, checkable = may) =>
    toItem(item, "Europe/Berlin", () => null, checkable).review;
  expect(shown(told)).toEqual({ pageId: "p1", dueOn: "2027-01-01", days: 30 });
  expect(shown(told, new Map())).toBeUndefined();
  expect(
    shown({ ...told, review: { ...told.review!, isOpen: false } }),
  ).toBeUndefined();
});
