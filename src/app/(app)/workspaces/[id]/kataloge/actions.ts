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

export type CatalogState = { tone: "info" | "error"; message: string } | null;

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
  version_conflict:
    "Der Eintrag wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
};

export async function createEntryAction(
  _previous: CatalogState,
  form: FormData,
): Promise<CatalogState> {
  const catalog = choice(form, "catalog", CATALOGS);
  const name = field(form, "name");
  const input: NewCatalogEntry =
    catalog === "statuses"
      ? { catalog, name, category: choice(form, "category", STATUS_CATEGORIES) }
      : hasColor(catalog)
        ? { catalog, name, color: choice(form, "color", COLORS) }
        : { catalog, name };
  const result = await createCatalogEntry(
    await actor(),
    field(form, "workspaceId"),
    input,
  );
  if (result.status !== "created") {
    return { tone: "error", message: MESSAGES[result.status] };
  }
  refresh();
  return { tone: "info", message: `„${result.entry.name}“ angelegt.` };
}

/** Saves name and color, or does what the pressed button says. */
export async function changeEntryAction(
  _previous: CatalogState,
  form: FormData,
): Promise<CatalogState> {
  const catalog = choice(form, "catalog", CATALOGS);
  const change: Omit<CatalogEntryChange, "version"> = {};
  switch (form.get("intent")) {
    case "up":
      change.after = field(form, "upAfter") || null;
      break;
    case "down":
      change.after = field(form, "downAfter");
      break;
    case "deactivate":
      change.active = false;
      break;
    case "activate":
      change.active = true;
      break;
    case "default":
      change.isDefaultDone = true;
      break;
    default:
      change.name = field(form, "name");
      if (hasColor(catalog)) change.color = choice(form, "color", COLORS);
  }
  const result = await changeCatalogEntry(
    await actor(),
    field(form, "workspaceId"),
    catalog,
    field(form, "entryId"),
    { ...change, version: Number(field(form, "version")) },
  );
  if (result.status === "changed") {
    refresh();
    return { tone: "info", message: "Gespeichert." };
  }
  if (result.status === "version_conflict") refresh();
  return { tone: "error", message: MESSAGES[result.status] };
}

export type SynonymState = {
  tone: "info" | "error";
  message: string;
  /** What was entered and not accepted. */
  terms?: string;
} | null;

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

export async function createSynonymAction(
  _previous: SynonymState,
  form: FormData,
): Promise<SynonymState> {
  const terms = field(form, "terms");
  const result = await createSynonym(
    await actor(),
    field(form, "workspaceId"),
    termLines(terms),
  );
  if (result.status !== "created") {
    return { tone: "error", message: SYNONYM_MESSAGES[result.status], terms };
  }
  refresh();
  return { tone: "info", message: "Synonyme angelegt." };
}

export async function changeSynonymAction(
  _previous: SynonymState,
  form: FormData,
): Promise<SynonymState> {
  const terms = field(form, "terms");
  const result = await changeSynonym(
    await actor(),
    field(form, "workspaceId"),
    field(form, "synonymId"),
    { terms: termLines(terms), version: Number(field(form, "version")) },
  );
  if (result.status === "changed") {
    refresh();
    return { tone: "info", message: "Gespeichert." };
  }
  if (result.status === "version_conflict") refresh();
  return { tone: "error", message: SYNONYM_MESSAGES[result.status], terms };
}

export async function deleteSynonymAction(
  _previous: SynonymState,
  form: FormData,
): Promise<SynonymState> {
  const result = await deleteSynonym(
    await actor(),
    field(form, "workspaceId"),
    field(form, "synonymId"),
    Number(field(form, "version")),
  );
  if (result.status === "version_conflict") refresh();
  if (result.status !== "deleted") {
    return { tone: "error", message: SYNONYM_MESSAGES[result.status] };
  }
  refresh();
  return null;
}
