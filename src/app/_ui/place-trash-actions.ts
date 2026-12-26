"use server";

import { BASE_PROTECTED } from "./base-locked";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { entryTime } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import {
  personalPath,
  workspaceBasesPath,
  workspaceProjectsPath,
  workspaceTeamspacesPath,
} from "@/lib/auth/routes";
import { getBase, type ShownOn } from "@/lib/bases";
import type { TeamPlaceKind } from "@/lib/permissions";
import {
  deletePlace,
  previewPlaceDeletion,
  restorePlace,
  type PlaceContents,
} from "@/lib/places";
import { getProject } from "@/lib/projects";
import { countGuestLinks } from "@/lib/shares";
import { getTeamspace } from "@/lib/teamspaces";

const placeSchema = z.object({
  kind: z.enum(["project", "teamspace", "base"]),
  id: z.guid(),
});
const restorationSchema = placeSchema.extend({ version: z.int().positive() });
const deletionSchema = restorationSchema.extend({
  name: z.string(),
  leaves: z.boolean(),
});

type PlaceOverview = {
  workspaceId: string;
  name: string;
  version: number;
  /** Of a project or base in a personal area. */
  personalAreaId?: string | null;
};

const inArea =
  (others: (workspaceId: string) => string) =>
  ({ workspaceId, personalAreaId }: PlaceOverview) =>
    personalAreaId
      ? personalPath(workspaceId, personalAreaId)
      : others(workspaceId);

const KINDS: Record<
  TeamPlaceKind,
  {
    read: (actor: Actor, id: string) => Promise<PlaceOverview | null>;
    /** Where the others of the kind are. */
    overview: (place: PlaceOverview) => string;
  }
> = {
  project: {
    read: getProject,
    overview: inArea(workspaceProjectsPath),
  },
  teamspace: {
    read: getTeamspace,
    overview: ({ workspaceId }) => workspaceTeamspacesPath(workspaceId),
  },
  base: {
    read: getBase,
    overview: inArea(workspaceBasesPath),
  },
};

const NAMES = { project: "Projekt", teamspace: "Teamspace", base: "Base" };

export type DeletionRefusal = {
  status: "refused";
  message: string;
  /** What another attempt has to be based on. */
  now?: { name: string; version: number };
};
export type DeletionPreview = {
  status: "ok";
  contents: PlaceContents;
  shownOn: ShownOn | null;
  /** To its boards, which end for good. */
  guestLinks: number;
  /** Null: without an end. */
  until: string | null;
};

const refused = (
  message: string,
  now?: DeletionRefusal["now"],
): DeletionRefusal => ({ status: "refused", message, now });

const INVALID = "Diese Anfrage ist ungültig. Lade die Seite neu.";
const SIGNED_OUT = "Du bist nicht mehr angemeldet. Lade die Seite neu.";
const REFUSALS = {
  not_found:
    "Diesen Ort siehst du nicht mehr. Jemand hat ihn inzwischen gelöscht, oder dir fehlt der Zugriff.",
  forbidden:
    "Dafür fehlt dir die Berechtigung. Löschen kann nur, wer den Ort verwaltet.",
};

/** As it is read: a line break or a second space in a name is not shown. */
const asRead = (name: string) =>
  name.normalize("NFC").trim().replace(/\s+/g, " ");

export async function previewPlaceDeletionAction(
  input: z.input<typeof placeSchema>,
): Promise<DeletionPreview | DeletionRefusal> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const parsed = placeSchema.safeParse(input);
  if (!parsed.success) return refused(INVALID);
  const result = await previewPlaceDeletion(
    parsed.data.kind,
    actor,
    parsed.data.id,
  );
  if (result.status !== "ok") return refused(REFUSALS[result.status]);
  const { status, restorableUntil, shownOn, ...contents } = result;
  return {
    status,
    contents,
    shownOn,
    guestLinks: await countGuestLinks(actor, parsed.data.id),
    until: restorableUntil && entryTime(restorableUntil),
  };
}

/** Puts a place into the trash after its name was typed. */
export async function deletePlaceAction(
  input: z.input<typeof deletionSchema>,
): Promise<
  | { status: "deleted"; message: string; version: number; href: string }
  | DeletionRefusal
> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const parsed = deletionSchema.safeParse(input);
  if (!parsed.success) return refused(INVALID);
  const { kind, id, version, name, leaves } = parsed.data;
  const place = await KINDS[kind].read(actor, id);
  if (!place) return refused(REFUSALS.not_found);
  // What a changed place is called now has to be shown first.
  if (place.version === version && asRead(name) !== asRead(place.name)) {
    return refused(
      `Der Name stimmt nicht. Nichts wurde gelöscht. Gib „${place.name}“ genau so ein.`,
    );
  }
  const result = await deletePlace(kind, actor, id, version);
  if (result.status === "version_conflict") {
    refresh();
    return refused(
      `Hier wurde inzwischen etwas geändert. Nichts wurde gelöscht. Der Name ist jetzt „${place.name}“. Prüfe die Angaben und bestätige erneut.`,
      { name: place.name, version: result.currentVersion },
    );
  }
  if (result.status === "locked" || result.status === "restricted") {
    return refused(BASE_PROTECTED[result.status]);
  }
  if (result.status !== "deleted") return refused(REFUSALS[result.status]);
  // The address of a place that is left has no page any more, and the client goes first.
  if (!leaves) refresh();
  return {
    status: "deleted",
    message: `${NAMES[kind]} „${place.name}“ gelöscht.`,
    version: result.place.version,
    href: KINDS[kind].overview(place),
  };
}

/** Takes back a deletion from the message about it. */
export async function restorePlaceAction(
  input: z.input<typeof restorationSchema>,
): Promise<{ ok: boolean; message: string }> {
  const actor = await getSessionActor(await headers());
  if (!actor) return { ok: false, message: SIGNED_OUT };
  const parsed = restorationSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: INVALID };
  const { kind, id, version } = parsed.data;
  const result = await restorePlace(kind, actor, id, version);
  refresh();
  return result.status === "restored"
    ? {
        ok: true,
        message: `${NAMES[kind]} „${result.place.name}“ ist wiederhergestellt.`,
      }
    : {
        ok: false,
        message:
          "Das lässt sich nicht mehr zurückholen. Jemand hat es bereits getan, die Frist ist abgelaufen, oder dir fehlt das Recht.",
      };
}
