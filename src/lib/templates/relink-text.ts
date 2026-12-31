import { toJson } from "@/lib/import/pages/archive-targets";
import { KIND_LABELS } from "@/lib/pages/collab/text-output";
import { listTargets } from "@/lib/pages/collab/targets";
import type { Target } from "@/lib/pages/collab";
import { assignBlockIds } from "@/lib/pages/format/ids";
import { markdownToPage } from "@/lib/pages/format/read";
import type { Page } from "@/lib/pages/format/types";
import { pageToMarkdown } from "@/lib/pages/format/write";
import { MENTION_PREFIXES } from "@/lib/notifications/rules";
import { relinkPage, type Relinking } from "./relink-page";

/** The same as relinkPage for a text in Markdown, such as a description. Without database access. */

/** Everything else needs no parsing and stays as it was written. */
const MAY_NAME = /:(?:ref|mention)\[|\/workspaces\/|\/api\/v1\/files\//i;
const LABEL = String.raw`\[(?:\\.|[^\\\]])*\]`;
/** The form of a mention in a comment. In a description it is a text with the name of a person. */
const MENTION_LINK = new RegExp(
  `${LABEL}\\(<?(?:${MENTION_PREFIXES.join("|")})[^)]*\\)`,
  "gi",
);
const DIRECTIVES = new RegExp(`:(?:ref|mention)${LABEL}\\{[^}]*\\}`, "gi");

const read = (text: string) => markdownToPage(text, "text");

/** What the text refers to, except by an address. */
export function targetsOfText(text: string): Target[] {
  if (!MAY_NAME.test(text)) return [];
  const result = read(text);
  return result.ok ? listTargets(result.page.content ?? []) : [];
}

/** Of this or another instance, up to what cannot be in an address or ends the sentence. */
const ADDRESS =
  /(?:https?:\/\/|\/workspaces\/|\/api\/v1\/files\/)[^\s<>()[\]"'`]*[^\s<>()[\]"'`.,;:!?]/gi;

/** The same for plain text such as the instructions for agents, in which only addresses lead anywhere. */
export const relinkPlainText = (
  text: string,
  { address }: Pick<Relinking, "address">,
  most: number,
): string =>
  text
    .replace(MENTION_LINK, "")
    .replace(ADDRESS, (href) => address(href))
    .slice(0, most);

/** most: how long the text may be. Only full addresses in place of short ones can make it longer. */
export function relinkText(
  input: string,
  relinking: Relinking,
  most: number,
): string {
  const text = input.replace(MENTION_LINK, "");
  if (!MAY_NAME.test(text)) return text;
  const result = read(text);
  // Beyond the limits of the format nothing in it can be told apart, so no label may stay either.
  if (!result.ok) return text.replace(DIRECTIVES, "");
  const page = assignBlockIds(result.page) as Page;
  // Also for one that stays as it is: its label could be the title of something that others do not see.
  const isNaming = listTargets(page.content ?? []).length > 0;
  const next = relinkPage(page, relinking);
  if (!isNaming && toJson(next) === toJson(page)) return text;
  const written = pageToMarkdown(next, (kind) => KIND_LABELS[kind]).trimEnd();
  return written.length > most ? written.slice(0, most) : written;
}
