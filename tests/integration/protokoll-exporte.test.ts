import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { endpoints } from "@/lib/api/endpoints";
import type { AuditContent, AuditLine } from "@/lib/audit";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  acting,
  admin,
  call,
  enter,
  get,
  ids,
  ok,
  place,
  post,
  refusal,
  secure,
  setUp,
  sql,
  tearDown,
  ws,
  type Method,
  type Who,
} from "./ort-loeschen-daten";
import { lines, loggedBy, loggedSince, position } from "./protokoll-daten";
import {
  baseUrl,
  filesScanned,
  psqlConnection,
  psqlSession,
  waitFor,
} from "./stack";
import { unpacked } from "./unpacked";

// What the audit log keeps of exports: every one of the team before its first byte, and nothing of what is refused or
// personal. A download that breaks off half way is in export-json.test.ts.

type Item = { id: string; version: number };
const at = {} as Record<
  "project" | "hidden" | "teamspace" | "base" | "area" | "ownProject",
  string
>;
const page = {} as Record<
  "chapter" | "section" | "own" | "inOwnProject",
  string
>;
let ownBase = "";

const run = randomBytes(4).toString("hex");
/** Agents of the manager. */
const agents = {
  readOnly: { id: randomUUID(), ...createApiTokenValue() },
  onePlace: { id: randomUUID(), ...createApiTokenValue() },
};
type Reader = Who | keyof typeof agents;

const send = (path: string, who: Reader, method: Method = "GET") =>
  who === "readOnly" || who === "onePlace"
    ? fetch(new URL(`/api/v1${path}`, baseUrl), {
        method,
        headers: { Authorization: `Bearer ${agents[who].token}` },
      })
    : call(method, path, who);
/** Again while other exports of the stack take the places. That is refused, so it leaves nothing. */
const open = (path: string, who: Reader, method: Method = "GET") =>
  waitFor(
    () => send(path, who, method),
    ({ status }) => status !== 429 && status !== 503,
    60_000,
    500,
  );
async function download(path: string, who: Reader): Promise<Buffer> {
  const response = await open(path, who);
  const content = Buffer.from(await response.arrayBuffer());
  expect(response.status, content.toString("utf8", 0, 500)).toBe(200);
  return content;
}
const told = (fn: () => unknown) => loggedBy(ws.own, fn);

