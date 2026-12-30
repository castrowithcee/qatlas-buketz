"use client";

import {
  usePathname,
  useRouter,
  useSelectedLayoutSegments,
} from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { NewBoardButton } from "./boards/new-board";
import { buttonClass } from "./button";
import { Chip } from "./chip";
import { COPY, copyLink } from "./copy-link";
import { DeletePlaceSheet } from "./delete-place";
import { EmbedSheet } from "./embed/embed-sheet";
import { EMBED } from "./embed/words";
import { Notice } from "./form";
import { HANDOVER, HandoverSheet } from "./handover";
import { Icon } from "./icons";
import { useOwnPlaces } from "./own-places";
import { Menu } from "./menu";
import { NewPageButton } from "./new-page";
import { PageHeader } from "./page-header";
import { useLockWindow } from "./lock";
import { PlaceActionSlot } from "./place-action";
import { PublicMark, usePublicMarks } from "./public-mark";
import { TeamspaceShareSheet } from "./public-share-section";
import { Rename } from "./rename";
import {
  ARCHIVE,
  ArchiveProjectConfirm,
  DELETE,
  KINDS,
  placeForm,
  placeItems,
  PUBLISH,
  RENAME,
  type Kind,
} from "./sidebar-actions";
import { SymbolButton } from "./symbol-button";
import { SYMBOL, useSymbolWindow } from "./symbol-window";
import { newPlaces } from "./templates/new-places";
import { SaveTemplateSheet } from "./templates/save-sheet";
import { TemplateBoardButton } from "./templates/use-board";
import { SAVE_TEMPLATE } from "./templates/words";
import { useScript } from "./use-script";
import { useWatch, withWatch } from "./watch";

const KIND_NAMES = {
  project: "Projekt",
  teamspace: "Teamspace",
  base: "Base",
} as const;

/**
 * What of a place its layout shows: the list of its pages, boards or files, one of them ("page",
 * also for a folder or a board), its settings, or its tasks.
 */
function usePlaceView(
  kind: Kind,
): "pages" | "boards" | "files" | "page" | "settings" | "tasks" | "chat" {
  // Not from the address, which names a task that lies beside the page.
  const [area, below] = useSelectedLayoutSegments();
  if (area === (kind === "project" ? "dokumentation" : "seiten")) {
    return below === undefined ? "pages" : "page";
  }
  if (area === "boards") return below === undefined ? "boards" : "page";
  if (area === "dateien") return below === undefined ? "files" : "page";
  if (area === "einstellungen") return "settings";
  if (area === "chat") return "chat";
  return kind === "project" ? "tasks" : "pages";
}

const LOCK = {
  id: "lock",
  label: "Wer darf bearbeiten?",
  icon: "lock" as const,
};

/**
 * Name of a place with its menu and the main action, for its layout. The server
 * decides what is allowed.
 */
