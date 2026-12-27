import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  admin,
  call,
  ids,
  newPage,
  ok,
  setRole,
  setUp,
  sql,
  team,
  tearDown,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { loggedBy } from "./protokoll-daten";
import { filesScanned, psql, psqlSession, waitFor } from "./stack";

// Nothing in a personal area comes to the audit log, not even a number, also not of an owner's own.

type Own = { area: string; project: string; base: string };
const own = {} as Record<"member" | "owner", Own>;

beforeAll(async () => {
  setUp();
  // The member becomes a manager there for a while, and then somebody else has to be one.
  setRole("colleague", "project_manager", team.project);
  setRole("colleague", "project_manager", team.teamspace);
  for (const who of ["member", "owner"] as const) {
    const { id: area } = await ok(
      call(who, "PUT", `/workspaces/${ws.own}/personal-area`),
    );
    const make = async (what: "projects" | "bases") =>
      (
        await ok(
          call(who, "POST", `/workspaces/${ws.own}/${what}`, {
            name: "Eigenes",
            personal: true,
          }),
          201,
        )
      ).id;
    own[who] = {
      area,
      project: await make("projects"),
      base: await make("bases"),
    };
  }
});
afterAll(tearDown);

const told = (fn: () => unknown) => loggedBy(ws.own, fn);
const versionOf = (table: string, id: string) =>
  Number(sql(`SELECT version FROM app.${table} WHERE id = '${id}'`));
const discard = (who: Name, path: string, version: number) =>
  ok(call(who, "DELETE", path, undefined, { "If-Match": String(version) }));
type Kind = "task" | "page" | "board";
const trash = (who: Name, kind: Kind, id: string) =>
  discard(who, `/${kind}s/${id}`, versionOf(kind, id));
const bringBack = (who: Name, kind: Kind, id: string, target: object = {}) =>
  ok(
    call(who, "POST", `/${kind}s/${id}/restore`, {
      version: versionOf(kind, id),
      ...target,
    }),
  );
const make = (who: Name, path: string, body: object | string) =>
  ok(call(who, "POST", path, body), 201);
const send = (who: Name, path: string, body: object) =>
  ok<unknown>(call(who, "POST", path, body));
const LONG_AGO = "now() - interval '9999 days'";
const until = async (query: string) =>
  expect(
    await waitFor(
      async () => sql(query),
      (count) => count === "0",
      60_000,
      200,
    ),
  ).toBe("0");

describe.each(["member", "owner"] as const)("of the %s", (who) => {
  it("deleting, restoring and the end of single things", async () => {
    const { area, project, base } = own[who];
    const inArea = `/personal-areas/${area}`;
    const task = await make(who, `/projects/${project}/tasks`, {
      title: "Privat",
    });
    const comment = await make(who, `/tasks/${task.id}/comments`, {
      body: "Privat",
    });
    const page = await make(who, `${inArea}/pages`, newPage("Privat"));
    const board = await make(who, `${inArea}/boards`, { name: "Privat" });
    const file = await make(who, `${inArea}/files?name=privat.txt`, "Privat");
    const folder = await make(who, `${inArea}/file-folders`, {
      name: "Privat",
    });
    const table = await make(who, `/bases/${base}/tables`, { name: "Privat" });
    const inTable = `/bases/${base}/tables/${table.id}`;
    const entry = await make(who, `${inTable}/entries`, { values: {} });
    await filesScanned(ws.own);

    const objects = [
      ["task", task],
      ["page", page],
      ["board", board],
    ] as const satisfies [Kind, Doc][];
    const files = { files: [file.id] };
    expect(
      await told(async () => {
        await discard(who, `/comments/${comment.id}`, comment.version);
        await ok(call(who, "DELETE", `/file-folders/${folder.id}`));
        for (const [kind, { id }] of objects) {
          await trash(who, kind, id);
          await bringBack(who, kind, id);
          await trash(who, kind, id);
        }
        await send(who, "/files/delete", files);
        await send(who, "/files/restore", files);
        await send(who, "/files/delete", files);
        const entries = () => ({
          entries: [
            {
              id: entry.id,
              version: versionOf("base_entry_with_trash", entry.id),
            },
          ],
        });
        await send(who, `${inTable}/entries/delete`, entries());
        await send(who, `${inTable}/entries/restore`, entries());
        await discard(
          who,
          inTable,
          versionOf("base_table_with_trash", table.id),
        );
      }),
    ).toEqual([]);

    expect(
      await told(async () => {
        for (const [name, { id }] of [
          ...objects,
          ["file", file],
          ["base_table_with_trash", table],
        ] as const) {
          sql(
            `UPDATE app.${name} SET deleted_at = ${LONG_AGO} WHERE id = '${id}'`,
          );
          psql(
            "buketz_app",
            `INSERT INTO job (type) VALUES ('${name.startsWith("base") ? "bases" : `${name}s`}.purge')`,
          );
          await until(`SELECT count(*) FROM app.${name} WHERE id = '${id}'`);
        }
      }),
    ).toEqual([]);
  });

  it("a project and a base of one's own", async () => {
    const id = (
      await make(who, `/workspaces/${ws.own}/projects`, {
        ...{ name: "Kurz", personal: true },
      })
    ).id;
    // As the app does for a person: a token deletes no place.
    const asPerson = (statement: string) =>
      expect(
        psqlSession(
          "buketz_app",
          `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null
SELECT set_config('buketz.place_trash', 'on', true) \\g /dev/null
${statement}
COMMIT;`,
        ),
      ).not.toContain("ERROR");
    const isTrashed = () =>
      sql(`SELECT count(*) FROM app.trashed_place WHERE place_id = '${id}'`);
    expect(
      await told(async () => {
        asPerson(`SELECT app.trash_place('${id}');`);
        expect(isTrashed()).toBe("1");
        asPerson(`SELECT app.restore_place('${id}');`);
        expect(isTrashed()).toBe("0");
        asPerson(`SELECT app.trash_place('${id}');`);
        sql(
          `UPDATE app.trashed_place SET deleted_at = ${LONG_AGO} WHERE place_id = '${id}'`,
        );
        psql("buketz_app", "INSERT INTO job (type) VALUES ('places.purge')");
        await until(`SELECT count(*) FROM app.project WHERE id = '${id}'`);
      }),
    ).toEqual([]);
  });
});

