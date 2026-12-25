import { randomInt } from "node:crypto";
import type { Browser, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { addLager, addStore, heading, pages, region, SECRET } from "./apps";
import {
  expect,
  goTo,
  hydrated,
  reload,
  sql,
  test,
  type Member,
} from "./fixtures";

const FIRST = "Riesling vom Kalkstein";
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
/** Somebody without an account, with an own budget for the limits per address. */
const stranger = (browser: Browser, width: number) =>
  browser.newContext({
    baseURL: baseUrl,
    viewport: { width, height: 760 },
    extraHTTPHeaders: {
      "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`,
    },
  });
/** It loads once it comes near the window. */
async function showsChart(page: Page) {
  const chart = region(page, "Bestand nach Rebsorte");
  await chart.scrollIntoViewIfNeeded();
  await expect(chart).toContainText("Barbera");
}
const signInLink = (page: Page) =>
  page.getByRole("link", { name: "Anmelden", exact: true });
const signInForm = (page: Page) =>
  page.getByRole("button", { name: "Anmelden", exact: true });

async function openAccess(page: Page, { workspace }: Member, base: string) {
  await goTo(page, `/workspaces/${workspace.id}/bases/${base}/apps`);
  const button = page.getByRole("button", {
    name: "Zugang zu Lager",
    exact: true,
  });
  await hydrated(button);
  await button.focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", {
    name: "Zugang zu „Lager“",
    exact: true,
  });
  const radio = (name: RegExp) => sheet.getByRole("radio", { name });
  await expect(radio(/^Nur Eingeladene/)).toBeVisible();
  return { sheet, radio };
}

