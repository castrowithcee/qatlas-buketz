import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { ColorDot } from "@/app/_ui/color";
import { Sheet } from "@/app/_ui/sheet";
import { valueOptions } from "@/app/_ui/value-options";

/** The page of select-list.spec.ts, without the app. It is not part of it. */

const STATUSES = valueOptions([
  { id: "a", name: "Offen", category: "open" },
  { id: "b", name: "In Arbeit", category: "open" },
  { id: "c", name: "Erledigt", category: "done" },
]);
const COLORS = ["Türkis", "Rot", "Grün"].map((name) => ({
  id: name,
  name,
  sign: <ColorDot color={{ Türkis: "teal", Rot: "red" }[name] ?? "green"} />,
}));
const CITIES = [
  ...["Aachen", "Bonn", "Celle", "Dresden", "Essen"],
  ...["Fulda", "Görlitz", "Köln", "Lübeck"],
].map((name, at) => ({
  id: name,
  name,
  group: at < 4 ? "Früher" : "Später",
  disabled: name === "Dresden",
}));
const MANY = Array.from({ length: 500 }, (_, at) => ({
  id: `${at}`,
  name: `Eintrag ${at}`,
}));

function Page() {
  const [isOpen, setOpen] = useState(false);
  const [sent, setSent] = useState("");
  return (
    <main className="flex flex-col gap-4 p-4">
      <Button onClick={() => setOpen(true)}>Blatt öffnen</Button>
      <Select label="Farbe" options={COLORS} />
      <Select label="Viele" options={MANY} defaultValue="250" />
      <output>{sent}</output>
      {isOpen && (
        <Sheet title="Blatt" onClose={() => setOpen(false)}>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              setSent(new URLSearchParams(data as never).toString());
            }}
          >
            <Select label="Status" name="status" options={STATUSES} />
            <Select
              label="Ort"
              name="ort"
              options={CITIES}
              empty="Bitte wählen"
              required
            />
            <Button type="submit">Senden</Button>
          </form>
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
