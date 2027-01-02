import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { actionId, invokeForm } from "./forms";
import { offered } from "./frame";
import { baseUrl, compose, psql, psqlSession } from "./stack";
import { visible } from "./visible";

// The catalogs of a workspace through the API and the page. Everything is created and removed with
// SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "admin", // admin with confirmed TOTP
  "noTotp", // admin without TOTP
  "member",
  "guest",
  "outsider", // admin with confirmed TOTP of another workspace
  "instance", // instance admin with confirmed TOTP, no membership
] as const;
type Name = (typeof names)[number];
const withTotp: readonly Name[] = ["admin", "outsider", "instance"];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const limited = {
  project: createApiTokenValue(), // the admin, for one project
  read: createApiTokenValue(), // the admin, reading only
};
const sessions = byName(() => randomBytes(24).toString("hex"));
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Entry = {
  id: string;
  name: string;
  active: boolean;
  version: number;
  category?: string;
  isDefaultDone?: boolean;
  color?: string;
};
const CATALOGS = [
  "statuses",
  "task-types",
  "labels",
  "page-types",
  "project-statuses",
];
const own = {
  statuses: { category: "open" },
  labels: { color: "blue" },
  "project-statuses": { color: "blue" },
} as Record<string, object>;
const tables = {
  statuses: "task_status",
  "task-types": "task_type",
  labels: "label",
  "page-types": "page_type",
  "project-statuses": "project_status",
} as Record<string, string>;

const path = (catalog: string, workspace = ws.own) =>
  `/api/v1/workspaces/${workspace}/catalogs/${catalog}`;
const get = (url: string, token = tokens.admin.token) =>
  fetch(new URL(url, baseUrl), {
    headers: { Authorization: `Bearer ${token}` },
  });
const send = (
  method: "POST" | "PATCH",
  url: string,
  body: object,
  token = tokens.admin.token,
  key: string = randomUUID(),
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
  });
async function add(catalog: string, name: string, more = own[catalog]) {
  const response = await send("POST", path(catalog), { name, ...more });
  expect(response.status).toBe(201);
  return (await response.json()) as Entry;
}
const change = (catalog: string, entry: Entry, body: object) =>
  send("PATCH", `${path(catalog)}/${entry.id}`, {
    version: entry.version,
    ...body,
  });
async function changed(catalog: string, entry: Entry, body: object) {
  const response = await change(catalog, entry, body);
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(200);
  return answer as Entry;
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error;
}
const ownFields = {
  statuses: ",listId,category,isDefaultDone,color",
  "task-types": ",listId",
  labels: ",color",
  "project-statuses": ",color",
} as Record<string, string>;
async function list(catalog: string): Promise<Entry[]> {
  const fields = `id,name,active,version${ownFields[catalog] ?? ""}`;
  const response = await get(`${path(catalog)}?limit=100&fields=${fields}`);
  expect(response.status).toBe(200);
  return (await response.json()).data;
}
const find = async (catalog: string, name: string) =>
  (await list(catalog)).find((entry) => entry.name === name)!;
const order = async (catalog: string) =>
  (await list(catalog)).map(({ name }) => name);
/** Everything in the catalogs of the workspace, to show that a refusal changed nothing. */
const state = () =>
  psql(
    "postgres",
    `SELECT ${Object.values(tables)
      .map(
        (table) =>
          `(SELECT coalesce(string_agg(t::text, ';' ORDER BY id), '') FROM app.${table} t WHERE workspace_id = '${ws.own}')`,
      )
      .join(" || ")}`,
  );

