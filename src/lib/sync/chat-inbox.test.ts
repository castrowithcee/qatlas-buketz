import { beforeEach, expect, it, vi } from "vitest";
import type { ChatInbox, ReadChatInboxResult } from "@/lib/chat";

const readChatInbox = vi.fn<() => Promise<ReadChatInboxResult>>();
vi.mock("@/lib/chat", () => ({ readChatInbox }));
let notify: (payload: string, channel: string) => void = () => {};
vi.mock("@/lib/db/listen", () => ({
  listen: (_channels: string[], on: { notify: typeof notify }) => {
    notify = on.notify;
    return () => {};
  },
}));
vi.mock("@/lib/instance-settings", () => ({ getInstanceSetting: vi.fn() }));

const { CHAT_INBOX_WAITS, waitForChatInbox } = await import("./chat-inbox");

const ACTOR = { accountId: "account", tokenId: "token" };
const WORKSPACE = "Workspace";
const nothing: ChatInbox = {
  ...{ status: "ok", agentId: "agent", items: [], seq: 4 },
  ...{ confirmed: 4, hasMore: false },
};
const something = { ...nothing, items: [{ id: "m" }], seq: 5 } as ChatInbox;

const authenticate = vi.fn<() => Promise<void>>();
function wait(waitMs = 60_000, actor = ACTOR) {
  const gone = new AbortController();
  const answer = waitForChatInbox(actor, WORKSPACE, {
    ...{ before: nothing, limit: 25, waitMs, authenticate },
    signal: gone.signal,
  });
  return { answer, leave: () => gone.abort() };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const written = (workspace = "workspace") =>
  notify(`agent ${workspace}`, "buketz_chat");

beforeEach(() => {
  readChatInbox.mockReset().mockResolvedValue(nothing);
  authenticate.mockReset().mockResolvedValue();
});

it("finds what came before it waited", async () => {
  readChatInbox.mockResolvedValue(something);
  expect(await wait().answer).toBe(something);
});

it("reads again only when the agent is told of something in this workspace", async () => {
  const { answer } = wait();
  await settled();
  written("another");
  notify("workspace channel", "buketz_chat");
  await settled();
  expect(readChatInbox).toHaveBeenCalledOnce();
  // For another one of its tokens.
  written();
  await settled();
  readChatInbox.mockResolvedValue(something);
  written();
  expect(await answer).toBe(something);
  expect(readChatInbox).toHaveBeenCalledTimes(3);
});

it("answers without anything when the time is over", async () => {
  expect(await wait(20).answer).toBe(nothing);
});

it("delivers nothing once the token does not count any more", async () => {
  const { answer } = wait();
  answer.catch(() => {});
  await settled();
  readChatInbox.mockResolvedValue(something);
  authenticate.mockRejectedValue(new Error("revoked"));
  notify("account", "buketz_streams");
  await expect(answer).rejects.toThrow("revoked");
});

it("lets a token wait only so often, and ends with a client that leaves", async () => {
  const calls = Array.from({ length: CHAT_INBOX_WAITS }, () => wait());
  await settled();
  expect(await wait().answer).toBeNull();
  const other = wait(60_000, { ...ACTOR, tokenId: "other" });
  const reads = readChatInbox.mock.calls.length;
  calls[0]!.leave();
  expect(await calls[0]!.answer).toBe(nothing);
  const next = wait();
  await settled();
  // The new one and the other token, but not for the one who left.
  expect(readChatInbox.mock.calls.length).toBeLessThanOrEqual(reads + 2);
  for (const { answer, leave } of [...calls.slice(1), other, next]) {
    leave();
    expect(await answer).toBe(nothing);
  }
});
