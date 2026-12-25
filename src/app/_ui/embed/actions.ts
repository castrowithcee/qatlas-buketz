"use server";

import { z } from "zod";
import { currentActor } from "@/app/(app)/own-workspaces";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import type { Actor } from "@/lib/auth/actor";
import {
  embedInPage,
  SHOWN_KINDS,
  takeFromPage,
  type EmbedRefusal,
  type EmbedResult,
  type ShownObject,
} from "@/lib/pages";
import { ConversionError } from "@/lib/pages/collab";
import { findPagesToEdit, type EmbedPage } from "@/lib/pages/embed-targets";

// Shows a board or a file on a page. The operations check every right themselves.

type Refused = { status: "refused"; message: string };

const OBJECT = z.object({ kind: z.enum(SHOWN_KINDS), id: z.guid() });
const PAGE = z.guid();
/** Of the block and of the paragraph behind it. */
const BLOCKS = z.array(z.string().max(64)).min(1).max(2);
const TEXT = z.string().max(500);

const GONE: Record<ShownObject["kind"], string> = {
  board: "Dieses Board gibt es nicht mehr, oder du siehst es nicht.",
  file: "Diese Datei gibt es nicht mehr, oder du siehst sie nicht.",
};
const MESSAGES: Record<
  Exclude<EmbedRefusal["status"], "not_found"> | "busy" | "invalid",
  string
> = {
  page_not_found: "Diese Seite gibt es nicht mehr, oder du siehst sie nicht.",
  forbidden: "Diese Seite darfst du nicht bearbeiten.",
  other_workspace: "Beide müssen zum selben Workspace gehören.",
  page_too_large: "Diese Seite ist zu groß, um noch etwas aufzunehmen.",
  not_possible:
    "Die Seite ließ sich nicht ändern. Lade neu und versuche es noch einmal.",
  busy: "Hier wird gerade viel geändert. Versuche es gleich noch einmal.",
  invalid: "Die Anfrage ist unvollständig. Lade die Seite neu.",
};

const refused = (message: string): Refused => ({ status: "refused", message });
const refuse = ({ status }: EmbedRefusal, { kind }: ShownObject) =>
  refused(status === "not_found" ? GONE[kind] : MESSAGES[status]);

async function asActor<T>(
  work: (actor: Actor) => Promise<T>,
): Promise<T | Refused> {
  const actor = await currentActor();
  if (!actor) return refused(SIGNED_OUT);
  try {
    return await work(actor);
  } catch (error) {
    if (error instanceof ConversionError) return refused(MESSAGES.busy);
    throw error;
  }
}

/** Puts the board or file at the end of the page. */
export async function embedAction(
  pageId: string,
  object: ShownObject,
): Promise<Extract<EmbedResult, { status: "embedded" }> | Refused> {
  const page = PAGE.safeParse(pageId);
  const what = OBJECT.safeParse(object);
  if (!page.success || !what.success) return refused(MESSAGES.invalid);
  return asActor(async (actor) => {
    const result = await embedInPage(actor, page.data, what.data);
    return result.status === "embedded" ? result : refuse(result, what.data);
  });
}

/** Takes back what embedAction put there. */
export async function takeBackAction(
  pageId: string,
  object: ShownObject,
  blocks: string[],
): Promise<{ status: "taken" | "gone" } | Refused> {
  const page = PAGE.safeParse(pageId);
  const what = OBJECT.safeParse(object);
  const which = BLOCKS.safeParse(blocks);
  if (!page.success || !what.success || !which.success) {
    return refused(MESSAGES.invalid);
  }
  return asActor(async (actor) => {
    const result = await takeFromPage(actor, page.data, what.data, which.data);
    return result.status === "taken" || result.status === "gone"
      ? result
      : refuse(result, what.data);
  });
}

/** The pages to choose from. Null when nobody is signed in any more. */
export async function findPagesAction(
  workspaceId: string,
  text: string,
): Promise<EmbedPage[] | null> {
  const asked = TEXT.safeParse(text);
  const actor = await currentActor();
  if (!actor || !asked.success) return null;
  return findPagesToEdit(actor, String(workspaceId), asked.data);
}
