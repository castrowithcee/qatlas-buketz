import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listAuditContents } from "@/lib/audit";
import { createBoard } from "@/lib/boards/write";
import { deleteBoard, restoreBoard } from "@/lib/boards/trash";
import { deleteFiles, restoreFiles } from "@/lib/files/trash";
import { movePageToPlace } from "@/lib/pages/move";
import { deletePage } from "@/lib/pages/trash";
import { createPage } from "@/lib/pages/write";
import { removePublicDomain, setPublicDomain } from "@/lib/shares/domains";
import {
  changeGuestLink,
  createGuestLink,
  endGuestLink,
} from "@/lib/shares/guest-links";
import {
  allowPublicShares,
  changePublicShare,
  endPublicShare,
  publish,
} from "@/lib/shares/publish";
import { createTask } from "@/lib/tasks";
import { deleteTask, restoreTask } from "@/lib/tasks/trash";
import { createStorageKey } from "@/lib/storage";
import {
  actor,
  admin,
  ids,
  role,
  setUp,
  sql,
  tearDown,
  ws,
} from "./persoenlicher-bereich-daten";
import { loggedBy, type Logged } from "./protokoll-daten";

// What the audit log hears of public shares, of their ends and of what comes back to another place.

vi.mock("@/lib/db", async () => import("./psql-db"));

const places = {
  site: randomUUID(),
  other: randomUUID(),
  project: randomUUID(),
  second: randomUUID(),
};
vi.stubEnv("PUBLIC_URL", "http://buketz.test");
vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));

let type = "";

