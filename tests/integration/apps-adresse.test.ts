import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { baseAppSchema } from "@/lib/api/endpoints/apps";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBaseApp,
  createBaseApp,
  deleteBaseApp,
  duplicateBaseApp,
  endAppAccess,
  findApp,
  getBaseApp,
  giveAppAccess,
  listOnlyApps,
  prepareAppGuest,
  publishBaseApp,
  readAppSignIn,
  type AppGrant,
  type AppGrantHolder,
} from "@/lib/apps";
import { createBase } from "@/lib/bases";
import type { Mail } from "@/lib/mail";
import { createBlockId } from "@/lib/pages/format/ids";
import { listChanges } from "@/lib/sync";
import { got } from "./bases-papierkorb-daten";
import { newOwnBase } from "./bases-persoenlich-daten";
import {
  acting,
  actor,
  admin,
  as,
  call,
  ids,
  ok,
  role,
  setUp,
  sql,
  tearDown,
  team,
  tokens,
  ws,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, waitFor } from "./stack";
import { visible } from "./visible";

// The address of an app: who chooses it, where it leads, what its sign-in tells to strangers, and where whoever has
// nothing but apps begins. The operations run against the runtime role through psql-db.ts. The owner of the workspace
// manages the base, the admin only sees it, member and friend have no part in it.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  checkWorkspacePermission: (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  }),
}));
vi.mock("@/lib/auth/config", async (original) => ({
  ...(await original<object>()),
  readAuthEnv: () => ({ publicUrl: new URL("http://app.test") }),
}));

const run = randomBytes(4).toString("hex");
const owner = actor("owner");
const OTHERS = ["member", "friend", "guest", "outsider"] as const;
const BASE = `Geheimbase ${run}`;
const LOOK = { icon: "warehouse", color: "#2e7d4f" };
/** One that no other run has. */
let count = 0;
const newName = () => `app-${run}-${(count += 1)}`;
const start = createBlockId();
const second = createBlockId();
const document = {
  version: 1,
  pages: [
    { id: start, name: "Start", kind: "free", blocks: [] },
    { id: second, name: "Zweite", kind: "free", blocks: [] },
  ],
};
let base: string;
const accounts: string[] = [];

type At = { at?: string; by?: Actor };
async function newApp(
  isPublished = true,
  { at = base, by = owner }: At = {},
): Promise<{ id: string; name: string }> {
  const name = `Portal ${randomUUID().slice(0, 8)}`;
  const { id } = got(
    await createBaseApp(by, at, { ...LOOK, name, document }),
    "created",
  ).app;
  if (isPublished) {
    got(await publishBaseApp(by, at, id, { version: 1 }), "published");
  }
  return { id, name };
}
type Change = Omit<Parameters<typeof changeBaseApp>[3], "version">;
const change = async (
  app: string,
  to: Change,
  { at = base, by = owner }: At = {},
) =>
  changeBaseApp(by, at, app, {
    ...to,
    version: Number(
      sql(`SELECT version FROM app.base_app WHERE id = '${app}'`),
    ),
  });
/** The app with a name of its own in its address. */
async function newNamed(at?: At) {
  const app = await newApp(true, at);
  const address = newName();
  got(await change(app.id, { address }, at), "changed");
  return { ...app, address };
}
async function newGuest(): Promise<string> {
  const id = randomUUID();
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${id}', 'Gast', '${id}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${id}', ${role("guest")});`);
  accounts.push(id);
  return id;
}
const give = async (
  app: string,
  holder: AppGrantHolder,
  { at = base, by = owner }: At = {},
): Promise<AppGrant> =>
  got(await giveAppAccess(by, at, app, { holder, level: "view" }), "granted")
    .grant;

