import { afterEach, describe, expect, it, vi } from "vitest";
import type { BotChallenge } from "./challenge";
import { proveBotChallenge } from "./prove";
import { solveBotChallenge } from "./solve";

vi.mock("./solve", () => ({ solveBotChallenge: vi.fn() }));

const challenge = { kind: "altcha", task: {}, waitMs: 60 } as BotChallenge;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** A browser with workers that answer like this. */
function withWorker(answer: (worker: Worker) => void) {
  const terminate = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      terminate = terminate;
      postMessage() {
        queueMicrotask(() => answer(this as unknown as Worker));
      }
    },
  );
  return terminate;
}

describe("proving that it is no bot", () => {
  it("solves beside the page and waits as long as it is asked to", async () => {
    const terminate = withWorker((worker) =>
      worker.onmessage!({ data: "proof" } as MessageEvent),
    );
    const since = performance.now();
    await expect(proveBotChallenge(challenge)).resolves.toBe("proof");
    expect(performance.now() - since).toBeGreaterThanOrEqual(55);
    expect(terminate).toHaveBeenCalledOnce();
    expect(solveBotChallenge).not.toHaveBeenCalled();
  });

  it("solves within the page without a worker, and where that does not start", async () => {
    vi.mocked(solveBotChallenge).mockResolvedValue("own");
    await expect(proveBotChallenge(challenge)).resolves.toBe("own");
    const terminate = withWorker((worker) => worker.onerror!({} as ErrorEvent));
    await expect(proveBotChallenge(challenge)).resolves.toBe("own");
    expect(terminate).toHaveBeenCalledOnce();
  });

  it("fails when there is no solution", async () => {
    vi.mocked(solveBotChallenge).mockResolvedValue(null);
    await expect(proveBotChallenge(challenge)).rejects.toThrow();
  });
});
