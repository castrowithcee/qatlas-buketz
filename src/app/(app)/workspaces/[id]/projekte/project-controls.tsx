"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Button } from "@/app/_ui/button";
import { COPY, copyLink } from "@/app/_ui/copy-link";
import { RowSection, WideRow } from "@/app/_ui/data-table";
import { NO_VALUE } from "@/app/_ui/display-options";
import { DragArea } from "@/app/_ui/drag";
import { EmptyState } from "@/app/_ui/empty-state";
import { Notice } from "@/app/_ui/form";
import { BoardColumn, laneId, LANES } from "@/app/_ui/lane";
import { Menu, type MenuItem } from "@/app/_ui/menu";
import { Rename } from "@/app/_ui/rename";
import { Sheet } from "@/app/_ui/sheet";
import {
  ARCHIVE,
  DELETE,
  endingItems,
  placeForm,
  RENAME,
} from "@/app/_ui/sidebar-actions";
import { SYMBOL, useSymbolWindow } from "@/app/_ui/symbol-window";
import { useWatch, withWatch } from "@/app/_ui/watch";
import { useOwnPlaces } from "@/app/_ui/own-places";
import { SaveTemplateSheet } from "@/app/_ui/templates/save-sheet";
import { PlaceTemplateButton } from "@/app/_ui/templates/use-place-button";
import { SAVE_TEMPLATE } from "@/app/_ui/templates/words";
import { projectPath, projectSettingsPath } from "@/lib/auth/routes";
import type { NewPlaceGroups } from "@/lib/groups";
import { renameProjectAction } from "./actions";
import { useProjects, type ProjectRow } from "./project-actions";
import {
  CreateProjectForm,
  hasListChoice,
  type NewProjectListChoice,
} from "./project-forms";

/** Titles of the ways to a new project that ask for more than its name. */
const WAYS = {
  group: "Projekt mit Gruppe anlegen",
  list: "Projekt mit anderer Liste anlegen",
} as const;

/** The main action: opens the field for a new project, and beside it the ways with a group or with other lists. */
export function NewProjectButton({
  choice,
  lists,
}: {
  choice: NewPlaceGroups | null;
  lists?: NewProjectListChoice | null;
}) {
  const { workspaceId, startAdding } = useProjects();
  const [way, setWay] = useState<keyof typeof WAYS>();
  const ways: MenuItem[] = [];
  if (choice && choice.groups.length > 0) {
    ways.push({ id: "group", label: "Mit Gruppe anlegen", icon: "users" });
  }
  if (hasListChoice(lists)) {
    ways.push({
      id: "list",
      label: "Mit anderer Liste anlegen",
      icon: "circleCheck",
    });
  }
  return (
    <div className="flex items-center gap-1">
      {ways.length > 0 && (
        <Menu
          label="Weitere Wege, ein Projekt anzulegen"
          look="quiet"
          items={ways}
          onSelect={(id) => setWay(id as keyof typeof WAYS)}
        />
      )}
      <PlaceTemplateButton kind="project" compact />
      <Button
        look="primary"
        icon="plus"
        compact
        data-tip="Projekt anlegen"
        aria-description="Projekt anlegen"
        onClick={startAdding}
      >
        Projekt
      </Button>
      {way && (
        <Sheet
          title={WAYS[way]}
          footer={null}
          onClose={() => setWay(undefined)}
        >
          <CreateProjectForm
            workspaceId={workspaceId}
            choice={choice}
            lists={lists}
          />
        </Sheet>
      )}
    </div>
  );
}

function NewProjectName() {
  const { create, stopAdding, newName } = useProjects();
  return (
    <Rename
      name=""
      label="Name des neuen Projekts"
      placeholder="Name des neuen Projekts"
      maxLength={100}
      draft={newName}
      save={create}
      onClose={stopAdding}
    />
  );
}

/** Above a chart. */
export function NewProjectField() {
  if (!useProjects().isAdding) return null;
  return (
    <div className="max-w-md">
      <NewProjectName />
    </div>
  );
}

/** Before the rows of the table. */
export function NewProjectRow({ columns }: { columns: number }) {
  if (!useProjects().isAdding) return null;
  return (
    <RowSection>
      <WideRow columns={columns}>
        <div className="max-w-md">
          <NewProjectName />
        </div>
      </WideRow>
    </RowSection>
  );
}

/** In the column without a status, which a new project starts in. */
export function NewProjectCard() {
  if (!useProjects().isAdding) return null;
  return (
    <div className="border-line bg-bg rounded-box border p-3">
      <NewProjectName />
    </div>
  );
}

/** That column, while a filter leaves it out. */
export function NewProjectLane() {
  if (!useProjects().isAdding) return null;
  return (
    <BoardColumn
      id={laneId(NO_VALUE)}
      name="Ohne Status"
      above={<NewProjectCard />}
    />
  );
}

/** The workspace has no project that the account sees. isTold: something else on the page says so already. */
export function NoProjects({
  canCreate,
  isTold = false,
}: {
  canCreate: boolean;
  isTold?: boolean;
}) {
  const { isAdding, startAdding } = useProjects();
  if (isAdding) {
    return (
      <div className="max-w-md">
        <NewProjectName />
      </div>
    );
  }
  if (isTold) return null;
  return canCreate ? (
    <EmptyState
      title="Womit fangt ihr an?"
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <PlaceTemplateButton kind="project" />
          <Button look="primary" icon="plus" onClick={startAdding}>
            Erstes Projekt anlegen
          </Button>
        </div>
      }
    >
      Ein Projekt bündelt Aufgaben, Dokumentation und Dateien zu einem Vorhaben.
    </EmptyState>
  ) : (
    <EmptyState title="Noch kein Projekt für dich">
      Hier stehen die Projekte, zu denen dich jemand hinzufügt.
    </EmptyState>
  );
}

