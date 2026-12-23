"use client";

import { useActionState } from "react";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { MAX_STREAM_LIMIT } from "@/lib/sync/stream-limits";
import { changeStreamLimitsAction } from "./actions";

const FIELDS = [
  ["account", "Verbindungen je Konto"],
  ["token", "Verbindungen je API-Token"],
] as const;

export function StreamLimitsForm(props: {
  account: string;
  token: string;
  version: string | null;
}) {
  const [state, action, pending] = useActionState(
    changeStreamLimitsAction,
    null,
  );
  const { shown, form } = useDraft(props, {
    answer: state,
    unsaved: state?.entered,
    fields: (next) => ({ account: [next.account], token: [next.token] }),
  });
  return (
    <form {...form} action={action} className="flex flex-col gap-3">
      <input type="hidden" name="version" value={shown.version ?? ""} />
      <p id="stream-limits-hint" className="text-muted text-sm">
        Über eine offene Verbindung erfährt ein sichtbares Fenster oder ein
        Agent sofort von Änderungen. Ist die Grenze eines Kontos erreicht,
        bleiben weitere Fenster bedienbar, aktualisieren sich aber erst wieder,
        wenn eine Verbindung frei wird. Eine neue Grenze gilt für Verbindungen,
        die danach entstehen.
      </p>
      {FIELDS.map(([name, label]) => {
        const invalid = state?.invalid?.includes(name);
        return (
          <Field
            key={name}
            label={label}
            name={name}
            type="number"
            min={1}
            max={MAX_STREAM_LIMIT}
            required
            defaultValue={shown[name]}
            aria-invalid={invalid || undefined}
            aria-describedby={
              invalid
                ? "stream-limits-error stream-limits-hint"
                : "stream-limits-hint"
            }
          />
        );
      })}
      {state && (
        <div id="stream-limits-error">
          <Notice tone={state.tone}>{state.message}</Notice>
        </div>
      )}
      <SubmitButton busy={pending}>Speichern</SubmitButton>
    </form>
  );
}
