import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getPublicAppSettings } from "@/lib/shares/public-apps";
import { getGuestSettings } from "@/lib/shares/guest-links";
import { sharePageWithAccount } from "@/lib/shares/manage";
import { getPublicSettings } from "@/lib/shares/publish";
import { createApiTokenValue } from "@/lib/tokens/token";
import { getExternalAccess } from "@/lib/workspaces/external-access";
import { getWorkspaceUsage, type WorkspaceUsage } from "@/lib/workspaces/usage";
import { baseUrl, psqlSession, waitFor } from "./stack";
import {
  actor,
  admin,
  area,
  by,
  calculate,
  calculateAgain,
  comments,
  completes,
  daysAgo,
  edits,
  ids,
  MB,
  newFile,
  newPage,
  page,
  place,
  setUp,
  sql,
  task,
  tearDown,
  tokens,
  ws,
  type Name,
} from "./uebersicht-workspace-daten";

vi.mock("@/lib/db", () => import("./psql-db"));

// What a workspace holds, stores and is used for. The tests build on each other: anna and ben work first, cara is the
// third one that every number needs.

async function usageFor(n: Name): Promise<WorkspaceUsage> {
  const result = await getWorkspaceUsage(actor(n), ws.own);
  if (result.status !== "ok" || !result.usage) {
    throw new Error(JSON.stringify(result));
  }
  return result.usage;
}
async function outsideFor(n: Name) {
  const result = await getExternalAccess(actor(n), ws.own);
  if (result.status !== "ok") throw new Error(result.status);
  return result.access;
}
const call = (token: string, workspace = ws.own) =>
  fetch(new URL(`/api/v1/workspaces/${workspace}/usage`, baseUrl), {
    headers: { Authorization: `Bearer ${token}` },
  });
async function refusal(answer: Promise<Response>) {
  const response = await answer;
  const { error } = (await response.json()) as { error: { code: string } };
  return `${response.status} ${error.code}`;
}
const kept = () =>
  JSON.parse(
    sql(
      `SELECT row_to_json(u) FROM app.workspace_usage u WHERE workspace_id = '${ws.own}'`,
    ),
  ) as Record<string, unknown>;

beforeAll(setUp);
afterAll(tearDown);

describe("a new workspace", () => {
  it("has no numbers before the worker has calculated it", async () => {
    // Nothing is calculated for a workspace that somebody holds, see app.refresh_workspace_usage.
    const seen = psqlSession(
      "postgres",
      `BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('workspace-usage:${ws.own}', 0)) \\g /dev/null
DELETE FROM app.workspace_usage WHERE workspace_id = '${ws.own}';
SELECT set_config('buketz.acting_account', '${ids.owner}', true) \\g /dev/null
SELECT app.read_workspace_usage('${ws.own}') IS NULL;
SELECT set_config('buketz.acting_account', '', true) \\g /dev/null
SELECT app.refresh_workspace_usage('${ws.own}') \\g /dev/null
COMMIT;`,
    );
    expect(seen).toBe("t");
  });
});

