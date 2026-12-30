import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Check, RadioRow, Segmented } from "@/app/_ui/choice";
import { OwnColor } from "@/app/_ui/own-color";

/** The page of own-controls.spec.ts, without the app. It is not part of it. */

function Page() {
  const [color, setColor] = useState("#4a7fe0");
  return (
    <main className="flex flex-col gap-4 p-4">
      <Check>Aus</Check>
      <Check defaultChecked>An</Check>
      <input
        type="checkbox"
        aria-label="Teilweise"
        className="size-5 min-h-0 min-w-0"
        ref={(box) => void (box && (box.indeterminate = true))}
      />
      <Check defaultChecked disabled>
        Gesperrt
      </Check>
      <RadioRow name="row" label="Eins" detail="Gewählt" defaultChecked />
      <RadioRow name="row" label="Zwei" detail="Frei" />
      <Segmented
        compact
        label="Kurz"
        name="short"
        defaultValue="a"
        options={[
          { id: "a", label: "Liste" },
          { id: "b", label: "Karten" },
        ]}
      />
      <input type="number" aria-label="Zahl" defaultValue={5} />
      <OwnColor value={color} isOwn onChange={setColor} />
      <output>{color}</output>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
