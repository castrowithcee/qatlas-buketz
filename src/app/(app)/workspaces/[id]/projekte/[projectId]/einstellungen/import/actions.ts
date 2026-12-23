"use server";

import { randomUUID } from "node:crypto";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { csvImportSchema } from "@/lib/api/endpoints/uebernahme";
import { getSessionActor } from "@/lib/auth/access";
import { projectImportPath, SIGN_IN_PATH } from "@/lib/auth/routes";
import { hasProjectPermission } from "@/lib/permissions";
import {
  analyzeCsv,
  changeMapping,
  convertCsv,
  createImport,
  CSV_DELIMITERS,
  CsvError,
  decodeCsv,
  discardImport,
  getImport,
  IMPORT_FORMAT_VERSION,
  IMPORT_MAX_BYTES,
  importFormatSchema,
  refusedImport,
  requestExecution,
  requestPreview,
  type CsvDelimiter,
} from "@/lib/import";
import { changedDecisions, csvOptionsOf } from "./form-values";
import { germanReason, placeOf } from "./messages";

export type Analysis = ReturnType<typeof analyzeCsv>;
export type UploadState = {
  message?: string;
  /** Of the CSV file that was checked last. */
  analysis?: Analysis;
} | null;
export type ImportFormState = {
  tone: "info" | "error";
  message: string;
  /** The choices by input name, kept in the form after a refusal. */
  entered?: Record<string, string>;
} | null;

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const GONE = "Diesen Import gibt es nicht mehr. Lade die Seite neu.";
const CONFLICT =
  "Jemand hat den Import inzwischen geändert. Prüfe die Werte und speichere erneut.";
const EXECUTING = "Der Import läuft bereits. Die Zuordnung ist gesperrt.";

/** Reads the file, checks a CSV file or creates the import and goes to it. */
export async function uploadAction(
  previous: UploadState,
  form: FormData,
): Promise<UploadState> {
  const current = await actor();
  const workspaceId = field(form, "workspaceId");
  const projectId = field(form, "projectId");
  const fail = (message: string): UploadState => ({
    message,
    analysis: previous?.analysis,
  });
  if (await refusedImport(current, projectId)) return { message: FORBIDDEN };
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return fail("Wähle eine Datei.");
  }
  if (file.size > IMPORT_MAX_BYTES) {
    return fail(
      `Die Datei ist größer als ${IMPORT_MAX_BYTES / 1024 / 1024} MB. Teile sie in mehrere Importe.`,
    );
  }
  let created;
  try {
    const content = decodeCsv(new Uint8Array(await file.arrayBuffer()));
    if (
      file.name.toLowerCase().endsWith(".json") ||
      content.trimStart().startsWith("{")
    ) {
      let json: unknown;
      try {
        json = JSON.parse(content);
      } catch {
        return { message: "Die Datei ist kein gültiges JSON." };
      }
      const version = (json as { formatVersion?: unknown } | null)
        ?.formatVersion;
      if (version !== IMPORT_FORMAT_VERSION) {
        return {
          message: `Die Datei hat nicht die Formatversion ${IMPORT_FORMAT_VERSION} des offenen Formats.`,
        };
      }
      const parsed = importFormatSchema.safeParse(json);
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!;
        return {
          message: `${placeOf(issue.path)}: ${germanReason(issue.message)}`,
        };
      }
      created = await createImport(current, projectId, parsed.data);
    } else if (field(form, "intent") !== "create") {
      const delimiter = CSV_DELIMITERS.find(
        (d) => d === field(form, "delimiter"),
      ) as CsvDelimiter | undefined;
      return { analysis: analyzeCsv(content, delimiter) };
    } else {
      const options = csvImportSchema
        .omit({ file: true })
        .safeParse(csvOptionsOf(form));
      if (!options.success) {
        return fail(
          options.error.issues[0]!.path[0] === "timeZone"
            ? "Diese Zeitzone gibt es nicht. Ein Beispiel ist Europe/Berlin."
            : "Prüfe die Zuordnung der Spalten und die Einstellungen.",
        );
      }
      if (!options.data.source.trim()) return fail("Nenne die Quelle.");
      const converted = convertCsv(
        content,
        options.data,
        () => `row-${randomUUID()}`,
      );
      created = await createImport(
        current,
        projectId,
        converted.file,
        converted.csv,
      );
    }
  } catch (error) {
    if (!(error instanceof CsvError)) throw error;
    return fail(germanReason(error.message));
  }
  if (created.status !== "created") return { message: FORBIDDEN };
  redirect(projectImportPath(workspaceId, projectId, created.import.id));
}

