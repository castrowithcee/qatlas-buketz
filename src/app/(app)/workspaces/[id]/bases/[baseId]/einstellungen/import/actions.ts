"use server";

import { BASE_PROTECTED } from "@/app/_ui/base-locked";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { germanReason } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/einstellungen/import/messages";
import { getSessionActor } from "@/lib/auth/access";
import { baseImportPath, SIGN_IN_PATH } from "@/lib/auth/routes";
import { BASE_NAME_MAX_LENGTH, createBase } from "@/lib/bases";
import {
  changeBaseMapping,
  createBaseImport,
  discardBaseImport,
  getBaseImport,
  requestBaseExecution,
  requestBasePreview,
  requestBaseReading,
  SOURCE_MAX_LENGTH,
} from "@/lib/import/bases";
import type { BaseImportFormat } from "@/lib/import/bases/rules";
import {
  csvRequest,
  mappingDecisions,
  objectKey,
  overwriteChoice,
} from "./form-values";
import { ARCHIVED, CONFLICT, GONE } from "./messages";

export type BaseImportAnswer = {
  tone: "info" | "error";
  message: string;
} | null;

const field = (form: FormData, name: string) => String(form.get(name) ?? "");
const error = (message: string): BaseImportAnswer => ({
  tone: "error",
  message,
});

async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

const importPath = (form: FormData, importId?: string, tableId?: string) =>
  baseImportPath(
    field(form, "workspaceId"),
    field(form, "baseId"),
    importId,
    tableId,
  );

export type CreateImportAnswer =
  | { status: "created"; id: string; version: number; baseId: string }
  /** baseId: the base that exists by now, so that trying again adds no second one. */
  | { status: "refused"; message: string; baseId: string | null };

/** `baseId`: null creates a base under `name` first. `source`: what a CSV file is called. */
export async function createImportAction(input: {
  workspaceId: string;
  baseId: string | null;
  name: string;
  format: BaseImportFormat;
  source: string;
}): Promise<CreateImportAnswer> {
  const current = await actor();
  let { baseId } = input;
  const refused = (message: string) => ({
    status: "refused" as const,
    message,
    baseId,
  });
  const source = String(input.source).trim();
  if (
    input.format === "csv" &&
    (!source ||
      source.length > SOURCE_MAX_LENGTH ||
      !source.isWellFormed() ||
      /\p{Cc}/u.test(source))
  ) {
    return refused(
      `Gib der Quelle einen Namen mit höchstens ${SOURCE_MAX_LENGTH} Zeichen.`,
    );
  }
  if (baseId === null) {
    const made = await createBase(current, input.workspaceId, {
      name: String(input.name),
    });
    if (made.status !== "created") {
      return refused(
        made.status === "invalid_name"
          ? `Der Name ist leer oder länger als ${BASE_NAME_MAX_LENGTH} Zeichen.`
          : "Dafür fehlt dir die Berechtigung.",
      );
    }
    baseId = made.base.id;
    refresh();
  }
  const result = await createBaseImport(
    current,
    baseId,
    input.format === "csv"
      ? { format: "csv", source }
      : { format: "qatlas-one-base" },
  );
  if (result.status === "created") {
    const { id, version } = result.import;
    return { status: "created", id, version, baseId };
  }
  if (result.status === "locked" || result.status === "restricted") {
    return refused(BASE_PROTECTED[result.status]);
  }
  return refused(
    result.status === "archived"
      ? ARCHIVED
      : "Dafür fehlt dir die Berechtigung, oder diese Base gibt es nicht mehr.",
  );
}

/** After the upload. The refusal is text, null when the worker takes over. */
export async function startReadingAction(
  importId: string,
  version: number,
): Promise<string | null> {
  const result = await requestBaseReading(await actor(), importId, version);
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
  await discardBaseImport(await actor(), importId, version);
}

/** How the columns of a CSV file are read. */
export async function columnsAction(
  _previous: BaseImportAnswer,
  form: FormData,
): Promise<BaseImportAnswer> {
  const result = await requestBaseReading(
    await actor(),
    field(form, "importId"),
    Number(field(form, "version")),
    csvRequest(form),
  );
  if (result.status !== "requested") {
    refresh();
    if (result.status === "invalid") {
      return error(germanReason(result.message));
    }
    return error(result.status === "not_found" ? GONE : CONFLICT);
  }
  redirect(
    importPath(
      form,
      field(form, "importId"),
      field(form, "target") || undefined,
    ),
  );
}

