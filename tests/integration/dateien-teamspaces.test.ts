import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStorageKey } from "@/lib/storage";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, filesScanned, psql, psqlSession } from "./stack";

// Files of a teamspace against the running stack. Two members, a member of a project only, an
// account outside every workspace and one of another workspace.
const run = randomBytes(4).toString("hex");
const names = ["editor", "viewer", "project", "stranger", "foreign"] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
/** Of the editor, restricted to the project. */
const restricted = createApiTokenValue();
const workspace = randomUUID();
const other = randomUUID();
const project = randomUUID();
const teamspace = randomUUID();
const task = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

// Put together here, so that no scanner takes this file for the test file.
const EICAR = [
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$",
  "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
  "$H+H*",
].join("");

const filesUrl = `/api/v1/teamspaces/${teamspace}/files`;
const fileUrl = (id: string) => `/api/v1/files/${id}`;
const changesUrl = `/api/v1/workspaces/${workspace}/changes`;

const send = (
  token: string,
  method: string,
  url: string,
  body?: string,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body,
  });
async function ok<T>(request: Promise<Response>, status = 200): Promise<T> {
  const response = await request;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
type FileInfo = {
  id: string;
  name: string;
  projectId: string | null;
  teamspaceId: string | null;
  scanStatus: string;
};
type Entry = { type: string; id: string; teamspaceId?: string; kind: string };
const get = <T = FileInfo>(who: Name, url: string) =>
  ok<T>(send(tokens[who].token, "GET", url));
const upload = (name: string, content: string, who: Name = "editor") =>
  send(tokens[who].token, "POST", `${filesUrl}?name=${name}`, content);
const addVersion = (id: string, content: string, who: Name = "editor") =>
  send(tokens[who].token, "POST", `${fileUrl(id)}/versions`, content, {
    "If-Match": "1",
  });
const status = async (token: string, url: string) =>
  (await send(token, "GET", url)).status;
const listed = async (who: Name) =>
  (await get<{ data: FileInfo[] }>(who, `${filesUrl}?limit=100`)).data.map(
    ({ name }) => name,
  );
const found = async (who: Name) =>
  (
    await get<{ data: { id: string; place: { id: string } }[] }>(
      who,
      `/api/v1/search?q=Plan&kind=file&workspace=${workspace}`,
    )
  ).data.map(({ id, place }) => [id, place.id]);
const position = async () =>
  (await get<{ nextCursor: string }>("viewer", changesUrl)).nextCursor;
const since = async (cursor: string, who: Name) =>
  (await get<{ data: Entry[] }>(who, `${changesUrl}?after=${cursor}`)).data
    .filter(({ type }) => type === "file")
    .map(({ id, teamspaceId, kind }) => ({ id, teamspaceId, kind }));

let file: FileInfo;
let start: string;

beforeAll(async () => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-teamdatei-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'teamdatei', '${tokens[n].hash}', 'p')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Teamdateien ${run}'), ('${other}', 'Fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${workspace}', '${ids.editor}', ${role("member")}),
  ('${workspace}', '${ids.viewer}', ${role("member")}),
  ('${workspace}', '${ids.project}', ${role("member")}),
  ('${other}', '${ids.foreign}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'P');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${workspace}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${workspace}', '${ids.project}', ${role("project_manager")});
BEGIN;
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${workspace}', 'T');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${teamspace}', '${workspace}', 'teamspace', '${ids.editor}', ${role("project_editor")}),
  ('${teamspace}', '${workspace}', 'teamspace', '${ids.viewer}', ${role("project_viewer")});
