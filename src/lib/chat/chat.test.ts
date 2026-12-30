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
      chat.listChatReplies(agent, ws, id, id, { limit: 10, before: null }),
      chat.listChatThreads(agent, ws, page),
      chat.listChatConversations(agent, ws, page),
      chat.getChatThread(agent, ws, id, id),
      chat.listChatReactions(agent, ws, id, id, page),
      chat.listChatBacklinks(agent, "task", id, page),
      chat.listChatBacklinks(agent, "page", id, page),
      chat.readChatLinkTargets(agent, ws, [{ kind: "task", id }]),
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
      chat.listChatReplyChanges(agent, ws, id, id, { limit: 10, after: null }),
      chat.writeChatReply(agent, ws, id, id, { id, body: "x" }),
      chat.readChatThread(agent, ws, id, id, 1),
      chat.setChatReaction(agent, ws, id, id, { emoji: "👍", reacted: true }),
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
