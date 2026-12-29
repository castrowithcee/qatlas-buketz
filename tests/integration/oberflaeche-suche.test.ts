import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  previewRestoreAction,
  restoreAction,
  restoreTargetsAction,
  takeBackRestoreAction,
} from "@/app/(app)/papierkorb/actions";
import { currentActor } from "@/app/(app)/own-workspaces";
import { listRestoreTargets } from "@/lib/search";
import { baseUrl, compose } from "./stack";
import {
  accounts,
  addPage,
  addTask,
  as,
  literal,
  places,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./suche-daten";

vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/app/(app)/own-workspaces", () => ({ currentActor: vi.fn() }));

// The search and the trash over all places in the browser, and the actions that restore. The
// actions are called directly, up to where they would write: psql-db.ts reads no RETURNING.

const run = randomBytes(4).toString("hex");
const more = {
  gast: randomUUID(), // guest of w1, reads a
  owner: randomUUID(), // of w1, member of no place
  gruppe: randomUUID(), // reads a through a group
  nurb: randomUUID(), // edits b only
};
type Who = Name | keyof typeof more;
const idOf = (who: Who) =>
  who in more
    ? more[who as keyof typeof more]
    : accounts[who as keyof typeof accounts];
/** Projects of w1 that the editor cannot restore into. */
const barred = { readonly: randomUUID(), archived: randomUUID() };
const cookies = {} as Record<Who, string>;
const ids = {} as Record<"near" | "a" | "b" | "x" | "goneA" | "goneB", string>;

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

/** The page as the server renders it, without the comments React puts between texts. */
async function open(who: Who, path: string): Promise<string> {
  const response = await fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
  expect(response.status, `${who} ${path}`).toBe(200);
  return (await response.text()).replaceAll("<!-- -->", "");
}

const hitsOf = (html: string) =>
  [...html.matchAll(/ data-hit="([^"]+)"/g)].map(([, id]) => id!).sort();

/** The number of each tab. */
function countsOf(html: string) {
  const tabs = html.slice(
    html.indexOf('aria-label="Art"'),
    html.indexOf('aria-label="Filter"'),
  );
  return Object.fromEntries(
    [
      ...tabs.matchAll(
        /aria-pressed="(?:true|false)"[^>]*>([^<]+?) *<span[^>]*>([^<]+)<\/span>/g,
      ),
    ].map(([, name, count]) => [name!.trim(), count]),
  );
}

/** The choices of one filter. */
function choicesOf(html: string, filter: string) {
  const filters = html.slice(html.indexOf('aria-label="Filter"'));
  const at = filters.indexOf(`aria-label="${filter}"`);
  expect(at, filter).toBeGreaterThan(-1);
  const menu = filters.slice(at).split('popover="auto"')[0]!;
  return [...menu.matchAll(/class="min-w-0 flex-1 break-words">([^<]+)/g)].map(
    ([, name]) => name!.trim(),
  );
}

/** Moves a task to the trash as the editor. */
const remove = (id: string) =>
  sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${accounts.editor}', true);
UPDATE app.task SET deleted_at = now() - interval '1 minute', deleted_with = id WHERE id = '${id}';
COMMIT;`);

beforeAll(() => {
  setUp();
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const everybody = [...Object.keys(accounts), ...Object.keys(more)] as Who[];
  const sessions = everybody.map((who) => {
    const value = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(value)
      .digest("base64");
    cookies[who] =
      `buketz.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${idOf(who)}')`;
  });
  const group = randomUUID();
  sql(`BEGIN;
INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${Object.entries(more)
    .map(
      ([n, id]) =>
        `('${id}', 'Konto ${n}', '${n}-sucheui-${run}@buketz.test', true)`,
    )
    .join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.w1}', '${more.gast}', ${role("guest")}),
  ('${ws.w1}', '${more.owner}', ${role("owner")}),
  ('${ws.w1}', '${more.gruppe}', ${role("member")}),
  ('${ws.w1}', '${more.nurb}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name, archived_at) VALUES
  ('${barred.readonly}', '${ws.w1}', 'Nurlesen ${run}', NULL),
  ('${barred.archived}', '${ws.w1}', 'Abgelegt ${run}', now());
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${places.a}', '${ws.w1}', 'project', '${more.gast}', ${role("project_viewer")}),
  ('${places.b}', '${ws.w1}', 'project', '${more.nurb}', ${role("project_editor")}),
  ('${barred.readonly}', '${ws.w1}', 'project', '${accounts.editor}', ${role("project_viewer")}),
  ('${barred.archived}', '${ws.w1}', 'project', '${accounts.editor}', ${role("project_editor")});
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.w1}', 'Gruppe ${run}');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws.w1}', '${more.gruppe}');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  VALUES ('${places.a}', '${ws.w1}', 'project', '${group}', ${role("project_viewer")});
COMMIT;`);

  ids.near = addTask({ title: "Sichtfund nah" });
  addTask({ title: "Sichtfund fern", in: ["x"], by: "outsider" });
  ids.a = addTask({ title: "Teilfund a" });
  ids.b = addTask({ title: "Teilfund b", in: ["b"] });
  ids.x = addTask({ title: "Teilfund x", in: ["x"], by: "outsider" });
  addTask({
    title: "<img src=x onerror=alert(1)> Markup",
  });
  addPage({
    title: "Markupseite",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "<script>boese()</script> Markup" }],
      },
    ],
  });
  ids.goneA = addTask({ title: "Wegfund a" });
  ids.goneB = addTask({ title: "Wegfund b", in: ["b"] });
  remove(ids.goneA);
  remove(ids.goneB);
});