function page(n: Name, area = "status") {
  const path = `/workspaces/${ws.own}/kataloge${area && `/${area}`}`;
  return fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[n] },
    redirect: "manual",
  });
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  for (const n of names) {
    const signature = createHmac("sha256", secret)
      .update(sessions[n])
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${sessions[n]}.${signature}`)}`;
  }
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}'))`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n.toLowerCase()}-kataloge-${run}@qatlas-one.test', true, ${withTotp.includes(n)})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${withTotp.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}');
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Kataloge 1 ${run}'), ('${ws.other}', 'Kataloge 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "admin", "admin"),
    member(ws.own, "noTotp", "admin"),
    member(ws.own, "member", "member"),
    member(ws.own, "guest", "guest"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'P');
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'kataloge ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ('${ids.admin}', 'p ${run}', '${limited.project.hash}', 'p', false, '{}', '{${project}}'),
  ('${ids.admin}', 'r ${run}', '${limited.read.hash}', 'r', true, NULL, NULL);`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
});

describe("a new workspace", () => {
  it("starts with the template, and a guest may read it", async () => {
    const read = async (catalog: string) =>
      (await (await get(path(catalog), tokens.guest.token)).json()).data.map(
        (entry: Entry) => `${entry.name}:${entry.active}:${entry.category}`,
      );
    expect(await read("statuses")).toEqual([
      "Offen:true:open",
      "In Arbeit:true:open",
      "In Prüfung:true:open",
      "Erledigt:true:done",
      "Verworfen:true:discarded",
    ]);
    expect(await read("task-types")).toEqual([
      "Aufgabe:true:undefined",
      "Fehler:true:undefined",
    ]);
    expect(await read("labels")).toEqual([]);
    // What stands for pages without a label.
    expect(await read("page-types")).toEqual(["Notiz:true:undefined"]);
    expect(await read("project-statuses")).toEqual(
      ["Neu", "Im Plan", "Gefährdet", "Abgeschlossen"].map(
        (name) => `${name}:true:undefined`,
      ),
    );
    expect(
      (await list("statuses"))
        .filter((s) => s.isDefaultDone)
        .map((s) => s.name),
    ).toEqual(["Erledigt"]);
    expect((await list("statuses")).map((s) => s.color)).toEqual([
      "gray",
      "blue",
      "orange",
      "green",
      "gray",
    ]);
  });
});

describe("the color of a status", () => {
  it("is taken over from the sign when the column comes", () => {
    const own = `FROM app.task_status WHERE workspace_id = '${ws.other}'`;
    const migration = readFileSync(
      "db/migrations/V202612290553__task_status_color.sql",
      "utf8",
    );
    const out = psqlSession(
      "postgres",
      `BEGIN;
INSERT INTO app.task_status (workspace_id, name, position, category, active) VALUES
  ('${ws.other}', 'Ruht', 1.5, 'open', false), ('${ws.other}', 'Abnahme', 3.5, 'open', true);
DROP TRIGGER task_status_color ON app.task_status;
DROP FUNCTION app.default_status_color();
DROP TRIGGER task_status_audit_changed ON app.task_status;
ALTER TABLE app.task_status DROP COLUMN color;
CREATE TRIGGER task_status_audit_changed AFTER UPDATE OF name ON app.task_status
  FOR EACH ROW EXECUTE FUNCTION app.audit_catalog('name');
${migration}
SELECT string_agg(name || ':' || color || ':' || version, ',' ORDER BY position) ${own};
ROLLBACK;`,
    );
    expect(out).toBe(
      "Offen:gray:1,Ruht:blue:1,In Arbeit:blue:1,In Prüfung:blue:1,Abnahme:orange:1,Erledigt:green:1,Verworfen:gray:1",
    );
  });

  it("is picked where none is given, also past the API, and can be changed", async () => {
    // As the version of the app before the column does.
    const insert = psql(
      "postgres",
      `BEGIN;
INSERT INTO app.task_status (workspace_id, name, position, category) VALUES
  ('${ws.other}', 'Alt', 9, 'open') RETURNING color;
