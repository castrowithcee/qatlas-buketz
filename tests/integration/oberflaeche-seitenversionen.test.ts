import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { formOf, postForm, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The page with the history of a page: what was done, comparison, content and restoring, in a project
// and in a teamspace. Content is written through the API, by a person or by an agent.
const run = randomBytes(4).toString("hex");
const names = [
  "anna", // edits both places
  "reader", // reads both places
  "writer", // edits the project without seeing its history
  "auditor", // reads the project and its history
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const token = createApiTokenValue(); // agent of anna
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const teamspace = randomUUID();
const label = randomUUID();
const otherLabel = randomUUID();
const roles = { auditor: randomUUID(), writer: randomUUID() };
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Where = "project" | "teamspace";
const pagePath = (where: Where, id: string) =>
  where === "project"
    ? `/workspaces/${ws.own}/projekte/${project}/dokumentation/${id}`
    : `/workspaces/${ws.own}/wissen/${teamspace}/seiten/${id}`;
const historyPath = (where: Where, id: string, query = "") =>
  `${pagePath(where, id)}/verlauf${query}`;
/** What a version changed. */
const versionPath = (where: Where, id: string, number: number) =>
  historyPath(where, id, `?bis=${number}`);
const restoreOf = (number: number) => `data-restore="${number}"`;

const request = (
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
) =>
  fetch(new URL(path, baseUrl), {
    method,
    headers: { ...headers, Connection: "close" },
    body,
    redirect: "manual",
  });
const person = (who: Name) => ({
  Cookie: cookies[who],
  Origin: new URL(baseUrl).origin,
});
const agent = () => ({ Authorization: `Bearer ${token.token}` });
const get = (path: string, who: Name = "anna") =>
  request("GET", path, person(who));
/** The main part, without what is only data for scripts. */
async function main(path: string, who: Name = "anna"): Promise<string> {
  const response = await get(path, who);
  expect(response.status, `${who} ${path}`).toBe(200);
  return (await response.text())
    .replaceAll("<!-- -->", "")
    .match(/<main[\s\S]*<\/main>/)![0]
    .replace(/<script[\s\S]*?<\/script>/g, "");
}

/** Everything a page brings, also what its menus get as data. */
async function whole(path: string, who: Name = "anna"): Promise<string> {
  const response = await get(path, who);
  expect(response.status, `${who} ${path}`).toBe(200);
  return response.text();
}

async function api<T>(
  method: string,
  url: string,
  body: object | string,
  headers: Record<string, string>,
  status: number,
): Promise<T> {
  const response = await request(
    method,
    url,
    {
      ...headers,
      "Content-Type":
        typeof body === "string" ? "text/markdown" : "application/json",
      "Idempotency-Key": randomUUID(),
    },
    typeof body === "string" ? body : JSON.stringify(body),
  );
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(status);
  return answer as T;
}
type Page = { id: string; version: number; revision: number };
const create = (where: Where, content: string, title = "Seite") =>
  api<Page>(
    "POST",
    `/api/v1/${where}s/${where === "project" ? project : teamspace}/pages`,
    { title, labels: [label], content },
    person("anna"),
    201,
  );
const put = (
  id: string,
  revision: number,
  content: string,
  headers: Record<string, string> = person("anna"),
) =>
  api<Page>(
    "PUT",
    `/api/v1/pages/${id}/content`,
    content,
    { ...headers, "If-Match": `"${revision}"` },
    200,
  );
const save = (id: string, name: string) =>
  api<{ number: number }>(
    "POST",
    `/api/v1/pages/${id}/versions`,
    { name },
    person("anna"),
    201,
  );
const sql = (text: string) => psql("postgres", text);
const currentText = async (id: string) =>
  (await get(`/api/v1/pages/${id}/content`)).text();
const newest = (id: string, reason: string) =>
  Number(
    sql(
      `SELECT max(number) FROM app.page_version WHERE page_id = '${id}' AND reason = '${reason}'`,
    ),
  );

/** Sends the form that holds the marker as a browser without JavaScript does. */
async function submit(
  path: string,
  marker: string,
  entered: Entered = {},
  who: Name = "anna",
  shown?: string,
) {
  const fields = formOf(shown ?? (await main(path, who)), marker);
  const response = await postForm(path, cookies[who], fields, entered);
  expect(response.status).toBe(200);
  return (await response.text()).replaceAll("<!-- -->", "");
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const value = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(value)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const at = (place: string, kind: Where, n: Name, id: string) =>
    `('${place}', '${ws.own}', '${kind}', '${ids[n]}', ${id})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-ui-versionen-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Versionen UI 1 ${run}'), ('${ws.other}', 'Versionen UI 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["anna", "reader", "writer", "auditor"] as const).map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.role (id, workspace_id, key, name, level) VALUES
  ('${roles.auditor}', '${ws.own}', 'auditor_${run}', 'Pruefer', 'project'),
  ('${roles.writer}', '${ws.own}', 'writer_${run}', 'Schreiber', 'project');
INSERT INTO app.role_permission (role_id, permission) VALUES
  ('${roles.auditor}', 'project.view'), ('${roles.auditor}', 'project.history'),
  ('${roles.writer}', 'project.view'), ('${roles.writer}', 'project.edit');
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'P ${run}');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'T ${run}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    at(project, "project", "anna", role("project_editor")),
    at(teamspace, "teamspace", "anna", role("project_editor")),
    at(project, "project", "reader", role("project_viewer")),
    at(teamspace, "teamspace", "reader", role("project_viewer")),
    at(project, "project", "writer", `'${roles.writer}'`),
    at(project, "project", "auditor", `'${roles.auditor}'`),
  ].join(",")};
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES
  ('${label}', '${ws.own}', 'Plan', 2, 'gray'), ('${otherLabel}', '${ws.own}', 'Bericht', 3, 'gray');
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ('${ids.anna}', 'Nachtlauf ${run}', '${token.hash}', 'x');`,
  );
  expect(out).not.toContain("ERROR");
});

