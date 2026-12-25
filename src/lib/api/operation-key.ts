import { withOperationKey } from "@/lib/bases/operation";
import type { ApiAuth } from "./auth";
import { errors } from "./errors";

/** Joins several requests to one operation in the history of a base. Only endpoints with operationKey look at it. */

export const OPERATION_HEADER = "Operation-Key";
const KEY = /^[\x21-\x7e]{1,200}$/;

/** The caller with the operation that its request names, if any. */
export function withRequestedOperation(
  request: Request,
  auth: ApiAuth,
): ApiAuth {
  const key = request.headers.get(OPERATION_HEADER);
  if (key === null) return auth;
  if (!KEY.test(key)) {
    throw errors.invalidRequest(
      `${OPERATION_HEADER} must be 1 to 200 visible ASCII characters.`,
      OPERATION_HEADER,
    );
  }
  return { ...auth, actor: withOperationKey(auth.actor, key) };
}
