import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeBaseEntry,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseTable,
  getBaseEntry,
  listBaseFields,
} from "@/lib/bases";
import { addPersonalMember, removePersonalMember } from "@/lib/personal";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  role,
  roleId,
  setRole,
  setUp,
  sql,
  status,
  tearDown,
  team,
  throughTrash,
  tokens,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, filesScanned, psqlSession, waitFor } from "./stack";

// Personal areas on the ways that lead beyond them: files that go with a page or are copied, the
// stream of changes, open pages, bases, webhooks and the labels of pages. The operations run against
// the runtime role through psql-db.ts, the rest over the API.
vi.mock("@/lib/db", async () => import("./psql-db"));

const MARK = "Zitherkonzert";
let area = "";

type Files = {
  taken: number;
  left: { id: string; name: string }[];
  leftHidden: number;
  copied?: number;
};
const show = (...files: string[]) =>
  files.map((id) => `::file[x]{file="${id}"}`).join("\n\n");
const upload = (name: string) =>
  ok(
    call(
      "member",
      "POST",
      `/teamspaces/${team.teamspace}/files?name=${name}`,
      name,
    ),
    201,
  );
const create = (
  title: string,
  content = "",
  place = `teamspaces/${team.teamspace}`,
) =>
  ok(call("member", "POST", `/${place}/pages`, newPage(title, content)), 201);
const move = async (page: string, target: object) => {
  const { version } = await ok(call("member", "GET", `/pages/${page}`));
  return ok<Doc & { files: Files }>(
    call("member", "PUT", `/pages/${page}/place`, { version, ...target }),
  );
};
const placeOf = (file: string) =>
  sql(
    `SELECT COALESCE(project_id, teamspace_id, personal_id) FROM app.file WHERE id = '${file}'`,
  );
/** Keeps the worker from following the content of the page. */
const unfollowed = (page: string) =>
  sql(
    `UPDATE app.job SET run_at = now() + interval '1 hour' WHERE type = 'page_content' AND status = 'queued' AND key = '${page}'`,
  );
/** Until the worker has followed it. */
async function followed(page: string) {
  sql(
    `UPDATE app.job SET run_at = now() WHERE type = 'page_content' AND status = 'queued' AND key = '${page}'`,
  );
  const used = await waitFor(
    async () =>
      sql(`SELECT count(*) FROM app.page_file_usage WHERE page_id = '${page}'`),
    (count) => count !== "0",
    60_000,
    200,
  );
  expect(used).not.toBe("0");
}

beforeAll(async () => {
  setUp();
  setRole("member", "project_manager", team.teamspace);
  area = (
    await ok(call("member", "PUT", `/workspaces/${ws.own}/personal-area`))
  ).id;
});
afterAll(tearDown);

