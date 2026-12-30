import { Server, type IncomingMessage, type ServerResponse } from "node:http";
import { SECURITY_HEADERS } from "./security-headers";

/**
 * Answers TRACE with 405 on every server of this process. Next.js cannot: it makes a Request of what comes in, which
 * throws for this method before the proxy runs, and it hands out neither its server nor a place in front of it.
 */
export function refuseTrace(): void {
  const { emit } = Server.prototype;
  Server.prototype.emit = function (
    this: Server,
    event: string | symbol,
    ...args: unknown[]
  ): boolean {
    const [request, response] = args as [IncomingMessage, ServerResponse];
    if (event !== "request" || request.method !== "TRACE") {
      return Reflect.apply(emit, this, [event, ...args]);
    }
    response
      .writeHead(405, {
        ...SECURITY_HEADERS,
        Allow: "GET, HEAD, POST, PUT, PATCH, DELETE",
        "Cache-Control": "no-store",
        "Content-Length": "0",
      })
      .end();
    return true;
  };
}
