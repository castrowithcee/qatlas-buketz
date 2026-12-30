import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import { EmptyState } from "@/app/_ui/empty-state";
import { holderName } from "@/app/_ui/ending-shares";
import {
  decodeCursor,
  encodeCursor,
  positionCursorSchema,
} from "@/lib/api/query";
import {
  listBaseAppsWithUse,
  listTemplateTables,
  type BaseAppCursor,
} from "@/lib/apps";
import { baseAppsPath } from "@/lib/auth/routes";
import type { ShareHolder } from "@/lib/shares";
import { requireBase } from "../base";
import { AppList } from "./app-list";
import { CreateApp } from "./create-app";

export const metadata: Metadata = { title: "Apps – Qatlas One" };

const APPS_PER_PART = 50;
const AFTER = "nach";
const PURPOSE =
  "Eine App zeigt Daten der Base in einer eigenen Oberfläche. Wer sie nutzt, braucht keinen Zugriff auf die Base.";

/** From the start when the address was made up. */
function cursorOf(after: string | string[] | undefined): BaseAppCursor | null {
  if (typeof after !== "string") return null;
  try {
    return decodeCursor(after, positionCursorSchema);
  } catch {
    return null;
  }
}

const labelOf = (holder: ShareHolder) =>
  holder.kind === "group" && holder.name !== null
    ? `Gruppe ${holder.name}`
    : holder.kind === "invitation"
      ? `${holder.email} (eingeladen)`
      : holderName({ holder });

/** Whoever does not manage the base gets no word here of an app that is not published, nor of who uses one. */
export default async function BaseAppsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; baseId: string }>;
  searchParams: Promise<{ [AFTER]?: string | string[] }>;
}) {
  const { id, baseId } = await params;
  const { actor, base, canManage } = await requireBase(id, baseId);
  const canBuild = canManage && !base.archived;
  const after = cursorOf((await searchParams)[AFTER]);
  const page = await listBaseAppsWithUse(actor, baseId, {
    limit: APPS_PER_PART,
    after,
  });
  if (!page) notFound();
  const path = baseAppsPath(id, baseId);
  const create = canBuild && (
    <CreateApp
      workspaceId={id}
      baseId={baseId}
      tables={await listTemplateTables(actor, baseId)}
    />
  );
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h2 className="sr-only">Apps</h2>
      {page.items.length === 0 ? (
        <EmptyState title="Keine Apps" action={create}>
          {PURPOSE}
        </EmptyState>
      ) : (
        <>
          {create && <div className="flex justify-end">{create}</div>}
          <p className="text-muted text-sm">{PURPOSE}</p>
          <AppList
            workspaceId={id}
            baseId={baseId}
            // Only what the browser needs.
            apps={page.items.map(({ management, ...app }) => ({
              ...app,
              ...(management && {
                managed: {
                  isDraftNewer: management.isDraftNewer,
                  holders: management.holders.map(labelOf),
                  holderCount: management.holderCount,
                  publicly: management.publicly,
                },
              }),
            }))}
            now={new Date().toISOString()}
            canBuild={canBuild}
          />
        </>
      )}
      {(after || page.next) && (
        <p className="flex flex-wrap gap-2">
          {after && (
            <Link href={path} className={buttonClass()}>
              Zum Anfang
            </Link>
          )}
          {page.next && (
            <Link
              href={`${path}?${AFTER}=${encodeCursor(page.next)}`}
              className={buttonClass()}
            >
              Weitere Apps
            </Link>
          )}
        </p>
      )}
    </section>
  );
}
