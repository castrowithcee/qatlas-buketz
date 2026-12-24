"use client";

import type { BaseEntry } from "@/lib/bases";
import { saveEntryValueAction } from "../../../entry-actions";
import { entryName } from "./entry-text";
import { FilesSheet } from "./files-sheet";
import { useSource } from "./source";

export const NO_ANSWER =
  "Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.";

/** The window of the files that a field of type file holds. */
export function FieldFiles({
  entry: opened,
  fieldId,
  onClose,
}: {
  entry: BaseEntry;
  fieldId: string;
  onClose: () => void;
}) {
  const { place, fields, people, canEdit, find, put, reload, maxBytes } =
    useSource();
  const field = fields.find(({ id }) => id === fieldId);
  if (!field) return null;
  const entry = find(opened.id) ?? opened;
  const { workspaceId, baseId, tableId, accountId } = place;

  async function change(ids: string[], seen: string[]) {
    const form = new FormData();
    for (const [name, text] of Object.entries({
      ...place,
      entryId: entry.id,
      fieldId,
      value: JSON.stringify({ [fieldId]: ids }),
      base: JSON.stringify({ [fieldId]: seen }),
    })) {
      form.set(name, text);
    }
    const answer = await saveEntryValueAction(null, form).catch(() => null);
    if (!answer) return NO_ANSWER;
    if (answer.entry) put(answer.entry);
    if (answer.status !== "refused") return null;
    reload();
    return answer.current
      ? "Die Dateien wurden inzwischen geändert. Prüfe die Liste und versuche es erneut."
      : answer.message;
  }

  return (
    <FilesSheet
      subject={`${field.name} von „${entryName(entry, fields, people)}“`}
      held={entry.files?.[fieldId]}
      workspaceId={workspaceId}
      canEdit={canEdit}
      uploadUrl={`/api/v1/bases/${baseId}/tables/${tableId}/entries/${entry.id}/files?field=${fieldId}`}
      uploadScope={`${accountId}:${baseId}:${entry.id}:${fieldId}`}
      maxBytes={maxBytes}
      change={change}
      onUploaded={reload}
      onClose={onClose}
    />
  );
}
