import { accountActor, type Actor } from "@/lib/auth/actor";
import { checkWorkspacePermission, type Session } from "@/lib/auth/access";
import { withActingAccount } from "@/lib/db";
import { hasBearerCredential, UUID } from "@/lib/tokens";
import type { AgentSummary } from "./index";
import { normalizeAgentDescription, normalizeAgentName } from "./text";

/**
 * Agents of a workspace. They belong to no person: each acts as a virtual account of its own (accountId), which gets
 * roles in places like that of a person (src/lib/places) but can never sign in. Somebody is responsible for it, and it
 * works on without them. Managing them is management of the members of the workspace, by a person in a session with a
 * confirmed second factor, never with a token. The functions of the database that write check all of that once more.
 */

export type ManagementRefusal =
  "unauthenticated" | "forbidden" | "totp_required" | "token_not_allowed";

/** Who manages the agents of the workspace. */
export async function agentManager(
  headers: Headers,
  workspaceId: string,
): Promise<
  | { ok: true; actor: Actor; session: Session }
  | { ok: false; reason: ManagementRefusal }
> {
  if (hasBearerCredential(headers)) {
    return { ok: false, reason: "token_not_allowed" };
  }
  if (!UUID.test(workspaceId)) return { ok: false, reason: "forbidden" };
  const check = await checkWorkspacePermission(
    headers,
    workspaceId,
    "members.manage",
  );
  return check.ok
    ? {
        ok: true,
        actor: accountActor(check.session.user.id),
        session: check.session,
      }
    : check;
}

export type WorkspaceAgent = AgentSummary & {
  /** What it acts as. Its roles in places are those of this account. */
  accountId: string;
  /** Null once they have left the workspace. */
  responsible: { id: string; name: string } | null;
  /** Its roles in the places that the actor sees, by name. */
  places: {
    id: string;
    kind: "project" | "teamspace" | "base";
    name: string;
    roleId: string;
    roleName: string | null;
  }[];
  /** In how many others it has one. */
  hiddenPlaces: number;
};

const PLACES_SQL = `SELECT pm.place_id AS id, pm.kind, COALESCE(p.name, t.name, b.name) AS name,
         pm.role_id AS "roleId", r.name AS "roleName"
    FROM place_member pm
    LEFT JOIN project p ON p.id = pm.place_id
    LEFT JOIN teamspace t ON t.id = pm.place_id
    LEFT JOIN base b ON b.id = pm.place_id
    LEFT JOIN role r ON r.id = pm.role_id
   WHERE pm.user_id = a.user_id`;

/** By name. Deleted ones are missing. */
export async function listWorkspaceAgents(
  headers: Headers,
  workspaceId: string,
): Promise<
  { status: "ok"; agents: WorkspaceAgent[] } | { status: ManagementRefusal }
> {
  const who = await agentManager(headers, workspaceId);
  if (!who.ok) return { status: who.reason };
  return withActingAccount(who.actor, async (client) => {
    const { rows } = await client.query<WorkspaceAgent>(
      `SELECT a.id, a.name, a.description, a.created_at AS "createdAt", a.user_id AS "accountId",
              (SELECT json_build_object('id', u.id, 'name', u.name)
                 FROM auth_user u WHERE u.id = a.responsible_id) AS responsible,
              (SELECT COALESCE(json_agg(x ORDER BY lower(x.name), x.id), '[]') FROM (${PLACES_SQL}) x) AS places,
              (SELECT count(*)::int FROM app.agent_places_in_reach(a.user_id, NULL) s
                WHERE s.place_id NOT IN (SELECT pm.place_id FROM place_member pm WHERE pm.user_id = a.user_id)
              ) AS "hiddenPlaces"
         FROM agent a
        WHERE a.workspace_id = $1 AND a.deleted_at IS NULL ORDER BY lower(a.name), a.id`,
      [workspaceId],
    );
    return { status: "ok" as const, agents: rows };
  });
}

type InputRefusal = "invalid_name" | "invalid_description";
type PersonRefusal =
  /** Not a person with an open account in the workspace. */
  "unknown_person";