/** Saves the changed choices, then goes to another page of them or asks for the preview. */
export async function mappingAction(
  _previous: ImportFormState,
  form: FormData,
): Promise<ImportFormState> {
  const current = await actor();
  const importId = field(form, "importId");
  const intent = field(form, "intent");
  const entered = Object.fromEntries(
    [...form.keys()]
      .filter((name) => name.startsWith("target."))
      .map((name) => [name, field(form, name)]),
  );
  const refused = (message: string): ImportFormState => ({
    tone: "error",
    message,
    entered,
  });
  const MESSAGES = {
    not_found: GONE,
    executing: EXECUTING,
    version_conflict: CONFLICT,
  };
  let version = Number(field(form, "version"));
  const entries = changedDecisions(form);
  if (entries.length > 0) {
    const result = await changeMapping(current, importId, { version, entries });
    if (result.status === "invalid") {
      return refused(
        "Diese Zuordnung geht nicht. Ein Feld darf nur einmal belegt sein, und Auswahlwerte gehören zum gewählten Feld. Lade die Seite neu.",
      );
    }
    if (result.status !== "changed") {
      refresh();
      return refused(MESSAGES[result.status]);
    }
    version = result.import.version;
  }
  const page = /^page:(\d+)$/.exec(intent)?.[1];
  if (page) {
    redirect(
      `${projectImportPath(field(form, "workspaceId"), field(form, "projectId"), importId)}?seite=${page}`,
    );
  }
  if (intent !== "preview") {
    refresh();
    return { tone: "info", message: "Die Zuordnung ist gespeichert." };
  }
  const result = await requestPreview(current, importId, version);
  refresh();
  if (result.status !== "requested") return refused(MESSAGES[result.status]);
  return { tone: "info", message: "Die Vorschau ist angefordert." };
}

const STALE =
  "Die Vorschau ist veraltet, weil sich der Import geändert hat. Lade die Seite neu, prüfe die Vorschau und starte erneut.";
const NEEDS_MANAGER = "Überschreiben darf nur ein Projektverwalter.";

/**
 * Starts the execution, or goes on with one that stopped. A refusal keeps the page as it is, so that
 * the message and the chosen tasks stay. Without overwriting nothing is chosen.
 */
export async function executeAction(
  _previous: ImportFormState,
  form: FormData,
): Promise<ImportFormState> {
  const current = await actor();
  const importId = field(form, "importId");
  const refused = (message: string): ImportFormState => ({
    tone: "error",
    message,
  });
  const job = await getImport(current, importId);
  if (!job) return refused(GONE);
  const chosen = form.getAll("chosen").map(String);
  const overwrite =
    form.get("all") !== null
      ? "different"
      : chosen.length > 0
        ? chosen
        : undefined;
  if (
    overwrite &&
    !(await hasProjectPermission(current, job.projectId, "project.manage"))
  ) {
    return refused(NEEDS_MANAGER);
  }
  const result = await requestExecution(
    current,
    importId,
    Number(field(form, "version")),
    overwrite,
  );
  if (result.status !== "requested") {
    return refused(
      {
        not_found: GONE,
        not_previewed: STALE,
        version_conflict: STALE,
        invalid_choice: STALE,
        forbidden: NEEDS_MANAGER,
        already_chosen:
          "Der Import läuft schon mit einer Auswahl. Lade die Seite neu.",
      }[result.status],
    );
  }
  redirect(
    projectImportPath(field(form, "workspaceId"), job.projectId, importId),
  );
}

export async function discardAction(
  _previous: ImportFormState,
  form: FormData,
): Promise<ImportFormState> {
  const result = await discardImport(
    await actor(),
    field(form, "importId"),
    Number(field(form, "version")),
  );
  if (result.status !== "discarded") {
    refresh();
    return {
      tone: "error",
      message:
        result.status === "not_found"
          ? GONE
          : "Jemand hat den Import inzwischen geändert. Versuche es erneut.",
    };
  }
  redirect(
    projectImportPath(field(form, "workspaceId"), field(form, "projectId")),
  );
}