/** Sends the CSV table where it was chosen to go, once the file is read. */
export async function applyTargetAction(
  _previous: BaseImportAnswer,
  form: FormData,
): Promise<BaseImportAnswer> {
  const target = field(form, "target");
  const changed = await changeBaseMapping(
    await actor(),
    field(form, "importId"),
    {
      version: Number(field(form, "version")),
      entries: [
        {
          kind: "table",
          table: null,
          field: null,
          source: field(form, "source"),
          action: target === "neu" ? "new" : "existing",
          target: target === "neu" ? null : target,
          type: null,
        },
      ],
    },
  );
  if (changed.status !== "changed") {
    return error(
      changed.status === "invalid"
        ? "Die gewählte Tabelle geht hier nicht. Wähle sie in der Zuordnung."
        : CONFLICT,
    );
  }
  redirect(importPath(form, field(form, "importId")));
}

export async function mappingAction(
  _previous: BaseImportAnswer,
  form: FormData,
): Promise<BaseImportAnswer> {
  const current = await actor();
  const importId = field(form, "importId");
  const entries = mappingDecisions(form);
  let version = Number(field(form, "version"));
  if (entries.length > 0) {
    const changed = await changeBaseMapping(current, importId, {
      version,
      entries,
    });
    if (changed.status !== "changed") {
      refresh();
      switch (changed.status) {
        case "invalid": {
          const [, index] = changed.field.split(".");
          const entry = entries[Number(index)];
          const name = entry
            ? field(form, `label:${objectKey(entry)}`)
            : "Ein Eintrag";
          return error(
            `${name}: Dieses Ziel passt nicht, oder es ist schon vergeben.`,
          );
        }
        case "version_conflict":
          return error(CONFLICT);
        case "closed":
          return error("Der Import läuft schon. Die Zuordnung ist gesperrt.");
        case "not_read":
          return error("Die Datei ist noch nicht gelesen.");
        default:
          return error(GONE);
      }
    }
    version = changed.import.version;
  }
  if (field(form, "intent") !== "preview") {
    refresh();
    return { tone: "info", message: "Die Zuordnung ist gespeichert." };
  }
  const result = await requestBasePreview(current, importId, version);
  refresh();
  if (result.status !== "requested") {
    return error(result.status === "not_found" ? GONE : CONFLICT);
  }
  return { tone: "info", message: "Die Vorschau ist angefordert." };
}

/** Reading or preview again, after a failure or when it does not move. */
export async function retryAction(
  _previous: BaseImportAnswer,
  form: FormData,
): Promise<BaseImportAnswer> {
  const current = await actor();
  const request =
    field(form, "step") === "reading" ? requestBaseReading : requestBasePreview;
  const result = await request(
    current,
    field(form, "importId"),
    Number(field(form, "version")),
  );
  refresh();
  if (result.status === "requested") return null;
  return error(result.status === "not_found" ? GONE : CONFLICT);
}

const STALE =
  "Die Vorschau ist veraltet, weil sich der Import geändert hat. Lade die Seite neu, prüfe die Vorschau und starte erneut.";

/** Starts the execution, or goes on with one that stopped. */
export async function executeAction(
  _previous: BaseImportAnswer,
  form: FormData,
): Promise<BaseImportAnswer> {
  const current = await actor();
  const importId = field(form, "importId");
  const isResume = field(form, "resume") === "1";
  // The version rises while it executes: going on starts from the one that is stored now.
  const version = isResume
    ? ((await getBaseImport(current, importId))?.version ?? 0)
    : Number(field(form, "version"));
  const result = await requestBaseExecution(
    current,
    importId,
    version,
    isResume ? undefined : overwriteChoice(form),
  );
  if (result.status !== "requested") {
    refresh();
    return error(
      {
        not_found: GONE,
        not_previewed: STALE,
        version_conflict: STALE,
        invalid_choice: STALE,
        forbidden: "Überschreiben darf nur, wer diese Base verwaltet.",
        needs_manage:
          "Der Import legt Tabellen, Felder oder Optionen an. Das darf nur, wer die Base verwaltet.",
        already_chosen:
          "Der Import läuft schon mit einer Auswahl. Lade die Seite neu.",
        archived: ARCHIVED,
        ...BASE_PROTECTED,
      }[result.status],
    );
  }
  redirect(importPath(form, importId));
}

export async function discardAction(
  _previous: BaseImportAnswer,
  form: FormData,
): Promise<BaseImportAnswer> {
  const result = await discardBaseImport(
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
