import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PAGE_BODY } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { OUTLINE_PINNED_COOKIE } from "@/app/_ui/device-prefs";
import { EditablePage } from "@/app/_ui/editable-page";
import { Icon } from "@/app/_ui/icons";
import { LastChange } from "@/app/_ui/last-change";
import { LockNotice, RestrictionNotice } from "@/app/_ui/lock";
import { PageBodyView } from "@/app/_ui/page-content";
import { LOCK_NOTE } from "@/app/_ui/page-locked";
import { OutlineButton } from "@/app/_ui/page-outline-button";
import { OutlineMargin } from "@/app/_ui/page-outline-margin";
import { OutlineProvider } from "@/app/_ui/page-outline-source";
import { flatList } from "@/app/_ui/property";
import { RefreshOnReturn } from "@/app/_ui/refresh-on-return";
import { RescuedTextSheet } from "@/app/_ui/rescued-text";
import { TitleHeading } from "@/app/_ui/title-heading";
import type { Actor } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/page";
import { pagePath, sharedPagePath } from "@/lib/auth/routes";
import { getPage } from "@/lib/pages";
import {
  getSharedPage,
  getSharedPageBody,
  hasEditShare,
  listSharedSubpages,
} from "@/lib/shares";
import { currentActor } from "../../../../own-workspaces";
import { SharedPageHead } from "./shared-page-head";

// Without the title: it would stand in the history of the browser after the share has ended.
export const metadata: Metadata = { title: "Geteilte Seite – Qatlas One" };

const SUBPAGES_PER_PART = 100;
const AFTER = "unterseiten-nach";
const NO_HEADINGS: never[] = [];

/** The address for those who see the place of the page themselves, such as whoever shares it. */
async function ownAddress(actor: Actor, workspaceId: string, pageId: string) {
  const page = await getPage(actor, pageId, [
    "projectId",
    "teamspaceId",
    "personalId",
  ]);
  if (!page) return null;
  const { projectId, teamspaceId, personalId } = page;
  const place = projectId
    ? { kind: "project" as const, id: projectId }
    : teamspaceId
      ? { kind: "teamspace" as const, id: teamspaceId }
      : { kind: "personal" as const, id: personalId! };
  return pagePath(workspaceId, place, pageId);
}

/** One page for whoever has a share of it. Nothing here tells where it lies or who works on it. */
export default async function SharedPagePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; pageId: string }>;
  searchParams: Promise<{ [AFTER]?: string | string[] }>;
}) {
  const { id: workspaceId, pageId } = await params;
  await requireSession();
  const actor = await currentActor();
  if (!actor) notFound();
  const page = await getSharedPage(actor, pageId);
  if (!page) {
    const address = await ownAddress(actor, workspaceId, pageId);
    if (address) redirect(address);
    notFound();
  }
  if (page.workspaceId !== workspaceId) notFound();
  const after = z.guid().safeParse((await searchParams)[AFTER]).data ?? null;
  const [body, below, jar] = await Promise.all([
    getSharedPageBody(actor, page.id),
    page.hasSubpages
      ? listSharedSubpages(actor, page.id, {
          limit: SUBPAGES_PER_PART,
          after,
        })
      : null,
    cookies(),
  ]);
  if (!body) notFound();
  const path = sharedPagePath(workspaceId, page.id);
  const lock = page.protection === "none" ? null : page.protection;
  // The editor stays, so that it hears when the restriction ends.
  const canEdit =
    page.canEdit ||
    (lock === "restricted" && (await hasEditShare(actor, page.id)));
  return (
    <main className="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_1fr] md:min-h-[calc(100dvh-var(--top-bar)-8rem)]">
      <RefreshOnReturn />
      <RescuedTextSheet />
      <OutlineProvider
        key={page.id}
        headings={body.status === "ok" ? body.headings : NO_HEADINGS}
      >
        <SharedPageHead
          workspaceId={workspaceId}
          page={{
            id: page.id,
            title: page.title,
            version: page.version,
            canEdit: page.canEdit,
            protection: page.protection,
            path: page.path,
          }}
          info={<LastChange on={page.updatedOn} at={null} by={null} />}
        />
        <div className="pointer-events-none z-20 col-span-full row-start-1 row-end-3 flex items-start justify-end pt-0.5 pr-1">
          <div className="bg-bg rounded-control pointer-events-auto sticky top-[env(safe-area-inset-top)] md:top-(--top-bar)">
            <OutlineButton />
          </div>
        </div>
        <div className="col-start-2 row-start-2 flex min-w-0">
          <article className={PAGE_BODY}>
            {lock === "locked" && <LockNotice>{LOCK_NOTE}</LockNotice>}
            {lock === "restricted" && (
              <RestrictionNotice what="Diese Seite" isIn={page.canEdit} />
            )}
            <TitleHeading value={page.title} />
            <EditablePage
              key={page.id}
              canEdit={canEdit}
              lock={lock === "restricted" && page.canEdit ? null : lock}
              accountId={actor.accountId}
              workspaceId={workspaceId}
              place={null}
              pageId={page.id}
            >
              <PageBodyView body={body} hasOutline />
            </EditablePage>
            {below && (below.items.length > 0 || after) && (
              <section className="mt-4 flex flex-col gap-2">
                <h2 className="text-sm font-[650]">Unterseiten</h2>
                <ul aria-label="Unterseiten" className={flatList}>
                  {below.items.map(({ id, title }) => (
                    <li key={id}>
                      <Link
                        prefetch={false}
                        href={sharedPagePath(workspaceId, id)}
                        className="hover:bg-hover flex min-h-11 items-center gap-2.5 px-2 py-1 text-sm"
                      >
                        <Icon name="page" className="text-muted size-4" />
                        <span className="min-w-0 wrap-anywhere">{title}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
                {(after || below.next) && (
                  <p className="flex flex-wrap gap-2">
                    {after && (
                      <Link href={path} className={buttonClass()}>
                        Zum Anfang
                      </Link>
                    )}
                    {below.next && (
                      <Link
                        href={`${path}?${AFTER}=${below.next}`}
                        className={buttonClass()}
                      >
                        Weitere Unterseiten
                      </Link>
                    )}
                  </p>
                )}
              </section>
            )}
          </article>
          <OutlineMargin
            isPinned={jar.get(OUTLINE_PINNED_COOKIE)?.value === "1"}
          />
        </div>
      </OutlineProvider>
    </main>
  );
}
