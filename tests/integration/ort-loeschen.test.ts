import { randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acting,
  admin,
  call,
  cookies,
  enter,
  get,
  ids,
  KINDS,
  leave,
  ok,
  pathOf,
  place,
  post,
  preview,
  refusal,
  remove,
  restore,
  role,
  setUp,
  sql,
  tearDown,
  trash,
  versionOf,
  ws,
  type Kind,
  type Name,
  type Who,
} from "./ort-loeschen-daten";
import { baseUrl, waitFor } from "./stack";

// Deleting projects, teamspaces and bases and bringing them back: who may, what everybody else
// learns, and what ends at once.

beforeAll(setUp);
afterAll(tearDown);

const isTrashed = (id: string) =>
  sql(`SELECT count(*) FROM app.trashed_place WHERE place_id = '${id}'`) ===
  "1";
/** Whoever does not see the place, in the workspace or not. */
const WITHOUT: Name[] = ["plain", "admin", "stranger", "outsider"];

describe.each(KINDS)("a %s", (kind) => {
  it("is deleted only by a person who manages it", async () => {
    const id = await place(kind, "Bleibt", "member");
    const version = versionOf(kind, id);
    const tryAll = async (who: Who, status: number, code: string) => {
      await refusal(await preview(kind, id, who), status, code);
      await refusal(await remove(kind, id, who, version), status, code);
    };
    await tryAll("member", 403, "forbidden");
    for (const who of WITHOUT) await tryAll(who, 404, "not_found");
    for (const who of ["managerAgent", "memberAgent", "ownerAgent"] as const) {
      await tryAll(who, 403, "token_not_allowed");
    }
    // One of another kind is unknown, like none at all.
    const other = await place(
      KINDS.find((k) => k !== kind)!,
      "Von anderer Art",
    );
    for (const unknown of [other, randomUUID()]) {
      await refusal(await preview(kind, unknown), 404, "not_found");
      await refusal(
        await remove(kind, unknown, "manager", 1),
        404,
        "not_found",
      );
    }
    await refusal(
      await call("DELETE", pathOf(kind, id)),
      400,
      "invalid_request",
    );
    const conflict = await refusal(
      await remove(kind, id, "manager", version + 1),
      409,
      "version_conflict",
    );
    expect(conflict.currentVersion).toBe(version);
    expect(isTrashed(id)).toBe(false);
  });

  it("is gone for everybody at once and comes back", async () => {
    const id = await place(kind, "Kommt und geht", "member");
    const everybody: Who[] = ["manager", "member", "owner", "managerAgent"];
    const seen = async (who: Who) => {
      const list = await get<{ data: { id: string }[] }>(
        `/workspaces/${ws.own}/${kind}s?limit=100`,
        who,
      );
      const { status } = await call("GET", pathOf(kind, id), who);
      return [status, list.data.some((entry) => entry.id === id)];
    };
    for (const who of everybody) expect(await seen(who)).toEqual([200, true]);
    const before = await get(pathOf(kind, id));

    const deleted = await ok(await remove(kind, id));
    expect(deleted).toEqual({
      id,
      kind,
      name: "Kommt und geht",
      deletedAt: expect.stringMatching(/^\d{4}-.+Z$/),
      deletedBy: {
        type: "account",
        tokenName: null,
        account: { id: ids.manager, name: "Konto manager" },
      },
      restorableUntil: expect.stringMatching(/^\d{4}-.+Z$/),
      version: before.version,
    });
    for (const who of everybody) expect(await seen(who)).toEqual([404, false]);
    await refusal(
      await remove(kind, id, "manager", before.version),
      404,
      "not_found",
    );
    await refusal(await preview(kind, id), 404, "not_found");
    await refusal(
      await call("PATCH", pathOf(kind, id), "manager", {
        version: before.version,
        name: "Anders",
      }),
      404,
      "not_found",
    );

    // Whoever managed it finds it, and the owners.
    const listed = async (who: Who) =>
      (await trash(who)).data.filter((entry) => entry.id === id);
    expect(await listed("manager")).toEqual([deleted]);
    expect(await listed("owner")).toEqual([deleted]);
    for (const who of ["member", "plain", "admin"] as const) {
      expect(await listed(who)).toEqual([]);
    }
    const list = `/workspaces/${ws.own}/trash/places`;
    for (const who of ["stranger", "outsider"] as const) {
      await refusal(await call("GET", list, who), 404, "not_found");
    }
    await refusal(
      await call("GET", list, "managerAgent"),
      403,
      "token_not_allowed",
    );

    for (const who of ["member", ...WITHOUT] as const) {
      await refusal(await restore(kind, id, who), 404, "not_found");
    }
    await refusal(
      await restore(kind, id, "managerAgent"),
      403,
      "token_not_allowed",
    );
    const otherKind = KINDS.find((k) => k !== kind)!;
    await refusal(
      await restore(otherKind, id, "manager", before.version),
      404,
      "not_found",
    );
    const conflict = await refusal(
      await restore(kind, id, "manager", before.version + 1),
      409,
      "version_conflict",
    );
    expect(conflict.currentVersion).toBe(before.version);
    expect(isTrashed(id)).toBe(true);

    expect(await ok(await restore(kind, id))).toEqual({
      id,
      kind,
      name: "Kommt und geht",
      version: before.version,
    });
    for (const who of everybody) expect(await seen(who)).toEqual([200, true]);
    expect(await get(pathOf(kind, id))).toEqual(before);
    expect(await listed("manager")).toEqual([]);
    await refusal(await restore(kind, id), 404, "not_found");
  });

  it("is refused by the database as well", async () => {
    const id = await place(kind, "Datenbank", "member");
    const denied = (who: Who, statement: string) =>
      expect(acting(who, statement), `${who}: ${statement}`).toMatch(
        /ERROR:  (may not|no access|new row violates)/,
      );
    const mark = `INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${id}', '${ws.own}', '${kind}');`;
    for (const who of ["member", "managerAgent", ...WITHOUT] as const) {
      denied(who, `SELECT app.trash_place('${id}');`);
      denied(who, `SELECT app.record_place_trash('${id}');`);
    }
    denied("manager", mark);
    await ok(await remove(kind, id));
    for (const who of ["member", "managerAgent", ...WITHOUT] as const) {
      denied(who, `SELECT app.restore_place('${id}');`);
    }
    acting(
      "manager",
      `DELETE FROM app.trashed_place WHERE place_id = '${id}';`,
    );
    expect(isTrashed(id)).toBe(true);
    // The rows of the place and of the mark show only where the trash is open, and only to who may.
    const shown = (who: Who, open: boolean) =>
      acting(
        who,
        `SELECT set_config('buketz.place_trash', '${open ? "on" : ""}', true) \\g /dev/null
SELECT (SELECT count(*) FROM app.${kind} WHERE id = '${id}') + (SELECT count(*) FROM app.trashed_place WHERE place_id = '${id}');`,
      );
    expect(shown("manager", false)).toBe("0");
    for (const who of ["manager", "owner"] as const) {
      expect(shown(who, true)).toBe("2");
    }
    for (const who of ["member", "managerAgent", ...WITHOUT] as const) {
      expect(shown(who, true), who).toBe("0");
    }
  });

  it("is deleted and restored once per Idempotency-Key", async () => {
    const id = await place(kind, "Wiederholt");
    const version = versionOf(kind, id);
    const key = { "Idempotency-Key": randomUUID() };
    const again = () =>
      call("DELETE", pathOf(kind, id), "manager", undefined, {
        ...key,
        "If-Match": String(version),
      });
    const first = await ok(await again());
    expect(await ok(await again())).toEqual(first);
    const back = { "Idempotency-Key": randomUUID() };
    const restoreAgain = () =>
      call("POST", `${pathOf(kind, id)}/restore`, "manager", { version }, back);
    const restored = await ok(await restoreAgain());
    expect(await ok(await restoreAgain())).toEqual(restored);
    // The first deletion is only told once more, not done again.
    expect(await ok(await again())).toEqual(first);
    expect(isTrashed(id)).toBe(false);
  });

  it("cannot be restored after its time", async () => {
    const id = await place(kind, "Zu spät");
    await ok(await remove(kind, id));
    sql(
      `UPDATE app.trashed_place SET deleted_at = now() - interval '31 days' WHERE place_id = '${id}'`,
    );
    expect((await trash()).data.map((entry) => entry.id)).not.toContain(id);
    await refusal(await restore(kind, id), 404, "not_found");
    await refusal(await call("GET", pathOf(kind, id)), 404, "not_found");
  });
});