COMMIT;
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${ids.editor}', 'eng', '${restricted.hash}', 'p', '{}', ARRAY['${project}']::uuid[]);
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${project}', '${workspace}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${workspace}', 'T', (SELECT id FROM app.task_status WHERE workspace_id = '${workspace}' LIMIT 1) FROM assigned;`,
  );
  expect(out).not.toContain("ERROR");
  start = await position();
  file = await ok<FileInfo>(upload("Plan.txt", "Inhalt"), 201);
  await filesScanned(workspace);
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${workspace}', '${other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
DELETE FROM app.file_finding WHERE workspace_id = '${workspace}';
INSERT INTO app.job (type) VALUES ('files.cleanup');`,
  );
  expect(out).toBe("");
});

describe("files of a teamspace", () => {
  it("are read by its members and uploaded by who may edit", async () => {
    expect(file).toMatchObject({ projectId: null, teamspaceId: teamspace });
    expect(await listed("viewer")).toEqual(["Plan.txt"]);
    expect(await found("viewer")).toEqual([[file.id, teamspace]]);
    const content = await send(
      tokens.viewer.token,
      "GET",
      `${fileUrl(file.id)}/content`,
    );
    expect(await content.text()).toBe("Inhalt");
    expect((await upload("x.txt", "x", "viewer")).status).toBe(403);
    expect((await addVersion(file.id, "x", "viewer")).status).toBe(403);
    expect(await since(start, "viewer")).toEqual([
      { id: file.id, teamspaceId: teamspace, kind: "upsert" },
    ]);
  });

  it("are found by a part of their name, % and _ standing for themselves", async () => {
    const names = async (name: string) =>
      (
        await get<{ data: FileInfo[] }>(
          "viewer",
          `${filesUrl}/search?name=${encodeURIComponent(name)}`,
        )
      ).data.map((found) => found.name);
    expect(await names("lAn.t")).toEqual(["Plan.txt"]);
    for (const none of ["%", "_", "\\", "nichts"]) {
      expect(await names(none), none).toEqual([]);
    }
    expect(await status(tokens.viewer.token, `${filesUrl}/search?name=`)).toBe(
      400,
    );
  });

  it("do not exist for anybody else or for a token of a project", async () => {
    for (const token of [
      tokens.project.token,
      tokens.stranger.token,
      tokens.foreign.token,
      restricted.token,
    ]) {
      for (const url of [
        filesUrl,
        `${filesUrl}/search?name=Plan`,
        fileUrl(file.id),
        `${fileUrl(file.id)}/content`,
      ]) {
        expect(await status(token, url), url).toBe(404);
      }
      expect(
        (await send(token, "POST", `${filesUrl}?name=x.txt`, "x")).status,
      ).toBe(404);
    }
    expect(await since(start, "project")).toEqual([]);
    expect(await found("project")).toEqual([]);
  });

  it("cannot be attached to a task", async () => {
    const refused = await ok<{ error: { message: string } }>(
      send(
        tokens.editor.token,
        "POST",
        `/api/v1/tasks/${task}/attachments`,
        JSON.stringify({ file: file.id }),
        { "Content-Type": "application/json" },
      ),
      400,
    );
    expect(refused.error.message).toBe(
      "The file must lie in a project of the task.",
    );
  });

  it("show a pending or blocked upload to the uploader alone", async () => {
    const pending = randomUUID();
    const key = createStorageKey();
    // As an upload waiting for the scanner, which the worker leaves alone for a while.
    psql(
      "postgres",
      `WITH added AS (
  INSERT INTO app.file (id, workspace_id, teamspace_id, name, created_by, only_for)
    VALUES ('${pending}', '${workspace}', '${teamspace}', 'Wartet.txt', '${ids.editor}', '${ids.editor}'))
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, created_by, scan_state, scan_tried_at)
  VALUES ('${pending}', '${workspace}', 1, 'Wartet.txt', 'text/plain', 0, repeat('0', 64), '${key}', '${ids.editor}', 'pending', now())`,
    );
    const blocked = await ok<FileInfo>(upload("Fund.txt", EICAR), 201);
    expect(await listed("viewer")).toEqual(["Plan.txt"]);
    expect(await status(tokens.viewer.token, fileUrl(pending))).toBe(404);
    expect(await get("editor", fileUrl(pending))).toMatchObject({
      scanStatus: "pending",
    });

    const before = await position();
    psql(
      "postgres",
      `SELECT app.record_file_scan('${pending}', 1, 'clean', NULL)`,
    );
    await filesScanned(workspace);
    expect(await listed("viewer")).toEqual(["Plan.txt", "Wartet.txt"]);
    expect(await since(before, "viewer")).toEqual([
      { id: pending, teamspaceId: teamspace, kind: "upsert" },
    ]);
    expect(await status(tokens.viewer.token, fileUrl(blocked.id))).toBe(404);
    expect(
      await status(tokens.editor.token, `${fileUrl(blocked.id)}/content`),
    ).toBe(403);
  });

  it("take nothing while the teamspace is archived and go with it", async () => {
    psql(
      "postgres",
      `UPDATE app.teamspace SET archived_at = now() WHERE id = '${teamspace}'`,
    );
    expect((await upload("Spaet.txt", "x")).status).toBe(409);
    expect((await addVersion(file.id, "x")).status).toBe(409);
    expect(
      await status(tokens.viewer.token, `${fileUrl(file.id)}/content`),
    ).toBe(200);

    // In one transaction, before the worker takes up the contents.
    const out = psqlSession(
      "postgres",
      `BEGIN;
CREATE TEMP TABLE keys ON COMMIT DROP AS SELECT v.storage_key FROM app.file_version v
  JOIN app.file f ON f.id = v.file_id WHERE f.teamspace_id = '${teamspace}';
DELETE FROM app.teamspace WHERE id = '${teamspace}';
SELECT 'left ' || count(*) FROM app.file WHERE teamspace_id = '${teamspace}';
SELECT 'queued ' || (count(*) = (SELECT count(*) FROM keys)) FROM app.file_removal
 WHERE storage_key IN (SELECT storage_key FROM keys);
COMMIT;`,
    );
    expect(out.split("\n")).toEqual(["left 0", "queued true"]);
  });
});
