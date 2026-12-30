import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ListChangesResult } from "./index";

const listChanges = vi.fn();
vi.mock("./index", () => ({ listChanges }));
const listChatHeads = vi.fn();
const listChatNews = vi.fn();
const listChatReadStates = vi.fn();
const listChatThreadStates = vi.fn();
const listChatThreadsRead = vi.fn();
const listRunningChatAgents = vi.fn();
vi.mock("@/lib/chat", () => ({
  listChatHeads,
  listChatNews,
  listChatReadStates,
  listChatThreadStates,
  listChatThreadsRead,
  listRunningChatAgents,
}));
let notified: {
  notify: (payload: string, channel?: string) => void;
  connect: () => void;
};
vi.mock("@/lib/db/listen", () => ({
  listen: (_channels: string[], on: typeof notified) => {
    notified = on;
    return () => {};
  },
}));
vi.mock("@/lib/instance-settings", () => ({
  getInstanceSetting: async () => ({ account: 20, token: 2 }),
}));
const log = vi.fn();
vi.mock("@/lib/log", () => ({ log, errorFields: () => ({}) }));

const { eventStreamResponse } = await import("@/lib/api/event-stream");
const { HEARTBEAT_MS, READS_AT_ONCE, openChangeStream } =
  await import("./stream");

const ACTOR = { accountId: "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10" };
const WORKSPACE = "7a0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e11";
const change = (seq: number, kind = "upsert") => ({
  type: "task",
  id: WORKSPACE,
  projectId: null,
  kind,
  version: 1,
  seq,
});

/** The sequence as listChanges would answer for it. */
let entries: ReturnType<typeof change>[];
let last: number;
let removed: number;
const answer = (
  _actor: unknown,
  _workspace: unknown,
  { after, limit }: { after: number | null; limit: number },
): Promise<ListChangesResult> => {
  if (after === null) {
    return Promise.resolve({
      status: "ok",
      items: [],
      seq: last,
      hasMore: false,
    });
  }
  if (after < removed) return Promise.resolve({ status: "expired" });
  const open = entries.filter(({ seq }) => seq > after);
  const items = open.slice(0, limit) as never[];
  const hasMore = open.length > limit;
  return Promise.resolve({
    status: "ok",
    items,
    seq: hasMore ? open[limit - 1]!.seq : last,
    hasMore,
  });
};
function record(...added: ReturnType<typeof change>[]) {
  entries.push(...added);
  last = entries.at(-1)!.seq;
}

/** The numbers of the messages in every channel that the account may read. */
let written: Record<string, number[]>;
/** Those it is in. */
let joined: Set<string>;
/** The number under which messages were deleted there by their time. */
let expired: Record<string, number>;
/** How far it has read. */
let readUpTo: Record<string, number>;
const heads = () =>
  Object.entries(written).map(([channelId, seqs]) => ({
    channelId,
    seq: seqs.at(-1) ?? 0,
    readPosition: joined.has(channelId) ? (readUpTo[channelId] ?? 0) : null,
  }));
const readState = (channelId: string) => ({
  channelId,
  readPosition: readUpTo[channelId] ?? 0,
  lastPosition: written[channelId]!.length,
  unread: 0,
  hidden: false,
});
/** How far it has read in threads, all of them in the last seconds. */
let threadsRead: Record<string, number>;
const threadState = (threadId: string, channelId = "c1") => ({
  channelId,
  threadId,
  readPosition: threadsRead[threadId] ?? 0,
  lastPosition: 3,
  unread: 0,
});
/** Reads and tells of it as the database does, to the account alone. */
function readTo(channelId: string, position: number) {
  readUpTo[channelId] = position;
  notified.notify(`${ACTOR.accountId} ${channelId}`, "buketz_chat_reads");
}
const news = async (
  _actor: unknown,
  _workspace: unknown,
  channels: { channelId: string; after: number | null }[],
  limit: number,
) =>
  channels
    .filter(({ channelId }) => written[channelId])
    .map(({ channelId, after }) => {
      const open = written[channelId]!.filter((seq) => seq > (after ?? 0));
      const items = open.slice(0, limit);
      const hasMore = joined.has(channelId) && open.length > limit;
      return {
        channelId,
        after: after ?? 0,
        seq: hasMore ? items.at(-1)! : (written[channelId]!.at(-1) ?? 0),
        messages: joined.has(channelId) ? items.map((seq) => ({ seq })) : null,
        hasMore,
        hasExpired: (expired[channelId] ?? 0) > (after ?? 0),
      };
    });
