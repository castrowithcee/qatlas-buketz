import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callByName, type Entered } from "./forms";
import { withProof } from "./sign-in";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";
import { visible } from "./visible";

// The account pages of the administration with their server actions, used the way a browser
// without JavaScript uses them, and the reset mail from Mailpit (QONE_MAILPIT_URL).
const mailpitUrl =
  process.env.QONE_MAILPIT_URL ?? "http://mailpit.localhost:27000";
const origin = new URL(baseUrl).origin;
const run = randomBytes(4).toString("hex");
// An own rate limit budget per run, apart from the other test files.
const clientAddress = `198.18.${randomInt(256)}.${randomInt(256)}`;
const oldPassword = randomBytes(18).toString("base64url");
const newPassword = randomBytes(18).toString("base64url");

const ACCOUNTS = "/admin/konten";
const LOG = "/admin/protokoll";
const SCAN = "/admin/virenscan";
const SESSION_COOKIE = "qatlas-one.session_token";

type Person = { id: string; name: string; email: string; cookie: string };
const people: Person[] = [];
const workspaces: string[] = [];
const mailIds: string[] = [];
let secret = "";

const sql = (query: string) => {
  const out = psqlSession("postgres", query);
  expect(out).not.toContain("ERROR");
  return out;
};
const scalar = (query: string) => psql("postgres", query);
const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");

/** An account with a session; totp stands for a confirmed second factor. */
function person(
  label: string,
  options: { admin?: boolean; totp?: boolean } = {},
): Person {
  const session = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", secret)
    .update(session)
    .digest("base64");
  const made = {
    id: randomUUID(),
    name: `${label}-${run}`,
    email: `${label}-${run}@qatlas-one.test`,
    cookie: `${SESSION_COOKIE}=${encodeURIComponent(`${session}.${signature}`)}`,
  };
  people.push(made);
  // The session comes last: enabling the second factor ends the older ones.
  sql(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${made.id}', '${made.name}', '${made.email}', true);
INSERT INTO app.auth_account (account_id, provider_id, user_id, password, updated_at) VALUES ('${made.id}', 'credential', '${made.id}', 'hash', now());
${options.admin ? `INSERT INTO app.instance_admin (user_id) VALUES ('${made.id}');` : ""}
${
  options.totp
    ? `INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${made.id}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${made.id}';`
    : ""
}
INSERT INTO app.auth_session (expires_at, token, updated_at, user_id) VALUES (now() + interval '1 hour', '${session}', now(), '${made.id}');`);
  return made;
}

const open = (path: string, cookie: string) =>
  fetch(new URL(path, baseUrl), {
    headers: cookie ? { Cookie: cookie } : {},
    redirect: "manual",
  });
async function page(path: string, cookie = boss.cookie): Promise<string> {
  const response = await open(path, cookie);
  expect(response.status, path).toBe(200);
  return (await response.text()).replaceAll("<!-- -->", "");
}

/** The part of the list that shows one account. */
function row(html: string, account: Person): string {
  return (
    html.match(
      new RegExp(`<tr data-account="${account.id}"[\\s\\S]*?</tr>`),
    )?.[0] ?? ""
  );
}
const listOf = (search: string, extra = "") =>
  page(`${ACCOUNTS}?suche=${encodeURIComponent(search)}${extra}`);

/** Calls the action of the menu of an account, like the scripts of the page do. */
function submit(
  account: Person,
  intent: string,
  entered: Entered = {},
  cookie = boss.cookie,
): Promise<string> {
  return callByName("accountAction", ACCOUNTS, cookie, [
    ["accountId", account.id],
    ["intent", intent],
    ...Object.entries(entered).map(([name, value]): [string, string] => [
      name,
      String(value),
    ]),
  ]);
}
async function done(account: Person, intent: string, entered: Entered = {}) {
  const answer = await submit(account, intent, entered);
  expect(answer).not.toContain('"tone":"error"');
  return answer;
}

const state = (account: Person) =>
  scalar(
    `SELECT (locked_at IS NOT NULL) || '|' || (deleted_at IS NOT NULL) FROM app.auth_user WHERE id = '${account.id}'`,
  );

async function latestMailLink(to: string, count: number): Promise<string> {
  type Search = { messages: { ID: string }[] };
  const search = await waitFor(
    async () => {
      const response = await fetch(
        `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
      );
      return (await response.json()) as Search;
    },
    (result) => result.messages.length >= count,
    30_000,
    500,
  );
  expect(search.messages.length).toBe(count);
  mailIds.push(...search.messages.map((m) => m.ID));
  // Newest first.
  const message = (await (
    await fetch(`${mailpitUrl}/api/v1/message/${search.messages[0]!.ID}`)
  ).json()) as { Text: string };
  return message.Text.match(/https?:\/\/\S+\/reset-password\/\S+/)![0];
}