ROLLBACK;`,
    );
    expect(insert).toBe("orange");
    const done = await add("statuses", "Ohne Farbe", { category: "done" });
    expect(done.color).toBe("green");
    const picked = await add("statuses", "Mit Farbe", {
      category: "discarded",
      color: "pink",
    });
    expect(picked.color).toBe("pink");
    expect((await changed("statuses", picked, { color: "teal" })).color).toBe(
      "teal",
    );
    await refusal(
      await change("statuses", done, { color: "brown" }),
      400,
      "invalid_request",
    );
  });
});

describe("access", () => {
  it("lets only an administrator with TOTP write", async () => {
    const before = state();
    for (const catalog of CATALOGS) {
      const create = (token: string) =>
        send("POST", path(catalog), { name: "X", ...own[catalog] }, token);
      for (const n of ["member", "guest"] as const) {
        await refusal(await create(tokens[n].token), 403, "forbidden");
      }
      await refusal(await create(tokens.noTotp.token), 403, "totp_required");
      await refusal(await create(limited.project.token), 403, "forbidden");
      await refusal(await create(limited.read.token), 403, "token_read_only");
      for (const n of ["outsider", "instance"] as const) {
        await refusal(await create(tokens[n].token), 404, "not_found");
        await refusal(
          await get(path(catalog), tokens[n].token),
          404,
          "not_found",
        );
      }
    }
    const status = await find("statuses", "Offen");
    for (const [n, code, error] of [
      ["member", 403, "forbidden"],
      ["noTotp", 403, "totp_required"],
      ["outsider", 404, "not_found"],
    ] as const) {
      const url = `${path("statuses")}/${status.id}`;
      const body = { version: 1, name: "Hacked", color: "red" };
      await refusal(
        await send("PATCH", url, body, tokens[n].token),
        code,
        error,
      );
    }
    // The entry of one workspace is not reachable through another one.
    await refusal(
      await send(
        "PATCH",
        `${path("statuses", ws.other)}/${status.id}`,
        { version: 1, name: "Hacked" },
        tokens.outsider.token,
      ),
      404,
      "not_found",
    );
    expect(state()).toBe(before);
    expect((await get(path("labels"), limited.project.token)).status).toBe(200);
  });

  it("holds in the database as well", () => {
    const before = state();
    const as = (n: Name) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true);
${Object.values(tables)
  .map(
    (table) => `SELECT 'seen=' || count(*) FROM ${table};
UPDATE ${table} SET name = 'Hacked' WHERE workspace_id = '${ws.own}';
DELETE FROM ${table} WHERE workspace_id = '${ws.own}';`,
  )
  .join("\n")}
INSERT INTO task_type (workspace_id, name, position) VALUES ('${ws.own}', 'Hacked', 9);
COMMIT;`,
      );
    for (const n of ["member", "guest", "outsider", "instance"] as const) {
      expect(as(n), n).toContain("row-level security");
    }
    expect(as("instance").match(/seen=\d+/g)).toEqual(Array(5).fill("seen=0"));
    expect(state()).toBe(before);
  });
});