beforeAll(async () => {
  await setUp();
  at.project = await place("project", "Kampagne", "member", "leaver");
  at.hidden = await place("project", "Geheim", "leaver");
  at.teamspace = await place("teamspace", "Handbuch", "member");
  at.base = await place("base", "Geräte", "member");
  enter("project", at.project, "admin", "viewer");
  const row = (n: keyof typeof agents, isReadOnly: boolean, scope: string) =>
    `('${agents[n].id}', '${ids.manager}', '${n}', '${agents[n].hash}', '${agents[n].displayPrefix}', ${isReadOnly}, ${scope})`;
  admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ${row("readOnly", true, "NULL, NULL")},
  ${row("onePlace", false, `ARRAY[]::uuid[], ARRAY['${at.project}']::uuid[]`)};`);

  const task = (title: string, project = at.project) =>
    post<Item>(`/projects/${project}/tasks`, { title });
  const both = await task("In beiden");
  await task("Offene Rechnung");
  await task("Verborgene Kündigung", at.hidden);
  await ok(
    await call("PUT", `/tasks/${both.id}/projects/${at.hidden}`, "manager", {
      version: both.version,
    }),
  );
  const gone = await task("Im Papierkorb");
  await ok(
    await call("DELETE", `/tasks/${gone.id}`, "manager", undefined, {
      "If-Match": String(gone.version),
    }),
  );

  const type = sql(
    `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' ORDER BY position, id LIMIT 1`,
  );
  const newPage = async (where: string, title: string, more: object = {}) =>
    (await post<Item>(`${where}/pages`, { title, type, ...more })).id;
  const newFile = async (where: string, name: string) =>
    (await post<Item>(`${where}/files?name=${name}`, "Inhalt")).id;
  const inProject = `/projects/${at.project}`;
  const inTeamspace = `/teamspaces/${at.teamspace}`;
  const logo = await newFile(inProject, "Logo.txt");
  const rules = await newFile(inTeamspace, "Regeln.txt");
  await newFile(`/bases/${at.base}`, "Anleitung.txt");
  await filesScanned(ws.own);
  await newPage(inProject, "Konzept");
  await post(`${inProject}/boards`, { name: "Skizze" });
  await post(`${inTeamspace}/boards`, { name: "Ablauf" });
  page.chapter = await newPage(inTeamspace, "Kapitel", {
    content: [logo, rules].map((id) => `::file[x]{file="${id}"}`).join("\n\n"),
  });
  page.section = await newPage(inTeamspace, "Abschnitt", {
    parentId: page.chapter,
  });
  await newPage(inTeamspace, "Allein");
  const shown = await waitFor(
    async () =>
      sql(
        `SELECT count(*) FROM app.page_file_usage WHERE page_id = '${page.chapter}'`,
      ),
    (count) => count === "2",
    60_000,
    200,
  );
  expect(shown).toBe("2");

  const table = await post<Item>(`/bases/${at.base}/tables`, {
    name: "Bestand",
  });
  const entries = `/bases/${at.base}/tables/${table.id}/entries`;
  const [entry] = [
    await post<Item>(entries, {}),
    await post<Item>(entries, {}),
    await post<Item>(entries, {}),
  ];
  const attached = await call(
    "POST",
    `${entries}/${entry.id}/attachments`,
    "manager",
    { file: logo },
  );
  expect(attached.ok, await attached.text()).toBe(true);

  // Everything personal belongs to the one who exports most.
  at.area = (
    await ok(
      await call("PUT", `/workspaces/${ws.own}/personal-area`, "manager"),
    )
  ).id;
  const own = async (what: "projects" | "bases") =>
    (
      await post<Item>(`/workspaces/${ws.own}/${what}`, {
        name: "Eigenes",
        personal: true,
      })
    ).id;
  at.ownProject = await own("projects");
  ownBase = await own("bases");
  await task("Privat", at.ownProject);
  page.own = await newPage(`/personal-areas/${at.area}`, "Tagebuch");
  page.inOwnProject = await newPage(`/projects/${at.ownProject}`, "Privat");
}, 300_000);
afterAll(tearDown);
// More exports than one account may make in a minute.
beforeEach(() => {
  const holders = [...Object.values(ids), ...Object.values(agents)].map(
    (it) => `'%:${typeof it === "string" ? it : it.id}:%'`,
  );
  sql(
    `DELETE FROM app.rate_limit_counter WHERE key LIKE ANY (ARRAY[${holders.join(",")}])`,
  );
});

