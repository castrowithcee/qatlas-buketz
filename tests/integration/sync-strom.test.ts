import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { accountActor } from "@/lib/auth/actor";
import {
  addProjectMember,
  createProject,
  removeProjectMember,
} from "@/lib/projects";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Projects and their members come from the operations, all changes to follow from the API.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const ids = {
  agent: randomUUID(), // admin of the workspace, makes the changes
  peer: randomUUID(), // member of both projects, follows them
  outsider: randomUUID(), // admin of another workspace
};
const tokens = {
  agent: createApiTokenValue(),
  peer: createApiTokenValue(),
  outsider: createApiTokenValue(),
  limited: createApiTokenValue(), // of peer, reaches only the second project
  revoked: createApiTokenValue(), // of peer, revoked during the test
  counted: createApiTokenValue(), // of peer, opens one stream and nothing else
  full: createApiTokenValue(), // of peer, opens more streams than a token may
};
type Token = keyof typeof tokens;
const ws = { main: randomUUID(), other: randomUUID() };
const projects = { first: "", second: "" };
type Project = keyof typeof projects;
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const bearer = (token: Token) => ({
  Authorization: `Bearer ${tokens[token].token}`,
});

type StreamEvent = {
  event: string;
  id: string;
  data: {
    reason?: string;
    id?: string;
    projectId?: string | null;
    kind?: string;
    version?: number;
  };
};
type Stream = { events: StreamEvent[]; closed: boolean; leave: () => void };
type Where = { after?: string; lastEventId?: string; workspace?: string };

function request(
  headers: Record<string, string>,
  where: Where,
  signal: AbortSignal,
) {
  const url = new URL(
    `/api/v1/workspaces/${where.workspace ?? ws.main}/changes/stream`,
    baseUrl,
  );
  if (where.after) url.searchParams.set("after", where.after);
  return fetch(url, {
    headers: {
      ...headers,
      ...(where.lastEventId ? { "Last-Event-ID": where.lastEventId } : {}),
    },
    signal,
  });
}

const streams: Stream[] = [];

/** Opens a stream and returns once its first event is there. */
async function open(
  headers: Record<string, string>,
  where: Where = {},
): Promise<Stream> {
  const left = new AbortController();
  const response = await request(headers, where, left.signal);
  if (response.status !== 200) throw new Error(await response.text());
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  expect(response.headers.get("cache-control")).toBe("no-store");
  const stream: Stream = {
    events: [],
    closed: false,
    leave: () => left.abort(),
  };
  streams.push(stream);
  void (async () => {
    let text = "";
    for await (const chunk of response.body!.pipeThrough(
      new TextDecoderStream(),
    )) {
      const blocks = (text + chunk).split("\n\n");
      text = blocks.pop()!;
      for (const block of blocks) {
        const fields = Object.fromEntries(
          block.split("\n").map((line) => {
            const at = line.indexOf(": ");
            return [line.slice(0, at), line.slice(at + 2)];
          }),
        ) as { event: string; id: string; data: string };
        stream.events.push({ ...fields, data: JSON.parse(fields.data) });
      }
    }
  })()
    .catch(() => {})
    .finally(() => (stream.closed = true));
  await until(() => stream.events.length > 0);
  return stream;
}

async function until(done: () => boolean): Promise<void> {
  const met = await waitFor(async () => done(), Boolean, 30_000, 50);
  expect(met, "nothing happened within 30 seconds").toBe(true);
}

const changes = ({ events }: Stream) =>
  events.filter(({ event }) => event === "change").map(({ data }) => data);
const versions = (stream: Stream, project: Project) =>
  changes(stream)
    .filter((data) => data.id === projects[project] && data.kind === "upsert")
    .map(({ version }) => version);
/** The end of a stream that must not be opened again. */
async function ending(stream: Stream) {
  await until(() => stream.closed);
  return stream.events.at(-1);
}

const current: Record<Project, number> = { first: 1, second: 1 };
/** Renames a project as an agent does and returns its new version. */
async function rename(project: Project): Promise<number> {
  const response = await fetch(
    new URL(`/api/v1/projects/${projects[project]}`, baseUrl),
    {
      method: "PATCH",
      headers: {
        ...bearer("agent"),
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        name: `Strom ${randomUUID()}`,
        version: current[project],
      }),
    },
  );
  expect(response.status, await response.text()).toBe(200);
  return ++current[project];
}

