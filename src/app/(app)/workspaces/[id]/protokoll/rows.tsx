import Link from "next/link";
import { readable } from "@/app/(app)/admin/protokoll/rows";
import { actorLabel } from "@/lib/tasks/actor-label";
import type { AuditContent, AuditLine, AuditPlace } from "@/lib/audit";
import { placeHomePath, TRASH_PATH } from "@/lib/auth/routes";
import { auditAction, auditKind } from "@/app/_ui/audit-labels";
import type { LogDetail, LogRow } from "@/app/_ui/log/log";

/** What an open line shows of one content. Nothing in it that the reader may not know. */
export type ContentView = {
  name: string;
  notes: string[];
  change?: { before: string; after: string };
};

export type AuditRow = LogRow & {
  /** Of a line with one content; null: they are loaded when it opens. */
  contents: ContentView[] | null;
  /** The trash with what this line deleted; only of a line that deleted something. */
  trash?: string;
};

export const NO_PERMISSION = "Keine Berechtigung";

function placeName(place: AuditPlace): string {
  if (place.state === "hidden") return NO_PERMISSION;
  return place.name ?? "Gelöschter Ort";
}

function change(content: AuditContent): ContentView["change"] {
  const { before, after } = content;
  if (!before && !after) return undefined;
  const words = auditKind(content.kind).value ?? readable;
  return {
    before: before ? words(before) : "Nichts",
    after: after ? words(after) : "Nichts",
  };
}

/** The facts about a content besides its name. line: the place that the line names already. */
function notes(content: AuditContent, line: AuditPlace | null): string[] {
  const { version, contents, places, gone } = content;
  return [
    version === null ? "" : `Version ${version}`,
    contents ? `mit ${contents} ${contents === 1 ? "Inhalt" : "Inhalten"}` : "",
    places.some(({ id }) => id !== line?.id)
      ? places.map(placeName).join(", ")
      : "",
    gone ? "Endgültig gelöscht" : "",
  ].filter(Boolean);
}

export function contentView(
  content: AuditContent,
  line: AuditPlace | null = null,
): ContentView {
  const kind = auditKind(content.kind).name;
  if (content.hidden) return { name: NO_PERMISSION, notes: [kind] };
  return {
    name: content.title ?? "Ohne Namen",
    notes: [kind, ...notes(content, line)],
    change: change(content),
  };
}

/** What happened, after the name of who did it. */
function sentence({ action, count, kinds, content }: AuditLine): string {
  const [first] = kinds;
  const final = action === "deleted" && kinds.every((kind) => kind.final);
  const verb = `${final ? "endgültig " : ""}${auditAction(action).verb}`;
  if (count !== 1) {
    const one = kinds.every(({ kind }) => kind === first?.kind);
    const many = one && first ? auditKind(first.kind).many : "Inhalte";
    return `hat ${count} ${many} ${verb}`;
  }
  const kind = auditKind(first?.kind ?? "");
  if (!content?.title) return `hat ${kind.a} ${verb}`;
  const of =
    content.version === null
      ? kind.the
      : `die Version ${content.version} der Datei`;
  return `hat ${of} „${content.title}“ ${verb}`;
}

function actor({ actor }: AuditLine): Pick<LogRow, "who" | "avatar"> {
  const { type, account, token } = actor;
  if (type === "system") {
    return { who: "Buketz", avatar: { kind: "system", name: "Buketz" } };
  }
  const who = actorLabel({
    type: type === "token" ? "agent" : "account",
    tokenName: token?.name ?? null,
    account,
    byRule: type === "automation",
    withoutAccount: type === "public",
  });
  return {
    who,
    avatar: {
      kind: type === "token" ? "agent" : "person",
      name: account?.name ?? who,
      id: account?.id,
    },
  };
}

function channel({ actor, channel }: AuditLine): string | null {
  const { type, account, token } = actor;
  if (type === "system") return null;
  const way = channel === "api" ? "API" : "App";
  if (type === "public") return `${way}, ohne Konto`;
  if (type === "automation") {
    return `${way}, durch eine Regel für ${account?.name}`;
  }
  return token
    ? `${way}, mit dem Token „${token.name}“ von ${account?.name}`
    : `${way}, angemeldet als ${account?.name}`;
}

const REASONS = {
  trash_expired: "Die Frist im Papierkorb ist abgelaufen",
  unused: "Nichts hat es mehr verwendet",
};

function details(line: AuditLine, workspaceId: string): LogDetail[] {
  const { place, reason, content } = line;
  const way = channel(line);
  const view = content && contentView(content, place);
  return [
    ...(way ? [{ label: "Kanal", value: way }] : []),
    ...(reason ? [{ label: "Grund", value: REASONS[reason] }] : []),
    ...(place
      ? [
          {
            label: "Ort",
            value:
              place.state === "available" ? (
                <Link
                  className="underline"
                  href={placeHomePath(workspaceId, place)}
                >
                  {place.name}
                </Link>
              ) : (
                `${placeName(place)}${place.state === "trashed" ? " (im Papierkorb)" : ""}`
              ),
          },
        ]
      : []),
    ...(view?.change ? [{ label: "Änderung", ...view.change }] : []),
  ];
}

/** The trash, filtered to where and by whom the line deleted. */
function trashOf({ place, actor }: AuditLine, workspaceId: string): string {
  const query = new URLSearchParams({ workspace: workspaceId });
  if (place?.state === "available") query.set("ort", place.id);
  if (actor.account) query.set("person", actor.account.id);
  return `${TRASH_PATH}?${query}`;
}

export function toLogRow(line: AuditLine, workspaceId: string): AuditRow {
  // What may be restored is only known when the line opens.
  const restorable =
    line.action === "deleted" && line.kinds.some((kind) => !kind.final);
  return {
    id: line.id,
    at: line.startedAt,
    until: line.endedAt,
    ...actor(line),
    what: sentence(line),
    cells: [
      line.place ? placeName(line.place) : "",
      line.actor.type === "system"
        ? ""
        : line.channel === "api"
          ? "API"
          : "App",
    ],
    details: details(line, workspaceId),
    contents:
      line.content && (!restorable || line.content.hidden)
        ? [contentView(line.content, line.place)]
        : null,
    ...(restorable && { trash: trashOf(line, workspaceId) }),
  };
}
