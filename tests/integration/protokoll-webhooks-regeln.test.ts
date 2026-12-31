import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  admin,
  call,
  enter,
  ids,
  leave,
  newPlace,
  ok,
  post,
  refusal,
  remove,
  secure,
  setUp,
  sql,
  tearDown,
  ws,
  type Kind,
  type Who,
} from "./ort-loeschen-daten";
import {
  changedBy,
  keptOf,
  readLog,
  type Change,
} from "./protokoll-einstellungen-daten";
import { psql } from "./stack";

// What the audit log keeps of webhooks and rules, through the API. Of an address only the host is told, of a secret
// and of what a rule does in detail only that it changed. Nothing is ever sent: no event of these webhooks happens.
vi.mock("@/lib/db", async () => import("./psql-db"));

const HOST = "hooks.example.com";
const OTHER_HOST = "empfang.example.org";
/** All that must be nowhere in the log. */
const secrets: string[] = [];
const secret = (name: string) => {
  const value = `${name}${randomBytes(9).toString("hex")}`;
  secrets.push(value);
  return value;
};
const address = (host = HOST) => {
  const url = `https://${host}:8443/dienst/${secret("pfad")}?schluessel=${secret("wert")}`;
  secrets.push(url);
  return url;
};

const place = {} as Record<
  "project" | "hidden" | "base" | "left" | "ending" | "private",
  string
>;
type Row = { id: string; version: number };
type Kept = Row & { path: string };

const at = (kind: Kind, id: string, what: "webhooks" | "automations") =>
  `/${kind}s/${id}/${what}`;
async function newWebhook(path: string, more: object = {}): Promise<Kept> {
  const made = await post<Row & { secret: string }>(path, {
    ...{ url: address(), events: ["task.created"], ...more },
  });
  secrets.push(
    made.secret,
    sql(`SELECT secret FROM app.webhook WHERE id = '${made.id}'`),
  );
  return { ...made, path: `${path}/${made.id}` };
}
const newRule = async (
  path: string,
  trigger: object,
  action: object,
): Promise<Kept> => {
  const made = await post<Row>(path, { trigger, action });
  return { ...made, path: `${path}/${made.id}` };
};
const change = async (it: Kept, body: object, who: Who = "manager") => {
  const changed = await ok<Row>(
    await call("PATCH", it.path, who, { version: it.version, ...body }),
  );
  it.version = changed.version;
};
const discard = async (it: Kept) => {
  const response = await call("DELETE", it.path, "manager", undefined, {
    "If-Match": String(it.version),
  });
  expect(response.status, await response.text()).toBe(204);
};
/** As the worker, which acts for no account. */
const asWorker = (statement: string) => psql("buketz_app", statement);

const only = (change: Partial<Change>) => [expect.objectContaining(change)];
const byManager = {
  ...{ action: "settings", actor: "person", channel: "app", reason: null },
};

beforeAll(async () => {
  await setUp();
  secure("owner", "admin", "manager", "member", "stranger", "outsider");
  for (const name of ["project", "hidden", "left", "ending"] as const) {
    place[name] = (await newPlace("project", `Projekt ${name}`)).id;
  }
  place.base = (await newPlace("base", "Lager")).id;
  for (const name of ["project", "left"] as const) {
    enter("project", place[name], "admin", "viewer");
    enter("project", place[name], "member");
  }
  await ok(await call("PUT", `/workspaces/${ws.own}/personal-area`, "manager"));
  place.private = (
    await post(`/workspaces/${ws.own}/projects`, {
      ...{ name: "Eigenes", personal: true },
    })
  ).id;
});
afterAll(tearDown);

