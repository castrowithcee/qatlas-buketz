import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  deniedFor,
  historyActor,
  type BaseHistoryActor,
  type Denied,
} from "./history-shared";

/** What the page of the history of a base needs beside its lines, with the same right. */

type Choice = { id: string; name: string };

export type BaseHistoryChoices = {
  /** Who did something in person. Only those whose lines are in the history, as with the agents. */
  people: Choice[];
  /** By the id of one of their tokens, which stands for all of them in the filter. */
  agents: Choice[];
  /** How long the history is kept. Null without end, undefined for who may not know. */
  days: number | null | undefined;
};

export function getBaseHistoryChoices(
  actor: Actor,
  baseId: string,
): Promise<({ status: "ok" } & BaseHistoryChoices) | Denied> {
  return withActingAccount<({ status: "ok" } & BaseHistoryChoices) | Denied>(
    actor,
    async (client) => {
      const denied = await deniedFor(client, baseId);
      if (denied) return denied;
      // Rules act for an account and have no choice of their own, a deleted token cannot be chosen.
      const { rows } = await client.query<{ actor: BaseHistoryActor }>(
        `SELECT ${historyActor("l")} AS actor
           FROM (SELECT DISTINCT ON (x.created_by, x.created_by_token, x.token_name IS NULL) x.*
                   FROM base_history_line x
                  WHERE x.base_id = $1 AND x.automation_id IS NULL
                    AND (x.token_name IS NULL OR x.created_by_token IS NOT NULL)
                    AND EXISTS (SELECT 1 FROM base_history_part p WHERE p.line_id = x.id AND p.changes > 0)
                  ORDER BY x.created_by, x.created_by_token, x.token_name IS NULL, x.seq DESC) l`,
        [baseId],
      );
      const people = new Map<string, Choice>();
      const agents = new Map<string, Choice>();
      for (const { actor: who } of rows) {
        const { account, tokenId, tokenName } = who;
        if (tokenId) {
          // The tokens of others cannot be read, but the name is unique among the agents of an account.
          agents.set(JSON.stringify([account?.id, tokenName]), {
            id: tokenId,
            name: `${tokenName} für ${account?.name ?? "gelöschtes Konto"}`,
          });
        } else if (account?.id) {
          people.set(account.id, account);
        }
      }
      const sorted = (map: Map<string, Choice>) =>
        [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "de"));
      // Only who belongs to the workspace can read its settings.
      const kept = await client.query<{ days: number | null }>(
        `SELECT s.history_days AS days FROM base b JOIN workspace_setting s ON s.workspace_id = b.workspace_id
          WHERE b.id = $1`,
        [baseId],
      );
      return {
        status: "ok",
        people: sorted(people),
        agents: sorted(agents),
        days: kept.rows[0]?.days,
      };
    },
  );
}
