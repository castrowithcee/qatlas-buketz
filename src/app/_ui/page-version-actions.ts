"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import {
  getPageCreation,
  getPageView,
  listPageVersions,
  PAGE_TITLE_MAX_LENGTH,
  prepareNamedVersion,
  prepareRestoration,
  restorePageVersion,
  saveNamedVersion,
  type ContentRefusal,
  type PagePlace,
  type PageVersion,
} from "@/lib/pages";
import { ConversionError } from "@/lib/pages/collab";
import { VERSIONS_PER_PART } from "./page-version-part";

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

const placeOf = (form: FormData): PagePlace =>
  form.has("projectId")
    ? { kind: "project", id: field(form, "projectId") }
    : form.has("personalId")
      ? { kind: "personal", id: field(form, "personalId") }
      : { kind: "teamspace", id: field(form, "teamspaceId") };

const GONE = "Diese Seite oder Version gibt es hier nicht mehr.";
const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const BUSY =
  "Das geht gerade nicht, weil zu viel zu tun ist. Versuche es gleich noch einmal.";

/** The page of the form, which lies in its place and that in its workspace. */
async function asked(form: FormData) {
  const actor = await getSessionActor(await headers());
  if (!actor) return { message: SIGNED_OUT };
  const place = placeOf(form);
  const [creation, page] = await Promise.all([
    getPageCreation(actor, place),
    getPageView(actor, place, field(form, "pageId")),
  ]);
  if (creation?.workspaceId !== field(form, "workspaceId") || !page) {
    return { message: GONE };
  }
  return { actor, pageId: page.id };
}

export async function olderVersionsAction(
  pageId: string,
  after: number,
): Promise<{ items: PageVersion[]; next: number | null } | null> {
  const actor = await getSessionActor(await headers());
  if (!actor || !Number.isInteger(after)) return null;
  const list = await listPageVersions(actor, pageId, {
    descending: true,
    limit: VERSIONS_PER_PART,
    after,
  });
  return list.status === "ok" ? { items: list.items, next: list.next } : null;
}

export type VersionAnswer = {
  status: "done" | "refused";
  message: string;
  /** Of the content after a restoration. */
  revision?: number;
} | null;

const refused = (message: string): VersionAnswer => ({
  status: "refused",
  message,
});

export async function saveVersionAction(
  _previous: VersionAnswer,
  form: FormData,
): Promise<VersionAnswer> {
  const request = await asked(form);
  if (!request.actor) return refused(request.message);
  const { actor, pageId } = request;
  try {
    const prepared = await prepareNamedVersion(
      actor,
      pageId,
      field(form, "name"),
    );
    if (prepared.status === "invalid") {
      return refused(
        `Der Name fehlt oder ist länger als ${PAGE_TITLE_MAX_LENGTH} Zeichen.`,
      );
    }
    if (prepared.status !== "prepared") {
      return refused(prepared.status === "forbidden" ? FORBIDDEN : GONE);
    }
    const saved = await saveNamedVersion(actor, pageId, prepared.version);
    if (saved.status !== "saved") {
      return refused(saved.status === "forbidden" ? FORBIDDEN : GONE);
    }
    refresh();
    return {
      status: "done",
      message: `Version „${saved.version.name}“ gesichert.`,
    };
  } catch (error) {
    if (error instanceof ConversionError) return refused(BUSY);
    throw error;
  }
}

function restoreRefusal(refusal: ContentRefusal): VersionAnswer {
  switch (refusal.status) {
    case "not_found":
      return refused(GONE);
    case "forbidden":
      return refused(FORBIDDEN);
    case "revision_expired":
    case "unknown_revision":
      return refused(
        "Der angezeigte Stand ist zu alt. Nichts wurde überschrieben. Lade die Seite neu und stelle dann erneut wieder her.",
      );
    case "refused":
      if (refusal.error.code === "block_conflict") {
        return refused(
          "Inzwischen wurden dieselben Bausteine geändert. Nichts wurde überschrieben. Lade die Seite neu, sieh dir den aktuellen Stand an und stelle dann erneut wieder her.",
        );
      }
  }
  return refused(
    "Diese Version lässt sich nicht wiederherstellen. Nichts wurde geändert.",
  );
}

export async function restoreVersionAction(
  _previous: VersionAnswer,
  form: FormData,
): Promise<VersionAnswer> {
  const request = await asked(form);
  if (!request.actor) return refused(request.message);
  const { actor, pageId } = request;
  try {
    const prepared = await prepareRestoration(
      actor,
      pageId,
      Number(field(form, "number")),
      Number(field(form, "revision")),
    );
    if (prepared.status !== "prepared") return restoreRefusal(prepared);
    const result = await restorePageVersion(
      actor,
      pageId,
      prepared.restoration,
    );
    if (result.status !== "restored") return restoreRefusal(result);
    refresh();
    const merged = result.merged.length;
    return {
      status: "done",
      revision: result.page.revision,
      message: `Die Version ist wiederhergestellt. Der vorherige Stand bleibt als Version erhalten.${
        merged > 0
          ? ` Bausteine, die inzwischen auch jemand anderes geändert hat, wurden zusammengeführt (${merged}). Prüfe die Seite.`
          : ""
      }`,
    };
  } catch (error) {
    if (error instanceof ConversionError) return refused(BUSY);
    throw error;
  }
}
