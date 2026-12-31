import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { openClient, type TestClient } from "@/collab/test-client";
import {
  COLLAB_CLOSE,
  type CollabMessage,
  type CollabPresence,
} from "@/lib/pages/collab-protocol";
import { createTypes, FRAGMENT } from "@/lib/pages/collab/state";
import { findLinkTargets } from "@/lib/links/targets";
import { listMentionable } from "@/lib/notifications";
import {
  changeShare,
  changeSharedPage,
  endShare,
  sharePageWithAccount,
  sharePageWithGroup,
  type PageShare,
} from "@/lib/shares";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  roleId,
  setUp,
  sql,
  tearDown,
  team,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, filesScanned, waitFor } from "./stack";

// Editing a page through a share: over the API with a token and in the open page over the service
// collab. Guest and friend are in no place, member and colleague edit in the teamspace of the page,
// the owner shares. The outsider belongs to another workspace.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const mark = (what: string) => `${what}${run}`;
/** What lies around the pages and must reach nobody through a share. */
const secret = {
  parent: mark("geheimmutter"),
  member: mark("geheimmitglied"),
  colleague: mark("geheimkollege"),
  link: mark("geheimlink"),
};
const VIEW = "project_viewer";
const COMMENT = "project_commenter";
const EDIT = "project_editor";
const file = {} as Record<"plan" | "hidden" | "second", string>;
const readOnly = createApiTokenValue();
const restricted = createApiTokenValue();

const sessions = {} as Record<Name, string>;
let signature: (value: string) => string;
const cookieOf = (who: Name) =>
  `qatlas-one.session_token=${encodeURIComponent(`${sessions[who]}.${signature(sessions[who])}`)}`;

type Page = { id: string; version: number };
const T = `teamspaces/${team.teamspace}`;
const create = (title: string, content = "", parentId?: string) =>
  ok<Page>(
    call("member", "POST", `/${T}/pages`, {
      ...newPage(title, content),
      parentId,
    }),
    201,
  );
async function share(
  page: string,
  who: Name,
  key = EDIT,
  subpages = false,
): Promise<PageShare> {
  const result = await sharePageWithAccount(actor("owner"), page, ids[who], {
    roleId: roleId(key),
    subpages,
  });
  if (result.status !== "shared") throw new Error(result.status);
  return result.share;
}
const versionOf = (page: string) =>
  Number(sql(`SELECT version FROM app.page WHERE id = '${page}'`));
const revisionOf = (page: string) =>
  Number(sql(`SELECT revision FROM app.page_head WHERE page_id = '${page}'`));

type Who = Name | { token: string };
const contentOf = (page: string) => `/shared-pages/${page}/content`;
async function readShared(page: string, who: Who = "guest") {
  const response = await call(who, "GET", contentOf(page));
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return { text, etag: response.headers.get("etag")! };
}
const write = (
  method: "PUT" | "POST",
  path: string,
  markdown: string,
  etag: string | number,
  who: Who = "guest",
) =>
  call(who, method, path, markdown, {
    "Content-Type": "text/markdown",
    "If-Match": typeof etag === "number" ? `"${etag}"` : etag,
  });
const append = (page: string, markdown: string, who: Who = "guest") =>
  write(
    "POST",
    `${contentOf(page)}?position=end`,
    markdown,
    revisionOf(page),
    who,
  );
/** As a member, in the place of the page. */
async function readInPlace(page: string) {
  const response = await call("member", "GET", `/pages/${page}/content`);
  expect(response.status).toBe(200);
  return {
    text: await response.text(),
    etag: response.headers.get("etag")!,
  };
}
/** Whatever gets lost with it. */
async function putInPlace(page: string, content: string) {
  const put = (more: object = {}) =>
    call("member", "PUT", `/pages/${page}/content`, {
      content,
      revision: revisionOf(page),
      ...more,
    });
  let answer = await put();
  if (answer.status === 409) {
    const { error } = (await answer.json()) as { error: { losses?: object[] } };
    answer = await put({ allow_loss: error.losses });
  }
  await ok(Promise.resolve(answer));
}

type Failure = { error: { code: string; blocks?: string[] } };
async function refused(
  answer: Promise<Response>,
  status: number,
  code: string,
): Promise<Failure["error"]> {
  const response = await answer;
  const text = await response.text();
  expect(response.status, text).toBe(status);
  for (const it of [
    ...Object.values(secret),
    team.teamspace,
    ids.member,
    ids.colleague,
  ]) {
    expect(text).not.toContain(it);
  }
  const { error } = JSON.parse(text) as Failure;
  expect(error.code).toBe(code);
  return error;
}

