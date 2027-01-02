import Link from "next/link";
import { actorLabel } from "@/lib/tasks/actor-label";
import type {
  AuditCheck,
  AuditContent,
  AuditLine,
  AuditPlace,
} from "@/lib/audit";
import { placeHomePath, TRASH_PATH } from "@/lib/auth/routes";
import { auditAction, auditKind } from "@/app/_ui/audit-labels";
import type { LogDetail, LogRow } from "@/app/_ui/log/log";
import { withCheck } from "./alert-row";
import { changeOf, exportNotes, NO_PERMISSION, placeName } from "./change";
import { CHANGED, isAboutPeople, peopleSentence, subjectName } from "./people";
import { isAboutSettings, settingsSentence } from "./settings";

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
  /** Only for an owner, of a line that is part of much in a short time. */
  alert?: AuditCheck;
  /** The token of the alert can be muted by the reader. */
  mutable?: boolean;
};

/** The facts about a content besides its name. line: the place that the line names already. */
function notes(content: AuditContent, line: AuditPlace | null): string[] {
  const { version, contents, places, gone } = content;
  return [
    version === null ? "" : `Version ${version}`,
    contents ? `mit ${contents} ${contents === 1 ? "Inhalt" : "Inhalten"}` : "",
    // Of what moved, the change names them.
    !content.from && places.some(({ id }) => id !== line?.id)
      ? places.map(placeName).join(", ")
      : "",
    gone ? "Endgültig gelöscht" : "",
  ].filter(Boolean);
}

export function contentView(
  content: AuditContent,
  action: string,
  timeZone: string,
  line: AuditPlace | null = null,
): ContentView {
  const kind = auditKind(content.kind).name;
  if (content.hidden) return { name: NO_PERMISSION, notes: [kind] };
  return {
    name:
      content.title ??
      subjectName(content.subject) ??
      (action === "settings" ? kind : "Ohne Namen"),
    notes: [
      kind,
      ...(content.title && content.subject
        ? [`für ${subjectName(content.subject)}`]
        : []),
      ...notes(content, line),
      ...(action === "exported" ? exportNotes(content) : []),
    ],
    change: changeOf(content, action, timeZone),
  };
}

/** A share begins, changes or ends, and with several contents each may do another of them. */
function sharing(count: number, content: AuditContent | null): string {
  if (count !== 1) {
    return `hat den öffentlichen Zugang zu ${count} Inhalten geändert`;
  }
  const what = content?.title ? `„${content.title}“` : "einem Inhalt";
  if (!content || content.hidden || (content.before && content.after)) {
    return `hat den öffentlichen Zugang zu ${what} geändert`;
  }
  return content.after
    ? `hat ${content.title ? what : "einen Inhalt"} öffentlich freigegeben`
    : `hat den öffentlichen Zugang zu ${what} beendet`;
}

/** What happened, after the name of who did it. */
function sentence(line: AuditLine): string {
  const { action, count, kinds, content } = line;
  const [first] = kinds;
  const final = action === "deleted" && kinds.every((kind) => kind.final);
  if (action === "shared") return sharing(count, content);
  if (action === "settings" && count !== 1) {
    return `hat ${count} Einstellungen geändert`;
  }
  if (isAboutPeople(action)) {
    return count === 1 && content && !content.hidden
      ? peopleSentence(line, content)
      : `hat ${count} ${count === 1 ? "Änderung" : "Änderungen"} an ${CHANGED[action]} vorgenommen`;
  }
  if (
    count === 1 &&
    content &&
    !content.hidden &&
    isAboutSettings(action, content.kind)
  ) {
    return settingsSentence(content);
  }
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

export function actorOf({
  actor,
}: Pick<AuditLine, "actor">): Pick<LogRow, "who" | "avatar"> {
  const { type, account, token } = actor;
  if (type === "system") {
    return {
      who: "Qatlas One",
      avatar: { kind: "system", name: "Qatlas One" },
    };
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
    ? `${way}, über den Agent „${token.name}“ ${account?.workspaceAgent ? "des Workspace" : `von ${account?.name}`}`
    : `${way}, angemeldet als ${account?.name}`;
}

const REASONS = {
  trash_expired: "Die Frist im Papierkorb ist abgelaufen",
  unused: "Nichts hat es mehr verwendet",
};

function details(
  line: AuditLine,
  workspaceId: string,
  timeZone: string,
): LogDetail[] {
  const { place, reason, content } = line;
  const way = channel(line);
  const view = content && contentView(content, line.action, timeZone, place);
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
                  prefetch={false}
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

export function toLogRow(
  line: AuditLine,
  workspaceId: string,
  timeZone: string,
): AuditRow {
  // What may be restored is only known when the line opens.
  const restorable =
    line.action === "deleted" &&
    // A deleted workspace is in no trash.
    line.kinds.some(({ kind, final }) => !final && kind !== "workspace");
  const row: AuditRow = {
    id: line.id,
    at: line.startedAt,
    until: line.endedAt,
    ...actorOf(line),
    what: sentence(line),
    cells: [
      line.place ? placeName(line.place) : "",
      line.actor.type === "system"
        ? ""
        : line.channel === "api"
          ? "API"
          : "App",
    ],
    details: details(line, workspaceId, timeZone),
    contents:
      line.content && (!restorable || line.content.hidden)
        ? [
            {
              ...contentView(line.content, line.action, timeZone, line.place),
              // It stands among the details.
              change: undefined,
            },
          ]
        : null,
    ...(restorable && { trash: trashOf(line, workspaceId) }),
  };
  return line.alert ? withCheck(row, line.alert, timeZone) : row;
}
