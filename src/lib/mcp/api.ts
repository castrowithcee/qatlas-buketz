import { createHash } from "node:crypto";
import type { ApiErrorBody } from "@/lib/api/errors";
import { IDEMPOTENCY_HEADER } from "@/lib/api/idempotency";
import { actFor, sendAs, type Sent } from "@/lib/api/in-process";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { OPERATIONS, type Operation, type OperationName } from "./operations";

/**
 * How a tool reaches the API: through the whole route of an endpoint, with the token of the call or for the
 * assistant that made it. So rights, restrictions of the token, limits, log and stored answers are those of the API
 * and are decided there alone. The access of an assistant goes no further: the API would not take it.
 */

type QueryValue = string | number | boolean | string[] | undefined;
type Call = {
  params?: Record<string, string>;
  /** Lists are sent comma separated, undefined is left out. */
  query?: Record<string, QueryValue>;
  body?: object;
  /** The version that a change without a body is based on. */
  ifMatch?: number;
  /** Names a change in front of the one that the call is about, which gets a key of its own: the API ties a key to one request. */
  step?: string;
  /** Of a batch alone, see sendAs. */
  sent?: Sent;
};
export type List<T = Record<string, unknown>> = {
  data: T[];
  nextCursor: string | null;
};
export type Api = {
  read: <T = Record<string, unknown>>(
    name: OperationName,
    call?: Call,
  ) => Promise<T>;
  readText: (name: OperationName, call?: Call) => Promise<string>;
  /** A text with the revision that its ETag names, null without one. */
  readRevised: (
    name: OperationName,
    call?: Call,
  ) => Promise<{ text: string; revision: number | null }>;
  /** Every page of a list that is short by its nature, more tells that there is still something behind it. */
  readAll: <T = Record<string, unknown>>(
    name: OperationName,
    call?: Call,
  ) => Promise<{ data: T[]; more: boolean }>;
  /** For what gets its id from the caller. The same again when the call is repeated with its idempotency key. */
  newId: () => string;
};

/** An answer of the API that is no success, as the API words it for its callers. */
export class ApiRefusal extends Error {
  constructor(
    readonly status: number,
    readonly error: ApiErrorBody["error"],
  ) {
    super(error.message);
    this.name = "ApiRefusal";
  }
}

const MAX_PAGES = 10;

export function createApi(
  { headers, signal }: Request,
  {
    onCall,
    idempotencyKey,
    assistant,
  }: {
    /** Before each call of the API, which the API counts. */
    onCall: () => void;
    /** Of a tool that changes something. Without it nothing but GET is called. */
    idempotencyKey?: string;
    assistant?: Actor;
  },
): Api {
  async function send(
    name: OperationName,
    { params = {}, query = {}, body, sent, ifMatch, step }: Call = {},
  ): Promise<Response> {
    const { method, path, load }: Operation = OPERATIONS[name];
    if (method !== "GET" && idempotencyKey === undefined) {
      throw new Error(
        "Only a tool with an idempotency key may change something",
      );
    }
    const key =
      step === undefined
        ? idempotencyKey
        : createHash("sha256")
            .update(JSON.stringify([idempotencyKey, step]))
            .digest("hex");
    const filled = path.replace(/\{(.+?)\}/g, (_, param: string) =>
      encodeURIComponent(params[param]!),
    );
    const url = new URL(filled, readAuthEnv().publicUrl);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const route = await load();
    onCall();
    const inner = new Request(url, {
      method,
      headers: {
        // Without a credential, so that the API treats it like a call with a token: no session, and no
        // account management.
        Authorization: assistant ? "Bearer" : headers.get("authorization")!,
        ...(method !== "GET" && { [IDEMPOTENCY_HEADER]: key! }),
        ...(body && { "Content-Type": "application/json" }),
        ...(ifMatch !== undefined && { "If-Match": String(ifMatch) }),
      },
      body: body && JSON.stringify(body),
      signal,
    });
    if (sent) sendAs(inner, sent);
    const response = await route(assistant ? actFor(inner, assistant) : inner, {
      params: Promise.resolve(params),
    });
    if (response.ok) return response;
    const { error } = (await response.json()) as ApiErrorBody;
    throw new ApiRefusal(response.status, error);
  }
  const read: Api["read"] = async (name, call) =>
    (await send(name, call)).json();
  return {
    read,
    newId: () => {
      // Of the caller too, because others may choose the same key.
      const caller = assistant?.tokenId ?? headers.get("authorization");
      const hash = createHash("sha256")
        .update(JSON.stringify([caller, idempotencyKey]))
        .digest("hex");
      return hash.replace(
        /^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/,
        "$1-$2-8$3-8$4-$5",
      );
    },
    readText: async (name, call) => (await send(name, call)).text(),
    readRevised: async (name, call) => {
      const response = await send(name, call);
      const tag = response.headers.get("etag")?.replaceAll('"', "");
      return {
        text: await response.text(),
        revision: tag ? Number(tag) : null,
      };
    },
    readAll: async <T>(name: OperationName, call: Call = {}) => {
      const data: T[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const part: List<T> = await read(name, {
          ...call,
          query: { ...call.query, limit: 100, cursor },
        });
        data.push(...part.data);
        if (part.nextCursor === null) return { data, more: false };
        cursor = part.nextCursor;
      }
      return { data, more: true };
    },
  };
}
