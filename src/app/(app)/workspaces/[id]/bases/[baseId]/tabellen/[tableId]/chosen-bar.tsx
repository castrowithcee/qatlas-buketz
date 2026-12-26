import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { FormSheet } from "@/app/_ui/form-sheet";
import { isEditable } from "./entry-text";
import { useSource } from "./source";
import type { EntryField } from "./types";
import type { Chosen } from "./use-chosen";
import { ValueInput } from "./value-input";

const counted = (count: number) => count.toLocaleString("de-DE");

/** How many entries are chosen and what can be done with them. */
export function ChosenBar({
  chosen: { entries, isLoading, note, clear },
  onAll,
  onChange,
}: {
  chosen: Chosen;
  onAll: () => void;
  /** Sets the value of a field in all of them. */
  onChange: (field: EntryField, texts: string[]) => Promise<void>;
}) {
  const [isChanging, setChanging] = useState(false);
  const { size } = entries;
  const { remove } = useSource();
  return (
    <div
      data-chosen
      role="group"
      aria-label="Auswahl"
      className="border-control bg-surface rounded-box z-4 mt-2 flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border p-1.5 pl-3 max-md:sticky max-md:bottom-[calc(var(--phone-bar,3.5rem)+env(safe-area-inset-bottom)+0.25rem)] max-md:shadow-lg"
    >
      <p role="status" className="min-w-0 flex-1 basis-32 text-sm">
        <span className="font-semibold">
          {isLoading ? "Auswahl wird geladen …" : `${counted(size)} ausgewählt`}
        </span>
        <span className="sr-only">
          . Die Eingabetaste am Zeichen eines Eintrags führt zu „Ändern“.
        </span>
        {note && <span className="text-muted block">{note}</span>}
      </p>
      <Button
        icon="edit"
        disabled={isLoading || size === 0}
        onClick={() => setChanging(true)}
      >
        Ändern
      </Button>
      <Button look="quiet" onClick={onAll}>
        Alle auswählen
      </Button>
      {remove && (
        <Button
          look="danger"
          icon="trash"
          disabled={isLoading || size === 0}
          onClick={() => remove([...entries.values()])}
        >
          Löschen
        </Button>
      )}
      <Button
        look="quiet"
        icon="close"
        label="Auswahl aufheben"
        onClick={clear}
      />
      {isChanging && (
        <ChangeSheet
          count={size}
          onClose={() => setChanging(false)}
          onChange={onChange}
        />
      )}
    </div>
  );
}

function ChangeSheet({
  count,
  onClose,
  onChange,
}: {
  count: number;
  onClose: () => void;
  onChange: (field: EntryField, texts: string[]) => Promise<void>;
}) {
  const { fields, people } = useSource();
  const [fieldId, setFieldId] = useState("");
  const [texts, setTexts] = useState<string[]>([]);
  const offered = fields.filter(isEditable);
  const field = offered.find(({ id }) => id === fieldId);
  const what = count === 1 ? "einem Eintrag" : `${counted(count)} Einträgen`;
  return (
    <FormSheet
      title={`In ${what} ändern`}
      submit={field ? (texts.length > 0 ? "Wert setzen" : "Feld leeren") : null}
      error={undefined}
      onClose={onClose}
      onSend={async () => {
        await onChange(field!, texts);
        onClose();
      }}
    >
      <Select
        label="Feld"
        value={fieldId}
        data-autofocus
        empty="Feld wählen"
        options={offered.map(({ id, name }) => ({ id, name }))}
        onChange={({ target }) => {
          setFieldId(target.value);
          setTexts([]);
        }}
      />
      {field && (
        <>
          <ValueInput
            key={field.id}
            field={field}
            texts={texts}
            people={people}
            onChange={setTexts}
          />
          <p className="text-muted">
            {texts.length > 0
              ? `Der Wert ersetzt, was in ${what} steht.`
              : `Ohne Wert wird das Feld in ${what} geleert.`}
          </p>
        </>
      )}
    </FormSheet>
  );
}
