"use client";

import { useState, type ReactNode } from "react";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { Field, Notice, TextArea } from "@/app/_ui/form";
import { Sheet } from "@/app/_ui/sheet";
import { useLazyComponent } from "@/app/_ui/use-lazy-component";
import { BASE_DESCRIPTION_MAX_LENGTH } from "@/lib/bases/rules";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import {
  saveFormulaFieldAction,
  type FormulaFieldInput,
} from "../../../../field-actions";
import type { Place, ShownField } from "./types";

const loadHost = () => import("./formula-host").then((m) => m.FormulaHost);

export type FieldText = { name: string; description: string };

/**
 * The window of a formula field, new or existing: name, description and the editor. Its buttons are
 * those of the editor.
 */
export function FormulaSheet({
  place,
  field,
  after,
  text,
  onText,
  typeSelect,
  focusDescription = false,
  onClose,
  onSaved,
}: {
  place: Place;
  /** Missing for a new one, which `after` places. */
  field?: ShownField;
  after?: string;
  text: FieldText;
  onText: (text: FieldText) => void;
  typeSelect?: ReactNode;
  focusDescription?: boolean;
  onClose: () => void;
  onSaved: (fieldId: string) => void;
}) {
  // What the person saw when they opened it.
  const [opened] = useState(field);
  const [version, setVersion] = useState(field?.version);
  const [hasChanges, setChanges] = useState(false);
  const [isAsking, setAsking] = useState(false);
  const { Component: Host, hasFailed } = useLazyComponent(true, loadHost);
  const start = opened ?? { name: "", description: "" };
  const isUnsaved =
    hasChanges ||
    text.name !== start.name ||
    text.description !== start.description;
  return (
    <>
      <Sheet
        title={opened ? `Feld ${opened.name}` : "Formelfeld anlegen"}
        wide="extra"
        footer={null}
        onClose={() => (isUnsaved ? setAsking(true) : onClose())}
      >
        <div className="flex flex-col gap-3 text-sm">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
            <Field
              label="Name"
              value={text.name}
              onChange={(event) =>
                onText({ ...text, name: event.target.value })
              }
              autoComplete="off"
              required
              maxLength={ENTRY_NAME_MAX_LENGTH}
              data-autofocus={opened ? undefined : ""}
            />
            {typeSelect ?? (
              <p className="flex flex-col gap-1">
                Typ
                <span className="text-muted flex flex-1 items-center pe-2">
                  Formel
                </span>
              </p>
            )}
          </div>
          {opened && (
            <p className="text-muted">
              Eine Formel lässt sich nicht umwandeln, weil sie ihre Werte
              berechnet. Was sie ergibt, änderst du in der Formel.
            </p>
          )}
          <TextArea
            label="Beschreibung"
            rows={2}
            value={text.description}
            onChange={(event) =>
              onText({ ...text, description: event.target.value })
            }
            data-autofocus={focusDescription ? "" : undefined}
            maxLength={BASE_DESCRIPTION_MAX_LENGTH}
          />
        </div>
        {hasFailed && (
          <Notice tone="error">
            Der Editor wurde nicht geladen. Lade die Seite neu.
          </Notice>
        )}
        {Host && (
          <Host
            place={place}
            stored={opened?.formula ?? null}
            fieldId={opened?.id ?? null}
            format={opened?.format ?? null}
            applyLabel={opened ? "Übernehmen" : "Anlegen"}
            onCancel={onClose}
            onUnsavedChange={setChanges}
            onApply={async ({ stored, format }) => {
              if (text.name.trim() === "") {
                return { message: "Gib dem Feld einen Namen." };
              }
              const input: FormulaFieldInput = opened
                ? { field: { id: opened.id, version: version! } }
                : { after, stored, format };
              if (text.name !== start.name) input.name = text.name;
              if (text.description !== start.description) {
                input.description = text.description;
              }
              if (opened) {
                if (stored !== opened.formula) input.stored = stored;
                if (JSON.stringify(format) !== JSON.stringify(opened.format)) {
                  input.format = format;
                }
                if (Object.keys(input).length === 1) return onClose();
              }
              const state = await saveFormulaFieldAction(place, input);
              if (state.status === "saved") return onSaved(state.fieldId);
              // The next send is based on what is stored now.
              if (state.version) setVersion(state.version);
              return state.refusal;
            }}
          />
        )}
      </Sheet>
      {isAsking && (
        <ConfirmSheet
          title="Änderungen verwerfen?"
          confirm="Verwerfen"
          onClose={() => setAsking(false)}
          onConfirm={onClose}
        >
          Deine Änderungen an diesem Feld sind noch nicht übernommen.
        </ConfirmSheet>
      )}
    </>
  );
}
