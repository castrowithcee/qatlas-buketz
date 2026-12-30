import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  changeAppBotProtection,
  changeBaseApp,
  createBaseApp,
  duplicateBaseApp,
  getAppBotProtection,
  makeAppPublic,
  previewPublicApp,
  publishBaseApp,
  type AppBotProtection,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import type { Actor } from "@/lib/auth/actor";
import { addressCounterKeys } from "@/lib/auth/attempts";
import {
  ADMIN_SIGN_IN_PATH,
  HTML_PAGES_PREFIX,
  publicAppDataPath,
  SIGN_IN_PATH,
  signInProtectionPath,
  workspaceBotsPath,
} from "@/lib/auth/routes";
import type { SignInProof } from "@/lib/auth/sign-in-proof";
import { createBase } from "@/lib/bases";
import type { BotChallenge } from "@/lib/bot-protection";
import {
  TURNSTILE_ORIGIN,
  type AltchaChallenge,
} from "@/lib/bot-protection/challenge";
import { solveBotChallenge } from "@/lib/bot-protection/solve";
import { HTML_RUNS_PREFIX } from "@/lib/files/html-preview-url";
import {
  getSignInKeys,
  removeSignInKeys,
  saveSignInKeys,
} from "@/lib/instance-settings/sign-in-keys";
import { createBlockId } from "@/lib/pages/format/ids";
import {
  chooseWorkspaceBotProtection,
  getWorkspaceBotProtection,
  removeWorkspaceTurnstileKeys,
  saveWorkspaceTurnstileKeys,
} from "@/lib/workspaces/bot-protection";
import { got, type Table } from "./bases-papierkorb-daten";
import { newTable, secured } from "./bases-persoenlich-daten";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  role,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { solveSignIn } from "./sign-in";
import { baseUrl, compose, psqlSession } from "./stack";

// The protection against bots: the keys of Cloudflare Turnstile of a workspace and of the instance, what an app chooses
// for itself, and what forms and sign-ins ask for. The operations run against the runtime role through psql-db.ts, all
// that a visitor does goes through the routes. Cloudflare is turnstile-server.mjs, which gives the tokens as well.
vi.mock("@/lib/db", async () => import("./psql-db"));

const STUB = `http://127.0.0.1:${process.env.CI_TURNSTILE_PORT ?? "8093"}`;
const { origin, hostname } = new URL(baseUrl);
const run = randomBytes(4).toString("hex");
const started = new Date().toISOString();
const password = randomBytes(18).toString("base64url");
/** With a token of the account. */
const byToken = (n: Name): Actor => ({
  ...actor(n),
  tokenId: sql(`SELECT id FROM app.api_token WHERE user_id = '${ids[n]}'`),
});
const FORBIDDEN = { status: "forbidden" };
const NOT_FOUND = { status: "not_found" };
/** Always good for Cloudflare, and never. */
const TEST_SECRET = "1x0000000000000000000000000000000AA";
/** What every widget with such keys gives. */
const DUMMY = ["XXXX", "DUMMY", "TOKEN", "XXXX"].join(".");

const owner = actor("owner");
const outsider = actor("outsider");
const instance = actor("instance");
type Keys = { siteKey: string; secret: string };
/** A widget that Cloudflare knows. */
async function newWidget(name: string): Promise<Keys> {
  const keys = {
    siteKey: `site-${name}-${run}`,
    secret: `geheim-${name}-${randomBytes(12).toString("hex")}`,
  };
  await setWidget(keys, "ok");
  return keys;
}
const stub = async (path: string, query: Record<string, string> = {}) =>
  (await fetch(`${STUB}${path}?${new URLSearchParams(query)}`)).json();
const setWidget = ({ secret }: Keys, state: string) =>
  stub("/widget", { secret, state });
/** The token that the widget gives a browser. */
const solve = async (
  { secret }: Keys,
  action: string,
  at = hostname,
): Promise<string> =>
  (await stub("/solve", { secret, action, hostname: at })).token;

type App = { id: string; base: string; by: Actor; address: string };
const app = {} as Record<"orders" | "help" | "foreign", App>;
const base = {} as Record<"own" | "other", string>;
const page = createBlockId();
const form = createBlockId();
const table = {} as Record<"own" | "other", Table>;
let count = 0;

const change = async (
  { id, base, by }: App,
  to: Omit<Parameters<typeof changeBaseApp>[3], "version">,
) =>
  got(
    await changeBaseApp(by, base, id, {
      ...to,
      version: Number(
        sql(`SELECT version FROM app.base_app WHERE id = '${id}'`),
      ),
    }),
    "changed",
  );
/** A public app with a form and a name in its address. */
async function newApp(at: "own" | "other" = "own"): Promise<App> {
  const by = at === "own" ? owner : outsider;
  const { id: tableId, name } = table[at];
  const block = { id: form, x: 0, y: 0, w: 12, h: 1, type: "form" };
  const document = {
    version: 1,
    pages: [
      {
        ...{ id: page, name: "Start", kind: "free" },
        blocks: [{ ...block, tableId, fields: [{ fieldId: name }] }],
      },
    ],
  } as unknown as AppDocument;
  const { id } = got(
    await createBaseApp(by, base[at], { name: `Portal ${run}`, document }),
    "created",
  ).app;
  got(await publishBaseApp(by, base[at], id, { version: 1 }), "published");
  const address = `schutz-${run}-${(count += 1)}`;
  const made = { id, base: base[at], by, address };
  await change(made, { address });
  const { token } = got(await previewPublicApp(by, base[at], id), "ok").preview;
  got(await makeAppPublic(by, base[at], id, { token }), "public");
  return made;
}
const choose = async (
  { id, base, by }: App,
  to: Partial<AppBotProtection>,
): Promise<void> => {
  const chosen = { protection: "workspace", alwaysAtSignIn: false } as const;
  got(
    await changeAppBotProtection(by, base, id, { ...chosen, ...to }),
    "changed",
  );
};

