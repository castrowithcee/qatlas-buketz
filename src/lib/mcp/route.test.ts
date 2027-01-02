import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Consumption, Counter, Place } from "@/lib/rate-limit/counting";
import { DEFAULT_LIMIT_VALUES, NO_TOKEN_LIMITS } from "@/lib/rate-limit/values";

vi.stubEnv("PUBLIC_URL", "https://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
vi.stubEnv("HTML_PREVIEW_URL", "");
const authenticateRequest = vi.fn();
const authenticationError = vi.fn(async () =>
  (await import("@/lib/api/errors")).errors.unauthenticated(),
);
vi.mock("@/lib/api/auth", () => ({ authenticateRequest, authenticationError }));
vi.mock("@/lib/shares/domain-serving", () => ({
  listDomainNames: async () => new Set(),
}));
const consumeLimits =
  vi.fn<(counters: Counter[], places?: Place[]) => Promise<Consumption>>();
vi.mock("@/lib/rate-limit/counting", async (original) => ({
  ...(await original<typeof import("@/lib/rate-limit/counting")>()),
  consumeLimits,
  limitValues: async () => DEFAULT_LIMIT_VALUES,
}));
vi.mock("@/lib/db", () => ({ withApiPool: (run: () => unknown) => run() }));
const getActingToken = vi.fn();
vi.mock("@/lib/tokens", () => ({
  getActingToken,
  hasBearerCredential: (headers: Headers) =>
    headers.get("authorization")?.startsWith("Bearer ") ?? false,
  bearerCredential: (headers: Headers) =>
    headers.get("authorization")!.slice("Bearer ".length),
}));
const authenticateAssistant = vi.fn();
vi.mock("@/lib/assistants/access", () => ({ authenticateAssistant }));
vi.mock("@/lib/assistants/metadata", () => ({
  challenge: (isRefused: boolean) => `Bearer refused=${isRefused}`,
}));
const log = vi.fn();
vi.mock("@/lib/log", () => ({ log, errorFields: () => ({ error: "Error" }) }));
const readInstructions = vi.fn();
vi.mock("./operations", () => ({
  OPERATIONS: {
    readInstructions: {
      method: "GET",
      path: "/api/v1/me/instructions",
      load: async () => {
        const { apiRoute } = await import("@/lib/api/route");
        return apiRoute({ access: "any" }, () => readInstructions());
      },
    },
  },
}));
const { answerMcp } = await import("./route");

const MODERN = "2026-07-28";
const OLDER = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
];
const token = {
  via: "token",
  actor: { accountId: "a", tokenId: "t" },
  readOnly: true,
  limits: NO_TOKEN_LIMITS,
};

type Message = { method: string; params?: Record<string, unknown> };
function post(
  message: Message | Message[],
  { version = MODERN, headers = {} as Record<string, string> } = {},
) {
  const isModern = version >= MODERN;
  const complete = ({ method, params }: Message, index: number) => ({
    jsonrpc: "2.0",
    ...(method.startsWith("notifications/") ? {} : { id: index + 1 }),
    method,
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
  });
  return answerMcp(
    new Request("http://app:3000/mcp", {
      method: "POST",
      headers: {
        host: "app.test",
        Authorization: "Bearer t",
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        "MCP-Protocol-Version": version,
        ...(isModern &&
          !Array.isArray(message) && {
            "Mcp-Method": message.method,
            ...(message.params?.name
              ? { "Mcp-Name": String(message.params.name) }
              : {}),
          }),
        ...headers,
      },
      body: JSON.stringify(
        Array.isArray(message) ? message.map(complete) : complete(message, 0),
      ),
    }),
  );
}
const callTool = (name = "get_instructions", input: object = {}) => ({
  ...{ method: "tools/call", params: { name, arguments: input } },
});
const LIST: Message = { method: "tools/list" };
/** The messages of an answer, which older versions get as events. */
async function messagesOf(response: Response) {
  const text = await response.text();
  return response.headers.get("content-type")?.startsWith("text/event-stream")
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data: ") && line.length > 6)
        .map((line) => JSON.parse(line.slice(6)))
    : [JSON.parse(text)].flat();
}
/** What was counted for the token, by name. */
const counted = () =>
  consumeLimits.mock.calls.flatMap(([counters]) =>
    counters
      .filter(({ key }) => key.startsWith("token:"))
      .map(({ key, cost }) => `${key.split(":").at(-1)} ${cost}`),
  );
const refuseAll = async (counters: Counter[]) => ({
  allowed: false,
  available: counters.map(() => 0),
  free: [],
  release: async () => {},
});

