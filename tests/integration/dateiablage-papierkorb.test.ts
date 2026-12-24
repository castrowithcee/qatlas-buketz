import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  archived,
  as,
  at,
  attach,
  call,
  cursorOf,
  file,
  folder,
  hidden,
  ids,
  listed,
  move,
  ok,
  placePath,
  project,
  refused,
  run,
  second,
  setUp,
  since,
  sql,
  task,
  tearDown,
  teamspace,
  whereIs,
  ws,
  type Name,
  type Page,
  type Preview,
} from "./dateiablage-daten";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// The trash for files, against the running stack.
beforeAll(setUp);
afterAll(tearDown);

type Trashed = {
  id: string;
  name: string;
  scanStatus: string;
  finding: { threat: string } | null;
  folderId: string | null;
  deletedAt: string | null;
  deletedOn: string;
  deletedBy: { account: { id: string } } | null;
  restorableUntil: string | null;
};
type Usages = Preview["usages"];

const remove = (files: string[], who?: Name) =>
  call("POST", "files/delete", who, { files });
const previewRemoval = (files: string[], who?: Name) =>
  call("POST", "files/delete/preview", who, { files });
const restore = (files: string[], target: object = {}, who?: Name) =>
  call("POST", "files/restore", who, { files, ...target });
const previewRestore = (files: string[], target: object = {}, who?: Name) =>
  call("POST", "files/restore/preview", who, { files, ...target });
const trashOf = (place: string, who?: Name, query = "limit=100") =>
  call("GET", `${placePath(place)}/trash/files?${query}`, who);
const trashed = async (place = project, who?: Name) =>
  (await ok<Page<Trashed>>(trashOf(place, who))).data;
const inTrash = async (place = project, who?: Name) =>
  (await trashed(place, who)).map(({ id }) => id);
const isDeleted = (id: string) =>
  sql(`SELECT deleted_at IS NOT NULL FROM app.file WHERE id = '${id}'`) === "t";
const deletedAgo = (id: string, interval: string) =>
  sql(
    `UPDATE app.file SET deleted_at = now() - interval '${interval}' WHERE id = '${id}'`,
  );
/** What the worker writes when it has scanned the first version. */
const scan = (id: string, result: "clean" | "blocked") =>
  sql(
    `SELECT app.finish_file_scan('${id}', 1, '${result}', ${result === "blocked" ? "'Eicar'" : "NULL"}, clock_timestamp())`,
  );
const search = async (q: string, state: string, who?: Name) =>
  (
    await ok<{
      data: { id: string; deletion: { places: { id: string }[] } | null }[];
    }>(
      call(
        "GET",
        `search?${new URLSearchParams({ q, state, kind: "file", workspace: ws.own })}`,
        who,
      ),
    )
  ).data;
const NO_TEXT_OF = (name: string) => new RegExp(`${name}|${hidden}|Verborgen`);

