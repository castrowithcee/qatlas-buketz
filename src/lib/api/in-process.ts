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