export function PlaceHeader({
  kind,
  workspaceId,
  place,
  canManage,
  back,
  crumb,
  badge,
  canAddPages,
  action,
}: {
  kind: Kind;
  workspaceId: string;
  place: { id: string; name: string; version: number; archived: boolean };
  canManage: boolean;
  back: { href: string; label: string };
  crumb?: { href: string; label: string };
  /** Behind the menu, such as a mark of the place. */
  badge?: ReactNode;
  canAddPages: boolean;
  /** The main action where the tasks are, or of what a base shows. */
  action?: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const script = useScript();
  const openSymbol = useSymbolWindow();
  const openLock = useLockWindow();
  const { own, personal, templates } = useOwnPlaces();
  const isOwn = own.has(place.id);
  // Of the places in a personal area only a base can become a template.
  const canSaveTemplate =
    canManage &&
    templates.has(workspaceId) &&
    (kind === "base" || !personal.has(place.id));
  const [saving, setSaving] = useState(false);
  /** Set when the place has just been made of a template. */
  const [arrived] = useState(() => newPlaces.get(place.id));
  useEffect(() => void newPlaces.delete(place.id), [place.id]);
  const [handsOver, setHandsOver] = useState(false);
  const [embedding, setEmbedding] = useState(false);
  const view = usePlaceView(kind);
  /** As it was when renaming began, so that a change of others is noticed. */
  const [renaming, setRenaming] = useState<{
    name: string;
    version: number;
  } | null>(() =>
    arrived === undefined ? null : { name: place.name, version: place.version },
  );
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const marks = usePublicMarks();
  const [notice, setNotice] = useState<{
    tone: "info" | "error";
    text: string;
    path: string;
  } | null>(() =>
    arrived ? { tone: "info", text: arrived, path: pathname } : null,
  );
  const tell = (tone: "info" | "error", text: string) =>
    setNotice({ tone, text, path: pathname });
  const { path, label, rename, archive: archiveAction } = KINDS[kind];
  const watch = useWatch(
    kind === "project" ? { kind, id: place.id } : null,
    tell,
  );
  const home = path(workspaceId, place.id);

  async function archive() {
    setConfirming(false);
    setNotice(null);
    try {
      const state = await archiveAction(null, placeForm(kind, place));
      if (state) tell(state.tone, state.message);
    } catch {
      tell("error", "Archivieren fehlgeschlagen.");
    }
  }

  async function select(id: string) {
    setNotice(null);
    if (watch.select(id)) return;
    if (id === RENAME.id) {
      setRenaming({ name: place.name, version: place.version });
    } else if (id === SYMBOL.id) {
      openSymbol({ kind, id: place.id, name: place.name });
    } else if (id === LOCK.id) {
      openLock?.();
    } else if (id === ARCHIVE.id) {
      // There is no way back for a project.
      if (kind === "project") setConfirming(true);
      else await archive();
    } else if (id === HANDOVER.id) {
      setHandsOver(true);
    } else if (id === EMBED.id) {
      setEmbedding(true);
    } else if (id === SAVE_TEMPLATE.id) {
      setSaving(true);
    } else if (id === DELETE.id) {
      setDeleting(true);
    } else if (id === PUBLISH.id) {
      setPublishing(true);
    } else if (id === COPY.id) {
      const { tone, text } = await copyLink(home);
      tell(tone, text);
    } else router.push(id);
  }

  const items = placeItems(
    kind,
    workspaceId,
    place,
    canManage,
    canAddPages,
    isOwn,
    canSaveTemplate,
  );

  // A page has its own way back.
  const isBelow = view === "settings" && kind !== "project";
  const wayBack = isBelow
    ? { href: home, label: `Zurück zu ${place.name}` }
    : back;
  return (
    <div className="flex flex-col gap-1">
      <PageHeader
        title={place.name}
        icon={
          <SymbolButton
            kind={kind}
            id={place.id}
            name={place.name}
            canChange={canManage}
          />
        }
        titleHref={isBelow || view === "page" ? home : undefined}
        hasOwnTitle={view === "page"}
        titleField={
          renaming && (
            <span className="min-w-0 flex-1">
              <Rename
                name={renaming.name}
                label={label}
                maxLength={100}
                save={async (name) => {
                  const state = await rename(
                    null,
                    placeForm(
                      kind,
                      { id: place.id, version: renaming.version },
                      name,
                    ),
                  );
                  if (state?.tone === "error") return state.message;
                }}
                onClose={() => setRenaming(null)}
              />
            </span>
          )
        }
        back={view === "page" ? undefined : wayBack}
        crumb={crumb}
        menu={
          <>
            <span className="flex size-[32px] shrink-0 pointer-coarse:size-[44px]">
              {script && (
                <Menu
                  label={`Aktionen für ${KIND_NAMES[kind]} ${place.name}`}
                  look="quiet"
                  items={withWatch(items, [
                    ...watch.items,
                    ...(openLock ? [LOCK] : []),
                  ])}
                  onSelect={(id) => void select(id)}
                  onToggle={watch.load}
                />
              )}
            </span>
            {kind === "teamspace" && marks.teamspaces.includes(place.id) && (
              <PublicMark
                onOpen={canManage ? () => setPublishing(true) : undefined}
              />
            )}
            {badge}
            {place.archived && <Chip>Archiviert</Chip>}
          </>
        }
        action={
          view === "chat" ? undefined : view === "files" ||
            view === "settings" ? (
            <PlaceActionSlot />
          ) : view === "tasks" || kind === "base" ? (
            action
          ) : view === "boards" ? (
            canAddPages && (
              <div className="flex items-start gap-2">
                <TemplateBoardButton
                  workspaceId={workspaceId}
                  place={{ kind, id: place.id }}
                  compact
                />
                <NewBoardButton
                  workspaceId={workspaceId}
                  place={{ kind, id: place.id }}
                  compact
                />
              </div>
            )
          ) : (
            view === "pages" &&
            canAddPages && (
              <NewPageButton
                workspaceId={workspaceId}
                place={{ kind, id: place.id }}
                title="Seite anlegen"
                onRefused={(message) => tell("error", message)}
                className={buttonClass("primary", "compact")}
              >
                <Icon name="plus" />
                <span className="max-md:sr-only">Seite</span>
              </NewPageButton>
            )
          )
        }
      />
      {notice?.path === pathname && (
        <div className="wrap-anywhere">
          <Notice tone={notice.tone}>{notice.text}</Notice>
        </div>
      )}
      {confirming && (
        <ArchiveProjectConfirm
          name={place.name}
          onClose={() => setConfirming(false)}
          onConfirm={() => void archive()}
        />
      )}
      {saving && (
        <SaveTemplateSheet
          workspaceId={workspaceId}
          kind={kind}
          id={place.id}
          title={place.name}
          isPersonal={personal.has(place.id)}
          onClose={() => setSaving(false)}
          onSaved={(text) => {
            setSaving(false);
            tell("info", text);
          }}
        />
      )}
      {publishing && (
        <TeamspaceShareSheet
          teamspace={place}
          onClose={() => setPublishing(false)}
        />
      )}
      {embedding && (
        <EmbedSheet
          workspaceId={workspaceId}
          object={{ kind: "base", id: place.id, name: place.name }}
          onClose={() => setEmbedding(false)}
        />
      )}
      {handsOver && kind !== "teamspace" && (
        <HandoverSheet
          workspaceId={workspaceId}
          kind={kind}
          place={place}
          onClose={() => setHandsOver(false)}
        />
      )}
      {deleting && (
        <DeletePlaceSheet
          place={{ ...place, kind }}
          onClose={() => setDeleting(false)}
        />
      )}
    </div>
  );
}