describe("holdings and storage", () => {
  it("match what the workspace holds, without personal areas and the trash", async () => {
    calculate("hour");
    const { counts, storage } = await usageFor("owner");
    expect(counts).toEqual({
      members: 7,
      guests: 1,
      projects: 1,
      archivedProjects: 1,
      pages: 1,
    });
    expect(storage).toEqual({
      totalBytes: 300 + 1080 + 500 + 5040 + 7,
      places: [
        {
          id: place.teamspace,
          kind: "teamspace",
          name: "Handbuch",
          bytes: 1080,
        },
        { id: place.base, kind: "base", name: "Lager", bytes: 500 },
        { id: place.project, kind: "project", name: "Projekt", bytes: 300 },
      ],
      hiddenPlacesBytes: 0,
      trashBytes: 5040,
      otherBytes: 7,
      chatBytes: 0,
      personalBytes: null,
      limitBytes: null,
    });
    // Every version of every file of the team, counted another way.
    expect(
      sql(`SELECT sum(v.size) FROM app.file_version v WHERE v.workspace_id = '${ws.own}' AND v.file_id IN (
  SELECT f.id FROM app.file f JOIN app.place p ON p.id = f.place_id WHERE p.kind <> 'personal' AND p.area_id IS NULL)`),
    ).toBe(String(300 + 40 + 5000 + 1000));
  });

  it("tell the limit of now to everybody who sees them", async () => {
    admin(
      `INSERT INTO app.workspace_storage_limit (workspace_id, max_bytes) VALUES ('${ws.own}', ${MB(500)});`,
    );
    for (const n of ["owner", "viewer"] as const) {
      expect((await usageFor(n)).storage.limitBytes).toBe(MB(500));
    }
    const { usage } = (await (await call(tokens.owner.token)).json()) as {
      usage: { storage: { limitBytes: number } };
    };
    expect(usage.storage.limitBytes).toBe(MB(500));
    admin(
      `DELETE FROM app.workspace_storage_limit WHERE workspace_id = '${ws.own}';`,
    );
  });

  it("name only the places the account sees, by the rights of now", async () => {
    const viewer = (await usageFor("viewer")).storage;
    expect(viewer).toMatchObject({ places: [], hiddenPlacesBytes: 1880 });
    const partly = (await usageFor("partly")).storage;
    expect(partly.places.map(({ name }) => name)).toEqual(["Projekt"]);
    expect(partly.hiddenPlacesBytes).toBe(1580);

    admin(`UPDATE app.project SET name = 'Umbenannt' WHERE id = '${place.project}';
INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${place.base}', '${ws.own}', 'base');`);
    const owner = (await usageFor("owner")).storage;
    expect(owner.places.map(({ name }) => name)).toEqual([
      "Handbuch",
      "Umbenannt",
    ]);
    expect(owner).toMatchObject({ hiddenPlacesBytes: 0, trashBytes: 5540 });
    admin(`DELETE FROM app.trashed_place WHERE place_id = '${place.base}';
DELETE FROM app.place_member WHERE user_id = '${ids.partly}';`);
    expect((await usageFor("partly")).storage).toEqual(viewer);
    expect(owner.totalBytes).toBe(viewer.totalBytes);
  });
});

