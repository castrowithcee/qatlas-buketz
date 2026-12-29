import { useRef, useState } from "react";
import { mentionMarkdown } from "@/lib/notifications/rules";
import type { Person } from "../editor/mention-field";
import type { Draft } from "./kept-text";
import {
  keepLinks,
  toMarkdown,
  toShown,
  withAddresses,
  type LinkPlace,
} from "./message-text";

/** The text of a field for messages, kept as a draft with every input. */
export function useMessageText(
  draft: Draft,
  /** The title of what an address leads to, null as long as it is not known. */
  titleOf: (address: string) => string | null,
  stored = "",
) {
  // Only once: a title that comes later must not change the text under whoever writes.
  const [start] = useState(() => toShown(draft.read() || stored, titleOf));
  const people = useRef(start.people);
  const [{ text, links }, setWritten] = useState(start);
  const markdownOf = (text: string, links: LinkPlace[]) =>
    toMarkdown({ text, people: people.current, links });
  return {
    text,
    /** The text with the addresses of what it links to. */
    linked: withAddresses(text, links),
    /** Whether it was given another text than the stored one. */
    isChanged: () => markdownOf(text, links) !== toMarkdown(toShown(stored)),
    /** What is to be sent, without the empty lines around it. */
    markdown: () => markdownOf(text, links).replace(/^\s*\n|\s+$/g, ""),
    write(
      now: string,
      /** Where the cursor is after the change. */
      caret = now.length,
      /** A title that the change has put into the text. */
      added?: LinkPlace,
    ) {
      const kept = [
        ...keepLinks(links, text, now, caret),
        ...(added ? [added] : []),
      ];
      setWritten({ ...start, text: now, links: kept });
      draft.write(markdownOf(now, kept));
    },
    /** Whether what stands before the cursor is chosen already, or the space behind it. */
    isChosen: (name: string, caret: number) =>
      people.current.some((person) => `${person.name} ` === name) ||
      links.some(({ start, end }) => caret > start && caret <= end + 1),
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
