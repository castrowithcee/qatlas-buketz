"use server";

import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/page";
import {
  handOverBases,
  previewBaseHandover,
  type BaseHandoverPreview,
} from "@/lib/bases";
import { listNewPlaceGroups, type NewPlaceGroups } from "@/lib/groups";
import {
  listPageMoveTargets,
  movePagesToPlace,
  previewPagesMove,
  type PagesMoveRefusal,
} from "@/lib/pages";
import { ConversionError } from "@/lib/pages/collab";
import { checkPeople } from "@/lib/people";
import { hasWorkspacePermission } from "@/lib/permissions";
import {
  findHandoverCandidate,
  handOverProjects,
  previewProjectHandover,
  type HandoverCandidate,
  type HandoverPreview,
  type HandoverRefusal,
} from "@/lib/projects";
import type { HandoverKind } from "@/lib/places/handover";
import type { PlaceReader } from "@/lib/places/target";
import type { EndingShares } from "@/lib/shares";
import type { PublicChange } from "@/lib/shares/public-moving";
import { COPY_ONLY } from "./copy-instead";
import { readHolder } from "./holder-choice";
import { shownFiles, type ShownFiles } from "./moving-files";
import { PAGES_RESTRICTED, PAGES_STAY } from "./page-locked";

const SIGNED_OUT = "Deine Anmeldung ist abgelaufen. Melde dich neu an.";
const CHANGED =
  "Seit der Vorschau hat sich etwas geändert. Prüfe sie und bestätige erneut.";
const BUSY =
  "Das geht gerade nicht, weil zu viel zu tun ist. Nichts wurde übergeben. Versuche es gleich noch einmal.";

export type Refused = {
  status: "refused";
  message: string;
  /** Which of the pages or places, and why. */
  items?: { id: string; message: string }[];
};

const refused = (
  message: string,
  items?: { id: string; message: string }[],
): Refused => ({ status: "refused", message, ...(items && { items }) });

const actorOf = async () => getSessionActor(await headers());

const seenOf = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64url");

const ITEM_REFUSALS = {
  not_found: "Das gibt es nicht mehr, oder du siehst es nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  version_conflict:
    "Wurde inzwischen geändert. Prüfe den Stand und versuche es erneut.",
} as const;

const itemsOf = (list: { id: string; reason: keyof typeof ITEM_REFUSALS }[]) =>
  list.map(({ id, reason }) => ({ id, message: ITEM_REFUSALS[reason] }));

// Pages

export type PagesPreview = {
  status: "preview";
  seen: string;
  message?: string;
  pages: number;
  newReaders: PlaceReader[];
  losingReaders: PlaceReader[];
  newHistoryReaders: PlaceReader[];
  files: ShownFiles;
  endingShares: EndingShares;
  publicChange: PublicChange;
  unselectableFields: { id: string; name: string }[];
};

const PAGE_REFUSALS: Record<
  Exclude<PagesMoveRefusal["status"], "refused">,
  string
> = {
  place_not_found: "Diesen Ort gibt es nicht mehr, oder du siehst ihn nicht.",
  place_forbidden: "An diesem Ort darfst du nicht bearbeiten.",
  archived: "Dieser Ort ist archiviert und nimmt keine Seiten auf.",
  restricted: PAGES_RESTRICTED,
  managers_only: PAGES_STAY,
  copy_only: COPY_ONLY,
  too_many_pages: "Mit den Unterseiten sind es zu viele Seiten auf einmal.",
  wrong_number: "Wähle mindestens eine Seite und höchstens 100.",
};

const pageRefusal = (result: PagesMoveRefusal) =>
  result.status === "refused"
    ? refused("Nichts wurde übergeben.", itemsOf(result.pages))
    : refused(`${PAGE_REFUSALS[result.status]} Nichts wurde übergeben.`);

async function targetOf(actor: Actor, pageId: string, targetId: string) {
  const targets = await listPageMoveTargets(actor, pageId);
  return targets.find(({ id }) => id === targetId);
}

async function pagesPreview(
  actor: Actor,
  ids: string[],
  targetId: string,
): Promise<PagesPreview | Refused> {
  const target = await targetOf(actor, String(ids[0]), String(targetId));
  if (!target) return pageRefusal({ status: "place_not_found" });
  const result = await previewPagesMove(
    actor,
    ids.map((id) => ({ id: String(id) })),
    target,
  );
  if (result.status !== "ok") return pageRefusal(result);
  const { pages, newReaders, losingReaders, newHistoryReaders, endingShares } =
    result;
  const shown = {
    pages,
    newReaders,
    losingReaders,
    newHistoryReaders,
    files: shownFiles(result.files),
    endingShares,
    publicChange: result.publicChange,
    unselectableFields: result.unselectableFields,
  };
  return { status: "preview", seen: seenOf([target.id, shown]), ...shown };
}

