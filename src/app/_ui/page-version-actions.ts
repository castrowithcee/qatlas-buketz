"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import {
  getPageCreation,
  getPageView,
  PAGE_TITLE_MAX_LENGTH,
  prepareNamedVersion,
  prepareRestoration,
  restorePageVersion,
  saveNamedVersion,
  type ContentRefusal,
} from "@/lib/pages";
import { ConversionError } from "@/lib/pages/collab";
import type { HistoryFilter, HistoryPart } from "./history/items";
import { numberOf } from "./history/items";
import type { VersionPart } from "./history/version-choice";
import { pageHistory, versionOptions } from "./page-history-data";
import { PAGE_LOCKED, PAGE_RESTRICTED } from "./page-locked";
import type { PageAddress } from "./page-version-forms";

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

const GONE = "Diese Seite oder Fassung gibt es hier nicht mehr.";
const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const BUSY =
  "Das geht gerade nicht, weil zu viel zu tun ist. Versuche es gleich noch einmal.";

/** The page of an address, which lies in its place and that in its workspace. */
async function pageAt({ workspaceId, place, pageId }: PageAddress) {
  const actor = await getSessionActor(await headers());
  if (!actor) return { message: SIGNED_OUT };
  const [creation, page] = await Promise.all([
    getPageCreation(actor, place),
    getPageView(actor, place, pageId),
  ]);
  if (creation?.workspaceId !== workspaceId || !page) return { message: GONE };
  return { actor, workspaceId, pageId: page.id };
}

const asked = (form: FormData) =>
  pageAt({
    workspaceId: field(form, "workspaceId"),
    place: form.has("projectId")
      ? { kind: "project", id: field(form, "projectId") }
      : form.has("personalId")
        ? { kind: "personal", id: field(form, "personalId") }
        : { kind: "teamspace", id: field(form, "teamspaceId") },
    pageId: field(form, "pageId"),
  });

/** The entries of the history before the one with the number `after`; null when they cannot be read. */
export async function olderPageHistoryAction(
  address: PageAddress,
  filter: HistoryFilter,
  after: string,
): Promise<HistoryPart | null> {
  const number = numberOf(after);
  if (number === null) return null;
  const { actor, workspaceId, pageId } = await pageAt(address);
  return actor ? pageHistory(actor, workspaceId, pageId, filter, number) : null;
}

/** The versions before the one with the number `after`; null when they cannot be read. */
export async function olderPageVersionsAction(
  address: PageAddress,
  after: string,
): Promise<VersionPart | null> {
  const number = numberOf(after);
  if (number === null) return null;
  const { actor, pageId } = await pageAt(address);
  return actor ? versionOptions(actor, pageId, number) : null;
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
      message: `Fassung „${saved.version.name}“ gesichert.`,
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
    case "restricted":
      return refused(PAGE_RESTRICTED);
    case "locked":
      return refused(PAGE_LOCKED);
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
    "Diese Fassung lässt sich nicht wiederherstellen. Nichts wurde geändert.",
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
      message: `Die Fassung ist wiederhergestellt. Der vorherige Stand bleibt als Fassung erhalten.${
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