describe("deleting files", () => {
  it("hides them everywhere but in the trash, and brings them back into their folder", async () => {
    const box = await folder("Akte");
    const name = `Papierkorbprobe${run}`;
    const one = file(name, { folder: box.id, versions: 2 });
    const two = file("zwei", { folder: box.id });
    const cursor = await cursorOf("viewer");
    const { data } = await ok<{ data: Trashed[] }>(remove([one, two]));
    expect(data.map(({ id }) => id)).toEqual([one, two]);
    expect(data[0]).toMatchObject({ name, folderId: box.id });
    expect(await since(cursor, "viewer")).toEqual(
      [one, two].map((id) => `delete file ${id} ${project}`).sort(),
    );

    for (const who of ["editor", "manager", "viewer"] as const) {
      for (const path of ["", "/content", "/usages"]) {
        await refused(call("GET", `files/${one}${path}`, who), 404);
      }
      expect(await listed({ folder: box.id }, who)).toEqual([]);
      expect(await search(name, "active", who)).toEqual([]);
    }
    const shelf = (
      await ok<Page<{ id: string; entries: number }>>(
        call("GET", `workspaces/${ws.own}/file-entries?kind=folder&limit=100`),
      )
    ).data.find(({ id }) => id === box.id);
    expect(shelf?.entries).toBe(0);
    const byName = await ok<Page<unknown>>(
      call("GET", `projects/${project}/files/search?name=${name}`),
    );
    expect(byName.data).toEqual([]);
    await refused(
      call("POST", `files/${one}/versions`, "editor", "neu", {
        "If-Match": '"2"',
      }),
      404,
    );
    await refused(
      call("PATCH", `files/${one}`, "editor", { name: "x", currentName: name }),
      404,
    );
    await refused(move({ files: [one], projectId: second }), 404);
    await refused(remove([one]), 404);
    await refused(
      call("POST", `tasks/${(await task(project)).id}/attachments`, "editor", {
        file: one,
      }),
      404,
    );

    const found = (await trashed()).filter(({ id }) => [one, two].includes(id));
    // Both at the same time, so by id.
    expect(found.map(({ id }) => id)).toEqual([one, two].sort().reverse());
    expect(found.find(({ id }) => id === one)).toMatchObject({
      deletedBy: { account: { id: ids.editor } },
      folderId: box.id,
    });
    expect((await search(name, "deleted"))[0]).toMatchObject({
      id: one,
      deletion: { places: [{ id: project }] },
    });
    expect(await search(name, "deleted", "viewer")).toEqual([]);

    const before = await cursorOf("viewer");
    const back = await ok<{ data: object[] }>(restore([one, two]));
    expect(back.data[0]).toEqual({
      id: one,
      name,
      projectId: project,
      teamspaceId: null,
      personalId: null,
      baseId: null,
      folderId: box.id,
    });
    expect(await since(before, "viewer")).toEqual(
      [one, two].map((id) => `upsert file ${id} ${project}`).sort(),
    );
    expect(await listed({ folder: box.id }, "viewer")).toEqual([one, two]);
    expect((await search(name, "active")).map(({ id }) => id)).toEqual([one]);
    expect(await search(name, "deleted")).toEqual([]);
    expect(
      as(
        "editor",
        `SELECT count(*) FROM app.file_version WHERE file_id = '${one}'`,
      ),
    ).toBe("2");
    await refused(restore([one]), 404);
  });

  it("pages through the trash by the time of the deletion", async () => {
    const all = ["a", "b", "c"].map((it) => file(`Seite ${it}`));
    for (const [i, id] of all.entries()) {
      await ok(remove([id]));
      deletedAgo(id, `${10 + i} minutes`);
    }
    const seen: string[] = [];
    let cursor = "";
    do {
      const page = await ok<Page<Trashed>>(
        trashOf(project, "editor", `limit=2${cursor}`),
      );
      seen.push(...page.data.map(({ id }) => id));
      cursor = page.nextCursor ? `&cursor=${page.nextCursor}` : "";
    } while (cursor);
    expect(seen.filter((id) => all.includes(id))).toEqual(all);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("happens as a whole or not at all", async () => {
    const mine = file("meine");
    const theirs = file("deren", { place: teamspace });
    await refused(remove([mine, theirs], "writer"), 404);
    await refused(remove([mine, crypto.randomUUID()]), 404);
    await refused(remove([]), 400);
    await refused(remove(Array(101).fill(mine)), 400);
    expect(isDeleted(mine)).toBe(false);
    // The same file twice is one.
    await ok(remove([mine, mine]));
    await refused(restore([mine, theirs]), 404);
    expect(isDeleted(mine)).toBe(true);
  });

  it("does not mix up with whoever attaches or moves the file at the same time", async () => {
    for (let round = 0; round < 3; round++) {
      const it = file("gleichzeitig");
      const to = await task(project);
      const [attached, moved, gone] = await Promise.all([
        call("POST", `tasks/${to.id}/attachments`, "writer", { file: it }),
        move({ files: [it], projectId: second }),
        remove([it]),
      ]);
      expect([201, 400, 404]).toContain(attached.status);
      expect([200, 404, 409]).toContain(moved.status);
      expect([200, 409]).toContain(gone.status);
      expect(isDeleted(it)).toBe(gone.status === 200);
    }
  });
});

describe("what uses a deleted file", () => {
  it("is named before, keeps pointing to it and shows it again afterwards", async () => {
    const used = file("Bild");
    const onTask = await task(project);
    const attachment = await attach(onTask, used);
    const type = sql(
      `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' LIMIT 1`,
    );
    const page = (place: string, title: string) =>
      ok<{ id: string; version: number }>(
        call("POST", `projects/${place}/pages`, "manager", {
          title,
          type,
          content: `::file[x]{file="${used}"}`,
        }),
        201,
      );
    const open = await page(project, "Zeigt");
    const secret = await page(hidden, "Heimlich");
    sql(
      `UPDATE app.job SET run_at = now() WHERE status = 'queued' AND type = 'page_content' AND key IN ('${open.id}', '${secret.id}')`,
    );
    const usageCount = () =>
      sql(`SELECT count(*) FROM app.page_file_usage WHERE file_id = '${used}'`);
    expect(
      await waitFor(
        async () => usageCount(),
        (count) => count === "2",
        60_000,
        200,
      ),
    ).toBe("2");
    const usages = {
      items: [
        { kind: "page", id: open.id, title: "Zeigt" },
        { kind: "task", id: onTask.id, title: `Aufgabe ${run}` },
      ],
      total: 2,
      hidden: 1,
    };

    const shown = await ok<{
      files: number;
      usages: Usages;
      restorableUntil: string;
    }>(previewRemoval([used]));
    expect(shown).toMatchObject({ files: 1, usages });
    expect(JSON.stringify(shown)).not.toMatch(NO_TEXT_OF("Heimlich"));
    const days = (Date.parse(shown.restorableUntil) - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(30);
    expect(isDeleted(used)).toBe(false);

    // The worker may still tell of the pages.
    const ofFiles = async (cursor: string) =>
      (await since(cursor, "viewer")).filter((it) => !it.includes(" page "));
    const cursor = await cursorOf("viewer");
    await ok(remove([used]));
    expect(await ofFiles(cursor)).toEqual(
      [
        `delete file ${used} ${project}`,
        `delete task_attachment ${attachment.id} ${project}`,
      ].sort(),
    );
    await refused(call("GET", `attachments/${attachment.id}`), 404);
    await refused(call("DELETE", `attachments/${attachment.id}`), 404);
    const { data } = await ok<Page<unknown>>(
      call("GET", `tasks/${onTask.id}/attachments`),
    );
    expect(data).toEqual([]);
    expect(usageCount()).toBe("2");

    // A page that goes elsewhere neither takes the file along nor copies it, and names it nowhere.
    const place = { teamspaceId: teamspace };
    const { files } = await ok<{ files: unknown }>(
      call(
        "GET",
        `pages/${open.id}/place/preview?${new URLSearchParams(place)}`,
      ),
    );
    expect(files).toMatchObject({ taken: 0, left: [], leftHidden: 0 });
    const version = sql(`SELECT version FROM app.page WHERE id = '${open.id}'`);
    await ok(
      call("PUT", `pages/${open.id}/place`, "editor", {
        version: Number(version),
        copyLeft: true,
        ...place,
      }),
    );
    expect(whereIs(used)).toBe(at(project));
    expect(isDeleted(used)).toBe(true);

    expect(
      await ok<{ usages: Usages; losesAccess: boolean }>(
        previewRestore([used]),
      ),
    ).toMatchObject({ files: 1, newReaders: [], losesAccess: false, usages });
    const before = await cursorOf("viewer");
    await ok(restore([used]));
    expect(await ofFiles(before)).toEqual(
      [
        `upsert file ${used} ${project}`,
        `upsert task_attachment ${attachment.id} ${project}`,
      ].sort(),
    );
    await ok(call("GET", `attachments/${attachment.id}`, "viewer"));
    expect(usageCount()).toBe("2");
  });
});

describe("restoring elsewhere", () => {
  it("is like a move there, with the attachments or not at all", async () => {
    const box = await folder("bleibt hier");
    const shared = await task(project, second);
    const alone = await task(project);
    const [both, kept] = [
      file("geht mit", { folder: box.id }),
      file("hängt fest"),
    ];
    const attachment = await attach(shared, both);
    await attach(alone, kept);
    await ok(remove([both, kept]));
    for (const ask of [previewRestore, restore]) {
      const refusal = await refused(
        ask([both, kept], { projectId: second }),
        409,
        "file_attached",
      );
      expect(refusal.tasks).toEqual([{ id: alone.id, isInTrash: false }]);
    }
    await refused(
      restore([both], { teamspaceId: teamspace }),
      409,
      "file_attached",
    );
    await refused(restore([kept], { projectId: archived }), 409);
    await refused(restore([kept], { projectId: hidden }), 404);
    await refused(
      restore([kept], { projectId: second, teamspaceId: teamspace }),
      400,
    );
    expect([both, kept].map(isDeleted)).toEqual([true, true]);

    const cursors = {
      viewer: await cursorOf("viewer"),
      editor: await cursorOf("editor"),
    };
    await ok(restore([both], { projectId: second }));
    expect(whereIs(both)).toBe(at(second));
    expect(await ok(call("GET", `attachments/${attachment.id}`))).toMatchObject(
      { project: second, file: both },
    );
    // Its former place heard of the deletion, and learns nothing about where it went.
    expect(await since(cursors.viewer, "viewer")).toEqual([]);
    expect(await since(cursors.editor, "editor")).toEqual(
      [
        `upsert file ${both} ${second}`,
        `upsert task_attachment ${attachment.id} ${second}`,
      ].sort(),
    );
    const { data } = await ok<
      Page<{ field: string; oldValue: unknown; newValue: unknown }>
    >(call("GET", `tasks/${shared.id}/history?limit=100`));
    expect(data.filter(({ field }) => field === "attachments")).toHaveLength(3);

    // In its own place a task that holds it does not matter.
    await ok(restore([kept], { projectId: project }));
    expect(whereIs(kept)).toBe(at(project));
  });

  it("names who gets and who loses access", async () => {
    const it = file("wechselt");
    await ok(remove([it]));
    const shown = await ok<{
      newReaders: { id: string }[];
      losesAccess: boolean;
    }>(previewRestore([it], { teamspaceId: teamspace }));
    expect(shown.newReaders.map(({ id }) => id)).toEqual([ids.reader]);
    expect(shown.losesAccess).toBe(true);
    expect(isDeleted(it)).toBe(true);
    await ok(restore([it], { teamspaceId: teamspace }));
    expect(whereIs(it)).toBe(at(teamspace));
    expect(await listed({ place: teamspace }, "reader")).toContain(it);
  });
});

describe("the folder of a deleted file", () => {
  it("may be deleted or go elsewhere, and the file returns to the top", async () => {
    const [gone, going, staying] = [
      await folder("verschwindet"),
      await folder("zieht um"),
      await folder("sortiert um"),
    ];
    const files = [gone, going, staying].map(({ id }) =>
      file("darin", { folder: id }),
    );
    const live = file("lebt", { folder: going.id });
    await ok(remove(files));
    const cursor = await cursorOf("editor");
    // Empty for everybody, and nobody is told of what was in it.
    await ok(call("DELETE", `file-folders/${gone.id}`));
    expect(
      await ok<Preview>(
        call("POST", "files/move/preview", "editor", {
          folders: [going.id],
          teamspaceId: teamspace,
        }),
      ),
    ).toMatchObject({ files: 1, folders: 1 });
    await ok(move({ folders: [going.id], teamspaceId: teamspace }));
    const target = await folder("neu");
    await ok(
      move({
        folders: [staying.id],
        projectId: project,
        folderId: target.id,
      }),
    );
    expect(whereIs(live)).toBe(at(teamspace, going.id));
    const told = JSON.stringify(await since(cursor, "editor"));
    for (const id of files) expect(told).not.toContain(id);

    expect(files.map(isDeleted)).toEqual([true, true, true]);
    await ok(restore(files));
    expect(files.map(whereIs)).toEqual([
      at(project),
      at(project),
      at(project, staying.id),
    ]);
  });
});

describe("the virus scan of a deleted file", () => {
  it("goes on, and a blocked file stays blocked", async () => {
    const it = file("Fund");
    await ok(remove([it]));
    expect(await inTrash()).toContain(it);
    const cursors = {
      manager: await cursorOf("manager"),
      editor: await cursorOf("editor"),
    };
    scan(it, "blocked");
    // Only whoever uploaded it still knows of it, also in the trash.
    expect(await inTrash()).not.toContain(it);
    await refused(restore([it]), 404);
    expect(
      (await trashed(project, "manager")).find(({ id }) => id === it),
    ).toMatchObject({ scanStatus: "blocked", finding: { threat: "Eicar" } });
    expect(await since(cursors.manager, "manager")).toEqual([]);

    await ok(restore([it], {}, "manager"));
    await refused(call("GET", `files/${it}`), 404);
    expect(await ok(call("GET", `files/${it}`, "manager"))).toMatchObject({
      scanStatus: "blocked",
    });
    expect(
      (await call("GET", `files/${it}/content`, "manager")).status,
    ).not.toBe(200);
    expect(await since(cursors.editor, "editor")).toEqual([]);
  });

  it("tells everybody only when a released file comes back", async () => {
    const it = file("freigegeben", { onlyFor: "manager" });
    await refused(remove([it]), 404);
    await ok(remove([it], "manager"));
    expect(await inTrash()).not.toContain(it);
    const cursor = await cursorOf("editor");
    scan(it, "clean");
    expect(await since(cursor, "editor")).toEqual([]);
    expect(await inTrash()).toContain(it);
    await ok(restore([it]));
    expect(await since(cursor, "editor")).toEqual([
      `upsert file ${it} ${project}`,
    ]);
  });
});

describe("the end of the time", () => {
  it("deletes for good, with contents and attachments, and notes it", async () => {
    const over = file("abgelaufen", { versions: 2 });
    const young = file("noch da");
    const onTask = await task(project);
    await attach(onTask, over);
    await ok(remove([over, young]));
    deletedAgo(over, "30 days 1 minute");
    deletedAgo(young, "29 days 23 hours");
    const left = await inTrash();
    expect(left).toContain(young);
    expect(left).not.toContain(over);
    await refused(restore([over]), 404);
    await refused(restore([over], { projectId: second }), 404);
    // What a shorter time would end at once has to be confirmed.
    expect(
      sql(
        `SELECT app.unconfirmed_trash_loss('${ws.own}', 29, '365', true, NULL)`,
      ),
    ).toBe("1");

    psql("buketz_app", "INSERT INTO job (type) VALUES ('files.purge')");
    const rows = () =>
      sql(
        `SELECT (SELECT count(*) FROM app.file WHERE id = '${over}')
          + (SELECT count(*) FROM app.file_version WHERE file_id = '${over}')
          + (SELECT count(*) FROM app.task_attachment WHERE file_id = '${over}')
          + (SELECT count(*) FROM app.search_trash_entry WHERE object_id = '${over}')`,
      );
    expect(
      await waitFor(
        async () => rows(),
        (count) => count === "0",
        30_000,
        500,
      ),
    ).toBe("0");
    expect(sql(`SELECT count(*) FROM app.purged WHERE id = '${over}'`)).toBe(
      "1",
    );
    expect(isDeleted(young)).toBe(true);
    await ok(restore([young]));
  });
});

describe("access", () => {
  const nobody = ["outsider", "stranger"] as const;

  it("is refused to whoever may not edit or see the place", async () => {
    const live = file("geschützt.txt");
    const gone = file("geschützt.pdf");
    await ok(remove([gone]));
    const target = { teamspaceId: teamspace };
    const statuses: [Name, number][] = [
      ["viewer", 403],
      ["reader", 404],
      ["outsider", 404],
      ["stranger", 404],
    ];
    for (const [who, status] of statuses) {
      const answers: [string, Promise<Response>, number][] = [
        ["delete", remove([live], who), status],
        ["preview", previewRemoval([live], who), status],
        ["list", trashOf(project, who), status],
        // Who only reads does not learn that it is there.
        ["restore", restore([gone], {}, who), 404],
        ["restore elsewhere", restore([gone], target, who), 404],
        ["preview back", previewRestore([gone], {}, who), 404],
      ];
      for (const [what, answer, expected] of answers) {
        const response = await answer;
        expect(response.status, `${who} ${what}`).toBe(expected);
        expect(await response.text()).not.toContain("geschützt");
      }
    }
    expect(await inTrash(project, "writer")).toContain(gone);
    // Who edits here alone brings it back here, and nowhere else.
    await refused(restore([gone], target, "writer"), 404);
    const anonymous = await fetch(
      new URL(`/api/v1/projects/${project}/trash/files`, baseUrl),
    );
    expect(anonymous.status).toBe(401);
    expect([live, gone].map(isDeleted)).toEqual([false, true]);
    await ok(restore([gone], {}, "writer"));
  });

  it("is closed to the runtime role outside the operations", async () => {
    const it = file("Datenbank");
    await ok(remove([it]));
    const files = `ARRAY['${it}']::uuid[]`;
    const open = (statement: string) =>
      `SELECT set_config('buketz.file_trash', 'on', true) \\g /dev/null
${statement}`;
    const count = `SELECT (SELECT count(*) FROM app.file WHERE id = '${it}')
      + (SELECT count(*) FROM app.file_version WHERE file_id = '${it}')`;
    const back = `SELECT app.restore_files(${files}, '${second}')`;
    const tell = `SELECT app.record_trashed_files(${files}, 'upsert')`;
    for (const who of ["manager", "editor", "viewer", ...nobody] as const) {
      expect(as(who, count), who).toBe("0");
      expect(
        as(who, `SELECT count(*) FROM app.files_used_outside(${files}, '{}')`),
        who,
      ).toBe("0");
      expect(as(who, `SELECT app.next_file_version('${it}')`), who).toBe("");
      // Not without the open trash, whoever asks.
      expect(as(who, back), who).toContain("may not restore the files");
      expect(as(who, `SELECT app.purge_file('${it}')`), who).toContain(
        "only the worker",
      );
      expect(
        as(who, open(`DELETE FROM app.file WHERE id = '${it}'`)),
        who,
      ).toBe("");
    }
    expect(as("editor", open(count))).toBe("2");
    expect(as("editor", open(back))).toBe("");
    expect(as("editor", tell)).toBe("");
    expect(as("writer", open(back))).toContain("may not restore the files");
    for (const who of ["viewer", "reader", ...nobody] as const) {
      expect(as(who, open(count)), who).toBe("0");
      expect(as(who, open(back)), who).toContain("may not restore the files");
      expect(as(who, tell), who).toContain("no access to the files");
      expect(
        as(
          who,
          open(
            `WITH x AS (UPDATE app.file SET deleted_at = NULL WHERE id = '${it}' RETURNING 1) SELECT count(*) FROM x`,
          ),
        ),
        who,
      ).toBe("0");
    }
    expect(
      as("editor", `SELECT app.may_restore_file(f) FROM app.file f LIMIT 1`),
    ).toContain("permission denied");
    // The worker only reaches what is over.
    const worker = psqlSession(
      "buketz_app",
      `SELECT count(*) FROM app.file WHERE id = '${it}';
SELECT app.purge_file('${it}');`,
    );
    expect(worker).toBe("0");
    expect(isDeleted(it)).toBe(true);
  });
});