/** Writes and tells of it as the database does. */
function say(channelId: string, seq: number) {
  written[channelId]!.push(seq);
  notified.notify(`${WORKSPACE} ${channelId}`, "buketz_chat");
}
const said = (channelId: string, seq: number) => ({
  type: "chat",
  channelId,
  seq,
  message: { seq },
});

async function open(
  after: number | null = null,
  authenticated = async () => true,
) {
  const opened = await openChangeStream(ACTOR, WORKSPACE, {
    after,
    authenticated,
  });
  if (opened.status !== "ok") throw new Error(opened.status);
  const abort = new AbortController();
  return { stream: opened.follow(abort.signal), abort };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  entries = [];
  last = 5;
  removed = 0;
  log.mockReset();
  listChanges.mockReset();
  listChanges.mockImplementation(answer);
  written = {};
  expired = {};
  joined = new Set();
  readUpTo = {};
  listChatReadStates.mockReset();
  listChatReadStates.mockImplementation(async (_actor, _workspace, channels) =>
    (channels as string[])
      .filter((channelId) => joined.has(channelId) && written[channelId])
      .map(readState),
  );
  /** Takes part in every thread. */
  listChatThreadStates.mockReset();
  listChatThreadStates.mockImplementation(
    async (_actor, _workspace, threadIds) =>
      (threadIds as string[]).map((id) => threadState(id)),
  );
  threadsRead = {};
  listChatThreadsRead.mockReset();
  listChatThreadsRead.mockImplementation(async () =>
    Object.entries(threadsRead).map(([threadId, readPosition]) => ({
      threadId,
      readPosition,
    })),
  );
  listRunningChatAgents.mockReset();
  listRunningChatAgents.mockImplementation(async (_actor, _workspace, agents) =>
    (agents as string[])
      .filter((agentId) => agentId !== "hidden")
      .map((agentId) => ({ agentId, runningUntil: "later" })),
  );
  listChatHeads.mockReset();
  listChatHeads.mockImplementation(async () => heads());
  listChatNews.mockReset();
  listChatNews.mockImplementation(news);
});