let secret: string;
/** The cookie of a new session, as the app signs it. */
function cookieOf(accountId: string): string {
  secret ??= compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const session = randomBytes(24).toString("hex");
  admin(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${accountId}');`,
  );
  const signature = createHmac("sha256", secret)
    .update(session)
    .digest("base64");
  return `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
}
/** Each one from another address, so that no limit counts. */
const visit = (path: string, cookie?: string) =>
  fetch(new URL(path, baseUrl), {
    redirect: "manual",
    headers: {
      ...(cookie && { Cookie: cookie }),
      "X-Forwarded-For": `10.${randomInt(100, 200)}.${randomInt(256)}.${randomInt(1, 255)}`,
    },
  });
async function leads(path: string, cookie?: string): Promise<string | number> {
  const response = await visit(path, cookie);
  const to = response.headers.get("location");
  if (!to) return response.status;
  const url = new URL(to, baseUrl);
  // Never to another host.
  expect(url.origin, path).toBe(new URL(baseUrl).origin);
  return url.pathname + url.search;
}

beforeAll(async () => {
  setUp();
  base = got(await createBase(owner, ws.own, { name: BASE }), "created").base
    .id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_viewer")});`);
}, 120_000);
afterAll(() => {
  tearDown();
  for (const id of accounts) {
    admin(`DELETE FROM app.auth_user WHERE id = '${id}';`);
  }
});

