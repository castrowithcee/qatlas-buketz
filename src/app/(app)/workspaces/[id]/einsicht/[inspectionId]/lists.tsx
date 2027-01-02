"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Actor, actorLabel, Avatar } from "@/app/_ui/actor";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { OlderButton } from "@/app/_ui/older-button";
import { TreeRow } from "@/app/_ui/page-tree";
import { INDENTED, INDENTED_LEVELS } from "@/app/_ui/page-tree-part";
import { Status } from "@/app/_ui/status";
import { useOlder } from "@/app/_ui/use-older";
import { inspectionPath } from "@/lib/auth/routes";
import type { InspectedPlace } from "@/lib/inspection";
import { SafeMarkdown } from "../../projekte/[projectId]/aufgaben/markdown";
import {
  inspectedCommentsAction,
  inspectedFilesAction,
  inspectedTasksAction,
  type CommentedObject,
} from "./actions";
import { CopyButton } from "./copy";
import { useInspected } from "./guard";
import type { CommentPart, FileItem, FilePart, TaskPart } from "./parts";

/* Every link leads to an object whose opening is noted, so none may load ahead of time. */

const ROW =
  "border-rule hover:bg-raise flex min-h-[2.625rem] items-center gap-2 border-t pointer-coarse:min-h-[3.125rem]";
const ICONS = {
  board: "layers",
  project: "projects",
  base: "database",
  base_table: "table",
} as const;
const NAME =
  "min-h-target flex min-w-0 flex-1 items-center gap-2 py-1 text-left text-sm font-[550]";

type InspectedPage = { id: string; parentId: string | null; title: string };

