import { PlacePage } from "@/app/_ui/app-page";
import { LivePlace } from "@/app/_ui/live-place";
import { maxFileBytes } from "@/lib/files/upload";
import { PersonalHeader } from "./personal-header";
import { requirePersonal } from "./personal";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function PersonalLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string; personalId: string }>;
}) {
  const { id, personalId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  return (
    <LivePlace
      key={personalId}
      accountId={actor.accountId}
      workspaceId={id}
      place={{ kind: "personal", id: personalId }}
    >
      <PlacePage
        header={
          <PersonalHeader
            workspaceId={id}
            personal={{
              id: personalId,
              name: personal.name,
              canEdit: personal.canEdit,
              canManage: personal.canManage,
            }}
            maxFileBytes={maxFileBytes()}
          />
        }
      >
        {children}
      </PlacePage>
    </LivePlace>
  );
}
