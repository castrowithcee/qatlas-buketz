/** Format 0: pages that still hold their Markdown. */

import * as Y from "yjs";
import { assignBlockIds } from "../format/ids";
import { markdownToPage } from "../format/read";
import { NODES } from "../format/schema";
import {
  FORMAT_VERSION,
  PLACEHOLDER,
  type Page,
  type UnknownNode,
} from "../format/types";
import { checkPage } from "../format/validate";
import { blockIdFrom } from "./repair";
import { createTypes, FRAGMENT } from "./state";

/** Only for this conversion, which has to give the same bytes every time. Everything else gets a random one. */
const CLIENT_ID = 1;

/**
 * The Yjs state of the text. It depends on nothing but both arguments: an agent reads the page and writes later on
 * the state it has read, which until then is stored nowhere.
 */
export function legacyState(pageId: string, markdown: string): Uint8Array {
  let count = 0;
  const createId = () => blockIdFrom(`${pageId}:${count++}`);
  const toPage = (content: UnknownNode[]) =>
    checkPage(
      assignBlockIds(
        { formatVersion: FORMAT_VERSION, type: "doc", content },
        createId,
      ),
    );

  const read = markdownToPage(markdown);
  let result = read.ok
    ? toPage((read.page.content ?? []).map(withoutPlaceholders))
    : undefined;
  if (!result?.ok) {
    // The text was accepted before there were limits. As code it stays readable, and nothing of it is missing.
    const text = markdown
      .toWellFormed()
      .replace(/\r\n?/g, "\n")
      .replace(/(?![\n\t])\p{Cc}/gu, "");
    count = 0;
    result = toPage([{ type: "codeBlock", content: [{ type: "text", text }] }]);
    if (!result.ok) throw new Error("A code block takes any text.");
  }
  return encodePage(result.page);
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

function encodePage(page: Page): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = CLIENT_ID;
  doc.getXmlFragment(FRAGMENT).insert(0, createTypes(page.content ?? []));
  return Y.encodeStateAsUpdate(doc);
}
