import { randomBytes, randomInt } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { addStore, frame, partId, SECRET, send } from "./apps";
import { choosePerson } from "./choose-option";
import { expect, goTo, hydrated, sql, test, type Member } from "./fixtures";

const mailpitUrl =
  process.env.QONE_MAILPIT_URL ?? "http://mailpit.localhost:27000";

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
/** May bring people into the workspace, which takes a second factor. Before signIn: it ends the sessions. */
const mayInvite = ({ userId, workspace }: Member) =>
  sql(`UPDATE app.workspace_member SET role_id = ${role("admin")} WHERE workspace_id = '${workspace.id}' AND user_id = '${userId}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${userId}';`);

/** The mail to this address. */
async function readMail(to: string): Promise<string> {
  const query = encodeURIComponent(`to:"${to}"`);
  let id = "";
  await expect(async () => {
    const found = await fetch(`${mailpitUrl}/api/v1/search?query=${query}`);
    const { messages } = (await found.json()) as { messages: { ID: string }[] };
    expect(messages).toHaveLength(1);
    id = messages[0]!.ID;
  }).toPass({ timeout: 30_000 });
  const mail = await fetch(`${mailpitUrl}/api/v1/message/${id}`);
  const { Subject, Text } = (await mail.json()) as Record<string, string>;
  return `${Subject}\n${Text}`;
}

const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

async function signIn(page: Page, email: string, password: string) {
  const submit = page.getByRole("button", { name: "Anmelden", exact: true });
  await hydrated(submit);
  await page.getByLabel("E-Mail", { exact: true }).fill(email);
  await page.getByLabel("Passwort", { exact: true }).fill(password);
  await submit.click();
}

