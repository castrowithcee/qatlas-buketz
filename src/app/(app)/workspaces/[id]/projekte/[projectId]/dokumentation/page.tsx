import type { Metadata } from "next";
import { PlacePages } from "@/app/_ui/place-pages";
import { requireProject } from "../project";

export const metadata: Metadata = { title: "Dokumentation – Buketz" };

export default async function ProjectDocumentationPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { actor } = await requireProject(id, projectId);
  return (
    <PlacePages
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: projectId }}
      title="Dokumentation"
      empty={{
        title: "Noch keine Dokumentation",
        hint: "Hier steht, was zum Projekt gehört: Anforderungen, Entscheidungen und Protokolle.",
      }}
    />
  );
}
