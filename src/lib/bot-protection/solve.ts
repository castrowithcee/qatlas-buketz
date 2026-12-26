import { sha256 } from "@noble/hashes/sha2.js";
import { solveChallenge } from "altcha-lib";
import type { DeriveKeyFunction } from "altcha-lib/types";
import type { AltchaChallenge } from "./challenge";

/** Solves a challenge in the browser. For a Web Worker, but where there is none the page stays usable as well. */

/** Then other work of the page gets its turn. */
const SLICE_MS = 12;

/**
 * As the server derives it. Without crypto.subtle, which a page has only over HTTPS and which is slower for inputs as
 * short as these.
 */
function keyDeriver(): DeriveKeyFunction {
  let since = performance.now();
  return async ({ cost }, salt, password) => {
    if (performance.now() - since > SLICE_MS) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      since = performance.now();
    }
    const first = new Uint8Array(salt.length + password.length);
    first.set(salt);
    first.set(password, salt.length);
    let derivedKey: Uint8Array = sha256(first);
    for (let n = 1; n < cost; n++) derivedKey = sha256(derivedKey);
    return { derivedKey };
  };
}

/** What the server takes as a proof, null when `controller` ended it before. */
export async function solveBotChallenge(
  { task }: AltchaChallenge,
  controller?: AbortController,
): Promise<string | null> {
  const solution = await solveChallenge({
    challenge: task,
    deriveKey: keyDeriver(),
    controller,
    // However slow the device is.
    timeout: 0,
  });
  return solution && JSON.stringify({ challenge: task, solution });
}
