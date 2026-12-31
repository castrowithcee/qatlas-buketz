import type { Metadata } from "next";
import { ItemPage } from "@/app/_ui/item-view";
import { projectPath } from "@/lib/auth/routes";
import { requireProject } from "../../project";
import { OpenTask } from "../detail/open-task";
import { isTaskId } from "../detail/task-id";
import { PaneHead } from "../detail/task-pane";

export const metadata: Metadata = { title: "Aufgabe – Qatlas One" };

/** A task opened by its address or reloaded, whatever the account opens its tasks as. */
export default async function TaskPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string; taskId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const address = await params;
  const { project } = await requireProject(address.id, address.projectId);
  const uuid = (value: unknown) =>
    typeof value === "string" && isTaskId(value) ? value : null;
  const { kommentar, hinweis } = await searchParams;
  const commentId = uuid(kommentar);
  const focus = commentId
    ? { commentId, notificationId: uuid(hinweis) }
    : undefined;
  const view = projectPath(address.id, address.projectId);
  return (
    <ItemPage
      view={view}
      head={
        <PaneHead
          href={view}
          id={project.id}
          name={project.name}
          color={project.color}
        />
      }
    >
      <OpenTask {...address} focus={focus} />
    </ItemPage>
  );
}