/** What needs the content of pages, for which there may be no time. */
async function reading<T>(work: Promise<T>): Promise<T | Refused> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ConversionError) return refused(BUSY);
    throw error;
  }
}

export async function previewPagesHandoverAction(
  ids: string[],
  targetId: string,
): Promise<PagesPreview | Refused> {
  const actor = await actorOf();
  if (!actor) return refused(SIGNED_OUT);
  return reading(pagesPreview(actor, ids, targetId));
}

export async function handOverPagesAction(
  pages: { id: string; version: number }[],
  targetId: string,
  seen: string,
): Promise<PagesPreview | Refused | { status: "done"; total: number }> {
  const actor = await actorOf();
  if (!actor) return refused(SIGNED_OUT);
  return reading(
    (async () => {
      const preview = await pagesPreview(
        actor,
        pages.map(({ id }) => id),
        targetId,
      );
      if (preview.status !== "preview") return preview;
      if (preview.seen !== seen) return { ...preview, message: CHANGED };
      const target = (await targetOf(actor, pages[0]!.id, targetId))!;
      const result = await movePagesToPlace(actor, pages, target);
      refresh();
      return result.status === "moved"
        ? { status: "done" as const, total: result.total }
        : pageRefusal(result);
    })(),
  );
}

// Projects and bases

export type PlaceChoice = {
  managerIds: string[];
  /** Empty without a group. */
  groupId: string;
  roleId: string;
};

type Shown<Preview> = Omit<Extract<Preview, { status: "ok" }>, "status"> & {
  status: "preview";
  seen: string;
  message?: string;
  /** Whether the account itself sees one of the places no more. */
  losesOwnAccess: boolean;
};
export type ProjectsPreview = Shown<HandoverPreview>;
export type BasesPreview = Shown<BaseHandoverPreview>;
export type PlacesPreview = ProjectsPreview | BasesPreview;

export type HandoverSetup = NewPlaceGroups & {
  me: { id: string; name: string; email: string; mayCreate: boolean };
};

const PLACE_REFUSALS = {
  not_found: "Du gehörst nicht mehr zu diesem Workspace.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  no_manager: "Wähle mindestens eine Person, die verwaltet.",
  unknown_manager:
    "Eine der gewählten Personen gehört nicht mehr zum Workspace oder ist gesperrt.",
  unknown_group:
    "Diese Gruppe gibt es nicht mehr, oder du gehörst ihr nicht an.",
  invalid_role: "Diese Rolle lässt sich der Gruppe nicht geben.",
  role_not_assignable: "Diese Rolle lässt sich der Gruppe nicht geben.",
};
const KIND_REFUSALS: Record<
  HandoverKind,
  Record<
    Exclude<HandoverRefusal["status"], "refused" | keyof typeof PLACE_REFUSALS>,
    string
  >
> = {
  project: {
    wrong_number: "Wähle mindestens ein Projekt und höchstens 100.",
    own_account_not_allowed:
      "Du darfst keine Projekte anlegen und kannst dich deshalb nicht selbst als Verwalter wählen.",
    creator_needed: "Wähle als Verwalter jemanden, der Projekte anlegen darf.",
  },
  base: {
    wrong_number: "Wähle mindestens eine Base und höchstens 100.",
    own_account_not_allowed:
      "Du darfst keine Bases anlegen und kannst dich deshalb nicht selbst als Verwalter wählen.",
    creator_needed: "Wähle als Verwalter jemanden, der Bases anlegen darf.",
  },
};

const placeRefusal = (kind: HandoverKind, result: HandoverRefusal) =>
  result.status === "refused"
    ? refused("Nichts wurde übergeben.", itemsOf(result.items))
    : refused(
        `${{ ...PLACE_REFUSALS, ...KIND_REFUSALS[kind] }[result.status]} Nichts wurde übergeben.`,
      );

/** The browser sends it, whatever its type says. */
const kindOf = (kind: HandoverKind) => (kind === "base" ? "base" : "project");

const choiceOf = ({ managerIds, groupId, roleId }: PlaceChoice) => ({
  managerIds: managerIds.map(String),
  responsibleGroup: groupId
    ? { id: String(groupId), roleId: String(roleId) }
    : null,
});

