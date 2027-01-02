import { getTranslations } from "next-intl/server";
import type { TrashContext } from "./kinds";
import { workflowTrashPage } from "./trash-data";
import { WorkflowTrashList } from "./workflow-trash-list";

export async function WorkflowTrash({ actor, projectId }: TrashContext) {
  const first = await workflowTrashPage(actor, projectId, null);
  // Only for those who manage the project.
  if (!first) return null;
  const t = await getTranslations("workflows.trash");
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-semibold">{t("title")}</h3>
      <WorkflowTrashList
        projectId={projectId}
        first={first}
        words={{ list: t("list"), none: t("none"), older: t("older") }}
      />
    </section>
  );
}
