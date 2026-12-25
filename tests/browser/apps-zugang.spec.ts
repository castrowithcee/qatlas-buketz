import { randomBytes, randomInt, randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import {
  addLager,
  addStore,
  free,
  heading,
  region,
  SECRET,
  send,
  type Store,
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

const mailpitUrl =
  process.env.BUKETZ_MAILPIT_URL ?? "http://mailpit.localhost:27000";

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
/** May bring people into the workspace, which takes a second factor. Before signIn: it ends the sessions. */
const mayInvite = ({ userId, workspace }: Member) =>
  sql(`UPDATE app.workspace_member SET role_id = ${role("admin")} WHERE workspace_id = '${workspace.id}' AND user_id = '${userId}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${userId}';`);

const appsOf = ({ workspace }: Member, { base }: Store) =>
  `/workspaces/${workspace.id}/bases/${base}/apps`;
const tab = (page: Page) =>
  page
    .getByRole("navigation", { name: "Bereiche der Base" })
    .getByRole("link", { name: "Apps", exact: true });
const row = (page: Page, name: string) =>
  page
    .getByRole("list", { name: "Apps", exact: true })
    .getByRole("listitem")
    .filter({ hasText: name });
const shared = (page: Page) =>
  page.getByRole("list", { name: "Mit mir geteilte Apps" });
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
const nothingFound = (page: Page) =>
  page.getByRole("heading", { name: "Nicht gefunden" });

async function openAccess(page: Page, name: string) {
  const button = page.getByRole("button", {
    name: `Zugang zu ${name}`,
    exact: true,
  });
  await hydrated(button);
  await button.focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", {
    name: `Zugang zu „${name}“`,
    exact: true,
  });
  await expect(sheet).toBeVisible();
  const list = sheet.getByRole("list", { name: "Zugang", exact: true });
  await expect(list).toBeVisible();
  const who = sheet.getByRole("combobox", { name: /^E-Mail-Adresse/ });
  return {
    sheet,
    list,
    async give(entered: string) {
      await who.fill(entered);
      // Not with Enter: with a group that is suggested, WebKit takes that first.
      await sheet
        .getByRole("button", { name: "Einladen", exact: true })
        .click();
      await expect(who).toHaveValue("");
    },
    async take(name: string) {
      await sheet
        .getByRole("button", { name: `${name} den Zugriff entziehen` })
        .click();
      await page
        .getByRole("dialog", { name: "Zugriff entziehen", exact: true })
        .getByRole("button", { name: "Zugriff entziehen", exact: true })
        .click();
      await expect(sheet.getByText("Zugriff entzogen.")).toBeVisible();
      await expect(list).not.toContainText(name);
    },
  };
}