describe("openChangeStream", () => {
  it("starts with the cursor and delivers what is recorded after it", async () => {
    const { stream } = await open();
    expect((await stream.next()).value).toEqual([{ type: "cursor", seq: 5 }]);
    const next = stream.next();
    await settled();
    record(change(6), change(7));
    notified.notify(WORKSPACE);
    const plain = {
      type: "task",
      id: WORKSPACE,
      projectId: null,
      kind: "upsert",
      version: 1,
    };
    expect((await next).value).toEqual([
      { type: "change", seq: 6, change: plain },
      { type: "change", seq: 7, change: plain },
    ]);
    await stream.return(undefined);
  });

  it("continues from a position over several reads, each entry once", async () => {
    record(...Array.from({ length: 250 }, (_, i) => change(i + 6)));
    const { stream } = await open(5);
    const seqs: number[] = [];
    while (seqs.length < 250) {
      for (const event of (await stream.next()).value!) {
        if (event.type === "change") seqs.push(event.seq);
      }
    }
    expect(seqs).toEqual(entries.map(({ seq }) => seq));
    await stream.return(undefined);
  });

  it("does not miss what is recorded while it reads", async () => {
    const { stream } = await open();
    await stream.next();
    listChanges.mockImplementationOnce(async (...args) => {
      const before = await answer(...(args as Parameters<typeof answer>));
      record(change(6));
      notified.notify(WORKSPACE);
      return before;
    });
    notified.notify(WORKSPACE);
    expect((await stream.next()).value).toMatchObject([{ seq: 6 }]);
    await stream.return(undefined);
  });

  it("looks for itself after the listener was away", async () => {
    const { stream } = await open();
    await stream.next();
    const next = stream.next();
    await settled();
    record(change(6));
    notified.connect();
    expect((await next).value).toMatchObject([{ type: "change", seq: 6 }]);
    await stream.return(undefined);
  });

  it("announces an expired position and goes on from the end", async () => {
    record(change(6), change(7));
    removed = 7;
    const { stream } = await open(5);
    expect((await stream.next()).value).toEqual([{ type: "expired", seq: 7 }]);
    record(change(8));
    notified.notify(WORKSPACE);
    expect((await stream.next()).value).toMatchObject([{ seq: 8 }]);
    await stream.return(undefined);
  });

  it("sends the cursor when there is nothing else, and past hidden entries", async () => {
    vi.useFakeTimers();
    try {
      const { stream } = await open();
      await stream.next();
      const next = stream.next();
      await vi.advanceTimersByTimeAsync(HEARTBEAT_MS - 1_000);
      // Hidden from the actor: only the position moves. It must not delay the heartbeat.
      last = 9;
      notified.notify(WORKSPACE);
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await next).value).toEqual([{ type: "cursor", seq: 9 }]);
      await stream.return(undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends without a word of what was recorded after signing out", async () => {
    let signedIn = true;
    const { stream } = await open(null, async () => signedIn);
    await stream.next();
    const next = stream.next();
    await settled();
    signedIn = false;
    record(change(6));
    notified.notify(ACTOR.accountId);
    expect((await next).value).toEqual([
      { type: "end", reason: "unauthenticated" },
    ]);
    expect((await stream.next()).done).toBe(true);
  });

  it("ends by itself after the loss of the workspace", async () => {
    const { stream } = await open();
    await stream.next();
    record(change(6, "access_lost"));
    listChanges.mockImplementationOnce(answer);
    listChanges.mockResolvedValue({ status: "not_found" });
    notified.notify(WORKSPACE);
    expect((await stream.next()).value).toMatchObject([
      { change: { kind: "access_lost" } },
    ]);
    expect((await stream.next()).value).toEqual([
      { type: "end", reason: "access_lost" },
    ]);
    expect((await stream.next()).done).toBe(true);
    expect(
      (
        await openChangeStream(ACTOR, WORKSPACE, {
          after: null,
          authenticated: async () => true,
        })
      ).status,
    ).toBe("not_found");
  });

  it("closes when it cannot read, without telling anything", async () => {
    const { stream } = await open();
    await stream.next();
    listChanges.mockRejectedValueOnce(new Error("gone"));
    notified.notify(WORKSPACE);
    expect(await stream.next()).toEqual({ done: true, value: undefined });
    expect(log).toHaveBeenCalledOnce();
  });

  it("stops while it waits and is not woken again", async () => {
    const { stream, abort } = await open();
    await stream.next();
    const next = stream.next();
    await settled();
    abort.abort();
    expect((await next).done).toBe(true);
    const reads = listChanges.mock.calls.length;
    notified.notify(WORKSPACE);
    notified.notify(ACTOR.accountId);
    await settled();
    expect(listChanges).toHaveBeenCalledTimes(reads);
  });

  it("refuses a stream over the limit until another one is closed", async () => {
    const ofToken = async (tokenId?: string) => {
      const opened = await openChangeStream({ ...ACTOR, tokenId }, WORKSPACE, {
        after: null,
        authenticated: async () => true,
      });
      if (opened.status !== "ok") throw new Error(opened.status);
      return opened.follow(new AbortController().signal);
    };
    const first = await ofToken("a");
    const others = [await ofToken("a"), await ofToken("b"), await ofToken()];
    for (const stream of [first, ...others]) {
      expect((await stream.next()).value).toMatchObject([{ type: "cursor" }]);
    }
    const refused = await ofToken("a");
    expect((await refused.next()).value).toEqual([
      { type: "end", reason: "too_many_streams" },
    ]);
    expect((await refused.next()).done).toBe(true);

    await first.return(undefined);
    const again = await ofToken("a");
    expect((await again.next()).value).toMatchObject([{ type: "cursor" }]);
    for (const stream of [again, ...others]) await stream.return(undefined);
  });

  it("gives the place back however a stream ends", async () => {
    const ends: ((signedOut: () => void) => Promise<void> | void)[] = [
      () => {},
      (signOut) => signOut(),
      () => void listChanges.mockRejectedValueOnce(new Error("gone")),
      () => void listChanges.mockResolvedValueOnce({ status: "not_found" }),
    ];
    for (let i = 0; i < 100; i++) {
      let signedIn = true;
      const { stream, abort } = await open(null, async () => signedIn);
      const response = eventStreamResponse(
        (signal) => {
          signal.addEventListener("abort", () => abort.abort());
          return stream;
        },
        ({ type }) => ({ event: type, data: {} }),
      );
      const reader = response.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain(
        "event: cursor",
      );
      const next = reader.read();
      await settled();
      if (i % 4 === 0) await reader.cancel();
      else {
        await ends[i % 4]!(() => (signedIn = false));
        notified.notify(WORKSPACE);
        while (!(await reader.read()).done);
      }
      await next;
    }
    const all = await Promise.all(Array.from({ length: 20 }, () => open()));
    for (const { stream } of all) {
      expect((await stream.next()).value).toMatchObject([{ type: "cursor" }]);
    }
    await Promise.all(all.map(({ stream }) => stream.return(undefined)));
  });

  it("leaves most of the pool to others, however many streams wake up", async () => {
    const streams = await Promise.all(Array.from({ length: 20 }, () => open()));
    await Promise.all(streams.map(({ stream }) => stream.next()));
    let running = 0;
    let most = 0;
    listChanges.mockImplementation(async (...args) => {
      most = Math.max(most, ++running);
      await settled();
      running -= 1;
      return answer(...(args as Parameters<typeof answer>));
    });
    const next = streams.map(({ stream }) => stream.next());
    record(change(6));
    notified.notify(WORKSPACE);
    for (const { value } of await Promise.all(next)) {
      expect(value).toMatchObject([{ type: "change", seq: 6 }]);
    }
    expect(most).toBe(READS_AT_ONCE);
    await Promise.all(streams.map(({ stream }) => stream.return(undefined)));
  });
});

