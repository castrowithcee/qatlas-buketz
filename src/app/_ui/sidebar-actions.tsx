"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import {
  addBaseAction,
  archiveBaseAction,
  renameBaseAction,
} from "@/app/(app)/workspaces/[id]/bases/actions";
import {
  addProjectAction,
  archiveProjectAction,
  renameProjectAction,
} from "@/app/(app)/workspaces/[id]/projekte/actions";
import {
  addTeamspaceAction,
  archiveTeamspaceAction,
  renameTeamspaceAction,
} from "@/app/(app)/workspaces/[id]/wissen/actions";
import {
  basePath,
  placeSettingsPath,
  projectPath,
  teamspacePath,
  workspaceMembersPath,
  workspaceProjectsPath,
} from "@/lib/auth/routes";
import { Button } from "./button";
import { ConfirmSheet } from "./confirm-sheet";
import { COPY, copyLink } from "./copy-link";
import { EmbedSheet } from "./embed/embed-sheet";
import { EMBED } from "./embed/words";
import { Notice } from "./form";
import { HANDOVER, HandoverSheet, type HandedPlace } from "./handover";
import { Icon } from "./icons";
import { Menu, type MenuItem } from "./menu";
import type { NavPlace, NavWorkspace } from "./nav-entries";
import { DeletePlaceSheet, type DeletablePlace } from "./delete-place";
import { useOwnPlaces } from "./own-places";
import { TeamspaceShareSheet } from "./public-share-section";
import { Rename } from "./rename";
import { administrationStart, readableAreas } from "./settings-nav";
import { SYMBOL, useSymbolWindow } from "./symbol-window";
import { SaveTemplateSheet } from "./templates/save-sheet";
import { SAVE_TEMPLATE } from "./templates/words";
import { useTableActions } from "./table-menu";
import { useScript } from "./use-script";
import { useWatch, withWatch, type Tell, type WatchTarget } from "./watch";

export type Kind = "project" | "teamspace" | "base";

/** What differs between the kinds of place. */
export const KINDS = {
  project: {
    idField: "projectId",
    label: "Name des Projekts",
    archived: "Projekt archiviert.",
    path: projectPath,
    add: addProjectAction,
    rename: renameProjectAction,
    archive: archiveProjectAction,
  },
  teamspace: {
    idField: "teamspaceId",
    label: "Name des Teamspace",
    archived: "Teamspace archiviert.",
    path: teamspacePath,
    add: addTeamspaceAction,
    rename: renameTeamspaceAction,
    archive: archiveTeamspaceAction,
  },
  base: {
    idField: "baseId",
    label: "Name der Base",
    archived: "Base archiviert.",
    path: basePath,
    add: addBaseAction,
    rename: renameBaseAction,
    archive: archiveBaseAction,
  },
};

const SLOT =
  "flex size-[32px] shrink-0 items-center justify-center pointer-coarse:size-[44px]";

export function RowMenu({
  name,
  items,
  onSelect,
  watched,
}: {
  name: string;
  items: MenuItem[];
  onSelect: (id: string) => void;
  /** What can also be watched, and where the answer to that goes. */
  watched?: { target: WatchTarget; tell: Tell };
}) {
  const watch = useWatch(watched?.target ?? null, (tone, text) =>
    watched?.tell(tone, text),
  );
  return (
    <span
      className={`${SLOT} opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-aria-expanded:opacity-100 pointer-coarse:opacity-100`}
    >
      {useScript() && (
        <Menu
          label={`Aktionen für ${name}`}
          look="quiet"
          items={withWatch(items, watch.items)}
          onSelect={(id) => void (watch.select(id) || onSelect(id))}
          onToggle={watch.load}
        />
      )}
    </span>
  );
}

export function AddPlace({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <span className={SLOT}>
      {useScript() && (
        <Button
          look="quiet"
          icon="plus"
          label={label}
          // The second click of a double click.
          onClick={(event) => event.detail < 2 && onClick()}
        />
      )}
    </span>
  );
}

