import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import {
  expect,
  goTo,
  hydrated,
  reload,
  signInByForm,
  sql,
  test,
} from "./fixtures";
import { solveSignIn } from "../integration/sign-in";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

for (const width of [375, 1280]) {
  test(`creates and revokes a token with the keyboard at ${width} pixels`, async ({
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
    for (const path of ["/konto", "/konto/zwei-faktor"]) {
      await page.goto(path);
      await noOverflow();
    }

    await page.goto("/konto/tokens");
    const add = button(page, "Token");
    await hydrated(add);
    await add.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Neues Token" });
    await sheet.getByRole("textbox", { name: /^Name/ }).fill("Nachtlauf");
    await sheet
      .getByRole("checkbox", { name: `Projekt ${member.project.name}` })
      .press("Space");
    await sheet.getByRole("button", { name: "Token erzeugen" }).press("Enter");
    const shown = sheet.getByTestId("new-token");
    await expect(shown).toHaveText(/^bkt_/);
    const token = (await shown.textContent())!;
    await expect(button(page, "Token kopieren")).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(add).toBeFocused();
    const main = page.getByRole("main");
    await expect(main).toContainText(
      `Lesen und schreiben: Projekt ${member.project.name} (Workspace ${member.workspace.name})`,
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
    await button(page, "Aktionen für Nachtlauf").press("Enter");
    await page.getByRole("menuitem", { name: "Widerrufen…" }).press("Enter");
    const asked = page.getByRole("dialog", { name: "Token widerrufen" });
    await expect(asked).toContainText("„Nachtlauf“");
    expect(await works()).toBe(200);
    await asked
      .getByRole("button", { name: "Jetzt widerrufen" })
      .press("Enter");
    await expect(page.getByText("Das Token ist widerrufen.")).toBeVisible();
    await expect(button(page, "Aktionen für Nachtlauf")).toHaveCount(0);
    expect(await works()).toBe(401);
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
  const sessions = page.getByRole("table", { name: "Sitzungen" });
  await expect(sessions.getByRole("rowheader")).toHaveCount(2);

  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await hydrated(name);
  await name.fill(`Neu ${member.workspace.name}`);
  await name.press("Enter");
  await expect(page.getByText("Name gespeichert.")).toBeVisible();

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
  await expect(sessions.getByRole("rowheader")).toHaveCount(1);
  await reload(page);
  await expect(name).toHaveValue(`Neu ${member.workspace.name}`);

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
