import { assignBlockIds, createBlockId } from "../format/ids";
import { markdownToPage, type SourcePlace } from "../format/read";
import { NODES } from "../format/schema";
import {
  FORMAT_VERSION,
  PLACEHOLDER,
  type Page,
  type UnknownNode,
} from "../format/types";
import { checkPage, type SchemaName } from "../format/validate";

/** Any text to blocks, without server code. `places` is `null` if the text could not be read and stands in one code block. */
export function readMarkdownText(
  markdown: string,
  schema: SchemaName | undefined,
  /** Gives a new source of block IDs. */
  createIds: () => () => string = () => createBlockId,
): { page: Page; places: SourcePlace[] | null } {
  let createId = createIds();
  const toPage = (content: UnknownNode[]) =>
    checkPage(
      assignBlockIds(
        { formatVersion: FORMAT_VERSION, type: "doc", content },
        createId,
      ),
      schema,
    );

  const read = markdownToPage(markdown, schema);
  if (read.ok) {
    const { content = [] } = read.page;
    const result = toPage(content.map(withoutPlaceholders));
    if (result.ok) return { page: result.page, places: read.places };
  }
  // The text was accepted before there were limits. As code it stays readable, and nothing of it is missing.
  const text = markdown
    .toWellFormed()
    .replace(/\r\n?/g, "\n")
    .replace(/(?![\n\t])\p{Cc}/gu, "");
  createId = createIds();
  const code = toPage([
    { type: "codeBlock", content: [{ type: "text", text }] },
  ]);
  if (!code.ok) throw new Error("A code block takes any text.");
  return { page: code.page, places: null };
}

/** The author wrote `::unsupported` as text, there is no block it could stand for. */
function withoutPlaceholders(node: UnknownNode): UnknownNode {
  if (node.type === PLACEHOLDER) {
    const { id, label } = node.attrs as { id?: string; label: string };
    const text = `::${PLACEHOLDER}[${label}]${id ? `{#${id}}` : ""}`;
    return { type: "paragraph", content: [{ type: "text", text }] };
  }
  if (NODES.get(node.type)?.content === "inline" || !node.content) return node;
  const content = (node.content as UnknownNode[]).map(withoutPlaceholders);
  return { ...node, content };
}