type Case = {
  path: string;
  /** Of every object of the entry: its kind, title, id and number of contents, and where it is. */
  told: [string, string, string, number, string][];
  after: object;
  /** How much really is in the file, where it has a list of it. */
  holds?: (content: Buffer) => Promise<number>;
};
const inPages = async (content: Buffer) => {
  const { pages, files } = JSON.parse(
    (await unpacked(content)).get("manifest.json")!.toString(),
  );
  return pages.length + files.length;
};
const inBase = async (content: Buffer) => {
  const { tables, files } = JSON.parse(
    (await unpacked(content)).get("base.json")!.toString(),
  );
  return tables[0].entries.length + files.length;
};
const allPlaces = (): Case["told"] => [
  ["project", "Geheim", at.hidden, 2, at.hidden],
  ["project", "Kampagne", at.project, 5, at.project],
  ["teamspace", "Handbuch", at.teamspace, 5, at.teamspace],
  ["base", "Geräte", at.base, 4, at.base],
];
const A = "GET /api/v1";
/** Every endpoint with the limit for exports: what it leaves in the log, or why it leaves nothing. */
const EXPORTS: Record<string, string | (() => Case[])> = {
  [`${A}/workspaces/{workspaceId}/export`]: () => [
    {
      path: `/workspaces/${ws.own}/export`,
      told: allPlaces(),
      after: { format: "json" },
    },
  ],
  [`${A}/workspaces/{workspaceId}/export/archive`]: () => [
    {
      path: `/workspaces/${ws.own}/export/archive`,
      told: allPlaces(),
      after: { format: "archive" },
    },
  ],
  [`${A}/projects/{projectId}/export/tasks`]: () => [
    {
      path: `/projects/${at.project}/export/tasks`,
      told: [["project", "Kampagne", at.project, 2, at.project]],
      after: { format: "csv" },
    },
  ],
  [`${A}/projects/{projectId}/export/pages`]: () => [
    {
      path: `/projects/${at.project}/export/pages`,
      told: [["project", "Kampagne", at.project, 2, at.project]],
      after: { format: "markdown" },
      // With one about the project itself.
      holds: async (content) => (await unpacked(content)).size - 1,
    },
  ],
  [`${A}/teamspaces/{teamspaceId}/export/pages`]: () => [
    {
      path: `/teamspaces/${at.teamspace}/export/pages`,
      told: [["teamspace", "Handbuch", at.teamspace, 4, at.teamspace]],
      after: { format: "markdown" },
      holds: async (content) => (await unpacked(content)).size,
    },
  ],
  [`${A}/teamspaces/{teamspaceId}/export/archive`]: () => [
    {
      path: `/teamspaces/${at.teamspace}/export/archive`,
      told: [["teamspace", "Handbuch", at.teamspace, 5, at.teamspace]],
      after: { format: "archive" },
      holds: inPages,
    },
  ],
  [`${A}/pages/{pageId}/export`]: () => [
    {
      path: `/pages/${page.chapter}/export`,
      told: [["page", "Kapitel", page.chapter, 1, at.teamspace]],
      after: { format: "markdown" },
    },
  ],
  [`${A}/pages/{pageId}/export/archive`]: () => [
    {
      path: `/pages/${page.chapter}/export/archive`,
      told: [["page", "Kapitel", page.chapter, 3, at.teamspace]],
      after: { format: "archive" },
      holds: inPages,
    },
    {
      path: `/pages/${page.chapter}/export/archive?subpages=true`,
      told: [["page", "Kapitel", page.chapter, 4, at.teamspace]],
      after: { format: "archive", subpages: true },
      holds: inPages,
    },
  ],
  [`${A}/bases/{baseId}/export/archive`]: () => [
    {
      path: `/bases/${at.base}/export/archive`,
      told: [["base", "Geräte", at.base, 5, at.base]],
      after: { format: "archive" },
      holds: inBase,
    },
  ],
  "POST /api/v1/workspaces/{workspaceId}/personal-area/export":
    "only of the own personal area",
  [`${A}/workspaces/{workspaceId}/personal-area/export/content`]:
    "only of the own personal area",
};
const cases = () =>
  Object.values(EXPORTS).flatMap((of) => (typeof of === "string" ? [] : of()));

