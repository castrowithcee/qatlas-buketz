import type { ReactNode } from "react";
import { canMoveAny, movableTasks, type TaskPlace } from "./place";
import { ProjectMoveProvider } from "./project-move";

/** Around list, board or table: its tasks can be moved to other projects, as far as the rights go. */
export function ProjectMoves({
  place,
  groups,
  byProject,
  children,
}: {
  place: TaskPlace;
  groups: Parameters<typeof movableTasks>[1];
  /** Whether the groups are projects. */
  byProject: boolean;
  children: ReactNode;
}) {
  return (
    <ProjectMoveProvider
      workspaceId={place.workspaceId}
      projects={place.moveProjects}
      isAllowed={canMoveAny(place)}
      tasks={movableTasks(place, groups, byProject)}
    >
      {children}
    </ProjectMoveProvider>
  );
}
