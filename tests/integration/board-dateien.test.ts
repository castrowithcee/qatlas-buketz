import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileContentPath } from "@/lib/auth/routes";
import {
  admin,
  call,
  ids,
  newPage,
  ok,
  role,
  setUp,
  sql,
  status,
  tearDown,
  team,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, filesScanned, waitFor } from "./stack";

// The files that boards show: where a file is used, what goes along when a board or a page changes its
// place, copies for a duplicate and the images of an imported file. Most of it happens before the
// worker has followed the content.

type Usage = { kind: string; id: string; title: string; placeId: string };
type Files = {
  taken: number;
  left: { id: string; name: string }[];
  leftHidden: number;
};
type Moved = Doc & { files: Files & { copied: number } };
type Element = { type: string; customData?: { file?: string } | null };

const project = `/projects/${team.project}`;
const teamspace = `/teamspaces/${team.teamspace}`;
const inTeamspace = { teamspaceId: team.teamspace };
let area = ""; // of the member

const upload = async (name: string, place = project) => {
  const { id } = await ok(
    call("member", "POST", `${place}/files?name=${name}`, name),
    201,
  );
  await filesScanned(ws.own);
  return id;
};
/** A board with images of the files and links to others. */
async function board(
  name: string,
  { images = [] as string[], linked = [] as string[], place = project } = {},
): Promise<Doc> {
  const made = await ok(
    call("member", "POST", `${place}/boards`, { name }),
    201,
  );
  if (images.length + linked.length > 0) {
    await ok(
      call("member", "POST", `/boards/${made.id}/elements`, {
        add: [
          ...images.map((file) => ({ type: "image", file })),
          ...linked.map((id) => ({
            type: "rectangle",
            link: new URL(baseUrl).origin + fileContentPath(id),
          })),
        ],
      }),
    );
  }
  return ok(call("member", "GET", `/boards/${made.id}`));
}
const page = (title: string, ...files: string[]) =>
  ok(
    call(
      "member",
      "POST",
      `${project}/pages`,
      newPage(title, files.map((id) => `::file[x]{file="${id}"}`).join("\n\n")),
    ),
    201,
  );
/** Keeps the worker from following the content. */
const unfollowed = (...objects: Doc[]) =>
  sql(
    `UPDATE app.job SET run_at = now() + interval '1 hour', created_at = now()
      WHERE status = 'queued' AND type IN ('board_content', 'page_content') AND key IN (${objects.map(({ id }) => `'${id}'`).join(",")})`,
  );