const settings = async (who = owner, workspace = ws.own) =>
  got(await getWorkspaceBotProtection(who, workspace), "ok");
const save = async (
  keys: Keys,
  { who = owner, workspace = ws.own, token = "" } = {},
) => {
  const { version, action } = await settings(who, workspace);
  return saveWorkspaceTurnstileKeys(who, workspace, {
    ...{ ...keys, version },
    token: token || (await solve(keys, action)),
  });
};
const remove = async (who = owner, workspace = ws.own) => {
  const { version } = await settings(who, workspace);
  got(
    await removeWorkspaceTurnstileKeys(who, workspace, { version }),
    "changed",
  );
};

/** All that a visitor was told. */
const told: string[] = [];
const someAddress = () =>
  `10.${randomInt(100, 200)}.${randomInt(256)}.${randomInt(1, 255)}`;
async function visit(
  path: string,
  body?: object,
  { ip = someAddress(), headers = {} as Record<string, string> } = {},
) {
  const response = await fetch(new URL(path, baseUrl), {
    method: body ? "POST" : "GET",
    headers: {
      ...{ "X-Forwarded-For": ip, Origin: origin },
      ...{ "Content-Type": "application/json", "Idempotency-Key": "k" },
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  const said = [...response.headers].map((header) => header.join(": "));
  told.push(...said, text);
  return {
    status: response.status,
    body: (text ? JSON.parse(text) : null) as Record<string, unknown> | null,
    headers: response.headers,
  };
}
let authSecret: string;
/** The cookie of a new session, as the app signs it. */
function cookieOf(n: Name): string {
  const session = randomBytes(24).toString("hex");
  admin(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids[n]}');`,
  );
  const signature = createHmac("sha256", authSecret)
    .update(session)
    .digest("base64");
  return `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
}
const previewUrl = process.env.HTML_PREVIEW_URL;
/** What is framed on every page of Qatlas One, where the stack has a second domain also from there. */
const OWN_FRAMES = `${origin}${HTML_PAGES_PREFIX}${previewUrl ? ` ${previewUrl}${HTML_RUNS_PREFIX}` : ""}`;
/** A page as the browser gets it first, and which frames its policy lets it open. */
async function pageAt(path: string, who?: Name) {
  const response = await fetch(new URL(path, baseUrl), {
    redirect: "manual",
    headers: {
      "X-Forwarded-For": someAddress(),
      ...(who && { Cookie: cookieOf(who) }),
    },
  });
  const html = await response.text();
  // What the page is made of comes in pieces, cut wherever that suits.
  const data = [
    ...html.matchAll(/__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g),
  ]
    .map(([, piece]) => JSON.parse(piece!) as string)
    .join("");
  told.push(html, data);
  const policy = response.headers.get("content-security-policy") ?? "";
  return {
    status: response.status,
    frames: /frame-src ([^;]+)/.exec(policy)?.[1] ?? null,
    /** All that the browser gets. */
    all: `${html}\n${data}`,
    /** Without the scripts, which every answer has cut in other pieces. */
    shown: html
      .replace(/<script\b[^>]*>[^]*?<\/script>/g, "")
      .replace(/ nonce="[^"]*"/g, ""),
    asksAlways: data.includes('"isProofAlwaysAsked":true'),
  };
}
const formPath = ({ id }: App, part = "challenge") =>
  `${publicAppDataPath(id)}/pages/${page}/blocks/${form}/${part}`;
const challengeOf = async (path: string) => {
  const { status, body } = await visit(path);
  expect(status, path).toBe(200);
  return body as BotChallenge;
};
const WITHOUT = "protection=altcha";
const siteKeyOf = async (path: string) => {
  const challenge = await challengeOf(path);
  return challenge.kind === "turnstile" ? challenge.siteKey : challenge.kind;
};
/** Solves the widget at this address and exchanges what it gives. */
async function exchange(path: string, keys: Keys, at?: string) {
  const challenge = await challengeOf(path);
  if (challenge.kind !== "turnstile") throw new Error(challenge.kind);
  return visit(path, { token: await solve(keys, challenge.action, at) });
}
async function proofOf(path: string, keys: Keys): Promise<string> {
  const { status, body } = await exchange(path, keys);
  expect([status, Object.keys(body!)]).toEqual([200, ["proof"]]);
  return body!.proof as string;
}
/** Of ALTCHA, with the wait that belongs to it, and how many attempts it took. */
async function detour(path: string) {
  const challenge = (await challengeOf(path)) as AltchaChallenge;
  expect(challenge.kind).toBe("altcha");
  const proof = (await solveBotChallenge(challenge))!;
  await new Promise((resolve) => setTimeout(resolve, challenge.waitMs));
  const { solution } = JSON.parse(proof) as { solution: { counter: number } };
  return { proof, attempts: solution.counter };
}
/** The same title is the same request. */
const send = (
  to: App,
  title: string,
  proof: string,
  key = Buffer.from(title).toString("hex"),
) =>
  visit(
    formPath(to, "submissions"),
    {
      values: { [table[to.base === base.own ? "own" : "other"].name]: title },
      ...{ proof, trap: "" },
    },
    { headers: { "Idempotency-Key": key } },
  );
const entries = (title: string) =>
  Number(
    sql(
      `SELECT count(*) FROM app.base_entry WHERE table_id IN ('${table.own.id}', '${table.other.id}') AND doc::text LIKE '%"${title}"%'`,
    ),
  );

const mailOf = (n: Name) =>
  sql(`SELECT email FROM app.auth_user WHERE id = '${ids[n]}'`);
const mail = {} as Record<"known" | "nobody", string>;
const signIn = (
  email: string,
  entered: string,
  more: SignInProof = {},
  ip?: string,
) =>
  visit(
    "/api/auth/sign-in/email",
    { email, password: entered, ...more },
    { ip },
  );
const ASKED = [403, "BOT_PROOF_REQUIRED"];
const WRONG = [401, "INVALID_EMAIL_OR_PASSWORD"];
const answered = async (answer: ReturnType<typeof signIn>) => {
  const { status, body } = await answer;
  return [status, body?.code];
};
const forgetFailures = () =>
  sql(
    `DELETE FROM app.rate_limit_counter WHERE key IN (${Object.values(mail)
      .flatMap(addressCounterKeys)
      .map((key) => `'${key}'`)
      .join(",")})`,
  );

beforeAll(async () => {
  // The keys are encrypted here and read by the app.
  const secret = compose([
    ...["exec", "-T", "app", "printenv", "BETTER_AUTH_SECRET"],
  ]).trim();
  authSecret = secret;
  vi.stubEnv("BETTER_AUTH_SECRET", secret);
  vi.stubEnv("PUBLIC_URL", origin);
  vi.stubEnv("TURNSTILE_TEST_SITEVERIFY", `${STUB}/siteverify`);
  setUp();
  // Also those without the right, so that nothing else is missing.
  secured(
    ...(["owner", "admin", "outsider", "colleague"] as const).map(
      (n) => ids[n],
    ),
  );
  admin(`INSERT INTO app.auth_account (account_id, provider_id, user_id, password, updated_at)
  VALUES ('${ids.friend}', 'credential', '${ids.friend}', '${await hashPassword(password)}', now());`);
  mail.known = mailOf("friend");
  mail.nobody = `niemand-${run}@qatlas-one.test`;
  for (const at of ["own", "other"] as const) {
    const by = at === "own" ? owner : outsider;
    base[at] = got(
      await createBase(by, ws[at], { name: `Schutz ${run}` }),
      "created",
    ).base.id;
    table[at] = await newTable(by, base[at], "Anfragen");
  }
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base.own}', '${ws.own}', 'base', '${ids.colleague}', ${role("project_manager")}),
  ('${base.own}', '${ws.own}', 'base', '${ids.member}', ${role("project_editor")});`);
  app.orders = await newApp();
  app.help = await newApp();
  app.foreign = await newApp("other");
}, 180_000);

