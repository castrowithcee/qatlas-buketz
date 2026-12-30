import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeBaseApp,
  createBaseApp,
  deleteBaseApp,
  getAppPublicationState,
  getBaseApp,
  getBaseAppDraft,
  openBaseApp,
  previewAppPublication,
  publishBaseApp,
  readAppSignIn,
  saveBaseAppDraft,
} from "@/lib/apps";
import type { AppSignInPage } from "@/lib/apps/format";
import { createBase } from "@/lib/bases";
import { got } from "./bases-papierkorb-daten";
import {
  acting,
  actor,
  admin,
  ids,
  ok,
  role,
  setUp,
  sql,
  tearDown,
  tokens,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, filesScanned } from "./stack";

// How the sign-in of an app looks: set in the draft, seen by strangers once it is published, and by nobody while it is
// switched off. The owner of the workspace manages the base, the admin edits it.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const owner = actor("owner");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
/** Another picture: whatever follows the end of a PNG is not looked at. */
const OTHER_PNG = Buffer.concat([PNG, Buffer.from("other")]);
const HEADING = `Willkommen ${run}`;
const TEXT = `Bestellungen ${run}`;
const NOTE = `Schreib an ${run}`;
const words = [HEADING, TEXT, NOTE];
const page = (
  background: AppSignInPage["background"],
  more: Partial<AppSignInPage> = {},
): AppSignInPage => ({
  ...{ layout: "left", background, showsSymbol: true },
  ...{ heading: HEADING, text: TEXT, note: NOTE },
  ...more,
});
let base: string;
let count = 0;

async function newApp(signIn?: AppSignInPage, isPublished = true) {
  const { id } = got(
    await createBaseApp(owner, base, {
      name: `Portal ${run}`,
      document: { version: 1, pages: [], ...(signIn && { signIn }) },
    }),
    "created",
  ).app;
  const address = `anmeldeseite-${run}-${(count += 1)}`;
  got(await changeBaseApp(owner, base, id, { version: 1, address }), "changed");
  if (isPublished) await publish(id);
  return { id, address };
}
const draftOf = async (id: string) =>
  got(await getBaseAppDraft(owner, base, id), "ok").draft;
const save = async (id: string, signIn: unknown) =>
  saveBaseAppDraft(owner, base, id, {
    version: (await draftOf(id)).version,
    document: { version: 1, pages: [], signIn },
  });
const publish = async (id: string) =>
  got(
    await publishBaseApp(owner, base, id, {
      version: (await draftOf(id)).version,
    }),
    "published",
  );
/** Not as JSON, which is what the calls of the other tests are. */
async function send(
  by: Name,
  path: string,
  content: Buffer,
  headers: Record<string, string> = {},
) {
  const answer = await ok(
    fetch(new URL(`/api/v1${path}`, baseUrl), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens[by].token}`,
        "Idempotency-Key": randomUUID(),
        ...headers,
      },
      body: new Uint8Array(content),
    }),
    201,
  );
  await filesScanned(ws.own);
  return answer;
}
async function upload(
  content: Buffer = PNG,
  { name = "bild.png", at = base, by = "admin" as Name } = {},
) {
  const path = `/bases/${at}/files?name=${name}`;
  return (await send(by, path, content)).id;
}
const visit = (path: string) =>
  fetch(new URL(path, baseUrl), {
    redirect: "manual",
    headers: {
      "X-Forwarded-For": `10.${randomInt(100, 200)}.${randomInt(256)}.${randomInt(1, 255)}`,
    },
  });
const html = async (address: string) => (await visit(`/a/${address}`)).text();
const picture = async (address: string) => {
  const answer = await visit(`/a/${address}/anmeldebild`);
  return answer.status === 200
    ? Buffer.from(await answer.arrayBuffer()).toString("base64")
    : answer.status;
};

beforeAll(async () => {
  setUp();
  base = got(
    await createBase(owner, ws.own, { name: `Geheimbase ${run}` }),
    "created",
  ).base.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_editor")});`);
}, 120_000);
afterAll(tearDown);

