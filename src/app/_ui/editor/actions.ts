"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getSessionActor } from "@/lib/auth/access";
import {
  MAX_PREVIEW_ADDRESSES,
  readPreviewCards,
  requestPreviewCard,
  type CardResult,
  type LinkPreviewCard,
  type PreviewScope,
} from "@/lib/link-previews";
import { URL_MAX_LENGTH } from "@/lib/link-previews/protocol";
import {
  listMentionable,
  type MentionablePerson,
  type MentionPlace,
} from "@/lib/notifications";
import { WATCHED_KINDS } from "@/lib/notifications/rules";
import { readEntryTargetTitles } from "@/lib/bases";
import { readTargetTitles } from "@/lib/pages";
import { REFERENCE_KINDS } from "@/lib/pages/format/types";
import { readSharedTitles } from "@/lib/shares";
import { readProjectTargetTitles, readTaskTargetTitles } from "@/lib/tasks";
import { MAX_TITLES, type LoadTitles } from "./titles";

const TARGETS = z
  .array(
    z.object({
      kind: z.enum([
        ...REFERENCE_KINDS,
        "base",
        "app",
        "board",
        "account",
        "short_id",
      ]),
      id: z.string().max(64),
    }),
  )
  .max(MAX_TITLES);

async function load(
  read: typeof readTargetTitles,
  id: string,
  targets: Parameters<LoadTitles>[0],
): ReturnType<LoadTitles> {
  const actor = await getSessionActor(await headers());
  const asked = TARGETS.safeParse(targets);
  if (!actor || !asked.success) return [];
  return read(actor, String(id), asked.data);
}

/** Titles of those objects that the account may see from this page. */
export async function loadTitlesAction(
  pageId: string,
  targets: Parameters<LoadTitles>[0],
): ReturnType<LoadTitles> {
  return load(readTargetTitles, pageId, targets);
}

/** The same for a page that is shared with the account. */
export async function loadSharedTitlesAction(
  pageId: string,
  targets: Parameters<LoadTitles>[0],
): ReturnType<LoadTitles> {
  return load(readSharedTitles, pageId, targets);
}

/** The same for the description of a task. */
export async function loadTaskTitlesAction(
  taskId: string,
  targets: Parameters<LoadTitles>[0],
): ReturnType<LoadTitles> {
  return load(readTaskTargetTitles, taskId, targets);
}

/** The same for the description of a task that does not exist yet. */
export async function loadProjectTitlesAction(
  projectId: string,
  targets: Parameters<LoadTitles>[0],
): ReturnType<LoadTitles> {
  return load(readProjectTargetTitles, projectId, targets);
}

/** The same for the description of an entry of a base. */
export async function loadEntryTitlesAction(
  entryId: string,
  targets: Parameters<LoadTitles>[0],
): ReturnType<LoadTitles> {
  return load(readEntryTargetTitles, entryId, targets);
}

const SUGGESTIONS = 8;

/** Whom a text offers after "@". */
export async function mentionableAction(
  place: MentionPlace,
  name: string,
): Promise<MentionablePerson[]> {
  const actor = await getSessionActor(await headers());
  const at = MENTION_SCOPE.safeParse(place);
  if (!actor || !at.success) return [];
  const page = await listMentionable(actor, at.data, {
    name: String(name),
    limit: SUGGESTIONS,
    after: null,
  });
  return page?.items ?? [];
}

const SCOPE = z.object({
  kind: z.enum(["page", "task", "project"]),
  id: z.string().max(64),
});
const MENTION_SCOPE = SCOPE.extend({
  kind: z.enum([...WATCHED_KINDS, "chat_channel"]),
});
const PREVIEW_SCOPE = SCOPE.extend({
  kind: z.enum([...SCOPE.shape.kind.options, "workspace"]),
});
const ADDRESS = z.string().max(URL_MAX_LENGTH);
const ADDRESSES = z.array(ADDRESS).max(MAX_PREVIEW_ADDRESSES);

/**
 * The stored previews of foreign addresses that are written in the page, task or new task of the
 * project. Never fetches.
 */
export async function loadLinkPreviewsAction(
  scope: PreviewScope,
  addresses: string[],
): Promise<LinkPreviewCard[]> {
  const actor = await getSessionActor(await headers());
  const at = PREVIEW_SCOPE.safeParse(scope);
  const asked = ADDRESSES.safeParse(addresses);
  if (!actor || !at.success || !asked.success) return [];
  return readPreviewCards(actor, at.data, asked.data);
}

/** Asks for one preview, with `reload` anew. Limited per account. */
export async function requestLinkPreviewAction(
  scope: PreviewScope,
  address: string,
  reload = false,
): Promise<CardResult> {
  const actor = await getSessionActor(await headers());
  const at = PREVIEW_SCOPE.safeParse(scope);
  const url = ADDRESS.safeParse(address);
  if (!actor || !at.success) return { status: "not_found" };
  if (!url.success) return { status: "invalid" };
  return requestPreviewCard(actor, at.data, url.data, {
    reload: reload === true,
  });
}
