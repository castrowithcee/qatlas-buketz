import { PlacePage } from "@/app/_ui/app-page";
import { LivePlace } from "@/app/_ui/live-place";
import { TabNav } from "@/app/_ui/tab-nav";
import { baseTablesPath } from "@/lib/auth/routes";
import { requireBase } from "./base";
import { BaseHeader } from "./base-header";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function BaseLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string; baseId: string }>;
}) {
  const { id, baseId } = await params;
  const { actor, base, canManage } = await requireBase(id, baseId);

  return (
    <LivePlace
      key={baseId}
      accountId={actor.accountId}
      workspaceId={id}
      place={{ kind: "base", id: baseId }}
    >
      <PlacePage
        header={
          <BaseHeader
            workspaceId={id}
            base={{
              id: baseId,
              name: base.name,
              version: base.version,
              archived: base.archived,
            }}
            canManage={canManage}
          />
        }
        tabs={
          <TabNav
            label="Bereiche der Base"
            className="px-4 md:px-6"
            items={[{ title: "Tabellen", href: baseTablesPath(id, baseId) }]}
          />
        }
      >
        {children}
      </PlacePage>
    </LivePlace>
  );
}