afterAll(() => {
  tearDown();
  sql(
    `DELETE FROM app.auth_user WHERE id IN (${Object.values(more).map(literal).join(",")});`,
  );
});

describe("the search page", () => {
  it("shows nothing of a foreign place, in hits, counts or filters", async () => {
    const html = await open("viewer", "/suche?q=Sichtfund");
    expect(hitsOf(html)).toEqual([ids.near]);
    expect(countsOf(html)).toMatchObject({ Alles: "1", Aufgaben: "1" });
    expect(choicesOf(html, "Ort")).toEqual(["Projekt a", "Handbuch"]);
    expect(choicesOf(html, "Workspace")).toEqual([
      expect.stringMatching(/^Eins /),
    ]);
    expect(choicesOf(html, "Person")).not.toContain("Konto outsider");
    for (const name of ["Sichtfund fern", "Projekt x", "Konto outsider"]) {
      expect(html).not.toContain(name);
    }
  });

  it("passes over a foreign place and person in the address", async () => {
    const plain = await open("viewer", "/suche?q=Sichtfund");
    const foreign = await open(
      "viewer",
      `/suche?q=Sichtfund&ort=${places.x}&ort=${places.b}&person=${accounts.outsider}&workspace=${ws.other}`,
    );
    expect(hitsOf(foreign)).toEqual(hitsOf(plain));
    expect(countsOf(foreign)).toEqual(countsOf(plain));
    for (const name of ["Projekt x", "Projekt b", "Konto outsider", "Fremd "]) {
      expect(foreign).not.toContain(name);
    }
  });

  it("shows each account its own hits under a shared address", async () => {
    const path = `/suche?q=Teilfund&titel=1&ort=${places.a}`;
    for (const [who, expected] of [
      ["editor", [ids.a]],
      ["viewer", [ids.a]],
      ["nurb", [ids.b]], // a is not visible, so that filter does not apply
      ["outsider", [ids.x]],
      ["stranger", []],
    ] as const) {
      expect(hitsOf(await open(who, path)), who).toEqual(expected);
    }
  });

  it("names only the persons of the filter, not those who could be chosen", async () => {
    const plain = await open("gast", "/suche");
    expect(choicesOf(plain, "Person")).toEqual([]);
    for (const name of ["editor", "gruppe", "owner"] as const) {
      expect(plain).not.toContain(`Konto ${name}`);
      expect(
        await open("gast", `/suche?person=${accounts[name]}`),
        name,
      ).toContain(`Konto ${name}`);
    }
  });

  it("delivers term, title and content with HTML as text", async () => {
    const html = await open("editor", "/suche?q=Markup");
    expect(hitsOf(html)).toHaveLength(2);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&lt;script&gt;boese()&lt;/script&gt;");
    const typed = await open(
      "editor",
      `/suche?q=${encodeURIComponent("<i>Markup")}`,
    );
    expect(typed).toContain('value="&lt;i&gt;Markup"');
    for (const page of [html, typed]) {
      for (const raw of ["<img src=x", "<script>boese", "<i>Markup"]) {
        expect(page).not.toContain(raw);
      }
    }
  });
});

