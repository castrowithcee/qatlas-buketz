import type { ReactNode } from "react";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { OwnTexts } from "@/app/_ui/own-text";
import { discardUnsent, type Unsent } from "@/app/_ui/use-save";
import type { Control } from "../values";
import { enteredText } from "./entered-text";

/** Stands for inputs that the task can no longer be given, with what was entered in them. */
export function LostInput({
  controls,
  inputs,
  prefix,
  children,
}: {
  controls: Control[];
  inputs: Unsent[];
  prefix: string;
  /** Says why. */
  children: ReactNode;
}) {
  return (
    <div className="border-line rounded-box my-2 flex flex-col items-stretch gap-2 border p-3">
      <Notice tone="error">{children}</Notice>
      <OwnTexts texts={inputs.map((input) => enteredText(controls, input))} />
      <Button
        className="self-start"
        onClick={() =>
          inputs.forEach(({ name }) => discardUnsent(prefix + name))
        }
      >
        Eingabe verwerfen
      </Button>
    </div>
  );
}