/** Lets the waiting jobs of the page run now. */
async function settle(page: string, type = "page_content") {
  const jobs = `key = '${page}' AND type = '${type}'`;
  sql(`UPDATE app.job SET run_at = now() WHERE ${jobs} AND status = 'queued'`);
  const left = await waitFor(
    async () =>
      sql(
        `SELECT count(*) FROM app.job WHERE ${jobs} AND status IN ('queued', 'running')`,
      ),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(left).toBe("0");
}
const shownFiles = async (page: string, who: Name = "guest") => {
  await settle(page);
  const { data } = await ok<{ data: { id: string }[] }>(
    call(who, "GET", `/shared-pages/${page}/files`),
  );
  return data.map(({ id }) => id);
};

const clients: TestClient[] = [];
function open(page: string, who: Name) {
  const client = openClient(baseUrl, page, {
    Origin: new URL(baseUrl).origin,
    Cookie: cookieOf(who),
  });
  clients.push(client);
  return client;
}
async function until(what: string, done: () => boolean, seconds = 30) {
  const met = await waitFor(async () => done(), Boolean, seconds * 1_000, 25);
  expect(met, `${what} within ${seconds} seconds`).toBe(true);
}
async function editing(page: string, who: Name) {
  const client = open(page, who);
  await until(`${who} has the page open`, client.isSaved);
  return client;
}
const fragmentOf = ({ provider }: TestClient) =>
  provider.document.getXmlFragment(FRAGMENT);
const textIn = (client: TestClient) =>
  fragmentOf(client)
    .toString()
    .replace(/<[^>]*>/g, " ");

beforeAll(async () => {
  setUp();
  const key = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  signature = (value) =>
    createHmac("sha256", key).update(value).digest("base64");
  const names = Object.keys(ids) as Name[];
  for (const n of names) sessions[n] = randomBytes(24).toString("hex");
  admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
UPDATE app.auth_user SET name = '${secret.member}' WHERE id = '${ids.member}';
UPDATE app.auth_user SET name = '${secret.colleague}' WHERE id = '${ids.colleague}';
INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only)
  VALUES ('${ids.guest}', 'liest', '${readOnly.hash}', '${readOnly.displayPrefix}', true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${ids.guest}', 'beschraenkt', '${restricted.hash}', '${restricted.displayPrefix}', '{}', ARRAY['${team.teamspace}']::uuid[]);`);
  for (const name of ["plan", "hidden", "second"] as const) {
    file[name] = (
      await ok(
        call("member", "POST", `/${T}/files?name=${name}.txt`, name),
        201,
      )
    ).id;
  }
  await filesScanned(ws.own);
}, 180_000);
beforeEach(() => {
  const keys = Object.values(ids).map((id) => `key LIKE '%${id}%'`);
  sql(`DELETE FROM app.rate_limit_counter WHERE ${keys.join(" OR ")}`);
});
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
});
afterAll(tearDown);