/** The row of an empty group. */
export function AddFirst({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <div className="min-h-target flex">
      {useScript() && (
        <button
          type="button"
          onClick={(event) => event.detail < 2 && onClick()}
          className="hover:bg-hover text-accent rounded-control min-h-target flex w-full items-center gap-2 py-1 pr-2 pl-4 text-sm"
        >
          <Icon name="plus" />
          <span className="min-w-0 truncate">{children}</span>
        </button>
      )}
    </div>
  );
}

export const RENAME = {
  id: "rename",
  label: "Umbenennen",
  icon: "edit",
} as const;
export const ARCHIVE = {
  id: "archive",
  label: "Archivieren",
  icon: "archive",
  separated: true,
} as const;
/** The public link of a teamspace. */
export const PUBLISH = {
  id: "publish",
  label: "Öffentlicher Link",
  icon: "globe",
} as const;
export const DELETE = {
  id: "delete",
  label: "Löschen",
  icon: "trash",
  danger: true,
} as const;

/** The end of the menu of a place, for who manages it. */
export const endingItems = ({ archived }: { archived: boolean }): MenuItem[] =>
  archived ? [{ ...DELETE, separated: true }] : [ARCHIVE, DELETE];

/**
 * The menu of a place. What leads to a page has its address as id. The settings are offered to who
 * may change them, everybody else gets the pages of them that they may use.
 */
export function placeItems(
  kind: Kind,
  workspaceId: string,
  place: { id: string; archived: boolean },
  canManage: boolean,
  canImport: boolean,
  /** Whether it lies in the own personal area. */
  isOwn: boolean,
  canSaveTemplate = false,
): MenuItem[] {
  const path = (page?: string) =>
    placeSettingsPath(workspaceId, { kind, id: place.id }, page);
  return [
    ...(canManage
      ? [
          RENAME,
          SYMBOL,
          {
            id: path("/personen"),
            ...(kind === "teamspace"
              ? { label: "Teilen", icon: "share" as const }
              : { label: "Personen einladen", icon: "userPlus" as const }),
          },
          ...(kind === "teamspace" ? [PUBLISH] : []),
          {
            id: path(),
            label: "Einstellungen",
            icon: "settings" as const,
          },
        ]
      : [
          {
            id: path("/personen"),
            label: "Personen",
            icon: "users" as const,
          },
          // Who manages the project finds them in its settings.
          ...(kind === "project"
            ? [
                {
                  id: path("/anweisungen"),
                  label: "Anweisungen",
                  icon: "comment" as const,
                },
              ]
            : []),
        ]),
    {
      id: path("/export"),
      label: "Exportieren",
      icon: "download" as const,
    },
    ...(canImport && !(kind === "base" && place.archived)
      ? [
          {
            id: path(kind === "base" ? "/import" : "/seiten-import"),
            label: kind === "base" ? "Importieren" : "Seiten importieren",
            icon: "upload" as const,
          },
        ]
      : []),
    ...(kind === "base" ? [EMBED] : []),
    ...(isOwn ? [HANDOVER] : []),
    COPY,
    ...(canSaveTemplate ? [SAVE_TEMPLATE] : []),
    ...(canManage ? endingItems(place) : []),
  ];
}

export function placeForm(
  kind: Kind,
  { id, version }: { id: string; version: number },
  name?: string,
) {
  const data = new FormData();
  data.set(KINDS[kind].idField, id);
  data.set("version", String(version));
  if (name !== undefined) data.set("name", name);
  else data.set("archived", "true");
  return data;
}

/** There is no way back for a project, so it asks first. */
export function ArchiveProjectConfirm({
  name,
  onClose,
  onConfirm,
}: {
  name: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmSheet
      title="Projekt archivieren"
      confirm="Archivieren"
      onClose={onClose}
      onConfirm={onConfirm}
    >
      „{name}“ archivieren? Ein archiviertes Projekt lässt sich nicht
      zurückholen.
    </ConfirmSheet>
  );
}

