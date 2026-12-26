"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { PAGE_LOCKED, PAGE_RESTRICTED } from "@/app/_ui/page-locked";
import {
  changeBasePageForm,
  createBasePageForm,
  listFormTables,
  resolveBasePageForm,
  type BasePageForm,
  type FormTable,
} from "@/lib/apps";
import { formSettingsSchema } from "@/lib/apps/format";
import { getSessionActor } from "@/lib/auth/access";
import {
  listBaseButtons,
  searchEntriesByName,
  type BaseButton,
  type LinkChoices,
} from "@/lib/bases";
import { TEXT_VALUE_MAX_LENGTH } from "@/lib/fields/value";

/** Setting up what a block of a page shows of a base besides its entries: a form or a button. */

const actorNow = async () => getSessionActor(await headers());

export type FormSetupAnswer = {
  tables: FormTable[];
  /** Null for a new one, and for one that is gone. */
  stored: Pick<BasePageForm, "tableId" | "settings" | "version"> | null;
};

/** Null when the account does not see the base. */
export async function loadFormSetupAction(
  pageId: string,
  baseId: string,
  formId?: string,
): Promise<FormSetupAnswer | null> {
  const asked = z
    .tuple([z.uuid(), z.uuid(), z.string().optional()])
    .safeParse([pageId, baseId, formId]);
  const actor = await actorNow();
  if (!actor || !asked.success) return null;
  const [tables, found] = await Promise.all([
    listFormTables(actor, baseId),
    formId === undefined ? null : resolveBasePageForm(actor, pageId, formId),
  ]);
  if (!tables) return null;
  const { tableId, settings, version } = found?.stored ?? {};
  return {
    tables,
    stored:
      tableId && settings && version ? { tableId, settings, version } : null,
  };
}

const SAVE = z.object({
  pageId: z.uuid(),
  baseId: z.uuid(),
  tableId: z.uuid(),
  settings: formSettingsSchema,
  /** Without it a new one. */
  stored: z.object({ formId: z.uuid(), version: z.number().int() }).optional(),
});

export type SaveFormAnswer =
  { status: "done"; formId: string } | { status: "refused"; message: string };

const REFUSALS = {
  not_found: "Dieses Formular oder diese Seite gibt es nicht mehr.",
  forbidden: "Dafür fehlt dir das Recht, die Seite zu bearbeiten.",
  restricted: PAGE_RESTRICTED,
  locked: PAGE_LOCKED,
  unknown_table: "Diese Tabelle gibt es nicht mehr.",
  too_many: "Auf dieser Seite gibt es schon zu viele Formulare.",
  invalid_settings:
    "Das Formular nennt etwas, das die Tabelle nicht hat oder nicht zulässt. Prüfe Felder und Vorgaben.",
  version_conflict:
    "Das Formular wurde inzwischen geändert. Schließe das Fenster und öffne es neu, um den aktuellen Stand zu sehen.",
};

/** The answer names another form when the stored one came from another page with its block. */
export async function savePageFormAction(
  input: z.input<typeof SAVE>,
): Promise<SaveFormAnswer> {
  const actor = await actorNow();
  const asked = SAVE.safeParse(input);
  const refused = (status: keyof typeof REFUSALS): SaveFormAnswer => ({
    status: "refused",
    message: REFUSALS[status],
  });
  if (!actor) return refused("not_found");
  if (!asked.success) return refused("invalid_settings");
  const { pageId, baseId, tableId, settings, stored } = asked.data;
  const result = stored
    ? await changeBasePageForm(actor, pageId, stored.formId, {
        version: stored.version,
        settings,
      })
    : await createBasePageForm(actor, pageId, { baseId, tableId, settings });
  return "form" in result
    ? { status: "done", formId: result.form.id }
    : refused(result.status);
}

/** Null when the account does not see the base. */
export async function loadButtonsAction(
  baseId: string,
): Promise<BaseButton[] | null> {
  const actor = await actorNow();
  return actor && z.uuid().safeParse(baseId).success
    ? listBaseButtons(actor, baseId)
    : null;
}

export async function findEntriesAction(
  baseId: string,
  tableId: string,
  text: string,
): Promise<Pick<LinkChoices, "hits" | "more"> | null> {
  const actor = await actorNow();
  const asked = z.tuple([z.uuid(), z.uuid()]).safeParse([baseId, tableId]);
  return actor && asked.success
    ? searchEntriesByName(
        actor,
        ...asked.data,
        String(text).slice(0, TEXT_VALUE_MAX_LENGTH),
      )
    : null;
}
