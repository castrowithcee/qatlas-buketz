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
import { createPageBase, previewPageBase } from "@/lib/bases/page-base";
import type { CollabMessage } from "@/lib/pages/collab-protocol";
import { FRAGMENT } from "@/lib/pages/collab/state";
import { embedInPage, takeFromPage } from "@/lib/pages/embed";
import { sharePageWithAccount } from "@/lib/shares";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  acting,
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
  tokens,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, psqlConnection, waitFor } from "./stack";

// Locking a page against changes by mistake. Member and colleague edit in the places of the team, the admin
// only reads there. The friend is of the workspace but in no place, the guest has a share of single pages,
// and the outsider belongs to another workspace.
vi.mock("@/lib/db", async () => import("./psql-db"));

type Page = {
  id: string;
  title: string;
  type: string;
  version: number;
  revision: number;
  protection: string;
};
const T = `teamspaces/${team.teamspace}`;
const create = (title: string, content = "Text", more: object = {}) =>
  ok<Page>(
    call("member", "POST", `/${T}/pages`, {
      ...newPage(title, content),
      ...more,
    }),
    201,
  );
const get = (page: string, who: Name = "member") =>
  ok<Page>(call(who, "GET", `/pages/${page}`));
const protect = (page: string, protection: string, who: Name = "member") =>
  call(who, "PUT", `/pages/${page}/protection`, { protection });
const lock = (page: string) => ok<Page>(protect(page, "locked"));
const unlock = (page: string) => ok<Page>(protect(page, "none"));
async function locked(title: string, content?: string) {
  const { id } = await create(title, content);
  return lock(id);
}

type Failure = { error: { code: string; message: string; next: string } };
async function refused(
  answer: Promise<Response>,
  status = 409,
  code = "page_locked",
) {
  const response = await answer;
  const text = await response.text();
  expect(response.status, text).toBe(status);
  const { error } = JSON.parse(text) as Failure;
  expect(error.code).toBe(code);
  return error;
}
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const sendImage = (page: string, who: Name) =>
  fetch(new URL(`/api/v1/pages/${page}/symbol/image`, baseUrl), {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      "Idempotency-Key": randomUUID(),
      "If-Match": '"0"',
    },
    body: PNG,
  });
/** All that a locked page has to keep. */
const stateOf = (page: string) =>
  sql(
    `SELECT concat_ws('|', p.title,
            (SELECT string_agg(l.label_id::text, ',' ORDER BY l.label_id) FROM app.page_label l WHERE l.page_id = p.id),
            p.version, p.title_version, p.protection, h.revision, h.state_revision,
            (SELECT count(*) FROM app.page_change c WHERE c.page_id = p.id),
            (SELECT max(s.revision) FROM app.page_state s WHERE s.page_id = p.id),
            (SELECT count(*) FROM app.page_version v WHERE v.page_id = p.id AND v.reason = 'change'),
            (SELECT concat_ws(',', y.icon, y.color, y.version) FROM app.symbol y WHERE y.id = p.id),
            (SELECT string_agg(concat_ws(',', b.presentation, b.version), ' ') FROM app.base_page_view b WHERE b.page_id = p.id),
            (SELECT string_agg(concat_ws(',', b.settings, b.version), ' ') FROM app.base_page_form b WHERE b.page_id = p.id))
       FROM app.page p JOIN app.page_head h ON h.page_id = p.id WHERE p.id = '${page}'`,
  );
const versionOf = (page: string) =>
  Number(sql(`SELECT version FROM app.page WHERE id = '${page}'`));
const revisionOf = (page: string) =>
  Number(sql(`SELECT revision FROM app.page_head WHERE page_id = '${page}'`));
const append = (page: string, who: Name | { token: string } = "member") =>
  call(who, "POST", `/pages/${page}/content?position=end`, {
    content: "Mehr",
    revision: revisionOf(page),
  });
const move = (page: string, more: object = {}, who: Name = "member") =>
  call(who, "PUT", `/pages/${page}/place`, {
    version: versionOf(page),
    projectId: team.project,
    ...more,
  });

const table = randomUUID();
const field = randomUUID();
const otherLabel = randomUUID();
const viewBody = {
  baseId: team.base,
  tableId: table,
  presentation: "table",
  options: {},
};
const settings = { fields: [{ fieldId: field }] };
const formBody = { baseId: team.base, tableId: table, settings };
const showsFile = `::file[x]{file="${team.file}"}`;

