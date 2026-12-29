import { useRef, useState } from "react";
import { mentionMarkdown } from "@/lib/notifications/rules";
import type { Person } from "../editor/mention-field";
import type { Draft } from "./kept-text";
import { toMarkdown, toShown } from "./message-text";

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
    /** Whether this is the name of somebody it mentions, and the space behind it. */
    isMentioned: (name: string) =>
      people.current.some((person) => `${person.name} ` === name),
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
