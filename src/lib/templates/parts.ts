import {
  BOARD_FORMAT,
  type BoardElement,
  type BoardLook,
} from "@/lib/boards/format";
import type { FieldType, FieldValue } from "@/lib/fields/value";
import { FORMAT_VERSION, type Page } from "@/lib/pages/format/types";
import type { ExportedSymbol } from "@/lib/symbols/export";

/**
 * What a template is made of, and how app.template_part keeps it. A template of any kind has parts of these kinds. Their
 * content names one of them by its id here, everything else by the id of the object.
 */

/**
 * Of what a part has besides its content, which has a version of its own. A change here gets a new version and the way
 * from the older ones in readParts, with a sample in tests/compat/templates.
 */
export const TEMPLATE_FORMAT_VERSION = 1;

type Part_<Kind extends string> = {
  kind: Kind;
  id: string;
  /** The page above it. Always null for a board. */
  parentId: string | null;
  title: string;
  symbol: ExportedSymbol | null;
};
/** With the type that the value belongs to. A field that has another one by then does not get it. */
export type PartField = { id: string; type: FieldType; value: FieldValue };
export type PagePart = Part_<"page"> & {
  labels: string[];
  fields: PartField[];
  page: Page;
};
export type BoardPart = Part_<"board"> & {
  look: BoardLook;
  /** As they are stored, also of a type that this version does not know. */
  elements: BoardElement[];
};
export type Part = PagePart | BoardPart;

export type PartRow = {
  id: string;
  kind: Part["kind"];
  parentId: string | null;
  title: string;
  /** Of the content. */
  format: number;
  details: unknown;
  /** JSON. */
  content: string;
  symbolImage: Buffer | null;
  symbolImageType: string | null;
};

type Symbol_ = Omit<ExportedSymbol, "image"> | null;
type PageDetails = Pick<PagePart, "labels" | "fields"> & { symbol: Symbol_ };
type BoardDetails = Pick<BoardPart, "look"> & { symbol: Symbol_ };

export function toRow(part: Part): PartRow {
  const { id, kind, parentId, title } = part;
  const { image = null, ...shown } = part.symbol ?? {};
  const symbol = part.symbol && (shown as Symbol_);
  const row = {
    ...{ id, kind, parentId, title },
    symbolImage: image?.content ?? null,
    symbolImageType: image?.contentType ?? null,
  };
  if (part.kind === "page") {
    const { labels, fields, page } = part;
    return {
      ...row,
      format: page.formatVersion,
      details: { labels, fields, symbol } satisfies PageDetails,
      content: JSON.stringify(page),
    };
  }
  const { look, elements } = part;
  return {
    ...row,
    format: BOARD_FORMAT,
    details: { look, symbol } satisfies BoardDetails,
    content: JSON.stringify(elements),
  };
}

/** Null for what a newer version of the app has saved. */
export function readParts(format: number, rows: PartRow[]): Part[] | null {
  if (format > TEMPLATE_FORMAT_VERSION) return null;
  const parts: Part[] = [];
  for (const row of rows) {
    const { id, kind, parentId, title } = row;
    if (row.format > (kind === "page" ? FORMAT_VERSION : BOARD_FORMAT)) {
      return null;
    }
    const { symbol: shown, ...details } = row.details as
      PageDetails | BoardDetails;
    const image =
      row.symbolImage && row.symbolImageType
        ? { content: row.symbolImage, contentType: row.symbolImageType }
        : null;
    const part = {
      ...{ id, parentId, title },
      symbol: shown && { ...shown, image },
      ...details,
    };
    const content: unknown = JSON.parse(row.content);
    parts.push(
      (kind === "page"
        ? { ...part, kind, page: content }
        : { ...part, kind, elements: content }) as Part,
    );
  }
  return parts;
}
