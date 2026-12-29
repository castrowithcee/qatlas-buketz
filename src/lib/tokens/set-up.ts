import { withActingAccount } from "@/lib/db";
import { humanAccount, UUID, type Denied } from ".";

/** A webhook or a rule that a token created or changed last. It goes on when the token ends. */
export type SetUpByToken = {
  kind: "webhook" | "automation";
  id: string;
  place: {
    id: string;
    kind: "project" | "base";
    name: string;
    workspaceId: string;
    /** It rests there and goes on once the place is restored. */
    inTrash: boolean;
  };
  active: boolean;
  /** Of a webhook, null for a rule. */
  url: string | null;
  /** Types as in src/lib/automations, null for a webhook. */
  trigger: string | null;
  action: string | null;
};

export type ListSetUpByTokenResult =
  { status: "ok"; items: SetUpByToken[] } | { status: "not_found" | Denied };

/**
 * What one of the signed-in account's tokens, also one that is over or revoked, has set up and what is still there, by
 * place. Only where the account still manages the place, without a word on whether there is more.
 */
export async function listSetUpByToken(
  headers: Headers,
  tokenId: string,
): Promise<ListSetUpByTokenResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  if (!UUID.test(tokenId)) return { status: "not_found" };
  return withActingAccount(who.actor, async (client) => {
    const token = await client.query(
      "SELECT 1 FROM api_token WHERE id = $1 AND user_id = $2",
      [tokenId, who.actor.accountId],
    );
    if (token.rowCount !== 1) return { status: "not_found" as const };
    const { rows } = await client.query<SetUpByToken>(
      `SELECT kind, id,
              json_build_object('id', place_id, 'kind', place_kind, 'name', place_name,
                                'workspaceId', workspace_id, 'inTrash', in_trash) AS place,
              is_active AS active, url, trigger_type AS trigger, action_type AS action
         FROM app.unattended_of_token($1)`,
      [tokenId],
    );
    return { status: "ok" as const, items: rows };
  });
}
