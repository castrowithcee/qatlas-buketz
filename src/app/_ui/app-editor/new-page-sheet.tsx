import { useId, useState } from "react";
import type { AppEditorOptions } from "@/lib/apps";
import type { AppPage } from "@/lib/apps/format";
import { Button } from "../button";
import { Select } from "../choice";
import { Field } from "../form";
import { Sheet } from "../sheet";
import { newPage } from "./pages";

/** What a new page can begin as. */
const PAGE_STARTS: {
  id: string;
  label: string;
  description: string;
  kind: AppPage["kind"];
}[] = [
  {
    id: "list",
    label: "Liste mit Details",
    description: "Die Einträge einer Tabelle, daneben die Bausteine dazu.",
    kind: "list",
  },
  {
    id: "free",
    label: "Freie Fläche",
    description: "Beginnt leer und gehört zu keinem einzelnen Eintrag.",
    kind: "free",
  },
];

export function NewPageSheet({
  tables,
  onClose,
  onAdd,
}: {
  tables: AppEditorOptions["tables"];
  onClose: () => void;
  onAdd: (page: AppPage) => void;
}) {
  const form = useId();
  const [name, setName] = useState("");
  const [isMissing, setMissing] = useState(false);
  const [startId, setStart] = useState(tables.length > 0 ? "list" : "free");
  const [tableId, setTable] = useState(tables[0]?.id ?? "");
  const start = PAGE_STARTS.find(({ id }) => id === startId)!;
  return (
    <Sheet
      title="Seite anlegen"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button type="submit" form={form} look="primary">
            Anlegen
          </Button>
        </>
      }
    >
      <form
        id={form}
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() === "") return setMissing(true);
          onAdd(newPage(start.kind, name.trim(), tableId));
        }}
      >
        <Field
          label="Name"
          data-autofocus=""
          maxLength={200}
          autoComplete="off"
          value={name}
          aria-invalid={isMissing || undefined}
          onChange={({ target }) => {
            setName(target.value);
            setMissing(false);
          }}
        />
        {isMissing && (
          <p role="alert" className="text-negative text-sm">
            Eine Seite braucht einen Namen.
          </p>
        )}
        <fieldset className="flex flex-col gap-1 text-sm">
          <legend className="mb-1">Womit beginnt die Seite?</legend>
          {PAGE_STARTS.map(({ id, label, description, kind }) => (
            <label key={id} className="min-h-target flex items-center gap-3">
              <input
                type="radio"
                name="start"
                className="accent-accent size-5 min-h-0 min-w-0 shrink-0"
                checked={id === startId}
                disabled={kind === "list" && tables.length === 0}
                onChange={() => setStart(id)}
              />
              <span className="flex min-w-0 flex-col">
                <span className="font-semibold">{label}</span>
                <span className="text-muted">{description}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {start.kind === "list" && (
          <Select
            label="Tabelle"
            options={tables}
            value={tableId}
            onChange={({ target }) => setTable(target.value)}
          />
        )}
      </form>
    </Sheet>
  );
}