describe("managing entries", () => {
  it("adds, renames, deactivates and reactivates with a stable id", async () => {
    for (const catalog of CATALOGS) {
      const entry = await add(catalog, "  Neuer   Eintrag ");
      expect(entry).toEqual({
        id: entry.id,
        name: "Neuer Eintrag",
        active: true,
        version: 1,
        ...own[catalog],
        ...(catalog === "statuses"
          ? { isDefaultDone: false, color: "orange" }
          : {}),
        ...(["statuses", "task-types"].includes(catalog) && {
          listId: psql(
            "postgres",
            `SELECT app.first_${catalog === "statuses" ? "status" : "type"}_list('${ws.own}')`,
          ),
        }),
      });
      expect((await order(catalog)).at(-1)).toBe("Neuer Eintrag");
      const renamed = await changed(catalog, entry, {
        name: "Umbenannt",
        active: false,
      });
      expect(renamed).toEqual({
        ...entry,
        name: "Umbenannt",
        active: false,
        version: 2,
      });
      const back = await changed(catalog, renamed, { active: true });
      // By id: what is added to page-types is one more label.
      expect((await list(catalog)).find(({ id }) => id === entry.id)).toEqual(
        back,
      );
      const error = await refusal(
        await change(catalog, entry, { name: "Veraltet" }),
        409,
        "version_conflict",
      );
      expect(error.currentVersion).toBe(3);
    }
  });

  it("recolors a label and pages with a cursor", async () => {
    const label = await add("labels", "Rot", { color: "red" });
    expect(await changed("labels", label, { color: "pink" })).toMatchObject({
      color: "pink",
      version: 2,
    });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `${path("labels")}?limit=1${cursor ? `&cursor=${cursor}` : ""}`;
      const { data, nextCursor } = await (await get(url)).json();
      seen.push(...data.map((entry: Entry) => entry.name));
      cursor = nextCursor;
    } while (cursor && seen.length < 10);
    expect(seen).toEqual(await order("labels"));
  });

  it("moves an entry without changing the others", async () => {
    const [a, b, c] = [
      await add("page-types", "A"),
      await add("page-types", "B"),
      await add("page-types", "C"),
    ];
    // The type of pages without a label always stands in front.
    const [plain, ...others] = (await order("page-types")).slice(0, -3);
    const rest = [plain, ...others];
    let moved = await changed("page-types", c, { after: a.id });
    expect(await order("page-types")).toEqual([...rest, "A", "C", "B"]);
    moved = await changed("page-types", moved, { after: null });
    expect(await order("page-types")).toEqual([
      plain,
      ...["C", ...others, "A", "B"],
    ]);
    await changed("page-types", moved, { after: b.id });
    expect(await order("page-types")).toEqual([...rest, "A", "B", "C"]);
    expect(await find("page-types", "B")).toEqual(b);
    for (const after of [a.id, (await find("statuses", "Offen")).id]) {
      const error = await refusal(
        await change("page-types", a, { after }),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("after");
    }
  });

  it("refuses bad input", async () => {
    const before = state();
    for (const [catalog, body, field] of [
      ["statuses", { name: "X" }, "category"],
      ["statuses", { name: "X", category: "later" }, "category"],
      ["statuses", { name: " ", category: "open" }, "name"],
      ["labels", { name: "X" }, "color"],
      ["labels", { name: "X", color: "#ff0000" }, "color"],
      ["task-types", { name: "X", color: "red" }, "color"],
      ["page-types", { name: "x".repeat(101) }, "name"],
    ] as const) {
      const error = await refusal(
        await send("POST", path(catalog), body),
        400,
        "invalid_request",
      );
      expect(error.field, JSON.stringify(body)).toBe(field);
    }
    const type = await find("task-types", "Aufgabe");
    await refusal(await change("task-types", type, {}), 400, "invalid_request");
    const status = await find("statuses", "Offen");
    const error = await refusal(
      await change("statuses", status, { category: "done" }),
      400,
      "invalid_request",
    );
    expect(error.field).toBe("category");
    await refusal(await get(path("colors")), 404, "not_found");
    expect(state()).toBe(before);
  });

  it("adds once when the request is repeated", async () => {
    const key = randomUUID();
    const body = { name: "Einmal" };
    const answers = await Promise.all(
      [1, 2, 3].map(() =>
        send("POST", path("task-types"), body, undefined, key),
      ),
    );
    const texts = await Promise.all(answers.map((a) => a.text()));
    expect(answers.map((a) => a.status)).toEqual([201, 201, 201]);
    expect(new Set(texts).size).toBe(1);
    expect(
      (await order("task-types")).filter((name) => name === "Einmal"),
    ).toHaveLength(1);
  });

  it("records every changed entry for the members", async () => {
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    const { nextCursor } = await (await get(changes)).json();
    const done = await add("statuses", "Fertig", { category: "done" });
    const previous = await find("statuses", "Erledigt");
    const now = await changed("statuses", done, { isDefaultDone: true });
    const { data } = await (
      await get(`${changes}?after=${nextCursor}`, tokens.guest.token)
    ).json();
    const entry = (id: string, version: number) => ({
      type: "task_status",
      id,
      projectId: null,
      kind: "upsert",
      version,
    });
    expect(data).toEqual([
      entry(done.id, 1),
      entry(previous.id, previous.version + 1),
      entry(done.id, 2),
    ]);
    // Back to the template for the following tests.
    await changed("statuses", await find("statuses", "Erledigt"), {
      isDefaultDone: true,
    });
    await changed("statuses", await find("statuses", now.name), {
      active: false,
    });
  });
});

