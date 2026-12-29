import { withActingAccount } from "@/lib/db";
import { agentManager, type ManagementRefusal } from "./workspace";

/** An agent of a member. Nothing but its name and whose it is: the rest is the member's alone. */
export type MemberAgent = {
  id: string;
  name: string;
  account: { id: string; name: string };
};

/**
 * The agents of members that can reach something in the workspace with one of their tokens, by person and name. For
 * whoever manages the agents of the workspace.
 */
export async function listMemberAgents(
  headers: Headers,
  workspaceId: string,
): Promise<
  { status: "ok"; agents: MemberAgent[] } | { status: ManagementRefusal }
> {
  const who = await agentManager(headers, workspaceId);
  if (!who.ok) return { status: who.reason };
  return withActingAccount(who.actor, async (client) => {
    const { rows } = await client.query<MemberAgent>(
      `SELECT agent_id AS id, name, json_build_object('id', account_id, 'name', account_name) AS account
         FROM app.member_agents($1) ORDER BY lower(account_name), account_id, lower(name), agent_id`,
      [workspaceId],
    );
    return { status: "ok" as const, agents: rows };
  });
}
