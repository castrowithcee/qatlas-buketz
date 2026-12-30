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
  copiesOf,
  createFromTemplate,
  deleteTemplate,
  getTemplate,
  listTemplates,
  prepareFromTemplate,
  prepareReplacement,
  prepareTemplate,
  readTemplatePage,
  replaceTemplate,
  saveTemplate,
  type PartOutline,
  type TemplateCursor,
} from "@/lib/templates";
import {
  TEMPLATE_DESCRIPTION_MAX_LENGTH,
  TEMPLATE_KINDS,
  TEMPLATE_NAME_MAX_LENGTH,
  type TemplateKind,
} from "@/lib/templates/rules";
import { PAGE_LOCKED, PAGE_RESTRICTED } from "../page-locked";
import { STORAGE_LIMIT_MESSAGE } from "../storage-limit-text";

// What the interface does with templates. The operations check every right themselves.

type Refused = { status: "refused"; message: string };

const MESSAGES = {
  not_found:
    "Die Vorlage oder ihr Ziel gibt es nicht mehr, oder du siehst sie nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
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
});

export async function saveTemplateAction(input: z.infer<typeof SAVE>) {
  const parsed = SAVE.safeParse(input);
  if (!parsed.success) return unreadInput();
  const { workspaceId, kind, id, withSubpages, ...about } = parsed.data;
  return asActor(async (actor) => {
    const prepared = await prepareTemplate(
      actor,
      { kind, id },
      { withSubpages, workspaceId },
    );
    if (prepared.status !== "prepared") return refused(prepared.status);
    try {
      const result = await saveTemplate(actor, prepared, about);
      if (result.status !== "saved") return refused(result.status);
      refresh();
      return { status: "done" as const, name: result.template.name };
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
        ({ id, name, description, version }): TemplateCard => ({
          id,
          name,
          description,
          version,
        }),
      ),
    };
  });
}

export type TemplatePreview = {
  outline: PartOutline[];
  /** Of the topmost page. Bases and apps in it stay placeholders. */
  page?: { html: string; headings: Heading[] };
};

export async function previewTemplateAction(templateId: string) {
  return asActor(async (actor) => {
    const template = await getTemplate(actor, templateId);
    const top = template?.outline[0];
    if (!template || !top) return refused("not_found");
    const preview: TemplatePreview = { outline: template.outline };
    if (template.kind === "page") {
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
      return { status: "done" as const };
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
