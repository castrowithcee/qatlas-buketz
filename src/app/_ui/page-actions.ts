"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { pagePath, SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  createPage,
  getPageCreation,
  PAGE_TITLE_MAX_LENGTH,
  type PagePlace,
} from "@/lib/pages";

// The page actions of every kind of place. The hidden inputs name the place, and the operations
// treat an id of another kind as unknown.

export type NewPageState = {
  /** Counts the refusals, so that the form is filled again with what was entered. */
  attempt: number;
  message: string;
  title: string;
  type: string;
} | null;

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

const placeOf = (form: FormData): PagePlace =>
  form.has("projectId")
    ? { kind: "project", id: field(form, "projectId") }
    : { kind: "teamspace", id: field(form, "teamspaceId") };

const REFUSED = {
  not_found: "Diesen Ort gibt es nicht mehr, oder du siehst ihn nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  archived: "Dieser Ort ist archiviert und nimmt keine Seiten auf.",
} as const;
const INVALID: Record<string, string> = {
  title: `Der Titel fehlt oder ist länger als ${PAGE_TITLE_MAX_LENGTH} Zeichen.`,
  type: "Diesen Seitentyp gibt es hier nicht mehr. Wähle einen anderen.",
  parentId:
    "Die Seite, unter der die neue liegen soll, gibt es hier nicht mehr.",
};

export async function createPageAction(
  previous: NewPageState,
  form: FormData,
): Promise<NewPageState> {
  const actor = await getSessionActor(await headers());
  if (!actor) redirect(SIGN_IN_PATH);
  const place = placeOf(form);
  const workspaceId = field(form, "workspaceId");
  const entered = { title: field(form, "title"), type: field(form, "type") };
  const refused = (message: string): NewPageState => ({
    attempt: (previous?.attempt ?? 0) + 1,
    message,
    ...entered,
  });
  const creation = await getPageCreation(actor, place);
  if (creation?.workspaceId !== workspaceId) return refused(REFUSED.not_found);
  const result = await createPage(actor, place, {
    ...entered,
    parentId: field(form, "parentId") || null,
  });
  switch (result.status) {
    case "created":
      refresh();
      redirect(pagePath(workspaceId, place, result.page.id));
    case "invalid":
      return refused(INVALID[result.field] ?? INVALID.title!);
    // Only a page with content can name one.
    case "unknown_target":
      return refused(REFUSED.not_found);
    default:
      return refused(REFUSED[result.status]);
  }
}