describe("minimum stock of statuses", () => {
  it("keeps the last active open status, also in parallel", async () => {
    const open = (await list("statuses")).filter(
      (status) => status.category === "open" && status.active,
    );
    expect(open.length).toBeGreaterThan(1);
    const answers = await Promise.all(
      open.map((status) => change("statuses", status, { active: false })),
    );
    const refused = answers.filter((answer) => answer.status !== 200);
    expect(refused).toHaveLength(1);
    const error = await refusal(refused[0]!, 409, "conflict");
    expect(error.field).toBe("active");
    expect(
      (await list("statuses")).filter((s) => s.category === "open" && s.active),
    ).toHaveLength(1);
  });

  it("keeps exactly one status for the checkbox", async () => {
    const current = await find("statuses", "Erledigt");
    await refusal(
      await change("statuses", current, { active: false }),
      409,
      "conflict",
    );
    for (const name of ["Verworfen", "Offen", "Fertig"]) {
      const error = await refusal(
        await change("statuses", await find("statuses", name), {
          isDefaultDone: true,
        }),
        400,
        "invalid_request",
      );
      expect(error.field, name).toBe("isDefaultDone");
    }
    // Reactivating and taking over work in one step, afterwards the previous one can go.
    await changed("statuses", await find("statuses", "Fertig"), {
      active: true,
      isDefaultDone: true,
    });
    await changed("statuses", await find("statuses", "Erledigt"), {
      active: false,
    });
    expect(
      (await list("statuses"))
        .filter((s) => s.isDefaultDone)
        .map((s) => s.name),
    ).toEqual(["Fertig"]);
  });

  it("judges every list by itself", async () => {
    const other = randomUUID();
    const before = await list("statuses");
    const added = psqlSession(
      "postgres",
      `INSERT INTO app.status_list (id, workspace_id, name) VALUES ('${other}', '${ws.own}', 'Andere');
INSERT INTO app.task_status (workspace_id, list_id, name, position, category, is_default_done) VALUES
  ('${ws.own}', '${other}', 'Idee', 101, 'open', false), ('${ws.own}', '${other}', 'Live', 102, 'done', true),
  ('${ws.own}', '${other}', 'Gemessen', 103, 'done', false);`,
    );
    expect(added).toBe("");
    try {
      const idea = await find("statuses", "Idee");
      const error = await refusal(
        await change("statuses", idea, { active: false }),
        409,
        "conflict",
      );
      expect(error.field).toBe("active");
      await refusal(
        await change("statuses", idea, { after: before[0]!.id }),
        400,
        "invalid_request",
      );
      await changed("statuses", await find("statuses", "Gemessen"), {
        isDefaultDone: true,
      });
      expect(
        (await list("statuses"))
          .filter((s) => s.isDefaultDone)
          .map((s) => s.name),
      ).toEqual(["Fertig", "Gemessen"]);
      // Without a list, so at the end of the first one.
      const last = await add("statuses", "Ganz hinten");
      expect(
        psql(
          "postgres",
          `SELECT s.list_id = app.first_status_list(s.workspace_id) AND s.position < 101
             FROM app.task_status s WHERE s.id = '${last.id}'`,
        ),
      ).toBe("t");
      await changed("statuses", last, { active: false });
      expect(
        (await list("statuses")).filter(({ id }) =>
          before.some((entry) => entry.id === id),
        ),
      ).toEqual(before);
    } finally {
      psql("postgres", `DELETE FROM app.status_list WHERE id = '${other}'`);
    }
  });
});

