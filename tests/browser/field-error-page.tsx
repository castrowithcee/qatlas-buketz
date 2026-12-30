import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { Field, TextArea } from "@/app/_ui/form";

/** The page of field-error.spec.ts, without the app. It is not part of it. */

function Page() {
  const [isSent, setSent] = useState(false);
  const [name, setName] = useState("");
  const [named, setNamed] = useState("");
  return (
    <main className="p-4">
      <form
        aria-label="Konto"
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          setSent(true);
          event.currentTarget.reset();
        }}
      >
        <Field label="E-Mail" type="email" required />
        <Field label="Tage" type="number" min={1} max={90} defaultValue={120} />
        <Select
          label="Ort"
          options={[{ id: "a", name: "Aachen" }]}
          empty="Bitte wählen"
          required
        />
        <TextArea label="Grund" required />
        <Button type="submit">Senden</Button>
      </form>
      <output>{isSent ? "gesendet" : ""}</output>
      <form
        aria-label="Liste"
        onSubmit={(event) => {
          event.preventDefault();
          setNamed(name);
          setName("");
        }}
      >
        <Field
          label="Name"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </form>
      <p>Angelegt: {named}</p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