describe("the sign-in of an app", () => {
  it("changes for strangers with the publication and not before", async () => {
    const app = await newApp();
    expect(await readAppSignIn(app.address)).toMatchObject({ page: null });
    got(await save(app.id, page({ kind: "scene", name: "vineyard" })), "saved");
    for (const word of words) {
      expect(await html(app.address)).not.toContain(word);
    }
    const { preview } = got(
      await previewAppPublication(owner, ws.own, app.id, 2),
      "ok",
    );
    expect(preview).toMatchObject({ signInChanges: true, visible: [] });
    await publish(app.id);
    expect(await readAppSignIn(app.address)).toMatchObject({
      page: page({ kind: "scene", name: "vineyard" }),
    });
    const shown = await html(app.address);
    for (const word of [...words, "Anmeldung über Qatlas One"]) {
      expect(shown).toContain(word);
    }
    // Whoever only sees the base does not get it with the app, and hears nothing of a change.
    const opened = await openBaseApp(actor("admin"), base, app.id);
    expect(opened!.app).toEqual({ version: 1, pages: [] });
    expect(await getAppPublicationState(owner, ws.own, app.id)).toBe(
      "unchanged",
    );
  });

  it("takes no longer heading, no markup of its own and nothing unknown", async () => {
    const app = await newApp();
    const color = { kind: "color" } as const;
    const long = "Ü".repeat(120);
    got(await save(app.id, page(color, { heading: long })), "saved");
    for (const wrong of [
      page(color, { heading: `${long}x` }),
      page(color, { text: "x".repeat(501) }),
      { ...page(color), html: "<b>x</b>" },
      { ...page(color), background: { kind: "url", url: "https://evil.test" } },
      { ...page(color), background: { kind: "scene", name: "beach" } },
    ]) {
      expect(await save(app.id, wrong)).toMatchObject({
        status: "invalid_document",
      });
    }
    got(
      await save(app.id, page(color, { text: "<script>alert(1)</script>" })),
      "saved",
    );
    await publish(app.id);
    expect(await html(app.address)).not.toContain("<script>alert(1)");
  });

  it("shows the picture that was published, until it is gone from the files", async () => {
    const fileId = await upload();
    const app = await newApp(page({ kind: "file", fileId }));
    const kind = async () =>
      (await readAppSignIn(app.address))!.page!.background.kind;
    expect(await picture(app.address)).toBe(PNG.toString("base64"));
    // Strangers learn neither which file it is nor where it lies.
    for (const hidden of [fileId, base, "bild.png"]) {
      expect(await html(app.address)).not.toContain(hidden);
      expect(JSON.stringify(await readAppSignIn(app.address))).not.toContain(
        hidden,
      );
    }

    // Whoever only edits the base replaces the file, which strangers see after the next publication.
    await send("admin", `/files/${fileId}/versions`, OTHER_PNG, {
      "If-Match": "1",
    });
    expect(await picture(app.address)).toBe(PNG.toString("base64"));
    expect(await getAppPublicationState(owner, ws.own, app.id)).toBe("changed");
    // Nor does tidying up take the version away that strangers still see.
    const tidyUp = () =>
      acting(
        "owner",
        `SELECT 'listed ' || count(*) FROM app.list_dispensable_files(NULL, '${base}', 'old_versions', 1, NULL, NULL, 100) l WHERE l.id = '${fileId}';
SELECT 'gone ' || versions FROM app.delete_old_file_versions('${fileId}', 99);`,
      );
    expect(tidyUp()).toContain("listed 0\ngone 0");
    await publish(app.id);
    expect(tidyUp()).toContain("listed 1\ngone 1");
    expect(await picture(app.address)).toBe(OTHER_PNG.toString("base64"));

    const deleted = `UPDATE app.file SET deleted_at =`;
    admin(`${deleted} now() WHERE id = '${fileId}';`);
    expect(await kind()).toBe("color");
    expect(await picture(app.address)).toBe(404);
    expect(await html(app.address)).toContain(HEADING);
    expect((await draftOf(app.id)).gaps).toEqual([
      {
        ...{ pageId: null, blockId: null, part: "picture" },
        ...{ id: fileId, reason: "missing" },
      },
    ]);
    // The rest can still be changed.
    got(
      await save(app.id, page({ kind: "file", fileId }, { layout: "right" })),
      "saved",
    );
    admin(`${deleted} NULL WHERE id = '${fileId}';`);
    expect(await kind()).toBe("file");
  });

  it("takes only pictures out of its own base", async () => {
    const app = await newApp();
    const other = got(
      await createBase(owner, ws.own, { name: `Andere ${run}` }),
      "created",
    ).base.id;
    const refused = [
      await upload(PNG, { at: other, by: "owner" }),
      await upload(Buffer.from("Text"), { name: "text.png" }),
      await upload(Buffer.concat([PNG, Buffer.alloc(1_000_000)])),
    ];
    for (const fileId of refused) {
      expect(await save(app.id, page({ kind: "file", fileId }))).toMatchObject({
        status: "invalid_bindings",
        gaps: [{ part: "picture", id: fileId }],
      });
    }
  });

  it("tells nothing of picture and texts while it is switched off", async () => {
    const fileId = await upload();
    const signIn = page({ kind: "file", fileId });
    const [silent, draft, gone] = [
      await newApp(signIn),
      await newApp(signIn, false),
      await newApp(signIn),
    ];
    const versionOf = async (id: string) =>
      (await getBaseApp(owner, base, id))!.management!.version;
    got(
      await changeBaseApp(owner, base, silent.id, {
        version: await versionOf(silent.id),
        showsAtSignIn: false,
      }),
      "changed",
    );
    got(
      await deleteBaseApp(owner, base, gone.id, await versionOf(gone.id)),
      "deleted",
    );
    const plain = async (address: string) =>
      (await html(address))
        .replace(/<script\b[^>]*>[^]*?<\/script>/g, "")
        .replace(/ nonce="[^"]*"/g, "")
        .replaceAll(address, "ADRESSE");
    const nothing = await plain(`gibt-es-nicht-${run}`);
    for (const { id, address } of [silent, draft, gone]) {
      for (const asked of [id, address]) {
        expect(await readAppSignIn(asked)).toBeNull();
        const answer = await visit(`/a/${asked}`);
        const body = await answer.text();
        for (const word of words) expect(body).not.toContain(word);
        expect(await plain(asked)).toBe(nothing);
        expect(await picture(asked)).toBe(404);
      }
    }
    // Nor does the database tell anybody who has no part in the app more than strangers get.
    for (const n of ["member", "friend", "guest", "outsider"] as const) {
      expect(
        acting(
          n,
          `SELECT 'told ' || count(*) FROM app.app_sign_in('${silent.address}');
SELECT 'pictures ' || count(*) FROM app.app_sign_in_picture('${silent.address}');
SELECT 'inner ' || count(*) FROM app.sign_in_picture('${silent.id}');`,
        ),
        n,
      ).toMatch(
        /told 0\npictures 0\n[^]*permission denied for function sign_in_picture/,
      );
    }
    expect(
      sql(`SELECT count(*) FROM app.app_sign_in_picture('${silent.address}')`),
    ).toBe("0");
  });
});
