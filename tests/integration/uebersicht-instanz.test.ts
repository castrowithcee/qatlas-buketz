import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { InstanceOverview } from "@/lib/instance-overview";
import type { Reason, Service } from "@/lib/instance-overview/reasons";
import { createStorageKey } from "@/lib/storage";
import {
  baseUrl,
  compose,
  psql,
  psqlSession,
  startWorker,
  waitFor,
} from "./stack";
import {
  admin,
  area,
  calculate,
  ids as people,
  MB,
  newFile,
  place,
  setUp,
  sql,
  tearDown,
  tokens,
  ws,
  type Name,
} from "./uebersicht-workspace-daten";

// What an instance admin sees of the state of the instance. The services of the stack are stopped one after the
// other, and every one of them runs again at the end of its test.

const run = randomBytes(4).toString("hex");
const accounts = {
  /** Admin of the instance with a second factor and without a workspace. */
  boss: randomUUID(),
  /** The same without a second factor. */
  half: randomUUID(),
  nobody: randomUUID(),
};
type Caller = keyof typeof accounts | Name;
const cookies: Partial<Record<Caller, string>> = {};
const directory = mkdtempSync(join(tmpdir(), "qatlas-one-overview-"));
process.env.BACKUP_PATH = directory;

let secret: string;
/** Signs the account in, without a password. */
function signIn(who: Caller, id: string) {
  const token = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  cookies[who] =
    `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
  admin(
    `INSERT INTO app.auth_session (expires_at, token, updated_at, user_id) VALUES (now() + interval '1 hour', '${token}', now(), '${id}');`,
  );
}

const ask = (headers: Record<string, string>) =>
  fetch(new URL("/api/v1/instance/overview", baseUrl), { headers });
async function overview(): Promise<InstanceOverview> {
  const response = await ask({ Cookie: cookies.boss! });
  expect(response.status).toBe(200);
  return ((await response.json()) as { overview: InstanceOverview }).overview;
}
async function refusal(headers: Record<string, string>) {
  const response = await ask(headers);
  const { error } = (await response.json()) as { error: { code: string } };
  return `${response.status} ${error.code}`;
}

type Reasons = Record<Service, Reason | null>;
const reasonsOf = ({ services }: InstanceOverview) =>
  Object.fromEntries(
    Object.entries(services).map(([service, { reason }]) => [service, reason]),
  ) as Reasons;
const reasons = async () => reasonsOf(await overview());
/** The reasons once they are the expected ones, or what they are after a while. */
const reasonsLike = (expected: Reasons) =>
  waitFor(
    reasons,
    (found) =>
      Object.entries(expected).every(
        ([service, reason]) => found[service as Service] === reason,
      ),
    90_000,
    1000,
  );
/** While disturb holds, the expected services say so and all others what they said before. */
async function showsOnly(
  expected: Partial<Reasons>,
  disturb: () => void,
  mend: () => Promise<void> | void,
) {
  const before = await reasons();
  for (const service of Object.keys(expected) as Service[]) {
    expect(before[service], service).toBeNull();
  }
  try {
    disturb();
    const during = { ...before, ...expected };
    expect(await reasonsLike(during)).toEqual(during);
  } finally {
    await mend();
  }
  expect(await reasonsLike(before)).toEqual(before);
}

const inApp = (...command: string[]) =>
  compose(["exec", "-T", "app", ...command]).trim();
const setBackupTime = (value: string) =>
  admin(`INSERT INTO app.instance_backup (finished_at) VALUES (${value})
  ON CONFLICT (only_one) DO UPDATE SET finished_at = excluded.finished_at;`);

beforeAll(async () => {
  secret = inApp("printenv", "BETTER_AUTH_SECRET");
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${Object.entries(accounts)
    .map(
      ([name, id]) =>
        `('${id}', '${name}', '${name}-instanz-${run}@qatlas-one.test', true, ${name === "boss"})`,
    )
    .join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${accounts.boss}', true);
INSERT INTO app.instance_admin (user_id) VALUES ('${accounts.boss}'), ('${accounts.half}');
-- What other files have left behind is none of the troubles here.
UPDATE app.job SET finished_at = finished_at - interval '8 days' WHERE status = 'failed' AND finished_at > now() - interval '8 days';`);
  for (const [name, id] of Object.entries(accounts)) {
    signIn(name as Caller, id);
  }
});

