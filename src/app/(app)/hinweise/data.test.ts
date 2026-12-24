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
  createdOn: "2090-05-09",
  createdAt: null,
  readAt: null,
});

describe("a notification about deadlines", () => {
  it("opens the single task", () => {
    expect(toItem(deadlines(["Dach"]))).toMatchObject({
      text: "Morgen fällig: „Dach“",
      href: "/workspaces/w/projekte/p/aufgaben/t",
    });
  });

  it("names some of several and opens the own tasks", () => {
    expect(toItem(deadlines(["A", "B", "C", "D"]))).toMatchObject({
      text: "Morgen fällig: „A“, „B“, „C“ und 1 weitere (4 Aufgaben)",
      href: "/workspaces/w/aufgaben",
    });
  });
});
