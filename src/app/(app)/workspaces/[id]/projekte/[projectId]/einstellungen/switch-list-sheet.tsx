"use client";

import { useEffect, useState } from "react";
import { NO_ANSWER } from "@/app/_ui/button-run";
import { Select } from "@/app/_ui/choice";
import { FormSheet } from "@/app/_ui/form-sheet";
import type { Option } from "@/app/_ui/option";
import { Status, statusMark } from "@/app/_ui/status";
import type { CatalogEntry } from "@/lib/catalogs";
import type { ListEntry, SwitchPreview } from "@/lib/catalogs/lists";
import { statusTargets, type ListedCatalog } from "@/lib/catalogs/rules";
import {
  previewListAction,
  switchListAction,
  type PreviewAnswer,
} from "./list-actions";

const WORDS = {
  statuses: {
    title: "Statusliste wechseln",
    none: "Keine Aufgabe hat einen Status aus der bisherigen Liste.",
  },
  "task-types": {
    title: "Typenliste wechseln",
    none: "Keine Aufgabe hat einen Typ.",
  },
} satisfies Record<ListedCatalog, object>;

const tasksText = (tasks: number) =>
  tasks === 1 ? "1 Aufgabe" : `${tasks} Aufgaben`;

/** As a label for a status, otherwise only the name. `beside`: the entries of its list. */
function EntryLook({
  entry: { id, name, category, color },
  beside,
}: {
  entry: ListEntry;
  beside: readonly (ListEntry & { active?: boolean })[];
}) {
  if (!category) return <span className="wrap-anywhere">{name}</span>;
  return (
    <Status
      {...{ name, category, color }}
      mark={statusMark(beside, id, category)}
    />
  );
}

/** Shows what becomes of the tasks with another list and lets it be changed. Nothing happens before it is accepted. */
export function SwitchListSheet({
  projectId,
  catalog,
  listId,
  entries,
  onClose,
}: {
  projectId: string;
  catalog: ListedCatalog;
  /** The list to change to. */
  listId: string;
  /** Of the list that applies so far. */
  entries: CatalogEntry[];
  onClose: () => void;
}) {
  const words = WORDS[catalog];
  const [preview, setPreview] = useState<SwitchPreview>();
  const [error, setError] = useState<string>();
  /** What was chosen otherwise than proposed; "" is no type. Stays when the preview is another one. */
  const [chosen, setChosen] = useState<Record<string, string>>({});

  useEffect(() => {
    let isOpen = true;
    void previewListAction(projectId, catalog, listId)
      .catch((): PreviewAnswer => ({ message: NO_ANSWER }))
      .then((answer) => {
        if (!isOpen) return;
        if ("preview" in answer) setPreview(answer.preview);
        else setError(answer.message);
      });
    return () => {
      isOpen = false;
    };
  }, [projectId, catalog, listId]);

  const rows = (preview?.used ?? []).map((entry) => {
    const targets = statusTargets(preview!.list.entries, entry.category);
    const own = chosen[entry.id];
    const isPossible = own === "" || targets.some(({ id }) => id === own);
    return { entry, targets, to: isPossible ? own : (entry.becomes ?? "") };
  });

  async function send() {
    if (!preview) return;
    setError(undefined);
    const answer = await switchListAction({
      ...{ projectId, catalog, listId, version: preview.version },
      mapping: Object.fromEntries(
        rows.map(({ entry, to }) => [entry.id, to || null]),
      ),
    }).catch((): { message: string; preview?: SwitchPreview } => ({
      message: NO_ANSWER,
    }));
    if (!answer) return onClose();
    setError(answer.message);
    if (answer.preview) setPreview(answer.preview);
  }

  return (
    <FormSheet
      title={words.title}
      submit="Übernehmen"
      ready={preview !== undefined}
      error={error}
      onClose={onClose}
      onSend={send}
    >
      <div aria-live="polite" className="flex flex-col gap-2 wrap-anywhere">
        {!preview && !error && <p>Wird geladen…</p>}
        {preview && (
          <p>
            {rows.length === 0
              ? `${words.none} Es gilt dann „${preview.list.name}“.`
              : `Es gilt dann „${preview.list.name}“. Prüfe, was aus den Aufgaben wird. Die im Papierkorb zählen mit.`}
          </p>
        )}
      </div>
      {rows.length > 0 && (
        <ul className="flex flex-col gap-4">
          {rows.map(({ entry, targets, to }) => (
            <li key={entry.id} className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <EntryLook entry={entry} beside={entries} />
                <span className="text-muted">{tasksText(entry.tasks)}</span>
              </div>
              <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2">
                <span aria-hidden="true" className="text-muted">
                  wird zu
                </span>
                <Select
                  label={`„${entry.name}“ wird zu`}
                  hideLabel
                  value={to}
                  empty={catalog === "task-types" ? "Kein Typ" : undefined}
                  options={targets.map((target): Option => ({
                    ...{ id: target.id, name: target.name },
                    look: (
                      <EntryLook
                        entry={target}
                        beside={preview!.list.entries}
                      />
                    ),
                  }))}
                  onChange={({ target: { value } }) =>
                    setChosen((all) => ({ ...all, [entry.id]: value }))
                  }
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </FormSheet>
  );
}
