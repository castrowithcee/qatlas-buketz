"use server";

import { BASE_PROTECTED } from "@/app/_ui/base-locked";
import type { ReactNode } from "react";
import { z } from "zod";
import type { SaveAnswer } from "@/app/_ui/use-save";
import { changeBaseEntry, getBaseEntry, type BaseEntry } from "@/lib/bases";
import { DESCRIPTION_MAX_LENGTH } from "@/lib/tasks/rules";
import { EntryMarkdown } from "./[baseId]/tabellen/[tableId]/entry-markdown";
import type { EntryText } from "./[baseId]/tabellen/[tableId]/source";
import { GONE, KEEP, placeSchema, targetAt, type Place } from "./entry-target";

const changeSchema = z.object({
  entryId: z.string(),
  text: z.string(),
  revision: z.number().int().min(0),
});

/**
 * Stores the description of an entry. `revision` is the one that the person saw: when somebody else changed
 * it since, nothing is written and theirs comes back.
 */
export async function saveEntryDescriptionAction(
  place: Place,
  change: z.infer<typeof changeSchema>,
): Promise<SaveAnswer<EntryText> & { entry?: BaseEntry }> {
  const refused = (message: string, current?: EntryText) =>
    ({ status: "refused", message, current }) as const;
  const at = placeSchema.safeParse(place);
  const asked = changeSchema.safeParse(change);
  if (!at.success || !asked.success) return refused(GONE);
  const found = await targetAt(at.data);
  if (typeof found === "string") return refused(found);
  const { who, baseId, tableId } = found;
  const { entryId, ...description } = asked.data;
  const result = await changeBaseEntry(who, baseId, tableId, entryId, {
    description,
  });
  if ("entry" in result) {
    const { entry } = result;
    const revision = entry.descriptionRevision!;
    return {
      status: "saved",
      value: { text: entry.description!, revision },
      version: revision,
      entry,
    };
  }
  switch (result.status) {
    case "description_conflict": {
      const { description: text, descriptionRevision } = result.current;
      return refused(
        "Die Beschreibung wurde inzwischen geändert. Dein Text ist noch da, aber nicht gespeichert. Wähle, was gelten soll.",
        { text, revision: descriptionRevision },
      );
    }
    case "invalid_description":
      return refused(
        `Eine Beschreibung hat höchstens ${DESCRIPTION_MAX_LENGTH.toLocaleString("de-DE")} Zeichen. Dein Text ist noch da, aber nicht gespeichert.`,
      );
    case "forbidden":
      return refused(`Dafür fehlt dir die Berechtigung. ${KEEP}`);
    case "archived":
      return refused(`Die Base ist archiviert. ${KEEP}`);
    case "locked":
    case "restricted":
      return refused(`${BASE_PROTECTED[result.status]} ${KEEP}`);
    default:
      return refused(GONE);
  }
}

/** The description to read, with the names of what it refers to. Null when the account does not see it. */
export async function readEntryDescriptionAction(
  place: Place,
  entryId: string,
): Promise<{ revision: number; content: ReactNode } | null> {
  const at = placeSchema.safeParse(place);
  const found = at.success ? await targetAt(at.data) : null;
  if (!found || typeof found === "string") return null;
  const { who, baseId, tableId } = found;
  const entry = await getBaseEntry(who, baseId, tableId, String(entryId));
  return (
    entry && {
      revision: entry.descriptionRevision!,
      content: (
        <EntryMarkdown
          actor={who}
          workspaceId={at.data!.workspaceId}
          entryId={entry.id}
          text={entry.description!}
        />
      ),
    }
  );
}
