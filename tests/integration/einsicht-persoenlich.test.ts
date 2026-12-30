import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  answerInspection,
  changeInspectionSettings,
  endInspection,
  getInspectedArea,
  getInspectionSettings,
  inspectionDenied,
  listInspectionApprovers,
  listInspectionLog,
  listInspections,
  recordInspectionCopy,
  startInspection,
  withInspection,
  type InspectionRules,
} from "@/lib/inspection";
import {
  logInspectionEvents,
  mailInspectedMember,
  purgeInspections,
  tendInspections,
} from "@/lib/inspection/worker";
import { withActingAccount } from "@/lib/db";
import type { Mail } from "@/lib/mail";
import { listNotifications } from "@/lib/notifications";
import { notificationText } from "@/lib/notifications/text";
import { getPersonal, listPersonal, openPersonal } from "@/lib/personal";
import { createOwnProject, listOwnProjects } from "@/lib/projects/own";
import { createRole } from "@/lib/roles";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  ok,
  pageRows,
  role,
  setUp,
  sql,
  team,
  tearDown,
  ws,
} from "./persoenlicher-bereich-daten";
import { baseUrl, psqlSession } from "./stack";

// Looking into the personal area of a member. The operations run against the runtime role through
// psql-db.ts. Time passes by moving what the database has stored.
vi.mock("@/lib/db", async () => import("./psql-db"));

// Next to those of setUp: a second owner, and one who also runs the instance.
const partner: Actor = { accountId: randomUUID() };
const operator: Actor = { accountId: randomUUID() };
const owner = actor("owner");
const member = actor("member");
const extra = `'${partner.accountId}', '${operator.accountId}'`;
const ownerToken: Actor = { ...owner, tokenId: randomUUID() };

const TITLE = "Zitherprobe";
const page = randomUUID();
const trashed = randomUUID();
let area = "";
let ownersArea = "";
let project = "";

const open = async (
  who = owner,
  input: Partial<Parameters<typeof startInspection>[2]> = {},
) => {
  const result = await startInspection(who, ws.own, {
    memberId: ids.member,
    reason: "Vertretung",
    until: null,
    ...input,
  });
  if (!("id" in result)) throw new Error(result.status);
  return result;
};
const opened = async (who = owner) => (await open(who)).id;
const read = (
  inspection: string,
  who = owner,
  object: Parameters<typeof withInspection>[2] = { kind: "page", id: page },
) =>
  withInspection(who, inspection, object, async (client) => {
    const { rows } = await client.query<{ title: string }>(
      "SELECT title FROM page WHERE place_id = $1",
      [area],
    );
    return rows.map(({ title }) => title);
  });
const reads = async (inspection: string, who = owner) =>
  (await read(inspection, who)).status === "open";
const stateOf = (inspection: string) =>
  sql(`SELECT state FROM app.inspection WHERE id = '${inspection}'`);
const endOf = (inspection: string) =>
  sql(
    `SELECT string_agg(end_reason, ',') FROM app.inspection_event WHERE inspection_id = '${inspection}' AND kind = 'ended'`,
  );
const kinds = async (who: Actor, inspectionId: string, mine = false) =>
  (
    await listInspectionLog(who, ws.own, {
      mine,
      inspectionId,
      limit: 100,
      after: null,
    })
  )?.items
    .map(({ kind }) => kind)
    .reverse();
const told = async (who: Actor) =>
  (await listNotifications(who, { limit: 50, after: null })).items.flatMap(
    (item) => (item.inspection ? [notificationText(item)] : []),
  );
const rules = (change: Partial<InspectionRules>, who = partner) =>
  changeInspectionSettings(who, ws.own, change);
/** Everything as a new workspace has it, without anything open or told. */
const reset = () =>
  admin(`DELETE FROM app.inspection WHERE workspace_id = '${ws.own}';
DELETE FROM app.inspection_event WHERE workspace_id = '${ws.own}';
DELETE FROM app.inspection_setting WHERE workspace_id = '${ws.own}';`);
/** The waiting rules count from now on. */
const week = () =>
  admin(
    `UPDATE app.inspection_setting SET next_at = next_at - interval '7 days' WHERE workspace_id = '${ws.own}';`,
  );
