import type { Actor } from "@/lib/auth/actor";
import {
  baseEntryPath,
  boardPath,
  pagePath,
  projectPath,
  taskPath,
  teamspacePath,
} from "@/lib/auth/routes";
import { getLinkOverview, type LinkEntry } from "@/lib/links";
import type { LinkKind } from "@/lib/links/address";
import { FollowBoards } from "./boards/follow-boards";
import { LinkList, type LinkItem } from "./link-list";
import { showsBoards } from "./link-targets";
import { placeLabel } from "./place-names";
import { statusMark } from "./status";

function hrefOf(workspaceId: string, entry: LinkEntry): string | null {
  if (entry.kind === "project") return projectPath(workspaceId, entry.id);
  if (entry.kind === "teamspace") return teamspacePath(workspaceId, entry.id);
  if (entry.kind === "board") {
    return entry.place && boardPath(workspaceId, entry.place, entry.id);
  }
  if (entry.kind === "page") {
    return entry.place && pagePath(workspaceId, entry.place, entry.id);
  }
  if (entry.kind === "base_entry") {
    const { table } = entry;
    return (
      table && baseEntryPath(workspaceId, table.baseId, table.id, entry.id)
    );
  }
  return entry.projectId && taskPath(workspaceId, entry.projectId, entry.id);
}

/** Those whose text is a description, which has an anchor of its own. */
const DESCRIBED: LinkKind[] = ["task", "base_entry"];

/** Where the text that names one of the two stands, as far as it is known. */
function namedHref(own: LinkKind, entry: LinkEntry, href: string | null) {
  const { named } = entry;
  if (!named) return null;
  const anchor = named.heading ? `#${named.heading}` : "";
  if (named.in === "own") {
    return DESCRIBED.includes(own) ? "#beschreibung" : anchor || null;
  }
  if (!href) return null;
  return `${href}${DESCRIBED.includes(entry.kind) ? "#beschreibung" : anchor}`;
}

/**
 * The links of a page, task or project. Nothing for who may only read where there is nothing to
 * read.
 */
export async function LinkSection({
  actor,
  workspaceId,
  kind,
  id,
  title,
  only,
  addKinds = [],
  quiet = false,
}: {
  actor: Actor;
  workspaceId: string;
  kind: LinkKind;
  id: string;
  title: string;
  only?: readonly LinkKind[];
  /** What can be linked by hand, offered to who may edit the object. */
  addKinds?: ("page" | "task" | "board")[];
  /** Nothing until there is a link or the menu asks for one, see LinkList. */
  quiet?: boolean;
}) {
  const overview = await getLinkOverview(actor, kind, id, only);
  if (!overview) return null;
  const { entries, hidden, more, editable, statuses } = overview;
  const add = editable ? addKinds : [];
  if (entries.length === 0 && hidden === 0 && add.length === 0) return null;
  const items: LinkItem[] = entries.map((entry) => {
    const href = hrefOf(workspaceId, entry);
    const { status } = entry;
    return {
      kind: entry.kind,
      id: entry.id,
      title: entry.title || "Ohne Namen",
      shortId: entry.shortId,
      symbol: entry.symbol,
      href,
      manual: entry.manual,
      named: entry.named && { href: namedHref(kind, entry, href) },
      board:
        entry.picture && entry.place
          ? {
              picture: entry.picture,
              place: placeLabel(entry.place.kind, entry.place.name),
            }
          : null,
      status: status && {
        name: status.name,
        category: status.category,
        mark: statusMark(statuses, status.id, status.category),
        color: status.color,
      },
    };
  });
  return (
    <>
      <LinkList
        from={{ kind, id }}
        title={title}
        items={items}
        hidden={hidden}
        more={more}
        addKinds={add}
        quiet={quiet}
      />
      {showsBoards(kind) && (
        <FollowBoards
          workspaceId={workspaceId}
          boards={items
            .filter(({ board }) => board)
            .map((item) => item.id)
            .join(" ")}
        />
      )}
    </>
  );
}
