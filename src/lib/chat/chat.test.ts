import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

const withActingAccount = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ withActingAccount }));

import * as chat from ".";

// What a token reads and writes is up to the database, see tests/integration/chat-agents.test.ts.
describe("a token", () => {
  it("is refused by everything that is for a person before the database is asked", async () => {
    const agent = { accountId: randomUUID(), tokenId: randomUUID() };
    const [ws, id] = [randomUUID(), randomUUID()];
    const page = { limit: 10, after: null };
    for (const answer of [
      chat.listTrashedChatChannels(agent, ws, page),
      chat.listChatThreads(agent, ws, page),
      chat.listChatConversations(agent, ws, page),
      chat.findWritableChatAgents(agent, ws, { limit: 10 }),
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
      chat.readChatChannel(agent, ws, id, 1),
      chat.readChatThread(agent, ws, id, id, 1),
      chat.createTaskFromChatMessage(agent, ws, id, id, id),
      chat.beginChatFile(agent, ws, id, { name: "x", size: null }),
      chat.prepareChatFileCopy(agent, {
        ...{ workspaceId: ws, channelId: id, fileId: id },
        target: { kind: "project", id, folderId: null },
      }),
      chat.hideChatChannel(agent, ws, id, true),
      chat.setChatNotify(agent, ws, id, "muted"),
      chat.switchPlaceChat(agent, { kind: "project", id }, true),
      chat.openChatConversation(agent, ws, id),
    ]) {
      expect(await answer).toEqual({ status: "not_found" });
    }
    expect(await chat.listChatHeads(agent, ws)).toEqual([]);
    expect(await chat.listChatReadStates(agent, ws, [id])).toEqual([]);
    expect(await chat.listChatThreadStates(agent, ws, [id])).toEqual([]);
    expect(await chat.listChatThreadsRead(agent, ws, 1)).toEqual([]);
    expect(await chat.listRecentChatPeople(agent, ws, 1)).toEqual([]);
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
    expect(await chat.writeChatReply(person, ws, id, id, { id, body })).toEqual(
      { status: "invalid_body" },
    );
    // Whether there are files that can stand without a text only the database knows.
    if (body === "") continue;
    expect(
      await chat.changeChatMessage(person, ws, id, id, { version: 1, body }),
    ).toEqual({ status: "invalid_body" });
  }
  expect(withActingAccount).not.toHaveBeenCalled();
});

it("refuses more than ten files and what is no id, before the database is asked", async () => {
  const [ws, id] = [randomUUID(), randomUUID()];
  const person = { accountId: randomUUID() };
  for (const files of [Array.from({ length: 11 }, () => randomUUID()), ["x"]]) {
    expect(
      await chat.writeChatMessage(person, ws, id, { id, body: "", files }),
    ).toEqual({ status: "invalid_files" });
  }
  expect(
    await chat.beginChatFile(person, ws, id, { name: "a/b", size: 1 }),
  ).toEqual({ status: "invalid_file_name" });
  expect(withActingAccount).not.toHaveBeenCalled();
});

it("takes exactly one emoji as a reaction, before the database is asked", async () => {
  for (const emoji of ["👍", "👍🏽", "❤️", "1️⃣", "🇩🇪", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "👨‍👩‍👧‍👦", "👩🏻‍❤️‍💋‍👨🏼"]) {
    expect(chat.isChatEmoji(emoji), emoji).toBe(true);
    // As much as the database keeps.
    expect(Buffer.byteLength(emoji)).toBeLessThanOrEqual(64);
  }
  const [ws, id] = [randomUUID(), randomUUID()];
  const person = { accountId: randomUUID() };
  // The heart without its variation selector would be a second one that looks the same.
  for (const emoji of [
    "",
    "a",
    "1",
    "👍👍",
    "👍 ",
    "👍\n",
    "❤",
    "🇩",
    "ok 👍",
  ]) {
    expect(
      await chat.setChatReaction(person, ws, id, id, { emoji, reacted: true }),
      emoji,
    ).toEqual({ status: "invalid_emoji" });
  }
  expect(withActingAccount).not.toHaveBeenCalled();
});