describe("the files of a page", () => {
  it("go into the area with it and out again", async () => {
    const file = await upload("mit.txt");
    await filesScanned(ws.own);
    const page = await create("Mit Datei", show(file.id));
    const into = await ok<{
      losingReaders: { id: string }[];
      newReaders: object[];
      files: Files;
    }>(
      call(
        "member",
        "GET",
        `/pages/${page.id}/place/preview?personalId=${area}`,
      ),
    );
    expect(into.files).toMatchObject({ taken: 1, left: [], leftHidden: 0 });
    expect(into.losingReaders.map(({ id }) => id)).toEqual([
      ids.admin,
      ids.colleague,
      ids.owner,
    ]);
    expect(into.newReaders).toEqual([]);

    const moved = await move(page.id, { personalId: area });
    expect(moved).toMatchObject({ personalId: area, files: { taken: 1 } });
    expect(placeOf(file.id)).toBe(area);
    expect(await ok(call("member", "GET", `/files/${file.id}`))).toMatchObject({
      personalId: area,
      teamspaceId: null,
    });
    for (const n of ["colleague", "owner", "admin"] as const) {
      expect(await status(call(n, "GET", `/files/${file.id}`)), n).toBe(404);
    }

    const back = await move(page.id, { teamspaceId: team.teamspace });
    expect(back.files).toMatchObject({ taken: 1, left: [] });
    expect(placeOf(file.id)).toBe(team.teamspace);
    expect(await status(call("colleague", "GET", `/files/${file.id}`))).toBe(
      200,
    );
  });

  it("are copied into the area when another page keeps them", async () => {
    const file = await upload("bleibt.txt");
    await filesScanned(ws.own);
    const page = await create("Mit Kopie", show(file.id));
    await create("Auch damit", show(file.id));
    const moved = await move(page.id, { personalId: area, copyLeft: true });
    expect(moved.files).toMatchObject({
      taken: 0,
      left: [{ id: file.id }],
      copied: 1,
    });
    expect(placeOf(file.id)).toBe(team.teamspace);
    const copy = sql(
      `SELECT id FROM app.file WHERE personal_id = '${area}' AND name = 'bleibt.txt'`,
    );
    expect(copy).toMatch(/^[0-9a-f-]{36}$/);
    const content = await call("member", "GET", `/pages/${page.id}/content`);
    expect(await content.text()).toContain(copy);
    expect(await status(call("member", "GET", `/files/${copy}/content`))).toBe(
      200,
    );
    expect(await status(call("colleague", "GET", `/files/${copy}`))).toBe(404);
  });

  it("do not stay behind because a hidden private page shows them", async () => {
    const [file, other] = [await upload("a.txt"), await upload("b.txt")];
    await filesScanned(ws.own);
    const page = await create("Zieht um", show(file.id));
    const gone = await create("Im Papierkorb", show(other.id));
    await ok(
      call("colleague", "DELETE", `/pages/${gone.id}`, undefined, {
        "If-Match": String(gone.version),
      }),
    );
    const previews = async (n: Name) => {
      const answers: string[] = [];
      for (const path of [
        `/pages/${page.id}/place/preview?projectId=${team.project}`,
        `/pages/${gone.id}/restore/preview?projectId=${team.project}`,
      ]) {
        const response = await call(n, "GET", path);
        expect(response.status).toBe(200);
        answers.push(await response.text());
      }
      return answers;
    };
    const before = await previews("colleague");
    expect(before.map((text) => JSON.parse(text).files.taken)).toEqual([1, 1]);

    const secret = await create(
      MARK,
      show(file.id, other.id),
      `personal-areas/${area}`,
    );
    // Told by the newer changes of the page first, and then by what the worker has found.
    unfollowed(secret.id);
    expect(await previews("colleague")).toEqual(before);
    await followed(secret.id);
    expect(await previews("colleague")).toEqual(before);
    // Whoever sees the private page learns that the file would leave it.
    for (const text of await previews("member")) {
      expect(JSON.parse(text).files).toMatchObject({
        taken: 0,
        left: [expect.any(Object)],
        leftHidden: 0,
      });
    }
    await ok(
      call("member", "DELETE", `/pages/${secret.id}`, undefined, {
        "If-Match": String(secret.version),
      }),
    );
    expect(await previews("colleague")).toEqual(before);

    const moved = await ok<{ files: Files }>(
      call("colleague", "PUT", `/pages/${page.id}/place`, {
        version: page.version,
        projectId: team.project,
        copyLeft: true,
      }),
    );
    expect(moved.files).toMatchObject({
      taken: 1,
      left: [],
      leftHidden: 0,
      copied: 0,
    });
    expect(placeOf(file.id)).toBe(team.project);
    const restored = await ok<{ files: Files }>(
      call("colleague", "POST", `/pages/${gone.id}/restore`, {
        version: Number(
          sql(`SELECT version FROM app.page WHERE id = '${gone.id}'`),
        ),
        projectId: team.project,
      }),
    );
    expect(restored.files).toMatchObject({ taken: 1, left: [], leftHidden: 0 });
  }, 120_000);
});

describe("the stream of changes", () => {
  it("stays silent for an owner while something happens in the area", async () => {
    const left = new AbortController();
    const response = await fetch(
      new URL(`/api/v1/workspaces/${ws.own}/changes/stream`, baseUrl),
      {
        headers: { Authorization: `Bearer ${tokens.owner.token}` },
        signal: left.signal,
      },
    );
    expect(response.status).toBe(200);
    let text = "";
    void (async () => {
      for await (const chunk of response.body!.pipeThrough(
        new TextDecoderStream(),
      )) {
        text += chunk;
      }
    })().catch(() => {});
    const until = async (part: string) =>
      expect(
        await waitFor(async () => text.includes(part), Boolean, 30_000, 50),
        part,
      ).toBe(true);
    await until("event: cursor");

    const page = await create(MARK, MARK, `personal-areas/${area}`);
    await ok(
      call("member", "PATCH", `/pages/${page.id}`, {
        version: page.version,
        title: `${MARK} 2`,
      }),
    );
    // What the owner sees comes afterwards, so everything before has been read.
    const seen = await create("Sichtbar");
    await until(seen.id);
    left.abort();
    expect(text).not.toContain(page.id);
    expect(text).not.toContain(area);
  }, 60_000);
});

