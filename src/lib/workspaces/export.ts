import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";

/** What an export says about itself: whose state of which workspace, and what is missing. */
export type WorkspaceExportHead = {
  /** The time of the transaction. */
  asOf: Date;
  /** instructions: what agents are told, empty without a text. */
  workspace: { id: string; name: string; instructions: string };
  exportedBy: { id: string; name: string };
  /** Those of the team that the actor does not see. */
  notIncluded: {
    projects: number;
    teamspaces: number;
    bases: number;
    /** Null for a token, whatever its level for the chat. */
    chatChannels: number | null;
    /** Always, whether there are any or not. */
    directMessages: true;
  };
};

/** Null when the workspace does not exist for the actor. */
export function getWorkspaceExportHead(
  actor: Actor,
  workspaceId: string,
): Promise<WorkspaceExportHead | null> {
  return withActingAccount(actor, async (client) => {
    // An instance admin reads every workspace row, hence the membership.
    const { rows } = await client.query<WorkspaceExportHead>(
      `SELECT now() AS "asOf",
              json_build_object('id', w.id, 'name', w.name, 'instructions',
                COALESCE((SELECT i.text FROM instructions i WHERE i.id = w.id), '')) AS workspace,
              json_build_object('id', u.id, 'name', u.name) AS "exportedBy",
              json_build_object('projects', l.projects, 'teamspaces', l.teamspaces,
                                'bases', l.bases, 'chatChannels', app.chat_channels_left_out(w.id),
                                'directMessages', true) AS "notIncluded"
         FROM workspace w
         JOIN auth_user u ON u.id = app.acting_account()
        CROSS JOIN app.places_left_out(w.id) l
        WHERE w.id = $1 AND app.is_workspace_member(w.id)`,
      [workspaceId],
    );
    return rows[0] ?? null;
  });
}
