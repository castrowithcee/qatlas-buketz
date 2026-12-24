import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import { encodeCursor } from "@/lib/api/query";
import type { Actor } from "@/lib/auth/actor";
import { maxFileBytes } from "@/lib/files/upload";
import {
  newPagePath,
  pageImportPath,
  pagePath,
  pageVersionsPath,
  placePagesPath,
} from "@/lib/auth/routes";
import {
  getPageBody,
  getPageCreation,
  getPageSteps,
  getPageView,
  listPages,
  type PagePlace,
} from "@/lib/pages";
import { buttonClass } from "./button";
import { EditablePage } from "./editable-page";
import { EmptyState } from "./empty-state";
import { Icon } from "./icons";
import { LinkSection } from "./link-section";
import { LastChange, PageBodyView } from "./page-content";
import { PageCommands, PageMenu } from "./page-commands";
import { NewPageForm } from "./page-form";
import { PageTree, RevealPage } from "./page-tree";
import { PAGES_PER_PART, TREE_FIELDS, type TreePage } from "./page-tree-part";

// The page views of projects and teamspaces. The calling page has checked the place and that it
// belongs to the workspace of the address.

type Where = {
  actor: Actor;
  workspaceId: string;
  place: PagePlace & { name: string };
};

/** The tree with the way to a first or another page. */
export async function PlacePages({
  actor,
  workspaceId,
  place,
  title,
  empty,
}: Where & {
  title: string;
  empty: { title: string; hint: string };
}) {
  const [creation, top] = await Promise.all([
    getPageCreation(actor, place),
    listPages(actor, place, {
      limit: PAGES_PER_PART,
      after: null,
      fields: TREE_FIELDS,
    }),
  ]);
  if (!creation || top.status !== "ok") notFound();
  const { canCreate } = creation;
  const add = (label: string) =>
    canCreate && (
      <div className="flex flex-wrap gap-2">
        <Link
          href={newPagePath(workspaceId, place)}
          className={`${buttonClass("primary")} self-start`}
        >
          <Icon name="plus" />
          {label}
        </Link>
        <Link
          href={pageImportPath(workspaceId, place)}
          className={`${buttonClass()} self-start`}
        >
          Seiten importieren
        </Link>
      </div>
    );

  // Around both, so that a message outlives the last page that left.
  return (
    <PageCommands
      workspaceId={workspaceId}
      place={place}
      name={place.name}
      canEdit={canCreate}
    >
      {top.items.length === 0 ? (
        <EmptyState title={empty.title} action={add("Erste Seite anlegen")}>
          {empty.hint}
        </EmptyState>
      ) : (
        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">{title}</h2>
            {add("Neue Seite")}
          </div>
          <PageTree
            workspaceId={workspaceId}
            place={place}
            canEdit={canCreate}
            first={{
              items: top.items as TreePage[],
              next: top.next && encodeCursor(top.next),
            }}
          />
        </section>
      )}
    </PageCommands>
  );
}

/** The way from the place down to a page, as links. */
export function PagePathNav({
  workspaceId,
  place,
  pages,
}: Omit<Where, "actor"> & { pages: { id: string; title: string }[] }) {
  const steps: { href: string; name: ReactNode }[] = [
    { href: placePagesPath(workspaceId, place), name: place.name },
    ...pages.map(({ id, title }) => ({
      href: pagePath(workspaceId, place, id),
      name: title,
    })),
  ];
  return (
    <nav aria-label="Pfad">
      <ol className="text-muted flex flex-wrap items-center gap-x-2 text-sm">
        {steps.map(({ href, name }) => (
          <li key={href} className="flex min-w-0 items-center gap-2">
            <Link
              href={href}
              className="hover:text-fg min-h-target inline-flex items-center underline"
            >
              <span className="min-w-0 wrap-anywhere">{name}</span>
            </Link>
            <span aria-hidden="true">/</span>
          </li>
        ))}
      </ol>
    </nav>
  );
}

export async function PlacePage({
  actor,
  workspaceId,
  place,
  pageId,
}: Where & { pageId: string }) {
  const [page, creation] = await Promise.all([
    getPageView(actor, place, pageId, DEFAULT_TIME_ZONE),
    getPageCreation(actor, place),
  ]);
  if (!page || !creation) notFound();
  const { canCreate: canEdit } = creation;
  const parent = page.ancestors.at(-1) ?? null;
  const [body, steps] = await Promise.all([
    getPageBody(actor, page.id),
    canEdit ? getPageSteps(actor, place, page.id, parent?.id ?? null) : null,
  ]);
  if (!body) notFound();
  return (
    <article className="flex min-w-0 flex-col gap-2">
      <PagePathNav
        workspaceId={workspaceId}
        place={place}
        pages={page.ancestors}
      />
      <PageCommands workspaceId={workspaceId} place={place} canEdit={canEdit}>
        <div className="flex items-start gap-1">
          <h2 className="min-h-target min-w-0 content-center text-xl font-semibold wrap-anywhere">
            {page.title}
          </h2>
          {steps && (
            <PageMenu
              page={{ id: page.id, title: page.title, version: page.version }}
              steps={steps}
              parent={parent}
            />
          )}
        </div>
      </PageCommands>
      <p className="text-muted text-sm wrap-anywhere">Typ: {page.typeName}</p>
      <LastChange {...page.lastChange} />
      {/* The time is only there for who may see the history. */}
      {page.lastChange.at !== null && (
        <Link
          href={pageVersionsPath(workspaceId, place, page.id)}
          className={`${buttonClass()} self-start`}
        >
          <Icon name="clock" />
          Versionen
        </Link>
      )}
      <EditablePage
        key={page.id}
        canEdit={canEdit}
        accountId={actor.accountId}
        workspaceId={workspaceId}
        placeKind={place.kind}
        placeId={place.id}
        pageId={page.id}
        maxFileBytes={maxFileBytes()}
      >
        <PageBodyView body={body} />
      </EditablePage>
      <LinkSection
        actor={actor}
        workspaceId={workspaceId}
        kind="page"
        id={page.id}
        title="Verknüpfungen"
        addKinds={["task", "page"]}
      />
      <RevealPage
        place={place}
        ancestors={page.ancestors.map(({ id }) => id)}
        pageId={page.id}
      />
    </article>
  );
}

/** The form for a new page, at the top or below the page named in the address. */
export async function NewPlacePage({
  actor,
  workspaceId,
  place,
  parentId,
}: Where & { parentId: string | string[] | undefined }) {
  const creation = await getPageCreation(actor, place);
  if (!creation?.canCreate) notFound();
  const parent =
    parentId === undefined
      ? null
      : await getPageView(actor, place, String(parentId));
  if (parentId !== undefined && !parent) notFound();
  return (
    <section className="flex flex-col gap-2">
      <PagePathNav
        workspaceId={workspaceId}
        place={place}
        pages={parent ? [...parent.ancestors, parent] : []}
      />
      <h2 className="text-xl font-semibold">
        {parent ? "Neue Unterseite" : "Neue Seite"}
      </h2>
      <NewPageForm
        workspaceId={workspaceId}
        place={place}
        parentId={parent?.id ?? null}
        types={creation.types}
      />
    </section>
  );
}
