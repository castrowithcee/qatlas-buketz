import type { Challenge } from "altcha-lib/types";

/** What the server and the browser of a visitor both know of the protection against bots. Safe for the browser. */

/** What the browser has to solve before it sends something. Another way to protect gets a kind of its own. */
export type BotChallenge = {
  kind: "altcha";
  task: Challenge;
  /**
   * How long after it got the challenge the browser has to wait before it sends, so that nobody is refused whose browser
   * fills everything in at once.
   */
  waitMs: number;
};

/**
 * The name of an input that no person sees or reaches, but that programs fill in. Its value goes along with what is
 * sent. The name is none that a browser fills in by itself.
 */
export const TRAP_FIELD = "weitere_angaben";
