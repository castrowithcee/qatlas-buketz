import {
  isAbove,
  isChatAbove,
  TOKEN_AREAS,
  type TokenAccess,
} from "@/lib/tokens/levels";
import type { Tool } from "./tool";

/** What decides over the tools of a caller. The API checks every call all the same. */
export type Access = Pick<
  TokenAccess,
  "levels" | "chat" | "rights" | "readOnly"
>;

/** What the token lacks for the tool, null when it has a use for it. */
export function missingFor(
  { needs: { chat, right, ...levels }, effect }: Tool,
  access: Access,
): string | null {
  if (chat) {
    return isChatAbove(chat, access.chat)
      ? `the level ${chat} in the chat`
      : null;
  }
  const areas = TOKEN_AREAS.filter((area) => levels[area]);
  if (
    areas.length > 0 &&
    areas.every((area) => isAbove(levels[area]!, access.levels[area]))
  ) {
    return areas
      .map((area) => `the level ${levels[area]} in ${area}`)
      .join(" or ");
  }
  if (right && !access.rights[right]) return `the extra right ${right}`;
  // A token from before the levels has them all and still only reads.
  return effect !== "read" && access.readOnly
    ? "a token that may change something, yours only reads"
    : null;
}
