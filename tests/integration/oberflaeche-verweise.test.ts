import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { formOf, postForm, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Links between pages, tasks and projects on their pages in the interface.
const run = randomBytes(4).toString("hex");
const ids = {
  manager: randomUUID(),
  editor: randomUUID(),
  reader: randomUUID(),
};
type Name = keyof typeof ids;
const cookies = {} as Record<Name, string>;
const token = createApiTokenValue();
const ws = randomUUID();
const open = randomUUID();
const closed = randomUUID(); // only the manager sees it
const type = randomUUID();
const plan = `Plan${run}`;
const secret = `Geheim${run}`;
const pages = {} as Record<"plan" | "secret" | "gone", string>;
let task = "";

const api = async (method: string, url: string, body?: object) => {
  const response = await fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${token.token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  expect(response.ok, text).toBe(true);
  return text;
};
const create = async (url: string, body: object) =>
  (JSON.parse(await api("POST", url, body)) as { id: string }).id;

const taskPath = () => `/workspaces/${ws}/projekte/${open}/aufgaben/${task}`;
const pagePath = (id: string) =>
  `/workspaces/${ws}/projekte/${open}/dokumentation/${id}`;

async function view(who: Name, path: string): Promise<string> {
  const response = await fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
  });
  expect(response.status).toBe(200);
  return response.text();
}
const send = async (
  path: string,
  html: string,
  control: string,
  entered: Entered = {},
) =>
  (
    await postForm(
      path,
      cookies.editor,
      formOf(html, `data-control="${control}"`),
      entered,
    )
  ).text();
/** The section with the links, without the rest of the page. */
const links = (html: string) =>
  html.match(/<section[^>]*data-links=[\s\S]*?<\/h3>[\s\S]*/)?.[0] ?? "";

beforeAll(async () => {
  const secretKey = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const names = Object.keys(ids) as Name[];
  const sessions = names.map((n) => {
    const value = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secretKey)
      .update(value)
      .digest("base64");
    cookies[n] =
      `buketz.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const at = (project: string, n: Name, key: string) =>
    `('${project}', '${ws}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-ovw-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Ovw ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${ws}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${open}', '${ws}', 'Offen'), ('${closed}', '${ws}', 'Verschlossen');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    at(open, "manager", "project_manager"),
    at(closed, "manager", "project_manager"),
    at(open, "editor", "project_editor"),
    at(open, "reader", "project_viewer"),
  ].join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position, active) VALUES ('${type}', '${ws}', 'Art', 2, true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix)
  VALUES ('${ids.manager}', 'ovw ${run}', '${token.hash}', '${token.displayPrefix}');`,
  );
  expect(out).not.toContain("ERROR");

  const page = (title: string, project: string) =>
    create(`/api/v1/projects/${project}/pages`, { title, type, content: "" });
  pages.plan = await page(plan, open);
  pages.secret = await page(secret, closed);
  pages.gone = await page(`Weg${run}`, open);
  task = await create(`/api/v1/projects/${open}/tasks`, {
    title: `Arbeit${run}`,
    description: "",
  });
  await api("PUT", `/api/v1/tasks/${task}/links/page/${pages.secret}`);
});

afterAll(() => {
  psql("postgres", `DELETE FROM app.workspace WHERE id = '${ws}'`);
  psql(
    "postgres",
    `DELETE FROM app.auth_user WHERE id IN (${Object.values(ids)
      .map((id) => `'${id}'`)
      .join(",")})`,
  );
});

describe("links in the interface", () => {
  it("links a page at the task, which then shows at the page", async () => {
    const found = await send(
      taskPath(),
      await view("editor", taskPath()),
      "link-search",
      { query: plan },
    );
    await send(taskPath(), found, `add-link-${pages.plan}`);

    const atTask = links(await view("editor", taskPath()));
    expect(atTask).toContain(plan);
    expect(atTask).toContain("von Hand verknüpft");
    const atPage = await view("editor", pagePath(pages.plan));
    expect(atPage).toContain(`Arbeit${run}`);
    expect(atPage).toContain("von Hand verknüpft");
  });

  it("counts hidden targets and never names them", async () => {
    for (const who of ["editor", "reader"] as const) {
      const html = await view(who, taskPath());
      expect(html).toContain("1 Verweis ohne Zugriff");
      expect(html).not.toContain(secret);
    }
    const found = await send(
      taskPath(),
      await view("editor", taskPath()),
      "link-search",
      { query: secret },
    );
    expect(found).not.toContain(`add-link-${pages.secret}`);
  });

  it("shows a reader the links without a way to change them", async () => {
    for (const path of [taskPath(), pagePath(pages.plan)]) {
      const html = await view("reader", path);
      expect(html).toContain("von Hand verknüpft");
      expect(html).not.toContain('data-control="link-search"');
      expect(html).not.toContain('data-control="remove-link-');
    }
  });

  it("says Gelöscht only for what is gone for good", async () => {
    const source = await create(`/api/v1/projects/${open}/pages`, {
      title: `Quelle${run}`,
      type,
      content: `::bookmark[x]{page="${pages.gone}"}\n\n::bookmark[y]{page="${pages.secret}"}`,
    });
    const read = () => api("GET", `/api/v1/pages/${source}/content`);
    psql("postgres", `DELETE FROM app.page WHERE id = '${pages.gone}'`);
    const text = await read();
    expect(text).toContain("Gelöscht");
    expect(text).not.toContain("Keine Berechtigung");
    const asReader = await view("reader", pagePath(source));
    expect(asReader).toContain("Keine Berechtigung");
    expect(asReader).toContain("Gelöscht");
    expect(asReader).not.toContain(secret);
  });

  it("shows a named task with its current title and status only to who sees it", async () => {
    const target = await create(`/api/v1/projects/${closed}/tasks`, {
      title: `Vorher${run}`,
      description: "",
    });
    const source = await create(`/api/v1/projects/${open}/pages`, {
      title: `Nennung${run}`,
      type,
      content: `Siehe :ref[x]{task="${target}"}.`,
    });
    psql(
      "postgres",
      `UPDATE app.task SET title = 'Nachher${run}' WHERE id = '${target}'`,
    );

    const asManager = await view("manager", pagePath(source));
    expect(asManager).toContain(`Nachher${run}`);
    expect(asManager).toContain('data-status="gray" data-mark="open">Offen<');
    const asReader = await view("reader", pagePath(source));
    expect(asReader).toContain("Keine Berechtigung");
    expect(asReader).not.toContain(`Nachher${run}`);
    expect(asReader).not.toContain("data-status");
    const markdown = await api("GET", `/api/v1/pages/${source}/content`);
    expect(markdown).not.toContain("Offen");
  });
});
