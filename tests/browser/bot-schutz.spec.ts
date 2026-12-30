import { randomBytes, randomUUID } from "node:crypto";
import type { BrowserContext, Page } from "@playwright/test";
import { hashPassword, symmetricEncrypt } from "better-auth/crypto";
import { baseUrl, compose } from "../integration/stack";
import {
  addStore,
  addTasting,
  formOf,
  free,
  openAccess,
  overflow,
  stranger,
  THANKS,
} from "./apps";
import {
  expect,
  goTo,
  hydrated,
  reload,
  sql,
  test,
  type Member,
} from "./fixtures";
import { chooseOption } from "./choose-option";

// The protection against bots as a visitor and an admin see it. Nothing is asked of Cloudflare: its script and its frame
// are made up here, and the tokens come from turnstile-server.mjs, which also judges them.

const CLOUDFLARE = "https://challenges.cloudflare.com";
const STUB = `http://127.0.0.1:${process.env.CI_TURNSTILE_PORT ?? "8093"}`;
const TASTING = "Riesling im Vergleich";

/** As much of the script of Cloudflare as Qatlas One uses. The frame says when it asks and what the token is. */
const SCRIPT = `{
  const widgets = new Map();
  addEventListener("message", ({ source, data }) => {
    for (const { frame, options } of [...widgets.values()]) {
      if (frame.contentWindow !== source) continue;
      if (data !== "ask") return options.callback(data);
      frame.hidden = false;
      options["before-interactive-callback"]();
    }
  });
  window.turnstile = {
    render(box, { sitekey, action, ...options }) {
      const id = String(widgets.size);
      const frame = document.createElement("iframe");
      Object.assign(frame, { title: "Widget", width: 300, height: 65, hidden: true });
      frame.src = "${CLOUDFLARE}/frame?" + new URLSearchParams({ sitekey, action });
      box.append(frame);
      widgets.set(id, { frame, options });
      return id;
    },
    remove(id) {
      widgets.get(id).frame.remove();
      widgets.delete(id);
    },
  };
}`;

type Keys = { siteKey: string; secret: string };
async function newKeys(): Promise<Keys> {
  const run = randomBytes(6).toString("hex");
  const keys = { siteKey: `site-${run}`, secret: `geheim-${run}` };
  const query = new URLSearchParams({ secret: keys.secret, state: "ok" });
  await fetch(`${STUB}/widget?${query}`);
  return keys;
}

/** Takes the place of Cloudflare in this browser, and tells what was asked of it. */
async function standIn(
  context: BrowserContext,
  { siteKey, secret }: Keys,
  how: "solves" | "asks" | "is blocked",
) {
  const asked: string[] = [];
  await context.route(`${CLOUDFLARE}/**`, async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    asked.push(pathname);
    if (how === "is blocked") return route.abort();
    if (pathname !== "/frame") {
      return route.fulfill({ contentType: "text/javascript", body: SCRIPT });
    }
    expect(searchParams.get("sitekey")).toBe(siteKey);
    const query = new URLSearchParams({
      ...{ secret, action: searchParams.get("action")! },
      hostname: new URL(baseUrl).hostname,
    });
    const answer = await fetch(`${STUB}/solve?${query}`);
    const { token } = (await answer.json()) as { token: string };
    const tell = (what: string) => `parent.postMessage("${what}", "*")`;
    return route.fulfill({
      contentType: "text/html",
      body:
        how === "asks"
          ? `<button onclick='${tell(token)}'>Kein Bot</button><script>${tell("ask")}</script>`
          : `<script>${tell(token)}</script>`,
    });
  });
  return asked;
}

/** The keys of the workspace, as an admin has kept them. */
async function keepKeys({ workspace }: Member): Promise<Keys> {
  const keys = await newKeys();
  const key = compose([
    ...["exec", "-T", "app", "printenv", "BETTER_AUTH_SECRET"],
  ]).trim();
  const encrypted = await symmetricEncrypt({ key, data: keys.secret });
  sql(
    `UPDATE app.workspace_bot_protection SET protection = 'turnstile', site_key = '${keys.siteKey}', secret = '${encrypted}' WHERE workspace_id = '${workspace.id}';`,
  );
  return keys;
}

