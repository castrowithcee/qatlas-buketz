import Link from "next/link";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache, type ReactNode } from "react";
import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import { deletionTimes } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/einstellungen/papierkorb/trash-data";
import { encodeCursor } from "@/lib/api/query";
import type { Actor } from "@/lib/auth/actor";
import { canCreatePageBase } from "@/lib/bases";
import { maxFileBytes } from "@/lib/files/upload";
import {
  historyPath,
  pageImportPath,
  pagePath,
  placePagesPath,
  placeTrashPath,
} from "@/lib/auth/routes";
import type { Heading } from "@/lib/pages/format/html";
import {
  getPageBody,
  getPageCreation,
  getPageProtection,
  getPageSteps,
  getPageView,
  getTrashedPage,
  listPages,
  type PagePlace,
} from "@/lib/pages";
import { buttonClass } from "./button";
import { DeletedPage } from "./deleted-page";
import { OUTLINE_PINNED_COOKIE } from "./device-prefs";
import { EditablePage } from "./editable-page";
import { EmptyState } from "./empty-state";
import { ChatBacklinkSection } from "./chat/backlink-section";
import { EntrySection } from "./entry-section";
import { Icon } from "./icons";
import { LastChange } from "./last-change";
import { LiveAppsInHtml } from "./apps/embed/live-apps";
import { LiveBasesInHtml } from "./bases/live-bases";
import { FollowBoards } from "./boards/follow-boards";
import { LinkSection } from "./link-section";
import { LockMark, LockNotice, LockScope, RestrictionNotice } from "./lock";
import type { LockPeople } from "./lock-people";
import { boardsIn, PageBodyView } from "./page-content";
import { Chip } from "./chip";
import {
  NewPageHere,
  PageCommands,
  PageHeadMark,
  PageMenu,
} from "./page-commands";
import {
  changePageLockAction,
  loadPageEditorGroupsAction,
  setPageLockAction,
} from "./page-lock-actions";
import { EDITORS_UNLOCK, LOCK_NOTE, lockOf, WHO_UNLOCKS } from "./page-locked";
import { fieldsOfPage } from "./page-field-data";
import { OutlineButton, OutlineButtonRoom } from "./page-outline-button";
import { OutlineMargin } from "./page-outline-margin";
import { OutlineProvider } from "./page-outline-source";
import { PagePath } from "./page-path";
import { PageProperties } from "./page-properties";
import { LivePageTitle, PageTitle } from "./page-title";
import { PageTree, RevealPage } from "./page-tree";
import { NewPageLink, PageTreeButton } from "./page-tree-panel";
import { Sign, type ObjectSymbol } from "./symbol";
import { TitleHeading } from "./title-heading";
import {
  PAGES_PER_PART,
  TREE_FIELDS,
  type LevelPart,
  type TreePage,
} from "./page-tree-part";

// The page views of projects, teamspaces and personal areas. The calling page has checked the place
// and that it belongs to the workspace of the address.

type Where = {
  actor: Actor;
  workspaceId: string;
  place: PagePlace & { name: string };
};

// Shared by the layout and the page of one request, so that nothing is read twice.
export const pageCreation = cache(
  (actor: Actor, kind: PagePlace["kind"], id: string) =>
    getPageCreation(actor, { kind, id }),
);

/** The first part of the top pages; null when the actor does not see the place. */
export const topPages = cache(
  async (
    actor: Actor,
    kind: PagePlace["kind"],
    id: string,
  ): Promise<LevelPart | null> => {
    const top = await listPages(
      actor,
      { kind, id },
      { limit: PAGES_PER_PART, after: null, fields: TREE_FIELDS },
    );
    if (top.status !== "ok") return null;
    return {
      items: top.items as TreePage[],
      next: top.next && encodeCursor(top.next),
    };
  },
);