const earlier = (inspection: string, days: number) =>
  admin(`UPDATE app.inspection SET created_at = created_at - interval '${days} days', opened_at = opened_at - interval '${days} days',
  ends_at = ends_at - interval '${days} days', closed_at = closed_at - interval '${days} days' WHERE id = '${inspection}';
UPDATE app.inspection_event SET at = at - interval '${days} days' WHERE inspection_id = '${inspection}';`);
/** The worker of the stack does the same every minute, and one of both at a time. */
const tend = async (done: () => boolean) => {
  for (let i = 0; i < 50 && !done(); i++) await tendInspections();
  expect(done()).toBe(true);
};

beforeAll(async () => {
  // The mail links to the app. Nothing here needs the real secret.
  vi.stubEnv("PUBLIC_URL", baseUrl);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  const people = `'${ids.owner}', '${ids.admin}', '${ids.member}', '${ids.outsider}', ${extra}`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ('${partner.accountId}', 'Konto partner', 'partner-${partner.accountId}@qatlas-one.test', true),
  ('${operator.accountId}', 'Konto operator', 'operator-${operator.accountId}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${partner.accountId}', ${role("owner")}), ('${ws.own}', '${operator.accountId}', ${role("owner")});
INSERT INTO app.instance_admin (user_id) VALUES ('${operator.accountId}');
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
  SELECT 's', 'b', id, true FROM app.auth_user WHERE id IN (${people});
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${people});
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${ownerToken.tokenId}', '${ids.owner}', 'einsicht', '${createApiTokenValue().hash}', 'bkz_');`);
  for (const who of [member, owner]) {
    const result = await openPersonal(who, ws.own);
    if (result.status !== "open") throw new Error(result.status);
    if (who === member) area = result.personal.id;
    else ownersArea = result.personal.id;
  }
  const created = await createOwnProject(member, ws.own, "Zitherbau");
  if (created.status !== "created") throw new Error(created.status);
  project = created.project.id;
  admin(
    `${pageRows(ws.own, [
      { id: page, place: area, title: TITLE },
      { id: trashed, place: area, title: "Verworfen" },
    ])}
UPDATE app.page SET deleted_at = now() WHERE id = '${trashed}';`,
  );
});

afterAll(() => {
  vi.unstubAllEnvs();
  tearDown();
  admin(`DELETE FROM app.auth_user WHERE id IN (${extra});`);
});

describe("the right", () => {
  it("belongs to the owners and never counts for a token or who runs the instance", async () => {
    const denied: [Actor, string | null][] = [
      [owner, null],
      [partner, null],
      [operator, "instance_admin"],
      [ownerToken, "forbidden"],
      [actor("admin"), "forbidden"],
      [member, "forbidden"],
      [actor("outsider"), "not_found"],
      [actor("instance"), "not_found"],
    ];
    for (const [who, status] of denied) {
      expect(await inspectionDenied(who, ws.own), who.accountId).toBe(status);
      if (!status) continue;
      expect(
        await startInspection(who, ws.own, {
          memberId: ids.colleague,
          reason: "Vertretung",
          until: null,
        }),
      ).toEqual({ status });
      expect(await listInspections(who, ws.own)).toEqual([]);
      expect(
        await listInspectionLog(who, ws.own, { limit: 1, after: null }),
      ).toBeNull();
    }
    admin(
      `UPDATE app.auth_user SET two_factor_enabled = false WHERE id = '${partner.accountId}';`,
    );
    expect(await inspectionDenied(partner, ws.own)).toBe("totp_required");
    admin(
      `UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${partner.accountId}';`,
    );
  });

  it("goes into an own role only from somebody who has it", async () => {
    const create = (who: Actor) =>
      createRole(who, ws.own, {
        level: "workspace",
        name: `Einsicht ${who.accountId}`,
        permissions: ["personal.inspect"],
      });
    expect(await create(operator)).toEqual({ status: "permission_not_held" });
    const made = await create(owner);
    if (made.status !== "created") throw new Error(made.status);
    const may = (who: Actor, roleId: string) =>
      withActingAccount(who, async (client) => {
        const { rows } = await client.query<{ may: boolean }>(
          "SELECT app.may_assign_role($1, $2) AS may",
          [ws.own, roleId],
        );
        return rows[0]!.may;
      });
    expect(await may(operator, made.role.id)).toBe(false);
    expect(await may(owner, made.role.id)).toBe(true);
    // Who runs the instance still makes others owners.
    expect(await may(operator, sql(`SELECT ${role("owner")}`))).toBe(true);
    expect(await may(actor("admin"), sql(`SELECT ${role("owner")}`))).toBe(
      false,
    );
  });
});

