"use client";

import { useTranslations } from "next-intl";
import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  startTransition,
  useActionState,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { pagePath } from "@/lib/auth/routes";
import type { PagePlace, PageSteps } from "@/lib/pages";
import type { PageProtection } from "@/lib/pages/rules";
import { publicThrough } from "@/lib/shares/public-tree";
import { CONTENT_ID } from "./content-id";
import { download } from "./download";
import { rememberOpened } from "./history/history-link";
import { dropZone, type Drop, type DropZone } from "./drag";
import { Notice } from "./form";
import { askToLink } from "./link-ask";
import { useLockWindow } from "./lock";
import { Menu } from "./menu";
import { useOwnPlaces } from "./own-places";
import { createNewPage, NewPageButton, openNewPage } from "./new-page";
import { pageAction, type PageAnswer } from "./page-actions";
import {
  DeleteSheet,
  DropSheet,
  ParentSheet,
  PlaceSheet,
  RenameSheet,
  TeamSheet,
} from "./page-sheets";
import {
  reloadPlace,
  showMoved,
  shownPage,
  usePageTrees,
} from "./page-tree-store";
import { askForProperty } from "./property-ask";
import { PublicMark, usePublicMarks } from "./public-mark";
import { ShareSheet } from "./share-sheet";
import { RowPulled } from "./swipe-row";
import { SYMBOL, useSymbolWindow } from "./symbol-window";
import { createFromTemplateAction } from "./templates/actions";
import { TemplatePicker } from "./templates/picker";
import { SaveTemplateSheet } from "./templates/save-sheet";
import { SAVE_TEMPLATE } from "./templates/words";
import { offerUndo } from "./undo";
import {
  SaidLine,
  useWatch,
  useWatchTexts,
  withWatch,
  type Said,
  type Tell,
} from "./watch";

/** The page as it was shown when its menu was used. */
export type CommandPage = { id: string; title: string; version: number };
type Parent = { id: string; title: string };

const SHEETS = {
  rename: RenameSheet,
  parent: ParentSheet,
  place: PlaceSheet,
  team: TeamSheet,
  drop: DropSheet,
  remove: DeleteSheet,
};

/** A page dropped into another place, which has to be confirmed first. */
export type AskedDrop = {
  target: PagePlace & { name: string };
  parents: string[];
  fields: Record<string, string>;
  preview: Extract<PageAnswer, { status: "preview" | "copy" }>;
};
export type AskedDeletion = Extract<PageAnswer, { status: "deletion" }>;
type Done = Extract<PageAnswer, { status: "done" }>;

export type Send = (
  intent: string,
  page: { id: string; version: number },
  fields?: Record<string, string>,
) => Promise<PageAnswer>;

/** What a sheet for one page gets. */
export type SheetProps = {
  place: PagePlace;
  page: CommandPage;
  parent: Parent | null;
  /** Of DropSheet. */
  drop?: AskedDrop;
  /** Of DeleteSheet. */
  deletion?: AskedDeletion;
  send: Send;
  /** Ends the sheet after the change: says so and shows it. */
  onDone: (
    answer: Done,
    /** Where the page lies now, if that changed. */
    now?: { parents: string[]; place?: PagePlace },
  ) => void;
  onClose: () => void;
};

type Commands = {
  open: (
    sheet: keyof typeof SHEETS,
    page: CommandPage,
    parent: Parent | null,
  ) => void;
  /** Without after to the end of the level. */
  moveTo: (
    page: { id: string; version: number },
    parents: string[],
    after?: string | null,
  ) => void;
  move: (drop: Drop) => void;
  /** What dropping a page there does; null where it cannot go or lies already. */
  describeMove: (drop: Drop) => string | null;
  addBelow: (page: CommandPage) => void;
  remove: (page: CommandPage, parent: Parent | null) => void;
  tell: Tell;
};
const Context = createContext<Commands | null>(null);
/** Opens the shares of a page; null for who does not manage the place. An archived one can be shared. */
const ShareContext = createContext<((page: CommandPage) => void) | null>(null);

type Templates = {
  /** Null for who does not manage the place. */
  save: ((page: CommandPage & { hasChildren: boolean }) => void) | null;
  addBelow: (page: CommandPage) => void;
};
/** Null for who does not see templates. */
const TemplateContext = createContext<Templates | null>(null);

/** Says something above the pages; nothing without the right to edit. */
export function useTell(): Tell | undefined {
  return useContext(Context)?.tell;
}

