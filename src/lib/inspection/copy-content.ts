import { BoardDocument, fileOf, type BoardElement } from "@/lib/boards/format";
import { replaceByText, toJson } from "@/lib/import/pages/archive-targets";
import { parseOwnAddress } from "@/lib/links/address";
import type { Target } from "@/lib/pages/collab";
import { closePage, leadsInside } from "@/lib/pages/collab/close-page";
import { listTargets } from "@/lib/pages/collab/targets";
import type { Page } from "@/lib/pages/format/types";
import { visitTargets } from "@/lib/pages/format/visit-targets";
import { NO_TITLE } from "@/lib/pages/format/write-inline";

/**
 * What becomes of a content of a personal area that goes to the team: its references and links name no
 * object that the team has no business with. An address that somebody wrote as plain text stays text.
 * Without database access.
 */

/** What an object had and its copy does not. */
export type CopyOmission =
  /** Links to what the team or whoever copies does not see. */
  | "links"
  | "mentions"
  /** Files that are blocked, still being scanned or gone. */
  | "files"
  | "subpages"
  | "symbol"
  | "comments"
  | "attachments"
  | "fields"
  | "labels"
  | "type"
  | "assignee"
  | "agent"
  | "milestone"
  /** Of a task, to those above and below it and to those it waits for. */
  | "relations"
  /** Of a table, values that name somebody who has left the workspace. */
  | "people"
  /** Of a table, what is too long for a field or not of its type. */
  | "values"
  /** Which fields of a table have to be filled, and what they start with. */
  | "defaults"
  /** Links of entries, whose names are there as text. */
  | "links_as_text"
  /** Formulas and lookups, whose results are there as fixed values. */
  | "results"
  /** Results of formulas that take too long to calculate. */
  | "calculations";

export type CopyContext = {
  instance: URL;
  /** The copy of each file that has one, by its id in lower case. */
  files: ReadonlyMap<string, string>;
  /** Whether the copy may point to the object. */
  keeps: (target: Target) => boolean;
};

type Copied<T> = T & { omitted: CopyOmission[] };

export const pageTargets = (page: Page): Target[] =>
  listTargets(page.content ?? []);

const countRefusals = (page: Page) =>
  JSON.stringify(page).split(`"text":"${NO_TITLE}"`).length;

/**
 * Every address of this instance goes, also one of the team: whoever pastes one on a page gets a
 * reference, and those stay.
 */
export function pageForCopy(
  page: Page,
  { instance, files, keeps }: CopyContext,
): Copied<{ json: string; newTargets: Target[] }> {
  const omitted = new Set<CopyOmission>();
  const closed = closePage(page, pageTargets(page), instance.origin);
  if (countRefusals(closed) > countRefusals(page)) omitted.add("links");
  const newTargets: Target[] = [];
  visitTargets(closed.content ?? [], (place) => {
    const { node, attribute, kind } = place;
    const copy =
      kind === "file" ? files.get(place.id.toLowerCase()) : undefined;
    const target = { kind, id: copy ?? place.id };
    if (copy !== undefined || keeps(target)) {
      node.attrs[attribute] = target.id;
      newTargets.push(target);
      return;
    }
    replaceByText(place, null);
    omitted.add(
      kind === "file" ? "files" : kind === "account" ? "mentions" : "links",
    );
  });
  return { json: toJson(closed), newTargets, omitted: [...omitted] };
}

const linkOf = ({ link }: BoardElement) =>
  typeof link === "string" ? link : null;

export function boardTargets(board: BoardDocument, instance: URL): Target[] {
  return board.all().flatMap((element) => {
    const link = linkOf(element);
    return (link && parseOwnAddress(link, instance)) || [];
  });
}

export const boardFiles = (board: BoardDocument): string[] => [
  ...new Set(board.all().flatMap((it) => fileOf(it)?.toLowerCase() ?? [])),
];

