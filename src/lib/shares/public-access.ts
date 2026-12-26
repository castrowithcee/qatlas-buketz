import type { PoolClient } from "pg";
import { withPublicPool, withTransaction } from "@/lib/db";
import { ACTING_ACCOUNT_SETTING, ACTING_TOKEN_SETTING } from "@/lib/db/acting";

/**
 * The way to what is public. It knows no account, and everything it asks the database for is
 * app.read_public_* or app.is_public_searchable, which check the link themselves each time.
 */

/** As app.public_share.token. The token is a secret: never log it and never put it into an error. */
const TOKEN = /^[A-Za-z0-9_-]{22,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether an address can be one of a public share at all. */
export const isPublicAddress = (token: string, ...ids: (string | null)[]) =>
  TOKEN.test(token) && ids.every((id) => id === null || UUID.test(id));

const inOwnPool = <T>(
  fn: (client: PoolClient) => Promise<T>,
  isReadOnly: boolean,
): Promise<T> =>
  withPublicPool(() =>
    withTransaction(async (client) => {
      if (isReadOnly) await client.query("SET TRANSACTION READ ONLY");
      await client.query(
        "SELECT set_config($1, '', true), set_config($2, '', true)",
        [ACTING_ACCOUNT_SETTING, ACTING_TOKEN_SETTING],
      );
      return fn(client);
    }),
  );

/** Throws when the connections for readers are all taken: that is no answer about the share. */
export const readPublic = <T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> => inOwnPool(fn, true);

/** The same for what somebody without an account may write: on a board as its guest, and in a form of a public app. */
export const writePublic = <T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> => inOwnPool(fn, false);

/** Whether search engines may list the page. False for everything that is not public. */
export async function isPublicSearchable(
  token: string,
  pageId: string | null,
): Promise<boolean> {
  if (!isPublicAddress(token, pageId)) return false;
  const { rows } = await readPublic((client) =>
    client.query<{ searchable: boolean }>(
      "SELECT app.is_public_searchable($1, $2) AS searchable",
      [token, pageId],
    ),
  );
  return rows[0]!.searchable;
}