/** All pages of a place, unfolded: only what is opened is noted, so the tree has to tell what there is. */
export function PageTree({ pages }: { pages: InspectedPage[] }) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const { workspaceId, inspectionId } = useInspected();
  const known = new Set(pages.map(({ id }) => id));
  const below = Map.groupBy(pages, ({ parentId }) =>
    parentId && known.has(parentId) ? parentId : null,
  );
  const toggle = (id: string) =>
    setClosed((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const level = (parentId: string | null, depth: number): ReactNode => (
    <ul
      aria-label={parentId === null ? "Seiten" : undefined}
      className={depth > 0 && depth <= INDENTED_LEVELS ? INDENTED : undefined}
    >
      {below.get(parentId)!.map(({ id, title }) => {
        const isOpen = !closed.has(id);
        const hasChildren = below.has(id);
        return (
          <li key={id}>
            <TreeRow
              overview
              name={title}
              href={inspectionPath(workspaceId, inspectionId, {
                kind: "page",
                id,
              })}
              current={undefined}
              sign={<Icon name="page" />}
              fold={
                hasChildren
                  ? {
                      open: isOpen,
                      label: `Unterseiten von ${title}`,
                      onToggle: () => toggle(id),
                    }
                  : null
              }
              actions={
                <CopyButton object={{ kind: "page", id, name: title }} />
              }
            />
            {hasChildren && isOpen && level(id, depth + 1)}
          </li>
        );
      })}
    </ul>
  );
  return below.has(null) ? (
    level(null, 0)
  ) : (
    <p className="text-muted text-sm">Keine Seiten.</p>
  );
}

/** Boards, projects, bases or tables by name. */
export function NamedList({
  kind,
  items,
  label,
}: {
  kind: keyof typeof ICONS;
  items: { id: string; name: string }[];
  label: string;
}) {
  const { workspaceId, inspectionId } = useInspected();
  return (
    <ul aria-label={label}>
      {items.map(({ id, name }) => (
        <li key={id} className={ROW}>
          <Link
            href={inspectionPath(workspaceId, inspectionId, { kind, id })}
            prefetch={false}
            className={NAME}
          >
            <Icon name={ICONS[kind]} className="text-muted size-4 shrink-0" />
            <span className="min-w-0 wrap-anywhere">{name}</span>
          </Link>
          {(kind === "board" || kind === "base_table") && (
            <CopyButton object={{ kind, id, name }} />
          )}
        </li>
      ))}
    </ul>
  );
}

type Folder = { id: string | null; name: string; first: FilePart };

/** The files of a place. A folder opens in here, as it is noted like the place it belongs to. */
export function FileBrowser({
  place,
  first,
}: {
  place: InspectedPlace;
  first: FilePart;
}) {
  const { inspectionId, check } = useInspected();
  /** From the top down to the one that is shown. */
  const [path, setPath] = useState<Folder[]>([
    { id: null, name: "Alle Dateien", first },
  ]);
  const [isBusy, setBusy] = useState(false);
  const [hasFailed, setFailed] = useState(false);
  const shown = path.at(-1)!;

  async function open({ id, name }: FileItem) {
    if (isBusy) return;
    setBusy(true);
    setFailed(false);
    const part = await inspectedFilesAction(
      inspectionId,
      place,
      id,
      null,
    ).catch(() => null);
    setBusy(false);
    if (part) return setPath((now) => [...now, { id, name, first: part }]);
    setFailed(true);
    check();
  }

  return (
    <div className="flex flex-col gap-1">
      {path.length > 1 && (
        <nav aria-label="Ordner" className="text-muted flex flex-wrap text-sm">
          {path.map(({ id, name }, at) =>
            at === path.length - 1 ? (
              <span
                key={id}
                aria-current="true"
                className="text-fg min-h-target flex items-center font-semibold wrap-anywhere"
              >
                {name}
              </span>
            ) : (
              <button
                key={id}
                type="button"
                onClick={() => setPath((now) => now.slice(0, at + 1))}
                className="hover:text-fg min-h-target flex items-center gap-1.5 pr-1.5 text-left wrap-anywhere"
              >
                <span className="underline">{name}</span>
                <span aria-hidden="true">/</span>
              </button>
            ),
          )}
        </nav>
      )}
      {hasFailed && (
        <Notice tone="error">Der Ordner lässt sich gerade nicht öffnen.</Notice>
      )}
      <FolderList key={shown.id} place={place} folder={shown} onOpen={open} />
    </div>
  );
}

function FolderList({
  place,
  folder,
  onOpen,
}: {
  place: InspectedPlace;
  folder: Folder;
  onOpen: (item: FileItem) => Promise<void>;
}) {
  const { workspaceId, inspectionId } = useInspected();
  const list = useOlder(folder.first, (after) =>
    inspectedFilesAction(inspectionId, place, folder.id, after),
  );
  return (
    <>
      {list.items.length === 0 ? (
        <p className="text-muted text-sm">Keine Dateien.</p>
      ) : (
        <ul aria-label="Dateien">
          {list.items.map((item) => {
            const content = (
              <>
                <Icon name={item.icon} className="text-muted size-4 shrink-0" />
                <span className="min-w-0 wrap-anywhere">{item.name}</span>
              </>
            );
            return (
              <li key={item.id} className={ROW}>
                {item.kind === "folder" ? (
                  <button
                    type="button"
                    onClick={() => void onOpen(item)}
                    className={NAME}
                  >
                    {content}
                  </button>
                ) : (
                  <Link
                    href={inspectionPath(workspaceId, inspectionId, {
                      kind: "file",
                      id: item.id,
                    })}
                    prefetch={false}
                    className={NAME}
                  >
                    {content}
                  </Link>
                )}
                <span className="text-muted shrink-0 text-sm max-md:hidden">
                  {item.detail}
                </span>
                {item.canCopy && (
                  <CopyButton
                    object={{ kind: "file", id: item.id, name: item.name }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      <OlderButton list={list}>Weitere laden</OlderButton>
    </>
  );
}

export function TaskList({
  projectId,
  first,
}: {
  projectId: string;
  first: TaskPart;
}) {
  const { workspaceId, inspectionId } = useInspected();
  const list = useOlder(first, (after) =>
    inspectedTasksAction(workspaceId, inspectionId, projectId, after),
  );
  return (
    <>
      {list.items.length === 0 ? (
        <p className="text-muted text-sm">Keine Aufgaben.</p>
      ) : (
        <ul aria-label="Aufgaben">
          {list.items.map(({ id, href, title, status, detail }) => (
            <li key={id} className={ROW}>
              <Link href={href} prefetch={false} className={NAME}>
                <span className="flex min-w-0 flex-col">
                  <span className="wrap-anywhere">{title}</span>
                  <span className="text-muted text-[0.8125rem] font-normal wrap-anywhere">
                    <Status {...status} />
                    {detail && ` ${detail}`}
                  </span>
                </span>
              </Link>
              <CopyButton object={{ kind: "task", id, name: title }} />
            </li>
          ))}
        </ul>
      )}
      <OlderButton list={list}>Weitere laden</OlderButton>
    </>
  );
}

export function CommentList({
  of,
  first,
  people = {},
}: {
  of: CommentedObject;
  first: CommentPart;
  /** Names by the id of the account, besides those that each comment brings along. */
  people?: Record<string, string>;
}) {
  const { inspectionId } = useInspected();
  const list = useOlder(first, (after) =>
    inspectedCommentsAction(inspectionId, of, after),
  );
  return (
    <>
      <OlderButton list={list}>Ältere Kommentare laden</OlderButton>
      {list.items.length === 0 ? (
        <p className="text-muted text-sm">Keine Kommentare.</p>
      ) : (
        <ol aria-label="Kommentare" className="flex flex-col gap-4 text-sm">
          {list.items
            .toReversed()
            .map(
              ({ id, author, body, time, createdAt, isEdited, mentions }) => (
                <li key={id} className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-x-2">
                    {author.type === "import" ? (
                      <>
                        <Avatar name={author.name} />
                        <span className="min-w-0 break-words">
                          {author.name}
                        </span>
                        <span className="text-muted">
                          {`importiert durch ${actorLabel(author.importedBy)}`}
                        </span>
                      </>
                    ) : (
                      <span className="font-semibold">
                        <Actor actor={author} />
                      </span>
                    )}
                    <time dateTime={createdAt} className="text-muted text-xs">
                      {time}
                    </time>
                    {body !== null && isEdited && (
                      <span className="text-muted text-xs">bearbeitet</span>
                    )}
                  </div>
                  <div className="min-w-0 pl-[1.875rem]">
                    {body === null ? (
                      <p className="text-muted">Kommentar gelöscht.</p>
                    ) : (
                      <SafeMarkdown mentions={{ ...people, ...mentions }}>
                        {body}
                      </SafeMarkdown>
                    )}
                  </div>
                </li>
              ),
            )}
        </ol>
      )}
    </>
  );
}