describe("the trash of a workspace", () => {
  it("lists all kinds, the last deleted first, page by page", async () => {
    const made: string[] = [];
    for (const kind of KINDS) {
      const id = await place(kind, `Seite ${kind}`);
      await ok(await remove(kind, id));
      made.unshift(id);
    }
    const all = (await trash()).data.map(({ id }) => id);
    expect(all.slice(0, 3)).toEqual(made);
    const paged: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page: Awaited<ReturnType<typeof trash>> = await trash(
        "manager",
        `?limit=2&fields=id${cursor && `&cursor=${encodeURIComponent(cursor)}`}`,
      );
      paged.push(...page.data.map(({ id }) => id));
      cursor = page.nextCursor;
    }
    expect(paged).toEqual(all);
  });
});

describe("the changes of the workspace", () => {
  type Entry = {
    type: string;
    id: string;
    kind: string;
    projectId: string | null;
  };
  const changes = `/workspaces/${ws.own}/changes`;
  const position = async () =>
    (await get<{ nextCursor: string }>(changes)).nextCursor;
  const since = async (cursor: string, who: Who) =>
    (
      await get<{ data: Entry[] }>(`${changes}?limit=100&after=${cursor}`, who)
    ).data.map(({ kind, type, id }) => `${kind} ${type} ${id}`);

  it.each(KINDS)(
    "tell who loses a %s and who has it back",
    async (kind: Kind) => {
      const id = await place(kind, "Folge", "member");
      const insiders: Who[] = ["manager", "member", "owner", "memberAgent"];
      let start = await position();
      await ok(await remove(kind, id));
      for (const who of insiders) {
        expect(await since(start, who), who).toEqual([
          `access_lost ${kind} ${id}`,
        ]);
      }
      expect(await since(start, "plain")).toEqual([]);

      start = await position();
      await ok(await restore(kind, id));
      for (const who of insiders) {
        expect(await since(start, who), who).toEqual([
          `access_gained ${kind} ${id}`,
        ]);
      }
      expect(await since(start, "plain")).toEqual([]);
    },
  );

  it("tell other projects of the tasks that look different there", async () => {
    const gone = await place("project", "Geht");
    const stays = await place("project", "Bleibt", "member");
    const task = (project: string, title: string) =>
      post(`/projects/${project}/tasks`, { title });
    const shared = await task(stays, "Geteilt");
    await ok(
      await call("PUT", `/tasks/${shared.id}/projects/${gone}`, "manager", {
        version: shared.version,
      }),
    );
    const blocked = await task(stays, "Blockiert");
    const blocker = await task(gone, "Blockiert andere");
    await ok(
      await call("PUT", `/tasks/${blocked.id}/blocked-by/${blocker.id}`),
    );
    await task(stays, "Unberührt");
    const expected = [
      `upsert task ${shared.id}`,
      `upsert task ${blocked.id}`,
    ].sort();
    let start = await position();
    await ok(await remove("project", gone));
    expect((await since(start, "member")).sort()).toEqual(expected);
    start = await position();
    await ok(await restore("project", gone));
    expect((await since(start, "member")).sort()).toEqual(expected);
  });
});

