"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  loadFormSetupAction,
  savePageFormAction,
  type FormSetupAnswer,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/part-actions";
import { Button } from "../button";
import { firstFields } from "../entry-form/form-defaults";
import { FormSetupFields, type FormSetup } from "../entry-form/form-setup";
import { Notice } from "../form";
import { Sheet } from "../sheet";

const NO_ANSWER = "Keine Antwort. Prüfe die Verbindung und versuche es erneut.";

/** A new one asks for the first fields of the first table that has some. */
function begin({ tables, stored }: FormSetupAnswer): FormSetup | null {
  if (stored) return { ...stored.settings, tableId: stored.tableId };
  for (const table of tables) {
    const fields = firstFields(table);
    if (fields.length > 0) {
      return { tableId: table.id, title: "Neuer Eintrag", fields };
    }
  }
  return null;
}

/** Sets up a form for one place on a page, a new one or the one that stands there. */
export function PageFormSheet({
  pageId,
  base,
  formId,
  children,
  onClose,
  onDone,
}: {
  pageId: string;
  base: { id: string; name: string };
  /** Without it a new one. */
  formId?: string;
  /** Above the settings. */
  children?: ReactNode;
  onClose: () => void;
  /** With the form that the block has to name from now on. */
  onDone: (formId: string) => void;
}) {
  /** Null: it could not be loaded. */
  const [setup, setSetup] = useState<FormSetupAnswer | null>();
  const [form, setForm] = useState<FormSetup | null>(null);
  const [error, setError] = useState<string>();
  const [isBusy, setBusy] = useState(false);
  const id = useId();
  useEffect(() => {
    let isStale = false;
    const answer = (found: FormSetupAnswer | null) => {
      if (isStale) return;
      setSetup(found);
      setForm(found && begin(found));
    };
    loadFormSetupAction(pageId, base.id, formId).then(answer, () =>
      answer(null),
    );
    return () => void (isStale = true);
  }, [pageId, base.id, formId]);
  const box = useRef<HTMLDivElement>(null);
  const isReady = form !== null;
  // The search that led here took the focus with it.
  useEffect(() => {
    if (isReady) box.current!.querySelector("select")?.focus();
  }, [isReady]);

  async function save() {
    if (isBusy || !form) return;
    setBusy(true);
    setError(undefined);
    const { tableId, ...settings } = form;
    const stored = setup?.stored;
    const answer = await savePageFormAction({
      ...{ pageId, baseId: base.id, tableId, settings },
      // A form keeps its table, so another table makes another form.
      ...(formId &&
        stored?.tableId === tableId && {
          stored: { formId, version: stored.version },
        }),
    }).catch(() => ({ status: "refused" as const, message: NO_ANSWER }));
    setBusy(false);
    if (answer.status === "refused") setError(answer.message);
    else onDone(answer.formId);
  }

  return (
    <Sheet
      title={formId ? "Formular einstellen" : "Formular einfügen"}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button
            look="primary"
            disabled={!isReady}
            aria-busy={isBusy}
            onClick={() => void save()}
          >
            {isBusy ? "Wird gespeichert" : formId ? "Speichern" : "Einfügen"}
          </Button>
        </>
      }
    >
      {children}
      <p className="text-muted text-sm">
        {`Jedes Absenden legt einen Eintrag in „${base.name}“ an. Absenden kann, wer die Base bearbeiten darf.`}
      </p>
      {setup === undefined && (
        <p role="status" className="text-muted text-sm">
          Tabellen werden geladen.
        </p>
      )}
      {setup === null && (
        <Notice tone="error">
          Die Tabellen konnten nicht geladen werden, oder du siehst diese Base
          nicht mehr.
        </Notice>
      )}
      {setup && !form && (
        <Notice>
          {setup.tables.length === 0
            ? "Diese Base hat noch keine Tabelle."
            : "Keine Tabelle dieser Base hat ein Feld, das ein Formular abfragen kann."}
        </Notice>
      )}
      {setup && form && (
        <div ref={box} className="flex min-w-0 flex-col gap-4">
          <FormSetupFields
            form={form}
            id={id}
            tables={setup.tables}
            onChange={(change) => setForm((now) => now && change(now))}
          />
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </Sheet>
  );
}