describe("between the team and a personal area", () => {
  it("a task of both is told without a word of the personal project", async () => {
    setRole("member", "project_manager", team.project);
    const task = await make("member", `/projects/${team.project}/tasks`, {
      title: "Beides",
    });
    await ok(
      call(
        "member",
        "PUT",
        `/tasks/${task.id}/projects/${own.member.project}`,
        { version: task.version },
      ),
    );
    const logged = await told(() => trash("member", "task", task.id));
    expect(logged).toEqual([
      expect.objectContaining({
        ...{ title: "Beides", place: team.project, others: null },
      }),
    ]);
    expect(JSON.stringify(logged)).not.toContain(own.member.project);
    setRole("member", "project_editor", team.project);
  });

  it("what comes back into the other one is told in neither", async () => {
    setRole("member", "project_manager", team.teamspace);
    const target = { personalId: own.member.area };
    const ours = await make(
      "member",
      `/teamspaces/${team.teamspace}/pages`,
      newPage("Vom Team"),
    );
    const mine = await make(
      "member",
      `/personal-areas/${own.member.area}/pages`,
      newPage("Von mir"),
    );
    const [logged, ...more] = await told(() =>
      trash("member", "page", ours.id),
    );
    expect([logged!.title, ...more]).toEqual(["Vom Team"]);
    await trash("member", "page", mine.id);
    expect(
      await told(async () => {
        await bringBack("member", "page", ours.id, target);
        await bringBack("member", "page", mine.id, {
          teamspaceId: team.teamspace,
        });
      }),
    ).toEqual([]);
    setRole("member", "project_editor", team.teamspace);
  });
});

describe("the end of a personal area", () => {
  it("leaves no trace after its owner has left the workspace", async () => {
    const { area, project, base } = own.member;
    await make("member", `/projects/${project}/tasks`, { title: "Zuletzt" });
    await make("member", `/personal-areas/${area}/pages`, newPage("Zuletzt"));
    await make("member", `/bases/${base}/tables`, { name: "Zuletzt" });
    expect(
      await told(async () => {
        admin(
          `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.member}';
UPDATE app.personal_departure SET left_at = now() - interval '100 days', warned_at = now() - interval '7 days',
  delete_at = now() - interval '1 minute' WHERE area_id = '${area}';`,
        );
        psql("buketz_app", "INSERT INTO job (type) VALUES ('places.purge')");
        await until(`SELECT count(*) FROM app.personal WHERE id = '${area}'`);
      }),
    ).toEqual([]);
    expect(
      sql(
        `SELECT count(*) FROM app.audit_item WHERE '${area}' IN (place_id::text, object_id::text)
            OR place_id IN ('${project}', '${base}') OR other_place_ids && '{${area},${project},${base}}'::uuid[]`,
      ),
    ).toBe("0");
  });
});
