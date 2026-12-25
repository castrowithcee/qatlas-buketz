import { PlacePage } from "@/app/_ui/app-page";
import { loadPersonalPlace } from "@/app/_ui/personal-place";
import { TabNav } from "@/app/_ui/tab-nav";
import { listBaseApps } from "@/lib/apps";
import {
  baseAppsPath,
  baseRelationsPath,
  baseRulesPath,
  baseTablesPath,
  baseUsagePath,
  filesPath,
} from "@/lib/auth/routes";
import { hasPlacePermission } from "@/lib/permissions";
import { ownBases } from "../../../../own-workspaces";
import { getPagesShowingBase } from "@/lib/links";
import { listPublicBaseUses } from "@/lib/shares/public-bases";
import { requireBase } from "./base";
import { BaseHeader } from "./base-header";
import { LiveBase } from "./live-base";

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
  const seesHistory = await hasPlacePermission(
    "base",
    actor,
    baseId,
    "project.history",
  );
  const areaId = base.personalAreaId;
  const usage = await getPagesShowingBase(actor, baseId);
  const apps = await listBaseApps(actor, baseId, { limit: 1, after: null });
  const isPublic = (await listPublicBaseUses(actor, baseId)).length > 0;

  return (
    <LiveBase
      key={baseId}
      accountId={actor.accountId}
      workspaceId={id}
      baseId={baseId}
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
            seesHistory={seesHistory}
            personal={
              areaId
                ? await loadPersonalPlace(
                    actor,
                    id,
                    { id: baseId, areaId },
                    await ownBases(id),
                  )
                : undefined
            }
          />
        }
        tabs={
          <TabNav
            label="Bereiche der Base"
            className="px-4 md:px-6"
            items={[
              { title: "Tabellen", href: baseTablesPath(id, baseId) },
              { title: "Beziehungen", href: baseRelationsPath(id, baseId) },
              // Whoever can add one gets there also while there is none.
              ...(apps?.items.length || (canManage && !base.archived)
                ? [{ title: "Apps", href: baseAppsPath(id, baseId) }]
                : []),
              ...(canManage
                ? [{ title: "Regeln", href: baseRulesPath(id, baseId) }]
                : []),
              {
                title: "Dateien",
                href: filesPath(id, { kind: "base", id: baseId }),
              },
              ...(usage && usage.entries.length + usage.hidden > 0
                ? [
                    {
                      title: "Verwendet in",
                      href: baseUsagePath(id, baseId),
                      isPublic,
                    },
                  ]
                : []),
            ]}
          />
        }
      >
        {children}
      </PlacePage>
    </LiveBase>
  );
}