/** What the last change had to say, above the projects, because its row can move or go. */
export function ProjectMessages() {
  const { message, pending } = useProjects();
  return (
    <>
      <p role="status" className="sr-only">
        {pending ? "Wird gespeichert." : ""}
      </p>
      {message && (
        <div className="bg-bg sticky top-(--top-bar) z-10 wrap-anywhere">
          <Notice tone={message.tone}>
            {message.text}
            {message.href && (
              <>
                {" "}
                <Link
                  href={message.href}
                  className="min-h-target inline-flex items-center underline"
                >
                  Öffnen
                </Link>
              </>
            )}
          </Notice>
        </div>
      )}
    </>
  );
}

/** The name of a project, or the field that changes it. */
export function ProjectName({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  const { renaming, setRenaming, editedName } = useProjects();
  if (renaming?.id !== id) return children;
  return (
    <span className="flex min-h-11 items-center py-1">
      <Rename
        name={renaming.name}
        label="Name des Projekts"
        maxLength={100}
        draft={editedName}
        save={async (name) => {
          const state = await renameProjectAction(
            null,
            placeForm("project", renaming, name),
          );
          if (state?.tone === "error") return state.message;
        }}
        onClose={() => setRenaming(null)}
      />
    </span>
  );
}

const STATUS = "status:";
const PERIOD = "period";

/** What can be done with a project. Its status is also the way to another column without dragging. */
export function ProjectMenu({ project }: { project: ProjectRow }) {
  const router = useRouter();
  const openSymbol = useSymbolWindow();
  const {
    workspaceId,
    statuses,
    setRenaming,
    setStatus,
    askPeriod,
    askArchive,
    askDelete,
    tell,
  } = useProjects();
  const [choosing, setChoosing] = useState(false);
  const [saving, setSaving] = useState(false);
  const { templates, personal } = useOwnPlaces();
  const { id, name, canManage, statusId } = project;
  const canSave = canManage && templates.has(workspaceId) && !personal.has(id);
  const watch = useWatch({ kind: "project", id }, (tone, text) =>
    tell({ tone, text }),
  );

  const items: MenuItem[] = choosing
    ? [
        ...[...statuses, { id: "", name: "Ohne Status" }].map((status) => ({
          id: STATUS + status.id,
          label: status.name,
          checked: status.id === (statusId ?? ""),
          group: "Status",
        })),
        {
          id: "back",
          label: "Alle Aktionen",
          icon: "back",
          keep: true,
          separated: true,
        },
      ]
    : [
        ...(canManage
          ? [
              RENAME,
              SYMBOL,
              {
                id: "status",
                label: "Status ändern",
                icon: "columns" as const,
                more: true,
              },
              {
                id: PERIOD,
                label: "Zeitraum ändern",
                icon: "calendar" as const,
              },
            ]
          : []),
        COPY,
        { id: "settings", label: "Einstellungen", icon: "settings" },
        ...(canSave ? [SAVE_TEMPLATE] : []),
        ...(canManage ? endingItems(project) : []),
      ];

  async function select(chosen: string) {
    if (chosen === "status" || chosen === "back") {
      return setChoosing(chosen === "status");
    }
    tell(null);
    if (watch.select(chosen)) return;
    if (chosen.startsWith(STATUS)) {
      const next = chosen.slice(STATUS.length) || null;
      if (next !== statusId) setStatus(project, next);
    } else if (chosen === RENAME.id) setRenaming(project);
    else if (chosen === SYMBOL.id) openSymbol({ kind: "project", id, name });
    else if (chosen === PERIOD) askPeriod(project);
    else if (chosen === SAVE_TEMPLATE.id) setSaving(true);
    else if (chosen === ARCHIVE.id) askArchive(project);
    else if (chosen === DELETE.id) askDelete(project);
    else if (chosen === COPY.id) {
      tell(await copyLink(projectPath(workspaceId, id)));
    } else router.push(projectSettingsPath(workspaceId, id));
  }

  return (
    <span data-project={id} className="flex shrink-0">
      <Menu
        label={`Aktionen für Projekt ${name}`}
        look="quiet"
        items={choosing ? items : withWatch(items, watch.items)}
        searchable
        onSelect={(chosen) => void select(chosen)}
        onToggle={(isOpen) => {
          watch.load(isOpen);
          if (!isOpen) setChoosing(false);
        }}
      />
      {saving && (
        <SaveTemplateSheet
          workspaceId={workspaceId}
          kind="project"
          id={id}
          title={name}
          isPersonal={false}
          onClose={() => setSaving(false)}
          onSaved={(text) => {
            setSaving(false);
            tell({ tone: "info", text });
          }}
        />
      )}
    </span>
  );
}

/** The columns of the board: a project dropped on one gets its status. */
export function ProjectLanes({
  versions,
  children,
}: {
  /** Version of every shown project. */
  versions: Record<string, number>;
  children: ReactNode;
}) {
  const { setStatus } = useProjects();
  return (
    <DragArea
      className={LANES}
      onDrop={({ item, list }) =>
        setStatus(
          { id: item, version: versions[item]! },
          list === NO_VALUE ? null : list,
        )
      }
    >
      {children}
    </DragArea>
  );
}