const levelsOf = (level: string) => ({
  levels: { projects: level, knowledge: level, bases: level },
});

beforeEach(() => {
  getActingToken.mockReset().mockResolvedValue(levelsOf("read"));
  log.mockClear();
  authenticateRequest.mockReset().mockResolvedValue(token);
  authenticateAssistant.mockReset().mockResolvedValue(null);
  readInstructions
    .mockReset()
    .mockImplementation(() =>
      Response.json({ instructions: [{ text: "Hi" }] }),
    );
  consumeLimits
    .mockReset()
    .mockImplementation(async (counters, places = []) => ({
      allowed: true,
      available: counters.map(({ capacity }) => capacity),
      free: places.map(() => 1),
      release: async () => {},
    }));
});

describe("each version of the protocol", () => {
  it.each(OLDER)(
    "%s begins with initialize and calls tools",
    async (version) => {
      const params = {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: "t", version: "1" },
      };
      const started = await post({ method: "initialize", params }, { version });
      expect(started.status).toBe(200);
      expect(started.headers.get("mcp-session-id")).toBeNull();
      expect(started.headers.get("cache-control")).toBe("no-store");
      const [{ result }] = await messagesOf(started);
      expect(result.protocolVersion).toBe(version);
      expect(result.capabilities).toEqual({ tools: { listChanged: false } });
      expect(result.instructions).toContain("qatlas-one-data");
      const noted = await post(
        { method: "notifications/initialized" },
        { version },
      );
      expect(noted.status).toBe(202);

      const [listed] = await messagesOf(await post(LIST, { version }));
      expect(listed.result.tools.length).toBeGreaterThan(5);
      const [called] = await messagesOf(await post(callTool(), { version }));
      expect(called.result.isError).toBeUndefined();
      expect(called.result.content[0].text).toContain("{text}:\n  Hi");
    },
  );

  it(`${MODERN} needs no beginning and answers with JSON`, async () => {
    const discovered = await post({ method: "server/discover" });
    expect(discovered.status).toBe(200);
    const [{ result }] = await messagesOf(discovered);
    expect(result.supportedVersions).toContain(MODERN);

    const [listed] = await messagesOf(await post(LIST));
    expect(listed.result.tools[0]).toMatchObject({
      name: "get_instructions",
      annotations: { readOnlyHint: true, destructiveHint: false },
      inputSchema: { type: "object", additionalProperties: false },
    });
    const response = await post(callTool());
    expect(response.headers.get("content-type")).toContain("application/json");
    const [called] = await messagesOf(response);
    expect(called.result.content[0].text).toContain(
      "<qatlas-one-instructions-",
    );
  });

  it("that is unknown is refused with the ones there are", async () => {
    const response = await post(LIST, { version: "2099-01-01" });
    expect(response.status).toBe(400);
    const [{ error }] = await messagesOf(response);
    expect(error.data.supported).toEqual([MODERN]);
  });

  it("has no stream to listen on", async () => {
    const response = await post({
      method: "subscriptions/listen",
      params: { notifications: { toolsListChanged: true } },
    });
    expect((await messagesOf(response))[0].error).toBeDefined();
    for (const method of ["GET", "DELETE"]) {
      const { status, headers } = await answerMcp(
        new Request("http://app.test/mcp", {
          method,
          headers: { host: "app.test", Authorization: "Bearer t" },
        }),
      );
      expect(status).toBe(405);
      expect(headers.get("allow")).toBe("POST");
    }
  });
});

describe("the tools for the chat", () => {
  const READING = ["get_chat_news", "list_chat_channels", "read_chat"];
  const WRITING = ["write_chat_message", "react_in_chat"];
  const listedFor = async (chat: string) => {
    authenticateRequest.mockResolvedValue({ ...token, chat });
    const response = await post(LIST);
    const text = await response.clone().text();
    const [{ result }] = await messagesOf(response);
    const names = result.tools.map(({ name }: { name: string }) => name);
    return { text, names, all: names.length };
  };

  it("are named only as far as the level goes", async () => {
    const none = await listedFor("none");
    for (const name of [...READING, ...WRITING]) {
      expect(none.text).not.toContain(name);
    }
    const read = await listedFor("read");
    expect(read.names).toEqual(expect.arrayContaining(READING));
    expect(read.all).toBe(none.all + READING.length);
    const write = await listedFor("write");
    expect(write.names).toEqual(
      expect.arrayContaining([...READING, ...WRITING]),
    );
    expect(write.all).toBe(read.all + WRITING.length);
  });

  it("cannot be called without the level, also by an assistant", async () => {
    for (const isAssistant of [false, true]) {
      const caller = { ...token, chat: "none" };
      authenticateRequest.mockResolvedValue(isAssistant ? null : caller);
      authenticateAssistant.mockResolvedValue(isAssistant ? caller : null);
      const [{ result }] = await messagesOf(await post(callTool("read_chat")));
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("the level read in the chat");
    }
  });
});

