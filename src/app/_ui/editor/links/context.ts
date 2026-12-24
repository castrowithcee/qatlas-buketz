/** What the chips, cards and links of one editor work with. */

import { Extension } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { PageTitles } from "../titles";
import type { LinkPreviews } from "./previews";

export type LinkContext = {
  titles: PageTitles;
  previews?: LinkPreviews;
  onNotice: (message: string) => void;
};

/** What a change asks for beside the document. Done only when it is dispatched. */
export type LinkAction = { open?: string; fetch?: string; reload?: string };
export const LINK_ACTION = "linkAction";

/** Where the chip stands that was just pasted, as long as the cursor stays behind it. */
export const freshLink = new PluginKey<number | null>("freshLink");

const contexts = new WeakMap<Schema, LinkContext>();
export const linkContext = (schema: Schema) => contexts.get(schema);

const REFUSED = "Die Vorschau lässt sich gerade nicht aktualisieren.";

export const linkTools = (context: LinkContext) =>
  Extension.create({
    name: "linkTools",
    addProseMirrorPlugins() {
      contexts.set(this.editor.schema, context);
      return [
        new Plugin<number | null>({
          key: freshLink,
          state: {
            init: () => null,
            apply(tr, fresh) {
              const set = tr.getMeta(freshLink) as number | undefined;
              if (set !== undefined) return set;
              const isOver =
                tr.selectionSet ||
                (tr.docChanged && !tr.getMeta("appendedTransaction"));
              return isOver ? null : fresh;
            },
          },
        }),
      ];
    },
    onTransaction({ transaction }) {
      const action = transaction.getMeta(LINK_ACTION) as LinkAction | undefined;
      if (!action) return;
      const { previews, onNotice } = context;
      if (action.open) {
        window.open(action.open, "_blank", "noopener,noreferrer");
      }
      // A refusal of a new preview changes nothing for the author.
      if (action.fetch) void previews?.request(action.fetch);
      if (action.reload) {
        void previews?.request(action.reload, true).then((status) => {
          if (status !== "ok") onNotice(REFUSED);
        });
      }
    },
  });