async function followed(...boards: Doc[]) {
  const list = boards.map(({ id }) => `'${id}'`).join(",");
  sql(
    `UPDATE app.job SET run_at = 'epoch' WHERE status = 'queued' AND type = 'board_content' AND key IN (${list})`,
  );
  const open = await waitFor(
    async () =>
      sql(`SELECT count(*) FROM app.board_head h WHERE h.board_id IN (${list})
        AND NOT EXISTS (SELECT 1 FROM app.board_content c WHERE c.board_id = h.board_id AND c.revision >= h.revision)`),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(open).toBe("0");
}
const versionsOf = ({ id }: Doc) =>
  Number(
    sql(`SELECT count(*) FROM app.board_version WHERE board_id = '${id}'`),
  );
const placeOf = (file: string) =>
  sql(`SELECT place_id FROM app.file WHERE id = '${file}'`);
const imagesOf = async (it: { id: string }, who: Name = "member") =>
  (
    await ok<{ elements: Element[] }>(
      call(who, "GET", `/boards/${it.id}/content`),
    )
  ).elements
    .filter(({ type }) => type === "image")
    .map(({ customData }) => customData!.file!);
const preview = async (
  it: Doc,
  what: "place" | "restore" = "place",
  target: Record<string, string> = inTeamspace,
) =>
  (
    await ok<{
      files: Files & { copyable: number; isTooMuchToCopy: boolean };
    }>(
      call(
        "member",
        "GET",
        `/boards/${it.id}/${what}/preview?${new URLSearchParams(target)}`,
      ),
    )
  ).files;
const move = (it: Doc, more: object = {}) =>
  ok<Moved>(
    call("member", "PUT", `/boards/${it.id}/place`, {
      version: it.version,
      ...inTeamspace,
      ...more,
    }),
  );
const remove = (it: Doc) =>
  ok(
    call("member", "DELETE", `/boards/${it.id}`, undefined, {
      "If-Match": `"${it.version}"`,
    }),
  );
const restore = (it: Doc, more: object = {}) =>
  ok<Moved>(
    call("member", "POST", `/boards/${it.id}/restore`, {
      version: it.version,
      ...more,
    }),
  );
const usages = (file: string, who: Name = "member", query = "") =>
  ok<{ data: Usage[]; nextCursor: string | null; hidden?: number }>(
    call(who, "GET", `/files/${file}/usages?limit=100${query}`),
  );

beforeAll(async () => {
  setUp();
  ({ id: area } = await ok(
    call("member", "PUT", `/workspaces/${ws.own}/personal-area`),
  ));
  admin(`DELETE FROM app.place_member WHERE place_id = '${team.teamspace}' AND user_id = '${ids.colleague}';
DELETE FROM app.place_member WHERE place_id = '${team.project}' AND user_id = '${ids.admin}';
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${team.teamspace}', '${ws.own}', 'teamspace', '${ids.friend}', ${role("project_viewer")});`);
});
afterAll(tearDown);

describe("where a file is used", () => {
  it("names the boards that show it or link to it, as far as they are seen", async () => {
    const file = await upload("genutzt.txt");
    const shows = await board("Zeigt es", { images: [file, file] });
    const leads = await board("Verlinkt es", {
      linked: [file],
      place: teamspace,
    });
    const mine = await board("Privat", {
      linked: [file],
      place: `/personal-areas/${area}`,
    });
    await followed(shows, leads, mine);
    const all = await usages(file);
    expect(all.data.map(({ id }) => id).sort()).toEqual(
      [shows.id, leads.id, mine.id].sort(),
    );
    expect(all.hidden).toBe(0);
    expect(all.data).toContainEqual(
      expect.objectContaining({
        kind: "board",
        id: shows.id,
        title: "Zeigt es",
        placeId: team.project,
      }),
    );
    const listed: string[] = [];
    let cursor: string | null = null;
    do {
      const part: Awaited<ReturnType<typeof usages>> = await ok(
        call(
          "member",
          "GET",
          `/files/${file}/usages?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        ),
      );
      listed.push(...part.data.map(({ id }) => id));
      cursor = part.nextCursor;
    } while (cursor);
    expect(listed).toEqual(all.data.map(({ id }) => id));

    // The colleague is not in the teamspace, and of the area nobody learns.
    expect(await usages(file, "colleague")).toMatchObject({
      data: [{ id: shows.id }],
      hidden: 1,
    });
    for (const who of ["friend", "guest", "outsider", "instance"] as const) {
      expect(await status(call(who, "GET", `/files/${file}/usages`)), who).toBe(
        404,
      );
    }
    const deleted = await remove(shows);
    expect(await usages(file, "colleague")).toMatchObject({ data: [] });
    await restore(deleted);
    expect(await usages(file, "colleague")).toMatchObject({
      data: [{ id: shows.id }],
    });
  });
});

describe("moving a board", () => {
  it("takes along the files that only it shows", async () => {
    const own = await upload("eigen.txt");
    const linked = await upload("verlinkt.txt");
    const shown = await board("Zieht um", {
      images: [own, own],
      linked: [linked],
    });
    unfollowed(shown);
    expect(await preview(shown)).toMatchObject({
      taken: 1,
      left: [],
      leftHidden: 0,
    });
    expect(placeOf(own)).toBe(team.project);
    expect(await status(call("friend", "GET", `/files/${own}`))).toBe(404);

    const moved = await move(shown);
    expect(moved).toMatchObject({
      ...inTeamspace,
      files: { taken: 1, left: [], leftHidden: 0, copied: 0 },
    });
    expect(placeOf(own)).toBe(team.teamspace);
    // A link shows nothing, so its file stays with those who have it.
    expect(placeOf(linked)).toBe(team.project);
    expect(await status(call("friend", "GET", `/files/${own}`))).toBe(200);
    expect(await status(call("colleague", "GET", `/files/${own}`))).toBe(404);
    expect(await imagesOf(moved, "friend")).toEqual([own, own]);

    // To where it is already nothing goes along.
    expect((await move(moved)).files).toMatchObject({ taken: 0, left: [] });
  });

  it("leaves what a page, a task or another board uses, whatever the worker knows", async () => {
    const files = {
      page: await upload("a-seite.txt"),
      task: await upload("b-aufgabe.txt"),
      image: await upload("c-bild.txt"),
      link: await upload("d-link.txt"),
      trash: await upload("e-papierkorb.txt"),
    };
    const own = await upload("f-eigen.txt");
    const shown = await board("Teilt", {
      images: [...Object.values(files), own],
    });
    const naming = await page("Zeigt a", files.page);
    const work = await ok(
      call("member", "POST", `${project}/tasks`, { title: "Hat b" }),
      201,
    );
    await ok(
      call("member", "POST", `/tasks/${work.id}/attachments`, {
        file: files.task,
      }),
      201,
    );
    const other = await board("Zeigt c", { images: [files.image] });
    const leads = await board("Verlinkt d", { linked: [files.link] });
    const gone = await board("Zeigt e", { images: [files.trash] });
    await remove(gone);
    unfollowed(shown, naming, other, leads, gone);

    const expected = {
      taken: 1,
      left: [
        [files.page, "a-seite.txt"],
        [files.task, "b-aufgabe.txt"],
        [files.image, "c-bild.txt"],
        [files.link, "d-link.txt"],
        [files.trash, "e-papierkorb.txt"],
      ].map(([id, name]) => ({ id, name })),
      leftHidden: 0,
    };
    const before = await preview(shown);
    expect(before).toMatchObject({ ...expected, copyable: 5 });
    for (const { id } of [naming, work, other, leads, gone]) {
      expect(JSON.stringify(before)).not.toContain(id);
    }
    expect((await move(shown)).files).toMatchObject(expected);
    expect(placeOf(own)).toBe(team.teamspace);
    for (const id of Object.values(files)) {
      expect(placeOf(id)).toBe(team.project);
    }
  });

  it("copies on request what stays, and shows the copies", async () => {
    const own = await upload("eigen.txt");
    const shared = await upload("geteilt.txt");
    const shown = await board("Bekommt Kopien", {
      images: [shared, own, shared],
    });
    const other = await board("Behält es", { images: [shared] });
    unfollowed(shown, other);
    const before = versionsOf(shown);
    const moved = await move(shown, { copyLeft: true });
    expect(moved.files).toMatchObject({
      taken: 1,
      left: [{ id: shared }],
      copied: 1,
    });
    const [copy, second, third] = await imagesOf(moved, "friend");
    expect([second, third]).toEqual([own, copy]);
    expect(copy).not.toBe(shared);
    expect([placeOf(copy!), placeOf(shared)]).toEqual([
      team.teamspace,
      team.project,
    ]);
    expect(
      await (await call("friend", "GET", `/files/${copy}/content`)).text(),
    ).toBe("geteilt.txt");
    expect(await imagesOf(other)).toEqual([shared]);
    // Like every change of an agent it left a version.
    expect(versionsOf(shown)).toBeGreaterThan(before);
  });

  it("changes nothing when the version is not the current one", async () => {
    const own = await upload("bleibt.txt");
    const shown = await board("Bleibt", { images: [own] });
    expect(
      await status(
        call("member", "PUT", `/boards/${shown.id}/place`, {
          version: shown.version + 1,
          copyLeft: true,
          ...inTeamspace,
        }),
      ),
    ).toBe(409);
    for (const who of [
      "colleague",
      "friend",
      "guest",
      "outsider",
      "instance",
    ] as const) {
      const query = new URLSearchParams(inTeamspace);
      expect(
        await status(
          call(who, "GET", `/boards/${shown.id}/place/preview?${query}`),
        ),
        who,
      ).toBe(404);
    }
    expect(placeOf(own)).toBe(team.project);
  });
});

describe("moving a page", () => {
  it("leaves the files that a board shows or links to", async () => {
    const [shown, linked, own] = [
      await upload("a-brett.txt"),
      await upload("b-link.txt"),
      await upload("c-seite.txt"),
    ];
    const using = await board("Zeigt a, verlinkt b", {
      images: [shown],
      linked: [linked],
    });
    const root = await page("Zieht um", shown, linked, own);
    unfollowed(using, root);
    const moved = await ok<Moved>(
      call("member", "PUT", `/pages/${root.id}/place`, {
        version: root.version,
        ...inTeamspace,
      }),
    );
    expect(moved.files).toMatchObject({
      taken: 1,
      left: [{ id: shown }, { id: linked }],
      leftHidden: 0,
    });
    expect(placeOf(own)).toBe(team.teamspace);
  });
});

describe("the trash", () => {
  it("brings a board back to another place with its files or copies of them", async () => {
    const own = await upload("eigen.txt");
    const shared = await upload("geteilt.txt");
    const shown = await board("Kommt zurück", { images: [own, shared] });
    await page("Zeigt es auch", shared);
    const deleted = await remove(shown);
    unfollowed(shown);
    expect(await preview(deleted, "restore")).toMatchObject({
      taken: 1,
      left: [{ id: shared }],
      copyable: 1,
    });
    const back = await restore(deleted, { ...inTeamspace, copyLeft: true });
    expect(back).toMatchObject({
      ...inTeamspace,
      files: { taken: 1, left: [{ id: shared }], copied: 1 },
    });
    const [first, copy] = await imagesOf(back, "friend");
    expect(first).toBe(own);
    expect(copy).not.toBe(shared);
    expect([own, copy, shared].map((id) => placeOf(id!))).toEqual([
      team.teamspace,
      team.teamspace,
      team.project,
    ]);

    // Back to where it was nothing changes its place.
    const again = await restore(await remove(back));
    expect(again.files).toEqual({
      taken: 0,
      left: [],
      leftHidden: 0,
      copied: 0,
    });
    expect(placeOf(own)).toBe(team.teamspace);
  });
});

describe("duplicating a board", () => {
  const duplicate = (it: Doc, body: object, who: Name = "member") =>
    call(who, "POST", `/boards/${it.id}/duplicate`, body);
  const boardsOf = (place: string) =>
    sql(`SELECT count(*) FROM app.board WHERE place_id = '${place}'`);

  it("copies what it shows to another place, once each", async () => {
    const shared = await upload("vorlage.txt");
    const linked = await upload("verlinkt.txt");
    const shown = await board("Vorlage", {
      images: [shared, shared],
      linked: [linked],
    });
    const copy = await ok(duplicate(shown, inTeamspace), 201);
    const [first, again] = await imagesOf(copy, "friend");
    expect(first).toBe(again);
    expect(first).not.toBe(shared);
    expect([placeOf(first!), placeOf(shared)]).toEqual([
      team.teamspace,
      team.project,
    ]);
    expect(
      await (await call("friend", "GET", `/files/${first}/content`)).text(),
    ).toBe("vorlage.txt");
    expect(await imagesOf(shown)).toEqual([shared, shared]);

    // Within its own place it shows the same files.
    const beside = await ok(duplicate(shown, { name: "Daneben" }), 201);
    expect(await imagesOf(beside)).toEqual([shared, shared]);
  });

  it("copies nothing for who may not", async () => {
    const shown = await board("Nicht für alle", {
      images: [await upload("nicht.txt")],
    });
    const before = [boardsOf(team.teamspace), filesIn(team.teamspace)];
    for (const [who, code] of [
      // Reads only the teamspace, is in no place, is in another workspace, is in none.
      ["friend", 404],
      ["guest", 404],
      ["outsider", 404],
      ["instance", 404],
      // Edits here and does not see the teamspace.
      ["colleague", 404],
    ] as const) {
      expect(await status(duplicate(shown, inTeamspace, who)), who).toBe(code);
    }
    const inSpace = await board("Im Teamspace", {
      images: [await upload("dort.txt", teamspace)],
      place: teamspace,
    });
    const now = [boardsOf(team.teamspace), filesIn(team.teamspace)];
    expect(await status(duplicate(inSpace, {}, "friend"))).toBe(403);
    expect(now.map(Number)).toEqual(before.map((count) => Number(count) + 1));
    expect([boardsOf(team.teamspace), filesIn(team.teamspace)]).toEqual(now);
    expect(leftOver()).toBe("0");
  });
});

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const filesIn = (place: string) =>
  sql(`SELECT count(*) FROM app.file WHERE place_id = '${place}'`);
/** Contents that wait in the storage to become files. */
const leftOver = () =>
  sql(`SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws.own}'`);

describe("a file with images", () => {
  const embedded = (content: Buffer, type = "image/png") => ({
    mimeType: type,
    dataURL: `data:${type};base64,${content.toString("base64")}`,
  });
  const withImages = (files: Record<string, object>) => ({
    type: "excalidraw",
    version: 2,
    elements: Object.keys(files).map((fileId) => ({
      id: `of-${fileId}`,
      type: "image",
      fileId,
    })),
    files,
  });
  const put = (
    it: Doc,
    file: object,
    { who = "member" as Name, revision = 0, key = randomUUID() } = {},
  ) =>
    call(who, "PUT", `/boards/${it.id}/content`, file, {
      "If-Match": `"${revision}"`,
      "Idempotency-Key": key,
    });
  const codeOf = async (response: Promise<Response>) => {
    const answer = await response;
    return `${answer.status} ${(await answer.json()).error.code}`;
  };

  it("puts them into the place of the board, one file for the same content", async () => {
    const it = await board("Importiert");
    const before = Number(filesIn(team.project));
    // More than Next.js hands on of a body that passes the proxy.
    const other = Buffer.concat([PNG, Buffer.alloc(9_000_000, "anders")]);
    const file = withImages({
      a: embedded(PNG),
      b: embedded(PNG),
      c: embedded(other, "image/svg+xml"),
    });
    const key = randomUUID();
    const answer = await ok(put(it, file, { key }));
    expect(answer).toMatchObject({ revision: 1 });
    // The same request again is answered and stores nothing.
    expect(await ok(put(it, file, { key }))).toEqual(answer);
    expect(Number(filesIn(team.project))).toBe(before + 2);
    await filesScanned(ws.own);

    const [a, b, c] = await imagesOf(it, "colleague");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect([placeOf(a!), placeOf(c!)]).toEqual([team.project, team.project]);
    const content = await call("colleague", "GET", `/files/${c}/content`);
    expect(content.headers.get("content-type")).toBe("image/png");
    expect(other.equals(Buffer.from(await content.arrayBuffer()))).toBe(true);
    expect(leftOver()).toBe("0");

    // As it is read, the file names them and brings nothing along.
    const read = await ok<object>(
      call("member", "GET", `/boards/${it.id}/content`),
    );
    expect(read).toMatchObject({ files: {} });
    await ok(put(it, read, { revision: 1 }));
    expect(Number(filesIn(team.project))).toBe(before + 2);
  });

  it("leaves nothing behind when it is refused", async () => {
    const it = await board("Abgelehnt");
    const before = filesIn(team.project);
    const good = withImages({ a: embedded(PNG) });
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    for (const [file, code] of [
      [
        withImages({ a: embedded(PNG), b: embedded(svg, "image/svg+xml") }),
        "422 unsupported_image",
      ],
      // The claimed type counts for nothing.
      [withImages({ a: embedded(svg) }), "422 unsupported_image"],
      [
        withImages({ a: { dataURL: "https://example.test/a.png" } }),
        "422 invalid_content",
      ],
      [
        {
          ...good,
          elements: [
            ...good.elements,
            { id: "x", type: "image", fileId: randomUUID() },
          ],
        },
        "422 unknown_file",
      ],
    ] as const) {
      expect(await codeOf(put(it, file))).toBe(code);
    }
    expect(await codeOf(put(it, good, { revision: 3 }))).toBe(
      "400 invalid_request",
    );
    // Others of the workspace, one of another and one of none.
    for (const [who, code] of [
      ["admin", "404 not_found"],
      ["friend", "404 not_found"],
      ["guest", "404 not_found"],
      ["outsider", "404 not_found"],
      ["instance", "404 not_found"],
    ] as const) {
      expect(await codeOf(put(it, good, { who })), who).toBe(code);
    }
    // Reads the teamspace, but does not edit there.
    const there = await board("Dort", { place: teamspace });
    expect(await codeOf(put(there, good, { who: "friend" }))).toBe(
      "403 forbidden",
    );
    expect(filesIn(team.project)).toBe(before);
    expect(leftOver()).toBe("0");
    expect((await ok(call("member", "GET", `/boards/${it.id}`))).revision).toBe(
      0,
    );
  });
});
