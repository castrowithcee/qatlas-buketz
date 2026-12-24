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
  pageId: null,
  pageTitle: null,
  commentId: null,
  blockId: null,
  deadlines: titles.map((title) => ({ taskId: "t", title, kind: "tomorrow" })),
  inspection: null,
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
    expect(item.parts).toEqual(["Morgen fällig: „A“", "Morgen fällig: „B“"]);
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
