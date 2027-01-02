import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteAccount, lockAccount } from "@/lib/accounts/administration";
import type { Actor } from "@/lib/auth/actor";
import {
  getInspectedArea,
  listInspectionLog,
  listFormerMembersToInspect,
  startInspection,
  withInspection,
} from "@/lib/inspection";
import { logText } from "@/lib/inspection/text";
import {
  logInspectionEvents,
  mailInspectedMember,
  purgeInspections,
  tendInspections,
} from "@/lib/inspection/worker";
import type { Mail } from "@/lib/mail";
import { listNotifications } from "@/lib/notifications";
import { notificationTarget, notificationText } from "@/lib/notifications/text";
import {
  addPersonalMember,
  changeDepartureDays,
  extendFormerArea,
  getDeletionAfterRemoval,
  getDepartureDays,
  getPersonal,
  listFormerAreas,
  openPersonal,
  type DepartureDays,
} from "@/lib/personal";
import { tendDepartures } from "@/lib/personal/worker";
import { purgePlaces } from "@/lib/places/purge";
import { addProjectMember, getProject } from "@/lib/projects";
import { createOwnProject } from "@/lib/projects/own";
import { createStorageKey } from "@/lib/storage";
import { listChanges } from "@/lib/sync";
import { createApiTokenValue } from "@/lib/tokens/token";
import { changeMemberRole, removeMember } from "@/lib/workspaces/members";
import { heldBy, keysIn, MAY_NAME, rowsNaming } from "./nothing-left";
import {
  acting,
  actor,
  admin,
  as,
  call,
  ids,
  newPage,
  ok,
  pageRows,
  role,
  roleId,
  setUp,
  sql,
  status,
  team,
  tearDown,
  ws,
} from "./persoenlicher-bereich-daten";
import {
  baseUrl,
  filesScanned,
  psqlConnection,
  psqlSession,
  waitFor,
} from "./stack";
import { RULE_COLUMNS, ruleValues } from "./rule-samples";

// What becomes of a personal area after its owner has left the workspace. Every test has its own person
// who leaves. The operations run against the runtime role through psql-db.ts, what others still reach is
// asked over the API too. Time passes by moving what the database has stored. The worker of the stack
// does the same as the tests, so nothing here depends on who of both was first.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => {
  const passes = (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  });
  return {
    checkInstanceAdmin: passes,
    checkWorkspacePermission: passes,
    getSessionFor: (headers: Headers) => ({
      user: { id: headers.get("x-account") },
    }),
  };
});
vi.mock("@/lib/auth/server", () => ({
  unusablePasswordHash: async () => "unusable",
  sendPasswordResetByAdmin: vi.fn(async () => true),
}));

const run = randomBytes(4).toString("hex");
const owner = actor("owner");
/** A second owner of the workspace. */
const partner: Actor = { accountId: randomUUID() };
const ownerToken: Actor = { ...owner, tokenId: randomUUID() };
const DAY = 86_400_000;

type Person = {
  id: string;
  who: Actor;
  token: { token: string };
  name: string;
  area: string;
  project: string;
  /** In the area and in the project. */
  page: string;
  projectPage: string;
};
const people: string[] = [];

/** A new member of both workspaces with a personal area and a project in it, everything in ws.own. */
async function person(key = "member"): Promise<Person> {
  const id = randomUUID();
  const token = createApiTokenValue();
  const name = `Person ${people.length} ${run}`;
  people.push(id);
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${id}', '${name}', '${id}@qatlas-one.test', true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${id}', 'weg', '${token.hash}', '${token.displayPrefix}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${id}', ${role(key)}), ('${ws.other}', '${id}', ${role("member")});`);
  const who = { accountId: id };
  const opened = await openPersonal(who, ws.own);
  if (opened.status !== "open") throw new Error(opened.status);
  const area = opened.personal.id;
  const created = await createOwnProject(who, ws.own, "Eigenes");
  if (created.status !== "created") throw new Error(created.status);
  const project = created.project.id;
  const [page, projectPage] = [randomUUID(), randomUUID()];
  admin(
    pageRows(ws.own, [
      { id: page, place: area, title: "Notiz" },
      { id: projectPage, place: project, title: "Plan" },
    ]),
  );
  return { id, who, token, name, area, project, page, projectPage };
}

const remove = async ({ id }: Pick<Person, "id">) =>
  expect(await removeMember(as("owner"), ws.own, id)).toEqual({
    status: "removed",
  });
const join = ({ id }: Person, key = "member") =>
  admin(
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${id}', ${role(key)});`,
  );
/** Whole days from now until the deletion, null without a departure. */
const daysLeft = ({ area }: Pick<Person, "area">) => {
  const left = sql(
    `SELECT round(extract(epoch FROM delete_at - now()) / 86400) FROM app.personal_departure WHERE area_id = '${area}'`,
  );
  return left === "" ? null : Number(left);
};
const departures = (accountId: string) =>
  sql(
    `SELECT count(*) FROM app.personal_departure WHERE member_id = '${accountId}'`,
  );
const isWarned = ({ area }: Person) =>
  sql(
    `SELECT warned_at IS NOT NULL FROM app.personal_departure WHERE area_id = '${area}'`,
  ) === "t";
const pass = ({ area }: Person, days: number) =>
  admin(`UPDATE app.personal_departure SET left_at = left_at - interval '${days} days',
  delete_at = delete_at - interval '${days} days', warned_at = warned_at - interval '${days} days' WHERE area_id = '${area}';`);
