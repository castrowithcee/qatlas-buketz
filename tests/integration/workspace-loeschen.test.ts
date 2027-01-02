import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listNotifications } from "@/lib/notifications";
import { listAllWorkspaces, listDeletedWorkspaces } from "@/lib/workspaces";
import {
  acting,
  actor,
  admin,
  as,
  call,
  ids,
  newPage,
  ok,
  setRole,
  sql,
  team,
  tokens,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, filesScanned, psqlSession, waitFor } from "./stack";
import {
  bringBack,
  cookies,
  near,
  remove,
  setUpDeletion,
  stranger,
  tearDownDeletion,
  tokenActor,
  whileDeleted,
} from "./workspace-loeschen-daten";
import { RULE_COLUMNS, ruleValues } from "./rule-samples";

// Deleting a workspace and taking it back: who may, who reaches what of it before, while and after it, and
// what the worker leaves alone. The operations run against the runtime role through psql-db.ts, the rest is
// asked over HTTP. What needs no account is in workspace-loeschen-oeffentlich.test.ts, open connections are in
// workspace-loeschen-live.test.ts. The code itself is checked in src/lib/auth/attempts.test.ts.
vi.mock("@/lib/db", () => import("./psql-db"));
/** Done once, right after somebody was asked for the right to do something in the workspace. */
const afterRight = vi.hoisted(() => ({
  work: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("@/lib/permissions", async (original) => {
  const actual = await original<typeof import("@/lib/permissions")>();
  return {
    ...actual,
    clientWorkspaceAdministrationDenied: async (
      ...asked: Parameters<typeof actual.clientWorkspaceAdministrationDenied>
    ) => {
      const denied = await actual.clientWorkspaceAdministrationDenied(...asked);
      const { work } = afterRight;
      afterRight.work = undefined;
      await work?.();
      return denied;
    },
  };
});
vi.mock("@/lib/auth/access", () => {
  const session = (headers: Headers) => ({
    user: { id: headers.get("x-account") },
  });
  return {
    getSessionFor: async (headers: Headers) =>
      headers.has("x-account") ? session(headers) : null,
    checkInstanceAdmin: async (headers: Headers) => ({
      ok: true,
      session: session(headers),
    }),
  };
});
vi.mock("@/lib/auth/confirm-code", () => ({
  confirmTotpCode: async (_: Headers, code: string) => ({
    status: code === "123456" ? "confirmed" : "wrong_code",
  }),
}));

const made = { page: "", board: "", file: "", area: "", note: "" };
const isDeleted = () =>
  sql(
    `SELECT count(*) FROM app.deleted_workspace WHERE workspace_id = '${ws.own}'`,
  ) === "1";
/** Moves the deletion that many days into the past. */
const age = (days: number) =>
  admin(
    `UPDATE app.deleted_workspace SET deleted_at = now() - interval '${days} days' WHERE workspace_id = '${ws.own}';`,
  );
const visit = (who: Name, path: string) =>
  status(
    fetch(new URL(path, baseUrl), {
      headers: { Cookie: cookies[who] },
      redirect: "manual",
    }),
  );

/** Everything that is read in the workspace: its lists, each kind of object, files, exports and trash. */
const reads = () => {
  const { project, teamspace, base, page, task, file } = team;
  const inWorkspace = [
    "projects",
    "teamspaces",
    "bases",
    "boards",
    "tasks",
    "task-counts?groupBy=status",
    "file-entries",
    "fields",
    "groups",
    "roles",
    "symbols",
    "synonyms",
    "shared-pages",
    "personal-areas",
    "apps",
    "changes",
    "export",
  ].map((list) => `/workspaces/${ws.own}/${list}`);
  return [
    ...inWorkspace,
    `/projects/${project}`,
    `/projects/${project}/tasks`,
    `/projects/${project}/export/tasks`,
    `/projects/${project}/export/pages`,
    `/projects/${project}/trash/tasks`,
    `/tasks/${task}`,
    `/tasks/${task}/comments`,
    `/teamspaces/${teamspace}`,
    `/teamspaces/${teamspace}/pages`,
    `/teamspaces/${teamspace}/export/archive`,
    `/pages/${page}`,
    `/pages/${made.page}/content`,
    `/pages/${made.page}/versions`,
    `/pages/${made.page}/export`,
    `/bases/${base}`,
    `/bases/${base}/tables`,
    `/boards/${made.board}`,
    `/boards/${made.board}/svg`,
    `/files/${file}`,
    `/files/${made.file}`,
    `/files/${made.file}/content`,
  ];
};
/** Only of the member, whose area it is. */
const ownReads = () => [
  `/personal-areas/${made.area}`,
  `/personal-areas/${made.area}/pages`,
  `/pages/${made.note}`,
];
/** Only over a session. */
const visits = () => [
  `/workspaces/${ws.own}/projekte`,
  `/workspaces/${ws.own}/projekte/${team.project}`,
  `/workspaces/${ws.own}/wissen/${team.teamspace}/seiten/${made.page}`,
  `/api/v1/workspaces/${ws.own}/trash/places`,
  `/api/v1/files/${made.file}/content`,
];

/** Two members, one of them an owner, the owner of another workspace and the instance admin. */
const asked = ["owner", "member", "outsider", "instance"] as const;
/** Reads the answer to its end, or an export would go on. */
async function status(response: Promise<Response>): Promise<number> {
  const answer = await response;
  await answer.arrayBuffer();
  return answer.status;
}
/** What each of them gets, by address. */
async function answers(): Promise<Record<string, number>> {
  const found: Record<string, number> = {};
  for (const path of reads()) {
    for (const who of asked) {
      found[`${who} ${path}`] = await status(call(who, "GET", path));
    }
    found[`stranger ${path}`] = await status(call(stranger.token, "GET", path));
  }
  for (const path of ownReads()) {
    found[`member ${path}`] = await status(call("member", "GET", path));
  }
  for (const path of visits()) {
    for (const who of ["owner", "member", "outsider"] as const) {
      found[`${who} visits ${path}`] = await visit(who, path);
    }
  }
  return found;
}

beforeAll(async () => {
  setUpDeletion();
  const page = await ok(
    call(
      "member",
      "POST",
      `/teamspaces/${team.teamspace}/pages`,
      newPage("Oboe", "Ein Satz über Oboen."),
    ),
    201,
  );
  const board = await ok(
    call("member", "POST", `/projects/${team.project}/boards`, {
      name: "Skizze",
    }),
    201,
  );
  const file = await ok(
    call(
      "member",
      "POST",
      `/projects/${team.project}/files?name=notiz.txt`,
      "Inhalt",
    ),
    201,
  );
  const area = await ok(
    call("member", "PUT", `/workspaces/${ws.own}/personal-area`),
  );
  const note = await ok(
    call(
      "member",
      "POST",
      `/personal-areas/${area.id}/pages`,
      newPage("Für mich"),
    ),
    201,
  );
  Object.assign(made, {
    page: page.id,
    board: board.id,
    file: file.id,
    area: area.id,
    note: note.id,
  });
  // Until then nobody but who uploaded it sees the file, and nothing is found.
  await filesScanned(ws.own);
  const indexed = await waitFor(
    async () =>
      sql(
        `SELECT count(*) FROM app.search_entry WHERE object_id = '${page.id}'`,
      ),
    (count) => count === "1",
    30_000,
    200,
  );
  expect(indexed).toBe("1");
});
afterAll(tearDownDeletion);

describe("deleting a workspace", () => {
  it("is for an owner in person, with its name and a code", async () => {
    for (const [who, expected] of [
      ["member", "forbidden"],
      ["admin", "forbidden"],
      ["guest", "forbidden"],
      ["outsider", "not_found"],
      ["instance", "not_found"],
    ] as const) {
      expect(await remove(who), who).toEqual({ status: expected });
    }
    const attempt = (headers: Headers) => remove("owner", { headers });
    expect(await attempt(new Headers())).toEqual({ status: "unauthenticated" });
    const bearer = as("owner");
    bearer.set("Authorization", `Bearer ${tokens.owner.token}`);
    expect(await attempt(bearer)).toEqual({ status: "token_not_allowed" });
    const stray = new Headers({ "x-account": stranger.id });
    expect(await attempt(stray)).toEqual({ status: "not_found" });

    const name = sql(`SELECT name FROM app.workspace WHERE id = '${ws.own}'`);
    for (const wrong of ["", name.toLowerCase(), `${name} `]) {
      expect(await remove("owner", { name: wrong })).toEqual({
        status: "name_mismatch",
      });
    }
    expect(await remove("owner", { code: "000000" })).toEqual({
      status: "wrong_code",
    });
    const secondFactor = (on: boolean) =>
      admin(
        `UPDATE app.auth_two_factor SET verified = ${on} WHERE user_id = '${ids.owner}';`,
      );
    secondFactor(false);
    expect(await remove("owner")).toEqual({ status: "totp_required" });
    secondFactor(true);
    expect(isDeleted()).toBe(false);
  });

  it("is refused by the database as well, whatever the app asks", () => {
    const name = sql(`SELECT name FROM app.workspace WHERE id = '${ws.own}'`);
    const ask = `SELECT app.delete_workspace('${ws.own}', '${name}');`;
    expect(acting("member", ask)).toBe("forbidden");
    expect(acting("outsider", ask)).toBe("not_found");
    expect(acting("instance", ask)).toBe("not_found");
    const token = tokenActor("owner").tokenId;
    expect(
      acting(
        "owner",
        `SELECT set_config('buketz.acting_token', '${token}', true) \\g /dev/null
${ask}`,
      ),
    ).toBe("forbidden");
    for (const who of ["owner", "instance"] as const) {
      for (const write of [
        `INSERT INTO app.deleted_workspace (workspace_id) VALUES ('${ws.own}');`,
        "UPDATE app.deleted_workspace SET deleted_at = now();",
        "DELETE FROM app.deleted_workspace;",
      ]) {
        expect(acting(who, write)).toContain("permission denied");
      }
    }
    expect(psqlSession("buketz_app", ask)).toBe("not_found");
    expect(isDeleted()).toBe(false);
  });

  it("happens once, also when two owners do it at the same time", async () => {
    const statuses = (results: { status: string }[]) =>
      results.map((it) => it.status).toSorted();
    const [deleted, refused] = statuses(
      await Promise.all([remove("owner"), remove("colleague")]),
    );
    expect(deleted).toBe("deleted");
    // Forbidden if it goes between the two questions whether this is a member and what it may do.
    expect(["forbidden", "not_found"]).toContain(refused);
    expect(
      statuses(await Promise.all([bringBack("owner"), bringBack("colleague")])),
    ).toEqual(["not_found", "restored"]);
    expect(isDeleted()).toBe(false);
  });

  it("does not blame the name when it goes before the name is read", async () => {
    afterRight.work = async () => {
      expect(await remove("colleague")).toEqual({ status: "deleted" });
    };
    expect(await remove("owner")).toEqual({ status: "not_found" });
    expect(await bringBack()).toEqual({ status: "restored" });
  });
});

describe("a deleted workspace", () => {
  it("is out of reach for everybody, and back as it was", async () => {
    const before = await answers();
    // Each way was really open to somebody, and to nobody from outside.
    for (const path of [...reads(), ...ownReads()]) {
      expect(before[`member ${path}`], path).toBe(200);
    }
    for (const path of visits()) {
      expect(before[`member visits ${path}`], path).toBe(200);
      expect(before[`owner visits ${path}`], path).toBe(200);
      expect(before[`outsider visits ${path}`], path).toBe(404);
    }
    for (const path of reads()) {
      expect(before[`outsider ${path}`], path).toBe(404);
      expect(before[`stranger ${path}`], path).toBe(404);
    }

    const meanwhile = await whileDeleted(answers);
    expect(
      Object.entries(meanwhile).filter(([, code]) => code !== 404),
    ).toEqual([]);
    expect(await answers()).toEqual(before);
  });

  it("takes nothing, and is in no list and no search", async () => {
    const lists = async (who: Name) => {
      const own = await ok<{ data: { id: string }[] }>(
        call(who, "GET", "/workspaces"),
      );
      const search = await ok<{ data: unknown[] }>(
        call(who, "GET", "/search?q=Oboe"),
      );
      return {
        workspaces: own.data.map(({ id }) => id).toSorted(),
        hits: search.data.length,
      };
    };
    const both = [ws.own, near.id].toSorted();
    expect(await lists("member")).toEqual({ workspaces: both, hits: 1 });
    await whileDeleted(async () => {
      for (const who of ["owner", "member"] as const) {
        expect(await lists(who)).toEqual({ workspaces: [near.id], hits: 0 });
      }
      const writes = [
        ["POST", `/projects/${team.project}/tasks`, { title: "Nein" }],
        ["POST", `/tasks/${team.task}/comments`, { body: "Nein" }],
        ["POST", `/tasks/${team.task}/claim`, {}],
        ["POST", `/projects/${team.project}/files?name=nein.txt`, "Nein"],
        ["POST", `/projects/${team.project}/boards`, { name: "Nein" }],
        [
          "POST",
          `/teamspaces/${team.teamspace}/pages`,
          newPage("Nein", "Nein"),
        ],
        ["PUT", `/workspaces/${ws.own}/personal-area`, undefined],
      ] as const;
      for (const [method, path, body] of writes) {
        const answer = await status(
          call("member", method, path, body as object | undefined),
        );
        expect(answer, `${method} ${path}`).toBe(404);
      }
    });
    expect(await lists("member")).toEqual({ workspaces: both, hits: 1 });
  });

  it("leaves the workspace beside it alone", async () => {
    const look = async () => [
      await status(call("member", "GET", `/projects/${near.project}`)),
      await status(call("owner", "GET", `/tasks/${near.task}`)),
      await visit("member", `/workspaces/${near.id}/projekte`),
    ];
    await whileDeleted(async () =>
      expect(await look()).toEqual([200, 200, 200]),
    );
    // Nobody takes back what is not deleted.
    expect(await bringBack("owner", near.id)).toEqual({ status: "not_found" });
  });

  it("is told to its owners alone, who can take it back", async () => {
    const listed = async (n: Name) =>
      (await listDeletedWorkspaces(actor(n))).map(({ id }) => id);
    expect(await listed("owner")).toEqual([]);
    expect(await remove()).toEqual({ status: "deleted" });
    const [entry] = await listDeletedWorkspaces(actor("colleague"));
    expect(entry).toEqual({
      id: ws.own,
      name: sql(`SELECT name FROM app.workspace WHERE id = '${ws.own}'`),
      deletedAt: expect.any(String),
      restorableUntil: expect.any(String),
    });
    expect(
      Date.parse(entry!.restorableUntil) - Date.parse(entry!.deletedAt),
    ).toBe(30 * 24 * 3_600_000);
    for (const who of ["member", "admin", "outsider", "instance"] as const) {
      expect(await listed(who), who).toEqual([]);
      expect(await bringBack(who), who).toEqual({ status: "not_found" });
      expect(
        acting(who, "SELECT count(*) FROM app.own_deleted_workspaces();"),
      ).toBe("0");
    }
    expect(await listDeletedWorkspaces(tokenActor("owner"))).toEqual([]);
    const bearer = as("owner");
    bearer.set("Authorization", `Bearer ${tokens.owner.token}`);
    expect(await bringBack("owner", ws.own, bearer)).toEqual({
      status: "token_not_allowed",
    });

    // The instance admin sees that it is so and can do nothing about it.
    const overview = await listAllWorkspaces(as("instance"));
    if (overview.status !== "ok") throw new Error(overview.status);
    const deletionOf = (id: string) =>
      overview.workspaces.find((it) => it.id === id)?.deletion;
    expect(deletionOf(ws.own)).toEqual({
      at: entry!.deletedAt,
      until: entry!.restorableUntil,
    });
    expect(deletionOf(near.id)).toBeNull();
    // A deleted workspace keeps its members until it is gone for good.
    expect(
      overview.workspaces.find((it) => it.id === ws.own)!.members,
    ).toBeGreaterThan(0);
    expect(
      acting("member", "SELECT count(*) FROM app.deleted_workspace;"),
    ).toBe("0");
    expect(await bringBack("colleague")).toEqual({ status: "restored" });
  });

  it("comes back only until its time is over and nothing of it is gone", async () => {
    expect(await remove()).toEqual({ status: "deleted" });
    age(31);
    expect(await bringBack()).toEqual({ status: "expired" });
    expect(await listDeletedWorkspaces(actor("owner"))).toEqual([]);
    age(29);
    const purge = (at: string) =>
      admin(
        `UPDATE app.deleted_workspace SET purge_started_at = ${at} WHERE workspace_id = '${ws.own}';`,
      );
    purge("now()");
    expect(await bringBack()).toEqual({ status: "expired" });
    purge("NULL");
    expect(await bringBack()).toEqual({ status: "restored" });
  });

  it("is told to every owner as a notice, which does not reach others or tokens", async () => {
    const about = async (n: Name, who = actor(n)) =>
      (await listNotifications(who, { limit: 50, after: null })).items.filter(
        ({ workspaceId }) => workspaceId === ws.own,
      );
    expect(await remove()).toEqual({ status: "deleted" });
    for (const who of ["owner", "colleague"] as const) {
      expect(await about(who), who).toMatchObject([
        {
          event: "workspace_deleted",
          actor: { account: { id: ids.owner } },
          workspace: { restorableUntil: expect.any(String) },
        },
      ]);
    }
    for (const who of ["member", "admin", "outsider", "instance"] as const) {
      expect(await about(who), who).toEqual([]);
    }
    expect(await about("owner", tokenActor("owner"))).toEqual([]);
    expect(await bringBack()).toEqual({ status: "restored" });
    for (const who of ["owner", "colleague"] as const) {
      expect(await about(who), who).toMatchObject([
        {
          event: "workspace_restored",
          actor: { account: { id: ids.colleague } },
        },
      ]);
    }
    expect(await about("member")).toEqual([]);
  });

  it("is in the log of the instance with who and when, and nothing else", () => {
    const rows = sql(
      `SELECT action || ' ' || actor_id || ' ' || (target_id IS NULL) FROM app.account_event
        WHERE workspace_id = '${ws.own}' ORDER BY id DESC LIMIT 2`,
    );
    expect(rows.split("\n")).toEqual([
      `workspace_restored ${ids.colleague} true`,
      `workspace_deleted ${ids.owner} true`,
    ]);
    const seen = "SELECT count(*) FROM app.account_event;";
    expect(acting("owner", seen)).toBe("0");
    expect(Number(acting("instance", seen))).toBeGreaterThan(1);
  });
});

describe("the worker and a deleted workspace", () => {
  const hook = randomUUID();
  const rule = randomUUID();
  /** Without an account and without a trace. */
  const asWorker = (statements: string) =>
    psqlSession("postgres", `BEGIN;\n${statements}\nROLLBACK;`)
      .split("\n")
      .at(-1);
  const deliveries = () =>
    sql(
      `SELECT string_agg(status, ',') FROM app.webhook_delivery WHERE webhook_id = '${hook}'`,
    );

  it("sends nothing, reminds nobody and gives up nothing", async () => {
    // An editor may have neither webhook nor rule: the worker would rightly pause them whenever the workspace is there.
    setRole("member", "project_manager", team.project);
    admin(`INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret)
  VALUES ('${hook}', '${ws.own}', '${team.project}', '${ids.member}', 'https://example.invalid/', '{task.created}', 'x');
INSERT INTO app.automation (id, workspace_id, place_id, account_id, ${RULE_COLUMNS})
  VALUES ('${rule}', '${ws.own}', '${team.project}', '${ids.member}', ${ruleValues({ trigger: { type: "task.created" }, action: { type: "notify", accountId: null } })});
UPDATE app.task SET assignee_id = '${ids.member}', deadline_date = CURRENT_DATE WHERE id IN ('${team.task}', '${near.task}');`);
    const reminded = () =>
      asWorker(`DELETE FROM app.deadline_told WHERE account_id = '${ids.member}';
SELECT app.tell_deadlines(CURRENT_DATE + interval '34 hours') \\g /dev/null
SELECT string_agg(DISTINCT workspace_id::text, ',') FROM app.notification
 WHERE account_id = '${ids.member}' AND event = 'deadline_overdue';`);
    const counted = () =>
      asWorker(`DELETE FROM app.workspace_usage WHERE workspace_id IN ('${ws.own}', '${near.id}');
SELECT string_agg(x::text, ',' ORDER BY x) FROM app.workspaces_with_usage_due() x
 WHERE x IN ('${ws.own}', '${near.id}');`);
    const both = [ws.own, near.id].toSorted().join(",");
    expect(reminded()).toBe(both);
    expect(counted()).toBe(both);

    await whileDeleted(async () => {
      expect(reminded()).toBe(near.id);
      expect(counted()).toBe(near.id);
      admin(`INSERT INTO app.webhook_delivery (webhook_id, workspace_id, event, payload)
  VALUES ('${hook}', '${ws.own}', 'task.created', '{}');
INSERT INTO app.automation_run (automation_id, workspace_id, object_type, object_id, occasion, happened_at)
  VALUES ('${rule}', '${ws.own}', 'task', '${team.task}', 'event:${randomUUID()}', now());`);
      expect(
        asWorker(
          `SELECT count(*) FROM app.next_webhook_delivery('${hook}', gen_random_uuid());`,
        ),
      ).toBe("0");
      expect(deliveries()).toBe("pending");
      // What looks after rules and webhooks takes nobody's right for lost.
      admin(`SELECT app.tend_automations(); SELECT app.tend_webhooks(); SELECT app.tend_departures();
SELECT app.tend_inspections(); SELECT app.end_invalid_public_bases(); SELECT app.end_lapsed_claims();`);
    });
    // Not made up for.
    expect(deliveries()).toBe("canceled");
    expect(
      sql(
        `SELECT string_agg(status || ' ' || reason, ',') FROM app.automation_run WHERE automation_id = '${rule}'`,
      ),
    ).toBe("canceled at_rest");
    expect(
      sql(
        `SELECT (SELECT paused_at IS NULL FROM app.webhook WHERE id = '${hook}') AND paused_at IS NULL FROM app.automation WHERE id = '${rule}'`,
      ),
    ).toBe("t");
    expect(reminded()).toBe(both);
  });

  it("goes on indexing, so that everything is found again", async () => {
    await whileDeleted(async () => {
      admin(
        `SELECT app.search_index(kind, ARRAY[id]) FROM (VALUES ('project', '${team.project}'::uuid), ('teamspace', '${team.teamspace}'), ('base', '${team.base}')) v (kind, id);`,
      );
    });
    expect(
      sql(
        `SELECT count(*) FROM app.search_entry WHERE object_id IN ('${team.project}', '${team.teamspace}', '${team.base}')`,
      ),
    ).toBe("3");
  });

  it("leaves the trash of places for later", async () => {
    const gone = randomUUID();
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${gone}', '${ws.own}', 'Weg');
INSERT INTO app.trashed_place (place_id, workspace_id, kind, deleted_by, deleted_at)
  VALUES ('${gone}', '${ws.own}', 'project', '${ids.owner}', now());`);
    const purged = () =>
      asWorker(`UPDATE app.trashed_place SET deleted_at = now() - interval '400 days' WHERE place_id = '${gone}';
SELECT app.purge_place('${gone}', 1000) \\g /dev/null
SELECT count(*) = 0 FROM app.project WHERE id = '${gone}';`);
    expect(purged()).toBe("t");
    await whileDeleted(async () => expect(purged()).toBe("f"));
  });
});

// Last, it takes the account outsider along.
describe("the only owner of a deleted workspace", () => {
  const byAdmin = (call: string) =>
    JSON.parse(acting("instance", `SELECT ${call};`)) as { status: string };

  it("does not hold up the end of the account, and nobody else gets the workspace", async () => {
    const lock = `app.lock_account('${ids.outsider}')`;
    const end = `app.delete_account('${ids.outsider}')`;
    expect(byAdmin(lock).status).toBe("last_holder");
    expect(byAdmin(end).status).toBe("last_holder");
    const own = { id: ws.other };
    expect(await remove("outsider", own)).toEqual({ status: "deleted" });
    expect(byAdmin(lock).status).toBe("locked");
    expect(byAdmin(end).status).toBe("deleted");
    // Both were rolled back: with the account there, the workspace comes back.
    expect(await bringBack("outsider", ws.other)).toEqual({
      status: "restored",
    });
    expect(byAdmin(lock).status).toBe("last_holder");

    expect(await remove("outsider", own)).toEqual({ status: "deleted" });
    psqlSession(
      "buketz_app",
      `BEGIN;
SELECT set_config('buketz.acting_account', '${ids.instance}', true) \\g /dev/null
SELECT ${end};
COMMIT;`,
    );
    // It ends with its time now. The instance admin appoints nobody in between.
    expect(
      sql(
        `SELECT count(m.user_id) || ' ' || count(d.workspace_id) FROM app.workspace w
           LEFT JOIN app.workspace_member m ON m.workspace_id = w.id
           LEFT JOIN app.deleted_workspace d ON d.workspace_id = w.id
          WHERE w.id = '${ws.other}'`,
      ),
    ).toBe("0 1");
    expect(
      acting(
        "instance",
        `INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  VALUES ('${ws.other}', '${ids.instance}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner'));`,
      ),
    ).toContain("row-level security");
  });
});