describe("a page that somebody invited has open", () => {
  it("loses the right to write with that of the owner, and closes with the invitation", async () => {
    const page = await create("Offen", "", `personal-areas/${area}`);
    expect(
      await addPersonalMember(actor("member"), area, {
        userId: ids.friend,
        roleId: roleId("project_editor"),
      }),
    ).toEqual({ status: "added" });
    const session = randomUUID();
    admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${session}', now() + interval '1 hour', '${randomUUID()}', now(), '${ids.friend}');`);
    // What the service for open pages asks for all of them, again when it is notified.
    const access = () =>
      sql(
        `SELECT may_view, may_edit FROM app.live_access(ARRAY['${session}']::uuid[], ARRAY['${ids.friend}']::uuid[], ARRAY['${page.id}']::uuid[])`,
      );
    const becomes = (key: string) =>
      psqlSession(
        "postgres",
        `LISTEN buketz_access;
UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.member}';
SELECT 1;`,
      );
    expect(access()).toBe("t|t");
    expect(becomes("guest")).toContain(ids.friend);
    expect(access()).toBe("t|f");
    becomes("member");
    expect(access()).toBe("t|t");
    expect(
      await removePersonalMember(actor("member"), area, ids.friend),
    ).toMatchObject({ status: "removed" });
    expect(access()).toBe("f|f");
  });
});

describe("a link field of a base", () => {
  it("shows a private page as one without access, and takes it from nobody else", async () => {
    const page = await create(MARK, "", `personal-areas/${area}`);
    const made = await createBase(actor("member"), ws.own, { name: "Geräte" });
    if (made.status !== "created") throw new Error(made.status);
    const base = made.base.id;
    const table = await createBaseTable(actor("member"), base, { name: "T" });
    if (table.status !== "created") throw new Error(table.status);
    const at = [base, table.table.id] as const;
    const [name] = (await listBaseFields(actor("member"), ...at, {
      limit: 10,
      after: null,
    }))!.items;
    const field = await createBaseField(actor("member"), ...at, {
      name: "Seite",
      type: "link",
      link: { kind: "page", multiple: true },
    });
    if (field.status !== "created") throw new Error(field.status);
    const link = field.field.id;
    const entry = await createBaseEntry(actor("member"), ...at, {
      values: { [name!.id]: "Eintrag", [link]: [page.id] },
    });
    if (!("entry" in entry)) throw new Error(JSON.stringify(entry));
    const own = (await getBaseEntry(actor("member"), ...at, entry.entry.id))!;
    expect(own.values[link]).toEqual([page.id]);

    // The owner of the workspace sees the base, but not the page.
    const seen = (await getBaseEntry(actor("owner"), ...at, entry.entry.id))!;
    expect(seen.values[link] ?? []).toEqual([]);
    expect(seen.links![link]).toMatchObject({ targets: [], hidden: 1 });
    const text = JSON.stringify(seen);
    expect(text).not.toContain(page.id);
    expect(text).not.toContain(MARK);
    expect(
      await throughTrash(page.id, () =>
        getBaseEntry(actor("owner"), ...at, entry.entry.id),
      ),
    ).toEqual([seen, seen, seen]);
    const choose = (id: string) =>
      changeBaseEntry(actor("owner"), ...at, entry.entry.id, {
        version: seen.version,
        values: { [link]: [id] },
      });
    const refused = await choose(page.id);
    expect(refused).toMatchObject({ status: "invalid_value" });
    expect(refused).toEqual(await choose(randomUUID()));
  });
});

describe("a webhook", () => {
  it("delivers nothing about the area", async () => {
    const webhook = randomUUID();
    admin(`INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret)
  VALUES ('${webhook}', '${ws.own}', '${team.project}', '${ids.owner}', 'https://example.invalid/', '{task.created,task.updated,task.field_changed,comment.created}', 'x');`);
    const deliveries = `SELECT count(*) FROM app.webhook_delivery WHERE webhook_id = '${webhook}'`;
    const page = await create(
      MARK,
      `:ref[x]{task="${team.task}"}`,
      `personal-areas/${area}`,
    );
    await ok(
      call("member", "PUT", `/pages/${page.id}/links/task/${team.task}`),
    );
    await ok(
      call("member", "DELETE", `/pages/${page.id}`, undefined, {
        "If-Match": String(page.version),
      }),
    );
    expect(sql(deliveries)).toBe("0");
    // It does work: a comment on the task arises there. Taken back, so nothing is sent.
    expect(
      psqlSession(
        "postgres",
        `BEGIN;
INSERT INTO app.task_comment (task_id, workspace_id, body) VALUES ('${team.task}', '${ws.own}', 'K');
${deliveries};
ROLLBACK;`,
      ),
    ).toBe("1");
  });
});

