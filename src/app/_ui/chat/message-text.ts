import { useRef, useState } from "react";
import {
  MENTION_PREFIX,
  mentionedAccountId,
  mentionMarkdown,
} from "@/lib/notifications/rules";
import type { Person } from "../editor/mention-field";
import type { Draft } from "./kept-text";

/**
 * A message is stored as Markdown, where a mention is a link with the id of the account. Whoever
 * writes only sees "@Name" for it.
 */
export type WrittenText = { text: string; people: Person[] };

const MENTION = new RegExp(
  `\\[@((?:\\\\.|[^\\\\[\\]])*)\\]\\(${MENTION_PREFIX}([0-9a-f-]{36})\\)`,
  "gi",
);

const MENTIONED = new RegExp(`${MENTION_PREFIX}([0-9a-f-]{36})`, "gi");

/** The ids of the accounts that these texts mention, each of them once. */
export const mentionedIn = (texts: string[]): string[] => [
  ...new Set(
    texts.flatMap((text) =>
      [...text.matchAll(MENTIONED)].flatMap(
        ([, id]) => mentionedAccountId(id) ?? [],
      ),
    ),
  ),
];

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

/** The text of a field for messages, kept as a draft with every input. */
export function useMessageText(draft: Draft, stored = "") {
  const [start] = useState(() => toShown(draft.read() || stored));
  const people = useRef(start.people);
  const [text, setText] = useState(start.text);
  const markdownOf = (text: string) =>
    toMarkdown({ text, people: people.current });
  return {
    text,
    /** Whether it was given another text than the stored one. */
    isChanged: text !== toShown(stored).text,
    /** What is to be sent, without the empty lines around it. */
    markdown: () => markdownOf(text).replace(/^\s*\n|\s+$/g, ""),
    write(text: string) {
      setText(text);
      draft.write(markdownOf(text));
    },
    /** What stands in the text for whoever was chosen. */
    mention(person: Person): string {
      const name = person.name.replace(/\s+/g, " ");
      const known = people.current.find((other) => other.name === name);
      if (known && known.id !== person.id) return mentionMarkdown(person);
      if (!known) people.current = [...people.current, { ...person, name }];
      return `@${name}`;
    },
  };
}