beforeAll(() => {
  setUp();
  admin(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES
  ('${places.site}', '${ws.own}', 'Seiten'), ('${places.other}', '${ws.own}', 'Ablage');
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${places.project}', '${ws.own}', 'Alt'), ('${places.second}', '${ws.own}', 'Neu');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT p.id, p.workspace_id, p.kind, '${ids.member}', ${role("project_manager")}
    FROM app.place p WHERE p.workspace_id = '${ws.own}'
  ON CONFLICT (place_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id;
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';`);
  type = sql(
    `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' AND active ORDER BY position LIMIT 1`,
  );
});
afterAll(tearDown);

const member = () => actor("member");
const teamspace = (id: string) => ({ kind: "teamspace" as const, id });
const told = (fn: () => unknown) => loggedBy(ws.own, fn);
const versionOf = (table: string, id: string) =>
  Number(sql(`SELECT version FROM app.${table} WHERE id = '${id}'`));
const settingsVersion = () =>
  Number(
    sql(
      `SELECT version FROM app.workspace_setting WHERE workspace_id = '${ws.own}'`,
    ),
  );
async function ran<T extends { status: string }>(
  result: Promise<T>,
  status: string,
) {
  const value = await result;
  expect(value.status).toBe(status);
  return value;
}
async function page(title: string, place: string, parentId?: string) {
  const result = await createPage(member(), teamspace(place), {
    title,
    type,
    parentId,
  });
  if (result.status !== "created") throw new Error(result.status);
  return result.page.id;
}
/** What the call told, one entry per thing, with the state before and after. */
async function shared(fn: () => unknown) {
  const logged = await told(fn);
  // Each call here adds to one line, whose newest contents are those of the call.
  const found = await listAuditContents(
    actor("owner"),
    ws.own,
    logged[0]!.line,
    { limit: 100, after: null },
  );
  if (found.status !== "ok") throw new Error(found.status);
  const states = found.items.slice(-logged.length);
  return logged.map((it: Logged, i) => ({
    action: it.action,
    kind: it.kind,
    title: it.title,
    place: it.place,
    before: states[i]!.before,
    after: states[i]!.after,
  }));
}

describe("a public page and teamspace", () => {
  it("is told when it begins, changes and ends", async () => {
    const id = await page("Offen", places.site);
    let share = "";
    const begun = await shared(async () => {
      const result = await publish(member(), { kind: "page", id });
      if (result.status !== "published") throw new Error(result.status);
      share = result.share.id;
    });
    expect(begun).toEqual([
      {
        ...{ action: "shared", kind: "page", title: "Offen" },
        place: places.site,
        before: null,
        after: { public: "link", searchable: false },
      },
    ]);
    const changed = await shared(() =>
      ran(
        changePublicShare(member(), share, { version: 1, searchable: true }),
        "changed",
      ),
    );
    expect(changed[0]!.before).toEqual({ public: "link", searchable: false });
    expect(changed[0]!.after).toEqual({ public: "link", searchable: true });
    const ended = await shared(() =>
      ran(endPublicShare(member(), share, 2), "ended"),
    );
    expect(ended[0]).toMatchObject({ after: null, title: "Offen" });

    let token = "";
    const domain = await shared(async () => {
      const result = await publish(member(), {
        kind: "teamspace",
        id: places.site,
      });
      if (result.status !== "published") throw new Error(result.status);
      token = result.share.path;
      await setPublicDomain(member(), places.site, "docs.example.org");
    });
    expect(domain.map((it) => it.after)).toEqual([
      { public: "link", searchable: false },
      { public: "domain", domain: "docs.example.org" },
    ]);
    expect(JSON.stringify(domain)).not.toContain(token.split("/").at(-1));
    expect(
      (await shared(() => removePublicDomain(member(), places.site))).map(
        (it) => it.before,
      ),
    ).toEqual([{ public: "domain", domain: "docs.example.org" }]);
    await setPublicDomain(member(), places.site, "docs.example.org");
    const id2 = sql(
      `SELECT id FROM app.public_share WHERE teamspace_id = '${places.site}'`,
    );
    // The domain ends with its share, without a word of its own.
    expect(
      (await shared(() => ran(endPublicShare(member(), id2, 1), "ended"))).map(
        (it) => it.after,
      ),
    ).toEqual([null]);
  });

  it("ends without a word with its page, and rests without one", async () => {
    const moved = await page("Zieht um", places.site);
    const gone = await page("Geht weg", places.site);
    await publish(member(), { kind: "page", id: moved });
    await publish(member(), { kind: "page", id: gone });
    const off = await told(() =>
      ran(
        allowPublicShares(actor("owner"), ws.own, {
          allowed: false,
          version: settingsVersion(),
          confirmed: null,
        }),
        "changed",
      ),
    );
    expect(off.filter((it) => it.action === "shared")).toEqual([]);
    const logged = await told(async () => {
      await ran(
        movePageToPlace(
          member(),
          moved,
          teamspace(places.other),
          versionOf("page", moved),
        ),
        "moved",
      );
      await ran(deletePage(member(), gone, versionOf("page", gone)), "deleted");
    });
    expect(logged.map((it) => it.action).sort()).toEqual(["deleted", "moved"]);
    await ran(
      allowPublicShares(actor("owner"), ws.own, {
        allowed: true,
        version: settingsVersion(),
        confirmed: 0,
      }),
      "changed",
    );
    expect(
      sql(
        `SELECT count(*) FROM app.public_share WHERE page_id IN ('${moved}', '${gone}')`,
      ),
    ).toBe("0");
  });
});

describe("guest links, apps and bases", () => {
  it("is told of guest links, and not of what ends them", async () => {
    const created = await createBoard(member(), teamspace(places.other), {
      name: "Gastbrett",
    });
    if (created.status !== "created") throw new Error(created.status);
    const board = created.board.id;
    let link = "";
    const begun = await shared(async () => {
      const result = await createGuestLink(member(), board);
      if (result.status !== "created") throw new Error(result.status);
      link = sql(
        `SELECT id FROM app.board_guest_link WHERE board_id = '${board}'`,
      );
    });
    expect(begun[0]).toMatchObject({
      ...{ action: "shared", kind: "board", title: "Gastbrett" },
      after: { public: "guests", mayDraw: false },
    });
    const changed = await shared(() =>
      ran(
        changeGuestLink(member(), link, { version: 1, canDraw: true }),
        "changed",
      ),
    );
    expect(changed[0]).toMatchObject({
      before: { mayDraw: false },
      after: { mayDraw: true },
    });
    const ended = await shared(() =>
      ran(endGuestLink(member(), link, 2), "ended"),
    );
    expect(ended[0]!.after).toBeNull();
    await createGuestLink(member(), board);
    const logged = await told(() =>
      ran(deleteBoard(member(), board, versionOf("board", board)), "deleted"),
    );
    expect(logged.map((it) => it.action)).toEqual(["deleted"]);
    expect(
      await told(() =>
        ran(
          restoreBoard(
            member(),
            board,
            versionOf("board", board),
            teamspace(places.site),
          ),
          "restored",
        ),
      ),
    ).toEqual([expect.objectContaining({ action: "restored" })]);
  });

  it("is told of public apps and of bases on public pages", async () => {
    const app = randomUUID();
    const table = randomUUID();
    const base = randomUUID();
    admin(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws.own}', 'Bestand');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${ws.own}', 'base', '${ids.member}', ${role("project_manager")});
INSERT INTO app.base_table_with_trash (id, workspace_id, base_id, name, position) VALUES ('${table}', '${ws.own}', '${base}', 'Teile', 1);
INSERT INTO app.base_app (id, workspace_id, base_id, name, position) VALUES ('${app}', '${ws.own}', '${base}', 'Annahme', 1);
INSERT INTO app.base_app_version (app_id, workspace_id, base_id, number, document, views, shown)
  VALUES ('${app}', '${ws.own}', '${base}', 1, '{}', '{}', '{}');`);
    const asMember = (statement: string) => () =>
      admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.member}', true);
${statement};
COMMIT;`);
    const made = await shared(
      asMember(`INSERT INTO app.base_app_public (app_id, workspace_id, base_id, created_by)
  VALUES ('${app}', '${ws.own}', '${base}', '${ids.member}')`),
    );
    expect(made[0]).toMatchObject({
      ...{ kind: "app", title: "Annahme", place: base },
      after: { public: "app", editLinks: false },
    });
    const limits = await shared(
      asMember(
        `UPDATE app.base_app_public SET edit_links = true WHERE app_id = '${app}'`,
      ),
    );
    expect(limits[0]).toMatchObject({
      before: { editLinks: false },
      after: { editLinks: true },
    });
    expect(
      (
        await shared(
          asMember(`DELETE FROM app.base_app_public WHERE app_id = '${app}'`),
        )
      )[0]!.after,
    ).toBeNull();

    const id = await page("Mit Base", places.other);
    const result = await publish(member(), { kind: "page", id });
    if (result.status !== "published") throw new Error(result.status);
    const entry = randomUUID();
    const shown = await shared(
      asMember(`INSERT INTO app.public_base (id, workspace_id, share_id, place_id, page_id, base_id, table_id, definition, print, created_by)
  VALUES ('${entry}', '${ws.own}', '${result.share.id}', '${places.other}', '${id}', '${base}', '${table}', '{}', 'x', '${ids.member}')`),
    );
    expect(shown[0]).toMatchObject({
      ...{ kind: "page", title: "Mit Base" },
      after: {
        public: "base",
        base: { id: base, name: "Bestand", state: "available" },
      },
    });
    const removed = await shared(
      asMember(`DELETE FROM app.public_base WHERE id = '${entry}'`),
    );
    expect(removed[0]!.after).toBeNull();
    asMember(`INSERT INTO app.public_base (workspace_id, share_id, place_id, page_id, base_id, table_id, definition, print, created_by)
  VALUES ('${ws.own}', '${result.share.id}', '${places.other}', '${id}', '${base}', '${table}', '{}', 'x', '${ids.member}')`)();
    // It goes with the share.
    expect(
      (await shared(() => endPublicShare(member(), result.share.id, 1))).map(
        (it) => it.kind,
      ),
    ).toEqual(["page"]);
  });
});

describe("what comes back to another place", () => {
  it("is restored and not moved besides", async () => {
    const task = await createTask(member(), places.project, {
      title: "Zurück",
    });
    if (task.status !== "created") throw new Error(task.status);
    const taskId = task.task.id;
    const file = randomUUID();
    admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, teamspace_id, name) VALUES ('${file}', '${ws.own}', '${places.site}', 'Rück.txt');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  VALUES ('${file}', '${ws.own}', 1, 'Rück.txt', 'text/plain', 0, repeat('0', 64), '${createStorageKey()}');
COMMIT;`);
    await ran(
      deleteTask(member(), taskId, versionOf("task", taskId)),
      "deleted",
    );
    await ran(deleteFiles(member(), [file]), "deleted");
    const logged = await told(async () => {
      await ran(
        restoreTask(member(), taskId, versionOf("task", taskId), places.second),
        "restored",
      );
      await ran(
        restoreFiles(member(), [file], teamspace(places.other)),
        "restored",
      );
    });
    expect(logged.map((it) => [it.action, it.kind])).toEqual([
      ["restored", "task"],
      ["restored", "file"],
    ]);
  });
});
