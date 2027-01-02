import { randomBytes } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import {
  expect,
  goTo,
  hydrated,
  reload,
  signInByForm,
  sql,
  test,
} from "./fixtures";
import { chooseOption, typeOption } from "./choose-option";
import { enterDate } from "./enter-date";
import { solveSignIn } from "../integration/sign-in";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

for (const width of [375, 1280]) {
  test(`manages an agent and its token with the keyboard at ${width} pixels`, async ({
    page,
    member,
  }) => {
    const noOverflow = async () =>
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        ),
      ).toBe(0);
    await page.setViewportSize({ width, height: 800 });
    await member.signIn();
    for (const path of [
      "/konto",
      "/konto/sicherheit",
      "/konto/darstellung",
      "/konto/kalender",
      "/konto/zwei-faktor",
    ]) {
      await page.goto(path);
      await noOverflow();
    }

    // The workspace somebody comes from is preset in the token form; with a second one it must be found.
    member.addWorkspace();
    await page.goto(`/workspaces/${member.workspace.id}/projekte`);
    await expect
      .poll(() =>
        page.evaluate(
          (id) => sessionStorage.getItem(`qatlas-one-last-work:${id}`),
          member.userId,
        ),
      )
      .toContain(member.workspace.id);
    await page.goto("/konto/tokens");
    const add = button(page, "Agent");
    await hydrated(add);
    await add.focus();
    await page.keyboard.press("Enter");
    const agent = page.getByRole("dialog", { name: "Agent anlegen" });
    await agent.getByRole("textbox", { name: /^Name/ }).fill("Nachtlauf");
    await agent.getByRole("textbox", { name: /^Rolle/ }).fill("Redaktion");
    await agent.getByRole("button", { name: "Anlegen" }).press("Enter");
    await expect(agent).toHaveCount(0);
    await noOverflow();

    const menu = button(page, "Aktionen für Nachtlauf");
    await menu.press("Enter");
    await page.getByRole("menuitem", { name: "Token anlegen…" }).press("Enter");
    const sheet = page.getByRole("dialog", { name: "Token für „Nachtlauf“" });
    await sheet.getByRole("textbox", { name: /^Wo läuft er/ }).fill("Laptop");
    await expect(sheet).toContainText(
      "Erscheint als Agent ‚Nachtlauf‘ für Browser",
    );
    await expect(
      sheet.getByRole("checkbox", {
        name: `Workspace ${member.workspace.name}`,
      }),
    ).toBeChecked();
    await expect(
      sheet.getByRole("radio", { name: /^Alle Workspaces/ }),
    ).not.toBeChecked();
    const ends = (form: Locator) =>
      form.getByRole("combobox", { name: "Gültig", exact: true });
    await expect(ends(sheet)).toHaveText("90 Tage");
    await chooseOption(ends(sheet), "Eigenes Datum");
    await enterDate(
      sheet.getByLabel("Gültig bis", { exact: true }),
      "31.12.2099",
    );
    await noOverflow();
    const areas = ["Projekte", "Wissen", "Bases"];
    const level = (form: Locator, area: string) =>
      form.getByRole("combobox", { name: area, exact: true });
    const switchOf = (form: Locator, name: string) =>
      form.getByRole("checkbox", { name, exact: true });
    for (const area of areas) {
      await expect(level(sheet, area)).toHaveText("Bearbeiten");
    }
    await expect(switchOf(sheet, "Löschen")).toBeChecked();
    await expect(switchOf(sheet, "Exportieren")).not.toBeChecked();
    await expect(switchOf(sheet, "Importieren")).not.toBeChecked();
    await expect(sheet.getByText(/wirken erst, wenn/)).toBeHidden();
    await sheet
      .getByRole("checkbox", { name: `Projekt ${member.project.name}` })
      .press("Space");
    await sheet.getByRole("button", { name: "Anlegen" }).press("Enter");
    const shown = sheet.getByTestId("new-token");
    await expect(shown).toHaveText(/^bkt_/);
    const token = (await shown.textContent())!;
    await expect(button(page, "Token kopieren")).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(menu).toBeFocused();
    const main = page.getByRole("main");
    await expect(main).toContainText(
      `Projekt ${member.project.name} (Workspace ${member.workspace.name})`,
    );
    await expect(main).toContainText(
      "Projekte: Bearbeiten, Wissen: Bearbeiten, Bases: Bearbeiten · Zusatzrechte: Löschen",
    );
    expect(await page.content()).not.toContain(token);
    await noOverflow();

    const works = async () =>
      (
        await fetch(new URL("/api/v1/me", page.url()), {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status;
    expect(await works()).toBe(200);
    await expect(main).toContainText("Gültig bis 31.12.2099");

    const change = async () => {
      await button(page, "Aktionen für Token Laptop").press("Enter");
      await page.getByRole("menuitem", { name: "Bearbeiten…" }).press("Enter");
      const form = page.getByRole("dialog", {
        name: "Token „Laptop“ bearbeiten",
      });
      await expect(
        form.getByRole("checkbox", { name: `Projekt ${member.project.name}` }),
      ).toBeChecked();
      return form;
    };
    const saved = page.getByText("Das Token ist geändert.");
    const less = await change();
    await chooseOption(ends(less), "30 Tage");
    for (const area of areas) {
      await typeOption(level(less, area), "Kein Zugriff");
    }
    await less.getByRole("button", { name: "Speichern" }).press("Enter");
    await expect(less.getByRole("alert")).toContainText(
      "mindestens einem Bereich",
    );
    for (const area of areas) {
      // Typed this soon, it would continue what was typed there before.
      await chooseOption(level(less, area), "Lesen");
    }
    await expect(less.getByText(/wirken erst, wenn/)).toBeVisible();
    await expect(switchOf(less, "Löschen")).toBeChecked();
    await noOverflow();
    await less.getByRole("button", { name: "Speichern" }).press("Enter");
    await expect(saved).toBeVisible();
    await expect(less).toHaveCount(0);
    const reading =
      "Projekte: Lesen, Wissen: Lesen, Bases: Lesen · Zusatzrechte: keine";
    await expect(main).toContainText(reading);
    await noOverflow();

    const more = await change();
    await expect(level(more, "Projekte")).toHaveText("Lesen");
    await typeOption(level(more, "Projekte"), "Bearbeiten");
    await switchOf(more, "Exportieren").press("Space");
    await expect(more.getByText(/laufen weiter, auch wenn/)).toBeVisible();
    await switchOf(more, "Webhooks und Regeln").press("Space");
    await more.getByRole("button", { name: "Speichern" }).press("Enter");
    const question = page.getByRole("dialog", { name: "Mehr Rechte geben" });
    await expect(question).toContainText("Projekte: Bearbeiten, bisher Lesen");
    await expect(question).toContainText("Exportieren");
    await expect(question).toContainText("Webhooks und Regeln einrichten");
    await noOverflow();
    await question.getByRole("button", { name: "Abbrechen" }).press("Enter");
    await expect(question).toHaveCount(0);
    await expect(main).toContainText(reading);
    await more.getByRole("button", { name: "Speichern" }).press("Enter");
    await question
      .getByRole("button", { name: "Rechte erweitern" })
      .press("Enter");
    await expect(more).toHaveCount(0);
    await expect(saved).toBeVisible();
    await expect(main).toContainText(
      "Projekte: Bearbeiten, Wissen: Lesen, Bases: Lesen · Zusatzrechte: Löschen, Exportieren, Webhooks und Regeln",
    );
    // The agent goes on with the same value.
    expect(await works()).toBe(200);

    await button(page, "Aktionen für Token Laptop").press("Enter");
    await page.getByRole("menuitem", { name: "Widerrufen…" }).press("Enter");
    const asked = page.getByRole("dialog", { name: "Token widerrufen" });
    await expect(asked).toContainText("„Laptop“");
    expect(await works()).toBe(200);
    await asked
      .getByRole("button", { name: "Jetzt widerrufen" })
      .press("Enter");
    await expect(page.getByText("Das Token ist widerrufen.")).toBeVisible();
    await expect(button(page, "Aktionen für Token Laptop")).toHaveCount(0);
    expect(await works()).toBe(401);

    await menu.press("Enter");
    await page.getByRole("menuitem", { name: "Bearbeiten…" }).press("Enter");
    const edit = page.getByRole("dialog", { name: "Agent bearbeiten" });
    await edit.getByRole("textbox", { name: /^Name/ }).fill("Tagdienst");
    await edit.getByRole("button", { name: "Speichern" }).press("Enter");
    await expect(edit).toHaveCount(0);
    await expect(main).toContainText("Agent „Tagdienst“");
    await noOverflow();

    await button(page, "Aktionen für Tagdienst").press("Enter");
    await page.getByRole("menuitem", { name: "Löschen…" }).press("Enter");
    const doomed = page.getByRole("dialog", { name: "Agent löschen" });
    await expect(doomed).toContainText("behalten seinen Namen");
    await doomed.getByRole("button", { name: "Jetzt löschen" }).press("Enter");
    await expect(page.getByText("Der Agent ist gelöscht")).toBeVisible();
    await expect(button(page, "Aktionen für Tagdienst")).toHaveCount(0);
    await expect(main).toContainText("Noch keine Agents.");
    await noOverflow();
  });
}

test("changes name and password, which ends the other sessions", async ({
  page,
  member,
  browser,
}) => {
  const former = await signInByForm(page, member);
  const other = randomBytes(24).toString("hex");
  sql(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES (gen_random_uuid(), now() + interval '1 hour', '${other}', now(), '${member.userId}');`,
  );
  await goTo(page, "/konto");
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await hydrated(name);
  await name.fill(`Neu ${member.workspace.name}`);
  await name.press("Enter");
  await expect(page.getByText("Name gespeichert.")).toBeVisible();
  await reload(page);
  await expect(name).toHaveValue(`Neu ${member.workspace.name}`);

  await goTo(page, "/konto/sicherheit");
  const sessions = page.getByRole("list", { name: "Sitzungen" });
  await expect(sessions.getByRole("listitem")).toHaveCount(2);
  await hydrated(button(page, "Passwort ändern"));
  await button(page, "Passwort ändern").click();
  const sheet = page.getByRole("dialog", { name: "Passwort ändern" });
  const next = randomBytes(18).toString("base64url");
  await sheet.getByLabel("Bisheriges Passwort").fill("falsch");
  await sheet.getByLabel(/^Neues Passwort \(/).fill(next);
  await sheet.getByLabel("Neues Passwort wiederholen").fill(next);
  await sheet.getByLabel("Neues Passwort wiederholen").press("Enter");
  await expect(
    sheet.getByText("Das bisherige Passwort stimmt nicht."),
  ).toBeVisible();
  await sheet.getByLabel("Bisheriges Passwort").fill(former);
  await sheet.getByLabel("Bisheriges Passwort").press("Enter");
  await expect(
    page.getByText("Alle anderen Sitzungen sind beendet."),
  ).toBeVisible();
  await expect(sheet).toHaveCount(0);
  await expect(sessions.getByRole("listitem")).toHaveCount(1);

  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const send = (password: string, proof = {}) =>
      context.request.post("/api/auth/sign-in/email", {
        headers: { Origin: new URL(page.url()).origin },
        data: { email: member.email, password, ...proof },
      });
    // Other tests may have failed to sign in from the same address.
    const signIn = async (password: string) => {
      const answer = await send(password);
      return answer.status() === 403
        ? send(password, { botProof: await solveSignIn() })
        : answer;
    };
    expect((await signIn(former)).status()).toBe(401);
    expect((await signIn(next)).status()).toBe(200);
  } finally {
    await context.close();
  }
});

test("chooses colours and how items open under Darstellung", async ({
  page,
  member,
}) => {
  await member.signIn();
  await page.goto("/konto/darstellung");
  const popup = page.getByRole("radio", { name: "Pop-up" });
  await hydrated(popup);
  // The radio is only visually hidden: its label takes the click.
  const saved = page.waitForResponse(
    (response) => response.request().method() === "POST",
  );
  await page.getByText("Pop-up", { exact: true }).click();
  await expect(popup).toBeChecked();
  await (await saved).finished();
  await reload(page);
  await expect(popup).toBeChecked();

  // The menu of the account offers it, too.
  await page.getByRole("main").getByText("Dunkel", { exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("creates, renews and switches off the address of the calendar", async ({
  page,
  member,
}) => {
  await member.signIn();
  await page.goto("/konto/kalender");
  const create = button(page, "Adresse erstellen");
  await hydrated(create);
  await create.click();
  const address = page.getByTestId("calendar-address");
  await expect(address).toContainText("/kalender/");
  const first = (await address.textContent())!;
  expect((await page.request.get(first)).status()).toBe(200);

  await button(page, "Erneuern").click();
  const asked = page.getByRole("dialog", { name: "Adresse erneuern?" });
  await asked.getByRole("button", { name: "Erneuern", exact: true }).click();
  await expect(address).not.toHaveText(first);
  expect((await page.request.get(first)).status()).toBe(404);

  await button(page, "Ausschalten").click();
  const off = page.getByRole("dialog", { name: "Adresse ausschalten?" });
  await off.getByRole("button", { name: "Ausschalten", exact: true }).click();
  await expect(create).toBeVisible();
});

test("shows the navigation in the language of the account, on every device of it", async ({
  page,
  member,
  browser,
}) => {
  await member.signIn();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/konto/darstellung");
  const english = page.getByRole("radio", {
    name: "English (noch unvollständig)",
  });
  await hydrated(english);
  const areas = (on: Page, name: string) =>
    on.getByRole("navigation", { name });
  await page.getByText("English (noch unvollständig)", { exact: true }).click();
  // Without loading the page again.
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(
    areas(page, "Areas").getByRole("link", { name: "Projects" }),
  ).toBeVisible();
  // The settings of the account have a navigation of their own.
  await expect(
    page.getByRole("link", { name: "Agents and tokens" }).first(),
  ).toBeVisible();

  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    viewport: { width: 1280, height: 800 },
  });
  try {
    const other = await context.newPage();
    await signInByForm(other, member);
    await other.goto("/konto/darstellung");
    await expect(other.locator("html")).toHaveAttribute("lang", "en");
    await expect(
      areas(other, "Areas").getByRole("link", { name: "Knowledge" }),
    ).toBeVisible();
    await hydrated(other.getByRole("radio", { name: "Deutsch" }));
    await other.getByText("Deutsch", { exact: true }).click();
    await expect(other.locator("html")).toHaveAttribute("lang", "de");
    await expect(
      areas(other, "Bereiche").getByRole("link", { name: "Wissen" }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
  await reload(page);
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
});
