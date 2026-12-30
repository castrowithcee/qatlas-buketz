import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  file,
  ok,
  project,
  refused,
  scanned,
  setUp,
  sql,
  tearDown,
  teamspace,
  ws,
  type Name,
} from "./dateiablage-daten";
import { isStored } from "./nothing-left";
import { waitFor } from "./stack";

// Cleaning up files over HTTP, with real contents, pages and the worker, against the running stack. What
// keeps a file is in dateien-aufraeumen.test.ts.
beforeAll(setUp);
afterAll(tearDown);

type Uses = {
  state: string | null;
  reasons: string[];
  items: { kind: string; id: string }[];
};
type Listed = {
  id: string;
  size: number;
  oldVersions: number;
  opens: number;
  lastOpenedOn: string | null;
  uses: Uses;
};
type Answer = {
  data: Listed[];
  nextCursor: string | null;
  opensSince: string;
  total?: { files: number; size: number };
};
type Deleted = {
  deleted: { id: string }[];
  kept: { id: string; reason: string; uses?: Uses }[];
};
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const place = `projects/${project}/file-cleanup`;
const cleanup = (query: string, who: Name = "manager", path = place) =>
  call("GET", `${path}?${query}`, who);
const entry = async (id: string, list = "unused") =>
  (await ok<Answer>(cleanup(`list=${list}&limit=100`))).data.find(
    (it) => it.id === id,
  );
const remove = (
  files: { id: string; usesState?: string | null }[],
  who: Name = "manager",
  headers?: Record<string, string>,
) => call("POST", "files/cleanup/delete", who, { files }, headers);
const upload = async (path: string, headers?: Record<string, string>) => {
  const made = await ok<{ id: string; version: number }>(
    call(
      "POST",
      path,
      "manager",
      new Blob([PNG]).stream() as ReadableStream<Uint8Array>,
      headers,
    ),
    201,
  );
  await scanned(made.id);
  return made;
};
const picture = () => upload(`projects/${project}/files?name=bild.png`);

describe("the lists", () => {
  it("come in parts with their sum, for whoever manages the place", async () => {
    const all = [file("a"), file("b"), file("c", { versions: 3 })];
    const first = await ok<Answer>(cleanup("list=unused&limit=2"));
    expect(first.data).toHaveLength(2);
    expect(first.data[0]!.id).toBe(all[2]);
    expect(first.data[0]).toMatchObject({
      size: 15,
      oldVersions: 2,
      placeKind: "project",
      placeId: project,
      uses: { state: null, reasons: [], items: [] },
    });
    expect(first.total).toEqual({ files: 3, size: 25 });
    expect(first.opensSince).toMatch(/^\d{4}-\d\d-\d\d$/);
    const second = await ok<Answer>(
      cleanup(`list=unused&limit=2&cursor=${first.nextCursor}`),
    );
    expect(second).toMatchObject({ nextCursor: null });
    expect(second.total).toBeUndefined();
    expect([...first.data, ...second.data].map(({ id }) => id).sort()).toEqual(
      all.sort(),
    );
    expect(JSON.stringify([first, second])).not.toContain("storage");

    await refused(cleanup("limit=2"), 400);
    await refused(cleanup("list=all"), 400);
    await refused(cleanup("list=unused", "editor"), 403);
    await refused(cleanup("list=unused", "outsider"), 404);
    await refused(cleanup("list=unused", "stranger"), 404);
    const elsewhere = `teamspaces/${teamspace}/file-cleanup`;
    await ok(cleanup("list=unused", "manager", elsewhere));
    await refused(cleanup("list=unused", "reader", elsewhere), 403);
    const everywhere = `workspaces/${ws.own}/file-cleanup`;
    await refused(cleanup("list=unused", "manager", everywhere), 403);
    await refused(cleanup("list=unused", "outsider", everywhere), 404);
    for (const path of ["bases", "personal-areas"]) {
      await refused(
        cleanup(
          "list=unused",
          "manager",
          `${path}/${randomUUID()}/file-cleanup`,
        ),
        404,
      );
    }
  });
});

