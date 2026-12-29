import type { ApiAuth } from "./auth";
import type { Endpoint } from "./contract";
import { errors } from "./errors";

/** Refuses a token that lacks the right of one of these endpoints. Sessions need none. */
export function requireTokenRight(
  auth: ApiAuth,
  ...called: (Endpoint | undefined)[]
): void {
  if (auth.via !== "token") return;
  for (const endpoint of called) {
    if (endpoint?.right && !auth.rights[endpoint.right]) {
      throw errors.tokenRightMissing(endpoint.right);
    }
  }
}