beforeAll(() => {
  setUp();
  admin(
    `INSERT INTO app.base_table_with_trash (id, base_id, workspace_id, name, position)
     VALUES ('${table}', '${team.base}', '${ws.own}', 'Tabelle', 1);
     INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position)
     VALUES ('${field}', '${ws.own}', '${team.base}', '${table}', 'Name', 'text', 1);
     INSERT INTO app.label (id, workspace_id, name, position, color)
     VALUES ('${otherLabel}', '${ws.own}', 'Regelung', 99, 'gray');`,
  );
});
afterAll(tearDown);

describe("locking a page", () => {
  it("is told with every answer, and sets nothing twice", async () => {
    // Without content no job tells of it later.
    const page = await create("Regelung", "");
    expect(page.protection).toBe("none");
    const seq = () =>
      sql(
        `SELECT max(seq) FROM app.change WHERE object_type = 'page' AND object_id = '${page.id}'`,
      );
    const before = seq();
    const now = await lock(page.id);
    expect(now).toMatchObject({
      protection: "locked",
      version: page.version,
      revision: page.revision,
    });
    const told = seq();
    expect(told).not.toBe(before);
    expect(await lock(page.id)).toEqual(now);
    expect(seq()).toBe(told);

    // Whoever reads sees it, and not who it was.
    const read = await get(page.id, "admin");
    expect(read).toMatchObject({ protection: "locked", version: page.version });
    expect(JSON.stringify(read)).not.toContain(ids.member);
    const { data } = await ok<{ data: Page[] }>(
      call("admin", "GET", `/${T}/pages?fields=id,protection&limit=100`),
    );
    expect(data).toContainEqual({ id: page.id, protection: "locked" });
    // Anybody else who edits here ends it.
    expect(await ok(protect(page.id, "none", "colleague"))).toMatchObject({
      protection: "none",
      version: page.version,
    });
    await ok(append(page.id));
  });

  it("needs the right to edit in the place", async () => {
    const open = await create("Offen");
    const closed = await locked("Zu");
    for (const page of [open, closed]) {
      const before = stateOf(page.id);
      for (const protection of ["locked", "none"]) {
        await refused(protect(page.id, protection, "admin"), 403, "forbidden");
        for (const who of [
          "friend",
          "guest",
          "outsider",
          "instance",
        ] as const) {
          await refused(protect(page.id, protection, who), 404, "not_found");
        }
      }
      expect(stateOf(page.id)).toBe(before);
    }
    await refused(protect(open.id, "restricted"), 400, "invalid_request");
    const readOnly = createApiTokenValue();
    admin(
      `INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only)
       VALUES ('${ids.member}', 'liest', '${readOnly.hash}', '${readOnly.displayPrefix}', true);`,
    );
    await refused(
      call(readOnly, "PUT", `/pages/${open.id}/protection`, {
        protection: "locked",
      }),
      403,
      "token_read_only",
    );
  });
});