export type WorkspaceAgentInput = {
  name: string;
  description?: string;
  /** A member of the workspace. */
  responsibleId: string;
};

function readInput(input: Partial<WorkspaceAgentInput>):
  | {
      name: string | null;
      description: string | null;
      responsible: string | null;
    }
  | { status: InputRefusal | PersonRefusal } {
  const name = input.name === undefined ? null : normalizeAgentName(input.name);
  if (name === null && input.name !== undefined) {
    return { status: "invalid_name" };
  }
  const description =
    input.description === undefined
      ? null
      : normalizeAgentDescription(input.description);
  if (description === null && input.description !== undefined) {
    return { status: "invalid_description" };
  }
  const responsible = input.responsibleId ?? null;
  if (responsible !== null && !UUID.test(responsible)) {
    return { status: "unknown_person" };
  }
  return { name, description, responsible };
}

export type CreateWorkspaceAgentResult =
  | { status: "created"; id: string }
  | {
      status:
        | ManagementRefusal
        | InputRefusal
        | PersonRefusal
        | "name_taken"
        | "limit_reached";
    };

/** Without a token and without a role anywhere. */
export async function createWorkspaceAgent(
  headers: Headers,
  workspaceId: string,
  input: WorkspaceAgentInput,
): Promise<CreateWorkspaceAgentResult> {
  const who = await agentManager(headers, workspaceId);
  if (!who.ok) return { status: who.reason };
  const read = readInput(input);
  if ("status" in read) return read;
  return withActingAccount(who.actor, async (client) => {
    const { rows } = await client.query<{ result: CreateWorkspaceAgentResult }>(
      "SELECT app.create_workspace_agent($1, $2, $3, $4) AS result",
      [workspaceId, read.name, read.description ?? "", read.responsible],
    );
    return rows[0]!.result;
  });
}

export type ChangeWorkspaceAgentResult = {
  status:
    | "changed"
    | ManagementRefusal
    | InputRefusal
    | PersonRefusal
    | "name_taken"
    | "not_found";
};

/** What is left out stays. A new name also stands in what the agent did before, but not in the audit log. */
export async function changeWorkspaceAgent(
  headers: Headers,
  workspaceId: string,
  agentId: string,
  input: Partial<WorkspaceAgentInput>,
): Promise<ChangeWorkspaceAgentResult> {
  const who = await agentManager(headers, workspaceId);
  if (!who.ok) return { status: who.reason };
  if (!UUID.test(agentId)) return { status: "not_found" };
  const read = readInput(input);
  if ("status" in read) return read;
  return withActingAccount(who.actor, async (client) => {
    const { rows } = await client.query<ChangeWorkspaceAgentResult>(
      `SELECT COALESCE((SELECT app.change_workspace_agent(a.id, $3, $4, $5)
                          FROM agent a WHERE a.id = $2 AND a.workspace_id = $1), 'not_found') AS status`,
      [workspaceId, agentId, read.name, read.description, read.responsible],
    );
    return rows[0]!;
  });
}

export type DeleteWorkspaceAgentResult = {
  status: "deleted" | "not_found" | ManagementRefusal;
};

/** Ends its tokens and roles and takes it out of the tasks. What it did goes on naming it. */
export async function deleteWorkspaceAgent(
  headers: Headers,
  workspaceId: string,
  agentId: string,
): Promise<DeleteWorkspaceAgentResult> {
  const who = await agentManager(headers, workspaceId);
  if (!who.ok) return { status: who.reason };
  if (!UUID.test(agentId)) return { status: "not_found" };
  return withActingAccount(who.actor, async (client) => {
    const { rows } = await client.query<DeleteWorkspaceAgentResult>(
      `SELECT COALESCE((SELECT app.delete_workspace_agent(a.id)
                          FROM agent a WHERE a.id = $2 AND a.workspace_id = $1), 'not_found') AS status`,
      [workspaceId, agentId],
    );
    return rows[0]!;
  });
}
