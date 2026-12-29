import {
  addTasting,
  AT_MAIL,
  BY_HAND,
  formOf,
  openAccess,
  overflow,
  stranger,
  THANKS,
} from "./apps";
import { expect, goTo, hydrated, reload, test } from "./fixtures";
import { chooseOption } from "./choose-option";

const FULL = "Heute nimmt dieses Formular nichts mehr an.";

const signed = (name: string) => new RegExp(`^${name}.*Ohne Konto erfasst`);

for (const width of [1280, 375]) {
  test(`takes registrations without an account at a width of ${width}`, async ({
    browser,
    page,
    member,
  }) => {
    await page.setViewportSize({ width, height: 760 });
    await member.signIn();
    const tasting = await addTasting(page, member);

    const context = await stranger(browser, width);
    try {
      const theirs = await context.newPage();
      const violations: string[] = [];
      theirs.on("console", (message) => {
        if (message.text().includes("Content Security Policy")) {
          violations.push(message.text());
        }
      });
      await goTo(theirs, tasting.path);
      const { form, submit, again, name, count, mail, choose } = formOf(theirs);
      await hydrated(submit);
      expect(await overflow(theirs)).toBeLessThanOrEqual(0);

      // With the keys alone, first with what does not fit.
      await name.focus();
      await theirs.keyboard.type("Clara Henning");
      await choose("Riesling im Vergleich");
      await count.focus();
      await theirs.keyboard.type("2");
      await theirs.keyboard.press("Tab");
      await expect(mail).toBeFocused();
      await theirs.keyboard.type("clara");
      await theirs.keyboard.press("Enter");
      await expect(mail).toBeFocused();
      await expect(mail).toHaveAccessibleDescription(
        /Das ist keine E-Mail-Adresse/,
      );
      await theirs.keyboard.type(AT_MAIL);
      await theirs.keyboard.press("Enter");
      await expect(form.getByText(THANKS).last()).toBeVisible();
      await expect(again).toBeFocused();

      await theirs.keyboard.press("Enter");
      await expect(name).toBeFocused();
      await expect(name).toHaveValue("");
      await expect(form).not.toContainText("Riesling im Vergleich");
      await submit.click();
      await expect(name).toHaveAttribute("aria-invalid", "true");
      await name.fill("Yves Lorrel");
      await choose("Rotweine aus dem Piemont");
      await submit.click();
      await expect(again).toBeVisible();
      expect(await overflow(theirs)).toBeLessThanOrEqual(0);
      expect(violations).toEqual([]);
      expect(await context.cookies()).toEqual([]);
    } finally {
      await context.close();
    }
    expect(await tasting.registered()).toEqual({
      [BY_HAND]: { count: 4 },
      "Clara Henning": { count: 2, mail: `clara${AT_MAIL}` },
      "Yves Lorrel": {},
    });

    // Those are told apart in the base, looked at alone and deleted together.
    await goTo(page, tasting.table);
    const toggle = page.getByRole("button", {
      ...{ name: "Ohne Konto erfasst", exact: true },
    });
    const entry = (name: RegExp) => page.getByRole("button", { name });
    // A phone names some of the values as well.
    const byHand = entry(new RegExp(`^${BY_HAND}`));
    await hydrated(toggle);
    await expect(entry(signed("Clara Henning"))).toBeVisible();
    await expect(byHand).toBeVisible();
    await toggle.click();
    await expect(page).toHaveURL(/\?ohne-konto=1$/);
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(byHand).toHaveCount(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    await entry(signed("Yves Lorrel")).click();
    const item = page.locator("[data-open-as]");
    await expect(item).toContainText(
      "Ohne Konto erfasst über die App „Weinprobe“",
    );
    await page.keyboard.press("Escape");
    await expect(item).toHaveCount(0);

    await page.getByRole("button", { name: "Gesammelt löschen" }).click();
    const sheet = page.getByRole("dialog", {
      name: "Ohne Konto erfasste Einträge löschen",
    });
    const app = sheet.getByRole("combobox", { name: "App" });
    const span = sheet.getByRole("combobox", { name: "Zeitraum" });
    const status = sheet.getByRole("status");
    await expect(app).toBeVisible();
    await expect(status).toContainText("2 Einträge kommen");
    const before = await span.boundingBox();
    // Nothing moves under a finger while they are counted, nor after that.
    const counting = ({ pathname }: URL) => pathname === tasting.table;
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route(counting, async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    });
    await chooseOption(app, "Weinprobe");
    await expect(status).toHaveText("Einträge werden gezählt …");
    expect(await span.boundingBox()).toEqual(before);
    answer();
    await expect(status).toContainText("2 Einträge kommen");
    expect(await span.boundingBox()).toEqual(before);
    await page.unroute(counting);
    await chooseOption(span, "Letzte Stunde");
    await expect(sheet).toContainText("2 Einträge kommen in den Papierkorb.");
    await sheet.getByRole("button", { name: "2 Einträge löschen" }).click();
    await expect(sheet).toContainText("2 Einträge liegen jetzt im Papierkorb.");
    await expect(
      sheet.getByRole("link", { name: "Zum Papierkorb" }),
    ).toHaveAttribute("href", `/papierkorb?ort=${tasting.base}`);
    await sheet.getByRole("button", { name: "Fertig" }).click();
    await expect(page.getByText("Keine Einträge ohne Konto")).toBeVisible();
    await toggle.click();
    await expect(byHand).toBeVisible();
    await expect(toggle).toHaveCount(0);
    expect(Object.keys(await tasting.registered())).toEqual([BY_HAND]);
  });
}

