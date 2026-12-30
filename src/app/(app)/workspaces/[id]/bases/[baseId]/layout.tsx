import { PlacePage } from "@/app/_ui/app-page";
import {
  changeBaseLockAction,
  loadBaseEditorGroupsAction,
  setBaseLockAction,
} from "@/app/_ui/base-lock-actions";
import { baseLockOf } from "@/app/_ui/base-locked";
import {
  LockMark,
  LockNotice,
  LockScope,
  RestrictionNotice,
} from "@/app/_ui/lock";
import type { LockPeople } from "@/app/_ui/lock-people";
import { LOCK_NOTE, WHO_UNLOCKS } from "@/app/_ui/page-locked";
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
import { getBaseProtection, hasBaseExamples } from "@/lib/bases";
import { hasPlacePermission } from "@/lib/permissions";
import { ownBases } from "../../../../own-workspaces";
import { getPagesShowingBase } from "@/lib/links";
import { listPublicBaseUses } from "@/lib/shares/public-bases";
import { requireBase } from "./base";
import { BaseHeader } from "./base-header";
import { endExamplesAction } from "./examples-actions";
import { ExamplesNotice } from "./examples-notice";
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
  const { actor, base, canManage, takesChanges } = await requireBase(
    id,
    baseId,
  );
  const may = (permission: "project.edit" | "project.history") =>
    hasPlacePermission("base", actor, baseId, permission);
  const [seesHistory, mayEdit, protection] = await Promise.all([
    may("project.history"),
    may("project.edit"),
    getBaseProtection(actor, baseId),
  ]);
  const lock = baseLockOf(base);
  const setLock = mayEdit ? setBaseLockAction.bind(null, baseId) : undefined;
  const restriction = protection?.restriction;
  const people: LockPeople | null = restriction
    ? {
        entered: restriction.editors ?? [],
        hidden: restriction.hiddenEditors ?? 0,
        covers: false,
        from: null,
      }
    : null;
  const areaId = base.personalAreaId;
  const usage = await getPagesShowingBase(actor, baseId);
  const apps = await listBaseApps(actor, baseId, { limit: 1, after: null });
  const hasExamples =
    mayEdit && takesChanges && (await hasBaseExamples(actor, baseId));
  const isPublic = (await listPublicBaseUses(actor, baseId)).length > 0;

  return (
    <LiveBase
      key={baseId}
      accountId={actor.accountId}
      workspaceId={id}
      baseId={baseId}
    >
      <LockScope
        what="diese Base"
        name={base.name}
        lock={lock}
        people={people}
        me={actor.accountId}
        isIn={mayEdit && (base.isOpen || lock !== "restricted")}
        mayEdit={mayEdit}
        mayRestrict={canManage}
        change={changeBaseLockAction.bind(null, baseId)}
        editors={{ kind: "base_editors", baseId }}
        loadGroups={loadBaseEditorGroupsAction.bind(null, baseId)}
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
              creates={{
                entries: mayEdit && takesChanges,
                structure: canManage && takesChanges,
                links: canManage && takesChanges && base.tables.length > 0,
              }}
              lock={
                <LockMark
                  lock={lock}
                  setLock={setLock}
                  opens={mayEdit || canManage}
                />
              }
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
            <>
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
              {lock && (
                <div className="px-4 pt-2.5 md:px-6 md:pt-3">
                  {lock === "locked" ? (
                    <LockNotice setLock={setLock}>
                      {LOCK_NOTE} {WHO_UNLOCKS}
                    </LockNotice>
                  ) : (
                    <RestrictionNotice
                      what="Diese Base"
                      isIn={mayEdit && base.isOpen}
                      people={people ?? undefined}
                    />
                  )}
                </div>
              )}
              {hasExamples && (
                <div className="px-4 pt-2.5 md:px-6 md:pt-3">
                  <ExamplesNotice end={endExamplesAction.bind(null, baseId)} />
                </div>
              )}
            </>
          }
        >
          {children}
        </PlacePage>
      </LockScope>
    </LiveBase>
  );
}
