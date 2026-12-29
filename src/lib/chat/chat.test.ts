import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

const withActingAccount = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ withActingAccount }));

import * as chat from ".";

describe("a token", () => {
  it("is refused by every operation before the database is asked", async () => {
    const agent = { accountId: randomUUID(), tokenId: randomUUID() };
    const [ws, id] = [randomUUID(), randomUUID()];
    const page = { limit: 10, after: null };
    for (const answer of [
      chat.listChatChannels(agent, ws, page),
      chat.getChatChannel(agent, ws, id),
      chat.listChatChannelMembers(agent, ws, id, page),
      chat.listTrashedChatChannels(agent, ws, page),
      chat.listChatMessages(agent, ws, id, { limit: 10, before: null }),
      chat.getChatMessage(agent, ws, id, id),
      chat.getPlaceChat(agent, { kind: "project", id }),
    ]) {
      expect(await answer).toBeNull();
    }
    for (const answer of [
      chat.createChatChannel(agent, ws, { name: "x", kind: "open" }),
      chat.changeChatChannel(agent, ws, id, { version: 1, name: "x" }),
      chat.deleteChatChannel(agent, ws, id, 1),
      chat.restoreChatChannel(agent, ws, id, 1),
      chat.joinChatChannel(agent, ws, id),
      chat.leaveChatChannel(agent, ws, id),
      chat.inviteToChatChannel(agent, ws, id, id),
      chat.removeFromChatChannel(agent, ws, id, id),
      chat.changeChatManager(agent, ws, id, id, true),
      chat.listChatMessageChanges(agent, ws, id, { limit: 10, after: null }),
      chat.writeChatMessage(agent, ws, id, { id, body: "x" }),
      chat.changeChatMessage(agent, ws, id, id, { version: 1, body: "x" }),
      chat.deleteChatMessage(agent, ws, id, id, 1),
      chat.readChatChannel(agent, ws, id, 1),
      chat.hideChatChannel(agent, ws, id, true),
      chat.switchPlaceChat(agent, { kind: "project", id }, true),
    ]) {
      expect(await answer).toEqual({ status: "not_found" });
    }
    expect(await chat.listChatHeads(agent, ws)).toEqual([]);
    expect(await chat.listChatReadStates(agent, ws, [id])).toEqual([]);
    expect(withActingAccount).not.toHaveBeenCalled();
  });
});

it("refuses a text that would be no comment either, before the database is asked", async () => {
  const [ws, id] = [randomUUID(), randomUUID()];
  const person = { accountId: randomUUID() };
  for (const body of ["", " \n", "a\0", "\ud800", "x".repeat(50_001)]) {
    expect(await chat.writeChatMessage(person, ws, id, { id, body })).toEqual({
      status: "invalid_body",
    });
    expect(
      await chat.changeChatMessage(person, ws, id, id, { version: 1, body }),
    ).toEqual({ status: "invalid_body" });
  }
  expect(withActingAccount).not.toHaveBeenCalled();
});
