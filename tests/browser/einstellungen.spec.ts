import type { Page } from "@playwright/test";
import { expect, hydrated, test } from "./fixtures";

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
      name: "Profil und Sicherheit",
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

    await page.getByRole("link", { name: "API-Tokens" }).first().click();
    await expect(page).toHaveURL(/\/konto\/tokens$/);
    await page.getByRole("link", { name: "Zurück zur App" }).click();
    await expect(page).toHaveURL(new RegExp(`${member.project.path}$`));
  });
}