describe("changing a page over the API", () => {
  it("gives it another title and tells nothing of its history", async () => {
    const page = await create("Angebot");
    await share(page.id, "guest");
    type Shared = { title: string; version: number; canEdit: boolean };
    const path = `/shared-pages/${page.id}`;
    const before = await ok<Shared>(call("guest", "GET", path));
    expect(before.canEdit).toBe(true);
    // Moving it is nothing that the version tells of.
    const other = await create("Daneben");
    await ok(
      call("member", "PUT", `/pages/${page.id}/position`, {
        version: versionOf(page.id),
        parentId: other.id,
      }),
    );
    expect(await ok(call("guest", "GET", path))).toEqual(before);

    const { version } = before;
    const after = await ok<Shared>(
      call("guest", "PATCH", path, { version, title: "  Neues \n Angebot " }),
    );
    expect(after).toEqual({
      ...before,
      title: "Neues Angebot",
      version: expect.any(Number),
    });
    expect(after.version).not.toBe(version);
    await refused(
      call("guest", "PATCH", path, { version, title: "Zu spät" }),
      409,
      "version_conflict",
    );
    await refused(
      call("guest", "PATCH", path, { version: after.version, title: " " }),
      400,
      "invalid_request",
    );
    // Neither its type nor its place can be sent along.
    for (const more of [{ type: randomUUID() }, { parentId: null }]) {
      await refused(
        call("guest", "PATCH", path, {
          version: after.version,
          title: "x",
          ...more,
        }),
        400,
        "invalid_request",
      );
    }
    // In its place it reads like the change of any other editor.
    const seen = await ok(call("member", "GET", `/pages/${page.id}`));
    expect(seen).toMatchObject({ title: "Neues Angebot", parentId: other.id });
    // A page without a saved content has the change of a title in its history, but no version yet.
    expect(
      sql(
        `SELECT title, created_by FROM app.page_version WHERE page_id = '${page.id}' ORDER BY number DESC LIMIT 1`,
      ),
    ).toBe(`Neues Angebot|${ids.guest}`);
    expect(
      await changeSharedPage(actor("friend"), page.id, {
        version: after.version,
        title: "Fremd",
      }),
    ).toEqual({ status: "not_found" });
  });

  it("replaces its content and keeps what is hidden from the author", async () => {
    const parent = await create(secret.parent);
    const inside = `${new URL(baseUrl).origin}/workspaces/${ws.own}/projekte/${team.project}`;
    const page = await create(
      "Vertrag",
      [
        "Erster Absatz.",
        `Siehe :ref[x]{page="${parent.id}"} und [${secret.link}](${inside}).`,
        `Danke an :mention[x]{account="${ids.colleague}"}`,
        `::file[x]{file="${team.file}"}`,
      ].join("\n\n"),
      parent.id,
    );
    await share(page.id, "guest");
    const stored = (await readInPlace(page.id)).text;
    const given = await readShared(page.id);
    expect(given.text).not.toMatch(
      new RegExp([...Object.values(secret), parent.id, inside].join("|")),
    );
    const path = contentOf(page.id);
    const change = given.text.replace("Erster Absatz.", "Erster Absatz!");
    const written = await ok<{ revision: number; blocks: object[] }>(
      write("PUT", path, change, given.etag),
    );
    expect(written.blocks).toEqual([
      expect.objectContaining({ change: "changed" }),
    ]);
    expect((await readInPlace(page.id)).text).toBe(
      stored.replace("Erster Absatz.", "Erster Absatz!"),
    );

    const hides = await readShared(page.id);
    const losing = hides.text.replace("Siehe ", "Beachte ");
    await refused(
      write("PUT", path, losing, hides.etag),
      409,
      "content_would_be_lost",
    );
    expect(revisionOf(page.id)).toBe(written.revision);

    // Based on what was read before others wrote.
    await putInPlace(page.id, `${(await readInPlace(page.id)).text}\n\nMehr.`);
    const late = hides.text.replace("Absatz!", "Absatz?");
    await ok(write("PUT", path, late, hides.etag));
    const { text } = await readInPlace(page.id);
    expect(text).toContain("Erster Absatz?");
    expect(text).toContain("Mehr.");
    // And a block that is gone by then is a conflict.
    const stale = await readShared(page.id);
    await putInPlace(page.id, text.replace("Erster Absatz?\n\n", ""));
    const { blocks } = await refused(
      write("PUT", path, stale.text.replace("Absatz?", "Satz?"), stale.etag),
      409,
      "block_conflict",
    );
    expect(blocks).toHaveLength(1);

    await ok(append(page.id, "Am Ende."));
    expect((await readInPlace(page.id)).text).toMatch(/Am Ende\.\s*$/);
  });

  it("is for nobody without a share that lets edit", async () => {
    const page = await create("Rechte", "Text");
    await share(page.id, "guest");
    const viewer = await create("Nur lesen", "Text");
    await share(viewer.id, "guest", VIEW);
    await share(viewer.id, "friend", COMMENT);
    const tries = (id: string, who: Who) => [
      append(id, "x", who),
      write("PUT", contentOf(id), "x", revisionOf(id), who),
      call(who, "PATCH", `/shared-pages/${id}`, { version: 1, title: "x" }),
    ];
    for (const who of ["guest", "friend"] as const) {
      for (const answer of tries(viewer.id, who)) {
        await refused(answer, 403, "forbidden");
      }
    }
    for (const who of [
      "friend",
      // Editors of the place without a share write there.
      "colleague",
      "outsider",
      "instance",
      { token: restricted.token },
    ] as const) {
      const [known, unknown] = [tries(page.id, who), tries(randomUUID(), who)];
      for (const [n, answer] of known.entries()) {
        const response = await answer;
        expect(response.status).toBe(404);
        expect(await response.text()).toBe(await (await unknown[n]!).text());
      }
    }
    for (const answer of tries(page.id, { token: readOnly.token })) {
      await refused(answer, 403, "token_read_only");
    }
    admin(
      `UPDATE app.teamspace SET archived_at = now() WHERE id = '${team.teamspace}';`,
    );
    try {
      for (const answer of tries(page.id, "guest")) {
        await refused(answer, 403, "forbidden");
      }
    } finally {
      admin(
        `UPDATE app.teamspace SET archived_at = NULL WHERE id = '${team.teamspace}';`,
      );
    }
    expect((await readInPlace(page.id)).text.trim()).toBe("Text");
  });
});

