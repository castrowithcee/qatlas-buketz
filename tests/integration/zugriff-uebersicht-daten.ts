import { randomBytes, randomUUID } from "node:crypto";
import { expect } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { createApiTokenValue } from "@/lib/tokens/token";
import { psql, psqlSession } from "./stack";

// The team whose access the tests review. Everything is made and removed with SQL.

const run = randomBytes(4).toString("hex");
const names = [
  "owner",
  "admin", // of the workspace, viewer of the project and manager of the teamspace
  "noTotp", // as the admin, without a second factor
  "direct", // editor of the project and nothing else
  "grouped", // in the project through a group alone
  "both", // viewer of the project itself, editor through a group
  "twice", // in the project through two groups
  "head", // leads the group that is responsible for the teamspace, and the one of the managers in the base
  "special", // has a role of the workspace itself in the project
  "reader", // has nothing but a shared page
  "user", // has nothing but an app
  "locked", // editor of the project, locked
  "anna", // has a personal area with a project
  "friend", // member without any access
  "guest", // of the workspace, viewer of the project
  "fresh", // guest who was only just invited
  "ofAnna", // guest who is only in the personal area
  "ofHidden", // guest in the place that the admin does not see
  "outsider", // owner of the other workspace
  "instance", // instance admin without a membership
] as const;
export type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
export const ids = byName(() => randomUUID());
export const tokens = byName(() => ({
  id: randomUUID(),
  ...createApiTokenValue(),
}));
/** Restricted to the project, of the owner. */
export const single = { id: randomUUID(), ...createApiTokenValue() };
export const actor = (n: Name): Actor => ({ accountId: ids[n] });
export const agent = (n: Name): Actor => ({
  accountId: ids[n],
  tokenId: tokens[n].id,
});
export const nameOf = (id: string) => names.find((n) => ids[n] === id);

const uuids = <N extends string>(...keys: N[]) =>
  Object.fromEntries(keys.map((key) => [key, randomUUID()])) as Record<
    N,
    string
  >;
export const ws = uuids("own", "other", "large");
export const place = uuids(
  "project",
  "archived",
  "deleted",
  "hidden", // only owners and ofHidden
  "teamspace",
  "base",
  "area", // personal, of anna
  "own", // project in it
  "foreign", // of the other workspace
);
/** What the owner sees. */
export const TEAM = [
  "archived",
  "base",
  "hidden",
  "project",
  "teamspace",
] as const satisfies (keyof typeof place)[];
export const group = uuids("editors", "viewers", "stewards", "managers");
export const page = uuids(
  "open", // in the teamspace, shared
  "below", // in the project, shared with a group
  "gone", // shared and in the trash
  "secret", // in the hidden place, shared and public
  "own", // in the personal area
);
export const app = uuids("portal", "plain", "draft", "gone");
export const board = randomUUID();
export const link = uuids("teamspace", "page", "secret", "board", "expired");
export const secretOf = { teamspace: "", page: "" };
/** Nothing that an admin is told may contain it. */
export const SECRET = `Geheimsache${run}`;
export const PRIVATE = `Privatsache${run}`;

export const sql = (text: string) => psql("postgres", text);
export const admin = (text: string) => {
  const out = psqlSession("postgres", text);
  expect(out).not.toMatch(/ERROR|FATAL/);
  return out;
};
export const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
export const inPlace = (at: string, account: string, roleSql: string) =>
  `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT id, workspace_id, kind, '${account}', ${roleSql} FROM app.place WHERE id = '${at}';`;
const inGroup = (id: string, account: string, lead = false) =>
  `INSERT INTO app.account_group_member (group_id, workspace_id, user_id, lead) VALUES ('${id}', '${ws.own}', '${account}', ${lead});`;
const groupIn = (at: string, id: string, key: string, responsible = false) =>
  `INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id, responsible)
  SELECT id, workspace_id, kind, '${id}', ${role(key)}, ${responsible} FROM app.place WHERE id = '${at}';`;
export const newPage = (id: string, at: string, title: string) => `BEGIN;
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id)
    SELECT '${id}', '${ws.own}', '${at}', 1 + (SELECT count(*) FROM app.page), '${title}', id
      FROM app.page_type WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 1
  RETURNING id, workspace_id, title, type_id)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, 1, title, type_id, '' FROM added;
COMMIT;`;
export const share = (
  id: string,
  holder: "user_id" | "group_id",
  who: string,
  key: string,
  subpages = false,
) =>
  `INSERT INTO app.page_share (id, page_id, place_id, workspace_id, ${holder}, role_id, subpages)
  SELECT gen_random_uuid(), id, place_id, workspace_id, '${who}', ${role(key)}, ${subpages} FROM app.page WHERE id = '${id}';`;