describe("every endpoint with the limit for exports", () => {
  it("has an entry here, or a reason for none", () => {
    expect(Object.keys(EXPORTS).sort()).toEqual(
      endpoints
        .filter(({ limit }) => limit === "exports")
        .map(({ method, path }) => `${method} ${path}`)
        .sort(),
    );
  });

  it.each(
    Object.entries(EXPORTS).flatMap(([name, of]) =>
      typeof of === "string" ? [] : [[name, of] as const],
    ),
  )(
    "%s is told in person, with a token and with one that only reads",
    async (_, of) => {
      for (const it of of()) {
        for (const who of ["manager", "managerAgent", "readOnly"] as const) {
          let content!: Buffer;
          const logged = await told(async () => {
            content = await download(it.path, who);
          });
          const isWhole = it.path.startsWith("/workspaces/");
          const isAgent = who !== "manager";
          expect(logged, `${it.path} ${who}`).toEqual(
            it.told.map(([kind, title, id, contents, where]) => ({
              ...{ action: "exported", reason: null, final: false },
              ...{ actor: isAgent ? "token" : "person", account: ids.manager },
              ...{ channel: isAgent ? "api" : "app", automation: null },
              ...{ kind, title, id, contents, number: null, place: where },
              ...{ others: isWhole ? [where] : null, after: it.after },
              line: expect.any(String),
            })),
          );
          expect(lines(logged).size).toBe(1);
          if (it.holds) {
            expect(await it.holds(content)).toBe(logged[0]!.contents);
          }
        }
      }
    },
  );

  it("counts of a workspace what is in the document", async () => {
    let content!: Buffer;
    const logged = await told(async () => {
      content = await download(`/workspaces/${ws.own}/export`, "manager");
    });
    const { tasks, pages, boards, files, bases } = JSON.parse(
      content.toString(),
    );
    const placeOf = (it: Record<string, unknown>) =>
      it.projectId ?? it.teamspaceId ?? it.baseId;
    for (const { id, contents } of logged) {
      const base = bases.find((it: Item) => it.id === id);
      const inside = [
        ...tasks.filter((it: { projects: Item[] }) =>
          it.projects.some((project) => project.id === id),
        ),
        ...[...pages, ...boards, ...files].filter((it) => placeOf(it) === id),
        ...(base?.document.tables[0].entries ?? []),
      ];
      expect(inside, id).toHaveLength(contents!);
    }
    // Not even its number.
    expect(content.toString()).not.toContain(at.ownProject);
  });

  it("is told with the places that a token reaches alone", async () => {
    const logged = await told(() =>
      download(`/workspaces/${ws.own}/export`, "onePlace"),
    );
    expect(logged.map(({ id }) => id)).toEqual([at.project]);
  });

  it("is told also when a workspace has no place for the account", async () => {
    expect(
      await told(() => download(`/workspaces/${ws.own}/export`, "plain")),
    ).toEqual([
      expect.objectContaining({
        ...{ action: "exported", account: ids.plain, kind: "workspace" },
        ...{ id: ws.own, contents: 0, place: null, others: null },
        after: { format: "json" },
      }),
    ]);
  });
});

describe("the entry", () => {
  it("is there before the first byte is read, and stays when nobody reads on", async () => {
    for (const { path, told: objects } of cases()) {
      const before = position();
      const response = await open(path, "member");
      expect(response.status, path).toBe(200);
      const logged = loggedSince(ws.own, before);
      // The member does not see the hidden project.
      expect(logged.map(({ id }) => id)).toEqual(
        objects.map(([, , id]) => id).filter((id) => id !== at.hidden),
      );
      await response.body!.cancel();
      expect(loggedSince(ws.own, before)).toEqual(logged);
    }
  });

  it.each(["is refused", "is not committed"])(
    "keeps the export back when it %s",
    async (what) => {
      const isLate = what === "is not committed";
      const name = `test_refuse_${run}`;
      admin(`CREATE FUNCTION app.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused by test'; END $$;
CREATE ${isLate ? "CONSTRAINT TRIGGER" : "TRIGGER"} ${name} AFTER INSERT ON app.audit_entry
  ${isLate ? "DEFERRABLE INITIALLY DEFERRED" : ""}
  FOR EACH ROW WHEN (NEW.workspace_id = '${ws.own}') EXECUTE FUNCTION app.${name}();`);
      try {
        expect(
          await told(async () => {
            for (const { path } of cases()) {
              const response = await open(path, "member");
              expect(response.headers.get("content-disposition")).toBeNull();
              expect(response.headers.get("content-type")).toContain("json");
              await refusal(response, 500, "internal");
            }
          }),
        ).toEqual([]);
      } finally {
        admin(`DROP TRIGGER ${name} ON app.audit_entry;
DROP FUNCTION app.${name}();`);
      }
      // The failed ones hold no place.
      await download(`/bases/${at.base}/export/archive`, "member");
    },
  );
});

