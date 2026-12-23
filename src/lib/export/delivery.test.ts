import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const log = vi.fn();
vi.mock("@/lib/log", async (original) => ({
  ...(await original<typeof import("@/lib/log")>()),
  log,
}));
const { deliver, ExportEnded } = await import("./delivery");

const free = vi.fn(async () => {});
const check = vi.fn(async () => {});
const run = <T>(fn: () => Promise<T>) => fn();
let cleaned: boolean;

async function* source(count = 3) {
  try {
    for (let i = 0; i < count; i++) yield Buffer.from(String(i));
  } finally {
    cleaned = true;
  }
}
const start = (
  options: Partial<Parameters<typeof deliver>[1]> = {},
  from: Parameters<typeof deliver>[0] = source(),
) => deliver(from, { run, check, free, ...options });

beforeEach(() => {
  vi.useFakeTimers();
  cleaned = false;
  log.mockClear();
  free.mockClear();
  check.mockReset();
  check.mockResolvedValue();
});
afterEach(() => vi.useRealTimers());

/** Everything is free, once, and no timer is left. */
function expectFreed() {
  expect(free).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
}

describe("a delivery", () => {
  it("checks before every block and frees at the end", async () => {
    const blocks = start();
    const found: string[] = [];
    for await (const block of blocks) {
      expect(check).toHaveBeenCalledTimes(found.length + 1);
      found.push(String(block));
    }
    expect(found).toEqual(["0", "1", "2"]);
    expectFreed();
    expect(log).not.toHaveBeenCalled();
    expect(await blocks.next()).toEqual({ done: true, value: undefined });
  });

  it("keeps back the block that the check refuses and fails from then on", async () => {
    const blocks = start();
    await blocks.next();
    check.mockRejectedValue(new ExportEnded("access_lost"));
    await expect(blocks.next()).rejects.toThrow("access_lost");
    await expect(blocks.next()).rejects.toThrow("access_lost");
    expectFreed();
    expect(cleaned).toBe(true);
    expect(log).toHaveBeenCalledExactlyOnceWith("warn", "export ended early", {
      error: "ExportEnded",
      code: "access_lost",
    });
  });

  it("fails when its source fails", async () => {
    async function* broken() {
      yield Buffer.from("0");
      throw new Error("broken");
    }
    const blocks = start({}, broken());
    await blocks.next();
    await expect(blocks.next()).rejects.toThrow("broken");
    expectFreed();
  });

  it("ends when the reader goes, before or after the first block", async () => {
    await start().return();
    expectFreed();
    free.mockClear();
    const blocks = start();
    await blocks.next();
    await blocks.return();
    expectFreed();
    expect(cleaned).toBe(true);
    expect(log).not.toHaveBeenCalled();
  });

  it("ends with the request, also one that is gone already", async () => {
    const request = new AbortController();
    const blocks = start({ signal: request.signal });
    await blocks.next();
    request.abort();
    expectFreed();
    await expect(blocks.next()).rejects.toThrow("aborted");

    free.mockClear();
    await expect(start({ signal: request.signal }).next()).rejects.toThrow(
      "aborted",
    );
    expectFreed();
  });

  it("frees under a read that hangs", async () => {
    let fail: (error: Error) => void = () => {};
    free.mockImplementationOnce(async () => fail(new Error("closed")));
    async function* hanging(): AsyncGenerator<Buffer> {
      yield await new Promise<Buffer>((_, reject) => (fail = reject));
    }
    const request = new AbortController();
    const block = start({ signal: request.signal }, hanging()).next();
    block.catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    request.abort();
    await expect(block).rejects.toThrow("aborted");
    expectFreed();
  });

  it("ends when nobody takes a block in time, at the start as well", async () => {
    start({ stallMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expectFreed();

    free.mockClear();
    const blocks = start({ stallMs: 100 });
    for (let i = 0; i < 2; i++) {
      await blocks.next();
      await vi.advanceTimersByTimeAsync(99);
    }
    expect(free).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expectFreed();
    await expect(blocks.next()).rejects.toThrow("stalled");
  });

  it("ends when it takes too long, however busy the reader is", async () => {
    const blocks = start({ stallMs: 100, totalMs: 250 }, source(100));
    for (let i = 0; i < 4; i++) {
      await blocks.next();
      await vi.advanceTimersByTimeAsync(60);
    }
    await vi.advanceTimersByTimeAsync(10);
    await expect(blocks.next()).rejects.toThrow("too_long");
    expectFreed();
  });

  it("may be allowed more time while it runs, but not once it has ended", async () => {
    const blocks = start({ totalMs: 100 });
    await blocks.next();
    await vi.advanceTimersByTimeAsync(90);
    blocks.allow(200);
    await vi.advanceTimersByTimeAsync(190);
    expect(free).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    await expect(blocks.next()).rejects.toThrow("too_long");
    blocks.allow(200);
    expectFreed();
  });
});
