import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  listAuditContents,
  listAuditLines,
  type AuditContentCursor,
  type AuditFilter,
  type AuditLine,
  type AuditLineCursor,
} from "@/lib/audit";
import {
  acting,
  admin,
  call,
  enter,
  get,
  ids,
  newPlace,
  refusal,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
  type Who,
} from "./ort-loeschen-daten";
import { psqlSession } from "./stack";

// Who reads the audit log, and what it tells of places that somebody does not see.
vi.mock("@/lib/db", async () => import("./psql-db"));

const place = {} as Record<
  "hidden" | "open" | "teamspace" | "personal" | "ending" | "trashed",
  string
>;
const task = {} as Record<
  "hidden" | "open" | "both" | "purged" | "personal" | "ending",
  string
>;
const tokens = { places: randomUUID(), readOnly: randomUUID() };
const BY_NAME = {
  hidden: "Geheimes Projekt",
  open: "Offenes Projekt",
  teamspace: "Handbuch",
  personal: "Wird persönlich",
  ending: "Endet bald",
  trashed: "Liegt im Papierkorb",
};

const agentOf = (n: Name) =>
  sql(`SELECT id FROM app.api_token WHERE user_id = '${ids[n]}' LIMIT 1`);
const LONG = "15 minutes";
/** As if all that is in the log had happened earlier, so that what follows begins a line. */
const later = () =>
  admin(
    `UPDATE app.audit_entry SET at = at - interval '${LONG}', line_id = md5(line_id::text)::uuid WHERE workspace_id = '${ws.own}';`,
  );
const newTask = (title: string, ...projects: string[]): string => {
  const id = randomUUID();
  admin(`BEGIN;
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT '${id}', '${ws.own}', '${title}', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1);
INSERT INTO app.task_project (task_id, project_id, workspace_id)
  VALUES ${projects.map((p) => `('${id}', '${p}', '${ws.own}')`).join(",")};
COMMIT;`);
  return id;
};
const discard = (who: Who, ...tasks: string[]) => {
  expect(
    acting(
      who,
      `UPDATE app.task SET deleted_at = clock_timestamp() WHERE id IN (${tasks.map((id) => `'${id}'`).join(",")});`,
    ),
  ).not.toContain("ERROR");
};
const endForGood = (id: string) =>
  admin(
    `UPDATE app.task SET deleted_at = now() - interval '9999 days' WHERE id = '${id}';
DELETE FROM app.task WHERE id = '${id}';`,
  );

const all = async (n: Name, filter: AuditFilter = {}): Promise<AuditLine[]> => {
  const page = await listAuditLines({ accountId: ids[n] }, ws.own, {
    ...filter,
    limit: 100,
    after: null,
  });
  if (page.status !== "ok") throw new Error(page.status);
  expect(page.next).toBeNull();
  return page.items;
};
const contentsOf = async (n: Name, line: string, search?: string) => {
  const page = await listAuditContents({ accountId: ids[n] }, ws.own, line, {
    search,
    limit: 100,
    after: null,
  });
  if (page.status !== "ok") throw new Error(page.status);
  return page.items;
};
/** The first line that names it. Its id changes with later(). */
const lineOf = (id: string) =>
  sql(
    `SELECT e.line_id FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id WHERE i.object_id = '${id}' ORDER BY e.id LIMIT 1`,
  );
const NOWHERE = { state: "hidden", id: null, kind: null, name: null };
const NOTHING = {
  ...{ hidden: true, gone: false, id: null, titleId: null, title: null },
  ...{ version: null, contents: null },
};

