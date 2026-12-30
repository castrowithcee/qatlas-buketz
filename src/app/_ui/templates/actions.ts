"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { BoardStateError } from "@/lib/boards/format";
import { StorageLimitError } from "@/lib/db/storage-limit";
import { discardCopies } from "@/lib/files";
import { ConversionError } from "@/lib/pages/collab";
import type { Heading } from "@/lib/pages/format/html";
import {
  COPY_MAX_BYTES,
  COPY_MAX_FILES,
  COPY_MAX_PAGES,
} from "@/lib/pages/rules";
import {
  changeTemplate,
  chooseUse,
  copiesOf,
  createFromTemplate,
  createPlace,
  deleteTemplate,
  getTemplate,
  getTemplateUse,
  listTemplates,
  listTemplateTasks,
  orderPlace,
  prepareFromTemplate,
  preparePlace,
  prepareReplacement,
  prepareTemplate,
  readTemplatePage,
  replaceTemplate,
  saveTemplate,
  switchBuiltIn,
  type PartOutline,
  type PlaceUseRefusal,
  type TemplateApp,
  type TemplateCursor,
  type TemplateTable,
  type TemplateTask,
} from "@/lib/templates";
import {
  isPlaceTemplate,
  TEMPLATE_DESCRIPTION_MAX_LENGTH,
  TEMPLATE_ENTRIES_MAX_BYTES,
  TEMPLATE_KINDS,
  TEMPLATE_MAX_APPS,
  TEMPLATE_MAX_BOARDS,
  TEMPLATE_MAX_ENTRIES,
  TEMPLATE_MAX_FIELDS,
  TEMPLATE_MAX_TASKS,
  TEMPLATE_NAME_MAX_LENGTH,
  TEMPLATE_PARTS,
  type Omitted,
  type TemplateKind,
  type TemplateUseFailure,
} from "@/lib/templates/rules";
import { PROJECT_NAME_MAX_LENGTH } from "@/lib/projects/name";
import { PAGE_LOCKED, PAGE_RESTRICTED } from "../page-locked";
import { STORAGE_LIMIT_MESSAGE } from "../storage-limit-text";
import { savedWithoutText } from "./words";

// What the interface does with templates. The operations check every right themselves.

type Refused = { status: "refused"; message: string };

