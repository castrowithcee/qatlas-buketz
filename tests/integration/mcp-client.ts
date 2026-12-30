import { request } from "node:http";
import { expect } from "vitest";
import { baseUrl } from "./stack";

// Speaks to /mcp as an assistant does, for the tests of the endpoint.

export const MODERN = "2026-07-28";
/** Below 25000 tokens however the text is made, see src/lib/mcp/answer.ts. */
export const MAX_BYTES = 30_000;

export type Answer = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
};
/** Over node:http, because fetch sets Host itself. */
export const send = (
  headers: Record<string, string>,
  body: string | null,
  method = "POST",
) =>
  new Promise<Answer>((resolve, reject) => {
    const { hostname, port } = new URL(baseUrl);
    const sent = request({
      ...{ hostname, port, path: "/mcp", method },
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        ...headers,
      },
    });
    sent.on("error", reject);
    sent.on("response", (response) => {
      const parts: Buffer[] = [];
      response.on("data", (part: Buffer) => parts.push(part));
      response.on("error", reject);
      response.on("end", () =>
        resolve({
          status: response.statusCode!,
          headers: response.headers,
          text: Buffer.concat(parts).toString("utf8"),
        }),
      );
    });
    sent.end(body ?? undefined);
  });

export function rpc(
  headers: Record<string, string>,
  method: string,
  params: Record<string, unknown> = {},
  version = MODERN,
  via = send,
): Promise<Answer> {
  const isModern = version === MODERN;
  const isNote = method.startsWith("notifications/");
  return via(
    {
      "MCP-Protocol-Version": version,
      ...(isModern && { "Mcp-Method": method }),
      ...(isModern && params.name ? { "Mcp-Name": String(params.name) } : {}),
      ...headers,
    },
    JSON.stringify({
      ...{ jsonrpc: "2.0", ...(isNote ? {} : { id: 1 }), method },
      params: {
        ...params,
        ...(isModern && {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": version,
            "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        }),
      },
    }),
  );
}
/** The one message of an answer, which older versions get as an event. */
export function messageOf({ headers, text }: Answer) {
  const isStream = String(headers["content-type"]).startsWith("text/event-");
  const data = isStream
    ? text
        .split("\n")
        .find((it) => it.startsWith("data: {"))!
        .slice(6)
    : text;
  return JSON.parse(data);
}
/** What stands between the tags, and what the server says behind them. */
export function split(text: string): { inside: string; behind: string } {
  const tag = /^<(qatlas-one-(?:data|instructions)-[0-9a-f]{16})>$/m.exec(
    text,
  )![1]!;
  const start = text.indexOf(`<${tag}>\n`) + tag.length + 3;
  const end = text.indexOf(`\n</${tag}>`);
  expect(text.indexOf(`</${tag}>`, end + 2)).toBe(-1);
  return {
    inside: text.slice(start, end),
    behind: text.slice(end + tag.length + 4).trim(),
  };
}
/** Calls of the tools with one of these tokens. */
export function mcpClient<T extends string>(
  tokens: Record<T, { token: string }>,
) {
  const as = (token: T) => ({
    Authorization: `Bearer ${tokens[token].token}`,
  });
  async function tool(
    token: T,
    name: string,
    input: object = {},
    version?: string,
  ): Promise<{ text: string; isError: boolean }> {
    const params = { name, arguments: input };
    const answer = await rpc(as(token), "tools/call", params, version);
    expect(answer.status, answer.text).toBe(200);
    const { result, error } = messageOf(answer);
    expect(error).toBeUndefined();
    const { text } = result.content[0];
    expect(Buffer.byteLength(text), name).toBeLessThan(MAX_BYTES);
    return { text, isError: result.isError === true };
  }
  async function good(...called: Parameters<typeof tool>): Promise<string> {
    const { text, isError } = await tool(...called);
    expect(isError, text).toBe(false);
    return text;
  }
  return { as, tool, good };
}
