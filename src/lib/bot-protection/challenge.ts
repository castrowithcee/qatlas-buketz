import type { Challenge } from "altcha-lib/types";

/** What the server and the browser of a visitor both know of the protection against bots. Safe for the browser. */

export type AltchaChallenge = {
  kind: "altcha";
  task: Challenge;
  /**
   * How long after it got the challenge the browser has to wait before it sends, so that nobody is refused whose browser
   * fills everything in at once.
   */
  waitMs: number;
};
/** The widget of Cloudflare gives a token, which the server exchanges for a proof, see exchangeTurnstileToken. */
export type TurnstileChallenge = {
  kind: "turnstile";
  siteKey: string;
  /** The widget has to be given it, or its token counts for nothing. */
  action: string;
};
/** What the browser has to solve before it sends something. */
export type BotChallenge = AltchaChallenge | TurnstileChallenge;

/**
 * Asks for a challenge that needs nothing of Cloudflare, for a browser that does not reach it. Where Turnstile is in use
 * that one takes the browser longer.
 */
export const WITHOUT_TURNSTILE = { name: "protection", value: "altcha" };
/** Where the script of the widget comes from, and what stands in the frame that it opens. */
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";
/** As Cloudflare makes them. */
export const MAX_TURNSTILE_TOKEN = 2_048;
/** Longer than any proof is. */
export const MAX_BOT_PROOF = 5_000;

/**
 * The name of an input that no person sees or reaches, but that programs fill in. Its value goes along with what is
 * sent. The name is none that a browser fills in by itself.
 */
export const TRAP_FIELD = "weitere_angaben";

/** What protects something. Without keys of a widget it is ALTCHA, whatever is chosen. */
export type BotProtection = "altcha" | "turnstile";
export const isBotProtection = (value: unknown): value is BotProtection =>
  value === "altcha" || value === "turnstile";
