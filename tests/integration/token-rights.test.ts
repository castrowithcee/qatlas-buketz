import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { endpoints } from "@/lib/api/endpoints";
import type { Endpoint } from "@/lib/api/contract";
import { createApiToken } from "@/lib/tokens";
import {
  TOKEN_RIGHTS,
  type TokenLevel,
  type TokenRight,
  type TokenRightsHeld,
} from "@/lib/tokens/levels";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  admin,
  as,
  call,
  ids,
  ok,
  openSessions,
  setRole,
  setUp,
  sql,
  status,
  team,
  tearDown,
  ws,
} from "./persoenlicher-bereich-daten";

// The rights of a token besides its levels: what deletes, exports, imports or automates, every address of it in the
// directory with the right and without, alone and in a batch. The member manages all places of the team.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: (headers: Headers) => ({
    user: { id: headers.get("x-account") },
    session: { id: headers.get("x-account") },
  }),
}));

const EVERY: TokenRightsHeld = {
  delete: true,
  export: true,
  import: true,
  automate: true,
};
const without = (right: TokenRight) => ({ ...EVERY, [right]: false });

type Token = { id: string; token: string };
function tokenOf(
  rights: TokenRightsHeld,
  level: TokenLevel = "edit",
  knowledge = level,
): Token {
  const value = createApiTokenValue();
  const id = randomUUID();
  admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only, projects_level, knowledge_level,
    bases_level, can_delete, can_export, can_import, can_automate)
  VALUES ('${id}', '${ids.member}', 'Rechte', '${value.hash}', '${value.displayPrefix}', ${level === "read"},
    '${level}', '${knowledge}', '${level}', ${rights.delete}, ${rights.export}, ${rights.import},
    ${rights.automate});`);
  return { id, token: value.token };
}

const forgetRequests = () =>
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id = '${ids.member}' UNION SELECT '${ids.member}');`);

/** Ids of what is there, by the name of the path parameter. */
const real = (): Record<string, string> => ({
  workspaceId: ws.own,
  projectId: team.project,
  teamspaceId: team.teamspace,
  baseId: team.base,
  pageId: team.page,
  taskId: team.task,
  fileId: team.file,
});

const address = (path: string, values: Record<string, string>) =>
  path
    .replace(/^\/api\/v1/, "")
    .replace(/\{(\w+)\}/g, (_, name: string) =>
      name === "number" ? "1" : (values[name] ?? randomUUID()),
    );

const unknown = (path: string) => address(path, {});

async function answerOf(response: Promise<Response>) {
  const answer = await response;
  const text = await answer.text();
  return {
    status: answer.status,
    text,
    code: answer.status < 400 ? null : JSON.parse(text).error.code,
  };
}
const send = (token: Token, { method }: Endpoint, path: string) =>
  answerOf(call(token, method, path, method === "GET" ? undefined : {}));

const needing = (right: TokenRight) =>
  endpoints.filter((endpoint) => endpoint.right === right);

beforeAll(() => {
  setUp();
  openSessions();
  for (const place of [team.project, team.teamspace, team.base]) {
    setRole("member", "project_manager", place);
  }
});
afterAll(tearDown);

