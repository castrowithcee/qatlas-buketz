"use server";

import type { AttachmentAnswer } from "@/app/_ui/files/attachments";
import { attachEntryFile, detachEntryFile } from "@/lib/bases";
import { MAX_ENTRY_FILES } from "@/lib/fields/value";
import {
  entrySchema,
  NO_ENTRY,
  targetAt,
  whyNot,
  type EntryTarget,
} from "./entry-target";

const refused = (message: string): AttachmentAnswer => ({
  status: "refused",
  message,
});

async function entryAt(sent: unknown) {
  const at = entrySchema.safeParse(sent);
  if (!at.success) return NO_ENTRY;
  const found = await targetAt(at.data);
  if (typeof found === "string") return found;
  const { who, baseId, tableId } = found;
  return { who, ref: { baseId, tableId, entryId: at.data.entryId } };
}

/** Attaches a file to an entry itself, wherever it lies in the workspace. */
export async function attachEntryFileAction(
  entry: EntryTarget,
  fileId: string,
): Promise<AttachmentAnswer> {
  const at = await entryAt(entry);
  if (typeof at === "string") return refused(at);
  const result = await attachEntryFile(at.who, at.ref, String(fileId));
  switch (result.status) {
    case "attached":
      return { status: "done" };
    case "file_unknown":
      return refused("Diese Datei gibt es hier nicht mehr.");
    case "file_limit":
      return refused(
        `Hier sind höchstens ${MAX_ENTRY_FILES} Dateien möglich, auch verborgene und solche im Papierkorb zählen.`,
      );
    default:
      return refused(whyNot(result.status));
  }
}

/** Ends the attachment, the file stays where it is. */
export async function detachEntryFileAction(
  _previous: AttachmentAnswer | null,
  form: FormData,
): Promise<AttachmentAnswer> {
  const at = await entryAt(Object.fromEntries(form));
  if (typeof at === "string") return refused(at);
  const { status } = await detachEntryFile(
    at.who,
    at.ref,
    String(form.get("attachmentId") ?? ""),
  );
  // Ended by somebody else is what was asked for as well.
  return status === "detached" || status === "not_found"
    ? { status: "done" }
    : refused(whyNot(status));
}
