import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { BUILT_INS } from "@/lib/templates/built-in";
import { BUILT_IN_SETS, type SetEntry } from "@/lib/templates/built-in/sets";
import { beginWorkspace, getWorkspaceBegin } from "@/lib/workspaces/begin";
import { makeEntries } from "@/lib/workspaces/begin-job";
import { WORKSPACE_SETS } from "@/lib/workspaces/begin-rules";
import setupConverter from "../build-page-converter";
import { callByName, callWithValues } from "./forms";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  ok,
  role,
  setUp,
  signedIn,
  sql,
  tearDown,
  tokens,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, waitFor } from "./stack";

// What a new workspace begins with: all four choices of the instance admin, who learns nothing of what becomes of them,
// and the choice of the owners on the first page. The actions run over HTTP and the worker makes the rest, only what
// the operations answer runs through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const made: string[] = [];
const cookies: Partial<Record<Name, string>> = {};
const cookie = (who: Name) => (cookies[who] ??= signedIn(who));
const template = (id: string) => BUILT_INS.find((it) => it.id === id)!;
const names = (entries: SetEntry[]) =>
  entries
    .filter(({ into }) => !into)
    .map(({ id }) => template(id).name)
    .toSorted();

/** Through the form of the administration. The outsider becomes the owner. */
async function create(set?: string) {
  const name = `Beginn ${randomUUID()}`;
  const email = sql(
    `SELECT email FROM app.auth_user WHERE id = '${ids.outsider}'`,
  );
  const answer = await callByName(
    "createWorkspaceAction",
    "/admin",
    cookie("instance"),
    [
      ["workspaceName", name],
      ["ownerEmail", email],
      ...(set === undefined ? [] : [["begin", set] as [string, string]]),
    ],
  );
  const id = sql(`SELECT id FROM app.workspace WHERE name = '${name}'`);
  expect(id, answer).not.toBe("");
  made.push(id);
  return { id, answer };
}
/** Without anything, with the outsider as its owner and more members. */
function emptyWorkspace(members: Partial<Record<Name, string>> = {}): string {
  const id = randomUUID();
  made.push(id);
  admin(`INSERT INTO app.workspace (id, name) VALUES ('${id}', 'Beginn ${id}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${Object.entries({ outsider: "owner", ...members })
    .map(([who, key]) => `('${id}', '${ids[who as Name]}', ${role(key!)})`)
    .join(", ")};`);
  return id;
}

const state = (id: string) =>
  sql(
    `SELECT concat_ws(' ', status, template_set, reason) FROM app.workspace_begin WHERE workspace_id = '${id}'`,
  );
const ended = (id: string) =>
  waitFor(
    async () => {
      // Nobody waits here for the time between two attempts.
      sql(
        "UPDATE app.job SET run_at = now() WHERE type = 'workspaces.begin' AND status = 'queued'",
      );
      return state(id);
    },
    (it) => !it.startsWith("pending"),
    180_000,
    500,
  );
const placesOf = (id: string) =>
  (
    JSON.parse(
      sql(`SELECT COALESCE(json_agg(name), '[]') FROM (
  SELECT name, workspace_id FROM app.project UNION ALL SELECT name, workspace_id FROM app.teamspace
  UNION ALL SELECT name, workspace_id FROM app.base) p WHERE workspace_id = '${id}'`),
    ) as string[]
  ).toSorted();
const count = (table: string, id: string, where = "true") =>
  Number(
    sql(
      `SELECT count(*) FROM app.${table} WHERE workspace_id = '${id}' AND ${where}`,
    ),
  );
const jobs = (id: string, status: string) =>
  sql(
    `SELECT count(*) FROM app.job WHERE type = 'workspaces.begin' AND payload ->> 'workspaceId' = '${id}' AND status = '${status}'`,
  );