/** The owners were told a week ago and the time is over now. */
const expire = ({ area }: Person) =>
  admin(`UPDATE app.personal_departure SET left_at = left_at - interval '100 days',
  warned_at = now() - interval '7 days', delete_at = now() - interval '1 minute' WHERE area_id = '${area}';`);
const exists = (table: string, id: string) =>
  sql(`SELECT count(*) FROM app.${table} WHERE id = '${id}'`) === "1";
const purge = () => purgePlaces(() => false);
/** One step as the worker takes it, t while there is more to do. */
const step = ({ area }: Person, most = 100) =>
  psqlSession("buketz_app", `SELECT app.purge_area('${area}', ${most});`);
const setDays = async (days: DepartureDays) =>
  expect(await changeDepartureDays(partner, ws.own, days)).toEqual({
    status: "changed",
  });
/** What the owners were told of this person. */
const told = async (who: Actor, { name }: Person) =>
  (await listNotifications(who, { limit: 100, after: null })).items.filter(
    (item) =>
      item.event === "area_deletion" && notificationText(item).includes(name),
  );
/** What the log has about the area of this person, the oldest first. */
const logged = (accountId: string) =>
  sql(
    `SELECT COALESCE(string_agg(kind, ',' ORDER BY seq), '') FROM app.inspection_event WHERE member_id = '${accountId}'`,
  );
const inspect = async (who: Actor, memberId: string) => {
  const started = await startInspection(who, ws.own, {
    memberId,
    reason: "Nachfolge",
    until: null,
  });
  if (started.status !== "open") throw new Error(started.status);
  return started.id;
};
/** The worker of the stack holds the lock of the workspace now and then. */
const tend = async (work: () => Promise<void>, done: () => boolean) => {
  for (let i = 0; i < 50 && !done(); i++) await work();
  expect(done()).toBe(true);
};

beforeAll(() => {
  // The mail links to the app. Nothing here needs the real secret.
  vi.stubEnv("PUBLIC_URL", baseUrl);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  const secured = `'${ids.owner}', '${ids.admin}', '${ids.member}', '${ids.outsider}', '${partner.accountId}'`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified)
  VALUES ('${partner.accountId}', 'Konto partner', '${partner.accountId}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${partner.accountId}', ${role("owner")});
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
  SELECT 's', 'b', id, true FROM app.auth_user WHERE id IN (${secured});
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${secured});
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${ownerToken.tokenId}', '${ids.owner}', 'frist', '${createApiTokenValue().hash}', 'bkz_');`);
});
afterAll(() => {
  vi.unstubAllEnvs();
  tearDown();
  admin(
    `DELETE FROM app.auth_user WHERE id IN (${[...people, partner.accountId].map((id) => `'${id}'`).join(",")});`,
  );
});

