"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { entryTime } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { pagePath, placePagesPath } from "@/lib/auth/routes";
import { discardCopies } from "@/lib/files";
import {
  changePage,
  COPY_MAX_BYTES,
  COPY_MAX_FILES,
  COPY_MAX_PAGES,
  copyPages,
  createPage,
  deletePage,
  getPageCreation,
  getPageView,
  listPageMoveTargets,
  movePage,
  movePageToPlace,
  PAGE_MOVE_MAX_PAGES,
  PAGE_TITLE_MAX_LENGTH,
  preparePagesCopy,
  previewPageDeletion,
  previewPageMove,
  publicReturnOf,
  restorePage,
  type CopyRefusal,
  type PageFiles,
  type PageMovePreview,
  type PageMoveTarget,
  type PagePlace,
  type PagesCopyRefusal,
  type PageStanding,
  type PageView,
  type PlaceMoveRefusal,
} from "@/lib/pages";
import { UNTITLED_PAGE } from "@/lib/pages/rules";
import { ConversionError } from "@/lib/pages/collab";
import {
  publicThrough,
  readPublicMarks,
  type EndingShares,
} from "@/lib/shares";
import type { CopyOnly } from "@/lib/places/target";
import type { PublicChange } from "@/lib/shares/public-moving";
import { COPY_ONLY, type CopyOffer } from "./copy-instead";
import { seenShares } from "./ending-shares";
import { changesPublic, seenPublic } from "./public-change-note";
import {
  PAGE_LOCKED,
  PAGE_RESTRICTED,
  PAGES_RESTRICTED,
  PAGES_STAY,
} from "./page-locked";
import { seenFiles, shownFiles, type ShownFiles } from "./moving-files";
import { StorageLimitError } from "@/lib/db/storage-limit";
import { STORAGE_LIMIT_MESSAGE } from "./storage-limit-text";

// The page actions of every kind of place. The hidden inputs name the place, and the operations
// treat an id of another kind as unknown.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

const placeOf = (form: FormData): PagePlace =>
  form.has("projectId")
    ? { kind: "project", id: field(form, "projectId") }
    : form.has("personalId")
      ? { kind: "personal", id: field(form, "personalId") }
      : { kind: "teamspace", id: field(form, "teamspaceId") };

const REFUSED = {
  not_found: "Diesen Ort gibt es nicht mehr, oder du siehst ihn nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  archived: "Dieser Ort ist archiviert und nimmt keine Seiten auf.",
  restricted: PAGE_RESTRICTED,
} as const;
const INVALID: Record<string, string> = {
  title: `Der Titel fehlt oder ist länger als ${PAGE_TITLE_MAX_LENGTH} Zeichen.`,
  type: "Diesen Seitentyp gibt es hier nicht mehr. Wähle einen anderen.",
  parentId:
    "Die Seite, unter der die neue liegen soll, gibt es hier nicht mehr.",
};

const NEW_PAGE = z.object({
  workspaceId: z.guid(),
  place: z.object({
    kind: z.enum(["project", "teamspace", "personal"]),
    id: z.guid(),
  }),
  /** Null for a top page of the place. */
  parentId: z.guid().nullable(),
});

export type NewPageAnswer =
  | { status: "created"; pageId: string; href: string }
  | { status: "refused"; message: string };

