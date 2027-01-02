import { cache } from "react";
import { withActingAccount } from "@/lib/db";
import { DEFAULT_OPEN_AS, type OpenAs } from "./open-as-rules";

/** What the account has chosen for the frame of every page, in one query. */
export const getFrameChoices = cache((accountId: string) => {
  const actor = { accountId };
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      openAs: OpenAs | null;
      phoneBar: string[] | null;
      locale: string | null;
    }>(
      `SELECT (SELECT open_as FROM account_open_as WHERE account_id = $1) AS "openAs",
              (SELECT areas FROM account_phone_bar WHERE account_id = $1) AS "phoneBar",
              (SELECT locale FROM account_language WHERE account_id = $1) AS locale`,
      [actor.accountId],
    );
    return {
      openAs: rows[0]?.openAs ?? DEFAULT_OPEN_AS,
      // Empty: the default.
      phoneBar: rows[0]?.phoneBar ?? [],
      locale: rows[0]?.locale ?? null,
    };
  });
});