beforeAll(async () => {
  await setUp();
  for (const name of ["hidden", "open", "personal", "ending"] as const) {
    place[name] = (await newPlace("project", BY_NAME[name])).id;
  }
  place.trashed = (await newPlace("project", BY_NAME.trashed)).id;
  place.teamspace = (await newPlace("teamspace", BY_NAME.teamspace)).id;
  for (const name of ["open", "personal", "ending", "trashed"] as const) {
    enter("project", place[name], "admin", "viewer");
  }
  enter("project", place.open, "member");
  // Nobody is refused for want of a second factor alone.
  const secured = (
    ["owner", "admin", "member", "stranger", "outsider"] as const
  )
    .map((n) => `'${ids[n]}'`)
    .join(",");
  admin(`UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${secured});
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) SELECT 's', 'b', id, true FROM app.auth_user WHERE id IN (${secured});
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.stranger}');
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids, read_only) VALUES
  ('${tokens.places}', '${ids.owner}', 'Nur ein Ort', '${randomUUID()}', 'x', '{}', '{${place.open}}', false),
  ('${tokens.readOnly}', '${ids.owner}', 'Nur lesen', '${randomUUID()}', 'x', NULL, NULL, true);`);

  task.hidden = newTask("Verborgene Kündigung", place.hidden);
  task.open = newTask("Offene Rechnung", place.open);
  task.both = newTask("In beiden", place.open, place.hidden);
  task.purged = newTask("Endgültig weg", place.open);
  task.personal = newTask("Später privat", place.personal);
  task.ending = newTask("Mit seinem Ort", place.ending);
  discard("manager", task.hidden);
  later();
  discard("managerAgent", task.open, task.both);
  later();
  discard("manager", task.purged);
  later();
  endForGood(task.purged);
  later();
  discard("manager", task.personal);
  later();
  discard("manager", task.ending);
  later();
  const trash = (id: string, when: string) =>
    `INSERT INTO app.trashed_place (place_id, workspace_id, kind, deleted_by, deleted_at) VALUES ('${id}', '${ws.own}', 'project', '${ids.manager}', ${when});`;
  const inTrash = newTask("Ort im Papierkorb", place.trashed);
  discard("manager", inTrash);
  admin(trash(place.trashed, "now()"));
  admin(trash(place.ending, "now() - interval '9999 days'"));
  for (let turn = 0; turn < 20; turn++) {
    if (sql(`SELECT app.purge_place('${place.ending}', 100)`) === "f") break;
  }
  expect(
    sql(`SELECT count(*) FROM app.project WHERE id = '${place.ending}'`),
  ).toBe("0");
  // No way of the app leads there, but the log must hold when one does.
  const area = randomUUID();
  expect(
    psqlSession(
      "postgres",
      `INSERT INTO app.personal (id, workspace_id, owner_id) VALUES ('${area}', '${ws.own}', '${ids.owner}');
SET session_replication_role = replica;
DELETE FROM app.place_member WHERE place_id = '${place.personal}';
UPDATE app.place SET area_id = '${area}' WHERE id = '${place.personal}';`,
    ),
  ).not.toContain("ERROR");
});
afterAll(tearDown);

describe("an owner", () => {
  it("sees every place and title, also of what is deleted for good", async () => {
    const lines = await all("owner");
    const [purge] = lines.filter((it) => it.actor.type === "system");
    expect(purge).toBeDefined();
    const byId = (id: string) => lines.find((it) => it.id === lineOf(id))!;
    expect(byId(task.hidden)).toMatchObject({
      ...{ action: "deleted", channel: "app", reason: null, count: 1 },
      actor: {
        type: "person",
        account: { id: ids.manager, name: "Konto manager", deleted: false },
        ...{ token: null, automation: null },
      },
      place: {
        ...{ state: "available", id: place.hidden, kind: "project" },
        name: BY_NAME.hidden,
      },
      kinds: [{ kind: "task", final: false, count: 1 }],
      content: {
        ...{ kind: "task", hidden: false, gone: false },
        ...{ id: task.hidden, titleId: task.hidden },
        title: "Verborgene Kündigung",
      },
    });
    expect(byId(task.purged).content).toMatchObject({
      ...{ title: "Endgültig weg", hidden: false, gone: true },
    });
    expect(byId(task.ending)).toMatchObject({
      place: { state: "gone", id: place.ending, kind: null, name: null },
      content: { title: "Mit seinem Ort", gone: true },
    });
    expect(byId(place.trashed)).toMatchObject({
      place: { state: "trashed", name: BY_NAME.trashed },
      kinds: [{ kind: "project", final: false, count: 1 }],
      content: { title: BY_NAME.trashed, contents: 0 },
    });
  });

  it("finds what it sees by title and by the names of places, people and agents", async () => {
    const found = async (search: string) =>
      (await all("owner", { search })).map((it) => it.id);
    expect(await found("kündigung")).toEqual([lineOf(task.hidden)]);
    expect(await found("GEHEIMES")).toEqual(
      expect.arrayContaining([lineOf(task.hidden), lineOf(task.both)]),
    );
    expect(await found("Agent manager")).toEqual([lineOf(task.open)]);
    expect(await found("konto manager")).toContain(lineOf(task.hidden));
    // No wildcards.
    for (const sign of ["%", "_", "\\"]) {
      expect(await found(sign), sign).toEqual([]);
    }
  });
});

