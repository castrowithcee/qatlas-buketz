"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { pagePath, SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  changePage,
  createPage,
  getPageCreation,
  getPageView,
  listPageMoveTargets,
  movePage,
  movePageToPlace,
  PAGE_MOVE_MAX_PAGES,
  PAGE_TITLE_MAX_LENGTH,
  previewPageMove,
  type PageMovePreview,
  type PageMoveTarget,
  type PagePlace,
  type PageView,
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

type PageNow = Pick<PageView, "title" | "type" | "typeName" | "version">;

export type PageAnswer = { message: string } & (
  | {
      status: "done";
      /** The new address of the page of the address, which moved along. */
      href?: string;
    }
  | {
      status: "refused";
      /** The page as it is, when the change was based on an earlier version. */
      now?: PageNow;
    }
  | { status: "types"; page: PageNow; types: { id: string; name: string }[] }
  | { status: "places"; places: PageMoveTarget[] }
  | {
      status: "preview";
      version: number;
      /** What is shown, to be confirmed as such. */
      seen: string;
      pages: number;
      newReaders: Extract<PageMovePreview, { status: "ok" }>["newReaders"];
    }
);

const PAGE_GONE = "Diese Seite gibt es hier nicht mehr.";
const NOT_MOVED = {
  not_found: PAGE_GONE,
  forbidden: REFUSED.forbidden,
  unknown_parent:
    "Die Seite, unter die sie sollte, gibt es hier nicht mehr. Nichts wurde verschoben.",
  cycle:
    "Eine Seite kann nicht unter sich selbst oder unter einer ihrer Unterseiten liegen. Nichts wurde verschoben.",
  invalid_after:
    "Die Reihenfolge hat sich inzwischen geändert. Nichts wurde verschoben, du siehst den aktuellen Stand.",
  version_conflict:
    "Die Seite wurde inzwischen geändert. Nichts wurde verschoben, du siehst den aktuellen Stand. Versuche es bei Bedarf erneut.",
} as const;
const PLACE_GONE =
  "Dorthin lässt sich die Seite nicht mehr verschieben. Wähle einen anderen Ort.";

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
const done = (message: string): PageAnswer => {
  refresh();
  return { status: "done", message };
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
    default:
      return refused(REFUSED[result.status]);
  }
}

/** Puts the page to a position in its place: behind another one, to the front or to the end. */
async function move({
  actor,
  page,
  version,
  form,
}: Asked): Promise<PageAnswer> {
  const result = await movePage(actor, page.id, {
    version,
    parentId: field(form, "parentId") || null,
    // Without it to the end of the level, which is not the same as the front.
    after: form.has("after") ? field(form, "after") || null : undefined,
  });
  if (result.status === "moved") return done(`„${page.title}“ verschoben.`);
  // Shows the current state along with why nothing happened.
  refresh();
  // The page was read before the refusal, so a retry on it is still checked.
  return refused(NOT_MOVED[result.status], nowOf(page));
}

function placeRefusal(
  status: Exclude<PageMovePreview["status"], "ok">,
): PageAnswer {
  switch (status) {
    case "not_found":
      return refused(PAGE_GONE);
    case "forbidden":
      return refused(REFUSED.forbidden);
    case "too_many_pages":
      return refused(
        `Mit ihren Unterseiten sind es mehr als ${PAGE_MOVE_MAX_PAGES} Seiten. So viele wechseln nicht auf einmal den Ort. Verschiebe zuerst einzelne Unterseiten.`,
      );
    default:
      return refused(PLACE_GONE);
  }
}

/** Shows what moving to another place does, and does it once exactly that is confirmed. */
async function relocate({
  actor,
  workspaceId,
  page,
  version,
  form,
}: Asked): Promise<PageAnswer> {
  const targets = await listPageMoveTargets(actor, page.id);
  const target = targets.find(({ id }) => id === field(form, "targetId"));
  if (!target) return refused(PLACE_GONE);
  const preview = await previewPageMove(actor, page.id, target);
  if (preview.status !== "ok") return placeRefusal(preview.status);
  const { pages, newReaders } = preview;
  const readers = newReaders.map(({ id }) => id).sort();
  const shown = {
    status: "preview" as const,
    message: "",
    version: page.version,
    seen: JSON.stringify([target.id, pages, readers]),
    pages,
    newReaders,
  };
  if (field(form, "intent") === "preview") return shown;
  if (field(form, "seen") !== shown.seen) {
    return {
      ...shown,
      message:
        "Seit der Vorschau hat sich etwas geändert. Prüfe sie und bestätige erneut.",
    };
  }
  const result = await movePageToPlace(actor, page.id, target, version);
  if (result.status === "version_conflict") {
    return {
      ...shown,
      version: result.currentVersion,
      message:
        "Die Seite wurde inzwischen geändert. Prüfe die Vorschau und bestätige erneut.",
    };
  }
  if (result.status !== "moved") return placeRefusal(result.status);
  const message = `„${page.title}“ liegt jetzt in „${target.name}“.`;
  const openPageId = field(form, "openPageId");
  if (openPageId && (await getPageView(actor, target, openPageId))) {
    // No refresh: the address has no page any more, and the client leaves it first.
    return {
      status: "done",
      message,
      href: pagePath(workspaceId, target, openPageId),
    };
  }
  return done(message);
}

/** Everything the menu of a page does, and what its sheets need to be shown. */
export async function pageAction(
  _previous: PageAnswer | null,
  form: FormData,
): Promise<PageAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const place = placeOf(form);
  const workspaceId = field(form, "workspaceId");
  const [creation, page] = await Promise.all([
    getPageCreation(actor, place),
    getPageView(actor, place, field(form, "pageId")),
  ]);
  if (creation?.workspaceId !== workspaceId) return refused(REFUSED.not_found);
  if (!page) return refused(PAGE_GONE);
  const version = Number(field(form, "version"));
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
    case "relocate":
      return relocate(asked);
    default:
      return refused("Die Anfrage ist unvollständig. Lade die Seite neu.");
  }
}
