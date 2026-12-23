import { createHash } from "node:crypto";
import { errorFields, type LogFields } from "@/lib/log";
import type { Endpoint } from "./contract";
import { endpoints } from "./endpoints";
import { logApiError, routePattern } from "./error-log";
import { batchSchema, type BatchOperation } from "./endpoints/plattform";
import { ApiError, errorBody, errors, type ApiErrorInit } from "./errors";
import {
  beginSafely,
  isRefusal,
  requestedKey,
  runIdempotent,
  runOnce,
} from "./idempotency";
import { parseBody } from "./input";
import { countRequests, type ApiContext } from "./route";

/**
 * Runs the operations of a batch one after the other through the handlers of their single calls.
 * A unit is a single operation or an atomic group. Each unit has its own transaction and its own
 * stored answer under a key derived from that of the batch, so a batch that broke off continues
 * where it stopped when it is repeated.
 */

type Result = { status: number; body: unknown };

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

type Batchable = { endpoint: Endpoint; params: Record<string, string> };

/** The endpoint for a method and path, null when there is none that a batch may run. */
export function findBatchable(
  described: readonly Endpoint[],
  method: string,
  path: string,
): Batchable | null {
  const segments = path.split("/");
  for (const endpoint of described) {
    if (!endpoint.batch || endpoint.method !== method) continue;
    const template = endpoint.path.split("/");
    if (template.length !== segments.length) continue;
    const params: Record<string, string> = {};
    const matches = template.every((part, index) => {
      const segment = segments[index]!;
      const name = /^\{(.+)\}$/.exec(part)?.[1];
      if (name === undefined) return part === segment;
      params[name] = segment;
      return segment !== "";
    });
    if (matches) return { endpoint, params };
  }
  return null;
}

/** Does the long work of an operation, which must not happen in the transaction, and returns the rest. */
async function beginOperation(
  { request, auth }: ApiContext,
  { method, path, body }: BatchOperation,
) {
  const found = findBatchable(endpoints, method, path);
  if (!found) {
    throw errors.invalidRequest(
      "There is no such operation for a batch.",
      "path",
      "Check method and path, or send the operation on its own.",
    );
  }
  const { options, begin } = (await found.endpoint.batch!()).inner;
  if (options.access !== "any" || options.idempotent !== undefined) {
    throw new Error("The route cannot be part of a batch");
  }
  return begin({
    request: new Request(new URL(path, request.url), {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }),
    auth,
    params: found.params,
  });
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
      route:
        findBatchable(endpoints, method, path)?.endpoint.path ?? routePattern(),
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
): Promise<Result[]> {
  let current = 0;
  const startedAt = performance.now();
  const failed = (init: ApiErrorInit): Result[] =>
    operations.map((_, index) => {
      const own = index === current ? init : errors.groupRolledBack().init;
      return { status: own.status, body: errorBody(own) };
    });
  try {
    const writes: Awaited<ReturnType<typeof beginSafely>>[] = [];
    for (const operation of operations) {
      writes.push(await beginSafely(() => beginOperation(context, operation)));
    }
    const response = await runOnce(
      context.auth.actor,
      key,
      sha256(JSON.stringify(operations)),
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
  } catch (error) {
    if (error instanceof ApiError) {
      return logFailed(operations, failed(error.init), startedAt);
    }
    return logFailed(operations, failed(errors.internal().init), startedAt, {
      index: current,
      fields: errorFields(error),
    });
  }
}

export async function runBatch(context: ApiContext): Promise<Response> {
  const { request, auth } = context;
  // Binds the key to this batch, so that another one with the same key is refused as a whole.
  const accepted = await runIdempotent(request, auth.actor, async () => {
    await parseBody(batchSchema, request.clone());
    return new Response(null, { status: 204 });
  });
  if (accepted.status !== 204) return accepted;
  const { operations } = await parseBody(batchSchema, request);
  const units = operations.map((entry) =>
    "atomic" in entry ? entry.operations : [entry],
  );
  // The call itself counted as one already.
  const others = units.flat().length - 1;
  if (others > 0) await countRequests(auth, others);

  const prefix = `batch:${sha256(requestedKey(request))}`;
  const results: Result[] = [];
  for (const [index, unit] of units.entries()) {
    results.push(...(await runUnit(context, `${prefix}:${index}`, unit)));
  }
  return Response.json({ results });
}
