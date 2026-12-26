import type { BotChallenge, TurnstileChallenge } from "./challenge";
import { NoChallenge, proveBotChallenge, proveWithoutTurnstile } from "./prove";
import { PATIENCE_MS, solveTurnstile } from "./widget";

/**
 * How the browser gets the proof for what it is about to send, whatever protects that. Whoever shows a form needs only
 * this and a BotCheckRoom beside the button that sends.
 */

/** Where a person does what the proof takes, if anything. It knows nothing of who asks for that. */
export type CheckRoom = {
  /** Gives it the element to use, null when that goes. */
  place: (element: HTMLElement | null) => void;
  subscribe: (listener: () => void) => () => void;
  /** Whether a person has to do something there now. */
  isAsking: () => boolean;
  /** Goes on without that. */
  skip: () => void;
};
export type BotCheck = {
  /**
   * The same proof until it is dropped. Fails with NoChallenge when there is nothing to solve, and otherwise when there
   * is no answer. Another try may help then.
   */
  get: () => Promise<string>;
  /** It was used up or does not count any more. */
  drop: () => void;
  room: CheckRoom;
};

const LEFT = new Error("Nobody waits for the proof any more");
const SKIPPED = new Error("Without Cloudflare, please");

async function exchange(path: string, token: string): Promise<string> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
    signal: AbortSignal.timeout(PATIENCE_MS),
  });
  if (!response.ok) throw new Error(`No proof, but ${response.status}`);
  return ((await response.json()) as { proof: string }).proof;
}

/** For the challenge at this path, which also takes the token of Turnstile. */
export function createBotCheck(path: string): BotCheck {
  let held: Promise<string> | null = null;
  /** Undefined before there was any. */
  let box: HTMLElement | null | undefined;
  let running: AbortController | null = null;
  let isAsking = false;
  /** Cloudflare has failed here once. Nobody waits for it a second time. */
  let goesWithout = false;
  const listeners = new Set<() => void>();

  async function solve(challenge: TurnstileChallenge): Promise<string> {
    if (box === null) throw LEFT;
    if (!box) throw new Error("There is no place for the widget");
    const controller = new AbortController();
    running = controller;
    try {
      const token = await solveTurnstile(challenge, box, {
        signal: controller.signal,
        onAsk(next) {
          isAsking = next;
          for (const listener of listeners) listener();
        },
      });
      return await exchange(path, token);
    } finally {
      if (running === controller) running = null;
    }
  }
  async function prove(): Promise<string> {
    if (goesWithout) return proveWithoutTurnstile(path);
    const response = await fetch(path);
    if (!response.ok) throw new NoChallenge(response);
    const challenge = (await response.json()) as BotChallenge;
    if (challenge.kind !== "turnstile") return proveBotChallenge(challenge);
    try {
      return await solve(challenge);
    } catch (error) {
      if (error === LEFT) throw error;
      goesWithout = true;
      return proveWithoutTurnstile(path);
    }
  }

  return {
    get() {
      if (held) return held;
      const mine = prove();
      held = mine;
      mine.catch(() => {
        if (held === mine) held = null;
      });
      return mine;
    },
    drop() {
      held = null;
    },
    room: {
      place(element) {
        box = element;
        if (!element) running?.abort(LEFT);
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      isAsking: () => isAsking,
      skip: () => running?.abort(SKIPPED),
    },
  };
}