const newApp = (id: string, name: string, published = true) =>
  `INSERT INTO app.base_app (id, workspace_id, base_id, name, position) VALUES ('${id}', '${ws.own}', '${place.base}', '${name}', 1);
${
  published
    ? `INSERT INTO app.base_app_version (app_id, workspace_id, base_id, number, document, views, shown)
  VALUES ('${id}', '${ws.own}', '${place.base}', 1, '{}', '{}', '[]');`
    : ""
}`;
export const grant = (
  id: string,
  holder: "user_id" | "group_id" | "invitation_id",
  who: string,
  level: "view" | "edit",
) =>
  `INSERT INTO app.base_app_access (id, workspace_id, base_id, app_id, ${holder}, level)
  VALUES (gen_random_uuid(), '${ws.own}', '${place.base}', '${id}', '${who}', '${level}');`;
export const invitation = (
  name: string,
  expires: string,
  { id = randomUUID(), key = "guest", accepted = false } = {},
) =>
  `INSERT INTO app.invitation (id, email, name, token_hash, expires_at, accepted_at, workspace_id, role_id)
  VALUES ('${id}', '${name.toLowerCase()}-${run}@buketz.test', '${name}', encode(sha256('${id}'::bytea), 'hex'), ${expires},
          ${accepted ? "now()" : "NULL"}, '${ws.own}', ${role(key)});`;
export const invited = {
  open: randomUUID(),
  member: randomUUID(),
  app: randomUUID(),
};

