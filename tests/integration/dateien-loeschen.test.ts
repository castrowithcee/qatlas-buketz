import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { afterAll, expect, it } from "vitest";
import { createStorageKey } from "@/lib/storage";
import { psql, psqlConnection, psqlSession, waitFor } from "./stack";

// A workspace, project or teamspace is deleted while the worker writes about one of its files or
// pages. What the worker does is called with SQL here, so that both overlap for sure.
const run = randomBytes(4).toString("hex");
const workspaces: string[] = [];

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN (${workspaces.map((id) => `'${id}'`).join(",")});`,
  );
  expect(out).not.toContain("ERROR");
});

/** A workspace with a project, a teamspace and released files, the later ones newer. */
function fixture(
  place: "project" | "teamspace" = "project",
  count = 1,
  state = "clean",
) {
  const ids = {
    workspace: randomUUID(),
    project: randomUUID(),
    teamspace: randomUUID(),
    page: randomUUID(),
  };
  const files = Array.from({ length: count }, () => randomUUID());
  workspaces.push(ids.workspace);
  const out = psqlSession(
    "postgres",
    `BEGIN;
INSERT INTO app.workspace (id, name) VALUES ('${ids.workspace}', 'Löschen ${run}');
INSERT INTO app.project (id, workspace_id, name) VALUES ('${ids.project}', '${ids.workspace}', 'P');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${ids.teamspace}', '${ids.workspace}', 'T');
INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id)
  SELECT '${ids.page}', '${ids.workspace}', '${ids[place]}', 1, 'Seite', id FROM app.page_type
   WHERE workspace_id = '${ids.workspace}' ORDER BY position LIMIT 1;
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id)
  SELECT id, workspace_id, 1, title, type_id FROM app.page WHERE id = '${ids.page}';
${files
  .map(
    (
      id,
      i,
    ) => `INSERT INTO app.file (id, workspace_id, ${place}_id, name) VALUES ('${id}', '${ids.workspace}', '${ids[place]}', 'a.txt');
INSERT INTO app.file_version
  (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, scanned_at, created_at)
  VALUES ('${id}', '${ids.workspace}', 1, 'a.txt', 'text/plain', 1, repeat('0', 64), '${createStorageKey()}',
          '${state}', ${state === "clean" ? "now()" : "NULL"}, now() + interval '${i} seconds');`,
  )
  .join("\n")}
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
  return { ...ids, files };
}

/** One database session whose statements run one after the other, each with its output. */
function session() {
  const proc = psqlConnection("postgres");
  let out = "";
  proc.stdout!.setEncoding("utf8").on("data", (chunk) => (out += chunk));
  return {
    async run(sql: string): Promise<string> {
      const from = out.length;
      const end = `@@${randomUUID()}@@`;
      proc.stdin!.write(`${sql}\n\\echo ${end}\n`);
      await waitFor(
        async () => out,
        (text) => text.includes(end),
        30_000,
        50,
      );
      expect(out).toContain(end);
      return out.slice(from, out.indexOf(end)).trim();
    },
    // Resolves once its locks are gone. The calls of psql() block this process, so a session that is
    // still to be closed would keep them waiting for ever.
    async end() {
      const closed = once(proc, "close");
      proc.stdin!.end();
      await closed;
    },
  };
}

const isWaiting = (marker: string) =>
  waitFor(
    async () =>
      psql(
        "postgres",
        `SELECT count(*) FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE '%${marker}%' AND pid <> pg_backend_pid()`,
      ),
    (count) => count === "1",
    20_000,
    100,
  );

const text = (file: string) =>
  `SELECT app.record_file_text('${file}', 1, 'read', 'Wort${run}', false, NULL)`;
const failure = (file: string) =>
  `SELECT app.record_file_text_failure('${file}', 1)`;
const scan = (file: string) =>
  `SELECT app.record_file_scan('${file}', 1, 'blocked', 'Fund')`;

