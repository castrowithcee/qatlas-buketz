import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { buttonClass } from "@/app/_ui/button";
import { EditablePage } from "@/app/_ui/editable-page";
import { Icon } from "@/app/_ui/icons";
import { LastChange } from "@/app/_ui/last-change";
import { PageBodyView } from "@/app/_ui/page-content";
import { PAGE_BODY } from "@/app/_ui/place-pages";
import { flatList } from "@/app/_ui/property";
import { RefreshOnReturn } from "@/app/_ui/refresh-on-return";
import type { Actor } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/page";
import { pagePath, sharedPagePath } from "@/lib/auth/routes";
import { getPage } from "@/lib/pages";
import {
  getSharedPage,
  getSharedPageBody,
  listSharedSubpages,
} from "@/lib/shares";
import { currentActor } from "../../../../own-workspaces";
import { SharedPageHead } from "./shared-page-head";

// Without the title: it would stand in the history of the browser after the share has ended.
export const metadata: Metadata = { title: "Geteilte Seite – Buketz" };

const SUBPAGES_PER_PART = 100;
const AFTER = "unterseiten-nach";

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
  const [body, below] = await Promise.all([
    getSharedPageBody(actor, page.id),
    page.hasSubpages
      ? listSharedSubpages(actor, page.id, {
          limit: SUBPAGES_PER_PART,
          after,
        })
      : null,
  ]);
  if (!body) notFound();
  const path = sharedPagePath(workspaceId, page.id);
  return (
    <main className="flex w-full min-w-0 flex-col">
      <RefreshOnReturn />
      <SharedPageHead
        key={page.id}
        workspaceId={workspaceId}
        page={{
          id: page.id,
          title: page.title,
          version: page.version,
          canEdit: page.canEdit,
          path: page.path,
        }}
      />
      <article className={PAGE_BODY}>
        <LastChange on={page.updatedOn} at={null} by={null} />
        <EditablePage
          key={page.id}
          canEdit={page.canEdit}
          accountId={actor.accountId}
          workspaceId={workspaceId}
          place={null}
          pageId={page.id}
        >
          <PageBodyView body={body} />
        </EditablePage>
        {below && (below.items.length > 0 || after) && (
          <section className="mt-4 flex flex-col gap-2">
            <h2 className="text-sm font-[650]">Unterseiten</h2>
            <ul aria-label="Unterseiten" className={flatList}>
              {below.items.map(({ id, title }) => (
                <li key={id}>
                  <Link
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
    </main>
  );
}