// The calls of one minute are limited per token and per account in the browser.
beforeEach(() => {
  sql(
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
       (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}) UNION SELECT unnest(ARRAY[${userList}]))`,
  );
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}) UNION SELECT unnest(ARRAY[${userList}]));
DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
});

describe.each(["project", "teamspace"] as const)(
  "the step of an agent in a %s",
  (where) => {
    it("is recognised, compared and taken back", async () => {
      const page = await create(where, "Ein alter Satz\n");
      const before = await save(page.id, "Stand vorher");
      await put(page.id, 1, "Ein neuer Satz\n", agent());
      const step = newest(page.id, "agent");

      // Its menu leads there.
      expect(await whole(pagePath(where, page.id))).toContain(
        historyPath(where, page.id),
      );
      const list = await main(historyPath(where, page.id));
      expect(list).toContain(`Agent ‚Nachtlauf ${run}‘ für Name anna`);
      expect(list).toContain("Änderung eines Agenten");
      expect(list).toContain("Von Hand gesichert: Stand vorher");
      expect(list).toContain("hat die Seite angelegt");

      const changes = await main(versionPath(where, page.id, step));
      expect(changes).toContain("Geändert: Absatz");
      expect(changes).toMatch(/<del>alter<\/del>/);
      expect(changes).toMatch(/<ins>neuer<\/ins>/);

      const answer = await submit(
        historyPath(where, page.id, `?von=${before.number}`),
        restoreOf(before.number),
      );
      expect(answer).toContain("Die Fassung ist wiederhergestellt.");
      expect(await currentText(page.id)).toBe("Ein alter Satz\n");
    });
  },
);

const setActive = (active: boolean) =>
  sql(
    `UPDATE app.label SET active = ${active} WHERE workspace_id = '${ws.own}' AND name = 'Plan'`,
  );

describe("restoring", () => {
  it("overwrites nothing when the same block changed after the view", async () => {
    const page = await create("project", "eins\n");
    const old = await save(page.id, "nur eins");
    await put(page.id, 1, "eins\n\ndrei\n");
    const path = versionPath("project", page.id, old.number);
    const shown = await main(path);
    await put(page.id, 2, "eins\n\ndrei neu\n");
    const answer = await submit(path, restoreOf(old.number), {}, "anna", shown);
    expect(answer).toContain("Nichts wurde überschrieben.");
    expect(await currentText(page.id)).toBe("eins\n\ndrei neu\n");
  });

  it("names the labels of a step that only changed them", async () => {
    const page = await create("project", "eins\n");
    await save(page.id, "vorher");
    await api(
      "PATCH",
      `/api/v1/pages/${page.id}`,
      { version: 1, labels: [otherLabel] },
      agent(),
      200,
    );
    const path = versionPath("project", page.id, newest(page.id, "agent"));
    const check = async () => {
      const shown = await main(path);
      expect(shown).toContain("Etiketten geändert");
      expect(shown).toContain("<del>Plan</del><ins>Bericht</ins>");
      expect(shown).toContain(
        "hat das Etikett „Bericht“ hinzugefügt und das Etikett „Plan“ entfernt",
      );
      expect(shown).not.toContain("nichts geändert");
      expect(await main(`${path}&ansicht=inhalt`)).toContain(
        "Etiketten dieser Fassung: Bericht",
      );
    };
    await check();
    setActive(false);
    try {
      await check();
    } finally {
      setActive(true);
    }
  });

  it("says what comes back with the content, also for a label that is gone", async () => {
    const page = await create("project", "eins\n");
    const old = await save(page.id, "a");
    await api(
      "PATCH",
      `/api/v1/pages/${page.id}`,
      { version: 1, title: "Neu", labels: [otherLabel] },
      person("anna"),
      200,
    );
    const path = versionPath("project", page.id, old.number);
    expect(await main(path)).toContain("Sie hat dann das Etikett „Plan“.");
    setActive(false);
    try {
      const shown = await main(path);
      expect(shown).toContain("Sie heißt dann wieder „Seite“.");
      expect(shown).not.toContain("Sie hat dann");
      expect(shown).toContain("die nicht mehr in Gebrauch sind");
    } finally {
      setActive(true);
    }
  });

  it("saves the current state under a name", async () => {
    const page = await create("project", "eins\n");
    const path = historyPath("project", page.id);
    const answer = await submit(path, "data-save-version", { name: "Abnahme" });
    expect(answer).toContain("Fassung „Abnahme“ gesichert.");
    expect(await main(path)).toContain("Abnahme");
    expect(await submit(path, "data-save-version", { name: "  " })).toContain(
      "Der Name fehlt",
    );
  });
});

describe("content of a version", () => {
  it("runs no script of an old version", async () => {
    const page = await create(
      "project",
      "# Alt\n\n<script>alert(1)</script>\n",
    );
    const old = await save(page.id, "mit Skript");
    await put(page.id, 1, "sauber\n");
    const step = await save(page.id, "ohne");
    for (const path of [
      `${versionPath("project", page.id, old.number)}&ansicht=inhalt`,
      versionPath("project", page.id, step.number),
    ]) {
      const shown = await main(path);
      expect(shown, path).toContain("&#x3C;script>alert(1)");
      // Also outside of what `main` keeps.
      const whole = await (await get(path)).text();
      expect(whole, path).not.toContain("<script>alert(1)");
    }
  });

  it("keeps a page with 2000 blocks small until the rest is asked for", async () => {
    const blocks = Array.from({ length: 2000 }, (_, n) => `Absatz ${n}`);
    const page = await create("project", `${blocks.join("\n\n")}\n`);
    await save(page.id, "vorher");
    blocks[1000] = "geändert";
    await put(page.id, 1, `${blocks.join("\n\n")}\n`);
    const step = await save(page.id, "nachher");
    const path = versionPath("project", page.id, step.number);
    const folded = await main(path);
    expect(folded).toContain("1000 unveränderte Bausteine");
    expect(folded).not.toContain("Absatz 5<");
    // Without the page tree beside it, which grows with the pages of the project.
    const version = folded.split('aria-label="Vergleich"')[1]!;
    expect(version.length).toBeLessThan(50_000);
    const all = await main(`${path}&alles=1`);
    expect(all).toContain("Absatz 5<");
    expect(all).toContain("<details");
  });
});

describe("access", () => {
  it("offers no history without the right and tells nothing by address", async () => {
    const page = await create("project", "geheim\n", `Titel ${run}`);
    const old = await save(page.id, `Name ${run}`);
    const paths = [
      historyPath("project", page.id),
      versionPath("project", page.id, old.number),
      `${versionPath("project", page.id, old.number)}&ansicht=inhalt`,
    ];
    for (const who of ["reader", "writer", "outsider"] as const) {
      if (who !== "outsider") {
        expect(await whole(pagePath("project", page.id), who)).not.toContain(
          "/verlauf",
        );
      }
      for (const path of paths) {
        const response = await get(path, who);
        expect(response.status, `${who} ${path}`).toBe(404);
        expect(await response.text()).not.toContain(`Name ${run}`);
      }
    }
    // The history alone shows, but changes nothing.
    const shown = await main(paths[1]!, "auditor");
    expect(shown).not.toContain("data-restore");
    expect(await main(paths[0]!, "auditor")).not.toContain("data-save-version");
  });

  it("answers 404 for a version and a page that are not there", async () => {
    const page = await create("teamspace", "eins\n");
    const old = await save(page.id, "a");
    for (const path of [
      versionPath("teamspace", page.id, 999999),
      historyPath("teamspace", page.id, "?bis=x"),
      `${versionPath("teamspace", page.id, old.number)}&von=999999`,
      historyPath("project", page.id),
    ]) {
      expect((await get(path)).status, path).toBe(404);
    }
  });

  it("leads from the former addresses to the history", async () => {
    for (const where of ["project", "teamspace"] as const) {
      const page = await create(where, "eins\n");
      const former = `${pagePath(where, page.id)}/versionen`;
      for (const [path, query] of [
        ["", ""],
        ["/7", "?bis=7"],
        ["/7?von=3", "?von=3&bis=7"],
      ] as const) {
        const response = await get(former + path);
        expect(response.status, path).toBe(308);
        const to = new URL(response.headers.get("location")!, baseUrl);
        expect(to.pathname).toBe(historyPath(where, page.id));
        expect([...to.searchParams].toSorted()).toEqual(
          [...new URLSearchParams(query)].toSorted(),
        );
      }
    }
  });
});
