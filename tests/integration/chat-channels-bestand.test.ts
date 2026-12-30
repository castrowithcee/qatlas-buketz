import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { compose } from "./stack";

// The migration of the channels in a database of its own that has workspaces already.
const database = `chat_${randomBytes(4).toString("hex")}`;
const directory = join(process.cwd(), "db/migrations");
const files = readdirSync(directory).sort(
  (a, b) => versionOf(a) - versionOf(b),
);
const migration = files.find((file) => file.endsWith("__chat_channels.sql"))!;

function versionOf(file: string): number {
  return Number(/^V(\d+)__/.exec(file)![1]);
}
const inContainer = (command: string, input: string) =>
  compose(["exec", "-T", "db", "sh", "-c", command], { input });
const asSuperuser = (statements: string, name = database) =>
  inContainer(
    `psql -h 127.0.0.1 -U postgres -d ${name} -v ON_ERROR_STOP=1 -tAq -f -`,
    statements,
  ).trim();
const migrate = (file: string) =>
  inContainer(
    `PGPASSWORD="$MIGRATOR_PASSWORD" psql -h 127.0.0.1 -U buketz_migrator -d ${database} -v ON_ERROR_STOP=1 -q --single-transaction -f -`,
    readFileSync(join(directory, file), "utf8"),
  );

afterAll(() => {
  asSuperuser(`DROP DATABASE IF EXISTS ${database};`, "postgres");
});

it("gives every workspace its general channel with everybody but the guests", () => {
  asSuperuser(`CREATE DATABASE ${database} OWNER buketz_migrator;`, "postgres");
  asSuperuser("ALTER SCHEMA public OWNER TO buketz_migrator;");
  for (const file of files.slice(0, files.indexOf(migration))) migrate(file);

  const accounts = ["owner", "member", "guest", "client", "keeper"].map(
    (name) => ({ name, id: randomUUID() }),
  );
  const [used, deleted, empty] = [randomUUID(), randomUUID(), randomUUID()];
  // An own role without any permission is that of a guest, one with any is not.
  const [without, withOne] = [randomUUID(), randomUUID()];
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const [owner, member, guest, client, keeper] = accounts.map(({ id }) => id);
  asSuperuser(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${accounts.map(({ name, id }) => `('${id}', '${name}', '${id}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${used}', 'Benutzt'), ('${deleted}', 'Gelöscht'), ('${empty}', 'Leer');
INSERT INTO app.role (id, workspace_id, key, name, level) VALUES
  ('${without}', '${used}', 'custom_1', 'Kunde', 'workspace'), ('${withOne}', '${used}', 'custom_2', 'Konten', 'workspace');
INSERT INTO app.role_permission (role_id, permission) VALUES ('${withOne}', 'members.manage');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${used}', '${owner}', ${role("owner")}), ('${used}', '${member}', ${role("member")}), ('${used}', '${guest}', ${role("guest")}),
  ('${used}', '${client}', '${without}'), ('${used}', '${keeper}', '${withOne}'), ('${deleted}', '${owner}', ${role("owner")});
INSERT INTO app.deleted_workspace (workspace_id) VALUES ('${deleted}');`);
  const position = asSuperuser(
    "SELECT COALESCE(sum(last_seq), 0) FROM app.change_head;",
  );

  for (const file of files.slice(files.indexOf(migration))) migrate(file);
  const found = (workspace: string) =>
    asSuperuser(`SELECT c.name || ' ' || c.kind || ' ' || c.is_general || ' ' || c.version || ' ' || COALESCE((
    SELECT string_agg(u.name, ',' ORDER BY u.name) FROM app.chat_channel_member m JOIN app.auth_user u ON u.id = m.user_id
     WHERE m.channel_id = c.id AND NOT m.manages AND NOT m.invited), 'nobody')
  FROM app.chat_channel c WHERE c.workspace_id = '${workspace}';`);
  expect(found(used)).toBe("allgemein open true 1 keeper,member,owner");
  expect(found(deleted)).toBe("allgemein open true 1 owner");
  expect(found(empty)).toBe("allgemein open true 1 nobody");
  // The messages, whose migration comes later, begin in every channel with the first one.
  expect(
    asSuperuser(`SELECT count(*), count(h.channel_id), sum(h.last_position + h.last_seq)
  FROM app.chat_channel c LEFT JOIN app.chat_head h ON h.channel_id = c.id AND h.workspace_id = c.workspace_id;
SELECT count(*) FROM app.chat_channel_member WHERE read_position <> 0;`),
  ).toBe("3|3|0\n0");
  // Nobody hears of it.
  expect(
    asSuperuser("SELECT COALESCE(sum(last_seq), 0) FROM app.change_head;"),
  ).toBe(position);

  // From now on it comes with the workspace and with the membership.
  const later = randomUUID();
  asSuperuser(`INSERT INTO app.workspace (id, name) VALUES ('${later}', 'Neu');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${later}', '${owner}', ${role("owner")}), ('${later}', '${guest}', ${role("guest")});`);
  expect(found(later)).toBe("allgemein open true 1 owner");
}, 180_000);
