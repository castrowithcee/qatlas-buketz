/** Format 0: pages that still hold their Markdown. */

import * as Y from "yjs";
import type { SourcePlace } from "../format/read";
import type { Page } from "../format/types";
import type { SchemaName } from "../format/validate";
import { readMarkdownText } from "./read-text";
import { blockIdFrom } from "./repair";
import { createTypes, FRAGMENT } from "./state";

/** Only for this conversion, which has to give the same bytes every time. Everything else gets a random one. */
const CLIENT_ID = 1;

/**
 * The Yjs state of the text. It depends on nothing but the arguments: an agent reads the page and writes later on
 * the state it has read, which until then is stored nowhere.
 */
export function legacyState(
  pageId: string,
  markdown: string,
  schema?: SchemaName,
): Uint8Array {
  return encodePage(readAnyText(pageId, markdown, schema).page);
}

/** `places` is `null` if the text could not be read and stands in one code block. */
export function readAnyText(
  pageId: string,
  markdown: string,
  schema?: SchemaName,
): { page: Page; places: SourcePlace[] | null } {
  return readMarkdownText(markdown, schema, () => {
    let count = 0;
    return () => blockIdFrom(`${pageId}:${count++}`);
  });
}

function encodePage(page: Page): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = CLIENT_ID;
  doc.getXmlFragment(FRAGMENT).insert(0, createTypes(page.content ?? []));
  return Y.encodeStateAsUpdate(doc);
}
