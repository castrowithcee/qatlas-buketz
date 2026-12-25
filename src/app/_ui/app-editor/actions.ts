"use server";

import { headers } from "next/headers";
import { z } from "zod";
import {
  createAppPage,
  getAppEditor,
  getAppEditorDraft,
  getAppPublicationState,
  saveBaseAppDraft,
  type AppEditor,
} from "@/lib/apps";
import { APP_TEMPLATES, type AppPage } from "@/lib/apps/format";
import { getSessionActor } from "@/lib/auth/access";
import type { SaveAnswer } from "./session";

// What the editor of an app loads and stores. The operations check every right themselves.

const APP = z.object({ workspaceId: z.guid(), appId: z.guid() });
type App = z.infer<typeof APP>;

/** Null when the app is not there for the account, undefined when nobody is signed in. */
export async function loadAppEditorAction(
  input: App,
): Promise<AppEditor | null | undefined> {
  const actor = await getSessionActor(await headers());
  if (!actor) return undefined;
  const app = APP.safeParse(input);
  if (!app.success) return null;
  return getAppEditor(actor, app.data.workspaceId, app.data.appId);
}

const SAVE = APP.extend({
  baseId: z.guid(),
  version: z.int().min(1),
  // Judged by the operation.
  document: z.unknown(),
});

export async function saveAppDraftAction(
  input: z.infer<typeof SAVE>,
): Promise<SaveAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return { status: "signed_out" };
  const parsed = SAVE.safeParse(input);
  if (!parsed.success) return { status: "gone" };
  const { workspaceId, baseId, appId, version, document } = parsed.data;
  const result = await saveBaseAppDraft(actor, baseId, appId, {
    version,
    document,
  });
  switch (result.status) {
    case "invalid_document":
      return { status: "refused", gaps: [], issues: result.issues };
    case "invalid_bindings":
      return { status: "refused", gaps: result.gaps, issues: [] };
    case "archived":
      return { status: "archived" };
    case "not_found":
    case "forbidden":
      return { status: "gone" };
  }
  const draft = await getAppEditorDraft(actor, workspaceId, appId);
  if (!draft) return { status: "gone" };
  if (result.status !== "saved") return { status: "conflict", draft };
  const publication = await getAppPublicationState(actor, workspaceId, appId);
  return {
    status: "saved",
    version: result.draft.version,
    draft,
    ...(publication && { publication }),
  };
}

const PAGE = z.object({
  baseId: z.guid(),
  template: z.enum(APP_TEMPLATES),
  name: z.string().max(200),
  tableId: z.guid(),
});
export type CreatePageAnswer =
  | { status: "created"; page: AppPage }
  | {
      status:
        | "unknown_table"
        | "unfit_table"
        | "archived"
        | "locked"
        | "restricted"
        | "forbidden"
        | "signed_out"
        | "failed";
    };

/** A page from a template with the views it needs. It is in no draft yet. */
export async function createAppPageAction(
  input: z.infer<typeof PAGE>,
): Promise<CreatePageAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return { status: "signed_out" };
  const parsed = PAGE.safeParse(input);
  if (!parsed.success) return { status: "failed" };
  const { baseId, ...page } = parsed.data;
  const result = await createAppPage(actor, baseId, page);
  switch (result.status) {
    case "created":
      return result;
    case "not_found":
      return { status: "forbidden" };
    case "invalid_document":
      return { status: "failed" };
    default:
      return { status: result.status };
  }
}