describe("an inspection", () => {
  it("takes a reason, an end in the future and an area", async () => {
    const start = (input: object) =>
      startInspection(owner, ws.own, {
        memberId: ids.member,
        reason: "Vertretung",
        until: null,
        ...input,
      });
    const none = { status: "nothing_to_inspect" };
    expect(await start({ reason: " \n\t" })).toEqual({
      status: "invalid_reason",
    });
    // Nothing that anybody could read.
    expect(await start({ reason: "\u00a0\u200b\u2060" })).toEqual({
      status: "invalid_reason",
    });
    expect(await start({ reason: "x".repeat(2001) })).toEqual({
      status: "invalid_reason",
    });
    expect(await start({ until: new Date(Date.now() - 1000) })).toEqual({
      status: "invalid_end",
    });
    expect(await start({ memberId: ids.owner })).toEqual({
      status: "own_area",
    });
    // No area, no member and nobody at all look the same.
    expect(await start({ memberId: ids.colleague })).toEqual(none);
    expect(await start({ memberId: ids.outsider })).toEqual(none);
    expect(await start({ memberId: randomUUID() })).toEqual(none);
    expect(
      sql(
        `SELECT count(*) FROM app.inspection WHERE workspace_id = '${ws.own}'`,
      ),
    ).toBe("0");
  });

  it("is the only way in, and only for reading with an entry in the log", async () => {
    reset();
    expect(await getPersonal(owner, area)).toBeNull();
    const id = await opened();
    expect(await open()).toEqual({ status: "already_running", id });

    expect(await getInspectedArea(owner, id)).toMatchObject({
      id: area,
      workspaceId: ws.own,
      member: { id: ids.member },
      projects: [{ id: project, name: "Zitherbau" }],
      pages: [{ title: TITLE }],
    });
    const result = await read(id);
    expect(result).toMatchObject({ status: "open", value: [TITLE] });
    if (result.status !== "open") return;
    // The same object again within minutes stands there once.
    expect(await read(id)).toMatchObject({ entryId: result.entryId });
    expect(await kinds(partner, id)).toEqual([
      "opened",
      "object_opened",
      "object_opened",
    ]);

    // What does not lie in the area, in the trash included, and whoever else asks.
    for (const object of [
      { kind: "page", id: trashed },
      { kind: "page", id: team.page },
      { kind: "project", id: team.project },
      { kind: "area", id: ownersArea },
      { kind: "task", id: page },
    ] as const) {
      expect(await read(id, owner, object)).toEqual({ status: "not_open" });
    }
    for (const who of [partner, operator, member, actor("outsider")]) {
      expect(await read(id, who)).toEqual({ status: "not_open" });
    }
    expect(await read(id, ownerToken)).toEqual({ status: "not_open" });

    // The entry gives nothing but reading, and nothing to anybody else.
    const seen = `SELECT 'seen ' || count(*) FROM app.page WHERE place_id = '${area}';`;
    const named = (entry: string) =>
      `SELECT set_config('buketz.inspection_access', '${entry}', true) \\g /dev/null\n`;
    const only =
      "SELECT set_config('transaction_read_only', 'on', true) \\g /dev/null\n";
    expect(acting("owner", named(result.entryId) + only + seen)).toBe("seen 1");
    expect(acting("owner", named(result.entryId) + seen)).toBe("seen 0");
    expect(acting("admin", named(result.entryId) + only + seen)).toBe("seen 0");
    expect(acting("owner", named(randomUUID()) + only + seen)).toBe("seen 0");
    expect(acting("owner", only + seen)).toBe("seen 0");
    expect(
      acting(
        "owner",
        `${named(result.entryId)}${only}SELECT string_agg(p, ',') FROM unnest(ARRAY['project.view', 'project.comment', 'project.edit', 'project.history', 'project.manage']) p
          WHERE app.has_place_permission('${area}', p);`,
      ),
    ).toBe("project.view");
    // The entry of a page reaches the area that it lies in, not the project next to it.
    expect(
      acting(
        "owner",
        `${named(result.entryId)}${only}SELECT app.has_place_permission('${project}', 'project.view');`,
      ),
    ).toBe("f");
    const inProject = await read(id, owner, { kind: "project", id: project });
    expect(inProject).toMatchObject({ status: "open", value: [] });
    // One that is not committed could be taken back.
    expect(
      acting(
        "owner",
        `SELECT app.open_inspected_object('${id}', 'project', '${project}') AS entry \\gset
SELECT set_config('buketz.inspection_access', :'entry', true) \\g /dev/null
${only}${seen}`,
      ),
    ).toBe("seen 0");
    // An old one gives nothing any more.
    admin(
      `UPDATE app.inspection_event SET at = at - interval '11 minutes' WHERE id = '${result.entryId}';`,
    );
    expect(acting("owner", named(result.entryId) + only + seen)).toBe("seen 0");
  });

  it("shows nothing anywhere else", async () => {
    reset();
    const answers = async () => {
      const texts: string[] = [];
      for (const path of [
        `/search?q=${TITLE}`,
        "/search?q=Zitherbau",
        ...[
          "projects",
          "project-counts?groupBy=status",
          "tasks",
          "task-counts?groupBy=status",
          "boards",
          "file-entries",
          "personal-areas",
        ].map((list) => `/workspaces/${ws.own}/${list}`),
      ]) {
        const response = await call("owner", "GET", path);
        texts.push(`${path} ${response.status} ${await response.text()}`);
      }
      return texts;
    };
    const before = await answers();
    for (const text of before) expect(text).toContain(" 200 ");
    const id = await opened();
    await read(id);
    expect(await answers()).toEqual(before);
    expect(before.join()).not.toMatch(
      new RegExp([area, project, page, 'Zitherbau"', `${TITLE}"`].join("|")),
    );
    expect(await getPersonal(owner, area)).toBeNull();
    expect(
      (await listPersonal(owner, ws.own))!.areas.map((it) => it.id),
    ).toEqual([ownersArea]);
    expect(await listOwnProjects(owner, ws.own)).toMatchObject({
      own: [],
      shared: [],
    });
    expect((await call("owner", "GET", `/pages/${page}`)).status).toBe(404);
    // The number beside the bell and the list of a token leave the notifications out.
    const listed = await ok<{ data: { event: string }[]; unread: number }>(
      call("member", "GET", "/notifications?fields=event"),
    );
    expect(listed.data.map(({ event }) => event)).not.toContain("inspection");
  });

  it("copies only into a place of the team that the actor may edit", async () => {
    const id = await opened();
    const result = await read(id);
    if (result.status !== "open") throw new Error(result.status);
    const copy = (who: Actor, place: string) =>
      withActingAccount(who, (client) =>
        recordInspectionCopy(client, result.entryId, place),
      );
    expect(await copy(owner, area)).toBe(false);
    expect(await copy(owner, ownersArea)).toBe(false);
    expect(await copy(partner, team.teamspace)).toBe(false);
    expect(await copy(owner, team.teamspace)).toBe(true);
    const last = async (who: Actor, mine: boolean) =>
      (await listInspectionLog(who, ws.own, { mine, limit: 1, after: null }))!
        .items[0];
    expect(await last(partner, false)).toMatchObject({
      kind: "copied",
      object: { kind: "page", id: null, title: null },
      target: { id: team.teamspace, name: "Handbuch" },
    });
    expect(await last(member, true)).toMatchObject({
      kind: "copied",
      object: { kind: "page", id: page, title: TITLE },
      target: null,
    });
  });

  it("ends for good with its time, the right, the account and the setting", async () => {
    const losses: [string, () => unknown, () => unknown, string][] = [
      [
        "role",
        () =>
          admin(
            `UPDATE app.workspace_member SET role_id = ${role("member")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.owner}';`,
          ),
        () =>
          admin(
            `UPDATE app.workspace_member SET role_id = ${role("owner")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.owner}';`,
          ),
        "right_lost",
      ],
      [
        "lock",
        () =>
          admin(
            `UPDATE app.auth_user SET locked_at = now() WHERE id = '${ids.owner}';`,
          ),
        () =>
          admin(
            `UPDATE app.auth_user SET locked_at = NULL WHERE id = '${ids.owner}';`,
          ),
        "account_locked",
      ],
      [
        "instance",
        () =>
          admin(
            `INSERT INTO app.instance_admin (user_id) VALUES ('${ids.owner}');`,
          ),
        () =>
          admin(
            `DELETE FROM app.instance_admin WHERE user_id = '${ids.owner}';`,
          ),
        "instance_admin",
      ],
      [
        "setting",
        () => rules({ access: "off" }),
        async () => {
          await rules({ access: "reason" });
          week();
        },
        "setting_off",
      ],
    ];
    for (const [name, lose, regain, reason] of losses) {
      reset();
      const id = await opened();
      expect(await reads(id), name).toBe(true);
      await lose();
      expect(await reads(id), name).toBe(false);
      await regain();
      // The right is back, the inspection is not.
      expect(await reads(id), name).toBe(false);
      expect([stateOf(id), endOf(id)], name).toEqual(["ended", reason]);
      expect(await reads(await opened()), name).toBe(true);
    }

    reset();
    const { id } = await open(owner, {
      until: new Date(Date.now() + 86_400_000),
    });
    expect(await reads(id)).toBe(true);
    earlier(id, 2);
    expect(await reads(id)).toBe(false);
    expect(await listInspections(partner, ws.own)).toEqual([]);
    await tend(() => endOf(id) === "expired");
  });

  it("is seen and ended by everybody with the right", async () => {
    reset();
    const id = await opened();
    expect(await listInspections(partner, ws.own)).toMatchObject([
      {
        id,
        state: "open",
        member: { id: ids.member },
        account: { id: ids.owner },
        reason: "Vertretung",
        endsAt: null,
        own: false,
        canAnswer: false,
      },
    ]);
    for (const who of [member, operator, ownerToken, actor("outsider")]) {
      expect(await listInspections(who, ws.own)).toEqual([]);
      expect(await endInspection(who, id)).toEqual({ status: "not_found" });
    }
    expect(await endInspection(partner, id)).toEqual({ status: "ended" });
    expect(await endInspection(owner, id)).toEqual({
      status: "already_closed",
    });
    expect(endOf(id)).toBe("by_other");
    expect(await reads(id)).toBe(false);
  });
});