describe("access", () => {
  it("needs the permission and a second factor, over the API too", async () => {
    const owner = await call(tokens.owner.token);
    expect(owner.status).toBe(200);
    expect(owner.headers.get("etag")).toBeNull();
    expect(await owner.json()).toEqual({
      usage: await usageFor("owner"),
      externalAccess: {
        externalAccounts: 1,
        publicLinks: 0,
        openInvitations: 0,
      },
    });
    expect(await (await call(tokens.viewer.token)).json()).toEqual({
      usage: await usageFor("viewer"),
      externalAccess: {
        externalAccounts: 1,
        publicLinks: 0,
        openInvitations: null,
      },
    });
    for (const [n, expected] of Object.entries({
      anna: "403 forbidden",
      guest: "403 forbidden",
      noTotp: "403 totp_required",
      outsider: "404 not_found",
      instance: "404 not_found",
    })) {
      expect(await refusal(call(tokens[n as Name].token)), n).toBe(expected);
    }
    expect(await refusal(call(tokens.owner.token, ws.other))).toBe(
      "404 not_found",
    );
    // Never calculated and not there look the same to others.
    expect(await refusal(call(tokens.owner.token, randomUUID()))).toBe(
      "404 not_found",
    );
  });

  it("ends for a token that is restricted to places", async () => {
    const single = createApiTokenValue();
    const whole = createApiTokenValue();
    admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.owner}', 'Ort', '${single.hash}', '${single.displayPrefix}', '{}', '{${place.project}}'),
  ('${ids.owner}', 'Workspace', '${whole.hash}', '${whole.displayPrefix}', '{${ws.own}}', '{}');`);
    expect(await refusal(call(single.token))).toBe("403 forbidden");
    expect((await call(whole.token)).status).toBe(200);
    admin(
      `DELETE FROM app.api_token WHERE token_hash IN ('${single.hash}', '${whole.hash}');`,
    );
  });

  it("leaves the app no way to the tables and to a calculation", () => {
    const as = (n: Name | null, statement: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${n ? ids[n] : ""}', true) \\g /dev/null
${statement};
ROLLBACK;`,
      );
    for (const statement of [
      "SELECT * FROM app.workspace_usage",
      "SELECT * FROM app.workspace_usage_place",
      "DELETE FROM app.workspace_usage",
      `SELECT * FROM app.stored_bytes('${ws.own}')`,
      `SELECT * FROM app.team_work('${ws.own}', '-infinity', 'infinity')`,
      `SELECT * FROM app.public_links('${ws.own}')`,
    ]) {
      expect(as("owner", statement), statement).toContain("permission denied");
      expect(as(null, statement), statement).toContain("permission denied");
    }
    for (const statement of [
      `SELECT app.refresh_workspace_usage('${ws.own}')`,
      "SELECT app.workspaces_with_usage_due()",
    ]) {
      expect(as("owner", statement)).toContain("only the worker does this");
    }
    for (const n of ["anna", "noTotp", "outsider", "instance", null] as const) {
      for (const read of ["read_workspace_usage", "read_external_access"]) {
        expect(as(n, `SELECT app.${read}('${ws.own}')`)).toContain(
          "may not see the usage",
        );
      }
    }
  });
});

