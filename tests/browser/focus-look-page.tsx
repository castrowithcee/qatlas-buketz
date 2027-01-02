import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { controlClass, quietTextClass } from "@/app/_ui/control-class";
import { Field } from "@/app/_ui/form";
import { watchFocusLook } from "@/app/_ui/focus-look";
import { Sheet } from "@/app/_ui/sheet";

/** The page of focus-look.spec.ts, without the app. It is not part of it. */

watchFocusLook(window);

const COLORS = ["Rot", "Grün"].map((name) => ({ id: name, name }));

function Page() {
  const [isOpen, setOpen] = useState(false);
  return (
    <main className="flex flex-col gap-4 p-4">
      <Field label="Titel" name="title" />
      <textarea aria-label="Text" className={controlClass} />
      <textarea aria-label="Ruhiger Text" className={quietTextClass} />
      <Select label="Farbe" options={COLORS} />
      <div
        contentEditable
        role="textbox"
        aria-label="Frei"
        className={controlClass}
        suppressContentEditableWarning
      >
        Frei
      </div>
      <Button onClick={() => setOpen(true)}>Öffnen</Button>
      {isOpen && (
        <Sheet title="Fenster" onClose={() => setOpen(false)}>
          <Field label="Name" name="name" data-autofocus />
        </Sheet>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
