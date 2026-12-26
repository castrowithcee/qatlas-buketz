import type { ReactNode } from "react";
import { LostInputs } from "@/app/_ui/own-text";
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
    <LostInputs
      texts={inputs.map((input) => enteredText(controls, input))}
      onDiscard={() =>
        inputs.forEach(({ name }) => discardUnsent(prefix + name))
      }
    >
      {children}
    </LostInputs>
  );
}
