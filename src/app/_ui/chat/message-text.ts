import type { ChatLinkKind } from "@/lib/chat/rules";
import { parseChatAddress } from "@/lib/links/address";
import {
  AGENT_MENTION_PREFIXES,
  agentMentionMarkdown,
  MENTION_PREFIXES,
  mentionMarkdown,
} from "@/lib/notifications/rules";
import type { Person } from "../editor/mention-field";
import type { ChatMessage } from "./api";

export const LINK_KINDS: Record<ChatLinkKind, string> = {
  task: "Aufgabe",
  page: "Seite",
  file: "Datei",
  base: "Base",
  board: "Board",
};

/** Where a title stands in the text, and the address that it stands for. */
export type LinkPlace = { start: number; end: number; address: string };

/**
 * A message is stored as Markdown, where a mention is a link with the id of the account and what is
 * linked to a bare address. Whoever writes only sees "@Name" and the title for them.
 */
export type WrittenText = {
  text: string;
  people: Person[];
  links?: LinkPlace[];
};

const mentions = (prefixes: string[]) =>
  new RegExp(
    `\\[@((?:\\\\.|[^\\\\[\\]])*)\\]\\((?:${prefixes.join("|")})([0-9a-f-]{36})\\)`,
    "gi",
  );
const MENTION = mentions(MENTION_PREFIXES);
const AGENT_MENTION = mentions(AGENT_MENTION_PREFIXES);

const unescaped = (label: string) => label.replace(/\\(.)/g, "$1");

export const mentionOf = (person: Person): string =>
  person.agent ? agentMentionMarkdown(person) : mentionMarkdown(person);

/** The agents that the Markdown of a message mentions, each once. */
export function agentMentionsIn(markdown: string) {
  const found = new Map<string, { id: string; name: string }>();
  for (const [, label, id] of markdown.matchAll(AGENT_MENTION)) {
    found.set(id!, { id: id!, name: unescaped(label!) });
  }
  return [...found.values()];
}

/** Not in "[text](address)" or "<address>", where it is part of something else. */
const ADDRESS = /(?<![\p{L}\p{N}<]|\]\()https?:\/\/[^\s<>]+/gu;
/** What may stand behind an address without becoming a part of it. */
const BEHIND = "[!\"')*,.:;?_~\\]]*";
const BEHIND_AT_END = new RegExp(`${BEHIND}$`);
const ENDS = new RegExp(`^${BEHIND}(\\s|$)`);

/** Whether an address in this place would be read as one. */
const isApart = (text: string, { start, end }: LinkPlace) =>
  !/[\p{L}\p{N}]$/u.test(text.slice(0, start)) && ENDS.test(text.slice(end));

/**
 * A second person of the same name stays as it is stored, or the mention would go to the first. So does
 * an address whose title is not known.
 */
export function toShown(
  markdown: string,
  titleOf: (address: string) => string | null = () => null,
): Required<WrittenText> {
  const people = new Map<string, Person>();
  const shownAs =
    (agent: boolean) => (link: string, label: string, id: string) => {
      const name = unescaped(label);
      if ((people.get(name)?.id ?? id) !== id) return link;
      people.set(name, { id, name, ...(agent && { agent }) });
      return `@${name}`;
    };
  const source = markdown
    .replace(MENTION, shownAs(false))
    .replace(AGENT_MENTION, shownAs(true));
  const links: LinkPlace[] = [];
  let text = "";
  let read = 0;
  for (const { 0: found, index } of source.matchAll(ADDRESS)) {
    const address = found.replace(BEHIND_AT_END, "");
    const place = { start: index, end: index + address.length, address };
    const title = isApart(source, place) ? titleOf(address) : null;
    if (title === null) continue;
    text += source.slice(read, index);
    links.push({
      start: text.length,
      end: text.length + title.length,
      address,
    });
    text += title;
    read = place.end;
  }
  text += source.slice(read);
  return { text, people: [...people.values()], links };
}

/**
 * The titles that are still where they were put, after the text was changed. One that was changed itself
 * is a text like any other from then on. They are told apart by their place alone, as two objects may
 * have the same title.
 */
export function keepLinks(
  links: readonly LinkPlace[],
  from: string,
  to: string,
  /** Where the cursor is after the change, which ends there as a rule. */
  caret: number,
): LinkPlace[] {
  const most = Math.min(from.length, to.length);
  const count = (limit: number, isSame: (n: number) => boolean) => {
    let n = 0;
    while (n < limit && isSame(n)) n++;
    return n;
  };
  const ahead = (n: number) => from[n] === to[n];
  const behind = (n: number) => from.at(-1 - n) === to.at(-1 - n);
  let before: number;
  let after = to.length - caret;
  if (after >= 0 && after <= most && from.endsWith(to.slice(caret))) {
    before = count(most - after, ahead);
  } else {
    // Only what is the same however the change was made, such as one of two equal words being gone.
    const first = count(most, ahead);
    const last = count(most, behind);
    before = Math.min(first, most - last);
    after = Math.min(last, most - first);
  }
  const by = to.length - from.length;
  return links.flatMap((link) => {
    if (link.end <= before) return [link];
    return link.start >= from.length - after
      ? [{ ...link, start: link.start + by, end: link.end + by }]
      : [];
  });
}

/** The text with the addresses in the place of their titles. */
export function withAddresses(text: string, links: readonly LinkPlace[]) {
  let whole = "";
  let read = 0;
  for (const link of links.toSorted((a, b) => a.start - b.start)) {
    if (!isApart(text, link)) continue;
    whole += text.slice(read, link.start) + link.address;
    read = link.end;
  }
  return whole + text.slice(read);
}

export function toMarkdown({ text, people, links = [] }: WrittenText): string {
  const whole = withAddresses(text, links);
  if (people.length === 0) return whole;
  const names = people
    .map(({ name }) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    // "Anna Maria" before "Anna".
    .sort((a, b) => b.length - a.length);
  return whole.replace(
    new RegExp(
      `(^|[^\\p{L}\\p{N}[])@(${names.join("|")})(?![\\p{L}\\p{N}])`,
      "gu",
    ),
    (_, before: string, name: string) =>
      before + mentionOf(people.find((person) => person.name === name)!),
  );
}

const NAMED =
  /:ref\[[^\]]*\]\{(?<kind>\w+)="?[0-9a-f-]{36}"?\}|https?:\/\/[^\s<>()[\]]*[^\s<>()[\]"'.,;:!?*_]/gi;

/**
 * The text of a message in short. What it links to is only named by its kind, because its title would be
 * nothing for whoever may not see it.
 */
export const previewText = (markdown: string, origin: string): string =>
  toShown(markdown)
    .text.replace(AGENT_MENTION, (_, name: string) => `@${unescaped(name)}`)
    .replace(NAMED, (text, kind?: string) => {
      const named = kind ?? parseChatAddress(text, new URL(origin))?.kind ?? "";
      return Object.hasOwn(LINK_KINDS, named)
        ? `[${LINK_KINDS[named as ChatLinkKind]}]`
        : text;
    });

/** The same of a whole message. Without a text it goes by its files. */
export const messagePreview = (
  { body, files }: Pick<ChatMessage, "body" | "files">,
  origin: string,
): string =>
  body?.trim() || files.length === 0
    ? previewText(body ?? "", origin)
    : files.length === 1
      ? files[0]!.name
      : `${files.length} Dateien`;
