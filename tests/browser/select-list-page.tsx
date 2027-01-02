import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { OptionPopover } from "@/app/_ui/option-popover";
import { finderOf, WithPeople } from "@/app/_ui/people-test";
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

const GROUPS = ["Design", "Vertrieb", "Technik"].map((name) => ({
  id: name,
  name,
}));
const NAMES = ["Anna", "Bela", "Cem", "Dora", "Emil"];
const find = finderOf(
  Array.from({ length: 500 }, (_, at) => ({
    id: `00000000-0000-4000-8000-${String(at).padStart(12, "0")}`,
    name: `${NAMES[at % 5]} Nummer ${at}`,
    groups: [GROUPS[at % 3]!],
  })),
);

/** A button that opens a list, and says what was picked there. */
function Picker() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  const [picked, setPicked] = useState("nichts");
  return (
    <div>
      <Button
        ref={trigger}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={() => setOpen(true)}
      >
        Farbe wählen
      </Button>
      {isOpen && (
        <OptionPopover
          label="Farben"
          options={COLORS}
          chosen={[]}
          anchor={() => trigger.current!.getBoundingClientRect()}
          onClose={() => {
            trigger.current!.focus();
            setOpen(false);
          }}
          onPick={setPicked}
        />
      )}
      <p>Gewählt: {picked}</p>
    </div>
  );
}

function Page() {
  const [isOpen, setOpen] = useState(false);
  const [sent, setSent] = useState("");
  return (
    <main className="flex flex-col gap-4 p-4">
      <Button onClick={() => setOpen(true)}>Blatt öffnen</Button>
      <Select label="Farbe" options={COLORS} />
      <Select label="Viele" options={MANY} defaultValue="250" />
      <WithPeople find={find}>
        <Select
          label="Person"
          empty="Niemand"
          people={{
            scope: { kind: "search_filter" },
            known: [{ id: "gone", name: "Frida Fort" }],
          }}
          defaultValue="gone"
        />
      </WithPeople>
      <Picker />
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
