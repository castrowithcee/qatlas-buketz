"use client";

import { useActionState } from "react";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { useDraft } from "@/app/_ui/draft";
import { Notice } from "@/app/_ui/form";
import { valueOptions, type ValueChoice } from "@/app/_ui/value-options";
import type { MappingKind } from "@/lib/import/rules";
import type { PeopleScope } from "@/lib/people/rules";
import { mappingAction } from "../actions";
import { LEFT_OUT } from "../form-values";
import { KIND_LABELS } from "../messages";

export type MappingRow = {
  /** Value of the source as keyField gives it. */
  key: string;
  kind: MappingKind;
  field: string | null;
  source: string;
  choice: string;
  suggested: boolean;
  options: ValueChoice[];
  /** From whom a person is chosen. The options are then only the one that is chosen. */
  people?: PeopleScope;
};

const noteOf = ({ choice, suggested, options, people }: MappingRow) => {
  if (options.length === 0 && !people)
    return "Nicht abbildbar: Es gibt keine Auswahl.";
  if (choice === "") return "Offen";
  if (choice === LEFT_OUT) return "Wird nicht übernommen";
  return suggested ? "Vorschlag" : "Zugeordnet";
};

export function MappingForm({
  workspaceId,
  projectId,
  importId,
  version,
  rows,
  page,
  pages,
}: {
  workspaceId: string;
  projectId: string;
  importId: string;
  version: number;
  rows: MappingRow[];
  page: number;
  pages: number;
}) {
  const [state, action, pending] = useActionState(mappingAction, null);
  const { shown, form } = useDraft(
    { version, rows },
    {
      answer: state,
      unsaved: state?.entered
        ? {
            version,
            rows: rows.map((row, n) => ({
              ...row,
              choice: state.entered![`target.${n}`] ?? row.choice,
            })),
          }
        : null,
      fields: (next) =>
        Object.fromEntries(
          next.rows.map((row, n) => [`target.${n}`, [row.choice]]),
        ),
    },
  );
  const send = (intent: string, label: string, primary = false) => (
    <Button
      type="submit"
      name="intent"
      value={intent}
      look={primary ? "primary" : "secondary"}
      disabled={pending}
      className="text-sm"
    >
      {label}
    </Button>
  );

  return (
    <form {...form} action={action} className="flex flex-col gap-3">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="importId" value={importId} />
      <input type="hidden" name="version" value={shown.version} />
      {shown.rows.map((row, n) => (
        <div key={row.key} className="flex min-w-0 flex-col gap-1">
          {row.kind !== shown.rows[n - 1]?.kind && (
            <h4 className="pt-2 text-sm font-semibold">
              {KIND_LABELS[row.kind]}
            </h4>
          )}
          <input type="hidden" name={`key.${n}`} value={row.key} />
          <input type="hidden" name={`initial.${n}`} value={row.choice} />
          <Select
            label={row.field ? `${row.field}: ${row.source}` : row.source}
            name={`target.${n}`}
            defaultValue={row.choice}
            aria-describedby={`note-${n}`}
            options={[
              ...(row.choice === "" ? [{ id: "", name: "Offen" }] : []),
              { id: LEFT_OUT, name: "Nicht übernehmen" },
              ...(row.people ? [] : valueOptions(row.options)),
            ]}
            people={row.people && { scope: row.people, known: row.options }}
          />
          <p id={`note-${n}`} className="text-muted text-sm">
            {noteOf(row)}
          </p>
        </div>
      ))}
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      {pages > 1 && (
        <nav aria-label="Seiten der Werte" className="flex items-center gap-2">
          {page > 1 && send(`page:${page - 1}`, "Speichern und zurück")}
          <span className="text-muted text-sm">
            Seite {page} von {pages}
          </span>
          {page < pages && send(`page:${page + 1}`, "Speichern und weiter")}
        </nav>
      )}
      {rows.length > 0 && send("save", "Zuordnung speichern")}
      {send("preview", "Vorschau anfordern", true)}
    </form>
  );
}
