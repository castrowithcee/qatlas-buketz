import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// Chips and cards in the output of pages: own targets with the reader's rights, foreign ones from the
// stored preview of the web server of compose.ci.yaml.
const run = randomBytes(4).toString("hex");
const siteUrl = `http://127.0.0.1:${process.env.CI_SITE_PORT ?? "8091"}`;
const foreign = `http://linkvorschau-site/page?run=${run}`;
const unreachable = `http://linkvorschau-site/nothing?run=${run}`;
const commented = `http://linkvorschau-site/page?run=${run}-comment`;

// reader sees the open project only.
const names = ["manager", "reader"] as const;
type Name = (typeof names)[number];
const ids = { manager: randomUUID(), reader: randomUUID() };
const tokens = {
  manager: createApiTokenValue(),
  reader: createApiTokenValue(),
};
const ws = randomUUID();
const open = randomUUID();
const closed = randomUUID();
const type = randomUUID();

const get = (url: string, who: Name = "manager") =>
  fetch(new URL(url, baseUrl), {
    headers: { Authorization: `Bearer ${tokens[who].token}` },
  });
const send = (
  method: "POST" | "PUT",
  url: string,
  body: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens.manager.token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
      ...headers,
    },
    body: JSON.stringify(body),
  });
async function created(url: string, body: object): Promise<string> {
  const response = await send("POST", url, body);
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(201);
  return answer.id;
}
const page = (title: string, project: string, content = "") =>
  created(`/api/v1/projects/${project}/pages`, { title, type, content });
const contentOf = async (id: string, format: string, who?: Name) => {
  const response = await get(
    `/api/v1/pages/${id}/content?format=${format}`,
    who,
  );
  const body = await response.text();
  expect(response.status, body).toBe(200);
  return { body, revision: response.headers.get("etag")! };
};

type Seen = { path: string };
const siteLog = async () =>
  ((await (await fetch(`${siteUrl}/_log`)).json()) as Seen[]).filter((seen) =>
    seen.path.includes(run),
  );

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-links-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Links ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${ws}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${open}', '${ws}', 'Offen ${run}'), ('${closed}', '${ws}', 'Verschlossen ${run}');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${open}', '${ws}', '${ids.manager}', ${role("project_manager")}),
  ('${closed}', '${ws}', '${ids.manager}', ${role("project_manager")}),
  ('${open}', '${ws}', '${ids.reader}', ${role("project_viewer")});
INSERT INTO app.page_type (id, workspace_id, name, position, active) VALUES ('${type}', '${ws}', 'Plan', 2, true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'links ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
`,
  );
  expect(out).not.toContain("ERROR");
});

// Leaves no content in the storage, which other tests count.
afterAll(async () => {
  psqlSession(
    "postgres",
    `DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws}');
DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN ('${ids.manager}', '${ids.reader}');`,
  );
  psql("buketz_app", "INSERT INTO job (type) VALUES ('files.cleanup')");
  await waitFor(
    async () =>
      psql(
        "postgres",
        "SELECT count(*) FROM app.file_removal WHERE due_at <= now()",
      ),
    (count) => count === "0",
    30_000,
    500,
  );
}, 60_000);

describe("chips and cards of foreign addresses", () => {
  it("asks for missing previews when an agent writes, and reading fetches nothing", async () => {
    const content = [
      `::bookmark{href="${foreign}"}`,
      `Ein Chip :web{href="${foreign}"} und :web{href="${unreachable}"}.`,
    ].join("\n\n");
    const id = await page("Quelle", open, content);

    // The write alone led to the fetch.
    const { body: html } = await waitFor(
      () => contentOf(id, "html"),
      ({ body }) => body.includes("/image"),
      60_000,
      1000,
    );
    expect(html).toContain("Test &#x3C;b>page&#x3C;/b>");
    expect(html).toContain("A page for the link preview tests");
    expect(html).toContain("Testsite · linkvorschau-site");
    expect(html).toMatch(/\/link-previews\/[0-9a-f-]{36}\/image"/);
    expect(html).toMatch(/\/link-previews\/[0-9a-f-]{36}\/icon"/);
    expect(html).toContain('rel="noopener noreferrer" target="_blank"');
    expect(html).toContain('title="linkvorschau-site"');
    // Without a preview the address stands there.
    expect(html).toContain(`>${unreachable}</a>`);
    expect(html).not.toContain('src="http');

    // Only when no fetch is under way any more does the log tell something.
    await waitFor(
      async () =>
        psql(
          "postgres",
          `SELECT count(*) FROM app.link_preview WHERE workspace_id = '${ws}' AND pending`,
        ),
      (count) => count === "0",
      60_000,
      500,
    );
    const before = (await siteLog()).length;
    await contentOf(id, "html", "reader");
    const { body: markdown, revision } = await contentOf(id, "markdown");
    expect((await siteLog()).length).toBe(before);

    // Markdown keeps chip and card as they are.
    const written = await send(
      "PUT",
      `/api/v1/pages/${id}/content`,
      { content: markdown },
      { "If-Match": revision },
    );
    expect(written.status, await written.text()).toBe(200);
    expect((await contentOf(id, "markdown")).body).toBe(markdown);
    expect(markdown).toContain("::bookmark");
    expect(markdown).toContain(`:web`);
  }, 90_000);

  it("asks for the previews of chips in comments of an agent", async () => {
    const task = await created(`/api/v1/projects/${open}/tasks`, {
      title: "Mit Kommentar",
      description: "",
    });
    await created(`/api/v1/tasks/${task}/comments`, {
      body: `Siehe :web{href="${commented}"}`,
    });
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.link_preview WHERE workspace_id = '${ws}' AND url = '${commented}'`,
      ),
    ).toBe("1");
  });
});

describe("cards of objects of the instance", () => {
  it("shows title and place only to who sees them, and counts as a link", async () => {
    const secret = await page(`Geheim ${run}`, closed);
    const source = await page("Nennung", open, `::bookmark{page="${secret}"}`);

    const own = (await contentOf(source, "html")).body;
    expect(own).toContain(`Geheim ${run}`);
    expect(own).toContain(`Verschlossen ${run}`);
    expect(own).toContain(
      `href="/workspaces/${ws}/projekte/${closed}/dokumentation/${secret}"`,
    );

    const other = (await contentOf(source, "html", "reader")).body;
    expect(other).toContain("Keine Berechtigung");
    expect(other).not.toContain(`Geheim ${run}`);
    expect(other).not.toContain(`Verschlossen ${run}`);
    expect(other).not.toContain(secret);

    await waitFor(
      async () => (await get(`/api/v1/pages/${secret}/links`)).text(),
      (links) => links.includes(source),
      60_000,
      500,
    ).then((links) => expect(links).toContain(source));
  }, 90_000);
});
