"use client";

import type { ComponentProps } from "react";
import { PlaceHeader } from "@/app/_ui/place-header";
import { ARCHIVE, COPY, RENAME } from "@/app/_ui/sidebar-actions";
import { projectSettingsPath, workspaceProjectsPath } from "@/lib/auth/routes";
import { NewTaskButton } from "./aufgaben/new-task-button";

export function ProjectHeader({
  workspaceId,
  project,
  canManage,
  canAddPages,
  quickAdd,
}: {
  workspaceId: string;
  project: { id: string; name: string; version: number; archived: boolean };
  canManage: boolean;
  canAddPages: boolean;
  /** Null when the account may not add tasks. */
  quickAdd: Pick<
    ComponentProps<typeof NewTaskButton>,
    "options" | "sections"
  > | null;
}) {
  const settings = projectSettingsPath(workspaceId, project.id);
  return (
    <PlaceHeader
      kind="project"
      workspaceId={workspaceId}
      place={project}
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
        { id: "settings", label: "Einstellungen", icon: "settings" },
        ...(canManage && !project.archived ? [ARCHIVE] : []),
      ]}
      hrefs={{ invite: settings, settings }}
      back={{
        href: workspaceProjectsPath(workspaceId),
        label: "Zurück zu den Projekten",
      }}
      canAddPages={canAddPages}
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
  );
}