/** Creates a page without a title, of the first type of the workspace. */
export async function createPageAction(
  input: z.infer<typeof NEW_PAGE>,
): Promise<NewPageAnswer> {
  const actor = await getSessionActor(await headers());
  const no = (message: string) => ({ status: "refused" as const, message });
  if (!actor) return no(SIGNED_OUT);
  const parsed = NEW_PAGE.safeParse(input);
  if (!parsed.success) {
    return no("Die Anfrage ist unvollständig. Lade die Seite neu.");
  }
  const { workspaceId, place, parentId } = parsed.data;
  const creation = await getPageCreation(actor, place);
  if (creation?.workspaceId !== workspaceId) return no(REFUSED.not_found);
  const result = await createPage(actor, place, {
    title: UNTITLED_PAGE,
    type: creation.types[0]?.id ?? "",
    parentId,
  });
  switch (result.status) {
    case "created": {
      refresh();
      const pageId = result.page.id;
      return {
        status: "created",
        pageId,
        href: pagePath(workspaceId, place, pageId),
      };
    }
    case "invalid":
      return no(
        result.field === "type"
          ? "Hier gibt es keinen Seitentyp, mit dem sich eine Seite anlegen lässt."
          : (INVALID[result.field] ?? INVALID.title!),
      );
    // Only a page with content can name one.
    case "unknown_target":
      return no(REFUSED.not_found);
    default:
      return no(REFUSED[result.status]);
  }
}

type PageNow = Pick<PageView, "title" | "type" | "typeName" | "version">;

/** Where a page was before it moved, for "back". */
export type PageOrigin = PageStanding & {
  place: PagePlace;
  /**
   * Those that went along, each with ":" and the folder it lay in, and the copies made for it. The
   * way back takes these and no others.
   */
  files: string[];
};

export type PageAnswer = { message: string } & (
  | {
      status: "done";
      /** The new address of the page of the address, which moved along. */
      href?: string;
      /** After a move. */
      from?: PageOrigin;
      /** After a deletion: the version to restore. */
      deleted?: number;
      /** The move within the place made it public, which nobody was asked about. */
      publicly?: true;
      /** The place that has a copy now. */
      copiedTo?: string;
    }
  | CopyOffer
  | {
      status: "refused";
      /** The page as it is, when the change was based on an earlier version. */
      now?: PageNow;
      /** Restoring makes it public, which has to be confirmed. */
      publicly?: true;
    }
  | { status: "types"; page: PageNow; types: { id: string; name: string }[] }
  | { status: "places"; places: PageMoveTarget[] }
  /** Pages below would be deleted along, which has to be confirmed. */
  | { status: "deletion"; subpages: number; until: string | null }
  | {
      status: "preview";
      version: number;
      /** What is shown, to be confirmed as such. */
      seen: string;
      pages: number;
      newReaders: Extract<PageMovePreview, { status: "ok" }>["newReaders"];
      losingReaders: Extract<
        PageMovePreview,
        { status: "ok" }
      >["losingReaders"];
      newHistoryReaders: Extract<
        PageMovePreview,
        { status: "ok" }
      >["newHistoryReaders"];
      files: ShownFiles;
      endingShares: EndingShares;
      publicChange: PublicChange;
    }
);

const PAGE_GONE = "Diese Seite gibt es hier nicht mehr.";
const NOT_MOVED = {
  not_found: PAGE_GONE,
  forbidden: REFUSED.forbidden,
  restricted: PAGES_RESTRICTED,
  unknown_parent:
    "Die Seite, unter die sie sollte, gibt es hier nicht mehr. Nichts wurde verschoben.",
  cycle:
    "Eine Seite kann nicht unter sich selbst oder unter einer ihrer Unterseiten liegen. Nichts wurde verschoben.",
  invalid_after:
    "Die Reihenfolge hat sich inzwischen geändert. Nichts wurde verschoben, du siehst den aktuellen Stand.",
  version_conflict:
    "Die Seite wurde inzwischen geändert. Nichts wurde verschoben, du siehst den aktuellen Stand. Versuche es bei Bedarf erneut.",
} as const;
const BUSY =
  "Das geht gerade nicht, weil zu viel zu tun ist. Nichts wurde geändert. Versuche es gleich noch einmal.";
const PLACE_GONE =
  "Dorthin lässt sich die Seite nicht mehr verschieben. Wähle einen anderen Ort.";
const NO_COPY_THERE =
  "Dorthin lässt sich die Seite nicht mehr kopieren. Wähle einen anderen Ort.";

/** What an action on a page works on. The page lies in the place, and the place in the workspace. */
type Asked = {
  actor: Actor;
  workspaceId: string;
  place: PagePlace;
  page: PageView;
  version: number;
  form: FormData;
};

