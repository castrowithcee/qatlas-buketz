import { WITHOUT_TURNSTILE, type AltchaChallenge } from "./challenge";

/** What the browser does before it sends something that is protected by ALTCHA. Whoever shows a form needs check.ts. */

/** There is nothing to solve. The answer says why. */
export class NoChallenge extends Error {
  constructor(readonly response: Response) {
    super(`No challenge, but ${response.status}`);
  }
}

function solveInWorker(challenge: AltchaChallenge): Promise<string | null> {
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

/** The proof of a challenge from this address that needs nothing of Cloudflare. */
export async function proveWithoutTurnstile(path: string): Promise<string> {
  const url = new URL(path, window.location.href);
  url.searchParams.set(WITHOUT_TURNSTILE.name, WITHOUT_TURNSTILE.value);
  const response = await fetch(url.pathname + url.search);
  if (!response.ok) throw new NoChallenge(response);
  return proveBotChallenge((await response.json()) as AltchaChallenge);
}

/** Solves the challenge beside the page, or within it where there is no worker, and waits until it can be sent. */
export async function proveBotChallenge(
  challenge: AltchaChallenge,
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
