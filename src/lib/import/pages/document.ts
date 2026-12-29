/** One Markdown file of a collection as the content of a page. Without database access. */

import {
  FRONT_MATTER,
  frontMatterList,
  frontMatterValue,
  splitTitle,
  type SplitResult,
} from "@/lib/pages/format/split-title";
import { titleFromName } from "@/lib/pages/rules";
import type { CollectionPage } from "./collection";

export type DocumentResult =
  | {
      ok: true;
      title: string;
      /**
       * `labels` of the front matter as written, without it `type` or `typ` as the one label. Null when it names
       * neither. For the mapping to the catalog.
       */
      labels: string[] | null;
      /** With the rest of the front matter in a closed section at the start. */
      markdown: string;
    }
  | Extract<SplitResult, { ok: false }>;

const longest = (text: string, pattern: RegExp) =>
  Array.from(text.matchAll(pattern)).reduce(
    (length, [run]) => Math.max(length, run.trim().length),
    0,
  );

function frontMatterSection(block: string): string {
  const fence = "`".repeat(Math.max(3, longest(block, /`+/g) + 1));
  const colons = ":".repeat(Math.max(3, longest(block, /^ {0,3}:+/gm) + 1));
  const body = block.replace(/\n$/, "");
  return `${colons}details[Frontmatter]\n${fence}yaml\n${body}\n${fence}\n${colons}\n\n`;
}

/** `text` is missing for a folder without content. */
export function readDocument(
  page: Pick<CollectionPage, "name" | "source">,
  text = "",
): DocumentResult {
  const split = splitTitle(text);
  if (!split.ok) return split;
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const front = FRONT_MATTER.exec(source)?.[1];
  let rest = front ?? "";
  const named = front && frontMatterValue(front, "title");
  // The line of the title is left out only where the page really got that title.
  if (named && split.title === named.trim().replace(/\s+/g, " ")) {
    rest = rest.replace(/^title[ \t]*:.*\n/m, "");
  }
  const listed = front ? frontMatterList(front, "labels") : null;
  const type =
    front &&
    (frontMatterValue(front, "type") ?? frontMatterValue(front, "typ"));
  const body = split.markdown.replace(/^\n+/, "");
  return {
    ok: true,
    // A folder with a README is named after the folder, which `name` is then.
    title: split.title ?? titleFromName(page.name),
    labels: listed ?? (type?.trim() ? [type.trim()] : null),
    markdown: rest.trim() === "" ? body : frontMatterSection(rest) + body,
  };
}