const refused = (message: string, now?: PageNow): PageAnswer => ({
  status: "refused",
  message,
  ...(now && { now }),
});
const done = (
  message: string,
  from?: PageOrigin,
): Extract<PageAnswer, { status: "done" }> => {
  refresh();
  return { status: "done", message, ...(from && { from }) };
};

const nowOf = ({ title, type, typeName, version }: PageView): PageNow => ({
  title,
  type,
  typeName,
  version,
});

/** Changes title or type. A refusal does not refresh: what was entered would go with the page. */
async function change(
  { actor, place, page, version, form }: Asked,
  what: "title" | "type",
): Promise<PageAnswer> {
  const result = await changePage(actor, page.id, {
    version,
    [what]: field(form, what),
  });
  switch (result.status) {
    case "changed":
      return done(
        what === "title"
          ? `Seite in „${result.page.title}“ umbenannt.`
          : `Typ von „${result.page.title}“ geändert.`,
      );
    case "invalid":
      return refused(INVALID[result.field] ?? INVALID.title!);
    case "version_conflict": {
      const now = await getPageView(actor, place, page.id);
      if (!now) return refused(PAGE_GONE);
      return refused(
        `Die Seite wurde inzwischen geändert. Sie heißt jetzt „${now.title}“ und hat den Typ „${now.typeName}“. Deine Eingabe ist noch nicht gespeichert. Speichere erneut, um sie zu übernehmen.`,
        nowOf(now),
      );
    }
    case "not_found":
      return refused(PAGE_GONE);
    case "locked":
      return refused(PAGE_LOCKED);
    default:
      return refused(REFUSED[result.status]);
  }
}

const positionOf = (form: FormData) => ({
  parentId: field(form, "parentId") || null,
  // Without it to the end of the level, which is not the same as the front.
  after: form.has("after") ? field(form, "after") || null : undefined,
});

/** Whether everybody can read the page where it stands now. */
async function isPublic(
  { actor, workspaceId, page }: Asked,
  place: PagePlace,
): Promise<boolean> {
  const at = await getPageView(actor, place, page.id);
  return (
    at !== null &&
    publicThrough(await readPublicMarks(actor, workspaceId), {
      id: at.id,
      ancestorIds: at.ancestors.map(({ id }) => id),
      placeId: place.id,
    }) !== null
  );
}

/** Says so in the answer of a change that made the page public. */
const telling = (answer: PageAnswer, opened: boolean): PageAnswer =>
  opened && answer.status === "done"
    ? {
        ...answer,
        message: `${answer.message} Die Seite ist jetzt öffentlich lesbar, auch ohne Konto.`,
        publicly: true,
      }
    : answer;

/** Runs a change that takes the page to `to` and compares before and after. */
async function noting(
  asked: Asked,
  to: PagePlace,
  change: () => Promise<PageAnswer>,
): Promise<PageAnswer> {
  const was = await isPublic(asked, asked.place);
  const answer = await change();
  if (was || answer.status !== "done") return answer;
  return telling(answer, await isPublic(asked, to));
}

/** Puts the page to a position in its place: behind another one, to the front or to the end. */
async function move(asked: Asked): Promise<PageAnswer> {
  const { actor, place, page, version, form } = asked;
  return noting(asked, place, async () => {
    const result = await movePage(actor, page.id, {
      version,
      ...positionOf(form),
    });
    if (result.status === "moved") {
      const from = { ...result.before, place, files: [] };
      return done(`„${page.title}“ verschoben.`, from);
    }
    // Shows the current state along with why nothing happened.
    refresh();
    // The page was read before the refusal, so a retry on it is still checked.
    return refused(NOT_MOVED[result.status], nowOf(page));
  });
}