/** The cookie of a new session of peer. */
function sessionCookie(): string {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const token = randomBytes(24).toString("hex");
  psql(
    "postgres",
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
     VALUES ('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids.peer}')`,
  );
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
}

async function addPeer(project: Project) {
  const roleId = psql("postgres", `SELECT ${role("project_viewer")}`);
  expect(
    await addProjectMember(accountActor(ids.agent), projects[project], {
      userId: ids.peer,
      roleId,
    }),
  ).toEqual({ status: "added" });
}

beforeAll(async () => {
  const token = (name: Token, account: string) =>
    `('${account}', 'strom ${name} ${run}', '${tokens[name].hash}', '${tokens[name].displayPrefix}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${Object.entries(ids)
    .map(
      ([n, id]) =>
        `('${id}', '${n}', '${n}-strom-${run}@qatlas-one.test', true)`,
    )
    .join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.main}', 'Strom 1 ${run}'), ('${ws.other}', 'Strom 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.main}', '${ids.agent}', ${role("admin")}),
  ('${ws.main}', '${ids.peer}', ${role("member")}),
  ('${ws.other}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${[
    token("agent", ids.agent),
    token("peer", ids.peer),
    token("revoked", ids.peer),
    token("counted", ids.peer),
    token("full", ids.peer),
    token("outsider", ids.outsider),
  ].join(",")};`,
  );
  expect(out).not.toContain("ERROR");
  for (const name of ["first", "second"] as const) {
    const created = await createProject(
      accountActor(ids.agent),
      ws.main,
      `Strom ${name}`,
    );
    if (created.status !== "created") throw new Error(created.status);
    projects[name] = created.project.id;
    await addPeer(name);
  }
  psql(
    "postgres",
    `INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
     ('${ids.peer}', 'strom limited ${run}', '${tokens.limited.hash}', 'p', '{}', '{${projects.second}}')`,
  );
});

afterEach(() => {
  for (const stream of streams.splice(0)) stream.leave();
});

afterAll(() => {
  const users = Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",");
  psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${users}) UNION SELECT unnest(ARRAY[${users}]));
DELETE FROM app.workspace WHERE id IN ('${ws.main}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${users});`,
  );
});