/** An image without a copy stays as an empty one. */
export function boardForCopy(
  board: BoardDocument,
  { instance, files, keeps }: CopyContext,
): Copied<{ board: BoardDocument }> {
  const omitted = new Set<CopyOmission>();
  const elements = board.all().map((element): BoardElement => {
    const copy = { ...element };
    const file = fileOf(element);
    if (file) {
      const id = files.get(file.toLowerCase());
      if (!id) omitted.add("files");
      copy.customData = { ...(element.customData as object), file: id };
    }
    const link = linkOf(element);
    if (link !== null && leadsInside(link, instance.origin)) {
      const target = parseOwnAddress(link, instance);
      if (!target || !keeps(target)) {
        copy.link = null;
        omitted.add("links");
      }
    }
    return copy;
  });
  return { board: BoardDocument.create(elements), omitted: [...omitted] };
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** An address that names an object of an instance, as `closePage` finds them. */
const ADDRESS = `(?:https?://[^\\s/<>()\\[\\]"'\`]{1,255})?/(?:workspaces|api/v1/[a-z-]{1,40}|api/inspections)/${UUID}[^\\s<>()\\[\\]"'\`{}]*`;
const LABEL = String.raw`\[(?:[^\[\]\\]|\\.)*\]`;
/** A reference, mention or weblink; a link or image; an address that stands by itself. */
const NAMED = new RegExp(
  `:(?:ref|mention|web)${LABEL}\\{[^{}\\n]*\\}` +
    `|!?${LABEL}\\(\\s*<?${ADDRESS}[^()\\n]*\\)` +
    `|${ADDRESS}`,
  "gi",
);
const ATTRIBUTE = new RegExp(
  `(page|task|project|teamspace|file|account)="?(${UUID})`,
  "i",
);

/** What a piece of a text names: an object by its id, or an address, null for neither. */
export type NamedPiece = {
  text: string;
  target: Target | null;
  address: string | null;
};
function readPiece(text: string): NamedPiece {
  const named = text.startsWith(":") && ATTRIBUTE.exec(text);
  if (named) {
    const kind = named[1]!.toLowerCase() as Target["kind"];
    return {
      text,
      target: { kind, id: named[2]!.toLowerCase() },
      address: null,
    };
  }
  const address = new RegExp(ADDRESS, "i").exec(text)?.[0];
  return {
    text,
    target: null,
    address: address?.replace(/[.,;:!?*_~]+$/, "") ?? null,
  };
}

/** The references, mentions and addresses in a Markdown text, in their order. */
export const namedPieces = (text: string): NamedPiece[] =>
  [...text.matchAll(NAMED)].map(([piece]) => readPiece(piece));
export const replacePieces = (
  text: string,
  replace: (piece: NamedPiece) => string,
): string => text.replace(NAMED, (piece) => replace(readPiece(piece)));

/** What a piece leads to: nothing that anybody can keep, or no object at all. */
const targetIn = (
  { target, address }: NamedPiece,
  instance: URL,
): Target | "unknown" | null =>
  target ??
  (address === null ? null : (parseOwnAddress(address, instance) ?? "unknown"));

export function descriptionTargets(text: string, instance: URL): Target[] {
  return namedPieces(text).flatMap((piece) => {
    const target = targetIn(piece, instance);
    return target === null || target === "unknown" ? [] : [target];
  });
}

/** Markdown of a task. The words of a link go with it, they are mostly the title of what it leads to. */
export function descriptionForCopy(
  text: string,
  { instance, keeps }: Omit<CopyContext, "files">,
): Copied<{ description: string }> {
  const omitted = new Set<CopyOmission>();
  const description = replacePieces(text, (piece) => {
    const target = targetIn(piece, instance);
    if (target === null || (target !== "unknown" && keeps(target))) {
      return piece.text;
    }
    const isMention = target !== "unknown" && target.kind === "account";
    omitted.add(isMention ? "mentions" : "links");
    return isMention
      ? "(Erwähnung nicht übernommen)"
      : "(Link nicht übernommen)";
  });
  return { description, omitted: [...omitted] };
}
