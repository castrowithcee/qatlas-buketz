import { createHash } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import { errorFields, log } from "@/lib/log";
import { ApiError, errorResponse, errors } from "./errors";
import { sentBy } from "./in-process";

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
    sentBy(request.headers)?.request ?? (await request.clone().text()),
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

/** The Idempotency-Key of a request; throws when it is missing or malformed. */
export function requestedKey(request: Request): string {
  const key = request.headers.get(IDEMPOTENCY_HEADER);
  if (key === null) throw errors.idempotencyKeyRequired();
  if (!KEY.test(key)) {
    throw errors.invalidRequest(
      `${IDEMPOTENCY_HEADER} must be 1 to 200 visible ASCII characters.`,
      IDEMPOTENCY_HEADER,
    );
  }
  return key;
}

/**
 * charge takes what the write is about to change out of its limit. It runs without a transaction and
 * only when no answer is stored yet, so a repetition costs nothing. What it throws is not stored.
 */
export function runIdempotent(
  request: Request,
  actor: Actor,
  execute: () => Promise<Response> | Response,
  charge: () => Promise<void>,
): Promise<Response> {
  return runPrepared(request, actor, async () => execute, charge);
}

/**
 * Like runIdempotent for a write with long work in front. begin does that work and returns the
 * write. No transaction is open meanwhile, so requests with the same key may all do it, but only
 * the first one writes and the others take its answer. What begin throws is answered like a refusal
 * of the write.
 */
export async function runPrepared(
  request: Request,
  actor: Actor,
  begin: () => Promise<() => Promise<Response> | Response>,
  charge: () => Promise<void>,
): Promise<Response> {
  const key = requestedKey(request);
  // Before begin reads the body.
  const hash = await requestHash(request);
  const stored = await findStored(actor, key);
  if (stored) {
    if (stored.hash !== hash) throw errors.idempotencyKeyReused();
    return toResponse(stored);
  }
  await charge();
  return runOnce(actor, key, hash, await beginSafely(begin), refusalToStore);
}

/** begin, whose error is thrown by the write that it returns. */
export const beginSafely = (
  begin: () => Promise<() => Promise<Response> | Response>,
) =>
  begin().catch((error: unknown) => () => {
    throw error;
  });

/** An answer under the key that has not expired. */
const findStored = (actor: Actor, key: string) =>
  withActingAccount(actor, async (client) => {
    const found = await client.query<Stored>(
      `SELECT request_hash AS hash, response_status AS status, response_body AS body
         FROM idempotency_key
        WHERE account_id = $1 AND token_id IS NOT DISTINCT FROM $2 AND key = $3
          AND expires_at > now()`,
      [actor.accountId, actor.tokenId ?? null, key],
    );
    return found.rows[0];
  });

/** Which of the keys have an answer that has not expired. */
export const storedKeys = (actor: Actor, keys: string[]) =>
  withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ key: string }>(
      `SELECT key FROM idempotency_key
        WHERE account_id = $1 AND token_id IS NOT DISTINCT FROM $2 AND key = ANY($3)
          AND expires_at > now()`,
      [actor.accountId, actor.tokenId ?? null, keys],
    );
    return new Set(rows.map(({ key }) => key));
  });

/** Whether the error is an answer to keep, not a fault or a matter of the moment. */
export const isRefusal = (error: unknown): error is ApiError =>
  error instanceof ApiError &&
  isFinal(error.init.status) &&
  error.init.matches === undefined;

const refusalToStore = (error: unknown) =>
  isRefusal(error) ? errorResponse(error.init) : null;

/**
 * Executes once per key and stores the answer. What execute throws undoes its changes; refusal
 * turns the error into the answer to store, or into null to store nothing and throw it on.
 */
export async function runOnce(
  actor: Actor,
  key: string,
  hash: string,
  execute: () => Promise<Response> | Response,
  refusal: (error: unknown) => Response | null,
): Promise<Response> {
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
    const refused = refusal(error);
    if (!refused) throw error;
    // The refusal rolled back whatever the handler wrote. It is an answer like any other, so a
    // later repetition must not suddenly succeed.
    return answer(() => refused);
  }
}

