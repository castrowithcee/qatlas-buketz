"use client";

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
import { newPagePath, pagePath } from "@/lib/auth/routes";
import type { PagePlace, PageSteps } from "@/lib/pages";
import type { Drop } from "./drag";
import { Notice } from "./form";
import { Menu } from "./menu";
import { pageAction, type PageAnswer } from "./page-actions";
import { ParentSheet, PlaceSheet, RenameSheet, TypeSheet } from "./page-sheets";
import {
  reloadPlace,
  shownVersion,
  showMoved,
  usePageTrees,
} from "./page-tree-store";

/** The page as it was shown when its menu was used. */
export type CommandPage = { id: string; title: string; version: number };
type Parent = { id: string; title: string };

const SHEETS = {
  rename: RenameSheet,
  type: TypeSheet,
  parent: ParentSheet,
  place: PlaceSheet,
};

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
  send: Send;
  /** Ends the sheet after the change: says so and shows it. */
  onDone: (
    answer: Extract<PageAnswer, { status: "done" }>,
    /** Where the page lies now, if that changed. */
    now?: { parents: string[] } | { place: PagePlace },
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
  addBelow: (page: CommandPage) => void;
};
const Context = createContext<Commands | null>(null);

export function usePageCommands(): Commands {
  const value = useContext(Context);
  if (!value) throw new Error("outside of PageCommands");
  return value;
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
  canEdit,
  className,
  children,
}: {
  workspaceId: string;
  place: PagePlace;
  canEdit: boolean;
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
  } | null>(null);
  const [message, setMessage] = useState<{
    text: string;
    look: "hidden" | "info" | "error";
  } | null>(null);
  const root = useRef<HTMLDivElement>(null);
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
    const form = new FormData();
    const base = {
      intent,
      workspaceId,
      [`${place.kind}Id`]: place.id,
      pageId: page.id,
      version: String(page.version),
    };
    for (const [name, value] of Object.entries({ ...base, ...fields })) {
      form.set(name, value);
    }
    // The page of the address may move along.
    const ofPlace = pagePath(workspaceId, place, "");
    if (pathname.startsWith(ofPlace)) {
      form.set("openPageId", pathname.slice(ofPlace.length));
    }
    setMessage(null);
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
  };

  const done: SheetProps["onDone"] = (answer, now) => {
    setSheet((open) => (open === sheet ? null : open));
    const elsewhere = now && "place" in now;
    setMessage({ text: answer.message, look: elsewhere ? "info" : "hidden" });
    awaited.current = {
      id: sheet!.page.id,
      until: Date.now() + FOCUS_WAIT_MS,
    };
    if (now && "parents" in now) {
      showMoved(place, now.parents, sheet!.page.id);
    } else reloadPlace(place.id);
    if (elsewhere) reloadPlace(now.place.id);
    if (answer.href) router.replace(answer.href);
  };

  const moveTo: Commands["moveTo"] = async (page, parents, after) => {
    const answer = await send("move", page, {
      parentId: parents.at(-1) ?? "",
      ...(after !== undefined && { after: after ?? "" }),
    });
    awaited.current = { id: page.id, until: Date.now() + FOCUS_WAIT_MS };
    if (answer.status === "done") showMoved(place, parents, page.id);
    else reloadPlace(place.id);
    setMessage({
      text: answer.message,
      look: answer.status === "done" ? "hidden" : "error",
    });
  };

  const commands: Commands = {
    open: (name, page, parent) => {
      setMessage(null);
      setSheet({ name, page, parent });
    },
    moveTo,
    move: ({ item, list, after, into }) => {
      const version = shownVersion(place.id, item);
      if (version === undefined) return;
      void moveTo(
        { id: item, version },
        list === place.id ? [] : [list],
        into ? undefined : after,
      );
    },
    addBelow: ({ id }) => router.push(newPagePath(workspaceId, place, id)),
  };

  const Open = sheet && SHEETS[sheet.name];
  return (
    <div ref={root} tabIndex={-1} className={className}>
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
            <div
              className={`bg-raise rounded-box sticky top-0 z-10 mb-2 ${message.look === "info" ? "border-line border p-3" : ""}`}
            >
              <Notice tone={message.look}>{message.text}</Notice>
            </div>
          )}
        </>
      )}
      <Context value={canEdit ? commands : null}>{children}</Context>
      {Open && (
        <Open
          place={place}
          page={sheet.page}
          parent={sheet.parent}
          send={send}
          onDone={done}
          onClose={() => setSheet(null)}
        />
      )}
    </div>
  );
}

/** The menu of a page, in its row and beside its title. */
export function PageMenu({
  page,
  steps,
  parent = null,
}: {
  page: CommandPage;
  steps: PageSteps;
  parent?: Parent | null;
}) {
  const { open, moveTo, addBelow } = usePageCommands();
  // A level may hold hundreds of rows, so the items come with the first click.
  const [used, setUsed] = useState(false);
  const step = (after: string | null | undefined) =>
    moveTo(page, parent ? [parent.id] : [], after);
  const items = [
    {
      id: "rename",
      label: "Umbenennen",
      icon: "edit" as const,
      run: () => open("rename", page, parent),
    },
    {
      id: "add",
      label: "Unterseite anlegen",
      icon: "plus" as const,
      run: () => addBelow(page),
    },
    {
      id: "type",
      label: "Typ ändern",
      icon: "file" as const,
      run: () => open("type", page, parent),
    },
    {
      id: "up",
      label: "Nach oben",
      icon: "up" as const,
      separated: true,
      disabled: steps.up === undefined,
      run: () => step(steps.up),
    },
    {
      id: "down",
      label: "Nach unten",
      icon: "down" as const,
      disabled: steps.down === undefined,
      run: () => step(steps.down),
    },
    {
      id: "parent",
      label: "Umhängen",
      icon: "move" as const,
      run: () => open("parent", page, parent),
    },
    {
      id: "place",
      label: "An anderen Ort verschieben",
      icon: "projects" as const,
      run: () => open("place", page, parent),
    },
  ];
  return (
    <span className="contents" onClickCapture={() => setUsed(true)}>
      <Menu
        label={`Aktionen für ${page.title}`}
        look="quiet"
        icon="actions"
        // In pixels: with large text it would take the room of the title.
        className="min-w-[32px]! shrink-0 px-0! pointer-coarse:min-w-[44px]!"
        items={used ? items : []}
        onSelect={(chosen) => items.find(({ id }) => id === chosen)!.run()}
      />
    </span>
  );
}