describe("leaving", () => {
  it("closes the area at once for everybody, with all that was shared from it", async () => {
    const gone = await person();
    const { area, project, page, projectPage } = gone;
    const invitation = randomUUID();
    const key = createStorageKey();
    for (const add of [
      addPersonalMember(gone.who, area, {
        userId: ids.friend,
        roleId: roleId("project_editor"),
      }),
      addProjectMember(gone.who, project, {
        userId: ids.friend,
        roleId: roleId("project_editor"),
      }),
    ]) {
      expect(await add).toEqual({ status: "added" });
    }
    admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.owner}', true) \\g /dev/null
INSERT INTO app.invitation (id, email, token_hash, expires_at, workspace_id, role_id, only_shares)
  VALUES ('${invitation}', 'neu-${invitation}@qatlas-one.test', '${invitation}', now() + interval '7 days', '${ws.own}', ${role("guest")}, true);
COMMIT;
INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id)
  VALUES (gen_random_uuid(), '${page}', '${area}', '${ws.own}', '${ids.colleague}', ${role("project_viewer")});
INSERT INTO app.page_share (id, page_id, place_id, workspace_id, invitation_id, role_id)
  VALUES (gen_random_uuid(), '${projectPage}', '${project}', '${ws.own}', '${invitation}', ${role("project_viewer")});
INSERT INTO app.personal_export (workspace_id, account_id, storage_key, status, size, finished_at)
  VALUES ('${ws.own}', '${gone.id}', '${key}', 'ready', 1, now());`);
    const seen = async () => ({
      area: (await getPersonal(actor("friend"), area)) !== null,
      project: (await getProject(actor("friend"), project)) !== null,
      codes: await Promise.all([
        status(call("friend", "GET", `/pages/${page}`)),
        status(call("friend", "GET", `/projects/${project}`)),
        status(call("colleague", "GET", `/shared-pages/${page}`)),
        status(call(gone.token, "GET", `/pages/${page}`)),
        status(call(gone.token, "GET", `/projects/${project}`)),
      ]),
    });
    expect(await seen()).toEqual({
      area: true,
      project: true,
      codes: [200, 200, 200, 200, 200],
    });
    const before = Number(
      sql(
        `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
      ),
    );

    await remove(gone);
    const closed = {
      area: false,
      project: false,
      codes: [404, 404, 404, 404, 404],
    };
    expect(await seen()).toEqual(closed);
    expect(daysLeft(gone)).toBe(30);
    const changes = await listChanges(actor("friend"), ws.own, {
      after: before,
      limit: 1000,
    });
    if (changes.status !== "ok") throw new Error(changes.status);
    expect(
      changes.items
        .filter(({ kind }) => kind === "access_lost")
        .map(({ id }) => id)
        .sort(),
    ).toEqual([area, project].sort());
    const left = () =>
      sql(`SELECT (SELECT count(*) FROM app.place_member WHERE place_id IN ('${area}', '${project}')),
  (SELECT count(*) FROM app.page_share WHERE place_id IN ('${area}', '${project}')),
  (SELECT count(*) FROM app.invitation WHERE id = '${invitation}'),
  (SELECT count(*) FROM app.personal_export WHERE account_id = '${gone.id}')`);
    expect(left()).toBe("0|0|0|0");
    for (const who of [owner, partner, actor("admin")]) {
      expect(await getPersonal(who, area)).toBeNull();
      expect(await getProject(who, project)).toBeNull();
    }
    for (const n of ["owner", "admin", "friend"] as const) {
      const found = await ok(call(n, "GET", "/search?q=Eigenes"));
      expect(JSON.stringify(found), n).not.toContain(project);
    }

    // Nothing of it comes back with the member.
    join(gone);
    expect(await seen()).toEqual({
      ...closed,
      codes: [404, 404, 404, 200, 200],
    });
    expect(left()).toBe("0|0|0|0");
  });

  it("is the end of the membership on every way, and in this workspace alone", async () => {
    // Whoever manages members may also go on their own.
    const ways: [string, string, (gone: Person) => Promise<unknown>][] = [
      ["removed", "member", (gone) => remove(gone)],
      [
        "left",
        "admin",
        async ({ id }) =>
          expect(
            await removeMember(new Headers({ "x-account": id }), ws.own, id),
          ).toEqual({ status: "removed" }),
      ],
      [
        "past the operations",
        "member",
        async ({ id }) =>
          admin(
            `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${id}';`,
          ),
      ],
    ];
    for (const [way, key, leave] of ways) {
      const gone = await person(key);
      const elsewhere = await openPersonal(gone.who, ws.other);
      if (elsewhere.status !== "open") throw new Error(elsewhere.status);
      await leave(gone);
      expect(daysLeft(gone), way).toBe(30);
      expect(departures(gone.id), way).toBe("1");
      expect(
        await getPersonal(gone.who, elsewhere.personal.id),
        way,
      ).toMatchObject({ own: true, canEdit: true });
      expect(await getPersonal(gone.who, gone.area), way).toBeNull();
    }

    const deleted = await person();
    await openPersonal(deleted.who, ws.other);
    expect(await deleteAccount(as("instance"), deleted.id)).toEqual({
      status: "deleted",
    });
    expect(departures(deleted.id)).toBe("2");
    expect(daysLeft(deleted)).toBe(30);
    // Who runs the instance is nobody of the workspace.
    expect(
      sql(
        `SELECT count(*) FROM app.inspection_event WHERE member_id = '${deleted.id}' AND account_id IS NOT NULL`,
      ),
    ).toBe("0");

    // Without an area there is nothing to keep.
    const without = await person();
    admin(`DELETE FROM app.project WHERE id = '${without.project}';
DELETE FROM app.personal WHERE id = '${without.area}';`);
    await remove(without);
    expect(departures(without.id)).toBe("0");
  });

  it("leaves no area behind that is opened at the same moment", async () => {
    const id = randomUUID();
    people.push(id);
    admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${id}', 'Eilig', '${id}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${id}', ${role("member")});`);
    const removal = psqlConnection("postgres");
    const isGone = new Promise((resolve) => removal.on("close", resolve));
    const started = new Promise<void>((resolve) =>
      removal.stdout!.on("data", (data: Buffer) => {
        if (data.toString().includes("started")) resolve();
      }),
    );
    removal.stdin!.end(`BEGIN;
DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${id}';
SELECT 'started';
SELECT pg_sleep(1);
COMMIT;
`);
    await started;
    expect((await openPersonal({ accountId: id }, ws.own)).status).not.toBe(
      "open",
    );
    await isGone;
    expect(
      sql(`SELECT count(*) FROM app.personal WHERE owner_id = '${id}'`),
    ).toBe("0");
  });

  it("is neither another role nor a locked account", async () => {
    const stays = await person();
    expect(
      await addPersonalMember(stays.who, stays.area, {
        userId: ids.friend,
        roleId: roleId("project_editor"),
      }),
    ).toEqual({ status: "added" });
    const read = async () =>
      (await getPersonal(actor("friend"), stays.area))?.canEdit;
    expect(await read()).toBe(true);
    expect(
      await changeMemberRole(as("owner"), ws.own, stays.id, roleId("guest")),
    ).toEqual({ status: "changed" });
    expect(await read()).toBe(false);
    expect(
      await changeMemberRole(as("owner"), ws.own, stays.id, roleId("member")),
    ).toEqual({ status: "changed" });
    expect(await read()).toBe(true);
    expect(await lockAccount(as("instance"), stays.id)).toEqual({
      status: "locked",
    });
    expect(await read()).toBe(true);
    expect(departures(stays.id)).toBe("0");
    expect(logged(stays.id)).toBe("");
  });

  it("is still refused to the last manager of a place of the team", async () => {
    const lead = await person();
    const place = randomUUID();
    admin(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${place}', '${ws.own}', 'Allein');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place}', '${ws.own}', 'teamspace', '${lead.id}', ${role("project_manager")});`);
    expect(await removeMember(as("owner"), ws.own, lead.id)).toEqual({
      status: "last_project_manager",
    });
    expect(departures(lead.id)).toBe("0");
    admin(`DELETE FROM app.teamspace WHERE id = '${place}';`);
    // The own area and its project hold nobody.
    await remove(lead);
    expect(departures(lead.id)).toBe("1");
  });

  it("stops what the member set up in own projects", async () => {
    const gone = await person();
    const [hook, rule, task] = [randomUUID(), randomUUID(), randomUUID()];
    admin(`INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret)
  VALUES ('${hook}', '${ws.own}', '${gone.project}', '${gone.id}', 'https://example.invalid/', '{task.created}', 'x');
INSERT INTO app.automation (id, workspace_id, place_id, account_id, ${RULE_COLUMNS})
  VALUES ('${rule}', '${ws.own}', '${gone.project}', '${gone.id}', ${ruleValues({ trigger: { type: "task.created" }, action: { type: "notify", accountId: null } })});`);
    await remove(gone);
    admin(`INSERT INTO app.webhook_delivery (webhook_id, workspace_id, event, payload)
  VALUES ('${hook}', '${ws.own}', 'task.created', '{}');
INSERT INTO app.automation_run (automation_id, workspace_id, object_type, object_id, occasion, happened_at)
  VALUES ('${rule}', '${ws.own}', 'task', '${task}', 'event:${task}', now());
SELECT app.schedule_webhook('${hook}');`);
    const state = () =>
      sql(`SELECT (SELECT status || ' ' || attempts FROM app.webhook_delivery WHERE webhook_id = '${hook}'),
  (SELECT paused_at IS NOT NULL FROM app.webhook WHERE id = '${hook}'),
  (SELECT status FROM app.automation_run WHERE automation_id = '${rule}'),
  (SELECT paused_at IS NOT NULL FROM app.automation WHERE id = '${rule}')`);
    const stopped = await waitFor(
      async () => state(),
      (now) => now === "canceled 0|t|canceled|t",
      60_000,
      200,
    );
    expect(stopped).toBe("canceled 0|t|canceled|t");
  });

  it("is told before to whoever may remove the member, with the date alone", async () => {
    const stays = await person();
    const asked = (who: Actor, id = stays.id) =>
      getDeletionAfterRemoval(who, ws.own, id);
    for (const who of [owner, actor("admin")]) {
      const { deletesAt } = (await asked(who)) as { deletesAt: string };
      const days = (Date.parse(deletesAt) - Date.now()) / DAY;
      expect(days).toBeGreaterThan(29.9);
      expect(days).toBeLessThan(30.1);
    }
    const none = { status: "ok", deletesAt: null };
    expect(await asked(owner, ids.colleague)).toEqual(none);
    expect(await asked(owner, ids.outsider)).toEqual(none);
    expect(await asked(owner, "nobody")).toEqual(none);
    // An admin does not remove an owner, so nothing is told of one either.
    await openPersonal(partner, ws.own);
    expect(await asked(actor("admin"), partner.accountId)).toEqual(none);
    expect(await asked(ownerToken)).toEqual(none);
    expect(await asked(stays.who, ids.member)).toEqual({ status: "forbidden" });
    expect(await asked(actor("outsider"))).toEqual({ status: "not_found" });
  });
});

describe("an inspection", () => {
  it("reads the area until the deletion begins, and the member hears nothing meanwhile", async () => {
    const gone = await person();
    await remove(gone);
    expect(await listFormerMembersToInspect(owner, ws.own)).toContainEqual({
      id: gone.id,
      name: gone.name,
      leftAt: expect.any(String),
    });
    expect(await listFormerMembersToInspect(actor("admin"), ws.own)).toEqual(
      [],
    );
    const id = await inspect(owner, gone.id);
    expect(await getInspectedArea(owner, id)).toMatchObject({
      id: gone.area,
      projects: [{ id: gone.project }],
      pages: [{ title: "Notiz" }],
    });
    expect(await getPersonal(owner, gone.area)).toBeNull();
    const heard = () =>
      sql(`SELECT (SELECT count(*) FROM app.notification WHERE account_id = '${gone.id}'),
  (SELECT count(*) FROM app.job WHERE type = 'inspections.mail' AND payload ->> 'inspectionId' = '${id}'),
  (SELECT notified_at IS NULL FROM app.inspection WHERE id = '${id}')`);
    await tendInspections();
    expect(heard()).toBe("0|0|t");
    const mails: Mail[] = [];
    const mail = () =>
      mailInspectedMember({ inspectionId: id }, async (sent) => {
        mails.push(sent);
      });
    await mail();
    expect(mails).toEqual([]);

    // The account may go, the inspection does not.
    const other = await person();
    await remove(other);
    const second = await inspect(owner, other.id);
    expect(await deleteAccount(as("instance"), other.id)).toEqual({
      status: "deleted",
    });
    expect(await getInspectedArea(owner, second)).toMatchObject({
      id: other.area,
      member: { name: "Gelöschtes Konto" },
    });
    await inspect(partner, other.id);
    expire(other);
    expect(step(other)).toBe("t");
    expect(await getInspectedArea(owner, second)).toBeNull();
    expect(
      sql(
        `SELECT string_agg(DISTINCT end_reason, ',') FROM app.inspection_event e JOIN app.inspection i ON i.id = e.inspection_id
          WHERE i.area_id = '${other.area}' AND e.kind = 'ended'`,
      ),
    ).toBe("area_gone");
    expect(
      await startInspection(owner, ws.own, {
        memberId: other.id,
        reason: "Nachfolge",
        until: null,
      }),
    ).toEqual({ status: "nothing_to_inspect" });

    // Back again, the member is told of what is still running.
    join(gone);
    await tend(tendInspections, () => heard() === "1|1|f");
    await tendInspections();
    expect(heard()).toBe("1|1|f");
    await mail();
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain("Begründung: Nachfolge");
  });

  it("that runs when the member leaves goes on and only reads", async () => {
    const gone = await person();
    const id = await inspect(owner, gone.id);
    await remove(gone);
    const read = await withInspection(
      owner,
      id,
      { kind: "page", id: gone.page },
      async (client) => {
        const { rows } = await client.query<{ sees: boolean; edits: boolean }>(
          "SELECT app.has_place_permission($1, 'project.view') AS sees, app.has_place_permission($1, 'project.edit') AS edits",
          [gone.area],
        );
        return rows[0];
      },
    );
    expect(read).toMatchObject({
      status: "open",
      value: { sees: true, edits: false },
    });
  });
});

describe("the return", () => {
  it("in time gives the area back with the rights of the new role, without the invited", async () => {
    const gone = await person();
    expect(
      await addPersonalMember(gone.who, gone.area, {
        userId: ids.friend,
        roleId: roleId("project_viewer"),
      }),
    ).toEqual({ status: "added" });
    await remove(gone);
    pass(gone, 20);
    join(gone, "guest");
    expect(departures(gone.id)).toBe("0");
    expect(await getPersonal(gone.who, gone.area)).toMatchObject({
      own: true,
      canEdit: false,
    });
    expect(await getProject(gone.who, gone.project)).not.toBeNull();
    expect(
      await changeMemberRole(as("owner"), ws.own, gone.id, roleId("member")),
    ).toEqual({ status: "changed" });
    expect(await openPersonal(gone.who, ws.own)).toMatchObject({
      personal: { id: gone.area, canEdit: true },
    });
    expect(await getPersonal(actor("friend"), gone.area)).toBeNull();
    // Nothing is left to delete.
    expect(step(gone)).toBe("f");
    expect(exists("personal", gone.area)).toBe(true);

    // Leaving again starts the time anew.
    await remove(gone);
    expect(daysLeft(gone)).toBe(30);
    // The member itself reads what happened once it is back.
    join(gone);
    const mine = await listInspectionLog(gone.who, ws.own, {
      mine: true,
      limit: 100,
      after: null,
    });
    expect(mine!.items.map(({ kind }) => kind).reverse()).toEqual([
      "departed",
      "returned",
      "departed",
      "returned",
    ]);
  });

  it("after the beginning of the deletion only finds a new area", async () => {
    const gone = await person();
    await remove(gone);
    expire(gone);
    expect(step(gone)).toBe("t");
    join(gone);
    expect(await getPersonal(gone.who, gone.area)).toBeNull();
    expect(await getProject(gone.who, gone.project)).toBeNull();
    const opened = await openPersonal(gone.who, ws.own);
    if (opened.status !== "open") throw new Error(opened.status);
    expect(opened.personal.id).not.toBe(gone.area);
    expect(await extendFormerArea(owner, ws.own, gone.area, 7)).toEqual({
      status: "deleting",
    });
    await purge();
    expect(exists("personal", gone.area)).toBe(false);
    expect(exists("personal", opened.personal.id)).toBe(true);
    expect(logged(gone.id)).toBe("departed,area_deleted");
  });
});

describe("the time", () => {
  it("is a rule that an owner in person changes, and running ones only get longer", async () => {
    const gone = await person();
    expect(await getDepartureDays(gone.who, ws.own)).toBe(30);
    expect(await getDepartureDays(ownerToken, ws.own)).toBeNull();
    expect(await getDepartureDays(actor("outsider"), ws.own)).toBeNull();
    await remove(gone);
    pass(gone, 10);
    expect(daysLeft(gone)).toBe(20);
    try {
      await setDays(7);
      expect(daysLeft(gone)).toBe(20);
      await setDays(60);
      expect(daysLeft(gone)).toBe(50);
      await setDays(30);
      expect(daysLeft(gone)).toBe(50);
      expect(await getDepartureDays(actor("guest"), ws.own)).toBe(30);

      for (const [who, denied] of [
        [actor("admin"), "forbidden"],
        [actor("member"), "forbidden"],
        [ownerToken, "forbidden"],
        [actor("outsider"), "not_found"],
      ] as const) {
        expect(await changeDepartureDays(who, ws.own, 90)).toEqual({
          status: denied,
        });
      }
      expect(
        await changeDepartureDays(owner, ws.own, 8 as DepartureDays),
      ).toEqual({ status: "invalid" });
      expect(await getDepartureDays(owner, ws.own)).toBe(30);
      const log = await listInspectionLog(owner, ws.own, {
        limit: 100,
        after: null,
      });
      const changes = log!.items.filter(({ rule }) => rule);
      expect(
        changes
          .slice(0, 3)
          .map((entry) => [
            entry.kind,
            logText(entry, { mine: false, timeZone: "UTC" }),
          ]),
      ).toEqual(
        [
          [30, 60],
          [60, 7],
          [7, 30],
        ].map(([now, before]) => [
          "rule_changed",
          `hat „Bereich nach dem Ausscheiden behalten“ geändert: „${now} Tage“ statt „${before} Tage“`,
        ]),
      );
      // Members hear nothing of it.
      expect(
        sql(
          `SELECT count(*) FROM app.notification n JOIN app.inspection_event e ON e.id = n.inspection_event_id
            WHERE e.workspace_id = '${ws.own}' AND e.rule = 'departure_days'`,
        ),
      ).toBe("0");
    } finally {
      admin(
        `DELETE FROM app.inspection_setting WHERE workspace_id = '${ws.own}' AND key = 'departure_days';`,
      );
    }
  });

  it("of a single area gets longer by an owner in person, and by nobody else", async () => {
    const gone = await person();
    await remove(gone);
    const extend = (who: Actor, days = 7) =>
      extendFormerArea(who, ws.own, gone.area, days as DepartureDays);
    for (const [who, denied] of [
      [actor("admin"), "forbidden"],
      [actor("member"), "forbidden"],
      [ownerToken, "forbidden"],
      [actor("outsider"), "not_found"],
      [gone.who, "not_found"],
    ] as const) {
      expect(await extend(who)).toEqual({ status: denied });
      expect(await listFormerAreas(who, ws.own)).toEqual({ status: denied });
      // The database refuses it as well.
      expect(
        psqlSession(
          "buketz_app",
          `BEGIN;
SELECT set_config('buketz.acting_account', '${who.accountId}', true), set_config('buketz.acting_token', '${who.tokenId ?? ""}', true) \\g /dev/null
SELECT app.extend_departure('${gone.area}', 7) ->> 'status';
COMMIT;`,
        ),
      ).toContain("not_found");
    }
    expect(await extend(owner, 8)).toEqual({ status: "invalid" });
    expect(await extend(owner, -7)).toEqual({ status: "invalid" });
    // Not through another workspace.
    expect(
      await extendFormerArea(actor("outsider"), ws.other, gone.area, 7),
    ).toEqual({ status: "not_found" });
    expect(daysLeft(gone)).toBe(30);

    const extended = await extend(owner, 60);
    if (extended.status !== "extended") throw new Error(extended.status);
    expect(daysLeft(gone)).toBe(90);
    const listed = await listFormerAreas(partner, ws.own);
    if (listed.status !== "ok") throw new Error(listed.status);
    expect(listed.areas).toContainEqual({
      areaId: gone.area,
      member: { id: gone.id, name: gone.name },
      leftAt: expect.any(String),
      deletesAt: extended.deletesAt,
      isDeleting: false,
    });
    expect(JSON.stringify(listed)).not.toMatch(/Notiz|Eigenes|Plan/);
    expect(logged(gone.id)).toBe("departed,departure_extended");
  });
});

describe("the notice", () => {
  it("goes to all owners a week before, once, and again after more time", async () => {
    const gone = await person();
    await remove(gone);
    pass(gone, 22);
    await tendDepartures();
    expect(isWarned(gone)).toBe(false);
    pass(gone, 1);
    await tend(tendDepartures, () => isWarned(gone));
    await tendDepartures();
    expect(daysLeft(gone)).toBe(7);
    for (const who of [owner, partner]) {
      const items = await told(who, gone);
      expect(items).toHaveLength(1);
      expect(notificationText(items[0]!)).toMatch(
        new RegExp(
          `^Der persönliche Bereich von ${gone.name} wird am \\d\\d\\.\\d\\d\\.\\d{4} endgültig gelöscht$`,
        ),
      );
      expect(notificationTarget(items[0]!)).toBe(
        `/workspaces/${ws.own}/persoenliche-bereiche`,
      );
      expect(items[0]!.actor).toBeNull();
    }
    for (const n of ["admin", "member"] as const) {
      expect(await told(actor(n), gone)).toEqual([]);
    }
    expect(
      sql(
        `SELECT count(*) FROM app.job WHERE type = 'inspections.mail' AND payload::text LIKE '%${gone.id}%'`,
      ),
    ).toBe("0");
    expect(
      acting(
        "owner",
        `INSERT INTO app.notification_setting (account_id, event, in_app) VALUES ('${ids.owner}', 'area_deletion', false);`,
      ),
    ).toContain("notification_setting_choice_check");

    expect(await extendFormerArea(owner, ws.own, gone.area, 7)).toMatchObject({
      status: "extended",
    });
    expect(isWarned(gone)).toBe(false);
    pass(gone, 7);
    await tend(tendDepartures, () => isWarned(gone));
    expect(await told(owner, gone)).toHaveLength(2);
  });

  it("comes with the departure when a week is all there is", async () => {
    const gone = await person();
    try {
      await setDays(7);
      await remove(gone);
    } finally {
      admin(
        `DELETE FROM app.inspection_setting WHERE workspace_id = '${ws.own}' AND key = 'departure_days';`,
      );
    }
    expect([isWarned(gone), daysLeft(gone)]).toEqual([true, 7]);
    expect(await told(owner, gone)).toHaveLength(1);
  });

  it("that comes too late leaves a whole week, and nothing goes without it", async () => {
    for (const days of [25, 40]) {
      const gone = await person();
      await remove(gone);
      pass(gone, days);
      // The worker of the stack may have told the owners meanwhile, then a week is left.
      expect(step(gone)).toBe("f");
      await tend(tendDepartures, () => isWarned(gone));
      expect(daysLeft(gone)).toBe(7);
      expect(step(gone)).toBe("f");
      await purge();
      expect(exists("page", gone.page)).toBe(true);
    }
  });
});

describe("the deletion", () => {
  it("does not begin long after the time, the owners get a week again", async () => {
    const gone = await person();
    await remove(gone);
    // As after a backup from before a return, or a long time without a worker.
    expire(gone);
    admin(
      `UPDATE app.personal_departure SET delete_at = now() - interval '7 hours' WHERE area_id = '${gone.area}';`,
    );
    expect(step(gone)).toBe("f");
    expect([isWarned(gone), daysLeft(gone)]).toEqual([true, 7]);
    expect(await told(owner, gone)).toHaveLength(1);
    await purge();
    expect(exists("page", gone.page)).toBe(true);
    join(gone);
    expect(await getPersonal(gone.who, gone.area)).toMatchObject({ own: true });
  });

  it("is the worker's alone, and never of the area of a member", async () => {
    const gone = await person();
    await remove(gone);
    expect(step(gone)).toBe("f");
    expire(gone);
    for (const statement of [
      `SELECT app.purge_area('${gone.area}', 1)`,
      "SELECT app.tend_departures()",
    ]) {
      expect(acting("owner", `${statement};`)).toContain("only the worker");
    }
    for (const statement of [
      "UPDATE app.personal_departure SET delete_at = now()",
      "DELETE FROM app.personal_departure",
      `SELECT app.leave_area('${gone.area}', '${gone.id}')`,
      `SELECT app.purge_place_content('${gone.area}', '${ws.own}', NULL, 1)`,
    ]) {
      expect(acting("owner", `${statement};`), statement).toContain(
        "permission denied",
      );
      expect(psqlSession("buketz_app", `${statement};`), statement).toContain(
        "permission denied",
      );
    }

    // As if the row had been left behind.
    const stays = await person();
    admin(`INSERT INTO app.personal_departure (area_id, workspace_id, member_id, left_at, delete_at, warned_at)
  VALUES ('${stays.area}', '${ws.own}', '${stays.id}', now() - interval '40 days', now() - interval '1 day', now() - interval '8 days');`);
    expect(step(stays)).toBe("f");
    await purge();
    expect(await getPersonal(stays.who, stays.area)).toMatchObject({
      own: true,
      canEdit: true,
    });
    admin(
      `DELETE FROM app.personal_departure WHERE area_id = '${stays.area}';`,
    );
  });

  it("leaves nothing of the area, and a task of the team as it is", async () => {
    const gone = await person();
    const { area, project } = gone;
    const by = (path: string, body: object | string) =>
      ok(call(gone.token, "POST", path, body), 201);
    const second = await createOwnProject(gone.who, ws.own, "Gelöschtes");
    if (second.status !== "created") throw new Error(second.status);
    const trashed = second.project.id;
    const task = await by(`/projects/${project}/tasks`, {
      title: "Nur eigen",
      description: "Text",
      assignee: gone.id,
    });
    const both = await by(`/projects/${project}/tasks`, { title: "In beiden" });
    await by(`/projects/${trashed}/tasks`, { title: "Im Papierkorb" });
    await by(`/tasks/${task.id}/comments`, { body: "Kommentar" });
    const page = await by(
      `/personal-areas/${area}/pages`,
      newPage("Kapitel", "# Titel\n\nText"),
    );
    await by(`/personal-areas/${area}/pages`, {
      ...newPage("Unterseite", "Text"),
      parentId: page.id,
    });
    await by(`/personal-areas/${area}/boards`, { name: "Skizze" });
    await by(`/personal-areas/${area}/file-folders`, { name: "Ordner" });
    await by(`/personal-areas/${area}/files?name=a.txt`, "Inhalt");
    const field = randomUUID();
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${team.project}', '${ws.own}', 'project', '${gone.id}', ${role("project_editor")});
UPDATE app.page SET deleted_at = now() WHERE id = '${gone.page}';
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${ws.own}', 'Privat', 'text');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position)
  VALUES ('${ws.own}', '${project}', '${field}', 'task', 1);
INSERT INTO app.field_value (workspace_id, task_id, definition_id, type, text_value)
  VALUES ('${ws.own}', '${both.id}', '${field}', 'text', 'Geheim');
INSERT INTO app.watch (account_id, task_id, state) VALUES ('${gone.id}', '${task.id}', 'watching');`);
    await ok(
      call(gone.token, "PUT", `/tasks/${both.id}/projects/${team.project}`, {
        version: Number(
          sql(`SELECT version FROM app.task WHERE id = '${both.id}'`),
        ),
      }),
    );
    admin(`INSERT INTO app.trashed_place (place_id, workspace_id, kind, deleted_by)
  VALUES ('${trashed}', '${ws.own}', 'project', '${gone.id}');`);
    await filesScanned(ws.own);
    const keys = keysIn(area);
    expect(keys).toHaveLength(1);
    const held = heldBy(area, project, trashed);
    expect(Object.keys(rowsNaming(held))).toEqual(
      expect.arrayContaining([
        "personal",
        "place",
        "project",
        "trashed_place",
        "task",
        "task_project",
        "task_comment",
        "page",
        "page_version",
        "board",
        "file",
        "file_version",
        "file_folder",
        "field_value",
        "watch",
        "search_entry",
        "search_trash_entry",
      ]),
    );

    await remove(gone);
    expire(gone);
    const ofTeam = () =>
      sql(`SELECT t.version, t.updated_at, t.title, (SELECT count(*) FROM app.change c
  WHERE c.workspace_id = t.workspace_id AND c.object_id = t.id AND c.project_id = '${team.project}'),
  (SELECT count(*) FROM app.task_history h WHERE h.task_id = t.id AND h.project_id IS NULL)
  FROM app.task t WHERE t.id = '${both.id}'`);
    const before = ofTeam();
    // It stops between the steps and goes on where it was.
    for (let i = 0; i < 3; i++) expect(step(gone, 1)).toBe("t");
    await purgePlaces(() => true);
    expect(exists("personal", area)).toBe(true);
    await purge();
    expect(exists("personal", area)).toBe(false);
    expect(ofTeam()).toBe(before);
    expect(
      (await ok(call("colleague", "GET", `/tasks/${both.id}`))).title,
    ).toBe("In beiden");
    const cleanup = sql(
      "INSERT INTO app.job (type) VALUES ('files.cleanup') RETURNING id",
    );
    await waitFor(
      async () => sql(`SELECT status FROM app.job WHERE id = ${cleanup}`),
      (state) => state === "done",
      60_000,
      200,
    );
    const left = await waitFor(
      async () =>
        Object.keys(rowsNaming(held)).filter(
          (name) => !MAY_NAME.includes(name),
        ),
      (names) => names.length === 0,
      30_000,
      500,
    );
    expect(left).toEqual([]);
    expect(
      sql(`SELECT count(*) FROM app.field_value WHERE task_id = '${both.id}'`),
    ).toBe("0");
  });

  it("of one area that fails holds up no other", async () => {
    const [stuck, fine] = [await person(), await person()];
    for (const gone of [stuck, fine]) {
      await remove(gone);
      expire(gone);
    }
    admin(`UPDATE app.personal_departure SET left_at = left_at - interval '1 day' WHERE area_id = '${stuck.area}';
CREATE FUNCTION app.test_refuse_${run}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'stuck'; END $$;
CREATE TRIGGER test_refuse_${run} BEFORE DELETE ON app.page
  FOR EACH ROW WHEN (OLD.id = '${stuck.page}') EXECUTE FUNCTION app.test_refuse_${run}();`);
    try {
      await expect(purge()).rejects.toThrow("stuck");
      expect(exists("personal", fine.area)).toBe(false);
      expect(exists("page", stuck.page)).toBe(true);
    } finally {
      admin(`DROP TRIGGER test_refuse_${run} ON app.page;
DROP FUNCTION app.test_refuse_${run}();`);
    }
    await purge();
    expect(exists("personal", stuck.area)).toBe(false);
  });
});

