"use server";

import { refresh } from "next/cache";
import { currentActor } from "@/app/(app)/own-workspaces";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import {
  dispensableDeletionSchema,
  versionDeletionSchema,
} from "@/lib/api/endpoints/dateiaufraeumen";
import {
  deleteOldFileVersions,
  trashDispensableFiles,
  type KeptFile,
} from "@/lib/files/dispensable";

export type CleanupAnswer =
  | {
      status: "done";
      /** `versions` and `size` only for old versions. */
      deleted: { id: string; versions?: number; size?: number }[];
      kept: KeptFile[];
    }
  | { status: "refused"; message: string };

const INCOMPLETE = "Die Anfrage ist unvollständig. Lade die Seite neu.";
const refused = (message: string): CleanupAnswer => ({
  status: "refused",
  message,
});

export async function trashCleanupAction(
  request: unknown,
): Promise<CleanupAnswer> {
  const actor = await currentActor();
  if (!actor) return refused(SIGNED_OUT);
  const asked = dispensableDeletionSchema.safeParse(request);
  if (!asked.success) return refused(INCOMPLETE);
  const result = await trashDispensableFiles(actor, asked.data.files);
  if (result.status !== "ok") return refused(INCOMPLETE);
  refresh();
  return {
    status: "done",
    deleted: result.deleted.map(({ id }) => ({ id })),
    kept: result.kept,
  };
}

export async function deleteVersionsAction(
  request: unknown,
): Promise<CleanupAnswer> {
  const actor = await currentActor();
  if (!actor) return refused(SIGNED_OUT);
  const asked = versionDeletionSchema.safeParse(request);
  if (!asked.success) return refused(INCOMPLETE);
  const result = await deleteOldFileVersions(actor, asked.data.files);
  if (result.status !== "ok") return refused(INCOMPLETE);
  refresh();
  return { status: "done", deleted: result.deleted, kept: result.kept };
}
