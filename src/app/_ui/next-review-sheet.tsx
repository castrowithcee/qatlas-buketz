"use client";

import { Button } from "./button";
import { DateField } from "./date-field";
import { FormSheet } from "./form-sheet";

/** The first day that lies ahead for this device; the server judges it for the responsible person. */
function tomorrow() {
  const day = new Date();
  day.setDate(day.getDate() + 1);
  return new Intl.DateTimeFormat("en-CA").format(day);
}

/** Asks for the day on which a page is to be checked again. */
export function NextReviewSheet({
  title,
  allowNever = false,
  error,
  onSend,
  onClose,
}: {
  title: string;
  /** Offers to end it instead. */
  allowNever?: boolean;
  error: string | undefined;
  onSend: (dueOn: string | null) => Promise<void>;
  onClose: () => void;
}) {
  return (
    <FormSheet
      title={title}
      submit="Übernehmen"
      error={error}
      onSend={(form) => onSend(String(form.get("dueOn")))}
      onClose={onClose}
    >
      <DateField
        label="Erneut prüfen am"
        name="dueOn"
        min={tomorrow()}
        required
      />
      {allowNever && (
        <Button className="self-start" onClick={() => void onSend(null)}>
          Nie mehr prüfen
        </Button>
      )}
    </FormSheet>
  );
}