/** All pages of the place as a tree. The way to a new one is in the head of the place, too. */
export async function PlacePages({
  actor,
  workspaceId,
  place,
  title,
  empty,
  showTitle = false,
}: Where & {
  title: string;
  showTitle?: boolean;
  empty: { title: string; hint: string };
}) {
  const [creation, top] = await Promise.all([
    pageCreation(actor, place.kind, place.id),
    topPages(actor, place.kind, place.id),
  ]);
  if (!creation || !top) notFound();
  const { canCreate, canShare } = creation;
  const link = `${buttonClass("quiet")} text-sm`;
  const furtherLinks = canCreate && (
    <>
      {place.kind !== "personal" && (
        <Link href={pageImportPath(workspaceId, place)} className={link}>
          Seiten importieren
        </Link>
      )}
      <Link href={placeTrashPath(place.id)} className={link}>
        Papierkorb
      </Link>
    </>
  );

  // Around both, so that a message outlives the last page that left.
  return (
    <PageCommands
      workspaceId={workspaceId}
      place={place}
      name={place.name}
      canEdit={canCreate}
      sharesFrom={canShare ? place.name : undefined}
    >
      <section data-wide>
        <h2 className={showTitle ? "mb-1 text-sm font-[650]" : "sr-only"}>
          {title}
        </h2>
        {top.items.length === 0 ? (
          <EmptyState
            title={empty.title}
            action={
              canCreate && (
                <div className="flex flex-wrap gap-2">
                  <NewPageHere
                    workspaceId={workspaceId}
                    place={place}
                    className={buttonClass("primary")}
                  >
                    <Icon name="plus" />
                    Erste Seite anlegen
                  </NewPageHere>
                  {furtherLinks}
                </div>
              )
            }
          >
            {empty.hint}
          </EmptyState>
        ) : (
          <>
            <div className="border-rule border-b">
              <PageTree
                workspaceId={workspaceId}
                place={place}
                canEdit={canCreate}
                overview
                first={top}
              />
            </div>
            {canCreate && (
              <div className="flex flex-wrap items-center gap-2 py-1">
                <NewPageLink workspaceId={workspaceId} place={place} />
                {furtherLinks}
              </div>
            )}
          </>
        )}
      </section>
    </PageCommands>
  );
}

/** Below PageHead, beside the column of PageTreePanel. */
export const PAGE_BODY =
  "col-start-2 row-start-2 mx-auto flex w-full max-w-[48rem] min-w-0 flex-col gap-3 p-4 md:px-6";

/** The one line over a page and what belongs to it: the way there, its lock and what can be done. */
export function PageHead({
  workspaceId,
  place,
  pages,
  title,
  current = title,
  menu,
  action,
  canEdit = false,
  canShare = false,
  isArchived = false,
  pageId,
}: Omit<Where, "actor"> & {
  /** The pages above, the top one first. */
  pages: { id: string; title: string; symbol?: ObjectSymbol | null }[];
  title: string;
  /** In place of the title at the end of the way, such as the one being written. */
  current?: ReactNode;
  menu?: ReactNode;
  action?: ReactNode;
  canEdit?: boolean;
  canShare?: boolean;
  isArchived?: boolean;
  /** Of the shown page, for its globe. */
  pageId?: string;
}) {
  const home = {
    href: placePagesPath(workspaceId, place),
    name: place.name,
    sign: (
      <Sign
        kind={place.kind === "personal" ? "personal" : place.kind}
        id={place.id}
      />
    ),
  };
  const steps = [
    home,
    ...pages.map(({ id, title, symbol }) => ({
      href: pagePath(workspaceId, place, id),
      name: title,
      sign: <Sign kind="page" id={id} symbol={symbol} />,
    })),
  ];
  const above = steps.at(-1)!;
  return (
    <PageCommands
      workspaceId={workspaceId}
      place={place}
      canEdit={canEdit}
      sharesFrom={canShare ? place.name : undefined}
      className="@container col-span-full row-start-1"
    >
      {/* Tells the frame of the place that a single page is shown, see PlacePage. */}
      <header
        data-single-page
        className="flex min-h-12 items-center gap-1.5 py-1 max-md:flex-wrap max-md:gap-x-0 max-md:pr-1 max-md:has-[[data-outline-room]]:pr-[48px] md:px-4 @max-[16rem]:flex-wrap"
      >
        <Link
          href={above.href}
          aria-label={`Zurück zu ${above.name}`}
          data-edge-back
          className="text-muted rounded-control flex size-[44px] shrink-0 items-center justify-center md:hidden"
        >
          <Icon name="back" className="size-5" />
        </Link>
        <PageTreeButton />
        <div className="min-w-16 flex-1 max-md:ml-1.5 max-md:basis-20">
          <PagePath steps={steps} current={current} />
        </div>
        {pageId && (
          <PageHeadMark
            page={{ id: pageId, title }}
            ancestorIds={pages.map(({ id }) => id)}
            placeId={place.id}
          />
        )}
        {isArchived && <Chip>Archiviert</Chip>}
        {action && <div className="shrink-0">{action}</div>}
        {menu}
        {/* The button floats beside the first line, wherever this would end up. */}
        <span className="hidden">
          <OutlineButtonRoom />
        </span>
      </header>
    </PageCommands>
  );
}