describe("what a page newly points to", () => {
  const show = (id: string) => `::file[x]{file="${id}"}`;
  const named = (id: string) => `:ref[x]{file="${id}"}`;
  const add = (client: TestClient, node: object) =>
    fragmentOf(client).push(createTypes([node as never]));

  it("is no file, page, task or person that the author does not see", async () => {
    const page = await create("Ziele", show(file.plan));
    await share(page.id, "guest");
    expect(await shownFiles(page.id)).toEqual([file.plan]);
    const unknown = randomUUID();
    for (const markdown of [
      show(file.hidden),
      named(file.hidden),
      `::image[x]{file="${file.hidden}"}`,
      `::bookmark[x]{file="${file.hidden}"}`,
      `:ref[x]{page="${team.page}"}`,
      `:ref[x]{task="${team.task}"}`,
      `:ref[x]{project="${team.project}"}`,
      `:ref[x]{teamspace="${team.teamspace}"}`,
      `:mention[x]{account="${ids.colleague}"}`,
      `:mention[x]{account="${ids.guest}"}`,
      `::base[x]{base="${team.base}"}`,
    ]) {
      const response = await append(page.id, markdown);
      const text = await response.text();
      expect(response.status, markdown).toBe(400);
      // The same as for an ID that does not exist.
      const id = /="([^"]*)"/.exec(markdown)![1]!;
      const none = await append(page.id, markdown.replace(id, unknown));
      expect(text.replace(id, unknown)).toBe(await none.text());
    }
    expect(revisionOf(page.id)).toBe(1);
    for (const node of [
      { type: "file", attrs: { file: file.hidden } },
      {
        type: "paragraph",
        content: [
          { type: "reference", attrs: { kind: "file", target: file.hidden } },
        ],
      },
      {
        type: "paragraph",
        content: [{ type: "mention", attrs: { account: ids.colleague } }],
      },
    ]) {
      const guest = await editing(page.id, "guest");
      add(guest, node);
      await until("it is refused", () => guest.closed.length > 0);
      expect(guest.closed).toEqual([COLLAB_CLOSE.unknownTarget]);
    }
    expect(revisionOf(page.id)).toBe(1);
    expect(await shownFiles(page.id)).toEqual([file.plan]);
  });

  it("may be what the page shows already, and pages that are shared as well", async () => {
    const page = await create("Schon da", show(file.plan));
    const other = await create("Auch geteilt");
    await share(page.id, "guest");
    await share(other.id, "guest", VIEW);
    await ok(append(page.id, named(file.plan)));
    await ok(append(page.id, `:ref[x]{page="${other.id}"}`));
    expect((await readShared(page.id)).text).toContain("Auch geteilt");
  });

  it("does not come back through who may not see it", async () => {
    const page = await create("Entfernt", `Text\n\n${show(file.hidden)}`);
    await share(page.id, "guest");
    expect(await shownFiles(page.id)).toEqual([file.hidden]);
    const early = await readShared(page.id);
    const live = await editing(page.id, "guest");
    await putInPlace(page.id, "Text");
    await until("it is gone", () => fragmentOf(live).length === 1);

    // From the base that still had it, in a block of its own.
    await refused(
      write(
        "PUT",
        contentOf(page.id),
        `${early.text}\n\nNoch einmal ${named(file.hidden)}`,
        early.etag,
      ),
      400,
      "invalid_request",
    );
    await refused(append(page.id, show(file.hidden)), 400, "invalid_request");
    add(live, { type: "file", attrs: { file: file.hidden } });
    await until("it is refused", () => live.closed.length > 0);
    expect(live.closed).toEqual([COLLAB_CLOSE.unknownTarget]);
    expect(await shownFiles(page.id)).toEqual([]);
  });

  it("comes back in the open page that took it off, and in no other", async () => {
    const page = await create("Selbst entfernt", show(file.hidden));
    await share(page.id, "guest");
    const guest = await editing(page.id, "guest");
    const block = { type: "file", attrs: { file: file.hidden } };
    const takeOff = async () => {
      fragmentOf(guest).delete(0, fragmentOf(guest).length);
      await until("it is stored", guest.isSaved);
    };
    await takeOff();
    expect(await shownFiles(page.id)).toEqual([]);
    add(guest, block);
    await until("it is stored", guest.isSaved);
    expect(guest.closed).toEqual([]);
    expect(await shownFiles(page.id)).toEqual([file.hidden]);

    await takeOff();
    const again = await editing(page.id, "guest");
    add(again, block);
    await until("it is refused", () => again.closed.length > 0);
    expect(again.closed).toEqual([COLLAB_CLOSE.unknownTarget]);

    // A member put it back and took it off for good.
    await putInPlace(page.id, show(file.hidden));
    await putInPlace(page.id, "Ohne Datei");
    await until("it is gone", () => textIn(guest).includes("Ohne Datei"));
    add(guest, block);
    await until("it is refused", () => guest.closed.length > 0);
    expect(guest.closed).toEqual([COLLAB_CLOSE.unknownTarget]);
    expect(await shownFiles(page.id)).toEqual([]);
  });

  it("is not brought from another shared page or an old version", async () => {
    const source = await create("Quelle", show(file.second));
    const target = await create("Ziel", `Text\n\n${show(file.hidden)}`);
    await share(source.id, "guest");
    await share(target.id, "guest");
    // Whoever has only the second page must not get the file of the first one.
    await share(target.id, "friend", VIEW);
    expect(await shownFiles(source.id)).toEqual([file.second]);
    await refused(append(target.id, show(file.second)), 400, "invalid_request");
    expect(await shownFiles(target.id, "friend")).toEqual([file.hidden]);

    const saved = await ok<{ number: number }>(
      call("member", "POST", `/pages/${target.id}/versions`, { name: "Alt" }),
      201,
    );
    await putInPlace(target.id, "Text");
    expect(await shownFiles(target.id, "friend")).toEqual([]);
    const restore = `/pages/${target.id}/versions/${saved.number}/restore`;
    await refused(
      call("guest", "POST", restore, { revision: revisionOf(target.id) }),
      404,
      "not_found",
    );
    // A member who brings back the version shows the file again, and nothing that was never there.
    await ok(
      call("member", "POST", restore, { revision: revisionOf(target.id) }),
    );
    expect(await shownFiles(target.id, "friend")).toEqual([file.hidden]);
  });

  it("offers nothing of the place and takes no upload", async () => {
    const page = await create("Vorschläge");
    await share(page.id, "guest");
    const target = { kind: "page" as const, id: page.id };
    const found = await listMentionable(actor("guest"), target, {
      limit: 10,
      after: null,
    });
    expect(found?.items ?? []).toEqual([]);
    expect(
      (await findLinkTargets(actor("guest"), target, {
        text: "Team",
        kinds: ["page", "task", "project"],
      })) ?? [],
    ).toEqual([]);
    for (const path of [
      `/${T}/files?name=neu.txt`,
      `/${T}/pages`,
      `/pages/${page.id}/versions`,
    ]) {
      const body = path.endsWith("pages")
        ? newPage("x")
        : path.endsWith("versions")
          ? { name: "x" }
          : "x";
      expect((await call("guest", "POST", path, body)).status, path).toBe(404);
    }
  });
});