const violationsOf = (page: Page) => {
  const violations: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) {
      violations.push(message.text());
    }
  });
  return violations;
};

for (const [width, how] of [
  [1280, "solves"],
  [375, "is blocked"],
] as const) {
  test(`a form is sent without an account at a width of ${width} when Cloudflare ${how}`, async ({
    browser,
    page,
    member,
  }) => {
    await member.signIn();
    const tasting = await addTasting(page, member);
    const keys = await keepKeys(member);
    const context = await stranger(browser, width);
    try {
      const asked = await standIn(context, keys, how);
      const theirs = await context.newPage();
      const violations = violationsOf(theirs);
      const exchanges: number[] = [];
      theirs.on("response", (response) => {
        const isExchange =
          response.request().method() === "POST" &&
          new URL(response.url()).pathname.endsWith("/challenge");
        if (isExchange) exchanges.push(response.status());
      });
      await goTo(theirs, tasting.path);
      const { form, submit, name, choose } = formOf(theirs);
      await hydrated(submit);
      // Not before somebody begins.
      expect(asked).toEqual([]);
      await name.fill("Clara Henning");
      await choose(TASTING);
      await submit.click();
      await expect(form.getByText(THANKS).last()).toBeVisible();
      expect(exchanges).toEqual(how === "solves" ? [200] : []);
      expect(asked).toEqual([
        "/turnstile/v0/api.js",
        ...(how === "solves" ? ["/frame"] : []),
      ]);
      expect(violations).toEqual([]);
      expect(await overflow(theirs)).toBeLessThanOrEqual(0);
    } finally {
      await context.close();
    }
    expect(await tasting.registered()).toHaveProperty("Clara Henning");
  });
}

/** The inputs of a sign-in, used with the keys alone. */
const signInOf = (page: Page) => {
  const email = page.getByLabel("E-Mail", { exact: true });
  const password = page.getByLabel("Passwort", { exact: true });
  return {
    ...{ email, password },
    submit: page.getByRole("button", { name: "Anmelden", exact: true }),
    failed: page.getByText(/^Die Anmeldung ist fehlgeschlagen/),
    /** Sends it, and waits for what the server says of the password itself. */
    async send(entered: string) {
      await password.fill(entered);
      const answer = page.waitForResponse(
        (response) =>
          response.url().endsWith("/api/auth/sign-in/email") &&
          response.status() !== 403,
      );
      await password.press("Enter");
      return (await answer).status();
    },
  };
};
async function setPassword({ userId }: Member): Promise<string> {
  const password = randomBytes(18).toString("base64url");
  sql(
    `INSERT INTO app.auth_account (id, account_id, provider_id, user_id, password, updated_at) VALUES (gen_random_uuid(), '${userId}', 'credential', '${userId}', '${await hashPassword(password)}', now());`,
  );
  return password;
}

test("the sign-in goes on after wrong passwords, with the keys alone", async ({
  browser,
  member,
}) => {
  const password = await setPassword(member);
  const context = await stranger(browser, 375);
  try {
    const page = await context.newPage();
    const proofs: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (pathname === "/anmelden/schutz") proofs.push(request.method());
    });
    await goTo(page, "/anmelden");
    const { email, submit, send, failed } = signInOf(page);
    await hydrated(submit);
    await email.fill(member.email);
    for (let n = 1; n <= 5; n++) {
      expect(await send(`falsch-${n}`), `attempt ${n}`).toBe(401);
      await expect(failed).toBeVisible();
      await expect(submit).toBeEnabled();
    }
    expect(proofs.length).toBeGreaterThan(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await send(password)).toBe(200);
    await expect(page).toHaveURL(/\/projekte$/);
  } finally {
    await context.close();
  }
});

