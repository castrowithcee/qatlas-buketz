/** One GET over a connection to an address that was checked, following redirects the same way. */
import { lookup } from "node:dns/promises";
import { request, type IncomingMessage } from "node:http";
import { connect as tcpConnect, isIP, type Socket } from "node:net";
import { pipeline, type Readable } from "node:stream";
import { connect as tlsConnect } from "node:tls";
import { createBrotliDecompress, createGunzip } from "node:zlib";
import { isPublicAddress, parseTarget, type Target } from "./address";
import { FetchError } from "./error";

export const USER_AGENT = "Mozilla/5.0 (compatible; LinkPreview/1.0)";

export type Network = {
  resolve: (host: string) => Promise<string[]>;
  dial: (address: string, port: number) => Socket;
  exceptions: ReadonlySet<string>;
  headerTimeoutMs: number;
  maxRedirects: number;
};

export const DEFAULT_NETWORK: Network = {
  resolve: async (host) =>
    (await lookup(host, { all: true, verbatim: true })).map((a) => a.address),
  dial: (address, port) => tcpConnect({ host: address, port }),
  exceptions: new Set(),
  headerTimeoutMs: 5_000,
  maxRedirects: 5,
};

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new FetchError("timeout"));
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

/** Resolves once; only the addresses returned here are ever connected to. */
async function checkedAddresses(
  target: Target,
  network: Network,
  signal: AbortSignal,
): Promise<string[]> {
  const { host } = target;
  let addresses: string[];
  if (isIP(host)) addresses = [host];
  else {
    try {
      addresses = await untilAborted(network.resolve(host), signal);
    } catch (error) {
      if (error instanceof FetchError) throw error;
      throw new FetchError("dns-failed", host);
    }
  }
  if (addresses.length === 0) throw new FetchError("dns-failed", host);
  // A name that also points somewhere private is refused as a whole.
  if (!target.exempt && !addresses.every(isPublicAddress)) {
    throw new FetchError("blocked-address", host);
  }
  // IPv4 first: a container network often has no route for IPv6.
  return addresses.sort((a, b) => isIP(a) - isIP(b));
}

function established(
  socket: Socket,
  event: "connect" | "secureConnect",
  signal: AbortSignal,
): Promise<void> {
  return untilAborted(
    new Promise<void>((resolve, reject) => {
      socket.once(event, resolve);
      socket.once("error", reject);
    }),
    signal,
  );
}

/** A connected socket whose peer address passed the check. Nothing has been sent over it yet. */
async function openSocket(
  target: Target,
  network: Network,
  signal: AbortSignal,
): Promise<Socket> {
  const { host, port } = target;
  let tcp: Socket | undefined;
  for (const address of await checkedAddresses(target, network, signal)) {
    const socket = network.dial(address, port);
    socket.on("error", () => {});
    try {
      await established(socket, "connect", signal);
    } catch {
      socket.destroy();
      if (signal.aborted) throw new FetchError("timeout", host);
      continue;
    }
    const peer = socket.remoteAddress;
    if (!target.exempt && (!peer || !isPublicAddress(peer))) {
      socket.destroy();
      throw new FetchError("blocked-address", host);
    }
    tcp = socket;
    break;
  }
  if (!tcp) throw new FetchError("connect-failed", host);
  if (target.url.protocol === "http:") return tcp;

  const secure = tlsConnect({
    socket: tcp,
    host,
    // No SNI for an address literal; the certificate is then checked against the address.
    servername: isIP(host) ? undefined : host,
    ALPNProtocols: ["http/1.1"],
    // Set explicitly, so that NODE_TLS_REJECT_UNAUTHORIZED cannot turn it off.
    rejectUnauthorized: true,
  });
  secure.on("error", () => {});
  try {
    await established(secure, "secureConnect", signal);
  } catch {
    secure.destroy();
    throw new FetchError(signal.aborted ? "timeout" : "tls-failed", host);
  }
  return secure;
}

