import { PlaceSettings } from "@/app/_ui/place-settings";
import { requireBase } from "../base";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function BaseSettingsLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string; baseId: string }>;
}) {
  const { id, baseId } = await params;
  const { actor, base } = await requireBase(id, baseId);
  return (
    <PlaceSettings
      actor={actor}
      workspaceId={id}
      place={{ kind: "base", id: baseId }}
      peopleOnly={base.personalAreaId !== null}
    >
      {children}
    </PlaceSettings>
  );
}
