"use client";

import { useCallback, useMemo, useState } from "react";
import { PickMenu } from "@/app/_ui/pick-menu";
import type { BaseDiagram } from "@/lib/bases/diagram";
import { useOfferMainAction } from "../main-action";
import {
  CreateLinkSheet,
  EditLinkSheet,
} from "../tabellen/[tableId]/felder/link-sheet";
import { Relations } from "./relations";

/** The relations with the ways to add and change links, for who manages the base. */
export function RelationsEditor({
  workspaceId,
  baseId,
  diagram,
  editable,
}: {
  workspaceId: string;
  baseId: string;
  diagram: BaseDiagram;
  /** The link fields that can be edited; null when nothing can be changed here. */
  editable: string[] | null;
}) {
  const own = diagram.tables.filter((table) => table.baseName === null);
  /** The table that a new link starts at. */
  const [from, setFrom] = useState<string>();
  const [text, setText] = useState({ name: "", description: "" });
  const [edited, setEdited] = useState<string>();
  const create = () => {
    setText({ name: "", description: "" });
    setFrom(own[0]!.id);
  };
  useOfferMainAction(editable && own.length ? "Verknüpfung" : null, create);
  const fields = useMemo(() => new Set(editable), [editable]);
  const edit = useCallback((fieldId: string) => setEdited(fieldId), []);
  const relation = diagram.relations.find(({ fieldId }) => fieldId === edited);
  const owner = diagram.tables.find(({ id }) => id === relation?.tableId);
  return (
    <>
      <Relations
        workspaceId={workspaceId}
        baseId={baseId}
        diagram={diagram}
        {...(editable && {
          onEdit: edit,
          onCreate: create,
          editable: fields,
        })}
      />
      {editable && from && (
        <CreateLinkSheet
          place={{ workspaceId, baseId, tableId: from }}
          title="Verknüpfung anlegen"
          text={text}
          onText={setText}
          head={() =>
            own.length > 1 && (
              <PickMenu
                label="Von Tabelle"
                value={from}
                onChange={setFrom}
                items={own.map(({ id, name }) => ({ id, label: name }))}
              />
            )
          }
          onClose={() => setFrom(undefined)}
          onCreated={() => setFrom(undefined)}
        />
      )}
      {editable && relation && owner && (
        <EditLinkSheet
          place={{ workspaceId, baseId: owner.baseId, tableId: owner.id }}
          fieldId={relation.fieldId}
          title="Verknüpfung bearbeiten"
          removable
          onClose={() => setEdited(undefined)}
        />
      )}
    </>
  );
}
