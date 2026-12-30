"use client";

import { loadedOnce } from "./use-loaded";

const useParts = loadedOnce(() => import("./color-picker-parts"));

export type ColorPickerProps = {
  /** As #rrggbb. */
  value: string;
  /** With #rrggbb in small letters, also while something is dragged. */
  onChange: (value: string) => void;
  /** What the color is for, as a screen reader says it. */
  label: string;
};

/**
 * An area, a slider for the hue and a field for the value. React Aria comes with it, so it is loaded when it is shown
 * for the first time. Where it opens from is up to whoever uses it.
 */
export function ColorPicker(props: ColorPickerProps) {
  const { state, part } = useParts();
  if (part) return <part.ColorPickerParts {...props} />;
  return (
    <p
      role={state === "failed" ? "alert" : "status"}
      // As high as the parts, so that nothing moves.
      className="text-muted flex min-h-64 items-center justify-center text-center text-sm"
    >
      {state === "failed"
        ? "Die Farbwahl wurde nicht geladen. Öffne sie erneut."
        : "Wird geladen…"}
    </p>
  );
}
