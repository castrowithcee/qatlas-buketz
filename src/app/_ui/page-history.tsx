import Link from "next/link";
import { notFound } from "next/navigation";
import type { Actor } from "@/lib/auth/actor";
import { historyPath, pagePath } from "@/lib/auth/routes";
import {
  comparePageVersions,
  getPageCreation,
  getPageView,
  listPageVersions,
  readPageVersion,
  type PagePlace,
  type PageVersion,
  type PageView,
} from "@/lib/pages";
import { ConversionError, type PageComparison } from "@/lib/pages/collab";
import { buttonClass } from "./button";
import { HistoryView, viewOf } from "./history/history-view";
import {
  filterOf,
  historyHref,
  numberOf,
  sidesOf,
  type HistoryKind,
  type Query,
} from "./history/items";
import { PageComparisonView } from "./page-comparison";
import { PageBodyView } from "./page-content";
import {
  pageHistory,
  labelNames,
  labelsText,
  versionOption,
  versionOptions,
  type LabelName,
} from "./page-history-data";
import {
  changedFields,
  fieldChanges,
  fieldsOfRestoration,
  fieldTextsOf,
  knownFields,
  type KnownFields,
} from "./page-field-data";
import { lockOf } from "./page-locked";
import { PageTreeButton } from "./page-tree-panel";
import { Sign } from "./symbol";
import {
  olderPageHistoryAction,
  olderPageVersionsAction,
} from "./page-version-actions";
import { RestoreForm, SaveVersionForm } from "./page-version-forms";
import { VersionMeta, versionName, versionTime } from "./page-version-meta";
import { Disclosure } from "./section";

// The history of a page in projects and teamspaces. The calling page has checked the place; the
// operations check who may see the history, and what they refuse is not there.

const KINDS: readonly HistoryKind[] = ["content", "details"];
const UTF8 = new TextDecoder();

/** A number from the address. Without one it is undefined, and anything else is not there. */
function asked(value: string | string[] | undefined): number | undefined {
  return value === undefined ? undefined : (numberOf(value) ?? notFound());
}

