import { Extension } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import type { Change } from "../change";
import { toolKey } from "../tool-state";

/** Marks the schemas of the editors that have it. The others do not offer what needs it. */
const ability = (name: string, able: WeakSet<Schema>) =>
  Extension.create({
    name,
    addProseMirrorPlugins() {
      able.add(this.editor.schema);
      return [];
    },
  });

const canEmbed = new WeakSet<Schema>();
/** For editors that can embed a board, base or app. */
export const embedding = ability("embedding", canEmbed);

const canMakeBases = new WeakSet<Schema>();
/** For editors whose page can get a new base. */
export const newBases = ability("newBases", canMakeBases);

const openPicker =
  (
    tool:
      | "board"
      | "base"
      | "app"
      | "chart"
      | "figure"
      | "newBase"
      | "form"
      | "button",
    node: "board" | "base" | "app" | "form" | "button",
    able: WeakSet<Schema>,
  ): Change =>
  (tr) => {
    const { schema } = tr.doc.type;
    if (!schema.nodes[node] || !able.has(schema)) return false;
    tr.setMeta(toolKey, { tool });
    return true;
  };
/** Opens the choice of a board. */
export const openBoardPicker = openPicker("board", "board", canEmbed);
/** The same for a base. */
export const openBasePicker = openPicker("base", "base", canEmbed);
/** The same for an app. */
export const openAppPicker = openPicker("app", "app", canEmbed);
/** The same for a base of which a chart is shown, or a single number. */
export const openChartPicker = openPicker("chart", "base", canEmbed);
export const openFigurePicker = openPicker("figure", "base", canEmbed);
/** The same for a base over which a form or a button is set up. */
export const openFormPicker = openPicker("form", "form", canEmbed);
export const openButtonPicker = openPicker("button", "button", canEmbed);
/** Opens the window for a new one. */
export const openNewBase = openPicker("newBase", "base", canMakeBases);
