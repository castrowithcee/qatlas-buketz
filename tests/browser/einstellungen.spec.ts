import type { Page } from "@playwright/test";
import { text } from "node:stream/consumers";
import { expect, goTo, hydrated, sql, test } from "./fixtures";

const viewports = {
  desktop: { width: 1280, height: 800 },
  phone: { width: 375, height: 700 },
};

/** From a page of the app into the settings of the own account. */
async function openAccount(page: Page, name: keyof typeof viewports) {
  const opener =
    name === "phone"
      ? page.getByRole("button", { name: "Mehr", exact: true })
      : page
          .getByRole("group", { name: "Seitenleiste" })
          .getByRole("button", { name: /Browser$/ });
  await hydrated(opener);
  await opener.click();
  await page
    .getByRole(name === "phone" ? "link" : "menuitem", {
      name: "Persönliche Einstellungen",
    })
    .click();
}

for (const name of ["desktop", "phone"] as const) {
  test(`changes the area of the settings and returns, ${name}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize(viewports[name]);
    await member.signIn();
    await page.goto(member.project.path);
    await openAccount(page, name);
    await expect(page).toHaveURL(/\/konto$/);

    for (const [area, address] of [
      ["Sicherheit", /\/konto\/sicherheit$/],
      ["Darstellung", /\/konto\/darstellung$/],
      ["Agents und Tokens", /\/konto\/tokens$/],
      ["Kalender", /\/konto\/kalender$/],
    ] as const) {
      await page.getByRole("link", { name: area, exact: true }).click();
      await expect(page).toHaveURL(address);
    }
    await page.getByRole("link", { name: "Zurück zur App" }).click();
    await expect(page).toHaveURL(new RegExp(`${member.project.path}$`));
  });
}

/** From a page of the app to an area that a member may only read. */
async function openReadable(
  page: Page,
  name: keyof typeof viewports,
  workspace: string,
  area: string,
) {
  const opener = page.getByRole("button", {
    name: name === "phone" ? "Mehr" : `Aktionen für ${workspace}`,
    exact: true,
  });
  await hydrated(opener);
  await opener.click();
  await expect(page.getByText("Verwaltung", { exact: true })).toHaveCount(0);
  await page
    .getByRole(name === "phone" ? "link" : "menuitem", {
      name: area,
      exact: true,
    })
    .click();
}

for (const name of ["desktop", "phone"] as const) {
  test(`shows a member the areas to read, ${name}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize(viewports[name]);
    await member.signIn();
    const readOnly = page.getByText("Nur lesen", { exact: true });
    for (const [area, address] of [
      ["Gruppen", /\/gruppen$/],
      ["Felder und Kataloge", /\/felder$/],
    ] as const) {
      await goTo(page, member.project.path);
      await openReadable(page, name, member.workspace.name, area);
      await expect(page).toHaveURL(address);
      await expect(readOnly.filter({ visible: true })).toHaveCount(1);
    }
    const tabs = page.getByRole("navigation", { name: "Felder und Kataloge" });
    for (const [tab, address] of [
      ["Status und Typen", /\/kataloge\/status$/],
      ["Synonyme", /\/kataloge\/synonyme$/],
      ["Felder", /\/felder$/],
    ] as const) {
      await tabs.getByRole("link", { name: tab, exact: true }).click();
      await expect(page).toHaveURL(address);
    }
    await page.getByRole("link", { name: "Zurück zur App" }).click();
    await expect(page).toHaveURL(new RegExp(`${member.project.path}$`));
  });

  test(`leads an owner through the administration, ${name}`, async ({
    page,
    member,
  }) => {
    sql(`UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${member.userId}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${member.userId}', true);
UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner')
 WHERE workspace_id = '${member.workspace.id}' AND user_id = '${member.userId}';`);
    await page.setViewportSize(viewports[name]);
    await member.signIn();
    await page.goto(member.project.path);
    const bar = page.getByRole("list", { name: "Menüleiste" });
    const more = bar.getByRole("button", { name: /^Mehr/ });
    const sheet = page.getByRole("dialog", { name: "Mehr" });
    const sidebar = page.getByRole("group", { name: "Seitenleiste" });
    const isPhone = name === "phone";
    if (isPhone) {
      await hydrated(more);
      await more.click();
    }
    await (isPhone ? sheet : sidebar)
      .getByRole("link", { name: "Verwaltung", exact: true })
      .click();
    await expect(page).toHaveURL(/\/einstellungen\/uebersicht$/);
    if (isPhone) {
      await expect(bar.getByRole("link")).toHaveText([
        ...["Übersicht", "Mitglieder", "Zugriffe", "Protokoll"],
      ]);
      await bar.getByRole("link", { name: "Zugriffe" }).click();
      await expect(page).toHaveURL(/\/zugriffe$/);
    }
    for (const [area, address] of [
      ["Rollen", /\/rollen$/],
      ["Persönliche Bereiche", /\/persoenliche-bereiche$/],
      ["Allgemein", /\/einstellungen$/],
      ["Export", /\/einstellungen\/export$/],
    ] as const) {
      if (isPhone) {
        await hydrated(more);
        await more.click();
      }
      await (isPhone ? sheet : sidebar)
        .getByRole("link", { name: area, exact: true })
        .press("Enter");
      await expect(page).toHaveURL(address);
      await expect(sheet).toHaveCount(0);
    }
    // With large text everything stays within the page.
    await page.addStyleTag({ content: ":root { font-size: 200% }" });
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBe(0);
    await page.getByRole("link", { name: "Zurück zur App" }).click();
    await expect(page).toHaveURL(new RegExp(`${member.project.path}$`));
  });
}

for (const name of ["desktop", "phone"] as const) {
  test(`downloads the workspace as a member, ${name}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize(viewports[name]);
    await member.signIn();
    await page.goto(member.project.path);
    await openReadable(page, name, member.workspace.name, "Export");
    await expect(page).toHaveURL(/\/einstellungen\/export$/);
    await expect(
      page.getByRole("link", { name: "ZIP mit Dateien herunterladen" }),
    ).toBeVisible();

    const started = page.waitForEvent("download");
    await page.getByRole("link", { name: "JSON herunterladen" }).click();
    // Read to the end: an account runs one export at a time.
    const exported = await text(await (await started).createReadStream());
    expect(JSON.parse(exported).format).toBe("qatlas-one-workspace");
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBe(0);
  });
}
