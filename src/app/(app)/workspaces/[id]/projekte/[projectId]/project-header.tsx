"use client";

import type { ComponentProps } from "react";
import { personalHead, type PersonalPlace } from "@/app/_ui/personal-head";
import { PlaceHeader } from "@/app/_ui/place-header";
import { workspaceProjectsPath } from "@/lib/auth/routes";
import { NewTaskButton } from "./aufgaben/new-task-button";

export function ProjectHeader({
  workspaceId,
  project,
  canManage,
  canAddPages,
  quickAdd,
  personal,
}: {
  workspaceId: string;
  project: { id: string; name: string; version: number; archived: boolean };
  canManage: boolean;
  canAddPages: boolean;
  /** Of a project in a personal area. */
  personal?: PersonalPlace;
  /** Null when the account may not add tasks. */
  quickAdd: Pick<
    ComponentProps<typeof NewTaskButton>,
    "options" | "sections"
  > | null;
}) {
  return (
    <PlaceHeader
      kind="project"
      workspaceId={workspaceId}
      place={project}
      canManage={canManage}
      back={{
        href: workspaceProjectsPath(workspaceId),
        label: "Zurück zu den Projekten",
      }}
      {...(personal && personalHead(personal))}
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
