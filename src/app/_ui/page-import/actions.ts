"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { pageImportPath, SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  changePageMapping,
  createPageImport,
  discardPageImport,
  requestPageExecution,
  requestPagePreview,
  requestReading,
  SOURCE_MAX_LENGTH,
} from "@/lib/import/pages";
import type { PagePlace } from "@/lib/pages";
import { mappingChanges, overwriteChoice } from "./mapping-values";
import { ARCHIVED, CONFLICT, GONE } from "./messages";

export type ImportAnswer = {
  tone: "info" | "error";
  message: string;
} | null;

const field = (form: FormData, name: string) => String(form.get(name) ?? "");
const error = (message: string): ImportAnswer => ({ tone: "error", message });

async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

const placeOf = (form: FormData): PagePlace => ({
  kind: field(form, "kind") === "project" ? "project" : "teamspace",
  id: field(form, "placeId"),
});

const importPath = (form: FormData, importId?: string) =>
  pageImportPath(field(form, "workspaceId"), placeOf(form), importId);

export async function createImportAction(
  place: PagePlace,
  source: string,
): Promise<
  | { status: "created"; id: string; version: number }
  | { status: "refused"; message: string }
> {
  const current = await actor();
  const name = String(source).trim();
  const refused = (message: string) => ({
    status: "refused" as const,
    message,
  });
  if (
    !name ||
    name.length > SOURCE_MAX_LENGTH ||
    !name.isWellFormed() ||
    /\p{Cc}/u.test(name)
  ) {
    return refused(
      `Gib der Quelle einen Namen mit höchstens ${SOURCE_MAX_LENGTH} Zeichen.`,
    );
  }
  const result = await createPageImport(current, place, name);
  if (result.status === "created") {
    const { id, version } = result.import;
    return { status: "created", id, version };
  }
  return refused(
    result.status === "archived"
      ? ARCHIVED
      : "Dafür fehlt dir die Berechtigung, oder diesen Ort gibt es nicht mehr.",
  );
}

/** After the upload. The refusal is text, null when the worker takes over. */
export async function startReadingAction(
  importId: string,
  version: number,
): Promise<string | null> {
  const result = await requestReading(await actor(), importId, version);
  switch (result.status) {
    case "requested":
    case "read":
      return null;
    case "empty":
      return "Es ist nichts angekommen. Versuche es erneut.";
    case "not_found":
      return GONE;
    default:
      return CONFLICT;
  }
}

/** Removes an upload that was cancelled, as far as it still exists. */
export async function cancelImportAction(
  importId: string,
  version: number,
): Promise<void> {
  await discardPageImport(await actor(), importId, version);
}

export async function mappingAction(
  _previous: ImportAnswer,
  form: FormData,
): Promise<ImportAnswer> {
  const current = await actor();
  const importId = field(form, "importId");
  const changed = await changePageMapping(
    current,
    importId,
    mappingChanges(form),
  );
  if (changed.status !== "changed") {
    refresh();
    switch (changed.status) {
      case "invalid":
        return error(
          changed.field === "parentId"
            ? "Die gewählte Oberseite gibt es hier nicht mehr. Wähle eine andere."
            : "Ein gewählter Seitentyp ist nicht mehr aktiv. Wähle einen anderen.",
        );
      case "version_conflict":
        return error(CONFLICT);
      case "executing":
      case "executed":
        return error("Der Import läuft schon. Die Zuordnung ist gesperrt.");
      case "not_read":
        return error("Die Dateien sind noch nicht gelesen.");
      default:
        return error(GONE);
    }
  }
  if (field(form, "intent") !== "preview") {
    refresh();
    return { tone: "info", message: "Die Zuordnung ist gespeichert." };
  }
  const result = await requestPagePreview(
    current,
    importId,
    changed.import.version,
  );
  refresh();
  if (result.status !== "requested") {
    return error(result.status === "not_found" ? GONE : CONFLICT);
  }
  return { tone: "info", message: "Die Vorschau ist angefordert." };
}

/** Reading or preview again, after a failure or when it does not move. */
export async function retryAction(
  _previous: ImportAnswer,
  form: FormData,
): Promise<ImportAnswer> {
  const current = await actor();
  const request =
    field(form, "step") === "reading" ? requestReading : requestPagePreview;
  const result = await request(
    current,
    field(form, "importId"),
    Number(field(form, "version")),
  );
  refresh();
  if (result.status === "requested") return null;
  return error(result.status === "not_found" ? GONE : CONFLICT);
}

/** Starts the execution, or goes on with one that stopped. */
export async function executeAction(
  _previous: ImportAnswer,
  form: FormData,
): Promise<ImportAnswer> {
  const result = await requestPageExecution(
    await actor(),
    field(form, "importId"),
    Number(field(form, "version")),
    overwriteChoice(form),
  );
  const stale =
    "Die Vorschau ist veraltet, weil sich der Import geändert hat. Lade die Seite neu, prüfe die Vorschau und starte erneut.";
  if (result.status !== "requested") {
    return error(
      {
        not_found: GONE,
        not_previewed: stale,
        version_conflict: stale,
        invalid_choice: stale,
        executed: "Der Import ist schon abgeschlossen. Lade die Seite neu.",
        forbidden: "Überschreiben darf nur, wer diesen Ort verwaltet.",
        already_chosen:
          "Der Import läuft schon mit einer Auswahl. Lade die Seite neu.",
        archived: ARCHIVED,
      }[result.status],
    );
  }
  redirect(importPath(form, field(form, "importId")));
}

export async function discardAction(
  _previous: ImportAnswer,
  form: FormData,
): Promise<ImportAnswer> {
  const result = await discardPageImport(
    await actor(),
    field(form, "importId"),
    Number(field(form, "version")),
  );
  if (result.status !== "discarded") {
    refresh();
    return error(result.status === "not_found" ? GONE : CONFLICT);
  }
  redirect(importPath(form));
}