beforeEach(forgetFailures);

afterAll(() => {
  admin("DELETE FROM app.instance_setting WHERE key = 'sign_in.turnstile';");
  forgetFailures();
  tearDown();
});

describe("the keys of a workspace", () => {
  it("are managed by its admins in person alone", async () => {
    const keys = await newWidget("rechte");
    const { action, version } = await settings();
    const token = await solve(keys, action);
    for (const [who, refused] of [
      [actor("member"), FORBIDDEN],
      [actor("colleague"), FORBIDDEN],
      [actor("guest"), FORBIDDEN],
      [outsider, NOT_FOUND],
      [instance, NOT_FOUND],
      [byToken("owner"), FORBIDDEN],
    ] as const) {
      expect(await getWorkspaceBotProtection(who, ws.own)).toEqual(refused);
      const input = { ...keys, token, version };
      expect(await saveWorkspaceTurnstileKeys(who, ws.own, input)).toEqual(
        refused,
      );
      const choice = { protection: "turnstile", version } as const;
      expect(await chooseWorkspaceBotProtection(who, ws.own, choice)).toEqual(
        refused,
      );
      expect(
        await removeWorkspaceTurnstileKeys(who, ws.own, { version }),
      ).toEqual(refused);
    }
    // Nor does the database let anybody past the operations.
    const select = `SELECT count(*) FROM app.workspace_bot_protection WHERE workspace_id = '${ws.own}';`;
    for (const n of [
      ...(["member", "colleague", "guest", "outsider", "instance"] as const),
    ]) {
      expect(acting(n, select), n).toBe("0");
      for (const change of [
        `app.choose_bot_protection('${ws.own}', 'turnstile', ${version})`,
        `app.change_turnstile_keys('${ws.own}', 'x', 'y', false, ${version})`,
      ]) {
        expect(acting(n, `SELECT ${change};`), n).toContain(
          "only an admin of the workspace",
        );
      }
    }
    for (const statement of [
      "SELECT secret FROM app.workspace_bot_protection",
      "UPDATE app.workspace_bot_protection SET protection = 'turnstile'",
      "DELETE FROM app.workspace_bot_protection",
      `INSERT INTO app.workspace_bot_protection (workspace_id) VALUES ('${ws.own}')`,
      `SELECT app.app_turnstile('${app.orders.id}')`,
      `SELECT app.hold_workspace_bot_protection('${ws.own}')`,
    ]) {
      expect(acting("owner", `${statement};`), statement).toContain(
        "permission denied",
      );
    }
    expect(await settings()).toMatchObject({
      ...{ protection: "altcha", keys: null, version, hostname },
    });
    // The token was asked for by none of them, so it is still good.
    expect(await save(keys, { who: actor("admin"), token })).toEqual({
      ...{ status: "saved", isTest: false },
    });
    await remove(actor("admin"));
  });

  it("are kept only when Cloudflare takes them, and it is told what is wrong", async () => {
    const keys = await newWidget("pruefung");
    const other = await newWidget("anderes");
    const { action } = await settings();
    const used = await solve(keys, action);
    expect(await save(keys, { token: used })).toMatchObject({
      status: "saved",
    });
    await remove();
    const before = await settings();
    for (const [input, status] of [
      [{ ...keys, secret: `falsch-${run}` }, "wrong_secret"],
      [{ ...keys, token: await solve(other, action) }, "mismatch"],
      [{ ...keys, token: await solve(keys, "other") }, "mismatch"],
      [{ ...keys, token: await solve(keys, action, "x.test") }, "mismatch"],
      [{ ...keys, token: used }, "expired_token"],
      [{ ...keys, siteKey: "a b" }, "invalid"],
    ] as const) {
      const token = "token" in input ? input.token : undefined;
      const { siteKey, secret } = input;
      expect(await save({ siteKey, secret }, { token }), status).toEqual({
        status,
      });
    }
    await setWidget(keys, "down");
    expect(await save(keys)).toEqual({ status: "unavailable" });
    expect(await settings()).toEqual(before);

    const test = { siteKey: "1x00000000000000000000AA", secret: TEST_SECRET };
    expect(await save(test, { token: DUMMY })).toEqual({
      ...{ status: "saved", isTest: true },
    });
    expect((await settings()).keys).toEqual({
      ...{ siteKey: test.siteKey, isTest: true },
    });
    // The widget gives the same token to everybody then, and every form is still sent.
    for (const title of [`Test 1 ${run}`, `Test 2 ${run}`]) {
      const { body } = await visit(formPath(app.orders), {
        token: DUMMY,
      });
      const answer = await send(app.orders, title, body!.proof as string);
      expect(answer.status).toBe(204);
    }
    await remove();
  });

  it("are not overwritten unnoticed", async () => {
    const { version } = await settings();
    const keys = await newWidget("fassung");
    const conflict = { status: "version_conflict", currentVersion: version };
    const token = await solve(keys, (await settings()).action);
    const stale = version - 1;
    expect(
      await saveWorkspaceTurnstileKeys(owner, ws.own, {
        ...{ ...keys, token, version: stale },
      }),
    ).toEqual(conflict);
    expect(
      await removeWorkspaceTurnstileKeys(owner, ws.own, { version: stale }),
    ).toEqual(conflict);
    expect(
      await chooseWorkspaceBotProtection(owner, ws.own, {
        ...{ protection: "turnstile", version: stale },
      }),
    ).toEqual(conflict);
    expect((await settings()).version).toBe(version);
  });
});