function placeRefusal(
  status: (PlaceMoveRefusal | CopyRefusal)["status"],
): PageAnswer {
  switch (status) {
    case "too_much_to_copy":
      return refused(
        `Es sind zu viele oder zu große Dateien, um sie auf einmal zu kopieren: höchstens ${COPY_MAX_FILES} Dateien mit zusammen ${COPY_MAX_BYTES / 1024 / 1024} MB auf ${COPY_MAX_PAGES} Seiten. Nichts wurde verschoben. Verschiebe ohne Kopie oder in mehreren Schritten.`,
      );
    case "pages_unchangeable":
      return refused(
        "Eine der Seiten lässt sich nicht so ändern, dass sie Kopien zeigt. Nichts wurde verschoben. Verschiebe ohne Kopie.",
      );
    case "pages_locked":
      return refused(
        "Eine der Seiten ist gesperrt und kann deshalb keine Kopien zeigen. Nichts wurde verschoben. Verschiebe ohne Kopie oder entsperre sie zuerst.",
      );
    case "copy_failed":
      return refused(
        "Die Dateien ließen sich nicht kopieren. Nichts wurde verschoben. Versuche es erneut oder verschiebe ohne Kopie.",
      );
    case "not_found":
      return refused(PAGE_GONE);
    case "forbidden":
      return refused(REFUSED.forbidden);
    case "restricted":
      return refused(PAGES_RESTRICTED);
    case "managers_only":
      return refused(PAGES_STAY);
    case "copy_only":
      return refused(`${COPY_ONLY} Nichts wurde verschoben.`);
    case "too_many_pages":
      return refused(
        `Mit ihren Unterseiten sind es mehr als ${PAGE_MOVE_MAX_PAGES} Seiten. So viele wechseln nicht auf einmal den Ort. Verschiebe zuerst einzelne Unterseiten.`,
      );
    default:
      return refused(PLACE_GONE);
  }
}

/** The answer once the page lies in another place, with the address of an open page that moved along. */
async function arrived(
  { actor, workspaceId, place, form }: Asked,
  target: PagePlace,
  message: string,
  { before, files }: { before: PageStanding; files: PageFiles },
): Promise<PageAnswer> {
  const { moving, folders, copied } = files;
  const taken = moving.map((id) =>
    folders[id] === undefined ? id : `${id}:${folders[id]}`,
  );
  const from = { ...before, place, files: [...taken, ...copied] };
  const openPageId = field(form, "openPageId");
  if (openPageId && (await getPageView(actor, target, openPageId))) {
    // No refresh: the address has no page any more, and the client leaves it first.
    const href = pagePath(workspaceId, target, openPageId);
    return { status: "done", message, href, from };
  }
  return done(message, from);
}

function copyRefusal(status: PagesCopyRefusal["status"]): PageAnswer {
  switch (status) {
    case "not_found":
      return refused(PAGE_GONE);
    case "archived":
      return refused(REFUSED.archived);
    case "restricted":
    case "unknown_parent":
      return refused(
        "Unter dieser Seite lässt sich nichts anlegen. Nichts wurde kopiert. Wähle eine andere Stelle.",
      );
    case "too_many_pages":
    case "too_much_to_copy":
      return refused(
        `Das ist zu viel auf einmal: höchstens ${COPY_MAX_PAGES} Seiten und ${COPY_MAX_FILES} Dateien mit zusammen ${COPY_MAX_BYTES / 1024 / 1024} MB. Nichts wurde kopiert. Kopiere zuerst einzelne Unterseiten.`,
      );
    case "pages_unchangeable":
      return refused(
        "Eine der Seiten lässt sich nicht kopieren. Nichts wurde kopiert.",
      );
    case "copy_failed":
      return refused(
        "Die Dateien ließen sich nicht kopieren. Nichts wurde kopiert. Versuche es erneut.",
      );
    default:
      return refused(NO_COPY_THERE);
  }
}