describe("a webhook", () => {
  let hook: Kept;
  const told = (it: Partial<Change>) =>
    only({
      ...{ ...byManager, account: ids.manager, kind: "webhook", id: hook.id },
      ...{ title: HOST, place: place.project, ...it },
    });

  it("tells of its creation and each change, of the address only the host", async () => {
    const made = await changedBy(async () => {
      hook = await newWebhook(at("project", place.project, "webhooks"));
    });
    expect(made).toEqual(
      told({
        before: null,
        after: { host: HOST, events: ["task.created"], paused: false },
      }),
    );
    const url = address();
    expect(await changedBy(() => change(hook, { url }))).toEqual(
      told({ before: {}, after: { address: "changed" } }),
    );
    expect(await changedBy(() => change(hook, { url }))).toEqual([]);
    const events = ["task.created", "task.deleted"];
    expect(
      await changedBy(() => change(hook, { url: address(OTHER_HOST), events })),
    ).toEqual(
      told({
        title: OTHER_HOST,
        before: { host: HOST, events: ["task.created"] },
        after: { host: OTHER_HOST, events },
      }),
    );
    // The same in another order.
    expect(
      await changedBy(() => change(hook, { events: events.toReversed() })),
    ).toEqual([]);
    expect(
      await changedBy(() => change(hook, { url: address() })),
    ).toHaveLength(1);
  });

  it("tells that it was paused and resumed, and who took it over", async () => {
    for (const active of [false, true]) {
      const run = () => change(hook, { active });
      expect(await changedBy(run)).toEqual(
        told({ before: { paused: active }, after: { paused: !active } }),
      );
      expect(await changedBy(run)).toEqual([]);
    }
    expect(
      await changedBy(() => change(hook, { active: true }, "owner")),
    ).toEqual(
      told({ account: ids.owner, before: {}, after: { account: "changed" } }),
    );
    await change(hook, { active: true });
  });

  it("tells nothing of what is refused", async () => {
    expect(
      await changedBy(async () => {
        const body = { version: hook.version, url: address(OTHER_HOST) };
        await refusal(
          await call("PATCH", hook.path, "member", body),
          403,
          "forbidden",
        );
        await refusal(
          await call("PATCH", hook.path, "manager", { ...body, version: 999 }),
          409,
          "version_conflict",
        );
        await refusal(
          await call("PATCH", hook.path, "manager", {
            ...{ ...body, url: "http://127.0.0.1/" },
          }),
          400,
          "invalid_request",
        );
      }),
    ).toEqual([]);
  });

  it("tells that Qatlas One halted it and why, but nothing of its deliveries", async () => {
    const fail = (hold: number | null) => {
      const delivery = randomUUID();
      // At once, so that the worker of the stack does not send it.
      admin(`BEGIN;
INSERT INTO app.webhook_delivery (id, webhook_id, workspace_id, event, payload)
  VALUES ('${delivery}', '${hook.id}', '${ws.own}', 'task.created', '{}');
SELECT app.finish_webhook_attempt('${delivery}', 500, 10, 'status', NULL, ${hold ?? "NULL"});
COMMIT;`);
    };
    expect(
      await changedBy(() => {
        fail(10);
        const run = randomUUID();
        asWorker(`SELECT app.next_webhook_delivery('${hook.id}', '${run}')`);
        asWorker(`SELECT app.end_webhook_run('${hook.id}', '${run}', false)`);
      }),
    ).toEqual([]);
    expect(await changedBy(() => fail(null))).toEqual(
      told({
        ...{ actor: "system", account: null, before: { paused: false } },
        after: { paused: true, cause: "failing" },
      }),
    );
    hook.version = Number(
      sql(`SELECT version FROM app.webhook WHERE id = '${hook.id}'`),
    );
  });

  it("tells of its end, after which only owners read of it", async () => {
    expect(
      (await readLog("admin")).some(({ title }) => title === OTHER_HOST),
    ).toBe(true);
    expect(await changedBy(() => discard(hook))).toEqual(
      told({
        before: {
          ...{ host: HOST, events: ["task.created", "task.deleted"] },
          paused: true,
        },
        after: null,
      }),
    );
    const of = (all: Awaited<ReturnType<typeof readLog>>) =>
      all.filter(({ kind }) => kind === "webhook");
    const byOwner = of(await readLog("owner"));
    expect(byOwner.length).toBeGreaterThan(5);
    for (const it of byOwner) {
      expect(it).toMatchObject({ id: hook.id, gone: true, hidden: false });
    }
    for (const it of of(await readLog("admin"))) {
      expect(it).toMatchObject({
        ...{ hidden: true, title: null, before: null, after: null },
        places: [{ id: place.project }],
      });
    }
  });

  it("of a base tells whether it is for all tables", async () => {
    const table = async (name: string) =>
      (await post(`/bases/${place.base}/tables`, { name })).id;
    const [one, two] = [await table("Eins"), await table("Zwei")];
    const path = at("base", place.base, "webhooks");
    const events = ["entry.created"];
    let its!: Kept;
    const [made] = await changedBy(async () => {
      its = await newWebhook(path, { events });
    });
    expect(made).toMatchObject({
      ...{ kind: "webhook", place: place.base },
      after: { host: HOST, events, paused: false, allTables: true },
    });
    const choose = (...tableIds: string[]) =>
      changedBy(() => change(its, { tableIds }));
    expect(await choose(one)).toMatchObject([
      { before: { allTables: true }, after: { allTables: false } },
    ]);
    expect(await choose(two, one)).toEqual([
      expect.objectContaining({ before: {}, after: { tables: "changed" } }),
    ]);
    expect(await choose(one, two)).toEqual([]);
  });
});