for (const width of [1280, 375]) {
  test(`is all that a guest sees of Qatlas One, from the invitation to the own entry, at a width of ${width}`, async ({
    browser,
    page,
    member,
  }) => {
    const viewport = { width, height: 760 };
    await page.setViewportSize(viewport);
    mayInvite(member);
    await member.signIn();
    const store = await addStore(page, member);
    const { orders } = store.table;
    const { id: contact } = await send(
      page,
      "POST",
      `${store.at}/tables/${orders}/fields`,
      { name: "Ansprechperson", type: "person" },
    );
    const own = {
      ...{ id: partId(), name: "Meine Bestellungen", kind: "list" },
      ...{ tableId: orders, own: [contact] },
      blocks: [
        {
          ...{ ...frame(0, 0, 6, 2), type: "field" },
          ...{ fieldId: store.field.number, large: true },
        },
      ],
    };
    const app = await store.addApp("Kundenportal", [own]);
    const run = randomBytes(6).toString("hex");
    const email = `portal-${run}@qatlas-one.test`;
    const address = `portal-${run}`;

    // Whoever manages the base names the address and invites, both in the same window.
    await page.goto(`/workspaces/${member.workspace.id}/${store.at}/apps`);
    const open = page.getByRole("button", { name: "Zugang zu Kundenportal" });
    await hydrated(open);
    await open.click();
    const sheet = page.getByRole("dialog", {
      name: "Zugang zu „Kundenportal“",
    });
    const name = sheet.getByRole("textbox", { name: "Kurzname" });
    await name.fill("anmelden");
    await name.press("Enter");
    await expect(sheet.getByRole("alert")).toBeVisible();
    await name.fill(address);
    await name.press("Enter");
    await expect(sheet.getByText("Adresse gespeichert.")).toBeVisible();
    await expect(name).toHaveValue(address);
    await expect(
      sheet.getByRole("checkbox", { name: /^Anmeldeseite zeigt/ }),
    ).toBeChecked();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await choosePerson(sheet.getByRole("combobox", { name: /^Person/ }), email);
    await sheet.getByRole("button", { name: "Einladen", exact: true }).click();
    await expect(sheet.getByText(/^Einladung an .* verschickt/)).toBeVisible();

    const mail = await readMail(email);
    for (const word of ["Kundenportal", address, app.id]) {
      expect(mail).not.toContain(word);
    }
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
      const visited: URL[] = [];
      theirs.on("framenavigated", (frame) => {
        if (frame === theirs.mainFrame()) visited.push(new URL(frame.url()));
      });
      /** Neither what the app is made of nor any way to the rest of Qatlas One. */
      const expectOnlyTheApp = async () => {
        const html = await theirs.content();
        for (const word of [
          ...[...Object.values(SECRET), store.base, orders, contact],
          ...[member.workspace.name, member.project.name, "B-1040"],
        ]) {
          expect(html).not.toContain(word);
        }
        const links = await theirs
          .locator("a[href]")
          .evaluateAll((all) =>
            all.map((one) => new URL((one as HTMLAnchorElement).href)),
          );
        for (const { origin, pathname } of links) {
          expect(origin).toBe(new URL(baseUrl).origin);
          expect(pathname).toMatch(
            new RegExp(`^/(a/${address}(/.*)?|passwort-vergessen|lizenzen)$`),
          );
        }
        for (const area of ["Hauptnavigation", "Seitenleiste", "Bereiche"]) {
          await expect(theirs.getByLabel(area)).toHaveCount(0);
        }
        expect(await overflow(theirs)).toBeLessThanOrEqual(0);
      };

      await theirs.goto(new URL(link).pathname);
      const accept = theirs.getByRole("button", { name: "Konto aktivieren" });
      await hydrated(accept);
      expect(await theirs.content()).not.toContain("Kundenportal");
      const password = randomBytes(18).toString("base64url");
      await theirs.getByLabel(/^Passwort \(/).fill(password);
      await theirs.getByLabel("Passwort wiederholen").fill(password);
      await accept.click();

      const portal = theirs.getByRole("heading", {
        level: 1,
        name: "Kundenportal",
      });
      await expect(portal).toBeVisible();
      await expect(theirs).toHaveURL(`${baseUrl}/a/${address}`);
      await expect(theirs).toHaveTitle("Kundenportal");
      await expect(theirs.getByText("Anmeldung über Qatlas One")).toBeVisible();
      await expectOnlyTheApp();

      // The account is there by now, and the order becomes the one of the guest.
      const id = psql(
        "postgres",
        `SELECT id FROM app.auth_user WHERE email = '${email}'`,
      );
      await store.changeEntry("orders", "B-1039", { [contact]: id });

      await signIn(theirs, email, "falsches Passwort");
      await expect(
        theirs.getByText("Die Anmeldung ist fehlgeschlagen", { exact: false }),
      ).toBeVisible();
      await expect(theirs).toHaveURL(`${baseUrl}/a/${address}`);
      await signIn(theirs, email, password);
      const orderList = theirs.getByRole("list", {
        name: "Meine Bestellungen",
      });
      await expect(orderList.getByRole("button")).toHaveText([/B-1039/]);
      await expect(theirs).toHaveURL(`${baseUrl}/a/${address}`);
      await expect(
        theirs.getByRole("link", { name: "App verlassen" }),
      ).toHaveCount(0);
      await expectOnlyTheApp();

      // The start leads here as well, and signing out to the same sign-in.
      await goTo(theirs, "/");
      await expect(theirs).toHaveURL(`${baseUrl}/a/${address}`);
      const account = theirs.locator("header button[aria-haspopup]");
      await hydrated(account);
      await account.click();
      await theirs.getByRole("menuitem", { name: "Abmelden" }).click();
      await expect(portal).toBeVisible();
      await expect(theirs).toHaveURL(`${baseUrl}/a/${address}`);

      // An address that means another host leads to the only app like every unknown one.
      await goTo(theirs, "/a/%2F%2Fevil.test");
      await expect(
        theirs.getByRole("heading", { level: 1, name: "Anmelden" }),
      ).toBeVisible();
      await signIn(theirs, email, password);
      await expect(orderList).toBeVisible();
      await expect(theirs).toHaveURL(`${baseUrl}/a/${address}`);

      // Without the last access there is a word about it, and no way in circles.
      sql(`DELETE FROM app.base_app_access WHERE app_id = '${app.id}';`);
      await goTo(theirs, "/a");
      await expect(
        theirs.getByRole("heading", {
          name: "Gerade ist nichts für dich freigegeben",
        }),
      ).toBeVisible();
      await expect(theirs).toHaveURL(`${baseUrl}/a`);
      expect(await overflow(theirs)).toBeLessThanOrEqual(0);

      for (const { origin, pathname } of visited) {
        expect(origin).toBe(new URL(baseUrl).origin);
        expect(pathname).toMatch(/^\/(a(\/.*)?|einladung\/[\w-]+)$/);
      }
    } finally {
      await context.close();
      sql(`DELETE FROM app.auth_user WHERE email = '${email}';`);
    }
  });
}
