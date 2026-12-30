import { expect, it } from "vitest";
import type { ChatMessage } from "./api";
import { rowsOf } from "./message-rows";
import { firstNew } from "./message-window";
import { isWrittenBy, participantName } from "./who";

const person = { id: "anna", name: "Anna" };
const byPerson = { type: "account", tokenName: null, account: person } as const;
const byAgent = {
  type: "agent",
  ...{ tokenName: "Bote", account: person },
  agent: { id: "a", deleted: false, runningUntil: null, responsible: person },
} as const;

it("takes what the agent of a person did for that of somebody else", () => {
  expect(isWrittenBy(byPerson, "anna")).toBe(true);
  expect(isWrittenBy(byAgent, "anna")).toBe(false);
  expect(participantName(person)).toBe("Anna");
  expect(
    participantName({ ...person, agent: { id: "a", tokenName: "Bote" } }),
  ).toBe("Agent ‚Bote‘");

  const messages = [byPerson, byAgent].map(
    (author, i) =>
      ({
        ...{ id: `m${i + 1}`, position: i + 1, author, body: "Text" },
        createdAt: `2026-01-02T09:0${i}:00Z`,
      }) as ChatMessage,
  );
  expect(firstNew({ messages, atStart: true, atEnd: true }, 0, "anna")).toBe(
    "m2",
  );
  // Its name stands above its own.
  expect(
    rowsOf({ messages, outgoing: [], newFrom: null }, "anna", "2026-01-02").map(
      ({ isFollowing }) => isFollowing,
    ),
  ).toEqual([false, false]);
});
