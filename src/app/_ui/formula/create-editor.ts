import { Editor, Extension } from "@tiptap/core";
import { history, redo, undo } from "@tiptap/pm/history";
import type { Schema } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { FormulaSchema, type FormulaPlace } from "@/lib/formulas";
import type { IconName } from "../icons";
import { analyse, keepMeaning } from "./analysis";
import { formulaClipboard } from "./clipboard";
import { readStored } from "./document";
import { typeOver } from "./insert";
import { formulaNodes } from "./nodes";
import { formulaPlugin } from "./state";

/** A stored formula in which a truth value does not read as a field that was named like it since. */
function open(schema: Schema, stored: string, place: FormulaPlace) {
  const tr = new Transform(readStored(schema, stored));
  const without = { ...place, schema: new FormulaSchema([]) };
  keepMeaning(tr, analyse(tr.doc, without), analyse(tr.doc, place));
  return tr.doc;
}

/** The field to write a formula in, without anything around it. */
export function createFormulaEditor({
  element,
  stored,
  place,
  label,
  describedBy,
  placeholder = "",
  iconOf = () => null,
  onRefused = () => {},
}: {
  element: HTMLElement;
  /** With the ids of its fields. */
  stored: string;
  place: FormulaPlace;
  /** Its name for a screen reader. */
  label: string;
  describedBy?: string;
  placeholder?: string;
  /** A new copy of an icon, for the type of a field. */
  iconOf?: (name: IconName) => Node | null;
  /** A change would make the formula longer than it can be and is not made. */
  onRefused?: () => void;
}): Editor {
  return new Editor({
    element,
    injectCSS: false,
    enableInputRules: false,
    enablePasteRules: false,
    enableCoreExtensions: { clipboardTextSerializer: false },
    extensions: [
      ...formulaNodes(iconOf),
      Extension.create({
        name: "formula",
        addProseMirrorPlugins: () => [
          history(),
          formulaPlugin({ stored, place, placeholder, onRefused }),
          formulaClipboard(),
        ],
        addKeyboardShortcuts() {
          const { editor } = this;
          const run = (command: typeof undo) => () => {
            command(editor.state, editor.view.dispatch);
            return true;
          };
          return {
            "Shift-Enter": () => editor.commands.splitBlock(),
            "Mod-z": run(undo),
            "Shift-Mod-z": run(redo),
            "Mod-y": run(redo),
          };
        },
      }),
    ],
    editorProps: {
      handleTextInput: typeOver,
      attributes: {
        class: "formula-text",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        ...(describedBy && { "aria-describedby": describedBy }),
        ...(placeholder && { "aria-placeholder": placeholder }),
        autocapitalize: "off",
        autocomplete: "off",
        autocorrect: "off",
        spellcheck: "false",
        translate: "no",
      },
    },
    onBeforeCreate: ({ editor }) => {
      editor.options.content = open(editor.schema, stored, place).toJSON();
    },
  });
}