test("the sign-in of an app asks from the beginning where that is chosen, and leads on without Cloudflare too", async ({
  browser,
  page,
  member,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const app = await store.addApp("Kundenportal", [
    free("Bestellungen", "truck", []),
  ]);
  const keys = await keepKeys(member);
  const { sheet } = await openAccess(page, member, store.base, "Kundenportal");
  await expect(
    sheet.getByText(/^Im Workspace gilt Cloudflare Turnstile/),
  ).toBeVisible();
  const moment = sheet.getByRole("combobox", {
    name: "Prüfung bei der Anmeldung",
  });
  await chooseOption(moment, "Immer");
  await expect(sheet.getByText("Schutz vor Bots gespeichert.")).toBeVisible();
  await expect(moment).toHaveText("Immer");

  const password = await setPassword(member);
  for (const [width, way] of [
    [375, "widget"],
    [1280, "without"],
  ] as const) {
    const context = await stranger(browser, width);
    try {
      await standIn(context, keys, "asks");
      const theirs = await context.newPage();
      const violations = violationsOf(theirs);
      await goTo(theirs, app.path);
      const { email, submit, send, failed } = signInOf(theirs);
      await hydrated(submit);
      const room = theirs.getByRole("group", { name: "Schutz vor Bots" });
      await expect(room).toBeVisible();
      await expect(room.getByRole("status")).toContainText("kein Bot");
      expect(await overflow(theirs)).toBeLessThanOrEqual(0);
      if (way === "widget") {
        await room
          .frameLocator("iframe")
          .getByRole("button", { name: "Kein Bot" })
          .press("Enter");
      } else {
        await room
          .getByRole("button", { name: "Ohne Cloudflare weiter" })
          .press("Enter");
      }
      await expect(room).toHaveCount(0);
      await email.fill(member.email);
      if (way === "without") {
        expect(await send("falsch")).toBe(401);
        await expect(failed).toBeVisible();
        await expect(submit).toBeEnabled();
      }
      expect(await send(password)).toBe(200);
      await expect(
        theirs.getByRole("heading", { name: "Bestellungen" }),
      ).toBeVisible();
      expect(violations).toEqual([]);
    } finally {
      await context.close();
    }
  }
});

for (const width of [1280, 375]) {
  test(`an admin tries out and keeps the keys at a width of ${width}`, async ({
    context,
    page,
    member,
  }) => {
    sql(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${member.userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${member.userId}';
UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'admin') WHERE user_id = '${member.userId}';`);
    await page.setViewportSize({ width, height: 800 });
    await member.signIn();
    const keys = await newKeys();
    const asked = await standIn(context, keys, "solves");
    const violations = violationsOf(page);
    // Over a link, which would leave the page with the policy of the one before.
    await goTo(page, `/workspaces/${member.workspace.id}/einstellungen`);
    if (width < 768) {
      const more = page.getByRole("button", { name: "Mehr", exact: true });
      await hydrated(more);
      await more.click();
    }
    const link = page.getByRole("link", { name: "Schutz vor Bots" });
    await hydrated(link);
    await link.click();
    await expect(page).toHaveURL(/\/einstellungen\/bots$/);
    const site = page.getByLabel("Websiteschlüssel");
    const secret = page.getByLabel("Geheimer Schlüssel");
    const check = page.getByRole("button", { name: "Prüfen und speichern" });
    const turnstile = page.getByRole("radio", { name: /^Cloudflare/ });
    await expect(site).toBeEditable();
    await expect(check).toBeEnabled();
    await hydrated(check);
    await expect(turnstile).toBeDisabled();
    expect(asked).toEqual([]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    await site.fill(keys.siteKey);
    await secret.fill(`falsch-${randomUUID()}`);
    await secret.press("Enter");
    await expect(
      page.getByText(/kennt den geheimen Schlüssel nicht/),
    ).toBeVisible();
    await expect(site).toHaveValue(keys.siteKey);
    await secret.fill(keys.secret);
    await secret.press("Enter");
    await expect(
      page.getByText("Schlüssel geprüft und gespeichert."),
    ).toBeVisible();
    await expect(secret).toHaveCount(0);
    await expect(turnstile).toBeChecked();
    await reload(page);
    await expect(
      page.getByText(`Websiteschlüssel ${keys.siteKey}`),
    ).toBeVisible();
    expect(await page.content()).not.toContain(keys.secret);
    expect(violations).toEqual([]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    const remove = page.getByRole("button", { name: "Entfernen" });
    await hydrated(remove);
    await remove.press("Enter");
    await page
      .getByRole("dialog", { name: "Schlüssel entfernen?" })
      .getByRole("button", { name: "Entfernen" })
      .press("Enter");
    await expect(page.getByText(/^Schlüssel entfernt/)).toBeVisible();
    await expect(site).toBeVisible();
    await expect(turnstile).toBeDisabled();
  });
}