test("gives a person and a group access, changes it and takes it at once", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  mayInvite(member);
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addLager(page, store);
  const draft = `Entwurf ${randomUUID().slice(0, 8)}`;
  await store.addApp(draft, app.pages, false);
  const group = `Team ${randomUUID().slice(0, 8)}`;
  const groupId = randomUUID();
  sql(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${groupId}', '${member.workspace.id}', '${group}');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${groupId}', '${member.workspace.id}', '${colleague.userId}');`);

  await page.goto(appsOf(member, store));
  await expect(tab(page)).toHaveAttribute("aria-current", "page");
  await expect(row(page, "Lager")).toContainText(
    "4 Seiten, Zugang: nur, wer die Base sieht",
  );
  await expect(row(page, "Lager")).toContainText(
    /Veröffentlicht: Heute, \d\d:\d\d/,
  );
  await expect(row(page, draft)).toContainText("Noch nicht veröffentlicht");
  await expect(row(page, draft).getByRole("link")).toHaveCount(0);
  const unpublished = await openAccess(page, draft);
  await expect(unpublished.sheet).toContainText(
    "Der Zugang wirkt erst nach dem Veröffentlichen.",
  );
  await page.keyboard.press("Escape");
  await expect(unpublished.sheet).toHaveCount(0);

  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await colleague.signIn(context);
    const other = await context.newPage();
    await other.goto(app.path);
    await expect(nothingFound(other)).toBeVisible();

    const { sheet, list, give, take } = await openAccess(page, "Lager");
    await give(colleague.email);
    await expect(list).toContainText(colleague.name);
    await give(group);
    await expect(list).toContainText(group);
    // The list below follows.
    await expect(row(page, "Lager")).toContainText(
      `Zugang: ${colleague.name}, Gruppe ${group}`,
    );

    const lager = shared(other).getByRole("link", { name: /^Lager/ });
    await goTo(other, `/workspaces/${member.workspace.id}/geteilt`);
    await expect(lager).toHaveText(/Ansehen$/);
    await sheet
      .getByRole("combobox", { name: `Zugang von ${colleague.name}` })
      .selectOption("Bearbeiten");
    await expect(sheet.getByText("Zugang geändert.")).toBeVisible();
    await reload(other);
    await expect(lager).toHaveText(/Bearbeiten$/);
    await lager.click();
    await expect(heading(other, "Heute")).toBeVisible();

    // The group still opens it, and only to look at it.
    const canEdit = async () => {
      const answer = await context.request.get(`/api/v1/apps/${app.id}`);
      return answer.ok()
        ? ((await answer.json()) as { canEdit: boolean }).canEdit
        : answer.status();
    };
    expect(await canEdit()).toBe(true);
    await take(colleague.name);
    expect(await canEdit()).toBe(false);
    await take(group);
    expect(await canEdit()).toBe(404);
    await goTo(other, app.path);
    await expect(nothingFound(other)).toBeVisible();
    await goTo(other, `/workspaces/${member.workspace.id}/geteilt`);
    await expect(other.getByText("Hier ist nichts geteilt")).toBeVisible();
  } finally {
    await context.close();
  }
});

/** The mail to this address, taken out of the mailbox of the tests. */
async function readMail(to: string): Promise<string> {
  const query = encodeURIComponent(`to:"${to}"`);
  let id = "";
  await expect(async () => {
    const response = await fetch(`${mailpitUrl}/api/v1/search?query=${query}`);
    const { messages } = (await response.json()) as {
      messages: { ID: string }[];
    };
    expect(messages).toHaveLength(1);
    id = messages[0]!.ID;
  }).toPass({ timeout: 30_000 });
  const mail = (await (
    await fetch(`${mailpitUrl}/api/v1/message/${id}`)
  ).json()) as { Subject: string; Text: string };
  await fetch(`${mailpitUrl}/api/v1/messages`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ IDs: [id] }),
  });
  return `${mail.Subject}\n${mail.Text}`;
}

for (const width of [1280, 375]) {
  test(`leads a guest from the invitation into the app at a width of ${width}`, async ({
    browser,
    page,
    member,
  }) => {
    const viewport = { width, height: 760 };
    await page.setViewportSize(viewport);
    mayInvite(member);
    await member.signIn();
    const store = await addStore(page, member);
    const app = await addLager(page, store);
    const email = `gast-${randomBytes(6).toString("hex")}@buketz.test`;
    const words = [...Object.values(SECRET), store.base, app.id, "Lager"];

    await page.goto(appsOf(member, store));
    const { sheet, list, give } = await openAccess(page, "Lager");
    await give(email);
    await expect(sheet.getByText(/^Einladung an .* verschickt/)).toBeVisible();
    await expect(list).toContainText("Eingeladen, Link gilt bis");
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    const mail = await readMail(email);
    for (const word of words) expect(mail).not.toContain(word);
    const link = /https?:\/\/\S+\/einladung\/[\w-]+/.exec(mail)![0];

    const context = await browser.newContext({
      baseURL: baseUrl,
      viewport,
      // An own budget for the limits per address.
      extraHTTPHeaders: {
        "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`,
      },
    });
    try {
      const theirs = await context.newPage();
      await theirs.goto(new URL(link).pathname);
      const accept = theirs.getByRole("button", { name: "Konto aktivieren" });
      await hydrated(accept);
      const before = await theirs.content();
      for (const word of words) expect(before).not.toContain(word);
      const password = randomBytes(18).toString("base64url");
      await theirs.getByLabel(/^Passwort \(/).fill(password);
      await theirs.getByLabel("Passwort wiederholen").fill(password);
      await accept.click();

      await expect(theirs).toHaveURL(/\/anmelden$/);
      const signIn = theirs.getByRole("button", { name: "Anmelden" });
      await hydrated(signIn);
      await theirs.getByLabel("E-Mail", { exact: true }).fill(email);
      await theirs.getByLabel("Passwort", { exact: true }).fill(password);
      await signIn.click();

      const start = `/workspaces/${member.workspace.id}/geteilt`;
      await expect(theirs).toHaveURL(new RegExp(`${start}$`));
      const lager = shared(theirs).getByRole("link", { name: /^Lager/ });
      await expect(lager).toBeVisible();
      expect(await overflow(theirs)).toBeLessThanOrEqual(0);
      // The name of the app is there now, and still no word about its base.
      const html = await theirs.content();
      for (const word of [...Object.values(SECRET), store.base]) {
        expect(html).not.toContain(word);
      }
      await lager.click();
      await expect(heading(theirs, "Heute")).toBeVisible();
      await expect(theirs).toHaveURL(new RegExp(`${app.path}$`));
      await expect(region(theirs, "Wert im Lager")).toContainText("6.620,00");

      const leave = theirs.getByRole("link", { name: "App verlassen" });
      await hydrated(leave);
      await leave.click();
      await expect(theirs).toHaveURL(new RegExp(`${start}$`));
      await expect(lager).toBeVisible();
      // Also from Wissen, where the bar of a phone leads.
      await goTo(theirs, `/workspaces/${member.workspace.id}/wissen`);
      await expect(lager).toBeVisible();
      await expect(theirs.getByText(/noch keine Teamspaces/)).toHaveCount(0);
      await goTo(theirs, "/");
      await expect(theirs).toHaveURL(new RegExp(`${start}$`));
    } finally {
      await context.close();
      sql(`DELETE FROM app.auth_user WHERE email = '${email}';`);
    }
  });
}