describe("the pages", () => {
  const html = async (n: Name, area?: string) => (await page(n, area)).text();

  it("shows the catalogs to members and the actions to administrators", async () => {
    const admin = await html("admin");
    for (const text of [
      "Aufgabentypen",
      "Fertig",
      "Deaktivieren",
      "Hinzufügen",
    ]) {
      expect(admin).toContain(text);
    }
    const member = await html("member");
    expect(member).toContain("Fertig");
    expect(member).not.toContain("Deaktivieren");
    expect(member).not.toContain("Hinzufügen");
    const noTotp = await html("noTotp");
    expect(noTotp).toContain("/konto/zwei-faktor");
    expect(noTotp).not.toContain("Hinzufügen");
    // The frame offers the catalogs of every workspace it lists.
    const home = await fetch(new URL("/", baseUrl), {
      headers: { Cookie: cookies.member },
    });
    expect(offered(await home.text(), ws.own)).not.toBeNull();
  });

  it("has no page for an account outside and no unknown area", async () => {
    for (const area of ["", "status", "etiketten", "synonyme"]) {
      for (const n of ["outsider", "instance"] as const) {
        expect((await page(n, area)).status, `${n} ${area}`).toBe(404);
      }
      expect((await page("member", area)).status, area).toBe(200);
    }
    expect((await page("admin", "unbekannt")).status).toBe(404);
  });

  it("shows the synonyms of the workspace", async () => {
    expect(
      psqlSession(
        "postgres",
        `INSERT INTO app.search_synonym (workspace_id, terms) VALUES ('${ws.own}', '{Rücksendung,"zurück an uns, sofort"}');`,
      ),
    ).not.toContain("ERROR");
    const member = await html("member", "synonyme");
    expect(member).toContain("Rücksendung, zurück an uns, sofort");
    expect(visible(member)).not.toContain("Löschen");
  });
});

describe("the actions of the pages", () => {
  const synonyms = () =>
    psql(
      "postgres",
      `SELECT coalesce(string_agg(array_to_string(terms, ','), ';' ORDER BY array_to_string(terms, ',')), '')
         FROM app.search_synonym WHERE workspace_id = '${ws.own}'`,
    );
  const everything = () => `${state()}#${synonyms()}`;

  it("obey only an administrator with TOTP", async () => {
    const renamed = await add("labels", "Vorher");
    const deleted = psql(
      "postgres",
      `INSERT INTO app.search_synonym (workspace_id, terms) VALUES ('${ws.own}', '{weg,fort}') RETURNING id`,
    ).split("\n")[0]!;
    const calls = [
      {
        area: "etiketten",
        action: "createCatalogEntryAction",
        fields: { catalog: "labels", name: "Aus der Seite", color: "teal" },
        stored: async () => (await find("labels", "Aus der Seite"))?.color,
        expected: "teal",
      },
      {
        area: "etiketten",
        action: "changeCatalogEntryAction",
        fields: {
          catalog: "labels",
          entryId: renamed.id,
          version: String(renamed.version),
          name: "Nachher",
        },
        stored: async () => (await find("labels", "Nachher"))?.id,
        expected: renamed.id,
      },
      {
        area: "synonyme",
        action: "createSynonymAction",
        fields: { terms: "Lieferung\r\n\r\nVersand, eilig" },
        stored: async () => synonyms().includes("Lieferung,Versand, eilig"),
        expected: true,
      },
      {
        area: "synonyme",
        action: "deleteSynonymAction",
        fields: { synonymId: deleted, version: "1" },
        stored: async () => synonyms().includes("weg,fort"),
        expected: false,
      },
    ];
    for (const { area, action, fields, stored, expected } of calls) {
      const url = `/workspaces/${ws.own}/kataloge/${area}`;
      const id = await actionId(url, cookies.admin, action);
      const call = (n: Name, workspaceId = ws.own) =>
        invokeForm(
          url,
          cookies[n],
          id,
          Object.entries({ workspaceId, ...fields }),
        );
      const before = everything();
      for (const n of ["member", "noTotp", "outsider"] as const) {
        await call(n);
      }
      // Through the own workspace: the ids of this one do not belong to it.
      if ("entryId" in fields || "synonymId" in fields) {
        await call("outsider", ws.other);
      }
      expect(everything(), action).toBe(before);
      await call("admin");
      expect(await stored(), action).toBe(expected);
    }
  });
});
