"use client";

import { Fragment, useActionState } from "react";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { LIMIT_BOUNDS } from "@/lib/rate-limit/values";
import { changeApiLimitsAction } from "./actions";
import { API_LIMIT_FIELDS, type ApiLimitTexts } from "./api-limits";

export function ApiLimitsForm(props: {
  values: ApiLimitTexts;
  version: string | null;
}) {
  const [state, action, pending] = useActionState(changeApiLimitsAction, null);
  const { shown, form } = useDraft(props, {
    answer: state,
    unsaved: state?.entered,
    fields: ({ values }) =>
      Object.fromEntries(
        API_LIMIT_FIELDS.map(([name]) => [name, [values[name]]]),
      ),
  });
  return (
    <form {...form} action={action} className="flex flex-col gap-3">
      <input type="hidden" name="version" value={shown.version ?? ""} />
      <p id="api-limits-hint" className="text-muted text-sm">
        Die Grenzen halten einen Agenten davon ab, die anderen auszubremsen.
        Alle Tokens eines Kontos zusammen bekommen das Dreifache. Eine Grenze
        füllt sich laufend wieder auf, eine neue gilt nach wenigen Sekunden.
      </p>
      {API_LIMIT_FIELDS.map(([name, label]) => {
        const invalid = state?.invalid?.includes(name);
        const hint =
          name === "concurrent" ? "api-limits-connections" : undefined;
        return (
          <Fragment key={name}>
            <Field
              label={label}
              name={name}
              type="number"
              {...LIMIT_BOUNDS[name]}
              required
              defaultValue={shown.values[name]}
              aria-invalid={invalid || undefined}
              aria-describedby={[
                invalid && "api-limits-error",
                hint,
                "api-limits-hint",
              ]
                .filter(Boolean)
                .join(" ")}
            />
            {hint && (
              <p id={hint} className="text-muted text-sm">
                Höhere Werte werden nur mit mehr Datenbankverbindungen
                schneller. Sie stellt der Betreiber mit QONE_API_DB_CONNECTIONS
                ein.
              </p>
            )}
          </Fragment>
        );
      })}
      {state && (
        <div id="api-limits-error">
          <Notice tone={state.tone}>{state.message}</Notice>
        </div>
      )}
      <SubmitButton busy={pending}>Speichern</SubmitButton>
    </form>
  );
}
