import { request } from "node:https";
import {
  AddressError,
  blockList,
  guardedLookup,
  isAllowedAddress,
  literalAddress,
  type AddressCheck,
} from "@/lib/webhooks/address";

/** More than a document of an assistant or its keys ever need. */
const MAX_BYTES = 64 * 1024;
const TIMEOUT_MS = 5_000;
const WITHOUT_BODY = [204, 205, 304];

const NONE = blockList([]);
/** Only the public internet. What the instance allows for webhooks does not count here. */
const isPublic: AddressCheck = (address) => isAllowedAddress(address, NONE);

/**
 * Gets the document an assistant names itself by, and its keys. The name is looked up once, the connection goes to an
 * address that was checked, a redirect is handed back instead of followed, and size and time are bounded.
 */
export function fetchDocument(
  input: RequestInfo | URL,
  init: RequestInit = {},
  // Both only for tests, which have a server of their own.
  { allows = isPublic, ca }: { allows?: AddressCheck; ca?: string } = {},
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input);
  const literal = literalAddress(url);
  if (url.protocol !== "https:" || (literal !== null && !allows(literal))) {
    return Promise.reject(new AddressError("No allowed address"));
  }
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = init.signal
    ? AbortSignal.any([init.signal, timeout])
    : timeout;
  return new Promise((resolve, reject) => {
    const outgoing = request(
      url,
      {
        // A connection of its own, whose address was just checked.
        agent: false,
        lookup: guardedLookup(allows),
        signal,
        ca,
        // Said here, so that NODE_TLS_REJECT_UNAUTHORIZED cannot turn it off.
        rejectUnauthorized: true,
        headers: Object.fromEntries(new Headers(init.headers)),
      },
      (incoming) => {
        const chunks: Buffer[] = [];
        let size = 0;
        incoming.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          if (size > MAX_BYTES) {
            incoming.destroy(new Error("The document is too large"));
          }
        });
        incoming.on("error", reject);
        incoming.on("end", () => {
          const status = incoming.statusCode!;
          const headers = new Headers();
          for (const [name, value] of Object.entries(incoming.headers)) {
            headers.set(name, String(value));
          }
          try {
            resolve(
              new Response(
                WITHOUT_BODY.includes(status) ? null : Buffer.concat(chunks),
                { status, headers },
              ),
            );
          } catch (error) {
            reject(error as Error);
          }
        });
      },
    );
    outgoing.on("error", reject);
    outgoing.end();
  });
}
