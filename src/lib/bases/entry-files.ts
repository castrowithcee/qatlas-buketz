import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import { MAX_ENTRY_FILES } from "@/lib/fields/value";
import {
  beginUpload,
  releaseUpload,
  type PendingUpload,
  type ReceivedContent,
  type UploadRefusal,
} from "@/lib/files/upload";
import { clientHasPlacePermission } from "@/lib/permissions";
import { lockPlaces } from "@/lib/places/target";
import { recordChange } from "@/lib/sync";
import { changeBaseEntry, holdTable } from "./entries";
import { selectEntryFiles, shownFile, type BaseEntryFile } from "./entry";
import {
  changingBase,
  findEntry,
  unlessProtected,
  UUID,
  type BaseEntryRef,
  type Protected,
  type Refused,
} from "./shared";

/**
 * Files attached to an entry itself, and uploads for an entry. Whoever sees the base lists them, changing
 * them needs project.edit there and a base that is not archived. The place of a file decides who sees it:
 * of the others the number is all that is told. Unlike the value of a field an attachment changes nothing of
 * the entry, the changes of the workspace name the entry as base_entry_files. The files in fields are
 * written with the other values, see entries.ts.
 */

export type EntryFileCursor = { position: number; id: string };
export type EntryFilePage = {
  items: BaseEntryFile[];
  /** How many more there are that the actor may not see. */
  hidden: number;
  /** How many more are in the trash, in a place that the actor sees. */
  unavailable: number;
  next: EntryFileCursor | null;
};

export async function selectAttached(client: PoolClient, ref: BaseEntryRef) {
  const rows = await selectEntryFiles(client, ref.tableId, [ref.entryId], null);
  return rows[0] ?? { files: [], hidden: 0, unavailable: 0 };
}

/** The files attached to an entry in the order they were; null when it does not exist there for the actor. */
export function listEntryFiles(
  actor: Actor,
  ref: BaseEntryRef,
  { limit, after }: { limit: number; after: EntryFileCursor | null },
): Promise<EntryFilePage | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await findEntry(client, ref))) return null;
    // At most MAX_ENTRY_FILES, so the database need not know about pages.
    const { files, hidden, unavailable } = await selectAttached(client, ref);
    const rest = files.filter(
      ({ position, id }) =>
        !after ||
        position > after.position ||
        (position === after.position && id > after.id),
    );
    const page = rest.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map(shownFile),
      hidden,
      unavailable,
      next:
        last && rest.length > limit
          ? { position: last.position, id: last.id }
          : null,
    };
  });
}

/** Locks the entry with its base until the end of the transaction, or tells why its files stay as they are. */
async function holdEntry(
  client: PoolClient,
  ref: BaseEntryRef,
): Promise<Refused | { status: "ok"; workspaceId: string }> {
  const workspaceId = await findEntry(client, ref);
  if (!workspaceId) return { status: "not_found" };
  const { rows } = await client.query<{ open: boolean | null }>(
    "SELECT app.hold_filed_entry($1) AS open",
    [ref.entryId],
  );
  const { open } = rows[0]!;
  if (open) return { status: "ok", workspaceId };
  if (open === false) return { status: "archived" };
  // Deleted while this waited for its lock.
  return { status: (await findEntry(client, ref)) ? "forbidden" : "not_found" };
}

export const recordAttachments = (
  client: PoolClient,
  workspaceId: string,
  { baseId, entryId }: BaseEntryRef,
) =>
  recordChange(client, {
    workspaceId,
    projectId: baseId,
    objectType: "base_entry_files",
    objectId: entryId,
    kind: "upsert",
    version: null,
  });

export type AttachEntryFileResult =
  /** Without added the file was attached already, and nothing changed. */
  | { status: "attached"; file: BaseEntryFile; added: boolean }
  /** file_unknown: it does not exist for the actor in this workspace. */
  | { status: "file_unknown" | "file_limit" }
  | Refused;

/** Attaches a file behind all others, wherever it lies in the workspace. */
export function attachEntryFile(
  actor: Actor,
  ref: BaseEntryRef,
  fileId: string,
): Promise<AttachEntryFileResult> {
  return changingBase<AttachEntryFileResult>(actor, async (client) => {
    const held = await holdEntry(client, ref);
    if (held.status !== "ok") return held;
    if (!UUID.test(fileId)) return { status: "file_unknown" };
    const { rows } = await client.query<{
      outcome: "attached" | "same" | "file_unknown" | "file_limit";
    }>("SELECT app.attach_entry_file($1, $2) AS outcome", [
      ref.entryId,
      fileId,
    ]);
    const { outcome } = rows[0]!;
    if (outcome !== "attached" && outcome !== "same") {
      return { status: outcome };
    }
    const { files } = await selectAttached(client, ref);
    const file = files.find(({ id }) => id === fileId.toLowerCase())!;
    const added = outcome === "attached";
    if (added) await recordAttachments(client, held.workspaceId, ref);
    return { status: "attached", file: shownFile(file), added };
  });
}

