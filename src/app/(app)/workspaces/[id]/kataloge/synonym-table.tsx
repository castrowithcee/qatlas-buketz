"use client";

import { useState } from "react";
import type { Synonym } from "@/lib/search/synonyms";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { EntryTable, type Outcome } from "@/app/_ui/entry-table";
import { TextArea } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import {
  changeSynonymAction,
  createSynonymAction,
  deleteSynonymAction,
} from "./actions";

const LABEL = "Begriffe (je Zeile einer, mindestens zwei)";

const rowOf = (synonym: Synonym) => ({
  ...synonym,
  name: synonym.terms.join(", "),
});
type Row = ReturnType<typeof rowOf>;

export function SynonymTable({
  workspaceId,
  synonyms,
  canManage,
  adding,
  onCloseAdding,
}: {
  workspaceId: string;
  synonyms: Synonym[];
  canManage: boolean;
  adding: boolean;
  onCloseAdding: () => void;
}) {
  // As they were when opened or asked, so that the version is the one that was seen.
  const [edited, setEdited] = useState<Row>();
  const [deleted, setDeleted] = useState<{
    row: Row;
    done: (outcome: Outcome) => void;
  }>();
  const rows = synonyms.map(rowOf);

  return (
    <>
      <EntryTable<Row>
        label="Synonyme"
        nameTitle="Begriffe"
        rows={rows}
        {...(canManage && {
          open: setEdited,
          actions: (row) => [
            {
              id: "edit",
              label: "Bearbeiten",
              icon: "edit",
              run: () => setEdited(row),
            },
            {
              id: "delete",
              label: "Löschen",
              icon: "trash",
              danger: true,
              separated: true,
              // Settles once the sheet is answered, so that a refusal shows at the row.
              run: () =>
                new Promise<Awaited<Outcome>>((resolve) =>
                  setDeleted({ row, done: (outcome) => resolve(outcome) }),
                ),
            },
          ],
        })}
      />
      {(adding || edited) && (
        <TermsSheet
          key={edited?.id ?? "new"}
          workspaceId={workspaceId}
          opened={edited}
          current={rows.find((row) => row.id === edited?.id)}
          onClose={() => {
            setEdited(undefined);
            onCloseAdding();
          }}
        />
      )}
      {deleted && (
        <ConfirmSheet
          title="Synonyme löschen"
          confirm="Endgültig löschen"
          onClose={() => {
            deleted.done(Promise.resolve());
            setDeleted(undefined);
          }}
          onConfirm={() => {
            const form = new FormData();
            form.set("workspaceId", workspaceId);
            form.set("synonymId", deleted.row.id);
            form.set("version", String(deleted.row.version));
            deleted.done(deleteSynonymAction(form));
            setDeleted(undefined);
          }}
        >
          „{deleted.row.name}“ wird endgültig gelöscht.
        </ConfirmSheet>
      )}
    </>
  );
}

/** A new entry, or with `opened` the change of one. */
function TermsSheet({
  workspaceId,
  opened,
  current,
  onClose,
}: {
  workspaceId: string;
  opened: Row | undefined;
  /** The same entry as the page shows it now. */
  current: Row | undefined;
  onClose: () => void;
}) {
  const [version, setVersion] = useState(opened?.version);
  const [error, setError] = useState<string>();

  async function send(form: FormData) {
    form.set("workspaceId", workspaceId);
    if (opened) {
      form.set("synonymId", opened.id);
      form.set("version", String(version));
    }
    setError(undefined);
    try {
      const refusal = await (opened
        ? changeSynonymAction(form)
        : createSynonymAction(form));
      if (!refusal) return onClose();
      setError(refusal.message);
      // Sent again after the current state was shown, the entered terms replace it.
      if (refusal.version !== undefined) setVersion(refusal.version);
    } catch {
      setError("Speichern fehlgeschlagen.");
    }
  }

  return (
    <FormSheet
      title={opened ? "Synonyme bearbeiten" : "Neue Synonyme"}
      submit={opened ? "Speichern" : "Anlegen"}
      error={error}
      onSend={send}
      onClose={onClose}
    >
      {opened && current && current.version !== opened.version && (
        <p className="wrap-anywhere">Aktueller Stand: {current.name}</p>
      )}
      <TextArea
        label={LABEL}
        name="terms"
        defaultValue={opened?.terms.join("\n")}
        autoComplete="off"
        required
        data-autofocus
      />
    </FormSheet>
  );
}