const auth = (path: string, body: unknown, cookie = "") =>
  fetch(new URL(`/api/auth/${path}`, baseUrl), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      "X-Forwarded-For": clientAddress,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
    redirect: "manual",
  });
/** The cookies a browser keeps of a response: the later line wins, an empty one removes. */
function cookiesOf(response: Response): string {
  const jar = new Map<string, string>();
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(";")[0]!;
    const name = pair.slice(0, pair.indexOf("="));
    if (pair.endsWith("=")) jar.delete(name);
    else jar.set(name, pair);
  }
  return [...jar.values()].join("; ");
}
const signIn = (account: Person, password: string) =>
  withProof((proof) =>
    auth("sign-in/email", { email: account.email, password, ...proof }),
  );

/** Sets a password through the link of a mail, like the person would. */
async function setPassword(link: string, password: string) {
  const url = new URL(link);
  const followed = await fetch(new URL(url.pathname + url.search, baseUrl), {
    redirect: "manual",
  });
  const token = new URL(
    followed.headers.get("location")!,
    baseUrl,
  ).searchParams.get("token")!;
  const reset = await auth("reset-password", { newPassword: password, token });
  expect(reset.status).toBe(200);
}

/** RFC 6238 with the authenticator defaults (SHA-1, 6 digits, 30 s). */
function totp(base32: string, time: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...base32.replace(/=+$/, "").toUpperCase()]
    .map((char) => alphabet.indexOf(char).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from(
    (bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 30_000)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  const value = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, "0");
}

let boss: Person;
let plain: Person;
let noTotp: Person;
let chief: Person;
let anna: Person;
const projectName = `Geheimprojekt-${run}`;
const workspaceName = `Kontenraum ${run}`;

beforeAll(() => {
  secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  boss = person("boss", { admin: true, totp: true });
  plain = person("plain");
  noTotp = person("nototp", { admin: true });
  // Sole admin of a workspace, without any instance role.
  chief = person("chief", { totp: true });
  anna = person("anna");
  const ws = randomUUID();
  const place = randomUUID();
  workspaces.push(ws);
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  sql(`INSERT INTO app.workspace (id, name) VALUES ('${ws}', '${workspaceName}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws}', '${chief.id}', ${role("admin")}), ('${ws}', '${anna.id}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${place}', '${ws}', '${projectName}');
INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id) VALUES ('${place}', '${ws}', '${chief.id}', ${role("project_manager")});`);
});

afterAll(async () => {
  const ids = list(people.map((p) => p.id));
  sql(`DELETE FROM app.rate_limit_counter WHERE key LIKE '%:${clientAddress}%';
DELETE FROM app.account_event WHERE target_id IN (${ids});
${workspaces.length ? `DELETE FROM app.workspace WHERE id IN (${list(workspaces)});` : ""}
DELETE FROM app.auth_user WHERE id IN (${ids}) OR email LIKE '%-${run}@qatlas-one.test' OR email LIKE 'm${run}-%';`);
  if (mailIds.length > 0) {
    await fetch(`${mailpitUrl}/api/v1/messages`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ IDs: mailIds }),
    });
  }
});

describe("access", () => {
  it("keeps the pages from everybody but an instance admin with a second factor", async () => {
    for (const path of [ACCOUNTS, LOG, SCAN]) {
      const anonymous = await open(path, "");
      expect(anonymous.status, path).toBe(307);
      expect(anonymous.headers.get("location")).toContain("/anmelden");
      for (const who of [plain, chief]) {
        const response = await open(path, who.cookie);
        expect(response.status, `${path} ${who.name}`).toBe(404);
        expect(await response.text()).not.toContain(anna.email);
      }
      const unset = await open(path, noTotp.cookie);
      expect(unset.status, path).toBe(307);
      expect(unset.headers.get("location")).toContain("/konto/zwei-faktor");
    }
  });

  it("refuses the actions to them", async () => {
    for (const cookie of ["", plain.cookie, chief.cookie, noTotp.cookie]) {
      for (const intent of ["lock", "delete", "password"]) {
        await submit(anna, intent, { irreversible: "on" }, cookie);
      }
    }
    expect(state(anna)).toBe("false|false");
    expect(
      scalar(
        `SELECT count(*) FROM app.account_event WHERE target_id = '${anna.id}'`,
      ),
    ).toBe("0");
  });
});

