import { createHash, randomUUID } from "node:crypto";
import { errorFields, type LogFields } from "@/lib/log";
import { endpoints } from "./endpoints";
import { logApiError, routePattern } from "./error-log";
import { batchSchema, type BatchOperation } from "./endpoints/plattform";
import {
  ApiError,
  errorBody,
  errors,
  namedRefusal,
  type ApiErrorInit,
} from "./errors";
import {
  beginSafely,
  isRefusal,
  requestedKey,
  runIdempotent,
  runOnce,
  storedKeys,
} from "./idempotency";
import { sentBy } from "./in-process";
import { parseBody } from "./input";
import { findEndpoint, type FoundEndpoint } from "./registry";
import { requireTokenRight } from "./token-rights";
import type { ApiContext } from "./route";

/**
 * Runs the operations of a batch one after the other through the handlers of their single calls.
 * A unit is a single operation or an atomic group. Each unit has its own transaction and its own
 * stored answer under a key derived from that of the batch, so a batch that broke off continues
 * where it stopped when it is repeated. The same goes for one that ran into the limit of changes: from
 * there on every operation is answered with 429, which is not stored.
 */

type Result = { status: number; body: unknown };

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** The endpoint for a method and path, null when there is none that a batch may run. */
export function findBatchable(
  method: string,
  path: string,
): FoundEndpoint | null {
  const found = findEndpoint(endpoints, method, path);
  return found?.endpoint.batch ? found : null;
}

/** Does the long work of an operation, which must not happen in the transaction, and returns the rest. */
async function beginOperation(
  { request, auth, charge, rest }: ApiContext,
  { method, path, body }: BatchOperation,
) {
  const found = findBatchable(method, path);
  if (!found) {
    throw errors.invalidRequest(
      "There is no such operation for a batch.",
      "path",
      "Check method and path, or send the operation on its own.",
    );
  }
  requireTokenRight(auth, found.endpoint);
  const { options, begin } = (await found.endpoint.batch!()).inner;
  if (
    options.access !== "any" ||
    options.idempotent !== undefined ||
    // The batch counts one change per operation.
    options.changes
  ) {
    throw new Error("The route cannot be part of a batch");
  }
  return begin(
    {
      request: new Request(new URL(path, request.url), {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      }),
      auth,
      params: found.params,
      charge,
      rest,
    },
    found.endpoint,
  );
}

async function toResult(response: Response): Promise<Result> {
  const text = await response.text();
  return {
    status: response.status,
    body: text === "" ? null : JSON.parse(text),
  };
}

/** The batch itself answers 200, so each failed operation gets its own line. */
function logFailed(
  operations: BatchOperation[],
  results: Result[],
  startedAt: number,
  fault?: { index: number; fields: LogFields },
): Result[] {
  results.forEach(({ status, body }, index) => {
    if (status < 400) return;
    const { method, path } = operations[index]!;
    logApiError({
      method,
      // Without a matching operation only the batch route itself is safe to name.
      route: findBatchable(method, path)?.endpoint.path ?? routePattern(),
      status,
      code: (body as { error?: { code?: string } })?.error?.code ?? "unknown",
      startedAt,
      fault: fault?.index === index ? fault.fields : undefined,
    });
  });
  return results;
}

async function runUnit(
  context: ApiContext,
  key: string,
  operations: BatchOperation[],
  charge: () => Promise<void>,
  /** What the stored answer belongs to. */
  sent = JSON.stringify(operations),
): Promise<Result[]> {
  let current = 0;
  let charged = false;
  const startedAt = performance.now();
  const failed = (init: ApiErrorInit): Result[] =>
    operations.map((_, index) => {
      // What was not even begun is refused as a whole.
      const own =
        !charged || index === current ? init : errors.groupRolledBack().init;
      return { status: own.status, body: errorBody(own) };
    });
  try {
    await charge();
    charged = true;
    const writes: Awaited<ReturnType<typeof beginSafely>>[] = [];
    for (const operation of operations) {
      writes.push(await beginSafely(() => beginOperation(context, operation)));
    }
    const response = await runOnce(
      context.auth.actor,
      key,
      sha256(sent),
      async () => {
        const results: Result[] = [];
        for (const [index, write] of writes.entries()) {
          current = index;
          results.push(await toResult(await write()));
        }
        return Response.json(results);
      },
      (error) => (isRefusal(error) ? Response.json(failed(error.init)) : null),
    );
    return logFailed(operations, await response.json(), startedAt);
  } catch (thrown) {
    const error = namedRefusal(thrown);
    if (error instanceof ApiError) {
      return logFailed(operations, failed(error.init), startedAt);
    }
    return logFailed(operations, failed(errors.internal().init), startedAt, {
      index: current,
      fields: errorFields(error),
    });
  }
}

export async function runBatch(called: ApiContext): Promise<Response> {
  const { request, auth } = called;
  // Binds the key to this batch, so that another one with the same key is refused as a whole.
  const accepted = await runIdempotent(
    request,
    auth.actor,
    async () => {
      await parseBody(batchSchema, request.clone());
      return Response.json({ operationId: randomUUID() });
    },
    // Changes nothing yet.
    async () => {},
  );
  // 204 is what a batch got here that was accepted before it had an operation.
  if (!accepted.ok) return accepted;
  const { operationId } =
    accepted.status === 204
      ? { operationId: randomUUID() }
      : ((await accepted.json()) as { operationId: string });
  // Every unit has a transaction of its own, and in the history of a base they are one operation, also when the batch
  // is repeated.
  const context: ApiContext = {
    ...called,
    auth: { ...auth, actor: { operationId, ...auth.actor } },
  };
  const { operations } = await parseBody(batchSchema, request);
  const prefix = `batch:${sha256(requestedKey(request))}`;
  const units = operations.map((entry, index) => ({
    key: `${prefix}:${index}`,
    operations: "atomic" in entry ? entry.operations : [entry],
  }));
  const stored = await storedKeys(
    auth.actor,
    units.map(({ key }) => key),
  );
  let due = units
    .filter(({ key }) => !stored.has(key))
    .reduce((sum, unit) => sum + unit.operations.length, 0);

  const results: Result[] = [];
  let refused: ApiError | undefined;
  for (const unit of units) {
    const charge = async () => {
      if (stored.has(unit.key)) return;
      // Later ones do not overtake, even if they are smaller or something is left again by now.
      if (refused) throw refused;
      try {
        await context.charge(unit.operations.length, due);
      } catch (error) {
        if (error instanceof ApiError) refused = error;
        throw error;
      }
      due -= unit.operations.length;
    };
    results.push(
      ...(await runUnit(
        context,
        unit.key,
        unit.operations,
        charge,
        sentBy(request.headers)?.operations[results.length],
      )),
    );
  }
  return Response.json({ results });
}
