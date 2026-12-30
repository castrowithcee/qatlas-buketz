import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  baseUrl,
  compose,
  psql,
  psqlSession,
  s3TestServer,
  waitFor,
} from "./stack";

// Backup and restore of files, once per storage driver, each into a second, empty stack. The S3
// part runs a second app container on the stack under test, with STORAGE_DRIVER=s3.
const run = randomBytes(4).toString("hex");
const directory = mkdtempSync(join(tmpdir(), "qatlas-one-files-backup-"));
process.env.BACKUP_PATH = directory;

const s3 = s3TestServer();
const s3Env = {
  STORAGE_DRIVER: "s3",
  STORAGE_S3_ENDPOINT: s3.internalUrl,
  STORAGE_S3_BUCKET: s3.bucket,
  STORAGE_S3_ACCESS_KEY_ID: s3.accessKeyId,
  STORAGE_S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
  // The worker of the stack under test does not know this storage.
  VIRUS_SCAN: "0",
};
const s3App = {
  name: `qatlas-one-s3-app-${run}`,
  port: process.env.CI_S3_APP_PORT ?? "3001",
};

const user = randomUUID();
const workspace = randomUUID();
const project = randomUUID();
const teamspace = randomUUID();
const token = createApiTokenValue();
const auth = { Authorization: `Bearer ${token.token}` };
const MB = 1024 * 1024;

const sha256 = (content: Uint8Array) =>
  createHash("sha256").update(content).digest("hex");

