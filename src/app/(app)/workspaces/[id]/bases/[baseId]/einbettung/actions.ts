"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { PAGE_LOCKED, PAGE_RESTRICTED } from "@/app/_ui/page-locked";
import { getSessionActor } from "@/lib/auth/access";
import {
  changeBasePageView,
  createBasePageView,
  createPageBase,
  previewPageBase,
  type ChangeBasePageViewResult,
  type PageBaseReaders,
} from "@/lib/bases";
import { BASE_NAME_MAX_LENGTH } from "@/lib/bases/rules";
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
  restricted: PAGE_RESTRICTED,
  locked: PAGE_LOCKED,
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

export type PageBaseAnswer =
  | { status: "done"; baseId: string; viewId?: string }
  /** The access is no longer what was confirmed. Nothing was created. */
  | { status: "changed"; readers: PageBaseReaders }
  | { status: "refused"; message: string };

const NEW_BASE_REFUSALS = {
  signed_out: "Du bist abgemeldet. Melde dich in einem neuen Tab wieder an.",
  not_found: "Diese Seite gibt es nicht mehr, oder du siehst sie nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  restricted: PAGE_RESTRICTED,
  locked: PAGE_LOCKED,
  invalid_name: `Der Name ist leer oder länger als ${BASE_NAME_MAX_LENGTH} Zeichen.`,
};
const refusedBase = (status: keyof typeof NEW_BASE_REFUSALS) => ({
  status: "refused" as const,
  message: NEW_BASE_REFUSALS[status],
});

/** Who would get access to a new base for the page. */
export async function previewPageBaseAction(
  pageId: string,
): Promise<
  | { status: "ok"; readers: PageBaseReaders }
  | { status: "refused"; message: string }
> {
  const actor = await actorNow();
  if (!actor) return refusedBase("signed_out");
  const { status, ...readers } = await previewPageBase(actor, String(pageId));
  return status === "ok"
    ? { status, readers: readers as PageBaseReaders }
    : refusedBase(status);
}

const NEW_BASE = z.object({
  pageId: z.uuid(),
  name: z.string().max(1_000),
  seen: z.string().max(100).nullable(),
});

/** Creates a base for the page, with a view for the place where it is going to stand. */
export async function createPageBaseAction(
  input: z.infer<typeof NEW_BASE>,
): Promise<PageBaseAnswer> {
  const actor = await actorNow();
  if (!actor) return refusedBase("signed_out");
  const asked = NEW_BASE.safeParse(input);
  if (!asked.success) return refusedBase("not_found");
  const { pageId, name, seen } = asked.data;
  const result = await createPageBase(actor, pageId, { name, seen });
  if (result.status === "readers_changed") {
    const now = await previewPageBaseAction(pageId);
    return now.status === "ok"
      ? { status: "changed", readers: now.readers }
      : now;
  }
  if (result.status !== "created") return refusedBase(result.status);
  const baseId = result.base.id;
  const made = await createBasePageView(actor, pageId, {
    baseId,
    tableId: result.tableId,
    presentation: "table",
    options: {},
  });
  // The base is in the navigation.
  refresh();
  return {
    status: "done",
    baseId,
    // Without one the block shows the table as it is.
    viewId: made.status === "created" ? made.view.id : undefined,
  };
}
