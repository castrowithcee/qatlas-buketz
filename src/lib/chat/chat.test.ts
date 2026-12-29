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
    ]) {
      expect(await answer).toEqual({ status: "not_found" });
    }
    expect(withActingAccount).not.toHaveBeenCalled();
  });
});