function send(
  socket: Socket,
  target: Target,
  accept: string,
  signal: AbortSignal,
  compressed: boolean,
): Promise<IncomingMessage> {
  const { url, host } = target;
  return untilAborted(
    new Promise<IncomingMessage>((resolve, reject) => {
      const fail = () => reject(new FetchError("bad-response", host));
      // createConnection bypasses every agent, so no proxy and no reuse.
      const req = request({
        createConnection: () => socket,
        path: `${url.pathname}${url.search}`,
        headers: {
          Host: url.host,
          "User-Agent": USER_AGENT,
          Accept: accept,
          ...(compressed && { "Accept-Encoding": "gzip, br" }),
          Connection: "close",
        },
      });
      req.on("response", resolve);
      req.on("error", fail);
      req.on("close", fail);
      req.end();
    }),
    signal,
  );
}

/** The body up to maxBytes after decompression; truncated says that there was more. */
async function readBody(
  response: IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
  host: string,
): Promise<{ data: Buffer; truncated: boolean }> {
  const encoding =
    response.headers["content-encoding"]?.trim().toLowerCase() || "identity";
  let body: Readable = response;
  if (encoding === "gzip" || encoding === "x-gzip") {
    body = pipeline(response, createGunzip(), () => {});
  } else if (encoding === "br") {
    body = pipeline(response, createBrotliDecompress(), () => {});
  } else if (encoding !== "identity") {
    throw new FetchError("bad-response", host);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of body as AsyncIterable<Buffer>) {
      chunks.push(chunk);
      size += chunk.length;
      if (size > maxBytes) break;
    }
  } catch {
    throw new FetchError(signal.aborted ? "timeout" : "bad-response", host);
  }
  // A destroyed connection can look like a regular end of the body.
  if (signal.aborted) throw new FetchError("timeout", host);
  return {
    data: Buffer.concat(chunks).subarray(0, maxBytes),
    truncated: size > maxBytes,
  };
}

export type Resource = {
  /** Where the redirects ended. */
  url: URL;
  contentType: string;
  data: Buffer;
  truncated: boolean;
};

export async function fetchResource(
  address: string,
  options: {
    accept: string;
    maxBytes: number;
    /** The overall deadline. */
    signal: AbortSignal;
    /** Refuses a type before the body is read. */
    wants?: (contentType: string) => boolean;
    /** False sends no Accept-Encoding. */
    compressed?: boolean;
    /** Only https, also after every redirect. */
    secure?: boolean;
    /** Refuses every redirect that leaves the scheme, host and port of the address. */
    sameOrigin?: boolean;
  },
  network: Network,
): Promise<Resource> {
  const { signal } = options;
  const targetOf = (input: string, base?: URL) => {
    const parsed = parseTarget(input, network.exceptions, base);
    if (options.secure && parsed.url.protocol !== "https:" && !parsed.exempt) {
      throw new FetchError("tls-failed", parsed.host);
    }
    return parsed;
  };
  let target = targetOf(address);
  for (let redirects = 0; ; redirects++) {
    const headerSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(network.headerTimeoutMs),
    ]);
    const socket = await openSocket(target, network, headerSignal);
    const destroy = () => void socket.destroy();
    signal.addEventListener("abort", destroy, { once: true });
    try {
      const response = await send(
        socket,
        target,
        options.accept,
        headerSignal,
        options.compressed ?? true,
      );
      response.on("error", () => {});
      const status = response.statusCode ?? 0;
      const location = response.headers.location;
      if ([301, 302, 303, 307, 308].includes(status) && location) {
        if (redirects >= network.maxRedirects) {
          throw new FetchError("too-many-redirects", target.host);
        }
        const next = targetOf(location, target.url);
        if (options.sameOrigin && next.url.origin !== target.url.origin) {
          throw new FetchError("blocked-address", next.host);
        }
        target = next;
        continue;
      }
      if (status !== 200) throw new FetchError("http-error", target.host);
      const contentType = response.headers["content-type"] ?? "";
      if (options.wants && !options.wants(contentType)) {
        throw new FetchError("not-html", target.host);
      }
      const body = await readBody(
        response,
        options.maxBytes,
        signal,
        target.host,
      );
      return { url: target.url, contentType, ...body };
    } finally {
      signal.removeEventListener("abort", destroy);
      socket.destroy();
    }
  }
}
