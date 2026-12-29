import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";

/** An agent of the workspace as an export holds it: without any token. */
export type ExportedAgent = {
  id: string;
  name: string;
  description: string;
  responsible: { id: string; name: string } | null;
  /** Its roles in the places that the actor sees, by kind. */
  places: {
    id: string;
    kind: "project" | "teamspace" | "base";
    role: string;
  }[];
  /** Of those, the projects that offer it for their tasks. */
  offeredProjects: string[];
};

/** By name. Those that the actor may know of, see app.exported_agents. */
export function listAgentsForExport(
  actor: Actor,
  workspaceId: string,
): Promise<ExportedAgent[]> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ agents: ExportedAgent[] }>(
      "SELECT app.exported_agents($1) AS agents",
      [workspaceId],
    );
    return rows[0]!.agents;
  });
}
