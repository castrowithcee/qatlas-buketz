"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  CATALOGS,
  changeCatalogEntry,
  COLORS,
  createCatalogEntry,
  STATUS_CATEGORIES,
  type CatalogEntryChange,
  LISTED_CATALOGS,
  type Catalog,
  type ListedCatalog,
  type NewCatalogEntry,
} from "@/lib/catalogs";
import {
  deleteCatalogEntry,
  previewEntryDeletion,
  type EntryDeletionPreview,
} from "@/lib/catalogs/delete-entry";
import {
  editForProject,
  type EditForProjectResult,
} from "@/lib/catalogs/edit-for-project";
import {
  changeSynonym,
  createSynonym,
  deleteSynonym,
  type ChangeSynonymResult,
  type CreateSynonymResult,
  type DeleteSynonymResult,
} from "@/lib/search/synonyms";
import type { Outcome, Refusal } from "@/app/_ui/entry-table";

type NewListedEntry = Extract<NewCatalogEntry, { catalog: ListedCatalog }>;

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

/** The member of a fixed list a field names; anything else was not sent by the page. */
function choice<T extends string>(
  form: FormData,
  name: string,
  values: readonly T[],
): T {
  const value = values.find((candidate) => candidate === form.get(name));
  if (!value) throw new Error(`Invalid field ${name}`);
  return value;
}

/** The acting account of the session; without one the visitor is sent to the sign-in. */
async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

const DONE = ["created", "changed", "deleted", "deactivated"] as const;
type Done = (typeof DONE)[number];

const MESSAGES: Record<
  Exclude<EditForProjectResult["status"], Done>,
  string
> = {
  not_found: "Diesen Eintrag gibt es nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
  invalid_name: "Der Name ist leer oder länger als 100 Zeichen.",
  invalid_after: "Der Eintrag lässt sich dorthin nicht verschieben.",
  invalid_default:
    "Nur ein aktiver Status der Kategorie „erledigt“ kann der Erledigt-Status sein.",
  default_done:
    "Die Checkbox setzt diesen Status. Lege zuerst einen anderen Erledigt-Status fest.",
  last_open:
    "Das ist der letzte aktive offene Status. Lege zuerst einen anderen an oder reaktiviere einen.",
  invalid_list: "Diese Liste gibt es nicht mehr. Lade die Seite neu.",
  other_list:
    "Inzwischen gilt hier eine andere Liste. Prüfe den aktuellen Stand und versuche es erneut.",
  // Says nothing about the project that it may be.
  not_at_task:
    "Diese Änderung lässt sich an dieser Aufgabe nicht auf das Projekt beschränken. Nichts wurde geändert.",
  invalid_replacement:
    "Dadurch lässt sich der Eintrag nicht ersetzen. Wähle einen anderen.",
  // Only the API asks for unique names.
  exists: "Diesen Namen gibt es schon.",
  version_conflict:
    "Der Eintrag wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
};

/** The new entry in the form. Without `listId` it goes into the first list. */
function newEntry(form: FormData, catalog: ListedCatalog): NewListedEntry;
function newEntry(form: FormData, catalog: Catalog): NewCatalogEntry;
function newEntry(form: FormData, catalog: Catalog): NewCatalogEntry {
  const name = field(form, "name");
  const listId = field(form, "listId") || undefined;
  if (catalog === "task-types") return { catalog, name, listId };
  return catalog === "statuses"
    ? {
        catalog,
        name,
        listId,
        category: choice(form, "category", STATUS_CATEGORIES),
        color: form.has("color") ? choice(form, "color", COLORS) : undefined,
      }
    : { catalog, name, color: choice(form, "color", COLORS) };
}

/** What the form names of it: name, color, place, activity or the default. */
function entryChange(form: FormData): CatalogEntryChange {
  const change: CatalogEntryChange = {
    version: Number(field(form, "version")),
  };
  if (form.has("name")) change.name = field(form, "name");
  if (form.has("color")) change.color = choice(form, "color", COLORS);
  // Empty is the front.
  if (form.has("after")) change.after = field(form, "after") || null;
  if (form.has("active")) {
    change.active = choice(form, "active", ["true", "false"]) === "true";
  }
  if (form.has("default")) change.isDefaultDone = true;
  return change;
}

export async function createCatalogEntryAction(form: FormData): Outcome {
  const result = await createCatalogEntry(
    await actor(),
    field(form, "workspaceId"),
    newEntry(form, choice(form, "catalog", CATALOGS)),
  );
  return answer(result, MESSAGES);
}

export async function changeCatalogEntryAction(form: FormData): Outcome {
  const result = await changeCatalogEntry(
    await actor(),
    field(form, "workspaceId"),
    choice(form, "catalog", CATALOGS),
    field(form, "entryId"),
    entryChange(form),
  );
  return answer(result, MESSAGES);
}

