import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { OwnTexts } from "@/app/_ui/own-text";
import { discardUnsent, type Unsent } from "@/app/_ui/use-save";
import type { Control } from "../values";
import { enteredText } from "./entered-text";

/** Stands for a field that the task can no longer be given, with what was entered in it. */
export function LostField({
  controls,
  input,
  prefix,
}: {
  controls: Control[];
  input: Unsent;
  prefix: string;
}) {
  return (
    <div className="border-line rounded-box my-2 flex flex-col items-stretch gap-2 border p-3">
      <Notice tone="error">
        Dieses Feld wurde archiviert oder aus dem Projekt entfernt. Deine
        Eingabe ist nicht gespeichert. Kopiere sie, wenn du sie noch brauchst.
      </Notice>
      <OwnTexts texts={[enteredText(controls, input)]} />
      <Button
        className="self-start"
        onClick={() => discardUnsent(prefix + input.name)}
      >
        Eingabe verwerfen
      </Button>
    </div>
  );
}