describe("a locked page", () => {
  it("is changed on no way of the API", async () => {
    const { id } = await create("Verbindlich", "Eins");
    const view = await ok<{ id: string; version: number }>(
      call("member", "POST", `/pages/${id}/base-views`, viewBody),
      201,
    );
    const form = await ok<{ id: string; version: number }>(
      call("member", "POST", `/pages/${id}/base-forms`, formBody),
      201,
    );
    await ok(
      call("member", "POST", `/pages/${id}/versions`, { name: "Erste" }),
      201,
    );
    await ok(append(id));
    await lock(id);
    const before = stateOf(id);
    const number = sql(
      `SELECT number FROM app.page_version WHERE page_id = '${id}' AND reason = 'requested'`,
    );
    const version = versionOf(id);
    const revision = revisionOf(id);
    const at = `/pages/${id}`;
    const ways: Record<string, (who: Name) => Promise<Response>> = {
      title: (who) => call(who, "PATCH", at, { version, title: "Anders" }),
      labels: (who) =>
        call(who, "PATCH", at, { version, labels: [otherLabel] }),
      replace: (who) =>
        call(who, "PUT", `${at}/content`, { content: "Neu", revision }),
      insert: (who) => append(id, who),
      restore: (who) =>
        call(who, "POST", `${at}/versions/${number}/restore`, { revision }),
      symbol: (who) =>
        call(who, "PATCH", `${at}/symbol`, { version: 0, icon: "star" }),
      image: (who) => sendImage(id, who),
      "new view": (who) => call(who, "POST", `${at}/base-views`, viewBody),
      view: (who) =>
        call(who, "PATCH", `${at}/base-views/${view.id}`, {
          version: view.version,
          presentation: "list",
        }),
      "new form": (who) => call(who, "POST", `${at}/base-forms`, formBody),
      form: (who) =>
        call(who, "PATCH", `${at}/base-forms/${form.id}`, {
          version: form.version,
          settings: { ...settings, title: "Neu" },
        }),
    };
    for (const [way, send] of Object.entries(ways)) {
      const { next } = await refused(send("member"));
      expect(next, way).toContain("/protection");
      await refused(send("colleague"));
      // Who may not change it anyway hears of that and not of the lock.
      await refused(send("admin"), 403, "forbidden");
      await refused(send("outsider"), 404, "not_found");
    }
    const batch = await ok<{ results: { status: number }[] }>(
      call("member", "POST", "/batch", {
        operations: [
          {
            method: "PATCH",
            path: `/api/v1/pages/${id}`,
            body: { version, title: "Im Bündel" },
          },
        ],
      }),
    );
    expect(batch.results.map(({ status }) => status)).toEqual([409]);
    expect(stateOf(id)).toBe(before);
    await unlock(id);
    for (const way of ["title", "insert", "view"]) {
      await ok(ways[way]!("member"));
    }
  });

  it("takes nothing that is put there from outside, and leaves no base behind", async () => {
    const { id } = await locked("Ziel");
    const before = stateOf(id);
    const bases = () =>
      sql(`SELECT count(*) FROM app.base WHERE workspace_id = '${ws.own}'`);
    const count = bases();
    const base = { kind: "base", id: team.base } as const;
    expect(await embedInPage(actor("member"), id, base)).toEqual({
      status: "locked",
    });
    expect(
      await takeFromPage(actor("member"), id, base, ["aaaaaaaaaaaa"]),
    ).toEqual({ status: "locked" });
    expect((await previewPageBase(actor("member"), id)).status).toBe("locked");
    expect(
      await createPageBase(actor("member"), id, { name: "Neu", seen: null }),
    ).toEqual({ status: "locked" });
    expect((await embedInPage(actor("admin"), id, base)).status).toBe(
      "forbidden",
    );
    expect(bases()).toBe(count);
    expect(stateOf(id)).toBe(before);
  });

  it("is no different for a share: it is told, but neither set nor ended", async () => {
    const { id } = await create("Geteilt");
    const shared = await sharePageWithAccount(actor("owner"), id, ids.guest, {
      roleId: roleId("project_editor"),
      subpages: false,
    });
    expect(shared.status).toBe("shared");
    const read = () =>
      ok<{ version: number; canEdit: boolean; protection: string }>(
        call("guest", "GET", `/shared-pages/${id}`),
      );
    expect(await read()).toMatchObject({ canEdit: true, protection: "none" });
    await refused(protect(id, "locked", "guest"), 404, "not_found");
    await lock(id);
    const before = stateOf(id);
    const { version, protection } = await read();
    expect(protection).toBe("locked");
    const { next } = await refused(
      call("guest", "PATCH", `/shared-pages/${id}`, {
        version,
        title: "Meins",
      }),
    );
    // That way is closed to a share.
    expect(next).not.toContain("/api/v1");
    await refused(
      call("guest", "POST", `/shared-pages/${id}/content?position=end`, {
        content: "Mehr",
        revision: revisionOf(id),
      }),
    );
    await refused(protect(id, "none", "guest"), 404, "not_found");
    await refused(
      call("friend", "PATCH", `/shared-pages/${id}`, { version, title: "x" }),
      404,
      "not_found",
    );
    expect(stateOf(id)).toBe(before);
  });

  it("is not changed by the runtime role either", async () => {
    const { id } = await create("Direkt");
    await ok(call("member", "POST", `/pages/${id}/base-views`, viewBody), 201);
    await ok(call("member", "POST", `/pages/${id}/base-forms`, formBody), 201);
    await ok(
      call("member", "PATCH", `/pages/${id}/symbol`, {
        version: 0,
        icon: "star",
      }),
    );
    const ways = [
      `UPDATE page SET title = 'x' WHERE id = '${id}';`,
      `INSERT INTO page_label (page_id, label_id, workspace_id) VALUES ('${id}', '${otherLabel}', '${ws.own}');`,
      `UPDATE page SET protection = 'none', title = 'x' WHERE id = '${id}';`,
      `INSERT INTO page_version (page_id, workspace_id, number, title, created_by)
         SELECT id, workspace_id, app.next_page_version(id), title, app.acting_account() FROM page WHERE id = '${id}';`,
      `INSERT INTO page_change (page_id, workspace_id, revision, yjs_update, blocks, created_by)
         VALUES ('${id}', '${ws.own}', 99, '\\x0000', '{}', app.acting_account());`,
      `INSERT INTO page_state (page_id, workspace_id, revision, format, state) VALUES ('${id}', '${ws.own}', 99, 1, '\\x0000');`,
      `UPDATE page_head SET revision = revision + 1 WHERE page_id = '${id}';`,
      `UPDATE symbol SET icon = 'moon' WHERE id = '${id}';`,
      `UPDATE base_page_view SET presentation = 'list' WHERE page_id = '${id}';`,
      `INSERT INTO base_page_view (workspace_id, base_id, table_id, page_id, presentation, options)
         VALUES ('${ws.own}', '${team.base}', '${table}', '${id}', 'table', '{}');`,
      `UPDATE base_page_form SET settings = settings || '{"title": "x"}' WHERE page_id = '${id}';`,
      `INSERT INTO base_page_form (workspace_id, base_id, table_id, page_id, settings)
         VALUES ('${ws.own}', '${team.base}', '${table}', '${id}', '${JSON.stringify(settings)}');`,
    ];
    for (const way of ways) expect(acting("member", way)).toBe("");
    await lock(id);
    for (const way of ways) {
      expect(acting("member", way), way).toContain("the page is locked");
    }
    const count = (who: Name, statement: string) =>
      acting(
        who,
        `WITH t AS (${statement} RETURNING 1) SELECT count(*) FROM t;`,
      );
    const end = `UPDATE page SET protection = 'none' WHERE id = '${id}'`;
    expect(count("member", end)).toBe("1");
    for (const who of ["admin", "friend", "guest", "outsider"] as const) {
      expect(count(who, end)).toBe("0");
    }
    // What does not concern the page itself.
    expect(
      count("member", `UPDATE page SET position = 999 WHERE id = '${id}'`),
    ).toBe("1");
  });

  it("goes on in everything else, and stays locked", async () => {
    const page = await create("Bleibt", "Suchwort");
    const { id } = page;
    await lock(id);
    // The content from before is still followed.
    const follows = await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.page_content c JOIN app.page_head h USING (page_id) WHERE page_id = '${id}' AND c.revision = h.revision`,
        ),
      (count) => count === "1",
      60_000,
      500,
    );
    expect(follows).toBe("1");
    const child = await create("Darunter", "Kind", { parentId: id });
    expect(child.protection).toBe("none");
    await ok(append(child.id));
    await ok(
      call("member", "POST", `/pages/${id}/versions`, { name: "Gesichert" }),
      201,
    );
    await ok(
      call("member", "PUT", `/pages/${id}/position`, {
        version: versionOf(id),
        parentId: null,
        after: null,
      }),
    );
    // Nothing has to be copied, so nothing has to be changed.
    const moved = await ok<Page>(move(id, { copyLeft: true }));
    expect(moved).toMatchObject({
      protection: "locked",
      projectId: team.project,
      version: page.version,
    });
    expect((await get(child.id)).protection).toBe("none");

    await ok(
      call("member", "DELETE", `/pages/${id}`, undefined, {
        "If-Match": `"${versionOf(id)}"`,
      }),
    );
    await refused(protect(id, "none"), 404, "not_found");
    const back = await ok<Page>(
      call("member", "POST", `/pages/${id}/restore`, {
        version: versionOf(id),
      }),
    );
    expect(back.protection).toBe("locked");
    await refused(append(id));
  });

  it("moves without its files, but not when it had to show copies", async () => {
    const page = await create("Mit Datei", showsFile);
    const stays = await create("Zeigt sie auch", showsFile);
    const child = await create("Unterseite", showsFile, { parentId: page.id });
    await lock(child.id);
    const before = stateOf(child.id);
    const error = await refused(move(page.id, { copyLeft: true }));
    expect(error.next).toContain("copyLeft");
    expect(stateOf(child.id)).toBe(before);
    expect((await get(page.id)) as object).toMatchObject({
      teamspaceId: team.teamspace,
    });
    const moved = await ok<{ files: { left: object[]; copied: number } }>(
      move(page.id),
    );
    expect(moved.files).toMatchObject({ copied: 0 });
    expect(moved.files.left).toHaveLength(1);
    expect(stateOf(child.id)).toBe(before);
    expect(stays.protection).toBe("none");
  });

  it("keeps a symbol whose image was chosen before and is scanned later", async () => {
    const { id } = await create("Bild");
    admin(`BEGIN;
INSERT INTO app.symbol (workspace_id, page_id) VALUES ('${ws.own}', '${id}');
INSERT INTO app.symbol_image (id, symbol_id, content_type, size, sha256, content, scan_state, scan_tried_at)
  VALUES ('${id}', '${id}', 'image/png', 1, repeat('0', 64), '\\x00', 'pending', now() + interval '1 day');
UPDATE app.symbol SET pending_image_id = '${id}', shows_pending = true WHERE id = '${id}';
COMMIT;`);
    await lock(id);
    // As the worker, without an account.
    const session = psqlConnection();
    session.stdin!.end(
      `SELECT app.record_symbol_scan('${id}', 'clean', NULL);\n`,
    );
    await new Promise((done) => session.on("close", done));
    expect(
      sql(`SELECT image_id, shows_image FROM app.symbol WHERE id = '${id}'`),
    ).toBe(`${id}|t`);
  });
});

/** A transaction of the member that has run the statements and waits. */
async function holding(statements: string) {
  const session = psqlConnection();
  let out = "";
  session.stdout!.setEncoding("utf8");
  session.stdout!.on("data", (chunk: string) => (out += chunk));
  session.stdin!.write(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.member}', true);
${statements}
\\echo ready
`);
  await waitFor(
    async () => out,
    (text) => text.includes("ready"),
    30_000,
    20,
  );
  expect(out).not.toContain("ERROR");
  return async () => {
    const closed = new Promise((done) => session.on("close", done));
    session.stdin!.end("COMMIT;\n");
    await closed;
    expect(out).not.toContain("ERROR");
  };
}
/** Until somebody waits for a lock that another transaction holds. */
const somebodyWaits = async () => {
  const waiting = await waitFor(
    async () =>
      sql(
        "SELECT count(*) FROM pg_stat_activity WHERE usename = 'buketz_app' AND wait_event_type = 'Lock'",
      ),
    (count) => count !== "0",
    30_000,
    50,
  );
  expect(waiting).not.toBe("0");
};

describe("locking and writing at the same time", () => {
  it("lets a change end that has begun, and nothing after it", async () => {
    const { id } = await create("Erst schreiben");
    const revision = revisionOf(id);
    const commit = await holding(
      `UPDATE page_head SET revision = revision + 1 WHERE page_id = '${id}';
INSERT INTO page_change (page_id, workspace_id, revision, yjs_update, blocks, created_by)
  VALUES ('${id}', '${ws.own}', ${revision + 1}, '\\x0000', '{}', app.acting_account());`,
    );
    const locking = lock(id);
    await somebodyWaits();
    expect((await get(id)).protection).toBe("none");
    await commit();
    expect(await locking).toMatchObject({
      protection: "locked",
      revision: revision + 1,
    });
    await refused(append(id));
    expect(revisionOf(id)).toBe(revision + 1);
  });

  it("refuses a change that comes while the page is being locked", async () => {
    const { id } = await create("Erst sperren");
    const revision = revisionOf(id);
    const commit = await holding(
      `UPDATE page SET protection = 'locked' WHERE id = '${id}';`,
    );
    const writing = append(id);
    await somebodyWaits();
    await commit();
    await refused(writing);
    expect(revisionOf(id)).toBe(revision);
  });

  it("leaves nothing behind when many write", async () => {
    const { id } = await create("Gedränge");
    const answers = Promise.all(
      Array.from({ length: 6 }, (_, n) =>
        append(id, n % 2 ? "member" : "colleague"),
      ),
    );
    const { revision } = await lock(id);
    const statuses = (await answers).map(({ status }) => status);
    expect(statuses.every((it) => it === 200 || it === 409)).toBe(true);
    // Each that was confirmed is in what the lock has kept.
    expect(revisionOf(id)).toBe(revision);
    expect(statuses.filter((it) => it === 200)).toHaveLength(revision - 1);
  });
});

describe("an open page", () => {
  const sessions = {} as Record<Name, string>;
  let signature: (value: string) => string;
  const clients: TestClient[] = [];
  beforeAll(() => {
    const secret = compose([
      "exec",
      "-T",
      "app",
      "printenv",
      "BETTER_AUTH_SECRET",
    ]).trim();
    signature = (value) =>
      createHmac("sha256", secret).update(value).digest("base64");
    const names = Object.keys(ids) as Name[];
    for (const n of names) sessions[n] = randomBytes(24).toString("hex");
    admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};`);
  });
  let told: Record<string, string[]>;
  beforeEach(() => {
    told = {};
  });
  afterEach(() => {
    for (const client of clients.splice(0)) client.destroy();
  });
  function open(page: string, who: Name) {
    const client = openClient(baseUrl, page, {
      Origin: new URL(baseUrl).origin,
      Cookie: `qatlas-one.session_token=${encodeURIComponent(`${sessions[who]}.${signature(sessions[who])}`)}`,
    });
    clients.push(client);
    const mine = (told[who] = [] as string[]);
    client.provider.on("stateless", ({ payload }: { payload: string }) => {
      const message = JSON.parse(payload) as CollabMessage;
      if (message.type === "protection") mine.push(message.protection);
    });
    return client;
  }
  async function until(what: string, done: () => boolean) {
    const met = await waitFor(async () => done(), Boolean, 30_000, 25);
    expect(met, what).toBe(true);
  }
  const textIn = ({ provider }: TestClient) =>
    provider.document
      .getXmlFragment(FRAGMENT)
      .toString()
      .replace(/<[^>]*>/g, "");

  it("only reads while it is locked and says why, then writes again", async () => {
    const { id } = await create("Offen", "Start");
    const sharing = await sharePageWithAccount(actor("owner"), id, ids.guest, {
      roleId: roleId("project_editor"),
      subpages: false,
    });
    expect(sharing.status).toBe("shared");
    const [member, colleague, guest] = [
      open(id, "member"),
      open(id, "colleague"),
      open(id, "guest"),
    ];
    const all = [member, colleague, guest];
    await until("all have it open", () => all.every((it) => it.isSaved()));
    colleague.text.insert(0, "a");
    await until("the change is there", () => textIn(member) === "aStart");
    const revision = revisionOf(id);

    await lock(id);
    await until("all only read", () =>
      all.every((it) => it.provider.authorizedScope === "readonly"),
    );
    expect(Object.values(told)).toEqual([["locked"], ["locked"], ["locked"]]);
    colleague.text.insert(0, "x");
    guest.text.insert(0, "y");
    await new Promise((done) => setTimeout(done, 1_000));
    expect(colleague.isSaved()).toBe(false);
    expect(guest.isSaved()).toBe(false);
    expect(textIn(member)).toBe("aStart");
    expect(revisionOf(id)).toBe(revision);

    // Whoever comes meanwhile reads it and learns why as well.
    const late = open(id, "admin");
    await until("the reader has it open", () => textIn(late) === "aStart");
    await until("the reader knows", () => told.admin!.length === 1);
    expect(told.admin).toEqual(["locked"]);
    expect(late.provider.authorizedScope).toBe("readonly");

    await unlock(id);
    await until("all write again", () =>
      all.every((it) => it.provider.authorizedScope === "read-write"),
    );
    expect(told.member).toEqual(["locked", "none"]);
    member.text.insert(0, "b");
    await until("the change is stored", () => textIn(late).includes("b"));
    expect(all.flatMap(({ closed }) => closed)).toEqual([]);
    // Who only reads stays so.
    expect(late.provider.authorizedScope).toBe("readonly");
  });
});