describe("an open page", () => {
  it("is written in together, and names nobody to the guest", async () => {
    const page = await create("Gemeinsam", "Start");
    await share(page.id, "guest");
    const member = open(page.id, "member");
    const guest = open(page.id, "guest");
    const heard = (client: TestClient) => {
      const messages: CollabMessage[] = [];
      const raw: Buffer[] = [];
      client.provider.on("stateless", ({ payload }: { payload: string }) =>
        messages.push(JSON.parse(payload) as CollabMessage),
      );
      client.provider.on(
        "message",
        ({ message }: { message: { data: Uint8Array } }) =>
          raw.push(Buffer.from(message.data)),
      );
      return { messages, raw };
    };
    const [byMember, byGuest] = [heard(member), heard(guest)];
    await until("both have it", () => member.isSaved() && guest.isSaved());
    expect(guest.provider.authorizedScope).toBe("read-write");
    for (const client of [member, guest]) {
      client.provider.awareness!.setLocalStateField("cursor", null);
    }
    const others = ({ provider }: TestClient) =>
      [...provider.awareness!.getStates()]
        .filter(([id]) => id !== provider.document.clientID)
        .map(([, state]) => (state as CollabPresence).user?.key);
    await until("they see each other", () =>
      [member, guest].every((client) => others(client).length === 1),
    );
    const known = () =>
      Object.assign(
        {},
        ...byMember.messages.map((it) => (it.type === "names" ? it.names : {})),
      ) as Record<string, string>;
    await until(
      "the member has the name",
      () => known()[others(member)[0]!] === "Konto guest",
    );

    guest.text.insert(5, " von außen");
    await until("it arrives", () => textIn(member).includes("von außen"));
    const mine = await readInPlace(page.id);
    await ok(
      write(
        "PUT",
        `/pages/${page.id}/content`,
        `${mine.text}\n\nVom Agenten`,
        mine.etag,
        "colleague",
      ),
    );
    await until("the mark arrives", () => byGuest.messages.length > 0);
    expect(byGuest.messages).toEqual([
      { type: "agent", blocks: [expect.any(String)], by: null },
    ]);
    const sent = Buffer.concat(byGuest.raw).toString("utf8");
    for (const it of [
      ...Object.values(secret),
      ids.member,
      ids.colleague,
      "privat",
    ]) {
      expect(sent).not.toContain(it);
    }
  });

  it("is refused to who only reads or comments through a share", async () => {
    const page = await create("Lesen", "Start");
    await share(page.id, "guest", VIEW);
    await share(page.id, "friend", COMMENT);
    for (const who of ["guest", "friend", "outsider"] as const) {
      const client = open(page.id, who);
      await until(`${who} is refused`, () => client.closed.length > 0);
      expect(client.closed).toEqual([COLLAB_CLOSE.notFound]);
      expect(textIn(client).trim()).toBe("");
    }
  });

  const endings: [
    string,
    (page: Page, share: PageShare) => Promise<unknown>,
  ][] = [
    [
      "the share only lets read",
      async (_, { id, version }) =>
        expect(
          await changeShare(actor("owner"), id, {
            version,
            roleId: roleId(VIEW),
          }),
        ).toMatchObject({ status: "changed" }),
    ],
    [
      "the share ends",
      async (_, { id, version }) =>
        expect(await endShare(actor("owner"), id, version)).toEqual({
          status: "ended",
        }),
    ],
    [
      "the page goes to the trash",
      ({ id }) =>
        ok(
          call("member", "DELETE", `/pages/${id}`, undefined, {
            "If-Match": String(versionOf(id)),
          }),
        ),
    ],
    [
      "the page goes to another place",
      ({ id }) =>
        ok(
          call("member", "PUT", `/pages/${id}/place`, {
            version: versionOf(id),
            projectId: team.project,
          }),
        ),
    ],
    [
      "the place is archived",
      async () =>
        admin(
          `UPDATE app.teamspace SET archived_at = now() WHERE id = '${team.teamspace}';`,
        ),
    ],
    [
      "the account leaves the workspace",
      async () =>
        admin(
          `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.friend}';`,
        ),
    ],
  ];
  it.each(endings)("is closed at once when %s", async (_, end) => {
    const page = await create("Entzug", "Start");
    const given = await share(page.id, "friend");
    const friend = await editing(page.id, "friend");
    const scopes: string[] = [];
    friend.provider.on("authenticated", ({ scope }: { scope: string }) =>
      scopes.push(scope),
    );
    try {
      await end(page, given);
      await until("the connection ends", () => friend.closed.length > 0, 2);
      expect(friend.closed).toEqual([COLLAB_CLOSE.notFound]);
      // It was not told that it may read on.
      expect(scopes).toEqual([]);
      const again = open(page.id, "friend");
      await until("it is refused", () => again.closed.length > 0);
      expect(again.closed).toEqual([COLLAB_CLOSE.notFound]);
    } finally {
      admin(`UPDATE app.teamspace SET archived_at = NULL WHERE id = '${team.teamspace}';
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  VALUES ('${ws.own}', '${ids.friend}', '${roleId("member")}') ON CONFLICT DO NOTHING;`);
    }
  });

  it("is closed at once when a group or the page above no longer leads to it", async () => {
    const group = randomUUID();
    admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'Gruppe ${run}');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws.own}', '${ids.friend}');`);
    const page = await create("Gruppe", "Start");
    const input = { roleId: roleId(EDIT), subpages: false };
    expect(
      await sharePageWithGroup(actor("owner"), page.id, group, input),
    ).toMatchObject({ status: "shared" });
    const friend = await editing(page.id, "friend");
    sql(`DELETE FROM app.account_group_member WHERE group_id = '${group}'`);
    await until("the connection ends", () => friend.closed.length > 0, 2);
    expect(friend.closed).toEqual([COLLAB_CLOSE.notFound]);

    const parent = await create("Oben");
    const child = await create("Unten", "Start", parent.id);
    await share(parent.id, "guest", EDIT, true);
    const guest = await editing(child.id, "guest");
    await ok(
      call("member", "PUT", `/pages/${child.id}/position`, {
        version: versionOf(child.id),
        parentId: null,
      }),
    );
    await until("the connection ends", () => guest.closed.length > 0, 2);
    expect(guest.closed).toEqual([COLLAB_CLOSE.notFound]);
  });

  it("stays open in its place for who loses only the share", async () => {
    const page = await create("Beides", "Start");
    const { id, version } = await share(page.id, "admin");
    // The admin reads in the teamspace and edits this page with the share.
    const both = await editing(page.id, "admin");
    expect(both.provider.authorizedScope).toBe("read-write");
    both.text.insert(5, "!");
    await until("it is stored", both.isSaved);
    await endShare(actor("owner"), id, version);
    await until(
      "it only reads",
      () => both.provider.authorizedScope === "readonly",
      2,
    );
    expect(both.closed).toEqual([]);
  });
});