/** What runUpload runs around the stream. Each step opens its own transaction. */
export type UploadSteps<Upload, Content extends { sha256: string }> = {
  /** The largest body that receive takes. A refused one is not read further either. */
  maxBytes: number;
  /** As in runIdempotent. */
  charge: () => Promise<void>;
  /** Checks that the upload may happen and registers it, before any of the body is read. */
  begin: () => Promise<Upload>;
  /** Stores the body. */
  receive: (
    upload: Upload,
    body: AsyncIterable<Uint8Array>,
  ) => Promise<Content>;
  /** Makes the change; shares its transaction with the stored answer. */
  release: (upload: Upload, content: Content) => Promise<Response>;
  /** Undoes begin and receive. Must do nothing after a release that was committed. */
  discard: (upload: Upload) => Promise<void>;
};

/** The checksum of the body, or null once it is larger than maxBytes. */
async function digest(
  body: AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<string | null> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > maxBytes) return null;
    hash.update(chunk);
  }
  return hash.digest("hex");
}

/**
 * Like runIdempotent for a request whose body is a file: it is never held in memory and no
 * transaction is open while it arrives. The content belongs to the request through its checksum,
 * which is only known at the end. So repetitions that run at the same time all receive their body,
 * but the first to release decides, and the others take its answer and discard theirs.
 *
 * The stored hash is that of the metadata, followed by the checksum once the answer depends on the
 * content. An upload refused before that is refused for every content.
 */
export async function runUpload<Upload, Content extends { sha256: string }>(
  request: Request,
  actor: Actor,
  steps: UploadSteps<Upload, Content>,
): Promise<Response> {
  const key = requestedKey(request);
  const { pathname, search } = new URL(request.url);
  const metadata = createHash("sha256")
    .update(
      JSON.stringify([
        request.method,
        pathname + search,
        request.headers.get("if-match"),
      ]),
    )
    .digest("hex");
  const body: AsyncIterable<Uint8Array> = request.body ?? new Blob([]).stream();

  // Before every answer without receive: a client that is still sending would see the connection
  // break instead of the answer.
  let checksum: Promise<string | null> | undefined;
  const readBody = () => (checksum ??= digest(body, steps.maxBytes));

  const repeat = async (stored: Stored) => {
    const sha256 = await readBody();
    if (stored.hash !== metadata && stored.hash !== `${metadata}:${sha256}`) {
      throw errors.idempotencyKeyReused();
    }
    return toResponse(stored);
  };
  const run = (hash: string, execute: () => Promise<Response>) =>
    runOnce(actor, key, hash, execute, refusalToStore);
  const refuse = (error: unknown, first = () => {}) =>
    run(metadata, async () => {
      first();
      throw error;
    });

  const stored = await findStored(actor, key);
  if (stored) return repeat(stored);
  try {
    await steps.charge();
  } catch (error) {
    await readBody();
    throw error;
  }

  let upload: Upload;
  try {
    upload = await steps.begin();
  } catch (error) {
    // A body whose announced length is over the limit is refused to save its transfer.
    const tooLarge = error instanceof ApiError && error.init.status === 413;
    if (!tooLarge) await readBody();
    try {
      let isRepetition = true;
      const response = await refuse(error, () => (isRepetition = false));
      // The same refusal may have been stored since the lookup.
      if (isRepetition) await readBody();
      return response;
    } catch (failed) {
      // The same request may have succeeded since the lookup and be the reason for the refusal.
      const meanwhile =
        failed === error ? undefined : await findStored(actor, key);
      if (!meanwhile) throw failed;
      return repeat(meanwhile);
    }
  }

  let released = false;
  try {
    let content: Content;
    try {
      content = await steps.receive(upload, body);
    } catch (error) {
      return await refuse(error);
    }
    let executed = false;
    const response = await run(`${metadata}:${content.sha256}`, async () => {
      const answer = await steps.release(upload, content);
      executed = true;
      return answer;
    });
    released = executed;
    return response;
  } finally {
    if (!released) {
      await steps
        .discard(upload)
        // The answer stands. What is left over, the worker removes.
        .catch((error) =>
          log("error", "upload could not be discarded", errorFields(error)),
        );
    }
  }
}
