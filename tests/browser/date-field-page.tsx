import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@/app/_ui/button";
import { DateField, DatePeriod } from "@/app/_ui/date-field";
import { Sheet } from "@/app/_ui/sheet";
import { TimeField } from "@/app/_ui/time-field";

/** The page of date-field.spec.ts, without the app. It is not part of it. */

function Page() {
  const [isOpen, setOpen] = useState(false);
  const [sent, setSent] = useState("");
  return (
    <main className="flex flex-col gap-4 p-4">
      <Button onClick={() => setOpen(true)}>Blatt öffnen</Button>
      <DateField label="Termin" min="2027-02-10" max="2027-03-20" />
      <DateField label="Erfasst ab" withTime />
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
            <DateField
              label="Deadline"
              name="tag"
              defaultValue="2027-02-24"
              required
            />
            <TimeField label="Uhrzeit" name="zeit" />
            <DatePeriod
              from={{ label: "Von", name: "von" }}
              to={{ label: "Bis", name: "bis" }}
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