describe("what follows a change of the guest", () => {
  it("is made also after the share has ended, and names the guest", async () => {
    const page = await create("Nachlauf", "Start");
    await settle(page.id);
    await settle(page.id, "page_version");
    const { id, version } = await share(page.id, "guest");
    const guest = await editing(page.id, "guest");
    sql(
      `UPDATE app.job SET run_at = now() + interval '1 hour' WHERE key = '${page.id}' AND status = 'queued'`,
    );
    guest.text.insert(5, mark("nachtrag"));
    fragmentOf(guest).push(
      createTypes([
        { type: "paragraph", content: [{ type: "text", text: "Zwei" }] },
      ]),
    );
    await until("it is stored", guest.isSaved);
    await endShare(actor("owner"), id, version);

    await settle(page.id);
    expect(
      sql(
        `SELECT c.revision = h.revision AND c.content::text LIKE '%${mark("nachtrag")}%'
           FROM app.page_content c JOIN app.page_head h USING (page_id) WHERE c.page_id = '${page.id}'`,
      ),
    ).toBe("t");
    await settle(page.id, "page_version");
    const { data } = await ok<{
      data: { reason: string; actors: { account: { id: string } }[] }[];
    }>(call("member", "GET", `/pages/${page.id}/versions?order=desc`));
    expect(JSON.stringify(data)).toContain(ids.guest);
    expect(JSON.stringify(data)).toContain("Konto guest");
    expect(
      sql(
        `SELECT count(*) FROM app.page_version v JOIN app.page_version_actor a USING (page_id, number)
          WHERE v.page_id = '${page.id}' AND v.reason = 'automatic' AND a.account_id = '${ids.guest}'`,
      ),
    ).toBe("1");
  });

  it("is no notification of a mention", async () => {
    const mention = `:mention[x]{account="${ids.colleague}"}`;
    const page = await create("Erwähnung", `Hallo ${mention}`);
    await share(page.id, "guest");
    // The page names the colleague already, so it can be named once more.
    await ok(append(page.id, `Und ${mention}`));
    // As if nobody had written for a while, without the triggers for a change.
    admin(`SET session_replication_role = replica;
UPDATE app.page_change SET created_at = created_at - interval '5 minutes' WHERE page_id = '${page.id}';`);
    await settle(page.id, "notifications.mentions");
    const told = (by: Name) =>
      sql(
        `SELECT count(*) FROM app.notification WHERE page_id = '${page.id}' AND event = 'mention' AND actor_id = '${ids[by]}'`,
      );
    expect(told("member")).toBe("1");
    expect(told("guest")).toBe("0");
  });
});
