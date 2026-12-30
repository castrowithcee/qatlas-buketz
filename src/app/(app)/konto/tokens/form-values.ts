import type { TokenExpiry } from "@/lib/tokens/expiry";
import {
  TOKEN_AREAS,
  TOKEN_RIGHTS,
  type AccessInput,
  type ChatLevel,
  type TokenLevels,
  type TokenRightsHeld,
} from "@/lib/tokens/levels";

export const enteredChat = (form: FormData) =>
  String(form.get("level.chat")) as ChatLevel;

/** resolveAccess refuses a level that does not exist, a missing one included. */
export function enteredAccess(form: FormData): AccessInput & {
  levels: TokenLevels;
  chat: ChatLevel;
  rights: TokenRightsHeld;
} {
  return {
    levels: Object.fromEntries(
      TOKEN_AREAS.map((area) => [area, String(form.get(`level.${area}`))]),
    ) as TokenLevels,
    chat: enteredChat(form),
    rights: Object.fromEntries(
      TOKEN_RIGHTS.map((right) => [right, form.has(`right.${right}`)]),
    ) as TokenRightsHeld,
  };
}

/** Empty: the value of the instance. */
function enteredLimit(form: FormData, name: string): number | null {
  const text = String(form.get(name) ?? "").trim();
  return text === "" ? null : Number(text);
}

export const enteredLimits = (form: FormData) => ({
  requests: enteredLimit(form, "requests"),
  changes: enteredLimit(form, "changes"),
  concurrent: enteredLimit(form, "concurrent"),
});

/** Undefined: as it is, or the default of a new token. The operation refuses what is no choice. */
export function enteredExpiry(form: FormData): TokenExpiry | undefined {
  const choice = form.get("expiry");
  if (choice === null || choice === "keep") return undefined;
  if (choice === "date") return { until: String(form.get("until") ?? "") };
  return String(choice) as TokenExpiry;
}

/** What stays in a form after a refusal, by the names of its inputs without the empty ones. */
export function enteredIn(form: FormData): Record<string, string[]> {
  const entered: Record<string, string[]> = {};
  for (const [name, value] of form) {
    if (typeof value !== "string" || value === "" || name.startsWith("$")) {
      continue;
    }
    (entered[name] ??= []).push(value);
  }
  return entered;
}