afterAll(() => {
  const own = Object.values(accounts)
    .map((id) => `'${id}'`)
    .join(",");
  admin(`DELETE FROM app.job WHERE payload ->> 'test' = '${run}';
DELETE FROM app.auth_user WHERE id IN (${own});`);
  // The container writes as root.
  compose([
    ...["run", "--rm", "--no-deps", "--entrypoint", "sh", "backup"],
    ...["-c", "rm -f -- /backups/*.dump /backups/.*.partial"],
  ]);
  rmSync(directory, { recursive: true });
});

describe("workspaces, accounts and storage", () => {
  beforeAll(() => {
    setUp();
    for (const name of ["owner", "anna", "ben", "outsider", "guest"] as const) {
      signIn(name, people[name]);
    }
    calculate("week");
  });
  afterAll(tearDown);

  const own = ({ storage }: InstanceOverview) =>
    storage.workspaces.find(({ id }) => id === ws.own)!;

  it("are for an instance admin in person with a second factor alone", async () => {
    for (const [who, expected] of Object.entries({
      owner: "403 forbidden",
      anna: "403 forbidden",
      ben: "403 forbidden",
      guest: "403 forbidden",
      outsider: "403 forbidden",
      nobody: "403 forbidden",
      half: "403 totp_required",
    })) {
      expect(await refusal({ Cookie: cookies[who as Caller]! }), who).toBe(
        expected,
      );
    }
    expect(await refusal({})).toBe("401 unauthenticated");
    // Not even with a session next to it.
    for (const Cookie of ["", cookies.boss!]) {
      expect(
        await refusal({
          Authorization: `Bearer ${tokens.instance.token}`,
          Cookie,
        }),
      ).toBe("403 token_not_allowed");
    }
  });

  it("leave the app no way around", () => {
    const as = (account: string, statement: string, token = "") =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${account}', true), set_config('buketz.acting_token', '${token}', true) \\g /dev/null
${statement};
ROLLBACK;`,
      );
    for (const statement of [
      "SELECT app.record_backup()",
      "INSERT INTO app.instance_backup (finished_at) VALUES (now())",
      "UPDATE app.instance_backup SET finished_at = now()",
      "DELETE FROM app.instance_backup",
      "SELECT * FROM app.instance_storage",
    ]) {
      expect(as(accounts.boss, statement), statement).toContain(
        "permission denied",
      );
      expect(as("", statement), statement).toContain("permission denied");
    }
    expect(
      as(accounts.boss, "SELECT app.refresh_instance_storage()"),
    ).toContain("only the worker does this");
    const read = "SELECT app.read_instance_overview()";
    for (const refused of [
      as("", read),
      as(accounts.half, read),
      as(people.owner, read),
      as(people.anna, read),
      as(people.outsider, read),
      as(people.instance, read, tokens.instance.id),
    ]) {
      expect(refused).toContain("only an instance admin sees the overview");
    }
    expect(as(people.instance, read)).toContain('"accounts"');
  });

  it("name every workspace with the sum that its owners see", async () => {
    const found = await overview();
    const usage = await fetch(
      new URL(`/api/v1/workspaces/${ws.own}/usage`, baseUrl),
      { headers: { Authorization: `Bearer ${tokens.owner.token}` } },
    );
    const { storage } = (
      (await usage.json()) as { usage: { storage: { totalBytes: number } } }
    ).usage;
    expect(own(found)).toEqual({
      id: ws.own,
      name: expect.stringMatching(/^Übersicht 1 /),
      bytes: 300 + 1080 + 500 + 5040 + 7,
    });
    expect(own(found).bytes).toBe(storage.totalBytes);
    expect(found.storage.workspaces).toHaveLength(
      Number(sql("SELECT count(*) FROM app.workspace")),
    );
    expect(found.storage.totalBytes).toBe(
      found.storage.workspaces.reduce(
        (sum, { bytes }) => sum + (bytes ?? 0),
        0,
      ) + found.storage.previewBytes,
    );
    expect(found.storage.freeBytes! % 1024 ** 3).toBe(0);
    expect(found.version).toMatch(/\S/);
  });

  it("tell nothing of places and personal areas", async () => {
    const found = await overview();
    // Those of other files may be called anything.
    found.storage.workspaces = [own(found)];
    const text = JSON.stringify(found);
    expect(text).not.toMatch(/Handbuch|Lager|Archiv|Projekt|Eigenes|personal/);
    for (const id of [...Object.values(place), ...Object.values(people)]) {
      expect(text).not.toContain(id);
    }
    // Two people have something in theirs, then three, which shows a week later at the earliest, rounded.
    const before = own(await overview()).bytes!;
    admin(newFile("personal_id", area("cara"), [MB(3)]));
    calculate("hour");
    expect(own(await overview()).bytes).toBe(before);
    calculate("week");
    expect(own(await overview()).bytes).toBe(before + MB(300));
  });

  it("count accounts that are locked and guests apart", async () => {
    const before = (await overview()).accounts;
    expect(before.total).toBe(
      Number(
        sql("SELECT count(*) FROM app.auth_user WHERE deleted_at IS NULL"),
      ),
    );
    admin(
      `UPDATE app.auth_user SET locked_at = now() WHERE id = '${people.guest}';`,
    );
    expect((await overview()).accounts).toEqual({
      total: before.total,
      guests: before.guests - 1,
      locked: before.locked + 1,
    });
    // The list behind the number leaves the locked guest out as well.
    const email = sql(
      `SELECT email FROM app.auth_user WHERE id = '${people.guest}'`,
    );
    const list = await fetch(
      new URL(
        `/admin/konten?status=gaeste&suche=${encodeURIComponent(email)}`,
        baseUrl,
      ),
      { headers: { Cookie: cookies.boss! } },
    );
    expect(list.status).toBe(200);
    expect(await list.text()).not.toContain(`data-account="${people.guest}"`);
  });

  it("show the start page to an instance admin alone", async () => {
    const start = async (who: Caller) =>
      (
        await fetch(new URL("/admin/uebersicht", baseUrl), {
          headers: { Cookie: cookies[who]! },
        })
      ).status;
    // Two members, somebody without a workspace and the owner of another one.
    for (const who of ["anna", "ben", "nobody", "outsider"] as const) {
      expect(await start(who), who).toBe(404);
    }
    expect(await start("boss")).toBe(200);
  });

  it("count images of link previews in steps, by the worker", async () => {
    // Zero until the worker has calculated it again, whatever stood there.
    admin(`INSERT INTO app.link_preview (workspace_id, url, url_hash, status, pending, image_key, image_size, image_sha256, image_type)
  VALUES ('${ws.own}', 'https://example.org/${run}', encode(sha256('${run}'), 'hex'), 'ready', false, '${createStorageKey()}', ${MB(10)}, repeat('0', 64), 'image/png');
INSERT INTO app.instance_storage (calculated_at, preview_bytes) VALUES (now() - interval '2 hours', 0)
  ON CONFLICT (only_one) DO UPDATE SET calculated_at = excluded.calculated_at, preview_bytes = 0;`);
    const stored = Number(
      sql(
        "SELECT sum(COALESCE(image_size, 0) + COALESCE(icon_size, 0)) FROM app.link_preview",
      ),
    );
    expect(
      await waitFor(
        async () => (await overview()).storage.previewBytes,
        (bytes) => bytes > 0,
        100_000,
        1000,
      ),
    ).toBe(Math.round(stored / MB(10)) * MB(10));
  });
});

describe("the last backup", () => {
  const backup = (...options: string[]) =>
    // Without the files, which this is not about.
    compose(["run", "--rm", "-e", "STORAGE_DRIVER=s3", ...options, "backup"]);

  it("shows after it is done, and when it is too old", async () => {
    admin("DELETE FROM app.instance_backup;");
    expect((await overview()).services.backup).toMatchObject({
      status: "warning",
      reason: "backup_never",
      finishedAt: null,
      filesAtProvider: false,
    });

    const start = Date.now();
    expect(backup()).toContain("backup written: ");
    const { backup: done } = (await overview()).services;
    expect(done).toMatchObject({ status: "ok", reason: null });
    // The clocks of the machine and of the database are the same.
    expect(Date.parse(done.finishedAt!)).toBeGreaterThanOrEqual(start);
    expect(Date.parse(done.finishedAt!)).toBeLessThanOrEqual(Date.now());

    setBackupTime("now() - interval '8 days'");
    expect((await overview()).services.backup).toMatchObject({
      status: "warning",
      reason: "backup_old",
    });
  });

  it("succeeds with a schema that cannot take its time", () => {
    const before = sql("SELECT finished_at FROM app.instance_backup");
    // A database without the function.
    expect(backup("-e", "PGDATABASE=postgres")).toContain("backup written: ");
    expect(sql("SELECT finished_at FROM app.instance_backup")).toBe(before);
  });

  it("is no trouble when somebody else takes care of it", async () => {
    const key = "backup.external";
    const kept = sql(
      `SELECT value FROM app.instance_setting WHERE key = '${key}'`,
    );
    const set = (value: string) =>
      admin(`INSERT INTO app.instance_setting (key, value) VALUES ('${key}', '${value}')
  ON CONFLICT (key) DO UPDATE SET value = excluded.value;`);
    setBackupTime("now() - interval '8 days'");
    try {
      set("true");
      expect((await overview()).services.backup).toMatchObject({
        status: "external",
        reason: "backup_external",
      });
      set("false");
      expect((await overview()).services.backup.reason).toBe("backup_old");
    } finally {
      if (kept) set(kept);
      else admin(`DELETE FROM app.instance_setting WHERE key = '${key}';`);
      setBackupTime("now()");
    }
  });
});

describe("a disturbance", () => {
  const start = (service: string) => () => void compose(["start", service]);

  it.each<[string, Partial<Reasons>]>([
    ["clamav", { virusScan: "scan_no_answer" }],
    ["mailpit", { mail: "mail_no_answer" }],
    ["collab", { liveEditing: "live_no_answer" }],
    ["reader", { fileReading: "reading_no_answer" }],
    ["fetcher", { linkPreviews: "previews_no_answer" }],
  ])(
    "of %s shows as its own",
    async (service, expected) => {
      await showsOnly(
        expected,
        () => compose(["stop", "-t", "0", service]),
        start(service),
      );
    },
    240_000,
  );

  it("of the worker leaves unknown what only the worker reaches", async () => {
    await showsOnly(
      {
        jobs: "worker_stopped",
        fileReading: "worker_silent",
        linkPreviews: "worker_silent",
      },
      () => compose(["stop", "worker"]),
      startWorker,
    );
  }, 240_000);

  it("of the storage shows as its own, and a check leaves nothing", async () => {
    const directory = "/data/files/.tmp";
    inApp("touch", "/tmp/mark");
    await showsOnly(
      { storage: "storage_not_writable" },
      () => inApp("chmod", "500", directory),
      () => void inApp("chmod", "755", directory),
    );
    expect(
      inApp("find", "/data/files", "-type", "f", "-newer", "/tmp/mark"),
    ).toBe("");
  });

  it.each<[string, string, Partial<Reasons>]>([
    ["a failed job", "failed", { jobs: "jobs_failed" }],
    ["a job that waits", "queued", { jobs: "jobs_waiting" }],
    ["a failed mail", "failed", { mail: "mail_failed" }],
    ["a mail that waits", "queued", { mail: "mail_waiting" }],
    ["a failed message to a phone", "failed", { push: "push_failed" }],
  ])("%s shows with its service alone", async (_, status, expected) => {
    const [service] = Object.keys(expected);
    const type =
      { mail: "inspections.mail", push: "notifications.push" }[
        service as string
      ] ?? `instanz.${run}`;
    await showsOnly(
      expected,
      // All attempts are used up, so the worker leaves it alone.
      () =>
        admin(`INSERT INTO app.job (type, payload, status, attempts, max_attempts, run_at, created_at, finished_at) VALUES
  ('${type}', '{"test": "${run}"}', '${status}', 1, 1, now() - interval '1 day', now() - interval '1 day', ${status === "failed" ? "now()" : "NULL"});`),
      () =>
        void admin(`DELETE FROM app.job WHERE payload ->> 'test' = '${run}';`),
    );
  });
});

describe("addresses and secrets", () => {
  it("are neither in the answer nor in the log", async () => {
    const values = inApp("printenv")
      .split("\n")
      .filter((line) =>
        /^(DB|SMTP|MAIL|STORAGE|BETTER|VAPID|PUBLIC)_/.test(line),
      )
      .map((line) => line.slice(line.indexOf("=") + 1))
      .filter((value) => !["", "true", "false"].includes(value));
    expect(values.length).toBeGreaterThan(8);
    const found = await overview();
    // Names that people chose may be anything.
    found.storage.workspaces = [];
    // The last test has made the log complete.
    const logged = compose(["logs", "--no-color", "--no-log-prefix", "app"])
      .split("\n")
      .filter((line) => line.includes("a service of the instance does not"));
    expect(logged.length).toBeGreaterThan(0);
    for (const text of [JSON.stringify(found), logged.join("\n")]) {
      // Short ones, such as a port, only as a whole.
      const words = new Set(text.split(/[^\w.-]+/));
      for (const value of values) {
        expect(words.has(value), value.slice(0, 3)).toBe(false);
        if (value.length >= 6) {
          expect(text.includes(value), value.slice(0, 3)).toBe(false);
        }
      }
      expect(text).not.toMatch(
        /\b(db|clamav|collab|reader|fetcher|mailpit)\b|\d+\.\d+\.\d+\.\d+/,
      );
    }
    // The administration alone reads it, and nothing changed for everybody else.
    expect(psql("buketz_app", "SELECT count(*) FROM app.instance_backup")).toBe(
      "1",
    );
  });
});
