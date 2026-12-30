"use client";

import { useId, useState } from "react";
import {
  TEMPLATE_DESCRIPTION_MAX_LENGTH,
  TEMPLATE_NAME_MAX_LENGTH,
  type TemplateKind,
} from "@/lib/templates/rules";
import { NO_ANSWER } from "../button-run";
import { Field, TextArea } from "../form";
import { FormSheet } from "../form-sheet";
import { saveTemplateAction } from "./actions";
import {
  ENTRIES_HINT,
  PART_WORDS,
  savedWithoutText,
  TEMPLATE_WORDS,
} from "./words";

/** Saves something as a template and says first who will see it. */
export function SaveTemplateSheet({
  workspaceId,
  kind,
  id,
  title,
  hasSubpages = false,
  isPersonal,
  onClose,
  onSaved,
}: {
  workspaceId: string;
  kind: TemplateKind;
  id: string;
  title: string;
  hasSubpages?: boolean;
  /** Whether the original lies in a personal area. */
  isPersonal: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [error, setError] = useState<string>();
  const hintId = useId();
  const { original, parts, without } = TEMPLATE_WORDS[kind];
  const everyone = "alle Mitglieder des Workspace außer Gästen";

  async function send(form: FormData) {
    setError(undefined);
    const answer = await saveTemplateAction({
      workspaceId,
      kind,
      id,
      name: String(form.get("name")),
      description: String(form.get("description")),
      withSubpages: form.get("subpages") !== null,
      leavesOut: parts.filter((part) => !form.has(part)),
      withEntries: form.get("entries") !== null,
    }).catch(() => ({ status: "refused" as const, message: NO_ANSWER }));
    if (answer.status === "refused") return setError(answer.message);
    const said = `„${answer.name}“ steht jetzt bei den Vorlagen.`;
    const missing = savedWithoutText(answer.hidden, answer.omitted);
    onSaved(missing ? `${said} ${missing}` : said);
  }

  return (
    <FormSheet
      title="Als Vorlage speichern"
      submit="Speichern"
      error={error}
      onClose={onClose}
      onSend={send}
    >
      <p className="wrap-anywhere">
        {isPersonal
          ? `${original} liegt in deinem persönlichen Bereich. ${
              kind === "base"
                ? `Die Vorlage sehen ${everyone}.`
                : `Mit der Vorlage sehen ${everyone} den Inhalt samt Bildern und Dateien.`
            }`
          : kind === "base"
            ? `Die Vorlage sehen ${everyone}.`
            : `Die Vorlage samt Bildern und Dateien sehen ${everyone}.`}{" "}
        {without}
      </p>
      <Field
        label="Name"
        name="name"
        data-autofocus
        autoFocus
        autoComplete="off"
        required
        defaultValue={title.slice(0, TEMPLATE_NAME_MAX_LENGTH)}
        maxLength={TEMPLATE_NAME_MAX_LENGTH}
      />
      <TextArea
        label="Kurze Beschreibung (freiwillig)"
        name="description"
        rows={2}
        maxLength={TEMPLATE_DESCRIPTION_MAX_LENGTH}
      />
      {kind === "base" && (
        <div className="flex flex-col">
          <label className="min-h-target flex items-center gap-2">
            <input type="checkbox" name="entries" aria-describedby={hintId} />
            Einträge als Beispiele mitnehmen
          </label>
          <p id={hintId} className="text-muted text-sm">
            {ENTRIES_HINT}
          </p>
        </div>
      )}
      {hasSubpages && (
        <label className="min-h-target flex items-center gap-2">
          <input type="checkbox" name="subpages" defaultChecked />
          Mit Unterseiten
        </label>
      )}
      {parts.length > 0 && (
        <fieldset className="flex flex-col">
          <legend className="font-semibold">Was mitkommt</legend>
          {parts.map((part) => (
            <label key={part} className="min-h-target flex items-center gap-2">
              <input type="checkbox" name={part} defaultChecked />
              {PART_WORDS[part]}
            </label>
          ))}
        </fieldset>
      )}
    </FormSheet>
  );
}
