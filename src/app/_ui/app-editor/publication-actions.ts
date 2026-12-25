"use server";

import { headers } from "next/headers";
import { z } from "zod";
import {
  getAppEditorDraft,
  getAppEditorVersion,
  listAppEditorVersions,
  previewAppPublication,
  publishAppFromEditor,
  restoreAppEditorVersion,
  type AppEditorDraft,
  type AppEditorVersion,
  type BaseAppVersion,
  type PreviewAppPublicationResult,
  type PublishFromEditorResult,
} from "@/lib/apps";
import { getSessionActor } from "@/lib/auth/access";

// Publishing from the editor of an app, and its earlier versions. The operations check every right themselves.

const APP = z.object({ workspaceId: z.guid(), appId: z.guid() });
type App = z.infer<typeof APP>;
const NUMBER = z.int().min(1);

const PREVIEW = APP.extend({ version: NUMBER });
const PUBLISH = PREVIEW.extend({ token: z.string().max(100) });
const LIST = APP.extend({ after: NUMBER.nullable() });
const VERSION = APP.extend({ number: NUMBER });
const RESTORE = VERSION.extend({ version: NUMBER });
const PAGE = 20;

type SignedOut = { status: "signed_out" };

/** The actor and the input, or what the action answers instead. */
async function read<T extends z.ZodType>(schema: T, input: unknown) {
  const actor = await getSessionActor(await headers());
  if (!actor) return { status: "signed_out" as const };
  const parsed = schema.safeParse(input);
  return parsed.success
    ? { status: "ok" as const, actor, data: parsed.data as z.infer<T> }
    : { status: "not_found" as const };
}

export async function previewAppPublicationAction(
  input: z.infer<typeof PREVIEW>,
): Promise<PreviewAppPublicationResult | SignedOut> {
  const found = await read(PREVIEW, input);
  if (found.status !== "ok") return found;
  const { workspaceId, appId, version } = found.data;
  return previewAppPublication(found.actor, workspaceId, appId, version);
}

export async function publishAppAction(
  input: z.infer<typeof PUBLISH>,
): Promise<PublishFromEditorResult | SignedOut> {
  const found = await read(PUBLISH, input);
  if (found.status !== "ok") return found;
  const { workspaceId, appId, version, token } = found.data;
  return publishAppFromEditor(found.actor, workspaceId, appId, {
    version,
    token,
  });
}

export async function listAppVersionsAction(
  input: App & { after: number | null },
): Promise<
  | { status: "ok"; items: BaseAppVersion[]; next: number | null }
  | { status: "not_found" }
  | SignedOut
> {
  const found = await read(LIST, input);
  if (found.status !== "ok") return found;
  const { workspaceId, appId, after } = found.data;
  return listAppEditorVersions(found.actor, workspaceId, appId, {
    limit: PAGE,
    after,
  });
}

export async function loadAppVersionAction(
  input: z.infer<typeof VERSION>,
): Promise<
  | { status: "ok"; version: AppEditorVersion }
  | { status: "not_found" }
  | SignedOut
> {
  const found = await read(VERSION, input);
  if (found.status !== "ok") return found;
  const { workspaceId, appId, number } = found.data;
  const version = await getAppEditorVersion(
    found.actor,
    workspaceId,
    appId,
    number,
  );
  return version ? { status: "ok", version } : { status: "not_found" };
}

export async function restoreAppVersionAction(
  input: z.infer<typeof RESTORE>,
): Promise<
  | { status: "restored" | "conflict"; draft: AppEditorDraft }
  | { status: "archived" | "not_found" }
  | SignedOut
> {
  const found = await read(RESTORE, input);
  if (found.status !== "ok") return found;
  const { workspaceId, appId, number, version } = found.data;
  const result = await restoreAppEditorVersion(
    found.actor,
    workspaceId,
    appId,
    number,
    { version },
  );
  if (result.status === "archived") return { status: "archived" };
  if (result.status !== "saved" && result.status !== "version_conflict") {
    return { status: "not_found" };
  }
  const draft = await getAppEditorDraft(found.actor, workspaceId, appId);
  if (!draft) return { status: "not_found" };
  return {
    status: result.status === "saved" ? "restored" : "conflict",
    draft,
  };
}
