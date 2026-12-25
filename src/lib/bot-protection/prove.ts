import type { BotChallenge } from "./challenge";

/** What the browser does before it sends something that is protected. Whoever shows a form needs only this. */

function solveInWorker(challenge: BotChallenge): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./solve.worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = ({ data }: MessageEvent<string | null>) => {
      worker.terminate();
      resolve(data);
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error("No worker"));
    };
    worker.postMessage(challenge);
  });
}

/** Solves the challenge beside the page, or within it where there is no worker, and waits until it can be sent. */
export async function proveBotChallenge(
  challenge: BotChallenge,
): Promise<string> {
  const since = performance.now();
  const proof =
    (await solveInWorker(challenge).catch(() => null)) ??
    (await (await import("./solve")).solveBotChallenge(challenge));
  if (!proof) throw new Error("The challenge has no solution");
  const left = challenge.waitMs - (performance.now() - since);
  if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
  return proof;
}