describe("nothing is told", () => {
  it("of a request for the headers alone, which are those of the export", async () => {
    expect(
      await told(async () => {
        for (const { path } of cases()) {
          const response = await open(path, "managerAgent", "HEAD");
          expect(response.status, path).toBe(200);
          expect(response.headers.get("content-disposition")).toContain(
            "attachment",
          );
          expect(await response.text()).toBe("");
        }
      }),
    ).toEqual([]);
  });

  it("of what is refused to a member without the place, a stranger and another workspace", async () => {
    expect(
      await told(async () => {
        for (const { path } of cases()) {
          const isWhole = path.startsWith("/workspaces/");
          for (const who of [
            ...(isWhole ? [] : (["plain", "plainAgent"] as const)),
            ...(["stranger", "strangerAgent", "outsider"] as const),
          ]) {
            await refusal(await open(path, who), 404, "not_found");
          }
        }
        // A place of another kind.
        for (const path of [
          `/projects/${at.teamspace}/export/tasks`,
          `/teamspaces/${at.project}/export/archive`,
          `/bases/${at.project}/export/archive`,
        ]) {
          await refusal(await open(path, "manager"), 404, "not_found");
        }
      }),
    ).toEqual([]);
    expect(
      await loggedBy(ws.other, () =>
        open(`/workspaces/${ws.own}/export`, "outsider"),
      ),
    ).toEqual([]);
  });

  it("of an export that finds another one of the account running", async () => {
    const { stdin, stdout } = psqlConnection("postgres");
    const held = new Promise<void>((resolve) => {
      let output = "";
      stdout!.setEncoding("utf8").on("data", (chunk: string) => {
        output += chunk;
        if (output.includes("held")) resolve();
      });
    });
    // As the one that runs does, see openSnapshot.
    stdin!.write(
      `SELECT pg_advisory_lock(hashtextextended('snapshot:export:account:${ids.member}:0', 0));\n\\echo held\n`,
    );
    await held;
    try {
      expect(
        await told(async () => {
          for (const path of [
            `/workspaces/${ws.own}/export`,
            `/teamspaces/${at.teamspace}/export/archive`,
            `/bases/${at.base}/export/archive`,
          ]) {
            await refusal(await send(path, "member"), 429, "rate_limited");
          }
        }),
      ).toEqual([]);
    } finally {
      stdin!.end();
    }
  });

  it("of anything personal, although the export runs", async () => {
    const logged = await told(async () => {
      for (const path of [
        `/projects/${at.ownProject}/export/tasks`,
        `/projects/${at.ownProject}/export/pages`,
        `/bases/${ownBase}/export/archive`,
        `/pages/${page.own}/export`,
        `/pages/${page.inOwnProject}/export`,
      ]) {
        for (const who of ["manager", "readOnly"] as const) {
          await download(path, who);
        }
      }
      // An archive is only made of pages of projects and teamspaces.
      await download(`/pages/${page.inOwnProject}/export/archive`, "manager");
      const own = `/workspaces/${ws.own}/personal-area/export`;
      await post(own, {});
      const state = await waitFor(
        async () => (await get<{ status: string }>(own)).status,
        (status) => status !== "pending",
        90_000,
        500,
      );
      expect(state).toBe("ready");
      await download(`${own}/content`, "manager");
      await ok(await call("DELETE", own), 204);
    });
    expect(logged).toEqual([]);
  });
});

describe("app.audit_export", () => {
  const ask = (who: Who, of: string, id: string) =>
    acting(who, `SELECT app.audit_export('${of}', '${id}');`);
  const all = (): [string, string][] => [
    ["project_tasks", at.project],
    ["project_pages", at.project],
    ["teamspace_pages", at.teamspace],
    ["teamspace_archive", at.teamspace],
    ["base_archive", at.base],
    ["page", page.chapter],
    ["page_archive", page.chapter],
    ["page_tree", page.chapter],
  ];

  it("writes nothing for whoever may not export", async () => {
    for (const workspace of [ws.own, ws.other]) {
      expect(
        await loggedBy(workspace, () => {
          for (const who of [
            ...(["plain", "plainAgent", "stranger", "outsider"] as const),
          ]) {
            for (const [of, id] of all()) {
              expect(ask(who, of, id), `${who} ${of}`).toBe("f");
            }
          }
          for (const who of ["stranger", "outsider"] as const) {
            expect(ask(who, "workspace_json", ws.own)).toBe("f");
          }
          // Nobody at all.
          expect(
            psqlSession(
              "buketz_app",
              `SELECT app.audit_export('project_tasks', '${at.project}'), app.audit_export('workspace_json', '${ws.own}');`,
            ),
          ).toBe("f|f");
        }),
      ).toEqual([]);
    }
  });

  it("writes nothing for what is of another kind, gone or unknown", async () => {
    expect(
      await told(() => {
        for (const [of, id] of [
          ["project_tasks", at.teamspace],
          ["teamspace_archive", at.project],
          ["base_archive", at.project],
          ["page", at.project],
          ["project_tasks", randomUUID()],
          ["page", randomUUID()],
          ["workspace_json", at.project],
        ] as const) {
          expect(ask("manager", of, id), of).toBe("f");
        }
        for (const of of ["", "deleted", "project", "personal_archive"]) {
          expect(ask("manager", of, at.project)).toContain("no such export");
        }
      }),
    ).toEqual([]);
  });

  it("only says that it may of what is personal, and nothing to an owner of the workspace", async () => {
    expect(
      await told(() => {
        for (const [of, id] of [
          ["project_tasks", at.ownProject],
          ["base_archive", ownBase],
          ["page_tree", page.own],
          ["page", page.inOwnProject],
        ] as const) {
          expect(ask("manager", of, id), of).toBe("t");
          expect(ask("owner", of, id), of).toBe("f");
        }
      }),
    ).toEqual([]);
  });

  it("does not take the parts of it that take more from the caller", () => {
    for (const statement of [
      `SELECT app.audit_exported_files('{}', NULL);`,
      `SELECT app.audit_exported_places('{${at.hidden}}', '{task}');`,
    ]) {
      expect(acting("plain", statement)).toContain("permission denied");
    }
  });
});

