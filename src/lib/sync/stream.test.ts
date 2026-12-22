import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ListChangesResult } from "./index";

const listChanges = vi.fn();
vi.mock("./index", () => ({ listChanges }));
let notified: { notify: (id: string) => void; connect: () => void };
vi.mock("@/lib/db/listen", () => ({
  listen: (_channel: string, on: typeof notified) => {
    notified = on;
    return () => {};
  },
}));
const log = vi.fn();
vi.mock("@/lib/log", () => ({ log, errorFields: () => ({}) }));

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