/** What the fields start with. Null when it cannot be read. */
export async function handoverSetupAction(
  workspaceId: string,
  kind: HandoverKind,
): Promise<HandoverSetup | null> {
  const { user } = await requireSession();
  const actor = await actorOf();
  if (!actor) return null;
  const [choice, mayCreate] = await Promise.all([
    listNewPlaceGroups(actor, String(workspaceId)),
    hasWorkspacePermission(
      actor,
      String(workspaceId),
      kindOf(kind) === "base" ? "bases.create" : "projects.create",
    ),
  ]);
  return {
    groups: choice?.groups ?? [],
    roles: choice?.roles ?? [],
    me: {
      id: actor.accountId,
      name: user.name || user.email,
      email: user.email,
      mayCreate,
    },
  };
}

export async function findManagerAction(
  workspaceId: string,
  kind: HandoverKind,
  /** Who was chosen, see HolderChoice, or an address. */
  who: string,
): Promise<{ candidate: HandoverCandidate } | { error: string }> {
  const actor = await actorOf();
  if (!actor) return { error: SIGNED_OUT };
  const chosen = readHolder(String(who));
  const scope = { kind: "handover" as const, workspaceId: String(workspaceId) };
  // Only whom a search finds: otherwise an id would tell a name.
  const [person] =
    chosen.kind === "user" ? await checkPeople(actor, scope, [chosen.id]) : [];
  if (chosen.kind !== "typed" && !person) {
    return { error: PLACE_REFUSALS.unknown_manager };
  }
  const result = await findHandoverCandidate(
    actor,
    scope.workspaceId,
    person ? { accountId: person.id } : String(who),
    kindOf(kind),
  );
  if (result.status === "ok") {
    const { candidate } = result;
    return {
      candidate: {
        ...candidate,
        email: candidate.email ?? person?.email ?? null,
      },
    };
  }
  if (person) return { error: PLACE_REFUSALS.unknown_manager };
  return {
    error:
      result.status === "not_workspace_member"
        ? "Unter dieser Adresse gibt es niemanden in diesem Workspace."
        : result.status === "invalid_email"
          ? "Gib die E-Mail-Adresse einer Person aus dem Workspace an."
          : PLACE_REFUSALS[result.status],
  };
}

async function placesPreview(
  actor: Actor,
  workspaceId: string,
  kind: HandoverKind,
  ids: string[],
  choice: PlaceChoice,
): Promise<PlacesPreview | Refused> {
  const what = [
    actor,
    String(workspaceId),
    ids.map(String),
    choiceOf(choice),
  ] as const;
  const result = await (kindOf(kind) === "base"
    ? previewBaseHandover(...what)
    : previewProjectHandover(...what));
  if (result.status !== "ok") return placeRefusal(kindOf(kind), result);
  return {
    ...result,
    status: "preview",
    seen: seenOf(result),
    losesOwnAccess: result.losingReaders.some(
      ({ id }) => id === actor.accountId,
    ),
  };
}

export async function previewPlacesHandoverAction(
  workspaceId: string,
  kind: HandoverKind,
  ids: string[],
  choice: PlaceChoice,
): Promise<PlacesPreview | Refused> {
  const actor = await actorOf();
  if (!actor) return refused(SIGNED_OUT);
  return placesPreview(actor, workspaceId, kind, ids, choice);
}

export async function handOverPlacesAction(
  workspaceId: string,
  kind: HandoverKind,
  places: { id: string; version: number }[],
  choice: PlaceChoice,
  seen: string,
): Promise<
  | PlacesPreview
  | Refused
  | { status: "done"; places: { name: string; visible: boolean }[] }
> {
  const actor = await actorOf();
  if (!actor) return refused(SIGNED_OUT);
  const preview = await placesPreview(
    actor,
    workspaceId,
    kind,
    places.map(({ id }) => id),
    choice,
  );
  if (preview.status !== "preview") return preview;
  if (preview.seen !== seen) return { ...preview, message: CHANGED };
  const what = [actor, String(workspaceId), places, choiceOf(choice)] as const;
  const result = await (kindOf(kind) === "base"
    ? handOverBases(...what)
    : handOverProjects(...what));
  if (result.status !== "handed_over") {
    refresh();
    return placeRefusal(kindOf(kind), result);
  }
  const done = "bases" in result ? result.bases : result.projects;
  // Not for a place that is gone for the account: its page would answer with "not found".
  if (done.every(({ visible }) => visible)) refresh();
  return { status: "done", places: done };
}
