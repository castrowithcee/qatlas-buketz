import { PlaceSettings } from "@/app/_ui/place-settings";
import { requireProject } from "../project";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function ProjectSettingsLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  return (
    <PlaceSettings
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: projectId }}
      peopleOnly={project.personalAreaId !== null}
    >
      {children}
    </PlaceSettings>
  );
}
