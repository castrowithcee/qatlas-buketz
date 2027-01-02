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
  hasColor,
  STATUS_CATEGORIES,
  type CatalogEntryChange,
  type ChangeEntryResult,
  type CreateEntryResult,
  type NewCatalogEntry,
} from "@/lib/catalogs";
import {
  changeSynonym,
  createSynonym,
  deleteSynonym,
  type ChangeSynonymResult,
  type CreateSynonymResult,
  type DeleteSynonymResult,
} from "@/lib/search/synonyms";
import type { Outcome } from "@/app/_ui/entry-table";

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

type Refusal = Exclude<
  (CreateEntryResult | ChangeEntryResult)["status"],
  "created" | "changed"
>;
const MESSAGES: Record<Refusal, string> = {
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
  // Only the API names a list.
  invalid_list: "Diese Liste gibt es nicht mehr.",
  // Only the API asks for unique names.
  exists: "Diesen Namen gibt es schon.",
  version_conflict:
    "Der Eintrag wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
};

export async function createCatalogEntryAction(form: FormData): Outcome {
  const catalog = choice(form, "catalog", CATALOGS);
  const name = field(form, "name");
  const input: NewCatalogEntry =
    catalog === "statuses"
      ? {
          catalog,
          name,
          category: choice(form, "category", STATUS_CATEGORIES),
          color: form.has("color") ? choice(form, "color", COLORS) : undefined,
        }
      : hasColor(catalog)
        ? { catalog, name, color: choice(form, "color", COLORS) }
        : { catalog, name };
  const result = await createCatalogEntry(
    await actor(),
    field(form, "workspaceId"),
    input,
  );
  if (result.status !== "created") return { message: MESSAGES[result.status] };
  refresh();
}

/** Changes what the form names: name, color, place, activity or the default. */
export async function changeCatalogEntryAction(form: FormData): Outcome {
  const catalog = choice(form, "catalog", CATALOGS);
  const change: Omit<CatalogEntryChange, "version"> = {};
  if (form.has("name")) change.name = field(form, "name");
  if (form.has("color")) change.color = choice(form, "color", COLORS);
  // Empty is the front.
  if (form.has("after")) change.after = field(form, "after") || null;
  if (form.has("active")) {
    change.active = choice(form, "active", ["true", "false"]) === "true";
  }
  if (form.has("default")) change.isDefaultDone = true;
  const result = await changeCatalogEntry(
    await actor(),
    field(form, "workspaceId"),
    catalog,
    field(form, "entryId"),
    { ...change, version: Number(field(form, "version")) },
  );
  return answer(result, MESSAGES);
}

/** What the page gets for the result of a change; a lost object is not reloaded. */
function answer<S extends string>(
  result: { status: S; currentVersion?: number },
  messages: Record<Exclude<S, "changed" | "deleted">, string>,
): Awaited<Outcome> {
  if (result.status === "changed" || result.status === "deleted") {
    refresh();
    return;
  }
  if (result.status === "version_conflict") refresh();
  return {
    message: messages[result.status as Exclude<S, "changed" | "deleted">],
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