/** A button for a new page inside PageCommands, which says why none came. */
export function NewPageHere(
  props: Omit<Parameters<typeof NewPageButton>[0], "onRefused">,
) {
  const tell = useTell();
  return (
    <NewPageButton
      {...props}
      onRefused={(message) => tell?.("error", message)}
    />
  );
}

/** The globe of a public page in its head, the way to its share for who manages the place. */
export function PageHeadMark({
  page,
  ancestorIds,
  placeId,
}: {
  page: { id: string; title: string };
  ancestorIds: string[];
  placeId: string;
}) {
  const share = useContext(ShareContext);
  const marks = usePublicMarks();
  if (!publicThrough(marks, { id: page.id, ancestorIds, placeId })) return null;
  return (
    <PublicMark
      onOpen={share ? () => share({ ...page, version: 0 }) : undefined}
    />
  );
}

/** Where a page lies: the place, and the pages above it as far as they are known. */
type Now = { place: PagePlace; parents: string[] };

/** What takes pages; nothing for a place of another kind. */
const placeOf = ({
  kind,
  id,
  name,
}: DropZone): (PagePlace & { name: string }) | null =>
  kind === "project" || kind === "teamspace" || kind === "personal"
    ? { kind, id, name }
    : null;

/** Without after to the end of the level. */
const positionFields = (parents: string[], after?: string | null) => ({
  parentId: parents.at(-1) ?? "",
  ...(after !== undefined && { after: after ?? "" }),
});

export function usePageCommands(): Commands {
  const value = useContext(Context);
  if (!value) throw new Error("outside of PageCommands");
  return value;
}

async function request(
  workspaceId: string,
  place: PagePlace,
  pathname: string,
  fields: Record<string, string>,
): Promise<PageAnswer> {
  const form = new FormData();
  form.set("workspaceId", workspaceId);
  form.set(`${place.kind}Id`, place.id);
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  // The page of the address may move along.
  const ofPlace = pagePath(workspaceId, place, "");
  if (pathname.startsWith(ofPlace)) {
    form.set("openPageId", pathname.slice(ofPlace.length).split("/")[0]!);
  }
  return new Promise((resolve) =>
    startTransition(async () =>
      resolve(
        await pageAction(null, form).catch(() => ({
          status: "refused" as const,
          message: NO_ANSWER,
        })),
      ),
    ),
  );
}

/** How long a moved row may take to be there again before the focus stays where it is. */
const FOCUS_WAIT_MS = 5_000;

/**
 * What can be done with the pages shown in it. Sheets and messages live here and not in the rows,
 * which come and go when the tree is loaded again. Without the right to edit it is only a box.
 */