describe("the name in the address of an app", () => {
  it("is chosen by whoever manages the base, and by nobody else", async () => {
    const app = await newNamed();
    const wanted = newName();
    const kept = await getBaseApp(owner, base, app.id);
    expect(kept).toMatchObject({
      address: app.address,
      management: { showsAtSignIn: true },
    });
    for (const [who, answer] of [
      [actor("admin"), "forbidden"],
      ...OTHERS.map((n) => [actor(n), "not_found"] as const),
    ] as const) {
      for (const to of [
        { address: wanted },
        { address: null },
        { showsAtSignIn: false },
      ]) {
        expect(await change(app.id, to, { by: who })).toEqual({
          status: answer,
        });
      }
    }
    // Nor does the database let them, and nobody reads which names there are.
    for (const n of ["admin", ...OTHERS] as const) {
      const said = acting(
        n,
        `SELECT 'holds ' || app.hold_app_address('${app.id}', '${wanted}');
SELECT 'has ' || app.hold_app_address('${app.id}', '${app.address}');
WITH x AS (UPDATE app.base_app SET address = NULL, shows_at_sign_in = false WHERE id = '${app.id}' RETURNING 1) SELECT 'changes ' || count(*) FROM x;
SELECT 'names ' || count(*) FROM app.base_app_address;`,
      );
      expect(said, n).toContain("holds false\nhas false\nchanges 0\n");
      expect(said, n).toMatch(
        /permission denied for (table|function)[^]*base_app_address/,
      );
    }
    expect(await getBaseApp(owner, base, app.id)).toEqual(kept);
    // Whoever sees the base gets the address to pass on, and no word about the sign-in.
    expect(await getBaseApp(actor("admin"), base, app.id)).toEqual({
      ...kept,
      management: null,
    });
  });

  it("belongs to one app of the instance, also when two ask at once", async () => {
    const app = await newNamed();
    const taken = { status: "address_taken" };
    const other = await newApp();
    expect(await change(other.id, { address: app.address })).toEqual(taken);
    // Also in another workspace, and for an app that nobody else knows of.
    const outsider = actor("outsider");
    const elsewhere = got(
      await createBase(outsider, ws.other, { name: "Anderswo" }),
      "created",
    ).base.id;
    const foreign = await newApp(false, { at: elsewhere, by: outsider });
    const theirs = { at: elsewhere, by: outsider };
    expect(await change(foreign.id, { address: app.address }, theirs)).toEqual(
      taken,
    );
    for (let round = 0; round < 3; round++) {
      const wanted = newName();
      const answers = await Promise.all([
        change(other.id, { address: wanted }),
        change(foreign.id, { address: wanted }, theirs),
      ]);
      expect(answers.map(({ status }) => status).sort()).toEqual([
        "address_taken",
        "changed",
      ]);
    }
  });

  it("is small, short, no id and no word of Qatlas One", async () => {
    const { id } = await newApp();
    for (const [address, status] of [
      ["größe", "invalid_address"],
      ["x", "invalid_address"],
      ["zwei worte", "invalid_address"],
      [randomUUID(), "invalid_address"],
      ["anmelden", "reserved_address"],
    ] as const) {
      expect(await change(id, { address }), address).toEqual({ status });
    }
    const name = newName();
    const { app } = got(
      await change(id, { address: ` ${name.toUpperCase()} ` }),
      "changed",
    );
    expect(app.address).toBe(name);
  });

  it("goes on leading to the app once it has another one, as long as the app is there", async () => {
    const app = await newNamed();
    const next = newName();
    got(await change(app.id, { address: next }), "changed");
    const other = await newApp();
    const found = async (asked: string) =>
      (await findApp(owner, asked))?.address;
    for (const asked of [app.address, next, app.id]) {
      expect(await found(asked), asked).toBe(next);
    }
    expect(await change(other.id, { address: app.address })).toEqual({
      status: "address_taken",
    });
    // Its own former one it gets back, and none at all.
    got(await change(app.id, { address: app.address }), "changed");
    expect(await found(next)).toBe(app.address);
    got(await change(app.id, { address: null }), "changed");
    expect(await found(app.address)).toBe(app.id);

    const { version } = (await getBaseApp(owner, base, app.id))!.management!;
    got(await deleteBaseApp(owner, base, app.id, version), "deleted");
    expect(await findApp(owner, next)).toBeNull();
    expect(await change(other.id, { address: next })).toEqual({
      status: "address_taken",
    });
    admin(`DELETE FROM app.base_app WHERE id = '${app.id}';`);
    got(await change(other.id, { address: next }), "changed");
  });

  it("is news for whoever sees the base, the sign-in is not", async () => {
    const app = await newNamed();
    const heard = async (to: Change) => {
      const before = Number(
        sql(
          `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
        ),
      );
      got(await change(app.id, to), "changed");
      const page = await listChanges(actor("admin"), ws.own, {
        after: before,
        limit: 500,
      });
      return got(page, "ok").items.some(({ id }) => id === app.id);
    };
    expect(await heard({ address: newName() })).toBe(true);
    expect(await heard({ showsAtSignIn: false })).toBe(false);
  });

  it("is changed over the API the same way", async () => {
    const [app, other] = [await newNamed(), await newApp()];
    const path = `/bases/${base}/apps/${other.id}`;
    const patch = (body: object) => call("owner", "PATCH", path, body);
    const refused = async (address: string, status: number) => {
      const answer = await patch({ version: 1, address });
      expect(answer.status, address).toBe(status);
      const { error } = (await answer.json()) as { error: { code: string } };
      return error.code;
    };
    expect(await refused(app.address, 409)).toBe("address_taken");
    expect(await refused("anmelden", 400)).toBe("invalid_request");
    const address = newName();
    const changed = await ok(
      patch({ version: 1, address, showsAtSignIn: false }),
    );
    expect(baseAppSchema.strict().parse(changed)).toMatchObject({
      address,
      management: { version: 2, showsAtSignIn: false },
    });
    expect(
      (await call("admin", "PATCH", path, { version: 2, address })).status,
    ).toBe(403);
    expect(
      (await call("member", "PATCH", path, { version: 2, address })).status,
    ).toBe(404);
    // A copy has no name, but is as silent as the app that it was made of.
    const copy = got(
      await duplicateBaseApp(owner, base, other.id, { name: "Kopie" }),
      "created",
    ).app;
    expect(copy).toMatchObject({
      address: null,
      management: { showsAtSignIn: false },
    });
  });
});

describe("the address with a session", () => {
  it("opens the app for whoever has access, and leads on from every former one", async () => {
    const app = await newNamed();
    const next = newName();
    got(await change(app.id, { address: next }), "changed");
    const guest = await newGuest();
    await give(app.id, { accountId: guest });
    const cookie = cookieOf(guest);
    const html = await (await visit(`/a/${next}/${second}`, cookie)).text();
    expect(html).toContain("Zweite");
    expect(html).toContain(`href="/a/${next}/${start}"`);
    const [manifest, ...others] = html.match(
      /<link [^>]*rel="manifest"[^>]*>/g,
    )!;
    expect(manifest).toContain(`href="/a/${next}/manifest.webmanifest"`);
    expect(manifest).toMatch(/crossorigin="use-credentials"/i);
    expect(others).toEqual([]);
    expect(html).toContain(`href="/a/${next}/symbol/180"`);
    for (const word of [BASE, base]) expect(html).not.toContain(word);

    const former = `/workspaces/${ws.own}/apps/${app.id}`;
    const entry = randomUUID();
    for (const [path, to] of [
      [`/a/${app.address}`, `/a/${next}`],
      [`/a/${app.address}/${second}`, `/a/${next}/${second}`],
      [`/a/${app.id}/${second}`, `/a/${next}/${second}`],
      [`/a/${next.toUpperCase()}`, `/a/${next}`],
      [former, `/a/${next}`],
      [
        `${former}/${second}?eintrag=${entry}&x=//evil.test`,
        `/a/${next}/${second}?eintrag=${entry}`,
      ],
      [`/a/${next}/${createBlockId()}`, 404],
      [former.replace(ws.own, ws.other), 404],
    ] as const) {
      expect(await leads(path, cookie), path).toBe(to);
    }
  });

  it("does not exist for anybody else, whatever the reason", async () => {
    const [app, silent, draft, gone] = [
      await newNamed(),
      await newNamed(),
      await newApp(false),
      await newNamed(),
    ];
    const former = app.address;
    got(await change(app.id, { address: newName() }), "changed");
    got(await change(silent.id, { showsAtSignIn: false }), "changed");
    const { version } = (await getBaseApp(owner, base, gone.id))!.management!;
    got(await deleteBaseApp(owner, base, gone.id, version), "deleted");
    const asked = [former, app.id, silent.address, draft.id, gone.address];
    for (const n of OTHERS) {
      for (const address of asked) {
        expect(await findApp(actor(n), address), n).toBeNull();
      }
    }
    for (const n of ["member", "outsider"] as const) {
      const cookie = cookieOf(ids[n]);
      const said = async (address: string) => {
        const answer = await visit(`/a/${address}/${second}`, cookie);
        expect(answer.headers.get("location"), address).toBeNull();
        return [answer.status, plain(await answer.text(), address)];
      };
      const nothing = await said(newName());
      expect(nothing[0]).toBe(404);
      for (const address of asked) {
        expect(await said(address), `${n} ${address}`).toEqual(nothing);
      }
    }
    // The access ends with the next call.
    const guest = await newGuest();
    const { id, version: given } = await give(app.id, { accountId: guest });
    const cookie = cookieOf(guest);
    expect(await leads(`/a/${app.id}`, cookie)).not.toBe(404);
    got(await endAppAccess(owner, base, app.id, id, given), "ended");
    expect(await leads(`/a/${app.id}`, cookie)).toBe(404);
    expect(await leads(`/a/${former}`, cookie)).toBe(404);
  });
});

