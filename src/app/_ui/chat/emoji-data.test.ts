import data from "emojibase-data/de/data.json";
import { describe, expect, it } from "vitest";
import { isChatEmoji } from "@/lib/chat/reactions";
import { findOptions } from "../option";
import { EMOJI_GROUPS } from "./emoji-data";

const offered = EMOJI_GROUPS.flatMap(({ emojis }) => emojis);

describe("the emojis to choose from", () => {
  it("are all taken by the server", () => {
    expect(offered.filter(({ id }) => !isChatEmoji(id))).toEqual([]);
  });

  it("are all of those that the server takes", () => {
    const ids = new Set(offered.map(({ id }) => id));
    const missing = data.filter(
      ({ emoji, group }) =>
        // The group of the parts of others.
        group !== undefined &&
        group !== 2 &&
        isChatEmoji(emoji) &&
        !ids.has(emoji),
    );
    expect(missing).toEqual([]);
    expect(offered.length).toBeGreaterThan(1_800);
  });

  it("are found by German names and keywords", () => {
    const found = (query: string) =>
      findOptions(offered, query).map(({ id }) => id);
    expect(found("Daumen hoch")).toContain("👍");
    expect(found("erledigt")).toContain("✅");
    expect(EMOJI_GROUPS[0]!.name).toBe("Smileys & Emotionen");
  });
});
