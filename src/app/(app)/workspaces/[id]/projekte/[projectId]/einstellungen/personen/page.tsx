import type { Metadata } from "next";
import type { SearchParams } from "@/app/_ui/people-list";
import { PlaceAccess } from "@/app/_ui/place-access";
import { requireProject } from "../../project";

export const metadata: Metadata = {
  title: "Personen und Gruppen – Qatlas One",
};

export default async function ProjectAccessPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string }>;
  searchParams: SearchParams;
}) {
  const { id, projectId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  return (
    <PlaceAccess
      searchParams={searchParams}
      actor={actor}
      place={{ kind: "project", id: projectId }}
      version={project.version}
      responsible={project.responsibleGroup}
      peopleOnly={project.personalAreaId !== null}
    />
  );
}