test("tells whoever only sees the base nothing of drafts, holders and hidden pages", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  sql(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${store.base}', '${member.workspace.id}', 'base', '${colleague.userId}', ${role("project_viewer")});`);
  const run = randomUUID().slice(0, 8);
  const hidden = `Verborgen ${run}`;
  const pages = [
    free("Offen", "wine", []),
    { ...free(hidden, "wine", []), visibleTo: [] },
  ];
  const draft = { name: `Planung ${run}`, id: "" };
  draft.id = (await store.addApp(draft.name, pages, false)).id;

  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await colleague.signIn(context);
    const other = await context.newPage();
    const said: string[] = [];
    const look = async () => {
      await goTo(other, appsOf(member, store));
      await expect(
        other.getByText("Wer sie nutzt, braucht keinen Zugriff auf die Base.", {
          exact: false,
        }),
      ).toBeVisible();
      said.push(await other.content());
      // As the server sends it, with what the page does not show.
      const answer = await context.request.get(appsOf(member, store));
      said.push(await answer.text());
    };
    await look();
    await expect(tab(other)).toHaveCount(0);
    await expect(
      other.getByRole("heading", { name: "Keine Apps" }),
    ).toBeVisible();
    await goTo(other, `${appsOf(member, store)}/${draft.id}`);
    await expect(nothingFound(other)).toBeVisible();

    const name = `Bestand ${run}`;
    const app = await store.addApp(name, pages);
    await store.giveAccess(app, member.userId, "edit");
    await look();
    await expect(tab(other)).toBeVisible();
    const rows = other
      .getByRole("list", { name: "Apps", exact: true })
      .getByRole("listitem");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("1 Seite");
    await expect(rows).not.toContainText("Zugang");
    await expect(other.getByRole("button", { name: /^Zugang zu/ })).toHaveCount(
      0,
    );
    for (const word of [hidden, draft.name, draft.id, "isDraftNewer"]) {
      for (const text of said) expect(text).not.toContain(word);
    }
    await page.goto(appsOf(member, store));
    await expect(row(page, name)).toContainText("2 Seiten, Zugang: Browser");

    // The search leads to the app, and who manages the base to the list for one that is not published.
    const find = async (at: Page, wanted: string) => {
      const link = at
        .getByRole("list", { name: "Treffer" })
        .getByRole("link", { name: `App: ${wanted}` });
      // The index follows after a moment.
      await expect(async () => {
        await at.goto(`/suche?q=${encodeURIComponent(wanted)}`);
        await expect(link).toBeVisible({ timeout: 3000 });
      }).toPass({ timeout: 30_000 });
      await hydrated(link);
      await link.click();
    };
    await find(other, name);
    await expect(other).toHaveURL(new RegExp(`${app.path}$`));
    await expect(heading(other, "Offen")).toBeVisible();
    await find(page, draft.name);
    await expect(page).toHaveURL(new RegExp(`${appsOf(member, store)}$`));
    await expect(row(page, draft.name)).toBeVisible();
  } finally {
    await context.close();
  }
});

test("does not exist for a member without the base and for one of another workspace", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addLager(page, store);
  const elsewhere = member.addWorkspace();
  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await colleague.signIn(context);
    const other = await context.newPage();
    const expectNothing = async () => {
      for (const path of [
        appsOf(member, store),
        `${appsOf(member, store)}/${app.id}`,
        appsOf(member, store).replace(member.workspace.id, elsewhere.id),
      ]) {
        await goTo(other, path);
        await expect(nothingFound(other), path).toBeVisible();
        expect(await other.content(), path).not.toContain("Lager");
      }
      for (const path of ["", `/${app.id}/access`]) {
        const answer = await context.request.get(
          `/api/v1/${store.at}/apps${path}`,
        );
        expect(answer.status(), path).toBe(404);
      }
    };
    await expectNothing();
    // Access to the app alone opens neither.
    const { id, version } = await send(
      page,
      "POST",
      `${store.at}/apps/${app.id}/access`,
      { accountId: colleague.userId, level: "edit" },
    );
    await expectNothing();
    await send(
      page,
      "DELETE",
      `${store.at}/apps/${app.id}/access/${id}`,
      undefined,
      version,
    );
    sql(`DELETE FROM app.project_member WHERE user_id = '${colleague.userId}';
DELETE FROM app.workspace_member WHERE user_id = '${colleague.userId}';
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${elsewhere.id}', '${colleague.userId}', ${role("admin")});`);
    await expectNothing();
  } finally {
    await context.close();
  }
});
