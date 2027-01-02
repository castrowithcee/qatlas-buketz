import type { Actor } from "@/lib/auth/actor";

// For whom a request is that this process built for itself. The actor hangs on the object, not on anything
// that a request carries, so nothing that arrives over HTTP can claim one.

const actors = new WeakMap<Headers, Actor>();

/** For src/lib/mcp, after it has let in the assistant of this connection. */
export function actFor(request: Request, actor: Actor): Request {
  actors.set(request.headers, actor);
  return request;
}

export const actorOf = (headers: Headers) => actors.get(headers);

/** The texts that stand for a batch and for each of its operations, in place of what is in its body. */
export type Sent = { request: string; operations: string[] };
const sent = new WeakMap<Headers, Sent>();

/**
 * For src/lib/mcp, whose operations hold ids that it looked up. A repetition of the same call must find the
 * stored answers even when such a lookup ends differently by then.
 */
export function sendAs(request: Request, what: Sent): Request {
  sent.set(request.headers, what);
  return request;
}

export const sentBy = (headers: Headers) => sent.get(headers);
