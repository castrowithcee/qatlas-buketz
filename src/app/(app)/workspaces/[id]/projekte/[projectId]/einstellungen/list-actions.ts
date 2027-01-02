"use server";

import { refresh } from "next/cache";
import {
  changeEntryList,
  createEntryList,
  previewProjectList,
  setProjectLists,
  type EntryMapping,
  type SwitchPreview,
} from "@/lib/catalogs/lists";
import { LISTED_CATALOGS, type ListedCatalog } from "@/lib/catalogs/rules";
import { sessionActor } from "../aufgaben/data";

/** Which lists a project uses. The operations judge every right and id again. */

const MESSAGES = {
  not_found: "Diese Liste oder dieses Projekt gibt es nicht mehr.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
  invalid_name: "Der Name ist leer oder länger als 100 Zeichen.",
  invalid_list: "Diese Liste gibt es nicht mehr. Wähle eine andere.",
  invalid_mapping:
    "Die Listen haben sich inzwischen geändert. Prüfe die Zuordnung und übernimm sie erneut.",
  version_conflict:
    "Das Projekt wurde inzwischen geändert. Prüfe die Zuordnung und übernimm sie erneut.",
} as const;

const LIST_CHANGED =
  "Die Liste wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.";

/** Anything else was not sent by the page. */
function listed(catalog: string): ListedCatalog {
  const found = LISTED_CATALOGS.find((name) => name === catalog);
  if (!found) throw new Error("Invalid catalog");
  return found;
}

export type PreviewAnswer = { preview: SwitchPreview } | { message: string };

/** What the tasks would get from that list. */
export async function previewListAction(
  projectId: string,
  catalog: ListedCatalog,
  listId: string,
): Promise<PreviewAnswer> {
  const result = await previewProjectList(
    await sessionActor(),
    String(projectId),
    listed(catalog),
    String(listId),
  );
  return result.status === "ok"
    ? { preview: result.preview }
    : { message: MESSAGES[result.status] };
}

/** Null: done. Otherwise nothing has changed, and with a preview that is how things stand now. */
export async function switchListAction(input: {
  projectId: string;
  catalog: ListedCatalog;
  listId: string;
  /** Of the project, from the preview. */
  version: number;
  mapping: EntryMapping;
}): Promise<{ message: string; preview?: SwitchPreview } | null> {
  const actor = await sessionActor();
  const projectId = String(input.projectId);
  const catalog = listed(input.catalog);
  const listId = String(input.listId);
  const mapping = Object.fromEntries(
    Object.entries(input.mapping).map(([from, to]) => [from, to && String(to)]),
  );
  const result = await setProjectLists(actor, projectId, {
    version: Number(input.version),
    [catalog]: listId,
    mapping: { [catalog]: mapping },
  });
  refresh();
  if (result.status === "changed") return null;
  const message = MESSAGES[result.status];
  if (
    result.status !== "version_conflict" &&
    result.status !== "invalid_mapping"
  ) {
    return { message };
  }
  const now = await previewProjectList(actor, projectId, catalog, listId);
  return now.status === "ok"
    ? { message, preview: now.preview }
    : { message: MESSAGES[now.status] };
}

/** A list for the project alone that begins as the one it uses, so that nothing changes for its tasks. Null: done. */
export async function addOwnListAction(
  workspaceId: string,
  projectId: string,
  catalog: ListedCatalog,
  name: string,
): Promise<string | null> {
  const result = await createEntryList(
    await sessionActor(),
    String(workspaceId),
    listed(catalog),
    { name: String(name), projectId: String(projectId) },
  );
  refresh();
  if (result.status === "created") return null;
  return result.status === "invalid_project" ||
    result.status === "invalid_source"
    ? MESSAGES.not_found
    : MESSAGES[result.status];
}

/** Makes the list the one that new projects of the workspace begin with. Null: done. */
export async function makeDefaultListAction(
  workspaceId: string,
  catalog: ListedCatalog,
  listId: string,
  version: number,
  name: string,
): Promise<string | null> {
  const result = await changeEntryList(
    await sessionActor(),
    String(workspaceId),
    listed(catalog),
    String(listId),
    { version: Number(version), name: String(name), isDefault: true },
  );
  refresh();
  if (result.status === "changed") return null;
  return result.status === "version_conflict"
    ? LIST_CHANGED
    : MESSAGES[result.status];
}
