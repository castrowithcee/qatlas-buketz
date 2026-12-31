import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PageReview } from "@/lib/pages/review-rules";
import { fromLocalTime } from "@/lib/tasks/local-time";
import {
  acting,
  admin,
  call,
  enter,
  get,
  ids,
  leave,
  ok,
  place,
  post,
  refusal,
  role,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
  type Who,
} from "./ort-loeschen-daten";
import { psqlConnection, psqlSession } from "./stack";

// When pages are to be checked again, and who is told of it (app.tell_page_reviews). The test gives the moment itself
// and never waits. Every day here lies ahead of the real time, with which the worker of the stack asks.

let teamspace = "";
const people = ["manager", "member", "plain", "owner"] as const;
const accounts = Object.values(ids)
  .map((id) => `'${id}'`)
  .join(",");

const today = (zone = "Europe/Berlin") =>
  sql(`SELECT (now() AT TIME ZONE '${zone}')::date`);
const after = (day: string, days: number) =>
  new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
const inDays = (days: number) => after(today(), days);

const at = (date: string, time: string, zone = "Europe/Berlin") =>
  fromLocalTime({ date, time }, zone)!;
const tell = (moment: string) =>
  sql(`SELECT app.tell_page_reviews('${moment}')`);
/** What the account was told, the oldest first. */
const told = (n: Name) =>
  sql(
    `SELECT review_kind || ' ' || review_due_on || CASE WHEN review_stands_in THEN ' instead' ELSE '' END
       FROM app.notification WHERE account_id = '${ids[n]}' AND event = 'page_review' ORDER BY created_at`,
  )
    .split("\n")
    .filter(Boolean);

type Page = { id: string; version: number };
const create = (at = teamspace) =>
  post<Page>(`/teamspaces/${at}/pages`, { title: "Preisliste" });
const reviewOf = (page: Page, who?: Who) =>
  get<PageReview>(`/pages/${page.id}/review`, who);
const patch = (page: Page, body: object, who?: Who) =>
  call("PATCH", `/pages/${page.id}/review`, who, body);
const set = async (page: Page, body: object, who?: Who) =>
  ok<PageReview>(await patch(page, { version: 0, ...body }, who));
const check = (page: Page, body: object, who?: Who) =>
  call("POST", `/pages/${page.id}/review/check`, who, body);

type Told = {
  id: string;
  event: string;
  pageId: string;
  pageTitle: string;
  actor: null;
  readAt: string | null;
  review: { kind: string; dueOn: string; isOpen: boolean; standsIn: boolean };
};
const notifications = async (who?: Who) =>
  (
    await get<{ data: Told[] }>(
      "/notifications?fields=id,event,pageId,pageTitle,actor,readAt,review",
      who,
    )
  ).data;

beforeAll(async () => {
  await setUp();
  teamspace = await place("teamspace", "Handbuch", "member");
  enter("teamspace", teamspace, "plain", "viewer");
});

beforeEach(() => {
  admin(`DELETE FROM app.page_review WHERE workspace_id = '${ws.own}';
DELETE FROM app.notification WHERE account_id IN (${accounts});
DELETE FROM app.notification_setting WHERE account_id IN (${accounts});
DELETE FROM app.account_time_zone WHERE account_id IN (${accounts});
DELETE FROM app.watch WHERE account_id IN (${accounts});`);
});

afterAll(tearDown);