/** Ends the attachment, the file stays where it is. not_found as well for one that the actor does not see. */
export function detachEntryFile(
  actor: Actor,
  ref: BaseEntryRef,
  fileId: string,
): Promise<{ status: "detached" } | Refused> {
  return changingBase<{ status: "detached" } | Refused>(
    actor,
    async (client) => {
      const held = await holdEntry(client, ref);
      if (held.status !== "ok") return held;
      if (!UUID.test(fileId)) return { status: "not_found" };
      const { rows } = await client.query<{ detached: boolean }>(
        "SELECT app.detach_entry_file($1, $2) AS detached",
        [ref.entryId, fileId],
      );
      if (!rows[0]!.detached) return { status: "not_found" };
      await recordAttachments(client, held.workspaceId, ref);
      return { status: "detached" };
    },
  );
}

export type EntryUploadTarget = BaseEntryRef & {
  name: string;
  /** The field of type file whose value it joins. Without it the file is attached to the entry itself. */
  fieldId?: string;
};
/** Only the server knows it, it must not reach a client. */
export type PendingEntryUpload = PendingUpload & { entry: EntryUploadTarget };
type EntryUploadRefusal = UploadRefusal | Protected | { status: "file_limit" };

/** Whether the entry takes one more file there. Of the field it needs only to be one of the table. */
async function checkRoom(
  client: PoolClient,
  { tableId, entryId, fieldId }: EntryUploadTarget,
): Promise<EntryUploadRefusal | null> {
  if (fieldId !== undefined) {
    const { rowCount } = await client.query(
      "SELECT 1 FROM base_field WHERE id = $1 AND table_id = $2 AND type = 'file'",
      [fieldId, tableId],
    );
    if (!rowCount) {
      return {
        status: "invalid",
        field: "field",
        message: "Not a field of type file of this table.",
      };
    }
  }
  const [found] = await selectEntryFiles(
    client,
    tableId,
    [entryId],
    fieldId === undefined ? null : [fieldId],
  );
  const { files = [], hidden = 0, unavailable = 0 } = found ?? {};
  return files.length + hidden + unavailable < MAX_ENTRY_FILES
    ? null
    : { status: "file_limit" };
}

/**
 * Like beginUpload, for a new file of the base that the entry gets with its release. Pass the result on
 * to receiveUpload, releaseEntryUpload and, if it fails, discardUpload.
 */
export async function beginEntryUpload(
  actor: Actor,
  entry: EntryUploadTarget,
  size: number | null = null,
): Promise<
  { status: "begun"; upload: PendingEntryUpload } | EntryUploadRefusal
> {
  const { baseId, name } = entry;
  const refusal = await changingBase<EntryUploadRefusal | null>(
    actor,
    async (client) => {
      if (!(await findEntry(client, entry))) return { status: "not_found" };
      if (
        !(await clientHasPlacePermission(
          client,
          "base",
          baseId,
          "project.edit",
        ))
      ) {
        return { status: "forbidden" };
      }
      // Asked before the content arrives. The release asks again behind the lock.
      await client.query("SELECT app.check_base_writable($1)", [baseId]);
      return checkRoom(client, entry);
    },
  );
  if (refusal) return refusal;
  const begun = await beginUpload(actor, { baseId, name }, size);
  return begun.status === "begun"
    ? { status: "begun", upload: { ...begun.upload, entry } }
    : begun;
}

/**
 * Like releaseUpload, and gives the entry the file in the same transaction: either both happen or nothing.
 * Everything is checked again.
 */
export function releaseEntryUpload(
  actor: Actor,
  upload: PendingEntryUpload,
  content: ReceivedContent,
): Promise<{ status: "released"; file: BaseEntryFile } | EntryUploadRefusal> {
  const { entry } = upload;
  const { baseId, tableId, entryId, fieldId } = entry;
  const release = withSharedTransaction<
    { status: "released"; file: BaseEntryFile } | EntryUploadRefusal
  >(actor, async (client) => {
    if (fieldId !== undefined) {
      // The bases at the other ends of links as well, which the change of the entry locks before it.
      await lockPlaces(client, [baseId]);
      const table = await holdTable(client, baseId, tableId);
      if (table.status !== "ok") return table;
    }
    const held = await holdEntry(client, entry);
    if (held.status !== "ok") return held;
    const refusal = await checkRoom(client, entry);
    if (refusal) return refusal;
    const released = await releaseUpload(actor, upload, content);
    if (released.status !== "released") return released;
    const { id } = released.file;
    // The file is there by now, so whatever fails has to undo it.
    if (fieldId === undefined) {
      const attached = await attachEntryFile(actor, entry, id);
      if (attached.status !== "attached") throw new Error(attached.status);
      return { status: "released" as const, file: attached.file };
    }
    const field = fieldId.toLowerCase();
    const [before] = await selectEntryFiles(
      client,
      tableId,
      [entryId],
      [field],
    );
    const { rows } = await client.query<{ version: number }>(
      "SELECT version FROM base_entry WHERE id = $1",
      [entryId],
    );
    const changed = await changeBaseEntry(actor, baseId, tableId, entryId, {
      version: rows[0]!.version,
      values: { [field]: [...(before?.files ?? []).map((one) => one.id), id] },
    });
    if (!("entry" in changed)) throw new Error(changed.status);
    const file = changed.entry.files![field]!.files.find(
      (one) => one.id === id,
    )!;
    return { status: "released" as const, file };
  });
  return unlessProtected(release);
}
