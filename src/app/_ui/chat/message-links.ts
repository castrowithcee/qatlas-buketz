import type { Nodes, Parents, PhrasingContent, Root } from "mdast";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  findNamed,
  mayName,
  namedByAddress,
  namedByReference,
} from "@/lib/chat/named";
import { CHAT_LINKS_MAX, type ChatLinkKind } from "@/lib/chat/rules";
import type { TargetTitle } from "@/lib/pages/content-titles";
import { useShowsShortId } from "../short-id";
import type { NamedObject } from "./api";
import {
  linkKey,
  NO_TARGETS,
  type KnownTargets,
  type LinkTargets,
} from "./link-targets";
import { LINK_KINDS } from "./message-text";

/** What a message names, in the text and to the card below it. */

export const NO_ACCESS = "Kein Zugriff";
export const LOADING = "Wird geladen";
export const titleOf = (title: string) => title.trim() || "Ohne Namen";

/** In the browser. */
const instance = () => new URL(window.location.origin);
const NOTHING: NamedObject[] = [];

/** What a text names that the server has not read yet. A short id is none, only the server knows it. */
export function namedIn(text: string, workspaceId: string): NamedObject[] {
  if (!mayName(text)) return NOTHING;
  const named = new Map<string, NamedObject>();
  for (const one of findNamed(text, workspaceId, instance())) {
    if ("kind" in one) named.set(linkKey(one), one);
  }
  return [...named.values()].slice(0, CHAT_LINKS_MAX);
}

const keysOf = (named: readonly NamedObject[]) => named.map(linkKey).join();

/** The same for a text that is being written, the same list for as long as it names the same. */
export function useNamedIn(text: string, workspaceId: string): NamedObject[] {
  const now = useMemo(() => namedIn(text, workspaceId), [text, workspaceId]);
  const [kept, setKept] = useState(now);
  if (keysOf(kept) === keysOf(now)) return kept;
  setKept(now);
  return now;
}

/** What is known of them, kept up to date for as long as this is drawn. Give it the same list while it is the same. */
export function useLinkTargets(
  links: LinkTargets,
  named: readonly NamedObject[],
): KnownTargets {
  useEffect(() => links.show(named), [links, named]);
  // Whoever names nothing is not drawn again with everything that comes.
  const known = () => (named.length > 0 ? links.snapshot() : NO_TARGETS);
  return useSyncExternalStore(links.subscribe, known, () => NO_TARGETS);
}

/** How something is called in a field for messages: a line, a task with the short id where that is shown. */
export function useFieldTitle() {
  const showsShortId = useShowsShortId();
  return ({ title, shortId }: { title: string; shortId: string | null }) =>
    (shortId && showsShortId(shortId) ? `${shortId} ` : "") +
    titleOf(title).replace(/\s+/g, " ");
}

/** The same for an address, null for what the account does not see or what is not known yet. */
export function useAddressTitle(links: LinkTargets, workspaceId: string) {
  const fieldTitle = useFieldTitle();
  return (address: string): string | null => {
    const named = namedByAddress(address, workspaceId, instance());
    const target = named && links.snapshot().get(linkKey(named));
    return target?.access ? fieldTitle(target) : null;
  };
}

const REFERENCE = /^:ref\[[^\]\s]*\]\{(\w+)="?([0-9a-f-]{36})"?\}$/i;

/** Whether the text is nothing but addresses and references that have a card, which then says it all. */
export function isOnlyLinks(
  body: string,
  workspaceId: string,
  named: readonly NamedObject[],
): boolean {
  if (named.length === 0) return false;
  const keys = new Set(named.map(linkKey));
  return body
    .trim()
    .split(/\s+/)
    .every((word) => {
      const [, kind, id] = REFERENCE.exec(word) ?? [];
      const target =
        kind && id
          ? { kind: kind as ChatLinkKind, id: id.toLowerCase() }
          : namedByAddress(word, workspaceId, instance());
      return target !== null && keys.has(linkKey(target));
    });
}

const element = (
  hName: string,
  hProperties: Record<string, string>,
  children: PhrasingContent[],
): PhrasingContent => ({
  type: "emphasis",
  data: { hName, hProperties },
  children,
});

function shownAs(named: NamedObject, targets: KnownTargets): PhrasingContent {
  const target = targets.get(linkKey(named));
  const { kind } = named;
  if (!target?.access) {
    const value = target ? NO_ACCESS : LINK_KINDS[kind];
    return element("span", { "data-kind": kind }, [{ type: "text", value }]);
  }
  return element("span", { "data-kind": kind }, [
    {
      type: "link",
      url: target.href,
      data: { hProperties: { "data-own": "" } },
      children: [{ type: "text", value: titleOf(target.title) }],
    },
  ]);
}

/**
 * Puts the title of what is named, as far as the account sees it, in the place of its bare address
 * or reference. A reference never shows the text of its source, which could be the title of
 * something hidden.
 */
export function showNamed(
  tree: Root,
  workspaceId: string,
  named: readonly NamedObject[],
  targets: KnownTargets,
) {
  const keys = new Set(named.map(linkKey));
  const namedBy = (node: Nodes): NamedObject | null => {
    if (node.type === "textDirective") {
      if (node.name === "ref") return namedByReference(node);
      const { href } = node.attributes ?? {};
      return node.name === "web" && href && node.children.length === 0
        ? namedByAddress(href, workspaceId, instance())
        : null;
    }
    if (node.type !== "link") return null;
    const [text] = node.children;
    return node.children.length === 1 &&
      text!.type === "text" &&
      text!.value === node.url
      ? namedByAddress(node.url, workspaceId, instance())
      : null;
  };
  // A stack instead of recursion, because marks may be nested thousands of times.
  const parents: Parents[] = [tree];
  while (parents.length > 0) {
    const parent = parents.pop()!;
    parent.children = parent.children.map((child) => {
      const one = namedBy(child);
      const isReference = child.type === "textDirective";
      if (one && (isReference || keys.has(linkKey(one)))) {
        return shownAs(one, targets);
      }
      if ("children" in child) parents.push(child);
      return child;
    }) as never;
  }
}

/** What the short ids in the text lead to, as far as the account sees it. */
export const shortIdTitles = (
  named: readonly NamedObject[],
  targets: KnownTargets,
): TargetTitle[] =>
  named.flatMap((one) => {
    const target = targets.get(linkKey(one));
    if (!target?.access || !target.shortId) return [];
    const { shortId, title, href, status } = target;
    return [
      {
        kind: "short_id" as const,
        id: shortId,
        title,
        href,
        status: status?.name,
        statusColor: status?.color,
        statusMark: status?.mark,
      },
    ];
  });