describe("the review of a page", () => {
  it("is set, moved and ended without a version of the page", async () => {
    const page = await create();
    const never = {
      ...{ days: null, dueOn: null, isDue: false, responsible: null },
    };
    expect(await reviewOf(page)).toEqual({ version: 0, ...never });
    expect(await get(`/pages/${page.id}?fields=review`)).toEqual({
      review: null,
    });

    const first = await set(page, { days: 30 });
    expect(first).toEqual({
      ...{ version: 1, days: 30, dueOn: inDays(30), isDue: false },
      responsible: {
        ...{ id: ids.manager, name: "Konto manager", hasAccess: true },
      },
    });
    expect(await get(`/pages/${page.id}?fields=review`, "plain")).toEqual({
      review: first,
    });
    // Set already.
    expect(await set(page, { version: 1, days: 30 }, "member")).toEqual(first);
    expect(
      await set(page, { version: 1, dueOn: inDays(3) }, "member"),
    ).toMatchObject({
      ...{ version: 2, days: null, dueOn: inDays(3) },
      responsible: { id: ids.manager },
    });
    expect(
      await set(page, { version: 2, responsibleId: ids.plain }),
    ).toMatchObject({ version: 3, dueOn: inDays(3) });
    expect(await set(page, { version: 3, dueOn: null })).toEqual({
      version: 4,
      ...never,
    });

    expect(await get(`/pages/${page.id}`)).toMatchObject({
      version: page.version,
    });
    expect(
      sql(`SELECT count(*) FROM app.page_version WHERE page_id = '${page.id}'`),
    ).toBe("1");
    // Also not where it is told what changed: that names the page, as for labels.
    expect(
      sql(`SELECT string_agg(DISTINCT object_type || version, ',') FROM app.change
            WHERE workspace_id = '${ws.own}' AND object_id = '${page.id}'`),
    ).toBe(`page${page.version}`);
  });

  it("is not overwritten by somebody who has not seen it, also after it was ended", async () => {
    const page = await create();
    await set(page, { days: 7 });
    const refused = await refusal(
      await patch(page, { version: 0, days: 90 }, "member"),
      409,
      "version_conflict",
    );
    expect(refused.currentVersion).toBe(1);
    await set(page, { version: 1, dueOn: null });
    await refusal(
      await patch(page, { version: 0, days: 90 }),
      409,
      "version_conflict",
    );
    const both = await Promise.all(
      [14, 30].map((days) => patch(page, { version: 2, days })),
    );
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
  });

  it("takes only a day ahead and somebody who sees the page", async () => {
    const page = await create();
    for (const [body, field] of [
      [{ dueOn: today() }, "dueOn"],
      [{ dueOn: inDays(-1) }, "dueOn"],
      [{ days: 7, responsibleId: ids.admin }, "responsibleId"],
      [{ days: 7, responsibleId: ids.outsider }, "responsibleId"],
      [{ days: 7, responsibleId: randomUUID() }, "responsibleId"],
      // There is nothing to be responsible for.
      [{ responsibleId: ids.member }, "responsibleId"],
    ] as const) {
      const error = await refusal(
        await patch(page, { version: 0, ...body }),
        400,
        "invalid_request",
      );
      expect(error, JSON.stringify(body)).toMatchObject({ field });
    }
    for (const body of [{ days: 8 }, { days: 7, dueOn: inDays(3) }, {}]) {
      await refusal(
        await patch(page, { version: 0, ...body }),
        400,
        "invalid_request",
      );
    }
    expect(await reviewOf(page)).toMatchObject({ version: 0 });
  });

  it("is for a person, never for an agent of the workspace", async () => {
    const page = await create();
    await set(page, { days: 7 });
    const agent = randomUUID();
    const out = psqlSession(
      "postgres",
      `BEGIN;
INSERT INTO app.auth_user (id, name, email, email_verified, is_agent)
  VALUES ('${agent}', 'Martina', 'agent:${agent}', false, true);
INSERT INTO app.agent (user_id, workspace_id, responsible_id, name)
  VALUES ('${agent}', '${ws.own}', '${ids.member}', 'Martina');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${agent}', ${role("guest")});
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${teamspace}', '${ws.own}', 'teamspace', '${agent}', ${role("project_editor")});
SELECT 'edits: ' || app.account_has_place_permission('${agent}', '${teamspace}', 'project.edit');
SELECT 'is one: ' || (app.page_reviewer('${page.id}', '${agent}')).sees;
UPDATE app.page_review SET responsible_id = '${agent}' WHERE page_id = '${page.id}';
ROLLBACK;`,
    );
    expect(out).toContain("edits: true");
    expect(out).toContain("is one: false");
    expect(out).toContain("an agent is no person");
  });

  it("begins anew once the page was checked", async () => {
    const page = await create();
    await refusal(await check(page, { version: 0 }), 409, "conflict");
    await set(page, { days: 14 });
    // As if two weeks had gone by.
    sql(
      `UPDATE app.page_review SET since = since - 14, due_on = due_on - 14 WHERE page_id = '${page.id}'`,
    );
    const due = await reviewOf(page);
    expect(due).toMatchObject({ version: 2, isDue: true, dueOn: today() });
    await refusal(
      await check(page, { version: 2, dueOn: inDays(9) }),
      400,
      "invalid_request",
    );
    expect(await ok(await check(page, { version: 2 }, "member"))).toMatchObject(
      {
        ...{ version: 3, days: 14, dueOn: inDays(14), isDue: false },
        responsible: { id: ids.manager },
      },
    );

    // A day of its own needs the next one.
    await set(page, { version: 3, dueOn: inDays(5) });
    await refusal(await check(page, { version: 4 }), 400, "invalid_request");
    expect(
      await ok(await check(page, { version: 4, dueOn: inDays(50) })),
    ).toMatchObject({ version: 5, days: null, dueOn: inDays(50) });
    expect(
      await ok(await check(page, { version: 5, dueOn: null })),
    ).toMatchObject({ version: 6, dueOn: null, responsible: null });
  });

  it("follows the rights to change the page", async () => {
    const page = await create();
    const change = { version: 0, days: 7 };
    for (const [who, status, code] of [
      ["plain", 403, "forbidden"],
      ["admin", 404, "not_found"],
      ["outsider", 404, "not_found"],
      ["outsiderAgent", 404, "not_found"],
      ["stranger", 404, "not_found"],
    ] as const) {
      await refusal(await patch(page, change, who), status, code);
      await refusal(await check(page, { version: 0 }, who), status, code);
      if (status === 404) {
        await refusal(
          await call("GET", `/pages/${page.id}/review`, who),
          404,
          "not_found",
        );
      }
    }
    const level = (name: string) =>
      admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.member}', true);
UPDATE app.api_token SET knowledge_level = '${name}', read_only = false WHERE user_id = '${ids.member}';
COMMIT;`);
    for (const name of ["read", "comment"]) {
      level(name);
      await refusal(await patch(page, change, "memberAgent"), 403, "forbidden");
    }
    level("edit");
    expect(await set(page, change, "memberAgent")).toMatchObject({
      responsible: { id: ids.member },
    });
    level("manage");

    const direct = `UPDATE page_review SET due_on = due_on + 1 WHERE page_id = '${page.id}';`;
    const again = { version: 1, days: 90 };
    const lock = (protection: string) =>
      call("PUT", `/pages/${page.id}/protection`, "manager", { protection });
    await ok(await lock("locked"));
    await refusal(await patch(page, again), 409, "page_locked");
    await refusal(await check(page, { version: 1 }), 409, "page_locked");
    expect(acting("member", direct)).toContain("the page is locked");
    await ok(await lock("none"));
    await ok(
      await call("PUT", `/pages/${page.id}/editors`, "manager", {
        accounts: [ids.manager],
      }),
    );
    await refusal(await patch(page, again, "member"), 403, "page_restricted");
    expect(acting("member", direct)).toContain("the page is restricted");
    await set(page, again);

    // Nobody tells what the worker has told, and only the worker does.
    for (const statement of [
      "UPDATE page_review SET told_due = true;",
      "DELETE FROM page_review;",
      "SELECT app.tell_page_reviews(now());",
    ]) {
      expect(acting("manager", statement)).toMatch(/ERROR/);
    }
    for (const who of ["plain", "outsider"] as const) {
      expect(
        acting(who, "SELECT 'sees ' || count(*) FROM page_review;"),
      ).toContain(`sees ${who === "plain" ? 1 : 0}`);
    }
  });

  it("tells whoever was only given the page nothing of it", async () => {
    const page = await create();
    await set(page, { days: 7 });
    admin(`INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id)
  VALUES ('${randomUUID()}', '${page.id}', '${teamspace}', '${ws.own}', '${ids.leaver}', ${role("project_editor")});`);
    expect(await get(`/shared-pages/${page.id}`, "leaver")).not.toHaveProperty(
      "review",
    );
    await refusal(
      await call("GET", `/pages/${page.id}/review`, "leaver"),
      404,
      "not_found",
    );
    expect(
      acting(
        "leaver",
        `SELECT set_config('buketz.shared_pages', 'on', true) \\g /dev/null
SELECT 'sees ' || count(*) FROM page_review;`,
      ),
    ).toContain("sees 0");
    // No notification would reach that account.
    await refusal(
      await patch(page, { version: 1, responsibleId: ids.leaver }),
      400,
      "invalid_request",
    );
  });

  it("stays with a page that moves and is not copied", async () => {
    const page = await create();
    const review = await set(page, { days: 30, responsibleId: ids.plain });
    const target = await place("teamspace", "Archiv");
    const { pages } = await post<{ pages: { id: string }[] }>("/pages/copy", {
      ...{ pages: [page.id], teamspaceId: target },
    });
    expect(await reviewOf(pages[0] as Page)).toMatchObject({
      ...{ version: 0, dueOn: null },
    });
    await ok(
      await call("PUT", `/pages/${page.id}/place`, "manager", {
        ...{ version: page.version, teamspaceId: target },
      }),
    );
    // Where that person sees nothing.
    expect(await reviewOf(page)).toEqual({
      ...review,
      responsible: { ...review.responsible, hasAccess: false },
    });
  });
});

describe("when a page is due", () => {
  it.each([7, 14, 30, 90])(
    "after %i days its responsible person is told once, a week before only when that is more than 14 days",
    async (days) => {
      const page = await create();
      const due = inDays(days);
      await set(page, { days, responsibleId: ids.plain });
      const before = after(due, -7);
      tell(at(before, "07:59"));
      expect(told("plain")).toEqual([]);
      tell(at(before, "08:00"));
      tell(at(before, "08:01"));
      tell(at(due, "07:59"));
      const soon = days > 14 ? [`soon ${due}`] : [];
      expect(told("plain")).toEqual(soon);
      tell(at(due, "08:00"));
      tell(at(due, "08:01"));
      tell(at(after(due, 100), "08:00"));
      expect(told("plain")).toEqual([...soon, `due ${due}`]);
      for (const n of ["manager", "member", "owner"] as const) {
        expect(told(n), n).toEqual([]);
      }
    },
  );

  it("is told a week before a day of its own that lies more than 14 days ahead", async () => {
    const [near, far] = [await create(), await create()];
    await set(near, { dueOn: inDays(14) });
    await set(far, { dueOn: inDays(15) });
    tell(at(inDays(8), "08:00"));
    expect(told("manager")).toEqual([`soon ${inDays(15)}`]);
  });

  it("is told later when the worker was off, and not of the week before once the day has come", async () => {
    const page = await create();
    await set(page, { days: 30 });
    tell(at(inDays(75), "12:00"));
    expect(told("manager")).toEqual([`due ${inDays(30)}`]);
  });

  it("is told once when several calls run at the same time", async () => {
    await set(await create(), { days: 7 });
    const moment = at(inDays(7), "08:00");
    await Promise.all(
      Array.from({ length: 3 }, () => {
        const session = psqlConnection("postgres");
        const done = once(session, "exit");
        session.stdout!.resume();
        session.stdin!.end(`SELECT app.tell_page_reviews('${moment}');\n`);
        return done;
      }),
    );
    expect(told("manager")).toEqual([`due ${inDays(7)}`]);
  });

  it("is told again for the next day and to the next person, but nobody twice of the same one", async () => {
    const page = await create();
    await set(page, { dueOn: inDays(3) });
    tell(at(inDays(3), "09:00"));
    await ok(await check(page, { version: 1, dueOn: inDays(6) }));
    tell(at(inDays(6), "09:00"));
    const both = [`due ${inDays(3)}`, `due ${inDays(6)}`];
    expect(told("manager")).toEqual(both);

    await set(page, { version: 2, responsibleId: ids.member });
    tell(at(inDays(6), "10:00"));
    expect(told("member")).toEqual([`due ${inDays(6)}`]);
    await set(page, { version: 3, responsibleId: ids.manager });
    tell(at(inDays(6), "11:00"));
    expect(told("manager")).toEqual(both);
  });

  it.each([
    ["Pacific/Kiritimati", null],
    ["Pacific/Pago_Pago", null],
    // The clocks change on that day.
    ["Europe/Berlin", "2090-03-26"],
    ["Europe/Berlin", "2090-10-29"],
    ["America/New_York", "2090-03-12"],
  ])(
    "follows the clock of the responsible person in %s",
    async (zone, dueOn) => {
      sql(
        `INSERT INTO app.account_time_zone (account_id, time_zone, chosen) VALUES ('${ids.plain}', '${zone}', true)`,
      );
      const page = await create();
      const review = await set(page, {
        ...(dueOn ? { dueOn } : { days: 7 }),
        responsibleId: ids.plain,
      });
      const due = review.dueOn!;
      expect(due).toBe(dueOn ?? after(today(zone), 7));
      const ofDay = () => told("plain").filter((it) => it.startsWith("due"));
      tell(at(due, "07:59", zone));
      expect(ofDay()).toEqual([]);
      tell(at(due, "08:00", zone));
      expect(ofDay()).toEqual([`due ${due}`]);
    },
  );

  it.each([
    [
      "lost the access",
      () => leave(teamspace, "plain"),
      () => enter("teamspace", teamspace, "plain", "viewer"),
    ],
    [
      "has a locked account",
      () =>
        sql(
          `UPDATE app.auth_user SET locked_at = now() WHERE id = '${ids.plain}'`,
        ),
      () =>
        sql(
          `UPDATE app.auth_user SET locked_at = NULL WHERE id = '${ids.plain}'`,
        ),
    ],
    [
      "deleted the account",
      () =>
        sql(
          `UPDATE app.auth_user SET locked_at = now(), deleted_at = now() WHERE id = '${ids.plain}'`,
        ),
      () =>
        sql(
          `UPDATE app.auth_user SET locked_at = NULL, deleted_at = NULL WHERE id = '${ids.plain}'`,
        ),
    ],
  ])(
    "is told to those who manage the place when the person %s",
    async (_, lose, giveBack) => {
      const page = await create();
      await set(page, { days: 7, responsibleId: ids.plain });
      lose();
      try {
        expect(await reviewOf(page, "member")).toMatchObject({
          responsible: { id: ids.plain, hasAccess: false },
        });
        tell(at(inDays(7), "08:00"));
        tell(at(inDays(8), "08:00"));
        const instead = [`due ${inDays(7)} instead`];
        expect(Object.fromEntries(people.map((n) => [n, told(n)]))).toEqual({
          manager: instead,
          owner: instead,
          member: [],
          plain: [],
        });
        expect(await notifications()).toMatchObject([
          { pageId: page.id, review: { standsIn: true } },
        ]);
      } finally {
        giveBack();
      }
      tell(at(inDays(9), "08:00"));
      expect(told("plain")).toEqual([]);
    },
  );

  it("is told to them too when the account is gone for good", async () => {
    const page = await create();
    const gone = randomUUID();
    admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${gone}', 'Weg', '${gone}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${gone}', ${role("member")});
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${teamspace}', '${ws.own}', 'teamspace', '${gone}', ${role("project_viewer")});`);
    await set(page, { days: 7, responsibleId: gone });
    sql(`DELETE FROM app.auth_user WHERE id = '${gone}'`);
    expect(await reviewOf(page)).toMatchObject({
      ...{ dueOn: inDays(7), responsible: null },
    });
    tell(at(inDays(7), "08:00"));
    expect(told("manager")).toEqual([`due ${inDays(7)} instead`]);
  });

  it("waits in an archived place and in the trash", async () => {
    const page = await create();
    await set(page, { days: 7 });
    const moment = at(inDays(7), "08:00");
    const archive = (value: string) =>
      sql(
        `UPDATE app.teamspace SET archived_at = ${value} WHERE id = '${teamspace}'`,
      );
    archive("now()");
    tell(moment);
    archive("NULL");
    await ok(
      await call("DELETE", `/pages/${page.id}`, "manager", undefined, {
        "If-Match": String(page.version),
      }),
    );
    tell(moment);
    expect(told("manager")).toEqual([]);
    const version = Number(
      sql(`SELECT version FROM app.page WHERE id = '${page.id}'`),
    );
    await ok(
      await call("POST", `/pages/${page.id}/restore`, "manager", { version }),
    );
    tell(at(inDays(20), "08:00"));
    expect(told("manager")).toEqual([`due ${inDays(7)}`]);
  });

  it("is not told to somebody who muted the page, and nowhere to somebody who turned it off", async () => {
    const page = await create();
    await set(page, { days: 7 });
    sql(
      `INSERT INTO app.watch (account_id, page_id, state) VALUES ('${ids.manager}', '${page.id}', 'muted')`,
    );
    tell(at(inDays(7), "08:00"));
    expect(told("manager")).toEqual([]);

    const settings = await get<{ events: object[] }>("/notifications/settings");
    expect(settings.events).toContainEqual({
      ...{ event: "page_review", inApp: true, onPhone: true },
    });
    await ok(
      await call("PATCH", "/notifications/settings/page_review", "manager", {
        ...{ inApp: false, onPhone: false },
      }),
    );
    await set(await create(), { days: 7 });
    tell(at(inDays(7), "08:01"));
    expect(await notifications()).toEqual([]);
  });
});

