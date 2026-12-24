import { PlaceSettings } from "@/app/_ui/place-settings";
import { requireTeamspace } from "../teamspace";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function TeamspaceSettingsLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string; teamspaceId: string }>;
}) {
  const { id, teamspaceId } = await params;
  const { actor } = await requireTeamspace(id, teamspaceId);
  return (
    <PlaceSettings
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspaceId }}
    >
      {children}
    </PlaceSettings>
  );
}
