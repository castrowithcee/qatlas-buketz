import type { Metadata } from "next";
import { EntrySection } from "@/app/_ui/entry-section";
import { LinkSection } from "@/app/_ui/link-section";
import { PlacePages } from "@/app/_ui/place-pages";
import { requireProject } from "../project";

export const metadata: Metadata = { title: "Dokumentation – Qatlas One" };

export default async function ProjectDocumentationPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  return (
    <>
      <PlacePages
        actor={actor}
        workspaceId={id}
        place={{ kind: "project", id: projectId, name: project.name }}
        title="Dokumentation"
        empty={{
          title: "Noch keine Dokumentation",
          hint: "Hier steht, was zum Projekt gehört: Anforderungen, Entscheidungen und Protokolle.",
        }}
      />
      <div className="max-w-2xl">
        <LinkSection
          actor={actor}
          workspaceId={id}
          kind="project"
          id={projectId}
          title="Seiten, die dieses Projekt nennen"
          only={["page"]}
        />
        <EntrySection
          actor={actor}
          workspaceId={id}
          kind="project"
          id={projectId}
        />
      </div>
    </>
  );
}