describe("the account list", () => {
  it("shows status, workspaces and last sign-in, but nothing of a workspace's content", async () => {
    const html = await listOf(anna.name);
    const own = row(html, anna);
    expect(own).toContain(anna.email);
    expect(own).toContain("Aktiv");
    expect(own).toContain(workspaceName);
    expect(own).toContain("noch nie");
    expect(html).not.toContain(projectName);
    expect(row(html, chief)).toBe("");
    expect(row(await listOf(chief.email), chief)).toContain(chief.email);
    expect(await listOf(anna.name, "&status=gesperrt")).toContain(
      "Kein Konto gefunden",
    );
  });

  it("filters guests and searches by the name of a workspace", async () => {
    expect(row(await listOf(workspaceName), anna)).not.toBe("");
    expect(row(await listOf(anna.name, "&status=gaeste"), anna)).toBe("");
    expect(row(await listOf(anna.name, "&status=active"), anna)).not.toBe("");
  });

  it("pages through the accounts and ignores invalid values in the address", async () => {
    sql(`INSERT INTO app.auth_user (name, email, email_verified)
  SELECT 'm${run}-' || lpad(n::text, 2, '0'), 'm${run}-' || n || '@qatlas-one.test', true
    FROM generate_series(1, 51) n;`);
    const first = await listOf(`m${run}`, "&status=aktiv");
    expect(first).toContain(`m${run}-01`);
    expect(first).not.toContain(`m${run}-51`);
    const next = first.match(/href="([^"]*nach=[^"]*)"/)?.[1];
    expect(next).toBeDefined();
    const second = await page(next!.replaceAll("&amp;", "&"));
    expect(second).toContain(`m${run}-51`);
    expect(second).toContain("Zur ersten Seite");

    for (const extra of [
      "&nach=kaputt&name=x",
      `&nach=${anna.id}&name=%00`,
      "&status=toString",
      "&status=aktiv&status=gesperrt",
    ]) {
      expect(await listOf(`m${run}`, extra), extra).toContain(`m${run}-01`);
    }
  });
});