const NO_HEADINGS: Heading[] = [];

export async function PlacePage({
  actor,
  workspaceId,
  place,
  pageId,
}: Where & { pageId: string }) {
  const [page, creation] = await Promise.all([
    getPageView(actor, place, pageId, DEFAULT_TIME_ZONE),
    pageCreation(actor, place.kind, place.id),
  ]);
  if (!creation) notFound();
  if (!page) {
    const trashed = await getTrashedPage(actor, place, pageId);
    if (!trashed) notFound();
    const { id, title, version, deletedBy, deletedWith } = trashed;
    return (
      <>
        <PageHead
          workspaceId={workspaceId}
          place={place}
          pages={[]}
          title={title}
        />
        <section className={PAGE_BODY}>
          <TitleHeading value={title} />
          <DeletedPage
            key={id}
            workspaceId={workspaceId}
            place={{ kind: place.kind, id: place.id }}
            page={{
              id,
              version,
              deletedBy,
              ...deletionTimes(trashed),
              isAlong: deletedWith !== null,
            }}
          />
        </section>
      </>
    );
  }
  const { canCreate: canEdit, canShare } = creation;
  const { ancestors } = page;
  const setLock = canEdit ? setPageLockAction.bind(null, page.id) : undefined;
  const isIn = canEdit && page.mayChange;
  const writesTitle = isIn && page.protection !== "locked";
  const [body, state, steps, jar, canCreateBase, custom] = await Promise.all([
    getPageBody(actor, page.id),
    getPageProtection(actor, page.id),
    canEdit
      ? getPageSteps(actor, place, page.id, ancestors.at(-1)?.id ?? null)
      : null,
    cookies(),
    canEdit && canCreatePageBase(actor, page.id),
    fieldsOfPage(
      actor,
      workspaceId,
      page,
      writesTitle && { managesProject: canShare && place.kind === "project" },
    ),
  ]);
  if (!body || !state) notFound();
  const { restriction } = state;
  const lock = lockOf(page, restriction !== null);
  const above = restriction?.inheritedFrom;
  const people: LockPeople | null = restriction && {
    entered: restriction.editors ?? [],
    hidden: restriction.hiddenEditors ?? 0,
    covers: restriction.subpages,
    from: above
      ? {
          where: "der übergeordneten Seite",
          name: above.title,
          href: pagePath(workspaceId, place, above.id),
        }
      : null,
  };
  const shown = {
    accountId: actor.accountId,
    pageId: page.id,
    title: page.title,
    version: page.version,
  };
  return (
    <OutlineProvider
      key={page.id}
      headings={body.status === "ok" ? body.headings : NO_HEADINGS}
    >
      <LockScope
        what="diese Seite"
        name={page.title}
        lock={lock}
        people={people}
        me={actor.accountId}
        isIn={isIn}
        mayEdit={canEdit}
        mayRestrict={canShare}
        coversLabel="Gilt auch für Unterseiten"
        change={changePageLockAction.bind(null, page.id)}
        editors={{ kind: "page_editors", pageId: page.id }}
        loadGroups={loadPageEditorGroupsAction.bind(null, page.id)}
      >
        <PageHead
          workspaceId={workspaceId}
          place={place}
          pages={ancestors}
          title={page.title}
          current={<LivePageTitle {...shown} />}
          pageId={page.id}
          canEdit={canEdit}
          canShare={canShare}
          isArchived={creation.isArchived}
          menu={
            <PageMenu
              place={place}
              page={{
                id: page.id,
                title: page.title,
                version: page.version,
                hasChildren: page.hasChildren,
                protection: page.protection,
                mayChange: page.mayChange,
                mayAddBelow: page.mayAddBelow,
                mayLeave: page.mayLeave,
              }}
              steps={steps}
              parents={ancestors}
              history={
                page.seesHistory
                  ? historyPath(pagePath(workspaceId, place, page.id))
                  : undefined
              }
              canLink={canEdit}
              canAddProperty={writesTitle}
              info={<LastChange {...page.lastChange} />}
            />
          }
          action={
            <LockMark
              lock={lock}
              setLock={setLock}
              opens={canEdit || canShare}
            />
          }
        />
        {/* At its place in the head, and in view on a long page. */}
        <div className="pointer-events-none z-20 col-span-full row-start-1 row-end-3 flex items-start justify-end pt-0.5 pr-1">
          <div className="bg-bg rounded-control pointer-events-auto sticky top-[env(safe-area-inset-top)] md:top-(--top-bar)">
            <OutlineButton />
          </div>
        </div>
        <div className="col-start-2 row-start-2 flex min-w-0">
          <article className={`group/page ${PAGE_BODY}`}>
            {lock === "locked" && (
              <LockNotice setLock={setLock}>
                {LOCK_NOTE} {restriction ? EDITORS_UNLOCK : WHO_UNLOCKS}
              </LockNotice>
            )}
            {lock === "restricted" && (
              <RestrictionNotice
                what="Diese Seite"
                isIn={isIn}
                people={people ?? undefined}
              />
            )}
            {writesTitle ? (
              <PageTitle place={place} {...shown} />
            ) : (
              <TitleHeading value={page.title} />
            )}
            <PageProperties
              canChange={writesTitle}
              custom={custom}
              accountId={actor.accountId}
              place={{ kind: place.kind, id: place.id }}
              pageId={page.id}
              version={page.version}
              labels={page.labels}
              offered={creation.labels}
              review={page.review}
            />
            <EditablePage
              key={page.id}
              canEdit={canEdit}
              lock={lock === "restricted" && page.mayChange ? null : lock}
              accountId={actor.accountId}
              workspaceId={workspaceId}
              place={{
                kind: place.kind,
                id: place.id,
                maxFileBytes: maxFileBytes(),
              }}
              pageId={page.id}
              canCreateBase={canCreateBase}
              startWith={
                writesTitle && {
                  workspaceId,
                  placeId: place.id,
                  pageId: page.id,
                }
              }
            >
              <div className="min-w-0">
                <PageBodyView body={body} hasOutline />
                <LiveBasesInHtml
                  workspaceId={workspaceId}
                  pageId={page.id}
                  isWaiting={canEdit}
                />
                <LiveAppsInHtml
                  workspaceId={workspaceId}
                  accountId={actor.accountId}
                  isWaiting={canEdit}
                />
              </div>
              <FollowBoards workspaceId={workspaceId} boards={boardsIn(body)} />
            </EditablePage>
            <LinkSection
              actor={actor}
              workspaceId={workspaceId}
              kind="page"
              id={page.id}
              title="Verknüpfungen"
              addKinds={["task", "page"]}
              quiet
            />
            <EntrySection
              actor={actor}
              workspaceId={workspaceId}
              kind="page"
              id={page.id}
            />
            <ChatBacklinkSection
              actor={actor}
              workspaceId={workspaceId}
              kind="page"
              id={page.id}
            />
          </article>
          <OutlineMargin
            isPinned={jar.get(OUTLINE_PINNED_COOKIE)?.value === "1"}
          />
        </div>
        <RevealPage
          place={place}
          ancestors={ancestors.map(({ id }) => id)}
          pageId={page.id}
        />
      </LockScope>
    </OutlineProvider>
  );
}

/**
 * The address of the former form for a new page: it leads to the parent it names, if the reader
 * sees that page, else to the pages of the place. Opening an address creates nothing.
 */
export async function leaveNewPageAddress({
  actor,
  workspaceId,
  place,
  parentId,
}: Where & { parentId: string | string[] | undefined }): Promise<never> {
  const parent =
    typeof parentId === "string"
      ? await getPageView(actor, place, parentId)
      : null;
  redirect(
    parent
      ? pagePath(workspaceId, place, parent.id)
      : placePagesPath(workspaceId, place),
  );
}
