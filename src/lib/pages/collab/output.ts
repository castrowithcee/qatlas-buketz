/** A stored page to what a reader gets. */

import { pageToHtml } from "../format/html";
import { checkPage, type Issue } from "../format/validate";
import { pageToMarkdown } from "../format/write";
import type { TitleKind } from "../format/write-inline";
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
import { keyOf, listTargets, type Target } from "./targets";

export type OpenResult =
  | {
      ok: true;
      /** The page as JSON in UTF-8, for `renderPage` or as the answer itself. */
      page: Uint8Array<ArrayBuffer>;
      /** Every object whose title an output shows. The caller finds out which of them the reader may see. */
      targets: Target[];
    }
  | Failure<StateFailure>;

export interface RenderInput {
  page: Uint8Array;
  as: "markdown" | "html";
  /** The objects the reader may see, any other reads as not available. `href` is only used in HTML. */
  titles: (Target & { title: string; href?: string })[];
}
export type RenderResult =
  | { ok: true; text: Uint8Array<ArrayBuffer> }
  /** Only Markdown needs a valid page. */
  | Failure<{ code: "invalid_page"; issues: Issue[] }>;

const encode = (text: string) => new TextEncoder().encode(text);

export function openPage(source: Source): OpenResult {
  return guarded((): OpenResult => {
    const { doc, format } = openSource(source);
    const state = readState(doc, format);
    repairIds(state);
    return {
      ok: true,
      page: encode(JSON.stringify(state.page)),
      targets: listTargets(state.page.content ?? []),
    };
  });
}

export function renderPage({ page, as, titles }: RenderInput): RenderResult {
  const value: unknown = JSON.parse(new TextDecoder().decode(page));
  const known = new Map(titles.map((it) => [keyOf(it), it]));
  const find = (kind: TitleKind, id: string) => known.get(keyOf({ kind, id }));
  const title = (kind: TitleKind, id: string) => find(kind, id)?.title;
  if (as === "html") {
    const href = (kind: TitleKind, id: string) => find(kind, id)?.href;
    const html = pageToHtml(value, { titles: title, href });
    return { ok: true, text: encode(html) };
  }
  const check = checkPage(value);
  if (!check.ok) return failed({ code: "invalid_page", issues: check.issues });
  return { ok: true, text: encode(pageToMarkdown(check.page, title)) };
}
