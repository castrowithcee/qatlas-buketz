import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashPassword } from "better-auth/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { compose, psql, psqlSession, startWorker } from "./stack";

// Backs up the stack under test and restores into a second, empty one. Only compose.yaml describes
// the second stack, so it publishes no port and requests run inside its app container.
const run = randomBytes(4).toString("hex");
const target = `qatlas-one-restore-${run}`;
const directory = mkdtempSync(join(tmpdir(), "qatlas-one-backup-"));
process.env.BACKUP_PATH = directory;

const user = { id: randomUUID(), email: `backup-${run}@qatlas-one.test` };
const password = randomBytes(16).toString("hex");
const workspace = { id: randomUUID(), name: `Sicherung ${run}` };
const project = randomUUID();
const token = createApiTokenValue();

// Own database passwords: they come from the new system, never from the backup.
const targetEnv = {
  ...process.env,
  VIRUS_SCAN: "0", // no stand-in for the scanner here
  MIGRATOR_PASSWORD: randomBytes(16).toString("hex"),
  APP_PASSWORD: randomBytes(16).toString("hex"),
};

function onTarget(...args: string[]): string {
  return execFileSync(
    "docker",
    ["compose", "-f", "compose.yaml", "-p", target, ...args],
    { encoding: "utf8", env: targetEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
}

function restoreError(...args: string[]): string {
  try {
    onTarget("run", "--rm", ...args);
  } catch (error) {
    return String((error as { stderr: string }).stderr);
  }
  throw new Error("the restore was not refused");
}

// The container writes the files as its own user, so they are handled inside a container as well.
function inBackups(command: string): string {
  return compose([
    "run",
    "--rm",
    "--no-deps",
    "--entrypoint",
    "sh",
    "backup",
    "-c",
    `cd /backups && ${command}`,
  ]).trim();
}

// One line per table with a checksum of its rows, except the heartbeat, which any worker rewrites, and the time of the
// last backup, which a backup only writes when it is done.
const CHECKSUMS = `SELECT table_name || ' ' || (xpath('//c/text()', query_to_xml(format(
  'SELECT count(*) || '':'' || coalesce(md5(string_agg(t::text, '','' ORDER BY t::text)), '''') AS c FROM app.%I t',
  table_name), false, true, '')))[1]
FROM information_schema.tables WHERE table_schema = 'app' AND table_name NOT IN ('worker_heartbeat', 'instance_backup') ORDER BY 1;`;

function targetSql(sql: string): string {
  return onTarget(
    "exec",
    "-T",
    "db",
    "sh",
    "-c",
    'psql -h 127.0.0.1 -U postgres -d "$POSTGRES_DB" -tAq -c "$1"',
    "sh",
    sql,
  ).trim();
}

function targetRequest(
  path: string,
  init: { method?: string; headers: Record<string, string>; body?: string },
): { status: number; body: Record<string, unknown> } {
  const script = `const [path, init] = process.argv.slice(1);
const options = JSON.parse(init);
options.headers.origin = process.env.PUBLIC_URL;
fetch("http://127.0.0.1:3000" + path, options).then(async (r) =>
  console.log(JSON.stringify({ status: r.status, body: await r.json() })));`;
  return JSON.parse(
    onTarget(
      "exec",
      "-T",
      "app",
      "node",
      "-e",
      script,
      path,
      JSON.stringify(init),
    ),
  );
}

let file: string;
let before: string;

beforeAll(async () => {
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${user.id}', 'Sicherung', '${user.email}', true);
INSERT INTO app.auth_account (account_id, provider_id, user_id, password, updated_at)
  VALUES ('${user.id}', 'credential', '${user.id}', '${await hashPassword(password)}', now());
INSERT INTO app.workspace (id, name) VALUES ('${workspace.id}', '${workspace.name}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT '${workspace.id}', '${user.id}', id FROM app.role WHERE workspace_id IS NULL AND level = 'workspace' AND key = 'admin';
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace.id}', 'Projekt ${run}');
INSERT INTO app.api_token (user_id, name, token_hash, prefix)
  VALUES ('${user.id}', 'ok', '${token.hash}', '${token.displayPrefix}');`,
  );
  expect(out).not.toContain("ERROR");
  psql("postgres", "DELETE FROM app.instance_backup");
  let log: string;
  // Jobs left over from other test files would change rows between the backup and the checksums. A
  // clean stop lets the running ones finish, the due one below has to come through the restore.
  compose(["stop", "--timeout", "60", "worker"]);
  try {
    psql("postgres", "INSERT INTO app.job (type) VALUES ('files.cleanup')");
    log = compose(["run", "--rm", "backup"]);
    before = psqlSession("postgres", CHECKSUMS);
  } finally {
    await startWorker();
  }
  file =
    /^backup written: (qatlas-one-.+-\d{8}T\d{6}Z\.dump) \(\d+ bytes\)$/m.exec(
      log,
    )![1]!;
  onTarget("up", "-d", "--wait", "db");
}, 300_000);

afterAll(() => {
  try {
    onTarget("down", "-v");
  } finally {
    psqlSession(
      "postgres",
      `DELETE FROM app.workspace WHERE id = '${workspace.id}';
DELETE FROM app.auth_user WHERE id = '${user.id}';`,
    );
    inBackups("rm -f -- *.dump .*.partial");
    rmSync(directory, { recursive: true });
  }
}, 300_000);

describe("backup and restore", () => {
  it("leaves one finished file, readable by its owner only", () => {
    expect(inBackups("ls -A")).toBe(file);
    expect(inBackups("stat -c %a *.dump")).toBe("600");
  });

  it("refuses a backup of a newer version and unknown names", () => {
    const timestamp = file.slice(-"20270101T000000Z.dump".length);
    const named = (version: string) => {
      const copy = `qatlas-one-${version}-${timestamp}`;
      inBackups(`cp "${file}" "${copy}"`);
      return copy;
    };
    const image = (version: string) => [
      "-e",
      `APP_VERSION=${version}`,
      "restore",
    ];
    expect(restoreError(...image("0.9.0"), named("0.10.0"))).toContain(
      "comes from version 0.10.0, this image is 0.9.0",
    );
    expect(restoreError(...image("1.0.0-rc.1"), named("1.0.0"))).toContain(
      "comes from version 1.0.0, this image is 1.0.0-rc.1",
    );
    expect(restoreError("restore", `../${file}`)).toContain("not a file name");
    expect(restoreError("restore")).toContain("name the file");
    expect(targetSql("SELECT to_regnamespace('app') IS NULL")).toBe("t");
  });

  it("restores into an empty stack, where everything works as before", () => {
    onTarget("run", "--rm", "restore", file);
    expect(targetSql(CHECKSUMS)).toBe(before);
    // The backup does not know of itself, only of the one before, and there was none.
    const times = "SELECT count(*) FROM app.instance_backup";
    expect(psql("postgres", times)).toBe("1");
    expect(targetSql(times)).toBe("0");

    onTarget("up", "-d", "--wait");
    // Failures that other test files have left, or the sign-in asks for a proof against bots.
    targetSql("DELETE FROM app.rate_limit_counter");
    const signIn = (secret: string) =>
      targetRequest("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: user.email, password: secret }),
      }).status;
    expect(signIn(password)).toBe(200);
    expect(signIn(`${password}x`)).toBe(401);

    const bearer = { headers: { authorization: `Bearer ${token.token}` } };
    expect(targetRequest("/api/v1/me", bearer)).toMatchObject({
      status: 200,
      body: { id: user.id, email: user.email },
    });
    expect(
      JSON.stringify(targetRequest("/api/v1/workspaces", bearer).body),
    ).toContain(workspace.name);
    expect(
      targetSql(`SELECT name FROM app.project WHERE id = '${project}'`),
    ).toBe(`Projekt ${run}`);
  }, 300_000);

  it("never touches a database that is not empty", () => {
    targetSql(
      `UPDATE app.workspace SET name = 'Neuer Stand' WHERE id = '${workspace.id}'`,
    );
    expect(restoreError("restore", file)).toContain(
      "the database is not empty",
    );
    expect(
      targetSql(`SELECT name FROM app.workspace WHERE id = '${workspace.id}'`),
    ).toBe("Neuer Stand");
  });

  it("refuses a backup with a migration the image does not know", () => {
    targetSql(
      `INSERT INTO public.flyway_schema_history (installed_rank, version, description, type, script, installed_by, execution_time, success)
VALUES (9999, '209901010000', 'future', 'SQL', 'V209901010000__future.sql', 'test', 0, true)`,
    );
    const newer = /qatlas-one-\S+\.dump/.exec(
      onTarget("run", "--rm", "backup"),
    )![0];
    expect(restoreError("restore", newer)).toContain(
      "contains migration V209901010000__future.sql",
    );
  });
});