describe("a rule", () => {
  let rule: Kept;
  const TITLE = "Vertraulicher Folgetitel";
  const told = (it: Partial<Change>) =>
    only({
      ...{ ...byManager, account: ids.manager, kind: "automation" },
      ...{ id: rule.id, title: null, place: place.project, ...it },
    });

  it("tells of its creation, each change and its end, without what it names", async () => {
    // Its tasks come into a personal project, of which nobody may learn.
    const action = {
      ...{ type: "create_task", projectId: place.private, title: TITLE },
    };
    const made = await changedBy(async () => {
      rule = await newRule(
        at("project", place.project, "automations"),
        { type: "task.created" },
        action,
      );
    });
    const first = { trigger: "task.created", action: "create_task" };
    expect(made).toEqual(
      told({ before: null, after: { ...first, paused: false } }),
    );
    const steps: [object, Change["before"], Change["after"]][] = [
      [
        { action: { ...action, title: `${TITLE} neu` } },
        {},
        { actionDetails: "changed" },
      ],
      [
        { trigger: { type: "task.status_changed" } },
        { trigger: "task.created" },
        { trigger: "task.status_changed" },
      ],
      [
        {
          trigger: {
            type: "task.status_changed",
            value: sql(
              `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND active ORDER BY position LIMIT 1`,
            ),
          },
        },
        {},
        { triggerDetails: "changed" },
      ],
      [{ active: false }, { paused: false }, { paused: true }],
      [{ active: true }, { paused: true }, { paused: false }],
      [
        { action: { type: "notify", accountId: null } },
        { action: "create_task" },
        { action: "notify" },
      ],
    ];
    for (const [body, before, after] of steps) {
      const run = () => change(rule, body);
      expect(await changedBy(run), JSON.stringify(body)).toEqual(
        told({ before, after }),
      );
      expect(await changedBy(run), JSON.stringify(body)).toEqual([]);
    }
    expect(await changedBy(() => discard(rule))).toEqual(
      told({
        before: {
          ...{ trigger: "task.status_changed", action: "notify" },
          paused: false,
        },
        after: null,
      }),
    );
    const kept = keptOf() + JSON.stringify(await readLog("owner"));
    for (const word of [TITLE, place.private]) {
      expect(kept, word).not.toContain(word);
    }
  });
});

