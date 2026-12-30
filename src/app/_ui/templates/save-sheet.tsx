"use client";

import { useState } from "react";
import {
  TEMPLATE_DESCRIPTION_MAX_LENGTH,
  TEMPLATE_NAME_MAX_LENGTH,
  type TemplateKind,
} from "@/lib/templates/rules";
import { NO_ANSWER } from "../button-run";
import { Field, TextArea } from "../form";
import { FormSheet } from "../form-sheet";
import { saveTemplateAction } from "./actions";
import { TEMPLATE_WORDS } from "./words";

/** Saves a page or a board as a template and says first who will see it. */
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
  const { original } = TEMPLATE_WORDS[kind];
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
    }).catch(() => ({ status: "refused" as const, message: NO_ANSWER }));
    if (answer.status === "refused") return setError(answer.message);
    onSaved(`„${answer.name}“ steht jetzt bei den Vorlagen.`);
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
          ? `Achtung: ${kind === "page" ? "Diese Seite" : "Dieses Board"} liegt in deinem persönlichen Bereich. Mit der Vorlage sehen ${everyone} den Inhalt samt Bildern und Dateien.`
          : `Die Vorlage von ${original} sehen ${everyone} samt Bildern und Dateien.`}{" "}
        Personen, Datumsfelder und Kommentare kommen nicht mit.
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
      {hasSubpages && (
        <label className="min-h-target flex items-center gap-2">
          <input type="checkbox" name="subpages" defaultChecked />
          Mit Unterseiten
        </label>
      )}
    </FormSheet>
  );
}
