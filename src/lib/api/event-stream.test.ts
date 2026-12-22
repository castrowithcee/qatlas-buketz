import { describe, expect, it, vi } from "vitest";
import { eventStreamResponse } from "./event-stream";

describe("eventStreamResponse", () => {
  it("writes one block per event and closes at the end", async () => {
    const response = eventStreamResponse(
      async function* () {
        yield [1, 2];
        yield [3];
      },
      (n) =>
        n === 3
          ? { event: "end", data: { reason: "a\nb" } }
          : { event: "change", id: `c${n}`, data: { n } },
    );
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(await response.text()).toBe(
      'event: change\nid: c1\ndata: {"n":1}\n\n' +
        'event: change\nid: c2\ndata: {"n":2}\n\n' +
        'event: end\ndata: {"reason":"a\\nb"}\n\n',
    );
  });

  it("asks for the next batch only when the client takes it, and stops when it leaves", async () => {
    const taken = vi.fn();
    const stopped = vi.fn();
    const response = eventStreamResponse(
      async function* (signal) {
        try {
          for (let n = 1; ; n++) {
            taken(n);
            if (n === 2) {
              await new Promise((resolve) =>
                signal.addEventListener("abort", resolve),
              );
              return;
            }
            yield [n];
          }
        } finally {
          stopped();
        }
      },
      () => ({ event: "x", data: {} }),
    );
    const reader = response.body!.getReader();
    await Promise.resolve();
    expect(taken).not.toHaveBeenCalled();
    await reader.read();
    expect(taken).toHaveBeenCalledTimes(1);
    const waiting = reader.read();
    await reader.cancel();
    expect((await waiting).done).toBe(true);
    expect(stopped).toHaveBeenCalledOnce();
  });
});
