import { useId, useState, type FormEvent } from "react";
import {
  EDIT_DAYS_BOUNDS,
  type PublicAppEditLinks,
} from "@/lib/apps/public-limits";
import { Button } from "../button";
import { Check } from "../choice";
import { Field } from "../form";
import { SHARE_DETAIL } from "../share-parts";

const { min, max } = EDIT_DAYS_BOUNDS;

/** Whether whoever sends a form without an account can change that again, and for how long. */
export function PublicEditLinks({
  editLinks: { isOn, days },
  busy,
  onChange,
}: {
  editLinks: PublicAppEditLinks;
  busy: boolean;
  onChange: (editLinks: PublicAppEditLinks) => void;
}) {
  const id = useId();
  const [hasProblem, setProblem] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = event.currentTarget.elements.namedItem("days");
    const text = (input as HTMLInputElement).value.trim();
    const next = Number(text);
    const isWrong =
      text === "" || !Number.isInteger(next) || next < min || next > max;
    setProblem(isWrong);
    if (isWrong) (input as HTMLInputElement).focus();
    else onChange({ isOn, days: next });
  }
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-2 text-sm"
    >
      <h3 id={`${id}-title`} className="font-semibold">
        Eigene Angaben ändern
      </h3>
      <Check
        checked={isOn}
        aria-describedby={`${id}-detail`}
        aria-busy={busy}
        onChange={({ target }) => onChange({ isOn: target.checked, days })}
      >
        Wer etwas absendet, kann es über einen eigenen Link noch ändern
      </Check>
      <p id={`${id}-detail`} className={SHARE_DETAIL}>
        {isOn
          ? "Der Link erscheint nur einmal, nach dem Absenden. Wer ihn hat, sieht und ändert genau die Felder des Formulars. Schaltest du das aus, gelten vorhandene Links sofort nicht mehr, bis du es wieder einschaltest."
          : "Nach dem Absenden erscheint dann ein geheimer Link. Vorhandene Links gelten gerade nicht."}
      </p>
      {isOn && (
        <form noValidate onSubmit={submit} className="flex flex-col gap-1">
          <Field
            // What is stored now, also after somebody else changed it.
            key={days}
            {...{ min, max }}
            name="days"
            label="Frist in Tagen"
            type="number"
            inputMode="numeric"
            defaultValue={days}
            aria-invalid={hasProblem || undefined}
            aria-describedby={`${hasProblem ? `${id}-problem ` : ""}${id}-hint`}
          />
          {hasProblem && (
            <p id={`${id}-problem`} role="alert" className="text-negative">
              {`Gib eine ganze Zahl von ${min} bis ${max} ein.`}
            </p>
          )}
          <p id={`${id}-hint`} className={SHARE_DETAIL}>
            Eine neue Frist gilt für neue Links.
          </p>
          <Button type="submit" aria-busy={busy} className="mt-2 self-start">
            Frist speichern
          </Button>
        </form>
      )}
    </section>
  );
}
