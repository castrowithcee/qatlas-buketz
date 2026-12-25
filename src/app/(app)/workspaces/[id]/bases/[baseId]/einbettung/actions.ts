"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getSessionActor } from "@/lib/auth/access";
import {
  changeBasePageView,
  createBasePageView,
  type ChangeBasePageViewResult,
} from "@/lib/bases";
import { loadChoices, readShown, type BaseChoices } from "./load";

const actorNow = async () => getSessionActor(await headers());

/** Null when the account does not see the base. */
export async function loadBaseChoicesAction(
  baseId: string,
  tableId?: string,
): Promise<BaseChoices | null> {
  const actor = await actorNow();
  const asked = z.tuple([z.uuid(), z.uuid().optional()]);
  const read = asked.safeParse([baseId, tableId]);
  return actor && read.success ? loadChoices(actor, ...read.data) : null;
}

const SHOWN = {
  pageId: z.uuid(),
  baseId: z.uuid(),
  tableId: z.uuid(),
  /** Of the address of the table. */
  query: z.string().max(100_000),
};
const NEW = z.object(SHOWN);
const CHANGE = z.object({
  ...SHOWN,
  viewId: z.uuid(),
  version: z.number().int(),
});

export type PageViewAnswer =
  | { status: "done"; view: { id: string; version: number } }
  /** `isStale`: somebody else has changed the view. */
  | { status: "refused"; message: string; isStale?: boolean };

const REFUSALS = {
  not_found: "Diese Ansicht oder Seite gibt es nicht mehr.",
  forbidden: "Dafür fehlt dir das Recht, die Seite zu bearbeiten.",
  unknown_table: "Diese Tabelle gibt es nicht mehr.",
  too_many: "Auf dieser Seite gibt es schon zu viele eigene Ansichten.",
  invalid_options:
    "Die Anzeige nennt etwas, das es nicht mehr gibt. Sie gilt nur in deinem Fenster.",
  version_conflict:
    "Die Ansicht wurde inzwischen geändert. Du siehst den aktuellen Stand. Ändere sie erneut, wenn es noch passt.",
};
const refused = (status: keyof typeof REFUSALS): PageViewAnswer => ({
  status: "refused",
  message: REFUSALS[status],
  ...(status === "version_conflict" && { isStale: true }),
});
const answerTo = (result: ChangeBasePageViewResult): PageViewAnswer =>
  result.status === "created" || result.status === "changed"
    ? {
        status: "done",
        view: { id: result.view.id, version: result.view.version },
      }
    : refused(result.status);

/** Makes a view for one place on the page. */
export async function createPageViewAction(
  input: z.infer<typeof NEW>,
): Promise<PageViewAnswer> {
  const actor = await actorNow();
  const asked = NEW.safeParse(input);
  if (!actor || !asked.success) return refused("not_found");
  const { pageId, baseId, tableId, query } = asked.data;
  const shown = await readShown(actor, baseId, tableId, query);
  if (!shown) return refused("unknown_table");
  const { presentation, options } = shown;
  return answerTo(
    await createBasePageView(actor, pageId, {
      baseId,
      tableId,
      presentation,
      options,
    }),
  );
}

/** Changes such a view. The answer names another one when it came from another page with its block. */
export async function changePageViewAction(
  input: z.infer<typeof CHANGE>,
): Promise<PageViewAnswer> {
  const actor = await actorNow();
  const asked = CHANGE.safeParse(input);
  if (!actor || !asked.success) return refused("not_found");
  const { pageId, viewId, version, baseId, tableId, query } = asked.data;
  const shown = await readShown(actor, baseId, tableId, query);
  if (!shown) return refused("unknown_table");
  const { presentation, options } = shown;
  return answerTo(
    await changeBasePageView(actor, pageId, viewId, {
      version,
      presentation,
      options,
    }),
  );
}