describe("what happens to both", () => {
  const notify = { type: "notify", accountId: null };
  const both = async (id: string) => ({
    hook: await newWebhook(at("project", id, "webhooks")),
    rule: await newRule(
      at("project", id, "automations"),
      { type: "task.created" },
      notify,
    ),
  });

  it("is told of Qatlas One when their account may not manage the place any more", async () => {
    const { hook, rule } = await both(place.left);
    enter("project", place.left, "leaver", "manager");
    leave(place.left, "manager");
    const halted = {
      ...{ action: "settings", actor: "system", account: null, reason: null },
      ...{ place: place.left, before: { paused: false } },
      after: { paused: true, cause: "access_lost" },
    };
    const its = (told: Change[]) =>
      told.filter((it) => it.place === place.left);
    const tend = () => {
      asWorker("SELECT app.tend_webhooks()");
      asWorker("SELECT app.tend_automations()");
    };
    expect(its(await changedBy(tend))).toEqual([
      expect.objectContaining({ ...halted, kind: "webhook", id: hook.id }),
      expect.objectContaining({ ...halted, kind: "automation", id: rule.id }),
    ]);
    expect(its(await changedBy(tend))).toEqual([]);
  });

  it("is not told when they end with their place", async () => {
    const { hook, rule } = await both(place.ending);
    const [trashed, ...more] = await changedBy(async () =>
      ok(await remove("project", place.ending)),
    );
    expect([trashed!.kind, more]).toEqual(["project", []]);
    const gone = await changedBy(() => {
      sql(
        `UPDATE app.trashed_place SET deleted_at = now() - interval '9999 days' WHERE place_id = '${place.ending}'`,
      );
      for (let turn = 0; turn < 20; turn++) {
        if (sql(`SELECT app.purge_place('${place.ending}', 100)`) === "f")
          break;
      }
    });
    expect(gone.map((it) => [it.action, it.kind])).toEqual([
      ["deleted", "project"],
    ]);
    // Only for owners from now on, like the title of everything that is gone.
    expect(
      sql(
        `SELECT count(*), bool_and(is_gone) FROM app.audit_item WHERE object_id IN ('${hook.id}', '${rule.id}')`,
      ),
    ).toBe("2|t");
  });

  it("is nobody's business in a personal area", async () => {
    expect(
      await changedBy(async () => {
        for (const it of Object.values(await both(place.private))) {
          await change(it, { active: false });
          await discard(it);
        }
      }),
    ).toEqual([]);
  });

  it("is hidden from an admin who does not see the place", async () => {
    const { hook, rule } = await both(place.hidden);
    const at = { placeIds: [place.hidden] };
    expect((await readLog("owner", at)).map((it) => it.id).sort()).toEqual(
      [hook.id, rule.id].sort(),
    );
    expect(await readLog("admin", at)).toEqual([]);
    const byAdmin = await readLog("admin");
    for (const kind of ["webhook", "automation"]) {
      expect(byAdmin).toContainEqual(
        expect.objectContaining({
          ...{ kind, hidden: true, id: null, title: null, places: [] },
          ...{ before: null, after: null },
        }),
      );
    }
    const text = JSON.stringify(byAdmin);
    for (const word of [hook.id, rule.id, place.hidden, "Projekt hidden"]) {
      expect(text, word).not.toContain(word);
    }
    for (const who of ["manager", "member", "stranger", "outsider"] as const) {
      await expect(readLog(who), who).rejects.toThrow();
    }
  });

  it("holds no secret and no whole address anywhere", async () => {
    const all = keptOf() + JSON.stringify(await readLog("owner"));
    expect(all).toContain(OTHER_HOST);
    expect(secrets.length).toBeGreaterThan(20);
    expect(secrets.filter((it) => all.includes(it))).toEqual([]);
    expect(all).not.toMatch(/https?:|:8443|schluessel/);
  });
});
