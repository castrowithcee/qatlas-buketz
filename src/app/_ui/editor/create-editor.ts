import { Editor, Extension, type Extensions } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type * as Y from "yjs";
import { FRAGMENT } from "@/lib/pages/collab/shape";
import type { SchemaName } from "@/lib/pages/format/validate";
import { BlockIds } from "./block-ids";
import { Keyboard } from "./keyboard";
import type { LinkPreviews } from "./links/previews";
import { pageLimits, type Refusal } from "./limits";
import { nodeViews } from "./node-views";
import { formatExtensions } from "./schema";
import { shortIds } from "./short-ids";
import type { LiveApp } from "../apps/embed/live-apps";
import type { LiveBlocks } from "./bases/live";
import type { ShownBoards } from "./boards/shown";
import type { FileStates } from "./files/states";
import type { PageTitles } from "./titles";
import { findUnknownTypes, keyOfTypes } from "./unknown-types";

/** Tells the style sheet to show what an empty page invites to. */
const emptyHint = (hint: string) =>
  Extension.create({
    name: "emptyHint",
    addProseMirrorPlugins: () => [
      new Plugin({
        props: {
          decorations: ({ doc }) => {
            const { childCount, firstChild } = doc;
            const isEmpty =
              childCount === 1 &&
              firstChild!.type.name === "paragraph" &&
              firstChild!.childCount === 0;
            if (!isEmpty) return null;
            const end = firstChild!.nodeSize;
            const look = { "data-placeholder": hint };
            return DecorationSet.create(doc, [Decoration.node(0, end, look)]);
          },
        },
      }),
    ],
  });

/**
 * An editor of the page in the document, with everything its schema can hold. Menus and more shortcuts come in as
 * further extensions.
 */
export function createPageEditor({
  element,
  document,
  schema = "page",
  label = "Inhalt der Seite",
  hint = "Schreibe hier oder tippe / für Bausteine",
  titles,
  fileStates,
  previews,
  boards,
  bases,
  apps,
  extensions = [],
  onRefused,
  onUnknown,
  onChange,
}: {
  element: HTMLElement;
  document: Y.Doc;
  schema?: SchemaName;
  /** Its name for a screen reader. */
  label?: string;
  /** Shown as long as it is empty. */
  hint?: string;
  titles: PageTitles;
  fileStates?: FileStates;
  previews?: LinkPreviews;
  boards?: ShownBoards;
  /** Without it a base is only named. */
  bases?: LiveBlocks;
  /** The same for an app. */
  apps?: LiveBlocks<LiveApp>;
  extensions?: Extensions;
  /** A change would break a limit of the format and is not made. */
  onRefused: (code: Refusal) => void;
  /**
   * The page has something this editor cannot show. It keeps all of it, but takes no changes any more. `canRetry`: a
   * new editor may be able to.
   */
  onUnknown: (canRetry: boolean) => void;
  onChange: (editor: Editor) => void;
}): Editor {
  const fragment = document.getXmlFragment(FRAGMENT);
  const unknown = findUnknownTypes(fragment);
  return new Editor({
    element,
    injectCSS: false,
    // Without it an editor removes what it does not know, for everybody.
    enableContentCheck: true,
    extensions: [
      ...formatExtensions(unknown, schema),
      Collaboration.configure({ fragment }),
      nodeViews(titles, fileStates, previews, boards, bases, apps),
      shortIds(titles),
      BlockIds,
      pageLimits(onRefused, schema),
      Keyboard,
      emptyHint(hint),
      ...extensions,
    ],
    editorProps: {
      attributes: {
        class: "page-content",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
      },
    },
    onContentError: () =>
      onUnknown(
        // Somebody emptied the page: a new editor adds the paragraph to write in.
        fragment.length === 0 ||
          keyOfTypes(findUnknownTypes(fragment)) !== keyOfTypes(unknown),
      ),
    onCreate: ({ editor }) => onChange(editor),
    onUpdate: ({ editor }) => onChange(editor),
  });
}
