"use client";

import { useState, type ReactNode } from "react";
import { NO_ANSWER } from "@/app/_ui/button-run";
import { Select } from "@/app/_ui/choice";
import type { Refusal } from "@/app/_ui/entry-table";
import { FormSheet } from "@/app/_ui/form-sheet";
import type { Option } from "@/app/_ui/option";
import { Status, statusLook } from "@/app/_ui/status";
import { offerUndo } from "@/app/_ui/undo";
import type { CatalogEntry } from "@/lib/catalogs";
import type { EntryDeletionPreview } from "@/lib/catalogs/delete-entry";
import { deleteCatalogEntryAction, type Removal } from "./actions";

const WORDS = {
  one: {
    statuses: "1 Aufgabe hat diesen Status.",
    "task-types": "1 Aufgabe hat diesen Typ.",
  },
  more: {
    statuses: "Aufgaben haben diesen Status.",
    "task-types": "Aufgaben haben diesen Typ.",
  },
} as const;

/**
 * Deleting a status or type: one that no task has goes at once, otherwise a sheet asks what its tasks get. `remove`
 * returns what was refused, `sheet` has to stay rendered.
 */
export function useEntryDeletion(
  entries: CatalogEntry[],
  /** Sends the form to where the change belongs. */
  send: (form: FormData) => Promise<Removal>,
): {
  remove: (entry: CatalogEntry, form: FormData) => Promise<Refusal | void>;
  sheet: ReactNode;
} {
  const [asked, setAsked] = useState<{
    entry: CatalogEntry;
    form: FormData;
    preview: EntryDeletionPreview;
  }>();
  const [chosen, setChosen] = useState("");
  const [error, setError] = useState<string>();

  /** Where else it is used may be hidden, so nothing says it. */
  const tellKept = ({ name }: CatalogEntry) =>
    offerUndo({
      text: `„${name}“ wird noch verwendet, etwa in einer Regel. Er bleibt dort lesbar und ist nicht mehr wählbar.`,
    });

  async function remove(entry: CatalogEntry, form: FormData) {
    const answer = await send(form);
    if (!answer) return;
    if ("message" in answer) return answer;
    if ("isKept" in answer) return tellKept(entry);
    setError(undefined);
    setChosen("");
    setAsked({ entry, form, preview: answer.used });
  }

  async function confirm() {
    const { entry, form } = asked!;
    setError(undefined);
    form.set("confirmed", "on");
    form.set("replaceWith", chosen);
    // The form knows by now whom the change is for.
    const answer = await deleteCatalogEntryAction(form).catch(() => ({
      message: NO_ANSWER,
      version: undefined,
    }));
    if (answer && "message" in answer) {
      if (answer.version) form.set("version", String(answer.version));
      return setError(answer.message);
    }
    setAsked(undefined);
    if (answer && chosen) tellKept(entry);
  }

  if (!asked) return { remove, sheet: null };
  const { entry, preview } = asked;
  const catalog = entry.category ? "statuses" : "task-types";
  const options = preview.replacements.map(({ id, name }): Option => {
    const look = statusLook(entries, id);
    return { id, name, look: look && <Status name={name} {...look} /> };
  });
  return {
    remove,
    sheet: (
      <FormSheet
        title={`„${entry.name}“ löschen`}
        submit={chosen || !entry.active ? "Löschen" : "Deaktivieren"}
        look={chosen ? "danger" : "primary"}
        // Without a replacement an inactive one stays as it is.
        ready={chosen !== "" || entry.active}
        error={error}
        onClose={() => setAsked(undefined)}
        onSend={confirm}
      >
        <p>
          {preview.tasks === 1
            ? WORDS.one[catalog]
            : `${preview.tasks} ${WORDS.more[catalog]}`}{" "}
          Die im Papierkorb und in Projekten, die du nicht siehst, zählen mit.
        </p>
        <Select
          label="Ersetzen durch"
          value={chosen}
          empty="Behalten, aber nicht mehr wählbar"
          options={[
            ...(catalog === "task-types"
              ? [{ id: "none", name: "Kein Typ" }]
              : []),
            ...options,
          ]}
          onChange={({ target }) => setChosen(target.value)}
        />
        <p className="text-muted">
          {chosen
            ? "Alle diese Aufgaben ändern sich. Das lässt sich nicht zurücknehmen."
            : "An diesen Aufgaben bleibt er lesbar, steht aber nicht mehr zur Auswahl."}
        </p>
      </FormSheet>
    ),
  };
}