/** What a page shows, without what every answer has of its own. */
const plain = (html: string, address: string) =>
  html
    .replace(/<script\b[^>]*>[^]*?<\/script>/g, "")
    .replace(/ nonce="[^"]*"/g, "")
    .replaceAll(address, "ADRESSE");

describe("the address without a session", () => {
  /** Everything that a stranger gets at an address: page, manifest and symbols. */
  async function told(address: string): Promise<string[]> {
    const parts = [];
    for (const path of [
      "",
      `/${second}`,
      "/manifest.webmanifest",
      "/symbol/180",
      "/symbol/192",
      "/symbol/maskable",
      "/anmeldebild",
    ]) {
      const answer = await visit(`/a/${address}${path}`);
      const head = [...answer.headers]
        .filter(([name]) => name !== "date" && name !== "etag")
        .map(([name, value]) => [
          name,
          value.replace(/nonce(-[^']+|="[^"]*")/g, ""),
        ]);
      const body = Buffer.from(await answer.arrayBuffer());
      const isText = /text|json/.test(answer.headers.get("content-type")!);
      parts.push(
        JSON.stringify([answer.status, head]).replaceAll(address, "ADRESSE"),
        isText ? plain(body.toString(), address) : body.toString("base64"),
      );
    }
    return parts;
  }

  it("shows name, symbol and color of the app and nothing else", async () => {
    const app = await newNamed();
    const former = app.address;
    got(await change(app.id, { address: newName() }), "changed");
    const { address } = (await getBaseApp(owner, base, app.id))!;
    const nothing = await told(newName());
    for (const asked of [address!, app.id, former]) {
      expect(await readAppSignIn(asked)).toEqual({
        ...LOOK,
        name: app.name,
        page: null,
      });
      const answer = await visit(`/a/${asked}`);
      expect(answer.status, asked).toBe(200);
      const html = await answer.text();
      expect(html).toContain(app.name);
      expect(html).toContain("Anmeldung über Qatlas One");
      const manifest = await (
        await visit(`/a/${asked}/manifest.webmanifest`)
      ).json();
      expect(manifest).toMatchObject({
        name: app.name,
        start_url: `/a/${asked}`,
        scope: `/a/${asked}`,
        theme_color: LOOK.color,
      });
      const hidden = [BASE, base, ws.own, "Zweite", "Privat"];
      // Nor that this is not the address that counts now.
      if (asked !== address) hidden.push(address!);
      if (asked !== app.id) hidden.push(app.id);
      for (const word of hidden) {
        expect(html + JSON.stringify(manifest), asked).not.toContain(word);
      }
      const image = await visit(`/a/${asked}/symbol/192`);
      expect(image.headers.get("content-type")).toBe("image/png");
      expect(
        Buffer.from(await image.arrayBuffer()).toString("base64"),
      ).not.toBe(nothing[9]);
    }
  });

  it("is exactly the same for every app that it says nothing about", async () => {
    const [silent, gone, buried] = [
      await newNamed(),
      await newNamed(),
      await newNamed(),
    ];
    const former = silent.address;
    got(
      await change(silent.id, { address: newName(), showsAtSignIn: false }),
      "changed",
    );
    const { address } = (await getBaseApp(owner, base, silent.id))!;
    const draft = await newApp(false);
    const planned = newName();
    got(await change(draft.id, { address: planned }), "changed");
    const { version } = (await getBaseApp(owner, base, gone.id))!.management!;
    got(await deleteBaseApp(owner, base, gone.id, version), "deleted");
    admin(`DELETE FROM app.base_app WHERE id = '${buried.id}';`);
    // Over a personal base nobody learns of it, although it is switched on.
    const member = actor("member");
    const own = await newOwnBase(member, "Eigene");
    const personal = await newNamed({ at: own, by: member });

    const nothing = await told(newName());
    expect(nothing[0]).toContain("[200,");
    expect(nothing[1]).toContain("Anmelden");
    expect(JSON.parse(nothing[5]!)).toMatchObject({
      name: "Qatlas One",
      start_url: "/",
    });
    for (const asked of [
      randomUUID(),
      "gibt es nicht",
      address!,
      former,
      silent.id,
      planned,
      draft.id,
      gone.address,
      gone.id,
      buried.address,
      personal.address,
      personal.id,
    ]) {
      if (asked !== "gibt es nicht") {
        expect(await readAppSignIn(asked), asked).toBeNull();
        expect(await told(asked), asked).toEqual(nothing);
      } else {
        expect((await visit(`/a/${encodeURIComponent(asked)}`)).status).toBe(
          200,
        );
      }
    }

    // Whoever may open the app has its look on the device all the same.
    const guest = await newGuest();
    await give(silent.id, { accountId: guest });
    const mine = async (cookie: string) =>
      (await visit(`/a/${former}/manifest.webmanifest`, cookie)).json();
    expect(await mine(cookieOf(guest))).toMatchObject({
      name: silent.name,
      start_url: `/a/${address}`,
    });
    expect(await mine(cookieOf(ids.friend))).toEqual(JSON.parse(nothing[5]!));
  });

  it("is where the former address leads, and never another host", async () => {
    const app = await newNamed();
    const former = `/workspaces/${ws.own}/apps/${app.id}`;
    expect(await leads(former)).toBe(`/a/${app.id}`);
    expect(await leads(`${former}/${second}`)).toBe(`/a/${app.id}/${second}`);
    expect(await leads(`${former}/bearbeiten`)).toBe("/anmelden");
    expect(await leads("/a")).toBe("/anmelden");
    expect(await leads("/app-anmeldung/lager")).toBe(404);
    for (const path of [
      "/a/%2F%2Fevil.test",
      "/a/%5C%5Cevil.test",
      "/a/javascript:alert(1)",
      `/a/${app.address}/%2F%2Fevil.test`,
    ]) {
      const answer = await visit(path);
      expect(answer.status, path).toBe(200);
      expect(answer.headers.get("location"), path).toBeNull();
    }
  });
});

describe("an invitation for an app", () => {
  const mails: Mail[] = [];
  const invite = async (app: string, email: string) => {
    const { guest } = got(
      await prepareAppGuest(
        as("owner"),
        owner,
        base,
        app,
        { email },
        async (mail) => void mails.push(mail),
      ),
      "prepared",
    );
    return give(app, { guest });
  };
  const accept = async (email: string) => {
    const { text } = mails.findLast(({ to }) => to === email)!;
    const answer = await fetch(new URL("/einladung/annehmen", baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: new URL(baseUrl).origin,
        "X-Forwarded-For": `198.18.${randomInt(256)}.${randomInt(256)}`,
      },
      body: JSON.stringify({
        token: /\/einladung\/([A-Za-z0-9_-]{43})/.exec(text)![1],
        password: randomBytes(18).toString("base64url"),
      }),
    });
    accounts.push(sql(`SELECT id FROM app.auth_user WHERE email = '${email}'`));
    expect(answer.status).toBe(200);
    return answer.json();
  };

  it("leads to the sign-in of the app when it is for that alone", async () => {
    const [app, other, plainOne] = [
      await newNamed(),
      await newNamed(),
      await newApp(),
    ];
    const [single, both, unnamed] = ["eine", "zwei", "ohne"].map(
      (it) => `${it}-${run}@qatlas-one.test`,
    ) as [string, string, string];
    await invite(app.id, single);
    for (const word of [app.name, app.address, app.id]) {
      expect(JSON.stringify(mails)).not.toContain(word);
    }
    expect(await accept(single)).toEqual({
      status: "accepted",
      signIn: `/a/${app.address}`,
    });
    await invite(app.id, both);
    await invite(other.id, both);
    expect(await accept(both)).toMatchObject({ signIn: "/anmelden" });
    await invite(plainOne.id, unnamed);
    expect(await accept(unnamed)).toMatchObject({
      signIn: `/a/${plainOne.id}`,
    });
    // Nobody else learns by that function which app an invitation is for.
    const invitation = sql(
      `SELECT id FROM app.invitation WHERE email = '${single}'`,
    );
    expect(
      acting(
        "member",
        `SELECT 'none ' || (app.invited_app('${invitation}') IS NULL);`,
      ),
    ).toContain("none true");
  });
});

describe("the start of whoever has nothing but apps", () => {
  it("is the app, the list of them, or a word that there is none", async () => {
    const guest = await newGuest();
    const cookie = cookieOf(guest);
    const [app, other] = [await newNamed(), await newNamed()];
    const first = await give(app.id, { accountId: guest });
    expect(await leads("/", cookie)).toBe(`/a/${app.address}`);
    const single = await (await visit(`/a/${app.address}`, cookie)).text();
    expect(single).not.toContain("App verlassen");
    expect(visible(single)).toContain("Abmelden");

    const next = await give(other.id, { accountId: guest });
    expect(await leads("/", cookie)).toBe("/a");
    const list = await (await visit("/a", cookie)).text();
    for (const { name, address } of [app, other]) {
      expect(list).toContain(name);
      expect(list).toContain(`href="/a/${address}"`);
    }
    for (const word of [BASE, base, "Privat 1", "Hauptnavigation"]) {
      expect(visible(list)).not.toContain(word);
    }
    const inApp = await (await visit(`/a/${app.address}`, cookie)).text();
    const leave = /<a [^>]*aria-label="App verlassen"[^>]*>/.exec(inApp)![0];
    expect(leave).toContain('href="/a"');

    got(
      await endAppAccess(owner, base, app.id, first.id, first.version),
      "ended",
    );
    got(
      await endAppAccess(owner, base, other.id, next.id, next.version),
      "ended",
    );
    expect(await leads("/", cookie)).toMatch(/^\/workspaces\/[^/]+\/projekte$/);
    const none = await visit("/a", cookie);
    expect(none.status).toBe(200);
    expect(await none.text()).toContain("nichts für dich freigegeben");
    expect(await leads(`/a/${app.address}`, cookie)).toBe(404);
  });

  it("stays as it was for everybody who has more", async () => {
    const app = await newNamed();
    for (const n of ["member", "admin", "owner", "outsider"] as const) {
      expect(await listOnlyApps(actor(n)), n).toBeNull();
    }
    const guest = await newGuest();
    await give(app.id, { accountId: guest });
    expect(await listOnlyApps({ accountId: guest })).toEqual([
      expect.objectContaining({
        id: app.id,
        name: app.name,
        address: app.address,
      }),
    ]);
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${team.project}', '${ws.own}', 'project', '${guest}', ${role("project_viewer")});`);
    const cookie = cookieOf(guest);
    expect(await listOnlyApps({ accountId: guest })).toBeNull();
    expect(await leads("/", cookie)).toBe(`/workspaces/${ws.own}/projekte`);
    // Not a list that leads back here.
    expect(await leads("/a", cookie)).toBe("/");
    expect(await (await visit(`/a/${app.address}`, cookie)).text()).toContain(
      `href="/workspaces/${ws.own}/geteilt"`,
    );
  });
});

describe("the domain of a teamspace", () => {
  const domain = `apps-${run}.kunde.test`;
  const ask = (path: string, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const { hostname, port } = new URL(baseUrl);
      const sent = request({
        ...{ hostname, port, path },
        headers: {
          Host: domain,
          "X-Forwarded-For": `10.${randomInt(100, 200)}.${randomInt(256)}.${randomInt(1, 255)}`,
          ...headers,
        },
      });
      sent.on("error", reject);
      sent.on("response", (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (part: string) => (text += part));
        response.on("error", reject);
        response.on("end", () =>
          resolve({ status: response.statusCode!, text }),
        );
      });
      sent.end();
    });
  afterAll(() => {
    admin(`DELETE FROM app.public_domain_name WHERE hostname = '${domain}';`);
  });

  it("knows neither apps nor their sign-in, whoever asks", async () => {
    const app = await newNamed();
    const cookie = cookieOf(ids.owner);
    expect((await ask(`/a/${app.address}`)).status).toBe(200);
    admin(
      `INSERT INTO app.public_domain_name (hostname) VALUES ('${domain}');`,
    );
    // The app looks for new ones every few seconds.
    await waitFor(
      () => ask("/anmelden"),
      ({ status }) => status === 404,
      15_000,
      500,
    );
    for (const headers of [
      {},
      { Cookie: cookie },
      { Authorization: `Bearer ${tokens.owner.token}` },
    ] as Record<string, string>[]) {
      for (const path of [
        "/a",
        `/a/${app.address}`,
        `/a/${app.address}/${second}`,
        `/a/${app.id}`,
        `/a/${app.address}/manifest.webmanifest`,
        `/a/${app.address}/symbol/192`,
        `/a/${app.address}/anmeldebild`,
        `/app-anmeldung/${app.address}`,
        `/workspaces/${ws.own}/apps/${app.id}`,
      ]) {
        expect(await ask(path, headers), path).toEqual({
          status: 404,
          text: "Nicht gefunden\n",
        });
      }
    }
  });
});