describe("numbers about people", () => {
  const NOTHING = {
    activeMembers: null,
    completedTasks: null,
    editedPages: null,
    agentShare: null,
  };

  it("are missing altogether below three active members", async () => {
    // Too old, of today and in a personal area: none of it counts.
    admin(`${by("cara", comments(task.first, 32))}
${by("cara", comments(task.first, 0))}
${by("cara", comments(task.own, 3))}
${by("anna", comments(task.first, 3))}
${by("ben", completes(task.first, 3))}
${edits(page.first, "anna", 3)}`);
    calculate("week");
    const { activity } = await usageFor("owner");
    expect(activity).toMatchObject(NOTHING);
    const day = (offset: number) =>
      sql(`SELECT (now() AT TIME ZONE 'UTC')::date - ${offset}`);
    expect([activity.from, activity.to]).toEqual([day(30), day(1)]);
    expect(kept()).toMatchObject({
      active_members: null,
      completed_tasks: null,
      edited_pages: null,
      agent_share: null,
      personal_bytes: null,
    });
  });

  it("need three people each", async () => {
    const tell = async () => {
      calculate("week");
      return (await usageFor("viewer")).activity;
    };
    admin(by("cara", comments(task.second, 3)));
    expect(await tell()).toMatchObject({ ...NOTHING, activeMembers: 5 });

    admin(`${by("anna", completes(task.first, 4))}
${edits(page.first, "ben", 4)}`);
    expect(await tell()).toMatchObject({ ...NOTHING, activeMembers: 5 });
    admin(`${by("cara", completes(task.second, 5))}
${edits(page.second, "cara", 5)}`);
    expect(await tell()).toMatchObject({
      ...NOTHING,
      activeMembers: 5,
      completedTasks: 5,
      editedPages: 5,
    });

    // An agent counts as the person it acts for, and the others need three people too.
    admin(`${by("anna", comments(task.second, 6), true)}
${by("ben", comments(task.second, 6), true)}`);
    expect((await tell()).agentShare).toBeNull();
    admin(by("cara", comments(task.second, 6), true));
    const activity = await tell();
    // Everybody once per object and day: three by agents, and eight by anna, ben and cara themselves.
    expect(activity.agentShare).toBe(30);
  });

  it("count accesses of agents only from three people on", async () => {
    // Owner, viewer, partly, noTotp, anna, ben, cara and the guest have one each.
    expect((await usageFor("owner")).activity.agents).toBe(10);
    const others = (["owner", "viewer", "partly", "noTotp", "guest"] as const)
      .map((n) => `'${tokens[n].id}'`)
      .join(",");
    admin(
      `UPDATE app.api_token SET revoked_at = now() WHERE id IN (${others});
UPDATE app.api_token SET expires_at = now() WHERE id = '${tokens.anna.id}';`,
    );
    calculate("week");
    admin(
      `UPDATE app.api_token SET revoked_at = NULL, expires_at = NULL WHERE id IN (${others}, '${tokens.anna.id}');`,
    );
    expect((await usageFor("owner")).activity.agents).toBeNull();
    calculate("week");
    expect((await usageFor("owner")).activity.agents).toBe(10);
  });

  it("leave out personal areas, also what the team gets from there later", async () => {
    // The task was of anna alone when cara commented on it, and the page in the area of ben.
    const before = kept();
    const hidden = randomUUID();
    admin(`INSERT INTO app.task_project (task_id, project_id, workspace_id, created_at)
  VALUES ('${task.own}', '${place.project}', '${ws.own}', ${daysAgo(1)});
BEGIN;
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title)
    VALUES ('${hidden}', '${ws.own}', ${area("ben")}, 1, 'Privat')
  RETURNING id, workspace_id, title)
INSERT INTO app.page_version (page_id, workspace_id, number, title, content)
  SELECT id, workspace_id, 1, title, '' FROM added;
COMMIT;
${edits(hidden, "ben", 3)}
${by("ben", `UPDATE app.page SET place_id = '${place.teamspace}' WHERE id = '${hidden}';`)}`);
    const work = () =>
      sql(
        `SELECT count(*) FROM app.team_work('${ws.own}', ${daysAgo(31)}, now()) WHERE object_id IN ('${task.own}', '${hidden}')`,
      );
    expect(work()).toBe("0");
    calculate("week");
    expect(kept()).toMatchObject({
      active_members: before.active_members,
      edited_pages: before.edited_pages,
      agent_share: before.agent_share,
      pages: Number(before.pages) + 1,
    });
    admin(by("ben", comments(task.own, 0)));
    expect(work()).toBe("1");
  });

  it("stay for a week, whatever happens in between", async () => {
    const told = (await usageFor("owner")).activity;
    admin(`DELETE FROM app.workspace_member WHERE user_id = '${ids.cara}' AND workspace_id = '${ws.own}';
${by("ben", completes(task.own, 2))}`);
    calculateAgain();
    expect((await usageFor("owner")).counts.members).toBe(7);
    calculate("hour");
    const after = await usageFor("owner");
    expect(after.counts.members).toBe(6);
    expect(after.activity).toEqual(told);
    // What cara did still counts, so that nobody shapes the next numbers by removing somebody.
    calculate("week");
    expect((await usageFor("owner")).activity).toMatchObject({
      activeMembers: 5,
      completedTasks: 5,
      editedPages: 5,
    });
  });
});

