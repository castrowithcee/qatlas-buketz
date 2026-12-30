"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import {
  COLORS,
  ENTRY_NAME_MAX_LENGTH,
  normalizeEntryName,
} from "@/lib/catalogs/rules";
import {
  createField,
  createOption,
  FIELD_TYPES,
  hasOptions,
  listPageFields,
  type PageField,
} from "@/lib/fields";
import { getPageCreation } from "@/lib/pages";
import { message } from "./field-actions";
import { fieldTexts, readFieldValue } from "./field-value";
import { INCOMPLETE, PAGE_AT, refused, savePageValue } from "./page-value";
import type { SaveAnswer } from "./use-save";
import { valueReason } from "./value-reason";

const VALUE = z.object({
  ...PAGE_AT,
  fieldId: z.guid(),
  value: z.array(z.string()),
  /** The value that this one replaces. */
  base: z.array(z.string()),
});

/** Gives a page this value of a custom field, none without any text. Several options are sorted in and out. */
export async function savePageFieldAction(
  input: z.infer<typeof VALUE>,
): Promise<SaveAnswer<string[]>> {
  const parsed = VALUE.safeParse(input);
  if (!parsed.success) return refused(INCOMPLETE);
  const { fieldId, value, base, ...at } = parsed.data;
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const found = await listPageFields(actor, at.pageId, { ids: [fieldId] });
  const field = found?.items[0];
  if (!field) {
    return refused(
      "Diese Seite oder dieses Feld gibt es nicht mehr, oder du siehst es nicht mehr.",
    );
  }
  const answer = await savePageValue<string[]>(
    { ...at, value: value.sort(), base: base.sort() },
    {
      valueOf: ({ customFields }) =>
        fieldTexts(customFields[field.id] ?? null).sort(),
      changeOf: (texts) => ({
        customFields: { [field.id]: readFieldValue(field.type, texts) },
      }),
      changed: () =>
        `Jemand hat „${field.name}“ inzwischen geändert. Deine Eingabe ist noch nicht gespeichert.`,
      invalid: field.selectable
        ? `${valueReason(field.type, value)} Deine Eingabe ist nicht gespeichert.`
        : "Dieses Feld lässt sich hier nicht mehr setzen, nur noch entfernen. Deine Eingabe ist nicht gespeichert.",
    },
  );
  // Brings what the field is now, and what somebody else has set.
  if (answer.status === "refused") refresh();
  return answer;
}

const NEW_FIELD = z.object({
  ...PAGE_AT,
  name: z.string(),
  type: z.enum(FIELD_TYPES),
  /** Names of the options, for a type that has some. */
  options: z.array(z.string()).max(500),
  scope: z.enum(["project", "workspace"]),
});

const FORBIDDEN =
  "Dafür fehlt dir die Berechtigung. Wende dich an einen Verwalter des Projekts oder einen Admin des Workspace.";

/** Defines a custom field for the project of the page or for the workspace. The page gets no value yet. */
export async function createPageFieldAction(
  input: z.infer<typeof NEW_FIELD>,
): Promise<
  | {
      status: "created";
      field: PageField;
      /** What did not work out. */
      note?: string;
    }
  | { status: "refused"; message: string }
> {
  const no = (message: string) => ({ status: "refused" as const, message });
  const parsed = NEW_FIELD.safeParse(input);
  if (!parsed.success) return no(INCOMPLETE);
  const { place, pageId, type, scope, ...asked } = parsed.data;
  const actor = await getSessionActor(await headers());
  if (!actor) return no(SIGNED_OUT);
  const workspaceId = (await getPageCreation(actor, place))?.workspaceId;
  const isOfProject = scope === "project";
  if (!workspaceId || (isOfProject && place.kind !== "project")) {
    return no(message("not_found", FORBIDDEN));
  }
  const names = hasOptions(type)
    ? asked.options.filter((name) => name.trim()).map(normalizeEntryName)
    : [];
  if (names.includes(null)) {
    return no(
      `Eine Option ist länger als ${ENTRY_NAME_MAX_LENGTH} Zeichen. Kürze sie.`,
    );
  }
  if (hasOptions(type) && names.length === 0) {
    return no("Nenne mindestens eine Option.");
  }
  const created = await createField(actor, workspaceId, {
    ...{ name: asked.name, type },
    projectId: isOfProject ? place.id : null,
  });
  if (created.status !== "created") {
    return no(message(created.status, FORBIDDEN));
  }
  const { id, name } = created.field;
  let isWhole = true;
  for (const [at, option] of [...new Set(names)].entries()) {
    const { status } = await createOption(actor, workspaceId, id, {
      name: option!,
      // The first color is the one without any.
      color: COLORS[1 + (at % (COLORS.length - 1))]!,
    });
    if (status !== "created") isWhole = false;
  }
  refresh();
  const field = (await listPageFields(actor, pageId, { ids: [id] }))?.items[0];
  if (!field) {
    return no(
      `„${name}“ ist angelegt. Diese Seite gibt es aber nicht mehr, oder du siehst sie nicht mehr.`,
    );
  }
  return {
    status: "created",
    field,
    ...(!isWhole && {
      note: `„${name}“ ist angelegt, aber nicht mit allen Optionen. Ergänze sie in den Einstellungen.`,
    }),
  };
}
