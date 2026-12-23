import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { hasProjectPermission } from "@/lib/permissions";
import { requireProject } from "../../project";
import { TRASH_KINDS } from "./kinds";

export const metadata: Metadata = { title: "Papierkorb – Buketz" };

export default async function ProjectTrashPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { actor } = await requireProject(id, projectId);
  if (!(await hasProjectPermission(actor, projectId, "project.edit"))) {
    notFound();
  }
  return (
    <>
      <h2 className="text-base font-semibold">Papierkorb</h2>
      {TRASH_KINDS.map((Kind, index) => (
        <Kind
          key={index}
          actor={actor}
          workspaceId={id}
          projectId={projectId}
        />
      ))}
    </>
  );
}
