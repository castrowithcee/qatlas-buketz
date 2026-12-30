import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { placeTrashPath } from "@/lib/auth/routes";
import { hasProjectPermission } from "@/lib/permissions";
import { requireProject } from "../../project";
import { TRASH_KINDS } from "./kinds";

export const metadata: Metadata = { title: "Papierkorb – Qatlas One" };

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
      <Link
        href={placeTrashPath(projectId)}
        className="min-h-target flex items-center self-start text-sm underline"
      >
        Im zentralen Papierkorb durchsuchen oder an anderem Ort wiederherstellen
      </Link>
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