describe("GET /api/v1/workspaces/{workspaceId}/changes/stream", () => {
  it("tells of a change of an agent, to a token and to a session", async () => {
    const both = [
      await open(bearer("peer")),
      await open({ Cookie: sessionCookie() }),
    ];
    const version = await rename("first");
    for (const stream of both) {
      await until(() => changes(stream).length > 0);
      expect(stream.events[0]).toEqual({
        event: "cursor",
        id: expect.any(String),
        data: {},
      });
      expect(changes(stream)).toEqual([
        {
          type: "project",
          id: projects.first,
          projectId: projects.first,
          kind: "upsert",
          version,
        },
      ]);
    }
  });

  it("goes on after a break without losing or repeating anything", async () => {
    const before = await open(bearer("peer"));
    const start = before.events[0]!.id;
    const made = [await rename("first"), await rename("first")];
    await until(() => changes(before).length === 2);
    before.leave();
    made.push(await rename("first"), await rename("first"));

    // The way of a browser: the address stays the same, the header names the last event.
    const after = await open(bearer("peer"), {
      after: start,
      lastEventId: before.events.at(-1)!.id,
    });
    made.push(await rename("first"));
    await until(() => versions(after, "first").includes(made.at(-1)));
    expect([...versions(before, "first"), ...versions(after, "first")]).toEqual(
      made,
    );

    // Every event can be the last one, also in the middle of what came together.
    const middle = await open(bearer("peer"), {
      after: after.events.find(({ event }) => event === "change")!.id,
    });
    await until(() => versions(middle, "first").includes(made.at(-1)));
    expect(versions(middle, "first")).toEqual(made.slice(3));
  });

  it("ends a project with the membership, while the stream is open", async () => {
    const stream = await open(bearer("peer"));
    await rename("first");
    await until(() => versions(stream, "first").length === 1);
    expect(
      await removeProjectMember(
        accountActor(ids.agent),
        projects.first,
        ids.peer,
      ),
    ).toEqual({ status: "removed" });
    await until(() =>
      changes(stream).some(
        ({ kind, id }) => kind === "access_lost" && id === projects.first,
      ),
    );
    const known = changes(stream).length;
    await rename("first");
    const version = await rename("second");
    // The later change is there, so the earlier one is not merely late.
    await until(() => versions(stream, "second").includes(version));
    expect(
      changes(stream)
        .slice(known)
        .map(({ projectId }) => projectId),
    ).toEqual([projects.second]);
    expect(stream.closed).toBe(false);
    await addPeer("first");
    await until(() =>
      changes(stream).some(({ kind }) => kind === "access_gained"),
    );
  });

  it("does not exist for a stranger and is closed without credentials", async () => {
    const { events } = await open(bearer("peer"));
    const signal = AbortSignal.timeout(30_000);
    for (const [headers, where, status, code] of [
      [bearer("outsider"), {}, 404, "not_found"],
      [bearer("outsider"), { after: events[0]!.id }, 404, "not_found"],
      [{}, {}, 401, "unauthenticated"],
      [
        bearer("outsider"),
        { workspace: ws.other, lastEventId: events[0]!.id },
        400,
        "invalid_request",
      ],
    ] as const) {
      const response = await request(headers, where, signal);
      expect(response.status).toBe(status);
      expect((await response.json()).error.code).toBe(code);
    }
  });

  it("stays within the restriction of a token", async () => {
    const stream = await open(bearer("limited"));
    await rename("first");
    const version = await rename("second");
    await until(() => changes(stream).length > 0);
    expect(changes(stream)).toMatchObject([
      { projectId: projects.second, version },
    ]);
  });

  it("ends with the session and with the token", async () => {
    const cookie = sessionCookie();
    const session = await open({ Cookie: cookie });
    const token = await open(bearer("revoked"));
    const other = await open(bearer("peer"));
    const response = await fetch(new URL("/api/auth/sign-out", baseUrl), {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: new URL(baseUrl).origin,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(response.status, await response.text()).toBe(200);
    const end = { event: "end", data: { reason: "unauthenticated" } };
    expect(await ending(session)).toEqual(end);
    expect(token.closed).toBe(false);
    psql(
      "postgres",
      `UPDATE app.api_token SET revoked_at = now() WHERE token_hash = '${tokens.revoked.hash}'`,
    );
    expect(await ending(token)).toEqual(end);

    // Only what lost its credentials ends, although all belong to one account.
    const version = await rename("first");
    await until(() => versions(other, "first").includes(version));
    expect(other.closed).toBe(false);
  });

  it("tells a client whose cursor has expired and goes on", async () => {
    const { events } = await open(bearer("peer"));
    await rename("first");
    // What the daily cleanup does with old entries.
    psqlSession(
      "postgres",
      `UPDATE app.change_head SET removed_through = last_seq WHERE workspace_id = '${ws.main}';
DELETE FROM app.change WHERE workspace_id = '${ws.main}';`,
    );
    const stream = await open(bearer("peer"), { after: events[0]!.id });
    expect(stream.events[0]).toEqual({
      event: "expired",
      id: expect.any(String),
      data: {},
    });
    const version = await rename("first");
    await until(() => changes(stream).length > 0);
    expect(versions(stream, "first")).toEqual([version]);
    // The new cursor counts.
    const again = await open(bearer("peer"), { after: stream.events[0]!.id });
    await until(() => changes(again).length > 0);
    expect(versions(again, "first")).toEqual([version]);
  });

  it("holds no connection of the pool, however many are open", async () => {
    // The pool has ten, and a token may send ten requests at the same time.
    const session = { Cookie: sessionCookie() };
    const many = await Promise.all(
      Array.from({ length: 15 }, () => open(session)),
    );
    const answers = await Promise.all(
      Array.from({ length: 10 }, () =>
        fetch(new URL("/api/v1/workspaces", baseUrl), {
          headers: bearer("agent"),
          signal: AbortSignal.timeout(30_000),
        }),
      ),
    );
    expect(answers.map(({ status }) => status)).toEqual(Array(10).fill(200));
    const version = await rename("second");
    for (const stream of many) {
      await until(() => versions(stream, "second").includes(version));
    }
  });

  it("ends a stream over the limit of a token, but none of the account", async () => {
    const refused = {
      event: "end",
      data: { reason: "too_many_streams" },
    };
    const held = await Promise.all(
      Array.from({ length: 10 }, () => open(bearer("full"))),
    );
    for (const { events } of held) expect(events[0]!.event).toBe("cursor");
    const over = await open(bearer("full"));
    expect(await ending(over)).toEqual(refused);
    expect(over.events).toHaveLength(1);
    for (const headers of [bearer("peer"), { Cookie: sessionCookie() }]) {
      expect((await open(headers)).events[0]!.event).toBe("cursor");
    }

    held[0]!.leave();
    // The server learns of it a moment later.
    const first = await waitFor(
      async () => (await open(bearer("full"))).events[0]!.event,
      (event) => event === "cursor",
      30_000,
      500,
    );
    expect(first).toBe("cursor");
  });

  it("counts only the opening against the limit", async () => {
    const stream = await open(bearer("counted"));
    const token = `(SELECT id::text FROM app.api_token WHERE token_hash = '${tokens.counted.hash}')`;
    const counted = () =>
      psql(
        "postgres",
        `SELECT updated_at FROM app.rate_limit_counter WHERE key = 'token:' || ${token} || ':requests'`,
      );
    const opened = counted();
    expect(opened).not.toBe("");
    // An open stream is no running request either.
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.rate_limit_place WHERE key = 'token:' || ${token} || ':concurrent'`,
      ),
    ).toBe("0");
    for (const project of ["first", "second", "first"] as const) {
      const version = await rename(project);
      await until(() => versions(stream, project).includes(version));
    }
    expect(counted()).toBe(opened);
  });

  // Last, because peer does not come back.
  it("ends with the membership in the workspace", async () => {
    const stream = await open(bearer("peer"));
    const other = await open(bearer("agent"));
    psql(
      "postgres",
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.main}' AND user_id = '${ids.peer}'`,
    );
    expect(await ending(stream)).toEqual({
      event: "end",
      data: { reason: "access_lost" },
    });
    expect(changes(stream)).toContainEqual({
      type: "workspace",
      id: ws.main,
      projectId: null,
      kind: "access_lost",
      version: null,
    });
    expect(other.closed).toBe(false);
    const cursor = stream.events.findLast(({ id }) => id)!.id;
    const response = await request(
      bearer("peer"),
      { lastEventId: cursor },
      AbortSignal.timeout(30_000),
    );
    expect(response.status).toBe(404);
  });
});
