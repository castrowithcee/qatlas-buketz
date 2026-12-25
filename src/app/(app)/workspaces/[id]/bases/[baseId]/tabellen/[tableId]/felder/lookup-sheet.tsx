"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { Field, Notice, TextArea } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import type { LookupAggregation, LookupLink } from "@/lib/bases";
import { BASE_DESCRIPTION_MAX_LENGTH } from "@/lib/bases/rules";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import {
  createBaseFieldAction,
  loadLookupChoicesAction,
} from "../../../../field-actions";
import type { FieldText } from "./formula-sheet";
import type { Place } from "./types";

const AGGREGATIONS: Record<LookupAggregation, string> = {
  list: "Werte als Liste",
  sum: "Summe",
  average: "Durchschnitt",
  min: "Kleinster Wert",
  max: "Größter Wert",
  count: "Anzahl der Einträge",
};
const ORDER = Object.keys(AGGREGATIONS) as LookupAggregation[];

/** A new field that reads through a link. */
export function CreateLookupSheet({
  place,
  after,
  text,
  onText,
  typeSelect,
  focusName,
  onLink,
  onClose,
  onCreated,
}: {
  place: Place;
  after?: string;
  text: FieldText;
  onText: (text: FieldText) => void;
  typeSelect: ReactNode;
  focusName: boolean;
  /** Leads to the window of a link field. */
  onLink: () => void;
  onClose: () => void;
  onCreated: (fieldId: string) => void;
}) {
  const [links, setLinks] = useState<LookupLink[] | null>();
  const [linkId, setLinkId] = useState<string>();
  const [fieldId, setFieldId] = useState<string>();
  const [wanted, setWanted] = useState<LookupAggregation>("list");
  const [error, setError] = useState<{ message: string; at?: string }>();
  const { workspaceId, baseId, tableId } = place;
  useEffect(() => {
    let isOpen = true;
    void loadLookupChoicesAction({ workspaceId, baseId, tableId })
      .catch(() => null)
      .then((loaded) => {
        if (isOpen) setLinks(loaded);
      });
    return () => {
      isOpen = false;
    };
  }, [workspaceId, baseId, tableId]);

  const link = links?.find((one) => one.fieldId === linkId) ?? links?.[0];
  const read = link?.fields.find(({ id }) => id === fieldId) ?? link?.fields[0];
  const offered = ORDER.filter(
    (one) => one === "count" || read?.aggregations.includes(one),
  );
  const aggregation = offered.includes(wanted) ? wanted : offered[0]!;

  return (
    <FormSheet
      title="Feld anlegen"
      submit={link ? "Anlegen" : null}
      error={error?.at ? undefined : error?.message}
      onClose={onClose}
      onSend={async (form) => {
        setError(undefined);
        for (const [name, value] of Object.entries({
          ...place,
          type: "lookup",
          linkFieldId: link!.fieldId,
          aggregation,
          fieldId: read?.id ?? "",
          ...(after && { after }),
        })) {
          form.set(name, value);
        }
        const state = await createBaseFieldAction(null, form).catch(() => null);
        if (state?.fieldId) onCreated(state.fieldId);
        else {
          setError({
            message: state?.message ?? "Speichern fehlgeschlagen.",
            at: state?.at,
          });
        }
      }}
    >
      <Field
        label="Name"
        name="name"
        autoComplete="off"
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
        value={text.name}
        onChange={(event) => onText({ ...text, name: event.target.value })}
        data-autofocus={focusName ? "" : undefined}
        {...(error?.at === "name" && {
          "aria-invalid": true,
          "aria-describedby": "lookup-name",
        })}
      />
      {error?.at === "name" && (
        <p id="lookup-name" role="alert" className="text-negative">
          {error.message}
        </p>
      )}
      {typeSelect}
      {links === undefined && <p>Wird geladen…</p>}
      {links === null && (
        <Notice tone="error">Dafür fehlt dir die Berechtigung.</Notice>
      )}
      {links?.length === 0 && (
        <>
          <p>Leg zuerst ein Feld vom Typ Verknüpfung an.</p>
          <Button className="self-start" onClick={onLink}>
            Verknüpfung anlegen
          </Button>
        </>
      )}
      {link && (
        <>
          <Select
            label="Über die Verknüpfung"
            value={link.fieldId}
            onChange={(event) => setLinkId(event.target.value)}
            options={links!.map(({ fieldId, name }) => ({
              id: fieldId,
              name,
            }))}
          />
          {read && (
            <Select
              label="Zeigt das Feld"
              value={read.id}
              onChange={(event) => setFieldId(event.target.value)}
              options={link.fields}
            />
          )}
          <Select
            label="Auswertung"
            value={aggregation}
            onChange={(event) =>
              setWanted(event.target.value as LookupAggregation)
            }
            options={offered.map((id) => ({ id, name: AGGREGATIONS[id] }))}
          />
        </>
      )}
      <TextArea
        label="Beschreibung"
        name="description"
        rows={2}
        value={text.description}
        onChange={(event) =>
          onText({ ...text, description: event.target.value })
        }
        maxLength={BASE_DESCRIPTION_MAX_LENGTH}
      />
    </FormSheet>
  );
}
