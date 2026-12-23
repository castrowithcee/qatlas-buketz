// Twenty accounts write at the same time through the API of a running stack, first all on one page,
// then each on its own. Every write appends one paragraph to what the account just read; at the end
// every paragraph must be there. Creates its data with SQL and removes it again.
//
//   npx esbuild tests/load/page-writes.ts --bundle --platform=node --outfile=<dir>/page-writes.js
//   BUKETZ_TEST_URL=<PUBLIC_URL> BUKETZ_COMPOSE_PROJECT=<name> COMPOSE_ENV_FILES=.env,secrets.env
//     node <dir>/page-writes.js      (from the folder with compose.yaml)
//
// WRITES sets the writes per account and page set (default 5). A token may make 120 requests a
// minute and every write takes two, so more than 25 ends in 429.
import { randomBytes, randomUUID } from "node:crypto";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql } from "../integration/stack";

const ACCOUNTS = 20;
const WRITES = Number(process.env.WRITES ?? 5);
const run = randomBytes(4).toString("hex");
const workspace = randomUUID();
const project = randomUUID();
const type = randomUUID();
const writers = Array.from({ length: ACCOUNTS }, () => ({
  id: randomUUID(),
  ...createApiTokenValue(),
}));
const users = writers.map(({ id }) => `'${id}'`).join(",");
const sql = (text: string) => psql("postgres", text);

function setup(): void {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  sql(
    `BEGIN;
INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${writers.map(({ id }, n) => `('${id}', 'Writer ${n}', 'writer-${n}-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Writes ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT '${workspace}', id, ${role("member")} FROM app.auth_user WHERE id IN (${users});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'P');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${project}', '${workspace}', 'project', id, ${role("project_manager")} FROM app.auth_user WHERE id IN (${users});
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${type}', '${workspace}', 'Plan', 2);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${writers.map(({ id, hash }) => `('${id}', 'writes ${run}', '${hash}', 'x')`).join(",")};
COMMIT;`,
  );
}

function cleanUp(): void {
  sql(
    `DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${users}));
DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${workspace}');
DELETE FROM app.workspace WHERE id = '${workspace}';
DELETE FROM app.auth_user WHERE id IN (${users});`,
  );
}

const call = (
  writer: number,
  url: string,
  init: RequestInit = {},
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    ...init,
    headers: {
      Authorization: `Bearer ${writers[writer]!.token}`,
      ...headers,
    },
  });

async function createPage(writer: number): Promise<string> {
  const response = await call(
    writer,
    `/api/v1/projects/${project}/pages`,
    {
      method: "POST",
      body: JSON.stringify({ title: "Seite", type, content: "Anfang" }),
    },
    { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
  );
  if (response.status !== 201) {
    throw new Error(`Page not created: ${response.status}`);
  }
  return ((await response.json()) as { id: string }).id;
}

async function readContent(writer: number, url: string) {
  const response = await call(writer, url);
  if (response.status !== 200) throw new Error(`GET ${response.status}`);
  return {
    text: await response.text(),
    etag: response.headers.get("etag")!,
  };
}

async function measure(name: string, pages: string[]): Promise<boolean> {
  const times: number[] = [];
  const failures: string[] = [];
  const written: [string, string][] = [];
  await Promise.all(
    writers.map(async (_, writer) => {
      const page = pages[writer % pages.length]!;
      const url = `/api/v1/pages/${page}/content`;
      for (let n = 0; n < WRITES; n++) {
        const paragraph = `w${writer}n${n}x${run}`;
        try {
          const { text, etag } = await readContent(writer, url);
          const start = performance.now();
          const response = await call(
            writer,
            url,
            { method: "PUT", body: `${text}\n${paragraph}\n` },
            {
              "Content-Type": "text/markdown",
              "If-Match": etag,
              "Idempotency-Key": randomUUID(),
            },
          );
          const body = await response.text();
          times.push(performance.now() - start);
          if (response.status === 200) written.push([page, paragraph]);
          else {
            const code = (JSON.parse(body) as { error?: { code?: string } })
              .error?.code;
            failures.push(`${response.status} ${code}`);
          }
        } catch (error) {
          failures.push((error as Error).message);
        }
      }
    }),
  );
  const texts = new Map<string, string>();
  for (const page of pages) {
    const url = `/api/v1/pages/${page}/content`;
    texts.set(page, (await readContent(0, url)).text);
  }
  const missing = written.filter(
    ([page, paragraph]) => !texts.get(page)!.includes(paragraph),
  );
  times.sort((a, b) => a - b);
  const at = (share: number) =>
    times[Math.ceil(times.length * share) - 1]?.toFixed(0) ?? "-";
  console.log(
    `| ${name} | ${written.length}/${ACCOUNTS * WRITES} | ${at(0.5)} | ${at(0.95)} | ${at(1)} | ${failures.length} | ${missing.length} |`,
  );
  for (const failure of new Set(failures)) console.log(`failure: ${failure}`);
  return failures.length === 0 && missing.length === 0;
}

async function main(): Promise<void> {
  setup();
  try {
    const shared = await createPage(0);
    const own: string[] = [];
    for (let writer = 0; writer < ACCOUNTS; writer++) {
      own.push(await createPage(writer));
    }
    console.log(
      "| Writes | Stored | p50 ms | p95 ms | max ms | Failures | Missing |",
    );
    console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
    const results = [
      await measure("20 accounts, one page", [shared]),
      await measure("20 accounts, 20 pages", own),
    ];
    if (!results.every(Boolean)) process.exitCode = 1;
  } finally {
    cleanUp();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