describe.each(TOKEN_RIGHTS)("the right to %s", (right) => {
  it("is asked before anything is looked up", async () => {
    const lacking = tokenOf(without(right));
    let sent = 0;
    let refused = 0;
    for (const endpoint of needing(right)) {
      if (sent++ % 5 === 0) forgetRequests();
      const there = await send(
        lacking,
        endpoint,
        address(endpoint.path, real()),
      );
      const gone = await send(lacking, endpoint, unknown(endpoint.path));
      const name = `${endpoint.method} ${endpoint.path}`;
      expect(["token_right_missing", "token_not_allowed"], name).toContain(
        there.code,
      );
      expect(gone, name).toEqual(there);
      if (there.code === "token_right_missing") refused++;
    }
    expect(refused).toBeGreaterThan(3);
  }, 120_000);

  it("lets through with the switch on", async () => {
    const holding = tokenOf(EVERY);
    let sent = 0;
    for (const endpoint of needing(right)) {
      if (sent++ % 5 === 0) forgetRequests();
      // Of nothing that is there, so that nothing is deleted or begun.
      const { code } = await send(holding, endpoint, unknown(endpoint.path));
      expect(code, `${endpoint.method} ${endpoint.path}`).not.toBe(
        "token_right_missing",
      );
    }
  }, 120_000);

  it("is asked of a token that only reads too", async () => {
    const reading = tokenOf(without(right), "read");
    let sent = 0;
    for (const endpoint of needing(right)) {
      if (sent++ % 5 === 0) forgetRequests();
      const { code } = await send(reading, endpoint, unknown(endpoint.path));
      // A write is refused for that first.
      expect(
        endpoint.method === "GET"
          ? ["token_right_missing", "token_not_allowed"]
          : ["token_read_only"],
        `${endpoint.method} ${endpoint.path}`,
      ).toContain(code);
    }
  }, 120_000);
});

type Result = { status: number; body: { error?: { code: string } } | null };
const batch = async (token: Token, operations: object[]) =>
  (
    await ok<{ results: Result[] }>(
      call(token, "POST", "/batch", { operations }),
    )
  ).results.map(({ status, body }) => body?.error?.code ?? status);

const folder = async () =>
  (
    await ok(
      call("member", "POST", `/projects/${team.project}/file-folders`, {
        name: "Ablage",
      }),
      201,
    )
  ).id;
const removal = (id: string) => ({
  method: "DELETE",
  path: `/api/v1/file-folders/${id}`,
  body: { version: 1 },
});
const task = {
  method: "POST",
  path: `/api/v1/projects/${team.project}/tasks`,
  body: { title: "Daneben" },
};

describe("in a batch", () => {
  it("is asked for each operation on its own", async () => {
    forgetRequests();
    const lacking = tokenOf(without("delete"));
    const kept = await folder();
    expect(await batch(lacking, [removal(kept), task])).toEqual([
      "token_right_missing",
      201,
    ]);
    expect(await batch(lacking, [removal(randomUUID())])).toEqual([
      "token_right_missing",
    ]);
    expect(
      await batch(lacking, [
        { atomic: true, operations: [task, removal(kept)] },
      ]),
    ).toEqual(["group_rolled_back", "token_right_missing"]);
    const [deleted] = await batch(tokenOf(EVERY), [removal(kept)]);
    expect([200, 204]).toContain(deleted);
  });

  it("covers every operation of a batch that needs a right", async () => {
    for (const right of TOKEN_RIGHTS) {
      const operations = needing(right)
        .filter((endpoint) => endpoint.batch)
        .map(({ method, path }) => ({
          method,
          path: `/api/v1${unknown(path)}`,
          body: {},
        }));
      if (operations.length === 0) continue;
      forgetRequests();
      expect(await batch(tokenOf(without(right)), operations)).toEqual(
        operations.map(() => "token_right_missing"),
      );
    }
  });
});