export function setUp(): void {
  const confirmed = names.filter((n) => n !== "noTotp");
  const checker = randomUUID();
  secretOf.teamspace = randomBytes(24).toString("hex");
  secretOf.page = randomBytes(24).toString("hex");
  const publicShare = (
    id: string,
    at: string,
    pageId: string | null,
    token: string,
  ) =>
    `INSERT INTO app.public_share (id, workspace_id, place_id, page_id, token)
  VALUES ('${id}', '${ws.own}', '${at}', ${pageId ? `'${pageId}'` : "NULL"}, '${token}');`;
  const member = (n: Name, key: string) =>
    `('${ws.own}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n.toLowerCase()}-zugriff-${run}@buketz.test', true, ${n !== "noTotp"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${confirmed.map((n) => `('s', 'b', '${ids[n]}', true)`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}');
INSERT INTO app.workspace (id, name) VALUES
  ('${ws.own}', 'Zugriff 1 ${run}'), ('${ws.other}', 'Zugriff 2 ${run}'), ('${ws.large}', 'Zugriff 3 ${run}');
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${tokens[n].id}', '${ids[n]}', 'Agent', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${single.id}', '${ids.owner}', 'Ort', '${single.hash}', '${single.displayPrefix}', '{}', '{${place.project}}');
INSERT INTO app.role (id, workspace_id, key, name, level) VALUES ('${checker}', '${ws.own}', 'pruefer', 'Prüfer', 'project');
INSERT INTO app.role_permission (role_id, permission) VALUES
  ('${checker}', 'project.view'), ('${checker}', 'project.comment'), ('${checker}', 'project.history');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${member("owner", "owner")}, ${member("admin", "admin")}, ${member("noTotp", "admin")},
  ${(["direct", "grouped", "both", "twice", "head", "special", "reader", "user", "locked", "anna", "friend"] as const).map((n) => member(n, "member")).join(",")},
  ${(["guest", "fresh", "ofAnna", "ofHidden"] as const).map((n) => member(n, "guest")).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("owner")});
INSERT INTO app.project (id, workspace_id, name, archived_at) VALUES
  ('${place.project}', '${ws.own}', 'Projekt', NULL), ('${place.archived}', '${ws.own}', 'Archiv', now()),
  ('${place.deleted}', '${ws.own}', 'Weg', NULL), ('${place.hidden}', '${ws.own}', '${SECRET}', NULL),
  ('${place.foreign}', '${ws.other}', 'Fremd', NULL);
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${place.teamspace}', '${ws.own}', 'Handbuch');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${place.base}', '${ws.own}', 'Lager');
INSERT INTO app.account_group (id, workspace_id, name) VALUES
  ('${group.editors}', '${ws.own}', 'Bearbeitung'), ('${group.viewers}', '${ws.own}', 'Einsicht'),
  ('${group.stewards}', '${ws.own}', 'Pflege'), ('${group.managers}', '${ws.own}', 'Verwaltung');
${inGroup(group.editors, ids.grouped)}
${inGroup(group.editors, ids.both)}
${inGroup(group.editors, ids.twice)}
${inGroup(group.viewers, ids.twice)}
${inGroup(group.stewards, ids.head, true)}
${inGroup(group.managers, ids.head, true)}
${groupIn(place.project, group.editors, "project_editor")}
${groupIn(place.project, group.viewers, "project_viewer")}
${groupIn(place.teamspace, group.stewards, "project_commenter", true)}
${groupIn(place.base, group.managers, "project_manager", true)}
${inPlace(place.project, ids.direct, role("project_editor"))}
${inPlace(place.archived, ids.direct, role("project_viewer"))}
${inPlace(place.deleted, ids.direct, role("project_viewer"))}
${inPlace(place.project, ids.admin, role("project_viewer"))}
${inPlace(place.teamspace, ids.admin, role("project_manager"))}
${inPlace(place.project, ids.both, role("project_viewer"))}
${inPlace(place.project, ids.special, `'${checker}'`)}
${inPlace(place.project, ids.locked, role("project_editor"))}
${inPlace(place.project, ids.guest, role("project_viewer"))}
${inPlace(place.hidden, ids.ofHidden, role("project_viewer"))}
${inPlace(place.foreign, ids.outsider, role("project_manager"))}
INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${place.deleted}', '${ws.own}', 'project');
${newPage(page.open, place.teamspace, "Leitfaden")}
${newPage(page.below, place.project, "Ablauf")}
${newPage(page.gone, place.teamspace, "Entwurf")}
${newPage(page.secret, place.hidden, `${SECRET} Seite`)}
${share(page.open, "user_id", ids.reader, "project_viewer", true)}
${share(page.below, "group_id", group.stewards, "project_editor")}
${share(page.gone, "user_id", ids.reader, "project_viewer")}
${share(page.secret, "user_id", ids.reader, "project_viewer")}
UPDATE app.page SET deleted_at = now(), deleted_with = id WHERE id = '${page.gone}';
${invitation("Offen", "now() + interval '1 day'", { id: invited.open })}
${invitation("Mitglied", "now() + interval '1 day'", { id: invited.member, key: "member" })}
${invitation("App", "now() + interval '1 day'", { id: invited.app })}
${invitation("Abgelaufen", "now() - interval '1 minute'")}
${invitation("Angenommen", "now() + interval '1 day'", { accepted: true })}
${newApp(app.portal, "Portal")}
${newApp(app.plain, "Nur in der Base")}
${newApp(app.draft, "Unfertig", false)}
${newApp(app.gone, "Alt")}
${grant(app.portal, "user_id", ids.user, "edit")}
${grant(app.portal, "group_id", group.viewers, "view")}
${grant(app.portal, "invitation_id", invited.app, "view")}
${grant(app.draft, "user_id", ids.user, "view")}
${grant(app.gone, "user_id", ids.user, "view")}
UPDATE app.base_app SET deleted_at = now() WHERE id = '${app.gone}';
INSERT INTO app.base_app_public (app_id, workspace_id, base_id) VALUES ('${app.portal}', '${ws.own}', '${place.base}');
${publicShare(link.teamspace, place.teamspace, null, secretOf.teamspace)}
${publicShare(link.page, place.project, page.below, secretOf.page)}
${publicShare(link.secret, place.hidden, page.secret, randomBytes(24).toString("hex"))}
INSERT INTO app.board (id, workspace_id, place_id, name) VALUES ('${board}', '${ws.own}', '${place.project}', 'Skizze');
INSERT INTO app.board_guest_link (id, workspace_id, place_id, board_id, secret_hash, may_draw, expires_at) VALUES
  ('${link.board}', '${ws.own}', '${place.project}', '${board}', encode(sha256('${link.board}'::bytea), 'hex'), true, now() + interval '1 day'),
  ('${link.expired}', '${ws.own}', '${place.project}', '${board}', encode(sha256('${link.expired}'::bytea), 'hex'), false, now() - interval '1 minute');
BEGIN;
INSERT INTO app.personal (id, workspace_id, owner_id) VALUES ('${place.area}', '${ws.own}', '${ids.anna}');
SELECT set_config('buketz.acting_account', '${ids.anna}', true) \\g /dev/null
SELECT app.create_own_project('${ws.own}', '${place.own}', '${PRIVATE} Projekt') \\g /dev/null
COMMIT;
${newPage(page.own, place.area, `${PRIVATE} Seite`)}
${inPlace(place.area, ids.ofAnna, role("project_viewer"))}
${inPlace(place.own, ids.ofAnna, role("project_editor"))}
UPDATE app.auth_user SET locked_at = now() WHERE id = '${ids.locked}';`);
}

export function tearDown(): void {
  const accounts = Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",");
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}', '${ws.large}');
DELETE FROM app.auth_user WHERE id IN (${accounts}) OR email LIKE 'menge-%-${run}@buketz.test';`);
}
/** Address of an account of the large workspace. */
export const manyEmail = (n: string) =>
  `'menge-' || ${n} || '-${run}@buketz.test'`;
