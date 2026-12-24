/** Objects that the author does not see. The service refuses a change that adds one, with all that comes after it. */

import { Fragment, type Node } from "@tiptap/pm/model";
import { createBlockId } from "@/lib/pages/format/ids";
import { keyOf, listTargets } from "@/lib/pages/collab/targets";
import { NO_TITLE, type TitleKind } from "@/lib/pages/format/write-inline";
import { nodeJson } from "./node-json";
import type { PageTitles } from "./titles";

export const HIDDEN_NOTE =
  "Einen Teil davon kannst du auf dieser Seite nicht sehen. An seiner Stelle steht „Keine Berechtigung“.";

const targetsIn = (content: Fragment) =>
  listTargets(content.content.map(nodeJson));

/** What the content points to and the page does not. */
export function addedTargets(content: Fragment, page: Node) {
  const targets = targetsIn(content);
  if (targets.length === 0) return [];
  const present = new Set(targetsIn(page.content).map(keyOf));
  return targets.filter((it) => !present.has(keyOf(it)));
}

/** Those the author does not see, as far as it is known by now. */
export const hiddenOf = (
  targets: ReturnType<typeof addedTargets>,
  titles: PageTitles,
): Set<string> =>
  new Set(
    targets
      .filter(
        ({ kind, id }) =>
          typeof titles.title(kind as TitleKind, id) !== "string",
      )
      .map(keyOf),
  );

/** What stands for a node that points to one of them by itself. Null for any other node. */
export function placeholderFor(node: Node, hidden: Set<string>): Node | null {
  if (node.isText) return null;
  const own = targetsIn(Fragment.from(node.copy(Fragment.empty)));
  if (!own.some((it) => hidden.has(keyOf(it)))) return null;
  const { schema } = node.type;
  const text = schema.text(NO_TITLE);
  const id = node.attrs.id ?? createBlockId();
  return node.isInline ? text : schema.nodes.paragraph!.create({ id }, text);
}