describe("the chat in the stream", () => {
  const CHAT = "c1";
  const OTHER = "c2";
  beforeEach(() => {
    written = { [CHAT]: [1, 2], [OTHER]: [1] };
    joined = new Set([CHAT]);
  });

  it("sends a message without reading the changes, and only a hint where the account is not in", async () => {
    const { stream } = await open();
    // Nothing of what was there before.
    expect((await stream.next()).value).toEqual([{ type: "cursor", seq: 5 }]);
    let next = stream.next();
    await settled();
    say(CHAT, 3);
    expect((await next).value).toEqual([said(CHAT, 3)]);
    next = stream.next();
    await settled();
    say(OTHER, 2);
    expect((await next).value).toEqual([
      { type: "chat", channelId: OTHER, seq: 2, message: null },
    ]);
    // One to open it and one for the start.
    expect(listChanges).toHaveBeenCalledTimes(2);
    await stream.return(undefined);
  });

  it("tells of messages that are gone by their time with a hint, whoever is in the channel", async () => {
    const { stream } = await open();
    await stream.next();
    const next = stream.next();
    expired[CHAT] = 3;
    say(CHAT, 3);
    expect((await next).value).toEqual([
      said(CHAT, 3),
      { type: "chat", channelId: CHAT, seq: 3, message: null },
    ]);
    await stream.return(undefined);
  });

  it("costs nothing where the channel cannot be read, and for a token", async () => {
    const { stream } = await open();
    await stream.next();
    const opened = await openChangeStream(
      { ...ACTOR, tokenId: "t" },
      WORKSPACE,
      { after: null, authenticated: async () => true },
    );
    if (opened.status !== "ok") throw new Error(opened.status);
    const ofToken = opened.follow(new AbortController().signal);
    await ofToken.next();
    const both = [stream.next(), ofToken.next()];
    await settled();
    const changes = listChanges.mock.calls.length;
    notified.notify(`${WORKSPACE} hidden`, "buketz_chat");
    await settled();
    expect(listChatNews).not.toHaveBeenCalled();
    say(CHAT, 3);
    expect((await both[0])!.value).toEqual([said(CHAT, 3)]);
    expect(listChatHeads).toHaveBeenCalledOnce();
    expect(listChatNews).toHaveBeenCalledOnce();
    expect(listChanges).toHaveBeenCalledTimes(changes);
    record(change(6));
    notified.notify(WORKSPACE);
    expect((await both[1])!.value).toMatchObject([{ type: "change" }]);
    await stream.return(undefined);
    await ofToken.return(undefined);
  });

  it("does not miss what is written while it reads", async () => {
    const { stream } = await open();
    listChatHeads.mockImplementationOnce(async () => {
      const before = heads();
      say(CHAT, 3);
      return before;
    });
    listChatNews.mockImplementationOnce(async (...args) => {
      const before = await news(...(args as Parameters<typeof news>));
      say(CHAT, 4);
      return before;
    });
    expect((await stream.next()).value).toEqual([
      { type: "cursor", seq: 5 },
      said(CHAT, 3),
    ]);
    expect((await stream.next()).value).toEqual([said(CHAT, 4)]);
    await stream.return(undefined);
  });

  it("sends more than one read takes, each once", async () => {
    const { stream } = await open();
    await stream.next();
    written[CHAT]!.push(...Array.from({ length: 50 }, (_, i) => i + 3));
    say(CHAT, 53);
    const seqs: number[] = [];
    while (seqs.length < 51) {
      for (const event of (await stream.next()).value!) {
        if (event.type === "chat") seqs.push(event.seq);
      }
    }
    expect(seqs).toEqual(Array.from({ length: 51 }, (_, i) => i + 3));
    await stream.return(undefined);
  });

  it("looks for itself after the listener was away, and with the heartbeat", async () => {
    vi.useFakeTimers();
    try {
      const { stream } = await open();
      await stream.next();
      let next = stream.next();
      await vi.advanceTimersByTimeAsync(0);
      written[CHAT]!.push(3);
      notified.connect();
      expect((await next).value).toEqual([said(CHAT, 3)]);

      // Messages put off neither the heartbeat nor the look for others.
      next = stream.next();
      await vi.advanceTimersByTimeAsync(HEARTBEAT_MS - 1_000);
      say(CHAT, 4);
      expect((await next).value).toEqual([said(CHAT, 4)]);
      written[CHAT]!.push(5);
      next = stream.next();
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await next).value).toEqual([
        { type: "cursor", seq: 5 },
        said(CHAT, 5),
      ]);
      await stream.return(undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  it("looks again when the listener comes back while it looks", async () => {
    const { stream } = await open();
    listChatHeads.mockImplementationOnce(async () => {
      const before = heads();
      written[CHAT]!.push(3);
      notified.connect();
      return before;
    });
    const seen: unknown[] = [];
    while (seen.length < 2) seen.push(...(await stream.next()).value!);
    expect(seen).toEqual([{ type: "cursor", seq: 5 }, said(CHAT, 3)]);
    await stream.return(undefined);
  });

  it("follows a channel that comes later, after the change that tells of it", async () => {
    const { stream } = await open();
    await stream.next();
    const next = stream.next();
    await settled();
    joined.add("c3");
    written.c3 = [];
    record({ ...change(6, "access_gained"), type: "chat_channel", id: "c3" });
    notified.notify(WORKSPACE);
    say("c3", 1);
    expect((await next).value).toMatchObject([
      { type: "change", seq: 6 },
      said("c3", 1),
    ]);
    say("c3", 2);
    expect((await stream.next()).value).toEqual([said("c3", 2)]);
    // Entries about a channel it knows already are no reason to read all of them.
    record({ ...change(7), type: "chat_channel_member", id: "c3" });
    notified.notify(WORKSPACE);
    expect((await stream.next()).value).toMatchObject([{ seq: 7 }]);
    expect(listChatHeads).toHaveBeenCalledTimes(2);
    await stream.return(undefined);
  });

  it("tells nothing of a channel once it is lost", async () => {
    const { stream } = await open();
    await stream.next();
    const next = stream.next();
    await settled();
    notified.notify(`${WORKSPACE} ${CHAT}`, "buketz_chat");
    delete written[CHAT];
    await settled();
    // Known to be lost, so not even asked for.
    notified.notify(`${WORKSPACE} ${CHAT}`, "buketz_chat");
    await settled();
    expect(listChatNews).toHaveBeenCalledOnce();
    say(OTHER, 2);
    expect((await next).value).toMatchObject([{ channelId: OTHER }]);
    await stream.return(undefined);
  });

  it("tells the streams of the account where it has read, and nobody else", async () => {
    const { stream } = await open();
    await stream.next();
    const others = await Promise.all(
      [
        { accountId: "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e99" },
        { ...ACTOR, tokenId: "t" },
      ].map(async (actor) => {
        const opened = await openChangeStream(actor, WORKSPACE, {
          after: null,
          authenticated: async () => true,
        });
        if (opened.status !== "ok") throw new Error(opened.status);
        const other = opened.follow(new AbortController().signal);
        await other.next();
        return other;
      }),
    );
    const waiting = others.map((other) => other.next());
    const next = stream.next();
    await settled();
    const changes = listChanges.mock.calls.length;
    // In a channel of another workspace, or one it cannot read any more.
    readTo("elsewhere", 1);
    await settled();
    expect(listChatReadStates).not.toHaveBeenCalled();
    readTo(CHAT, 2);
    expect((await next).value).toEqual([
      { type: "chat_read", ...readState(CHAT) },
    ]);
    expect(listChatReadStates).toHaveBeenCalledOnce();
    expect(listChatNews).not.toHaveBeenCalled();
    expect(listChanges).toHaveBeenCalledTimes(changes);
    record(change(6));
    notified.notify(WORKSPACE);
    for (const { value } of await Promise.all(waiting)) {
      expect(value).toMatchObject([{ type: "change" }]);
    }
    for (const other of [stream, ...others]) await other.return(undefined);
  });

  it("tells of agents that run, but asks for them only now and then", async () => {
    vi.useFakeTimers();
    try {
      const { stream } = await open();
      await stream.next();
      const call = (id: string, agent: string) =>
        notified.notify(`${id} ${agent}`, "buketz_chat_agents");
      const runs = (agentId: string) => ({
        ...{ type: "chat_agent", agentId, runningUntil: "later" },
      });
      let next = stream.next();
      await vi.advanceTimersByTimeAsync(1);
      const changes = listChanges.mock.calls.length;
      call(ACTOR.accountId, "one");
      call(WORKSPACE, "one");
      call(WORKSPACE, "hidden");
      expect((await next).value).toEqual([runs("one")]);
      next = stream.next();
      await vi.advanceTimersByTimeAsync(1);
      const asked = listRunningChatAgents.mock.calls.length;
      for (const agent of ["two", "three", "hidden"]) {
        call(WORKSPACE, agent);
        await vi.advanceTimersByTimeAsync(1_000);
      }
      expect(listRunningChatAgents).toHaveBeenCalledTimes(asked);
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await next).value).toEqual([runs("two"), runs("three")]);
      expect(listRunningChatAgents).toHaveBeenCalledTimes(asked + 1);
      expect(listChanges).toHaveBeenCalledTimes(changes);
      await stream.return(undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  it("finds for itself where the account has read while the listener was away", async () => {
    readUpTo[CHAT] = 1;
    const { stream } = await open();
    // Nothing of what was before.
    expect((await stream.next()).value).toEqual([{ type: "cursor", seq: 5 }]);
    const next = stream.next();
    await settled();
    readUpTo[CHAT] = 2;
    notified.connect();
    expect((await next).value).toEqual([
      { type: "chat_read", ...readState(CHAT) },
    ]);
    // After leaving there is nothing to tell, now and later.
    joined.delete(CHAT);
    notified.connect();
    say(OTHER, 2);
    expect((await stream.next()).value).toMatchObject([{ channelId: OTHER }]);
    expect(listChatReadStates).toHaveBeenCalledOnce();
    await stream.return(undefined);
  });

  it("tells of a reply apart from the messages, and of what is unread in its thread", async () => {
    const { stream } = await open();
    await stream.next();
    const next = stream.next();
    await settled();
    const reply = { seq: 3, threadId: "t1" };
    listChatNews.mockResolvedValueOnce([
      {
        channelId: CHAT,
        after: 2,
        seq: 4,
        messages: [reply, { seq: 4, threadId: null }],
        hasMore: false,
      },
    ]);
    notified.notify(`${WORKSPACE} ${CHAT}`, "buketz_chat");
    expect((await next).value).toEqual([
      {
        type: "chat_reply",
        channelId: CHAT,
        threadId: "t1",
        seq: 3,
        message: reply,
      },
      { ...said(CHAT, 4), message: { seq: 4, threadId: null } },
      { type: "chat_thread", ...threadState("t1") },
    ]);
    await stream.return(undefined);
  });

  it("tells where the account has read in a thread, once, also when it finds that for itself", async () => {
    threadsRead = { before: 1 };
    const { stream } = await open();
    expect((await stream.next()).value).toEqual([{ type: "cursor", seq: 5 }]);
    let next = stream.next();
    await settled();
    // In a channel it cannot read.
    notified.notify(`${ACTOR.accountId} hidden t2`, "buketz_chat_reads");
    await settled();
    expect(listChatThreadStates).not.toHaveBeenCalled();
    threadsRead.t1 = 2;
    notified.notify(`${ACTOR.accountId} ${CHAT} t1`, "buketz_chat_reads");
    expect((await next).value).toEqual([
      { type: "chat_thread", ...threadState("t1") },
    ]);
    expect(listChatReadStates).not.toHaveBeenCalled();
    next = stream.next();
    await settled();
    threadsRead.t2 = 1;
    notified.connect();
    expect((await next).value).toEqual([
      { type: "chat_thread", ...threadState("t2") },
    ]);
    await stream.return(undefined);
  });

  it("ends without a message that was written after signing out", async () => {
    let signedIn = true;
    const { stream } = await open(null, async () => signedIn);
    await stream.next();
    const next = stream.next();
    await settled();
    signedIn = false;
    say(CHAT, 3);
    expect((await next).value).toEqual([
      { type: "end", reason: "unauthenticated" },
    ]);
  });

  it("lets changes go first when many messages wait", async () => {
    const chatting = await Promise.all(
      Array.from({ length: 19 }, () => open()),
    );
    const other = await openChangeStream(
      { accountId: "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e99" },
      WORKSPACE,
      { after: null, authenticated: async () => true },
    );
    if (other.status !== "ok") throw new Error(other.status);
    const waiting = other.follow(new AbortController().signal);
    await Promise.all([
      ...chatting.map(({ stream }) => stream.next()),
      waiting.next(),
    ]);
    const order: string[] = [];
    listChatNews.mockImplementation(async (...args) => {
      await settled();
      return news(...(args as Parameters<typeof news>));
    });
    const next = [
      ...chatting.map(({ stream }) =>
        stream.next().then(() => order.push("chat")),
      ),
      waiting.next().then(() => order.push("change")),
    ];
    await settled();
    say(CHAT, 3);
    record(change(6));
    notified.notify("0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e99");
    await Promise.all(next);
    expect(order.indexOf("change")).toBeLessThanOrEqual(READS_AT_ONCE);
    for (const { stream } of chatting) await stream.return(undefined);
    await waiting.return(undefined);
  });
});
