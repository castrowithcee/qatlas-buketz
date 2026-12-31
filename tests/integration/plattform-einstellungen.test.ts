import { randomBytes, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { psqlSession } from "./stack";

// The database itself decides who changes a setting of the instance. One session with a key of its
// own, so the settings of the stack stay as they are.
const run = randomBytes(4).toString("hex");
const key = `test.settings-${run}`;
const admin = randomUUID();
const other = randomUUID();
const tokenId = randomUUID();
const { hash, displayPrefix } = createApiTokenValue();

const change = (
  account: string,
  value: number,
  { token = "", expected = "NULL" } = {},
) => `BEGIN;
SELECT set_config('buketz.acting_account', '${account}', true), set_config('buketz.acting_token', '${token}', true) \\g /dev/null
SELECT app.change_instance_setting('${key}', '${value}', ${expected}) ->> 'status';
COMMIT;`;

it("lets only an instance admin in person with a second factor change a setting", () => {
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ('${admin}', 'admin', 'settings-admin-${run}@qatlas-one.test', true, true),
  ('${other}', 'other', 'settings-other-${run}@qatlas-one.test', true, true);
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ('s', 'b', '${admin}', false), ('s', 'b', '${other}', true);
INSERT INTO app.instance_admin (user_id) VALUES ('${admin}');
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ('${tokenId}', '${admin}', 'Agent ${run}', '${hash}', '${displayPrefix}');
SET ROLE buketz_app;
\\echo unconfirmed
${change(admin, 1)}
RESET ROLE;
UPDATE app.auth_two_factor SET verified = true WHERE user_id = '${admin}';
SET ROLE buketz_app;
\\echo ordinary
${change(other, 2)}
\\echo token
${change(admin, 3, { token: tokenId })}
\\echo admin
${change(admin, 4)}
\\echo stale
${change(admin, 5)}
\\echo direct
INSERT INTO app.instance_setting (key, value) VALUES ('${key}-x', '6');
UPDATE app.instance_setting SET value = '7' WHERE key = '${key}';
DELETE FROM app.instance_setting WHERE key = '${key}';
\\echo stored
SELECT value FROM app.instance_setting WHERE key = '${key}';
RESET ROLE;
DELETE FROM app.instance_setting WHERE key = '${key}';
DELETE FROM app.auth_user WHERE id IN ('${admin}', '${other}');`,
  );
  const part = (name: string, next: string) =>
    out.slice(out.indexOf(`${name}\n`), out.indexOf(`${next}\n`));
  expect(part("unconfirmed", "ordinary")).toContain("only an instance admin");
  expect(part("ordinary", "token")).toContain("only an instance admin");
  expect(part("token", "admin")).toContain("only an instance admin");
  expect(part("admin", "stale")).toContain("changed");
  expect(part("stale", "direct")).toContain("conflict");
  expect(
    part("direct", "stored").match(
      /permission denied for table instance_setting/g,
    ),
  ).toHaveLength(3);
  expect(out.slice(out.indexOf("stored\n"))).toBe("stored\n4");
});

it("logs every change of a setting once, and nothing of a secret", () => {
  const who = randomUUID();
  const plain = `test.log-${run}`;
  // Shaped like the keys of Turnstile.
  const hidden = `test.hidden-${run}`;
  const sealed = [0, 1].map(() => randomBytes(32).toString("hex"));
  const keys = (n: number) =>
    JSON.stringify({ siteKey: "site", encrypted: sealed[n], isTest: false });
  const set = (name: string, value: string, fallback: string) => `BEGIN;
SELECT set_config('buketz.acting_account', '${who}', true), set_config('buketz.setting_fallback', '${fallback}', true) \\g /dev/null
SELECT app.change_instance_setting('${name}', '${value}',
  (SELECT updated_at FROM app.instance_setting WHERE key = '${name}')) \\g /dev/null
COMMIT;`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ('${who}', 'admin', 'settings-log-${run}@qatlas-one.test', true, true);
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${who}', true);
INSERT INTO app.instance_admin (user_id) VALUES ('${who}');
SET ROLE buketz_app;
${set(plain, "1", "1")}
${set(plain, "2", "1")}
${set(plain, "2", "1")}
${set(plain, "3", "1")}
${set(hidden, "null", "null")}
${set(hidden, keys(0), "null")}
${set(hidden, keys(1), "null")}
${set(hidden, "null", "null")}
RESET ROLE;
SELECT subject || ' ' || details::text FROM app.account_event WHERE actor_id = '${who}' AND action = 'setting_changed' ORDER BY id;
DELETE FROM app.account_event WHERE actor_id = '${who}' OR target_id = '${who}';
DELETE FROM app.instance_setting WHERE key IN ('${plain}', '${hidden}');
DELETE FROM app.auth_user WHERE id = '${who}';`,
  );
  expect(out).not.toContain("ERROR");
  for (const value of sealed) expect(out).not.toContain(value);
  expect(out.trim().split("\n")).toEqual([
    `${plain} {"after": 2, "before": 1}`,
    `${plain} {"after": 3, "before": 2}`,
    `${hidden} {"change": "set", "secret": true}`,
    `${hidden} {"change": "changed", "secret": true}`,
    `${hidden} {"change": "removed", "secret": true}`,
  ]);
});