const MESSAGES = {
  not_found:
    "Die Vorlage oder ihr Ziel gibt es nicht mehr, oder du siehst sie nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  built_in:
    "Eine mitgelieferte Vorlage lässt sich nicht ändern. Lege etwas aus ihr an und speichere es als eigene Vorlage.",
  totp_required: "Richte zuerst die Zwei-Faktor-Anmeldung ein.",
  source_gone:
    "Das Original gibt es nicht mehr, oder du siehst es nicht. Nichts wurde geändert.",
  too_many_pages: `Eine Vorlage hat höchstens ${COPY_MAX_PAGES} Seiten. Speichere sie ohne Unterseiten.`,
  unreadable:
    "Eine Seite ist zu groß, beschädigt oder mit einer neueren Version geschrieben. Nichts wurde gespeichert.",
  newer_format:
    "Die Vorlage wurde mit einer neueren Version gespeichert und lässt sich nicht lesen.",
  too_much_to_copy: `Es sind mehr als ${COPY_MAX_FILES} Dateien oder mehr als ${COPY_MAX_BYTES / 1_000_000} MB. Nichts wurde gespeichert.`,
  copy_failed: "Die Dateien ließen sich nicht kopieren. Versuche es erneut.",
  version_conflict:
    "Die Vorlage wurde inzwischen geändert. Lade die Seite neu und versuche es erneut.",
  invalid: `Der Name fehlt oder ist zu lang. Er hat höchstens ${TEMPLATE_NAME_MAX_LENGTH} Zeichen, die Beschreibung ${TEMPLATE_DESCRIPTION_MAX_LENGTH}.`,
  archived: "Der Ort ist archiviert und nimmt nichts Neues auf.",
  place_not_found: "Den Ort gibt es nicht mehr.",
  place_forbidden: "Dort darfst du nicht bearbeiten.",
  restricted: PAGE_RESTRICTED,
  locked: PAGE_LOCKED,
  unknown_parent: "Die übergeordnete Seite gibt es hier nicht mehr.",
  not_empty:
    "Die Seite hat inzwischen Inhalt. Nichts wurde geändert. Lege die Vorlage als neue Seite an.",
  wrong_kind: "Ein Board lässt sich nicht unter eine Seite legen.",
  invalid_title: "Der Titel ist leer oder zu lang.",
  copy_only: "Nichts wurde angelegt.",
  pages_unchangeable: "Die Dateien ließen sich nicht übernehmen.",
  busy: "Hier wird gerade viel geändert. Versuche es gleich noch einmal.",
  failed: "Der Inhalt ließ sich nicht umwandeln. Nichts wurde geändert.",
  damaged: "Ein Board ist beschädigt. Nichts wurde gespeichert.",
  too_many_tasks: `Eine Vorlage hat höchstens ${TEMPLATE_MAX_TASKS.toLocaleString("de-DE")} Aufgaben. Speichere ohne Aufgaben.`,
  too_many_boards: `Eine Vorlage hat höchstens ${TEMPLATE_MAX_BOARDS} Boards. Speichere ohne Boards.`,
  too_many_fields: `Eine Vorlage einer Base hat höchstens ${TEMPLATE_MAX_FIELDS.toLocaleString("de-DE")} Felder. Nichts wurde gespeichert.`,
  too_many_apps: `Eine Vorlage einer Base hat höchstens ${TEMPLATE_MAX_APPS} Apps. Nichts wurde gespeichert.`,
  too_many_entries: `Eine Tabelle hat mehr als ${TEMPLATE_MAX_ENTRIES.toLocaleString("de-DE")} Einträge. Nichts wurde gespeichert. Speichere die Vorlage ohne Einträge.`,
  entries_too_large: `Die Einträge sind zusammen größer als ${TEMPLATE_ENTRIES_MAX_BYTES / 1024 / 1024} MB. Nichts wurde gespeichert. Speichere die Vorlage ohne Einträge.`,
} as const;

const refused = (status: string): Refused => ({
  status: "refused",
  message: MESSAGES[status as keyof typeof MESSAGES] ?? MESSAGES.not_found,
});

async function asActor<T>(
  work: (actor: Actor) => Promise<T>,
): Promise<T | Refused> {
  const actor = await getSessionActor(await headers());
  if (!actor) return { status: "refused", message: SIGNED_OUT };
  try {
    return await work(actor);
  } catch (error) {
    if (error instanceof ConversionError) {
      return refused(error.code === "conversion_failed" ? "failed" : "busy");
    }
    if (error instanceof BoardStateError) return refused("damaged");
    if (error instanceof StorageLimitError) {
      return { status: "refused", message: STORAGE_LIMIT_MESSAGE };
    }
    throw error;
  }
}

const INCOMPLETE = "Die Anfrage ist unvollständig. Lade die Seite neu.";
const unreadInput = (): Refused => ({
  status: "refused",
  message: INCOMPLETE,
});

const SAVE = z.object({
  workspaceId: z.guid(),
  kind: z.enum(TEMPLATE_KINDS),
  id: z.guid(),
  name: z.string(),
  description: z.string(),
  withSubpages: z.boolean(),
  leavesOut: z.array(z.enum(TEMPLATE_PARTS)),
  withEntries: z.boolean(),
});

export async function saveTemplateAction(input: z.infer<typeof SAVE>) {
  const parsed = SAVE.safeParse(input);
  if (!parsed.success) return unreadInput();
  const { workspaceId, kind, id, ...rest } = parsed.data;
  const { withSubpages, leavesOut, withEntries, ...about } = rest;
  return asActor(async (actor) => {
    const prepared = await prepareTemplate(
      actor,
      { kind, id },
      { withSubpages, leavesOut, withEntries, workspaceId },
    );
    if (prepared.status === "too_many_pages" && isPlaceTemplate(kind)) {
      return {
        status: "refused" as const,
        message: `Eine Vorlage hat höchstens ${COPY_MAX_PAGES} Seiten. Speichere ohne Seiten.`,
      };
    }
    if (prepared.status !== "prepared") return refused(prepared.status);
    try {
      const result = await saveTemplate(actor, prepared, about);
      if (result.status !== "saved") return refused(result.status);
      refresh();
      const { template, hidden, omitted } = result;
      return { status: "done" as const, name: template.name, hidden, omitted };
    } finally {
      await discardCopies(actor, prepared.copies);
    }
  });
}