describe("the forms and sign-ins of two apps", () => {
  let keys: Keys;
  beforeAll(async () => {
    keys = await newWidget("werkstatt");
    expect(await save(keys)).toMatchObject({ status: "saved" });
  });
  afterAll(() => remove());

  it("use the keys that an admin has kept once", async () => {
    expect((await settings()).protection).toBe("turnstile");
    for (const one of [app.orders, app.help]) {
      expect(await siteKeyOf(formPath(one))).toBe(keys.siteKey);
      expect(await siteKeyOf(signInProtectionPath(one.address))).toBe(
        keys.siteKey,
      );
      // Also at the address that every app has.
      expect(await siteKeyOf(signInProtectionPath(one.id))).toBe(keys.siteKey);
      const title = `Anfrage ${one.address}`;
      const proof = await proofOf(formPath(one), keys);
      expect((await send(one, title, proof)).status).toBe(204);
      expect(entries(title)).toBe(1);

      const at = signInProtectionPath(one.address);
      await choose(one, { alwaysAtSignIn: true });
      const more = { app: one.address };
      expect(await answered(signIn(mail.known, password, more))).toEqual(ASKED);
      const answer = await signIn(mail.known, password, {
        ...{ ...more, botProof: await proofOf(at, keys) },
      });
      expect(answer.status).toBe(200);
      await choose(one, {});
    }
  });

  it("take a token once, from this address and for what it was solved for", async () => {
    const path = formPath(app.orders);
    const { action } = (await challengeOf(path)) as { action: string };
    const token = await solve(keys, action);
    const first = await visit(path, { token });
    expect(first.status).toBe(200);
    const again = await visit(path, { token });
    expect([again.status, again.body]).toEqual([409, { error: "refused" }]);
    const proof = first.body!.proof as string;

    // What was refused for its values is sent again with the same proof.
    const wrong = await visit(formPath(app.orders, "submissions"), {
      ...{ values: { [randomUUID()]: "x" }, proof, trap: "" },
    });
    expect(wrong.status).toBe(400);
    const title = `Einmal ${run}`;
    expect((await send(app.orders, title, proof)).status).toBe(204);
    expect((await send(app.orders, title, proof)).status).toBe(204);
    expect(entries(title)).toBe(1);
    const second = await send(app.orders, title, proof, "another");
    expect([second.status, second.body]).toEqual([409, { error: "expired" }]);
    expect(entries(title)).toBe(1);

    for (const answer of [
      await exchange(path, keys, "evil.test"),
      await visit(path, { token: await solve(keys, "other") }),
      await visit(formPath(app.help), { token: await solve(keys, action) }),
      await visit(path, { token: "made up" }),
    ]) {
      expect([answer.status, answer.body]).toEqual([
        ...[409, { error: "refused" }],
      ]);
    }
    // Nor does the proof of one form count for another, or for a sign-in.
    const foreign = await proofOf(formPath(app.help), keys);
    expect((await send(app.orders, `Fremd ${run}`, foreign)).status).toBe(409);
    await choose(app.help, { alwaysAtSignIn: true });
    for (const botProof of [
      foreign,
      await proofOf(signInProtectionPath(app.orders.address), keys),
    ]) {
      const more = { app: app.help.address, botProof };
      expect(await answered(signIn(mail.known, password, more))).toEqual(ASKED);
    }
    await choose(app.help, {});
  });

  it("may open the frame of Cloudflare on their pages, and nobody else may", async () => {
    const { address } = app.orders;
    const framesOf = async (path: string) => (await pageAt(path)).frames;
    const own = `/a/${address}`;
    expect(await framesOf(own)).toBe(TURNSTILE_ORIGIN);
    expect(await framesOf(`/a/${app.orders.id}`)).toBe(TURNSTILE_ORIGIN);
    expect(await framesOf(`${own}?anmelden`)).toBe(
      `${OWN_FRAMES} ${TURNSTILE_ORIGIN}`,
    );
    expect(await framesOf(`/a/${app.foreign.address}`)).toBeNull();
    for (const path of [`/a/${app.foreign.address}?anmelden`, SIGN_IN_PATH]) {
      expect(await framesOf(path), path).toBe(OWN_FRAMES);
    }
    await choose(app.orders, { protection: "altcha", alwaysAtSignIn: true });
    expect(await framesOf(own)).toBeNull();
    const signIn = await pageAt(`${own}?anmelden`);
    expect(signIn).toMatchObject({ frames: OWN_FRAMES, asksAlways: true });
    await choose(app.orders, {});
  });

  it("take what comes from their own pages alone", async () => {
    const at = signInProtectionPath(app.orders.address);
    for (const path of [formPath(app.orders), at]) {
      const headers = { Origin: "https://evil.test" };
      const answer = await visit(path, { token: "t" }, { headers });
      expect(answer.status).toBe(403);
      const { headers: said } = await visit(path);
      expect(said.get("cache-control")).toBe("no-store");
    }
    const nothing = { ...app.orders, id: randomUUID() };
    expect((await visit(formPath(nothing), { token: "t" })).status).toBe(404);
  });

  it("ask Cloudflare only so often for one address", async () => {
    const ip = someAddress();
    sql(
      `INSERT INTO app.rate_limit_counter (key, available, updated_at) VALUES ('turnstile-exchange:${ip}', 1, clock_timestamp() + interval '1 hour')`,
    );
    const at = signInProtectionPath(app.orders.address);
    expect((await visit(at, { token: "t" }, { ip })).status).toBe(409);
    for (const path of [at, formPath(app.orders)]) {
      const answer = await visit(path, { token: "t" }, { ip });
      expect(answer.status).toBe(429);
      expect(Number(answer.headers.get("retry-after"))).toBeGreaterThan(0);
    }
    // The way without it stays open.
    expect(await siteKeyOf(`${at}&${WITHOUT}`)).toBe("altcha");
  });

  it("lock nobody out when Cloudflare gives no answer", async () => {
    const path = formPath(app.orders);
    const at = signInProtectionPath(app.orders.address);
    for (const state of ["down", "broken", "silent", "gone"]) {
      await setWidget(keys, state);
      const answer = await exchange(state === "silent" ? at : path, keys);
      expect([answer.status, answer.body], state).toEqual([
        ...[503, { error: "unavailable" }],
      ]);
    }
    const { proof, attempts } = await detour(`${path}?${WITHOUT}`);
    // More work than where nobody uses Turnstile.
    expect(attempts).toBeGreaterThanOrEqual(1_500);
    const title = `Umweg ${run}`;
    expect((await send(app.orders, title, proof)).status).toBe(204);
    expect(entries(title)).toBe(1);

    await choose(app.orders, { alwaysAtSignIn: true });
    const botProof = await solveSignIn(app.orders.address);
    const more = { app: app.orders.address, botProof };
    expect((await signIn(mail.known, password, more)).status).toBe(200);
    expect(await answered(signIn(mail.known, password, more))).toEqual(ASKED);
    await choose(app.orders, {});
    await setWidget(keys, "ok");
  });

  it("have the keys of their own workspace and no others", async () => {
    const foreign = await newWidget("nachbar");
    expect(await siteKeyOf(formPath(app.foreign))).toBe("altcha");
    const there = { who: outsider, workspace: ws.other };
    expect(await save(foreign, there)).toMatchObject({ status: "saved" });
    for (const [one, its, not] of [
      [app.foreign, foreign, keys],
      [app.orders, keys, foreign],
    ] as const) {
      const path = formPath(one);
      const at = signInProtectionPath(one.address);
      expect(await siteKeyOf(path)).toBe(its.siteKey);
      expect(await siteKeyOf(at)).toBe(its.siteKey);
      await proofOf(path, its);
      expect((await exchange(path, not)).status).toBe(409);
    }
    await remove(outsider, ws.other);
  });

  it("go on with ALTCHA from the moment the keys are gone", async () => {
    const path = formPath(app.help);
    const at = signInProtectionPath(app.help.address);
    await choose(app.help, { protection: "turnstile" });
    const { action } = (await challengeOf(path)) as { action: string };
    const token = await solve(keys, action);
    await remove();
    expect(await settings()).toMatchObject({
      protection: "altcha",
      keys: null,
    });
    // Whoever had the widget open already gets on as well.
    const late = await visit(path, { token });
    expect([late.status, late.body]).toEqual([503, { error: "unavailable" }]);
    for (const one of [path, at]) {
      expect(await siteKeyOf(one)).toBe("altcha");
    }
    const { proof, attempts } = await detour(path);
    expect(attempts).toBeLessThanOrEqual(1_500);
    const title = `Danach ${run}`;
    expect((await send(app.help, title, proof)).status).toBe(204);

    // Chosen without keys it is ALTCHA too, and the same for keys that this instance cannot read.
    const { version } = await settings();
    got(
      await chooseWorkspaceBotProtection(owner, ws.own, {
        ...{ protection: "turnstile", version },
      }),
      "changed",
    );
    expect(await siteKeyOf(path)).toBe("altcha");
    admin(
      `UPDATE app.workspace_bot_protection SET site_key = 'x', secret = 'unreadable' WHERE workspace_id = '${ws.own}';`,
    );
    for (const one of [path, at]) {
      expect(await siteKeyOf(one)).toBe("altcha");
    }
    await remove();
    expect(await save(keys)).toMatchObject({ status: "saved" });
    await choose(app.help, {});
  });

  it("tell nobody the secret, which goes to Cloudflare alone", async () => {
    expect(told.length).toBeGreaterThan(100);
    const encrypted = sql(
      `SELECT secret FROM app.workspace_bot_protection WHERE workspace_id = '${ws.own}'`,
    );
    const files = await call("owner", "GET", `/workspaces/${ws.own}/export`);
    expect(files.status).toBe(200);
    const said = [
      ...told,
      ...[JSON.stringify(await settings()), await files.text()],
      JSON.stringify(await getAppBotProtection(owner, base.own, app.orders.id)),
      compose(["logs", "--no-color", "--since", started, "app", "worker"]),
    ].join("\n");
    for (const secret of [keys.secret, encrypted, "geheim-", TEST_SECRET]) {
      expect(said.includes(secret)).toBe(false);
    }
    const tablesWith = (text: string) =>
      sql(`SELECT string_agg(c.relname, ',') FROM pg_class c
 WHERE c.relnamespace = 'app'::regnamespace AND c.relkind = 'r'
   AND (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM app.%I x WHERE strpos(x::text, %L) > 0', c.relname, '${text}'), false, true, '')))[1]::text <> '0'`);
    expect(tablesWith(keys.secret)).toBe("");
    expect(tablesWith(encrypted)).toBe("workspace_bot_protection");

    const received = (await stub("/received")) as {
      form: Record<string, string>;
      headers: Record<string, string>;
    }[];
    const own = received.filter(({ form }) => form.secret === keys.secret);
    expect(own.length).toBeGreaterThan(5);
    for (const { form, headers } of own) {
      // Not even where the visitor is.
      expect(Object.keys(form)).toEqual(["secret", "response"]);
      expect(JSON.stringify(headers)).not.toMatch(/10\.1\d\d\.|forwarded/);
    }
  });
});