describe("a deletion", () => {
  it("happens once per key and tells what stays", async () => {
    const [free, unknown] = [file("weg"), randomUUID()];
    const headers = { "Idempotency-Key": randomUUID() };
    const files = [{ id: free }, { id: unknown }];
    const first = await ok<Deleted>(remove(files, "manager", headers));
    expect(first).toMatchObject({
      deleted: [{ id: free }],
      kept: [{ id: unknown, reason: "not_found" }],
    });
    expect(await ok(remove(files, "manager", headers))).toEqual(first);
    await refused(remove([]), 400);
    await ok(call("POST", "files/restore", "manager", { files: [free] }));
    expect(await entry(free)).toBeDefined();
  });

  it("leaves an image that only an earlier version of a page shows, which then comes back with it", async () => {
    const image = await picture();
    const page = await ok<{ id: string }>(
      call("POST", `projects/${project}/pages`, "manager", {
        title: "Mit Bild",
        content: `Vorher\n\n::image[Bild]{file="${image.id}"}`,
      }),
      201,
    );
    // At once, whatever the worker has done by then.
    const kept = async () =>
      (await ok<Deleted>(remove([{ id: image.id }]))).kept[0];
    expect(await kept()).toMatchObject({
      reason: "used",
      uses: { reasons: expect.arrayContaining(["content"]) },
    });
    const saved = await ok<{ number: number }>(
      call("POST", `pages/${page.id}/versions`, "manager", { name: "Bild" }),
      201,
    );
    const without = (allowed?: object[]) =>
      call(
        "PUT",
        `pages/${page.id}/content`,
        "manager",
        { content: "Nachher", allow_loss: allowed },
        { "If-Match": '"1"' },
      );
    // The content only loses the image when that is said.
    const { error } = await ok<{ error: { losses: object[] } }>(without(), 409);
    await ok(without(error.losses));
    const settled = await waitFor(
      kept,
      (it) => it?.uses?.reasons.join() === "earlier_version",
      60_000,
      500,
    );
    expect(settled).toMatchObject({
      reason: "used",
      uses: {
        reasons: ["earlier_version"],
        items: [{ kind: "page", id: page.id, reason: "earlier_version" }],
      },
    });
    expect(await entry(image.id)).toBeUndefined();

    await ok(
      call(
        "POST",
        `pages/${page.id}/versions/${saved.number}/restore`,
        "manager",
        {},
        { "If-Match": '"2"' },
      ),
    );
    const content = await call("GET", `pages/${page.id}/content`, "manager");
    expect(await content.text()).toContain(image.id);
    const shown = await call("GET", `files/${image.id}/content`, "manager");
    expect(shown.status).toBe(200);
    expect(Buffer.from(await shown.arrayBuffer()).equals(PNG)).toBe(true);
  });
});

describe("earlier versions", () => {
  it("free their space, and the current one stays", async () => {
    const { id } = await picture();
    await upload(`files/${id}/versions`, { "If-Match": '"1"' });
    const keys = sql(
      `SELECT string_agg(storage_key, ',' ORDER BY number) FROM app.file_version WHERE file_id = '${id}'`,
    ).split(",");
    expect(keys.map(isStored)).toEqual([true, true]);
    expect(await entry(id, "old_versions")).toMatchObject({
      size: 2 * PNG.length,
      oldVersions: 1,
      oldSize: PNG.length,
    });
    const files = [{ id, version: 2 }];
    const path = "files/cleanup/delete-versions";
    for (const [who, reason] of [
      ["editor", "forbidden"],
      ["outsider", "not_found"],
    ] as const) {
      expect(await ok(call("POST", path, who, { files }))).toEqual({
        deleted: [],
        kept: [{ id, reason }],
      });
    }
    expect(await ok(call("POST", path, "manager", { files }))).toEqual({
      deleted: [{ id, versions: 1, size: PNG.length }],
      kept: [],
    });
    sql("INSERT INTO app.job (type) VALUES ('files.cleanup')");
    const left = await waitFor(
      async () => keys.map(isStored),
      ([old]) => !old,
      60_000,
      500,
    );
    expect(left).toEqual([false, true]);
    expect(
      sql(
        `SELECT count(*) FROM app.file_removal WHERE storage_key IN ('${keys.join("','")}')`,
      ),
    ).toBe("0");
    expect((await call("GET", `files/${id}/content`, "viewer")).status).toBe(
      200,
    );
  });
});

describe("opening a file", () => {
  it("counts whole contents, and is told only when the day is over", async () => {
    const { id } = await picture();
    const load = async (query = "", headers = {}) => {
      const response = await call(
        "GET",
        `files/${id}/content${query}`,
        "viewer",
        undefined,
        headers,
      );
      await response.arrayBuffer();
      return response.status;
    };
    const today = () => sql("SELECT (now() AT TIME ZONE 'UTC')::date");
    const begun = today();
    expect(await load()).toBe(200);
    expect(await load("?disposition=inline", { Range: "bytes=0-1" })).toBe(206);
    expect(await load("?disposition=inline", { Range: "bytes=0-" })).toBe(206);
    expect(await load("?disposition=inline", { Range: "bytes=9-" })).toBe(206);
    expect(await load("?disposition=inline&purpose=thumbnail")).toBe(200);
    const counted = await waitFor(
      async () =>
        sql(`SELECT day_opens FROM app.file_open WHERE file_id = '${id}'`),
      (opens) => opens !== "",
      90_000,
      1_000,
    );
    // The process writes once a minute, which may fall between two of them.
    expect(["1", "2"]).toContain(counted);
    // Told as it was written, unless the day in UTC has changed since: then as if it was all opened on the new one.
    let day: string;
    let told: Listed | undefined;
    do {
      day = today();
      if (day !== begun) {
        sql(
          `UPDATE app.file_open SET day = '${day}', opens = 0, last_day = NULL WHERE file_id = '${id}'`,
        );
      }
      told = await entry(id);
    } while (today() !== day);
    expect(told).toMatchObject({ opens: 0, lastOpenedOn: null });
    day = sql(
      `UPDATE app.file_open SET day = day - 1, day_opens = 2 WHERE file_id = '${id}' RETURNING day`,
    ).split("\n")[0]!;
    expect(await entry(id)).toMatchObject({ opens: 2, lastOpenedOn: day });
  });
});
