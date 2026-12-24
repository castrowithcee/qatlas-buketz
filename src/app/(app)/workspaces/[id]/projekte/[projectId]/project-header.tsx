"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState, type ComponentProps } from "react";
import { archiveProjectAction, renameProjectAction } from "../actions";
import { Chip } from "@/app/_ui/chip";
import { COPY, copyLink } from "@/app/_ui/copy-link";
import { Notice } from "@/app/_ui/form";
import { Menu } from "@/app/_ui/menu";
import { PageHeader } from "@/app/_ui/page-header";
import { Rename } from "@/app/_ui/rename";
import {
  ARCHIVE,
  ArchiveProjectConfirm,
  placeForm,
  RENAME,
  useScript,
} from "@/app/_ui/sidebar-actions";
import {
  projectPath,
  projectSettingsPath,
  workspaceProjectsPath,
} from "@/lib/auth/routes";
import { NewTaskButton } from "./aufgaben/new-task-button";

/** Name of the project with its menu and the main action. The server decides what is allowed. */
export function ProjectHeader({
  workspaceId,
  project,
  canManage,
  quickAdd,
}: {
  workspaceId: string;
  project: { id: string; name: string; version: number; archived: boolean };
  canManage: boolean;
  /** Null when the account may not add tasks. */
  quickAdd: Pick<
    ComponentProps<typeof NewTaskButton>,
    "options" | "sections"
  > | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const script = useScript();
  /** As it was when renaming began, so that a change of others is noticed. */
  const [renaming, setRenaming] = useState<{
    name: string;
    version: number;
  } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<{
    tone: "info" | "error";
    text: string;
    path: string;
  } | null>(null);
  const tell = (tone: "info" | "error", text: string) =>
    setNotice({ tone, text, path: pathname });
  const settings = projectSettingsPath(workspaceId, project.id);

  async function archive() {
    setConfirming(false);
    setNotice(null);
    try {
      const state = await archiveProjectAction(
        null,
        placeForm("project", project),
      );
      if (state) tell(state.tone, state.message);
    } catch {
      tell("error", "Archivieren fehlgeschlagen.");
    }
  }

  async function select(id: string) {
    setNotice(null);
    if (id === RENAME.id) {
      setRenaming({ name: project.name, version: project.version });
    } else if (id === ARCHIVE.id) setConfirming(true);
    else if (id === COPY.id) {
      const { tone, text } = await copyLink(
        projectPath(workspaceId, project.id),
      );
      tell(tone, text);
    } else router.push(settings);
  }

  return (
    <div className="flex flex-col gap-1">
      <PageHeader
        title={project.name}
        titleField={
          renaming && (
            <span className="min-w-0 flex-1">
              <Rename
                name={renaming.name}
                label="Name des Projekts"
                maxLength={100}
                save={async (name) => {
                  const state = await renameProjectAction(
                    null,
                    placeForm(
                      "project",
                      { id: project.id, version: renaming.version },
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
        back={{
          href: workspaceProjectsPath(workspaceId),
          label: "Zurück zu den Projekten",
        }}
        menu={
          <>
            <span className="flex size-[32px] shrink-0 pointer-coarse:size-[44px]">
              {script && (
                <Menu
                  label={`Aktionen für Projekt ${project.name}`}
                  look="quiet"
                  items={[
                    ...(canManage
                      ? [
                          RENAME,
                          {
                            id: "invite",
                            label: "Personen einladen",
                            icon: "userPlus" as const,
                          },
                        ]
                      : []),
                    COPY,
                    {
                      id: "settings",
                      label: "Einstellungen",
                      icon: "settings" as const,
                    },
                    ...(canManage && !project.archived ? [ARCHIVE] : []),
                  ]}
                  onSelect={(id) => void select(id)}
                />
              )}
            </span>
            {project.archived && <Chip>Archiviert</Chip>}
          </>
        }
        action={
          quickAdd && (
            <NewTaskButton
              workspaceId={workspaceId}
              projectId={project.id}
              {...quickAdd}
            />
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
          name={project.name}
          onClose={() => setConfirming(false)}
          onConfirm={() => void archive()}
        />
      )}
    </div>
  );
}