/**
 * The same as both of the above, for the project in the form alone: it gets its own copy of the list `listId`. With an
 * `entryId` it changes that entry, otherwise it adds one. `taskId` is the task that it is done at.
 */
export async function editForProjectAction(form: FormData): Outcome {
  const catalog = choice(form, "catalog", LISTED_CATALOGS);
  const result = await editForProject(
    await actor(),
    field(form, "projectId"),
    catalog,
    {
      listId: field(form, "listId"),
      taskId: field(form, "taskId") || undefined,
      edit: form.has("entryId")
        ? { entryId: field(form, "entryId"), change: entryChange(form) }
        : { add: newEntry(form, catalog) },
    },
  );
  return answer(result, MESSAGES);
}

/** used: nothing happened yet, tasks have it. isKept: something still has or names it, so it is only inactive. */
export type Removal =
  Refusal | { used: EntryDeletionPreview } | { isKept: true } | void;

/**
 * Deletes a status or type, with a `projectId` in the form for that project alone as above. One that tasks have only
 * once it is `confirmed`, with what they get instead: an id, "none" for no type or nothing, which keeps it there.
 */
export async function deleteCatalogEntryAction(
  form: FormData,
): Promise<Removal> {
  const who = await actor();
  const catalog = choice(form, "catalog", LISTED_CATALOGS);
  const workspaceId = field(form, "workspaceId");
  const entryId = field(form, "entryId");
  const projectId = field(form, "projectId") || undefined;
  if (!form.has("confirmed")) {
    const found = await previewEntryDeletion(
      ...([who, workspaceId, catalog, entryId] as const),
      projectId,
    );
    if (found.status !== "ok") return answer(found, MESSAGES);
    if (found.preview.tasks > 0) return { used: found.preview };
  }
  const replaceWith = field(form, "replaceWith") || undefined;
  const deletion = {
    version: Number(field(form, "version")),
    replaceWith: replaceWith === "none" ? null : replaceWith,
  };
  const result = projectId
    ? await editForProject(who, projectId, catalog, {
        listId: field(form, "listId"),
        taskId: field(form, "taskId") || undefined,
        edit: { entryId, deletion },
      })
    : await deleteCatalogEntry(who, workspaceId, catalog, entryId, deletion);
  const refusal = answer(result, MESSAGES);
  if (refusal) return refusal;
  if (result.status === "deactivated") return { isKept: true };
}

/** What the page gets for the result of a change; a lost object is not reloaded. */
function answer<S extends string>(
  result: { status: S; currentVersion?: number },
  messages: Record<Exclude<S, Done>, string>,
): Awaited<Outcome> {
  if (DONE.some((status) => status === result.status)) {
    refresh();
    return;
  }
  if (["version_conflict", "other_list"].includes(result.status)) refresh();
  return {
    message: messages[result.status as Exclude<S, Done>],
    version: result.currentVersion,
  };
}

type SynonymRefusal = Exclude<
  (CreateSynonymResult | ChangeSynonymResult | DeleteSynonymResult)["status"],
  "created" | "changed" | "deleted"
>;
const SYNONYM_MESSAGES: Record<SynonymRefusal, string> = {
  not_found: "Diesen Eintrag gibt es nicht.",
  forbidden: MESSAGES.forbidden,
  totp_required: MESSAGES.totp_required,
  invalid_terms:
    "Gib 2 bis 20 verschiedene Begriffe an, je Zeile einen. Jeder braucht einen Buchstaben oder eine Ziffer und darf höchstens 100 Zeichen lang sein.",
  version_conflict: MESSAGES.version_conflict,
};

/** One term per line, so that a term may hold spaces and commas. */
const termLines = (text: string) =>
  text.split("\n").filter((line) => line.trim() !== "");

export async function createSynonymAction(form: FormData): Outcome {
  const result = await createSynonym(
    await actor(),
    field(form, "workspaceId"),
    termLines(field(form, "terms")),
  );
  if (result.status !== "created") {
    return { message: SYNONYM_MESSAGES[result.status] };
  }
  refresh();
}

export async function changeSynonymAction(form: FormData): Outcome {
  const result = await changeSynonym(
    await actor(),
    field(form, "workspaceId"),
    field(form, "synonymId"),
    {
      terms: termLines(field(form, "terms")),
      version: Number(field(form, "version")),
    },
  );
  return answer(result, SYNONYM_MESSAGES);
}

export async function deleteSynonymAction(form: FormData): Outcome {
  const result = await deleteSynonym(
    await actor(),
    field(form, "workspaceId"),
    field(form, "synonymId"),
    Number(field(form, "version")),
  );
  return answer(result, SYNONYM_MESSAGES);
}