describe("whoever reads the log", () => {
  const LOG = `/workspaces/${ws.own}/audit-log`;
  type Page<T> = { data: T[] };
  let line: AuditLine;
  const read = async (who: Who, filter = "") =>
    (
      await get<Page<AuditLine>>(
        `${LOG}?action=exported&account=${ids.leaver}${filter}&limit=100`,
        who,
      )
    ).data;
  const contentsFor = async (who: Who) =>
    (await get<Page<AuditContent>>(`${LOG}/${line.id}/contents`, who)).data;
  beforeAll(async () => {
    secure("owner", "admin");
    // Sees two projects, of which the admin sees one.
    await download(`/workspaces/${ws.own}/export`, "leaver");
    line = (await read("owner"))[0]!;
  });

  it("sees the export of a workspace as one line with its places", async () => {
    expect(await read("owner")).toHaveLength(1);
    expect(line).toMatchObject({
      ...{ action: "exported", channel: "app", count: 2, place: null },
      actor: { type: "person", account: { id: ids.leaver } },
      kinds: [{ kind: "project", final: false, count: 2 }],
    });
    expect(await contentsFor("owner")).toMatchObject([
      {
        ...{ kind: "project", hidden: false, id: at.hidden, title: "Geheim" },
        ...{ contents: 2, after: { format: "json" } },
        // Once, although the log has it in two columns.
        places: [{ state: "available", id: at.hidden, name: "Geheim" }],
      },
      { id: at.project, contents: 5, places: [{ id: at.project }] },
    ]);
    expect((await contentsFor("owner"))[0]!.places).toHaveLength(1);
  });

  it("learns nothing of a place that it does not see but that there was one", async () => {
    expect(await read("admin")).toMatchObject([
      { id: line.id, count: 2, place: null },
    ]);
    const contents = await contentsFor("admin");
    expect(contents).toMatchObject([
      {
        ...{ kind: "project", hidden: true, id: null, title: null },
        ...{ titleId: null, contents: null, after: null, places: [] },
      },
      { hidden: false, id: at.project, contents: 5 },
    ]);
    const text = JSON.stringify([await read("admin"), contents]);
    for (const secret of [at.hidden, "Geheim"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("finds it by the places that it sees", async () => {
    const found = async (who: Who, filter: string) =>
      (await read(who, filter)).map(({ id }) => id);
    for (const who of ["owner", "admin"] as const) {
      expect(await found(who, `&place=${at.project}`)).toEqual([line.id]);
      expect(await found(who, "&search=kampagne")).toEqual([line.id]);
      expect(await found(who, `&place=${at.teamspace}`)).toEqual([]);
      const hidden = who === "owner" ? [line.id] : [];
      expect(await found(who, `&place=${at.hidden}`)).toEqual(hidden);
      expect(await found(who, "&search=geheim")).toEqual(hidden);
    }
  });
});