describe("the notification", () => {
  it("names the page and the day, and is over once the page was checked", async () => {
    const page = await create();
    await set(page, { days: 7, responsibleId: ids.member });
    tell(at(inDays(7), "08:00"));
    const expected = {
      ...{ event: "page_review", pageId: page.id, pageTitle: "Preisliste" },
      ...{ actor: null, readAt: null },
      review: {
        ...{ kind: "due", dueOn: inDays(7), isOpen: true, standsIn: false },
      },
    };
    for (const who of ["member", "memberAgent"] as const) {
      expect(await notifications(who)).toMatchObject([expected]);
    }
    // One about a change of the page stands beside it.
    sql(`INSERT INTO app.notification (account_id, event, events, page_id)
         VALUES ('${ids.member}', 'page_change', '{page_change}', '${page.id}')`);
    expect(await notifications("member")).toHaveLength(2);

    sql(
      `UPDATE app.page_review SET since = since - 7, due_on = due_on - 7 WHERE page_id = '${page.id}'`,
    );
    await ok(await check(page, { version: 2 }, "member"));
    // The same day as before came of that, so set another one.
    await set(page, { version: 3, days: 90 }, "member");
    const [review] = (await notifications("member")).filter(
      ({ event }) => event === "page_review",
    );
    expect(review).toMatchObject({
      readAt: expect.any(String),
      review: { isOpen: false },
    });
  });

  it("is hidden while the account does not see the page", async () => {
    const page = await create();
    await set(page, { days: 7, responsibleId: ids.plain });
    tell(at(inDays(7), "08:00"));
    expect(await notifications("plain")).toHaveLength(1);
    leave(teamspace, "plain");
    try {
      expect(await notifications("plain")).toEqual([]);
    } finally {
      enter("teamspace", teamspace, "plain", "viewer");
    }
  });
});
