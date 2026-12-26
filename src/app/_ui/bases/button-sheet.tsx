"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  findEntriesAction,
  loadButtonsAction,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/part-actions";
import type { BaseButton } from "@/lib/bases";
import { MAX_BUTTON_LABEL } from "@/lib/pages/format/types";
import { TextInput } from "../app-editor/inputs";
import { Button } from "../button";
import { NO_RULE } from "../button-run";
import { Select } from "../choice";
import { LinkField } from "../entry-form/link-field";
import { Notice } from "../form";
import { Sheet } from "../sheet";

export type NamedButton = { fieldId: string; entryId: string; label: string };
type Entry = { id: string; name: string };

const namesOf = (buttons: BaseButton[]) => [
  ...new Map(
    buttons.map(({ tableId: id, tableName: name }) => [id, { id, name }]),
  ).values(),
];

/** Sets up a button for one place on a page: which rule it starts, and for which entry. */
export function ButtonSheet({
  base,
  button,
  children,
  onClose,
  onDone,
}: {
  base: { id: string; name: string };
  /** The one that stands there. Without it a new one. */
  button?: NamedButton & { entryName: string | null };
  /** Above the settings. */
  children?: ReactNode;
  onClose: () => void;
  onDone: (button: NamedButton) => void;
}) {
  /** Null: they could not be loaded. */
  const [buttons, setButtons] = useState<BaseButton[] | null>();
  const [fieldId, setFieldId] = useState(button?.fieldId ?? "");
  const [entry, setEntry] = useState<Entry | null>(
    button?.entryName !== undefined && button
      ? { id: button.entryId, name: button.entryName ?? "Ohne Namen" }
      : null,
  );
  const [label, setLabel] = useState(button?.label ?? "");
  useEffect(() => {
    let isStale = false;
    const answer = (found: BaseButton[] | null) => {
      if (isStale) return;
      setButtons(found);
      const first = found?.find(({ usable }) => usable) ?? found?.[0];
      if (first) {
        setFieldId((now) => now || first.fieldId);
        setLabel((now) => now || first.label);
      }
    };
    loadButtonsAction(base.id).then(answer, () => answer(null));
    return () => void (isStale = true);
  }, [base.id]);
  const box = useRef<HTMLDivElement>(null);
  const isLoaded = Boolean(buttons?.length);
  useEffect(() => {
    if (isLoaded) box.current!.querySelector("select")?.focus();
  }, [isLoaded]);

  const chosen = buttons?.find((one) => one.fieldId === fieldId);
  const tables = namesOf(buttons ?? []);
  const rules = (buttons ?? []).filter(
    ({ tableId }) => tableId === chosen?.tableId,
  );
  function choose(next: BaseButton | undefined) {
    if (!next) return;
    // A label of its own stays.
    if (label === (chosen?.label ?? "")) setLabel(next.label);
    if (next.tableId !== chosen?.tableId) setEntry(null);
    setFieldId(next.fieldId);
  }
  const isWhole = chosen && entry && label.trim() !== "";
  return (
    <Sheet
      title={button ? "Knopf einstellen" : "Knopf einfügen"}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button
            look="primary"
            disabled={!isWhole}
            onClick={() =>
              isWhole &&
              onDone({ fieldId, entryId: entry.id, label: label.trim() })
            }
          >
            {button ? "Übernehmen" : "Einfügen"}
          </Button>
        </>
      }
    >
      {children}
      {buttons === undefined && (
        <p role="status" className="text-muted text-sm">
          Regeln werden geladen.
        </p>
      )}
      {buttons === null && (
        <Notice tone="error">
          Die Regeln konnten nicht geladen werden, oder du siehst diese Base
          nicht mehr.
        </Notice>
      )}
      {buttons?.length === 0 && (
        <Notice>
          {`In „${base.name}“ gibt es noch keine Regel mit Knopf. Wer die Base verwaltet, legt dort ein Feld vom Typ Knopf und eine Regel dafür an.`}
        </Notice>
      )}
      {isLoaded && (
        <div ref={box} className="flex min-w-0 flex-col gap-4">
          {(tables.length > 1 || !chosen) && (
            <Select
              label="Tabelle"
              empty={chosen ? undefined : "Tabelle wählen"}
              options={tables}
              value={chosen?.tableId ?? ""}
              onChange={({ target }) =>
                choose(buttons!.find(({ tableId }) => tableId === target.value))
              }
            />
          )}
          {chosen && (
            <>
              <Select
                label="Löst diese Regel aus"
                options={rules.map((one) => ({
                  id: one.fieldId,
                  name: one.label,
                }))}
                value={fieldId}
                onChange={({ target }) =>
                  choose(rules.find((one) => one.fieldId === target.value))
                }
              />
              {!chosen.usable && <Notice>{NO_RULE}</Notice>}
              <LinkField
                key={chosen.tableId}
                label={`Eintrag in „${chosen.tableName}“, auf den der Knopf wirkt`}
                name="Eintrag"
                multiple={false}
                chosen={entry ? [entry] : []}
                find={async (q) => {
                  const found = await findEntriesAction(
                    base.id,
                    chosen.tableId,
                    q,
                  );
                  return found && { data: found.hits, more: found.more };
                }}
                onChange={([next]) => setEntry(next ?? null)}
              />
              <TextInput
                label="Beschriftung"
                maxLength={MAX_BUTTON_LABEL}
                emptyNote="Ohne Beschriftung geht es nicht."
                value={label}
                onChange={setLabel}
              />
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}
