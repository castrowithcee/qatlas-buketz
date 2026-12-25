import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import {
  frame,
  free,
  openAccess,
  overflow,
  region,
  send,
  stranger,
} from "./apps";
import {
  expect,
  goTo,
  hydrated,
  type Member,
  reload,
  sql,
  test,
} from "./fixtures";

const THANKS = "Schön, dass du kommst.";
const AT_MAIL = "@beispiel.example";
const BY_HAND = "Omar Said";
const FULL = "Heute nimmt dieses Formular nichts mehr an.";

/** The app "Weinprobe" of the design, which everybody opens, with one registration that somebody added in the base. */
async function addTasting(page: Page, { userId, workspace }: Member) {
  const [base, tastings, people] = Array.from({ length: 3 }, () =>
    randomUUID(),
  ) as [string, string, string];
  const [tasting, name, count, mail] = Array.from({ length: 4 }, () =>
    randomUUID(),
  ) as [string, string, string, string];
  const place = (table: string) => `'${workspace.id}', '${base}', '${table}'`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Sortiment');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES
  ('${tastings}', '${workspace.id}', '${base}', 'Verkostungen', 1), ('${people}', '${workspace.id}', '${base}', 'Anmeldungen', 2);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format) VALUES
  ('${tasting}', ${place(tastings)}, 'Name', 'text', 1, NULL),
  ('${name}', ${place(people)}, 'Name', 'text', 1, NULL),
  ('${count}', ${place(people)}, 'Personen', 'number', 2, 'plain'),
  ('${mail}', ${place(people)}, 'E-Mail', 'email', 3, NULL);
INSERT INTO app.base_entry (workspace_id, base_id, table_id, doc, position) VALUES
  (${place(tastings)}, '${JSON.stringify({ [tasting]: "Riesling im Vergleich" })}', 1),
  (${place(tastings)}, '${JSON.stringify({ [tasting]: "Rotweine aus dem Piemont" })}', 2),
  (${place(people)}, '${JSON.stringify({ [name]: BY_HAND, [count]: 4 })}', 1);`);
  const link = await send(
    page,
    "POST",
    `bases/${base}/tables/${people}/fields`,
    {
      ...{ name: "Verkostung", type: "link" },
      link: { kind: "entry", tableId: tastings, multiple: false },
    },
  );
  const form = {
    ...{ ...frame(0, 1, 7, 7), type: "form", tableId: people },
    ...{ title: "Zur Verkostung anmelden", thanks: THANKS },
    fields: [
      { fieldId: name, required: true },
      { fieldId: link.id, required: true },
      { fieldId: count },
      { fieldId: mail },
    ],
  };
  const text =
    "Wähl eine Verkostung und sag uns, mit wie vielen Personen du kommst.";
  const app = await send(page, "POST", `bases/${base}/apps`, {
    ...{ name: "Weinprobe", icon: "wine", color: "#8c2f3f" },
    document: {
      version: 1,
      pages: [
        free("Platz reservieren", "calendar", [
          { ...frame(0, 0, 7, 1), type: "text", text },
          form,
        ]),
      ],
    },
  });
  await send(page, "POST", `bases/${base}/apps/${app.id}/publish`, {
    version: 1,
  });
  sql(`INSERT INTO app.base_app_public (app_id, workspace_id, base_id, created_by)
VALUES ('${app.id}', '${workspace.id}', '${base}', '${userId}');`);
  return {
    ...{ base, path: `/a/${app.id}` },
    table: `/workspaces/${workspace.id}/bases/${base}/tabellen/${people}`,
    /** The registrations in the base by now, by name. */
    async registered() {
      type Entry = { name: string; values: Record<string, unknown> };
      const { data } = await send<{ data: Entry[] }>(
        page,
        "GET",
        `bases/${base}/tables/${people}/entries`,
      );
      return Object.fromEntries(
        data.map(({ name, values }) => [
          name,
          { count: values[count], mail: values[mail] },
        ]),
      );
    },
  };
}

/** The form for whoever fills it in. */
function formOf(page: Page) {
  const form = region(page, "Zur Verkostung anmelden");
  const button = (name: string) => form.getByRole("button", { name });
  return {
    ...{
      form,
      submit: button("Absenden"),
      again: button("Noch etwas eintragen"),
    },
    name: form.getByRole("textbox", { name: "Name (Pflicht)" }),
    count: form.getByRole("spinbutton", { name: "Personen" }),
    mail: form.getByRole("textbox", { name: "E-Mail" }),
    /** Also for the field that is not the first. */
    async choose(tasting: string) {
      const open = button("Verkostung auswählen");
      await open.focus();
      await page.keyboard.press("Enter");
      const sheet = page.getByRole("dialog", { name: "Verkostung" });
      await sheet.getByRole("searchbox").fill(tasting);
      await expect(
        sheet.getByText("1 Eintrag", { exact: true }),
      ).toBeAttached();
      await page.keyboard.press("Enter");
      await expect(sheet).toBeHidden();
      await expect(form).toContainText(tasting);
    },
  };
}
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
    await sheet
      .getByRole("combobox", { name: "App" })
      .selectOption({ label: "Weinprobe" });
    await sheet
      .getByRole("combobox", { name: "Zeitraum" })
      .selectOption({ label: "Letzte Stunde" });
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