describe("a second person", () => {
  it("is neither who asks nor the member, and only then the area opens", async () => {
    reset();
    expect(await rules({ second_person: "on" })).toEqual({ status: "changed" });
    expect(
      (await listInspectionApprovers(owner, ws.own, ids.member)).map(
        ({ id }) => id,
      ),
    ).toEqual([partner.accountId]);
    for (const approverId of [
      ids.owner,
      ids.member,
      ids.admin,
      operator.accountId,
    ]) {
      await expect(open(owner, { approverId })).rejects.toThrow(
        "invalid_approver",
      );
    }
    const { status, id } = await open(owner, {
      approverId: partner.accountId,
    });
    expect(status).toBe("requested");
    expect(await reads(id)).toBe(false);
    expect(await answerInspection(owner, id, true)).toEqual({
      status: "not_yours",
    });
    for (const who of [member, actor("admin"), actor("outsider")]) {
      expect(await answerInspection(who, id, true)).toEqual({
        status: "not_found",
      });
    }
    expect(await answerInspection(operator, id, true)).toEqual({
      status: "instance_admin",
    });
    // The member hears of what was opened, not of what was asked for.
    expect(await told(member)).toEqual([]);
    expect(await told(partner)).toEqual([
      "bittet um Zustimmung zum Zugriff auf den persönlichen Bereich von Konto member, bis auf Widerruf. Begründung: „Vertretung“",
    ]);
    expect(await answerInspection(partner, id, true)).toEqual({
      status: "open",
    });
    expect(await reads(id)).toBe(true);
    expect(await told(owner)).toContain(
      "stimmt dem Zugriff auf den persönlichen Bereich von Konto member zu",
    );
    expect(await kinds(member, id, true)).toEqual([
      "requested",
      "approved",
      "opened",
      "object_opened",
    ]);
    await endInspection(owner, id);

    const declined = await opened();
    expect(await answerInspection(partner, declined, false)).toEqual({
      status: "declined",
    });
    expect(await reads(declined)).toBe(false);
    expect(await kinds(member, declined, true)).toEqual([]);
    const withdrawn = await opened();
    expect(await endInspection(owner, withdrawn)).toEqual({
      status: "withdrawn",
    });
    expect(await answerInspection(partner, withdrawn, true)).toEqual({
      status: "not_requested",
    });
  });

  it("is missing when the only other owner is the member", async () => {
    const ofPartner = { memberId: partner.accountId };
    admin(
      `INSERT INTO app.personal (id, workspace_id, owner_id) VALUES ('${randomUUID()}', '${ws.own}', '${partner.accountId}');`,
    );
    await expect(open(owner, ofPartner)).rejects.toThrow("no_approver");
    // With one owner left, nobody can look into the area of that one.
    expect(
      await startInspection(actor("admin"), ws.own, {
        ...ofPartner,
        reason: "Vertretung",
        until: null,
      }),
    ).toEqual({ status: "forbidden" });
  });
});

