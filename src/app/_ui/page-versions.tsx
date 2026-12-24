import Link from "next/link";
import { notFound } from "next/navigation";
import type { Actor } from "@/lib/auth/actor";
import { pagePath, pageVersionPath, pageVersionsPath } from "@/lib/auth/routes";
import { listCatalogPage } from "@/lib/catalogs";
import {
  comparePageVersions,
  getPageCreation,
  getPageView,
  listPageVersions,
  readPageVersion,
  type PagePlace,
  type PageVersion,
} from "@/lib/pages";
import { ConversionError, type PageComparison } from "@/lib/pages/collab";
import { buttonClass } from "./button";
import { PageComparisonView } from "./page-comparison";
import { PageBodyView } from "./page-content";
import { RestoreForm, SaveVersionForm } from "./page-version-forms";
import { PageVersionList } from "./page-version-list";
import { VersionMeta, versionName, versionTime } from "./page-version-meta";
import { VERSIONS_PER_PART } from "./page-version-part";
import { PAGE_BODY, PageHead } from "./place-pages";

// The versions of a page in projects and teamspaces. The operations check who may see them, and
// what they refuse is not there.

type Where = {
  actor: Actor;
  workspaceId: string;
  place: PagePlace & { name: string };
  pageId: string;
};

type Query = Record<string, string | string[] | undefined>;

const UTF8 = new TextDecoder();

async function pageOf({ actor, place, pageId }: Where) {
  const [page, creation] = await Promise.all([
    getPageView(actor, place, pageId),
    getPageCreation(actor, place),
  ]);
  if (!page || !creation) notFound();
  return { page, creation };
}

export async function PlacePageVersions(where: Where) {
  const { actor, workspaceId, place } = where;
  const { page, creation } = await pageOf(where);
  const list = await listPageVersions(actor, page.id, {
    descending: true,
    limit: VERSIONS_PER_PART,
    after: null,
  });
  if (list.status !== "ok") notFound();
  return (
    <>
      <PageHead
        workspaceId={workspaceId}
        place={place}
        pages={[...page.ancestors, page]}
        title={`Versionen von „${page.title}“`}
      />
      <section className={PAGE_BODY}>
        {creation.canCreate && (
          <SaveVersionForm
            workspaceId={workspaceId}
            place={{ kind: place.kind, id: place.id }}
            pageId={page.id}
          />
        )}
        {list.items.length === 0 ? (
          <p className="text-muted">Noch ist keine Version gesichert.</p>
        ) : (
          <PageVersionList
            pageId={page.id}
            path={pageVersionsPath(workspaceId, place, page.id)}
            first={{ items: list.items, next: list.next }}
          />
        )}
      </section>
    </>
  );
}

const numberOf = (value: string | string[] | undefined): number => {
  if (typeof value !== "string" || !/^[1-9]\d{0,8}$/.test(value)) notFound();
  return Number(value);
};

/** One version: what differs from the one before or another, or what it says. */
export async function PlacePageVersion({
  number: asked,
  query,
  ...where
}: Where & { number: string; query: Query }) {
  const { actor, workspaceId, place } = where;
  const number = numberOf(asked);
  const { page, creation } = await pageOf(where);
  const one = async (input: { descending: boolean; after: number }) => {
    const list = await listPageVersions(actor, page.id, {
      ...input,
      limit: 1,
    });
    if (list.status !== "ok") notFound();
    return list.items[0];
  };
  const [version, previous] = await Promise.all([
    one({ descending: false, after: number - 1 }),
    one({ descending: true, after: number }),
  ]);
  if (version?.number !== number) notFound();
  const typeName = await typeNames(actor, creation.workspaceId);
  const from = query.von === undefined ? previous?.number : numberOf(query.von);
  const isContent = query.ansicht === "inhalt" || from === undefined;
  const withUnchanged = query.alles === "1";
  const path = pageVersionPath(workspaceId, place, page.id, number);
  const compareQuery = query.von === undefined ? "" : `von=${from}`;
  const compareHref = (all: boolean) => {
    const search = [compareQuery, all && "alles=1"].filter(Boolean).join("&");
    return search ? `${path}?${search}` : path;
  };
  return (
    <>
      <PageHead
        workspaceId={workspaceId}
        place={place}
        pages={[...page.ancestors, page]}
        title={`Version: ${versionName(version)}`}
      />
      <article className={PAGE_BODY}>
        <Link
          href={pageVersionsPath(workspaceId, place, page.id)}
          className="min-h-target inline-flex items-center self-start text-sm underline"
        >
          Alle Versionen
        </Link>
        <p className="text-muted text-sm wrap-anywhere">
          Titel dieser Version: {version.title}
        </p>
        <p className="text-muted text-sm wrap-anywhere">
          Typ dieser Version: {typeName(version.type)}
        </p>
        <VersionMeta version={version} />
        {creation.canCreate && (
          <RestoreForm
            key={number}
            workspaceId={workspaceId}
            place={{ kind: place.kind, id: place.id }}
            pageId={page.id}
            number={number}
            revision={page.revision}
            changes={restoreChanges(version, page, creation.types)}
          />
        )}
        <nav aria-label="Ansicht der Version" className="flex flex-wrap gap-2">
          {from !== undefined && (
            <Link
              href={compareHref(false)}
              aria-current={isContent ? undefined : "page"}
              className={`${buttonClass()} aria-[current=page]:font-semibold aria-[current=page]:underline`}
            >
              Änderungen
            </Link>
          )}
          <Link
            href={`${path}?ansicht=inhalt`}
            aria-current={isContent ? "page" : undefined}
            className={`${buttonClass()} aria-[current=page]:font-semibold aria-[current=page]:underline`}
          >
            Inhalt
          </Link>
        </nav>
        {from === undefined && (
          <p className="text-muted text-sm">
            Das ist die erste Version, es gibt keine Vorgängerin.
          </p>
        )}
        {isContent ? (
          <Content actor={actor} pageId={page.id} number={number} />
        ) : (
          <>
            <Compared
              actor={actor}
              pageId={page.id}
              from={from!}
              to={number}
              unchanged={withUnchanged}
              typeName={typeName}
            />
            <Link
              href={compareHref(!withUnchanged)}
              className={`${buttonClass()} self-start`}
            >
              {withUnchanged
                ? "Unveränderte Teile ausblenden"
                : "Unveränderte Teile laden"}
            </Link>
          </>
        )}
        <Link
          href={pagePath(workspaceId, place, page.id)}
          className="min-h-target inline-flex items-center self-start text-sm underline"
        >
          Zur aktuellen Seite
        </Link>
      </article>
    </>
  );
}

