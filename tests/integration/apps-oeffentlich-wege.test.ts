import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeBaseApp,
  createBaseApp,
  endPublicApp,
  giveAppAccess,
  makeAppPublic,
  previewPublicApp,
  publishBaseApp,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import {
  appAddressPath,
  appManifestPath,
  baseAppSeenAsPath,
  publicAppDataPath,
} from "@/lib/auth/routes";
import { createBase } from "@/lib/bases";
import { createBlockId } from "@/lib/pages/format/ids";
import { got, type Table } from "./bases-papierkorb-daten";
import { addEntry, addField, newTable } from "./bases-persoenlich-daten";
import {
  actor,
  admin,
  call,
  ids,
  ok,
  setUp,
  sql,
  tearDown,
  tokens,
  ws,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, filesScanned, waitFor } from "./stack";

// What the routes of a public app answer without an account, and to whoever has one. What everybody gets of an app is
// decided in the database, see apps-oeffentlich.test.ts. The owner manages the base, the guest has access to the app,
// friend and outsider have nothing.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const owner = actor("owner");
/** In everything that nobody may get without an account. */
const SECRET = `geheim${run}`;
const FILE = "Etikett der Flasche";
const FORMER = `probe-alt-${run}`;
const ADDRESS = `probe-${run}`;
const page = {
  wines: createBlockId(),
  start: createBlockId(),
  hidden: createBlockId(),
};
const view = createBlockId();
let base: string;
let app: string;
let wines: Table;
let label: string;
let riesling: string;
const file = { shown: "", hidden: "" };

let secret: string;
/** The cookie of a new session, as the app signs it. So new that no answer renews it. */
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
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ('${randomUUID()}', now() + interval '14 days', '${session}', now(), '${accountId}');`,
  );
  const signature = createHmac("sha256", secret)
    .update(session)
    .digest("base64");
  return `buketz.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
}
/** Each one from another address, so that the limits stay out of the way. */
const someAddress = () =>
  `10.${randomInt(100, 200)}.${randomInt(256)}.${randomInt(1, 255)}`;
const visit = (path: string, init: RequestInit = {}) =>
  fetch(new URL(path, baseUrl), {
    redirect: "manual",
    ...init,
    headers: { "X-Forwarded-For": someAddress(), ...init.headers },
  });
const said = async (response: Response) =>
  [...response.headers].join("\n") + (await response.text());
/** What a page shows without its scripts, for which it is up to chance how Next.js cuts their data. */
const shownBy = (html: string) =>
  (
    /<main[^]*<\/main>/.exec(html)?.[0] ??
    html.replace(/<script\b[^>]*>[^]*?<\/script>/g, "")
  ).replace(/ nonce="[^"]*"/g, "");
