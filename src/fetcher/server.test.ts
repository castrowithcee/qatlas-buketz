import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS } from "./preview";
import { createFetcherServer } from "./server";

// One slot and a name that never resolves, so that a request can be held open.
const server = createFetcherServer(
  {
    ...DEFAULT_OPTIONS,
    totalTimeoutMs: 300,
    resolve: () => new Promise(() => {}),
  },
  1,
);
let base: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const preview = (body: string) =>
  fetch(`${base}/preview`, { method: "POST", body });

describe("fetcher server", () => {
  it("answers health and refuses what is not a preview request", async () => {
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/other`)).status).toBe(404);
    expect((await preview("nonsense")).status).toBe(400);
    expect((await preview("x".repeat(20_000))).status).toBe(400);
  });

  it("is busy beyond its limit and logs the host name only", async () => {
    const lines: string[] = [];
    const spy = vi
      .spyOn(console, "log")
      .mockImplementation((line: string) => void lines.push(line));
    const url = JSON.stringify({
      url: "http://slow.test/secret-path?key=secret-query",
    });
    const first = preview(url);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await preview(url)).status).toBe(503);
    expect(await (await first).json()).toEqual({
      status: "unavailable",
      reason: "timeout",
    });
    spy.mockRestore();
    expect(lines.join()).not.toContain("secret");
  });
});