describe("an admin who does not see a place", () => {
  it("learns only that something happened there", async () => {
    const line = (await all("admin")).find(
      (it) => it.id === lineOf(task.hidden),
    )!;
    expect(line).toMatchObject({
      ...{ action: "deleted", channel: "app", count: 1, place: NOWHERE },
      actor: { account: { id: ids.manager } },
      kinds: [{ kind: "task", final: false, count: 1 }],
      content: { ...NOTHING, places: [] },
    });
    expect(await contentsOf("admin", line.id)).toEqual([line.content]);
    const text = JSON.stringify([
      await all("admin"),
      await contentsOf("admin", line.id),
      await contentsOf("admin", lineOf(task.both)),
    ]);
    for (const secret of [
      ...[place.hidden, BY_NAME.hidden, task.hidden, "Kündigung"],
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    // The hash that finds a line could be tried out.
    expect(text).not.toContain(
      sql(
        `SELECT line_key FROM app.audit_entry WHERE line_id = '${line.id}' LIMIT 1`,
      ),
    );
  });

  it("sees no difference to a place that does not exist, by search, filter, number or cursor", async () => {
    const hidden = lineOf(task.hidden);
    for (const filter of [
      { search: "Kündigung" },
      { search: BY_NAME.hidden },
      { placeIds: [place.hidden] },
      { placeIds: [randomUUID()] },
      { placeIds: [place.hidden], accountIds: [ids.manager] },
    ]) {
      expect(await all("admin", filter), JSON.stringify(filter)).toEqual([]);
    }
    expect(await contentsOf("admin", hidden, "Kündigung")).toEqual([]);
    // With another filter that finds it, the search still does not.
    const both = await all("admin", {
      actions: ["deleted"],
      search: "Kündigung",
    });
    expect(both).toEqual([]);
    const page = await listAuditLines({ accountId: ids.admin }, ws.own, {
      ...{ search: "rechnung", limit: 1, after: null },
    });
    expect(page).toMatchObject({
      ...{ status: "ok", next: null, items: [{ id: lineOf(task.open) }] },
    });
  });

  it("sees a task of two projects through the other one, without a word of the first", async () => {
    const line = (await all("admin", { search: "In beiden" }))[0]!;
    expect(line.count).toBe(2);
    const contents = await contentsOf("admin", line.id, "In beiden");
    expect(contents).toMatchObject([
      { title: "In beiden", places: [{ id: place.open }] },
    ]);
    expect(contents[0]!.places).toHaveLength(1);
    expect(
      (await all("owner", { placeIds: [place.hidden] }))
        .map((it) => it.id)
        .sort(),
    ).toEqual([lineOf(task.hidden), line.id].sort());
  });

  it("loses the title of what is deleted for good, and still sees the place", async () => {
    const line = (await all("admin")).find(
      (it) => it.id === lineOf(task.purged),
    )!;
    expect(line).toMatchObject({
      place: { state: "available", name: BY_NAME.open },
      content: { ...NOTHING, places: [{ name: BY_NAME.open }] },
    });
    expect(await all("admin", { search: "Endgültig weg" })).toEqual([]);
    expect(await all("owner", { search: "Endgültig weg" })).toHaveLength(2);
  });

  it("sees a place in the trash, and nothing of one that has ended", async () => {
    const [trashed] = await all("admin", { search: "Ort im Papierkorb" });
    expect(trashed!.place).toMatchObject({
      ...{ state: "trashed", name: BY_NAME.trashed },
    });
    for (const filter of [
      { search: BY_NAME.ending },
      { search: "Mit seinem Ort" },
      { placeIds: [place.ending] },
    ]) {
      expect(await all("admin", filter)).toEqual([]);
    }
    expect(JSON.stringify(await all("admin"))).not.toContain(place.ending);
    expect(await all("owner", { placeIds: [place.ending] })).not.toEqual([]);
  });
});

describe("a place that became personal", () => {
  const check = async () => {
    const id = lineOf(task.personal);
    for (const n of ["owner", "admin"] as const) {
      const lines = await all(n);
      expect(lines.find((it) => it.id === id)).toMatchObject({
        ...{ count: 1, place: NOWHERE, content: { ...NOTHING, places: [] } },
      });
      const text = JSON.stringify([lines, await contentsOf(n, id)]);
      for (const secret of [
        ...[place.personal, BY_NAME.personal, task.personal, "Später privat"],
      ]) {
        expect(text, secret).not.toContain(secret);
      }
      for (const filter of [
        { search: BY_NAME.personal },
        { search: "Später privat" },
        { placeIds: [place.personal] },
      ]) {
        expect(await all(n, filter)).toEqual([]);
      }
    }
  };

  it("has neither name nor id for anybody, its owner included", check);

  it("is told as little after its end, which does not change the log", async () => {
    const before = [await all("owner"), await all("admin")];
    endForGood(task.personal);
    admin(`DELETE FROM app.project WHERE id = '${place.personal}';`);
    expect(
      sql(
        `SELECT private_ids = ARRAY[id] FROM app.purged WHERE id = '${place.personal}'`,
      ),
    ).toBe("t");
    await check();
    expect([await all("owner"), await all("admin")]).toEqual(before);
  });
});

describe("filters and pages", () => {
  it("by kind, person, agent and channel", async () => {
    const lines = await all("owner");
    const own = (it: AuditLine) => it.actor.account?.id === ids.manager;
    expect(await all("owner", { actions: ["restored", "moved"] })).toEqual([]);
    expect(await all("owner", { actions: ["deleted"] })).toEqual(lines);
    expect(await all("owner", { accountIds: [ids.manager] })).toEqual(
      lines.filter(own),
    );
    expect(await all("owner", { accountIds: [ids.member] })).toEqual([]);
    const byAgent = lines.filter((it) => it.id === lineOf(task.open));
    expect(byAgent[0]!.actor).toMatchObject({
      ...{ type: "token", account: { id: ids.manager } },
      token: { id: agentOf("manager"), name: "Agent manager", deleted: false },
    });
    expect(
      await all("owner", {
        tokenIds: [agentOf("manager")],
        accountIds: [ids.member],
      }),
    ).toEqual(byAgent);
    expect(await all("owner", { channels: ["api"] })).toEqual(byAgent);
    expect(await all("owner", { channels: ["api", "app"] })).toEqual(lines);
  });

  it("by time, with a line that goes on into it", async () => {
    later();
    const tasks = [1, 2, 3].map((n) => newTask(`Strecke ${n}`, place.open));
    for (const id of tasks) {
      discard("member", id);
      admin(
        `UPDATE app.audit_entry SET at = at - interval '9 minutes' WHERE workspace_id = '${ws.own}';`,
      );
    }
    const [line, ...others] = await all("owner", { accountIds: [ids.member] });
    expect(others).toEqual([]);
    expect(line).toMatchObject({ count: 3, content: null });
    const started = Date.parse(line!.startedAt);
    const minute = (n: number) => new Date(started + n * 60_000).toISOString();
    expect(Date.parse(line!.endedAt)).toBeGreaterThan(started + 17 * 60_000);
    const isIn = async (from?: string, to?: string) =>
      (await all("owner", { from, to })).some((it) => it.id === line!.id);
    expect(await isIn(minute(-1))).toBe(true);
    expect(await isIn(minute(5))).toBe(true);
    expect(await isIn(minute(20))).toBe(false);
    expect(await isIn(undefined, minute(-1))).toBe(false);
    expect(await isIn(undefined, minute(1))).toBe(true);
    // Between two of its three moments nothing happened.
    expect(await isIn(minute(2), minute(7))).toBe(false);
    expect(await isIn(minute(7), minute(11))).toBe(true);
    expect((await contentsOf("owner", line!.id)).map((it) => it.title)).toEqual(
      ["Strecke 1", "Strecke 2", "Strecke 3"],
    );
  });

  it("page by page as in one piece, the one that began last first", async () => {
    for (const [n, search] of [
      ["owner", undefined],
      ["admin", undefined],
      ["admin", "offen"],
    ] as const) {
      const whole = await all(n, { search });
      const paged: AuditLine[] = [];
      let after: AuditLineCursor | null = null;
      do {
        const page = await listAuditLines({ accountId: ids[n] }, ws.own, {
          ...{ search, limit: 2, after },
        });
        if (page.status !== "ok") throw new Error(page.status);
        paged.push(...page.items);
        after = page.next;
      } while (after);
      expect(paged).toEqual(whole);
      expect(whole.length).toBeGreaterThan(2);
      const starts = whole.map((it) => it.startedAt);
      expect(starts).toEqual([...starts].sort().reverse());
    }
    const line = (await all("owner", { search: "Strecke" }))[0]!;
    const titles: (string | null)[] = [];
    let after: AuditContentCursor | null = null;
    do {
      const page = await listAuditContents(
        { accountId: ids.owner },
        ws.own,
        line.id,
        { limit: 2, after },
      );
      if (page.status !== "ok") throw new Error(page.status);
      titles.push(...page.items.map((it) => it.title));
      after = page.next;
    } while (after);
    expect(titles).toEqual(["Strecke 1", "Strecke 2", "Strecke 3"]);
  });

  it("searches titles beyond the first step, also when most hits are on one line", async () => {
    // More than the first step of the search, newer than the only other hit.
    later();
    discard("manager", newTask("Masse, alt", place.open));
    later();
    admin(`WITH entry AS (
  INSERT INTO app.audit_entry (line_id, line_key, starts_line, workspace_id, action, place_id, actor, account_id, channel, object_kind, is_final, objects, at)
  VALUES (gen_random_uuid(), gen_random_uuid(), true, '${ws.own}', 'deleted', '${place.hidden}', 'person', '${ids.manager}', 'app', 'task', false, 2500, now()) RETURNING id)
INSERT INTO app.audit_item (entry_id, workspace_id, place_id, object_id, title, title_id)
  SELECT id, '${ws.own}', '${place.hidden}', gen_random_uuid(), 'Masse ' || n, gen_random_uuid() FROM entry, generate_series(1, 2500) n;`);
    expect(
      (await all("owner", { search: "masse" })).map((it) => it.count),
    ).toEqual([2500, 1]);
    expect(
      (await all("admin", { search: "masse" })).map((it) => it.count),
    ).toEqual([1]);
  });
});

describe("the API", () => {
  const LOG = `/workspaces/${ws.own}/audit-log`;
  type Page = { data: AuditLine[]; nextCursor: string | null };

  it("answers a person and an agent alike, page by page", async () => {
    const first = await get<Page>(`${LOG}?limit=1`, "ownerAgent");
    expect(first).toEqual(await get(`${LOG}?limit=1`, "owner"));
    expect(first.data).toHaveLength(1);
    const next = await get<Page>(
      `${LOG}?limit=1&cursor=${first.nextCursor}`,
      "ownerAgent",
    );
    expect(next.data[0]!.id).not.toBe(first.data[0]!.id);
    const filtered = await get<Page>(
      `${LOG}?action=deleted,restored&place=${place.open},${place.hidden}&channel=api&search=rechnung&from=2020-01-01T00:00:00Z&fields=id,count`,
      "ownerAgent",
    );
    expect(filtered.data).toEqual([{ id: lineOf(task.open), count: 2 }]);
    const contents = await get<{ data: { title: string }[] }>(
      `${LOG}/${lineOf(task.open)}/contents?limit=100`,
      "ownerAgent",
    );
    expect(contents.data.map((it) => it.title).sort()).toEqual([
      "In beiden",
      "Offene Rechnung",
    ]);
  });

  it("refuses everybody else", async () => {
    const line = lineOf(task.open);
    for (const path of [LOG, `${LOG}/${line}/contents`]) {
      for (const [who, code] of [
        ["member", "forbidden"],
        ["manager", "forbidden"],
        ["plain", "forbidden"],
        ["memberAgent", "forbidden"],
      ] as const) {
        await refusal(await call("GET", path, who), 403, code);
      }
      // A foreign account that is an instance admin, and an owner of another workspace.
      for (const who of ["stranger", "strangerAgent", "outsider"] as const) {
        await refusal(await call("GET", path, who), 404, "not_found");
      }
    }
    // Through the own workspace neither.
    await refusal(
      await call(
        "GET",
        `/workspaces/${ws.other}/audit-log/${line}/contents`,
        "outsider",
      ),
      404,
      "not_found",
    );
    await refusal(
      await call("GET", `${LOG}/${randomUUID()}/contents`, "owner"),
      404,
      "not_found",
    );
    await refusal(
      await call("GET", `${LOG}?cursor=abc`, "owner"),
      400,
      "invalid_request",
    );
  });

  it("refuses a token for single places, and takes one that only reads", async () => {
    const read = (tokenId: string) =>
      listAuditLines({ accountId: ids.owner, tokenId }, ws.own, {
        ...{ limit: 1, after: null },
      });
    expect(await read(tokens.places)).toEqual({ status: "forbidden" });
    expect(await read(tokens.readOnly)).toMatchObject({ status: "ok" });
  });

  it("needs the second factor", async () => {
    const setFactor = (isOn: boolean) =>
      sql(
        `UPDATE app.auth_user SET two_factor_enabled = ${isOn} WHERE id = '${ids.admin}'`,
      );
    setFactor(false);
    await refusal(await call("GET", LOG, "admin"), 403, "totp_required");
    setFactor(true);
    await get(LOG, "admin");
  });

  it.each([
    ["member without the permission", "member", ws.own],
    ["foreign instance admin", "stranger", ws.own],
    ["owner of another workspace", "outsider", ws.own],
  ] as const)(
    "is refused by the database itself for a %s",
    (_, who, workspace) => {
      for (const statement of [
        `SELECT app.read_audit_lines('${workspace}', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 1);`,
        `SELECT app.read_audit_contents('${workspace}', '${lineOf(task.open)}', NULL, NULL, NULL, 1);`,
      ]) {
        expect(acting(who, statement)).toContain("may not read the audit log");
      }
    },
  );
});

describe("the log", () => {
  it("does not come to the changes that everybody in the workspace hears of", () => {
    expect(
      sql(
        `SELECT count(*) FROM app.change WHERE workspace_id = '${ws.own}' AND object_type ~ 'audit'`,
      ),
    ).toBe("0");
  });

  it("names a deleted account and its tokens as deleted", async () => {
    const id = lineOf(task.open);
    // Its rows as app.delete_account leaves them.
    admin(`UPDATE app.auth_user SET name = 'Gelöschtes Konto', deleted_at = now(), locked_at = now() WHERE id = '${ids.manager}';
UPDATE app.api_token SET name = 'Gelöschtes Token', revoked_at = now() WHERE user_id = '${ids.manager}';`);
    expect((await all("admin")).find((it) => it.id === id)!.actor).toEqual({
      type: "token",
      account: { id: ids.manager, name: "Gelöschtes Konto", deleted: true },
      token: {
        ...{ id: agentOf("manager"), name: "Gelöschtes Token", deleted: true },
      },
      automation: null,
    });
  });
});
