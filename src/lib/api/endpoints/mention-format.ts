import { MAX_MENTIONS } from "@/lib/notifications/rules";

/** How a text that is stored while people write in it mentions somebody. `list` tells whom. */
export const mentionFormat = (list: string) =>
  `Mention a person with :mention[Name]{account="<account id>"}, outside of code. Only the id counts, the name in brackets is not checked. It notifies whoever GET ${list} lists, at most ${MAX_MENTIONS} accounts at once, about a minute after the last change of the text and only if the mention is still there. A change notifies an account only when the text names it more often than before: what moves, is written anew or comes back with a restored version notifies nobody again.`;