describe("what an app chooses for itself", () => {
  const state = (who: Actor, { id, base }: App = app.orders) =>
    getAppBotProtection(who, base, id);

  it("is up to who manages its base in person", async () => {
    const to = { protection: "altcha", alwaysAtSignIn: true } as const;
    const { id } = app.orders;
    for (const [who, refused] of [
      [actor("member"), FORBIDDEN],
      [byToken("owner"), FORBIDDEN],
      [actor("guest"), NOT_FOUND],
      [outsider, NOT_FOUND],
      [instance, NOT_FOUND],
    ] as const) {
      expect(await state(who)).toEqual(refused);
      expect(await changeAppBotProtection(who, base.own, id, to)).toEqual(
        refused,
      );
    }
    const directly = `INSERT INTO app.base_app_bot_protection (app_id, workspace_id, base_id) VALUES ('${id}', '${ws.own}', '${base.own}');
SELECT count(*) FROM app.base_app_bot_protection;
SELECT app.bot_protection_around_app('${id}') IS NULL;`;
    for (const n of ["member", "guest", "outsider", "instance"] as const) {
      expect(acting(n, directly), n).toMatch(/row-level security/);
      expect(acting(n, directly.split("\n").slice(1).join("\n")), n).toBe(
        "0\nt",
      );
    }
    // Manages the base, but not the workspace.
    const colleague = actor("colleague");
    expect(await state(colleague)).toEqual({
      ...{ status: "ok", protection: "workspace", alwaysAtSignIn: false },
      workspace: { protection: "altcha", hasKeys: false },
    });
    expect(await changeAppBotProtection(colleague, base.own, id, to)).toEqual({
      status: "changed",
    });
    expect(await state(owner)).toMatchObject(to);
    for (const wrong of [
      { ...to, protection: "none" },
      { ...to, alwaysAtSignIn: 1 },
    ]) {
      expect(
        await changeAppBotProtection(owner, base.own, id, wrong as never),
      ).toEqual({ status: "invalid" });
    }
    await choose(app.orders, {});
  });

  it("counts at once, and a copy starts without it", async () => {
    const keys = await newWidget("wahl");
    expect(await save(keys)).toMatchObject({ status: "saved" });
    const path = formPath(app.orders);
    await choose(app.orders, { protection: "altcha", alwaysAtSignIn: true });
    expect(await siteKeyOf(path)).toBe("altcha");
    expect(await siteKeyOf(formPath(app.help))).toBe(keys.siteKey);
    // The one that whoever manages the app sees of the workspace names no key.
    const seen = got(await state(actor("colleague")), "ok");
    expect(seen.workspace).toEqual({ protection: "turnstile", hasKeys: true });
    expect(JSON.stringify(seen)).not.toContain(keys.siteKey);

    const { version } = await settings();
    got(
      await chooseWorkspaceBotProtection(owner, ws.own, {
        ...{ protection: "altcha", version },
      }),
      "changed",
    );
    expect(await siteKeyOf(formPath(app.help))).toBe("altcha");
    await choose(app.orders, { protection: "turnstile", alwaysAtSignIn: true });
    expect(await siteKeyOf(path)).toBe(keys.siteKey);

    const copy = got(
      await duplicateBaseApp(owner, base.own, app.orders.id, { name: "Kopie" }),
      "created",
    ).app;
    expect(await state(owner, { ...app.orders, id: copy.id })).toMatchObject({
      protection: "workspace",
      alwaysAtSignIn: false,
    });
    await choose(app.orders, {});
    await remove();
  });
});