/** Adds the page with all below it to another place and leaves it where it is. */
async function copy(asked: Asked): Promise<PageAnswer> {
  const { actor, page, form } = asked;
  const target = await targetOf(asked);
  if (!target) return refused(NO_COPY_THERE);
  const { parentId } = positionOf(form);
  const prepared = await preparePagesCopy(actor, [page.id], target, parentId);
  if (prepared.status !== "prepared") return copyRefusal(prepared.status);
  try {
    const result = await copyPages(actor, prepared);
    if (result.status !== "copied") return copyRefusal(result.status);
  } finally {
    await discardCopies(actor, prepared.files);
  }
  return {
    ...done(`„${page.title}“ ist nach „${target.name}“ kopiert.`),
    copiedTo: target.id,
  };
}

const targetOf = async ({ actor, page, form }: Asked) =>
  (await listPageMoveTargets(actor, page.id)).find(
    ({ id }) => id === field(form, "targetId"),
  );

const offerCopy = ({ newReaders }: CopyOnly): PageAnswer => ({
  status: "copy",
  message: "",
  newReaders,
});

/**
 * Shows what moving to another place does, and does it once exactly that is confirmed. A drop is
 * done at once when the same people see the page afterwards, no share of it ends and none of its
 * files stay behind.
 */
async function relocate(asked: Asked): Promise<PageAnswer> {
  const { actor, page, version, form } = asked;
  const target = await targetOf(asked);
  if (!target) return refused(PLACE_GONE);
  const position = positionOf(form);
  const preview = await previewPageMove(
    actor,
    page.id,
    target,
    position.parentId,
  );
  if (preview.status === "copy_only") return offerCopy(preview);
  if (preview.status !== "ok") return placeRefusal(preview.status);
  const { pages, newReaders, losingReaders, losesAccess, endingShares } =
    preview;
  const { newHistoryReaders, publicChange } = preview;
  const files = shownFiles(preview.files);
  const readers = newReaders.map(({ id }) => id).sort();
  const losers = losingReaders.map(({ id }) => id).sort();
  const history = newHistoryReaders.map(({ id }) => id).sort();
  const shown = {
    status: "preview" as const,
    message: "",
    version: page.version,
    seen: JSON.stringify([
      target.id,
      pages,
      readers,
      losers,
      history,
      seenFiles(files),
      seenShares(endingShares),
      seenPublic(publicChange),
    ]),
    pages,
    newReaders,
    losingReaders,
    newHistoryReaders,
    files,
    endingShares,
    publicChange,
  };
  const intent = field(form, "intent");
  const isPlain =
    readers.length === 0 &&
    history.length === 0 &&
    !losesAccess &&
    !changesPublic(publicChange) &&
    files.left.length + files.leftHidden === 0;
  if (intent === "preview" || (intent === "drop" && !isPlain)) {
    return shown;
  }
  if (intent === "relocate" && field(form, "seen") !== shown.seen) {
    return {
      ...shown,
      message:
        "Seit der Vorschau hat sich etwas geändert. Prüfe sie und bestätige erneut.",
    };
  }
  const result = await movePageToPlace(
    actor,
    page.id,
    target,
    version,
    position,
    { copyLeft: intent === "relocate" && form.has("copyLeft") },
  );
  switch (result.status) {
    case "moved":
      return arrived(
        asked,
        target,
        `„${page.title}“ liegt jetzt in „${target.name}“.`,
        result,
      );
    case "version_conflict":
      return {
        ...shown,
        version: result.currentVersion,
        message:
          "Die Seite wurde inzwischen geändert. Prüfe die Vorschau und bestätige erneut.",
      };
    case "unknown_parent":
    case "invalid_after":
      return refused(NOT_MOVED[result.status]);
    case "copy_only":
      return offerCopy(result);
    default:
      return placeRefusal(result.status);
  }
}

/**
 * Takes a move back, as far as the old surroundings are still there. Only while the page is where
 * that move put it: its version does not tell that, and moving it again was somebody's decision.
 */