describe("the rules", () => {
  it("are for every member to read and for an owner in person to change", async () => {
    reset();
    for (const who of [member, actor("guest"), operator]) {
      expect(await getInspectionSettings(who, ws.own)).toEqual({
        rules: {
          access: "reason",
          second_person: "off",
          notify: "now",
          keep_months: "24",
          notice: "",
        },
        waiting: [],
      });
    }
    expect(await getInspectionSettings(ownerToken, ws.own)).toBeNull();
    expect(await getInspectionSettings(actor("outsider"), ws.own)).toBeNull();
    const off = { access: "off" } as const;
    expect(await rules(off, member)).toEqual({ status: "forbidden" });
    expect(await rules(off, actor("admin"))).toEqual({ status: "forbidden" });
    expect(await rules(off, ownerToken)).toEqual({ status: "forbidden" });
    expect(await rules(off, actor("outsider"))).toEqual({
      status: "not_found",
    });
    for (const wrong of [
      { access: "always" },
      { nothing: "off" },
      { notice: "x".repeat(2001) },
    ]) {
      expect(await rules(wrong as object)).toEqual({ status: "invalid" });
    }
  });

  it("get stricter at once and looser in seven days, unless that is taken back", async () => {
    reset();
    const settings = async () => (await getInspectionSettings(member, ws.own))!;
    await rules({ access: "off", notice: " Bei Fragen: Betriebsrat " });
    expect((await settings()).rules).toMatchObject({
      access: "off",
      notice: "Bei Fragen: Betriebsrat",
    });
    await expect(opened()).rejects.toThrow("access_off");
    expect(await told(member)).toEqual([]);

    await rules({ access: "reason" });
    expect(await settings()).toMatchObject({
      rules: { access: "off" },
      waiting: [{ rule: "access", value: "reason" }],
    });
    await expect(opened()).rejects.toThrow("access_off");
    // Whoever has or may have an area hears of it, a guest does not.
    expect(await told(member)).toEqual([
      expect.stringMatching(
        /^lockert eine Regel des Workspace\. Ab .+: Der Zugriff auf persönliche Bereiche ist mit Begründung möglich$/,
      ),
    ]);
    expect(await told(actor("guest"))).toEqual([]);

    await rules({ access: "off" });
    expect((await settings()).waiting).toEqual([]);
    expect(await told(member)).toHaveLength(2);
    week();
    await expect(opened()).rejects.toThrow("access_off");

    await rules({ access: "reason" });
    week();
    expect((await settings()).rules.access).toBe("reason");
    const id = await opened();
    // What runs keeps its rules when they get looser.
    await rules({ notify: "after_end", keep_months: "12" });
    expect((await settings()).rules).toMatchObject({
      notify: "now",
      keep_months: "24",
    });
    week();
    expect(await reads(id)).toBe(true);
    expect((await settings()).rules).toMatchObject({
      notify: "after_end",
      keep_months: "12",
    });
    const changes = (await listInspectionLog(owner, ws.own, {
      limit: 100,
      after: null,
    }))!.items.filter(({ rule }) => rule === "access");
    expect(changes.map(({ kind }) => kind)).toEqual([
      "rule_loosened",
      "rule_kept",
      "rule_loosened",
      "rule_changed",
    ]);
  });
});