describe("what ends at once", () => {
  it("the claim of an agent on a task that goes, not on one that stays", async () => {
    const gone = await place("project", "Übernahmen", "member");
    const stays = await place("project", "Daneben", "member");
    const [alone, shared] = [
      await post(`/projects/${gone}/tasks`, { title: "Nur hier" }),
      await post(`/projects/${gone}/tasks`, { title: "Auch daneben" }),
    ];
    await ok(
      await call("PUT", `/tasks/${shared.id}/projects/${stays}`, "manager", {
        version: shared.version,
      }),
    );
    for (const { id } of [alone, shared]) {
      await post(`/tasks/${id}/claim`, {}, "memberAgent");
    }
    const claims = () =>
      sql(
        `SELECT string_agg(task_id::text, ',') FROM app.task_claim WHERE task_id IN ('${alone.id}', '${shared.id}')`,
      );
    await ok(await remove("project", gone));
    await refusal(
      await call("GET", `/tasks/${alone.id}`, "memberAgent"),
      404,
      "not_found",
    );
    await refusal(
      await call("PATCH", `/tasks/${alone.id}`, "memberAgent", {
        version: alone.version,
        title: "Weiter",
      }),
      404,
      "not_found",
    );
    expect(
      await waitFor(
        async () => claims(),
        (left) => left === shared.id,
        30_000,
        300,
      ),
    ).toBe(shared.id);
    await ok(await restore("project", gone));
    expect(await get(`/tasks/${alone.id}`)).toMatchObject({ claim: null });
    expect(await get(`/tasks/${shared.id}`)).toMatchObject({
      claim: { claimant: { tokenName: "Agent member" } },
    });
  });

  it("an upload that is still running", async () => {
    const project = await place("project", "Upload");
    const pending = () =>
      sql(
        `SELECT count(*) FROM app.file_upload WHERE project_id = '${project}'`,
      );
    // The body is sent by hand, so that the deletion comes before its end.
    const sent = httpRequest(
      new URL(`/api/v1/projects/${project}/files?name=nie.txt`, baseUrl),
      {
        method: "POST",
        headers: {
          Cookie: cookies.manager,
          Origin: new URL(baseUrl).origin,
          "Idempotency-Key": randomUUID(),
        },
      },
    );
    const answer = new Promise<number>((resolve, reject) => {
      sent.on("error", reject);
      sent.on("response", (reply) => {
        reply.resume();
        resolve(reply.statusCode!);
      });
    });
    sent.write("Anfang");
    await waitFor(
      async () => pending(),
      (count) => count === "1",
      10_000,
      100,
    );
    expect(pending()).toBe("1");
    await ok(await remove("project", project));
    sent.end("Ende");
    expect(await answer).toBe(404);
    expect(
      await waitFor(
        async () => pending(),
        (count) => count === "0",
        10_000,
        200,
      ),
    ).toBe("0");
    expect(
      sql(`SELECT count(*) FROM app.file WHERE project_id = '${project}'`),
    ).toBe("0");
  });

  it("webhooks, which rest instead of being paused", async () => {
    const project = await place("project", "Webhook");
    const hook = randomUUID();
    await ok(await remove("project", project));
    // Written only now, so that nothing is sent before.
    admin(`INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret)
  VALUES ('${hook}', '${ws.own}', '${project}', '${ids.manager}', 'https://webhook.invalid/', '{task.created}', 'x');
INSERT INTO app.webhook_delivery (webhook_id, workspace_id, event, payload)
  VALUES ('${hook}', '${ws.own}', 'task.created', '{}');`);
    const state = () =>
      sql(
        `SELECT concat_ws('|', (h.paused_at IS NOT NULL)::text, d.status, d.attempts, (app.webhook_due_at(h.id) IS NOT NULL)::text)
           FROM app.webhook h JOIN app.webhook_delivery d ON d.webhook_id = h.id WHERE h.id = '${hook}'`,
      );
    sql("SELECT app.tend_webhooks()");
    expect(
      sql(
        `SELECT count(*) FROM app.next_webhook_delivery('${hook}', gen_random_uuid())`,
      ),
    ).toBe("0");
    expect(state()).toBe("false|pending|0|false");
    // Due again with the project. Taken back, before the worker sends it.
    expect(
      admin(`BEGIN;
DELETE FROM app.trashed_place WHERE place_id = '${project}';
SELECT app.webhook_due_at('${hook}') IS NOT NULL;
ROLLBACK;`),
    ).toBe("t");
    sql(`DELETE FROM app.webhook WHERE id = '${hook}'`);
  });
});

