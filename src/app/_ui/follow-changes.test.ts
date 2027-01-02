import { describe, expect, it } from "vitest";
import { shownIn, shownInPersonal, type Change } from "./follow-changes";

const change = (type: string, more: Partial<Change> = {}): Change => ({
  type,
  id: "x",
  projectId: null,
  kind: "upsert",
  ...more,
});

describe("what the pages of a place show", () => {
  it("is not the chat, also when a channel is gained or lost", () => {
    for (const shows of [shownIn("place"), shownInPersonal("place")]) {
      expect(shows(change("chat_channel"))).toBe(false);
      expect(shows(change("chat_channel_member"))).toBe(false);
      expect(shows(change("chat_channel", { kind: "access_lost" }))).toBe(
        false,
      );
      expect(shows(change("group"))).toBe(true);
      expect(shows(change("task", { projectId: "place" }))).toBe(true);
    }
    expect(
      shownInPersonal("place")(
        change("project", { projectId: "team", kind: "access_lost" }),
      ),
    ).toBe(true);
  });

  it("is a status of a list that another project has for itself", () => {
    const shows = shownIn("place");
    expect(shows(change("task_status", { projectId: "other" }))).toBe(true);
    expect(shows(change("task_type", { projectId: "other" }))).toBe(true);
    expect(shows(change("task", { projectId: "other" }))).toBe(false);
  });
});
