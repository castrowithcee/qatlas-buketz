import type { Page } from "@playwright/test";
import { text } from "node:stream/consumers";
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
      ["API-Tokens", /\/konto\/tokens$/],
    ] as const) {
      await page.getByRole("link", { name: area, exact: true }).click();
      await expect(page).toHaveURL(address);
    }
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
    if (name === "phone") {
      const more = page.getByRole("button", { name: "Mehr", exact: true });
      await hydrated(more);
      await more.click();
    }
    const nav =
      name === "phone"
        ? page.getByRole("dialog")
        : page.getByRole("group", { name: "Seitenleiste" });
    await nav.getByRole("link", { name: "Einstellungen", exact: true }).click();
    await expect(page).toHaveURL(/\/einstellungen\/export$/);
    await expect(
      page.getByRole("link", { name: "ZIP mit Dateien herunterladen" }),
    ).toBeVisible();

    const started = page.waitForEvent("download");
    await page.getByRole("link", { name: "JSON herunterladen" }).click();
    // Read to the end: an account runs one export at a time.
    const exported = await text(await (await started).createReadStream());
    expect(JSON.parse(exported).format).toBe("buketz-workspace");
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBe(0);
  });
}