describe("the log", () => {
  it("outlives the area and the account, and goes with its time alone", async () => {
    const gone = await person();
    await remove(gone);
    const inspection = await inspect(owner, gone.id);
    await getInspectedArea(owner, inspection);
    expect(await extendFormerArea(owner, ws.own, gone.area, 7)).toMatchObject({
      status: "extended",
    });
    expire(gone);
    await purge();
    admin(`DELETE FROM app.auth_user WHERE id = '${gone.id}';`);
    expect(logged(gone.id)).toBe("departed,departure_extended,area_deleted");
    const entries = (await listInspectionLog(owner, ws.own, {
      limit: 100,
      after: null,
    }))!.items;
    const about = entries.filter(({ member }) => member?.id === gone.id);
    expect(
      about
        .map((entry) => logText(entry, { mine: false, timeZone: "UTC" }))
        .reverse(),
    ).toEqual([
      expect.stringMatching(
        /^hat Gelöschtes Konto aus dem Workspace entfernt\. Der persönliche Bereich von Gelöschtes Konto wird am .+ gelöscht$/,
      ),
      expect.stringMatching(
        /^hat die Frist für den persönlichen Bereich von Gelöschtes Konto verlängert\. Er wird am .+ gelöscht$/,
      ),
      "Der persönliche Bereich von Gelöschtes Konto wurde endgültig gelöscht",
    ]);
    expect(
      entries
        .filter((entry) => entry.inspection?.id === inspection)
        .map(({ kind }) => kind)
        .reverse(),
    ).toEqual(["opened", "object_opened", "ended"]);
    // Nobody else in the workspace reads any of it.
    for (const n of ["admin", "friend"] as const) {
      expect(
        acting(
          n,
          `SELECT count(*) FROM app.inspection_event WHERE member_id = '${gone.id}';`,
        ),
      ).toBe("0");
    }

    admin(
      `UPDATE app.inspection_event SET logged_at = NULL WHERE member_id = '${gone.id}';`,
    );
    const lines: Record<string, unknown>[] = [];
    const pending = () =>
      sql(
        `SELECT count(*) FROM app.inspection_event WHERE member_id = '${gone.id}' AND logged_at IS NULL`,
      ) !== "0";
    for (let i = 0; i < 50 && pending(); i++) {
      await logInspectionEvents((_level, _message, fields) => {
        lines.push(fields as Record<string, unknown>);
      });
    }
    expect(pending()).toBe(false);
    // The worker of the stack may have written them first.
    for (const line of lines.filter(({ memberId }) => memberId === gone.id)) {
      expect(line).toMatchObject({
        eventId: expect.any(String),
        event: expect.any(String),
        at: expect.any(String),
      });
      expect(JSON.stringify(line)).not.toMatch(/Nachfolge|Person |Notiz/);
    }

    const earlier = (months: number) =>
      admin(
        `UPDATE app.inspection_event SET at = at - interval '${months} months' WHERE member_id = '${gone.id}';`,
      );
    earlier(23);
    await purgeInspections();
    expect(logged(gone.id)).toBe("departed,departure_extended,area_deleted");
    earlier(2);
    await purgeInspections();
    expect(logged(gone.id)).toBe("");
  });
});