/** Names of all page types of the workspace, inactive ones too: an old version may have one. */
async function typeNames(actor: Actor, workspaceId: string) {
  // shortcut: one page of the catalog, load more once a workspace has over 1000 page types.
  const catalog = await listCatalogPage(actor, workspaceId, "page-types", {
    limit: 1000,
    after: null,
  });
  const names = new Map(catalog?.items.map(({ id, name }) => [id, name]));
  return (id: string) => names.get(id) ?? "Unbekannter Typ";
}

/** What comes back beside the content. A type that is not active any more cannot. */
function restoreChanges(
  version: PageVersion,
  page: { title: string; type: string; typeName: string },
  types: { id: string; name: string }[],
): string[] {
  const changes: string[] = [];
  if (version.title !== page.title) {
    changes.push(`Sie heißt dann wieder „${version.title}“.`);
  }
  if (version.type !== page.type) {
    const active = types.find(({ id }) => id === version.type);
    changes.push(
      active
        ? `Sie bekommt wieder den Typ „${active.name}“.`
        : `Der Typ dieser Version ist nicht mehr in Gebrauch. Die Seite behält den Typ „${page.typeName}“.`,
    );
  }
  return changes;
}

function Busy() {
  return (
    <p role="status" className="text-muted">
      Das kann gerade nicht angezeigt werden. Lade die Seite gleich neu.
    </p>
  );
}

async function Content({
  actor,
  pageId,
  number,
}: {
  actor: Actor;
  pageId: string;
  number: number;
}) {
  let result;
  try {
    result = await readPageVersion(actor, pageId, number, "html", {
      embedded: true,
    });
  } catch (error) {
    if (error instanceof ConversionError) return <Busy />;
    throw error;
  }
  if (result.status !== "ok") notFound();
  return (
    <PageBodyView
      body={{
        status: "ok",
        html: UTF8.decode(result.body),
        headings: result.headings!,
      }}
    />
  );
}

async function Compared({
  actor,
  pageId,
  from,
  to,
  unchanged,
  typeName,
}: {
  actor: Actor;
  pageId: string;
  from: number;
  to: number;
  unchanged: boolean;
  typeName: (id: string) => string;
}) {
  let result;
  try {
    result = await comparePageVersions(actor, pageId, from, to, {
      unchanged,
      embedded: true,
    });
  } catch (error) {
    if (error instanceof ConversionError) return <Busy />;
    throw error;
  }
  if (result.status !== "ok") notFound();
  const comparison = JSON.parse(UTF8.decode(result.body)) as PageComparison;
  return (
    <>
      <ComparedWith
        actor={actor}
        pageId={pageId}
        number={comparison.from.number}
      />
      <PageComparisonView comparison={comparison} typeName={typeName} />
    </>
  );
}

async function ComparedWith({
  actor,
  pageId,
  number,
}: {
  actor: Actor;
  pageId: string;
  number: number;
}) {
  const list = await listPageVersions(actor, pageId, {
    descending: false,
    after: number - 1,
    limit: 1,
  });
  const other = list.status === "ok" ? list.items[0] : undefined;
  if (!other) return null;
  return (
    <p className="text-muted text-sm wrap-anywhere">
      Verglichen mit: {versionName(other)}, {versionTime(other)}
    </p>
  );
}