describe("without the right to delete", () => {
  it("keeps what is there and still restores", async () => {
    forgetRequests();
    const lacking = tokenOf(without("delete"));
    const holding = tokenOf(EVERY);
    const made = await ok(
      call(lacking, "POST", `/projects/${team.project}/tasks`, {
        title: "Bleibt",
      }),
      201,
    );
    const path = `/tasks/${made.id}`;
    const match = { "If-Match": String(made.version) };
    expect(
      (await answerOf(call(lacking, "DELETE", path, undefined, match))).code,
    ).toBe("token_right_missing");
    expect(await status(call(lacking, "GET", path))).toBe(200);
    await ok(call(holding, "DELETE", path, undefined, match));
    const gone = Number(
      sql(`SELECT version FROM app.task WHERE id = '${made.id}'`),
    );
    await ok(call(lacking, "POST", `${path}/restore`, { version: gone }));
  });

  it("takes a change of a base back, but not what would go to the trash", async () => {
    forgetRequests();
    const lacking = tokenOf(without("delete"));
    const holding = tokenOf(EVERY, "manage");
    const tables = `/bases/${team.base}/tables`;
    const table = (
      await ok(call(holding, "POST", tables, { name: "Zurück" }), 201)
    ).id;
    const field = (
      await ok(
        call(holding, "POST", `${tables}/${table}/fields`, {
          name: "Name",
          type: "text",
        }),
        201,
      )
    ).id;
    const entries = `${tables}/${table}/entries`;
    const entry = await ok(
      call(holding, "POST", entries, { values: { [field]: "Neu" } }),
      201,
    );
    // Each with a token of its own, so that the history keeps them on lines of their own.
    await ok(
      call(tokenOf(EVERY), "PATCH", `${entries}/${entry.id}`, {
        version: entry.version,
        values: { [field]: "Anders" },
      }),
    );
    const fresh = await ok(
      call(tokenOf(EVERY), "POST", entries, { values: { [field]: "Frisch" } }),
      201,
    );
    const history = `/bases/${team.base}/history`;
    type Lines = { data: { id: string }[] };
    // The newest comes first.
    const [created, changed] = (await ok<Lines>(call(holding, "GET", history)))
      .data;
    const undo = async (token: Token, line: string) => {
      const { state } = await ok<{ state: string }>(
        call(token, "GET", `${history}/${line}/undo-preview`),
      );
      return answerOf(
        call(token, "POST", `${history}/${line}/undo`, { state }),
      );
    };
    const taken = await undo(lacking, changed!.id);
    expect(taken.status, taken.text).toBe(200);
    expect((await undo(lacking, created!.id)).code).toBe("token_right_missing");
    const there = () => status(call(holding, "GET", `${entries}/${fresh.id}`));
    expect(await there()).toBe(200);
    expect((await undo(holding, created!.id)).status).toBe(200);
    expect(await there()).toBe(404);
  });
});

describe("the right to export", () => {
  const exported = `/teamspaces/${team.teamspace}/export/pages`;

  it("goes no further than the level", async () => {
    forgetRequests();
    expect(await status(call(tokenOf(EVERY, "read"), "GET", exported))).toBe(
      200,
    );
    const blind = tokenOf(EVERY, "edit", "none");
    expect(await status(call(blind, "GET", exported))).toBe(404);
  });
});

describe("a token from before the rights", () => {
  it("keeps everything but what is new when it writes", async () => {
    forgetRequests();
    const value = createApiTokenValue();
    // As such rows were written: without a word on levels and rights.
    admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix)
      VALUES ('${ids.member}', 'Alt', '${value.hash}', '${value.displayPrefix}');`);
    const old = { token: value.token };
    for (const endpoint of endpoints.filter((e) => e.right)) {
      if (endpoint.method !== "GET") continue;
      forgetRequests();
      const { code } = await send(
        { id: "", ...old },
        endpoint,
        unknown(endpoint.path),
      );
      expect(
        code === "token_right_missing",
        `${endpoint.method} ${endpoint.path}`,
      ).toBe(endpoint.right === "automate");
    }
    const made = await ok(
      call(old, "POST", `/projects/${team.project}/tasks`, { title: "Weg" }),
      201,
    );
    await ok(
      call(old, "DELETE", `/tasks/${made.id}`, undefined, {
        "If-Match": String(made.version),
      }),
    );
  }, 120_000);

  it("still exports and looks at imports when it only reads", async () => {
    forgetRequests();
    const created = await createApiToken(as("member"), {
      name: "Nur lesen",
      allWorkspaces: true,
      workspaceIds: [],
      projectIds: [],
      teamspaceIds: [],
      baseIds: [],
      readOnly: true,
    });
    if (created.status !== "created") throw new Error(created.status);
    expect(created.summary.rights).toEqual({
      delete: false,
      export: true,
      import: false,
      automate: false,
    });
    for (const path of [
      `/teamspaces/${team.teamspace}/export/pages`,
      `/projects/${team.project}/imports`,
    ]) {
      expect(
        await status(call({ token: created.token }, "GET", path)),
        path,
      ).toBe(200);
    }
  });
});