it.each([
  ["workspace", "project", text],
  ["workspace", "teamspace", text],
  ["project", "project", text],
  ["teamspace", "teamspace", text],
  ["workspace", "project", failure],
  ["workspace", "project", scan],
] as const)(
  "deletes a %s with a file in a %s while the worker writes about it",
  async (table, place, write) => {
    const { files, ...ids } = fixture(place);
    const deletion = session();
    const worker = session();
    try {
      // The deletion locks this row first and only then gets to the file.
      await deletion.run(
        `BEGIN; SELECT 1 FROM app.${table} WHERE id = '${ids[table]}' FOR UPDATE;`,
      );
      const marker = randomUUID();
      const written = worker.run(`${write(files[0]!)} /* ${marker} */;`);
      expect(await isWaiting(marker)).toBe("1");
      const deleted = await deletion.run(
        `DELETE FROM app.${table} WHERE id = '${ids[table]}'; COMMIT;`,
      );
      expect(deleted).not.toContain("ERROR");
      expect(await written).not.toContain("ERROR");
    } finally {
      await Promise.all([deletion.end(), worker.end()]);
    }
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.file WHERE id = '${files[0]}'`,
      ),
    ).toBe("0");
  },
);

// As the job does that follows the content of a page. New words of the search need the workspace.
const content = (page: string, marker: string) =>
  `BEGIN; SELECT set_config('buketz.followed_page', '${page}', true);
SELECT app.lock_page_content('${page}') /* ${marker} */;
INSERT INTO app.page_content (page_id, workspace_id, revision, content)
  SELECT id, workspace_id, 1, '{"type": "doc", "content": [{"type": "paragraph",
         "content": [{"type": "text", "text": "Neu${run}"}]}]}' FROM app.page WHERE id = '${page}'
  /* ${marker} */;
COMMIT;`;
const change = (page: string, marker: string) =>
  `SELECT app.record_page_change('${page}') /* ${marker} */;`;

it.each([
  ["workspace", "project", content],
  ["workspace", "teamspace", content],
  ["project", "project", content],
  ["teamspace", "teamspace", content],
  ["workspace", "project", change],
] as const)(
  "deletes a %s with a page in a %s while the worker follows it",
  async (table, place, follow) => {
    const { page, ...ids } = fixture(place);
    const deletion = session();
    const worker = session();
    try {
      await deletion.run(
        `BEGIN; SELECT 1 FROM app.${table} WHERE id = '${ids[table]}' FOR UPDATE;`,
      );
      const marker = randomUUID();
      const followed = worker.run(follow(page, marker));
      expect(await isWaiting(marker)).toBe("1");
      const deleted = await deletion.run(
        `DELETE FROM app.${table} WHERE id = '${ids[table]}'; COMMIT;`,
      );
      expect(deleted).not.toContain("ERROR");
      expect(await followed).not.toContain("ERROR");
    } finally {
      await Promise.all([deletion.end(), worker.end()]);
    }
    expect(
      psql("postgres", `SELECT count(*) FROM app.page WHERE id = '${page}'`),
    ).toBe("0");
  },
);

it("does not stop a deletion between two files while it queues open versions", async () => {
  const { workspace, files } = fixture("project", 2);
  const [first, second] = files as [string, string];
  const lock = (file: string) =>
    `SELECT number FROM app.file_version WHERE file_id = '${file}' FOR UPDATE;`;
  const deletion = session();
  const worker = session();
  try {
    await deletion.run(`BEGIN; ${lock(first)}`);
    // Takes the second up first, it is newer, and does not wait for the other.
    const out = await worker.run(
      `BEGIN; SELECT app.queue_unread_file_versions(1000) /* ${workspace} */;
SELECT 'open: ' || count(*) FROM app.file_text WHERE file_id = '${second}'; ROLLBACK;`,
    );
    expect(out).not.toContain("ERROR");
    expect(out).toContain("open: 1");
    expect(await deletion.run(`${lock(second)} COMMIT;`)).not.toContain(
      "ERROR",
    );
  } finally {
    await Promise.all([deletion.end(), worker.end()]);
  }
});

it.each([
  ["pending", "app.requeue_pending_scans(1000)"],
  ["unscanned", "app.claim_rescan()"],
])(
  "leaves a %s version of a workspace being deleted to that",
  async (state, call) => {
    const { workspace, files } = fixture("project", 1, state);
    const deletion = session();
    const worker = session();
    const tried = `SELECT scan_tried_at IS NULL FROM app.file_version WHERE file_id = '${files[0]}';`;
    try {
      await deletion.run(
        `BEGIN; SELECT 1 FROM app.workspace WHERE id = '${workspace}' FOR UPDATE;`,
      );
      const before = await worker.run(tried);
      expect(await worker.run(`BEGIN; SELECT ${call};`)).not.toContain("ERROR");
      expect(await worker.run(`${tried} ROLLBACK;`)).toBe(before);
    } finally {
      await Promise.all([deletion.end(), worker.end()]);
    }
  },
);