export function PageCommands({
  workspaceId,
  place,
  name,
  canEdit,
  sharesFrom,
  className,
  children,
}: {
  workspaceId: string;
  place: PagePlace;
  /** With it pages of other places can be dropped anywhere in here. */
  name?: string;
  canEdit: boolean;
  /** Name of the place, for who may share single pages of it. */
  sharesFrom?: string;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [, action] = useActionState(pageAction, null);
  const [sheet, setSheet] = useState<{
    name: keyof typeof SHEETS;
    page: CommandPage;
    parent: Parent | null;
    drop?: AskedDrop;
    deletion?: AskedDeletion;
  } | null>(null);
  const [message, setMessage] = useState<{
    text: string;
    look: "hidden" | "info" | "error";
  } | null>(null);
  const [shared, setShared] = useState<CommandPage | null>(null);
  const [saving, setSaving] = useState<
    (CommandPage & { hasChildren: boolean }) | null
  >(null);
  /** The page below which a new one of a template goes. */
  const [under, setUnder] = useState<CommandPage | null>(null);
  const seesTemplates = useOwnPlaces().templates.has(workspaceId);
  const root = useRef<HTMLDivElement>(null);
  const t = useTranslations("frame.page");
  const awaited = useRef<{ id: string; until: number } | null>(null);
  const trees = usePageTrees();

  // A moved row may be a new one, or gone. The focus must not be lost with the old one.
  useEffect(() => {
    const wanted = awaited.current;
    if (!wanted) return;
    const focused = document.activeElement;
    if (
      Date.now() > wanted.until ||
      (focused !== document.body && focused !== root.current)
    ) {
      return;
    }
    const trigger = root.current!.querySelector<HTMLElement>(
      `[data-drag-item="${CSS.escape(wanted.id)}"] > [data-drag-row] [aria-haspopup]`,
    );
    (trigger ?? root.current!).focus({ preventScroll: !trigger });
  }, [trees, sheet]);

  const send: Send = (intent, page, fields = {}) => {
    setMessage(null);
    const { id: pageId, version } = page;
    const base = { intent, pageId, version: String(version) };
    return request(workspaceId, place, pathname, { ...base, ...fields });
  };

  /** The open page moved along. Its old address has no page, so it is left before the marks are read again. */
  function leave(href: string) {
    router.replace(href);
    router.refresh();
  }

  /** Says what was done, with the way back. This may be gone when it is used. */
  function offerBack({ message, from }: Done, pageId: string, now: Now) {
    if (!from) return;
    offerUndo({
      text: message,
      undo: async () => {
        const answer = await request(
          workspaceId,
          now.place,
          window.location.pathname,
          {
            intent: "back",
            pageId,
            movedTo: now.parents.at(-1) ?? "",
            targetId: from.place.id,
            parentId: from.parentId ?? "",
            after: from.after ?? "",
            files: from.files.join(","),
          },
        );
        reloadPlace(now.place.id);
        const ok = answer.status === "done";
        if (ok) {
          showMoved(from.place, from.parentId ? [from.parentId] : [], pageId);
          if (answer.href) leave(answer.href);
        }
        return { ok, message: answer.message };
      },
    });
  }

  /** After a deletion, with the way back. This may be gone when it is used. */
  function removed(
    { message, href, deleted }: Done,
    page: CommandPage,
    parent: Parent | null,
  ) {
    // Its row is gone, so the focus goes to the box around the pages.
    awaited.current = { id: page.id, until: Date.now() + FOCUS_WAIT_MS };
    reloadPlace(place.id);
    if (href) {
      router.replace(href);
      // This box goes with the page. Once the sheet has given the focus back.
      setTimeout(() =>
        document.getElementById(CONTENT_ID)?.focus({ preventScroll: true }),
      );
    }
    offerUndo({
      text: message,
      undo: async () => {
        const answer = await request(workspaceId, place, "", {
          intent: "restore",
          pageId: page.id,
          version: String(deleted),
          // As it was a moment ago.
          seenPublic: "1",
        });
        const ok = answer.status === "done";
        if (ok) showMoved(place, parent ? [parent.id] : [], page.id);
        return { ok, message: answer.message };
      },
    });
  }

  /** Shows a page where it lies now. */
  function follow(answer: Done, pageId: string, now: Now) {
    awaited.current = { id: pageId, until: Date.now() + FOCUS_WAIT_MS };
    if (now.place.id !== place.id) reloadPlace(place.id);
    showMoved(now.place, now.parents, pageId);
    if (answer.href) leave(answer.href);
  }

  const done: SheetProps["onDone"] = (answer, now) => {
    const { page, parent } = sheet!;
    const { id } = page;
    setSheet((open) => (open === sheet ? null : open));
    if (answer.deleted !== undefined) return removed(answer, page, parent);
    if (answer.copiedTo !== undefined) {
      reloadPlace(answer.copiedTo);
      return setMessage({ text: answer.message, look: "info" });
    }
    if (now?.place) {
      const there = { place: now.place, parents: now.parents };
      follow(answer, id, there);
      return offerBack(answer, id, there);
    }
    setMessage({
      text: answer.message,
      look: answer.publicly ? "info" : "hidden",
    });
    if (now) return follow(answer, id, { place, parents: now.parents });
    awaited.current = { id, until: Date.now() + FOCUS_WAIT_MS };
    reloadPlace(place.id);
  };

  function refuse(page: { id: string }, text: string) {
    awaited.current = { id: page.id, until: Date.now() + FOCUS_WAIT_MS };
    reloadPlace(place.id);
    setMessage({ text, look: "error" });
  }

  const moveTo: Commands["moveTo"] = async (page, parents, after) => {
    const answer = await send("move", page, positionFields(parents, after));
    if (answer.status !== "done") return refuse(page, answer.message);
    follow(answer, page.id, { place, parents });
    setMessage({
      text: answer.message,
      look: answer.publicly ? "info" : "hidden",
    });
  };

  const move: Commands["move"] = async ({ item, list, after, into, zone }) => {
    const page = shownPage(place.id, item);
    if (!page) {
      return refuse({ id: item }, t("gone"));
    }
    const target = zone ? placeOf(zone) : null;
    const now = {
      place: target ?? place,
      parents: list === (target ?? place).id ? [] : [list],
    };
    const fields = positionFields(now.parents, into ? undefined : after);
    const elsewhere = target && target.id !== place.id ? target : null;
    const answer = await (elsewhere
      ? send("drop", page, { ...fields, targetId: elsewhere.id })
      : send("move", page, fields));
    if (answer.status === "done") {
      follow(answer, item, now);
      offerBack(answer, item, now);
    } else if (
      elsewhere &&
      (answer.status === "preview" || answer.status === "copy")
    ) {
      const drop = {
        target: elsewhere,
        parents: now.parents,
        fields,
        preview: answer,
      };
      setSheet({ name: "drop", page, parent: null, drop });
    } else {
      if (elsewhere) reloadPlace(elsewhere.id);
      refuse(page, answer.message);
    }
  };

  const remove: Commands["remove"] = async (page, parent) => {
    const answer = await send("remove", page);
    if (answer.status === "done") removed(answer, page, parent);
    else if (answer.status === "deletion") {
      setSheet({ name: "remove", page, parent, deletion: answer });
    } else refuse(page, answer.message);
  };

  const describeMove: Commands["describeMove"] = (drop) => {
    const { item, list, into, zone } = drop;
    const target = zone ? placeOf(zone) : place;
    if (!target) return null;
    const under =
      list === target.id ? null : (shownPage(target.id, list)?.title ?? "");
    if (zone && target.id !== place.id) {
      return under === null
        ? t("moveTo", { place: zone.name })
        : t("moveToUnder", { place: zone.name, page: under });
    }
    // Another position among the same pages, or none.
    if (shownPage(place.id, item)?.level === list) return into ? null : "";
    return under === null ? t("moveToTop") : t("moveUnder", { page: under });
  };

  const commands: Commands = {
    tell: (look, text) => setMessage({ look, text }),
    open: (name, page, parent) => {
      setMessage(null);
      setSheet({ name, page, parent });
    },
    moveTo,
    move,
    describeMove,
    addBelow: async ({ id }) => {
      setMessage(null);
      const text = await createNewPage(router, workspaceId, place, id);
      if (text) setMessage({ look: "error", text });
    },
    remove,
  };

  const templates: Templates | null = seesTemplates
    ? {
        save: sharesFrom === undefined ? null : setSaving,
        addBelow: (page) => {
          setMessage(null);
          setUnder(page);
        },
      }
    : null;

  async function addFromTemplate(templateId: string) {
    const parentId = under!.id;
    let refused: string | null = null;
    const message = await openNewPage(router, place.id, async () => {
      const answer = await createFromTemplateAction(templateId, {
        place: { kind: place.kind, id: place.id },
        parentId,
      });
      if (answer.status === "refused") {
        refused = answer.message;
        return answer;
      }
      setUnder(null);
      return {
        status: "created" as const,
        pageId: answer.id,
        href: pagePath(workspaceId, place, answer.id),
      };
    });
    return refused ?? message;
  }

  const Open = sheet && SHEETS[sheet.name];
  return (
    <div
      ref={root}
      tabIndex={-1}
      className={className}
      {...(canEdit && name !== undefined && dropZone({ ...place, name }))}
    >
      {canEdit && (
        <>
          {/* Carries the action reference, so that every change can also be posted without script. */}
          <form action={action} hidden data-page-commands>
            <input type="hidden" name="workspaceId" value={workspaceId} />
            <input type="hidden" name={`${place.kind}Id`} value={place.id} />
          </form>
          <p role="status" className="sr-only">
            {message?.look === "hidden" && message.text}
          </p>
          {message && message.look !== "hidden" && (
            <div className="bg-raise rounded-box sticky top-(--top-bar) z-10 mb-2">
              <Notice tone={message.look}>{message.text}</Notice>
            </div>
          )}
        </>
      )}
      <Context value={canEdit ? commands : null}>
        <ShareContext value={sharesFrom === undefined ? null : setShared}>
          <TemplateContext value={templates}>{children}</TemplateContext>
        </ShareContext>
      </Context>
      {shared && sharesFrom !== undefined && (
        <ShareSheet
          workspaceId={workspaceId}
          place={place}
          placeName={sharesFrom}
          page={shared}
          onClose={() => setShared(null)}
        />
      )}
      {saving && (
        <SaveTemplateSheet
          workspaceId={workspaceId}
          kind="page"
          id={saving.id}
          title={saving.title}
          hasSubpages={saving.hasChildren}
          isPersonal={place.kind === "personal"}
          onClose={() => setSaving(null)}
          onSaved={(text) => {
            setSaving(null);
            setMessage({ text, look: "info" });
          }}
        />
      )}
      {under && (
        <TemplatePicker
          workspaceId={workspaceId}
          kind="page"
          title="Unterseite aus Vorlage"
          onUse={addFromTemplate}
          onClose={() => setUnder(null)}
        />
      )}
      {Open && (
        <Open
          place={place}
          page={sheet.page}
          parent={sheet.parent}
          drop={sheet.drop}
          deletion={sheet.deletion}
          send={send}
          onDone={done}
          onClose={() => setSheet(null)}
        />
      )}
    </div>
  );
}

/** Reading is enough for it. Pages of a personal area have no archive. */
function exportItems(
  {
    id,
    hasChildren,
  }: {
    id: string;
    hasChildren: boolean;
  },
  place: PagePlace,
  t: ReturnType<typeof useTranslations<"frame.page">>,
) {
  if (place.kind === "personal") return [];
  const archive = `/api/v1/pages/${id}/export/archive`;
  return [
    {
      id: "export",
      label: t("exportArchive"),
      icon: "download" as const,
      separated: true,
      run: () => download(archive),
    },
    ...(hasChildren
      ? [
          {
            id: "export-subpages",
            label: t("exportSubpages"),
            icon: "download" as const,
            run: () => download(`${archive}?subpages=true`),
          },
        ]
      : []),
  ];
}

/** What a locked page does not allow. */
const CHANGES = new Set(["rename", SYMBOL.id]);
/** What takes a page to another place. */
const LEAVING = new Set(["place", "team"]);

/**
 * The menu of a page, in its row and beside its title. Without the right to edit
 * it only holds the export, and sharing for who manages the place.
 */
export function PageMenu({
  place,
  page,
  steps,
  parents,
  history,
  canLink = false,
  canAddProperty = false,
  info,
}: {
  place: PagePlace;
  page: CommandPage & {
    hasChildren: boolean;
    protection?: PageProtection;
    /** See PageView. As long as it is not known, the answer to a change says so. */
    mayChange?: boolean;
    mayAddBelow?: boolean;
    mayLeave?: boolean;
  };
  /** Null without the right to edit. */
  steps: PageSteps | null;
  /** The pages it lies under, the top one first. */
  parents: Parent[];
  /** Address of the history, beside the title of the page only. */
  history?: string;
  /** Whether the page shown beside it can be linked by hand. */
  canLink?: boolean;
  /** Whether PageProperties of the page stand beside it and can be changed. */
  canAddProperty?: boolean;
  /** What is told about the page, at the end. */
  info?: ReactNode;
}) {
  const router = useRouter();
  const t = useTranslations("frame.page");
  const menu = useTranslations("frame.menu");
  const commands = useContext(Context);
  const share = useContext(ShareContext);
  const templates = useContext(TemplateContext);
  const openLock = useLockWindow();
  // Without the right to edit there is no other place for it.
  const [said, setSaid] = useState<Said | null>(null);
  const watch = useWatch(
    { kind: "page", id: page.id },
    commands?.tell ?? ((tone, text) => setSaid({ tone, text })),
    useWatchTexts(),
  );
  // A level may hold hundreds of rows, so the items come with the first click.
  const [used, setUsed] = useState(false);
  const isPulled = useContext(RowPulled);
  const openSymbol = useSymbolWindow();
  const isOwn = useOwnPlaces().own.has(place.id);
  const parent = parents.at(-1) ?? null;
  const way = parents.map(({ id }) => id);
  const editItems = (
    { open, moveTo, addBelow }: Commands,
    steps: PageSteps,
  ) => {
    const step = (after: string | null | undefined) => moveTo(page, way, after);
    return [
      {
        id: "rename",
        label: menu("rename"),
        icon: "edit" as const,
        run: () => open("rename", page, parent),
      },
      {
        ...SYMBOL,
        label: menu("symbol"),
        run: () =>
          openSymbol({
            kind: "page",
            id: page.id,
            name: page.title,
            placeId: place.id,
          }),
      },
      {
        id: "add",
        label: t("addSubpage"),
        icon: "plus" as const,
        run: () => addBelow(page),
      },
      ...(templates
        ? [
            {
              id: "add-from-template",
              label: t("addFromTemplate"),
              icon: "template" as const,
              run: () => templates.addBelow(page),
            },
          ]
        : []),
      {
        id: "up",
        label: menu("up"),
        icon: "up" as const,
        separated: true,
        disabled: steps.up === undefined,
        run: () => step(steps.up),
      },
      {
        id: "down",
        label: menu("down"),
        icon: "down" as const,
        disabled: steps.down === undefined,
        run: () => step(steps.down),
      },
      {
        id: "in",
        label: t("indent"),
        icon: "indent" as const,
        disabled: steps.previous === undefined,
        run: () => moveTo(page, [...way, steps.previous!]),
      },
      {
        id: "out",
        label: t("outdent"),
        icon: "outdent" as const,
        disabled: parent === null,
        run: () => moveTo(page, way.slice(0, -1), parent!.id),
      },
      {
        id: "parent",
        label: t("reparent"),
        icon: "move" as const,
        run: () => open("parent", page, parent),
      },
      {
        id: "place",
        label: t("toPlace"),
        icon: "projects" as const,
        run: () => open("place", page, parent),
      },
      ...(isOwn
        ? [
            {
              id: "team",
              label: menu("handover"),
              icon: "users" as const,
              run: () => open("team", page, parent),
            },
          ]
        : []),
    ];
  };
  const shareItems = share
    ? [
        {
          id: "share",
          label: menu("share"),
          icon: "share" as const,
          separated: true,
          run: () => share(page),
        },
      ]
    : [];
  const templateItems = templates?.save
    ? [
        {
          ...SAVE_TEMPLATE,
          label: menu("saveTemplate"),
          run: () => templates.save!(page),
        },
      ]
    : [];
  const lockItems = openLock
    ? [
        {
          id: "lock",
          label: t("whoEdits"),
          icon: "lock" as const,
          run: openLock,
        },
      ]
    : [];
  const {
    protection,
    mayChange = true,
    mayAddBelow = true,
    mayLeave = true,
  } = page;
  const isOffered = (id: string) =>
    id === "add" || id === "add-from-template"
      ? mayAddBelow
      : mayChange &&
        !(protection === "locked" && CHANGES.has(id)) &&
        (mayLeave || !LEAVING.has(id));
  const viewItems = [
    ...(history
      ? [
          {
            id: "history",
            label: t("history"),
            icon: "history" as const,
            separated: true,
            run: () => {
              rememberOpened(history);
              router.push(history);
            },
          },
        ]
      : []),
    ...(canLink
      ? [
          {
            id: "link",
            label: t("link"),
            icon: "link" as const,
            run: askToLink,
          },
        ]
      : []),
    ...(canAddProperty
      ? [
          {
            id: "property",
            label: t("addProperty"),
            icon: "tag" as const,
            run: askForProperty,
          },
        ]
      : []),
  ];
  const infoItems = info
    ? [
        {
          id: "info",
          label: info,
          info: true,
          separated: true,
          run: () => {},
        },
      ]
    : [];
  const actions =
    commands && steps
      ? [
          ...editItems(commands, steps).filter(({ id }) => isOffered(id)),
          ...lockItems,
          ...shareItems,
          ...templateItems,
          ...exportItems(page, place, t),
          ...viewItems,
          ...(mayChange
            ? [
                {
                  id: "remove",
                  label: menu("delete"),
                  icon: "trash" as const,
                  separated: true,
                  danger: true,
                  run: () => commands.remove(page, parent),
                },
              ]
            : []),
        ]
      : [
          ...shareItems,
          ...templateItems,
          ...exportItems(page, place, t),
          ...viewItems,
        ];
  const items = [...actions, ...infoItems];
  if (items.length === 0) return null;
  return (
    <span className="contents" onClickCapture={() => setUsed(true)}>
      <Menu
        label={menu("actionsFor", { name: page.title })}
        look="quiet"
        icon="actions"
        // In pixels: with large text it would take the room of the title.
        className="min-w-[32px]! shrink-0 px-0! pointer-coarse:min-w-[44px]!"
        items={used || isPulled ? withWatch(items, watch.items) : []}
        onSelect={(chosen) => {
          if (!watch.select(chosen)) {
            items.find(({ id }) => id === chosen)!.run();
          }
        }}
        onToggle={watch.load}
      />
      {said && <SaidLine {...said} />}
    </span>
  );
}
