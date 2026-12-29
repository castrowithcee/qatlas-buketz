/** Everything that makes writing on a page quick: menus, Markdown as it is typed, and keys. */

import { Extension, type Extensions } from "@tiptap/core";
import { inputRules } from "@tiptap/pm/inputrules";
import { keymap } from "@tiptap/pm/keymap";
import { Plugin } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { duplicateBlock, leaveBlock, moveBlock } from "./block-commands";
import { applyChange, UndoSteps, type Change } from "./change";
import { clipboardPlugin } from "./clipboard";
import { filesPlugin, type FilesConfig } from "./files/plugin";
import { enterSection, foldsPlugin, toggleSectionAtTitle } from "./folds";
import { linkTools } from "./links/context";
import type { LinkPreviews } from "./links/previews";
import { enterMarkdown, markdownRules } from "./markdown-rules";
import { alignText, canHaveMarks, toggleMark } from "./marks";
import { SeenPart } from "./seen-part";
import { slashPlugin } from "./slash-state";
import { clearCells, goToCell } from "./table-commands";
import { growthPlugin } from "./table-growth";
import { setTool, toolPlugin } from "./tool-state";
import { SafeUndo } from "./undo";

const key = (change: Change) => (_: unknown, __: unknown, view?: EditorView) =>
  applyChange(view!, change);

/** Takes the key also where the change is not possible: the browser would do something else with it. */
const own = (change: Change) => (_: unknown, __: unknown, view?: EditorView) =>
  applyChange(view!, change) || true;

const keys = () =>
  keymap({
    Enter: (_, __, view) =>
      enterSection(view!) || applyChange(view!, enterMarkdown),
    "Mod-Enter": (_, __, view) =>
      toggleSectionAtTitle(view!) || applyChange(view!, leaveBlock),
    Tab: key(goToCell(1)),
    "Shift-Tab": key(goToCell(-1)),
    Backspace: key(clearCells),
    Delete: key(clearCells),
    "Mod-b": own(toggleMark("bold")),
    "Mod-i": own(toggleMark("italic")),
    "Mod-u": own(toggleMark("underline")),
    "Mod-e": own(toggleMark("code")),
    "Mod-Shift-s": own(toggleMark("strike")),
    "Mod-Shift-x": own(toggleMark("strike")),
    "Mod-Shift-l": own(alignText(null)),
    "Mod-Shift-e": own(alignText("center")),
    "Mod-Shift-r": own(alignText("right")),
    "Alt-Shift-ArrowUp": own(moveBlock(-1)),
    "Alt-Shift-ArrowDown": own(moveBlock(1)),
    "Mod-d": own(duplicateBlock()),
    "Mod-/": (_, __, view) => setTool(view!, "block"),
    "Mod-k": (state, __, view) =>
      canHaveMarks(state) ? setTool(view!, "link") : true,
  });

/** Writing over text of several cells keeps the cells. */
const cellInput = () =>
  new Plugin({
    props: {
      handleTextInput(view, _from, _to, text) {
        return applyChange(view, (tr) => {
          if (!clearCells(tr)) return false;
          tr.insertText(text);
          return true;
        });
      },
    },
  });

export const pageTools = (
  options: Parameters<typeof clipboardPlugin>[0] & {
    /** Where files can be attached. */
    files?: FilesConfig;
    previews?: LinkPreviews;
  },
): Extensions => [
  UndoSteps,
  SafeUndo.configure(options),
  SeenPart,
  linkTools(options),
  Extension.create({
    name: "pageTools",
    // Before the keys of lists and paragraphs, but behind what connects the page.
    priority: 500,
    addProseMirrorPlugins: () => [
      slashPlugin(),
      toolPlugin(),
      keys(),
      cellInput(),
      inputRules({ rules: markdownRules() }),
      ...(options.files ? [filesPlugin(options.files)] : []),
      clipboardPlugin(options),
      foldsPlugin(),
      growthPlugin(),
    ],
  }),
];
