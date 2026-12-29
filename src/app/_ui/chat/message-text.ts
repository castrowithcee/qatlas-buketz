import type { ChatLinkKind } from "@/lib/chat/rules";
import { parseChatAddress } from "@/lib/links/address";
import { MENTION_PREFIX, mentionMarkdown } from "@/lib/notifications/rules";
import type { Person } from "../editor/mention-field";

export const LINK_KINDS: Record<ChatLinkKind, string> = {
  task: "Aufgabe",
  page: "Seite",
  file: "Datei",
  base: "Base",
  board: "Board",
};

/**
 * A message is stored as Markdown, where a mention is a link with the id of the account. Whoever
 * writes only sees "@Name" for it.
 */
export type WrittenText = { text: string; people: Person[] };

const MENTION = new RegExp(
  `\\[@((?:\\\\.|[^\\\\[\\]])*)\\]\\(${MENTION_PREFIX}([0-9a-f-]{36})\\)`,
  "gi",
);

/** A second person of the same name stays as it is stored, or the mention would go to the first. */
export function toShown(markdown: string): WrittenText {
  const people = new Map<string, Person>();
  const text = markdown.replace(MENTION, (link, label: string, id: string) => {
    const name = label.replace(/\\(.)/g, "$1");
    if ((people.get(name)?.id ?? id) !== id) return link;
    people.set(name, { id, name });
    return `@${name}`;
  });
  return { text, people: [...people.values()] };
}

export function toMarkdown({ text, people }: WrittenText): string {
  if (people.length === 0) return text;
  const names = people
    .map(({ name }) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    // "Anna Maria" before "Anna".
    .sort((a, b) => b.length - a.length);
  return text.replace(
    new RegExp(
      `(^|[^\\p{L}\\p{N}[])@(${names.join("|")})(?![\\p{L}\\p{N}])`,
      "gu",
    ),
    (_, before: string, name: string) =>
      before + mentionMarkdown(people.find((person) => person.name === name)!),
  );
}

const NAMED =
  /:ref\[[^\]]*\]\{(?<kind>\w+)="?[0-9a-f-]{36}"?\}|https?:\/\/[^\s<>()[\]]*[^\s<>()[\]"'.,;:!?*_]/gi;

/**
 * The text of a message in short. What it links to is only named by its kind, because its title would be
 * nothing for whoever may not see it.
 */
export const previewText = (markdown: string, origin: string): string =>
  toShown(markdown).text.replace(NAMED, (text, kind?: string) => {
    const named = kind ?? parseChatAddress(text, new URL(origin))?.kind ?? "";
    return Object.hasOwn(LINK_KINDS, named)
      ? `[${LINK_KINDS[named as ChatLinkKind]}]`
      : text;
  });
