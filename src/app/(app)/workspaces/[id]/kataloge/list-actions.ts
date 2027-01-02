"use server";

import { refresh } from "next/cache";
import {
  changeEntryList,
  createEntryList,
  deleteEntryList,
} from "@/lib/catalogs/lists";
import { LISTED_CATALOGS, type ListedCatalog } from "@/lib/catalogs/rules";
import { sessionActor } from "../projekte/[projectId]/aufgaben/data";

/** The lists of statuses and types. The operations judge every right and id again. */

const MESSAGES = {
  not_found: "Diese Liste gibt es nicht mehr.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
  invalid_name: "Der Name ist leer oder länger als 100 Zeichen.",
  invalid_project: "Dieses Projekt gibt es nicht mehr.",
  invalid_source: "Die Liste zum Kopieren gibt es nicht mehr. Wähle erneut.",
  version_conflict:
    "Die Liste wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
  last_list:
    "Das ist die letzte Liste des Workspace. Lege zuerst eine andere an.",
  in_use: "Das Projekt nutzt diese Liste noch. Wähle dort zuerst eine andere.",
} as const;

/** Anything else was not sent by the page. */
function listed(catalog: string): ListedCatalog {
  const found = LISTED_CATALOGS.find((name) => name === catalog);
  if (!found) throw new Error("Invalid catalog");
  return found;
}

/** A list of the workspace that begins as `copyOf`, or else as the template. */
export async function createListAction(
  workspaceId: string,
  catalog: ListedCatalog,
  name: string,
  copyOf: string,
): Promise<{ id: string } | { message: string }> {
  const result = await createEntryList(
    await sessionActor(),
    String(workspaceId),
    listed(catalog),
    { name: String(name), copyOf: String(copyOf) || undefined },
  );
  refresh();
  return result.status === "created"
    ? { id: result.list.id }
    : { message: MESSAGES[result.status] };
}

/** Null: done. */
export async function renameListAction(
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
    { version: Number(version), name: String(name) },
  );
  refresh();
  return result.status === "changed" ? null : MESSAGES[result.status];
}

/** Null: done. */
export async function deleteListAction(
  workspaceId: string,
  catalog: ListedCatalog,
  listId: string,
  version: number,
): Promise<string | null> {
  const result = await deleteEntryList(
    await sessionActor(),
    String(workspaceId),
    listed(catalog),
    String(listId),
    Number(version),
  );
  refresh();
  return result.status === "deleted" ? null : MESSAGES[result.status];
}