/**
 * Creating, renaming and the menus of the rows of the sidebar. The state lives here and not in the
 * rows, which come and go when the page reloads.
 */
export function useRowActions(
  workspace: NavWorkspace | undefined,
  pathname: string,
) {
  const router = useRouter();
  const openSymbol = useSymbolWindow();
  const creating = useRef(false);
  const tables = useTableActions({
    workspaceId: workspace?.id ?? "",
    pathname,
  });
  /** As it was when renaming began, so that a change of others is noticed. */
  const [renaming, setRenaming] = useState<
    | (Omit<NavPlace, "canManage" | "canEdit"> & { kind: Kind; at?: string })
    | null
  >(null);
  const [notice, setNotice] = useState<{
    tone: "info" | "error";
    text: string;
    path: string;
  } | null>(null);
  const [confirming, setConfirming] = useState<NavPlace | null>(null);
  const [deleting, setDeleting] = useState<DeletablePlace | null>(null);
  const [publishing, setPublishing] = useState<NavPlace | null>(null);
  const { own, personal, templates } = useOwnPlaces();
  const [saving, setSaving] = useState<
    (NavPlace & { kind: "project" | "teamspace" }) | null
  >(null);
  /** Of the rows here only bases can lie in the own area. */
  const [handedBase, setHandedBase] = useState<HandedPlace | null>(null);
  const [embedding, setEmbedding] = useState<NavPlace | null>(null);
  // A new place is renamed once it is open: opening a page would take the focus from the field.
  if (renaming?.at === pathname) setRenaming({ ...renaming, at: undefined });

  const tell = (tone: "info" | "error", text: string, path = pathname) =>
    setNotice({ tone, text, path });

  async function create(kind: Kind) {
    if (!workspace || creating.current) return;
    creating.current = true;
    setNotice(null);
    try {
      const added = await KINDS[kind].add(workspace.id);
      if (added.status === "error") return tell("error", added.message);
      const at = KINDS[kind].path(workspace.id, added.id);
      const { id, name, version } = added;
      setRenaming({ kind, id, name, version, at });
      router.push(at);
    } catch {
      tell("error", "Anlegen fehlgeschlagen.");
    } finally {
      creating.current = false;
    }
  }

  async function archive(kind: Kind, place: NavPlace) {
    setNotice(null);
    try {
      const state = await KINDS[kind].archive(null, placeForm(kind, place));
      if (state) tell(state.tone, state.message);
    } catch {
      tell("error", "Archivieren fehlgeschlagen.");
    }
  }

  async function copy(path: string) {
    const { tone, text } = await copyLink(path);
    tell(tone, text);
  }

  function field(kind: Kind, id: string) {
    if (renaming?.kind !== kind || renaming.id !== id || renaming.at) return;
    const target = renaming;
    return (
      <Rename
        name={target.name}
        label={KINDS[kind].label}
        maxLength={100}
        save={async (name) => {
          const state = await KINDS[kind].rename(
            null,
            placeForm(kind, target, name),
          );
          if (state?.tone === "error") return state.message;
        }}
        onClose={() =>
          setRenaming((now) => (now?.id === target.id ? null : now))
        }
      />
    );
  }

  function placeMenu(kind: Kind, place: NavPlace, archived: boolean) {
    const path = KINDS[kind].path(workspace!.id, place.id);
    return (
      <RowMenu
        name={place.name}
        watched={
          kind === "project"
            ? { target: { kind, id: place.id }, tell }
            : undefined
        }
        items={placeItems(
          kind,
          workspace!.id,
          { id: place.id, archived },
          place.canManage,
          place.canEdit,
          own.has(place.id),
          kind !== "base" &&
            place.canManage &&
            templates.has(workspace!.id) &&
            !personal.has(place.id),
        )}
        onSelect={(id) => {
          if (id === "rename") {
            const { name, version } = place;
            setRenaming({ kind, id: place.id, name, version });
          } else if (id === SYMBOL.id) {
            openSymbol({ kind, id: place.id, name: place.name });
          } else if (id === PUBLISH.id) setPublishing(place);
          else if (id === HANDOVER.id) setHandedBase(place);
          else if (id === EMBED.id) setEmbedding(place);
          else if (id === SAVE_TEMPLATE.id && kind !== "base") {
            setSaving({ ...place, kind });
          } else if (id === "copy") void copy(path);
          else if (id === "archive") {
            // There is no way back for a project.
            if (kind === "project") setConfirming(place);
            else void archive(kind, place);
          } else if (id === DELETE.id) {
            setNotice(null);
            setDeleting({ ...place, kind, archived });
          } else router.push(id);
        }}
      />
    );
  }

  const administration = workspace && administrationStart(workspace);
  return {
    create,
    field,
    tables,
    projectMenu: (project: NavPlace & { archived: boolean }) =>
      placeMenu("project", project, project.archived),
    teamspaceMenu: (teamspace: NavPlace, archived = false) =>
      placeMenu("teamspace", teamspace, archived),
    baseMenu: (base: NavPlace, archived = false) =>
      placeMenu("base", base, archived),
    workspaceMenu: () =>
      workspace && (
        <RowMenu
          name={workspace.name}
          items={[
            ...(workspace.canRename ? [SYMBOL] : []),
            ...(administration
              ? [
                  {
                    id: administration.href,
                    label: "Verwaltung",
                    icon: "settings" as const,
                  },
                ]
              : []),
            ...(workspace.canManageMembers
              ? [
                  {
                    id: workspaceMembersPath(workspace.id),
                    label: "Personen einladen",
                    icon: "userPlus" as const,
                  },
                ]
              : []),
            ...readableAreas(workspace).map(({ title, href, icon }) => ({
              id: href,
              label: title,
              icon,
            })),
            COPY,
          ]}
          onSelect={(id) => {
            if (id === "copy") {
              void copy(workspaceProjectsPath(workspace.id));
            } else if (id === SYMBOL.id) {
              const { id, name } = workspace;
              openSymbol({ kind: "workspace", id, name });
            } else router.push(id);
          }}
        />
      ),
    messages: (
      <>
        {notice?.path === pathname && (
          <div className="px-2 pt-2 wrap-anywhere">
            <Notice tone={notice.tone}>{notice.text}</Notice>
          </div>
        )}
        {confirming && (
          <ArchiveProjectConfirm
            name={confirming.name}
            onClose={() => setConfirming(null)}
            onConfirm={() => {
              setConfirming(null);
              void archive("project", confirming);
            }}
          />
        )}
        {embedding && (
          <EmbedSheet
            workspaceId={workspace!.id}
            object={{ kind: "base", id: embedding.id, name: embedding.name }}
            onClose={() => setEmbedding(null)}
          />
        )}
        {saving && (
          <SaveTemplateSheet
            workspaceId={workspace!.id}
            kind={saving.kind}
            id={saving.id}
            title={saving.name}
            isPersonal={false}
            onClose={() => setSaving(null)}
            onSaved={(text) => {
              setSaving(null);
              tell("info", text);
            }}
          />
        )}
        {publishing && (
          <TeamspaceShareSheet
            teamspace={publishing}
            onClose={() => setPublishing(null)}
          />
        )}
        {handedBase && workspace && (
          <HandoverSheet
            workspaceId={workspace.id}
            kind="base"
            place={handedBase}
            onClose={() => setHandedBase(null)}
          />
        )}
        {deleting && (
          <DeletePlaceSheet
            place={deleting}
            onClose={() => setDeleting(null)}
          />
        )}
        <div className="px-2 empty:hidden">{tables.messages}</div>
      </>
    ),
  };
}

export type RowActions = ReturnType<typeof useRowActions>;