describe("telling the member", () => {
  const mailed = async (inspection: string) => {
    const mails: Mail[] = [];
    await mailInspectedMember({ inspectionId: inspection }, async (mail) => {
      mails.push(mail);
    });
    return mails;
  };
  const jobs = (inspection: string) =>
    sql(
      `SELECT count(*) FROM app.job WHERE type = 'inspections.mail' AND payload ->> 'inspectionId' = '${inspection}'`,
    );

  it("happens at once, in the app and by mail, whatever is switched off", async () => {
    reset();
    expect(
      psqlSession(
        "buketz_app",
        `BEGIN; SELECT set_config('buketz.acting_account', '${ids.member}', true) \\g /dev/null
INSERT INTO app.notification_setting (account_id, event, in_app) VALUES ('${ids.member}', 'inspection', false); ROLLBACK;`,
      ),
    ).toContain("notification_setting_choice_check");
    const id = await opened();
    expect(await told(member)).toEqual([
      expect.stringMatching(
        /^hat Zugriff auf deinen persönlichen Bereich, seit .+, bis auf Widerruf\. Begründung: „Vertretung“$/,
      ),
    ]);
    expect(jobs(id)).toBe("1");
    const [mail] = await mailed(id);
    expect(mail!.to).toContain("member-");
    expect(mail!.text).toContain("Konto owner hat im Workspace");
    expect(mail!.text).toContain("Begründung: Vertretung");
  });

  it("waits for the end, but 30 days at most", async () => {
    reset();
    await rules({ notify: "after_end" });
    week();
    const first = await opened();
    await read(first);
    expect(await told(member)).toHaveLength(1);
    expect(await kinds(member, first, true)).toEqual([]);
    expect(await kinds(partner, first)).toEqual(["opened", "object_opened"]);
    await endInspection(owner, first);
    expect(await told(member)).toHaveLength(2);
    expect(await kinds(member, first, true)).toEqual([
      "opened",
      "object_opened",
      "ended",
    ]);
    expect(jobs(first)).toBe("1");

    const second = await opened();
    earlier(second, 29);
    await tendInspections();
    expect(jobs(second)).toBe("0");
    earlier(second, 1);
    await tend(() => jobs(second) === "1");
    expect(stateOf(second)).toBe("open");
    // Without an end whoever opened it is reminded, once.
    const reminder = `Dein Zugriff auf den persönlichen Bereich von Konto member läuft noch, bis auf Widerruf. Beende ihn, wenn du ihn nicht mehr brauchst`;
    await tendInspections();
    expect((await told(owner)).filter((it) => it === reminder)).toHaveLength(1);

    // A stricter rule also counts for what is open.
    const third = await opened(partner);
    expect(jobs(third)).toBe("0");
    await rules({ notify: "now" });
    expect(jobs(third)).toBe("1");
  });

  it("leaves the log as it is when the member is locked", async () => {
    reset();
    admin(
      `UPDATE app.auth_user SET locked_at = now() WHERE id = '${ids.member}';`,
    );
    const id = await opened();
    expect(await reads(id)).toBe(true);
    expect(await kinds(partner, id)).toEqual(["opened", "object_opened"]);
    expect(await mailed(id)).toEqual([]);
    admin(
      `UPDATE app.auth_user SET locked_at = NULL WHERE id = '${ids.member}';`,
    );
    expect(await told(member)).toHaveLength(1);
  });
});