describe("personal areas", () => {
  it("appear as one rounded sum of three people or more, in no number of the team", async () => {
    const team = (await usageFor("owner")).storage;
    expect(team.personalBytes).toBeNull();
    // Two people have 300 MB there, and nothing tells that something is left out.
    expect(team.totalBytes).toBe(
      team.places.reduce((sum, { bytes }) => sum + bytes, 0) +
        team.trashBytes +
        team.otherBytes,
    );
    // The former member has something there too.
    admin(
      newFile(
        "personal_id",
        `(SELECT area_id FROM app.personal_departure WHERE member_id = '${ids.cara}')`,
        [MB(1)],
        { deleted: true },
      ),
    );
    calculate("hour");
    expect((await usageFor("owner")).storage).toEqual(team);
    calculate("week");
    expect((await usageFor("owner")).storage).toEqual({
      ...team,
      totalBytes: team.totalBytes + MB(300),
      personalBytes: MB(300),
    });
    expect(kept().personal_bytes).toBe(MB(300));

    // Until the next week nobody sees that anna fills hers, and then only in steps.
    admin(newFile("personal_id", area("anna"), [MB(130)]));
    calculate("hour");
    expect((await usageFor("owner")).storage.personalBytes).toBe(MB(300));
    calculate("week");
    expect((await usageFor("owner")).storage.personalBytes).toBe(MB(400));
  });
});