async function putBack(asked: Asked): Promise<PageAnswer> {
  const { place, page, form } = asked;
  if ((page.ancestors.at(-1)?.id ?? "") !== field(form, "movedTo")) {
    return refused(
      "Die Seite wurde inzwischen weiter verschoben. Sie bleibt, wo sie ist.",
    );
  }
  const target =
    field(form, "targetId") === place.id ? place : await targetOf(asked);
  if (!target) {
    return refused(
      "Am alten Ort lässt sich nichts mehr ablegen. Die Seite bleibt, wo sie ist.",
    );
  }
  const only = field(form, "files")
    .split(",")
    .map((file) => {
      const [id = "", folderId = null] = file.split(":");
      return { id, folderId };
    });
  return noting(asked, target, () => moveBack(asked, target, only));
}

async function moveBack(
  asked: Asked,
  target: PagePlace & { name?: string },
  only: { id: string; folderId: string | null }[],
): Promise<PageAnswer> {
  const { actor, place, page, form } = asked;
  const { version } = page;
  const wanted = positionOf(form);
  let to = wanted;
  for (;;) {
    const elsewhere =
      target === place
        ? null
        : await movePageToPlace(actor, page.id, target, version, to, { only });
    const result =
      elsewhere ?? (await movePage(actor, page.id, { version, ...to }));
    if (result.status === "moved") {
      const message =
        to === wanted
          ? `„${page.title}“ liegt wieder an der alten Stelle.`
          : `„${page.title}“ ist zurück, aber nicht genau an der alten Stelle: Dort hat sich inzwischen etwas geändert.`;
      return elsewhere?.status === "moved"
        ? arrived(asked, target, message, elsewhere)
        : done(message);
    }
    if (result.status === "invalid_after" && to.after !== undefined) {
      to = { parentId: to.parentId, after: undefined };
    } else if (result.status === "unknown_parent" && to.parentId !== null) {
      to = { parentId: null, after: undefined };
    } else if (result.status in NOT_MOVED) {
      return refused(NOT_MOVED[result.status as keyof typeof NOT_MOVED]);
    } else {
      return placeRefusal(
        result.status as (PlaceMoveRefusal | CopyRefusal)["status"],
      );
    }
  }
}

/** What needs the content of pages, for which there may be no time. */
async function reading(work: Promise<PageAnswer>): Promise<PageAnswer> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ConversionError) return refused(BUSY);
    if (error instanceof StorageLimitError) {
      return refused(STORAGE_LIMIT_MESSAGE);
    }
    throw error;
  }
}

/** Deletes a page at once, one with subpages after their number was confirmed. */
async function remove(asked: Asked): Promise<PageAnswer> {
  const { actor, workspaceId, place, page, version, form } = asked;
  const refusal = (
    status: "not_found" | "forbidden" | "restricted" | "too_many_pages",
  ) =>
    refused(
      status === "too_many_pages"
        ? `Mit ihren Unterseiten sind es mehr als ${PAGE_MOVE_MAX_PAGES} Seiten. So viele lassen sich nicht auf einmal löschen. Lösche zuerst einzelne Unterseiten.`
        : status === "forbidden"
          ? REFUSED.forbidden
          : status === "restricted"
            ? PAGES_RESTRICTED
            : PAGE_GONE,
    );
  const preview = await previewPageDeletion(actor, page.id);
  if (preview.status !== "ok") return refusal(preview.status);
  const { subpages, restorableUntil } = preview;
  if (subpages !== Number(field(form, "subpages"))) {
    return {
      status: "deletion",
      message: form.has("subpages")
        ? "Die Zahl der Unterseiten hat sich inzwischen geändert. Prüfe sie und bestätige erneut."
        : "",
      subpages,
      until: restorableUntil && entryTime(restorableUntil),
    };
  }
  const openPageId = field(form, "openPageId");
  const open = openPageId && (await getPageView(actor, place, openPageId));
  const goesAlong =
    open &&
    (open.id === page.id || open.ancestors.some(({ id }) => id === page.id));
  const result = await deletePage(actor, page.id, version);
  if (result.status === "version_conflict") {
    refresh();
    return refused(
      "Die Seite wurde inzwischen geändert. Nichts wurde gelöscht, du siehst den aktuellen Stand. Versuche es bei Bedarf erneut.",
      nowOf(page),
    );
  }
  if (result.status !== "deleted") return refusal(result.status);
  const along =
    result.subpages === 0
      ? ""
      : result.subpages === 1
        ? " mit 1 Unterseite"
        : ` mit ${result.subpages} Unterseiten`;
  const message = `„${page.title}“${along} gelöscht.`;
  const deleted = result.page.version;
  if (!goesAlong) {
    refresh();
    return { status: "done", message, deleted };
  }
  // No refresh: the address has no page any more, and the client leaves it first.
  const above = page.ancestors.at(-1);
  const href = above
    ? pagePath(workspaceId, place, above.id)
    : placePagesPath(workspaceId, place);
  return { status: "done", message, href, deleted };
}

