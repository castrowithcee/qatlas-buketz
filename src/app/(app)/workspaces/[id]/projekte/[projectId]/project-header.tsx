"use client";

import type { ComponentProps } from "react";
import { Chip } from "@/app/_ui/chip";
import { AreaRules } from "@/app/_ui/inspection/area-rules";
import type { AreaRulesText } from "@/app/_ui/inspection/area-rules-data";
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
  /** Of a project in a personal area: where it leads back to, and whose it is for others. */
  personal?: {
    href: string;
    own: boolean;
    ownerName: string;
    rules: AreaRulesText | null;
  };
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
      back={
        personal
          ? { href: personal.href, label: "Zurück zum persönlichen Bereich" }
          : {
              href: workspaceProjectsPath(workspaceId),
              label: "Zurück zu den Projekten",
            }
      }
      crumb={
        personal && {
          href: personal.href,
          label: personal.own
            ? "Persönlich"
            : `Persönlich von ${personal.ownerName}`,
        }
      }
      // A phone has no crumb.
      badge={
        personal && (
          <>
            <span className="shrink-0 md:hidden">
              <Chip>Persönlich</Chip>
            </span>
            {personal.rules && <AreaRules rules={personal.rules} compact />}
          </>
        )
      }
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
