import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@/app/_ui/button";
import { Sheet } from "@/app/_ui/sheet";
import { Tooltips } from "@/app/_ui/tooltips";

/** The page of tooltips.spec.ts, without the app. It is not part of it. */

function Page() {
  const [isOpen, setOpen] = useState(false);
  return (
    <main className="flex min-h-dvh flex-col gap-4 p-4">
      <Tooltips />
      <div className="flex gap-1">
        <Button icon="copy" label="Kopieren" />
        <Button icon="history" label="Verlauf" />
        <Button onClick={() => setOpen(true)}>Blatt öffnen</Button>
      </div>
      <Button
        className="fixed right-0 bottom-0"
        data-tip="Eine lange Erklärung ganz am Rand des Fensters"
      >
        Rand
      </Button>
      {isOpen && (
        <Sheet title="Blatt" onClose={() => setOpen(false)}>
          <Button icon="trash" label="Löschen" />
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