export type TemplateCard = {
  id: string;
  name: string;
  description: string;
  version: number;
  /** Comes with the app. */
  builtIn: boolean;
};

/** Twenty at a time. */
export async function listTemplatesAction(
  workspaceId: string,
  kind: TemplateKind,
  search: string,
  after: TemplateCursor | null,
) {
  return asActor(async (actor) => {
    const page = await listTemplates(actor, workspaceId, {
      limit: 20,
      after,
      search,
      kind,
    });
    if (!page) return refused("not_found");
    return {
      status: "ok" as const,
      next: page.next,
      items: page.items.map(
        ({ id, name, description, version, builtIn }): TemplateCard => ({
          id,
          name,
          description,
          version,
          builtIn,
        }),
      ),
    };
  });
}

export type TemplatePreview = {
  outline: PartOutline[];
  /** Of the topmost page. Bases and apps in it stay placeholders. */
  page?: { html: string; headings: Heading[] };
  /** Of a project: how many tasks it holds and the first of them. */
  tasks?: { count: number; items: TemplateTask[]; next: number | null };
  base?: { tables: TemplateTable[]; apps: TemplateApp[]; entries: number };
};

const TASKS_SHOWN = 20;

export async function previewTemplateAction(templateId: string) {
  return asActor(async (actor) => {
    const template = await getTemplate(actor, templateId);
    if (!template) return refused("not_found");
    const top = template.outline[0];
    // A project or teamspace may hold neither pages nor boards.
    if (!top && !isPlaceTemplate(template.kind)) return refused("not_found");
    const preview: TemplatePreview = { outline: template.outline };
    if (template.kind === "base") {
      const { structure: tables, appOutline: apps, entries } = template;
      preview.base = { tables, apps, entries };
    }
    if (template.kind === "project") {
      const first = await listTemplateTasks(actor, templateId, {
        limit: TASKS_SHOWN,
        after: null,
      });
      if (!first) return refused("not_found");
      preview.tasks = { count: template.tasks, ...first };
    }
    if (template.kind === "page" && top) {
      const read = await readTemplatePage(actor, templateId, top.id, "html", {
        embedded: true,
      });
      if (read.status !== "ok") return refused(read.status);
      preview.page = {
        html: new TextDecoder().decode(read.body),
        headings: read.headings ?? [],
      };
    }
    return { status: "ok" as const, ...preview };
  });
}

export async function templateTasksAction(templateId: string, after: number) {
  return asActor(async (actor) => {
    const page = await listTemplateTasks(actor, templateId, {
      limit: TASKS_SHOWN,
      after,
    });
    return page ? { status: "ok" as const, ...page } : refused("not_found");
  });
}

/** Why no project, teamspace or base came of a template. */
const MADE_NOTHING: Record<
  PlaceUseRefusal["status"] | TemplateUseFailure,
  string
> = {
  not_found: "Die Vorlage gibt es nicht mehr, oder du siehst sie nicht.",
  forbidden: MESSAGES.forbidden,
  invalid_name: "Der Name der Vorlage lässt sich nicht verwenden.",
  wrong_kind: "Aus dieser Vorlage entsteht hier nichts Neues.",
  unreadable: MESSAGES.newer_format,
  too_much_to_copy: `Es sind mehr als ${COPY_MAX_FILES} Dateien oder mehr als ${COPY_MAX_BYTES / 1_000_000} MB. Nichts wurde angelegt.`,
  copy_failed: MESSAGES.copy_failed,
  storage_limit_reached: STORAGE_LIMIT_MESSAGE,
  internal: "Beim Anlegen ist ein Fehler passiert. Versuche es erneut.",
};

const madeNothing = (reason: keyof typeof MADE_NOTHING): Refused => ({
  status: "refused",
  message: MADE_NOTHING[reason],
});