test("keeps to the limits, and takes nothing once only invited people come in", async ({
  browser,
  page,
  member,
}) => {
  await member.signIn();
  const tasting = await addTasting(page, member);
  const access = await openAccess(page, member, tasting.base, "Weinprobe");
  const daily = access.sheet.getByRole("spinbutton", { name: /pro Tag/ });
  const save = access.sheet.getByRole("button", { name: "Grenzen speichern" });
  await expect(daily).toHaveValue("1000");
  await daily.fill("0");
  await save.click();
  await expect(daily).toBeFocused();
  await expect(daily).toHaveAccessibleDescription(/von 1 bis 10\.000/);
  await daily.fill("1");
  await save.click();
  await expect(access.sheet.getByText("Grenzen gespeichert.")).toBeVisible();

  const context = await stranger(browser, 1280);
  try {
    const theirs = await context.newPage();
    await goTo(theirs, tasting.path);
    const { form, submit, again, name, choose } = formOf(theirs);
    await hydrated(submit);
    await name.fill("Clara Henning");
    await choose("Riesling im Vergleich");
    await submit.click();
    await again.click();
    await expect(form.getByText(FULL)).toBeVisible();
    await name.fill("Yves Lorrel");
    await choose("Riesling im Vergleich");
    await submit.click();
    await expect(
      form.getByText(/Versuche es morgen noch einmal/),
    ).toBeVisible();
    await expect(name).toHaveValue("Yves Lorrel");

    await access.radio(/^Nur Eingeladene/).click();
    await page
      .getByRole("dialog", { name: "Nur noch Eingeladene?", exact: true })
      .getByRole("button", { name: "Zurückstellen" })
      .click();
    await expect(
      access.sheet.getByText("Die App öffnen nur noch Eingeladene."),
    ).toBeVisible();
    await expect(daily).toHaveCount(0);
    await submit.click();
    await expect(form.getByText(/gibt es hier nicht mehr/)).toBeVisible();
    await expect(name).toHaveValue("Yves Lorrel");
    await reload(theirs);
    await expect(
      theirs.getByRole("button", { name: "Anmelden", exact: true }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
  expect(Object.keys(await tasting.registered()).sort()).toEqual([
    "Clara Henning",
    BY_HAND,
  ]);
});