/** Brings a deleted page back to where it was. */
async function restore(
  actor: Actor,
  pageId: string,
  version: number,
  seenPublic: boolean,
): Promise<PageAnswer> {
  const publicly = (await publicReturnOf(actor, pageId)) !== null;
  if (publicly && !seenPublic) {
    return {
      status: "refused",
      message:
        "Die Seite wird dadurch öffentlich lesbar, auch ohne Konto. Bestätige das mit „Wiederherstellen“.",
      publicly: true,
    };
  }
  const result = await restorePage(actor, pageId, version);
  switch (result.status) {
    case "restored":
      return telling(
        done(`„${result.page.title}“ ist wiederhergestellt.`),
        publicly,
      );
    case "version_conflict":
      refresh();
      return refused(
        "Die Seite wurde inzwischen geändert. Prüfe den aktuellen Stand und versuche es erneut.",
      );
    case "too_many_pages":
      return refused(
        `Mit ihren Unterseiten sind es mehr als ${PAGE_MOVE_MAX_PAGES} Seiten. So viele kommen nicht auf einmal zurück.`,
      );
    default:
      refresh();
      return refused(
        "Die Seite lässt sich nicht mehr wiederherstellen. Die Frist ist abgelaufen, sie wurde bereits wiederhergestellt, oder dir fehlt das Recht.",
      );
  }
}

/** Everything the menu of a page does, and what its sheets need to be shown. */
export async function pageAction(
  _previous: PageAnswer | null,
  form: FormData,
): Promise<PageAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const version = Number(field(form, "version"));
  // The operation finds the place of a page that no place shows any more.
  if (field(form, "intent") === "restore") {
    return restore(
      actor,
      field(form, "pageId"),
      version,
      form.has("seenPublic"),
    );
  }
  const place = placeOf(form);
  const workspaceId = field(form, "workspaceId");
  const [creation, page] = await Promise.all([
    getPageCreation(actor, place),
    getPageView(actor, place, field(form, "pageId")),
  ]);
  if (creation?.workspaceId !== workspaceId) return refused(REFUSED.not_found);
  if (!page) return refused(PAGE_GONE);
  const asked = { actor, workspaceId, place, page, version, form };
  switch (field(form, "intent")) {
    case "rename":
      return change(asked, "title");
    case "retype":
      return change(asked, "type");
    case "move":
      return move(asked);
    case "types": {
      const { type, typeName } = page;
      const { types } = creation;
      return {
        status: "types",
        message: "",
        page: nowOf(page),
        // One that is not in use any more can stay.
        types: types.some(({ id }) => id === type)
          ? types
          : [{ id: type, name: typeName }, ...types],
      };
    }
    case "places":
      return {
        status: "places",
        message: "",
        places: await listPageMoveTargets(actor, page.id),
      };
    case "preview":
    case "drop":
    case "relocate":
      return reading(relocate(asked));
    case "copy":
      return reading(copy(asked));
    case "back":
      return reading(putBack(asked));
    case "remove":
      return remove(asked);
    default:
      return refused("Die Anfrage ist unvollständig. Lade die Seite neu.");
  }
}