export async function PlacePageHistory({
  actor,
  workspaceId,
  place,
  pageId,
  query,
}: {
  actor: Actor;
  workspaceId: string;
  place: PagePlace;
  pageId: string;
  query: Query;
}) {
  const [page, creation] = await Promise.all([
    getPageView(actor, place, pageId),
    getPageCreation(actor, place),
  ]);
  if (!page || !creation) notFound();
  const filter = filterOf(query, KINDS);
  const [first, options] = await Promise.all([
    pageHistory(actor, workspaceId, page.id, filter, null),
    versionOptions(actor, page.id, null),
  ]);
  if (!first || !options) notFound();

  const address = {
    workspaceId,
    place: { kind: place.kind, id: place.id },
    pageId: page.id,
  };
  const href = pagePath(workspaceId, place, page.id);
  const one = async (input: { descending: boolean; after: number | null }) => {
    const list = await listPageVersions(actor, page.id, { ...input, limit: 1 });
    if (list.status !== "ok") notFound();
    return list.items[0];
  };
  const get = async (number: number) => {
    const version = await one({ descending: false, after: number - 1 });
    return version?.number === number ? version : notFound();
  };
  const newest = numberOf(options.items[0]?.id);
  const wanted = { from: asked(query.von), to: asked(query.bis) };
  const sides =
    newest === null
      ? null
      : await sidesOf(
          wanted,
          newest,
          async (before) =>
            (await one({ descending: true, after: before }))?.number,
        );
  const to = sides && (await get(sides.to!));
  const from = sides?.from === undefined ? null : await get(sides.from);
  const [labelName, known] = await Promise.all([
    labelNames(actor, creation.workspaceId),
    knownFields(
      actor,
      creation.workspaceId,
      page.id,
      [page, from, to].map((one) => one?.customFields ?? {}),
    ),
  ]);
  const view = sides ? viewOf(query, sides) : "to";
  const isCurrent = (version: PageVersion) =>
    version.number === newest &&
    version.revision === page.revision &&
    version.title === page.title &&
    version.labels.join() === page.labels.map(({ id }) => id).join() &&
    changedFields(version.customFields, page.customFields).length === 0;
  const restore = (version: PageVersion, label: string) => (
    <RestoreForm
      // Another choice begins anew, but not what the same address shows after a change.
      key={`${label}-${wanted.from}-${wanted.to}`}
      {...address}
      label={label}
      version={{
        number: version.number,
        name: `${versionName(version)}, ${versionTime(version)}`,
        revision: page.revision,
        changes: restoreChanges(version, page, creation.labels, known),
      }}
    />
  );
  const lock = lockOf(page, !page.mayChange);
  const shown = view === "from" && from ? from : to;
  const values = shown ? fieldTextsOf(known, shown.customFields) : [];

  return (
    <HistoryView
      object={{
        href,
        name: page.title,
        icon: "page",
        sign: <Sign kind="page" id={page.id} symbol={page.symbol} />,
      }}
      path={historyPath(href)}
      query={query}
      kinds={KINDS}
      hidesPast={options.hidden}
      tools={<PageTreeButton />}
      above={
        creation.canCreate && (
          <Disclosure
            summary="Aktuellen Stand sichern"
            summaryClass="inline-flex text-sm"
          >
            <SaveVersionForm {...address} />
          </Disclosure>
        )
      }
      list={{
        first,
        load: olderPageHistoryAction.bind(null, address, filter),
        isTitle: true,
      }}
      compare={
        sides &&
        to &&
        shown && {
          sides,
          first: options,
          chosen: [from, to].flatMap((it) => (it ? [versionOption(it)] : [])),
          hasUnsaved: false,
          load: olderPageVersionsAction.bind(null, address),
          view,
          children: (
            <>
              {to.number === newest && !isCurrent(to) && (
                <p className="text-muted text-sm">
                  Seit der neuesten Fassung hat jemand weitergeschrieben. Der
                  jetzige Stand steht hier, sobald er gesichert ist.
                </p>
              )}
              <VersionMeta version={shown} />
              {view === "changes" && from ? (
                <Compared
                  actor={actor}
                  pageId={page.id}
                  from={from}
                  to={to}
                  labelName={labelName}
                  known={known}
                  unchanged={query.alles === "1"}
                  toggle={(all) =>
                    historyHref(historyPath(href), filter, {
                      von: from.number,
                      bis: to.number,
                      alles: all ? 1 : null,
                    })
                  }
                />
              ) : (
                <>
                  <p className="text-muted text-sm wrap-anywhere">
                    Titel dieser Fassung: {shown.title}
                  </p>
                  <p className="text-muted text-sm wrap-anywhere">
                    Etiketten dieser Fassung:{" "}
                    {shown.labels.map(labelName).join(", ") || "Keine"}
                  </p>
                  {values.length > 0 && (
                    <div className="text-muted text-sm wrap-anywhere">
                      <p>Eigenschaften dieser Fassung:</p>
                      <ul className="list-disc pl-5 whitespace-pre-wrap">
                        {values.map((value, index) => (
                          <li key={index}>{value}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <Content
                    actor={actor}
                    pageId={page.id}
                    number={shown.number}
                  />
                </>
              )}
              {creation.canCreate && lock && (
                <p className="text-muted text-sm">
                  {lock === "locked"
                    ? "Die Seite ist gesperrt. Entsperre sie, um eine Fassung wiederherzustellen."
                    : "Diese Seite dürfen nur bestimmte Personen bearbeiten. Nur sie können eine Fassung wiederherstellen."}
                </p>
              )}
              {creation.canCreate && !lock && (
                <>
                  {from && restore(from, "Ältere Fassung")}
                  {from?.number !== to.number &&
                    !isCurrent(to) &&
                    restore(to, from ? "Neuere Fassung" : "Diese Fassung")}
                </>
              )}
            </>
          ),
        }
      }
    />
  );
}

/**
 * What comes back beside the content. A label that is not active any more cannot, unless the page still has it, and
 * neither can a value that cannot be chosen any more.
 */
function restoreChanges(
  version: PageVersion,
  page: PageView,
  active: { id: string; name: string }[],
  fields: KnownFields,
): string[] {
  const changes: string[] = [];
  if (version.title !== page.title) {
    changes.push(`Sie heißt dann wieder „${version.title}“.`);
  }
  const known = new Map(
    [...active, ...page.labels].map(({ id, name }) => [id, name]),
  );
  const back = version.labels.filter((id) => known.has(id));
  const keepsAll = back.length === 0 && version.labels.length > 0;
  if (!keepsAll && back.join() !== page.labels.map(({ id }) => id).join()) {
    changes.push(
      back.length === 0
        ? "Sie hat dann keine Etiketten mehr."
        : `Sie hat dann ${labelsText(back.map((id) => known.get(id)!))}.`,
    );
  }
  if (back.length < version.labels.length) {
    changes.push(
      "Etiketten dieser Fassung, die nicht mehr in Gebrauch sind, kommen nicht zurück.",
    );
  }
  const { names, isLess } = fieldsOfRestoration(
    fields,
    page.customFields,
    version.customFields,
  );
  if (names.length > 0) {
    changes.push(
      `Diese Eigenschaften sind dann wieder wie in dieser Fassung: „${names.join("“, „")}“.`,
    );
  }
  if (isLess) {
    changes.push(
      "Werte dieser Fassung, die sich hier nicht mehr wählen lassen, kommen nicht zurück.",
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
  labelName,
  known,
  toggle,
}: {
  actor: Actor;
  pageId: string;
  from: PageVersion;
  to: PageVersion;
  /** Whether what is the same is shown, too. */
  unchanged: boolean;
  labelName: LabelName;
  known: KnownFields;
  toggle: (all: boolean) => string;
}) {
  let result;
  try {
    result = await comparePageVersions(actor, pageId, from.number, to.number, {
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
      <p className="text-muted text-sm wrap-anywhere">
        Verglichen mit: {versionName(from)}, {versionTime(from)}. Neues ist
        unterstrichen, Entferntes durchgestrichen.
      </p>
      <PageComparisonView
        comparison={comparison}
        labelName={labelName}
        fields={fieldChanges(known, from.customFields, to.customFields)}
      />
      <Link
        replace
        scroll={false}
        prefetch={false}
        href={toggle(!unchanged)}
        className={`${buttonClass()} self-start`}
      >
        {unchanged
          ? "Unveränderte Teile ausblenden"
          : "Unveränderte Teile laden"}
      </Link>
    </>
  );
}