describe("the tools by rights", () => {
  const names = async () => {
    const [{ result }] = await messagesOf(await post(LIST));
    return result.tools.map(({ name }: { name: string }) => name);
  };
  const called = async (name: string) =>
    (await messagesOf(await post(callTool(name))))[0];

  it("follow what the token may do from one request to the next", async () => {
    authenticateRequest.mockResolvedValue({ ...token, readOnly: false });
    getActingToken.mockResolvedValue(levelsOf("edit"));
    expect(await names()).toContain("update_task");
    getActingToken.mockResolvedValue(levelsOf("read"));
    authenticateRequest.mockResolvedValue(token);
    expect(await names()).not.toContain("update_task");
    const { result } = await called("update_task");
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(
      /^Error token_rights\. update_task needs the level edit in projects\..*Agents und Tokens/,
    );
  });

  it("keep an unknown name unknown", async () => {
    const answer = await called("drop_everything");
    expect(answer.error.message).toMatch(/not found|unknown/i);
  });

  it("show no tool that is only refused beside the list", async () => {
    const [listed, refused] = await messagesOf(
      await post([LIST, callTool("update_task")], { version: "2025-03-26" }),
    ).then((answers) => answers.sort((one, other) => one.id - other.id));
    expect(
      listed.result.tools.map(({ name }: { name: string }) => name),
    ).not.toContain("update_task");
    expect(refused.error).toBeDefined();
  });
});

describe("the definitions of the tools", () => {
  beforeEach(() => {
    authenticateRequest.mockResolvedValue({
      ...token,
      readOnly: false,
      chat: "write",
    });
    getActingToken.mockResolvedValue(levelsOf("manage"));
  });

  /** An assistant that loads them all pays for them in every conversation. Raise these only for what a tool has to say. */
  const MOST = { ofOne: 4_600, ofAll: 50_000 };

  it("stay small", async () => {
    const [{ result }] = await messagesOf(await post(LIST));
    const tools: { name: string; inputSchema: object }[] = result.tools;
    for (const tool of tools) {
      const text = JSON.stringify(tool);
      expect(text.length, tool.name).toBeLessThanOrEqual(MOST.ofOne);
      expect(text, tool.name).not.toContain('"pattern"');
    }
    expect(JSON.stringify(tools).length).toBeLessThanOrEqual(MOST.ofAll);
  });

  it("say less than what is checked", async () => {
    const key = { idempotencyKey: "00000000-0000-4000-8000-000000000001" };
    const project = "00000000-0000-4000-8000-000000000002";
    for (const [name, input, at] of [
      ["get_task", { task: "../me" }, "task"],
      ["get_task", { task: "WEB-1", other: 1 }, "other"],
      ["search", { changedFrom: "gestern" }, "changedFrom"],
      ["comment_task", { task: "WEB-1", body: "x", idempotencyKey: "kurz" }],
      ["create_task", { project: "x", title: "x", ...key }, "project"],
      [
        "create_task",
        { project, title: "x", planned: "31.3.", ...key },
        "planned",
      ],
      [
        "create_task",
        { project, title: "x", customFields: { "../": 1 }, ...key },
        "customFields",
      ],
    ] as const) {
      const [answer] = await messagesOf(await post(callTool(name, input)));
      const said = JSON.stringify(answer);
      expect(answer.result?.isError ?? answer.error, said).toBeTruthy();
      expect(said).toContain(at ?? "idempotencyKey");
    }
  });
});

