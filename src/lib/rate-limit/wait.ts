/** For whoever is refused: how long to wait, as far as the answer tells it in seconds. */
export function waitText(seconds?: unknown): string {
  if (typeof seconds !== "number" || !(seconds > 0)) return "einige Minuten";
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? "eine Minute" : `${minutes} Minuten`;
}

export const tooManyInvitations = (seconds: number): string =>
  `Es wurden sehr viele Einladungen verschickt. Bitte warte ${waitText(seconds)} und versuche es dann erneut.`;

/** Of a refused answer of the sign-in, whose types know nothing but its message. */
export const waitOf = (error: object): string =>
  waitText((error as { retryAfter?: unknown }).retryAfter);

export const tooManyAttempts = (error: object): string =>
  `Zu viele Versuche. Bitte warte ${waitOf(error)} und versuche es dann erneut.`;