describe("the sign-in", () => {
  /** Everything that somebody sees of an answer. */
  const seen = async (answer: ReturnType<typeof visit>) => {
    const { status, body, headers } = await answer;
    const { task, ...rest } = (body ?? {}) as { task?: object };
    return {
      ...{ status, rest, task: task && Object.keys(task) },
      headers: [...headers]
        .filter(([name]) => name !== "date" && name !== "content-length")
        .map(([name, value]) => [name, value.replace(/'nonce-[^']+'/, "")]),
    };
  };

  it("asks for a proof after three failures, whoever it is", async () => {
    const attempts = async (email: string) => {
      const answers = [];
      for (let n = 0; n < 4; n++) {
        answers.push(await seen(signIn(email, `wrong-${n}`)));
      }
      const botProof = await solveSignIn();
      answers.push(await seen(signIn(email, "wrong", { botProof })));
      // Used up by the wrong password.
      answers.push(await seen(signIn(email, "wrong", { botProof })));
      return answers;
    };
    const known = await attempts(mail.known);
    expect(known.map(({ status }) => status)).toEqual([
      ...[401, 401, 401, 403, 401, 403],
    ]);
    expect(await attempts(mail.nobody)).toEqual(known);
    const counters = ({ [0]: account, [2]: proof }: string[]) =>
      sql(
        `SELECT string_agg(round(available)::text, ' ' ORDER BY key) FROM app.rate_limit_counter WHERE key IN ('${account}', '${proof}')`,
      );
    expect(counters(addressCounterKeys(mail.known))).toBe("6 0");
    expect(counters(addressCounterKeys(mail.nobody))).toBe("6 0");

    // Not even the right password gets in without one, and with one it does.
    expect(await answered(signIn(mail.known, password))).toEqual(ASKED);
    const botProof = await solveSignIn();
    expect((await signIn(mail.known, password, { botProof })).status).toBe(200);
  });

  it("asks for it per address on the internet as well, and counts no success", async () => {
    const ip = someAddress();
    for (let n = 0; n < 4; n++) {
      expect((await signIn(mail.known, password, {}, ip)).status).toBe(200);
    }
    for (const name of ["a", "b", "c"]) {
      const email = `${name}-${run}@qatlas-one.test`;
      expect(await answered(signIn(email, "wrong", {}, ip))).toEqual(WRONG);
    }
    expect(await answered(signIn(mail.known, password, {}, ip))).toEqual(ASKED);
    expect((await signIn(mail.known, password)).status).toBe(200);
  });

  it("tells nothing of an app that does not show itself", async () => {
    const keys = await newWidget("verborgen");
    expect(await save(keys)).toMatchObject({ status: "saved" });
    const hidden = await newApp();
    await choose(hidden, { protection: "turnstile", alwaysAtSignIn: true });
    const missing = `gibt-es-nicht-${run}`;
    const wayOf = async (address: string) => {
      const at = signInProtectionPath(address);
      const more = { app: address };
      forgetFailures();
      const { status, frames, shown, asksAlways } = await pageAt(
        `/a/${address}?anmelden`,
      );
      return JSON.stringify([
        { status, frames, shown, asksAlways },
        await seen(visit(at)),
        await seen(visit(`${at}&${WITHOUT}`)),
        await seen(visit(at, { token: "t" })),
        await seen(signIn(mail.nobody, "wrong", more)),
        await seen(signIn(mail.nobody, "wrong", more)),
        await seen(signIn(mail.nobody, "wrong", more)),
        await seen(signIn(mail.nobody, "wrong", more)),
      ]).replaceAll(address, "…");
    };
    const nothing = await wayOf(missing);
    expect(nothing).toContain('"asksAlways":false');
    expect(nothing).not.toContain(TURNSTILE_ORIGIN);
    const open = await wayOf(hidden.address);
    expect(open).toContain('"asksAlways":true');
    expect(open).toContain(TURNSTILE_ORIGIN);
    await change(hidden, { showsAtSignIn: false });
    expect(await wayOf(hidden.address)).toBe(nothing);
    expect(await wayOf(hidden.id)).toBe(await wayOf(randomUUID()));
    // Its form is public nevertheless.
    expect(await siteKeyOf(formPath(hidden))).toBe(keys.siteKey);

    // The keys of the instance make no difference there.
    const own = await newWidget("instanz-verborgen");
    const { action, version } = got(await getSignInKeys(instance), "ok");
    const token = await solve(own, action);
    expect(
      await saveSignInKeys(instance, { ...own, token }, version),
    ).toMatchObject({ status: "saved" });
    expect(await siteKeyOf(signInProtectionPath(null))).toBe(own.siteKey);
    expect(await wayOf(missing)).toBe(nothing);
    expect(await wayOf(hidden.address)).toBe(nothing);
    got(
      await removeSignInKeys(
        instance,
        got(await getSignInKeys(instance), "ok").version,
      ),
      "removed",
    );
    await remove();
  });
});

describe("the settings", () => {
  it("show the site key to an admin of the workspace, and the secret to nobody", async () => {
    const path = workspaceBotsPath(ws.own);
    const keys = await newWidget("seite");
    const empty = await pageAt(path, "owner");
    expect(empty.status).toBe(200);
    expect(empty.shown).toContain(hostname);
    expect(await save(keys)).toMatchObject({ status: "saved" });
    const encrypted = sql(
      `SELECT secret FROM app.workspace_bot_protection WHERE workspace_id = '${ws.own}'`,
    );
    const filled = await pageAt(path, "admin");
    expect(filled).toMatchObject({
      ...{ status: 200, frames: `${OWN_FRAMES} ${TURNSTILE_ORIGIN}` },
    });
    expect(filled.shown).toContain(keys.siteKey);
    for (const secret of [keys.secret, encrypted]) {
      expect(filled.all.includes(secret)).toBe(false);
    }
    for (const n of ["member", "colleague", "outsider", "instance"] as const) {
      const { status, all } = await pageAt(path, n);
      expect([status, all.includes(keys.siteKey)], n).toEqual([404, false]);
    }
    expect((await pageAt(path)).status).toBe(307);
    await remove();
  });

  it("do the same for the admins of the instance", async () => {
    const keys = await newWidget("seite-instanz");
    const { action, version } = got(await getSignInKeys(instance), "ok");
    const input = { ...keys, token: await solve(keys, action) };
    expect(await saveSignInKeys(instance, input, version)).toMatchObject({
      status: "saved",
    });
    const frames = `${OWN_FRAMES} ${TURNSTILE_ORIGIN}`;
    const page = await pageAt(ADMIN_SIGN_IN_PATH, "instance");
    expect(page).toMatchObject({ status: 200, frames });
    expect(page.shown).toContain(keys.siteKey);
    const encrypted = sql(
      "SELECT value->>'encrypted' FROM app.instance_setting WHERE key = 'sign_in.turnstile'",
    );
    for (const secret of [keys.secret, encrypted]) {
      expect(page.all.includes(secret)).toBe(false);
    }
    const signIn = await pageAt(SIGN_IN_PATH);
    expect(signIn).toMatchObject({ status: 200, frames });
    expect(signIn.all.includes(keys.siteKey)).toBe(false);
    for (const n of ["owner", "member"] as const) {
      const { status, all } = await pageAt(ADMIN_SIGN_IN_PATH, n);
      expect([status, all.includes(keys.siteKey)], n).toEqual([404, false]);
    }
    const kept = got(await getSignInKeys(instance), "ok");
    got(await removeSignInKeys(instance, kept.version), "removed");
    expect((await pageAt(SIGN_IN_PATH)).frames).toBe(OWN_FRAMES);
  });
});

describe("the keys of the instance", () => {
  it("are up to its admins and protect the sign-in of Qatlas One itself alone", async () => {
    const keys = await newWidget("instanz");
    const { action, version, ...info } = got(
      await getSignInKeys(instance),
      "ok",
    );
    expect(info).toMatchObject({ keys: null, hostname });
    const token = await solve(keys, action);
    const input = { ...keys, token };
    for (const who of [
      ...[owner, actor("member"), outsider],
      byToken("instance"),
    ]) {
      expect(await getSignInKeys(who)).toEqual(FORBIDDEN);
      expect(await saveSignInKeys(who, input, version)).toEqual(FORBIDDEN);
      expect(await removeSignInKeys(who, version)).toEqual(FORBIDDEN);
    }
    expect(
      await saveSignInKeys(instance, { ...input, secret: "falsch" }, version),
    ).toEqual({ status: "wrong_secret" });
    expect(await saveSignInKeys(instance, input, version)).toEqual({
      ...{ status: "saved", isTest: false },
    });
    const kept = got(await getSignInKeys(instance), "ok");
    expect(kept.keys).toEqual({ siteKey: keys.siteKey, isTest: false });
    expect(
      await saveSignInKeys(
        instance,
        { ...keys, token: await solve(keys, action) },
        version,
      ),
    ).toEqual({ status: "conflict" });

    const at = signInProtectionPath(null);
    expect(await siteKeyOf(at)).toBe(keys.siteKey);
    expect(await siteKeyOf(signInProtectionPath(app.orders.address))).toBe(
      "altcha",
    );
    expect(await siteKeyOf(formPath(app.orders))).toBe("altcha");
    const failures = Array.from({ length: 3 }, (_, n) => `wrong-${n}`);
    for (const wrong of failures) await signIn(mail.known, wrong);
    expect(await answered(signIn(mail.known, password))).toEqual(ASKED);
    const botProof = await proofOf(at, keys);
    expect((await signIn(mail.known, password, { botProof })).status).toBe(200);

    const plain = sql(
      "SELECT value FROM app.instance_setting WHERE key = 'sign_in.turnstile'",
    );
    expect(plain).toContain(keys.siteKey);
    for (const text of [plain, told.join("\n"), JSON.stringify(kept)]) {
      expect(text.includes(keys.secret)).toBe(false);
    }
    got(await removeSignInKeys(instance, kept.version), "removed");
    expect(await siteKeyOf(at)).toBe("altcha");
  });
});

it("gives its keys to nobody who asks the database without an account for something else", () => {
  const nothing = randomUUID();
  expect(
    psqlSession(
      "buketz_app",
      `SELECT app.app_turnstile_public('${nothing}') IS NULL, app.app_turnstile_public('${app.orders.id}') IS NULL;
SELECT app.sign_in_protection('${nothing}'), app.sign_in_protection('${app.orders.address}');
SELECT (SELECT count(*) FROM app.base_app_bot_protection), (SELECT count(*) FROM app.workspace_bot_protection);`,
    ).split("\n"),
  ).toEqual([
    "t|t",
    `${'{"always": false, "turnstile": null}|'.repeat(2).slice(0, -1)}`,
    "0|0",
  ]);
});
