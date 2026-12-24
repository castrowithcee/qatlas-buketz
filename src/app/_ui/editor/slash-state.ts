/** What was typed behind a slash, and which block of the catalog it stands for. */

import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { isCell } from "./block-range";
import { searchCatalog, type CatalogBlock } from "./catalog";
import { applyChange, canChange, type Change } from "./change";
import { turnIntoOf } from "./turn-into";

export const SLASH_MENU_ID = "slash-menu";
export const slashOptionId = (index: number) => `${SLASH_MENU_ID}-${index}`;

/** Longer than any name, so that a text with a slash is not taken for a search. */
const MAX_QUERY = 30;

type SlashEntry = Pick<CatalogBlock, "id" | "label" | "icon" | "insert"> & {
  /** Heading over the entries, only where there are two kinds of them. */
  group?: string;
};

export type SlashState = {
  /** Of the slash. */
  from: number;
  query: string;
  blocks: SlashEntry[];
  /** Of the chosen block. */
  index: number;
} | null;

export const slashKey = new PluginKey<SlashState>("slashMenu");

/** The text between the beginning of the block and the cursor, one character for each object in it. */
function textBefore({ selection: { $from, empty } }: EditorState) {
  const { parent, parentOffset } = $from;
  if (!empty || !parent.isTextblock || parent.type.spec.code) return null;
  if (isCell(parent) || parent.type.name === "detailsSummary") return null;
  if ($from.marks().some(({ type }) => type.name === "code")) return null;
  const from = Math.max(0, parentOffset - MAX_QUERY - 2);
  return parent.textBetween(from, parentOffset, null, "\ufffc");
}

function find(state: EditorState, from: number, query: string): SlashState {
  const { $from, from: to } = state.selection;
  const fits = ({ insert }: SlashEntry) =>
    canChange(state, choose(from, to, insert));
  const found = searchCatalog(query);
  let blocks: SlashEntry[] = found.filter(fits);
  // At the end of a line with text, that line can become something else.
  const hasText = state.doc.textBetween($from.start(), from).trim() !== "";
  if (hasText && $from.parentOffset === $from.parent.content.size) {
    const turns = turnIntoOf(state);
    const turned = found.flatMap(({ id }) => {
      const turn = turns.find((it) => it.id === id);
      const entry = turn && {
        id: `turn-${id}`,
        label: turn.label,
        icon: turn.icon,
        insert: turn.change,
        group: "Umwandeln in",
      };
      return entry && fits(entry) ? [entry] : [];
    });
    if (turned.length > 0) {
      const inserts = blocks.map((it) => ({
        ...it,
        group: "Darunter einfügen",
      }));
      blocks = [...turned, ...inserts];
    }
  }
  // Without any match it is a text with a slash in it as soon as a word ends.
  if (blocks.length === 0 && /\s/.test(query)) return null;
  return { from, query, blocks, index: 0 };
}

const choose =
  (from: number, to: number, insert: Change): Change =>
  (tr) => {
    tr.delete(from, to);
    return insert(tr);
  };

export function chooseSlashBlock(view: EditorView, index?: number): boolean {
  const state = slashKey.getState(view.state);
  const block = state?.blocks[index ?? state.index];
  if (!state || !block) return false;
  const { from } = view.state.selection;
  return applyChange(view, choose(state.from, from, block.insert));
}

const set = (view: EditorView, next: SlashState) =>
  view.dispatch(view.state.tr.setMeta(slashKey, { next }));

export function pointToSlashBlock(view: EditorView, index: number) {
  const state = slashKey.getState(view.state);
  if (state && state.index !== index) set(view, { ...state, index });
}

export const closeSlashMenu = (view: EditorView) => {
  if (slashKey.getState(view.state)) set(view, null);
};

export const slashPlugin = () =>
  new Plugin<SlashState>({
    key: slashKey,
    state: {
      init: () => null,
      apply(tr, before, old, state) {
        const meta = tr.getMeta(slashKey) as { next: SlashState } | undefined;
        if (meta) return meta.next;
        if (!tr.docChanged && !tr.selectionSet) return before;
        const isOther = tr.getMeta(ySyncPluginKey)?.isChangeOrigin === true;
        if (!before) {
          const isTyped =
            !isOther &&
            !tr.getMeta("uiEvent") &&
            tr.doc.content.size === old.doc.content.size + 1;
          if (!isTyped || !/(^|[\s\ufffc])\/$/.test(textBefore(state) ?? "")) {
            return null;
          }
          return find(state, state.selection.from - 1, "");
        }
        const text = textBefore(state);
        if (text === null) return null;
        const { from: to } = state.selection;
        // What others write changes places, but not what was typed here.
        const from = isOther
          ? to - before.query.length - 1
          : tr.mapping.map(before.from, -1);
        const typed = text.slice(text.length - (to - from));
        if (to <= from || !/^\/(?!\s)/.test(typed)) return null;
        const query = typed.slice(1);
        if (isOther) return query === before.query ? { ...before, from } : null;
        if (query.length > MAX_QUERY) return null;
        return query === before.query ? before : find(state, from, query);
      },
    },
    props: {
      attributes(state): Record<string, string> {
        const menu = slashKey.getState(state);
        if (!menu) return {};
        return {
          "aria-autocomplete": "list",
          "aria-haspopup": "listbox",
          "aria-controls": SLASH_MENU_ID,
          ...(menu.blocks.length > 0 && {
            "aria-activedescendant": slashOptionId(menu.index),
          }),
        };
      },
      handleDOMEvents: {
        blur(view) {
          closeSlashMenu(view);
          return false;
        },
      },
      handleKeyDown(view, event) {
        const menu = slashKey.getState(view.state);
        if (!menu || event.isComposing) return false;
        if (event.ctrlKey || event.metaKey || event.altKey) return false;
        const count = menu.blocks.length;
        switch (event.key) {
          case "Escape":
            closeSlashMenu(view);
            return true;
          case "ArrowDown":
          case "ArrowUp": {
            if (count === 0) return false;
            const by = event.key === "ArrowDown" ? 1 : -1;
            pointToSlashBlock(view, (menu.index + by + count) % count);
            return true;
          }
          case "Enter":
          case "Tab":
            return !event.shiftKey && chooseSlashBlock(view);
          default:
            return false;
        }
      },
    },
  });