for (const width of [1280, 375]) {
  test(`opens an app to everybody and takes that back at a width of ${width}`, async ({
    browser,
    page,
    member,
  }) => {
    await page.setViewportSize({ width, height: 760 });
    await member.signIn();
    const store = await addStore(page, member);
    const app = await addLager(page, store);
    const wines = app.pages[1]!.id;

    const context = await stranger(browser, width);
    try {
      const theirs = await context.newPage();
      await theirs.goto(app.path);
      await expect(signInForm(theirs)).toBeVisible();

      // With the keys, up to the answer.
      const access = await openAccess(page, member, store.base);
      await expect(access.radio(/^Nur Eingeladene/)).toBeChecked();
      await access.radio(/^Nur Eingeladene/).focus();
      await page.keyboard.press("ArrowDown");
      const asked = access.sheet.getByRole("group", {
        name: "Für alle im Internet sichtbar machen?",
      });
      await expect(asked).toContainText("4 Seiten");
      await expect(asked).toContainText("Weingut");
      await expect(asked).toContainText("Formulare erscheinen dort noch nicht");
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      const confirm = asked.getByRole("button", { name: "Öffentlich machen" });
      await confirm.focus();
      await page.keyboard.press("Enter");
      await expect(
        access.sheet.getByText("Die App ist jetzt öffentlich."),
      ).toBeVisible();
      await expect(access.radio(/^Öffentlich/)).toBeChecked();
      await expect(asked).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("list", { name: "Apps", exact: true }),
      ).toContainText("Zugang: öffentlich");

      // The app stands where its sign-in was.
      await reload(theirs);
      await expect(heading(theirs, "Heute")).toBeVisible();
      await expect(signInLink(theirs)).toBeVisible();
      await showsChart(theirs);
      await expect(theirs.getByText("Bestellung erfassen")).toHaveCount(0);
      expect(await overflow(theirs)).toBeLessThanOrEqual(0);
      const tab = pages(theirs).getByRole("link", {
        name: "Weine",
        exact: true,
      });
      await tab.focus();
      await theirs.keyboard.press("Enter");
      await expect(heading(theirs, "Weine")).toBeVisible();
      await expect(theirs).toHaveURL(new RegExp(`${app.path}/${wines}$`));
      const wine = theirs
        .getByRole("list", { name: "Weine", exact: true })
        .getByRole("button", { name: new RegExp(`^${FIRST}`) });
      await hydrated(wine);
      await wine.focus();
      await theirs.keyboard.press("Enter");
      await expect(theirs).toHaveURL(/\?eintrag=/);
      const details = region(theirs, FIRST);
      await expect(details).toContainText("84");
      await expect(details.getByRole("spinbutton")).toHaveCount(0);
      expect(await overflow(theirs)).toBeLessThanOrEqual(0);
      for (const word of Object.values(SECRET)) {
        expect(await theirs.content()).not.toContain(word);
      }
      expect(await context.cookies()).toEqual([]);

      // The sign-in is one step away, and leads back to the same page.
      await signInLink(theirs).click();
      await expect(signInForm(theirs)).toBeVisible();
      await expect(theirs).toHaveURL(new RegExp(`/${wines}\\?anmelden$`));

      const list = `/app-daten/${app.id}/pages/${wines}/entries`;
      expect((await context.request.get(list)).status()).toBe(200);

      // As those see it who manage the base.
      await goTo(page, app.path);
      const chooser = page.getByRole("button", { name: /^Ansehen als/ });
      await hydrated(chooser);
      await chooser.click();
      await page
        .getByRole("menuitemradio", { name: "Ohne Konto", exact: true })
        .click();
      const note = page.getByRole("complementary", { name: "Ansehen als" });
      await expect(note).toContainText("wie sie ohne Konto im Internet steht");
      await showsChart(page);
      await expect(page.getByText("Bestellung erfassen")).toHaveCount(0);
      expect(await overflow(page)).toBeLessThanOrEqual(0);

      const again = await openAccess(page, member, store.base);
      await again.radio(/^Nur Eingeladene/).click();
      await page
        .getByRole("dialog", { name: "Nur noch Eingeladene?", exact: true })
        .getByRole("button", { name: "Zurückstellen" })
        .click();
      await expect(
        again.sheet.getByText("Die App öffnen nur noch Eingeladene."),
      ).toBeVisible();
      await expect(again.radio(/^Nur Eingeladene/)).toBeChecked();
      expect((await context.request.get(list)).status()).toBe(404);
      await goTo(theirs, `${app.path}/${wines}`);
      await expect(signInForm(theirs)).toBeVisible();
      await expect(heading(theirs, "Weine")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
}

test("lets the owner of the workspace switch off and end public apps", async ({
  browser,
  page,
  member,
}) => {
  const { userId, workspace } = member;
  // With a second factor, for the switch of the workspace.
  sql(`UPDATE app.workspace_member SET role_id = ${role("owner")} WHERE workspace_id = '${workspace.id}' AND user_id = '${userId}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${userId}';`);
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addLager(page, store);
  sql(`INSERT INTO app.base_app_public (app_id, workspace_id, base_id, created_by)
VALUES ('${app.id}', '${workspace.id}', '${store.base}', '${userId}');`);

  const context = await stranger(browser, 1280);
  try {
    const theirs = await context.newPage();
    await theirs.goto(app.path);
    await expect(heading(theirs, "Heute")).toBeVisible();

    await page.goto(`/workspaces/${workspace.id}/einstellungen/freigaben`);
    const list = page.getByRole("list", { name: "Öffentliche Apps" });
    await expect(list).toContainText("Lager");
    const allow = page.getByRole("switch", {
      name: "Öffentliche Apps erlauben",
    });
    await hydrated(allow);
    await allow.click();
    await page.getByRole("button", { name: "Abschalten", exact: true }).click();
    await expect(allow).toHaveAttribute("aria-checked", "false");
    await goTo(theirs, app.path);
    await expect(signInForm(theirs)).toBeVisible();

    await allow.click();
    const asked = page.getByRole("dialog", {
      name: "Öffentliche Apps wieder erlauben?",
    });
    await expect(asked).toContainText("1 App ist dann sofort wieder");
    await asked.getByRole("button", { name: "Erlauben" }).click();
    await expect(allow).toHaveAttribute("aria-checked", "true");
    await goTo(theirs, app.path);
    await expect(heading(theirs, "Heute")).toBeVisible();

    await list.getByRole("button", { name: /^Beenden/ }).click();
    await page
      .getByRole("dialog", { name: "App nicht mehr öffentlich?" })
      .getByRole("button", { name: "Zurückstellen" })
      .click();
    await expect(page.getByText("Keine App ist öffentlich.")).toBeVisible();
    await goTo(theirs, app.path);
    await expect(signInForm(theirs)).toBeVisible();
  } finally {
    await context.close();
  }
});