const firstPage = (id: string) => `/workspaces/${id}/projekte`;
const see = (id: string, who: Name) =>
  fetch(new URL(firstPage(id), baseUrl), {
    headers: { Cookie: cookie(who) },
    redirect: "manual",
  });
const choose = (id: string, set: string | null, who: Name = "outsider") =>
  callWithValues("beginWorkspaceAction", firstPage(id), cookie(who), [id, set]);

beforeAll(() => {
  setUp();
});
afterAll(() => {
  if (made.length > 0) {
    const all = made.map((id) => `'${id}'`).join(",");
    admin(`DELETE FROM app.chat_channel WHERE workspace_id IN (${all});
DELETE FROM app.workspace WHERE id IN (${all});`);
  }
  tearDown();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a workspace that the instance admin creates", () => {
  it.each(WORKSPACE_SETS)(
    "has everything of the set %s in the name of its owner",
    async (set) => {
      const { id, answer } = await create(set);
      expect(await ended(id)).toBe(`done ${set}`);
      const entries = BUILT_IN_SETS[set];
      expect(placesOf(id)).toEqual(names(entries));
      const parts = entries.flatMap((entry) => template(entry.id).parts);
      for (const kind of ["page", "task", "board"] as const) {
        expect(count(kind, id), kind).toBe(
          parts.filter((part) => part.kind === kind).length,
        );
      }
      for (const table of ["page", "task", "board"]) {
        expect(
          count(table, id, `created_by IS DISTINCT FROM '${ids.outsider}'`),
          table,
        ).toBe(0);
      }
      expect(
        sql(
          `SELECT DISTINCT user_id FROM app.place_member WHERE workspace_id = '${id}'`,
        ),
      ).toBe(ids.outsider);

      const page = await (await see(id, "outsider")).text();
      expect(page).not.toContain("Womit beginnen?");
      expect(page).toContain(names(entries)[0]);

      // The instance admin hears that there is a workspace, and nothing of what is in it.
      expect(answer).toContain("Der Workspace beginnt mit");
      expect(answer).not.toMatch(
        /Unternehmenshandbuch|Softwareprojekt|Privates Vorhaben/,
      );
      expect((await see(id, "instance")).status).toBe(404);
      expect(await getWorkspaceBegin(actor("instance"), id)).toBeNull();
      expect(
        sql(
          `SELECT string_agg(concat(action, details), ',') FROM app.account_event WHERE workspace_id = '${id}'`,
        ),
      ).toBe("workspace_created");
    },
    200_000,
  );

  it.each([undefined, "", "everything"])(
    "is empty with the choice %j, and the owner is offered one",
    async (set) => {
      const { id, answer } = await create(set);
      expect(state(id)).toBe("");
      expect(jobs(id, "queued")).toBe("0");
      expect(answer).not.toContain("Der Workspace beginnt mit");
      expect(await (await see(id, "outsider")).text()).toContain(
        "Womit beginnen?",
      );
      expect(placesOf(id)).toEqual([]);
    },
  );

  it("is closed to the instance admin from then on", async () => {
    const { id } = await create();
    expect(await beginWorkspace(actor("instance"), id, "team")).toEqual({
      status: "forbidden",
    });
    await choose(id, "team", "instance");
    expect(state(id)).toBe("");
    for (const statement of [
      `SELECT app.order_workspace_begin('${id}', 'team');`,
      `SELECT app.close_workspace_begin('${id}');`,
    ]) {
      expect(acting("instance", statement)).toContain("only an owner");
    }
    expect(acting("instance", `SELECT app.workspace_is_empty('${id}');`)).toBe(
      "f",
    );
    await beginWorkspace(actor("outsider"), id, null);
    const rows = "SELECT count(*) FROM app.workspace_begin";
    expect(acting("outsider", `${rows} WHERE workspace_id = '${id}';`)).toBe(
      "1",
    );
    expect(acting("instance", `${rows};`)).toBe("0");
    for (const statement of [
      `INSERT INTO app.workspace_begin (workspace_id, status) VALUES ('${ws.own}', 'closed');`,
      "UPDATE app.workspace_begin SET status = 'closed';",
      "DELETE FROM app.workspace_begin;",
    ]) {
      expect(acting("outsider", statement)).toContain("permission denied");
    }
  });
});

