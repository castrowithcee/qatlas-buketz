import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
  type TeamPlaceKind,
} from "@/lib/permissions";

/**
 * The audit log of a workspace: who deleted, moved, shared and so on what, where, when and whether in the app or through the
 * API. The triggers of the database write it, nobody changes it. Statements of the same actor make one line as long as
 * less than ten minutes pass between them, see app.write_audit.
 *
 * Reading needs audit.view and a confirmed TOTP. The names of a content and its place come only to whoever sees the
 * place, the title of what is deleted for good only to owners, and nothing of a place that is personal by now to anybody.
 * The database leaves out the rest, see app.read_audit_lines: search and filter find nothing that is left out.
 */

export const AUDIT_ACTIONS = [
  "deleted",
  "restored",
  "moved",
  "exported",
  "shared",
  "members",
  "roles",
  "groups",
  "access",
  "tokens",
  "settings",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_KINDS = [
  "task",
  "comment",
  "page",
  "board",
  "file",
  "file_version",
  "folder",
  "base_table",
  "base_field",
  "base_entry",
  "entry_comment",
  "app",
  "project",
  "teamspace",
  "base",
  /** An open one. Nothing tells of a private one. */
  "chat_channel",
  /** Itself and its settings, and an export of all of it that held no place. */
  "workspace",
  "audit_retention",
  "audit_alert",
  "member",
  /** An agent of the workspace: itself, its name, who is responsible for it and its instructions. */
  "agent",
  "invitation",
  "role",
  "group",
  "token",
  "webhook",
  /** A rule. */
  "automation",
  "task_status",
  "task_type",
  /** The lists that these are in. Which of them a project uses is told as a setting of the project. */
  "status_list",
  "type_list",
  "label",
  "page_type",
  "project_status",
  "synonym",
  /** A custom field with its options, also how a project uses it. */
  "field",
  /** Of a page or a board, for everybody in the workspace. */
  "template",
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

export const AUDIT_CHANNELS = ["app", "api"] as const;
export type AuditChannel = (typeof AUDIT_CHANNELS)[number];

export const AUDIT_SEARCH_MAX_LENGTH = 200;

/** Deleted ones are still named, "Gelöschtes Konto" and "Gelöschtes Token". */
type Named = {
  id: string;
  name: string;
  deleted: boolean;
  /** An account of an agent of the workspace, which is no person. */
  workspaceAgent?: true;
};

export type AuditActor = {
  /** public: somebody without an account through a public app. system: Qatlas One itself. */
  type: "person" | "token" | "automation" | "public" | "system";
  /** For whom a token or a rule acted. Null without an account. */
  account: Named | null;
  token: Named | null;
  /** A rule has no name. Its id is null when it is deleted or in a place that the reader does not see. */
  automation: { id: string | null } | null;
};

export type AuditPlace =
  | {
      state: "available" | "trashed";
      id: string;
      kind: TeamPlaceKind;
      name: string;
    }
  /** Deleted for good. Only told to owners. */
  | { state: "gone"; id: string; kind: null; name: null }
  /** The reader may not see it. */
  | { state: "hidden"; id: null; kind: null; name: null };

/** Whom a change of members, groups or access concerns, and whose a token is. */
export type AuditSubject =
  /** Deleted ones are still named, "Gelöschtes Konto". */
  | {
      type: "account";
      id: string;
      name: string;
      deleted: boolean;
      workspaceAgent?: true;
    }
  /** With the name of then. */
  | { type: "group"; id: string; name: string; deleted: boolean }
  /** An address without an account yet. The name is null unless the reader may see invitations. */
  | { type: "invitation"; id: null; name: string | null; deleted: false };

export type AuditContent = {
  kind: AuditKind;
  /** It cannot be restored. */
  final: boolean;
  /** ISO 8601 in UTC, like every time here. */
  at: string;
  /** The reader may not know what it is: everything below but the places is null. */
  hidden: boolean;
  /** Deleted for good by now, which only owners are told. */
  gone: boolean;
  id: string | null;
  /** Of what the title is: the task or entry of a comment, otherwise the content itself. */
  titleId: string | null;
  /** As it was then, of a token its present one, of a webhook the host. Null as well for an entry without a name and a rule. */
  title: string | null;
  /** Of a version of a file. */
  version: number | null;
  /** How much was in a place or table, or in an export. */
  contents: number | null;
  /**
   * What changed, as far as the kind tells it: of moved within a place {parent} or {folder}, of
   * shared the state of what is public, of members, roles, groups and access the state of the
   * membership, role, group or access, null where there is none. Permissions of a role are keys of
   * the catalogue. Of tokens the scope in this workspace {readOnly, places}, places null for all of
   * it, with {levels} by area where one is below manage and {withheld}, the further rights it lacks, {expiresAt} where
   * it has an end, {assistant} for the connection of one, by its client id, and {cause} after an end by a new password
   * or the lock of the account, for a connection also because it was unused or its access reused. One side is null when
   * the token came to this workspace or went from it, made and revoked or by a change of its scope.
   * Nothing tells whether a token reaches more, another workspace or a personal area.
   *
   * Of settings only what changed, before empty when none of it had a value to tell, and of a
   * webhook or rule all of it where the other side is null: workspace {name, trashDays, historyDays, chatDays
   * (null: unlimited), chatDaysFrom (from when on a shorter one counts), publicShares, publicApps, boardGuests, calendarTitles, blockedAssistants, builtInTemplatesOff (ids of files), botProtection,
   * symbolIcon,
   * symbolColor}, places {name, archived, code, hidesShortIds, historyAccess,
   * sharing, protection, timeZone}, app {botProtection, alwaysAtSignIn}, webhook {host, events,
   * allTables, paused}, automation {trigger, action, paused}. Only in after, as set, changed or removed instead of a value:
   * turnstileKeys, symbolImage, instructions, address, secret, tables, triggerDetails, actionDetails, account.
   * cause is why Qatlas One halted a webhook or rule, one of its pause reasons.
   */
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  /** Those that the reader sees. Empty also for what concerns the workspace itself. */
  places: Exclude<AuditPlace, { state: "hidden" }>[];
  /** Null where the change concerns nobody, and as hidden as the title. */
  subject: AuditSubject | null;
  /**
   * Of moved, otherwise null: the places that it left and came to, empty for none. One hidden entry
   * where there is one that the reader may not see.
   */
  from: AuditPlace[] | null;
  to: AuditPlace[] | null;
};

/** What an owner knows of an alert, see src/lib/audit/alerts.ts. */
export type AuditCheck = {
  id: string;
  /** Of all its lines. */
  contents: number;
  /** Null, like checkedBy, as long as no owner has looked into it. */
  checkedAt: string | null;
  checkedBy: Named | null;
};

export type AuditLine = {
  id: string;
  action: AuditAction;
  actor: AuditActor;
  channel: AuditChannel;
  /** Why Qatlas One did it, otherwise null. Why it halted a webhook or rule is in the content, as cause. */
  reason: "trash_expired" | "unused" | null;
  /** Null for what concerns the workspace itself. A content can be in further projects. */
  place: AuditPlace | null;
  startedAt: string;
  endedAt: string;
  /** Of all contents, those that the reader does not see included. */
  count: number;
  kinds: { kind: AuditKind; final: boolean; count: number }[];
  /** The content of a line that has only one. */
  content: AuditContent | null;
  /**
   * Whether it is part of much in a short time. Null when it is not. Only there for an owner and their tokens:
   * nobody else learns of it, not even that there could be one.
   */
  alert?: AuditCheck | null;
};

/** Within one of them any value matches, accounts and tokens count as one. */
export type AuditFilter = {
  actions?: AuditAction[];
  /** What was done in person, by a token of the account or by a rule for it. */
  accountIds?: string[];
  /** Each stands for its agent, with all tokens of that. */
  tokenIds?: string[];
  placeIds?: string[];
  channels?: AuditChannel[];
  /** ISO 8601, lines with something in between. to does not belong to it. */
  from?: string;
  to?: string;
  /** In the title of a content or the name of a place, a person or a token. */
  search?: string;
};

export type AuditLineCursor = { at: string; id: string };
export type AuditContentCursor = { entry: string; item: string };

type Page<T, Cursor> = { status: "ok"; items: T[]; next: Cursor | null };
type Denied = { status: AdministrationDenied };

export function read<T>(
  actor: Actor,
  workspaceId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T | Denied> {
  return withActingAccount<T | Denied>(actor, async (client) => {
    const denied = await clientWorkspaceAdministrationDenied(
      client,
      actor,
      workspaceId,
      "audit.view",
    );
    return denied ? { status: denied } : fn(client);
  });
}

/** The same for what only an owner in person may do, never a token. */
export function asOwner<T>(
  actor: Actor,
  workspaceId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T | Denied> {
  return withActingAccount<T | Denied>(actor, async (client) => {
    const denied =
      (await clientWorkspaceAdministrationDenied(
        client,
        actor,
        workspaceId,
        "places.manage",
      )) ?? (actor.tokenId === undefined ? null : "forbidden");
    return denied ? { status: denied } : fn(client);
  });
}

/** With their alerts, if the actor may know of them. */
async function withAlerts(
  client: PoolClient,
  workspaceId: string,
  lines: AuditLine[],
): Promise<AuditLine[]> {
  if (lines.length === 0) return lines;
  const { rows } = await client.query<{
    alerts: Record<string, AuditCheck> | null;
  }>("SELECT app.read_audit_line_alerts($1, $2) AS alerts", [
    workspaceId,
    lines.map(({ id }) => id),
  ]);
  const { alerts } = rows[0]!;
  return alerts
    ? lines.map((line) => ({ ...line, alert: alerts[line.id] ?? null }))
    : lines;
}

/** One extra row tells whether another page follows. */
function pageOf<T, Cursor>(
  rows: { cursor: Cursor; item: T }[],
  limit: number,
): Page<T, Cursor> {
  const page = rows.slice(0, limit);
  return {
    status: "ok",
    items: page.map(({ item }) => item),
    next: rows.length > limit ? page.at(-1)!.cursor : null,
  };
}

/** The one that began last first. A line stays where it is however long it goes on. */
export function listAuditLines(
  actor: Actor,
  workspaceId: string,
  {
    limit,
    after,
    ...filter
  }: AuditFilter & { limit: number; after: AuditLineCursor | null },
): Promise<Page<AuditLine, AuditLineCursor> | Denied> {
  return read(actor, workspaceId, async (client) => {
    const { rows } = await client.query<{
      lines: { cursor: AuditLineCursor; item: AuditLine }[];
    }>(
      `SELECT app.read_audit_lines($1, $2, $3, $4, $5, $6, $7, $8, $9,
                'epoch'::timestamptz + $10::bigint * interval '1 microsecond', $11, $12) AS lines`,
      [
        workspaceId,
        filter.actions ?? null,
        filter.accountIds ?? null,
        filter.tokenIds ?? null,
        filter.placeIds ?? null,
        filter.channels ?? null,
        filter.from ?? null,
        filter.to ?? null,
        filter.search ?? null,
        after?.at ?? null,
        after?.id ?? null,
        limit + 1,
      ],
    );
    const page = pageOf(rows[0]!.lines, limit);
    return {
      ...page,
      items: await withAlerts(client, workspaceId, page.items),
    };
  });
}

/**
 * The contents of a line in the order in which it happened. search: only those with it in a title that the reader sees.
 * not_found also for a line that is not in the log of the workspace.
 */
export function listAuditContents(
  actor: Actor,
  workspaceId: string,
  lineId: string,
  input: { search?: string; limit: number; after: AuditContentCursor | null },
): Promise<Page<AuditContent, AuditContentCursor> | Denied> {
  return read(actor, workspaceId, async (client) => {
    const { rows } = await client.query<{
      contents: { cursor: AuditContentCursor; item: AuditContent }[] | null;
    }>("SELECT app.read_audit_contents($1, $2, $3, $4, $5, $6) AS contents", [
      workspaceId,
      lineId,
      input.search ?? null,
      input.after?.entry ?? null,
      input.after?.item ?? null,
      input.limit + 1,
    ]);
    const { contents } = rows[0]!;
    return contents === null
      ? { status: "not_found" as const }
      : pageOf(contents, input.limit);
  });
}

/** not_found also for a line that is not in the log of the workspace. */
export function getAuditLine(
  actor: Actor,
  workspaceId: string,
  lineId: string,
): Promise<
  { status: "ok"; line: AuditLine } | { status: "not_found" } | Denied
> {
  return read(actor, workspaceId, async (client) => {
    const { rows } = await client.query<{ line: AuditLine | null }>(
      "SELECT app.read_audit_line($1, $2) AS line",
      [workspaceId, lineId],
    );
    const { line } = rows[0]!;
    if (!line) return { status: "not_found" as const };
    const [found] = await withAlerts(client, workspaceId, [line]);
    return { status: "ok" as const, line: found! };
  });
}

export type AuditFilterChoices = {
  accounts: { id: string; name: string; workspaceAgent?: true }[];
  /** One token for each agent. account: the name of for whom it acts. */
  tokens: {
    id: string;
    name: string;
    account: string;
    /** It is that of an agent of the workspace. */
    workspaceAgent?: true;
  }[];
  /** Only those that the reader sees. */
  places: { id: string; kind: TeamPlaceKind; name: string }[];
};

/** Who is in the log, and the places of the workspace that the reader sees. */
export function getAuditFilterChoices(
  actor: Actor,
  workspaceId: string,
): Promise<({ status: "ok" } & AuditFilterChoices) | Denied> {
  return read(actor, workspaceId, async (client) => {
    const { rows } = await client.query<{ choices: AuditFilterChoices }>(
      "SELECT app.read_audit_filters($1) AS choices",
      [workspaceId],
    );
    return { status: "ok" as const, ...rows[0]!.choices };
  });
}