/** The answer without what every one has of its own. */
async function shapeOf(path: string, init?: RequestInit) {
  const response = await visit(path, init);
  const headers = [...response.headers]
    .filter(([name]) => !["date", "etag", "link"].includes(name))
    .map(([name, value]) => [name, value.replace(/nonce-[^']+/g, "nonce")]);
  return JSON.stringify([
    response.status,
    headers,
    shownBy(await response.text()),
  ]).replaceAll(path.split("/")[2]!, "ADRESSE");
}

const data = (path: string, id = app) => `${publicAppDataPath(id)}/${path}`;
const list = () => data(`pages/${page.wines}/entries`);
const content = (of: string) =>
  data(`pages/${page.wines}/entries/${riesling}/files/${of}/content`);

async function open() {
  const { token } = got(await previewPublicApp(owner, base, app), "ok").preview;
  got(await makeAppPublic(owner, base, app, { token }), "public");
}

beforeAll(async () => {
  setUp();
  base = got(await createBase(owner, ws.own, { name: SECRET }), "created").base
    .id;
  wines = await newTable(owner, base, "Weine");
  const note = (
    await addField(owner, wines, { name: `Notiz ${SECRET}`, type: "text" })
  ).id;
  const who = (
    await addField(owner, wines, { name: `Wer ${SECRET}`, type: "person" })
  ).id;
  label = (await addField(owner, wines, { name: "Etikett", type: "file" })).id;
  const inner = (
    await addField(owner, wines, { name: `Akte ${SECRET}`, type: "file" })
  ).id;
  for (const name of ["shown", "hidden"] as const) {
    const path = `/bases/${base}/files?name=${name}.txt`;
    file[name] = (await ok(call("owner", "POST", path, FILE), 201)).id;
  }
  riesling = await addEntry(owner, wines, {
    ...{ [wines.name]: "Riesling", [note]: SECRET, [who]: ids.friend },
    ...{ [label]: [file.shown], [inner]: [file.hidden] },
  });
  await addEntry(owner, wines, { [wines.name]: "Silvaner", [note]: SECRET });
  await filesScanned(ws.own);

  const frame = (y: number) => ({ id: createBlockId(), x: 0, y, w: 12, h: 1 });
  const document = {
    version: 1,
    pages: [
      {
        ...{ id: page.start, name: "Start", kind: "free" },
        blocks: [
          { ...frame(0), type: "text", text: "Willkommen zur Probe" },
          {
            ...{ ...frame(1), type: "form", tableId: wines.id },
            ...{ title: `Formular ${SECRET}`, thanks: SECRET },
            fields: [{ fieldId: wines.name, required: true }],
          },
        ],
      },
      {
        ...{ id: page.wines, name: "Weine", kind: "list", tableId: wines.id },
        blocks: [
          { ...frame(0), type: "field", fieldId: wines.name },
          { ...frame(1), type: "field", fieldId: label },
          { ...frame(2), type: "field", fieldId: who },
          { ...frame(3), type: "field", fieldId: note, visibleTo: [] },
        ],
      },
      {
        ...{ id: page.hidden, name: `Verborgen ${SECRET}`, kind: "free" },
        ...{ visibleTo: [], blocks: [] },
      },
    ],
  } as unknown as AppDocument;
  const made = got(
    await createBaseApp(owner, base, { name: `Weinprobe ${run}`, document }),
    "created",
  ).app;
  app = made.id;
  got(await publishBaseApp(owner, base, app, { version: 1 }), "published");
  for (const address of [FORMER, ADDRESS]) {
    const version = Number(
      sql(`SELECT version FROM app.base_app WHERE id = '${app}'`),
    );
    got(await changeBaseApp(owner, base, app, { version, address }), "changed");
  }
  const holder = { accountId: ids.guest };
  got(
    await giveAppAccess(owner, base, app, { holder, level: "view" }),
    "granted",
  );
  await open();
}, 180_000);
afterAll(tearDown);

describe("the address of a public app", () => {
  it("shows the app without an account, and nothing of what is around it", async () => {
    const response = await visit(appAddressPath(ADDRESS));
    expect(response.status).toBe(200);
    const { headers } = response;
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
    expect(headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(headers.getSetCookie()).toEqual([]);
    const policy = headers.get("content-security-policy")!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain("http");
    const html = await response.text();
    expect(html).toContain(`Weinprobe ${run}`);
    expect(html).toContain("Willkommen zur Probe");
    expect(html).toContain(`href="${appAddressPath(ADDRESS, page.wines)}"`);
    expect(html).toContain('href="?anmelden"');
    const asData = await visit(appAddressPath(ADDRESS), {
      ...{ headers: { RSC: "1" }, redirect: "follow" },
    });
    expect(asData.headers.get("cache-control")).toBe("no-store");
    for (const text of [html, await said(asData)]) {
      for (const word of [SECRET, base, ws.own, page.hidden, ids.owner]) {
        expect(text).not.toContain(word);
      }
      expect(text).not.toContain("@buketz.test");
    }
  });

  it("leads on from a former name and from the id", async () => {
    for (const [path, to] of [
      [`${appAddressPath(FORMER)}?x=1`, appAddressPath(ADDRESS)],
      [
        `${appAddressPath(app, page.wines)}?eintrag=${riesling}&x=1`,
        `${appAddressPath(ADDRESS, page.wines)}?eintrag=${riesling}`,
      ],
    ] as const) {
      const response = await visit(path);
      expect(response.status, path).toBe(307);
      const url = new URL(response.headers.get("location")!, baseUrl);
      expect(url.origin).toBe(new URL(baseUrl).origin);
      expect(url.pathname + url.search).toBe(to);
    }
  });

  it("says the same of a page that is held back and of one that never was", async () => {
    const paths = [page.hidden, createBlockId()].map((id) =>
      appAddressPath(ADDRESS, id),
    );
    const answers = [];
    for (const path of paths) {
      const response = await visit(path);
      expect(response.status).toBe(404);
      const text = await response.text();
      expect(text).toContain("Diese Seite ist nicht verfügbar");
      expect(text).not.toContain(SECRET);
      answers.push(shownBy(text));
    }
    expect(answers[0]).toBe(answers[1]);
  });

  it("is the same for whoever is signed in without access, and the app itself with it", async () => {
    const path = appAddressPath(ADDRESS, page.wines);
    const expected = await shapeOf(path);
    for (const n of ["friend", "outsider"] as const) {
      const headers = { Cookie: cookieOf(ids[n]) };
      expect(await shapeOf(path, { headers }), n).toBe(expected);
    }
    const headers = { Cookie: cookieOf(ids.guest) };
    const own = await visit(path, { headers });
    expect(own.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'self'",
    );
    expect(await own.text()).not.toContain('href="?anmelden"');
  });

  it("still has its sign-in", async () => {
    for (const headers of [{}, { Cookie: cookieOf(ids.friend) }]) {
      const init = { headers: headers as Record<string, string> };
      const answer = await visit(`${appAddressPath(ADDRESS)}?anmelden`, init);
      expect(answer.status).toBe(200);
      const html = await answer.text();
      expect(html).toContain("Anmeldung über Buketz");
      expect(html).not.toContain("Willkommen zur Probe");
    }
  });

  it("is one of its own on a device, also when its sign-in says nothing", async () => {
    const show = (is: boolean) =>
      admin(
        `UPDATE app.base_app SET shows_at_sign_in = ${is} WHERE id = '${app}';`,
      );
    show(false);
    try {
      expect(
        await (await visit(appManifestPath(ADDRESS))).json(),
      ).toMatchObject({
        ...{ name: `Weinprobe ${run}`, start_url: `/a/${ADDRESS}` },
      });
    } finally {
      show(true);
    }
  });
});

describe("what a public app loads", () => {
  it("comes without an account, part by part, and does not depend on who asks", async () => {
    const first = await visit(`${list()}?limit=1`);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(first.headers.get("referrer-policy")).toBe("no-referrer");
    expect(first.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(first.headers.getSetCookie()).toEqual([]);
    const part = await first.json();
    expect(part.data).toEqual([
      { id: riesling, name: "Riesling", values: expect.anything() },
    ]);
    expect(JSON.stringify(part)).not.toContain(SECRET);
    const next = await visit(`${list()}?limit=1&cursor=${part.nextCursor}`);
    expect((await next.json()).data).toMatchObject([{ name: "Silvaner" }]);

    const whole = await (await visit(list())).text();
    for (const headers of [
      { Cookie: cookieOf(ids.owner) },
      { Authorization: `Bearer ${tokens.owner.token}` },
    ] as Record<string, string>[]) {
      const answer = await visit(list(), { headers });
      expect(answer.headers.getSetCookie()).toEqual([]);
      expect(await answer.text()).toBe(whole);
    }
  });

  it("has a file with its own policy, and only one that the app shows", async () => {
    const shown = await visit(content(file.shown));
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-security-policy")).toContain("sandbox");
    expect(shown.headers.get("content-disposition")).toContain("attachment");
    expect(shown.headers.get("cache-control")).toBe("no-store");
    expect(shown.headers.get("cross-origin-resource-policy")).toBe(
      "same-origin",
    );
    expect(await shown.text()).toBe(FILE);
    expect((await visit(content(file.hidden))).status).toBe(404);
  });

  it("answers the same for all that is not there, whatever is wrong with it", async () => {
    const answerOf = async (path: string) => {
      const response = await visit(path);
      const headers = [...response.headers].filter(([name]) => name !== "date");
      return JSON.stringify([response.status, headers, await response.text()]);
    };
    const none = await answerOf(
      data(`pages/${page.wines}/entries`, randomUUID()),
    );
    expect(none).toContain("[404,");
    for (const path of [
      data(`pages/${page.hidden}/entries`),
      data(`pages/${page.start}/entries`),
      data(`pages/${createBlockId()}/entries`),
      data(`pages/${page.wines}/entries/${randomUUID()}`),
      data(`pages/${page.start}/blocks/${view}/entries`),
      data(`pages/${page.start}/blocks/${view}/entries/summary`),
      data(`pages/${page.start}/blocks/${view}/chart`),
      data(`pages/${page.wines}/entries`, "x"),
      content(file.hidden),
      content(randomUUID()),
      `${list()}?cursor=erfunden`,
      `${list()}?filter=nein`,
      `${list()}?sort=values.${randomUUID()}`,
      `${list()}?limit=0`,
      data("erfunden"),
    ]) {
      expect(await answerOf(path), path).toBe(none);
    }
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect((await visit(list(), { method })).status, method).toBe(405);
    }
  });

  it("is what those who manage the base see without an account, and nobody else", async () => {
    const seen = baseAppSeenAsPath(ws.own, app, "ohne-konto");
    const entries = `${seen}/daten/pages/${page.wines}/entries`;
    const by = (n: "owner" | "guest" | "friend") => ({
      headers: { Cookie: cookieOf(ids[n]) },
    });
    const html = await (await visit(seen, by("owner"))).text();
    expect(html).toContain("wie sie ohne Konto im Internet steht");
    expect(html).not.toContain(`Formular ${SECRET}`);
    const names = async (path: string, init?: RequestInit) =>
      (await (await visit(path, init)).json()).data;
    expect(await names(entries, by("owner"))).toEqual(await names(list()));
    for (const n of ["guest", "friend"] as const) {
      expect((await visit(seen, by(n))).status, n).toBe(404);
      expect((await visit(entries, by(n))).status, n).toBe(404);
    }
    got(await endPublicApp(owner, base, app), "ended");
    try {
      expect((await visit(seen, by("owner"))).status).toBe(404);
      expect((await visit(entries, by("owner"))).status).toBe(404);
    } finally {
      await open();
    }
  });
});

describe("the limits", () => {
  const at = (path: string, address: string) =>
    visit(path, {
      headers: { "X-Forwarded-For": address, Accept: "text/html" },
    });
  /** From an hour ahead nothing fills up again. */
  const exhaust = (key: string) =>
    expect(
      sql(`UPDATE app.rate_limit_counter SET available = 0, updated_at = clock_timestamp() + interval '1 hour'
 WHERE key = '${key}' RETURNING 1`),
    ).toContain("1");

  it("end the views of an address, which still signs in", async () => {
    const address = someAddress();
    const path = appAddressPath(ADDRESS);
    expect((await at(path, address)).status).toBe(200);
    exhaust(`public-app:address:${address}:requests`);
    const refused = await at(path, address);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    expect(await refused.text()).toContain("Zu viele Anfragen");
    expect((await at(`${path}?anmelden`, address)).status).toBe(200);
    expect((await at(appAddressPath(`x${ADDRESS}`), address)).status).toBe(200);
    expect((await at(list(), address)).status).toBe(200);
    expect((await at(path, someAddress())).status).toBe(200);
  });

  it("end what an address loads, apart from that", async () => {
    const address = someAddress();
    expect((await at(list(), address)).status).toBe(200);
    exhaust(`public-app-data:address:${address}:requests`);
    for (const path of [list(), content(file.shown), data("erfunden")]) {
      expect((await at(path, address)).status, path).toBe(429);
    }
    expect((await at(appAddressPath(ADDRESS), address)).status).toBe(200);
  });
});

describe("an app that is not public any more", () => {
  const nothingLeft = async () => {
    expect((await visit(list())).status).toBe(404);
    expect((await visit(content(file.shown))).status).toBe(404);
    // Its sign-in, as at every other address.
    const html = await (await visit(appAddressPath(ADDRESS))).text();
    expect(html).toContain("Anmeldung über Buketz");
    expect(html).not.toContain("Willkommen zur Probe");
    const headers = { Cookie: cookieOf(ids.friend) };
    const unknown = `probe-${randomBytes(4).toString("hex")}`;
    expect(await shapeOf(appAddressPath(ADDRESS), { headers })).toBe(
      await shapeOf(appAddressPath(unknown), { headers }),
    );
  };

  it("is gone at once", async () => {
    expect((await visit(list())).status).toBe(200);
    got(await endPublicApp(owner, base, app), "ended");
    await nothingLeft();
    await open();
    expect((await visit(list())).status).toBe(200);
  });

  it("is gone at once while the workspace allows none", async () => {
    const allow = (is: boolean) =>
      admin(
        `UPDATE app.workspace_setting SET public_apps = ${is} WHERE workspace_id = '${ws.own}';`,
      );
    allow(false);
    try {
      await nothingLeft();
    } finally {
      allow(true);
    }
    expect((await visit(list())).status).toBe(200);
  });
});

describe("the domain of a teamspace", () => {
  const domain = `probe-${run}.kunde.test`;
  const ask = (path: string) =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const { hostname, port } = new URL(baseUrl);
      const headers = { Host: domain, "X-Forwarded-For": someAddress() };
      const sent = request({ hostname, port, path, headers });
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

  it("has none of it", async () => {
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
    for (const path of [
      appAddressPath(ADDRESS),
      `/app-oeffentlich/${ADDRESS}`,
      list(),
      content(file.shown),
    ]) {
      expect(await ask(path), path).toEqual({
        ...{ status: 404, text: "Nicht gefunden\n" },
      });
    }
  });
});