describe("the page of the trash", () => {
  it("shows a reader nothing", async () => {
    const html = await open("viewer", "/papierkorb");
    expect(hitsOf(html)).toEqual([]);
    expect(html).toContain("Der Papierkorb ist leer");
    expect(html).not.toContain("Wegfund");
  });

  it("tells who may edit the title, the days left and who deleted", async () => {
    const html = await open("editor", "/papierkorb");
    expect(hitsOf(html)).toEqual([ids.goneA, ids.goneB].sort());
    expect(html).toContain("Wegfund a");
    expect(html).toContain("Noch 30 Tage");
    expect(html).toContain("Gelöscht von Konto editor, ");
  });

  it("narrows down to a place", async () => {
    const html = await open("editor", `/papierkorb?ort=${places.b}`);
    expect(hitsOf(html)).toEqual([ids.goneB]);
  });
});

describe("restoring from the trash", () => {
  const actAs = (who: Name) =>
    vi.mocked(currentActor).mockResolvedValue(as(who));
  const input = (targetId?: string) => ({
    kind: "task" as const,
    id: ids.goneA,
    workspaceId: ws.w1,
    version: Number(
      sql(`SELECT version FROM app.task WHERE id = '${ids.goneA}';`),
    ),
    ...(targetId && { targetId }),
  });

  it("offers the places in use in which the account may edit", async () => {
    const names = async (who: Name, workspace: string) =>
      (await listRestoreTargets(as(who), workspace)).map(({ name }) => name);
    expect(await names("editor", ws.w1)).toEqual([
      "Handbuch",
      "Projekt a",
      "Projekt b",
    ]);
    expect(await names("viewer", ws.w1)).toEqual([]);
    expect(await names("editor", ws.other)).toEqual([]);
    actAs("editor");
    expect(await restoreTargetsAction(ws.w1)).toHaveLength(3);
    expect(await restoreTargetsAction("keine-id")).toBeNull();
  });

  it("refuses a foreign, archived or read-only target without naming it", async () => {
    actAs("editor");
    for (const target of [places.x, barred.archived, barred.readonly]) {
      for (const action of [previewRestoreAction, restoreAction]) {
        const answer = await action(input(target));
        expect(answer).toMatchObject({ status: "refused" });
        expect(JSON.stringify(answer)).not.toMatch(
          /Projekt x|Abgelegt|Nurlesen/,
        );
      }
    }
    expect(
      sql(
        `SELECT deleted_at IS NOT NULL FROM app.task WHERE id = '${ids.goneA}';`,
      ),
    ).toBe("t");
  });

  it("previews the former and another place", async () => {
    actAs("editor");
    for (const target of [places.a, places.b]) {
      expect(await previewRestoreAction(input(target))).toMatchObject({
        status: "preview",
        below: 0,
      });
    }
  });

  it("refuses somebody who only reads", async () => {
    actAs("viewer");
    expect(await restoreAction(input())).toMatchObject({
      status: "refused",
      gone: true,
    });
    const shown = { kind: "task" as const, id: ids.a, version: 1 };
    expect(await takeBackRestoreAction(shown)).toMatchObject({ ok: false });
    expect(
      sql(`SELECT deleted_at IS NULL FROM app.task WHERE id = '${ids.a}';`),
    ).toBe("t");
  });
});