describe("access from outside", () => {
  const app = randomUUID();
  const board = randomUUID();
  const invitation = (email: string, expires: string, accepted = "NULL") =>
    `INSERT INTO app.invitation (email, token_hash, expires_at, accepted_at, workspace_id, role_id)
  SELECT '${email}-${app}@qatlas-one.test', encode(sha256('${email}-${app}'::bytea), 'hex'), ${expires}, ${accepted}, '${ws.own}', id
    FROM app.role WHERE workspace_id IS NULL AND key = 'guest';`;
  const share = (column: string, values: string) =>
    `INSERT INTO app.public_share (id, workspace_id, place_id${column}, token)
  VALUES (gen_random_uuid(), '${ws.own}', ${values}, '${randomUUID()}');`;
  const names = async (n: Name) =>
    (await outsideFor(n)).publicLinks.map(({ name }) => name).sort();
  /** As many as the three lists of the owners hold that open something now. */
  async function listed() {
    const id = actor("owner");
    const [pages, apps, boards] = await Promise.all([
      getPublicSettings(id, ws.own),
      getPublicAppSettings(id, ws.own),
      getGuestSettings(id, ws.own),
    ]);
    if (
      pages.status !== "ok" ||
      apps.status !== "ok" ||
      boards.status !== "ok"
    ) {
      throw new Error("no lists");
    }
    return (
      (pages.allowed ? pages.shares.length : 0) +
      (apps.allowed ? apps.apps.length : 0) +
      (boards.allowed ? boards.links.length : 0)
    );
  }

  beforeAll(() => {
    admin(`UPDATE app.page SET title = 'Projektseite' WHERE id = '${page.second}';
INSERT INTO app.board (id, workspace_id, place_id, name) VALUES ('${board}', '${ws.own}', '${place.project}', 'Skizze');
INSERT INTO app.board_guest_link (workspace_id, place_id, board_id, secret_hash)
  VALUES ('${ws.own}', '${place.project}', '${board}', encode(sha256('${board}'::bytea), 'hex'));
INSERT INTO app.base_app (id, workspace_id, base_id, name, position) VALUES ('${app}', '${ws.own}', '${place.base}', 'Portal', 1);
INSERT INTO app.base_app_version (app_id, workspace_id, base_id, number, document, views, shown)
  VALUES ('${app}', '${ws.own}', '${place.base}', 1, '{}', '{}', '[]');
INSERT INTO app.base_app_public (app_id, workspace_id, base_id) VALUES ('${app}', '${ws.own}', '${place.base}');
${share("", `'${place.teamspace}'`)}
${share(", page_id", `'${place.project}', '${page.second}'`)}
${invitation("open", "now() + interval '1 day'")}
${invitation("expired", "now() - interval '1 minute'")}
${invitation("accepted", "now() + interval '1 day'", "now()")}`);
  });
  afterAll(() => {
    admin(`DELETE FROM app.public_share WHERE workspace_id = '${ws.own}';
DELETE FROM app.base_app WHERE id = '${app}';
DELETE FROM app.board WHERE id = '${board}';
DELETE FROM app.invitation WHERE workspace_id = '${ws.own}';
UPDATE app.workspace_setting SET public_shares = true, public_apps = true, board_guests = true
 WHERE workspace_id = '${ws.own}';`);
  });

  it("counts guests, links that open something and open invitations, at once", async () => {
    const access = await outsideFor("owner");
    expect(access).toMatchObject({
      externalAccounts: 1,
      externalNames: ["Konto guest"],
      openInvitations: 1,
      endsPublicLinks: true,
    });
    expect(await names("owner")).toEqual([
      "Handbuch",
      "Portal",
      "Projektseite",
      "Skizze",
    ]);
    expect(access.publicLinks).toHaveLength(await listed());
    const response = await call(tokens.owner.token);
    expect(await response.json()).toMatchObject({
      externalAccess: {
        externalAccounts: 1,
        publicLinks: 4,
        openInvitations: 1,
      },
    });
  });

  it("names no place the account does not see and nothing of member management without the right", async () => {
    expect(await outsideFor("viewer")).toEqual({
      externalAccounts: 1,
      externalNames: null,
      publicLinks: [],
      openInvitations: null,
      endsPublicLinks: false,
    });
    expect(await names("partly")).toEqual([]);
    const role = (key: string) =>
      `UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')
 WHERE workspace_id = '${ws.own}' AND user_id = '${ids.anna}';`;
    admin(role("admin"));
    const access = await outsideFor("anna");
    admin(role("member"));
    expect(access).toMatchObject({
      publicLinks: [],
      openInvitations: 1,
      endsPublicLinks: false,
    });
  });

  it("is refused like the overview", async () => {
    for (const [n, status] of Object.entries({
      anna: "forbidden",
      guest: "forbidden",
      noTotp: "totp_required",
      outsider: "not_found",
    })) {
      expect(await getExternalAccess(actor(n as Name), ws.own), n).toEqual({
        status,
      });
    }
  });

  it("is not changed by a page that is shared from a personal area", async () => {
    const own = randomUUID();
    admin(newPage(own, sql(`SELECT ${area("ben")}`)));
    const before = await outsideFor("owner");
    const result = await sharePageWithAccount(actor("ben"), own, ids.guest, {
      roleId: sql(
        "SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_viewer'",
      ),
      subpages: false,
    });
    expect(result.status).toBe("shared");
    expect(await outsideFor("owner")).toEqual(before);
  });

  it("leaves out expired links, deleted pages and what is switched off", async () => {
    admin(
      `UPDATE app.board_guest_link SET expires_at = now() - interval '1 minute' WHERE board_id = '${board}';
UPDATE app.page SET deleted_at = now(), deleted_with = id WHERE id = '${page.second}';`,
    );
    expect(await names("owner")).toEqual(["Handbuch", "Portal"]);
    expect((await outsideFor("owner")).publicLinks).toHaveLength(
      await listed(),
    );
    admin(`UPDATE app.page SET deleted_at = NULL, deleted_with = NULL WHERE id = '${page.second}';
UPDATE app.workspace_setting SET public_shares = false WHERE workspace_id = '${ws.own}';`);
    expect(await names("owner")).toEqual(["Portal"]);
    admin(
      `UPDATE app.workspace_setting SET public_apps = false, board_guests = false WHERE workspace_id = '${ws.own}';`,
    );
    expect(await names("owner")).toEqual([]);
    expect(await listed()).toBe(0);
  });
});

describe("the worker", () => {
  it("calculates what is due by itself", async () => {
    const calculatedAt = () => String(kept().calculated_at);
    admin(
      `UPDATE app.workspace_usage SET calculated_at = now() - interval '2 hours' WHERE workspace_id = '${ws.own}';`,
    );
    const old = calculatedAt();
    expect(
      await waitFor(
        async () => calculatedAt(),
        (at) => at !== old,
        100_000,
        1000,
      ),
    ).not.toBe(old);
  });
});
