import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireProject } from "../../project";
import { loadRules } from "./rule-data";
import { RuleScreen } from "./rule-screen";

export const metadata: Metadata = { title: "Regeln – Qatlas One" };

export default async function ProjectRulesPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { session, actor, project } = await requireProject(id, projectId);
  const data = await loadRules(actor, id, project.id);
  if (data === "not_found") notFound();
  return (
    <RuleScreen
      workspaceId={id}
      projectId={project.id}
      selfId={session.user.id}
      archived={project.archived}
      // Not a 404: whoever loses the right with an open window keeps what was entered there.
      data={data === "forbidden" ? null : data}
    />
  );
}
