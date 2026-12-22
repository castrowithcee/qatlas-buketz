import { listShareTargets, previewSharing } from "@/lib/tasks";
import type { TaskContext } from "./context";
import { ProjectList } from "./project-list";

export async function ProjectsSection({
  actor,
  workspaceId,
  projectId,
  task,
  canEdit,
}: TaskContext) {
  const targets = canEdit ? await listShareTargets(actor, task.id) : [];
  // Whether a project can be left, hidden ones considered, only the preview knows.
  const projects = await Promise.all(
    task.projects.map(async (project) => ({
      ...project,
      removable:
        canEdit &&
        (
          await previewSharing(actor, task.id, project.id, {
            change: "remove",
            scope: "task",
          })
        ).status === "remove",
    })),
  );
  return (
    <ProjectList
      target={{ workspaceId, projectId, taskId: task.id }}
      projects={projects}
      hidden={task.hiddenProjects}
      targets={targets}
    />
  );
}
