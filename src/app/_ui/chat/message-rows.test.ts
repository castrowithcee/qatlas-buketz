import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./api";
import { rowsOf } from "./message-rows";

const message = (
  position: number,
  createdAt: string,
  who = "anna",
): ChatMessage => ({
  ...{ id: `m${position}`, position, body: "Text", version: 1 },
  ...{ createdAt, editedAt: null, deletedAt: null },
  ...{ threadId: null, revision: 1, thread: null, reactions: [] },
  ...{ links: [], mentions: [], mentionedAgents: [], files: [] },
  author: {
    type: "account",
    tokenName: null,
    account: { id: who, name: who },
  } as ChatMessage["author"],
});
const rows = (messages: ChatMessage[], newFrom: string | null = null) =>
  rowsOf({ messages, outgoing: [], newFrom }, "me", "2026-01-02");

describe("the rows of messages", () => {
  it("begin with their day, as it is where the app is", () => {
    const days = rows([
      message(1, "2025-12-31T10:00:00Z"),
      // Already the next day in Berlin.
      message(2, "2025-12-31T23:30:00Z"),
      message(3, "2026-01-01T12:00:00Z"),
      message(4, "2026-01-02T09:00:00Z"),
    ]).map(({ day }) => day);
    expect(days).toEqual([
      "Mittwoch, 31. Dezember 2025",
      "Gestern",
      null,
      "Heute",
    ]);
  });

  it("stand together when one person writes several in a short time", () => {
    const following = (messages: ChatMessage[], newFrom?: string) =>
      rows(messages, newFrom).map(({ isFollowing }) => isFollowing);
    const all = [
      message(1, "2026-01-02T09:00:00Z"),
      message(2, "2026-01-02T09:02:00Z"),
      message(3, "2026-01-02T09:03:00Z", "tom"),
      message(4, "2026-01-02T09:04:00Z", "tom"),
      message(5, "2026-01-02T09:30:00Z", "tom"),
    ];
    expect(following(all)).toEqual([false, true, false, true, false]);
    expect(following(all, "m4")).toEqual([false, true, false, false, false]);
  });

  it("begin in a thread with its message, which the replies stand apart from", () => {
    const shown = rowsOf(
      {
        root: message(7, "2026-01-02T09:00:00Z"),
        messages: [
          message(1, "2026-01-02T09:01:00Z"),
          message(2, "2026-01-02T09:02:00Z"),
        ],
        outgoing: [],
        newFrom: null,
      },
      "me",
      "2026-01-02",
    );
    expect(shown.map(({ key }) => key)).toEqual(["m7", "m1", "m2"]);
    expect(shown.map(({ day }) => day)).toEqual(["Heute", null, null]);
    expect(shown.map(({ isFollowing }) => isFollowing)).toEqual([
      false,
      false,
      true,
    ]);
  });
});