/** A second system that only compose.yaml describes: no published port, its own volumes. */
function secondStack(name: string, env: Record<string, string>) {
  const run = (...args: string[]) =>
    execFileSync(
      "docker",
      ["compose", "-f", "compose.yaml", "-p", name, ...args],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          VIRUS_SCAN: "0", // no stand-in for the scanner here
          MIGRATOR_PASSWORD: "migrator-of-the-new-system",
          APP_PASSWORD: "app-of-the-new-system",
          ...env,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  const inRestore = (command: string) =>
    run("run", "--rm", "--entrypoint", "sh", "restore", "-c", command).trim();
  return {
    name,
    run,
    inRestore,
    refused(...args: string[]): string {
      try {
        run("run", "--rm", ...args);
      } catch (error) {
        return String((error as { stderr: string }).stderr);
      }
      throw new Error("the restore was not refused");
    },
    isEmpty: () =>
      run(
        "exec",
        "-T",
        "db",
        "sh",
        "-c",
        `psql -h 127.0.0.1 -U postgres -d "$POSTGRES_DB" -tAc "SELECT to_regnamespace('app') IS NULL"`,
      ).trim() === "t" && inRestore("find /data/files ! -type d") === "",
    /** Status and SHA-256 of a download, requested inside the app container. */
    download(fileId: string): string {
      const script = `const [url, authorization] = process.argv.slice(1);
fetch(url, { headers: { authorization } }).then(async (r) => console.log(r.status + " " +
  require("node:crypto").createHash("sha256").update(Buffer.from(await r.arrayBuffer())).digest("hex")));`;
      return run(
        "exec",
        "-T",
        "app",
        "node",
        "-e",
        script,
        `http://127.0.0.1:3000/api/v1/files/${fileId}/content`,
        auth.Authorization,
      ).trim();
    },
  };
}

/** Uploads a file and a second version of it; returns both contents. */
async function uploadTwoVersions(base: string) {
  const first = new Uint8Array(randomBytes(6 * MB));
  const second = new Uint8Array(randomBytes(1000));
  const send = async (
    path: string,
    body: Uint8Array<ArrayBuffer>,
    headers = {},
  ) => {
    const response = await fetch(new URL(path, base), {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": randomUUID(), ...headers },
      body,
    });
    const file = await response.json();
    expect(response.status, JSON.stringify(file)).toBe(201);
    return file as { id: string; version: number };
  };
  const file = await send(
    `/api/v1/projects/${project}/files?name=Bericht.bin`,
    first,
  );
  await send(`/api/v1/files/${file.id}/versions`, second, {
    "If-Match": "1",
  });
  const download = async () => {
    const response = await fetch(
      new URL(`/api/v1/files/${file.id}/content`, base),
      { headers: auth },
    );
    expect(response.status).toBe(200);
    return sha256(new Uint8Array(await response.arrayBuffer()));
  };
  expect(await download()).toBe(sha256(second));
  return { id: file.id, first, second };
}

// In the order of the uploads.
const keys = () =>
  psql(
    "postgres",
    `SELECT storage_key FROM app.file_version WHERE workspace_id = '${workspace}' ORDER BY created_at`,
  ).split("\n");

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
const writtenDump = (log: string) =>
  /^backup written: (qatlas-one-.+-\d{8}T\d{6}Z\.dump) /m.exec(log)![1]!;
const inApp = (command: string) =>
  compose(["exec", "-T", "app", "sh", "-c", command]).trim();

beforeAll(() => {
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${user}', 'Sicherung', 'dateien-backup-${run}@qatlas-one.test', true);
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Dateisicherung ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT '${workspace}', '${user}', id FROM app.role WHERE workspace_id IS NULL AND level = 'workspace' AND key = 'member';
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'P');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id)
  SELECT '${project}', '${workspace}', '${user}', id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager';
BEGIN;
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${workspace}', 'T');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${teamspace}', '${workspace}', 'teamspace', '${user}', id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager';
COMMIT;
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${user}', 'ok', '${token.hash}', '${token.displayPrefix}');`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(async () => {
  psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id = '${workspace}';
DELETE FROM app.auth_user WHERE id = '${user}';`,
  );
  // Leaves no content behind for the tests that count the storage.
  psql("buketz_app", "INSERT INTO job (type) VALUES ('files.cleanup')");
  await waitFor(
    async () => psql("postgres", "SELECT count(*) FROM app.file_removal"),
    (count) => count === "0",
    30_000,
    500,
  );
  inBackups("rm -f -- *.dump *.files.tar .*.partial");
  rmSync(directory, { recursive: true });
}, 300_000);

describe("files on the filesystem", () => {
  const target = secondStack(`qatlas-one-files-${run}`, {});
  let file: Awaited<ReturnType<typeof uploadTwoVersions>>;
  let dump: string;
  let archive: string;
  /** A file of a teamspace, beside the one of the project. */
  let team: { id: string; content: Uint8Array<ArrayBuffer> };
  /** The key of what was uploaded for an import of pages, which stays for the tests of S3. */
  let importKey: string;

  beforeAll(async () => {
    file = await uploadTwoVersions(baseUrl);
    const content = new Uint8Array(randomBytes(500));
    const response = await fetch(
      new URL(`/api/v1/teamspaces/${teamspace}/files?name=Team.bin`, baseUrl),
      {
        method: "POST",
        headers: { ...auth, "Idempotency-Key": randomUUID() },
        body: content,
      },
    );
    expect(response.status).toBe(201);
    team = { id: ((await response.json()) as { id: string }).id, content };
    const post = async (path: string, body: string) => {
      const answer = await fetch(new URL(path, baseUrl), {
        method: "POST",
        headers: { ...auth, "Idempotency-Key": randomUUID() },
        body,
      });
      expect(answer.status).toBe(201);
      return answer.json();
    };
    const { id } = await post(
      `/api/v1/projects/${project}/page-imports`,
      JSON.stringify({ source: "Bericht" }),
    );
    // A tab in the path must not move the columns of the dump.
    await post(`/api/v1/page-imports/${id}/files?path=a%09b.md`, "# Offen");
    importKey = psql(
      "postgres",
      `SELECT storage_key FROM app.page_import_content WHERE import_id = '${id}'`,
    );
    const log = compose(["run", "--rm", "backup"]);
    dump = writtenDump(log);
    archive = dump.replace(/\.dump$/, ".files.tar");
    expect(log).toContain(`files written: ${archive} (4 files)`);
    target.run("up", "-d", "--wait", "db");
  }, 300_000);

  afterAll(() => {
    target.run("down", "-v");
    psql(
      "postgres",
      `DELETE FROM app.file WHERE workspace_id = '${workspace}'`,
    );
  }, 300_000);

  it("leaves the dump and the archive, readable by their owner only", () => {
    expect(inBackups("ls -A").split("\n").sort()).toEqual(
      [dump, archive].sort(),
    );
    expect(inBackups(`stat -c %a ${dump} ${archive}`)).toBe("600\n600");
  });

  it("writes no backup when a file is missing, and names no file name", () => {
    const [key] = keys();
    const listed = inBackups("ls -A");
    inApp(`mv /data/files/${key} /data/files/.tmp/held`);
    try {
      let message = "";
      try {
        compose(["run", "--rm", "backup"]);
      } catch (error) {
        message = String((error as { stderr: string }).stderr);
      }
      expect(message).toContain("backup failed, nothing was written");
      expect(message).toContain(key);
      expect(message).not.toContain("Bericht");
      expect(inBackups("ls -A")).toBe(listed);
    } finally {
      inApp(`mv /data/files/.tmp/held /data/files/${key}`);
    }
  });

  it("refuses a missing or changed file and leaves the system empty", () => {
    const [first, second, third] = keys();
    const broken = (time: string, command: string) => {
      const name = `qatlas-one-dev-20000101T${time}Z`;
      inBackups(
        `cp ${dump} ${name}.dump && mkdir /tmp/x && tar -C /tmp/x -xf ${archive} && ${command.replace("OUT", `/backups/${name}.files.tar`)}`,
      );
      return `${name}.dump`;
    };
    const changed = broken(
      "000001",
      `echo x >> /tmp/x/${first} && tar -C /tmp/x -cf OUT ${first} ${second} ${third}`,
    );
    const missing = broken("000002", `tar -C /tmp/x -cf OUT ${first} ${third}`);
    const without = broken("000003", "true");
    expect(target.refused("restore", changed)).toContain(
      `missing or changed in ${changed.replace(/dump$/, "files.tar")}, for example:\n${first}`,
    );
    expect(target.refused("restore", missing)).toContain(
      `for example:\n${second}`,
    );
    expect(target.refused("restore", without)).toContain(
      "files.tar is missing",
    );
    expect(target.isEmpty()).toBe(true);
  }, 300_000);

  it("refuses a file storage that is not empty", () => {
    target.inRestore("echo old > /data/files/old");
    expect(target.refused("restore", dump)).toContain(
      "the file storage is not empty",
    );
    expect(target.inRestore("cat /data/files/old")).toBe("old");
    target.inRestore("rm /data/files/old");
    expect(target.isEmpty()).toBe(true);
  });

  it("restores every version into the empty system", () => {
    expect(target.run("run", "--rm", "restore", dump)).toContain(
      "files restored and verified: 4",
    );
    target.run("up", "-d", "--wait");
    expect(target.download(file.id)).toBe(`200 ${sha256(file.second)}`);
    expect(target.download(team.id)).toBe(`200 ${sha256(team.content)}`);
    expect(target.inRestore(`cat /data/files/${importKey}`)).toBe("# Offen");
    const sums = target.run(
      "exec",
      "-T",
      "app",
      "sh",
      "-c",
      `cd /data/files && sha256sum ${keys().join(" ")} | cut -c 1-64`,
    );
    expect(sums.trim().split("\n")).toEqual([
      sha256(file.first),
      sha256(file.second),
      sha256(team.content),
    ]);
  }, 300_000);
});

describe("files in S3", () => {
  const target = secondStack(`qatlas-one-files-s3-${run}`, s3Env);
  const base = `http://127.0.0.1:${s3App.port}`;
  let file: Awaited<ReturnType<typeof uploadTwoVersions>>;
  let dump: string;

  beforeAll(async () => {
    compose([
      "run",
      "-d",
      "--no-deps",
      "--name",
      s3App.name,
      "-p",
      `127.0.0.1:${s3App.port}:3000`,
      ...Object.entries(s3Env).flatMap(([key, value]) => [
        "-e",
        `${key}=${value}`,
      ]),
      "app",
    ]);
    const status = await waitFor(
      async () => (await fetch(new URL("/anmelden", base))).status,
      (value) => value === 200,
      60_000,
    );
    expect(status).toBe(200);
  }, 300_000);

  afterAll(() => {
    try {
      execFileSync("docker", [
        "network",
        "disconnect",
        `${target.name}_default`,
        compose(["ps", "-q", "s3"]).trim(),
      ]);
    } finally {
      target.run("down", "-v");
      execFileSync("docker", ["rm", "-f", s3App.name]);
    }
  }, 300_000);

  it("uploads, downloads and adds a version through the API", async () => {
    file = await uploadTwoVersions(base);
    // Nothing of it went to the volume of the app.
    expect(
      inApp(
        `ls ${keys()
          .map((key) => `/data/files/${key}`)
          .join(" ")} 2>/dev/null || true`,
      ),
    ).toBe("");
  });

  it("keeps the files out of the backup and says so", () => {
    const log = compose(["run", "--rm", "-e", "STORAGE_DRIVER=s3", "backup"]);
    expect(log).toContain("files NOT included");
    dump = writtenDump(log);
    expect(
      inBackups(
        `ls ${dump.replace(/\.dump$/, ".files.tar")} 2>/dev/null || true`,
      ),
    ).toBe("");
  });

  it("restores only when the files are reachable in the bucket", () => {
    target.run("up", "-d", "--wait", "db");
    execFileSync("docker", [
      "network",
      "connect",
      "--alias",
      "s3",
      `${target.name}_default`,
      compose(["ps", "-q", "s3"]).trim(),
    ]);
    expect(
      target.refused("-e", `STORAGE_S3_BUCKET=none-${run}`, "restore", dump),
    ).toContain("not reachable in the bucket");
    expect(target.isEmpty()).toBe(true);

    const log = target.run("run", "--rm", "restore", dump);
    expect(log).toContain("files found in the bucket: 2");
    // What an import still held at the backup may be gone since.
    expect(log).toContain("1 contents of unfinished imports are no");
    target.run("up", "-d", "--wait");
    expect(target.download(file.id)).toBe(`200 ${sha256(file.second)}`);
  }, 300_000);
});