/** Makes a project or teamspace, or orders it from the worker when that takes long. */
export async function createPlaceAction(
  templateId: string,
  name: string,
  /** Of a base: into the own personal area. */
  personal = false,
) {
  const choice = { personal: personal === true };
  return asActor(async (actor) => {
    // A template may have a longer name than a place; no half of a character stays behind.
    const short = name
      .slice(0, PROJECT_NAME_MAX_LENGTH)
      .replace(/[\uD800-\uDBFF]$/, "");
    const size = await chooseUse(actor, templateId, short, choice);
    if (size.status === "large") {
      const ordered = await orderPlace(actor, templateId, short, choice);
      return ordered.status === "ordered"
        ? { status: "ordered" as const, useId: ordered.use.id }
        : madeNothing(ordered.status);
    }
    if (size.status !== "small") return madeNothing(size.status);
    const prepared = await preparePlace(actor, templateId, short, choice);
    if (prepared.status !== "prepared") return madeNothing(prepared.status);
    try {
      const result = await createPlace(actor, prepared);
      if (result.status !== "created") return madeNothing(result.status);
      refresh();
      const { id, omitted } = result;
      return { status: "created" as const, id, omitted };
    } finally {
      await discardCopies(actor, copiesOf(prepared));
    }
  });
}

/** How far the worker is with an order. */
export async function templateUseAction(
  useId: string,
): Promise<
  | { status: "pending" }
  | { status: "created"; id: string; omitted: Omitted[] }
  | Refused
> {
  return asActor(async (actor) => {
    const use = await getTemplateUse(actor, useId);
    if (!use) return madeNothing("not_found");
    if (use.status === "pending") return { status: "pending" as const };
    if (!use.result) return madeNothing(use.reason ?? "internal");
    refresh();
    const { id, omitted } = use.result;
    return { status: "created" as const, id, omitted };
  });
}

const PLACE = z.object({
  kind: z.enum(["project", "teamspace", "personal"]),
  id: z.guid(),
});
const TARGET = z.union([
  z.object({ pageId: z.guid() }),
  z.object({ place: PLACE, parentId: z.guid().nullable() }),
]);

export async function createFromTemplateAction(
  templateId: string,
  target: z.infer<typeof TARGET>,
) {
  const parsed = TARGET.safeParse(target);
  if (!parsed.success) return unreadInput();
  return asActor(async (actor) => {
    const prepared = await prepareFromTemplate(actor, templateId, parsed.data);
    if (prepared.status !== "prepared") return refused(prepared.status);
    try {
      const result = await createFromTemplate(actor, prepared);
      if (result.status !== "created") return refused(result.status);
      refresh();
      return { status: "created" as const, id: result.id };
    } finally {
      await discardCopies(actor, copiesOf(prepared));
    }
  });
}

export async function changeTemplateAction(
  templateId: string,
  change: { version: number; name: string; description: string },
) {
  return asActor(async (actor) => {
    const result = await changeTemplate(actor, templateId, change);
    if (result.status !== "changed") return refused(result.status);
    refresh();
    return { status: "done" as const };
  });
}

export async function replaceTemplateAction(
  templateId: string,
  version: number,
) {
  return asActor(async (actor) => {
    const prepared = await prepareReplacement(actor, templateId);
    if (prepared.status !== "prepared") return refused(prepared.status);
    try {
      const result = await replaceTemplate(
        actor,
        templateId,
        version,
        prepared,
      );
      if (result.status !== "replaced") return refused(result.status);
      refresh();
      const missing = savedWithoutText(result.hidden, result.omitted);
      return { status: "done" as const, missing };
    } finally {
      await discardCopies(actor, prepared.copies);
    }
  });
}

export async function deleteTemplateAction(
  templateId: string,
  version: number,
) {
  return asActor(async (actor) => {
    const result = await deleteTemplate(actor, templateId, version);
    if (result.status !== "deleted") return refused(result.status);
    refresh();
    return { status: "done" as const };
  });
}

export async function switchBuiltInAction(
  workspaceId: string,
  id: string,
  isOn: boolean,
) {
  return asActor(async (actor) => {
    const { status } = await switchBuiltIn(actor, workspaceId, {
      id,
      isOn: isOn === true,
    });
    if (status !== "changed") return refused(status);
    refresh();
    return { status: "done" as const };
  });
}