describe("the choice of an owner", () => {
  it("makes one set of several clicks, also of two owners, and nothing again for a repeated job", async () => {
    const id = emptyWorkspace({ friend: "owner" });
    await Promise.all([
      choose(id, "private"),
      choose(id, "company", "friend"),
      choose(id, "private"),
    ]);
    const end = await ended(id);
    const set = end.split(" ")[1] as (typeof WORKSPACE_SETS)[number];
    expect(["done private", "done company"]).toContain(end);
    expect(placesOf(id)).toEqual(names(BUILT_IN_SETS[set]));

    sql(`INSERT INTO app.job (type, payload, max_attempts) SELECT type, payload, 3 FROM app.job
  WHERE type = 'workspaces.begin' AND payload ->> 'workspaceId' = '${id}'`);
    expect(
      await waitFor(
        async () => jobs(id, "done"),
        (done) => done === "2",
        60_000,
        500,
      ),
    ).toBe("2");
    // From a page that was open all the time.
    expect(await beginWorkspace(actor("friend"), id, "team")).toEqual({
      status: "unavailable",
    });
    expect(state(id)).toBe(end);
    expect(placesOf(id)).toEqual(names(BUILT_IN_SETS[set]));
  }, 300_000);

  it("leaves nothing after a failure, says so to the owners alone, and works again", async () => {
    const id = emptyWorkspace({ admin: "admin" });
    const trigger = `test_refuse_${id.slice(0, 8)}`;
    // The teamspace of the set comes in front of its project.
    admin(`CREATE FUNCTION app.${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'stuck'; END $$;
CREATE TRIGGER ${trigger} BEFORE INSERT ON app.project
  FOR EACH ROW WHEN (NEW.workspace_id = '${id}') EXECUTE FUNCTION app.${trigger}();`);
    try {
      await choose(id, "team");
      expect(await getWorkspaceBegin(actor("outsider"), id)).toEqual({
        status: "pending",
        set: "team",
      });
      expect(await ended(id)).toBe("failed team internal");
      expect(placesOf(id)).toEqual([]);
      expect(await getWorkspaceBegin(actor("outsider"), id)).toEqual({
        ...{ status: "failed", set: "team", reason: "internal" },
      });
      expect(await (await see(id, "outsider")).text()).toContain(
        "Erneut versuchen",
      );
      expect(await getWorkspaceBegin(actor("admin"), id)).toBeNull();
      // The overview of the instance counts failed jobs.
      expect(jobs(id, "failed")).toBe("0");
    } finally {
      admin(`DROP FUNCTION app.${trigger}() CASCADE;`);
    }
    await choose(id, "team");
    expect(await ended(id)).toBe("done team");
    expect(placesOf(id)).toEqual(names(BUILT_IN_SETS.team));
  }, 400_000);

  it("is for owners in person, while there is nothing but personal areas and trash", async () => {
    const others = { admin: "admin", member: "member", guest: "guest" };
    const id = emptyWorkspace({ friend: "owner", ...others });
    const seen = (who: Name) => getWorkspaceBegin(actor(who), id);
    await ok(call("outsider", "PUT", `/workspaces/${id}/personal-area`));
    for (const who of ["outsider", "friend"] as const) {
      expect(await seen(who), who).toEqual({ status: "open" });
    }
    for (const who of ["admin", "member", "guest", "colleague"] as const) {
      expect(await seen(who), who).toBeNull();
      expect(await beginWorkspace(actor(who), id, "team"), who).toEqual({
        status: "forbidden",
      });
    }
    expect(await (await see(id, "admin")).text()).not.toContain(
      "Womit beginnen?",
    );
    const byToken = {
      ...actor("outsider"),
      tokenId: sql(
        `SELECT id FROM app.api_token WHERE token_hash = '${tokens.outsider.hash}'`,
      ),
    };
    expect(await getWorkspaceBegin(byToken, id)).toBeNull();
    expect(await beginWorkspace(byToken, id, "team")).toEqual({
      status: "forbidden",
    });
    expect(state(id)).toBe("");

    const teamspace = randomUUID();
    admin(
      `INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${id}', 'Handbuch');`,
    );
    expect(await seen("outsider")).toBeNull();
    expect(await beginWorkspace(actor("outsider"), id, "team")).toEqual({
      status: "unavailable",
    });
    admin(
      `INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${teamspace}', '${id}', 'teamspace');`,
    );
    expect(await seen("outsider")).toEqual({ status: "open" });

    // Closed by one, closed for all.
    await choose(id, null, "friend");
    expect(state(id)).toBe("closed");
    expect(await seen("outsider")).toBeNull();
    expect(await (await see(id, "outsider")).text()).not.toContain(
      "Womit beginnen?",
    );
  });

  it("passes over what the workspace has switched off", async () => {
    const id = emptyWorkspace();
    const [first, ...rest] = BUILT_IN_SETS.team;
    const off = (entries: SetEntry[]) =>
      admin(`INSERT INTO app.built_in_template_off (workspace_id, template_id) VALUES
  ${entries.map((entry) => `('${id}', '${entry.id}')`).join(", ")};`);
    off([first!, ...rest]);
    await choose(id, "team");
    expect(await ended(id)).toBe("failed team templates_off");
    admin(
      `DELETE FROM app.built_in_template_off WHERE workspace_id = '${id}' AND template_id <> '${first!.id}';`,
    );
    await choose(id, "team");
    expect(await ended(id)).toBe("done team");
    expect(placesOf(id)).toEqual(names(rest));
  }, 200_000);

  it("ends for whoever is no owner any more, and when no job is left", async () => {
    const id = emptyWorkspace({ member: "member" });
    const order = {
      ...{ actor: actor("member"), workspaceId: id, orderId: randomUUID() },
    };
    admin(`BEGIN;
INSERT INTO app.workspace_begin (workspace_id, template_set, status, order_id) VALUES ('${id}', 'team', 'pending', '${order.orderId}');
INSERT INTO app.job (type, payload, max_attempts) VALUES ('workspaces.begin', '${JSON.stringify(order)}', 3);
COMMIT;`);
    expect(await ended(id)).toBe("failed team internal");
    expect(placesOf(id)).toEqual([]);

    admin(`BEGIN;
UPDATE app.workspace_begin SET status = 'pending', reason = NULL, order_id = gen_random_uuid() WHERE workspace_id = '${id}';
SELECT app.clean_workspace_begins();
COMMIT;`);
    expect(state(id)).toBe("failed team internal");
  }, 200_000);
});

it("puts a template into the place of another one of the set", async () => {
  setupConverter();
  vi.stubEnv("PUBLIC_URL", baseUrl);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  const id = emptyWorkspace();
  const place = BUILT_IN_SETS.team.find(
    (entry) => template(entry.id).kind === "teamspace",
  )!;
  const page = BUILT_INS.find(({ kind }) => kind === "page")!;
  const order = {
    actor: actor("outsider"),
    workspaceId: id,
    orderId: randomUUID(),
  };
  admin(
    `INSERT INTO app.workspace_begin (workspace_id, template_set, status, order_id) VALUES ('${id}', 'team', 'pending', '${order.orderId}');`,
  );
  const entries = [place, { id: page.id, into: place.id }];
  await makeEntries(order, entries);
  await makeEntries(order, entries);
  expect(state(id)).toBe("done team");
  expect(placesOf(id)).toEqual([template(place.id).name]);
  expect(count("page", id, `title = '${page.parts[0]!.title}'`)).toBe(1);
}, 200_000);