describe("the log", () => {
  it("is written by nothing but the functions", async () => {
    reset();
    const id = await opened();
    await read(id);
    const written = `SELECT md5(string_agg((e.id, e.kind, e.at)::text, ',' ORDER BY e.seq)) FROM app.inspection_event e WHERE e.workspace_id = '${ws.own}'`;
    const before = sql(written);
    for (const statement of [
      "UPDATE app.inspection_event SET kind = 'opened'",
      "DELETE FROM app.inspection_event",
      `INSERT INTO app.inspection_event (workspace_id, kind, rule) VALUES ('${ws.own}', 'rule_changed', 'access')`,
      "TRUNCATE app.inspection_event",
      "UPDATE app.inspection SET reason = 'x'",
      "DELETE FROM app.inspection",
      "UPDATE app.inspection_setting SET value = 'reason'",
      `SELECT app.close_inspection('${id}', 'ended', NULL, 'expired')`,
      `SELECT app.begin_inspection('${id}')`,
    ]) {
      expect(acting("owner", `${statement};`), statement).toContain(
        "permission denied",
      );
      expect(psqlSession("buketz_app", `${statement};`), statement).toContain(
        "permission denied",
      );
    }
    // What deletes is only for the worker, and what is not over stays.
    expect(acting("owner", "SELECT app.purge_inspections();")).toContain(
      "only the worker",
    );
    await purgeInspections();
    expect(sql(written)).toBe(before);
  });

  it("goes out as lines without contents, each one", async () => {
    reset();
    const id = await opened();
    await read(id);
    const pending = () =>
      sql(
        `SELECT count(*) FROM app.inspection_event WHERE workspace_id = '${ws.own}' AND logged_at IS NULL`,
      );
    // Like the worker of the stack, which may have been faster.
    admin(
      `UPDATE app.inspection_event SET logged_at = NULL WHERE workspace_id = '${ws.own}';`,
    );
    const lines: object[] = [];
    for (let i = 0; i < 50 && pending() !== "0"; i++) {
      await logInspectionEvents((_level, _message, fields) => {
        lines.push(fields!);
      });
    }
    expect(pending()).toBe("0");
    for (const line of lines) {
      expect(line).toMatchObject({
        eventId: expect.any(String),
        event: expect.any(String),
        at: expect.any(String),
      });
      expect(JSON.stringify(line)).not.toMatch(/Vertretung|Zither|Konto /);
    }
  });

  it("is kept for the time of the workspace, with the names of accounts that are gone", async () => {
    reset();
    const id = await opened();
    await endInspection(owner, id);
    const running = await opened();
    admin(
      `UPDATE app.inspection_event SET logged_at = now() WHERE workspace_id = '${ws.own}';`,
    );
    earlier(id, 700);
    earlier(running, 2000);
    await purgeInspections();
    expect(stateOf(id)).toBe("ended");
    earlier(id, 60);
    await purgeInspections();
    expect(stateOf(id)).toBe("");
    // Not before the end of what it is about.
    expect(stateOf(running)).toBe("open");

    // As app.delete_account leaves the row, and then without one.
    admin(
      `UPDATE app.inspection SET member_id = '${randomUUID()}' WHERE id = '${running}';`,
    );
    const page = await listInspectionLog(partner, ws.own, {
      inspectionId: running,
      limit: 1,
      after: null,
    });
    expect(page!.items[0]!.inspection!.member.name).toBe("Gelöschtes Konto");
    // An area that is gone ends it, the log stays.
    admin(
      `UPDATE app.inspection SET area_id = '${randomUUID()}' WHERE id = '${running}';`,
    );
    expect(await reads(running)).toBe(false);
    await tend(() => endOf(running) === "area_gone");
  });

  it("is read page by page", async () => {
    reset();
    const id = await opened();
    await read(id);
    await endInspection(owner, id);
    const seen: string[] = [];
    let after: string | null = null;
    do {
      const next: Awaited<ReturnType<typeof listInspectionLog>> =
        await listInspectionLog(member, ws.own, {
          mine: true,
          limit: 1,
          after,
        });
      seen.push(...next!.items.map(({ kind }) => kind));
      after = next!.next;
    } while (after);
    expect(seen).toEqual(["ended", "object_opened", "opened"]);
    // A member asks for its own part only.
    expect(
      await listInspectionLog(member, ws.own, { limit: 1, after: null }),
    ).toBeNull();
  });
});

describe("a workspace from before", () => {
  it("lets nobody in for seven days", async () => {
    // As the migration leaves it.
    reset();
    admin(
      `INSERT INTO app.inspection_setting VALUES ('${ws.own}', 'access', 'off', 'reason', now() + interval '7 days');`,
    );
    await expect(opened()).rejects.toThrow("access_off");
    // An owner may decide against it meanwhile.
    await rules({ access: "off" });
    week();
    await expect(opened()).rejects.toThrow("access_off");
  });
});