describe("files and folders", () => {
  const post = <T = Doc>(path: string, body: object, code = 200) =>
    ok<T>(call("member", "POST", path, body), code);
  type Preview = { newReaders: { id: string }[]; losesAccess: boolean };

  it("go into the area, into its trash and back to the team", async () => {
    const box = await post(
      `/teamspaces/${team.teamspace}/file-folders`,
      { name: "Kiste" },
      201,
    );
    const file = await ok(
      call(
        "member",
        "POST",
        `/teamspaces/${team.teamspace}/files?name=kiste.txt&folder=${box.id}`,
        "x",
      ),
      201,
    );
    await filesScanned(ws.own);
    const into = { folders: [box.id], personalId: area };
    expect(await post<Preview>("/files/move/preview", into)).toMatchObject({
      files: 1,
      newReaders: [],
      losesAccess: true,
    });
    await post("/files/move", into);
    expect(placeOf(file.id)).toBe(area);
    expect(
      await ok(call("member", "GET", `/file-folders/${box.id}`)),
    ).toMatchObject({ personalId: area, teamspaceId: null });
    for (const path of [`/file-folders/${box.id}`, `/files/${file.id}`]) {
      for (const n of ["colleague", "owner", "admin"] as const) {
        expect(await status(call(n, "GET", path)), `${n} ${path}`).toBe(404);
      }
    }

    const named = await ok<{ name: string }>(
      call("member", "PATCH", `/files/${file.id}`, {
        name: "Kiste 2.txt",
        currentName: "kiste.txt",
      }),
    );
    expect(named.name).toBe("Kiste 2.txt");
    await post("/files/delete", { files: [file.id] });
    const trash = await ok<{ data: Doc[] }>(
      call("member", "GET", `/personal-areas/${area}/trash/files`),
    );
    expect(trash.data).toMatchObject([{ id: file.id, folderId: box.id }]);

    // Whoever sees the team place but not the area is new, an owner of the workspace too.
    const back = { files: [file.id], teamspaceId: team.teamspace };
    const shown = await post<Preview>("/files/restore/preview", back);
    expect(shown.newReaders.map(({ id }) => id)).toEqual([
      ids.admin,
      ids.colleague,
      ids.owner,
    ]);
    expect(shown.losesAccess).toBe(false);
    await post("/files/restore", back);
    expect(placeOf(file.id)).toBe(team.teamspace);
    expect(await status(call("colleague", "GET", `/files/${file.id}`))).toBe(
      200,
    );
  });

  it("do not tell of the private pages that show them", async () => {
    const file = await upload("gezeigt.txt");
    await filesScanned(ws.own);
    const page = await create(
      "Zeigt sie",
      show(file.id),
      `personal-areas/${area}`,
    );
    await followed(page.id);
    const usages = async (n: "member" | "colleague" | "owner") =>
      (
        await ok<{ usages: object }>(
          call(n, "POST", "/files/delete/preview", { files: [file.id] }),
        )
      ).usages;
    const none = { items: [], total: 0, hidden: 0 };
    expect(await usages("colleague")).toEqual(none);
    expect(await usages("owner")).toEqual(none);
    expect(await usages("member")).toMatchObject({ total: 1, hidden: 0 });
  });
});

describe("a label that only a private page has", () => {
  it("answers an admin like one that no page has", async () => {
    const labels = [randomUUID(), randomUUID()] as const;
    admin(`INSERT INTO app.label (id, workspace_id, name, position, color) VALUES
  ('${labels[0]}', '${ws.own}', 'Privat', 10, 'gray'), ('${labels[1]}', '${ws.own}', 'Unbenutzt', 11, 'gray');
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.admin}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.admin}';`);
    const page = await ok(
      call("member", "POST", `/personal-areas/${area}/pages`, {
        ...newPage(MARK),
        labels: [labels[0]],
      }),
      201,
    );
    const path = `/workspaces/${ws.own}/catalogs/labels`;
    const { data } = await ok<{ data: Doc[] }>(
      call("admin", "GET", `${path}?limit=100&fields=id,name,active,version`),
    );
    const plain = ({ active, version }: Doc) => ({ active, version });
    const listed = labels.map((id) => data.find((it) => it.id === id)!);
    expect(plain(listed[0]!)).toEqual(plain(listed[1]!));

    const removal = labels.map((id) =>
      acting("admin", `DELETE FROM app.label WHERE id = '${id}';`),
    );
    expect(removal[0]).toBe(removal[1]);
    const changed = await Promise.all(
      labels.map((id) =>
        ok(
          call("admin", "PATCH", `${path}/${id}`, {
            version: 1,
            active: false,
          }),
        ),
      ),
    );
    expect(plain(changed[0]!)).toEqual(plain(changed[1]!));
    expect(await ok(call("member", "GET", `/pages/${page.id}`))).toMatchObject({
      labels: [labels[0]],
    });
  });
});