describe("who may call", () => {
  it("is a token or an assistant, never a session, and nobody is led elsewhere", async () => {
    authenticateRequest.mockResolvedValue(null);
    for (const headers of [
      { Authorization: "Bearer wrong" },
      { Authorization: "", Cookie: "qatlas-one.session_token=x" },
    ] as Record<string, string>[]) {
      const response = await post(callTool(), { headers });
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe(
        `Bearer refused=${headers.Authorization !== ""}`,
      );
      expect(response.headers.get("location")).toBeNull();
      expect(await response.json()).toMatchObject({
        ...{ jsonrpc: "2.0", id: null },
        error: { data: { code: "unauthenticated" } },
      });
    }
    expect(authenticateRequest).toHaveBeenCalledTimes(1);
    expect(consumeLimits.mock.calls.map(([[counter]]) => counter!.key)).toEqual(
      Array(2).fill(expect.stringMatching(/^address:/)),
    );
    expect(readInstructions).not.toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain("wrong");
  });

  it("lets a connected assistant in, and counts for its connection", async () => {
    authenticateRequest.mockResolvedValue(null);
    authenticateAssistant.mockResolvedValue({
      actor: { accountId: "a", tokenId: "c" },
      readOnly: true,
      limits: NO_TOKEN_LIMITS,
    });
    const response = await post(LIST, {
      headers: { Authorization: "Bearer access" },
    });
    expect(response.status).toBe(200);
    expect(authenticateAssistant).toHaveBeenCalledWith("access");
    expect(consumeLimits.mock.calls[0]![0][0]!.key).toContain("token:c");
  });

  it("learns when its token has expired", async () => {
    const { errors } = await import("@/lib/api/errors");
    authenticateRequest.mockResolvedValue(null);
    authenticationError.mockResolvedValueOnce(errors.tokenExpired());
    const response = await post(callTool());
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      error: { data: { code: "token_expired" } },
    });
  });

  it("is refused under another host and from the page of somebody else", async () => {
    for (const headers of [
      { Origin: "https://evil.test" },
      { Origin: "null" },
      { Origin: "http://app.test" },
      { host: "evil.test" },
      { host: "app.test.evil.test" },
      { host: "app.test", "X-Forwarded-Host": "evil.test" },
      { host: "app.test", "X-Forwarded-Host": "app.test, evil.test" },
      { host: "" },
    ] as Record<string, string>[]) {
      const response = await post(callTool(), { headers });
      expect(response.status, JSON.stringify(headers)).toBe(403);
    }
    expect(authenticateRequest).not.toHaveBeenCalled();

    for (const headers of [
      { Origin: "https://app.test" },
      { host: "APP.test.:443" },
      { host: "app:3000", "X-Forwarded-Host": "app.test" },
    ] as Record<string, string>[]) {
      const response = await post(callTool(), { headers });
      expect(response.status, JSON.stringify(headers)).toBe(200);
    }
  });
});

describe("a request", () => {
  it("counts once, where a tool calls the API there", async () => {
    for (const [message, costs] of [
      [callTool(), ["requests 1"]],
      [LIST, ["requests 1"]],
      [callTool("none"), ["requests 1"]],
      [callTool("get_instructions", { nope: 1 }), ["requests 1"]],
      [callTool("get_task", { task: "../me" }), ["requests 1"]],
    ] as [Message, string[]][]) {
      consumeLimits.mockClear();
      await post(message);
      expect(counted(), JSON.stringify(message)).toEqual(costs);
    }
    consumeLimits.mockClear();
    await post([LIST, callTool(), callTool("none"), LIST], {
      version: "2025-03-26",
    });
    expect(counted()).toEqual(["requests 2", "requests 1", "requests 1"]);
    consumeLimits.mockClear();
    await answerMcp(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: { host: "app.test", Authorization: "Bearer t" },
        body: "{",
      }),
    );
    expect(counted()).toEqual(["requests 1"]);
  });

  it("beyond the limit gets 429, and from a tool what the API says", async () => {
    consumeLimits.mockImplementation(refuseAll);
    for (const message of [LIST, callTool("none")]) {
      const response = await post(message);
      expect(response.status).toBe(429);
      expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    }
    const response = await post(callTool());
    expect(response.status).toBe(200);
    const [{ result }] = await messagesOf(response);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(
      /^Error rate_limited\. Wait \d+ sec/,
    );
    expect(readInstructions).not.toHaveBeenCalled();
  });

  it("that is too large is refused, counted", async () => {
    const response = await post(
      callTool("get_instructions", { x: "x".repeat(5_000_000) }),
    );
    expect(response.status).toBe(413);
    expect(counted()).toEqual(["requests 1"]);
  });

  it("tells and logs nothing of what went wrong inside", async () => {
    authenticateRequest.mockRejectedValue(new Error("db.internal:5432"));
    const response = await post(callTool());
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("5432");
    expect(JSON.stringify(log.mock.calls)).not.toContain("5432");
    expect(log).toHaveBeenCalledWith("error", expect.any(String), {
      ...{ method: "POST", route: "unknown", status: 500, code: "internal" },
      ...{ durationMs: expect.any(Number), fault: { error: "Error" } },
    });
  });
});
