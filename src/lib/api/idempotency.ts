import { createHash } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import { ApiError, errorResponse, errors } from "./errors";

/**
 * Runs a write request once per Idempotency-Key. The change and the stored answer share one
 * transaction: if the connection breaks after the change, the repetition finds the answer, and if
 * the answer cannot be stored, the change is gone too. Keys must not be logged.
 */

export const IDEMPOTENCY_HEADER = "Idempotency-Key";
const KEY = /^[\x21-\x7e]{1,200}$/;

// Refusals that concern the moment, not the request, are worth repeating with the same key.
const isFinal = (status: number) =>
  status < 500 && status !== 401 && status !== 429;

type Stored = { hash: string; status: number; body: string | null };

const toResponse = ({ status, body }: Stored) =>
  new Response(body, {
    status,
    headers: body === null ? {} : { "Content-Type": "application/json" },
  });

async function requestHash(request: Request): Promise<string> {
  const { pathname, search } = new URL(request.url);
  const parts = [
    request.method,
    pathname + search,
    request.headers.get("if-match"),
    await request.clone().text(),
  ];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/**
 * Claims the key for this transaction or returns what is stored under it. A request with the same
 * key that is still running makes the insert wait until that one has committed or rolled back.
 */
async function claim(
  client: Parameters<Parameters<typeof withActingAccount>[1]>[0],
  actor: Actor,
  key: string,
  hash: string,
): Promise<Stored | null> {
  const id = [actor.accountId, actor.tokenId ?? null, key];
  const claimed = await client.query(
    `INSERT INTO idempotency_key AS k (account_id, token_id, key, request_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (account_id, token_id, key) DO UPDATE
       SET request_hash = excluded.request_hash, expires_at = excluded.expires_at,
           response_status = NULL, response_body = NULL
       WHERE k.expires_at <= now()
     RETURNING 1`,
    [...id, hash],
  );
  if (claimed.rowCount) return null;
  const found = await client.query<Stored>(
    `SELECT request_hash AS hash, response_status AS status, response_body AS body
       FROM idempotency_key
      WHERE account_id = $1 AND token_id IS NOT DISTINCT FROM $2 AND key = $3`,
    id,
  );
  return found.rows[0]!;
}

export async function runIdempotent(
  request: Request,
  actor: Actor,
  execute: () => Promise<Response> | Response,
): Promise<Response> {
  const key = request.headers.get(IDEMPOTENCY_HEADER);
  if (key === null) throw errors.idempotencyKeyRequired();
  if (!KEY.test(key)) {
    throw errors.invalidRequest(
      `${IDEMPOTENCY_HEADER} must be 1 to 200 visible ASCII characters.`,
      IDEMPOTENCY_HEADER,
    );
  }
  const hash = await requestHash(request);

  const answer = async (run: () => Promise<Response> | Response) =>
    withSharedTransaction(actor, async (client) => {
      const stored = await claim(client, actor, key, hash);
      if (stored) {
        if (stored.hash !== hash) throw errors.idempotencyKeyReused();
        return toResponse(stored);
      }
      const response = await run();
      const body = (await response.clone().text()) || null;
      await client.query(
        `UPDATE idempotency_key SET response_status = $4, response_body = $5
          WHERE account_id = $1 AND token_id IS NOT DISTINCT FROM $2 AND key = $3`,
        [actor.accountId, actor.tokenId ?? null, key, response.status, body],
      );
      return response;
    });

  try {
    return await answer(execute);
  } catch (error) {
    if (!(error instanceof ApiError) || !isFinal(error.init.status))
      throw error;
    // The refusal rolled back whatever the handler wrote. It is an answer like any other, so a
    // later repetition must not suddenly succeed.
    return answer(() => errorResponse(error.init));
  }
}
