import type { OwnText } from "@/app/_ui/own-text";
import type { Unsent } from "@/app/_ui/use-save";
import { displayValue, type Control, type Values } from "../values";

/** An unsent input of a task as text, for somebody who still sees its fields. */
export function enteredText(controls: Control[], input: Unsent): OwnText {
  const { name, value } = input;
  if (name.startsWith("comment")) {
    return { label: "Kommentar", text: (value as { body: string }).body };
  }
  const control = controls.find((entry) => entry.name === name);
  const values = value as Values;
  return control
    ? { label: control.label, text: displayValue(control, values) ?? "Leer" }
    : {
        label: "Entferntes Feld",
        text: Object.values(values).flat().join(" "),
      };
}
