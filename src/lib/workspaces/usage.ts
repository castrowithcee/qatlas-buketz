import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
  type TeamPlaceKind,
} from "@/lib/permissions";

/**
 * What a workspace holds, how much it stores and whether it is used, as the worker has calculated it. Needs usage.view
 * and a confirmed TOTP. Every number about people is rounded and null when fewer than three of them are behind it,
 * which looks the same as none at all.
 */
export type WorkspaceUsage = {
  /** ISO 8601 in UTC, like every time here. Of counts and storage, which are renewed every hour. */
  calculatedAt: string;
  /** Exact, of the team alone and without the trash. */
  counts: {
    members: number;
    guests: number;
    projects: number;
    archivedProjects: number;
    /** In teamspaces. */
    pages: number;
  };
  storage: {
    /** The sum of the parts below. */
    totalBytes: number;
    /** Those that hold something and that the actor sees, the largest first. */
    places: { id: string; kind: TeamPlaceKind; name: string; bytes: number }[];
    /** All other places of the team together. */
    hiddenPlacesBytes: number;
    /** Deleted files and places of the team. */
    trashBytes: number;
    /** Of the team, but of no place and not of the chat. */
    otherBytes: number;
    /** All files of the chat. */
    chatBytes: number;
    /** Personal areas with what is in them and their trash, in steps of 100 MB, as old as activity. */
    personalBytes: number | null;
    /** The most that the workspace may store, as it is now. Null without a limit. */
    limitBytes: number | null;
  };
  /** Of the team alone, renewed every week. */
  activity: {
    calculatedAt: string;
    /** The first and the last day in UTC that count. */
    from: string;
    to: string;
    /** This one and the next two in steps of five. */
    activeMembers: number | null;
    completedTasks: number | null;
    editedPages: number | null;
    /** Percent of the changes, in steps of ten. */
    agentShare: number | null;
    /** Accesses of agents that are valid when it is calculated, in steps of five. */
    agents: number | null;
  };
};

export type GetWorkspaceUsageResult =
  /** usage is null until the worker has calculated a new workspace for the first time. */
  | { status: "ok"; workspaceName: string; usage: WorkspaceUsage | null }
  | { status: AdministrationDenied };

export function getWorkspaceUsage(
  actor: Actor,
  workspaceId: string,
): Promise<GetWorkspaceUsageResult> {
  return withActingAccount(actor, async (client) => {
    const denied = await clientWorkspaceAdministrationDenied(
      client,
      actor,
      workspaceId,
      "usage.view",
    );
    if (denied) return { status: denied };
    // The names come through the policies, in one statement with the places that the function lets through.
    const { rows } = await client.query<{
      workspaceName: string;
      usage: WorkspaceUsage | null;
      places: WorkspaceUsage["storage"]["places"];
    }>(
      `WITH u AS MATERIALIZED (SELECT app.read_workspace_usage($1) AS usage)
       SELECT w.name AS "workspaceName", u.usage, COALESCE((
                SELECT json_agg(json_build_object('id', p.id, 'kind', pl.kind, 'name', n.name, 'bytes', p.bytes)
                                ORDER BY p.bytes DESC, lower(n.name), p.id)
                  FROM jsonb_to_recordset(u.usage #> '{storage,places}') AS p (id uuid, bytes bigint)
                  JOIN place pl ON pl.id = p.id
                 CROSS JOIN LATERAL (
                   SELECT name FROM project WHERE id = pl.id
                   UNION ALL SELECT name FROM teamspace WHERE id = pl.id
                   UNION ALL SELECT name FROM base WHERE id = pl.id) n), '[]') AS places
         FROM u JOIN workspace w ON w.id = $1`,
      [workspaceId],
    );
    const { workspaceName, usage, places } = rows[0]!;
    return {
      status: "ok" as const,
      workspaceName,
      usage: usage && { ...usage, storage: { ...usage.storage, places } },
    };
  });
}
