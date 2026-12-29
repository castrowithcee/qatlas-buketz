/** A stored page to what a reader gets. */

import {
  pageToEmbeddedHtml,
  pageToHtml,
  type Heading,
  type LinkCard,
} from "../format/html";
import { findSection, listSections, pageOfRange } from "../format/sections";
import type { FileState } from "../../files/states";
import type { PageSymbol } from "../../symbols/rules";
import type { Page } from "../format/types";
import { checkPage, type Issue } from "../format/validate";
import { pageToMarkdown } from "../format/write";
import type { TitleKind } from "../format/write-inline";
import { closePage } from "./close-page";
import { publicBaseIn, publishPage, type Publication } from "./publish-page";
import { repairIds } from "./repair";
import {
  failed,
  guarded,
  openSource,
  type Failure,
  type Source,
  type StateFailure,
} from "./source";
import { readState } from "./state";
import {
  keyOf,
  listLinkAddresses,
  listShortIds,
  listTargets,
  type Target,
} from "./targets";

/** The JSON of a page as a version keeps it. */
export type StoredPage = { json: string };

/** A revision or a version, or one section of it. */
export type OpenInput = (Source | StoredPage) & { section?: string };
export type OpenResult =
  | {
      ok: true;
      /** The page as JSON in UTF-8, for `renderPage` or as the answer itself. */
      page: Uint8Array<ArrayBuffer>;
      /** Every object whose title an output shows. The caller finds out which of them the reader may see. */
      targets: Target[];
      /** Foreign addresses whose stored previews HTML shows. */
      links: string[];
      /** What embedded HTML shows as a link where the reader sees the task. */
      shortIds: Target[];
    }
  | Failure<StateFailure | { code: "unknown_section" }>;

export interface RenderInput {
  page: Uint8Array;
  /** `outline` gives only the headings. */
  as: "markdown" | "html" | "outline";
  /** The objects the reader may see, any other reads as not available. `href` is only used in HTML. */
  titles: (Target & {
    title: string | null;
    href?: string;
    /** Of a file: the address of its content for this reader, if it is not the usual one. */
    content?: string;
    /** Of a task, shown in HTML. */
    status?: string;
    statusColor?: string;
    statusMark?: string;
    /** Name of the project or teamspace, shown on a card. */
    place?: string;
    /** Of a board: the address of its picture, shown in HTML. */
    picture?: string;
    /** Shown in embedded HTML. */
    symbol?: PageSymbol;
    /** Of an app the ids of its pages that the reader gets. */
    pages?: readonly string[];
  })[];
  /** Stored previews the reader may see, for HTML. */
  previews?: (LinkCard & { href: string })[];
  /** Files among them that are not known to be clean, for HTML. */
  scans?: FileState[];
  /** HTML for a page of the interface, with its headings. */
  embedded?: boolean;
  /** Its blocks of bases and apps name them, for a page that shows what is in them. */
  live?: boolean;
  /** For whoever sees the page through a share alone: the address of this instance, see `closePage`. */
  closedFor?: string;
  /** For everybody, without an account, see `publishPage`. */
  publishedFor?: Publication;
}
export type RenderResult =
  | { ok: true; text: Uint8Array<ArrayBuffer>; headings?: Heading[] }
  /** Only Markdown needs a valid page. */
  | Failure<{ code: "invalid_page"; issues: Issue[] }>;

const encode = (text: string) => new TextEncoder().encode(text);

export function openPage({ section, ...source }: OpenInput): OpenResult {
  return guarded((): OpenResult => {
    let page = readPage(source);
    if (section !== undefined) {
      const range = findSection(page, section);
      if (!range) return failed({ code: "unknown_section" });
      page = pageOfRange(page, range);
    }
    return {
      ok: true,
      page: encode(JSON.stringify(page)),
      targets: listTargets(page.content ?? []),
      links: listLinkAddresses(page.content ?? []),
      shortIds: listShortIds(page.content ?? []),
    };
  });
}

export function readPage(source: Source | StoredPage): Page {
  if ("json" in source) return JSON.parse(source.json);
  const { doc, format } = openSource(source);
  const state = readState(doc, format);
  repairIds(state);
  return state.page;
}

export function renderPage({
  page,
  as,
  titles,
  scans,
  previews,
  embedded,
  live,
  closedFor,
  publishedFor,
}: RenderInput): RenderResult {
  const stored: unknown = JSON.parse(new TextDecoder().decode(page));
  const value = publishedFor
    ? publishPage(stored as Page, titles, publishedFor)
    : closedFor === undefined
      ? stored
      : closePage(stored as Page, titles, closedFor);
  const known = new Map(titles.map((it) => [keyOf(it), it]));
  const find = (kind: TitleKind, id: string) => known.get(keyOf({ kind, id }));
  const title = (kind: TitleKind, id: string) => find(kind, id)?.title;
  if (as === "outline") {
    const headings = listSections(value as Page).map(({ node }) => node);
    // As HTML shows them, which leaves out those without text.
    const shown = pageToEmbeddedHtml(
      { ...(value as Page), content: headings },
      { titles: title },
    ).headings;
    const texts = new Map(shown.map(({ id, text }) => [id, text]));
    return {
      ok: true,
      text: encode(""),
      headings: headings.map(({ attrs }) => ({
        id: attrs!.id as string,
        level: attrs!.level as number,
        text: texts.get(`block-${attrs!.id}`) ?? "",
      })),
    };
  }
  if (as === "html") {
    const href = (kind: TitleKind, id: string) => find(kind, id)?.href;
    const states = new Map(scans?.map(({ id, state }) => [id, state]));
    const cards = new Map(previews?.map((card) => [card.href, card]));
    const options = {
      titles: title,
      href,
      fileUrl: (id: string) => find("file", id)?.content,
      scans: (id: string) => states.get(id),
      statuses: (id: string) => find("task", id)?.status,
      statusLooks: (id: string) => find("task", id),
      shortIds:
        embedded && !publishedFor
          ? (id: string) => find("short_id", id)
          : undefined,
      places: (kind: TitleKind, id: string) => find(kind, id)?.place,
      symbols: embedded
        ? (kind: TitleKind, id: string) => find(kind, id)?.symbol
        : undefined,
      pictures: (id: string) => find("board", id)?.picture,
      appPages: (id: string) => find("app", id)?.pages,
      previews: (address: string) => cards.get(address),
      live,
      publicBases: publishedFor && publicBaseIn(publishedFor),
    };
    if (embedded) {
      const { html, headings } = pageToEmbeddedHtml(value, options);
      return { ok: true, text: encode(html), headings };
    }
    const html = pageToHtml(value, options);
    return { ok: true, text: encode(html) };
  }
  const check = checkPage(value);
  if (!check.ok) return failed({ code: "invalid_page", issues: check.issues });
  return { ok: true, text: encode(pageToMarkdown(check.page, title)) };
}
