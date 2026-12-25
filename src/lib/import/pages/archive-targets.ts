/**
 * What becomes of the places where a page of an archive points to an object: the page or file that this import made of
 * it, or a text. Without database access, and without any library of the conversion.
 */

import type { Target } from "@/lib/pages/collab";
import { canonical, sortedJson } from "@/lib/pages/format/canonical";
import { HIDDEN_TARGET, type Page } from "@/lib/pages/format/types";
import {
  visitTargets,
  type TargetPlace,
} from "@/lib/pages/format/visit-targets";
import type { ContentError, LinkTarget } from "./analyze";
import type { ArchivePage } from "./archive-page";

const NAMES: Record<TargetPlace["kind"], string> = {
  page: "Seite",
  task: "Aufgabe",
  project: "Projekt",
  teamspace: "Teamspace",
  file: "Datei",
  base: "Base",
  app: "App",
  board: "Board",
  account: "Erwähnung",
};

export const failedPage = (error: ContentError): ArchivePage => ({
  json: null,
  error,
  links: null,
  notes: null,
});

/**
 * The node then says in words what it pointed to: an inline object becomes a text, a block a paragraph, which may stand
 * wherever any other block may.
 */
export function replaceByText(
  { node, kind, id }: TargetPlace,
  title: string | null,
): void {
  const hint = `(${NAMES[kind]} nicht übernommen${id === HIDDEN_TARGET ? ", beim Export verborgen" : ""})`;
  const text = title
    ? `${kind === "account" ? "@" : ""}${title} ${hint}`
    : hint;
  const { attrs } = node;
  if (node.type === "reference" || node.type === "mention") {
    node.type = "text";
    node.text = text;
    delete (node as { attrs?: unknown }).attrs;
    return;
  }
  const words = [attrs.alt, attrs.caption, attrs.label].filter(
    (value, i, all) => typeof value === "string" && all.indexOf(value) === i,
  );
  node.type = "paragraph";
  node.attrs = { id: attrs.id };
  node.content = [{ type: "text", text: [text, ...words].join(" ") }];
}

export const toJson = (page: Page): string => sortedJson(canonical(page));

/**
 * The content that readArchivePages (archive-page.ts) has prepared, with the ids of what is there now. Its ids are
 * those of the instance of the archive, so none of them may stay.
 */
export function fillTargets(
  json: string,
  targets: readonly LinkTarget[],
  ids: ReadonlyMap<string, string>,
): { json: string; newTargets: Target[] } {
  const page = JSON.parse(json) as Page;
  const titles = new Map(targets.map(({ key, text }) => [key, text]));
  const newTargets: Target[] = [];
  visitTargets(page.content ?? [], (place) => {
    const { node, attribute, kind } = place;
    const key = `${kind}:${place.id}`;
    const id = ids.get(key);
    if (id === undefined) return replaceByText(place, titles.get(key) ?? null);
    node.attrs[attribute] = id;
    newTargets.push({ kind, id });
  });
  return { json: toJson(page), newTargets };
}
