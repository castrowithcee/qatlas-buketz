import type { Nodes } from "mdast";
import { parseMarkdown } from "@/lib/pages/format/parser";
import { LimitError } from "@/lib/pages/format/parser-limits";
import {
  mentionedAccount,
  mentionedAccountId,
  mentionedAgent,
} from "@/lib/notifications/rules";

/** What a task says that is made from a message. */

const TITLE_LENGTH = 120;
/** When there is no word in the message. */
const NO_WORDS = "Aufgabe aus dem Chat";
const LINK_TEXT = "Nachricht im Chat";

const IN_LINE = new Set([
  "text",
  "inlineCode",
  "emphasis",
  "strong",
  "delete",
  "link",
  "linkReference",
  "image",
  "imageReference",
  "textDirective",
]);
/** Directives that show what stands in their brackets. */
const LABELLED = new Set(["u", "code", "color", "style", "ref", "web", "br"]);

const isMention = (node: Nodes) =>
  node.type === "link"
    ? (mentionedAccount(node.url) ?? mentionedAgent(node.url)) !== null
    : node.type === "textDirective" &&
      node.name === "mention" &&
      mentionedAccountId(node.attributes?.account) !== null;

/** The text without its markup, a line for each of its lines and blocks, and the places of its mentions. */
function read(source: string) {
  const mentions: { from: number; to: number; name: string }[] = [];
  let words = "";
  const slice = (first: Nodes, last = first) =>
    source.slice(first.position!.start.offset, last.position!.end.offset);
  // A stack instead of recursion, because marks may be nested thousands of times.
  const waiting: Nodes[] = [parseMarkdown(source)];
  while (waiting.length > 0) {
    const node = waiting.pop()!;
    if (!IN_LINE.has(node.type)) words += "\n";
    if (isMention(node) && "children" in node) {
      const [first, last] = [node.children[0], node.children.at(-1)];
      const label = first && last ? slice(first, last) : "";
      const name = label.startsWith("@") ? label : `@${label}`;
      const { start, end } = node.position!;
      mentions.push({ from: start.offset!, to: end.offset!, name });
      words += name.replace(/\\(.)/g, "$1");
    } else if (node.type === "textDirective" && !LABELLED.has(node.name)) {
      // Such as 10:30.
      words += slice(node);
    } else if ("children" in node) {
      waiting.push(...node.children.toReversed());
      if (node.type === "textDirective" && node.name === "br") words += "\n";
    } else if (node.type === "image" || node.type === "imageReference") {
      words += node.alt ?? "";
    } else if ("value" in node) {
      words += node.value;
    }
  }
  return { words, mentions };
}

function shorten(line: string): string {
  const characters = [...line];
  if (characters.length <= TITLE_LENGTH) return line;
  const start = characters.slice(0, TITLE_LENGTH).join("");
  return `${start.replace(/\s+\S*$/, "")}…`;
}

/**
 * The title from the first line of the message, and the description: a link to the message, which only
 * leads somewhere for whoever may read the channel, and the text. A mention becomes the name in it,
 * so that nobody hears of it once more. Without a word the title is the name of a file of the message.
 */
export function taskFromText(
  body: string,
  messagePath: string,
  fileName: string = NO_WORDS,
): { title: string; description: string } {
  const source = body.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  let { words, mentions }: ReturnType<typeof read> = {
    words: source,
    mentions: [],
  };
  try {
    ({ words, mentions } = read(source));
  } catch (error) {
    // Such a text is shown as it is.
    if (!(error instanceof LimitError)) throw error;
  }
  const line = words
    .split("\n")
    .map((it) => it.trim().replace(/\s+/g, " "))
    .find(Boolean);
  let text = source;
  for (const { from, to, name } of mentions.toReversed()) {
    text = text.slice(0, from) + name + text.slice(to);
  }
  return {
    title: shorten(line ?? fileName),
    // First, because what the text leaves open, such as a block of code, would swallow it.
    description: `[${LINK_TEXT}](${messagePath})${text && `\n\n${text}`}`,
  };
}