describe("actions", () => {
  it("locks and unlocks", async () => {
    expect(await done(anna, "lock")).toContain("Das Konto ist gesperrt.");
    expect(row(await listOf(anna.name), anna)).toContain("Gesperrt");
    expect(state(anna)).toBe("true|false");
    expect(row(await listOf(anna.name, "&status=gesperrt"), anna)).not.toBe("");
    expect(await done(anna, "unlock")).toContain("Das Konto ist entsperrt.");
    expect(state(anna)).toBe("false|false");
  });

  it("refuses to lock or delete the last holder and names the next step", async () => {
    for (const intent of ["lock", "delete"]) {
      const answer = await submit(chief, intent, { irreversible: "on" });
      expect(answer).toContain(
        "Dort muss zuerst ein anderes Mitglied Admin werden.",
      );
      expect(answer).toContain(
        "einem Projekt, einem Teamspace oder einer Base",
      );
      expect(answer).not.toContain(projectName);
    }
    expect(state(chief)).toBe("false|false");
  });

  it("keeps the own account from locking and deleting", async () => {
    for (const intent of ["lock", "delete"]) {
      expect(await submit(boss, intent, { irreversible: "on" })).toContain(
        "Das eigene Konto lässt sich weder sperren noch löschen.",
      );
    }
    expect(state(boss)).toBe("false|false");
  });

  it("deletes only with the confirmation and keeps the message", async () => {
    const gone = person("gone");
    expect(await submit(gone, "delete")).toContain("Bestätige");
    expect(state(gone)).toBe("false|false");

    expect(await done(gone, "delete", { irreversible: "on" })).toContain(
      "Das Konto ist gelöscht.",
    );
    expect(state(gone)).toBe("true|true");
    expect(
      scalar(`SELECT name FROM app.auth_user WHERE id = '${gone.id}'`),
    ).toBe("Gelöschtes Konto");
  });

  it("mails a reset link, and a second factor has to be set up again", async () => {
    const deputy = person("deputy", { admin: true });
    const ask = await auth("request-password-reset", {
      email: deputy.email,
      redirectTo: `${origin}/passwort-neu`,
    });
    expect(ask.status).toBe(200);
    await setPassword(await latestMailLink(deputy.email, 1), oldPassword);
    expect((await signIn(deputy, oldPassword)).status).toBe(200);

    expect(await done(deputy, "password")).toContain(
      "Die Mail mit dem Link ist unterwegs.",
    );
    await setPassword(await latestMailLink(deputy.email, 2), newPassword);
    expect((await signIn(deputy, oldPassword)).status).toBe(401);
    const signedIn = await signIn(deputy, newPassword);
    expect(signedIn.status).toBe(200);

    const session = cookiesOf(signedIn);
    const enabled = await auth(
      "two-factor/enable",
      { password: newPassword },
      session,
    );
    expect(enabled.status).toBe(200);
    const { totpURI } = (await enabled.json()) as { totpURI: string };
    const totpSecret = new URL(totpURI).searchParams.get("secret")!;
    const confirmed = await auth(
      "two-factor/verify-totp",
      { code: totp(totpSecret, Date.now() - 30_000) },
      session,
    );
    expect(confirmed.status).toBe(200);

    // With a second factor the last sign-in counts only after the code.
    sql(
      `UPDATE app.auth_user SET last_sign_in_at = NULL WHERE id = '${deputy.id}';`,
    );
    const challenge = await signIn(deputy, newPassword);
    expect((await challenge.json()).twoFactorRedirect).toBe(true);
    expect(row(await listOf(deputy.name), deputy)).toContain("noch nie");
    const verified = await auth(
      "two-factor/verify-totp",
      { code: totp(totpSecret, Date.now()) },
      cookiesOf(challenge),
    );
    expect(verified.status).toBe(200);
    expect(row(await listOf(deputy.name), deputy)).not.toContain("noch nie");
    const admin = cookiesOf(verified);
    expect((await open("/admin", admin)).status).toBe(200);

    expect(await done(deputy, "secondFactor")).toContain(
      "Der zweite Faktor ist zurückgesetzt.",
    );
    expect((await open("/admin", admin)).status).toBe(307);
    const again = await signIn(deputy, newPassword);
    const setup = await open("/admin", cookiesOf(again));
    expect(setup.status).toBe(307);
    expect(setup.headers.get("location")).toContain("/konto/zwei-faktor");
  });
});

describe("the log", () => {
  it("tells who did what, page by page", async () => {
    const html = await page(LOG);
    expect(html).toContain(`>${boss.name}</b>`);
    expect(html).toContain(`hat das Konto von ${anna.name} gesperrt`);
    expect(html).toContain("hat das Konto von Gelöschtes Konto gelöscht");
    expect(html).toContain("Protokoll durchsuchen");
    expect(html).not.toContain("24 Monate");

    sql(`INSERT INTO app.account_event (actor_id, target_id, action)
  SELECT '${boss.id}', '${anna.id}', 'locked' FROM generate_series(1, 51);`);
    expect(await page(LOG)).toContain("Ältere Einträge laden");
  });

  it("filters by kind and by days in the time zone of the account", async () => {
    // Already the 16th in Europe/Berlin.
    sql(`INSERT INTO app.account_event (actor_id, target_id, action, created_at)
  VALUES ('${boss.id}', '${anna.id}', 'unlocked', '2020-03-15T23:30:00Z');`);
    const entry = `hat das Konto von ${anna.name} entsperrt`;
    const on = (day: string, extra = "") =>
      page(`${LOG}?von=${day}&bis=${day}${extra}`);
    expect(await on("2020-03-16")).toContain(entry);
    expect(visible(await on("2020-03-15"))).toContain("Nichts gefunden");
    expect(await on("2020-03-16", "&art=locked")).not.toContain(entry);

    expect(await page(`${LOG}?art=locked`)).not.toContain(entry);
    expect(await on("2020-03-16", "&art=accounts")).toContain(entry);
    expect(await on("2020-03-16", "&art=settings")).not.toContain(entry);
    expect(await on("2020-03-16", `&person=${anna.id}`)).toContain(entry);
    expect(await on("2020-03-16", "&suche=entsperrt")).toContain(entry);
    expect(await on("2020-03-16", "&suche=nirgends")).not.toContain(entry);

    const unfiltered = `hat das Konto von ${anna.name} gesperrt`;
    for (const value of [
      "art=toString",
      "von=2020-02-30",
      "bis=%00",
      "person=abc",
      "zeit=immer",
    ]) {
      expect(await page(`${LOG}?${value}`), value).toContain(unfiltered);
    }
  });
});