describe("members who leave meanwhile", () => {
  /** The owner ends the membership in the workspace. */
  const dismiss = () =>
    acting(
      "owner",
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.leaver}' RETURNING 'left';`,
    );

  it("are not held by a deleted place, and an owner brings it back", async () => {
    const made: { kind: Kind; id: string; version: number }[] = [];
    for (const kind of KINDS) {
      const { id, version } = await post(
        `/workspaces/${ws.own}/${kind}s`,
        { name: `Verwaist ${kind}` },
        "leaver",
      );
      enter(kind, id, "member");
      made.push({ kind, id, version });
    }
    const task = await post(
      `/projects/${made[0]!.id}/tasks`,
      { title: "Zugewiesen", assignee: ids.leaver },
      "leaver",
    );
    expect(dismiss()).toContain("the last manager of a place stays");
    for (const { kind, id, version } of made) {
      await ok(await remove(kind, id, "leaver", version));
    }
    expect(dismiss()).toBe("left");

    for (const { kind, id } of made) {
      for (const who of ["member", "leaver"] as const) {
        await refusal(await restore(kind, id, who), 404, "not_found");
      }
      await ok(await restore(kind, id, "owner"));
      const statusFor = async (who: Name) =>
        (await call("GET", pathOf(kind, id), who)).status;
      expect(await statusFor("owner")).toBe(200);
      expect(await statusFor("member")).toBe(200);
      expect(await statusFor("leaver")).toBe(404);
    }
    expect(await get(`/tasks/${task.id}`, "owner")).toMatchObject({
      title: "Zugewiesen",
      assignee: null,
    });
  });

  it("come back only to what they are put into again", async () => {
    const id = await place("project", "Austritt", "member");
    await ok(await remove("project", id));
    leave(id, "member");
    await ok(await restore("project", id));
    expect((await call("GET", pathOf("project", id), "member")).status).toBe(
      404,
    );
    enter("project", id, "member");
    expect((await call("GET", pathOf("project", id), "member")).status).toBe(
      200,
    );
  });

  it("do not get in through a group meanwhile", async () => {
    const id = await place("project", "Gruppe");
    const group = randomUUID();
    admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'G ${group}');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  VALUES ('${id}', '${ws.own}', 'project', '${group}', ${role("project_editor")});`);
    await ok(await remove("project", id));
    const add = (who: Name) =>
      acting(
        who,
        `INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws.own}', '${ids.plain}');`,
      );
    // The project may come back, so its rights still count.
    expect(add("admin")).toContain("violates row-level security");
    expect(add("owner")).not.toContain("ERROR");
    expect((await call("GET", pathOf("project", id), "plain")).status).toBe(
      404,
    );
    await ok(await restore("project", id));
    expect((await call("GET", pathOf("project", id), "plain")).status).toBe(
      200,
    );
  });
});
